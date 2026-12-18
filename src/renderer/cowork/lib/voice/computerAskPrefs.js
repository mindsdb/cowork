// Settings › Agent › Computer control › "Ask before" (ENG-5770): which
// clicks wait for the person's yes, one switch per category of the shared
// table (src/shared/voice-risky-actions.ts): deleting something (on by
// default), buying or paying, and sending, posting or calling (both off).
// Saved on this device and applied at once, not with the settings form,
// until the server keeps them with the user's settings.

import { useSyncExternalStore } from 'react';
import { askBeforeOf } from '../../../../shared/voice-risky-actions';

const KEY = 'cowork.computerAskBefore';
const listeners = new Set();
let current = null;

function read() {
  try {
    return askBeforeOf(JSON.parse(window.localStorage.getItem(KEY) || '{}'));
  } catch {
    return askBeforeOf(null);
  }
}

/** The switches now: {delete, buy, send}. */
export function getAskBefore() {
  if (!current) current = read();
  return current;
}

/** Turns one category's switch on or off, saved at once. */
export function setAskBefore(category, value) {
  current = askBeforeOf({ ...getAskBefore(), [category]: value === true });
  try {
    window.localStorage.setItem(KEY, JSON.stringify(current));
  } catch { /* kept for this session */ }
  listeners.forEach((fn) => fn());
}

function subscribe(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** The switches, re-rendering when one changes. */
export function useAskBefore() {
  return useSyncExternalStore(subscribe, getAskBefore, getAskBefore);
}

/** For tests: forget what was read. */
export function resetAskBeforeForTests() {
  current = null;
}
