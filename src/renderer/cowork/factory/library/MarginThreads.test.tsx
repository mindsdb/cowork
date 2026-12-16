import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TraySendRow } from '../../../../shared/factory-contract';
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
  return { rows, writerName: 'Build', coordinatorName: 'Coordinator', create: vi.fn(async () => true),
    change: vi.fn(async () => true), reply: vi.fn(async () => true), transfer: vi.fn(async () => true),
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
    vi.mocked(api.create).mockResolvedValueOnce(false);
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
    expect(api.reply).toHaveBeenCalledExactlyOnceWith(comment, 'writer', saved.text, 3, 1, expect.any(String));
    expect(api.transfer).not.toHaveBeenCalled();
  });

  it('keeps a failed reply and retries the same request only until the user changes the words', async () => {
    const api = actions();
    vi.mocked(api.reply).mockResolvedValueOnce(false).mockResolvedValueOnce(false);
    render(reader(tray(api)));
    fireEvent.change(reply(), { target: { value: 'Any updates?' } });
    fireEvent.click(button('Reply'));
    expect(await screen.findByRole('alert')).toBeVisible();
    expect(reply()).toHaveValue('Any updates?');
    fireEvent.click(button('Reply'));
    await waitFor(() => expect(button('Reply')).toBeEnabled());
    const calls = vi.mocked(api.reply).mock.calls;
    expect(calls[1]).toEqual(calls[0]);
    fireEvent.change(reply(), { target: { value: 'Please check the logs' } });
    fireEvent.click(button('Reply'));
    await waitFor(() => expect(reply()).toHaveValue(''));
    expect(calls[2][5]).not.toBe(calls[0][5]);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('confirms a lost receipt with the original reply even after the list and page have advanced', async () => {
    const api = actions();
    vi.mocked(api.reply).mockResolvedValueOnce(false);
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
    vi.mocked(api.reply).mockResolvedValueOnce(false);
    const { rerender } = render(reader(tray(api)));
    fireEvent.click(button('Reply'));
    expect(await screen.findByRole('alert')).toBeVisible();
    const calls = vi.mocked(api.reply).mock.calls;
    const returned: LibraryThread = { ...comment, revision: 2, send_ids: [send.send_id],
      entries: [{ ...saved, send_id: send.send_id }],
      returned: [{ send_id: send.send_id, request_id: calls[0][5], reason: 'needs_you', agent_name: 'Build' }] };
    rerender(reader(tray({ ...api, rows: [returned] }), 'Now above.\n\n' + body, 4));
    expect(screen.getByText(/Build needs you/)).toBeVisible();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(reply()).toHaveValue(saved.text);
    fireEvent.click(button('Reply'));
    await waitFor(() => expect(reply()).toHaveValue(''));
    expect(calls[1]).toEqual([returned, 'writer', saved.text, 4, 3, expect.any(String)]);
    expect(calls[1][5]).not.toEqual(calls[0][5]);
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
    expect(next.reply).toHaveBeenCalledExactlyOnceWith(comment, 'writer', 'Does this affect signup?', 4, 3, expect.any(String));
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
    expect(api.reply).toHaveBeenCalledExactlyOnceWith(comment, 'coordinator', saved.text, 3, 1, expect.any(String));

    const moved: LibraryThread = { ...comment, revision: 2, to: 'coordinator', send_ids: [send.send_id] };
    rerender(reader(tray({ ...api, rows: [moved] })));
    expect(picker()).toHaveTextContent('Coordinator');
    await user.click(picker());
    await user.click(await screen.findByRole('option', { name: 'Build, the writer' }));
    fireEvent.change(reply(), { target: { value: 'And for Build?' } });
    await user.click(button('Reply'));
    expect(api.reply).toHaveBeenLastCalledWith(moved, 'writer', 'And for Build?', 3, 1, expect.any(String));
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
    await waitFor(() => expect(api.reply).toHaveBeenCalledWith(row, 'coordinator', saved.text, 3, 1, expect.any(String)));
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

  it('does not loop after a failed orphan write and offers a manual retry', async () => {
    const api = actions();
    vi.mocked(api.change).mockResolvedValueOnce(false);
    const { rerender } = render(reader(tray(api), 'Different', 4));
    expect(await screen.findByRole('alert')).toBeVisible();
    rerender(reader(tray({ ...api, rows: [{ ...comment }] }), 'Different', 4));
    expect(api.change).toHaveBeenCalledTimes(1);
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
    rerender(reader({ ...store, canPlaceThreads: false }, 'Different', 4));
    rerender(reader({ ...store, connected: false }, 'Different', 4));
    rerender(reader({ ...store, pageId: 'elsewhere' }, 'Different', 5));
    expect(api.change).not.toHaveBeenCalled();
    expect(screen.queryByRole('article')).toBeNull();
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
});
