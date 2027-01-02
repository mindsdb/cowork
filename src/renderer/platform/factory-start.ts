import type { FactoryStartBridge } from '../../shared/factory-start';

/* A shell without the start guard (an older shell an OTA renderer runs on, or
   the web build) never publishes a failure, so its screens never show. */
const NO_FACTORY_START: FactoryStartBridge = {
  getState: async () => null,
  onStateChange: () => () => {},
  showServerLog: async () => {},
  quit: async () => {},
};

/* The start guard as host.ts exposes it, from the preload's `factoryStart`
   member when this shell has one. */
export function factoryStartHost(bridge: FactoryStartBridge | undefined): FactoryStartBridge {
  return bridge ?? NO_FACTORY_START;
}
