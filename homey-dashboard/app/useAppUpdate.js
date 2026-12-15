'use client';

// A dashboard on a phone's home screen has no reload button and can stay open for days. It asks the
// server for its version when it is brought back to the screen and every five minutes while it is
// there, and reloads when the server runs another one: at once when it was just opened, otherwise
// when nobody has touched it for half a minute.

import { useCallback, useEffect, useRef } from 'react';
import { APP_VERSION } from '../lib/version';

const CHECK_MS = 5 * 60000;
const IDLE_MS = 30000;
const TRIED_KEY = 'hd-reloaded-for';

async function serverVersion() {
  try {
    const r = await fetch('/api/version', { cache: 'no-store' });
    return r.ok ? (await r.json()).version || null : null;
  } catch {
    return null; // offline, or the server is starting up: the next check will tell
  }
}

// One reload by itself per version: should it bring the old page back, it must not go on for ever.
function reloadOnce(version) {
  try {
    if (sessionStorage.getItem(TRIED_KEY) === version) return;
    sessionStorage.setItem(TRIED_KEY, version);
  } catch {
    return; // storage blocked: "Opdater nu" still reloads
  }
  window.location.reload();
}

const typing = () => /^(INPUT|TEXTAREA|SELECT)$/.test((document.activeElement || {}).tagName || '');

/** Keeps the page at the server's version. Returns a check for the menu that reloads at once. */
export function useAppUpdate() {
  const lastTouch = useRef(0);

  useEffect(() => {
    let waiting = null; // a newer version that waits for a quiet moment
    let checkedAt = Date.now();
    const touched = () => { lastTouch.current = Date.now(); };

    async function check(opened) {
      checkedAt = Date.now();
      const version = await serverVersion();
      if (!version) return;
      waiting = version !== APP_VERSION ? version : null;
      if (waiting && opened && lastTouch.current < checkedAt) reloadOnce(waiting);
    }
    function onVisible() {
      if (!document.hidden) check(true);
    }
    const iv = setInterval(() => {
      if (document.hidden) return;
      if (Date.now() - checkedAt >= CHECK_MS) check(false);
      else if (waiting && Date.now() - lastTouch.current > IDLE_MS && !typing()) reloadOnce(waiting);
    }, 10000);

    const events = ['pointerdown', 'keydown', 'scroll'];
    events.forEach((name) => window.addEventListener(name, touched, { passive: true, capture: true }));
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      clearInterval(iv);
      events.forEach((name) => window.removeEventListener(name, touched, { capture: true }));
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, []);

  return useCallback(async () => {
    const version = await serverVersion();
    if (version && version !== APP_VERSION) window.location.reload();
  }, []);
}
