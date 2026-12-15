import { NextResponse } from 'next/server';
import { readSession, persistSession } from '../../../../../lib/sessionCookie';
import { HEATING_ROOMS, isoDate } from '../../../../../lib/heating';
import { numberSeries, plugSteps, targetSteps, windowSpans } from '../../../../../lib/heatingHistory';
import { capabilityEntries } from '../../../../../lib/insights';

// Today in one heating room, from Homey's Insights: { date, temp, target, demand }, each a series
// of [minute, value] (lib/heatingHistory.js), or null when its log could not be read, and
// window: when a window was open, [[from, to]], or null when that is not known.
// ?room=<key>; a plug room also sends &sensor=<device id>, the sensor its card shows, and a room
// with windows &windows=<device id>,<device id>.

const ID_RX = /^[0-9a-fA-F-]{36}$/;
const MAX_WINDOWS = 8;

// Homey logs a value per 5 minutes: several open screens share one read.
const TTL = 4 * 60000;
const cache = new Map();

async function readDay(session, room, sensor, windows, date) {
  const today = { resolution: 'today' };
  const sensorId = room.thermostatId || sensor;
  const [temp, target, demand, contacts] = await Promise.all([
    sensorId ? capabilityEntries(session, sensorId, 'measure_temperature', today) : null,
    room.thermostatId ? capabilityEntries(session, room.thermostatId, 'target_temperature', today) : null,
    room.thermostatId
      ? capabilityEntries(session, room.thermostatId, 'tado_heating_power', today)
      : Promise.all(room.plugIds.map((id) => capabilityEntries(session, id, 'onoff', { type: 'boolean' }))),
    Promise.all(windows.map((id) => capabilityEntries(session, id, 'alarm_contact', { type: 'boolean' }))),
  ]);
  return {
    date,
    temp: temp && numberSeries(temp, date),
    target: target && targetSteps(target, date),
    demand: room.thermostatId
      ? demand && numberSeries(demand, date)
      // A plug in use has changes in its log: without any, how the day went is not known.
      : demand.every((entries) => entries && entries.length) ? plugSteps(demand, date) : null,
    window: contacts.length && contacts.every(Boolean) ? windowSpans(contacts, date) : null,
  };
}

export async function GET(request) {
  const session = await readSession();
  if (!session) return NextResponse.json({ error: 'not_authenticated' }, { status: 401 });
  const { searchParams } = new URL(request.url);
  const room = HEATING_ROOMS.find((r) => r.key === searchParams.get('room'));
  const sensor = searchParams.get('sensor');
  const windows = (searchParams.get('windows') || '').split(',').filter(Boolean);
  if (!room || (sensor && !ID_RX.test(sensor)) || windows.length > MAX_WINDOWS || !windows.every((id) => ID_RX.test(id))) return NextResponse.json({ error: 'unknown room' }, { status: 400 });

  const date = isoDate(Date.now());
  const key = [session.homeyId, room.key, sensor, ...windows].join('|');
  const hit = cache.get(key);
  let day = hit && hit.day.date === date && Date.now() - hit.at < TTL ? hit.day : null;
  try {
    if (!day) {
      day = await readDay(session, room, sensor, windows, date);
      if (!day.temp) throw new Error('Homey Insights did not answer');
      cache.set(key, { at: Date.now(), day });
    }
    const res = NextResponse.json(day);
    persistSession(res, session);
    return res;
  } catch (e) {
    return NextResponse.json({ error: String(e.message || e) }, { status: 502 });
  }
}
