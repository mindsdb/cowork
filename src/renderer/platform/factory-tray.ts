import type { FactoryTrayBridge } from '../../shared/factory-tray';

/* What a shell without the tray answers: an older shell an OTA renderer runs
   on, the web build, and tests. A send there reaches no sidecar. */
const NO_FACTORY_TRAY: FactoryTrayBridge = {
  send: async () => ({ kind: 'failed', failure: 'unavailable' }),
};

/* The tray as host.ts exposes it, from the preload's `factoryTray` member
   when this shell has one. */
export function factoryTrayHost(bridge: FactoryTrayBridge | undefined): FactoryTrayBridge {
  return bridge && typeof bridge.send === 'function' ? bridge : NO_FACTORY_TRAY;
}
