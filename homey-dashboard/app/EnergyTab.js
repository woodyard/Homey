'use client';

// Strøm: electricity use per meter from Eloverblik, by the hour, the day or the month. One bar per
// hour/day/month with the meters stacked. The figures above the chart are its legend and its
// readout in one: they show the whole period, or the bar that is tapped or pointed at.

import { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Zap } from 'lucide-react';
import { clamp, cx, Empty, ErrorBox } from './ui';
import styles from './EnergyTab.module.css';

const VIEWS = [['day', 'Dag'], ['month', 'Måned'], ['year', 'År']];
const VIEW_KEY = 'homey-energy-view-v1';
const RELOAD_MS = 60 * 60 * 1000; // for a screen that stays on; the server has its own cache
const TYPICAL_DAYS = 30;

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
const monthName = (month) => fmtDate(`${month}-01`, { month: 'long' });

const fmtLongDay = (d) => capital(fmtDate(d, { weekday: 'long', day: 'numeric', month: 'long' }));
const fmtMonth = (m) => capital(fmtDate(`${m}-01`, { month: 'long', year: 'numeric' }));

function fmtKwh(v) {
  const digits = v >= 100 ? 0 : v >= 10 ? 1 : 2;
  return v.toLocaleString('da-DK', { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

// Adds up rows of { v: [kWh per meter] }. A meter without any reading stays null.
function sumRows(rows, count) {
  return Array.from({ length: count }, (_, m) => rows.reduce((sum, { v }) => (v[m] == null ? sum : (sum || 0) + v[m]), null));
}
const total = (v) => v.reduce((a, b) => a + (b || 0), 0);

// ---------- what each view shows ----------

// Everything the tab needs to know about the data, once per load.
function buildIndex({ meters, days, hours }) {
  const byDay = new Map(days.map((x) => [x.d, x]));
  const byMonth = new Map();
  for (const x of days) {
    const key = x.d.slice(0, 7);
    if (!byMonth.has(key)) byMonth.set(key, []);
    byMonth.get(key).push(x);
  }
  const hoursByDay = new Map();
  for (const x of hours) {
    if (!hoursByDay.has(x.d)) hoursByDay.set(x.d, []);
    hoursByDay.get(x.d).push(x);
  }
  // The last day every meter has: what comes after it is only part of the use.
  const through = meters.map((m) => m.through).filter(Boolean).sort()[0] || null;
  const complete = days.filter((x) => x.d <= through);
  const wholeMonths = [...byMonth.keys()].filter((m) => byMonth.get(m).length === daysInMonth(m) && monthDay(m, daysInMonth(m)) <= through);
  const recent = complete.slice(-TYPICAL_DAYS);
  return {
    meters,
    through,
    byDay,
    byMonth,
    hoursByDay,
    typical: sumRows(recent, meters.length).map((v) => (v == null ? null : v / recent.length)),
    pages: {
      day: [...hoursByDay.keys()].filter((d) => d <= through),
      month: [...byMonth.keys()].filter((m) => `${m}-01` <= through),
      year: ['year'],
    },
    yearMonths: wholeMonths.slice(-12),
  };
}

// The bars of one page: { title, whole, bars: [{ key, tick, label, v }], note(m, kWh), compare }.
function buildPage(index, view, page) {
  const n = index.meters.length;
  const none = index.meters.map(() => null);

  if (view === 'day') {
    return {
      title: capital(fmtDate(page, { weekday: 'short', day: 'numeric', month: 'long' })),
      whole: 'Hele døgnet',
      bars: index.hoursByDay.get(page).map(({ h, v }, i) => ({
        key: i, tick: h % 6 === 0 ? String(h).padStart(2, '0') : null, label: `Kl. ${h}–${h + 1}`, v,
      })),
      // The last 30 days' average, to tell a big day from a small one.
      note: (m) => `normalt ${fmtKwh(m == null ? total(index.typical) : index.typical[m] || 0)}`,
    };
  }

  if (view === 'month') {
    const rows = index.byMonth.get(page).filter((x) => x.d <= index.through);
    const last = dayNo(rows[rows.length - 1].d);
    const length = daysInMonth(page);
    const prevYear = `${Number(page.slice(0, 4)) - 1}${page.slice(4)}`;
    const before = (index.byMonth.get(prevYear) || []).filter((x) => rows.some((r) => r.d.slice(8) === x.d.slice(8)));
    return {
      title: fmtMonth(page),
      whole: rows.length === length ? 'Hele måneden' : `${dayNo(rows[0].d)}.–${last}. ${monthName(page)}`,
      bars: Array.from({ length }, (_, i) => {
        const d = monthDay(page, i + 1);
        const tick = i === 0 || ((i + 1) % 5 === 0) ? String(i + 1) : null;
        return { key: d, tick, label: fmtLongDay(d), v: d <= index.through ? index.byDay.get(d)?.v || none : none };
      }),
      note: (m, kwh) => `${fmtKwh(kwh / rows.length)} pr. dag`,
      compare: before.length === rows.length
        ? { whole: rows.length === length, now: total(sumRows(rows, n)), then: total(sumRows(before, n)) } : null,
    };
  }

  const months = index.yearMonths;
  const short = (m) => fmtDate(`${m}-01`, { month: 'short' }).replace('.', '').slice(0, 3);
  return {
    title: months.length ? `${capital(short(months[0]))}. ${months[0].slice(0, 4)} – ${short(months[months.length - 1])}. ${months[months.length - 1].slice(0, 4)}` : '',
    whole: months.length === 12 ? 'Hele året' : `${months.length} måneder`,
    bars: months.map((m) => ({ key: m, tick: short(m), label: fmtMonth(m), v: sumRows(index.byMonth.get(m), n) })),
    note: (m, kwh) => `${fmtKwh(kwh / months.length)} pr. md.`,
  };
}

// ---------- chart ----------

function niceStep(max) {
  const raw = max / 4;
  const pow = 10 ** Math.floor(Math.log10(raw));
  return [1, 2, 2.5, 5, 10].map((f) => f * pow).find((s) => s >= raw);
}

// A bar segment, its top corners rounded when it is the top of the stack.
function segmentPath(x, y, w, h, rounded) {
  const r = rounded ? Math.min(4, w / 2, h) : 0;
  return `M ${x} ${y + h} V ${y + r} Q ${x} ${y} ${x + r} ${y} H ${x + w - r} Q ${x + w} ${y} ${x + w} ${y + r} V ${y + h} Z`;
}

function UsageChart({ bars, active, onHover, onPick, label }) {
  const wrapRef = useRef(null);
  // Draw in real pixels (viewBox = rendered width) so labels stay 11px on a phone too.
  const [W, setW] = useState(0);
  useEffect(() => {
    const node = wrapRef.current;
    const update = () => setW(Math.round(node.clientWidth));
    update();
    const observer = new ResizeObserver(update);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  const H = Math.round(clamp(W * 0.5, 210, 320));
  const margin = { left: 34, right: 2, top: 12, bottom: 24 };
  const max = Math.max(0, ...bars.map((b) => total(b.v)));
  const step = max > 0 ? niceStep(max) : 1;
  const top = Math.max(step, Math.ceil(max / step) * step);
  const ticks = Array.from({ length: Math.round(top / step) + 1 }, (_, i) => i * step);
  const plotH = H - margin.top - margin.bottom;
  const y = (v) => margin.top + plotH * (1 - v / top);
  const slot = (W - margin.left - margin.right) / Math.max(1, bars.length);
  const barW = Math.min(24, Math.max(3, slot - Math.max(2, slot * 0.28)));

  function onKeyDown(e) {
    const move = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
    if (e.key === 'Escape') onPick(null);
    if (!move || !bars.length) return;
    e.preventDefault();
    onPick(active == null ? (move > 0 ? 0 : bars.length - 1) : clamp(active + move, 0, bars.length - 1));
  }

  return (
    <div
      ref={wrapRef} className={styles.chart} tabIndex={0} role="group" onKeyDown={onKeyDown}
      aria-label={`${label}. Vælg en søjle med venstre og højre pil`}
    >
      {W > 0 && (
        <svg viewBox={`0 0 ${W} ${H}`} width={W} height={H} aria-hidden="true" onPointerLeave={() => onHover(null)}>
          {ticks.map((t) => (
            <g key={t}>
              <line x1={margin.left} x2={W - margin.right} y1={y(t)} y2={y(t)} className={t === 0 ? styles.base : styles.grid} />
              <text x={margin.left - 8} y={y(t) + 4} textAnchor="end" className={styles.axis}>
                {t.toLocaleString('da-DK', { maximumFractionDigits: 2 })}
              </text>
            </g>
          ))}
          {bars.map((bar, i) => {
            const x = margin.left + slot * i + (slot - barW) / 2;
            const used = bar.v.map((v, m) => ({ v, m })).filter(({ v }) => v > 0);
            let sum = 0;
            return (
              <g key={bar.key} className={cx(styles.bar, active != null && active !== i && styles.barDim)}>
                {used.map(({ v, m }, k) => {
                  const bottom = y(sum) - (k ? 2 : 0); // 2px of card between the meters
                  sum += v;
                  const h = Math.max(1, bottom - y(sum));
                  return <path key={m} d={segmentPath(x, bottom - h, barW, h, k === used.length - 1)} style={{ fill: meterColor(m) }} />;
                })}
              </g>
            );
          })}
          {bars.map((bar, i) => bar.tick && (
            <text key={bar.key} x={margin.left + slot * (i + 0.5)} y={H - 6} textAnchor="middle" className={styles.axis}>{bar.tick}</text>
          ))}
          {/* The whole column is the target, not the thin bar. A finger taps; a mouse also hovers. */}
          {bars.map((bar, i) => (
            <rect
              key={bar.key} x={margin.left + slot * i} y={0} width={slot} height={H} fill="transparent" className={styles.hit}
              onPointerEnter={(e) => { if (e.pointerType === 'mouse') onHover(i); }}
              onClick={() => onPick(i)}
            />
          ))}
        </svg>
      )}
    </div>
  );
}

// ---------- tab ----------

function Figure({ name, color, kwh, note, main }) {
  return (
    <div className={cx(styles.figure, main && styles.figureMain)}>
      <span className={styles.figureName}>
        {color && <i className={styles.dot} style={{ background: color }} />}
        <span>{name}</span>
      </span>
      <span className={styles.figureValue}>{kwh == null ? '—' : fmtKwh(kwh)}<small> kWh</small></span>
      <span className={styles.figureNote}>{kwh == null ? 'ingen måling' : note}</span>
    </div>
  );
}

// "Målt til og med søndag 13. december", per meter when one is behind the other.
function throughText(meters) {
  const day = (d) => (d ? fmtDate(d, { weekday: 'long', day: 'numeric', month: 'long' }) : 'intet endnu');
  if (meters.every((m) => m.through === meters[0].through)) return `Målt til og med ${day(meters[0].through)}`;
  return `Målt til og med: ${meters.map((m) => `${m.name} ${day(m.through)}`).join(' · ')}`;
}

export default function EnergyTab() {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [view, setView] = useState('month');
  const [page, setPage] = useState({}); // view -> the page picked; none = the newest
  const [picked, setPicked] = useState(null);
  const [hover, setHover] = useState(null);

  useEffect(() => {
    try {
      const saved = localStorage.getItem(VIEW_KEY);
      if (VIEWS.some(([key]) => key === saved)) setView(saved);
    } catch { /* storage blocked: start on Måned */ }
    let cancelled = false;
    async function load() {
      try {
        const r = await fetch('/api/energy');
        const json = await r.json();
        if (!r.ok) throw new Error(json.error || 'Kunne ikke hente elforbruget');
        if (!cancelled) { setData(json); setError(''); }
      } catch (e) {
        if (!cancelled) setError(String(e.message || e));
      }
    }
    load();
    const iv = setInterval(load, RELOAD_MS);
    return () => { cancelled = true; clearInterval(iv); };
  }, []);

  const index = useMemo(() => (data ? buildIndex(data) : null), [data]);
  const pages = index ? index.pages[view] : [];
  const at = pages.includes(page[view]) ? pages.indexOf(page[view]) : pages.length - 1;
  const shown = useMemo(() => (index && pages[at] ? buildPage(index, view, pages[at]) : null), [index, view, pages, at]);

  const clear = () => { setPicked(null); setHover(null); };

  function pickView(next) {
    setView(next);
    clear();
    try { localStorage.setItem(VIEW_KEY, next); } catch { /* only this visit */ }
  }

  function turn(by) {
    setPage((prev) => ({ ...prev, [view]: pages[at + by] }));
    clear();
  }

  const active = hover ?? picked;
  const bar = shown && active != null ? shown.bars[active] : null;
  const values = shown && (bar ? bar.v : sumRows(shown.bars, index.meters.length));
  const sum = values && (values.every((v) => v == null) ? null : total(values));
  const noteFor = (m) => {
    const kwh = m == null ? sum : values[m];
    if (!bar) return shown.note(m, kwh);
    return m == null ? '\u00a0' : `${sum ? Math.round((kwh / sum) * 100) : 0} %`;
  };
  const change = shown?.compare && shown.compare.then > 0 ? Math.round((shown.compare.now / shown.compare.then - 1) * 100) : null;

  return (
    <section className={styles.tab}>
      <div className={cx('hd-seg', styles.views)} role="group" aria-label="Visning">
        {VIEWS.map(([key, label]) => (
          <button key={key} type="button" aria-pressed={view === key} onClick={() => pickView(key)}>{label}</button>
        ))}
      </div>

      {error && <ErrorBox style={{ margin: 0 }}>{error}</ErrorBox>}
      {!data && !error && <div className={cx('hd-skeleton', styles.skeleton)} role="status" aria-label="Henter elforbruget" />}
      {data && !shown && <Empty icon={Zap}>Ingen målinger endnu.</Empty>}

      {shown && (
        <div className={cx('hd-card', styles.card)}>
          <div className={styles.head}>
            {pages.length > 1 && (
              <button type="button" className="hd-icon-btn" onClick={() => turn(-1)} disabled={at <= 0} aria-label={view === 'day' ? 'Dagen før' : 'Måneden før'}>
                <ChevronLeft size={18} />
              </button>
            )}
            <h2 className={styles.title}>{shown.title}</h2>
            {pages.length > 1 && (
              <button type="button" className="hd-icon-btn" onClick={() => turn(1)} disabled={at >= pages.length - 1} aria-label={view === 'day' ? 'Dagen efter' : 'Måneden efter'}>
                <ChevronRight size={18} />
              </button>
            )}
          </div>

          <div aria-live="polite">
            <div className={cx(styles.scope, bar && styles.scopeOn)}>{bar ? bar.label : shown.whole}</div>
            <div className={styles.figures}>
              <Figure main name="I alt" kwh={sum} note={noteFor(null)} />
              {index.meters.map((meter, m) => (
                <Figure key={m} name={meter.name} color={meterColor(m)} kwh={values[m]} note={noteFor(m)} />
              ))}
            </div>
          </div>

          <UsageChart
            bars={shown.bars} active={active} label={`Elforbrug i kWh, ${shown.title}`}
            onHover={setHover} onPick={(i) => setPicked((prev) => (prev === i ? null : i))}
          />

          {change != null && (
            <p className={styles.line}>
              {shown.compare.whole ? 'Samme måned' : 'Samme dage'} sidste år: <b>{fmtKwh(shown.compare.then)} kWh</b>
              {' · '}{change === 0 ? 'det samme i år' : `${Math.abs(change)} % ${change > 0 ? 'mere' : 'mindre'} i år`}
            </p>
          )}
        </div>
      )}

      {data && (
        <p className={styles.foot}>
          {throughText(data.meters)}. Tallene kommer fra Eloverblik et par dage forsinket.
          {data.stale && ' Eloverblik svarer ikke lige nu, så det er de senest hentede.'}
        </p>
      )}
    </section>
  );
}
