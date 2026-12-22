'use client';

// Today in one heating room as one chart on its Varme card: the temperature, filled below by how
// much heat the room asked for (yellow for a little, red for full power), and the target as a
// stepped line that goes on, dashed, through the rest of the day's schedule. A green strip along
// the time axis shows when someone was in the room, a blue field over the temperature when a window
// was open.

import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { fmtMinutes } from '../lib/adaptiveLighting';
import { dec, dec1 } from '../lib/format';
import { isoDate } from '../lib/heating';
import { DEMAND_LEVELS, demandLevel, heatingDay, stepAt, tempAt } from '../lib/heatingHistory';
import { clamp, cx } from './ui';
import styles from './HeatingDay.module.css';

const REFRESH_MS = 5 * 60000; // Homey logs a value per 5 minutes
const STEP = 5;
const demandColor = (level) => `var(--demand-${level})`;
const deg = (v) => `${dec(Math.round(v * 10) / 10)}°`;

/**
 * The room's day from /api/homey/heating/history, read while the card is open (`visible`).
 * { day, failed }: `day` is null until it is read; after midnight the old day is dropped.
 */
export function useHeatingDay(roomKey, sensorId, windowIds, visible, now) {
  const [state, setState] = useState({ day: null, failed: false });
  const today = isoDate(now);
  const windows = windowIds.join(',');
  useEffect(() => {
    if (!visible) return undefined;
    let cancelled = false;
    let readAt = 0;
    async function load() {
      if (document.hidden || Date.now() - readAt < REFRESH_MS - 1000) return;
      readAt = Date.now();
      try {
        const query = new URLSearchParams({ room: roomKey, ...(sensorId ? { sensor: sensorId } : {}), ...(windows ? { windows } : {}) });
        const r = await fetch(`/api/homey/heating/history?${query}`);
        if (!r.ok) throw new Error(String(r.status));
        const day = await r.json();
        if (!cancelled) setState({ day, failed: false });
      } catch {
        if (!cancelled) setState((prev) => ({ ...prev, failed: true })); // keep what was read before
      }
    }
    load();
    const iv = setInterval(load, REFRESH_MS);
    document.addEventListener('visibilitychange', load);
    return () => { cancelled = true; clearInterval(iv); document.removeEventListener('visibilitychange', load); };
  }, [roomKey, sensorId, windows, visible, today]);
  const day = state.day && state.day.date === today ? state.day : null;
  return { day, failed: state.failed };
}

function useSize(ref) {
  const [size, setSize] = useState({ width: 320, height: 240 });
  useEffect(() => {
    const node = ref.current;
    if (!node || typeof ResizeObserver === 'undefined') return undefined;
    const update = () => {
      const width = Math.round(node.clientWidth);
      const height = Math.round(node.clientHeight);
      if (width > 0 && height > 0) setSize((prev) => (prev.width === width && prev.height === height ? prev : { width, height }));
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(node);
    return () => observer.disconnect();
  }, [ref]);
  return size;
}

// Horizontal pieces of a target line; pieces that touch are joined by an upright one.
function stepPath(runs, x, y) {
  return runs.map((r, i) => {
    const joined = i > 0 && runs[i - 1].end === r.start;
    return `${joined ? 'L' : 'M'} ${x(r.start)} ${y(r.value)} L ${x(r.end)} ${y(r.value)}`;
  }).join(' ');
}

/**
 * day: from useHeatingDay (null while loading: the chart then shows the plan alone)
 * live: { temp, target, demand } now; hold / paused: see heatingDay()
 * presence: when the room was in use, from activeRuns() (null = not known: no strip)
 * airing: when a window was open, from windowRuns()
 * scale: { yMin, yMax }, the same in every room, from dayScale(); onRange(lo, hi): what this room needs
 * plugCount: number of radiators in a plug room (0 = a valve with a heating power in %)
 * fill: take the height of the parent (full screen) instead of the card's fixed one
 */
export default function HeatingDayChart({ label, day, slots, nowMin, live, hold, paused, presence = null, airing = [], plugCount = 0, scale, onRange, fill = false }) {
  const wrapRef = useRef(null);
  const releaseRef = useRef(null);
  const [at, setAt] = useState(null); // the minute being read off
  const clipId = `heat-day-${useId().replace(/[^a-zA-Z0-9]/g, '')}`;
  const size = useSize(wrapRef);
  const W = size.width;
  const strip = presence ? 7 : 0; // room for the green strip under the plot
  const H = fill ? size.height : (W < 420 ? 148 : 176) + strip;
  const m = { left: 26, right: 2, top: 4, bottom: 20 + strip };
  const bottom = H - m.bottom;

  useEffect(() => () => clearTimeout(releaseRef.current), []);

  // The card renders every second; the day only changes with its data.
  const slotsKey = JSON.stringify(slots);
  const data = useMemo(
    () => heatingDay({ history: day, slots, nowMin, live: { temp: live.temp, target: live.target }, hold, paused }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [day, slotsKey, nowMin, live.temp, live.target, hold, paused],
  );
  // `curve` is the temperature as drawn, `temp` as measured: what is read off is measured.
  const { temp, curve, pastTarget, nextTarget, bands, logged, range: [lo, hi] } = data;
  const { yMin, yMax } = scale;
  const onRangeRef = useRef(onRange);
  onRangeRef.current = onRange;
  useEffect(() => { onRangeRef.current(lo, hi); }, [lo, hi]);

  const x = (min) => Math.round((m.left + (min / 1440) * (W - m.left - m.right)) * 10) / 10;
  const y = (v) => Math.round((m.top + ((yMax - v) / (yMax - yMin)) * (bottom - m.top)) * 10) / 10;

  const line = curve.map(([min, v], i) => `${i ? 'L' : 'M'} ${x(min)} ${y(v)}`).join(' ');
  const end = curve[curve.length - 1];
  const area = curve.length > 1 ? `${line} L ${x(end[0])} ${bottom} L ${x(curve[0][0])} ${bottom} Z` : null;

  // The air over the temperature, where an open window shows: the heat below keeps its colours.
  const above = curve.length > 1 ? `${line} L ${x(end[0])} ${m.top} L ${x(curve[0][0])} ${m.top} Z` : null;

  const span = yMax - yMin;
  const tickStep = (bottom - m.top) / span >= 24 ? 1 : span <= 14 ? 2 : 5;
  const hourStep = fill && W >= 600 ? 2 : fill && W >= 340 ? 3 : 6;
  const ticks = [];
  for (let v = Math.ceil(yMin / tickStep) * tickStep; v < yMax; v += tickStep) {
    if (y(v) > m.top + 6 && y(v) < bottom - 8) ticks.push(v);
  }

  // Each stretch of the day with its own target gets its number, above or below the line where it
  // covers least of the temperature.
  const stretches = [];
  for (const r of [...pastTarget, ...nextTarget]) {
    const last = stretches[stretches.length - 1];
    if (last && last.value === r.value && last.end === r.start) last.end = r.end;
    else stretches.push({ ...r });
  }
  const labels = stretches.filter((r) => r.value >= yMin && x(r.end) - x(r.start) >= 34).map((r) => {
    const text = deg(r.value);
    const w = text.length * 6.6 + 8;
    let best = null;
    // Middle first: another place has to be clearer of the temperature, not just as good.
    for (const part of [0.5, 0.35, 0.65, 0.2, 0.8]) {
      const cx0 = clamp(x(r.start + (r.end - r.start) * part), x(r.start) + w / 2, x(r.end) - w / 2);
      for (const side of [-11, 11]) {
        const cy = clamp(y(r.value) + side, m.top + 8, bottom - 9);
        const gap = Math.min(16, ...curve.filter(([min]) => Math.abs(x(min) - cx0) <= w / 2).map(([, v]) => Math.abs(y(v) - cy)));
        if (!best || gap > best.gap + 1) best = { gap, cx: cx0, cy };
      }
    }
    return { key: r.start, text, w, ...best };
  });

  // What the chart says at a minute: the colour `mark`, `label` value `unit`, and a `name`
  // that is only read aloud.
  function readAt(min) {
    const out = [];
    const t = tempAt(temp, min);
    if (t != null) out.push({ key: 'temp', mark: <i className={styles.keyTemp} />, name: 'Temperatur ', value: `${dec1(t)}°` });
    const run = [...pastTarget, ...nextTarget].find((r) => min >= r.start && min < r.end);
    if (run) out.push({ key: 'target', mark: <i className={styles.keyTarget} />, label: min < nowMin && !logged ? 'Plan ' : 'Mål ', value: deg(run.value) });
    if (min <= nowMin && day && day.demand && day.demand.length) {
      // Homey's log is some minutes behind: right now is the live value.
      const v = min === nowMin && live.demand != null ? live.demand : stepAt(day.demand, min);
      if (v != null) {
        const mark = <i className={styles.keyLevel} style={{ background: demandColor(demandLevel(v)) }} />;
        out.push(plugCount > 0
          ? { key: 'demand', mark, value: `${Math.round((v / 100) * plugCount)} af ${plugCount}`, name: 'radiatorer ', unit: presence ? '' : ' radiatorer' }
          // With "I brug" beside it the colour has to say it is heat: one line on a phone.
          : { key: 'demand', mark, name: 'Varme ', label: presence || tight ? '' : 'Varme ', value: `${Math.round(v)}%` });
      }
    }
    if (presence && min >= presence.since && min <= presence.until) {
      const used = presence.runs.some((r) => min >= r.start - STEP / 2 && min <= r.end + STEP / 2);
      out.push({ key: 'presence', mark: <i className={cx(styles.keyPresence, !used && styles.keyEmpty)} />, value: used ? 'I brug' : 'Tomt' });
    }
    if (airing.some((r) => min >= r.start - STEP / 2 && min <= r.end + STEP / 2)) {
      out.push({ key: 'window', mark: <i className={styles.keyWindow} />, value: 'Vindue', say: 'Vindue åbent' });
    }
    return out;
  }
  // Five things do not fit on one line of a phone: the strip below still shows if the room was in use.
  const tight = W < 420 && airing.length > 0;
  const reading = at != null ? readAt(at).filter((r, _, all) => !(tight && r.key === 'presence' && all.some((o) => o.key === 'window'))) : null;
  const atTemp = at != null ? tempAt(curve, at) : null;

  function onPointer(e) {
    const rect = wrapRef.current.getBoundingClientRect();
    const min = ((e.clientX - rect.left - m.left) / (rect.width - m.left - m.right)) * 1440;
    clearTimeout(releaseRef.current);
    setAt(clamp(Math.round(min / STEP) * STEP, 0, 1435));
  }
  // A finger lifts to let the eye read: the reading stays a little while.
  function onLeave(e) {
    clearTimeout(releaseRef.current);
    if (e.pointerType === 'mouse') setAt(null);
    else releaseRef.current = setTimeout(() => setAt(null), 5000);
  }
  function onKey(e) {
    const move = { ArrowLeft: -15, ArrowRight: 15, PageDown: -60, PageUp: 60 }[e.key];
    if (move) { e.preventDefault(); setAt((v) => clamp((v ?? Math.round(nowMin / STEP) * STEP) + move, 0, 1435)); }
    else if (e.key === 'Escape') setAt(null);
  }

  const shown = at ?? nowMin;
  // The colours in use: a room with two radiators has two of them, a valve all five.
  const keyLevels = plugCount > 0
    ? Array.from({ length: plugCount }, (_, i) => demandLevel(((i + 1) / plugCount) * 100))
    : Array.from({ length: DEMAND_LEVELS }, (_, i) => i + 1);

  return (
    <div className={cx(styles.day, fill && styles.fill)}>
      {/* The key draws the line anew: Chrome can keep the old gaps when only the class changes */}
      <div key={tight ? 'tight' : 'wide'} className={cx(styles.top, tight && styles.tight)}>
        {reading ? (
          <div className={styles.reading}>
            <b>{fmtMinutes(at)}</b>
            {reading.map((r) => <span key={r.key}>{r.mark}<span>{r.label}<b>{r.value}</b>{r.unit}</span></span>)}
          </div>
        ) : (
          <div className={styles.legend}>
            <span><i className={styles.keyTemp} />{tight ? 'Temp.' : 'Temperatur'}</span>
            <span><i className={styles.keyTarget} />Mål</span>
            <span>
              <i className={styles.keyDemand}>{keyLevels.map((l) => <i key={l} style={{ background: demandColor(l) }} />)}</i>
              {/* One line on a phone, also with the strip's key */}
              {presence || tight ? 'Varme' : plugCount > 0 ? 'Radiatorer' : 'Varmebehov'}{keyLevels.length > 1 && plugCount > 0 ? ` 1–${plugCount}` : ''}
            </span>
            {presence && <span><i className={styles.keyPresence} />I brug</span>}
            {airing.length > 0 && <span><i className={styles.keyWindow} />Vindue</span>}
          </div>
        )}
      </div>
      <div
        ref={wrapRef} className={styles.plot} style={fill ? undefined : { height: H }}
        role="slider" tabIndex={0} aria-label={`${label}: dagens temperatur, mål og varmebehov`}
        aria-valuemin={0} aria-valuemax={1440} aria-valuenow={shown}
        aria-valuetext={`${fmtMinutes(shown)}: ${readAt(shown).map((r) => r.say || `${r.name || r.label || ''}${r.value}`).join(', ')}`}
        onPointerDown={onPointer} onPointerMove={onPointer} onPointerLeave={onLeave} onKeyDown={onKey} onBlur={() => setAt(null)}
      >
        <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} aria-hidden="true">
          <defs>
            <clipPath id={`${clipId}-plot`}><rect x={m.left} y={m.top} width={W - m.left - m.right} height={bottom - m.top} /></clipPath>
            {area && <clipPath id={`${clipId}-area`}><path d={area} /></clipPath>}
            {above && <clipPath id={`${clipId}-above`}><path d={above} /></clipPath>}
          </defs>
          {ticks.map((v) => (
            <g key={v}>
              <line x1={m.left} x2={W - m.right} y1={y(v)} y2={y(v)} className={styles.grid} />
              <text x={m.left - 5} y={y(v) + 3.5} textAnchor="end" className={styles.axis}>{v}°</text>
            </g>
          ))}
          {area && (
            <g clipPath={`url(#${clipId}-area)`} shapeRendering="crispEdges">
              <rect x={m.left} y={m.top} width={x(nowMin) - m.left} height={bottom - m.top} style={{ fill: demandColor(0) }} />
              {bands.filter((b) => b.value > 0).map((b) => (
                <rect key={b.start} x={x(b.start)} y={m.top} width={x(b.end) - x(b.start)} height={bottom - m.top} style={{ fill: demandColor(b.value) }} />
              ))}
            </g>
          )}
          {airing.map((r) => {
            const w = Math.max(2, x(r.end) - x(r.start));
            return (
              <g key={r.start}>
                {above && <rect x={x(r.start)} y={m.top} width={w} height={bottom - m.top} clipPath={`url(#${clipId}-above)`} className={styles.window} />}
                <rect x={x(r.start)} y={m.top - 3} width={w} height={3} rx={Math.min(1.5, w / 2)} className={styles.windowEdge} />
              </g>
            );
          })}
          <line x1={m.left} x2={W - m.right} y1={bottom} y2={bottom} className={styles.grid} />
          {presence && (
            <g>
              <rect x={x(presence.since)} y={bottom + 4} width={x(presence.until) - x(presence.since)} height={4} rx={2} className={styles.empty} />
              {presence.runs.map((r) => (
                <rect key={r.start} x={x(r.start)} y={bottom + 4} width={Math.max(2, x(r.end) - x(r.start))} height={4} rx={Math.min(2, (x(r.end) - x(r.start)) / 2)} className={styles.inUse} />
              ))}
            </g>
          )}
          <g clipPath={`url(#${clipId}-plot)`}>
            <path d={stepPath(pastTarget, x, y)} className={styles.targetHalo} />
            <path d={stepPath(pastTarget, x, y)} className={styles.target} />
            <path d={stepPath(nextTarget, x, y)} className={cx(styles.target, styles.targetNext)} />
          </g>
          {curve.length > 1 && <path d={line} className={styles.tempHalo} />}
          {curve.length > 1 && (
            <g className={styles.tempGlow}>{[10, 8, 6.5, 5, 3.5, 2.5].map((w) => <path key={w} d={line} strokeWidth={w} />)}</g>
          )}
          {curve.length > 1 && <path d={line} className={styles.temp} />}
          <line x1={x(nowMin)} x2={x(nowMin)} y1={m.top} y2={bottom} className={styles.now} />
          {end && at == null && <circle cx={x(end[0])} cy={y(end[1])} r={3.5} className={styles.dot} />}
          {labels.map((l) => (
            <g key={l.key}>
              <rect x={l.cx - l.w / 2} y={l.cy - 8} width={l.w} height={16} rx={5} className={styles.labelBg} />
              <text x={l.cx} y={l.cy + 4} textAnchor="middle" className={styles.label}>{l.text}</text>
            </g>
          ))}
          {at != null && (
            <g>
              <line x1={x(at)} x2={x(at)} y1={m.top} y2={bottom} className={styles.cross} />
              {atTemp != null && <circle cx={x(at)} cy={y(atTemp)} r={3.5} className={styles.dot} />}
            </g>
          )}
          {Array.from({ length: 24 / hourStep + 1 }, (_, i) => i * hourStep).map((h) => (
            <text key={h} x={x(h * 60)} y={H - 5} textAnchor={h === 0 ? 'start' : h === 24 ? 'end' : 'middle'} className={styles.axis}>
              {String(h).padStart(2, '0')}
            </text>
          ))}
        </svg>
      </div>
    </div>
  );
}
