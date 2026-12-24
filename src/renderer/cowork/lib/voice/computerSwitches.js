// Settings › Agent › Computer control's on/off switches that main keeps (computer-ask-before.ts, createSwitchStore)
// and reads itself, each off by default:
// - "Show the orb while acting" (ENG-5770, the action orb): a small orb flies out of the bear orb to what each voice
//   step touches (the owner: "hide the cursor/orb"); the steps themselves still show.
// - "Ask before Anton uses the screen": Anton's desktop work waits for a quiet moment and takes the screen without
//   asking (the owner's decision), unless this is on.
// This is the window's copy of each, read from main once and saved to it at once, like "Ask before"
// (computerAskPrefs.js). A copy on this device shows it before main answers.

import { useSyncExternalStore } from 'react';
import { host } from '../../../platform/host';

function mainSwitch(storageName, readOp, setOp) {
  const listeners = new Set();
  let current = null;
  let loaded = false;
  let loading = false;
  const read = () => {
    try { return window.localStorage.getItem(storageName) === 'on'; } catch { return false; }
  };
  const keep = (on) => {
    try { window.localStorage.setItem(storageName, on ? 'on' : 'off'); } catch { /* shown, not kept */ }
  };
  // Main's switch wins over this device's copy. Read through host.computerSetting, whatever Computer control says;
  // `loaded` only once main has answered, so a read that failed is tried again.
  const load = () => {
    if (loaded || loading) return;
    loading = true;
    void Promise.resolve(host.computerSetting(readOp, {}))
      .then((answer) => {
        if (typeof answer?.on !== 'boolean') return;
        loaded = true;
        current = answer.on;
        keep(current);
        listeners.forEach((fn) => fn());
      })
      .catch(() => {})
      .finally(() => { loading = false; });
  };
  const get = () => {
    if (current === null) current = read();
    load();
    return current;
  };
  const subscribe = (fn) => {
    listeners.add(fn);
    return () => listeners.delete(fn);
  };
  return {
    /** Turns it on or off, saved at once. */
    set(on) {
      current = on === true;
      keep(current);
      void Promise.resolve(host.computerSetting(setOp, { on: current })).catch(() => {});
      listeners.forEach((fn) => fn());
    },
    /** The switch, re-rendering when it changes. */
    use: () => useSyncExternalStore(subscribe, get, get),
    reset() { current = null; loaded = false; loading = false; },
  };
}

const showOrb = mainSwitch('cowork.computerShowOrb', 'show_orb', 'set_show_orb');
const askAntonScreen = mainSwitch('cowork.computerAskAntonScreen', 'ask_anton_screen', 'set_ask_anton_screen');

/** Whether the action orb shows while the computer is used. */
export const useShowOrb = () => showOrb.use();
export const setShowOrb = (on) => showOrb.set(on);
/** Whether Anton asks before it uses the screen. */
export const useAskAntonScreen = () => askAntonScreen.use();
export const setAskAntonScreen = (on) => askAntonScreen.set(on);

/** For tests: forget what was read. */
export function resetComputerSwitchesForTests() {
  showOrb.reset();
  askAntonScreen.reset();
}
