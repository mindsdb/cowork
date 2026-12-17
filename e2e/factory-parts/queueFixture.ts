/* The send queue part's one queue (queue.tsx): Build's input_not_clear
   items, one for each line an item shows under a held send. The spec reads
   the ids to find each item. */
import type { QueuedText, SendQueueSnapshot } from '../../src/shared/factory-send-queue';

export const QUEUE_SESSION = '5d1e7c2a-8b3f-4a69-9c0d-2e4f6a8b0c13';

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
    kind: 'text', id, sessionId: QUEUE_SESSION, agentName: 'Build', box: 'dock', text, reason: 'input_not_clear',
    queuedAt: `2026-12-09T10:0${minute}:00Z`, ...more,
  };
}

export const QUEUE_SNAPSHOT: SendQueueSnapshot = {
  queues: [{
    sessionId: QUEUE_SESSION,
    agentName: 'Build',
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
