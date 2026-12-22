'use client';

// Strøm: electricity use per meter from Eloverblik and what it cost, by the hour, the day or the
// month. One row per hour/day/month, newest first: the use to the left (the meters stacked), the
// price of a kWh to the right. A tap on a row opens its figures per meter. Below it, the month or
// the year is held up against the one a year before. Priser looks the other way: the price of each
// hour from now on, as far as the prices are out. The tab opens on Dag with what the server has at
// hand; newer readings and prices come in after that.

import { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Zap } from 'lucide-react';
import { clamp, cx, Empty, ErrorBox } from './ui';
import styles from './EnergyTab.module.css';

const VIEWS = [['prices', 'Priser'], ['day', 'Dag'], ['month', 'Måned'], ['year', 'År']];
const RELOAD_MS = 60 * 60 * 1000; // for a screen that stays on; the server has its own cache
const PRICE_RETRY_MS = 70 * 1000; // prices missing: the server tries again after a minute
const BACK_AFTER_MS = 10 * 60 * 1000; // back in the app after longer than this: load again
const HOUR_MS = 60 * 60 * 1000;
const TYPICAL_DAYS = 30;
const HIGH_PRICE = 3; // kr./kWh: from here the price is drawn in red
const FORECAST_DAYS = 5; // fewer days than this say too little about the rest

const COLORS = ['var(--meter-1)', 'var(--meter-2)'];
const meterColor = (i) => COLORS[i] || 'var(--faint)';

// ---------- dates ("2026-12-13") and numbers ----------

// Noon UTC is the same date everywhere the dashboard is used.
const asDate = (d) => new Date(`${d}T12:00:00Z`);
const fmtDate = (d, opts) => asDate(d).toLocaleDateString('da-DK', { timeZone: 'UTC', ...opts });
const capital = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const dayNo = (d) => Number(d.slice(8));
const daysInMonth = (month) => new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).getUTCDate();
const monthDay = (month, n) => `${month}-${String(n).padStart(2, '0')}`;
const yearBefore = (d) => `${Number(d.slice(0, 4)) - 1}${d.slice(4)}`;

const fmtLongDay = (d) => capital(fmtDate(d, { weekday: 'long', day: 'numeric', month: 'long' }));
const fmtDay = (d) => fmtDate(d, { day: 'numeric', month: 'long' });
const fmtMonth = (m) => capital(fmtDate(`${m}-01`, { month: 'long', year: 'numeric' }));
const fmtShortMonth = (m) => capital(fmtDate(`${m}-01`, { month: 'short' }).replace('.', '').slice(0, 3));

const fixed = (v, digits) => v.toLocaleString('da-DK', { minimumFractionDigits: digits, maximumFractionDigits: digits });
const fmtKwh = (v) => fixed(v, v >= 100 ? 0 : v >= 10 ? 1 : 2);
const fmtKr = (v) => `${fixed(v, Math.abs(v) >= 100 ? 0 : 2)} kr.`;

// Adds up rows of { v: [kWh per meter] }. A meter without any reading stays null.
function sumRows(rows, count) {
  return Array.from({ length: count }, (_, m) => rows.reduce((sum, { v }) => (v[m] == null ? sum : (sum || 0) + v[m]), null));
}
const total = (v) => v.reduce((a, b) => a + (b || 0), 0);

// The same for { c: [kr. per meter] }, but null as soon as one reading lacks its cost: a sum that
// is short of a day would look like a cheap month.
function sumCost(rows, count) {
  return Array.from({ length: count }, (_, m) => {
    const read = rows.filter(({ v }) => v[m] != null);
    return read.length && read.every(({ c }) => c[m] != null) ? read.reduce((sum, { c }) => sum + c[m], 0) : null;
  });
}

const allPriced = (v, c) => v.some((x) => x != null) && v.every((x, m) => x == null || c[m] != null);

// Days added up: { v, c, p, q }, where p is what a kWh cost on average (the dear hours count by how
// much was used in them) and q the tariffs and tax in it.
function addUp(rows, count) {
  const [v, c] = [sumRows(rows, count), sumCost(rows, count)];
  const kwh = total(v);
  const known = kwh > 0 && allPriced(v, c);
  return { v, c, p: known ? total(c) / kwh : null, q: known ? rows.reduce((sum, { g }) => sum + g, 0) / kwh : null };
}

// ---------- what each view shows ----------

const groupBy = (rows, keyOf) => rows.reduce((map, x) => {
  const key = keyOf(x);
  if (!map.has(key)) map.set(key, []);
  map.get(key).push(x);
  return map;
}, new Map());

// Everything the tab needs to know about the data, once per load.
function buildIndex({ meters, days, hours }) {
  // The last day every meter has: what comes after it is only part of the use.
  const through = meters.map((m) => m.through).filter(Boolean).sort()[0] || '';
  const complete = days.filter((x) => x.d <= through);
  const recent = complete.slice(-TYPICAL_DAYS);
  const byMonth = groupBy(complete, (x) => x.d.slice(0, 7));
  const byYear = groupBy(complete, (x) => x.d.slice(0, 4));
  const hoursByDay = groupBy(hours.filter((x) => x.d <= through), (x) => x.d);
  return {
    meters,
    byMonth,
    byYear,
    hoursByDay,
    typical: sumRows(recent, meters.length).map((v) => (v == null ? null : v / recent.length)),
    pages: { day: [...hoursByDay.keys()], month: [...byMonth.keys()], year: [...byYear.keys()] },
  };
}

// This period's use day by day against the same period a year before, both added up as they go:
// { now, then: [kWh so far], rest: [kWh so far, if the rest goes the same way], ... }.
function buildCompare(rows, before, length, names) {
  const whole = (x) => x.v.every((v) => v != null);
  if (before.length < rows.length || !rows.every(whole) || !before.every(whole)) return null;
  const addedUp = (list) => { let sum = 0; return list.map((x) => (sum += total(x.v))); };
  const now = addedUp(rows);
  const then = addedUp(before);
  const at = rows.length - 1;
  if (!(then[at] > 0)) return null;
  const ratio = now[at] / then[at];
  const rest = rows.length >= FORECAST_DAYS && before.length >= length && rows.length < length
    ? then.slice(at).map((sum) => now[at] + (sum - then[at]) * ratio) : null;
  return { now, then, rest, at, length, dates: before.map((x) => x.d), ...names };
}

// One page: { title, scope, unit, rows, sum, note(m, kWh), compare }, the rows newest first as
// { key, tick, label, v, c, p, q }: kWh and kr. per meter, price and its tariffs in kr./kWh.
function buildPage(index, view, page) {
  const n = index.meters.length;

  if (view === 'day') {
    const hours = index.hoursByDay.get(page);
    const [v, c] = [sumRows(hours, n), sumCost(hours, n)];
    return {
      title: capital(fmtDate(page, { weekday: 'short', day: 'numeric', month: 'long' })),
      scope: 'Hele døgnet',
      unit: 'Kl.',
      rows: hours.map((x, i) => ({ ...x, key: i, tick: String(x.h).padStart(2, '0'), label: `Kl. ${x.h}–${x.h + 1}` })).reverse(),
      sum: { v, c, p: allPriced(v, c) && total(v) > 0 ? total(c) / total(v) : null },
      // The last 30 days' average, to tell a big day from a small one.
      note: (m) => `normalt ${fmtKwh(m == null ? total(index.typical) : index.typical[m] || 0)}`,
    };
  }

  if (view === 'month') {
    const days = index.byMonth.get(page);
    const length = daysInMonth(page);
    const last = days[days.length - 1].d;
    return {
      title: fmtMonth(page),
      scope: days.length === length ? 'Hele måneden' : `${dayNo(days[0].d)}.–${fmtDay(last)}`,
      unit: 'Dato',
      rows: days.map((x) => ({ key: x.d, tick: `${dayNo(x.d)}.`, label: fmtLongDay(x.d), ...addUp([x], n) })).reverse(),
      sum: addUp(days, n),
      note: (m, kwh) => `${fmtKwh(kwh / days.length)} pr. dag`,
      compare: buildCompare(days, index.byMonth.get(yearBefore(page)) || [], length, {
        nowName: fmtMonth(page),
        thenName: fmtMonth(yearBefore(page)),
        ticks: [1, 5, 10, 15, 20, 25, 30].filter((d) => d <= length).map((d) => ({ i: d - 1, text: String(d) })),
      }),
    };
  }

  const days = index.byYear.get(page);
  const months = [...index.byMonth.keys()].filter((m) => m.startsWith(page));
  const wholeMonths = months.filter((m) => index.byMonth.get(m).length === daysInMonth(m));
  const inWhole = sumRows(wholeMonths.flatMap((m) => index.byMonth.get(m)), n);
  const last = days[days.length - 1].d;
  const before = index.byYear.get(yearBefore(page)) || [];
  return {
    title: page,
    scope: last.endsWith('-12-31') ? 'Hele året' : `Til og med ${fmtDay(last)}`,
    unit: 'Md.',
    rows: months.map((m) => {
      const of = index.byMonth.get(m);
      const until = wholeMonths.includes(m) ? '' : ` til og med ${dayNo(of[of.length - 1].d)}.`;
      return { key: m, tick: fmtShortMonth(m), label: `${fmtMonth(m)}${until}`, ...addUp(of, n) };
    }).reverse(),
    sum: addUp(days, n),
    note: (m) => (wholeMonths.length ? `${fmtKwh((m == null ? total(inWhole) : inWhole[m] || 0) / wholeMonths.length)} pr. md.` : ' '),
    compare: buildCompare(days, before, before.length, {
      nowName: page,
      thenName: yearBefore(page),
      ticks: ['01', '04', '07', '10'].map((m) => ({
        i: before.findIndex((x) => x.d.slice(5) === `${m}-01`), text: fmtDate(`${page}-${m}-01`, { month: 'short' }),
      })).filter((t) => t.i >= 0),
    }),
  };
}

// ---------- rows ----------

const share = (part, whole) => `${clamp(whole > 0 ? (part / whole) * 100 : 0, 0, 100)}%`;

function Rows({ page, meters, priced, picked, onPick }) {
  const maxUse = Math.max(...page.rows.map((r) => total(r.v)));
  const maxPrice = Math.max(...page.rows.map((r) => r.p || 0));
  return (
    <div className={cx(styles.rows, !priced && styles.unpriced)}>
      <div className={styles.rowHead} aria-hidden="true">
        <span>kWh</span><span /><span className={styles.tick}>{page.unit}</span>
        {priced && <><span /><span className={styles.num}>kr./kWh</span></>}
      </div>
      {page.rows.map((row) => {
        const kwh = total(row.v);
        const open = picked === row.key;
        return (
          <div key={row.key} className={cx(open && styles.open)}>
            <button
              type="button" className={styles.row} aria-expanded={open} onClick={() => onPick(open ? null : row.key)}
              aria-label={`${row.label}: ${fmtKwh(kwh)} kWh${row.p == null ? '' : `, ${fmtKr(row.p)} pr. kWh`}`}
            >
              <span>{fmtKwh(kwh)}</span>
              <span className={cx(styles.track, styles.trackUse)}>
                {/* Grows out from the middle, the first meter nearest to it. */}
                {row.v.map((v, m) => v > 0 && <i key={m} style={{ width: share(v, maxUse), background: meterColor(m) }} />)}
              </span>
              <span className={styles.tick}>{row.tick}</span>
              {priced && (
                <>
                  <PriceBar row={row} max={maxPrice} />
                  <span className={styles.num}>{row.p == null ? '—' : fixed(row.p, 2)}</span>
                </>
              )}
            </button>
            {open && (
              <div className={styles.detail}>
                <b>{row.label}</b>
                {meters.map((meter, m) => (
                  <div key={m} className={styles.detailLine}>
                    <span><i className={styles.dot} style={{ background: meterColor(m) }} />{meter.name}</span>
                    <span>{row.v[m] == null ? 'ingen måling' : `${fmtKwh(row.v[m])} kWh`}</span>
                    <span>{row.c[m] == null ? '' : fmtKr(row.c[m])}</span>
                  </div>
                ))}
                {meters.length > 1 && (
                  <div className={cx(styles.detailLine, styles.detailSum)}>
                    <span>I alt</span><span>{fmtKwh(kwh)} kWh</span><span>{allPriced(row.v, row.c) ? fmtKr(total(row.c)) : ''}</span>
                  </div>
                )}
                {row.p != null && <PriceSplit row={row} />}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

const Legend = () => (
  <div className={styles.legend}>
    <span><i className={cx(styles.dot, styles.price)} />Pris</span>
    <span><i className={cx(styles.dot, styles.priceHigh)} />{HIGH_PRICE} kr. og derover</span>
    <span><i className={cx(styles.dot, styles.keyTariffs)} />Heraf tariffer og afgift</span>
  </div>
);

const PriceBar = ({ row, max }) => (
  <span className={styles.track}>
    {row.p > 0 && (
      <i className={cx(styles.price, row.p >= HIGH_PRICE && styles.priceHigh)} style={{ width: share(row.p, max) }}>
        <i style={{ width: share(row.q, row.p) }} />
      </i>
    )}
  </span>
);

const PriceSplit = ({ row }) => <p>En kWh: {fmtKr(row.p - row.q)} for strømmen og {fmtKr(row.q)} i tariffer og afgift</p>;

// ---------- prices to come ----------

const dateInDenmark = (ms) => new Date(ms).toLocaleDateString('en-CA', { timeZone: 'Europe/Copenhagen' });

function Prices({ ahead }) {
  const [now, setNow] = useState(() => Date.now());
  const [picked, setPicked] = useState(null);
  useEffect(() => {
    const tick = () => setNow(Date.now());
    const iv = setInterval(tick, 30 * 1000);
    document.addEventListener('visibilitychange', tick); // a phone's timers stand still in the pocket
    return () => { clearInterval(iv); document.removeEventListener('visibilitychange', tick); };
  }, []);

  const rows = ahead.filter((x) => x.t + HOUR_MS > now);
  const known = rows.filter((x) => x.p != null);
  if (!known.length) return <Empty icon={Zap}>Elpriserne kan ikke hentes lige nu. Siden prøver selv igen.</Empty>;

  const today = dateInDenmark(now);
  const isNow = (x) => x.t <= now;
  const dayName = (d) => (d === today ? 'i dag' : 'i morgen');
  const hour = (x) => `${x.h}–${x.h + 1}`;
  const max = Math.max(...known.map((x) => x.p));
  const least = known.reduce((a, b) => (b.p < a.p ? b : a));
  const most = known.reduce((a, b) => (b.p > a.p ? b : a));
  const figure = (name, x) => (
    <div className={styles.figure}>
      <span className={styles.figureName}><span>{name}</span></span>
      <span className={styles.figureValue}>{x ? fixed(x.p, 2) : '—'}<small> kr.</small></span>
      <span className={styles.figureNote}>{x ? `${dayName(x.d)} ${hour(x)}` : 'ingen pris'}</span>
    </div>
  );

  return (
    <div className={cx('hd-card', styles.card)}>
      <div className={styles.scope}>Hvad en kWh koster fra nu af</div>
      <div className={styles.figures}>
        {figure('Nu', known.find(isNow))}
        {figure('Billigst', least)}
        {figure('Dyrest', most)}
      </div>
      <div className={cx(styles.rows, styles.ahead)}>
        {[...groupBy(rows, (x) => x.d)].map(([d, hours]) => (
          <div key={d}>
            <h2 className={styles.dayHead}>{capital(dayName(d))} <small>{fmtDate(d, { weekday: 'long', day: 'numeric', month: 'long' })}</small></h2>
            <div className={styles.rowHead} aria-hidden="true">
              <span className={styles.tick}>Kl.</span><span /><span className={styles.num}>kr./kWh</span>
            </div>
            {hours.map((x) => {
              const open = picked === x.t;
              return (
                <div key={x.t} className={cx(open && styles.open)}>
                  <button
                    type="button" className={styles.row} aria-expanded={open} onClick={() => setPicked(open ? null : x.t)}
                    aria-label={`Kl. ${hour(x)}: ${x.p == null ? 'ingen pris' : `${fmtKr(x.p)} pr. kWh`}`}
                  >
                    <span className={cx(styles.tick, isNow(x) && styles.now)}>{isNow(x) ? 'Nu' : String(x.h).padStart(2, '0')}</span>
                    <PriceBar row={x} max={max} />
                    <span className={styles.num}>{x.p == null ? '—' : fixed(x.p, 2)}</span>
                  </button>
                  {open && (
                    <div className={styles.detail}>
                      <b>{capital(dayName(x.d))} kl. {hour(x)}</b>
                      {x.p != null && <PriceSplit row={x} />}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        ))}
      </div>
      {rows[rows.length - 1].d === today && <p className={styles.paid}>Priserne for i morgen kommer normalt ca. kl. 13.</p>}
      <Legend />
    </div>
  );
}

// ---------- comparison with last year ----------

function niceStep(max) {
  const raw = max / 3;
  const pow = 10 ** Math.floor(Math.log10(raw));
  return [1, 2, 2.5, 5, 10].map((f) => f * pow).find((s) => s >= raw);
}

function Compare({ data }) {
  const { now, then, rest, at, length, dates, nowName, thenName, ticks } = data;
  const wrapRef = useRef(null);
  // Drawn in real pixels (viewBox = rendered width) so labels stay 11px on a phone too.
  const [W, setW] = useState(0);
  const [picked, setPicked] = useState(null);
  useEffect(() => {
    const node = wrapRef.current;
    const update = () => setW(Math.round(node.clientWidth));
    update();
    const observer = new ResizeObserver(update);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  const H = Math.round(clamp(W * 0.42, 150, 260));
  const margin = { left: 42, right: 8, top: 10, bottom: 22 };
  const end = Math.max(length, then.length) - 1;
  const max = Math.max(now[at], then[then.length - 1], rest ? rest[rest.length - 1] : 0);
  const step = niceStep(max);
  const top = Math.ceil(max / step) * step;
  const x = (i) => margin.left + (W - margin.left - margin.right) * (i / Math.max(1, end));
  const y = (v) => margin.top + (H - margin.top - margin.bottom) * (1 - v / top);
  const line = (values, from = 0) => values.map((v, i) => `${i ? 'L' : 'M'} ${x(from + i).toFixed(1)} ${y(v).toFixed(1)}`).join(' ');

  // The figures below the heading are for the last day measured, or the day pointed at.
  const i = picked ?? at;
  const nowAt = i <= at ? now[i] : rest?.[i - at];
  const diff = Math.round((now[at] / then[at] - 1) * 100);
  const move = (by) => setPicked(clamp(i + by, 0, (rest ? at + rest.length : now.length) - 1));
  const last = rest ? at + rest.length - 1 : at;

  function onPointer(e) {
    const box = e.currentTarget.getBoundingClientRect();
    setPicked(clamp(Math.round(((e.clientX - box.left - margin.left) / (W - margin.left - margin.right)) * end), 0, last));
  }

  return (
    <div className={cx('hd-card', styles.card)}>
      <h2 className={styles.compareTitle}>Sammenligning</h2>
      <p className={styles.compareText}>
        <b>{diff === 0 ? 'Samme forbrug' : `${Math.abs(diff)} % ${diff > 0 ? 'mere' : 'mindre'}`}</b> {diff === 0 ? 'som' : 'end'} på samme tid sidste år
        {rest && <>. Forventet i alt: <b>{fmtKwh(rest[rest.length - 1])} kWh</b> mod {fmtKwh(then[then.length - 1])}</>}
      </p>
      <div className={styles.compareKey} aria-live="polite">
        <span>Til og med {fmtDay(dates[i])}:</span>
        <span><i className={cx(styles.lineKey, i > at && styles.lineKeyRest)} />{nowName} <b>{fmtKwh(nowAt)}</b>{i > at && ' (forventet)'}</span>
        <span><i className={cx(styles.lineKey, styles.lineKeyThen)} />{thenName} <b>{fmtKwh(then[i])}</b></span>
      </div>
      <div
        ref={wrapRef} className={styles.chart} tabIndex={0} role="group" aria-label="Forbrug lagt sammen dag for dag, i kWh. Vælg en dag med venstre og højre pil"
        onKeyDown={(e) => {
          const by = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
          if (e.key === 'Escape') setPicked(null);
          if (by) { e.preventDefault(); move(by); }
        }}
      >
        {W > 0 && (
          <svg
            viewBox={`0 0 ${W} ${H}`} width={W} height={H} aria-hidden="true" onPointerDown={onPointer}
            onPointerMove={(e) => { if (e.pointerType === 'mouse') onPointer(e); }}
            onPointerLeave={(e) => { if (e.pointerType === 'mouse') setPicked(null); }}
          >
            {Array.from({ length: Math.round(top / step) + 1 }, (_, k) => k * step).map((t) => (
              <g key={t}>
                <line x1={margin.left} x2={W - margin.right} y1={y(t)} y2={y(t)} className={t === 0 ? styles.base : styles.grid} />
                <text x={margin.left - 8} y={y(t) + 4} textAnchor="end" className={styles.axis}>{t.toLocaleString('da-DK')}</text>
              </g>
            ))}
            {ticks.map((t) => <text key={t.i} x={x(t.i)} y={H - 5} textAnchor={t.i === 0 ? 'start' : 'middle'} className={styles.axis}>{t.text}</text>)}
            <path d={`${line(now)} L ${x(at)} ${y(0)} L ${x(0)} ${y(0)} Z`} className={styles.area} />
            <path d={line(then)} className={cx(styles.curve, styles.curveThen)} />
            {rest && <path d={line(rest, at)} className={cx(styles.curve, styles.curveRest)} />}
            <path d={line(now)} className={styles.curve} />
            {picked != null && <line x1={x(i)} x2={x(i)} y1={margin.top} y2={y(0)} className={styles.cross} />}
            <circle cx={x(i)} cy={y(then[i])} r={4} className={cx(styles.point, styles.pointThen)} />
            <circle cx={x(i)} cy={y(nowAt)} r={4} className={styles.point} />
          </svg>
        )}
      </div>
    </div>
  );
}

// ---------- tab ----------

function Figure({ name, color, kwh, kr, note, main }) {
  return (
    <div className={cx(styles.figure, main && styles.figureMain)}>
      <span className={styles.figureName}>
        {color && <i className={styles.dot} style={{ background: color }} />}
        <span>{name}</span>
      </span>
      <span className={styles.figureValue}>{kwh == null ? '—' : fmtKwh(kwh)}<small> kWh</small></span>
      <span className={styles.figureNote}>{kwh == null ? 'ingen måling' : note}</span>
      {kr != null && <span className={styles.figureCost}>{fmtKr(kr)}</span>}
    </div>
  );
}

// "Målt til og med søndag 13. december", per meter when one is behind the other.
function throughText(meters) {
  const day = (d) => (d ? fmtDate(d, { weekday: 'long', day: 'numeric', month: 'long' }) : 'intet endnu');
  if (meters.every((m) => m.through === meters[0].through)) return `Målt til og med ${day(meters[0].through)}`;
  return `Målt til og med: ${meters.map((m) => `${m.name} ${day(m.through)}`).join(' · ')}`;
}

const STEP_LABELS = { day: ['Dagen før', 'Dagen efter'], month: ['Måneden før', 'Måneden efter'], year: ['Året før', 'Året efter'] };

const NO_PAGES = [];

let lastData = null; // shown at once when the tab is opened again

function Loading({ children }) {
  return <div className={cx('hd-skeleton', styles.skeleton)} role="status"><Zap size={22} />{children}</div>;
}

export default function EnergyTab() {
  const [data, setData] = useState(lastData);
  const [error, setError] = useState('');
  const [view, setView] = useState('day');
  const [page, setPage] = useState({}); // view -> the page picked; none = the newest
  const [picked, setPicked] = useState(null); // the open row

  useEffect(() => {
    let cancelled = false;
    let retry = null;
    let asked = 0;
    // quick: what the server has now. When it is fetching something newer, that is waited for next.
    async function load(quick) {
      clearTimeout(retry);
      asked = Date.now();
      try {
        const r = await fetch(`/api/energy${quick ? '?quick=1' : ''}`);
        const json = await r.json();
        if (!r.ok) throw new Error(json.error || 'Kunne ikke hente elforbruget');
        if (cancelled) return;
        lastData = json;
        setData(json); setError('');
        if (json.refreshing) load(false);
        else if (!json.priced) retry = setTimeout(load, PRICE_RETRY_MS, false);
      } catch (e) {
        if (cancelled) return;
        setError(String(e.message || e));
        setData((prev) => prev && { ...prev, refreshing: false });
      }
    }
    load(true);
    const iv = setInterval(load, RELOAD_MS, false);
    const onVisible = () => { if (document.visibilityState === 'visible' && Date.now() - asked > BACK_AFTER_MS) load(true); };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      cancelled = true;
      clearInterval(iv);
      clearTimeout(retry);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, []);

  const index = useMemo(() => (data ? buildIndex(data) : null), [data]);
  const pages = index?.pages[view] || NO_PAGES; // Priser has none
  const ahead = view === 'prices';
  const at = pages.includes(page[view]) ? pages.indexOf(page[view]) : pages.length - 1;
  const shown = useMemo(() => (index && pages[at] ? buildPage(index, view, pages[at]) : null), [index, view, pages, at]);

  function pickView(next) {
    setView(next);
    setPicked(null);
  }

  function turn(by) {
    setPage((prev) => ({ ...prev, [view]: pages[at + by] }));
    setPicked(null);
  }

  const sum = shown?.sum;
  const priced = !!shown && shown.rows.some((r) => r.p != null);
  const kwh = sum && (sum.v.every((v) => v == null) ? null : total(sum.v));

  return (
    <section className={styles.tab}>
      <div className={cx('hd-seg', styles.views)} role="group" aria-label="Visning">
        {VIEWS.map(([key, label]) => (
          <button key={key} type="button" aria-pressed={view === key} onClick={() => pickView(key)}>{label}</button>
        ))}
      </div>

      {error && <ErrorBox style={{ margin: 0 }}>{error}</ErrorBox>}
      {!data && !error && <Loading>Henter elforbruget…</Loading>}
      {data && ahead && (data.refreshing && !data.ahead.some((x) => x.p != null && x.t + HOUR_MS > Date.now())
        ? <Loading>Henter elpriserne…</Loading> : <Prices ahead={data.ahead} />)}
      {data && !shown && !ahead && <Empty icon={Zap}>Ingen målinger endnu.</Empty>}

      {shown && (
        <div className={cx('hd-card', styles.card)}>
          <div className={styles.head}>
            <button type="button" className="hd-icon-btn" onClick={() => turn(-1)} disabled={at <= 0} aria-label={STEP_LABELS[view][0]}>
              <ChevronLeft size={18} />
            </button>
            <h2 className={styles.title}>{shown.title}</h2>
            <button type="button" className="hd-icon-btn" onClick={() => turn(1)} disabled={at >= pages.length - 1} aria-label={STEP_LABELS[view][1]}>
              <ChevronRight size={18} />
            </button>
          </div>

          <div aria-live="polite">
            <div className={styles.scope}>{shown.scope}</div>
            <div className={styles.figures}>
              <Figure main name="I alt" kwh={kwh} kr={allPriced(sum.v, sum.c) ? total(sum.c) : null} note={shown.note(null, kwh)} />
              {index.meters.map((meter, m) => (
                <Figure key={m} name={meter.name} color={meterColor(m)} kwh={sum.v[m]} kr={sum.c[m]} note={shown.note(m, sum.v[m])} />
              ))}
            </div>
            {sum.p != null && <p className={styles.paid}>En kWh kostede i snit <b>{fmtKr(sum.p)}</b></p>}
          </div>

          <Rows page={shown} meters={index.meters} priced={priced} picked={picked} onPick={setPicked} />

          {priced && <Legend />}
        </div>
      )}

      {shown?.compare && <Compare key={`${view} ${pages[at]}`} data={shown.compare} />}

      {data && (
        <p className={styles.foot}>
          {!ahead && `${throughText(data.meters)}. Tallene kommer fra Eloverblik et par dage forsinket.`}
          {!ahead && data.stale && ' Eloverblik svarer ikke lige nu, så det er de senest hentede.'}
          {data.priced
            ? ' Prisen er spotpris plus nettarif, afgift og moms. Abonnementer er ikke med.'
            : !ahead && (data.refreshing ? ' Henter elpriserne…' : ' Elpriserne kan ikke hentes lige nu.')}
          {data.priced && shown?.rows.some((r) => r.p == null) && ' Priserne går tilbage til oktober 2025.'}
        </p>
      )}
    </section>
  );
}
