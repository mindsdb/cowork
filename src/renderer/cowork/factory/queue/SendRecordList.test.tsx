import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SendRecordRow, SendRecordState } from '../../../../shared/factory-contract';
import type {
  FactorySendQueueBridge, ReturnedText, SendQueueActionOutcome, SendQueueSnapshot,
} from '../../../../shared/factory-send-queue';
import {
  claimReturnedNotes, followQueuedNote, planNoteTarget, readUntypedNote, resetUntypedNotesForTests,
} from '../asks/untypedNotes';
import { followFactoryEvents, type FollowFactoryEvents } from '../followFactoryEvents';
import { createSendQueueStore, returnedTo, SendQueueStoreProvider } from './sendQueueStore';
import { SendRecordList } from './SendRecordList';
import { listSendRecords } from './sendRecords';
import { SEND_RECORD_CHANGED } from './useSendRecords';

vi.mock('./sendRecords', () => ({ listSendRecords: vi.fn() }));
vi.mock('../followFactoryEvents', () => ({ followFactoryEvents: vi.fn() }));

const MINUTE = 60_000;
const ago = (minutes: number) => new Date(Date.now() - minutes * MINUTE).toISOString();
const id = (letter: string) => 'rec_' + letter.repeat(32);

function record(letter: string, state: SendRecordState, more: Partial<SendRecordRow> = {}): SendRecordRow {
  return {
    record_id: id(letter), session_id: 'coord-1', agent_name: 'coord-general', box: 'dock', state, reason: null,
    text: 'Which items wait on review?', created_at: ago(10), updated_at: ago(3), written_at: ago(10), taken_at: null,
    read_at: ago(3), answered_at: null, resolved_at: null, ...more,
  };
}

/* What the stream helper was asked to follow, which the test drives. */
let followed: FollowFactoryEvents | null;
const settle = () => act(() => new Promise<void>(resolve => { setTimeout(resolve, 0); }));

/* Desktop main's send queue, which answers each action with the next of `answers`. */
function bridge() {
  const answers: SendQueueActionOutcome[] = [];
  const queue = {
    type: vi.fn<FactorySendQueueBridge['type']>(),
    act: vi.fn<FactorySendQueueBridge['act']>(async () => answers.shift() ?? { kind: 'failed', failure: 'unavailable' }),
    snapshot: vi.fn(async () => ({ queues: [], returned: [] })),
    onChanged: () => () => {},
  };
  return { queue, answers };
}

async function show(records: SendRecordRow[], answers: SendQueueActionOutcome[] = [], box: 'dock' | 'chat_view' = 'dock') {
  vi.mocked(listSendRecords).mockResolvedValue(records);
  const fake = bridge();
  fake.answers.push(...answers);
  const view = render(<SendQueueStoreProvider value={createSendQueueStore(fake.queue)}>
    <SendRecordList sessionId="coord-1" box={box} agent="Coordinator" />
  </SendQueueStoreProvider>);
  await settle();
  return { ...view, act: fake.queue.act };
}

beforeEach(() => {
  followed = null;
  vi.mocked(followFactoryEvents).mockImplementation(follow => {
    followed = follow;
    follow.read();
    return () => {};
  });
});
afterEach(() => { vi.clearAllMocks(); });

describe('a box’s send records', () => {
  it('says the agent works on a message its turn reads, in the progress tone, and offers nothing', async () => {
    await show([record('a', 'read')]);
    const row = screen.getByRole('listitem');
    expect(within(row).getByText('Coordinator is working on your message · 3 min')).toHaveClass('text-accent-2');
    expect(within(row).getByText('Which items wait on review?')).toBeVisible();
    expect(within(row).queryByRole('button')).toBeNull();
    expect(row).not.toHaveAttribute('data-attention');
  });

  it('draws a stalled message in amber with the attention border, with Retry then Resolve', async () => {
    await show([record('a', 'needs_attention', { reason: 'writer_stopped' })]);
    const row = screen.getByRole('listitem');
    expect(within(row).getByText('Needs attention: Coordinator was paused or stopped')).toHaveClass('text-warning-text');
    expect(row).toHaveAttribute('data-attention');
    expect(within(row).getAllByRole('button').map(button => button.textContent)).toEqual(['Retry', 'Resolve']);
  });

  it('says the agent finished without answering, with Ask again and Resolve and nothing else', async () => {
    await show([record('a', 'finished_unanswered')]);
    const row = screen.getByRole('listitem');
    expect(within(row).getByText('Coordinator finished without answering')).toHaveClass('text-ink-2');
    expect(row).not.toHaveAttribute('data-attention');
    expect(within(row).getAllByRole('button').map(button => button.textContent)).toEqual(['Ask again', 'Resolve']);
  });

  it('shows only its own box’s records, and none that wait for their prompt', async () => {
    const { container } = await show([record('a', 'written'), record('b', 'read', { box: 'chat_view' })]);
    expect(container).toBeEmptyDOMElement();
  });

  it('types the same message again through the queue on Retry and Ask again', async () => {
    const { act: sent } = await show([
      record('a', 'needs_attention', { reason: 'typed_not_sent' }), record('b', 'finished_unanswered'),
    ], [{ kind: 'typed', state: 'typed' }, { kind: 'queued', reason: 'needs_you' }]);
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await userEvent.click(screen.getByRole('button', { name: 'Ask again' }));
    expect(sent.mock.calls).toEqual([[{ action: 'retry_record', id: id('a'), sessionId: 'coord-1' }], [{ action: 'retry_record', id: id('b'), sessionId: 'coord-1' }]]);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('stops a plan card following its input on Ask again, so words the queue gives back then stay for the box', async () => {
    resetUntypedNotesForTests();
    const plan = planNoteTarget('one', 7, 'plan-1@12');
    followQueuedNote(id('b'), plan);
    const fake = bridge();
    fake.answers.push({ kind: 'queued', reason: 'needs_you' });
    let push: (next: SendQueueSnapshot) => void = () => {};
    const store = createSendQueueStore({ ...fake.queue, onChanged: listener => {
      push = listener;
      return () => {};
    } });
    vi.mocked(listSendRecords).mockResolvedValue([record('b', 'finished_unanswered')]);
    render(<SendQueueStoreProvider value={store}>
      <SendRecordList sessionId="coord-1" box="dock" agent="Coordinator" />
    </SendQueueStoreProvider>);
    await settle();
    await userEvent.click(screen.getByRole('button', { name: 'Ask again' }));
    const back: ReturnedText = {
      id: id('b'), sessionId: 'coord-1', agentName: 'coord-general', box: 'dock', text: 'Which items wait on review?',
      cause: 'removed_by_user', returnedAt: ago(0),
    };
    act(() => { push({ queues: [], returned: [back] }); });
    claimReturnedNotes(store);
    expect(readUntypedNote('one', 7, plan.askKey)).toBeUndefined();
    expect(returnedTo(store.getState(), 'dock')).toEqual([back]);
    expect(fake.queue.act).toHaveBeenCalledExactlyOnceWith({ action: 'retry_record', id: id('b'), sessionId: 'coord-1' });
  });

  it('offers no Retry once desktop main says the message can’t go again, and reads the records again', async () => {
    await show([record('a', 'needs_attention', { reason: 'writer_ended' })], [{ kind: 'not_open' }]);
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await settle();
    expect(screen.getByRole('alert')).toHaveTextContent('This message can’t go again. Resolve it.');
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Resolve' })).toBeEnabled();
    expect(listSendRecords).toHaveBeenCalledTimes(2);
  });

  it('says why a Retry did nothing when desktop main refused it or couldn’t answer', async () => {
    await show([record('a', 'needs_attention', { reason: 'writer_ended' })], [
      { kind: 'refused', refusal: 'no_agent' }, { kind: 'failed', failure: 'unavailable' },
    ]);
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(screen.getByRole('alert')).not.toBeEmptyDOMElement();
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Couldn’t send it again. Try again in a moment.');
  });

  it('closes the record on Resolve, and hides it before the list reads it resolved', async () => {
    const { act: sent, container } = await show([record('a', 'finished_unanswered')], [{ kind: 'resolved' }]);
    await userEvent.click(screen.getByRole('button', { name: 'Resolve' }));
    expect(sent.mock.calls).toEqual([[{ action: 'resolve_record', id: id('a') }]]);
    expect(container).toBeEmptyDOMElement();
  });

  it('says a Resolve failed and keeps the row', async () => {
    await show([record('a', 'finished_unanswered')], [{ kind: 'failed', failure: 'unavailable' }]);
    await userEvent.click(screen.getByRole('button', { name: 'Resolve' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Couldn’t resolve the message. Try again in a moment.');
    expect(screen.getByRole('listitem')).toBeVisible();
  });

  it('reads the records again on a change for its session, and drops an answered one', async () => {
    await show([record('a', 'read')], [], 'dock');
    expect(followed?.kinds).toEqual(new Set([SEND_RECORD_CHANGED]));
    vi.mocked(listSendRecords).mockResolvedValue([]);
    followed!.onFrame({ kind: SEND_RECORD_CHANGED, sessionId: 'build-1', workItemId: null, data: {} });
    await settle();
    expect(screen.getByRole('listitem')).toBeVisible();
    followed!.onFrame({ kind: SEND_RECORD_CHANGED, sessionId: 'coord-1', workItemId: null, data: { state: 'answered' } });
    await settle();
    expect(screen.queryByRole('listitem')).toBeNull();
  });

  it('says its records may be behind while the stream reconnects', async () => {
    await show([record('a', 'needs_attention', { reason: 'queued_too_long' })]);
    act(() => followed!.onLive?.(false));
    expect(screen.getByRole('status')).toHaveTextContent(/^Reconnecting… your messages as of /);
    act(() => followed!.onLive?.(true));
    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeEnabled();
  });
});
