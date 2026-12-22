// Server-side: what a kWh costs the household, hour by hour, all in:
//   (spot price + the supplier's markup + the meter's tariffs and electricity tax) + VAT
// The spot price and the tariffs, with the dates they applied, come from Energinet's open data
// (api.energidataservice.dk, no key). Which tariffs a meter pays comes from Eloverblik.
// Subscriptions are per month, not per kWh, and are left out.

const API = 'https://api.energidataservice.dk/dataset';
const TZ = 'Europe/Copenhagen';

const HOUR = 3600_000;
const TARIFF_TTL = 24 * HOUR;
const SPOT_TTL = HOUR;
const SPOT_TTL_DUE = 10 * 60_000; // while tomorrow's prices are on their way
const DUE_WITHIN = 11 * HOUR; // they come around 13, when today has less than this left
const RETRY_AFTER = 60_000; // the open data refuses (429) after a few calls within a minute
const TIMEOUT = 30_000;
const SPOT_SINCE = '2025-10-01'; // the dataset's first day

const VAT = 1.25;
const SUPPLIER_MARKUP = 0; // kr./kWh before VAT: the supplier sells at the spot price

const store = globalThis.__elpris || (globalThis.__elpris = {
  tariffs: null, spot: null, pending: null, failedAt: 0,
});

async function dataset(name, params) {
  const res = await fetch(`${API}/${name}?${new URLSearchParams({ limit: '0', ...params })}`, {
    cache: 'no-store', signal: AbortSignal.timeout(TIMEOUT),
  });
  if (!res.ok) throw new Error(`Energi Data Service svarer med fejl ${res.status}`);
  return (await res.json()).records || [];
}

const tariffKey = ({ owner, code }) => `${owner}|${code}`;

// Map of tariff -> its price periods, for every tariff any of the meters pays.
async function loadTariffs(meters) {
  const wanted = new Map(meters.flatMap((m) => m.tariffs).map((t) => [tariffKey(t), t]));
  const id = [...wanted.keys()].sort().join();
  if (store.tariffs?.id === id && Date.now() - store.tariffs.at < TARIFF_TTL) return;
  const rows = await dataset('DatahubPricelist', {
    filter: JSON.stringify({
      ChargeType: ['D03'],
      GLN_Number: [...new Set([...wanted.values()].map((t) => t.owner))],
      ChargeTypeCode: [...new Set([...wanted.values()].map((t) => t.code))],
    }),
    sort: 'ValidFrom desc', // so the first period that fits is the newest
  });
  const periods = new Map([...wanted.keys()].map((key) => [key, []]));
  for (const r of rows) {
    periods.get(tariffKey({ owner: r.GLN_Number, code: r.ChargeTypeCode }))?.push({
      from: r.ValidFrom.slice(0, 10), // Danish dates; `to` is the first day it no longer applies
      to: r.ValidTo ? r.ValidTo.slice(0, 10) : '9999',
      vat: r.VATClass === 'D02' ? VAT : 1,
      // One price for the whole day, or one for each hour of it.
      prices: Array.from({ length: 24 }, (_, h) => r[`Price${h + 1}`] ?? r.Price1),
    });
  }
  store.tariffs = { at: Date.now(), id, periods };
}

// Map of hour (ms) -> kr./kWh before tax, the mean of its four quarters. Prices are final once
// published, so only the newest days are asked for again.
async function loadSpot(area, wanted) {
  const from = wanted < SPOT_SINCE ? SPOT_SINCE : wanted;
  const old = store.spot?.area === area && store.spot.from <= from ? store.spot : null;
  const ttl = old && old.last - Date.now() < DUE_WITHIN ? SPOT_TTL_DUE : SPOT_TTL;
  if (old && Date.now() - old.at < ttl) return;
  const start = old ? new Date(old.last - 24 * HOUR).toISOString().slice(0, 10) : from;
  const rows = await dataset('DayAheadPrices', {
    start, // a Danish date
    filter: JSON.stringify({ PriceArea: [area] }),
    columns: 'TimeUTC,DayAheadPriceDKK',
  });
  if (!rows.length) throw new Error('Energi Data Service har ingen spotpriser');
  const sums = new Map();
  for (const r of rows) {
    if (r.DayAheadPriceDKK == null) continue;
    const t = Math.floor(Date.parse(`${r.TimeUTC}Z`) / HOUR) * HOUR;
    const s = sums.get(t) || { sum: 0, n: 0 };
    s.sum += r.DayAheadPriceDKK; s.n += 1;
    sums.set(t, s);
  }
  const prices = new Map(old?.prices);
  for (const [t, { sum, n }] of sums) prices.set(t, sum / n / 1000); // kr. per MWh -> per kWh
  store.spot = { at: Date.now(), area, from: old ? old.from : from, last: Math.max(...prices.keys()), prices };
}

// Brings the prices up to date for the meters back to `from`. Returns false when that failed
// and there is nothing from before to use.
export async function refreshPrices(meters, from) {
  if (!meters.length || meters.some((m) => !m.tariffs.length)) return false;
  if (Date.now() - store.failedAt >= RETRY_AFTER) {
    store.pending ||= (async () => { await loadTariffs(meters); await loadSpot(meters[0].area, from); })()
      .then(() => { store.failedAt = 0; })
      .catch((e) => { store.failedAt = Date.now(); console.error('Elpriser:', e.message || e); })
      .finally(() => { store.pending = null; });
    await store.pending;
  }
  return !!(store.tariffs && store.spot);
}

// Whether there are prices to use, also while newer ones are on their way.
export const havePrices = (meters) => !!(store.tariffs && store.spot) && meters.length > 0 && meters.every((m) => m.tariffs.length);

// The last hour (ms) with a price: the end of today, or of tomorrow once those are out.
export const lastPricedHour = () => store.spot.last;

// { all, tariffs } in kr./kWh, VAT included, for the hour that starts at `ms` (local `date`, hour
// `h`): the whole price, and the part of it that is tariffs and tax. Null when a part is unknown,
// so a missing tariff never makes the power look cheap.
export function priceAt(meter, ms, date, h) {
  const spot = store.spot.prices.get(ms);
  if (spot == null) return null;
  let tariffs = 0;
  for (const t of meter.tariffs) {
    const period = (store.tariffs.periods.get(tariffKey(t)) || []).find((p) => p.from <= date && date < p.to);
    if (!period) return null;
    tariffs += period.prices[h] * period.vat;
  }
  return { all: (spot + SUPPLIER_MARKUP) * VAT + tariffs, tariffs };
}
