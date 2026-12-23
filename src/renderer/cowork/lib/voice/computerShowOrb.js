// Settings › Agent › Computer control › "Show the orb while acting" (ENG-5770, the action orb): a small orb flies
// out of the bear orb to what each voice step touches. Off by default (the owner: "hide the cursor/orb"); the steps
// themselves still show. Main keeps the switch (computer-ask-before.ts,
// createShowOrbStore) and reads it for every step; this is the window's copy, read from main once and saved to it at
// once, like "Ask before" (computerAskPrefs.js). A copy on this device shows it before main answers.

import { useSyncExternalStore } from 'react';
import { host } from '../../../platform/host';

const STORAGE_NAME = 'cowork.computerShowOrb';
const listeners = new Set();
let current = null;
let loaded = false;

function read() {
  try {
    return window.localStorage.getItem(STORAGE_NAME) === 'on';
  } catch {
    return false;
  }
}

function keep(on) {
  try { window.localStorage.setItem(STORAGE_NAME, on ? 'on' : 'off'); } catch { /* shown, not kept */ }
}

// Main's switch, once: it wins over this device's copy.
function load() {
  if (loaded) return;
  loaded = true;
  if (!host.computerCapabilities().includes('open_app')) return;
  void Promise.resolve(host.computerNav('show_orb', {}))
    .then((answer) => {
      if (typeof answer?.on !== 'boolean') return;
      current = answer.on;
      keep(current);
      listeners.forEach((fn) => fn());
    })
    .catch(() => {});
}

/** Whether the action orb shows while the computer is used. */
export function getShowOrb() {
  if (current === null) current = read();
  load();
  return current;
}

/** Turns it on or off, saved at once. */
export function setShowOrb(on) {
  current = on === true;
  keep(current);
  if (host.computerCapabilities().includes('open_app')) void Promise.resolve(host.computerNav('set_show_orb', { on: current })).catch(() => {});
  listeners.forEach((fn) => fn());
}

function subscribe(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** The switch, re-rendering when it changes. */
export function useShowOrb() {
  return useSyncExternalStore(subscribe, getShowOrb, getShowOrb);
}

/** For tests: forget what was read. */
export function resetShowOrbForTests() {
  current = null;
  loaded = false;
}
