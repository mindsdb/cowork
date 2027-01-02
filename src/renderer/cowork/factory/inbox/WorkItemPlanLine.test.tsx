import { render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { QueuedText, SendQueueSnapshot } from '../../../../shared/factory-send-queue';

vi.mock('../agent/sessionContinue', async actual => ({
  ...await actual<typeof import('../agent/sessionContinue')>(),
  readContinueDue: vi.fn(async () => ({ due: false, ask_id: null, line: null })),
}));

import { KEEP_PLANNING_LINE, PLAN_APPROVED_LINE } from '../../../../shared/factory-send-queue';
import { createSendQueueStore, SendQueueStoreProvider } from '../queue/sendQueueStore';
import { agent, minutesAgo, workItemUuid } from './inboxFixtures';
import type { InboxAgent } from './inboxModel';
import { WorkItemPlanLine } from './WorkItemPlanLine';

const SESSION = '3b2f6a9e-1c44-4d5e-9e8a-6f0b2a1c7d55';
const TAB_BUILD = agent(SESSION, workItemUuid(12), { harness: 'codex_tab', state: 'working', group: 'working' });

/* Shows the line with desktop main's queue holding `items`, once the
   window's store has read them. */
async function show(row: InboxAgent, items: readonly QueuedText[]) {
  const snapshot: SendQueueSnapshot = { queues: items.length > 0 ? [{ sessionId: SESSION, agentName: 'Build', items }] : [], returned: [] };
  const store = createSendQueueStore({ type: vi.fn(), act: vi.fn(), snapshot: vi.fn(async () => snapshot), onChanged: () => () => {} });
  const view = render(<SendQueueStoreProvider value={store}>
    <WorkItemPlanLine agent={row} name="Build" events={[]} openAsks={[]} />
  </SendQueueStoreProvider>);
  await waitFor(() => expect(store.getState().snapshot).toBe(snapshot));
  return view;
}

const waiting = (text: string): QueuedText => ({
  kind: 'text', id: 'rec_' + 'e'.repeat(32), sessionId: SESSION, agentName: 'Build', box: 'plan_delivery', text,
  reason: 'writer_working', queuedAt: minutesAgo(1),
});

/* The page names the user's step, in the queue's own words, while the line
   of their answer to the plan waits. */
describe("the work item page's line of the answer to a Codex tab writer's plan", () => {
  it.each([
    [PLAN_APPROVED_LINE, 'Build hasn’t got your approval of its plan yet.'],
    [KEEP_PLANNING_LINE, 'Build hasn’t got your Keep planning yet.'],
  ])('says the agent has not got the answer yet, and why its line waits', async (text, says) => {
    await show(TAB_BUILD, [waiting(text)]);
    const status = screen.getByRole('status');
    expect(status).toHaveTextContent(says);
    expect(status).toHaveTextContent('Waits until Build’s turn ends.');
  });

  it.each([
    ['a Claude Code agent', { ...TAB_BUILD, harness: 'claude_code' } as InboxAgent, [waiting(PLAN_APPROVED_LINE)]],
    ['a Codex tab agent with no line waiting', TAB_BUILD, []],
  ] as const)('says nothing for %s', async (_name, row, items) => {
    const view = await show(row, items);
    expect(view.container).toBeEmptyDOMElement();
  });
});
