/* The send queue part's one queue (queue.tsx): Build's input_not_clear
   items, one for each line an item shows under a held send. The spec reads
   the ids to find each item. */
import { agent } from '../../src/renderer/cowork/factory/inbox/inboxFixtures';
import type { InboxAgent } from '../../src/renderer/cowork/factory/inbox/inboxModel';
import type { QueuedItem, QueuedText, SendQueueSnapshot } from '../../src/shared/factory-send-queue';

export const QUEUE_SESSION = '5d1e7c2a-8b3f-4a69-9c0d-2e4f6a8b0c13';
/* Desktop main names the agent by its handle, after its work item's short
   ID, and the window shows its row's title from the Inbox snapshot. */
const HANDLE = 'build-3f9a1c2e';
export const QUEUE_AGENT: InboxAgent = agent(QUEUE_SESSION, '3f9a1c2e-7b4d-4c1a-9e2f-5a6b7c8d9e0f', { name: HANDLE });

/* Each item's send record id, by what it shows. */
export const QUEUE_ITEMS = {
  /* A key the counter couldn't follow, which the screen may answer for, and
     nothing keeps Send now off. */
  sendNow: 'rec_' + '1'.repeat(32),
  /* The same, while the input shows text. */
  boxText: 'rec_' + '2'.repeat(32),
  /* The same, a moment after a key in the tab. */
  recentKey: 'rec_' + '3'.repeat(32),
  /* The same, while the writer isn't known to be idle. */
  writerBusy: 'rec_' + '4'.repeat(32),
  /* A `/` line, a cause Send now never types over. */
  held: 'rec_' + '5'.repeat(32),
  /* A hook's dialog the screen check didn't see. */
  dialogCause: 'rec_' + '6'.repeat(32),
  /* A menu the screen check saw, with no cause from the counter. */
  screenMenu: 'rec_' + '7'.repeat(32),
} as const;

function held(id: string, text: string, minute: number, more: Pick<QueuedText, 'cause' | 'screen' | 'sendNowOff'>): QueuedText {
  return {
    kind: 'text', id, sessionId: QUEUE_SESSION, agentName: HANDLE, box: 'dock', text, reason: 'input_not_clear',
    queuedAt: `2026-12-09T10:0${minute}:00Z`, ...more,
  };
}

export const QUEUE_SNAPSHOT: SendQueueSnapshot = {
  queues: [{
    sessionId: QUEUE_SESSION,
    agentName: HANDLE,
    items: [
      held(QUEUE_ITEMS.sendNow, 'Run the login tests again and say which still fail.', 1, { cause: 'recalled' }),
      held(QUEUE_ITEMS.boxText, 'Add a retry to the sync job, three tries at most.', 2, { cause: 'recalled', sendNowOff: 'box_text' }),
      held(QUEUE_ITEMS.recentKey, 'Keep the old export path until the release notes say it moved.', 3,
        { cause: 'recalled', sendNowOff: 'recent_key' }),
      held(QUEUE_ITEMS.writerBusy, 'Check how the ledger rounds a total.', 4, { cause: 'recalled', sendNowOff: 'writer_busy' }),
      held(QUEUE_ITEMS.held, 'Write the plan for the rounding fix.', 5, { cause: 'command' }),
      held(QUEUE_ITEMS.dialogCause, 'Say which tests the change touches.', 6, { cause: 'dialog' }),
      held(QUEUE_ITEMS.screenMenu, 'Open a draft PR once the tests pass.', 7, { screen: 'menu' }),
    ],
  }],
  returned: [],
};

/* An item with nothing that keeps its Send now off with a line of its own:
   no latest check's read, and a `/` line in place of a dialog cause, whose
   reason line is the same. */
function withoutOffLine(item: QueuedItem): QueuedItem {
  const { sendNowOff, ...rest } = item;
  return rest.cause === 'dialog' ? { ...rest, cause: 'command' } : rest;
}

/* The same queue with no off lines: each item keeps its id, its words and
   its reason line. The spec measures an item's buttons here, to check that
   its off line leaves them where they are. */
export const QUEUE_TWIN_SNAPSHOT: SendQueueSnapshot = {
  ...QUEUE_SNAPSHOT,
  queues: QUEUE_SNAPSHOT.queues.map(queue => ({ ...queue, items: queue.items.map(withoutOffLine) })),
};
