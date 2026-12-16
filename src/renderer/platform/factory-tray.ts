import type {
  AntonTrayHandoff, FactoryTrayBridge, FactoryTrayClient, TrayReopenOutcome, TrayReopenSendOutcome, TraySendOutcome,
} from '../../shared/factory-tray';

const unavailable = () => Promise.resolve({ kind: 'failed', failure: 'unavailable' } as const);

/** Older desktop shells may have Send alone. Each operation uses the bridge
 * that authorized it, including the acknowledgement of a private chat send. */
export function factoryTrayHost(bridge: FactoryTrayBridge | undefined): FactoryTrayClient {
  if (!bridge || typeof bridge.send !== 'function') {
    return { send: unavailable, retry: unavailable, transfer: unavailable, reopen: unavailable, reopenSend: unavailable };
  }

  async function finish<T extends TrayReopenOutcome>(answer: T | AntonTrayHandoff): Promise<T | TraySendOutcome> {
    if (answer.kind !== 'anton') return answer;
    if (bridge?.antonAdmission !== true || typeof bridge.antonReceipt !== 'function') return unavailable();
    const { deliverAntonTray } = await import('../cowork/factory/library/antonTrayChat');
    return deliverAntonTray(answer, bridge.antonReceipt);
  }

  function canRoute(harness: string | undefined) {
    if (harness === 'anton' || !harness) return bridge?.antonAdmission === true && typeof bridge.antonReceipt === 'function';
    return harness !== 'codex_engine' || typeof bridge?.transfer === 'function';
  }

  return {
    send: async request => {
      // An old shell always sends to the writer, even if asked to use a coordinator.
      const needsRouting = request.to === 'coordinator' || request.intent === 'start_line' || request.summary || request.sendAnyway;
      if (!canRoute(request.harness) || (needsRouting && !bridge.transfer)) return unavailable();
      return finish(await bridge.send(request));
    },
    retry: async request => typeof bridge.retry === 'function' && canRoute(request.harness) ? finish(await bridge.retry(request)) : unavailable(),
    transfer: async request => bridge.transfer && canRoute(request.harness) ? finish(await bridge.transfer(request)) : unavailable(),
    reopen: async request => typeof bridge.reopen === 'function' ? finish(await bridge.reopen(request)) : unavailable(),
    reopenSend: async (request): Promise<TrayReopenSendOutcome> => (
      typeof bridge.reopenSend === 'function' && canRoute(request.harness) ? finish(await bridge.reopenSend(request)) : unavailable()),
  };
}
