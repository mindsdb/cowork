import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { FactorySendQueueBridge, QueuedItem, SendQueueSnapshot, SendTypeOutcome } from '../../../../shared/factory-send-queue';
import { fetchInFlightStatus, fetchSessionResult, streamMessage, type StreamCallbacks } from '../../api';
import { codingApi } from '../../code/api';
import { openFactoryAgentPage, openFactoryAgentTerminal } from '../agent/agentPage';
import { agent, minutesAgo, snapshot, workItemUuid } from '../inbox/inboxFixtures';
import type { InboxAgent, InboxSnapshot, ReplyWait } from '../inbox/inboxModel';
import { InboxSnapshotProvider } from '../inbox/inboxSnapshot';
import { createSendQueueStore, SendQueueStoreProvider } from '../queue/sendQueueStore';
import { FactoryAskCards } from './FactoryAskCards';
import { forgetReplies, useReplies, withoutSentReplies } from './replies';
import { HeldReplies, useReplyRows } from './ReplyRow';

vi.mock('../../api', async actual => ({
  ...await actual<typeof import('../../api')>(), fetchSessionResult: vi.fn(), fetchInFlightStatus: vi.fn(), streamMessage: vi.fn(),
}));
vi.mock('../../code/api', async actual => ({
  ...await actual<typeof import('../../code/api')>(), codingApi: { session: vi.fn(), turn: vi.fn(), updateSession: vi.fn() },
}));
vi.mock('../agent/agentPage', async actual => ({
  ...await actual<typeof import('../agent/agentPage')>(), openFactoryAgentPage: vi.fn(), openFactoryAgentTerminal: vi.fn(),
}));
/* A Codex engine or Anton writer holds its branch's folder, except where a test says otherwise. */
const authority = vi.hoisted(() => ({ authorized: true }));
vi.mock('../start/WorktreeCheck', async actual => ({
  ...await actual<typeof import('../start/WorktreeCheck')>(),
  useWorktreeAuthority: () => ({ call: { kind: 'ok', value: { authorized: authority.authorized } }, refresh: () => {} }),
  ReclaimWorktree: () => null,
}));

const TYPED: SendTypeOutcome = { kind: 'typed', id: 'rec-1', agentName: 'Build', state: 'typed' };
const WAIT: ReplyWait = { question: 'Do you want me to fix it here too?', cut: false, turn_index: 3, since: minutesAgo(34) };
const idle = (fields: Partial<InboxAgent> = {}) =>
  agent('build', workItemUuid(1), { group: 'idle', state: 'idle', reply_wait: WAIT, ...fields });

function bridgeOf() {
  let listener: ((snapshot: SendQueueSnapshot) => void) | null = null;
  const bridge = {
    type: vi.fn<FactorySendQueueBridge['type']>(async () => TYPED), act: vi.fn<FactorySendQueueBridge['act']>(),
    snapshot: vi.fn(async (): Promise<SendQueueSnapshot> => ({ queues: [], returned: [] })),
    onChanged: (next: (snapshot: SendQueueSnapshot) => void) => { listener = next; return () => { listener = null; }; },
  };
  return { bridge, store: createSendQueueStore(bridge), push: (next: SendQueueSnapshot) => act(() => { listener?.(next); }) };
}

/* The strip as the Inbox draws it: the rows read the snapshot without the
   questions this window's replies answered, and Send reads the newest one. */
function Strip({ data, live }: { data: InboxSnapshot; live: boolean }) {
  const { sent } = useReplies();
  const agents = withoutSentReplies(data, sent).sessions;
  const extraRows = useReplyRows(agents, () => 'Build', live);
  return <><FactoryAskCards layout="rows" asks={[]} onAnswer={answer} onOpenTerminal={() => {}} extraRows={extraRows} /><HeldReplies agents={agents} /></>;
}
const answer = vi.fn();

function show(row: InboxAgent = idle(), { live = true }: { live?: boolean } = {}) {
  const queue = bridgeOf();
  const page = (next: InboxAgent) => {
    const data = snapshot({ sessions: [next] });
    return <SendQueueStoreProvider value={queue.store}><InboxSnapshotProvider value={data}><Strip data={data} live={live} /></InboxSnapshotProvider></SendQueueStoreProvider>;
  };
  const view = render(page(row));
  return { ...queue, next: (agentRow: InboxAgent) => view.rerender(page(agentRow)) };
}
const box = () => screen.getByRole('textbox', { name: 'Your reply to Build' });
const send = () => screen.getByRole('button', { name: /^Send/ });

beforeEach(() => {
  forgetReplies();
  vi.resetAllMocks();
  authority.authorized = true;
});

describe("the row of an agent that waits for a reply", () => {
  it("shows its question, a box, Open Terminal and a Send that waits for words", async () => {
    show();
    const row = screen.getByRole('group', { name: /Build is waiting for your reply/ });
    expect(within(row).getByText('Reply')).toBeVisible();
    expect(within(row).getByText(WAIT.question)).toBeVisible();
    expect(box()).toHaveAttribute('placeholder', 'Reply to Build');
    expect(send()).toBeDisabled();
    expect(screen.queryByText('Only the end of the question shows.')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Open Terminal' }));
    expect(openFactoryAgentTerminal).toHaveBeenCalledWith('build');
  });

  it("types the reply into a hosted agent's tab as its Chat does, answers no ask, and clears", async () => {
    const { bridge } = show();
    bridge.type.mockResolvedValue(TYPED);
    await userEvent.type(box(), 'Yes, here.');
    await userEvent.click(send());
    expect(bridge.type).toHaveBeenCalledExactlyOnceWith({ sessionId: 'build', box: 'chat_view', text: 'Yes, here.' });
    await waitFor(() => expect(screen.queryByText(/waiting for your reply/)).toBeNull());
    expect(answer).not.toHaveBeenCalled();
  });

  it('keeps the text and says why when the send is refused', async () => {
    const { bridge } = show();
    bridge.type.mockResolvedValue({ kind: 'refused', refusal: 'too_long' });
    await userEvent.type(box(), 'Yes, here.');
    await userEvent.click(send());
    expect(await screen.findByRole('alert')).toBeVisible();
    expect(box()).toHaveValue('Yes, here.');
    expect(send()).toBeEnabled();
    expect(screen.getByText(/Build is waiting for your reply/)).toBeVisible();
  });

  it('shows a reply that desktop main holds in the queue, as the Chat does', async () => {
    const { bridge, push } = show();
    const item: QueuedItem = { kind: 'text', id: 'q1', sessionId: 'build', agentName: 'Build', box: 'chat_view', text: 'Yes, here.',
      reason: 'input_not_clear', queuedAt: minutesAgo(0) };
    bridge.type.mockImplementation(async () => {
      push({ queues: [{ sessionId: 'build', agentName: 'Build', items: [item] }], returned: [] });
      return { kind: 'queued', id: 'q1', agentName: 'Build', reason: 'input_not_clear' };
    });
    await userEvent.type(box(), 'Yes, here.');
    await userEvent.click(send());
    await waitFor(() => expect(screen.queryByRole('textbox')).toBeNull());
    expect(screen.getByText('Yes, here.')).toBeVisible();
  });

  it.each<[string, Partial<InboxAgent>]>([
    ['works again', { group: 'working', state: 'working', reply_wait: undefined }],
    ['asks another question', { reply_wait: { ...WAIT, turn_index: 4, question: 'And the docs?' } }],
  ])('sends nothing and keeps the text once the agent %s', async (_when, fields) => {
    const { bridge, next } = show();
    await userEvent.type(box(), 'Yes, here.');
    next(idle(fields));
    if (fields.reply_wait) await userEvent.click(send());
    else expect(screen.queryByRole('button', { name: /^Send/ })).toBeNull();
    expect(bridge.type).not.toHaveBeenCalled();
    expect(await screen.findByText('Build went on, so your reply wasn’t sent.')).toBeVisible();
    expect(box()).toHaveValue('Yes, here.');
  });

  it('sends text typed under an earlier question once the user sends it again under the newer one', async () => {
    const { bridge, next } = show();
    await userEvent.type(box(), 'Yes, here.');
    next(idle({ reply_wait: { ...WAIT, turn_index: 4, question: 'And the docs?' } }));
    await userEvent.click(send());
    expect(bridge.type).not.toHaveBeenCalled();
    expect(screen.getByText('And the docs?')).toBeVisible();
    await userEvent.click(send());
    expect(bridge.type).toHaveBeenCalledExactlyOnceWith({ sessionId: 'build', box: 'chat_view', text: 'Yes, here.' });
  });

  it('drops text whose agent went on with Dismiss', async () => {
    const { next } = show();
    await userEvent.type(box(), 'Yes, here.');
    next(idle({ reply_wait: undefined }));
    await userEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByRole('textbox')).toBeNull();
  });

  it('says when only the end of the question shows, and opens the whole reply in the Chat', async () => {
    show(idle({ reply_wait: { ...WAIT, cut: true } }));
    expect(screen.getByText(/Only the end of the question shows\./)).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'Read the whole reply in Chat' }));
    expect(openFactoryAgentPage).toHaveBeenCalledWith('build');
  });

  it('sends nothing while the Inbox is out of reach', async () => {
    show(idle(), { live: false });
    await userEvent.type(box(), 'Yes, here.');
    expect(send()).toBeDisabled();
  });

  it("starts a Codex engine agent's next turn on its own picks, and offers Open Chat", async () => {
    const session = { id: 'build', factory_owned: true, model: 'gpt-sol-6-1', reasoning_effort: 'high' };
    vi.mocked(codingApi.session).mockResolvedValue(session as never);
    vi.mocked(codingApi.turn).mockResolvedValue(session as never);
    const { bridge } = show(idle({ harness: 'codex_engine' }));
    expect(screen.queryByRole('button', { name: 'Open Terminal' })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Open Chat' }));
    expect(openFactoryAgentPage).toHaveBeenCalledWith('build');
    await userEvent.type(box(), 'Yes, here.');
    await userEvent.click(send());
    await waitFor(() => expect(codingApi.turn).toHaveBeenCalledExactlyOnceWith('build', 'Yes, here.', []));
    expect(codingApi.updateSession).not.toHaveBeenCalled();
    expect(bridge.type).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByText(/waiting for your reply/)).toBeNull());
  });

  it("keeps the text when a Codex engine agent's turn doesn't start", async () => {
    vi.mocked(codingApi.session).mockRejectedValue(new Error('The engine is out of reach.'));
    show(idle({ harness: 'codex_engine' }));
    await userEvent.type(box(), 'Yes, here.');
    await userEvent.click(send());
    expect(await screen.findByRole('alert')).toHaveTextContent('The engine is out of reach.');
    expect(box()).toHaveValue('Yes, here.');
  });

  it("sends nothing to an engine writer that lost its branch's folder", async () => {
    authority.authorized = false;
    show(idle({ harness: 'codex_engine' }));
    await userEvent.type(box(), 'Yes, here.');
    expect(send()).toBeDisabled();
  });

  it("starts an Anton agent's next turn in its own conversation", async () => {
    vi.mocked(fetchSessionResult).mockResolvedValue({ status: 'ok', task: { id: 'build', projectId: 'p1', harness: 'anton', model: 'sonnet-5-5' } } as never);
    vi.mocked(fetchInFlightStatus).mockResolvedValue({ in_flight: false } as never);
    const abort = vi.fn();
    vi.mocked(streamMessage).mockImplementation((_id, _text, callbacks) => {
      queueMicrotask(() => (callbacks as StreamCallbacks).onEvent?.({} as never));
      return { abort } as never;
    });
    show(idle({ harness: 'anton' }));
    await userEvent.type(box(), 'Yes, here.');
    await userEvent.click(send());
    await waitFor(() => expect(streamMessage).toHaveBeenCalledExactlyOnceWith('build', 'Yes, here.', expect.objectContaining({
      projectId: 'p1', harness: 'anton', model: 'sonnet-5-5', reasoningEffort: null })));
    await waitFor(() => expect(screen.queryByText(/waiting for your reply/)).toBeNull());
    expect(abort).toHaveBeenCalled();
  });
});
