import { Fragment } from 'react';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { EditorView } from '@codemirror/view';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import '../../components/markdown/livePreviewEditor';
import { finishPageEdit, PageEditSession, type PageEditSessionProps } from './PageEditor';
import { clearPageDraft, movePageDraft, readPageDraft } from './pageDraft';
import { listVersions, readVersion, savePageVersion, type PageDetail, type PageVersionDetail } from './pages';
import { settledPageSaves } from './usePageSave';

vi.mock('./pages', async importOriginal => ({
  ...await importOriginal<typeof import('./pages')>(),
  listVersions: vi.fn(), readVersion: vi.fn(), savePageVersion: vi.fn(),
}));

const page: PageDetail = {
  page_id: 'autosave', project_id: 'auth', project_name: 'Auth', kind: 'findings', title: 'Login',
  path: 'findings/login.md', work_item_id: null, work_item_title: null, writer_session_id: 'build',
  writer_flow_agent: 'build', read_at: null, asked: null, head_version: 1, updated_at: '2026-12-06T20:00:00Z',
  trashed_at: null, file_missing: false, file_state: 'ok', version: 1, body_markdown: '# Login\n\nFix it?',
};

function version(number: number, base: number | null, body: string): PageVersionDetail {
  return {
    page_id: page.page_id, version: number, base_version: base, body_markdown: body, sha256: 'sha-' + number,
    actor: number === 1 ? { kind: 'session', id: 'build' } : { kind: 'user', id: 'owner' },
    summary: null, restored_from: null, created_at: page.updated_at,
  };
}

beforeEach(() => {
  vi.mocked(listVersions).mockResolvedValue([version(1, null, page.body_markdown)]);
});

afterEach(async () => {
  vi.useRealTimers();
  cleanup();
  await settledPageSaves(page.page_id);
  clearPageDraft(page.page_id);
  vi.resetAllMocks();
});

function session(headVersion = 1, navigationTarget?: PageEditSessionProps['navigationTarget'], latest?: PageDetail) {
  return <PageEditSession page={page} headVersion={headVersion} agent="Build" writerSessionId="build" connected
    latest={latest} idleMs={1500} focusOnOpen={false} navigationTarget={navigationTarget} onFinished={() => {}}>
    {edit => <>
      <div data-testid="save">{edit.statusText}</div>
      {edit.notices.map(({ key, line }) => <Fragment key={key}>{line}</Fragment>)}
      {edit.body}
    </>}
  </PageEditSession>;
}

async function editor() {
  const box = await screen.findByRole('textbox', { name: 'Markdown' }, { timeout: 3000 });
  const view = EditorView.findFromDOM(box);
  if (!view) throw new Error('The editor did not open.');
  return view;
}

function append(view: EditorView, insert: string) {
  act(() => view.dispatch({ changes: { from: view.state.doc.length, insert }, userEvent: 'input.type' }));
}

const pause = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

it('joins an Inbox answer that the version list learns about before the page does, and saves the draft on it', async () => {
  const answered = version(2, 1, page.body_markdown + ' Yes.');
  vi.mocked(readVersion).mockResolvedValue(answered);
  vi.mocked(savePageVersion).mockResolvedValue({ page_id: page.page_id, version: 3, concurrent_with: null });
  render(session());
  const view = await editor();
  append(view, '\nMy note.');
  vi.mocked(listVersions).mockResolvedValue([answered, version(1, null, page.body_markdown)]);
  act(() => { window.dispatchEvent(new FocusEvent('focus')); });
  await waitFor(() => expect(view.state.sliceDoc()).toBe(page.body_markdown + ' Yes.\nMy note.'));
  expect(screen.queryByRole('button', { name: 'Merge' })).toBeNull();
  expect(screen.getByTestId('save')).toHaveTextContent('Saving…');
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  append(view, ' More.');
  await pause(1500);
  expect(savePageVersion).toHaveBeenCalledExactlyOnceWith(page.page_id, expect.objectContaining({
    base_version: 2, body_markdown: page.body_markdown + ' Yes.\nMy note. More.',
  }));
});

it('takes the Inbox answer written back above a racing save as the base for the next pause', async () => {
  const first = page.body_markdown + '\nMy note.';
  const answered = page.body_markdown + ' Yes.\nMy note.';
  const stored = [
    version(4, 3, answered), version(3, 1, first), version(2, 1, page.body_markdown + ' Yes.'), version(1, null, page.body_markdown),
  ];
  vi.mocked(savePageVersion)
    .mockResolvedValueOnce({ page_id: page.page_id, version: 3, concurrent_with: 2 })
    .mockResolvedValueOnce({ page_id: page.page_id, version: 5, concurrent_with: null });
  vi.mocked(readVersion).mockImplementation(async (_, number) => {
    const row = stored.find(entry => entry.version === number);
    if (!row) throw new Error('Unexpected version ' + number);
    return row;
  });
  const { rerender } = render(session());
  const view = await editor();
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  append(view, '\nMy note.');
  await pause(1500);
  vi.useRealTimers();
  expect(savePageVersion).toHaveBeenCalledTimes(1);
  vi.mocked(listVersions).mockResolvedValue(stored);
  rerender(session(4));
  await waitFor(() => expect(view.state.sliceDoc()).toBe(answered));
  expect(screen.queryByRole('button', { name: 'Merge' })).toBeNull();

  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  await pause(1500);
  expect(savePageVersion).toHaveBeenCalledTimes(1);
  append(view, ' More.');
  await pause(1500);
  expect(savePageVersion).toHaveBeenCalledTimes(2);
  expect(savePageVersion).toHaveBeenLastCalledWith(page.page_id, expect.objectContaining({
    base_version: 4, body_markdown: answered + ' More.',
  }));
});

it('takes the newest page directly if listing versions fails, retaining the caret', async () => {
  vi.mocked(listVersions).mockRejectedValue(new Error('Unavailable'));
  const { rerender } = render(session());
  const view = await editor();
  append(view, '!');
  act(() => view.dispatch({ changes: { from: view.state.doc.length - 1, to: view.state.doc.length }, userEvent: 'delete.backward' }));
  act(() => view.dispatch({ selection: { anchor: 11 } }));
  const latest = { ...page, version: 3, head_version: 3, body_markdown: '# Login\n\nBuild asks: Fix it?' };
  rerender(session(3, undefined, latest));
  await waitFor(() => expect(view.state.sliceDoc()).toBe(latest.body_markdown));
  expect(await editor()).toBe(view);
  /* The caret stays in "Fix", behind the words that went in before it. */
  expect(view.state.selection.main.head).toBe(latest.body_markdown.indexOf('Fix') + 2);
  expect(view.contentDOM).not.toHaveFocus();
  rerender(session(2, undefined, { ...page, version: 2, head_version: 2 }));
  expect(view.state.sliceDoc()).toBe(latest.body_markdown);
  expect(savePageVersion).not.toHaveBeenCalled();
});

it('takes a parentless version on a clean page, and opens a clash with the next one for a draft typed while it loads', async () => {
  const { rerender } = render(session());
  const view = await editor();
  const next = version(2, null, '# Login\n\nFrom Build.');
  vi.mocked(listVersions).mockResolvedValue([next]);
  vi.mocked(readVersion).mockResolvedValue(next);
  rerender(session(2));
  await waitFor(() => expect(view.state.sliceDoc()).toBe(next.body_markdown));
  const newer = version(3, null, '# Login\n\nFrom Build again.');
  vi.mocked(listVersions).mockResolvedValue([newer]);
  let answer!: (detail: PageVersionDetail) => void;
  vi.mocked(readVersion).mockReturnValue(new Promise(resolve => { answer = resolve; }));
  rerender(session(3));
  await waitFor(() => expect(readVersion).toHaveBeenCalledTimes(2));
  append(view, ' Mine.');
  await act(async () => answer(newer));
  /* No version is known to be under both, so any line may be the user's own. */
  expect(await screen.findByRole('button', { name: 'Keep yours' })).toBeInTheDocument();
  expect(view.state.sliceDoc()).toBe(next.body_markdown + ' Mine.');
  expect(savePageVersion).not.toHaveBeenCalled();
});

it('keeps a recovered draft local through reading, handing the page to another pane and closing', async () => {
  movePageDraft({ pageId: page.page_id, baseVersion: 1, bom: false, separator: '\n', text: 'Recovered.', savedAt: Date.now() });
  /* Faked before the page opens, so its own wait runs on this clock. */
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'], shouldAdvanceTime: true });
  const { unmount } = render(session());
  expect((await editor()).state.sliceDoc()).toBe('Recovered.');
  expect(screen.getByRole('button', { name: 'Discard' })).toBeVisible();
  await pause(120_000);
  act(() => finishPageEdit(page.page_id));
  await settledPageSaves(page.page_id);
  unmount();
  await pause(1);
  expect(savePageVersion).not.toHaveBeenCalled();
  expect(readPageDraft(page.page_id)?.text).toBe('Recovered.');
});

it('shows a missing section address and resolves a heading fallback on the next visit in the same editor', async () => {
  const { rerender } = render(session(1, { visit: {}, heading: 'absent' }));
  const view = await editor();
  expect(screen.getByRole('alert')).toHaveTextContent('library:autosave#absent');
  rerender(session(1, { visit: {}, heading: 'login', fallbackHeading: 'doc-login' }));
  expect(screen.queryByRole('alert')).toBeNull();
  expect(await editor()).toBe(view);
  expect(savePageVersion).not.toHaveBeenCalled();
});

it('joins the newest version after a list that fails, on Retry, and never an older one in its place', async () => {
  const { rerender } = render(session());
  const view = await editor();
  append(view, ' Mine.');
  const second = version(2, 1, 'First.\n\n' + page.body_markdown);
  const third = version(3, 2, 'First and newest.\n\n' + page.body_markdown);
  vi.mocked(readVersion).mockResolvedValue(second);
  vi.mocked(listVersions).mockRejectedValue(new Error('Unavailable'));
  rerender(session(3, undefined, { ...page, version: 3, head_version: 3, body_markdown: third.body_markdown }));
  const retry = await screen.findByRole('button', { name: 'Retry' });
  expect(screen.getByTestId('save')).toHaveTextContent('Not saved: a newer version is available');
  expect(view.state.sliceDoc()).toBe(page.body_markdown + ' Mine.');
  vi.mocked(listVersions).mockResolvedValue([third, second, version(1, null, page.body_markdown)]);
  act(() => retry.click());
  await waitFor(() => expect(view.state.sliceDoc()).toBe(third.body_markdown + ' Mine.'));
  expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
  expect(savePageVersion).not.toHaveBeenCalled();
});

it('reconfigures the preview and outline when a followed version adds or removes front matter', async () => {
  const { rerender } = render(session());
  const view = await editor();
  const text = '---\ntitle: X\n---\n\n' + page.body_markdown;
  rerender(session(2, undefined, { ...page, version: 2, head_version: 2, body_markdown: text }));
  await waitFor(() => expect(view.dom.querySelector('[data-lp-kind="properties"]')).toBeInTheDocument());
  expect(view.state.sliceDoc()).toBe(text);
  expect(view.dom.querySelector('.cm-lp-h2')).toBeNull();
  rerender(session(3, undefined, { ...page, version: 3, head_version: 3, body_markdown: page.body_markdown }));
  await waitFor(() => expect(view.state.sliceDoc()).toBe(page.body_markdown));
  expect(view.dom.querySelector('[data-lp-kind="properties"]')).toBeNull();
  expect(view.contentDOM).not.toHaveFocus();
  expect(savePageVersion).not.toHaveBeenCalled();
});

it('marks each short-page line target without placing the caret or taking focus', async () => {
  const { rerender } = render(session(1, { line: 3, visit: {} }));
  const view = await editor();
  const selection = view.state.selection;
  const marker = () => view.dom.querySelector('.library-reader-flash');
  expect(marker()).toHaveAttribute('data-line', '3');
  rerender(session(1, { line: 1, visit: {} }));
  expect(marker()).toHaveAttribute('data-line', '1');
  expect(view.state.selection.eq(selection)).toBe(true);
  expect(view.contentDOM).not.toHaveFocus();
  expect(savePageVersion).not.toHaveBeenCalled();
});
