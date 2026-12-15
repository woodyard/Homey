// Room-heating config, mirrored from the Homey script "room_heating_config.js".
// Used by the Heating tab. Keep in sync when the script's
// config changes.

// Heating rooms. tado valves expose full thermostat data; Clara is a smart-plug
// room (radiator plugs + a temperature sensor). `code` is the room's prefix in Homey's
// flow names ("ST - Heating Boost").
export const HEATING_ROOMS = [
  { key: 'Stue', code: 'ST', label: 'Stue', zone: 'Stue / Spisestue', thermostatId: '2ca14bef-8a28-43cc-af70-0d0611f5281f', manualDuration: 90 },
  { key: 'Sovevaerelse', code: 'SV', label: 'Soveværelse', zone: 'Soveværelse', thermostatId: '439be454-0e4e-4835-b51c-a83a1d78e9f1', manualDuration: 90 },
  { key: 'Oliver', code: 'O', label: 'Olivers værelse', zone: 'Olivers værelse', thermostatId: 'eee3d502-3cac-41b6-8c02-a55ad2380e77', manualDuration: 90 },
  // staging mirrors heating.staging: C Radiator 1 alone near the target, both after escalateAfter min below it.
  { key: 'Clara', code: 'C', label: 'Claras værelse', zone: 'Claras værelse', plugIds: ['bd2ddb09-f0f8-49be-8d3e-011d65a9fdd1', '577bbf99-0934-4495-85b6-c80747ab617d'], manualDuration: 90, targetFlow: 'C - Heating Target', staging: { escalateAfter: 30 } },
];

// Target range of the +/- buttons, for valves and plug rooms alike.
export const TARGET_MIN = 5;
export const TARGET_MAX = 25;

// `label` is what the button says; `flow` is the action's word in the Homey flow's name.
export const HEATING_ACTIONS = [
  { key: 'boost', label: 'Boost', flow: 'Boost', match: /boost/i },
  { key: 'pause', label: 'Pause', flow: 'Pause', match: /pause/i },
  { key: 'reset', label: 'Nulstil', flow: 'Reset', match: /cancel|reset|resume/i },
];

export const HM = (t) => { const [h, m] = t.split(':').map(Number); return h * 60 + m; };

// Schedules mirrored from room_heating_config.js.
// Slot = [start, end, target, name, offset?, timeout?]. offset/timeout default to the
// room's `def` / `timeout` (inactivityOffset / inactivityTimeout from the config).
// `friday` replaces weekday on a Friday. `evening` is the config's earlyEvening;
// `lateEvening` runs when tomorrow is no school day, if it differs. The config's `holiday`
// is the same as `weekend` in every room, so holidays use `weekend` here.
// `extraHolidays`: days off in this room only, on top of SCHOOL_HOLIDAYS.
export const HEATING_SCHEDULES = {
  Stue: { def: 0, timeout: 90,
    weekday: [['00:00', '04:00', 21, 'Night'], ['04:00', '07:00', 22.5, 'Morning'], ['07:00', '22:00', 22, 'Day', 1]],
    weekend: [['00:00', '05:00', 21, 'Night'], ['05:00', '08:30', 22.5, 'Morning'], ['08:30', '22:00', 22, 'Day', 1]],
    evening: ['22:00', '23:59', 22, 'Evening', 1, 60] },
  Sovevaerelse: { def: 1, timeout: 30,
    weekday: [['00:00', '07:00', 15, 'Night', 0], ['07:00', '19:00', 20, 'Day', 1, 60]],
    weekend: [['00:00', '09:00', 15, 'Night', 0], ['09:00', '19:00', 20, 'Day', 1, 60]],
    evening: ['19:00', '23:59', 15, 'Evening', 0] },
  Oliver: { def: 1, timeout: 30,
    weekday: [['00:00', '08:00', 20, 'Night', 0], ['08:00', '13:00', 22, 'School', 2, 15], ['13:00', '21:00', 22, 'Day', 2, 60]],
    weekend: [['00:00', '08:00', 20, 'Night', 0], ['08:00', '21:00', 22, 'Day', 2, 60]],
    evening: ['21:00', '23:59', 20, 'Evening', 1] },
  Clara: { def: 2, timeout: 30,
    extraHolidays: [['2026-12-15', '2027-01-04']], // home from efterskole for Christmas
    weekday: [['00:00', '14:00', 17, 'Efterskole', 0], ['14:00', '20:00', 21, 'Day', 4]],
    friday: [['00:00', '14:00', 17, 'Efterskole', 0], ['14:00', '21:00', 22, 'Day', 2]],
    weekend: [['00:00', '08:00', 20, 'Night', 0], ['08:00', '21:00', 22, 'Day', 2]],
    evening: ['20:00', '23:59', 20, 'Evening', 3],
    lateEvening: ['21:00', '23:59', 20, 'Evening', 0] },
};

// Mirrors schoolHolidays (inclusive dates) and publicHolidaysFixed from room_heating_config.js.
const SCHOOL_HOLIDAYS = [
  ['2026-10-12', '2026-10-16'], ['2026-12-21', '2027-01-01'], ['2027-02-15', '2027-02-19'],
  ['2027-03-22', '2027-03-29'], ['2027-05-07', '2027-05-07'], ['2027-06-26', '2027-08-08'],
];
const PUBLIC_HOLIDAYS_FIXED = ['01-01', '06-05', '12-24', '12-25', '12-26', '12-31'];
// Skærtorsdag, langfredag, 2. påskedag, Kristi himmelfartsdag, 2. pinsedag: days from Easter Sunday.
const EASTER_OFFSETS = [-3, -2, 1, 39, 50];

const DAY_MS = 86400000;
const dateFmt = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Copenhagen', year: 'numeric', month: '2-digit', day: '2-digit' });

/** The calendar date in Copenhagen at `ms`, as 'YYYY-MM-DD'. */
export const isoDate = (ms) => dateFmt.format(new Date(ms));
// Whole dates are handled as UTC midnights, so the arithmetic has no summer time in it.
const dateMs = (iso) => Date.parse(`${iso}T00:00:00Z`);

/** Easter Sunday as a UTC midnight (Gregorian, anonymous algorithm, as in room_heating.js). */
function easterMs(year) {
  const a = year % 19, b = Math.floor(year / 100), c = year % 100;
  const d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30, i = Math.floor(c / 4), k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
  const n = h + l - 7 * m + 114;
  return Date.UTC(year, Math.floor(n / 31) - 1, (n % 31) + 1);
}

/** Is a date a day without school in this room? Mirrors noSchoolReason in room_heating.js. */
function isDayOff(roomKey, iso) {
  const ms = dateMs(iso);
  const day = new Date(ms).getUTCDay();
  if (day === 0 || day === 6) return true;
  const ranges = [...SCHOOL_HOLIDAYS, ...((HEATING_SCHEDULES[roomKey] || {}).extraHolidays || [])];
  if (ranges.some(([from, to]) => iso >= from && iso <= to)) return true;
  if (PUBLIC_HOLIDAYS_FIXED.includes(iso.slice(5))) return true;
  return EASTER_OFFSETS.includes(Math.round((ms - easterMs(Number(iso.slice(0, 4)))) / DAY_MS));
}

// Which schedules a room follows today: { day (0 = Sunday), off, offTomorrow }. The room's
// HeatingStatus entry (`sc`) knows today best, the SchoolHoliday switch included, but only if
// the script has run since midnight; otherwise, and for tomorrow, the dates above decide.
export function heatingDayType(roomKey, sc = null, now = Date.now()) {
  const today = isoDate(now);
  const live = sc && sc.scheduleType && sc.updatedAt && isoDate(sc.updatedAt) === today;
  return {
    day: new Date(dateMs(today)).getUTCDay(),
    off: live ? sc.scheduleType !== 'School Day' : isDayOff(roomKey, today),
    offTomorrow: isDayOff(roomKey, new Date(dateMs(today) + DAY_MS).toISOString().slice(0, 10)),
  };
}

// Resolve a room's full-day schedule into ordered, gap-free, NON-OVERLAPPING slots:
// [{ start, end, target, name, offset, timeout }] with start<end in minutes (end ≤ 1440).
// Slots in the config may overlap (e.g. Clara's Day 08–21 vs Evening 20–23:59); the
// room_heating script picks the FIRST matching slot (evening is appended last), so
// overlaps are resolved with that same priority. With no school tomorrow the late evening
// runs; as in the script, the day's last slot then runs on to where that evening starts.
// The second argument is the result of heatingDayType.
export function heatingDaySlots(roomKey, { day, off, offTomorrow }) {
  const sc = HEATING_SCHEDULES[roomKey];
  if (!sc) return [];
  const evening = (offTomorrow && sc.lateEvening) || sc.evening;
  const raw = [...(off ? sc.weekend : (day === 5 && sc.friday) || sc.weekday)];
  const last = raw[raw.length - 1];
  if (offTomorrow && HM(evening[0]) > HM(last[1])) raw[raw.length - 1] = [last[0], evening[0], ...last.slice(2)];
  raw.push(evening);
  const prio = raw.map((s) => {
    const start = HM(s[0]);
    let end = HM(s[1]);
    if (end <= start || end === 1439) end = 1440;
    return {
      start, end, target: s[2], name: s[3],
      offset: s[4] != null ? s[4] : sc.def,
      timeout: s[5] != null ? s[5] : sc.timeout,
    };
  });
  const bounds = [...new Set(prio.flatMap((s) => [s.start, s.end]).concat([0, 1440]))]
    .filter((b) => b >= 0 && b <= 1440)
    .sort((a, b) => a - b);
  const segs = [];
  for (let i = 0; i < bounds.length - 1; i++) {
    const a = bounds[i];
    const b = bounds[i + 1];
    if (b <= a) continue;
    const mid = (a + b) / 2;
    const win = prio.find((s) => mid >= s.start && mid < s.end);
    if (!win) continue;
    const last = segs[segs.length - 1];
    if (last && last.src === win && last.end === a) last.end = b;
    else segs.push({ start: a, end: b, target: win.target, name: win.name, offset: win.offset, timeout: win.timeout, src: win });
  }
  return segs.map(({ src, ...s }) => s);
}

/**
 * The minute until which an empty room stays at its lowered target: the end of `slot`, and of the
 * slots right after it that lower to the same temperature.
 */
export function loweredUntil(slots, slot) {
  let end = slot.end;
  for (const s of slots) {
    if (s.start === end && s.offset > 0 && s.target - s.offset === slot.target - slot.offset) end = s.end;
  }
  return end;
}

// The slot of `slots` (heatingDaySlots) that is active at `nowMin`.
export function heatingSlot(slots, nowMin) {
  return slots.find((s) => nowMin >= s.start && nowMin < s.end) || null;
}

// The Homey flow behind a room's Boost / Pause / Reset. The flows are named
// "<room code> - Heating <action>" ("ST - Heating Boost"), so the name decides. Only when no
// flow has that name does a flow picked by hand (`mapping`, "<room key>:<action key>" → flow
// id) or a guess from the room's name step in.
export function heatFlowFor(room, action, flows, mapping = {}) {
  const name = `${room.code} - Heating ${action.flow}`.toLowerCase();
  const exact = flows.find((f) => f.name.trim().toLowerCase() === name);
  if (exact) return exact;
  const picked = mapping[`${room.key}:${action.key}`];
  return (picked && flows.find((f) => f.id === picked)) || guessHeatFlow(room, action, flows);
}

// Best-guess the Homey flow for a room + action by name-token scoring.
export function guessHeatFlow(room, action, flows) {
  const tokens = [room.label, ...room.label.split(/\s+/), room.key].map((s) => s.toLowerCase());
  let best = null;
  let bestScore = 0;
  for (const f of flows) {
    const n = f.name.toLowerCase();
    if (!action.match.test(n)) continue;
    let score = 0;
    for (const t of tokens) if (t && n.includes(t)) score += t.length;
    if (score > bestScore) { bestScore = score; best = f; }
  }
  return bestScore > 0 ? best : null;
}
