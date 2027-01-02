import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { openMore } from '../asks/askRowsTesting';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { sharedTranslator } from '../../../lib/i18n';
import type { TraySendRow } from '../../../../shared/factory-contract';
import { agent, snapshot } from '../inbox/inboxFixtures';
import { InboxSnapshotProvider } from '../inbox/inboxSnapshot';
import { LibraryReader } from './LibraryReader';
import { readRenderedSegments } from './anchorResolver';
import type { LibraryThread, ReaderThreads } from './threadModel';
import type { ReaderTray } from './trayReader';
import { offsetsToRange } from './traySelection';

vi.mock('../../lib/skillsStore', () => ({ useSkillNames: () => new Set() }));
vi.mock('./mermaid/bundle', () => ({ loadMermaidBundle: () => new Promise(() => {}) }));

afterEach(() => { window.getSelection()?.removeAllRanges(); });

const quote = 'resets the clock';
const body = 'The fixture **resets** the clock after each test.';
const anchor = { page_id: 'page', version: 3, block_line: 1, quote, end_quote: null, prefix: 'The fixture ', suffix: ' after each test.' };
const at = '2026-12-16T10:00:00Z';
const saved = { author: 'user', text: 'Which fixture?', created_at: at, send_id: null };
const comment: LibraryThread = {
  thread_id: 'th_one', page_id: 'page', anchor, state: 'open', revision: 1, to: 'writer',
  entries: [saved], send_ids: [], resolve_wait: null,
};
const send: TraySendRow = {
  send_id: 'snd_one', page_id: 'page', project_id: 'project', session_id: 'build', agent_name: 'Build',
  state: 'typed', reason: null, note_count: 1, created_at: at, updated_at: at, read_at: null, answered_at: null,
  resolved_at: null, closed: false, reply: null, answered_version: null, notes: [], work_item_id: null, sent_notes: [],
  sent_message: null, passages: [{ note_id: 'n1', number: 1, resolved_version: 3, line: 1, anchor }],
};

function actions(rows: LibraryThread[] = [comment]): ReaderThreads {
  return { rows, writerName: 'Build', coordinatorName: 'Coordinator', coordinatorOff: false, coordinatorReplacing: false, startingCoordinator: false,
    create: vi.fn(async () => 'accepted' as const),
    change: vi.fn(async () => true), move: vi.fn(async () => true), reply: vi.fn(async () => 'accepted' as const), transfer: vi.fn(async () => true),
    reopenWriter: vi.fn(async () => true) };
}

function tray(threads: ReaderThreads, overrides: Partial<ReaderTray> = {}): ReaderTray {
  return { pageId: 'page', connected: true, threads, notes: [], sends: [], onHighlight: vi.fn(async () => true),
    onNote: vi.fn(async () => true), onSend: vi.fn(), onToggle: vi.fn(), onPlaced: vi.fn(),
    onOpenVersion: vi.fn(), ...overrides };
}

function reader(store: ReaderTray, text = body, version = 3) {
  return <LibraryReader pageId={store.pageId} tray={store} text={text} version={version} loadPage={async () => null} />;
}

function select(container: HTMLElement, phrase: string) {
  const { rendered, segments } = readRenderedSegments(container.querySelector<HTMLElement>('[data-reader-body]')!);
  const start = rendered.text.indexOf(phrase);
  expect(start).toBeGreaterThanOrEqual(0);
  const range = offsetsToRange(segments, { start, end: start + phrase.length });
  expect(range).not.toBeNull();
  act(() => {
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range!);
    document.dispatchEvent(new Event('selectionchange'));
  });
}

const button = (name: string) => screen.getByRole('button', { name });
const reply = () => screen.getByRole('textbox', { name: 'Reply' });
const picker = () => screen.getByRole('combobox', { name: 'To' });

describe('passage comments and replies in the Library margin', () => {
  it('saves the rendered selection locally, retaining the draft and request ID across a failed save', async () => {
    const api = actions([]);
    vi.mocked(api.create).mockResolvedValueOnce('unknown');
    const store = tray(api);
    const { container } = render(reader(store));
    select(container, quote);
    fireEvent.click(button('Comment'));
    const field = screen.getByRole('textbox', { name: 'Comment' });
    expect(field).toHaveFocus();
    expect(button('Add comment')).toBeDisabled();
    fireEvent.change(field, { target: { value: saved.text } });
    fireEvent.keyDown(field, { key: 'Enter', metaKey: true });
    fireEvent.click(button('Add comment'));
    expect(await screen.findByRole('alert')).toBeVisible();
    expect(field).toHaveValue(saved.text);
    expect(api.create).toHaveBeenCalledWith(anchor, saved.text, expect.any(String));
    fireEvent.click(button('Add comment'));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(vi.mocked(api.create).mock.calls[1]).toEqual(vi.mocked(api.create).mock.calls[0]);
    expect(api.reply).not.toHaveBeenCalled();
    expect(store.onSend).not.toHaveBeenCalled();
    expect(store.onNote).not.toHaveBeenCalled();
  });

  it('offers Comment only on a loaded, current page and closes its box on navigation', () => {
    const api = actions([]);
    const store = tray(api, { canPlaceThreads: false });
    const { container, rerender } = render(reader(store));
    select(container, quote);
    expect(screen.queryByRole('button', { name: 'Comment' })).toBeNull();
    rerender(reader({ ...store, canPlaceThreads: true }));
    fireEvent.click(button('Comment'));
    expect(screen.getByRole('dialog')).toBeVisible();
    rerender(reader({ ...store, pageId: 'another' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(api.create).not.toHaveBeenCalled();
  });

  it('sends the local comment itself exactly once on the first explicit Reply', async () => {
    const api = actions();
    render(reader(tray(api)));
    expect(picker()).toHaveTextContent('Build, the writer');
    expect(api.reply).not.toHaveBeenCalled();
    fireEvent.click(button('Reply'));
    await waitFor(() => expect(button('Reply')).toBeDisabled());
    expect(api.reply).toHaveBeenCalledExactlyOnceWith(comment, 'writer', saved.text, 3, 1, expect.any(String), false);
    expect(api.transfer).not.toHaveBeenCalled();
  });

  it('keeps a failed reply and retries the same request only until the user changes the words', async () => {
    const api = actions();
    vi.mocked(api.reply).mockResolvedValueOnce('unknown').mockResolvedValueOnce('unknown');
    const { rerender } = render(reader(tray(api)));
    fireEvent.change(reply(), { target: { value: 'Any updates?' } });
    fireEvent.click(button('Reply'));
    expect(await screen.findByRole('alert')).toBeVisible();
    expect(reply()).toHaveValue('Any updates?');
    fireEvent.click(button('Reply'));
    await waitFor(() => expect(button('Reply')).toBeEnabled());
    const calls = vi.mocked(api.reply).mock.calls;
    expect(calls[1]).toEqual(calls[0]);
    const answered = { ...comment, to: 'coordinator' as const, revision: 2 };
    rerender(reader(tray({ ...api, rows: [answered] })));
    expect(picker()).toHaveTextContent('Build');
    fireEvent.change(reply(), { target: { value: 'Please check the logs' } });
    expect(picker()).toHaveTextContent('Coordinator');
    fireEvent.click(button('Reply'));
    await waitFor(() => expect(reply()).toHaveValue(''));
    expect(calls[2]).toEqual([answered, 'coordinator', 'Please check the logs', 3, 1, expect.any(String), false]);
    expect(calls[2][5]).not.toBe(calls[0][5]);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it.each([
    ['page_clash', 'A newer version of this page clashes with your draft, so nothing was sent.'],
    ['page_newer', 'A newer version of this page isn’t merged into your draft yet, so nothing was sent.'],
    ['page_unsaved', 'The page didn’t save, so nothing was sent.'],
  ] as const)('says why an open edit of the page kept the reply back as %s, and keeps its words', async (result, words) => {
    const api = actions();
    vi.mocked(api.reply).mockResolvedValueOnce(result);
    render(reader(tray(api)));
    fireEvent.change(reply(), { target: { value: 'Any updates?' } });
    fireEvent.click(button('Reply'));
    expect(await screen.findByRole('alert')).toHaveTextContent(words);
    expect(reply()).toHaveValue('Any updates?');
  });

  it('confirms a lost receipt with the original reply even after the list and page have advanced', async () => {
    const api = actions();
    vi.mocked(api.reply).mockResolvedValueOnce('unknown');
    const { rerender } = render(reader(tray(api)));
    fireEvent.click(button('Reply'));
    expect(await screen.findByRole('alert')).toBeVisible();
    const sent: LibraryThread = { ...comment, revision: 3, send_ids: [send.send_id, 'snd_other'],
      entries: [{ ...saved, send_id: send.send_id }, { ...saved, send_id: 'snd_other' }],
      returned: [{ send_id: 'snd_other', request_id: 'another', reason: 'needs_you', agent_name: 'Build' }] };
    rerender(reader(tray({ ...api, rows: [sent] }, { sends: [send] }), 'Now above.\n\n' + body, 4));
    expect(reply()).toHaveValue(saved.text);
    expect(api.reply).toHaveBeenCalledTimes(1);
    fireEvent.click(button('Reply'));
    await waitFor(() => expect(reply()).toHaveValue(''));
    const calls = vi.mocked(api.reply).mock.calls;
    expect(calls[1]).toEqual(calls[0]);
    expect(button('Reply')).toBeDisabled();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('shows a returned reply and uses a new request for an explicit resend of the same words', async () => {
    const api = actions();
    vi.mocked(api.reply).mockResolvedValueOnce('unknown');
    const { rerender } = render(reader(tray(api)));
    fireEvent.click(button('Reply'));
    expect(await screen.findByRole('alert')).toBeVisible();
    const calls = vi.mocked(api.reply).mock.calls;
    const returned: LibraryThread = { ...comment, revision: 2, send_ids: [send.send_id],
      entries: [{ ...saved, send_id: send.send_id }],
      returned: [{ send_id: send.send_id, request_id: calls[0][5], reason: 'needs_you', agent_name: 'Build' }] };
    rerender(reader(tray({ ...api, rows: [returned] }), 'Now above.\n\n' + body, 4));
    expect(screen.getByText(sharedTranslator('factory')('tray.thread.replyNeedsYou', { agent: 'Build' }))).toBeVisible();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(reply()).toHaveValue(saved.text);
    fireEvent.click(button('Reply'));
    await waitFor(() => expect(reply()).toHaveValue(''));
    expect(calls[1]).toEqual([returned, 'writer', saved.text, 4, 3, expect.any(String), false]);
    expect(calls[1][5]).not.toEqual(calls[0][5]);
  });

  it('shows reply-specific recovery for each delivery refusal without directing the user to tray notes', () => {
    const refusals = [
      ['needs_you', 'replyNeedsYou'], ['message_too_long', 'replyTooLong'], ['engine_unavailable', 'replyEngineUnavailable'],
      ['input_not_clear', 'replyInputNotClear'], ['no_input_state', 'replyInputUnavailable'],
      ['writer_paused', 'replyWriterPaused'], ['open_sends_limit', 'replyOpenLimit'], ['stale_passage', 'replyPassageChanged'],
    ] as const;
    const returned = refusals.map(([reason]) => ({ send_id: 'snd_' + reason, request_id: null, reason, agent_name: 'Build' }));
    render(reader(tray(actions([{ ...comment, send_ids: returned.map(item => item.send_id), returned }]))));
    const status = within(screen.getByRole('article')).getAllByRole('status');
    expect(status.map(item => item.textContent)).toEqual(refusals.map(([, key]) =>
      sharedTranslator('factory')('tray.thread.' + key, { agent: 'Build' })));
    for (const item of status) expect(item).not.toHaveTextContent(/your notes|back to tray|back in the tray|tray\.thread/iu);
  });

  it('sends a follow-up with the new line, preserves the field and follows the latest handler after a move', async () => {
    const api = actions();
    const store = tray(api);
    const { container, rerender } = render(reader(store));
    const field = reply();
    field.focus();
    fireEvent.change(field, { target: { value: 'Does this affect signup?' } });
    const next = actions();
    rerender(reader(tray(next), 'Two lines above.\n\n' + body, 4));
    expect(reply()).toBe(field);
    expect(field).toHaveFocus();
    expect(container.querySelector('[data-line="3"]')).toHaveClass('library-thread-mark');
    expect(screen.queryByText('Text changed since')).toBeNull();
    fireEvent.click(button('Reply'));
    await waitFor(() => expect(reply()).toHaveValue(''));
    expect(next.reply).toHaveBeenCalledExactlyOnceWith(comment, 'writer', 'Does this affect signup?', 4, 3, expect.any(String), false);
    expect(api.reply).not.toHaveBeenCalled();
    expect(next.change).not.toHaveBeenCalled();
  });

  it('keeps the recipient in this thread only and lets the user switch back to Build', async () => {
    const user = userEvent.setup();
    const api = actions();
    const { rerender } = render(reader(tray(api)));
    await user.click(picker());
    await user.click(await screen.findByRole('option', { name: 'Coordinator' }));
    expect(api.reply).not.toHaveBeenCalled();
    rerender(reader(tray({ ...api, rows: [{ ...comment }] })));
    expect(picker()).toHaveTextContent('Coordinator');
    await user.click(button('Reply'));
    expect(picker()).toHaveTextContent('Coordinator');
    expect(api.reply).toHaveBeenCalledExactlyOnceWith(comment, 'coordinator', saved.text, 3, 1, expect.any(String), true);

    const moved: LibraryThread = { ...comment, revision: 2, to: 'coordinator', send_ids: [send.send_id] };
    rerender(reader(tray({ ...api, rows: [moved] })));
    expect(picker()).toHaveTextContent('Coordinator');
    await user.click(picker());
    await user.click(await screen.findByRole('option', { name: 'Build, the writer' }));
    fireEvent.change(reply(), { target: { value: 'And for Build?' } });
    await user.click(button('Reply'));
    expect(api.reply).toHaveBeenLastCalledWith(moved, 'writer', 'And for Build?', 3, 1, expect.any(String), true);
    const fresh = { ...comment, thread_id: 'th_two' };
    rerender(reader(tray({ ...api, rows: [fresh] })));
    expect(picker()).toHaveTextContent('Build, the writer');
  });

  it('defaults a writerless page to the coordinator and refuses delivery without it', async () => {
    const row: LibraryThread = { ...comment, to: 'coordinator' };
    const api = { ...actions([row]), writerName: null };
    const { rerender } = render(reader(tray({ ...api, coordinatorName: null })));
    expect(button('Reply')).toBeDisabled();
    expect(screen.getByText('No coordinator runs for this Cowork project.')).toBeVisible();
    rerender(reader(tray(api)));
    expect(picker()).toHaveTextContent('Coordinator');
    fireEvent.click(button('Reply'));
    await waitFor(() => expect(api.reply).toHaveBeenCalledWith(row, 'coordinator', saved.text, 3, 1, expect.any(String), false));
  });

  it('says a reply to a coordinator that isn’t running starts it, and keeps the reply when it can’t start', async () => {
    const row: LibraryThread = { ...comment, to: 'coordinator' };
    const api = { ...actions([row]), coordinatorOff: true };
    vi.mocked(api.reply).mockResolvedValueOnce('not_started');
    const { rerender } = render(reader(tray(api)));
    expect(screen.getByRole('status')).toHaveTextContent('The coordinator isn’t running. Reply starts it, and your reply goes to it once it’s ready.');
    fireEvent.change(reply(), { target: { value: 'Check this' } });
    fireEvent.click(button('Start coordinator and reply'));
    expect(await screen.findByRole('alert')).toHaveTextContent('The coordinator didn’t start, so your reply wasn’t sent.');
    expect(reply()).toHaveValue('Check this');
    expect(api.reply).toHaveBeenCalledExactlyOnceWith(row, 'coordinator', 'Check this', 3, 1, expect.any(String), false);
    // Once it runs, the same thread replies with the plain Reply and no notice.
    rerender(reader(tray({ ...api, coordinatorOff: false })));
    expect(button('Reply')).toBeEnabled();
    expect(screen.queryByText(/isn’t running/)).toBeNull();
  });

  it('says the coordinator is still starting when its start doesn’t show in time, and keeps the reply', async () => {
    const row: LibraryThread = { ...comment, to: 'coordinator' };
    const api = { ...actions([row]), coordinatorOff: true };
    vi.mocked(api.reply).mockResolvedValueOnce('starting');
    render(reader(tray(api)));
    fireEvent.change(reply(), { target: { value: 'Check this' } });
    fireEvent.click(button('Start coordinator and reply'));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'The coordinator is still starting, so your reply wasn’t sent. Reply again once it’s ready.');
    expect(reply()).toHaveValue('Check this');
  });

  it('labels Reply while it starts the coordinator', () => {
    const row: LibraryThread = { ...comment, to: 'coordinator' };
    const api = { ...actions([row]), coordinatorOff: true, startingCoordinator: true };
    vi.mocked(api.reply).mockReturnValueOnce(new Promise(() => {}));
    render(reader(tray(api)));
    fireEvent.change(reply(), { target: { value: 'Check this' } });
    fireEvent.click(button('Start coordinator and reply'));
    expect(button('Starting the coordinator…')).toBeDisabled();
  });

  it('holds a reply to the coordinator while its Replace card is past the offer, and points to its page', () => {
    const row: LibraryThread = { ...comment, to: 'coordinator' };
    render(reader(tray({ ...actions([row]), coordinatorReplacing: true })));
    expect(screen.getByRole('status')).toHaveTextContent(
      'The coordinator is being replaced. Finish the replacement on the coordinator’s page, then reply.');
    fireEvent.change(reply(), { target: { value: 'Check this' } });
    expect(button('Reply')).toBeDisabled();
  });

  it.each(['The fixture sets a timer after each test.', 'A replacement page.'])(
    'persists a lost passage once, links its version and re-anchors on the head for "%s"', async text => {
      const api = actions();
      const store = tray(api);
      const { container, rerender } = render(reader(store));
      rerender(reader(store, text, 4));
      expect(api.change).toHaveBeenCalledExactlyOnceWith(comment, 'orphan', 4);
      rerender(reader({ ...store, threads: { ...api } }, text, 4));
      expect(api.change).toHaveBeenCalledTimes(1);
      const lost: LibraryThread = { ...comment, state: 'orphaned', revision: 2 };
      rerender(reader({ ...store, threads: { ...api, rows: [lost] } }, text, 4));
      expect(screen.getByText('Text changed since')).toBeVisible();
      expect(screen.queryByRole('textbox', { name: 'Reply' })).toBeNull();
      fireEvent.click(button('Version 3'));
      expect(store.onOpenVersion).toHaveBeenCalledWith(3);
      fireEvent.click(button('Select new text'));
      select(container, text);
      fireEvent.click(button('Attach here'));
      const replacement = { ...anchor, version: 4, quote: text, prefix: '', suffix: '' };
      await waitFor(() => expect(api.change).toHaveBeenLastCalledWith(lost, 'reanchor', 4, replacement));
      const attached: LibraryThread = { ...lost, state: 'open', revision: 3, anchor: replacement };
      rerender(reader(tray({ ...api, rows: [attached] }), 'One more line.\n\n' + text, 5));
      expect(screen.queryByText('Text changed since')).toBeNull();
      expect(container.querySelector('[data-line="3"]')).toHaveClass('library-thread-mark');
      expect(api.change).toHaveBeenCalledTimes(2);

      // Losing the new quote links to the version where that quote was picked.
      rerender(reader({ ...store, threads: { ...api, rows: [attached] } }, body, 6));
      expect(api.change).toHaveBeenLastCalledWith(attached, 'orphan', 6);
      expect(screen.queryByRole('button', { name: 'Version 3' })).toBeNull();
      fireEvent.click(button('Version 4'));
      expect(store.onOpenVersion).toHaveBeenLastCalledWith(4);
    },
  );

  it('records no thread as orphaned while the user types in an edit of the page, and does once they stop', () => {
    const api = actions();
    const store = tray(api);
    const { rerender } = render(reader(store));
    rerender(reader({ ...store, holdsOrphans: true }, 'A replacement page.', 4));
    expect(api.change).not.toHaveBeenCalled();
    rerender(reader({ ...store, holdsOrphans: false }, 'A replacement page.', 4));
    expect(api.change).toHaveBeenCalledExactlyOnceWith(comment, 'orphan', 4);
  });

  it('does not loop after a failed orphan write and offers a manual retry', async () => {
    const api = actions();
    vi.mocked(api.change).mockResolvedValueOnce(false);
    const { rerender } = render(reader(tray(api), 'Different', 4));
    expect(await screen.findByRole('alert')).toBeVisible();
    rerender(reader(tray({ ...api, rows: [{ ...comment }] }), 'Different', 4));
    expect(api.change).toHaveBeenCalledTimes(1);
    const item = (await openMore()).getByRole('menuitem', { name: /^Select new text/ });
    expect(item).toHaveAttribute('aria-disabled', 'true');
    expect(item).toHaveTextContent('Select new textRetry first, then select new text.');
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
    fireEvent.click(button('Retry'));
    await waitFor(() => expect(api.change).toHaveBeenCalledTimes(2));
    const lost: LibraryThread = { ...comment, state: 'orphaned', revision: 2 };
    rerender(reader(tray({ ...api, rows: [lost] }), 'Different', 4));
    expect(screen.queryByRole('alert')).toBeNull();
    expect(button('Select new text')).toBeEnabled();
  });

  it('never orphans from a stale, disconnected, failed, other-page or earlier read', () => {
    const api = actions();
    const store = tray(api);
    const { rerender } = render(reader(store, 'Different', 2));
    const ahead = { ...comment, matched_version: 5, matched_line: 7 };
    rerender(reader(tray({ ...api, rows: [ahead] }), body, 4));
    expect(button('Reply')).toBeDisabled();
    rerender(reader({ ...store, canPlaceThreads: false }, 'Different', 4));
    rerender(reader({ ...store, connected: false }, 'Different', 4));
    rerender(reader({ ...store, pageId: 'elsewhere' }, 'Different', 5));
    expect(api.change).not.toHaveBeenCalled();
    expect(screen.queryByRole('article')).toBeNull();
  });

  it('names the agent of a reply, its saved version and a returned send by kind, never by session name', () => {
    const name = 'build-8cb51212';
    const answered = { ...send, agent_name: name, state: 'answered' as const, reply: 'Login.', answered_version: 4 };
    const row: LibraryThread = { ...comment, send_ids: [send.send_id, 'snd_two'],
      entries: [saved, { author: name, text: answered.reply, created_at: at, send_id: send.send_id }],
      returned: [{ send_id: 'snd_two', request_id: null, reason: 'taken_back_by_user', agent_name: name }] };
    const { container } = render(<InboxSnapshotProvider value={snapshot({ sessions: [agent('build', null, { name })] })}>
      {reader(tray(actions([row]), { sends: [answered] }))}
    </InboxSnapshotProvider>);
    expect(button('Build saved version 4')).toBeVisible();
    expect(container).toHaveTextContent(/Build/);
    expect(container).not.toHaveTextContent(name);
  });

  it('draws one avatar and byline over entries in a row by one author, with the first entry’s time', () => {
    const again = { author: 'user', text: 'And which test?', created_at: '2026-12-16T10:05:00Z', send_id: null };
    const answer = { author: 'Build', text: 'The clock fixture.', created_at: '2026-12-16T10:09:00Z', send_id: null };
    render(reader(tray(actions([{ ...comment, entries: [saved, again, answer] }]))));
    const card = screen.getByRole('article', { name: quote });
    const runs = [...card.querySelectorAll('.library-thread-entry')];
    expect(runs).toHaveLength(2);
    expect(card.querySelectorAll('.library-thread-avatar')).toHaveLength(2);
    const bylines = runs.map(run => run.querySelectorAll('.library-thread-byline'));
    expect(bylines.map(found => found.length)).toEqual([1, 1]);
    expect(bylines.map(([byline]) => byline.querySelector('strong')!.textContent)).toEqual(['You', 'Build']);
    expect(bylines.map(([byline]) => byline.querySelector('time')!.getAttribute('datetime'))).toEqual([saved.created_at, answer.created_at]);
    expect([...runs[0].querySelectorAll('.library-thread-texts > p')].map(text => text.textContent)).toEqual([saved.text, again.text]);
    expect(runs[1].querySelector('.library-thread-texts')).toHaveTextContent(answer.text);
    expect(runs[1]).not.toHaveTextContent(saved.text);
  });

  it('shares the fold, reopens without resending and accepts every send address for the same card', async () => {
    const answered = { ...send, state: 'answered' as const, reply: 'It was **login**.', answered_version: 4 };
    const next = { ...send, send_id: 'snd_two' };
    const row: LibraryThread = { ...comment, thread_id: send.send_id, send_ids: [send.send_id, next.send_id],
      entries: [saved, { author: 'Build', text: answered.reply, created_at: at, send_id: send.send_id }] };
    const api = actions([row]);
    const store = tray(api, { sends: [answered, next] });
    const { rerender } = render(reader(store));
    const card = screen.getByRole('article', { name: quote });
    expect(within(card).getByText('login').tagName).toBe('STRONG');
    expect(within(card).getByText('Typed into Build')).toBeVisible();
    fireEvent.click(button('Build saved version 4'));
    expect(store.onOpenVersion).toHaveBeenCalledWith(4);
    fireEvent.click(button('Resolve'));
    await waitFor(() => expect(api.change).toHaveBeenLastCalledWith(row, 'resolve', 3));
    const closed: LibraryThread = { ...row, state: 'resolved', revision: 2 };
    const folded = { ...store, threads: { ...api, rows: [closed, { ...comment, state: 'resolved' as const }] } };
    rerender(reader(folded));
    expect(button('Resolved (2)')).toBeVisible();
    expect(screen.queryByRole('textbox', { name: 'Reply' })).toBeNull();
    rerender(reader({ ...folded, threadTarget: { sendId: next.send_id, seq: 1 } }));
    const opened = screen.getByText('login').closest('article')!;
    expect(opened).toHaveFocus();
    fireEvent.click(within(opened).getByRole('button', { name: 'Reopen' }));
    await waitFor(() => expect(api.change).toHaveBeenLastCalledWith(closed, 'reopen', 3));
    expect(api.reply).not.toHaveBeenCalled();
    expect(api.reopenWriter).not.toHaveBeenCalled();
  });

  it('holds a queued send and offers transfer for an ended writer only on the user’s click', async () => {
    const row: LibraryThread = { ...comment, send_ids: [send.send_id], resolve_wait: 'queued' };
    const api = actions([row]);
    const { rerender } = render(reader(tray(api, { sends: [{ ...send, state: 'queued', reason: 'needs_you' }] })));
    expect(screen.getByText('Queued: waits for your answer in Build')).toBeVisible();
    expect(button('Resolve')).toBeDisabled();
    const ended: TraySendRow = { ...send, state: 'proposed', reopen: { ask_id: 'ask', opened_seq: 9, go: 'open' } };
    rerender(reader(tray({ ...api, rows: [{ ...row, resolve_wait: null }] }, { sends: [ended] })));
    expect(screen.getByText(/Proposed: Build ended/)).toBeVisible();
    expect(screen.getByText('Moved from Build')).toBeVisible();
    expect(picker()).toHaveTextContent('Build, the writer');
    expect(button('Reopen Build')).toBeEnabled();
    expect(api.transfer).not.toHaveBeenCalled();
    fireEvent.click(button('Send to the coordinator'));
    await waitFor(() => expect(api.transfer).toHaveBeenCalledExactlyOnceWith(send.send_id));
    expect(api.reopenWriter).not.toHaveBeenCalled();
  });

  it('lets the user recheck a missing transcript from the margin and identifies a held branch', async () => {
    const api = actions([{ ...comment, send_ids: [send.send_id] }]);
    const ended: TraySendRow = { ...send, state: 'proposed', harness: 'claude_code',
      reopen: { ask_id: 'ask', opened_seq: 9, go: 'open', off: 'transcript_missing' } };
    const { rerender } = render(reader(tray(api, { sends: [ended] })));
    fireEvent.click(button('Reopen Build'));
    await waitFor(() => expect(api.reopenWriter).toHaveBeenCalledExactlyOnceWith(send.send_id));
    rerender(reader(tray(api, { sends: [{ ...ended,
      reopen: { ask_id: 'ask', opened_seq: 9, go: 'open', off: 'branch_held', held_by: 'Review' } }] })));
    expect(button('Reopen Build')).toBeDisabled();
    expect(screen.getByText(/Review holds Build’s branch/)).toBeVisible();
    expect(api.transfer).not.toHaveBeenCalled();
  });
});

describe('thread drafts and placement on a newer head', () => {
  it.each(['comment', 'send'])('remembers the last matched line of a %s when a duplicate appears', async origin => {
    const root = origin === 'comment' ? comment : { ...comment, thread_id: send.send_id, send_ids: [send.send_id] };
    const api = actions([root]);
    const store = tray(api);
    const { rerender, unmount } = render(reader(store));
    rerender(reader(store, 'Introduction.\n\nMiddle.\n\n' + body, 4));
    await waitFor(() => expect(api.move).toHaveBeenCalledWith(root, 4, 5));
    const duplicate = body + '\n\nMiddle.\n\n' + body;
    rerender(reader(store, duplicate, 5));
    expect(document.querySelector('[data-line="5"]')).toHaveClass('library-thread-mark');
    unmount();
    const acknowledged = { ...root, matched_version: 4, matched_line: 5 };
    render(reader(tray({ ...api, rows: [acknowledged] }), duplicate, 5));
    fireEvent.change(reply(), { target: { value: 'Which place?' } });
    fireEvent.click(button('Reply'));
    await waitFor(() => expect(api.reply).toHaveBeenCalledWith(acknowledged, 'writer', 'Which place?', 5, 5,
      expect.any(String), false));
  });

  it('keeps an in-flight reply locked across a refreshed margin and retries only after confirmation is lost', async () => {
    const api = actions();
    let acknowledge!: () => void;
    vi.mocked(api.reply).mockImplementationOnce(() => new Promise(resolve => { acknowledge = () => resolve('unknown'); }));
    const { rerender } = render(reader(tray(api)));
    fireEvent.change(reply(), { target: { value: 'Unsure whether this arrived' } });
    fireEvent.click(button('Reply'));
    rerender(reader(tray({ ...api, rows: [] })));
    rerender(reader(tray(api)));
    expect(button('Reply')).toBeDisabled();
    expect(reply()).toHaveAttribute('readonly');
    await act(async () => acknowledge());
    expect(button('Reply')).toBeEnabled();
    expect(reply()).toHaveValue('Unsure whether this arrived');
    fireEvent.click(button('Reply'));
    await waitFor(() => expect(reply()).toHaveValue(''));
    const [first, second] = vi.mocked(api.reply).mock.calls;
    expect(second).toEqual(first);
  });

  it('starts a new request when the recipient of an unconfirmed reply changes', async () => {
    const user = userEvent.setup();
    const api = actions();
    vi.mocked(api.reply).mockResolvedValueOnce('unknown');
    render(reader(tray(api)));
    fireEvent.click(button('Reply'));
    await screen.findByRole('alert');
    await user.click(picker());
    await user.click(screen.getByRole('option', { name: 'Coordinator' }));
    fireEvent.click(button('Reply'));
    await waitFor(() => expect(button('Reply')).toBeDisabled());
    const [first, second] = vi.mocked(api.reply).mock.calls;
    expect(second).toEqual([comment, 'coordinator', saved.text, 3, 1, expect.any(String), true]);
    expect(second[5]).not.toBe(first[5]);
  });

  it('uses a fresh receipt and the latest placement after a definitive refusal', async () => {
    const api = actions();
    vi.mocked(api.reply).mockResolvedValueOnce('rejected');
    const { rerender } = render(reader(tray(api)));
    fireEvent.click(button('Reply'));
    await screen.findByRole('alert');
    const newer = { ...comment, revision: 2 };
    rerender(reader(tray({ ...api, rows: [newer] }), 'Moved.\n\n' + body, 4));
    fireEvent.click(button('Reply'));
    await waitFor(() => expect(api.reply).toHaveBeenCalledTimes(2));
    const [first, second] = vi.mocked(api.reply).mock.calls;
    expect(second).toEqual([newer, 'writer', saved.text, 4, 3, expect.any(String), false]);
    expect(second[5]).not.toBe(first[5]);
  });

  it('retains comment words and resolves their selected text on the new head', async () => {
    const api = actions([]);
    const store = tray(api);
    const { container, rerender } = render(reader(store));
    select(container, quote);
    fireEvent.click(button('Comment'));
    fireEvent.change(screen.getByRole('textbox', { name: 'Comment' }), { target: { value: 'Draft' } });
    rerender(reader(store, 'Above.\n\n' + body, 4));
    fireEvent.click(button('Add comment'));
    await waitFor(() => expect(api.create).toHaveBeenCalledWith(expect.objectContaining({ version: 4, block_line: 3, quote }),
      'Draft', expect.any(String)));
  });

  it('keeps a comment draft while selecting a replacement passage', async () => {
    const api = actions([]);
    const store = tray(api);
    const { container, rerender } = render(reader(store));
    select(container, quote);
    fireEvent.click(button('Comment'));
    fireEvent.change(screen.getByRole('textbox', { name: 'Comment' }), { target: { value: 'Comment draft' } });
    rerender(reader(store, 'A replacement sentence.', 4));
    expect(button('Add comment')).toBeDisabled();
    select(container, 'sentence');
    fireEvent.click(within(screen.getByRole('toolbar')).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('toolbar')).toBeNull();
    expect(screen.getByRole('textbox', { name: 'Comment' })).toHaveValue('Comment draft');
    select(container, 'replacement');
    fireEvent.click(button('Attach here'));
    expect(screen.getByRole('textbox', { name: 'Comment' })).toHaveValue('Comment draft');
    await waitFor(() => expect(button('Add comment')).toBeEnabled());
    fireEvent.click(button('Add comment'));
    await waitFor(() => expect(api.create).toHaveBeenCalledWith(expect.objectContaining({ version: 4, quote: 'replacement' }),
      'Comment draft', expect.any(String)));
  });

  it('preserves the unsent words and explicit recipient across an orphan and re-anchor', async () => {
    const user = userEvent.setup();
    const api = actions();
    const { rerender } = render(reader(tray(api)));
    fireEvent.change(reply(), { target: { value: 'Draft follow-up' } });
    await user.click(picker());
    await user.click(screen.getByRole('option', { name: 'Coordinator' }));
    const lost = { ...comment, revision: 2, state: 'orphaned' as const };
    rerender(reader(tray({ ...api, rows: [lost] }), 'Replacement', 4));
    expect(screen.queryByRole('textbox', { name: 'Reply' })).toBeNull();
    const attached = { ...comment, revision: 3, anchor: { ...anchor, version: 4, quote: 'Replacement', prefix: '', suffix: '' } };
    rerender(reader(tray({ ...api, rows: [attached] }), 'Replacement', 4));
    expect(reply()).toHaveValue('Draft follow-up');
    expect(picker()).toHaveTextContent('Coordinator');
    fireEvent.click(button('Reply'));
    await waitFor(() => expect(api.reply).toHaveBeenCalledWith(attached, 'coordinator', 'Draft follow-up', 4, 1,
      expect.any(String), true));
  });

  it('offers explicit transfer when the writer has ended after the send stalled', async () => {
    const api = { ...actions([{ ...comment, send_ids: [send.send_id] }]), canTransfer: vi.fn(() => true) };
    render(reader(tray(api, { sends: [{ ...send, state: 'needs_attention', reason: 'typed_not_sent' }] })));
    fireEvent.click(button('Send to the coordinator'));
    await waitFor(() => expect(api.transfer).toHaveBeenCalledWith(send.send_id));
    expect(api.canTransfer).toHaveBeenCalledWith(expect.objectContaining({ reason: 'typed_not_sent' }));
  });

  it.each(['comment', 'reply'])('limits a %s by Unicode code points for typing and paste', kind => {
    const store = tray(actions());
    const { container } = render(reader(store));
    if (kind === 'comment') {
      select(container, quote);
      fireEvent.click(button('Comment'));
    }
    const field = screen.getByRole('textbox', { name: kind === 'comment' ? 'Comment' : 'Reply' });
    expect(field).not.toHaveAttribute('maxlength');
    const limit = '🎈'.repeat(4_000);
    fireEvent.change(field, { target: { value: limit + 'x' } });
    expect(field).toHaveValue(limit);
  });
});
