import { useSyncExternalStore } from 'react';
import type { HostedHarness } from '../../../../shared/factory-contract';
import type { LaunchCheck } from '../../../../shared/factory-launch-checks';
import { factoryLaunch } from '../../../platform/host';

/* One harness's checks, read once for every surface that shows them. */
interface HostedChecks {
  readonly listeners: Set<() => void>;
  checks: readonly LaunchCheck[] | null;
  activeRead?: object;
}

const stores: Record<HostedHarness, HostedChecks> = {
  claude_code: { listeners: new Set(), checks: null },
  codex_tab: { listeners: new Set(), checks: null },
};

export function setHostedChecks(harness: HostedHarness, next: readonly LaunchCheck[] | null) {
  const store = stores[harness];
  store.activeRead = undefined;
  store.checks = next;
  store.listeners.forEach(notify => notify());
}

function refresh(harness: HostedHarness) {
  const store = stores[harness];
  if (store.activeRead || !store.listeners.size) return;
  setHostedChecks(harness, null);
  const read = {};
  store.activeRead = read;
  /* Claude Code's read names no harness, as before Codex tabs. */
  const reading = harness === 'claude_code' ? factoryLaunch.preflight() : factoryLaunch.preflight(harness);
  reading.then(next => {
    if (store.activeRead === read) setHostedChecks(harness, next);
  }, () => {
    if (store.activeRead === read) setHostedChecks(harness, [{ code: 'sidecar_waiting', level: 'wait' }]);
  });
}

/* Reads every shown harness's checks again. */
export function refreshHostedChecks() {
  refresh('claude_code');
  refresh('codex_tab');
}

const listening = () => Object.values(stores).some(store => store.listeners.size > 0);

function subscriber(harness: HostedHarness) {
  return (notify: () => void) => {
    const store = stores[harness];
    const first = !listening();
    store.listeners.add(notify);
    if (store.listeners.size === 1) refresh(harness);
    if (first) {
      window.addEventListener('focus', refreshHostedChecks);
      window.addEventListener('anton:projects-changed', refreshHostedChecks);
    }
    return () => {
      store.listeners.delete(notify);
      if (!store.listeners.size) setHostedChecks(harness, null);
      if (!listening()) {
        window.removeEventListener('focus', refreshHostedChecks);
        window.removeEventListener('anton:projects-changed', refreshHostedChecks);
      }
    };
  };
}

const subscribers: Record<HostedHarness, (notify: () => void) => () => void> = {
  claude_code: subscriber('claude_code'),
  codex_tab: subscriber('codex_tab'),
};

const inactive = () => () => {};
export function useHostedPreflight(enabled: boolean, harness: HostedHarness = 'claude_code') {
  return useSyncExternalStore(enabled ? subscribers[harness] : inactive, () => enabled ? stores[harness].checks : null);
}
