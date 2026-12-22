'use client';

// BMW: the car, from the Homey app "BMW / Mini Connected". Three cards: battery and charging,
// what is locked and closed, and the tyres. Anything that needs attention stands on top.
// Read-only: BMW only lets others read. What the app does not show as capabilities comes from the
// "bmw-data" script (lib/car.js); without it those fields are left out.

import { useEffect, useState } from 'react';
import {
  AppWindow, BatteryMedium, Car, Clock, DoorClosed, Fan, Gauge, Lock, LockOpen, ShieldCheck, ShieldOff,
  TriangleAlert, Wrench, Zap,
} from 'lucide-react';
import { carDetails } from '../lib/car';
import { dec1 } from '../lib/format';
import { BmwLogo } from './BmwLogo';
import { clockFmt, Fact, num, ProgressRing } from './deviceParts';
import { cx, Empty } from './ui';
import parts from './OtherTab.module.css';
import styles from './CarTab.module.css';

// ev_charging_state is Homey's own set of values.
const CHARGING = {
  plugged_in_charging: 'Lader', plugged_in_discharging: 'Aflader', plugged_in_paused: 'Ladepause',
  // The app says "plugged_out" of any car that is not charging, also with the cable in
  plugged_in: 'I stik', plugged_out: 'Lader ikke',
};
const OPENING = { OPEN: 'Åbne', INTERMEDIATE: 'På klem', CLOSED: 'Lukkede' };
const CLIMATE = { HEATING: 'Varmer', COOLING: 'Køler', VENTILATION: 'Ventilerer' };
const LOW_BATTERY = 20;
const dayFmt = new Intl.DateTimeFormat('da-DK', { timeZone: 'Europe/Copenhagen', day: 'numeric', month: 'long' });
const listOf = (names) => (names.length > 1 ? `${names.slice(0, -1).join(', ')} og ${names.at(-1)}` : names[0]);
const km = (v) => `${Math.round(v).toLocaleString('da-DK')} km`;

function CarPage({ device, details }) {
  const c = device.capabilities || {};
  const [status, setStatus] = useState(null); // what the bmw-data script published last
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!details) return undefined;
    let cancelled = false;
    async function load() {
      try {
        const r = await fetch('/api/homey/car');
        const data = await r.json();
        if (!cancelled && r.ok) setStatus(data.status);
      } catch { /* keep the last one; it is dropped when it gets too old */ }
      if (!cancelled) setNow(Date.now());
    }
    load();
    const iv = setInterval(load, 30000);
    return () => { cancelled = true; clearInterval(iv); };
  }, [details]);

  const more = details ? carDetails(status, c, now) : null;
  const battery = num(c.measure_battery);
  const range = num(c.range_capability);
  const mileage = num(c.mileage_capability);
  const charging = more ? more.charging : c.ev_charging_state === 'plugged_in_charging';
  let plug = CHARGING[c.ev_charging_state];
  if (more?.failed) plug = 'Ladefejl';
  else if (more?.paused) plug = 'Ladepause';
  else if (more?.full) plug = 'Færdigladet';
  else if (/^plugged_(in|out)$/.test(c.ev_charging_state) && more?.plugged != null) plug = more.plugged ? 'I stik' : 'Ikke i stik';
  const doors = OPENING[c.door_state_capability];
  const windows = OPENING[c.window_state_capability];
  const climate = CLIMATE[c.climate_status_capability];
  // The app's "alarm" is no alarm: it means the car is not locked. (It also says so before BMW
  // has sent any lock status, which needs CarData Streaming set up on BMW's site.)
  const locked = typeof c.alarm_generic === 'boolean' ? !c.alarm_generic : null;
  const lowTyres = (more?.tyres || []).filter((t) => t.low);
  const notes = [
    device.available === false && 'Homey har ikke forbindelse til bilen. Tallene kan være gamle',
    more?.failed && 'Bilen melder fejl ved opladningen',
    c.door_state_capability === 'OPEN' && (more?.openDoors.length ? `Åben: ${listOf(more.openDoors)}` : 'En dør eller klap er åben'),
    more?.openWindows.length ? `${c.window_state_capability === 'OPEN' ? 'Åben' : 'På klem'}: ${listOf(more.openWindows)}`
      : { OPEN: 'Et vindue er åbent', INTERMEDIATE: 'Et vindue står på klem' }[c.window_state_capability],
    lowTyres.length > 0 && `Lavt dæktryk: ${listOf(lowTyres.map((t) => `${t.wheel} ${dec1(t.bar)} bar`))}`,
  ].filter(Boolean);
  const low = battery != null && battery < LOW_BATTERY && !charging;
  const tone = low ? 'var(--warn)' : charging ? 'var(--accent)' : 'var(--good)';
  const model = String(device.name || 'Bil').replace(/\s*\([^)]*\)\s*$/, ''); // the name ends in the chassis number
  const closed = locked != null || doors || windows || more?.armed != null;

  return (
    <div className={styles.page}>
      {notes.length > 0 && (
        <div className={styles.notes}>
          {notes.map((text) => (
            <div key={text} className={parts.note} data-tone="warn"><TriangleAlert size={18} strokeWidth={2.2} />{text}</div>
          ))}
        </div>
      )}

      <article className={parts.card} data-state={charging ? 'running' : 'idle'}>
        <div className={styles.head}>
          <BmwLogo size={52} className={styles.logo} />
          <h2 className={cx(parts.title, styles.model)}>{model}</h2>
          {plug && <span className={parts.status}>{plug}</span>}
        </div>

        {(battery != null || range != null) && (
          <div className={parts.hero} style={{ '--tone': tone }}>
            {battery != null && (
              <ProgressRing progress={battery / 100}>
                <span className={parts.left}>{Math.round(battery)} %</span>
                <span className={parts.leftLabel}>batteri</span>
              </ProgressRing>
            )}
            <div className={parts.heroText}>
              {range != null && (
                <>
                  <div className={styles.range}>{Math.round(range)} km</div>
                  <div className={parts.phase}>rækkevidde</div>
                </>
              )}
              {more?.kwh && <div className={parts.done}><b>{Math.round(more.kwh.now)}</b> af {Math.round(more.kwh.full)} kWh</div>}
            </div>
          </div>
        )}

        <dl className={cx(parts.facts, styles.facts)}>
          {more?.doneAt && <Fact icon={Clock} label="Færdig" value={`ca. ${clockFmt.format(more.doneAt)}`} />}
          {more?.target != null && <Fact icon={BatteryMedium} label="Lader til" value={`${Math.round(more.target)} %`} />}
          {more?.kw != null && <Fact icon={Zap} label="Ladeeffekt" value={`${dec1(more.kw)} kW`} />}
          {climate && <Fact icon={Fan} label="Klima" value={climate} />}
          {more?.warmingBattery && <Fact icon={BatteryMedium} label="Batteri" value="Forvarmer" />}
          {mileage != null && mileage > 0 && <Fact icon={Gauge} label="Kilometertal" value={km(mileage)} />}
          {more?.serviceKm != null && <Fact icon={Wrench} label="Service om" value={km(more.serviceKm)} />}
        </dl>
      </article>

      {closed && (
        <article className={parts.card}>
          <h2 className={parts.title}>Låst og lukket</h2>
          <dl className={cx(parts.facts, styles.facts)}>
            {locked != null && <Fact icon={locked ? Lock : LockOpen} label="Lås" value={locked ? 'Låst' : 'Ulåst'} />}
            {more?.armed != null && <Fact icon={more.armed ? ShieldCheck : ShieldOff} label="Tyverialarm" value={more.armed ? 'Slået til' : 'Slået fra'} />}
            {doors && <Fact icon={DoorClosed} label="Døre og klapper" value={doors} />}
            {windows && <Fact icon={AppWindow} label="Vinduer" value={windows} />}
          </dl>
        </article>
      )}

      {more?.tyres && (
        <article className={parts.card}>
          <h2 className={parts.title}>Dæktryk <span className={styles.unit}>bar</span></h2>
          <div className={parts.facts}>
            {more.tyres.map((t) => (
              <div key={t.id} className={styles.tyre} data-low={t.low || undefined}>
                <span>{t.label}</span>
                <b>{t.bar == null ? '—' : dec1(t.bar)}</b>
                {t.target != null && <small>anbefalet {dec1(t.target)}</small>}
              </div>
            ))}
          </div>
        </article>
      )}

      {more?.heardAt && (
        <p className={styles.heard}>
          Bilen sendte sidst data {now - more.heardAt > 12 * 3600000 && `${dayFmt.format(more.heardAt)} `}kl. {clockFmt.format(more.heardAt)}
        </p>
      )}
    </div>
  );
}

export default function CarTab({ devices, loaded }) {
  const cars = (devices || []).filter((d) => d.class === 'car');
  if (!loaded) {
    return (
      <div className={styles.page} role="status" aria-label="Henter bilen">
        {[260, 230, 190].map((height) => <div key={height} className="hd-skeleton" style={{ height }} />)}
      </div>
    );
  }
  if (!cars.length) return <Empty icon={Car}>Ingen bil fundet i Homey.</Empty>;
  // The script publishes one car, so with several there is no telling whose details they are
  return cars.map((d) => <CarPage key={d.id} device={d} details={cars.length === 1} />);
}
