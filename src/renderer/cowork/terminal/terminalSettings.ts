import { useEffect, useSyncExternalStore } from 'react';
import type { UserTerminalBridge, UserTerminalSettings, UserTerminalSettingsChange } from '../../../shared/user-terminal';
import { userTerminal } from '../../platform/host';

/*
 * The Terminal settings desktop main keeps, read once and shared by the
 * Settings pane and every open tab, so a change applies to open tabs at once.
 * A failed read is kept as `failed`, which the Settings pane shows with a
 * Retry; until a read succeeds, tabs run with Screen reader mode off, and the
 * Terminal panel reads again once its tab list loads.
 */

export interface TerminalSettingsState {
  readonly settings: UserTerminalSettings | null;
  readonly failed: boolean;
}

let state: TerminalSettingsState = { settings: null, failed: false };
let loading: Promise<void> | null = null;
const listeners = new Set<() => void>();

function set(next: TerminalSettingsState) {
  state = next;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/* Reads through `bridge`: the host's own, unless a caller such as the
   Terminal panel passes the bridge it was given. */
export function loadTerminalSettings(bridge: UserTerminalBridge | null = userTerminal): Promise<void> {
  if (!bridge) {
    set({ settings: null, failed: true });
    return Promise.resolve();
  }
  loading ??= bridge.settings().then(
    (settings) => set(settings ? { settings, failed: false } : { ...state, failed: true }),
    () => set({ ...state, failed: true }),
  ).finally(() => { loading = null; });
  return loading;
}

/* Saves one change and shares the result; throws when desktop main refused
   or failed it, leaving the shared settings as they were. */
export async function changeTerminalSettings(change: UserTerminalSettingsChange): Promise<UserTerminalSettings> {
  const next = userTerminal ? await userTerminal.changeSettings(change) : null;
  if (!next) throw new Error('The Terminal setting was not saved');
  set({ settings: next, failed: false });
  return next;
}

interface TerminalSettingsOptions {
  /* False shares the settings without reading them, as the Terminal panel
     does while the factory route does not answer. */
  readonly enabled?: boolean;
  /* The bridge the first read goes through, the host's own by default. */
  readonly bridge?: UserTerminalBridge | null;
}

export function useTerminalSettings({ enabled = true, bridge = userTerminal }: TerminalSettingsOptions = {}): TerminalSettingsState {
  const value = useSyncExternalStore(subscribe, () => state, () => state);
  useEffect(() => { if (enabled && !state.settings && !loading) void loadTerminalSettings(bridge); }, [enabled, bridge]);
  return value;
}

/* For tests. */
export function resetTerminalSettings() {
  state = { settings: null, failed: false };
  loading = null;
}
