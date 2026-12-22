// Server-side client for Energinet's Eloverblik customer API: electricity use per metering point.
//   1. ENERGINET_API (the token made on eloverblik.dk, valid a year) -> data access token (24 h)
//   2. the metering points and their details (the name given on eloverblik.dk is in the details only)
//   3. time series per hour (this year and last), added up per day here: the price differs by the hour
// Energinet asks for at most one new access token a day and few calls, so everything is kept in
// memory. The metering points are looked up at run time: no id, address or name belongs in the code.

import { havePrices, lastPricedHour, priceAt, refreshPrices } from './elpris';

const API = 'https://api.eloverblik.dk/customerapi/api';
const TZ = 'Europe/Copenhagen'; // the meters' day; the container itself runs in UTC

const HOUR = 3600_000;
const TOKEN_TTL = 23 * HOUR; // valid 24 h
const DETAILS_TTL = 24 * HOUR; // a new name on eloverblik.dk shows within a day
const DATA_TTL = 3 * HOUR; // readings arrive about once a day
const RETRY_AFTER = 60_000; // Energinet asks for a minute's wait after 429/503
const TIMEOUT = 60_000;

const QUICK_WAIT = 150; // a quick answer does not wait longer than this for anything new

const HOUR_DAYS = 31; // how far back the tab gets single hours

// On globalThis, so every copy of this module in the server process shares it.
const store = globalThis.__eloverblik || (globalThis.__eloverblik = {
  token: null, details: null, data: null, pending: null, failedAt: 0, error: null,
});

export function isConfigured() {
  return !!(process.env.ENERGINET_API || '').trim();
}

const fresh = (entry, ttl) => !!entry && Date.now() - entry.at < ttl;

async function call(path, { token, body } = {}) {
  const request = () => fetch(`${API}${path}`, {
    method: body ? 'POST' : 'GET',
    headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    cache: 'no-store',
    signal: AbortSignal.timeout(TIMEOUT),
  });
  let res;
  try {
    res = await request();
  } catch (e) {
    if (e.name === 'TimeoutError') throw new Error('Eloverblik svarer ikke');
    // Eloverblik now and then drops a connection; a second try usually goes through.
    try { res = await request(); } catch { throw new Error('Ingen forbindelse til Eloverblik'); }
  }
  if (!res.ok) {
    const err = new Error(res.status === 401
      ? 'Eloverblik afviser nøglen (ENERGINET_API). Den kan være udløbet'
      : `Eloverblik svarer med fejl ${res.status}`);
    err.status = res.status;
    throw err;
  }
  return (await res.json()).result;
}

async function accessToken() {
  if (!fresh(store.token, TOKEN_TTL)) {
    const value = await call('/token', { token: process.env.ENERGINET_API.trim() });
    store.token = { at: Date.now(), value };
  }
  return store.token.value;
}

// A call with the access token; one that is refused early is replaced once.
async function authed(path, body) {
  try {
    return await call(path, { token: await accessToken(), body });
  } catch (e) {
    if (e.status !== 401) throw e;
    store.token = null;
    return call(path, { token: await accessToken(), body });
  }
}

const pointsBody = (ids) => ({ meteringPoints: { meteringPoint: ids } });

// [{ id, name, area, tariffs: [{ owner, code }] }], ordered by id so a meter keeps its place (and
// colour) when it is renamed. `area` is its spot price area, `tariffs` what it pays per kWh.
async function loadMeters() {
  if (fresh(store.details, DETAILS_TTL)) return store.details.meters;
  const list = await authed('/meteringpoints/meteringpoints?includeAll=false');
  const ids = (list || []).map((m) => String(m.meteringPointId)).sort();
  if (!ids.length) throw new Error('Ingen målere på Eloverblik-kontoen');
  const details = await authed('/meteringpoints/meteringpoint/getdetails', pointsBody(ids));
  const charges = await authed('/meteringpoints/meteringpoint/getcharges', pointsBody(ids))
    .catch((e) => { console.error('Eloverblik, tariffer:', e.message); return null; }); // no prices, but the use
  const byId = (results) => new Map((results || [])
    .filter((r) => r.success && r.result)
    .map((r) => [String(r.result.meteringPointId), r.result]));
  const detailOf = byId(details);
  const chargesOf = byId(charges);
  const meters = ids.map((id, i) => ({
    id,
    name: (detailOf.get(id)?.meteringPointAlias || '').trim() || `Måler ${i + 1}`,
    area: Number(detailOf.get(id)?.postcode) < 5000 ? 'DK2' : 'DK1', // east and west of Storebælt
    tariffs: (chargesOf.get(id)?.tariffs || []).map((t) => ({ owner: t.owner, code: t.priceId })),
  }));
  // Without the tariffs, look them up again with the next load instead of tomorrow.
  store.details = { at: charges ? Date.now() : 0, meters };
  return meters;
}

const dateFmt = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' });
const hourFmt = new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hour: '2-digit', hourCycle: 'h23' });
const localDate = (ms) => dateFmt.format(ms); // "2026-12-13"

function addDays(date, n) {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

const MINUTES = { PT15M: 15, PT1H: 60 };

// Calls add(start ms, local date, kWh) for every reading. A point's time is counted from its
// period's own start, so a day of 23 or 25 hours needs no special case.
function eachReading(result, add) {
  for (const ts of result.MyEnergyData_MarketDocument?.TimeSeries || []) {
    for (const period of ts.Period || []) {
      const start = Date.parse(period.timeInterval.start);
      const minutes = MINUTES[period.resolution];
      for (const point of period.Point || []) {
        const kwh = parseFloat(point['out_Quantity.quantity']);
        if (!Number.isFinite(kwh) || point['out_Quantity.quality'] === 'A02') continue; // A02: no reading
        const i = Number(point.position) - 1;
        if (minutes) {
          const ms = start + i * minutes * 60_000;
          add(ms, localDate(ms), kwh);
        } else {
          add(start, addDays(localDate(start), i), kwh); // P1D and its alias PT1D
        }
      }
    }
  }
}

async function loadSeries(meters, from, to, aggregation) {
  const results = await authed(`/meterdata/gettimeseries/${from}/${to}/${aggregation}`, pointsBody(meters.map((m) => m.id)));
  const byId = new Map((results || []).map((r) => [String(r.id), r]));
  return meters.map(({ id, name }) => {
    const r = byId.get(id);
    if (!r || !r.success) throw new Error(`Eloverblik har ingen data for ${name}${r?.errorText ? ` (${r.errorText})` : ''}`);
    return r;
  });
}

const round = (v) => (v == null ? null : Math.round(v * 1000) / 1000);

async function loadData() {
  const meters = await loadMeters();
  const today = localDate(Date.now());
  const from = `${Number(today.slice(0, 4)) - 1}-01-01`; // Eloverblik gives at most 730 days a call
  const results = await loadSeries(meters, from, today, 'Hour');

  const hours = new Map(); // start of the hour -> { t, d, h, v: kWh per meter, null where it has no reading }
  const through = meters.map(() => null); // the newest day each meter has
  results.forEach((result, m) => eachReading(result, (ms, date, kwh) => {
    const t = Math.floor(ms / HOUR) * HOUR;
    if (!hours.has(t)) hours.set(t, { t, d: date, h: Number(hourFmt.format(t)), v: meters.map(() => null) });
    const { v } = hours.get(t);
    v[m] = (v[m] || 0) + kwh;
    if (!through[m] || date > through[m]) through[m] = date;
  }));
  return { meters, from, through, hours: [...hours.values()].sort((a, b) => a.t - b.t) };
}

// The readings with their cost, as the tab gets them.
function withPrices({ meters, through, hours }, priced) {
  const none = () => meters.map(() => null);
  const firstHour = addDays(localDate(Date.now()), -HOUR_DAYS);
  const days = new Map();
  const shownHours = [];
  for (const { t, d, h, v } of hours) {
    const p = priced ? meters.map((m) => priceAt(m, t, d, h)) : none();
    const c = v.map((kwh, m) => (kwh == null || p[m] == null ? null : kwh * p[m].all));
    if (d >= firstHour) shownHours.push({ d, h, v: v.map(round), c: c.map(round), p: round(p[0]?.all), q: round(p[0]?.tariffs) });
    if (!days.has(d)) days.set(d, { d, v: none(), c: none(), g: 0, unpriced: none() });
    const day = days.get(d);
    v.forEach((kwh, m) => {
      if (kwh == null) return;
      day.v[m] = (day.v[m] || 0) + kwh;
      if (c[m] == null) day.unpriced[m] = true; // the day's cost would be short of an hour
      else { day.c[m] = (day.c[m] || 0) + c[m]; day.g += kwh * p[m].tariffs; }
    });
  }
  return {
    meters: meters.map(({ name }, i) => ({ name, through: through[i] })),
    days: [...days.values()].map(({ d, v, c, g, unpriced }) => ({
      d, v: v.map(round), c: c.map((x, m) => (unpriced[m] ? null : round(x))), g: round(g),
    })),
    hours: shownHours,
    priced,
  };
}

// The price of each hour from the current one to the last one published.
function pricesAhead([meter]) {
  const ahead = [];
  for (let t = Math.floor(Date.now() / HOUR) * HOUR; t <= lastPricedHour(); t += HOUR) {
    const [d, h] = [localDate(t), Number(hourFmt.format(t))];
    const price = priceAt(meter, t, d, h);
    ahead.push({ t, d, h, p: round(price?.all), q: round(price?.tariffs) });
  }
  return ahead;
}

async function readings() {
  if (fresh(store.data, DATA_TTL)) return store.data.value;
  if (Date.now() - store.failedAt >= RETRY_AFTER) {
    // One load at a time, however many screens ask.
    store.pending ||= loadData()
      .then((value) => { store.data = { at: Date.now(), value }; store.error = null; store.failedAt = 0; })
      .catch((e) => { store.failedAt = Date.now(); store.error = e; })
      .finally(() => { store.pending = null; });
    await store.pending;
  }
  if (!store.error && store.data) return store.data.value;
  if (store.data) return { ...store.data.value, stale: true };
  throw store.error;
}

// { meters: [{ name, through }], days: [{ d, v, c, g }], hours: [{ d, h, v, c, p, q }],
//   ahead: [{ t, d, h, p, q }], priced, stale? }:
// v is kWh and c is kr. per meter; g is how much of the day's kr. is tariffs and tax. p is the hour's
// price in kr./kWh and q its tariffs and tax. VAT is included. `ahead` is the hours to come, the
// current one first (t its start in ms). When Eloverblik fails, the last readings are served with
// `stale` set; without prices, c, p and q are null, `ahead` is empty and `priced` false.
//
// Both sources can take many seconds. With `quick` the answer is what is at hand, with
// `refreshing` set when something newer is being fetched meanwhile: ask again without it. Only
// the very first readings after a start are waited for, as there is nothing to show before them.
export async function getConsumption({ quick = false } = {}) {
  let refreshing = false;
  const inTime = async (work) => {
    if (!quick) return true;
    const done = await Promise.race([work.then(() => true), new Promise((r) => { setTimeout(r, QUICK_WAIT, false); })]);
    if (!done) refreshing = true;
    return done;
  };
  const old = store.data?.value;
  const reading = readings();
  const data = !old || await inTime(reading) ? await reading : old;
  const pricing = refreshPrices(data.meters, data.from);
  const priced = await inTime(pricing) ? await pricing : havePrices(data.meters);
  return {
    ...withPrices(data, priced),
    ahead: priced ? pricesAhead(data.meters) : [],
    ...(data.stale ? { stale: true } : {}),
    ...(refreshing ? { refreshing: true } : {}),
  };
}
