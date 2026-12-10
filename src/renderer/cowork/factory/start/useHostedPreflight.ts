import { useMemo, useSyncExternalStore } from 'react';
import type { HostedHarness } from '../../../../shared/factory-contract';
import type { CodexCheckout } from '../../../../shared/factory-launch';
import type { LaunchCheck } from '../../../../shared/factory-launch-checks';
import { factoryLaunch } from '../../../platform/host';

/* One harness's checks, read once for every surface that shows them. A Codex
   tab's read also names its repository checkouts, so each set of checkouts
   has its own. */
interface HostedChecks {
  readonly harness: HostedHarness;
  readonly checkouts: readonly CodexCheckout[];
  readonly listeners: Set<() => void>;
  checks: readonly LaunchCheck[] | null;
  activeRead?: object;
}

const NO_CHECKOUTS: readonly CodexCheckout[] = [];

/* The stores the shown surfaces listen to, by storeKey(). */
const stores = new Map<string, HostedChecks>();

function storeKey(harness: HostedHarness, checkouts: readonly CodexCheckout[]): string {
  return JSON.stringify([harness, checkouts]);
}

/* Sets the checks every surface on `harness` with these `checkouts` shows,
   as a launch's refusal names them. */
export function setHostedChecks(harness: HostedHarness, next: readonly LaunchCheck[] | null, checkouts: readonly CodexCheckout[] = NO_CHECKOUTS) {
  const store = stores.get(storeKey(harness, checkouts));
  if (store) update(store, next);
}

function update(store: HostedChecks, next: readonly LaunchCheck[] | null) {
  store.activeRead = undefined;
  store.checks = next;
  store.listeners.forEach(notify => notify());
}

function refresh(store: HostedChecks) {
  if (store.activeRead || !store.listeners.size) return;
  update(store, null);
  const read = {};
  store.activeRead = read;
  /* Claude Code's read names no harness, as before Codex tabs, and a Codex
     tab's names its checkouts only when it has some. */
  const reading = store.harness === 'claude_code' ? factoryLaunch.preflight()
    : store.checkouts.length ? factoryLaunch.preflight(store.harness, store.checkouts) : factoryLaunch.preflight(store.harness);
  reading.then(next => {
    if (store.activeRead === read) update(store, next);
  }, () => {
    if (store.activeRead === read) update(store, [{ code: 'sidecar_waiting', level: 'wait' }]);
  });
}

/* Reads every shown store's checks again. */
export function refreshHostedChecks() {
  stores.forEach(refresh);
}

/* The subscribe function for the store under `key`, which names its harness
   and checkouts. */
function subscriber(key: string) {
  const [harness, checkouts] = JSON.parse(key) as [HostedHarness, CodexCheckout[]];
  return (notify: () => void) => {
    const first = stores.size === 0;
    let store = stores.get(key);
    if (!store) {
      store = { harness, checkouts, listeners: new Set(), checks: null };
      stores.set(key, store);
    }
    store.listeners.add(notify);
    if (store.listeners.size === 1) refresh(store);
    if (first) {
      window.addEventListener('focus', refreshHostedChecks);
      window.addEventListener('anton:projects-changed', refreshHostedChecks);
    }
    const held = store;
    return () => {
      held.listeners.delete(notify);
      if (!held.listeners.size) {
        held.activeRead = undefined;
        stores.delete(key);
      }
      if (stores.size === 0) {
        window.removeEventListener('focus', refreshHostedChecks);
        window.removeEventListener('anton:projects-changed', refreshHostedChecks);
      }
    };
  };
}

const inactive = () => () => {};

/* `checkouts` matter only on a Codex tab, whose read names them. */
export function useHostedPreflight(enabled: boolean, harness: HostedHarness = 'claude_code', checkouts: readonly CodexCheckout[] = NO_CHECKOUTS) {
  const key = storeKey(harness, checkouts);
  /* Keyed on the list's contents, so a render with an equal new list keeps
     its store and reads nothing again. */
  const subscribe = useMemo(() => (enabled ? subscriber(key) : inactive), [enabled, key]);
  return useSyncExternalStore(subscribe, () => (enabled ? stores.get(key)?.checks ?? null : null));
}
