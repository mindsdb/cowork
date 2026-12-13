import type { FactorySendQueueBridge, SendQueueSnapshot } from '../../shared/factory-send-queue';

const EMPTY_SNAPSHOT: SendQueueSnapshot = { queues: [], returned: [] };

/* What a shell without the send queue answers: an older shell an OTA
   renderer runs on, the web build, and tests. A send there reaches no
   sidecar, and no queue ever holds an item. */
const NO_FACTORY_SEND_QUEUE: FactorySendQueueBridge = {
  type: async () => ({ kind: 'failed', failure: 'unavailable' }),
  act: async () => ({ kind: 'failed', failure: 'unavailable' }),
  snapshot: async () => EMPTY_SNAPSHOT,
  onChanged: () => () => {},
};

/* The send queue as host.ts exposes it, from the preload's
   `factorySendQueue` member when this shell has one. */
export function factorySendQueueHost(bridge: FactorySendQueueBridge | undefined): FactorySendQueueBridge {
  return bridge && typeof bridge.type === 'function' && typeof bridge.act === 'function'
    && typeof bridge.snapshot === 'function' && typeof bridge.onChanged === 'function'
    ? bridge
    : NO_FACTORY_SEND_QUEUE;
}
