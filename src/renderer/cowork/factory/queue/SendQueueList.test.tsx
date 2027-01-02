import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TRAY_NOTE_MAX_CHARS, type TraySendRow, type TraySendRowNote } from '../../../../shared/factory-contract';
import {
  FACTORY_MAIL_DELIVERY_TEXT, SIGN_OFF_LINE,
  type FactorySendQueueBridge, type QueuedText, type QueuedTraySend, type SendHoldReason, type SendQueueActionOutcome, type SendQueueSnapshot,
} from '../../../../shared/factory-send-queue';

const listTraySends = vi.hoisted(() => vi.fn<(pageId: string, signal: AbortSignal) => Promise<TraySendRow[]>>());
vi.mock('../library/trayRequests', async importOriginal => ({
  ...await importOriginal<typeof import('../library/trayRequests')>(), listTraySends,
}));

import { closeQueuedMenu, openQueuedMenu, pickQueuedAction, queuedActions, queuedMore } from '../../../../../tests/helpers/queuedActions';
import { expectTurnedOff, expectTurnedOn } from '../../../../../tests/helpers/turnedOff';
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
  kind: 'tray', id: 'send-1', sessionId: SESSION, agentName: 'Build', pageId: 'pg', noteCount: 2,
  reason: 'input_not_clear', queuedAt: '2026-12-09T10:01:00Z',
};

const NOTES: TraySendRowNote[] = [
  { note_id: 'n1', anchor: { page_id: 'pg', version: 3, block_line: 3, quote: 'runs passed', end_quote: null, prefix: '', suffix: '' },
    note: 'Is this only on staging?', line: 3 },
  { note_id: 'n2', anchor: { page_id: 'pg', version: 3, block_line: 5, quote: 'Part b', end_quote: 'done', prefix: '', suffix: '' },
    note: null, line: 5 },
];

function sendsRow(notes: readonly TraySendRowNote[] = NOTES, state: TraySendRow['state'] = 'queued'): TraySendRow {
  return {
    send_id: 'send-1', page_id: 'pg', project_id: 'auth', session_id: SESSION, agent_name: 'Build', state,
    reason: 'input_not_clear', note_count: notes.length, created_at: '2026-12-09T10:01:00Z', updated_at: '2026-12-09T10:01:00Z',
    read_at: null, answered_at: null, resolved_at: null, reply: null, answered_version: null, closed: false, notes,
    work_item_id: null, sent_notes: notes, sent_message: null,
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

const DIALOG_OFF = 'Send now stays off while a permission or trust dialog is open.';
/* The key counter holds the item for a dialog the screen check didn't
   see. */
const DIALOG_CAUSE_OFF = 'Send now stays off until Cowork can follow Build’s input again.';
const INPUT_NOT_CLEAR_LINE = 'Build’s input holds a menu, a command or a paste. This types once it clears, or Copy as Markdown.';
const SEND_NOW_LINE = 'Cowork can’t tell what a key left in Build’s input. If the input is empty, Send now types this. If not, use '
  + 'Copy as Markdown.';
/* A cause Send now never types over, which an empty box doesn't clear. */
const HELD_LINE = 'Cowork can’t follow what’s in Build’s input. This types once Cowork can follow it again, as after you send a '
  + 'message in Build’s tab. Or use Copy as Markdown.';
/* What keeps Send now off, as the latest check of an item whose hold the
   screen may answer for read it. The line for a recent key names
   KEY_ECHO_MS in seconds, which the window passes to the words. */
const BOX_TEXT_OFF = 'Send now stays off while Build’s input shows text.';
const WRITER_BUSY_OFF = 'Send now stays off until Build is idle.';
const RECENT_KEY_OFF = 'Send now stays off for 5 seconds after a key in Build’s tab.';
const OFF_LINES = [DIALOG_OFF, DIALOG_CAUSE_OFF, BOX_TEXT_OFF, WRITER_BUSY_OFF, RECENT_KEY_OFF];

/* The agent's row in the Inbox snapshot, at full watch unless a test says
   otherwise. */
const ROW = agent(SESSION, '00000001-0000-4000-8000-000000000001');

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
  it.each([
    ['mail_delivery', FACTORY_MAIL_DELIVERY_TEXT],
    ['sign_off_delivery', SIGN_OFF_LINE],
  ] as const)('shows the fixed %s line and offers Remove, with no Edit, while a question holds it', async (box, line) => {
    const item = text(OLDER, line, 'needs_you', { box });
    await showList(fakeQueue(snapshotOf(item)).store);
    expect(screen.getByText(item.text)).toBeVisible();
    /* With Remove alone in the menu, no divider sits over it. */
    const menu = await openQueuedMenu(rowOf(OLDER));
    expect(within(menu).getAllByRole('menuitem').map(action => action.textContent)).toEqual(['Remove']);
    expect(within(menu).queryByRole('separator')).toBeNull();
    expectTurnedOn(within(menu).getByRole('menuitem', { name: 'Remove' }));
  });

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

  it('names the agent as its tab and Agents row do, and by its handle only while the Inbox doesn’t list it', async () => {
    const handle = text(OLDER, 'also log the wait on each retry', 'needs_you', { agentName: 'build-1' });
    const snapshot: SendQueueSnapshot = { queues: [{ sessionId: SESSION, agentName: 'build-1', items: [handle] }], returned: [] };
    const listed = await showList(fakeQueue(snapshot).store, 1, agent(SESSION, '00000001-0000-4000-8000-000000000001', { name: 'build-1' }));
    const queue = screen.getByRole('region', { name: 'Queued for Build:' });
    expect(within(queue).getByText('Waits for your answer in Build.')).toBeVisible();
    expect(within(queue).queryByText(/build-1/)).toBeNull();
    listed.unmount();
    await showList(fakeQueue(snapshot).store, 1, null);
    expect(screen.getByRole('region', { name: 'Queued for build-1:' })).toBeInTheDocument();
    expect(screen.getByText('Waits for your answer in build-1.')).toBeInTheDocument();
  });

  it.each([
    ['needs_you', 'Waits for your answer in Build.', ['Send now', 'Edit', 'Remove'], false],
    ['no_input_state', 'Waits until Build can take text.', ['Send now', 'Edit', 'Remove'], true],
    ['stopped', 'Waits until Build resumes.', ['Send now', 'Edit', 'Remove'], false],
    ['writer_paused', 'Waits while Factory holds Build back.', ['Send now', 'Edit', 'Remove'], false],
    ['unsent_text', 'Build may have your unsent text or an open menu: Send anyway, or Copy as Markdown.',
      ['Send anyway', 'Copy as Markdown', 'Edit', 'Remove'], null],
    ['input_not_clear', 'Build’s input holds a menu, a command or a paste. This types once it clears, or Copy as Markdown.',
      ['Send now', 'Copy as Markdown', 'Edit', 'Remove'], false],
  ] as const)('reads %s’s line under the item and offers its actions', async (reason, line, offered, sendNowOn) => {
    const { store } = fakeQueue(snapshotOf(text(OLDER, 'also log the wait', reason)));
    await showList(store);
    const row = rowOf(OLDER);
    expect(within(row).getByText(line)).toBeInTheDocument();
    expect(await queuedActions(row)).toEqual(offered);
    if (sendNowOn !== null) expect(within(row).getByRole('button', { name: 'Send now' }).hasAttribute('disabled')).toBe(!sendNowOn);
    /* With no dialog on the screen, no line says one keeps Send now off. */
    for (const off of OFF_LINES) expect(within(row).queryByText(off), off).toBeNull();
  });

  /* Under an open ask, or a watch below full, what the screen shows over
     the box is what the item waits for. Its line names that step, and Copy
     as Markdown, which the item offers. */
  const PERMISSION_LINE = 'Waits until Cowork finds the input box in Build’s tab. Answer or close what shows in its place, or Copy as Markdown.';
  const DIALOG_LINE = 'Waits until the dialog in Build’s tab closes. Answer or close it there, or Copy as Markdown.';
  const NO_MIRROR_LINE = 'Waits until Build restarts: Cowork can’t read its tab. Restart Build, or Copy as Markdown.';
  it.each([
    ['needs_you', 'unrecognized', PERMISSION_LINE, DIALOG_OFF],
    ['needs_you', 'dialog', DIALOG_LINE, DIALOG_OFF],
    ['needs_you', 'menu', INPUT_NOT_CLEAR_LINE, null],
    ['needs_you', 'no_mirror', NO_MIRROR_LINE, null],
    ['no_input_state', 'dialog', DIALOG_LINE, DIALOG_OFF],
    ['no_input_state', 'menu', INPUT_NOT_CLEAR_LINE, null],
    ['no_input_state', 'no_mirror', NO_MIRROR_LINE, null],
  ] as const)('reads a %s item under a %s the screen check saw by what the screen shows', async (reason, screenBlocker, line, offLine) => {
    const { store } = fakeQueue(snapshotOf(text(OLDER, 'also log the wait', reason, { screen: screenBlocker })));
    await showList(store, 1, agent(SESSION, '00000001-0000-4000-8000-000000000001', { watch_level: 'agent_list', watch_cause: 'no_hooks' }));
    const row = rowOf(OLDER);
    expect(within(row).getByText(line)).toBeInTheDocument();
    expect(await queuedActions(row)).toEqual(['Send now', 'Copy as Markdown', 'Edit', 'Remove']);
    const sendNow = within(row).getByRole('button', { name: 'Send now' });
    expect(sendNow).toBeDisabled();
    if (offLine) expect(sendNow).toHaveAccessibleDescription(offLine);
    else expect(sendNow).not.toHaveAccessibleDescription();
    for (const other of OFF_LINES.filter(candidate => candidate !== offLine)) expect(within(row).queryByText(other), other).toBeNull();
  });

  /* The user reads the message, then why it waits, with nothing between
     them, then the buttons. */
  it('shows an item’s whole words, then its lines, then its buttons with the rest in the ⋯ menu', async () => {
    const { store } = fakeQueue(snapshotOf(text(OLDER, 'also log the wait', 'input_not_clear', { screen: 'dialog' })));
    await showList(store);
    const row = rowOf(OLDER);
    const said = row.querySelector('.factory-send-queue__said') as HTMLElement;
    expect([...said.children].map(part => part.textContent)).toEqual(['also log the wait', DIALOG_LINE, DIALOG_OFF]);
    expect(within(row).getAllByRole('button').map(button => button.textContent || button.getAttribute('aria-label')))
      .toEqual(['Send now', 'More for this message']);
    expect(said.nextElementSibling).toContainElement(queuedMore(row));
    const menu = await openQueuedMenu(row);
    expect([...menu.querySelectorAll('[role="menuitem"], [role="separator"]')].map(part => part.textContent))
      .toEqual(['Copy as Markdown', 'Edit', '', 'Remove']);
    expect(within(menu).getByRole('menuitem', { name: 'Remove' })).toHaveClass('text-danger');
    expect(within(menu).getByRole('menuitem', { name: 'Edit' })).not.toHaveClass('text-danger');
  });

  it('says why Send now is off under the item’s line while the screen check saw a dialog', async () => {
    const { store } = fakeQueue(snapshotOf(text(OLDER, 'also log the wait', 'input_not_clear', { screen: 'dialog' })));
    await showList(store);
    const row = rowOf(OLDER);
    expect(within(row).getByText('Waits until the dialog in Build’s tab closes. Answer or close it there, or Copy as Markdown.'))
      .toBeInTheDocument();
    expect(within(row).getByText(DIALOG_OFF)).toBeVisible();
    const sendNow = within(row).getByRole('button', { name: 'Send now' });
    expect(sendNow).toBeDisabled();
    expect(sendNow).toHaveAccessibleDescription(DIALOG_OFF);
    expect(row.querySelector(`[title="${DIALOG_OFF}"]`)).toBeNull();
  });

  /* The off line speaks of Send now, so an item that offers none shows
     none, whatever the screen check saw. */
  it('says nothing of Send now on an item that offers Send anyway in its place, under a dialog the screen check saw', async () => {
    const { store } = fakeQueue(snapshotOf(text(OLDER, 'also log the wait', 'unsent_text', { screen: 'dialog' })));
    await showList(store);
    const row = rowOf(OLDER);
    expect(await queuedActions(row)).toEqual(['Send anyway', 'Copy as Markdown', 'Edit', 'Remove']);
    for (const off of OFF_LINES) expect(within(row).queryByText(off), off).toBeNull();
  });

  /* A screen check's hold that lasts until the agent restarts, or that
     waits on a step in the tab, says so; one that clears on its own keeps
     the line that says the text types once it clears. */
  it.each([
    ['no_mirror', 'Waits until Build restarts: Cowork can’t read its tab. Restart Build, or Copy as Markdown.'],
    ['mirror_dropped', 'Waits until Build restarts: Cowork lost its copy of Build’s screen. Restart Build, or Copy as Markdown.'],
    ['host_gone', 'Waits until Build restarts: the process behind its tab stopped. Restart Build, or Copy as Markdown.'],
    ['insert_unseen', 'Waits until vim’s -- INSERT -- shows under Build’s input. Press G then A there, or Copy as Markdown. '
      + 'If it never shows, Cowork can’t type there.'],
    ['mode', 'Waits while Build’s input is in shell mode. Press Ctrl+U there until the input is empty, then Backspace once, '
      + 'or Copy as Markdown.'],
    ['unrecognized', 'Waits until Cowork finds the input box in Build’s tab. Answer or close what shows in its place, or Copy as Markdown.'],
    ['menu', 'Build’s input holds a menu, a command or a paste. This types once it clears, or Copy as Markdown.'],
  ] as const)('reads a %s hold with its line', async (screenBlocker, line) => {
    const { store } = fakeQueue(snapshotOf(text(OLDER, 'also log the wait', 'input_not_clear', { screen: screenBlocker })));
    await showList(store);
    expect(within(rowOf(OLDER)).getByText(line)).toBeInTheDocument();
    expect(await queuedActions(rowOf(OLDER)))
      .toEqual(['Send now', 'Copy as Markdown', 'Edit', 'Remove']);
  });

  /* The key counter held the item for a cause a clear screen can answer
     for, so the line names Send now, which types it once the tab's screen
     reads the box clear while the writer is idle and no key came for 5 s.
     Where the latest check read text in the box, a writer not known idle
     or a key under 5 s old, Send now stays off, and a line under the
     item's line says why. A cause Send now never types over keeps it off
     with the held line, which a menu leaves and a blocker with its own line
     takes the place of, and no line under it. A screen blocker over another
     cause, or no cause, as in a Codex tab, whose composer stands for its
     prompt, keeps it off with the reason's own line and no line under it. */
  it.each<[string, Partial<QueuedText>, string, boolean, string | null]>([
    ['a recalled key', { cause: 'recalled' }, SEND_NOW_LINE, true, null],
    ['a stash', { cause: 'stash' }, SEND_NOW_LINE, true, null],
    ['a recalled key over text in the box', { cause: 'recalled', sendNowOff: 'box_text' }, SEND_NOW_LINE, false, BOX_TEXT_OFF],
    ['a stash while the writer works', { cause: 'stash', sendNowOff: 'writer_busy' }, SEND_NOW_LINE, false, WRITER_BUSY_OFF],
    ['a Tab a moment ago', { cause: 'menu', sendNowOff: 'recent_key' }, SEND_NOW_LINE, false, RECENT_KEY_OFF],
    ['a command', { cause: 'command' }, HELD_LINE, false, null],
    ['a command over text in the box', { cause: 'command', sendNowOff: 'box_text' }, HELD_LINE, false, null],
    ['a paste', { cause: 'paste_open' }, HELD_LINE, false, null],
    ['vim’s keys', { cause: 'vim_keys' }, HELD_LINE, false, null],
    ['an overflowed key log', { cause: 'overflow' }, HELD_LINE, false, null],
    ['a command under a menu', { cause: 'command', screen: 'menu' }, HELD_LINE, false, null],
    ['an overflowed key log in a tab Cowork can’t read', { cause: 'overflow', screen: 'no_mirror' },
      'Waits until Build restarts: Cowork can’t read its tab. Restart Build, or Copy as Markdown.', false, null],
    ['no cause', {}, INPUT_NOT_CLEAR_LINE, false, null],
    ['a recalled key under a menu', { cause: 'recalled', screen: 'menu' }, INPUT_NOT_CLEAR_LINE, false, null],
    ['a recalled key under a menu while the writer works', { cause: 'recalled', screen: 'menu', sendNowOff: 'writer_busy' }, INPUT_NOT_CLEAR_LINE, false, null],
  ])('reads an input_not_clear item held for %s with its line and Send now', async (_name, more, line, on, offLine) => {
    const user = userEvent.setup();
    const { bridge, store } = fakeQueue(snapshotOf(text(OLDER, 'also log the wait', 'input_not_clear', more)));
    bridge.act.mockResolvedValueOnce({ kind: 'typed', state: 'typed' });
    await showList(store);
    const row = rowOf(OLDER);
    expect(within(row).getByText(line)).toBeInTheDocument();
    expect(await queuedActions(row)).toEqual(['Send now', 'Copy as Markdown', 'Edit', 'Remove']);
    const sendNow = within(row).getByRole('button', { name: 'Send now' });
    expect(sendNow.hasAttribute('disabled')).toBe(!on);
    for (const other of OFF_LINES.filter(candidate => candidate !== offLine)) expect(within(row).queryByText(other), other).toBeNull();
    if (offLine) {
      const off = within(row).getByText(offLine);
      expect(off).toBeVisible();
      expect(sendNow).toHaveAccessibleDescription(offLine);
      /* A row of its own, right after the reason line. */
      expect(off.previousElementSibling).toBe(within(row).getByText(line));
    } else {
      expect(sendNow).not.toHaveAccessibleDescription();
    }
    if (!on) return;
    await user.click(sendNow);
    expect(bridge.act).toHaveBeenCalledExactlyOnceWith({ action: 'send_now', id: OLDER });
  });

  /* A click on Send now that desktop main refused leaves the item queued,
     with what its check read: Send now goes off, and comes back on once a
     later check reads the box clear with the writer idle, where a click
     types. */
  it('turns Send now off after a refused click while the box shows text, and types at a later click once the box clears', async () => {
    const user = userEvent.setup();
    const held = text(OLDER, 'also log the wait', 'input_not_clear', { cause: 'recalled' });
    const { bridge, store, push } = fakeQueue(snapshotOf(held));
    bridge.act.mockResolvedValueOnce({ kind: 'queued', reason: 'input_not_clear' }).mockResolvedValueOnce({ kind: 'typed', state: 'typed' });
    await showList(store);
    await user.click(within(rowOf(OLDER)).getByRole('button', { name: 'Send now' }));
    await push(snapshotOf({ ...held, sendNowOff: 'box_text' }));
    expect(within(rowOf(OLDER)).getByText(SEND_NOW_LINE)).toBeInTheDocument();
    expect(within(rowOf(OLDER)).getByText(BOX_TEXT_OFF)).toBeVisible();
    expect(within(rowOf(OLDER)).getByRole('button', { name: 'Send now' })).toBeDisabled();
    await push(snapshotOf(held));
    expect(within(rowOf(OLDER)).getByText(SEND_NOW_LINE)).toBeInTheDocument();
    expect(within(rowOf(OLDER)).queryByText(BOX_TEXT_OFF)).toBeNull();
    await user.click(within(rowOf(OLDER)).getByRole('button', { name: 'Send now' }));
    expect(bridge.act).toHaveBeenCalledTimes(2);
    expect(bridge.act).toHaveBeenLastCalledWith({ action: 'send_now', id: OLDER });
  });

  /* The key counter's dialog cause comes from a dialog the writer's hooks
     opened, which holds until it closes, or from a key the counter
     couldn't follow inside one, which holds until a confirmed submit. Where
     the screen check saw no dialog, the off line says Send now stays off
     until Cowork can follow the input again, rather than that a dialog
     is open. While the screen shows the dialog, the dialog's own lines
     stay. */
  it.each<[string, Partial<QueuedText>, string, string]>([
    ['no dialog shows', { cause: 'dialog' }, HELD_LINE, DIALOG_CAUSE_OFF],
    ['a menu shows', { cause: 'dialog', screen: 'menu' }, HELD_LINE, DIALOG_CAUSE_OFF],
    ['the screen shows the dialog', { cause: 'dialog', screen: 'dialog' },
      'Waits until the dialog in Build’s tab closes. Answer or close it there, or Copy as Markdown.', DIALOG_OFF],
  ])('says why Send now is off under the item’s line while the key counter holds the item for a dialog and %s', async (_name, more, line, offLine) => {
    const { store } = fakeQueue(snapshotOf(text(OLDER, 'also log the wait', 'input_not_clear', more)));
    await showList(store);
    const row = rowOf(OLDER);
    expect(within(row).getByText(line)).toBeInTheDocument();
    const sendNow = within(row).getByRole('button', { name: 'Send now' });
    expect(sendNow).toBeDisabled();
    expect(within(row).getByText(offLine)).toBeVisible();
    expect(within(row).getByText(offLine).previousElementSibling).toBe(within(row).getByText(line));
    expect(sendNow).toHaveAccessibleDescription(offLine);
    for (const other of OFF_LINES.filter(candidate => candidate !== offLine)) expect(within(row).queryByText(other), other).toBeNull();
  });

  /* An agent whose hooks don't reach Cowork takes a message only between
     turns, and one that outlived a Cowork restart once its tab reads idle,
     so each no_input_state line names what the item waits for. */
  it.each([
    ['a watch cause', agent(SESSION, '00000001-0000-4000-8000-000000000001', { watch_level: 'agent_list', watch_cause: 'no_hooks' }),
      'Waits until Build’s turn ends.'],
    ['managed settings', agent(SESSION, '00000001-0000-4000-8000-000000000001', { watch_level: 'none', watch_cause: 'managed_hooks_only' }),
      'Waits until Build’s turn ends.'],
    ['a sidecar restart', agent(SESSION, '00000001-0000-4000-8000-000000000001', { watch_level: 'agent_list', watch_cause: 'sidecar_restarted' }),
      'Waits until Build is idle in its tab with no dialog: Cowork restarted while it ran.'],
    ['no cause below full', agent(SESSION, '00000001-0000-4000-8000-000000000001', { watch_level: 'agent_list', watch_cause: null }), 'Waits until Build can take text.'],
    ['a cause the agent left at full watch', agent(SESSION, '00000001-0000-4000-8000-000000000001', { watch_cause: 'no_hooks' }), 'Waits until Build can take text.'],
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
    await showList(store, 1, agent(SESSION, '00000001-0000-4000-8000-000000000001', { watch_level: 'agent_list', watch_cause: 'sidecar_restarted' }));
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
    expectTurnedOff(within(await openQueuedMenu(second)).getByRole('menuitem', { name: 'Remove' }));
    await closeQueuedMenu();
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
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    const { bridge, store } = fakeQueue(snapshotOf(text(OLDER, 'also log\nthe wait', 'input_not_clear')));
    await showList(store);
    await pickQueuedAction(rowOf(OLDER), 'Copy as Markdown');
    await settle();
    expect(writeText).toHaveBeenCalledExactlyOnceWith('also log\nthe wait');
    expect(within(rowOf(OLDER)).getByRole('status')).toHaveTextContent('Copied as Markdown.');
    expect(bridge.act).not.toHaveBeenCalled();
    expect(bridge.type).not.toHaveBeenCalled();
  });

  /* The message the agent gets opens with the send id and the page's file
     ("send-1: notes from the Library tray on login-flake.md."), which the
     row never shows: it quotes the user's own words, as the sends list
     holds them while the send waits. */
  it('quotes a tray send’s notes in the user’s own words, oldest first, and leaves its highlights out', async () => {
    listTraySends.mockResolvedValue([sendsRow([...NOTES, { ...NOTES[0], note_id: 'n3', note: '  and on CI too  ' }])]);
    const { store } = fakeQueue(snapshotOf(traySend));
    await showList(store);
    const row = rowOf('send-1');
    expect([...row.querySelectorAll('.factory-send-queue__text q')].map(quote => quote.textContent))
      .toEqual(['Is this only on staging?', 'and on CI too']);
    expect(row.querySelector('.factory-send-queue__text')).toHaveAttribute('title', 'Is this only on staging?\nand on CI too');
    expect(within(row).getByText('2 notes')).toBeInTheDocument();
    expect(row).not.toHaveTextContent(/send-1|notes from the Library tray/);
    expect(listTraySends).toHaveBeenCalledExactlyOnceWith('pg', expect.any(AbortSignal));
  });

  it('quotes each passage of a send of highlights alone', async () => {
    listTraySends.mockResolvedValue([sendsRow(NOTES.map(note => ({ ...note, note: null })))]);
    const { store } = fakeQueue(snapshotOf(traySend));
    await showList(store);
    expect([...rowOf('send-1').querySelectorAll('.factory-send-queue__text q')].map(quote => quote.textContent))
      .toEqual(['runs passed', 'Part b…done']);
  });

  it('shows the count alone until the notes read, and after a read that fails', async () => {
    listTraySends.mockRejectedValue(new Error('offline'));
    const { store } = fakeQueue(snapshotOf(traySend));
    await showList(store);
    const row = rowOf('send-1');
    expect(row.querySelector('.factory-send-queue__text q')).toBeNull();
    expect(row.querySelector('.factory-send-queue__text')).not.toHaveAttribute('title');
    expect(within(row).getByText('2 notes')).toBeInTheDocument();
    expectTurnedOn(within(await openQueuedMenu(row)).getByRole('menuitem', { name: 'Edit' }));
  });

  /* A read that fails, as while the sidecar restarts, reads again a few
     seconds later, so the row's words still show. */
  it('reads the notes again after a read that fails', async () => {
    vi.useFakeTimers();
    try {
      listTraySends.mockRejectedValueOnce(new Error('offline')).mockResolvedValue([sendsRow()]);
      const { store } = fakeQueue(snapshotOf(traySend));
      render(<SendQueueStoreProvider value={store}><SendQueueList sessionId={SESSION} session={ROW} /></SendQueueStoreProvider>);
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });
      expect(rowOf('send-1').querySelector('.factory-send-queue__text q')).toBeNull();
      await act(async () => { await vi.advanceTimersByTimeAsync(3_000); });
      expect(rowOf('send-1').querySelector('.factory-send-queue__text q')).toHaveTextContent('Is this only on staging?');
      expect(listTraySends).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  /* An edit from any view, the tray's Sent tab among them, goes through the
     window's one store, so every view of the send reads its words again. */
  it('reads the notes again in every view once desktop main took an edit', async () => {
    listTraySends.mockResolvedValue([sendsRow()]);
    const { bridge, store } = fakeQueue(snapshotOf(traySend));
    bridge.act.mockResolvedValue({ kind: 'edited' });
    await showList(store, 2);
    listTraySends.mockResolvedValue([sendsRow([{ ...NOTES[0], note: 'Only on staging, I think.' }, NOTES[1]])]);
    await act(async () => { await store.act({ action: 'edit_notes', id: 'send-1', notes: [{ noteId: 'n1', note: 'Only on staging, I think.' }] }); });
    await settle();
    for (const region of screen.getAllByRole('region')) {
      expect(rowOf('send-1', region).querySelector('.factory-send-queue__text q')).toHaveTextContent('Only on staging, I think.');
    }
    expect(listTraySends).toHaveBeenCalledTimes(4);
  });

  it('copies a tray send’s notes as Markdown, read from its send', async () => {
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    listTraySends.mockResolvedValue([sendsRow()]);
    const { bridge, store } = fakeQueue(snapshotOf(traySend));
    await showList(store);
    expect(within(rowOf('send-1')).getByText('2 notes')).toBeInTheDocument();
    await pickQueuedAction(rowOf('send-1'), 'Copy as Markdown');
    await settle();
    expect(listTraySends).toHaveBeenCalledWith('pg', expect.any(AbortSignal));
    expect(writeText).toHaveBeenCalledExactlyOnceWith(
      '> runs passed\n\nIs this only on staging?\n\n[Line 3](library:pg#L3)\n\n> Part b…done\n\n[Line 5](library:pg#L5)');
    expect(bridge.act).not.toHaveBeenCalled();
  });

  /* A release check moves the send to `sending`, whose row lists no notes,
     until desktop main holds it again, so the read waits the check out. */
  it('copies a tray send’s notes read once a release check holds it again', async () => {
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    /* The row's own read of the words, then Copy's, which finds the send
       `sending` and reads again. */
    listTraySends.mockResolvedValueOnce([sendsRow()]).mockResolvedValueOnce([sendsRow([], 'sending')]).mockResolvedValue([sendsRow()]);
    const { store } = fakeQueue(snapshotOf(traySend));
    await showList(store);
    await pickQueuedAction(rowOf('send-1'), 'Copy as Markdown');
    await waitFor(() => expect(writeText).toHaveBeenCalledOnce());
    expect(writeText).toHaveBeenCalledWith(
      '> runs passed\n\nIs this only on staging?\n\n[Line 3](library:pg#L3)\n\n> Part b…done\n\n[Line 5](library:pg#L5)');
    expect(listTraySends).toHaveBeenCalledTimes(3);
    expect(within(rowOf('send-1')).getByRole('status')).toHaveTextContent('Copied as Markdown.');
  });

  it('opens Edit on a tray send’s notes read once a release check holds it again', async () => {
    listTraySends.mockResolvedValueOnce([sendsRow()]).mockResolvedValueOnce([sendsRow([], 'sending')]).mockResolvedValue([sendsRow()]);
    const { store } = fakeQueue(snapshotOf(traySend));
    await showList(store);
    await pickQueuedAction(rowOf('send-1'), 'Edit');
    expect(await within(rowOf('send-1')).findByRole('textbox', { name: 'Words of note 1' })).toHaveValue('Is this only on staging?');
    expect(within(rowOf('send-1')).getByRole('status')).toHaveTextContent('');
  });

  it('says so when a tray send’s notes can’t be read for Copy or Edit', async () => {
    listTraySends.mockRejectedValue(new Error('offline'));
    const { store } = fakeQueue(snapshotOf(traySend));
    await showList(store);
    await pickQueuedAction(rowOf('send-1'), 'Edit');
    await settle();
    expect(within(rowOf('send-1')).getByRole('status')).toHaveTextContent('Couldn’t read these notes. Try again in a moment.');
    expect(within(rowOf('send-1')).queryByRole('textbox')).toBeNull();
  });

  /* The editor holds the item while it is open, so a release check can't
     type the old words, and the edit goes before the hold ends. Focus goes
     back to the ⋯ button once the editor closes. */
  it('edits a tray send’s notes in place, under their quotes, held while the editor is open', async () => {
    const user = userEvent.setup();
    listTraySends.mockResolvedValue([sendsRow()]);
    const { bridge, store } = fakeQueue(snapshotOf(traySend));
    bridge.act.mockImplementation(async action => (action.action === 'edit_notes' ? { kind: 'edited' } : { kind: 'edit_held' }));
    await showList(store);
    await pickQueuedAction(rowOf('send-1'), 'Edit');
    await settle();
    expect(bridge.act.mock.calls).toEqual([[{ action: 'edit_begin', id: 'send-1' }]]);
    const second = within(rowOf('send-1')).getByRole('textbox', { name: 'Words of note 2' });
    await user.type(second, 'Keep it open.');
    await user.click(within(rowOf('send-1')).getByRole('button', { name: 'Save' }));
    await settle();
    expect(bridge.act.mock.calls).toEqual([
      [{ action: 'edit_begin', id: 'send-1' }],
      [{ action: 'edit_notes', id: 'send-1', notes: [{ noteId: 'n2', note: 'Keep it open.' }] }],
      [{ action: 'edit_end', id: 'send-1' }],
    ]);
    expect(within(rowOf('send-1')).queryByRole('textbox')).toBeNull();
    expect(queuedMore(rowOf('send-1'))).toHaveFocus();
  });

  it('edits a text send’s words, held while the editor is open, and closes once desktop main took them', async () => {
    const user = userEvent.setup();
    const { bridge, store } = fakeQueue(snapshotOf(text(OLDER, 'also log the wait')));
    bridge.act.mockImplementation(async action => (action.action === 'edit_text' ? { kind: 'edited' } : { kind: 'edit_held' }));
    await showList(store);
    await pickQueuedAction(rowOf(OLDER), 'Edit');
    expect(bridge.act.mock.calls).toEqual([[{ action: 'edit_begin', id: OLDER }]]);
    const box = within(rowOf(OLDER)).getByRole('textbox', { name: 'Queued text for Build' });
    expect(box).toHaveFocus();
    await user.type(box, ' on each retry');
    await user.click(within(rowOf(OLDER)).getByRole('button', { name: 'Save' }));
    expect(bridge.act.mock.calls).toEqual([
      [{ action: 'edit_begin', id: OLDER }],
      [{ action: 'edit_text', id: OLDER, text: 'also log the wait on each retry' }],
      [{ action: 'edit_end', id: OLDER }],
    ]);
    expect(within(rowOf(OLDER)).queryByRole('textbox')).toBeNull();
    expect(queuedMore(rowOf(OLDER))).toHaveFocus();
  });

  it('ends the hold on Cancel, keeps the words, and gives focus back to the ⋯ button', async () => {
    const user = userEvent.setup();
    const { bridge, store } = fakeQueue(snapshotOf(text(OLDER, 'also log the wait')));
    bridge.act.mockResolvedValue({ kind: 'edit_held' });
    await showList(store);
    await pickQueuedAction(rowOf(OLDER), 'Edit');
    await user.type(within(rowOf(OLDER)).getByRole('textbox'), ' on each retry');
    await user.click(within(rowOf(OLDER)).getByRole('button', { name: 'Cancel' }));
    expect(bridge.act.mock.calls).toEqual([[{ action: 'edit_begin', id: OLDER }], [{ action: 'edit_end', id: OLDER }]]);
    expect(within(rowOf(OLDER)).queryByRole('textbox')).toBeNull();
    expect(queuedMore(rowOf(OLDER))).toHaveFocus();
  });

  /* A button that is off while its action runs loses focus to the page. */
  it.each([['Send now', 'no_input_state', 'send_now'], ['Send anyway', 'unsent_text', 'send_anyway']] as const)(
    'gives focus to the ⋯ button once %s leaves the item queued', async (name, reason, action) => {
      const user = userEvent.setup();
      const { bridge, store } = fakeQueue(snapshotOf(text(OLDER, 'also log the wait', reason)));
      let answer: (outcome: SendQueueActionOutcome) => void = () => {};
      bridge.act.mockImplementation(() => new Promise(resolve => { answer = resolve; }));
      await showList(store);
      within(rowOf(OLDER)).getByRole('button', { name }).focus();
      await user.keyboard('{Enter}');
      expect(bridge.act.mock.calls).toEqual([[{ action, id: OLDER }]]);
      const off = within(rowOf(OLDER)).getByRole('button', { name });
      expect(off).toBeDisabled();
      /* jsdom keeps focus on a button that goes off, where a browser drops it. */
      off.removeAttribute('disabled');
      off.blur();
      await act(async () => { answer({ kind: 'refused', refusal: 'dialog_open' }); });
      expect(queuedMore(rowOf(OLDER))).toHaveFocus();
    });

  /* The row's buttons unmount while Cowork types. */
  it.each([['Send now', 'no_input_state'], ['Send anyway', 'unsent_text']] as const)(
    'gives focus to the ⋯ button once %s typed, and its words came back out to wait again', async (name, reason) => {
      const user = userEvent.setup();
      const { bridge, store, push } = fakeQueue(snapshotOf(text(OLDER, 'also log the wait', reason)));
      let answer: (outcome: SendQueueActionOutcome) => void = () => {};
      bridge.act.mockImplementation(() => new Promise(resolve => { answer = resolve; }));
      await showList(store);
      within(rowOf(OLDER)).getByRole('button', { name }).focus();
      await user.keyboard('{Enter}');
      await push(snapshotOf(text(OLDER, 'also log the wait', reason, { typing: true })));
      expect(document.body).toHaveFocus();
      await push(snapshotOf(text(OLDER, 'also log the wait', 'input_not_clear', { screen: 'tool_waits' })));
      await act(async () => { answer({ kind: 'queued', reason: 'input_not_clear', screen: 'tool_waits' }); });
      expect(queuedMore(rowOf(OLDER))).toHaveFocus();
    });

  it('gives focus to the next item’s ⋯ button once Send now typed its own', async () => {
    const user = userEvent.setup();
    const { bridge, store, push } = fakeQueue(snapshotOf(text(OLDER, 'one', 'no_input_state'), text(NEWER, 'two')));
    bridge.act.mockResolvedValue({ kind: 'typed', state: 'typed' });
    await showList(store);
    within(rowOf(OLDER)).getByRole('button', { name: 'Send now' }).focus();
    await user.keyboard('{Enter}');
    await push(snapshotOf(text(OLDER, 'one', 'no_input_state', { typing: true }), text(NEWER, 'two')));
    await push(snapshotOf(text(NEWER, 'two')));
    expect(queuedMore(rowOf(NEWER))).toHaveFocus();
  });

  it('leaves focus where the user is when an item whose Remove failed goes later', async () => {
    const { bridge, store, push } = fakeQueue(snapshotOf(text(OLDER, 'one'), text(NEWER, 'two')));
    bridge.act.mockResolvedValue({ kind: 'failed', failure: 'unavailable' });
    await showList(store);
    await pickQueuedAction(rowOf(OLDER), 'Remove');
    act(() => { (document.activeElement as HTMLElement | null)?.blur(); });
    await push(snapshotOf(text(NEWER, 'two')));
    expect(document.body).toHaveFocus();
  });

  it('gives focus to the next item’s ⋯ button after Remove, and to the one before it after the last', async () => {
    const [first, second, third] = [text(OLDER, 'one'), text(NEWER, 'two'), text('rec_' + '9'.repeat(32), 'three')];
    const { bridge, store, push } = fakeQueue(snapshotOf(first, second, third));
    bridge.act.mockResolvedValue({ kind: 'removed', text: null });
    await showList(store);
    await pickQueuedAction(rowOf(second.id), 'Remove');
    await push(snapshotOf(first, third));
    await waitFor(() => expect(queuedMore(rowOf(third.id))).toHaveFocus());
    await pickQueuedAction(rowOf(third.id), 'Remove');
    await push(snapshotOf(first));
    await waitFor(() => expect(queuedMore(rowOf(first.id))).toHaveFocus());
  });

  it('leaves focus where the user is when an item goes on its own', async () => {
    const { store, push } = fakeQueue(snapshotOf(text(OLDER, 'one'), text(NEWER, 'two')));
    await showList(store);
    await push(snapshotOf(text(NEWER, 'two')));
    expect(document.body).toHaveFocus();
  });

  /* The line that says why Send now stays off goes with the buttons while
     the item's editor is open, under the reason line, which stays, and
     comes back with them. */
  it('hides the line that says why Send now stays off while the item’s editor is open', async () => {
    const user = userEvent.setup();
    const { bridge, store } = fakeQueue(snapshotOf(text(OLDER, 'also log the wait', 'input_not_clear', { cause: 'recalled', sendNowOff: 'box_text' })));
    bridge.act.mockResolvedValue({ kind: 'edit_held' });
    await showList(store);
    await pickQueuedAction(rowOf(OLDER), 'Edit');
    expect(within(rowOf(OLDER)).getByText(SEND_NOW_LINE)).toBeInTheDocument();
    expect(within(rowOf(OLDER)).queryByText(BOX_TEXT_OFF)).toBeNull();
    await user.click(within(rowOf(OLDER)).getByRole('button', { name: 'Cancel' }));
    expect(within(rowOf(OLDER)).getByText(BOX_TEXT_OFF)).toBeVisible();
  });

  it('ends the hold when the item leaves the queue while its editor is open', async () => {
    const { bridge, store, push } = fakeQueue(snapshotOf(text(OLDER, 'also log the wait'), text(NEWER, 'and the backoff')));
    bridge.act.mockResolvedValue({ kind: 'edit_held' });
    await showList(store);
    await pickQueuedAction(rowOf(NEWER), 'Edit');
    await push(snapshotOf(text(OLDER, 'also log the wait')));
    expect(bridge.act.mock.calls).toEqual([[{ action: 'edit_begin', id: NEWER }], [{ action: 'edit_end', id: NEWER }]]);
  });

  /* A release types the item now, in Agents, at the Terminal's foot and in
     the coordinator's panel alike. */
  it.each([
    ['a text send', text(OLDER, 'also log the wait', 'no_input_state', { typing: true })],
    ['a tray send', { ...traySend, typing: true }],
  ])('reads Sending… with no action for %s a release types', async (_name, item) => {
    const { store, push } = fakeQueue(snapshotOf(item));
    await showList(store, 2);
    const rows = screen.getAllByRole('listitem').filter(row => row.dataset.queuedId === item.id);
    expect(rows).toHaveLength(2);
    for (const row of rows) {
      expect(within(row).getByText('Sending…')).toBeInTheDocument();
      expect(within(row).queryByRole('button')).toBeNull();
      expect(row.querySelector('.factory-send-queue__line')).toHaveTextContent(/^Sending…$/);
    }
    await push(snapshotOf({ ...item, typing: false }));
    for (const row of screen.getAllByRole('listitem').filter(listed => listed.dataset.queuedId === item.id)) {
      expect(within(row).queryByText('Sending…')).toBeNull();
      expect(await queuedActions(row)).toContain('Edit');
    }
  });

  /* The line that says why Send now stays off goes with Send now while a
     release types the item, on an item that shows the line while it
     waits. */
  it.each([
    ['an input_not_clear item over text in the box',
      text(OLDER, 'also log the wait', 'input_not_clear', { cause: 'recalled', sendNowOff: 'box_text', typing: true }), BOX_TEXT_OFF],
    ['a needs_you item under a dialog', text(OLDER, 'also log the wait', 'needs_you', { screen: 'dialog', typing: true }), DIALOG_OFF],
  ])('reads Sending… with no off line for %s a release types', async (_name, item, offLine) => {
    const { store, push } = fakeQueue(snapshotOf(item));
    await showList(store);
    expect(within(rowOf(OLDER)).getByText('Sending…')).toBeInTheDocument();
    for (const off of OFF_LINES) expect(within(rowOf(OLDER)).queryByText(off), off).toBeNull();
    await push(snapshotOf({ ...item, typing: false }));
    expect(within(rowOf(OLDER)).getByText(offLine)).toBeVisible();
  });

  it('keeps an editor open before the typing, with no other action, while a release types the item', async () => {
    const user = userEvent.setup();
    const { bridge, store, push } = fakeQueue(snapshotOf(text(OLDER, 'also log the wait')));
    bridge.act.mockResolvedValue({ kind: 'edit_held' });
    await showList(store);
    await pickQueuedAction(rowOf(OLDER), 'Edit');
    await user.type(within(rowOf(OLDER)).getByRole('textbox'), ' on each retry');
    await push(snapshotOf(text(OLDER, 'also log the wait', 'needs_you', { typing: true })));
    expect(within(rowOf(OLDER)).getByRole('textbox')).toHaveValue('also log the wait on each retry');
    expect(within(rowOf(OLDER)).getAllByRole('button').map(button => button.textContent)).toEqual(['Save', 'Cancel']);
    expect(within(rowOf(OLDER)).getByText('Sending…')).toBeInTheDocument();
    expect(bridge.act.mock.calls).toEqual([[{ action: 'edit_begin', id: OLDER }]]);
  });

  it('removes an item, whose words the store holds for their box', async () => {
    const { bridge, store } = fakeQueue(snapshotOf(text(OLDER, 'also log the wait')));
    bridge.act.mockResolvedValueOnce({ kind: 'removed', text: 'also log the wait' });
    await showList(store);
    await pickQueuedAction(rowOf(OLDER), 'Remove');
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
    expect(bridge.act.mock.calls).toEqual([[{ action: 'edit_begin', id: OLDER }]]);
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

describe("the agent's note Resume beside a held item's line", () => {
  const STOPPED: InboxAgent = { ...ROW, state: 'stopped', group: 'stopped', action_code: 'resume', line_code: null };
  const resumes = () => screen.queryAllByRole('button', { name: 'Resume Build' });

  it('offers Resume beside the line of an item that waits until the agent resumes', async () => {
    await showList(fakeQueue(snapshotOf(text(OLDER, 'also log the wait', 'stopped'))).store, 1, STOPPED);
    const line = within(rowOf(OLDER)).getByText('Waits until Build resumes.');
    expect(resumes()).toEqual([within(line.parentElement!).getByRole('button', { name: 'Resume Build' })]);
  });

  it.each(['needs_you', 'no_input_state', 'writer_paused', 'unsent_text', 'input_not_clear'] as const)(
    'offers no Resume beside a %s line', async reason => {
      await showList(fakeQueue(snapshotOf(text(OLDER, 'also log the wait', reason))).store, 1, STOPPED);
      expect(resumes()).toEqual([]);
    });

  it.each([
    ['a row with no Resume action', { ...STOPPED, action_code: null }],
    ['an agent that still runs', { ...STOPPED, state: 'working', group: 'working', action_code: null }],
    ['a Codex trust step', { ...STOPPED, trust_step: true }],
    ['an agent the snapshot does not list', null],
  ] as const)('offers no Resume for %s', async (_, session) => {
    await showList(fakeQueue(snapshotOf(text(OLDER, 'also log the wait', 'stopped'))).store, 1, session);
    expect(resumes()).toEqual([]);
  });

  it("offers it for a restored agent that reads Idle after its quit cut a step, and not where the view turns it off", async () => {
    const midTurn: InboxAgent = { ...ROW, state: 'idle', group: 'idle', action_code: 'resume', line_code: 'interrupted_step' };
    const { store } = fakeQueue(snapshotOf(text(OLDER, 'also log the wait', 'stopped')));
    const view = await showList(store, 1, midTurn);
    expect(resumes()).toHaveLength(1);
    view.unmount();
    render(<SendQueueStoreProvider value={store}><SendQueueList sessionId={SESSION} session={midTurn} offersResume={false} /></SendQueueStoreProvider>);
    await settle();
    expect(screen.getByText('Waits until Build resumes.')).toBeInTheDocument();
    expect(resumes()).toEqual([]);
  });
});
