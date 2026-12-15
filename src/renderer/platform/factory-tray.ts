import type { FactoryTrayBridge } from '../../shared/factory-tray';

/* What a shell without the tray answers: an older shell an OTA renderer runs
   on, the web build, and tests. A send there reaches no sidecar. */
const NO_FACTORY_TRAY: FactoryTrayBridge = {
  send: async () => ({ kind: 'failed', failure: 'unavailable' }),
  retry: async () => ({ kind: 'failed', failure: 'unavailable' }),
};

/* The tray as host.ts exposes it, from the preload's `factoryTray` member
   when this shell has one. A shell whose tray predates Retry sends, and
   answers a Retry or Ask again as no shell with a tray does. */
export function factoryTrayHost(bridge: FactoryTrayBridge | undefined): FactoryTrayBridge {
  if (!bridge || typeof bridge.send !== 'function') return NO_FACTORY_TRAY;
  return typeof bridge.retry === 'function' ? bridge : { send: bridge.send, retry: NO_FACTORY_TRAY.retry };
}
