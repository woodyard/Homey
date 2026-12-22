'use client';

// The app's chrome: the top bar, the navigation and the menu.
// Phones and small tablets get a bottom bar in thumb reach with the main tabs and a Menu
// button; wider screens get the tabs in the top bar, all of them where there is room, and a menu
// button on the right. The menu holds the tabs that are not in the bar, the theme, Refresh and
// Disconnect.
// tabs: [key, label, Icon, shortLabel?] · primary: the keys that get a place in the bar.

import { useEffect, useState } from 'react';
import {
  ChevronRight, House, LoaderCircle, LogOut, Menu, Monitor, Moon, RefreshCw, Sun, X,
} from 'lucide-react';
import { cx, SPIN } from './ui';
import styles from './AppChrome.module.css';

const THEMES = [
  ['system', 'Auto', Monitor],
  ['light', 'Lyst', Sun],
  ['dark', 'Mørkt', Moon],
];

export default function AppChrome({
  tabs, primary, tab, onSelect, dateLabel, timeLabel, signedIn, homeyName, version,
  liveEnabled, live, refreshing, countdown, onRefresh, themePref, onTheme,
}) {
  const [open, setOpen] = useState(false);

  const toItem = ([key, label, Icon, short]) => ({ key, label, Icon, short: short || label });
  const all = tabs.map(toItem);
  const main = all.filter((t) => primary.includes(t.key));
  const more = all.filter((t) => !primary.includes(t.key));
  const active = tabs.find((t) => t[0] === tab);
  const activeMore = more.find((t) => t.key === tab);
  const MenuIcon = activeMore ? activeMore.Icon : Menu;

  useEffect(() => {
    if (!open) return undefined;
    const onKey = (e) => { if (e.key === 'Escape') setOpen(false); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);

  // The tabs differ in length, so a new one starts from the top. So does the current one.
  function choose(key) {
    setOpen(false);
    onSelect(key);
    window.scrollTo(0, 0);
  }

  // What the dot means. It opens the menu, where the same words stand: a phone has no tooltip.
  const liveNote = live ? 'Ændringer i Homey vises med det samme' : 'Forbinder til Homey, henter imens hvert 20. sekund';
  const liveDot = liveEnabled && signedIn && (
    <button
      type="button" className={styles.live} data-live={live || undefined} onClick={() => setOpen((v) => !v)}
      title={liveNote} aria-label={`${live ? 'Live' : 'Forbinder'}: ${liveNote}. Åbn menuen`}
    >
      {live ? <span className="hd-live-dot" /> : <LoaderCircle size={13} style={SPIN} />}
      <span className={styles.liveText}>{live ? 'Live' : 'Forbinder…'}</span>
    </button>
  );

  return (
    <>
      <header className={styles.top}>
        <div className={styles.topRow}>
          <div className={styles.brand}>
            <span className={styles.mark} aria-hidden="true"><House size={17} strokeWidth={2.3} /></span>
            <h1 className={styles.title}>
              <span className={styles.titlePage}>{active ? active[1] : '\u00a0'}</span>
              <span className={styles.titleBrand}>Skovgaard</span>
            </h1>
          </div>

          <nav className={styles.tabs} aria-label="Sektioner">
            {all.map(({ key, label, short, Icon }) => (
              <button
                key={key} type="button" onClick={() => choose(key)} aria-label={label}
                className={cx(styles.tab, tab === key && styles.tabActive, !primary.includes(key) && styles.tabMore)}
                aria-current={tab === key ? 'page' : undefined}
              >
                <Icon size={16} strokeWidth={2} />
                {short}
              </button>
            ))}
          </nav>

          <div className={styles.right}>
            {dateLabel && <span className={styles.clock}>{dateLabel} · {timeLabel}</span>}
            {liveDot}
            <button
              type="button" className={cx('hd-icon-btn', styles.menuBtn)} onClick={() => setOpen((v) => !v)}
              aria-expanded={open} aria-controls="app-menu" aria-label="Menu"
            >
              {open ? <X size={18} /> : <Menu size={18} />}
            </button>
          </div>
        </div>
      </header>

      <nav className={styles.bar} aria-label="Sektioner">
        {main.map(({ key, short, Icon }) => (
          <button
            key={key} type="button" onClick={() => choose(key)}
            className={cx(styles.barBtn, tab === key && !open && styles.barBtnActive)}
            aria-current={tab === key ? 'page' : undefined}
          >
            <span className={styles.barIcon}><Icon size={20} strokeWidth={2} /></span>
            <span className={styles.barLabel}>{short}</span>
          </button>
        ))}
        <button
          type="button" onClick={() => setOpen((v) => !v)}
          className={cx(styles.barBtn, (activeMore || open) && styles.barBtnActive)}
          aria-expanded={open} aria-controls="app-menu"
        >
          <span className={styles.barIcon}>{open ? <X size={20} strokeWidth={2} /> : <MenuIcon size={20} strokeWidth={2} />}</span>
          <span className={styles.barLabel}>{activeMore && !open ? activeMore.short : 'Menu'}</span>
        </button>
      </nav>

      {open && (
        <>
          <button type="button" className={styles.backdrop} aria-label="Luk menu" onClick={() => setOpen(false)} />
          <div id="app-menu" className={styles.sheet} role="dialog" aria-label="Menu">
            <div className={styles.grab} aria-hidden="true" />
            <div className={cx(styles.group, styles.groupMore)}>
              {more.map(({ key, label, Icon }) => (
                <button
                  key={key} type="button" onClick={() => choose(key)}
                  className={cx(styles.row, tab === key && styles.rowActive)}
                  aria-current={tab === key ? 'page' : undefined}
                >
                  <span className={styles.rowIcon}><Icon size={19} strokeWidth={2} /></span>
                  <span className={styles.rowLabel}>{label}</span>
                  <ChevronRight size={17} className={styles.rowChev} />
                </button>
              ))}
            </div>

            <div className={styles.group}>
              <div className={styles.themeRow}>
                <span className={styles.rowLabel}>Tema</span>
                <div className="hd-seg" role="group" aria-label="Tema">
                  {THEMES.map(([key, label, Icon]) => (
                    <button key={key} type="button" aria-pressed={themePref === key} onClick={() => onTheme(key)}>
                      <Icon size={14} /> {label}
                    </button>
                  ))}
                </div>
              </div>
              {signedIn && (
                <button type="button" className={styles.row} onClick={onRefresh} disabled={refreshing}>
                  <span className={styles.rowIcon}><RefreshCw size={19} strokeWidth={2} style={refreshing ? SPIN : undefined} /></span>
                  <span className={styles.rowLabel}>
                    {refreshing ? 'Opdaterer…' : 'Opdater nu'}
                    {liveEnabled && <span className={styles.rowSub}>{liveNote}</span>}
                  </span>
                  {live
                    ? <span className={cx(styles.rowNote, styles.rowLive)}><span className="hd-live-dot" /> Live</span>
                    : <span className={styles.rowNote}>{`om ${countdown} s`}</span>}
                </button>
              )}
              {signedIn && (
                <a className={styles.row} href="/api/auth/logout">
                  <span className={styles.rowIcon}><LogOut size={19} strokeWidth={2} /></span>
                  <span className={styles.rowLabel}>Log af</span>
                  {homeyName && <span className={styles.rowNote}>{homeyName}</span>}
                </a>
              )}
            </div>

            <div className={styles.foot}>Skovgaard Dashboard · v{version}</div>
          </div>
        </>
      )}
    </>
  );
}
