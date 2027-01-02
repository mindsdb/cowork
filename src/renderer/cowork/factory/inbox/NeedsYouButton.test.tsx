import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { openFactoryAgentPage, openFactoryAgentTerminal } from '../agent/agentPage';
import type { FactoryAsk } from '../asks/types';
import { agent, ask, keptAsk, minutesAgo, queuedStart, snapshot, workItem, workItemUuid } from './inboxFixtures';
import { buildEntries, type InboxAgent, type InboxEntry } from './inboxModel';
import { NeedsYouButton, needsYouStep } from './NeedsYouButton';

vi.mock('../agent/agentPage', async actual => ({
  ...await actual<typeof import('../agent/agentPage')>(), openFactoryAgentPage: vi.fn(), openFactoryAgentTerminal: vi.fn(),
}));

const ID = workItemUuid(1);
const on = { session_id: 'build', work_item_id: ID };
const waits = { question: 'Fix it here too?', cut: false, turn_index: 3, since: minutesAgo(5) };
const idle = (fields: Partial<InboxAgent> = {}) => agent('build', ID, { group: 'idle', state: 'idle', ...fields });
const entryOf = (row: InboxAgent, open_asks: FactoryAsk[] = []): InboxEntry =>
  buildEntries(snapshot({ work_items: [workItem(1, { session_ids: ['build'] })], sessions: [row], open_asks }))[0];
const inbox = { showItem: vi.fn(), showNotification: vi.fn(), markRead: vi.fn(), listSnapshot: snapshot({ epoch: 4 }) };

beforeEach(() => vi.clearAllMocks());

async function press(entry: InboxEntry, name: string) {
  const step = needsYouStep(entry);
  render(step && <NeedsYouButton step={step} entry={entry} inbox={inbox} />);
  await userEvent.click(screen.getByRole('button', { name }));
}

describe("a Needs you row's button", () => {
  it('opens the work item at its oldest open ask, and answers nothing', async () => {
    await press(entryOf(idle(), [ask('later', { ...on, opened_seq: 8, opened_at: minutesAgo(1) }), ask('first', { ...on, opened_seq: 7, opened_at: minutesAgo(9) })]), 'Answer');
    expect(inbox.showNotification).toHaveBeenCalledExactlyOnceWith({ kind: 'work-item', workItemId: ID, askId: 'first', storeEpoch: 4, openedSeq: 7 });
  });

  it('opens the work item at the box its reply goes in', async () => {
    await press(entryOf(idle({ reply_wait: waits })), 'Reply');
    expect(inbox.showItem).toHaveBeenCalledExactlyOnceWith(ID);
  });

  it.each([
    ['a prompt with no ask', idle({ group: 'needs_you', state: 'waiting_on_trust', line_code: 'waiting_on_trust' }), []],
    ['an ask only its tab answers', idle({ harness: 'codex_tab' }), [ask('plan-mode', { ...on, kind: 'question', harness: 'codex_tab', source: 'hook', answerable_in: ['tab'] })]],
  ] as const)("opens the agent's Terminal for %s, and marks the work item read", async (_what, row, asks) => {
    await press(entryOf(row, [...asks]), 'Open Terminal');
    expect(openFactoryAgentTerminal).toHaveBeenCalledExactlyOnceWith('build');
    expect(inbox.markRead).toHaveBeenCalledExactlyOnceWith(ID);
  });

  it('opens the Chat of an agent that has no Terminal', async () => {
    await press(entryOf(idle({ harness: 'anton', group: 'needs_you', state: 'needs_you', line_code: null })), 'Open Chat');
    expect(openFactoryAgentPage).toHaveBeenCalledExactlyOnceWith('build');
  });

  it('puts an ask before a terminal prompt, and a prompt before a reply', () => {
    const prompt = agent('review', ID, { flow_agent: 'review', group: 'needs_you', state: 'waiting_on_trust', line_code: 'waiting_on_trust' });
    const both = (open_asks: FactoryAsk[]) => needsYouStep(buildEntries(snapshot({ work_items: [workItem(1, { session_ids: ['build', 'review'] })],
      sessions: [idle({ reply_wait: waits }), prompt], open_asks }))[0]);
    expect(both([])).toMatchObject({ kind: 'terminal', agent: { session_id: 'review' } });
    expect(both([ask('a1', on)])).toMatchObject({ kind: 'answer', ask: { ask_id: 'a1' } });
  });

  it('has nothing to open on a row that needs nothing, such as one with a cut-off request or a queued Start alone', () => {
    expect(needsYouStep(entryOf(idle(), [keptAsk('kept', {}, on)]))).toBeNull();
    expect(needsYouStep(entryOf(agent('build', ID), [ask('next', { ...on, kind: 'next_agent', queued_start: queuedStart() })]))).toBeNull();
  });
});
