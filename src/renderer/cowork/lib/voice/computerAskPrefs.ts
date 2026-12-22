// Settings › Agent › Computer control › "Ask before" (ENG-5770): which
// clicks wait for the person's yes, one switch per category of the shared
// table (src/shared/voice-risky-actions.ts): deleting something (on by
// default), buying or paying, and sending, posting or calling (both off).
// Main keeps them (computer-ask-before.ts) and its guard reads them for
// every risky click; this is the window's copy, read from main once and
// saved to it at once, not with the settings form. A copy on this device
// shows them before main answers.

import { useSyncExternalStore } from 'react';
import { host } from '../../../platform/host';
import { askBeforeOf, type AskCategory, type AskBefore } from '../../../../shared/voice-risky-actions';

const KEY = 'cowork.computerAskBefore';
const listeners = new Set<() => void>();
let current: AskBefore | null = null;

function read() {
  try {
    return askBeforeOf(JSON.parse(window.localStorage.getItem(KEY) || '{}'));
  } catch {
    return askBeforeOf(null);
  }
}

// Main's switches win over this device's copy. Read through host.computerSetting, whatever Computer control says;
// `loaded` only once main has answered, so a read that failed is tried again.
let loaded = false;
let loading = false;
function load() {
  if (loaded || loading) return;
  loading = true;
  void Promise.resolve(host.computerSetting('ask_before', {}))
    .then((answer) => {
      if (!answer?.ask) return;
      loaded = true;
      current = askBeforeOf(answer.ask);
      try { window.localStorage.setItem(KEY, JSON.stringify(current)); } catch { /* shown, not kept */ }
      listeners.forEach((fn) => fn());
    })
    .catch(() => {})
    .finally(() => { loading = false; });
}

/** The switches now: {delete, buy, send}. */
export function getAskBefore() {
  if (!current) current = read();
  load();
  return current;
}

/** Turns one category's switch on or off, saved at once. */
export function setAskBefore(category: AskCategory, value: boolean) {
  current = askBeforeOf({ ...getAskBefore(), [category]: value === true });
  try {
    window.localStorage.setItem(KEY, JSON.stringify(current));
  } catch { /* kept for this session */ }
  // Main's guard reads its own copy. Before main has answered, only the switch changed goes: this device's copy of
  // the others may be older than main's (a send:false from before sending asked by default) and must not overwrite it.
  void Promise.resolve(host.computerSetting('set_ask_before', { ask: loaded ? current : { [category]: value === true } })).catch(() => {});
  listeners.forEach((fn) => fn());
}

function subscribe(fn: () => void) {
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
  loaded = false;
  loading = false;
}
