/* A hosted tab's send queue (SendQueueList) over a store that holds
   queueFixture.ts's queue, in two panes. The narrow one is 283px, a row of
   the tray's Sent tab, the narrowest place an item's lines and buttons
   show: the Library's 360px right panel less its border and 12px padding,
   a card's border and 12px padding, and the row's border and 12px padding.
   The wide one is 720px, the coordinator's panel's column in a wide pane:
   764px less its 22px gutters. The panes sit side by side, so both fit in
   the page, which doesn't scroll. */
import React from 'react';
import type { FactorySendQueueBridge } from '../../src/shared/factory-send-queue';
import { SendQueueList } from '../../src/renderer/cowork/factory/queue/SendQueueList';
import { createSendQueueStore, SendQueueStoreProvider } from '../../src/renderer/cowork/factory/queue/sendQueueStore';
import { QUEUE_SESSION, QUEUE_SNAPSHOT } from './queueFixture';

/* Desktop main's side answers the snapshot alone; an action the page takes
   finds no sidecar. */
const BRIDGE: FactorySendQueueBridge = {
  type: async () => ({ kind: 'failed', failure: 'unavailable' }),
  act: async () => ({ kind: 'failed', failure: 'unavailable' }),
  snapshot: async () => QUEUE_SNAPSHOT,
  onChanged: () => () => {},
};
const STORE = createSendQueueStore(BRIDGE);

const PANES = [['narrow', 283], ['wide', 720]] as const;

export function SendQueue() {
  return (
    <SendQueueStoreProvider value={STORE}>
      <div data-testid="send-queue" style={{ display: 'flex', alignItems: 'flex-start', gap: 28, padding: '24px 22px' }}>
        {PANES.map(([name, width]) => (
          <div key={name} data-testid={`send-queue-${name}`} style={{ flex: 'none', width }}>
            <SendQueueList sessionId={QUEUE_SESSION} session={null} />
          </div>
        ))}
      </div>
    </SendQueueStoreProvider>
  );
}
