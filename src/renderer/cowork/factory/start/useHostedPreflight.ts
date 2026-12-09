import { useSyncExternalStore } from 'react';
import type { LaunchCheck } from '../../../../shared/factory-launch-checks';
import { factoryLaunch } from '../../../platform/host';

const listeners = new Set<() => void>();
let checks: readonly LaunchCheck[] | null = null;
let activeRead: object | undefined;

export function setHostedChecks(next: readonly LaunchCheck[] | null) {
  activeRead = undefined;
  checks = next;
  listeners.forEach(notify => notify());
}

export function refreshHostedChecks() {
  if (activeRead || !listeners.size) return;
  setHostedChecks(null);
  const read = {};
  activeRead = read;
  factoryLaunch.preflight().then(next => {
    if (activeRead === read) setHostedChecks(next);
  }, () => {
    if (activeRead === read) setHostedChecks([{ code: 'sidecar_waiting', level: 'wait' }]);
  });
}

function subscribe(notify: () => void) {
  listeners.add(notify);
  if (listeners.size === 1) {
    refreshHostedChecks();
    window.addEventListener('focus', refreshHostedChecks);
    window.addEventListener('anton:projects-changed', refreshHostedChecks);
  }
  return () => {
    listeners.delete(notify);
    if (!listeners.size) {
      window.removeEventListener('focus', refreshHostedChecks);
      window.removeEventListener('anton:projects-changed', refreshHostedChecks);
      setHostedChecks(null);
    }
  };
}

const inactive = () => () => {};
export function useHostedPreflight(enabled: boolean) {
  return useSyncExternalStore(enabled ? subscribe : inactive, () => enabled ? checks : null);
}
