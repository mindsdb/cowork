import { act, cleanup, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { EditorView } from '@codemirror/view';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { passageWriterPath, type TrayAnchor, type TrayNote } from '../../../../shared/factory-contract';
import { authFetch } from '../../api';
/* The session loads the editor as its own chunk. Loading it here first keeps
   that load out of each test's wait for the editor. */
import '../../components/markdown/MarkdownEditor';
import '../../components/markdown/livePreviewEditor';
import { shiftShortcutAria } from '../../lib/shortcutLabel';
import { clearPageDraft, flushPageDrafts } from './pageDraft';
import { PageEditSession, storeOpenPageEdit } from './PageEditor';
import type { PageDetail, PageSave, PageVersionDetail } from './pages';
import type { LibraryThread, ReaderThreads } from './threadModel';
import type { NewSession } from '../subSessions/newSession';
import { readRenderedSource } from './renderedSource';
import { usePageTray, type ReaderTray } from './trayReader';
import type { TraySurface } from './traySurface';

vi.mock('../../api', async importOriginal => ({
  ...await importOriginal<typeof import('../../api')>(), authFetch: vi.fn(), BASE: 'http://localhost/api/v1',
}));

const MAC = /Mac/.test(navigator.platform);
const BODY = '# Clock\n\nThe fixture **resets** the clock after each test.\n\nThe second paragraph stays.\n';
/* Each test edits a page of its own, since the window remembers the
   versions it saved of each page. */
let pageCount = 0;
let pageId = '';

/* The ranges the Custom Highlight API draws, by highlight name. */
class FakeHighlight extends Set<Range> {
  priority = 0;
  constructor(...ranges: Range[]) { super(ranges); }
}
const painted = new Map<string, FakeHighlight>();
const drawnWords = () => [...painted.values()].flatMap(ranges => [...ranges].map(range => range.toString()));

const focused = { is: true };
beforeEach(() => {
  pageId = `edited-${++pageCount}`;
  focused.is = true;
  vi.stubGlobal('Highlight', FakeHighlight);
  vi.stubGlobal('CSS', { ...globalThis.CSS, supports: () => true, highlights: painted });
  /* happy-dom fires selectionchange inside CodeMirror's own update while the
     editor holds the real focus, which CodeMirror refuses. So the editor only
     says it has focus here. */
  vi.spyOn(EditorView.prototype, 'hasFocus', 'get').mockImplementation(() => focused.is);
  vi.spyOn(EditorView.prototype, 'focus').mockImplementation(() => { focused.is = true; });
});
afterEach(() => {
  /* The tray takes its marks off as it goes, through the stubs below. */
  cleanup();
  clearPageDraft(pageId);
  flushPageDrafts();
  painted.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.mocked(authFetch).mockReset();
});

function detail(version: number, body: string): PageDetail {
  return {
    page_id: pageId, project_id: 'auth', project_name: 'Auth', kind: 'findings', title: 'Clock test',
    path: `findings/${pageId}.md`, work_item_id: null, work_item_title: null, writer_session_id: 'build-1', writer_flow_agent: 'build',
    read_at: null, asked: null, head_version: version, updated_at: '2026-12-06T20:00:00Z', trashed_at: null, file_missing: false,
    version, body_markdown: body, file_state: 'ok',
  };
}

/* Answers each save with the next version, or with the status `failing` holds. */
function sidecar(from: number) {
  const state = { saves: [] as PageSave[], failing: null as number | null };
  vi.mocked(authFetch).mockImplementation(async (_url, options = {}) => {
    if (options.method !== 'POST') return Response.json({ detail: 'not_found' }, { status: 404 });
    state.saves.push(JSON.parse(String(options.body)));
    if (state.failing !== null) return Response.json({}, { status: state.failing });
    return Response.json({ page_id: pageId, version: from + state.saves.length, concurrent_with: null }, { status: 201 });
  });
  return state;
}

/* Answers as the Library does for a page whose version 4 holds `body`, over the
   version 3 the edit opened. Its versions can be read once `answerReads` ran. */
function sidecarWithVersion4(body: string) {
  let answerReads = () => {};
  const reading = new Promise<void>(resolve => { answerReads = resolve; });
  const { saves } = sidecar(4);
  const answerSave = vi.mocked(authFetch).getMockImplementation()!;
  const versions = [body, BODY].map((text, index): PageVersionDetail => ({
    page_id: pageId, version: 4 - index, base_version: 3 - index, body_markdown: text, sha256: 'sha-' + index, actor: { kind: 'session', id: 'build-1' },
    summary: null, restored_from: null, created_at: '2026-12-06T20:00:00Z',
  }));
  vi.mocked(authFetch).mockImplementation(async (url, options = {}) => {
    const path = new URL(String(url)).pathname;
    if (options.method === 'POST' || !path.includes('/versions')) return answerSave(url, options);
    await reading;
    if (path.endsWith('/versions')) return Response.json({ versions });
    return Response.json(versions.find(({ version }) => path.endsWith('/versions/' + version)));
  });
  return { saves, answerReads };
}

/* Answers who wrote a passage with its version's name, and keeps each anchor it was asked about. */
function writerOfEachVersion() {
  const asked: TrayAnchor[] = [];
  const answer = vi.mocked(authFetch).getMockImplementation()!;
  vi.mocked(authFetch).mockImplementation(async (url, options = {}) => {
    if (new URL(String(url)).pathname !== passageWriterPath(pageId)) return answer(url, options);
    const anchor: TrayAnchor = JSON.parse(String(options.body));
    asked.push(anchor);
    return Response.json({ session_id: 'writer-of-' + anchor.version });
  });
  const open = vi.fn<(writer: string | null, text: string | undefined) => void>();
  const newSession = { from: (writer: string | null): NewSession => ({ offReason: undefined, open: (_anchor, passage) => open(writer, passage?.text) }) };
  return { asked, open, newSession };
}

function threadsOf(rows: LibraryThread[] = []): ReaderThreads {
  return {
    rows, writerName: 'Build', coordinatorName: 'Coordinator', coordinatorOff: false, coordinatorReplacing: false, startingCoordinator: false,
    create: vi.fn(async () => 'accepted' as const), change: vi.fn(async () => true), move: vi.fn(async () => true),
    reply: vi.fn(async () => 'accepted' as const), transfer: vi.fn(async () => true), reopenWriter: vi.fn(async () => true),
  };
}

function trayOf(overrides: Partial<ReaderTray> = {}): ReaderTray {
  return {
    pageId, connected: true, notes: [], sends: [], threads: threadsOf(), onHighlight: vi.fn(async () => true), onNote: vi.fn(async () => true),
    onSend: vi.fn(), onToggle: vi.fn(), onPlaced: vi.fn(), ...overrides,
  };
}

interface Shown { tray?: ReaderTray; version?: number; body?: string; head?: number; latest?: PageDetail | null; attachment?: string }

async function edit({ tray = trayOf(), version = 3, body = BODY, head = version, latest = null, attachment }: Shown = {}) {
  const opened: PageDetail = { ...detail(version, body), ...attachment && { kind: 'source', attachment: { name: attachment } } };
  const session = (given: { tray: ReaderTray; head: number; latest: PageDetail | null }) =>
    <PageEditSession page={opened} headVersion={given.head} agent="Build" writerSessionId="build-1" connected
      tray={given.tray} latest={given.latest} onFinished={() => {}}>{shown => shown.body}</PageEditSession>;
  const { rerender } = render(session({ tray, head, latest }));
  const content = await screen.findByRole('textbox', { name: 'Markdown' }, { timeout: 3000 });
  const view = EditorView.findFromDOM(content)!;
  return {
    view, tray,
    show: (given: Partial<{ tray: ReaderTray; head: number; latest: PageDetail | null }>) => rerender(session({ tray, head, latest, ...given })),
  };
}

function select(view: EditorView, words: string) {
  const from = view.state.doc.toString().indexOf(words);
  expect(from).toBeGreaterThanOrEqual(0);
  act(() => { view.dispatch({ selection: { anchor: from, head: from + words.length } }); });
}

function change(view: EditorView, words: string, insert: string) {
  const from = view.state.doc.toString().indexOf(words);
  expect(from).toBeGreaterThanOrEqual(0);
  act(() => { view.dispatch({ changes: { from, to: from + words.length, insert }, userEvent: 'input.type' }); });
}

function chord(view: EditorView, key: string): KeyboardEvent {
  const event = new KeyboardEvent('keydown', {
    key, code: 'Key' + key, keyCode: key.charCodeAt(0), shiftKey: true, metaKey: MAC, ctrlKey: !MAC, bubbles: true, cancelable: true,
  });
  act(() => { view.contentDOM.dispatchEvent(event); });
  return event;
}

const toolbar = () => screen.findByRole('toolbar', { name: 'Selection' });

it('shows one toolbar at a selection, with the formats before Highlight, Note, Comment and To-do, and no bar over the text', async () => {
  sidecar(3);
  const { view } = await edit();
  expect(screen.queryByRole('toolbar')).toBeNull();
  select(view, 'second paragraph');
  const names = within(await toolbar()).getAllByRole('button').map(button => button.getAttribute('aria-label') ?? button.textContent);
  expect(names.map(name => name?.replace(/(⌘⇧|Ctrl\+Shift\+).$/, ''))).toEqual(
    ['Text style: Text', 'Bold', 'Italic', 'Code', 'Link', 'Bulleted list', 'Highlight', 'Note', 'Comment', 'More actions']);
  expect(screen.getAllByRole('toolbar')).toHaveLength(1);
  act(() => { view.dispatch({ selection: { anchor: 0 } }); });
  await waitFor(() => expect(screen.queryByRole('toolbar')).toBeNull());
});

it('formats the selected words from the toolbar, shows the format pressed, and keeps the words selected', async () => {
  const user = userEvent.setup();
  sidecar(3);
  const { view } = await edit();
  select(view, 'second');
  await user.click(within(await toolbar()).getByRole('button', { name: 'Bold' }));
  expect(view.state.doc.toString()).toContain('The **second** paragraph');
  expect(view.state.sliceDoc(view.state.selection.main.from, view.state.selection.main.to)).toBe('second');
  await waitFor(() => expect(screen.getByRole('button', { name: 'Bold' })).toHaveAttribute('aria-pressed', 'true'));
});

it('highlights saved words on the stored version, though the draft has unsaved lines above them, and saves nothing', async () => {
  const user = userEvent.setup();
  const state = sidecar(3);
  const { view, tray } = await edit();
  change(view, '# Clock\n', '# Clock\n\nA new line.\n\nAnother one.\n');
  select(view, 'second paragraph');
  await user.click(within(await toolbar()).getByRole('button', { name: /^Highlight/ }));
  await waitFor(() => expect(tray.onHighlight).toHaveBeenCalledTimes(1));
  expect(tray.onHighlight).toHaveBeenCalledWith(expect.objectContaining({ page_id: pageId, version: 3, block_line: 5, quote: 'second paragraph' }));
  expect(state.saves).toEqual([]);
  await waitFor(() => expect(view.state.selection.main.empty).toBe(true));
});

it('saves the page first for a highlight on words only the draft holds, and quotes the version that save made', async () => {
  const state = sidecar(3);
  const { view, tray } = await edit();
  change(view, 'stays.', 'stays with new words.');
  select(view, 'new words');
  expect(chord(view, 'H').defaultPrevented).toBe(true);
  await waitFor(() => expect(tray.onHighlight).toHaveBeenCalledTimes(1));
  expect(state.saves).toHaveLength(1);
  expect(tray.onHighlight).toHaveBeenCalledWith(expect.objectContaining({ version: 4, block_line: 5, quote: 'new words' }));
});

it('opens the note box at once on unsaved words, saves only on Add note, and follows the words meanwhile', async () => {
  const user = userEvent.setup();
  const state = sidecar(3);
  const { view, tray } = await edit();
  change(view, 'stays.', 'stays with new words.');
  select(view, 'new words');
  chord(view, 'N');
  const box = screen.getByRole('dialog', { name: 'Note on the selection' });
  expect(within(box).getByText('new words')).toBeInTheDocument();
  expect(within(box).getByRole('textbox', { name: 'Note' })).toHaveFocus();
  expect(state.saves).toEqual([]);
  await user.keyboard('Which ones?');
  change(view, '# Clock\n', '# Clock\n\nA line above.\n');
  await user.click(within(box).getByRole('button', { name: 'Add note' }));
  await waitFor(() => expect(tray.onNote).toHaveBeenCalledTimes(1));
  expect(state.saves).toHaveLength(1);
  expect(tray.onNote).toHaveBeenCalledWith(expect.objectContaining({ version: 4, block_line: 7, quote: 'new words' }), 'Which ones?');
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
});

it('saves a comment on unsaved words as a thread on the version the save made', async () => {
  const user = userEvent.setup();
  const state = sidecar(3);
  const threads = threadsOf();
  const { view } = await edit({ tray: trayOf({ threads }) });
  change(view, 'stays.', 'stays with new words.');
  select(view, 'new words');
  await user.click(within(await toolbar()).getByRole('button', { name: 'Comment' }));
  await user.keyboard('Whose words?');
  await user.click(screen.getByRole('button', { name: 'Add comment' }));
  await waitFor(() => expect(threads.create).toHaveBeenCalledTimes(1));
  expect(threads.create).toHaveBeenCalledWith(expect.objectContaining({ version: 4, block_line: 5, quote: 'new words' }), 'Whose words?', expect.any(String));
  expect(state.saves).toHaveLength(1);
});

it('saves nothing when Esc closes the note box', async () => {
  const user = userEvent.setup();
  const state = sidecar(3);
  const { view, tray } = await edit();
  change(view, 'stays.', 'stays with new words.');
  select(view, 'new words');
  chord(view, 'N');
  await user.keyboard('Never mind{Escape}');
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(state.saves).toEqual([]);
  expect(tray.onNote).not.toHaveBeenCalled();
});

it('makes and saves nothing on unsaved words while a newer version can’t join the draft, and says so', async () => {
  const user = userEvent.setup();
  const state = sidecar(4);
  const { view, tray, show } = await edit();
  change(view, 'stays.', 'stays with new words.');
  show({ head: 4, latest: detail(4, BODY + '\nBuild added this.\n') });
  select(view, 'new words');
  await user.click(within(await toolbar()).getByRole('button', { name: /^Highlight/ }));
  expect(await screen.findByText('A newer version of this page isn’t merged into your draft yet, so nothing was added. Check the draft, then try again.')).toBeInTheDocument();
  chord(view, 'N');
  await user.keyboard('Which ones?');
  await user.click(screen.getByRole('button', { name: 'Add note' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('A newer version of this page isn’t merged into your draft yet, so nothing was added.');
  expect(screen.getByRole('textbox', { name: 'Note' })).toHaveValue('Which ones?');
  expect(state.saves).toEqual([]);
  expect(tray.onHighlight).not.toHaveBeenCalled();
  expect(tray.onNote).not.toHaveBeenCalled();
});

it('makes and saves nothing on unsaved words while the draft clashes with a newer version, says so, and does once one text is chosen', async () => {
  const user = userEvent.setup();
  const theirs = BODY.replace('paragraph stays.', 'paragraph moves.');
  const { saves, answerReads } = sidecarWithVersion4(theirs);
  const { view, tray, show } = await edit();
  change(view, 'stays.', 'stays with new words.');
  answerReads();
  show({ head: 4 });
  await screen.findByRole('button', { name: 'Keep yours' });
  select(view, 'new words');
  await user.click(within(await toolbar()).getByRole('button', { name: /^Highlight/ }));
  const words = 'A newer version of this page clashes with your draft, so nothing was added. Choose which text stays, then try again.';
  expect(await within(await toolbar()).findByRole('alert')).toHaveTextContent(words);
  chord(view, 'N');
  await user.keyboard('Which ones?');
  await user.click(screen.getByRole('button', { name: 'Add note' }));
  expect(await within(screen.getByRole('dialog', { name: 'Note on the selection' })).findByRole('alert')).toHaveTextContent(words);
  expect(saves).toEqual([]);
  expect(tray.onHighlight).not.toHaveBeenCalled();
  expect(tray.onNote).not.toHaveBeenCalled();
  await user.click(screen.getByRole('button', { name: 'Keep yours' }));
  await user.click(screen.getByRole('button', { name: 'Add note' }));
  await waitFor(() => expect(tray.onNote).toHaveBeenCalledTimes(1));
  expect(tray.onNote).toHaveBeenCalledWith(expect.objectContaining({ version: 5, block_line: 5, quote: 'new words' }), 'Which ones?');
  expect(saves.map(({ base_version, body_markdown }) => [base_version, body_markdown]))
    .toEqual([[4, BODY.replace('stays.', 'stays with new words.')]]);
});

it('starts a session on an agent’s words in a clash from the agent that wrote them, and on the user’s own from none', async () => {
  const user = userEvent.setup();
  const { saves, answerReads } = sidecarWithVersion4(BODY.replace('The second paragraph stays.', 'Build rewrote it all.'));
  const { asked, open, newSession } = writerOfEachVersion();
  const { view, show } = await edit({ tray: trayOf({ newSession }) });
  change(view, 'stays.', 'stays with new words.');
  answerReads();
  show({ head: 4 });
  await screen.findByRole('button', { name: 'Keep yours' });
  for (const [words, writer] of [['second paragraph', 'writer-of-3'], ['new words', null], ['clock after', 'writer-of-4']] as const) {
    select(view, words);
    await user.click(within(await toolbar()).getByRole('button', { name: 'More actions' }));
    const item = screen.getByRole('menuitem', { name: 'New session' });
    await waitFor(() => expect(item).not.toHaveAttribute('aria-disabled', 'true'));
    await user.click(item);
    expect(open).toHaveBeenLastCalledWith(writer, words);
  }
  expect(asked.map(({ version, block_line, quote }) => [version, block_line, quote])).toEqual([[3, 5, 'second paragraph'], [4, 3, 'clock after']]);
  expect(saves).toEqual([]);
});

it('reads who wrote the selected words again when a version joins under the open menu', async () => {
  const user = userEvent.setup();
  const { answerReads } = sidecarWithVersion4(BODY.replace('paragraph stays.', 'paragraph moves to Friday.'));
  const { asked, open, newSession } = writerOfEachVersion();
  const { view, show } = await edit({ tray: trayOf({ newSession }) });
  select(view, 'The second paragraph stays.');
  await user.click(within(await toolbar()).getByRole('button', { name: 'More actions' }));
  await waitFor(() => expect(asked.map(({ version }) => version)).toEqual([3]));
  answerReads();
  show({ head: 4 });
  await waitFor(() => expect(view.state.doc.toString()).toContain('moves to Friday.'));
  await waitFor(() => expect(asked.map(({ version }) => version)).toEqual([3, 4]));
  const item = screen.getByRole('menuitem', { name: 'New session' });
  await waitFor(() => expect(item).not.toHaveAttribute('aria-disabled', 'true'));
  await user.click(item);
  expect(open).toHaveBeenCalledExactlyOnceWith('writer-of-4', asked[1].quote);
});

it('reads no writer again for a version that joins once the toolbar has gone', async () => {
  const user = userEvent.setup();
  const { answerReads } = sidecarWithVersion4(BODY.replace('paragraph stays.', 'paragraph moves to Friday.'));
  const { asked, newSession } = writerOfEachVersion();
  const { view, show } = await edit({ tray: trayOf({ newSession }) });
  select(view, 'The second paragraph stays.');
  await user.click(within(await toolbar()).getByRole('button', { name: 'More actions' }));
  await waitFor(() => expect(asked).toHaveLength(1));
  await user.keyboard('{Escape}');
  act(() => { view.dispatch({ selection: { anchor: 0 } }); });
  await waitFor(() => expect(screen.queryByRole('toolbar', { name: 'Selection' })).toBeNull());
  answerReads();
  show({ head: 4 });
  await waitFor(() => expect(view.state.doc.toString()).toContain('moves to Friday.'));
  select(view, 'moves to Friday.');
  await toolbar();
  expect(asked).toHaveLength(1);
});

it('waits for a newer version on its way into the draft before a highlight on unsaved words, and saves both', async () => {
  const user = userEvent.setup();
  const { saves, answerReads } = sidecarWithVersion4('Build added this.\n\n' + BODY);
  const { view, tray, show } = await edit();
  change(view, 'stays.', 'stays with new words.');
  show({ head: 4 });
  select(view, 'new words');
  await user.click(within(await toolbar()).getByRole('button', { name: /^Highlight/ }));
  expect(saves).toEqual([]);
  expect(tray.onHighlight).not.toHaveBeenCalled();
  await act(async () => { answerReads(); });
  await waitFor(() => expect(tray.onHighlight).toHaveBeenCalledTimes(1));
  expect(tray.onHighlight).toHaveBeenCalledWith(expect.objectContaining({ version: 5, block_line: 7, quote: 'new words' }));
  expect(saves.map(({ base_version, body_markdown }) => [base_version, body_markdown]))
    .toEqual([[4, 'Build added this.\n\n' + BODY.replace('stays.', 'stays with new words.')]]);
});

function threadOn(words: string, line: number, state: LibraryThread['state'] = 'open'): LibraryThread {
  return {
    thread_id: 'th', page_id: pageId, revision: 1, state, to: 'writer', send_ids: [], resolve_wait: null,
    entries: [{ author: 'user', text: 'Whose words?', created_at: '2026-12-06T20:00:00Z', send_id: null }],
    anchor: { page_id: pageId, version: 3, block_line: line, quote: words, prefix: '', suffix: '', end_quote: null },
  };
}

it('puts threads beside the text, or one under another after it when the tray stacks them', async () => {
  const threads = threadsOf([threadOn('second paragraph', 5)]);
  const { view, show } = await edit({ tray: trayOf({ threads }) });
  /* The thread redraws as it finds its words, so each check reads it anew. */
  const margin = () => screen.getByText('Whose words?').closest<HTMLElement>('.library-thread-margin');
  await waitFor(() => expect(view.scrollDOM).toContainElement(margin()));
  show({ tray: trayOf({ threads, stacksThreads: true }) });
  await waitFor(() => {
    expect(margin()).not.toBeNull();
    expect(view.dom).not.toContainElement(margin());
  });
  expect(view.dom.compareDocumentPosition(margin()!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

it('says why when Attach here meets unsaved words while a newer version can’t join the draft, for a comment', async () => {
  const user = userEvent.setup();
  const state = sidecar(4);
  const threads = threadsOf();
  const { view, show } = await edit({ tray: trayOf({ threads }) });
  select(view, 'second paragraph');
  await user.click(within(await toolbar()).getByRole('button', { name: 'Comment' }));
  await user.keyboard('Whose words?');
  change(view, 'clock after', 'clock with new words after');
  show({ head: 4, latest: detail(4, BODY.replace('second paragraph', 'last part')) });
  select(view, 'new words');
  await user.click(await screen.findByRole('button', { name: 'Attach here' }));
  expect(await within(await toolbar()).findByRole('alert')).toHaveTextContent('A newer version of this page isn’t merged into your draft yet, so nothing was added. Check the draft, then try again.');
  expect(screen.getByRole('textbox', { name: 'Comment' })).toHaveValue('Whose words?');
  expect(threads.create).not.toHaveBeenCalled();
  expect(state.saves).toEqual([]);
});

it('gives the same reason once when it moves a thread to new words', async () => {
  const user = userEvent.setup();
  sidecar(4);
  const threads = threadsOf([threadOn('words that left', 3, 'orphaned')]);
  const { view, show } = await edit({ tray: trayOf({ threads }) });
  await user.click(await screen.findByRole('button', { name: 'Select new text' }));
  change(view, 'clock after', 'clock with new words after');
  show({ head: 4, latest: detail(4, BODY + '\nBuild added this.\n') });
  select(view, 'new words');
  await user.click(await screen.findByRole('button', { name: 'Attach here' }));
  await waitFor(async () => expect(within(await toolbar()).getAllByRole('alert').map(alert => alert.textContent))
    .toEqual(['A newer version of this page isn’t merged into your draft yet, so nothing was added. Check the draft, then try again.']));
  expect(threads.change).not.toHaveBeenCalled();
});

it('keeps a comment on the page’s own file card on its words, whatever words the link has', async () => {
  sidecar(4);
  const threads = threadsOf([threadOn('runs.csv', 3)]);
  await edit({ tray: trayOf({ threads }), version: 4, attachment: 'runs.csv', body: '# Runs\n\nSee [the raw sheet](project-file:runs.csv) first.\n' });
  await waitFor(() => expect(drawnWords().length).toBeGreaterThan(0));
  expect(threads.change).not.toHaveBeenCalled();
  expect((await storeOpenPageEdit(pageId))?.attachmentName).toBe('runs.csv');
});

it('quotes the newer version, on its own line, for words both it and the draft hold', async () => {
  const state = sidecar(4);
  const { view, tray, show } = await edit();
  change(view, '# Clock\n', '# The clock\n');
  show({ head: 4, latest: detail(4, 'Build added this.\n\n' + BODY) });
  select(view, 'second paragraph');
  chord(view, 'H');
  await waitFor(() => expect(tray.onHighlight).toHaveBeenCalledTimes(1));
  expect(tray.onHighlight).toHaveBeenCalledWith(expect.objectContaining({ version: 4, block_line: 7, quote: 'second paragraph' }));
  expect(state.saves).toEqual([]);
});

it('says the page did not save, and makes no highlight, when the save fails', async () => {
  const state = sidecar(3);
  state.failing = 500;
  const { view, tray } = await edit();
  change(view, 'stays.', 'stays with new words.');
  select(view, 'new words');
  await toolbar();
  chord(view, 'H');
  expect(await screen.findByText('The page didn’t save, so nothing was added. Try again.')).toBeInTheDocument();
  expect(tray.onHighlight).not.toHaveBeenCalled();
});

it('draws a note’s mark on its words as the user types above and inside the page', async () => {
  sidecar(3);
  const saved: TrayNote = {
    note_id: 'n1', page_id: pageId, project_id: 'auth', note: 'Which clock?', created_at: '2026-12-06T20:00:00Z',
    anchor: { page_id: pageId, version: 3, block_line: 5, quote: 'second paragraph', end_quote: null, prefix: 'The ', suffix: ' stays.' },
  };
  const { view, tray } = await edit({ tray: trayOf({ notes: [saved] }) });
  await waitFor(() => expect(drawnWords()).toContain('second paragraph'));
  change(view, '# Clock\n', '# Clock\n\nA line above.\n');
  await waitFor(() => expect(drawnWords()).toContain('second paragraph'));
  /* The note stays placed on the stored version, whatever the draft says. */
  expect(vi.mocked(tray.onPlaced).mock.lastCall![0].byNote.get('n1')).toMatchObject({ outcome: 'found', line: 5 });
  change(view, 'second paragraph', 'last one');
  await waitFor(() => expect(drawnWords()).toEqual([]));
  expect(vi.mocked(tray.onPlaced).mock.lastCall![0].byNote.get('n1')).toMatchObject({ outcome: 'found', line: 5 });
});

it('leaves the text and the undo history as they are when a note is made', async () => {
  const { view, tray } = (sidecar(3), await edit());
  const before = view.state.doc;
  select(view, 'second paragraph');
  chord(view, 'H');
  await waitFor(() => expect(tray.onHighlight).toHaveBeenCalled());
  expect(view.state.doc.eq(before)).toBe(true);
  expect(view.contentDOM.querySelector('.library-tray-toolbar, .library-tray-note, mark')).toBeNull();
});

it('keeps the chords from the browser and does nothing with nothing selected', async () => {
  sidecar(3);
  const { view, tray } = await edit();
  expect(chord(view, 'N').defaultPrevented).toBe(true);
  expect(chord(view, 'H').defaultPrevented).toBe(true);
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(tray.onHighlight).not.toHaveBeenCalled();
});

it('names each chord on its button', async () => {
  sidecar(3);
  const { view } = await edit();
  select(view, 'second paragraph');
  const shown = within(await toolbar());
  expect(shown.getByRole('button', { name: /^Highlight/ })).toHaveAttribute('aria-keyshortcuts', shiftShortcutAria('H'));
  expect(shown.getByRole('button', { name: /^Note/ })).toHaveAttribute('aria-keyshortcuts', shiftShortcutAria('N'));
});

it('stores the open edit before a send, and answers the stored text', async () => {
  const state = sidecar(3);
  const { view } = await edit();
  expect(await storeOpenPageEdit(pageId)).toEqual({ save: 'saved', stored: { version: 3, body: BODY } });
  expect(state.saves).toEqual([]);
  change(view, 'stays.', 'goes.');
  let stored: Awaited<ReturnType<typeof storeOpenPageEdit>> = null;
  await act(async () => { stored = await storeOpenPageEdit(pageId); });
  expect(stored).toEqual({ save: 'saved', stored: { version: 4, body: BODY.replace('stays.', 'goes.') } });
  expect(await storeOpenPageEdit('no-such-page')).toBeNull();
});

it('stores nothing over a newer version that can’t join the draft', async () => {
  const state = sidecar(4);
  const { view, show } = await edit();
  change(view, 'stays.', 'goes.');
  show({ head: 4, latest: detail(4, BODY + '\nMore.\n') });
  await act(async () => { expect((await storeOpenPageEdit(pageId))?.save).toBe('newer'); });
  expect(state.saves).toEqual([]);
});

it('stores a draft that the newer version holds already, as when its save landed and the answer was lost', async () => {
  const state = sidecar(4);
  const { view, show } = await edit();
  change(view, 'stays.', 'goes.');
  const landed = detail(4, BODY.replace('stays.', 'goes.'));
  vi.mocked(authFetch).mockImplementation(async () => Response.json(landed));
  show({ head: 4, latest: landed });
  await act(async () => {
    expect(await storeOpenPageEdit(pageId)).toEqual({ save: 'saved', stored: { version: 4, body: landed.body_markdown } });
  });
  expect(state.saves).toEqual([]);
});

it('places no note on a text of another version than the one it renders', () => {
  const tray = trayOf();
  const surface: TraySurface = {
    scroller: () => null, text: () => ({ version: 5, rendered: readRenderedSource(BODY).rendered }), place: () => ({ range: null, top: null }),
    selection: () => null, toolbarBox: () => null, clearSelection: () => {}, focus: () => {}, watch: () => () => {}, watchSelection: () => () => {},
  };
  const { rerender } = renderHook(({ version }) => usePageTray({ tray, pageId, version, text: BODY, ready: true, surface }), { initialProps: { version: 4 } });
  expect(tray.onPlaced).not.toHaveBeenCalled();
  rerender({ version: 5 });
  expect(tray.onPlaced).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ version: 5 }));
});
