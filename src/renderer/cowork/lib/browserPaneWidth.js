import { useState, useSyncExternalStore } from 'react';
import { BROWSER_SHARE_DEFAULT, SHARE_MAX, SHARE_MIN } from '../components/doc/docLayout';
import { useNativeOverlay } from './nativeOverlay';

/* The browser pane's width beside the chat, as a share of the chat area. One
   value for every task and for Home, kept in localStorage across restarts. */

const STORAGE_NAME = 'anton.browserPane.share';

const clamp = (share) => Math.max(SHARE_MIN, Math.min(SHARE_MAX, share));

/** @type {number | null} null until the first read. */
let share = null;
const listeners = new Set();

function read() {
  try {
    const raw = window.localStorage.getItem(STORAGE_NAME);
    const stored = raw === null ? Number.NaN : Number(raw);
    return Number.isFinite(stored) ? clamp(stored) : BROWSER_SHARE_DEFAULT;
  } catch {
    return BROWSER_SHARE_DEFAULT;
  }
}

function current() {
  if (share === null) share = read();
  return share;
}

function subscribe(listener) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** @param {number} next */
export function setBrowserPaneShare(next) {
  const value = clamp(next);
  if (value === current()) return;
  share = value;
  try {
    window.localStorage.setItem(STORAGE_NAME, String(value));
  } catch { /* storage unavailable: the width lasts until the app restarts */ }
  for (const listener of listeners) listener();
}

/**
 * The shared width, and a drag state local to the caller. While it drags,
 * the desktop's native view parks, since it would catch the pointer.
 */
export function useBrowserPaneShare() {
  const value = useSyncExternalStore(subscribe, current, current);
  const [resizing, setResizing] = useState(false);
  useNativeOverlay(resizing);
  return { share: value, setShare: setBrowserPaneShare, resizing, setResizing };
}

export function resetBrowserPaneShareForTests() {
  share = null;
}
