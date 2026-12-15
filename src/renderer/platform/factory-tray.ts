import type { AntonTrayHandoff, FactoryTrayBridge, FactoryTrayClient, TrayRetryOutcome, TraySendOutcome } from '../../shared/factory-tray';

const unavailable = () => Promise.resolve({ kind: 'failed', failure: 'unavailable' } as const);

/** Older desktop shells may have Send alone. Each operation uses the bridge
 * that authorized it, including the acknowledgement of a private chat send. */
export function factoryTrayHost(bridge: FactoryTrayBridge | undefined): FactoryTrayClient {
  if (!bridge || typeof bridge.send !== 'function') return { send: unavailable, retry: unavailable, transfer: unavailable };

  async function finish<T extends TrayRetryOutcome>(answer: T | AntonTrayHandoff): Promise<T | TraySendOutcome> {
    if (answer.kind !== 'anton') return answer;
    if (!bridge?.antonReceipt) return unavailable();
    const { deliverAntonTray } = await import('../cowork/factory/library/antonTrayChat');
    return deliverAntonTray(answer, bridge.antonReceipt);
  }

  return {
    send: async request => {
      // An old shell always sends to the writer, even if asked to use a coordinator.
      if (!bridge.transfer && (request.to === 'coordinator' || request.intent === 'start_line' || request.summary)) return unavailable();
      return finish(await bridge.send(request));
    },
    retry: async request => bridge.retry ? finish(await bridge.retry(request)) : unavailable(),
    transfer: async request => bridge.transfer ? finish(await bridge.transfer(request)) : unavailable(),
  };
}
