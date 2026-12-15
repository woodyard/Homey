// Server-side client for Energinet's Eloverblik customer API: electricity use per metering point.
//   1. ENERGINET_API (the token made on eloverblik.dk, valid a year) -> data access token (24 h)
//   2. the metering points and their details (the name given on eloverblik.dk is in the details only)
//   3. time series per day (14 months) and per hour (the last month)
// Energinet asks for at most one new access token a day and few calls, so everything is kept in
// memory. The metering points are looked up at run time: no id, address or name belongs in the code.

const API = 'https://api.eloverblik.dk/customerapi/api';
const TZ = 'Europe/Copenhagen'; // the meters' day; the container itself runs in UTC

const HOUR = 3600_000;
const TOKEN_TTL = 23 * HOUR; // valid 24 h
const DETAILS_TTL = 24 * HOUR; // a new name on eloverblik.dk shows within a day
const DATA_TTL = 3 * HOUR; // readings arrive about once a day
const RETRY_AFTER = 60_000; // Energinet asks for a minute's wait after 429/503
const TIMEOUT = 60_000;

// 12 whole months plus the current one, and one more for the first days of a month, when the
// month before still lacks its last days. Also gives last year's days to compare with.
const MONTHS_BACK = 13;
const HOUR_DAYS = 31;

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

// [{ id, name }], ordered by id so a meter keeps its place (and colour) when it is renamed.
async function loadMeters() {
  if (fresh(store.details, DETAILS_TTL)) return store.details.meters;
  const list = await authed('/meteringpoints/meteringpoints?includeAll=false');
  const ids = (list || []).map((m) => String(m.meteringPointId)).sort();
  if (!ids.length) throw new Error('Ingen målere på Eloverblik-kontoen');
  const details = await authed('/meteringpoints/meteringpoint/getdetails', pointsBody(ids));
  const alias = new Map((details || [])
    .filter((d) => d.success && d.result)
    .map((d) => [String(d.result.meteringPointId), (d.result.meteringPointAlias || '').trim()]));
  const meters = ids.map((id, i) => ({ id, name: alias.get(id) || `Måler ${i + 1}` }));
  store.details = { at: Date.now(), meters };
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

function monthsBefore(date, n) {
  const [y, m] = date.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1 - n, 1)).toISOString().slice(0, 10);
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
  const daily = await loadSeries(meters, monthsBefore(today, MONTHS_BACK), today, 'Day');
  const hourly = await loadSeries(meters, addDays(today, -HOUR_DAYS), today, 'Hour');

  const days = new Map(); // date -> kWh per meter, null where that meter has no reading yet
  const hours = new Map(); // start of the hour -> { d, h, v }
  const through = meters.map(() => null); // the newest day each meter has
  daily.forEach((result, m) => eachReading(result, (ms, date, kwh) => {
    if (!days.has(date)) days.set(date, meters.map(() => null));
    const v = days.get(date);
    v[m] = (v[m] || 0) + kwh;
    if (!through[m] || date > through[m]) through[m] = date;
  }));
  hourly.forEach((result, m) => eachReading(result, (ms, date, kwh) => {
    const t = Math.floor(ms / HOUR) * HOUR;
    if (!hours.has(t)) hours.set(t, { d: date, h: Number(hourFmt.format(t)), v: meters.map(() => null) });
    const { v } = hours.get(t);
    v[m] = (v[m] || 0) + kwh;
  }));

  return {
    meters: meters.map(({ name }, i) => ({ name, through: through[i] })),
    days: [...days].sort(([a], [b]) => a.localeCompare(b)).map(([d, v]) => ({ d, v: v.map(round) })),
    hours: [...hours].sort(([a], [b]) => a - b).map(([, x]) => ({ ...x, v: x.v.map(round) })),
  };
}

// { meters: [{ name, through }], days: [{ d, v }], hours: [{ d, h, v }], stale? }, where v holds
// one kWh value per meter. When Eloverblik fails, the last data is served with `stale` set.
export async function getConsumption() {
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
