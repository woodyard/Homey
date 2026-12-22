// The car's details, from the Logic text variable "CarStatus". The HomeyScript "bmw-data"
// ("BMW Car/car_status.js", run by the flow "Car - Status") copies them from the BMW app every
// 5 minutes and when the lock, battery or charging changes: { publishedAt, cars, data: { name:
// [value, time the car reported it] } }.
//
// The device's own capabilities are live, this is up to 5 minutes behind. So the capabilities
// decide whether something is open, locked or charging, and this only says which door, how
// fast and so on. Where the two disagree the detail is left out.
//
// The car reports a closed sunroof, but it has none: sunroof and sunroofTilt are not used.

export const CAR_STATUS_VAR = 'CarStatus';
const MAX_AGE = 16 * 60000; // three missed runs: the script has stopped, so show nothing from it
const LOW_TYRE_KPA = 30; // 0.3 bar under what BMW recommends

const isOpen = (v) => /^(true|open|intermediate)$/i.test(String(v));

const DOORS = [
  ['doorDriver', 'førerdør'], ['doorPassenger', 'passagerdør'],
  ['doorRearDriver', 'bagdør i førersiden'], ['doorRearPassenger', 'bagdør i passagersiden'],
  ['trunk', 'bagklap'], ['hood', 'motorhjelm'],
];
const WINDOWS = [
  ['windowDriver', 'førerrude'], ['windowPassenger', 'passagerrude'],
  ['windowRearDriver', 'bagrude i førersiden'], ['windowRearPassenger', 'bagrude i passagersiden'],
];
const TYRES = [
  ['FL', 'Venstre for', 'venstre forhjul'], ['FR', 'Højre for', 'højre forhjul'],
  ['RL', 'Venstre bag', 'venstre baghjul'], ['RR', 'Højre bag', 'højre baghjul'],
];

/** What the car card can add to the device's capabilities, or null when there is nothing fresh. */
export function carDetails(status, caps, now) {
  if (!status || status.schema !== 1 || !status.data || !(now - status.publishedAt < MAX_AGE)) return null;
  const get = (name) => (Array.isArray(status.data[name]) ? status.data[name][0] : undefined);
  const at = (name) => (Array.isArray(status.data[name]) ? status.data[name][1] : null) || 0;
  const number = (name) => (typeof get(name) === 'number' ? get(name) : null);
  const names = (list) => list.filter(([name]) => isOpen(get(name))).map(([, label]) => label);

  const tyres = TYRES.map(([id, label, wheel]) => {
    const kpa = number(`tyre${id}`);
    const target = number(`tyreTarget${id}`);
    return {
      id, label, wheel,
      bar: kpa > 0 ? kpa / 100 : null,
      target: target > 0 ? target / 100 : null,
      low: kpa > 0 && target > 0 && target - kpa >= LOW_TYRE_KPA,
    };
  });

  // Plugged in or not: whichever of the two keys the car sent last. Null: it has sent neither.
  const plugName = at('plugged') > at('plug') ? 'plugged' : 'plug';
  const plugText = String(get(plugName)).toUpperCase();
  const plugged = /^(TRUE|CONNECTED)$/.test(plugText) ? true : /^(FALSE|DISCONNECTED)$/.test(plugText) ? false : null;

  // The app calls every status with "charging" in it charging, also paused and failed
  const live = caps.ev_charging_state === 'plugged_in_charging';
  const word = String(get('chargeStatus') || '').toUpperCase();
  const paused = live && word === 'CHARGINGPAUSED';
  const failed = live && word === 'CHARGINGERROR';
  const charging = live && !paused && !failed;
  const minutesName = at('chargeMinutesFull') > at('chargeMinutes') ? 'chargeMinutesFull' : 'chargeMinutes';
  const minutes = number(minutesName);
  const doneAt = charging && minutes > 0 ? at(minutesName) + minutes * 60000 : null;
  const watt = charging ? number('chargePower') : null;
  const target = number('chargeTarget');

  const locked = caps.alarm_generic === false;
  const alarm = String(get('alarm') || '');
  const armed = /^doors/i.test(alarm) ? true : /^unarmed$/i.test(alarm) ? false : null;
  const full = number('batteryMaxKwh');
  const battery = typeof caps.measure_battery === 'number' ? caps.measure_battery : null;
  return {
    tyres: tyres.some((t) => t.bar != null) ? tyres : null,
    openDoors: caps.door_state_capability === 'OPEN' ? names(DOORS) : [],
    openWindows: /^(OPEN|INTERMEDIATE)$/.test(caps.window_state_capability) ? names(WINDOWS) : [],
    // An armed alarm on an unlocked car is an old reading
    armed: armed === true && !locked ? null : armed,
    plugged, paused, failed, charging,
    full: !live && plugged === true && word === 'CHARGINGENDED',
    doneAt: doneAt > now ? doneAt : null,
    kw: watt > 0 ? watt / 1000 : null,
    target: target > 0 ? target : null,
    kwh: full > 0 && battery != null ? { now: (full * battery) / 100, full } : null,
    warmingBattery: /^(on|active|heating)$/i.test(String(get('batteryPrecondition') || '')),
    serviceKm: number('serviceKm') > 0 ? number('serviceKm') : null,
    heardAt: Math.max(0, ...Object.keys(status.data).map(at)) || null,
  };
}
