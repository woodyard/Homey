'use client';

// Heating: the page the dashboard opens on. One card per heating room with the temperature,
// the target (− / +), and the one reason the room is or is not heating right now. A card opens
// to today in a chart (HeatingDay.js) and Boost / Pause / Reset; on wide screens the cards are
// always open.

import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Activity, AppWindow, CalendarClock, ChevronDown, CircleCheck, CircleHelp, DoorOpen, Droplets, Flame, Footprints, Hand,
  Hourglass, LoaderCircle, Maximize2, Moon, Pause, Power, RotateCcw, Settings2, Snowflake, Thermometer, TriangleAlert, X,
} from 'lucide-react';
import { copenhagenMinutesNow, fmtMinutes } from '../lib/adaptiveLighting';
import { dec, dec1 } from '../lib/format';
import { emptySince } from '../lib/emptyRoom';
import {
  HEATING_ROOMS, HEATING_ACTIONS, TARGET_MIN, TARGET_MAX, heatingDaySlots, heatingDayType, heatingSlot, heatFlowFor,
  isoDate, loweredUntil,
} from '../lib/heating';
import { activeRuns, dayScale, windowRuns } from '../lib/heatingHistory';
import {
  contactSensors, explainHeating, heatingRoomSensor, liveWindowClosedAt, liveWindowOpen, liveWindowOpenedAt, optimisticMode, SCRIPT_INTERVAL_MIN, SETTLE_ACTIONS,
  slotName,
} from '../lib/heatingState';
import {
  BigTemp, clamp, Confirm, cx, DayStrip, ErrorBox, fmtDuration, NoMotion, Presence, ProgressBar, roomNameFromPath, SPIN, Toggle,
} from './ui';
import HeatingDayChart, { useHeatingDay } from './HeatingDay';
import styles from './HeatingTab.module.css';

// Icons for the explanation from lib/heatingState.js (its `icon` keys).
const HEAT_ICONS = {
  power: Power, help: CircleHelp, pause: Pause, flame: Flame, hand: Hand, alert: TriangleAlert,
  away: DoorOpen, window: AppWindow, hourglass: Hourglass, footprints: Footprints, moon: Moon,
  clock: CalendarClock, check: CircleCheck, idle: Thermometer,
};

/** Current time, re-rendered every `ms` so countdowns move without new data. */
function useNow(ms = 30000) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const iv = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(iv);
  }, [ms]);
  return now;
}

// Live inactivity timer for a heating room, tied to the config's inactivityTimeout: when it is
// reached, the inactivityOffset applies. `since` comes from Homey's own times (lib/emptyRoom.js),
// so every screen shows the same count.
function HeatingInactivity({ motionActive, since, timeoutMin, offset }) {
  if (motionActive) {
    return <Presence className={styles.infoItem} />;
  }
  if (since == null) return null;

  const secs = Math.max(0, Math.floor((Date.now() - since) / 1000));
  const timeoutSecs = (timeoutMin || 30) * 60;
  const reached = secs >= timeoutSecs;
  return (
    <NoMotion
      secs={secs} className={styles.infoItem}
      title={`Ingen bevægelse siden ${new Date(since).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}`}
    >
      {offset > 0 && (reached
        ? <span style={{ color: 'var(--warn-ink)' }}>· −{dec(offset)}° i brug</span>
        : <span className="hd-faint">· −{dec(offset)}° om <span className="hd-num">{fmtDuration(timeoutSecs - secs)}</span></span>)}
    </NoMotion>
  );
}

// Boost / Pause / Reset buttons: icon + tint (labels come from HEATING_ACTIONS).
const HEAT_ACTION_UI = {
  boost: { Icon: Flame, cls: styles.btnBoost },
  pause: { Icon: Pause, cls: '' },
  reset: { Icon: RotateCcw, cls: '' },
};
const actionLabel = (a) => String(a.label || '').replace(/^[^A-Za-z0-9]+/, '').trim() || a.key;

// Real script mode wins; otherwise show the optimistic "manual" (from a +/-) until it expires,
// unless the script is not taking the press as manual: it skips detection during a settle delay
// and under away, and a run a full interval after the press (so the valve had time to report)
// that still says auto settles it. The real reason then stays visible.
function resolveMode(sc, opt) {
  if (sc && sc.mode && sc.mode !== 'auto') return { mode: sc.mode, modeExpires: sc.modeExpires };
  const ignored = sc && (sc.windowClosedSince != null || SETTLE_ACTIONS.has(sc.lastAction) || sc.away);
  const seen = opt && sc && sc.updatedAt - opt.at > SCRIPT_INTERVAL_MIN * 60000;
  if (opt && opt.expires > Date.now() && !ignored && !seen) return { mode: 'manual', modeExpires: opt.expires };
  return { mode: sc ? sc.mode : null, modeExpires: sc ? sc.modeExpires : null };
}

// Wide screens show every card open (HeatingTab.module.css has the same width).
function useWide() {
  const [wide, setWide] = useState(false);
  useEffect(() => {
    const query = window.matchMedia('(min-width: 900px)');
    const update = () => setWide(query.matches);
    update();
    query.addEventListener('change', update);
    return () => query.removeEventListener('change', update);
  }, []);
  return wide;
}

const OVERRIDE_STATES = new Set(['boost', 'pause', 'manual']);

// Today's schedule as a strip, for when Homey's history cannot be read: a segment per slot,
// warmer targets drawn warmer.
function DayTimeline({ slots, nowMin }) {
  const targets = slots.map((s) => s.target);
  const lo = Math.min(...targets);
  const span = Math.max(...targets) - lo;
  const segments = slots.map((s) => {
    const warmth = span > 0 ? (s.target - lo) / span : 0.5;
    return {
      start: s.start, end: s.end, label: `${dec(s.target)}°`,
      color: `color-mix(in srgb, var(--heat) ${Math.round(14 + warmth * 66)}%, var(--surface-3))`,
      title: `${slotName(s.name)} ${fmtMinutes(s.start)}–${fmtMinutes(s.end === 1440 ? 0 : s.end)} · ${dec(s.target)}°`,
    };
  });
  return <div className={styles.timeline}><DayStrip segments={segments} nowMin={nowMin} /></div>;
}

// The day's chart over the whole screen. A layer of our own and not the browser's full screen, which
// an iPhone does not offer a page; turning the phone gives it the width.
function FullScreen({ label, title, onClose, children }) {
  const ref = useRef(null);
  useEffect(() => {
    const dialog = ref.current;
    const root = document.documentElement;
    const overflow = root.style.overflow;
    if (!dialog.open) dialog.showModal();
    root.style.overflow = 'hidden'; // the page must not scroll behind it
    return () => { root.style.overflow = overflow; };
  }, []);
  return createPortal(
    <dialog ref={ref} className={styles.full} aria-label={label} onClose={onClose}>
      <div className={styles.fullHead}>
        <div className={styles.fullTitle}>{title}</div>
        <button type="button" className={cx('hd-icon-btn', styles.fullClose)} onClick={() => ref.current.close()} aria-label="Luk fuld skærm">
          <X size={20} />
        </button>
      </div>
      {children}
      <div className={styles.fullHint}>Vend telefonen for en bredere graf</div>
    </dialog>,
    document.body,
  );
}

// The day's chart: what Homey logged, what is live, and the schedule ahead.
function RoomDay({ room, d, slots, now, nowMin, visible, scale, onRange }) {
  // A plug room's sensor is known once the devices are loaded.
  const ready = !!(room.thermostatId || d.sensorId);
  const [full, setFull] = useState(false);
  const expandRef = useRef(null);
  // Turning the phone lays the page out anew: come back to the room that was looked at.
  function closeFull() {
    setFull(false);
    const { top, bottom } = expandRef.current.getBoundingClientRect();
    if (top < 80 || bottom > window.innerHeight - 100) expandRef.current.scrollIntoView({ block: 'center' });
  }
  const { day, failed } = useHeatingDay(room.key, d.sensorId, d.windowIds, visible && ready, now);
  if (failed && !day) return <DayTimeline slots={slots} nowMin={nowMin} />;
  // Boost, Pause and a target set by hand last until modeExpires; the schedule takes over there.
  // The lowered target of an empty room (inactivityOffset) is drawn until the plan changes it.
  const override = OVERRIDE_STATES.has(d.mode) && d.modeExpires > now;
  const slot = d.scheduled;
  const lowered = !override && !!(d.sc && d.sc.inactive) && slot && slot.offset > 0 && d.setTarget != null
    && Math.abs(d.setTarget - (slot.target - slot.offset)) < 0.05;
  const hold = override ? Math.min(1440, nowMin + Math.ceil((d.modeExpires - now) / 60000)) : lowered ? loweredUntil(slots, slot) : null;
  const plugCount = d.kind === 'plug' ? d.plugCount : 0;
  const presence = d.sc && activeRuns(d.sc.activity, { date: isoDate(now), nowMin, updatedAt: d.sc.updatedAt, active: d.zoneActive, now });
  const airing = windowRuns(day && day.window, { date: isoDate(now), nowMin, open: d.liveWindow, since: d.liveWindow ? d.liveOpenedAt : d.liveClosedAt });
  const chart = {
    label: room.label, day, slots, nowMin, plugCount, hold, paused: d.mode === 'pause', presence, airing, scale, onRange,
    live: { temp: d.temp, target: d.setTarget, demand: plugCount > 0 ? (d.plugsOn / plugCount) * 100 : d.power },
  };
  return (
    <>
      <button ref={expandRef} type="button" className={styles.expand} onClick={() => setFull(true)} aria-label={`Vis grafen for ${room.label} i fuld skærm`} title="Fuld skærm">
        <Maximize2 size={15} />
      </button>
      <HeatingDayChart {...chart} />
      {full && (
        <FullScreen
          label={`${room.label} i dag`} onClose={closeFull}
          title={<><b>{room.label}</b>{d.temp != null && <span>{dec1(d.temp)}°</span>}{d.setTarget != null && <span>Mål {dec(d.setTarget)}°</span>}</>}
        >
          <HeatingDayChart {...chart} fill />
        </FullScreen>
      )}
    </>
  );
}

// One heating room. `d` is roomData(room) (null when the thermostat is missing, or while the
// devices are still being read: `loaded` false), `why` the explanation from lib/heatingState.js.
function RoomCard({ room, d, loaded, why, now, nowMin, slots, open, visible, onToggle, systemOff, onAdjust, actions, scale, onRange }) {
  const bodyId = `heat-${room.key}`;
  if (!d) {
    return (
      <article className={styles.card}>
        <div className={styles.head}><h3 className={styles.name}>{room.label}</h3></div>
        {loaded
          ? <div className={styles.missing}>Termostaten blev ikke fundet.</div>
          : <div className={cx('hd-skeleton', styles.loading)} role="status" aria-label={`Henter ${room.label}`} />}
      </article>
    );
  }
  const heatingNow = !systemOff && (d.kind === 'tado' ? d.power > 0 : !!d.plugOn);
  // Plug rooms: the share of radiators on (one of two gives a lighter wash than both)
  const power = d.kind === 'tado' ? clamp(d.power || 0, 0, 100) / 100
    : (d.plugCount > 1 && d.plugsOn != null ? d.plugsOn / d.plugCount : (d.plugOn ? 1 : 0));
  const partialPlugs = d.kind === 'plug' && d.plugCount > 1 && d.plugsOn > 0 && d.plugsOn < d.plugCount;
  const WhyIcon = HEAT_ICONS[why.icon] || CircleHelp;
  const p = why.progress;
  const pct = p && p.to > p.from ? clamp(((now - p.from) / (p.to - p.from)) * 100, 0, 100) : null;
  const reset = actions.find((a) => a.key === 'reset');
  const inOverride = OVERRIDE_STATES.has(why.state);
  // The two everyday states need no explanation. Warm enough: the temperature and the target
  // say it. Heating: the flame with the valve's power and the orange temperature say it.
  const quiet = why.state === 'warm' || why.state === 'heating';
  // Master off greys out the controls, but the reason stays readable.
  const dim = systemOff ? styles.dimmed : undefined;
  return (
    <article
      className={cx(styles.card, d.zoneActive && 'hd-active')} data-tone={why.tone} data-open={open || undefined} data-heating={heatingNow || undefined}
      data-quiet={quiet || undefined}
      style={heatingNow ? { '--wash': `${Math.round(9 + power * 13)}%` } : undefined}
    >
      <button type="button" className={styles.head} onClick={onToggle} aria-expanded={open} aria-controls={bodyId}>
        <h3 className={styles.name}>{room.label}</h3>
        {heatingNow && (
          <span className={styles.heatChip}>
            <Flame size={13} strokeWidth={2.4} />
            {d.kind === 'tado' ? `${Math.round(d.power)}%` : partialPlugs ? `${d.plugsOn} af ${d.plugCount}` : 'Tændt'}
          </span>
        )}
        <ChevronDown size={18} className={styles.chev} />
      </button>

      <div className={cx(styles.main, dim)}>
        <div className={styles.now}>
          <BigTemp value={d.temp} className={styles.temp} />
          {d.humidity != null && (
            <span className={styles.humidity} title="Luftfugtighed"><Droplets size={13} /> {Math.round(d.humidity)}%</span>
          )}
        </div>
        {d.setTarget != null ? (
          <div className={styles.stepper} role="group" aria-label={`Mål for ${room.label}`}>
            <button
              type="button" className="hd-step" onClick={() => onAdjust(-0.5)}
              disabled={systemOff || d.setTarget <= TARGET_MIN} aria-label={`Sænk målet for ${room.label}`}
            >
              −
            </button>
            <div className={styles.target}>
              <span className={styles.targetLabel}>Mål</span>
              <span className={styles.targetVal}>{dec(d.setTarget)}°</span>
            </div>
            <button
              type="button" className="hd-step" onClick={() => onAdjust(0.5)}
              disabled={systemOff || d.setTarget >= TARGET_MAX} aria-label={`Hæv målet for ${room.label}`}
            >
              +
            </button>
          </div>
        ) : (
          <span className={styles.noTarget}>Følger tidsplanen</span>
        )}
      </div>

      {!quiet && (
        <div className={styles.reason}>
          <span className={styles.reasonIcon} aria-hidden="true"><WhyIcon size={16} strokeWidth={2.3} /></span>
          <div className={styles.reasonBody}>
            <div className={styles.reasonHead}>{why.headline}</div>
            {why.detail && <div className={styles.reasonDetail}>{why.detail}</div>}
            {pct != null && <ProgressBar left={100 - pct} className={styles.progress} />}
          </div>
          {inOverride && reset && (
            <button
              type="button" className={cx('hd-btn hd-btn-sm', styles.quickReset)} onClick={reset.onClick}
              disabled={reset.disabled} title="Annullér og følg tidsplanen igen"
            >
              {reset.busy ? <LoaderCircle size={14} style={SPIN} /> : <RotateCcw size={14} />}
              Nulstil
            </button>
          )}
        </div>
      )}

      <div className={styles.more} id={bodyId}>
        <div className={styles.moreInner}>
          {why.factors.length > 0 && (
            <div className={styles.factors}>
              {why.factors.map((f) => {
                const FIcon = HEAT_ICONS[f.icon] || CircleHelp;
                return (
                  <span key={f.key} className={cx('hd-tag', f.tone !== 'muted' && `hd-tag-${f.tone}`, styles.factor)}>
                    <FIcon size={12} strokeWidth={2.2} />{f.text}
                  </span>
                );
              })}
            </div>
          )}

          {d.scheduled && (
            <div className={cx(styles.schedule, dim)}>
              <div className={styles.schedHead}>
                <CalendarClock size={14} />
                <span>
                  <b>{slotName(d.scheduled.name)}</b> · {dec(d.scheduled.target)}° til {fmtMinutes(d.scheduled.end === 1440 ? 0 : d.scheduled.end)}
                  {d.setTarget != null && d.setTarget < d.scheduled.target - 0.05 && (
                    <span style={{ color: 'var(--warn-ink)' }}> · sat til {dec(d.setTarget)}° nu</span>
                  )}
                </span>
              </div>
              <RoomDay room={room} d={d} slots={slots} now={now} nowMin={nowMin} visible={visible} scale={scale} onRange={onRange} />
            </div>
          )}

          {(d.hasMotion || d.kind === 'plug') && (
            <div className={cx(styles.info, dim)}>
              {d.kind === 'plug' && (
                <span className={styles.infoItem} style={d.plugOn ? { color: 'var(--heat-ink)' } : undefined}>
                  <Flame size={14} /> {d.plugCount === 1 ? 'Radiator' : partialPlugs ? `${d.plugsOn} af ${d.plugCount} radiatorer` : 'Radiatorer'} {d.plugOn ? 'tændt' : 'slukket'}
                </span>
              )}
              {d.hasMotion && d.scheduled && (
                <HeatingInactivity
                  motionActive={d.motionActive} since={d.emptySince}
                  timeoutMin={d.scheduled.timeout} offset={d.scheduled.offset}
                />
              )}
            </div>
          )}

          <div className={cx(styles.actions, dim)}>
            {actions.map((a) => (
              <button
                key={a.key} type="button" onClick={a.onClick} disabled={a.disabled} title={a.title}
                aria-pressed={a.key === 'reset' ? undefined : a.active} className={cx('hd-btn', a.cls)}
              >
                {a.busy ? <LoaderCircle size={15} style={SPIN} /> : <a.Icon size={15} />}
                {a.label}
              </button>
            ))}
          </div>
        </div>
      </div>
    </article>
  );
}

export default function HeatingTab({ devices, loaded, zones, flows, onControl, onReload }) {
  const [mapping, setMapping] = useState({});
  const [busy, setBusy] = useState(() => new Set());
  const [err, setErr] = useState('');
  const [heatingEnabled, setHeatingEnabled] = useState(null);
  const [status, setStatus] = useState({});
  const [statusLoaded, setStatusLoaded] = useState(false);
  const [optManual, setOptManual] = useState({}); // zone -> { at, expires } ms (optimistic manual after +/-)
  const [optTarget, setOptTarget] = useState({}); // room key -> { value, ts } (hold new setpoint until the device or script shows it)
  const plugTargetTimers = useRef({}); // room key -> timer of a plug room's target not sent yet
  const [masterBusy, setMasterBusy] = useState(false);
  const [askOff, setAskOff] = useState(false); // "Sluk varmen i alle rum?" is showing
  const [showConfig, setShowConfig] = useState(false);
  const [ranges, setRanges] = useState({}); // room key -> [lowest, highest] on its chart
  const scale = dayScale(Object.values(ranges)); // the same for every room
  const now = useNow(1000); // countdowns tick by the second, as on Lys

  function loadStatus() {
    return fetch('/api/homey/heating').then((r) => r.json())
      .then((j) => {
        setStatusLoaded(true);
        if (j.error) return; // a failed Homey read answers with an empty status: keep the last one
        setHeatingEnabled(j.heatingEnabled);
        if (j.status) setStatus(j.status);
      }).catch(() => setStatusLoaded(true));
  }

  useEffect(() => {
    try { setMapping(JSON.parse(localStorage.getItem('heating_flows') || '{}')); } catch { /* ignore */ }
    loadStatus();
    const iv = setInterval(loadStatus, 15000); // refresh heating status every 15s
    return () => clearInterval(iv);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const byId = useMemo(() => new Map((devices || []).map((d) => [d.id, d.capabilities || {}])), [devices]);
  const flowOptions = useMemo(() => (flows || []).slice().sort((a, b) => a.name.localeCompare(b.name)), [flows]);

  const flowFor = (room, action) => {
    return heatFlowFor(room, action, flows || [], mapping);
  };
  const setFlowFor = (roomKey, actionKey, flowId) => {
    setMapping((prev) => {
      const next = { ...prev, [`${roomKey}:${actionKey}`]: flowId };
      try { localStorage.setItem('heating_flows', JSON.stringify(next)); } catch { /* ignore */ }
      return next;
    });
  };

  const nowMin = copenhagenMinutesNow();

  // Today's schedule: a holiday counts as a weekend day, per room (lib/heating.js)
  const slotsFor = (room) => heatingDaySlots(room.key, heatingDayType(room.key, status[room.zone], now));

  function roomData(room) {
    const zoneDevs = (devices || []).filter((d) => roomNameFromPath(d.zonePath) === room.zone);
    // Motion in the zone or its child zones, as Homey's zone activity and the windows count it:
    // Stue / Spisestue's sensor sits in its child zone Stue
    const motionDevs = (devices || []).filter((d) => (
      'alarm_motion' in (d.capabilities || {}) && (d.zonePath || '').split(' > ').includes(room.zone)
    ));
    const hasMotion = motionDevs.length > 0;
    const motionNow = motionDevs.some((d) => !!d.capabilities.alarm_motion);
    const zoneId = zoneDevs[0] ? zoneDevs[0].zoneId : null;
    const empty = emptySince(motionDevs, zoneId && zones ? zones[zoneId] : null);
    const sc = status[room.zone] || null; // live status published by room_heating.js
    const scheduled = heatingSlot(slotsFor(room), nowMin);

    let base;
    if (room.thermostatId) {
      const c = byId.get(room.thermostatId);
      if (!c) return null;
      base = {
        kind: 'tado',
        temp: c.measure_temperature ?? null,
        power: c.tado_heating_power ?? null,
        humidity: c.measure_humidity ?? null,
        deviceTarget: c.target_temperature ?? null,
        deviceWindow: !!c.alarm_open_window_detected,
      };
    } else {
      const plugs = (room.plugIds || []).map((id) => byId.get(id)).filter(Boolean);
      const sensor = heatingRoomSensor(devices, room.zone);
      const contact = zoneDevs.find((d) => 'alarm_contact' in d.capabilities);
      base = {
        kind: 'plug',
        sensorId: sensor ? sensor.id : null, // its history is the room's
        temp: sensor ? sensor.capabilities.measure_temperature : null,
        power: null,
        humidity: sensor ? (sensor.capabilities.measure_humidity ?? null) : null,
        deviceTarget: null,
        deviceWindow: contact ? !!contact.capabilities.alarm_contact : false,
        plugOn: plugs.some((p) => p.onoff),
        plugsOn: plugs.filter((p) => p.onoff).length,
        plugCount: plugs.length,
      };
    }

    return {
      ...base,
      sc,
      windowIds: contactSensors(devices, room.zone).map((c) => c.id),
      liveWindow: liveWindowOpen(devices, room.zone),
      liveOpenedAt: liveWindowOpenedAt(devices, room.zone),
      liveClosedAt: liveWindowClosedAt(devices, room.zone),
      scheduled,
      hasMotion,
      motionActive: motionNow,
      // Homey's zone is active (polled), or motion seen live that makes it so: the card glows
      zoneActive: !!(zoneId && zones && zones[zoneId] && zones[zoneId].active === true) || motionNow,
      emptySince: empty ? empty.since : null,
      // Target: the live device setpoint is the truth for tado (updates on +/-); fall back to the
      // script's effectiveTarget for plug rooms (0 during a pause, so the schedule's target then).
      // A recent +/- holds its value for 45s (propagation).
      setTarget: (() => {
        const planned = sc ? (sc.mode === 'pause' ? sc.scheduledTarget : sc.effectiveTarget) : null;
        const baseTarget = base.deviceTarget ?? planned ?? null;
        const ot = optTarget[room.key];
        return (ot && ot.value != null && baseTarget !== ot.value && Date.now() - ot.ts < 45000) ? ot.value : baseTarget;
      })(),
      windowOpen: sc && sc.windowOpen != null ? sc.windowOpen : base.deviceWindow,
      away: sc ? !!sc.away : false,
      ...resolveMode(sc, optManual[room.zone]),
    };
  }

  // Master switch: set the HeatingEnabled Logic variable. On OFF, also trigger the
  // "Heating switched off" flow for an immediate turn-off of all devices.
  async function toggleMaster(next) {
    const prev = heatingEnabled;
    setErr('');
    setMasterBusy(true);
    setHeatingEnabled(next);
    try {
      const r = await fetch('/api/homey/heating', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: next }),
      });
      const data = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(data.error || 'Kunne ikke ændre varmen');
      if (!next) {
        const offFlow = (flows || []).find((f) => /switched\s*off/i.test(f.name) && /heat|varme/i.test(f.name));
        if (offFlow) {
          await fetch('/api/homey/reset', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ flowId: offFlow.id, advanced: offFlow.type === 'advanced' }),
          });
        }
      }
      [1500, 3500].forEach((ms) => setTimeout(loadStatus, ms));
      setTimeout(() => onReload && onReload(), 2000);
    } catch (e) {
      setErr(String(e.message || e));
      setHeatingEnabled(prev);
    } finally {
      setMasterBusy(false);
    }
  }

  // A plug room has no device target: ask room_heating.js through the API, then start the room's
  // target flow so the script acts now. Without that flow its next run (≤ 5 min) picks it up.
  async function sendPlugTarget(room, target) {
    try {
      const r = await fetch('/api/homey/heating', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ room: room.key, target }),
      });
      const data = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(data.error || 'Kunne ikke sætte målet');
      const flow = (flows || []).find((f) => f.name === room.targetFlow);
      if (flow) {
        await fetch('/api/homey/reset', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ flowId: flow.id, advanced: flow.type === 'advanced' }),
        });
      }
      [2000, 5000, 10000, 20000].forEach((ms) => setTimeout(loadStatus, ms));
      setTimeout(() => onReload && onReload(), 5000);
    } catch (e) {
      setErr(String(e.message || e));
      setOptTarget((prev) => { const n = { ...prev }; delete n[room.key]; return n; });
      setOptManual((prev) => { const n = { ...prev }; delete n[room.zone]; return n; });
      loadStatus();
    }
  }

  // Manual target change. Tado: setting the device target trips the script's manual-intervention
  // detection. Plug room: the script is asked directly. Either way it holds "manual" for
  // manualOverrideDuration minutes.
  function adjustTarget(room, d, delta) {
    if (d.setTarget == null || (room.thermostatId && !onControl)) return;
    const next = Math.max(TARGET_MIN, Math.min(TARGET_MAX, Math.round((d.setTarget + delta) * 2) / 2));
    if (next === d.setTarget) return;
    setErr('');
    if (room.thermostatId) {
      // Set ONLY the setpoint (like changing it in the Tado app) — sending onoff can make Tado
      // resume its schedule and discard the overlay we're setting in the same request.
      onControl(room.thermostatId, { target_temperature: next });
      // Reconcile: re-pull device state (Tado catches up) and heating status (script flags manual).
      [5000, 12000, 20000].forEach((ms) => setTimeout(() => onReload && onReload(), ms));
      [4000, 8000, 15000].forEach((ms) => setTimeout(loadStatus, ms));
    } else {
      // Several presses in a row end in one request and one script run.
      clearTimeout(plugTargetTimers.current[room.key]);
      plugTargetTimers.current[room.key] = setTimeout(() => sendPlugTarget(room, next), 800);
    }
    // Hold the new setpoint on screen until the device or script shows it, so a refresh that
    // reads the not-yet-updated value doesn't flicker it back.
    setOptTarget((prev) => ({ ...prev, [room.key]: { value: next, ts: Date.now() } }));
    // We just triggered manual override — show the Manual badge immediately (sticky).
    setOptManual((prev) => ({ ...prev, [room.zone]: { at: Date.now(), expires: Date.now() + (room.manualDuration || 90) * 60000 } }));
  }

  async function runAction(room, action) {
    const flow = flowFor(room, action);
    if (!flow) { setErr(`Intet flow hedder "${room.code} - Heating ${action.flow}" i Homey.`); return; }
    const bk = `${room.key}:${action.key}`;
    setErr('');
    setBusy((prev) => new Set(prev).add(bk));
    // Optimistically reflect the new mode so the badge appears instantly (boost/pause = 60 min).
    setStatus((prev) => ({ ...prev, [room.zone]: optimisticMode(prev[room.zone], action.key, Date.now()) }));
    setOptManual((prev) => { const n = { ...prev }; delete n[room.zone]; return n; }); // boost/pause/reset override manual
    clearTimeout(plugTargetTimers.current[room.key]); // a target not sent yet is replaced as well
    setOptTarget((prev) => { const n = { ...prev }; delete n[room.key]; return n; });
    try {
      const r = await fetch('/api/homey/reset', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ flowId: flow.id, advanced: flow.type === 'advanced' }),
      });
      const data = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(data.error || 'Kunne ikke starte flowet');
      // The flow runs the script, which publishes HeatingStatus after a few seconds —
      // re-poll a few times to replace the optimistic value with the real one.
      [1500, 3500, 6000].forEach((ms) => setTimeout(loadStatus, ms));
      setTimeout(() => onReload && onReload(), 2500);
    } catch (e) {
      setErr(String(e.message || e));
      loadStatus(); // revert optimistic state to reality
    } finally {
      setBusy((prev) => { const n = new Set(prev); n.delete(bk); return n; });
    }
  }

  const masterOff = heatingEnabled === false;

  // Which cards are open on a phone (wide screens show them all open).
  const wide = useWide();
  const [openRooms, setOpenRooms] = useState({});
  useEffect(() => {
    try { setOpenRooms(JSON.parse(localStorage.getItem('heating_open') || '{}')); } catch { /* ignore */ }
  }, []);
  const toggleOpen = (key) => setOpenRooms((prev) => {
    const next = { ...prev, [key]: !prev[key] };
    try { localStorage.setItem('heating_open', JSON.stringify(next)); } catch { /* ignore */ }
    return next;
  });

  // The flows are found by name. Only a flow that is missing needs picking by hand.
  const flowMissing = (flows || []).length > 0
    && HEATING_ROOMS.some((room) => HEATING_ACTIONS.some((a) => !flowFor(room, a)));

  const rooms = HEATING_ROOMS.map((room) => ({ room, d: loaded ? roomData(room) : null }));
  const found = rooms.filter(({ d }) => d);
  const heatingCount = masterOff ? 0 : found.filter(({ d }) => (d.kind === 'tado' ? d.power > 0 : d.plugOn)).length;
  const outside = (devices || [])
    .map((dev) => (dev.capabilities || {})['measure_temperature.outside'])
    .find((v) => typeof v === 'number');

  let title = 'Varme';
  let sub = 'Henter status…';
  if (masterOff) {
    title = 'Varmen er slukket';
    sub = outside != null ? `${dec1(outside)}° ude` : '';
  } else if (loaded && heatingEnabled != null) {
    title = heatingCount > 0 ? `${heatingCount} af ${found.length} rum varmer` : 'Ingen rum varmer';
    sub = outside != null ? `${dec1(outside)}° ude` : 'Rummene følger tidsplanen';
  }

  return (
    <div className={styles.wrap}>
      <section className={styles.summary} data-off={masterOff || undefined} data-heating={heatingCount > 0 || undefined}>
        <span className={styles.summaryIcon} aria-hidden="true">
          {masterOff ? <Snowflake size={22} /> : <Flame size={22} />}
        </span>
        <div className={styles.summaryText}>
          <h2 className={styles.summaryTitle}>{title}</h2>
          {(masterBusy || sub) && <div className={styles.summarySub}>{masterBusy ? 'Opdaterer…' : sub}</div>}
        </div>
        <Toggle
          size="lg" on={!!heatingEnabled} label="Varmeanlæg"
          title={heatingEnabled ? 'Sluk al varme' : 'Tænd varmen'}
          onChange={(v) => { if (masterBusy) return; if (v) toggleMaster(true); else setAskOff((a) => !a); }}
        />
        {askOff && !masterOff && (
          <Confirm action="Sluk varmen" onCancel={() => setAskOff(false)} onConfirm={() => { setAskOff(false); toggleMaster(false); }}>
            Sluk varmen i alle rum?
          </Confirm>
        )}
      </section>

      {err && <ErrorBox style={{ margin: 0 }}>{err}</ErrorBox>}

      <div className={styles.rooms}>
        {rooms.map(({ room, d }) => {
          // Why the room is (not) heating — the one main reason plus the other factors.
          const why = d ? explainHeating({
            sc: d.sc, heatingEnabled, kind: d.kind, power: d.power, plugOn: d.plugOn, temp: d.temp,
            plugsOn: d.plugsOn ?? null, plugCount: d.plugCount ?? null, escalateAfter: room.staging?.escalateAfter ?? null,
            deviceTarget: d.kind === 'plug' ? d.setTarget : d.deviceTarget, liveWindow: d.liveWindow, liveClosedAt: d.liveClosedAt, mode: d.mode, modeExpires: d.modeExpires,
            manualMinutes: room.manualDuration, loading: !statusLoaded, now,
          }) : null;
          const actions = HEATING_ACTIONS.map((a) => {
            const flow = flowFor(room, a);
            const isBusy = busy.has(`${room.key}:${a.key}`);
            const ui = HEAT_ACTION_UI[a.key] || { Icon: Activity, cls: '' };
            return {
              key: a.key, label: actionLabel(a), Icon: ui.Icon, cls: ui.cls, busy: isBusy,
              active: !!d && !masterOff && d.mode === a.key, // Boost or Pause is running
              disabled: isBusy || !flow || masterOff,
              title: masterOff ? 'Varmeanlægget er slukket' : flow ? `Kører flowet: ${flow.name}` : `Intet flow hedder "${room.code} - Heating ${a.flow}"`,
              onClick: () => runAction(room, a),
            };
          });
          return (
            <RoomCard
              key={room.key} room={room} d={d} loaded={loaded} why={why} now={now} nowMin={nowMin}
              slots={slotsFor(room)}
              open={!!openRooms[room.key]} visible={wide || !!openRooms[room.key]} onToggle={() => toggleOpen(room.key)}
              systemOff={masterOff} onAdjust={(delta) => adjustTarget(room, d, delta)} actions={actions}
              scale={scale} onRange={(lo, hi) => setRanges((prev) => ({ ...prev, [room.key]: [lo, hi] }))}
            />
          );
        })}
      </div>

      {(flowMissing || showConfig) && (
      <div className={styles.setup}>
        <button type="button" className="hd-btn hd-btn-ghost hd-btn-sm" onClick={() => setShowConfig((s) => !s)} aria-expanded={showConfig}>
          <Settings2 size={15} /> Flow-kobling
          <ChevronDown size={15} className={cx(styles.setupChev, showConfig && styles.setupChevOpen)} />
        </button>
        {showConfig && (
          <div className={cx('hd-card hd-card-pad', styles.cfgCard)}>
            {HEATING_ROOMS.map((room) => (
              <div key={room.key} className={styles.cfgRow}>
                <span className={styles.cfgRoom}>{room.label}</span>
                {HEATING_ACTIONS.map((a) => {
                  const flow = flowFor(room, a);
                  return (
                    <label key={a.key} className={styles.cfgField}>
                      <span>{actionLabel(a)}</span>
                      <select
                        className="hd-select hd-select-sm" value={flow ? flow.id : ''}
                        onChange={(e) => setFlowFor(room.key, a.key, e.target.value)}
                      >
                        <option value="">— intet —</option>
                        {flowOptions.map((f) => (<option key={f.id} value={f.id}>{f.name}</option>))}
                      </select>
                    </label>
                  );
                })}
              </div>
            ))}
          </div>
        )}
      </div>
      )}
    </div>
  );
}
