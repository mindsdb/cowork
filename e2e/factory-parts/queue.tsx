/* A hosted tab's send queue (SendQueueList) over a store that holds
   queueFixture.ts's queue, in two panes. The narrow one is 256px, the
   narrowest place the list shows: a 300px pane less its 22px gutters, where
   the coordinator's panel's column and an agent's Terminal foot show it.
   The wide one is 720px, the coordinator's panel's column in a wide pane:
   764px less its 22px gutters. The panes sit side by side, so both fit in
   the page, which doesn't scroll. With `twins`, the queue's items show
   without their off lines (QUEUE_TWIN_SNAPSHOT). */
import React, { useState } from 'react';
import type { FactorySendQueueBridge, SendQueueSnapshot } from '../../src/shared/factory-send-queue';
import { SendQueueList } from '../../src/renderer/cowork/factory/queue/SendQueueList';
import { createSendQueueStore, SendQueueStoreProvider } from '../../src/renderer/cowork/factory/queue/sendQueueStore';
import { QUEUE_AGENT, QUEUE_SESSION, QUEUE_SNAPSHOT, QUEUE_TWIN_SNAPSHOT } from './queueFixture';

/* Desktop main's side answers the snapshot alone; an action the page takes
   finds no sidecar. */
function bridgeOf(snapshot: SendQueueSnapshot): FactorySendQueueBridge {
  return {
    type: async () => ({ kind: 'failed', failure: 'unavailable' }),
    act: async () => ({ kind: 'failed', failure: 'unavailable' }),
    snapshot: async () => snapshot,
    onChanged: () => () => {},
  };
}

const PANES = [['narrow', 256], ['wide', 720]] as const;

export function SendQueue({ twins }: { twins: boolean }) {
  const [store] = useState(() => createSendQueueStore(bridgeOf(twins ? QUEUE_TWIN_SNAPSHOT : QUEUE_SNAPSHOT)));
  return (
    <SendQueueStoreProvider value={store}>
      <div data-testid="send-queue" style={{ display: 'flex', alignItems: 'flex-start', gap: 28, padding: '24px 22px' }}>
        {PANES.map(([name, width]) => (
          <div key={name} data-testid={`send-queue-${name}`} style={{ flex: 'none', width }}>
            <SendQueueList sessionId={QUEUE_SESSION} session={QUEUE_AGENT} />
          </div>
        ))}
      </div>
    </SendQueueStoreProvider>
  );
}
