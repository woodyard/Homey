// A heating room's day for the chart on its Varme card: how warm it was, what the target was
// and how much heat it asked for. Minutes are Copenhagen wall-clock minutes from midnight.
// The server turns Insights entries into series of [minute, value]; the card adds what is live
// and what the schedule says about the rest of the day.

const stampFmt = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Europe/Copenhagen', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
});

/** Copenhagen date and minute of the day: { date: 'YYYY-MM-DD', min }. */
export function localStamp(t) {
  const [date, time] = stampFmt.format(new Date(t)).split(' ');
  const [h, m] = time.split(':').map(Number);
  return { date, min: h * 60 + m };
}

const stamped = (entries) => entries
  .map((e) => ({ ...localStamp(e.t), ms: new Date(e.t).getTime(), v: e.v }))
  .sort((a, b) => a.ms - b.ms);

/** The day's entries of a number log as [[min, value]]. */
export function numberSeries(entries, date) {
  const out = [];
  for (const e of stamped(entries)) {
    // The hour that comes twice when summer time ends is drawn once.
    if (e.date === date && (!out.length || e.min > out[out.length - 1][0])) out.push([e.min, Math.round(e.v * 10) / 10]);
  }
  return out;
}

/** [[min, value]] with only the changes kept. */
function changes(series) {
  return series.filter(([, v], i) => i === 0 || v !== series[i - 1][1]);
}

/**
 * The day's targets as steps. Homey averages a log over 5 minutes, so the entry in which the
 * target changed holds a value that was never set (20.6 between 20 and 22): the new target
 * starts there. A change in the newest entry can still be such an average, so it waits for the
 * next one; until then the card's live target shows it.
 */
export function targetSteps(entries, date) {
  const series = numberSeries(entries, date);
  const out = [];
  let from = null;
  series.forEach(([min, v], i) => {
    const next = series[i + 1];
    const between = i > 0 && next && v !== series[i - 1][1] && v !== next[1];
    if (between) { from = from ?? min; return; }
    if (i > 0 && !next && v !== series[i - 1][1]) return;
    out.push([from ?? min, v]);
    from = null;
  });
  return changes(out);
}

/**
 * The share of a plug room's radiators that were on, 0-100, as steps. One list of entries per
 * plug. A boolean log holds only the changes, so the state at midnight is the last change before
 * it, or the opposite of the day's first.
 */
export function plugSteps(plugs, date) {
  const states = plugs.map((entries) => {
    const all = stamped(entries);
    const today = all.filter((e) => e.date === date);
    const before = all.filter((e) => e.date < date).pop();
    return { on: before ? before.v : (today.length > 0 && !today[0].v), today };
  });
  const share = () => Math.round((states.filter((s) => s.on).length / states.length) * 100);
  const out = [[0, share()]];
  states.flatMap((s) => s.today.map((e) => ({ s, e }))).sort((a, b) => a.e.ms - b.e.ms)
    .forEach(({ s, e }) => {
      s.on = e.v;
      if (out[out.length - 1][0] === e.min) out[out.length - 1][1] = share();
      else out.push([e.min, share()]);
    });
  return changes(out);
}

const WINDOW_MIN_MS = 60000; // room_heating.js leaves the heating alone for the first minute

/**
 * When a window was open today: [[from, to]] in minutes, `to` null while it still is. One list of
 * entries per contact sensor; one open window is enough. Openings under a minute (someone going
 * through a door) are left out: the heating does not react to them either.
 */
export function windowSpans(contacts, date) {
  const open = new Set();
  const spans = [];
  contacts.flatMap((entries, i) => stamped(entries).map((e) => ({ i, e }))).sort((a, b) => a.e.ms - b.e.ms)
    .forEach(({ i, e }) => {
      const was = open.size > 0;
      if (e.v) open.add(i); else open.delete(i);
      if (!was && open.size) spans.push({ from: e, to: null });
      else if (was && !open.size) spans[spans.length - 1].to = e;
    });
  return spans
    .filter(({ from, to }) => !to || (to.date >= date && to.ms - from.ms >= WINDOW_MIN_MS))
    .map(({ from, to }) => [from.date < date ? 0 : from.min, to && to.min]);
}

/**
 * windowSpans() as [{ start, end }] up to now. The log is read some minutes apart, so the sensors
 * say how it is now: open (null = not known) and, in epoch ms, since when it is open or closed.
 */
export function windowRuns(spans, { date, nowMin, open, since }) {
  const changed = () => {
    const s = since != null ? localStamp(since) : null;
    return !s ? nowMin : s.date < date ? 0 : Math.min(nowMin, s.min);
  };
  const list = (spans || []).map(([start, to]) => ({
    start, end: Math.min(nowMin, to ?? (open === false ? Math.max(start, changed()) : nowMin)), ongoing: to == null,
  }));
  if (open && !list.some((r) => r.ongoing)) list.push({ start: changed(), end: nowMin });
  return list.filter((r) => r.end > r.start).map(({ start, end }) => ({ start, end }));
}

/** The value of steps [[min, value]] at `min` (null before the first). */
export function stepAt(steps, min) {
  let v = null;
  for (const [m, value] of steps || []) {
    if (m > min) break;
    v = value;
  }
  return v;
}

/** The temperature at `min`, between the two nearest readings. */
export function tempAt(series, min) {
  if (!series.length || min < series[0][0] || min > series[series.length - 1][0]) return null;
  const i = series.findIndex(([m]) => m >= min);
  const [m1, v1] = series[i];
  if (m1 === min || i === 0) return v1;
  const [m0, v0] = series[i - 1];
  return v0 + ((v1 - v0) * (min - m0)) / (m1 - m0);
}

/**
 * The temperature as a smooth curve to draw: sensors report in steps of 0.1°, which makes a slow
 * change a staircase. Each point becomes a weighted mean of the half hour on either side of it;
 * near the ends the window shrinks evenly, so the curve still ends at the temperature now.
 */
export function smoothSeries(series, reach = 30) {
  if (series.length < 3) return series;
  const first = series[0][0];
  const last = series[series.length - 1][0];
  return series.map(([min]) => {
    const half = Math.min(reach, min - first, last - min);
    let sum = 0;
    let weight = 0;
    for (const [m, v] of series) {
      const d = Math.abs(m - min);
      if (d > half) continue;
      const w = Math.exp(-0.5 * (d / (reach / 2.5)) ** 2);
      sum += v * w;
      weight += w;
    }
    return [min, sum / weight];
  });
}

const ACTIVITY_GAP = 10; // minutes: room_heating.js joins periods with a shorter pause
const STATUS_STALE = 15; // minutes: the script runs every 5

/**
 * When the room was in use today: { since, until, runs: [{ start, end }] }, known from `since` to
 * `until`, or null when nothing is known. `activity` is the room's field in HeatingStatus, in
 * minutes since the epoch; updatedAt: when it was published; active: is the room in use now?
 */
export function activeRuns(activity, { date, nowMin, updatedAt, active, now = Date.now() }) {
  if (!activity || !Array.isArray(activity.spans)) return null;
  const today = (t) => {
    const s = localStamp(t * 60000);
    return s.date < date ? 0 : s.date > date ? nowMin : Math.min(nowMin, s.min);
  };
  const fresh = updatedAt != null && now - updatedAt < STATUS_STALE * 60000;
  const since = today(activity.since);
  const until = fresh ? nowMin : updatedAt != null ? today(updatedAt / 60000) : since;
  if (until <= since) return null;
  const list = activity.spans.map(([from, to]) => ({ start: today(from), end: today(to) })).filter((r) => r.end > 0 && r.end > r.start);
  // The script's last run is some minutes old: the card knows what has happened since.
  const last = list[list.length - 1];
  if (fresh && active) {
    if (last && nowMin - last.end < ACTIVITY_GAP) last.end = nowMin;
    else list.push({ start: nowMin - 1, end: nowMin });
  }
  return { since, until, runs: list };
}

// Heat demand in five steps of colour; 0 is no heat.
export const DEMAND_LEVELS = 5;
export const demandLevel = (v) => (v > 0 ? Math.min(DEMAND_LEVELS, Math.ceil(v / (100 / DEMAND_LEVELS))) : 0);

// Steps to runs [{ start, end, value }] up to `end`, equal neighbours joined.
function runs(steps, end) {
  const out = [];
  steps.forEach(([start, value], i) => {
    const stop = Math.min(end, i + 1 < steps.length ? steps[i + 1][0] : end);
    if (stop <= start) return;
    const last = out[out.length - 1];
    if (last && last.value === value && last.end === start) last.end = stop;
    else out.push({ start, end: stop, value });
  });
  return out;
}

/**
 * Everything the chart draws.
 * history: { temp, target, demand } from the API (null while loading; a series is null when
 *   its log could not be read, and `target` is null in a plug room, which has no such log)
 * live: { temp, target } now; hold: the minute a Boost / Pause / manual target runs out
 *   (null when the schedule runs); paused: there is no target until then
 */
export function heatingDay({ history, slots, nowMin, live, hold = null, paused = false }) {
  const past = (series) => (series || []).filter(([m]) => m < nowMin);
  const temp = past(history && history.temp);
  if (temp.length && live.temp != null) temp.push([nowMin, live.temp]);

  const plan = slots.map((s) => [s.start, s.target]);
  const logged = !!(history && history.target && history.target.length);
  const pastTarget = runs(logged ? past(history.target) : plan, nowMin);

  const from = hold != null ? Math.min(1440, Math.max(nowMin, hold)) : nowMin;
  const ahead = [];
  if (from > nowMin && !paused && live.target != null) ahead.push([nowMin, live.target]);
  else if (from > nowMin) ahead.push([nowMin, null]);
  slots.forEach((s) => { if (s.end > from) ahead.push([Math.max(s.start, from), s.target]); });
  const nextTarget = runs(ahead, 1440).filter((r) => r.value != null);

  const steps = past(history && history.demand);
  const bands = runs(steps.map(([m, v]) => [m, demandLevel(v)]), nowMin);

  // What the scale has to hold. A target far below the rest (a pause sets 5°) runs out of the
  // chart instead of flattening it.
  const base = [...temp.map(([, v]) => v), ...slots.map((s) => s.target)];
  const range = [Math.min(...base), Math.max(...base, ...[...pastTarget, ...nextTarget].map((r) => r.value))];
  return { temp, curve: smoothSeries(temp), pastTarget, nextTarget, bands, logged, range };
}

/**
 * The one scale of all the rooms' charts, so that they can be compared: 14.5 to 24.5°, which holds
 * every plan (15 to 22.5°) and an ordinary day, or more when a room has been outside it.
 * ranges: [lowest, highest] per room, from heatingDay()
 */
export function dayScale(ranges) {
  return {
    yMin: Math.min(14.5, ...ranges.map(([lo]) => Math.floor(lo) - 0.5)),
    yMax: Math.max(24.5, ...ranges.map(([, hi]) => Math.ceil(hi) + 0.5)),
  };
}
