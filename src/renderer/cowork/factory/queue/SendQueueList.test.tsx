import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TRAY_NOTE_MAX_CHARS, type TraySendRow, type TraySendRowNote } from '../../../../shared/factory-contract';
import type {
  FactorySendQueueBridge, QueuedText, QueuedTraySend, SendHoldReason, SendQueueSnapshot,
} from '../../../../shared/factory-send-queue';

const listTraySends = vi.hoisted(() => vi.fn<(pageId: string, signal: AbortSignal) => Promise<TraySendRow[]>>());
vi.mock('../library/trayRequests', async importOriginal => ({
  ...await importOriginal<typeof import('../library/trayRequests')>(), listTraySends,
}));

import { agent } from '../inbox/inboxFixtures';
import type { InboxAgent } from '../inbox/inboxModel';
import { QueuedNotesEditor, QueuedTextEditor } from './QueuedItem';
import { SendQueueList } from './SendQueueList';
import { createSendQueueStore, SendQueueStoreProvider, type SendQueueStore } from './sendQueueStore';

const SESSION = '9e4a6b1c-2d3e-4f50-8a61-7b8c9d0e1f23';
const OLDER = 'rec_' + 'a'.repeat(32);
const NEWER = 'rec_' + 'b'.repeat(32);

function text(id: string, words: string, reason: SendHoldReason = 'needs_you', more: Partial<QueuedText> = {}): QueuedText {
  return { kind: 'text', id, sessionId: SESSION, agentName: 'Build', box: 'dock', text: words, reason, queuedAt: '2026-12-09T10:00:00Z', ...more };
}

const traySend: QueuedTraySend = {
  kind: 'tray', id: 'send-1', sessionId: SESSION, agentName: 'Build', pageId: 'pg', noteCount: 2, summary: 'runs passed',
  reason: 'input_not_clear', queuedAt: '2026-12-09T10:01:00Z',
};

const NOTES: TraySendRowNote[] = [
  { note_id: 'n1', anchor: { page_id: 'pg', version: 3, block_line: 3, quote: 'runs passed', end_quote: null, prefix: '', suffix: '' },
    note: 'Is this only on staging?', line: 3 },
  { note_id: 'n2', anchor: { page_id: 'pg', version: 3, block_line: 5, quote: 'Part b', end_quote: 'done', prefix: '', suffix: '' },
    note: null, line: 5 },
];

function sendsRow(notes: readonly TraySendRowNote[] = NOTES): TraySendRow {
  return {
    send_id: 'send-1', page_id: 'pg', project_id: 'auth', session_id: SESSION, agent_name: 'Build', state: 'queued',
    reason: 'input_not_clear', note_count: notes.length, created_at: '2026-12-09T10:01:00Z', updated_at: '2026-12-09T10:01:00Z',
    read_at: null, answered_at: null, resolved_at: null, reply: null, answered_version: null, closed: false, notes,
  };
}

function snapshotOf(...items: (QueuedText | QueuedTraySend)[]): SendQueueSnapshot {
  return { queues: items.length > 0 ? [{ sessionId: SESSION, agentName: 'Build', items }] : [], returned: [] };
}

/* Desktop main's queue as a test drives it: `push` hands the window a new
   snapshot, as main does after each change. */
function fakeQueue(initial: SendQueueSnapshot) {
  let listener: ((snapshot: SendQueueSnapshot) => void) | null = null;
  const bridge = {
    type: vi.fn<FactorySendQueueBridge['type']>(),
    act: vi.fn<FactorySendQueueBridge['act']>(async () => ({ kind: 'failed', failure: 'unavailable' })),
    snapshot: vi.fn(async () => initial),
    onChanged: (next: (snapshot: SendQueueSnapshot) => void) => {
      listener = next;
      return () => { listener = null; };
    },
  };
  const store = createSendQueueStore(bridge);
  return { bridge, store, push: (snapshot: SendQueueSnapshot) => act(() => { listener?.(snapshot); }) };
}

const settle = () => act(() => new Promise<void>(resolve => { setTimeout(resolve, 0); }));

/* The agent's row in the Inbox snapshot, at full watch unless a test says
   otherwise. */
const ROW = agent(SESSION, 'wi_1');

async function showList(store: SendQueueStore, copies = 1, session: InboxAgent | null = ROW) {
  const view = render(<SendQueueStoreProvider value={store}>
    {Array.from({ length: copies }, (_, index) => <SendQueueList key={index} sessionId={SESSION} session={session} />)}
  </SendQueueStoreProvider>);
  await settle();
  return view;
}

const rowOf = (id: string, root: HTMLElement = document.body) =>
  within(root).getAllByRole('listitem').find(item => item.dataset.queuedId === id) as HTMLElement;

afterEach(() => {
  vi.resetAllMocks();
  Reflect.deleteProperty(navigator, 'clipboard');
});

describe('a hosted tab’s queue', () => {
  it('shows nothing while the queue is empty', async () => {
    const { store } = fakeQueue(snapshotOf());
    const view = await showList(store);
    expect(view.container).toBeEmptyDOMElement();
  });

  it('reads “Queued for {agent}:” and each item, oldest first, as desktop main lists them', async () => {
    const { store, push } = fakeQueue(snapshotOf(text(OLDER, 'also log the wait on each retry'), text(NEWER, 'and the backoff')));
    await showList(store);
    const queue = screen.getByRole('region', { name: 'Queued for Build:' });
    expect(within(queue).getAllByRole('listitem').map(item => item.dataset.queuedId)).toEqual([OLDER, NEWER]);
    expect(rowOf(OLDER).querySelector('q')).toHaveTextContent('also log the wait on each retry');
    await push(snapshotOf(text(NEWER, 'and the backoff')));
    expect(within(queue).getAllByRole('listitem').map(item => item.dataset.queuedId)).toEqual([NEWER]);
    await push(snapshotOf());
    expect(screen.queryByRole('region')).toBeNull();
  });

  it.each([
    ['needs_you', 'Waits for your answer in Build.', ['Send now', 'Edit', 'Remove'], false],
    ['no_input_state', 'Waits until Build can take text.', ['Send now', 'Edit', 'Remove'], true],
    ['stopped', 'Waits until Build resumes.', ['Send now', 'Edit', 'Remove'], false],
    ['writer_paused', 'Waits while Factory pauses Build.', ['Send now', 'Edit', 'Remove'], false],
    ['unsent_text', 'Build may have your unsent text or an open menu: Send anyway, or Copy as Markdown.',
      ['Send anyway', 'Copy as Markdown', 'Edit', 'Remove'], null],
    ['input_not_clear', 'Build’s input holds a menu, a command or a paste. This types once it clears, or Copy as Markdown.',
      ['Send now', 'Copy as Markdown', 'Edit', 'Remove'], false],
  ] as const)('reads %s’s line under the item and offers its actions', async (reason, line, offered, sendNowOn) => {
    const { store } = fakeQueue(snapshotOf(text(OLDER, 'also log the wait', reason)));
    await showList(store);
    const row = rowOf(OLDER);
    expect(within(row).getByText(line)).toBeInTheDocument();
    expect(within(row).getAllByRole('button').map(button => button.textContent)).toEqual(offered);
    if (sendNowOn !== null) expect(within(row).getByRole('button', { name: 'Send now' }).hasAttribute('disabled')).toBe(!sendNowOn);
    /* Only the user's answer, or a dialog the screen check saw, says why
       Send now is off on its button. */
    const titled = row.querySelector('[title="Send now stays off while a permission or trust dialog is open."]');
    expect(titled !== null).toBe(reason === 'needs_you');
  });

  /* Below full watch, Cowork may not tell when the agent takes input until
     the user acts, so a no_input_state line says why, in the cause words
     the agent's Agents row shows. */
  it.each([
    ['a watch cause', agent(SESSION, 'wi_1', { watch_level: 'agent_list', watch_cause: 'no_hooks' }),
      'Waits until Cowork can tell when Build takes input: Cowork’s hooks don’t reach it. Restart Build once that’s fixed, or Send now.'],
    ['managed settings', agent(SESSION, 'wi_1', { watch_level: 'none', watch_cause: 'managed_hooks_only' }),
      'Waits until Cowork can tell when Build takes input: managed settings block Cowork’s hooks. Restart Build once that’s fixed, or Send now.'],
    ['a sidecar restart', agent(SESSION, 'wi_1', { watch_level: 'agent_list', watch_cause: 'sidecar_restarted' }),
      'Waits until Build is idle in its tab with no dialog: Cowork restarted while it ran.'],
    ['no cause below full', agent(SESSION, 'wi_1', { watch_level: 'agent_list', watch_cause: null }), 'Waits until Build can take text.'],
    ['a cause the agent left at full watch', agent(SESSION, 'wi_1', { watch_cause: 'no_hooks' }), 'Waits until Build can take text.'],
    ['an agent the snapshot doesn’t list', null, 'Waits until Build can take text.'],
  ] as const)('says why a no_input_state item waits, with %s', async (_label, session, line) => {
    const { store } = fakeQueue(snapshotOf(text(OLDER, 'also log the wait', 'no_input_state')));
    await showList(store, 1, session);
    const row = rowOf(OLDER);
    expect(within(row).getByText(line)).toBeInTheDocument();
    expect(within(row).getByRole('button', { name: 'Send now' })).toBeEnabled();
  });

  it('keeps every other reason’s own line below full watch', async () => {
    const { store } = fakeQueue(snapshotOf(text(OLDER, 'also log the wait', 'needs_you'), text(NEWER, 'and the backoff', 'stopped')));
    await showList(store, 1, agent(SESSION, 'wi_1', { watch_level: 'agent_list', watch_cause: 'sidecar_restarted' }));
    expect(within(rowOf(OLDER)).getByText('Waits for your answer in Build.')).toBeInTheDocument();
    expect(within(rowOf(NEWER)).getByText('Waits until Build resumes.')).toBeInTheDocument();
  });

  it('runs an action once for every copy of the item, and shows its outcome in each', async () => {
    const user = userEvent.setup();
    const { bridge, store } = fakeQueue(snapshotOf(text(OLDER, 'also log the wait', 'no_input_state')));
    let answer: (outcome: Awaited<ReturnType<FactorySendQueueBridge['act']>>) => void = () => {};
    bridge.act.mockReturnValueOnce(new Promise(resolve => { answer = resolve; }));
    await showList(store, 2);
    const [first, second] = screen.getAllByRole('region').map(region => rowOf(OLDER, region));
    await user.click(within(first).getByRole('button', { name: 'Send now' }));
    expect(within(second).getByRole('button', { name: 'Send now' })).toBeDisabled();
    expect(within(second).getByRole('button', { name: 'Remove' })).toBeDisabled();
    await act(async () => { answer({ kind: 'refused', refusal: 'dialog_open' }); });
    expect(bridge.act).toHaveBeenCalledExactlyOnceWith({ action: 'send_now', id: OLDER });
    for (const row of [first, second]) {
      expect(within(row).getByRole('status')).toHaveTextContent('Send now stays off while a permission or trust dialog is open.');
      expect(within(row).getByRole('button', { name: 'Send now' })).toBeEnabled();
    }
  });

  it('sends anyway an unsent_text item', async () => {
    const user = userEvent.setup();
    const { bridge, store } = fakeQueue(snapshotOf(text(OLDER, 'also log the wait', 'unsent_text')));
    bridge.act.mockResolvedValueOnce({ kind: 'typed', state: 'typed' });
    await showList(store);
    await user.click(within(rowOf(OLDER)).getByRole('button', { name: 'Send anyway' }));
    expect(bridge.act).toHaveBeenCalledWith({ action: 'send_anyway', id: OLDER });
  });

  it('copies a text send’s own words, and types nothing', async () => {
    const user = userEvent.setup();
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    const { bridge, store } = fakeQueue(snapshotOf(text(OLDER, 'also log\nthe wait', 'input_not_clear')));
    await showList(store);
    await user.click(within(rowOf(OLDER)).getByRole('button', { name: 'Copy as Markdown' }));
    await settle();
    expect(writeText).toHaveBeenCalledExactlyOnceWith('also log\nthe wait');
    expect(within(rowOf(OLDER)).getByRole('status')).toHaveTextContent('Copied as Markdown.');
    expect(bridge.act).not.toHaveBeenCalled();
    expect(bridge.type).not.toHaveBeenCalled();
  });

  it('copies a tray send’s notes as Markdown, read from its send', async () => {
    const user = userEvent.setup();
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    listTraySends.mockResolvedValue([sendsRow()]);
    const { bridge, store } = fakeQueue(snapshotOf(traySend));
    await showList(store);
    expect(within(rowOf('send-1')).getByText('2 notes')).toBeInTheDocument();
    await user.click(within(rowOf('send-1')).getByRole('button', { name: 'Copy as Markdown' }));
    await settle();
    expect(listTraySends).toHaveBeenCalledWith('pg', expect.any(AbortSignal));
    expect(writeText).toHaveBeenCalledExactlyOnceWith(
      '> runs passed\n\nIs this only on staging?\n\n[Line 3](library:pg#L3)\n\n> Part b…done\n\n[Line 5](library:pg#L5)');
    expect(bridge.act).not.toHaveBeenCalled();
  });

  it('says so when a tray send’s notes can’t be read for Copy or Edit', async () => {
    const user = userEvent.setup();
    listTraySends.mockRejectedValue(new Error('offline'));
    const { store } = fakeQueue(snapshotOf(traySend));
    await showList(store);
    await user.click(within(rowOf('send-1')).getByRole('button', { name: 'Edit' }));
    await settle();
    expect(within(rowOf('send-1')).getByRole('status')).toHaveTextContent('Couldn’t read these notes. Try again in a moment.');
    expect(within(rowOf('send-1')).queryByRole('textbox')).toBeNull();
  });

  it('edits a tray send’s notes in place, under their quotes', async () => {
    const user = userEvent.setup();
    listTraySends.mockResolvedValue([sendsRow()]);
    const { bridge, store } = fakeQueue(snapshotOf(traySend));
    bridge.act.mockResolvedValueOnce({ kind: 'edited' });
    await showList(store);
    await user.click(within(rowOf('send-1')).getByRole('button', { name: 'Edit' }));
    await settle();
    const second = within(rowOf('send-1')).getByRole('textbox', { name: 'Words of note 2' });
    await user.type(second, 'Keep it open.');
    await user.click(within(rowOf('send-1')).getByRole('button', { name: 'Save' }));
    await settle();
    expect(bridge.act).toHaveBeenCalledWith({ action: 'edit_notes', id: 'send-1', notes: [{ noteId: 'n2', note: 'Keep it open.' }] });
    expect(within(rowOf('send-1')).queryByRole('textbox')).toBeNull();
  });

  it('edits a text send’s words, and closes once desktop main took them', async () => {
    const user = userEvent.setup();
    const { bridge, store } = fakeQueue(snapshotOf(text(OLDER, 'also log the wait')));
    bridge.act.mockResolvedValueOnce({ kind: 'edited' });
    await showList(store);
    await user.click(within(rowOf(OLDER)).getByRole('button', { name: 'Edit' }));
    const box = within(rowOf(OLDER)).getByRole('textbox', { name: 'Queued text for Build' });
    expect(box).toHaveFocus();
    await user.type(box, ' on each retry');
    await user.click(within(rowOf(OLDER)).getByRole('button', { name: 'Save' }));
    expect(bridge.act).toHaveBeenCalledWith({ action: 'edit_text', id: OLDER, text: 'also log the wait on each retry' });
    expect(within(rowOf(OLDER)).queryByRole('textbox')).toBeNull();
  });

  it('removes an item, whose words the store holds for their box', async () => {
    const user = userEvent.setup();
    const { bridge, store } = fakeQueue(snapshotOf(text(OLDER, 'also log the wait')));
    bridge.act.mockResolvedValueOnce({ kind: 'removed', text: 'also log the wait' });
    await showList(store);
    await user.click(within(rowOf(OLDER)).getByRole('button', { name: 'Remove' }));
    expect(bridge.act).toHaveBeenCalledWith({ action: 'remove', id: OLDER });
    expect(store.getState().removed).toEqual([expect.objectContaining({ id: OLDER, box: 'dock', text: 'also log the wait' })]);
  });
});

describe('a text send’s editor', () => {
  function editor(store: SendQueueStore, words: string) {
    return <SendQueueStoreProvider value={store}>
      <QueuedTextEditor id={OLDER} text={words} agent="Build" onDone={vi.fn()} />
    </SendQueueStoreProvider>;
  }

  it('shows the item’s new text while the user hasn’t typed', async () => {
    const { store } = fakeQueue(snapshotOf());
    const view = render(editor(store, 'also log the wait'));
    view.rerender(editor(store, 'also log the wait on each retry'));
    expect(screen.getByRole('textbox')).toHaveValue('also log the wait on each retry');
  });

  it('keeps the user’s words over a later text', async () => {
    const user = userEvent.setup();
    const { store } = fakeQueue(snapshotOf());
    const view = render(editor(store, 'also log the wait'));
    await user.type(screen.getByRole('textbox'), '!');
    view.rerender(editor(store, 'something else'));
    expect(screen.getByRole('textbox')).toHaveValue('also log the wait!');
  });

  it('closes without an action when the words didn’t change, and offers no Save for empty words', async () => {
    const user = userEvent.setup();
    const { bridge, store } = fakeQueue(snapshotOf());
    const onDone = vi.fn();
    render(<SendQueueStoreProvider value={store}>
      <QueuedTextEditor id={OLDER} text="also log the wait" agent="Build" onDone={onDone} />
    </SendQueueStoreProvider>);
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(onDone).toHaveBeenCalledOnce();
    expect(bridge.act).not.toHaveBeenCalled();
    await user.clear(screen.getByRole('textbox'));
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
  });
});

describe('a tray send’s notes editor', () => {
  function editor(store: SendQueueStore, notes: readonly TraySendRowNote[], act?: FactorySendQueueBridge['act']) {
    return <SendQueueStoreProvider value={store}>
      <QueuedNotesEditor id="send-1" notes={notes} onDone={vi.fn()} act={act} />
    </SendQueueStoreProvider>;
  }
  const boxes = () => screen.getAllByRole('textbox').map(box => (box as HTMLTextAreaElement).value);

  it('shows a note’s new words while the user hasn’t typed in its box', async () => {
    const { store } = fakeQueue(snapshotOf());
    const view = render(editor(store, NOTES));
    view.rerender(editor(store, [{ ...NOTES[0], note: 'Only on staging?' }, NOTES[1]]));
    expect(boxes()).toEqual(['Only on staging?', '']);
  });

  it('keeps the user’s words in a box over the note’s later words', async () => {
    const user = userEvent.setup();
    const { store } = fakeQueue(snapshotOf());
    const view = render(editor(store, NOTES));
    await user.type(screen.getByRole('textbox', { name: 'Words of note 2' }), 'Keep it open.');
    view.rerender(editor(store, [NOTES[0], { ...NOTES[1], note: 'Close it.' }]));
    expect(boxes()).toEqual(['Is this only on staging?', 'Keep it open.']);
  });

  it('drops a note that left the send, and sends no words for it', async () => {
    const user = userEvent.setup();
    const { store } = fakeQueue(snapshotOf());
    const act = vi.fn<FactorySendQueueBridge['act']>(async () => ({ kind: 'edited' }));
    const view = render(editor(store, NOTES, act));
    await user.type(screen.getByRole('textbox', { name: 'Words of note 2' }), 'Keep it open.');
    await user.type(screen.getByRole('textbox', { name: 'Words of note 1' }), '!');
    view.rerender(editor(store, [NOTES[0]], act));
    expect(boxes()).toEqual(['Is this only on staging?!']);
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(act).toHaveBeenCalledExactlyOnceWith({ action: 'edit_notes', id: 'send-1', notes: [{ noteId: 'n1', note: 'Is this only on staging?!' }] });
  });

  it('caps each note’s words at the tray’s note length', () => {
    const { store } = fakeQueue(snapshotOf());
    render(editor(store, NOTES));
    for (const box of screen.getAllByRole('textbox')) expect(box).toHaveAttribute('maxlength', String(TRAY_NOTE_MAX_CHARS));
  });
});
