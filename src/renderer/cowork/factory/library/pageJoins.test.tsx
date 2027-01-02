import { Fragment, StrictMode, useRef, useState, type ReactNode, type Ref } from 'react';
import { act, cleanup, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import { redo, undo } from '@codemirror/commands';
import { Text } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import '../../components/markdown/livePreviewEditor';
import MarkdownEditor, { type MarkdownEditorHandle } from '../../components/markdown/MarkdownEditor';
import type { LineSeparator } from '../../components/markdown/markdownEditorText';
import { clearPageDraft, forgetPageDrafts, movePageDraft, readPageDraft, type StoredClash } from './pageDraft';
import {
  PageEditSession, finishPageEdit, hasOpenClash, saveOpenPageEdit, storeOpenPageEdit, type PageEditHandle, type StoredEdit,
} from './PageEditor';
import {
  listVersions, readPage, readVersion, savePageVersion, type PageActor, type PageDetail, type PageVersionDetail,
} from './pages';
import { PageJoins, usePageJoins, type JoinsPage } from './pageJoins';
import { DRAFT_IDLE_MS, settledPageSaves, usePageSave, type DraftFile } from './usePageSave';

vi.mock('./pages', async importOriginal => ({
  ...await importOriginal<typeof import('./pages')>(),
  listVersions: vi.fn(), readPage: vi.fn(), readVersion: vi.fn(), savePageVersion: vi.fn(),
}));

/* The joins of an open edit, on the page as a pane mounts it, over a Library
   that keeps the versions in memory. */

const IDLE = 1500;
const BUILD: PageActor = { kind: 'session', id: 'build' };
const YOU: PageActor = { kind: 'user', id: 'owner' };
const OUTSIDE: PageActor = { kind: 'external', id: null };

const ONE = '# Login\n\nThe parser throws.\n\nRetry once.\n';
/* A change of Build's that the user's own paragraph doesn't touch. */
const TWO = ONE.replace('Retry once.', 'Retry twice.');
/* A change of Build's to the paragraph the tests' user rewrites, and one that isn't. */
const THEIRS = TWO.replace('throws.', 'throws on an empty header.');
const MINE = ONE.replace('throws.', 'throws twice.');
/* A change of Build's to that paragraph alone. */
const REWORDED = ONE.replace('throws.', 'throws on an empty header.');
/* The user's paragraph with Build's other change. */
const BOTH = TWO.replace('throws.', 'throws twice.');

const pageOf = (id: string, body = ONE): PageDetail => ({
  page_id: id, project_id: 'auth', project_name: 'Auth', kind: 'findings', title: 'Login',
  path: 'findings/login.md', work_item_id: null, work_item_title: null, writer_session_id: 'build',
  writer_flow_agent: 'build', read_at: null, asked: null, head_version: 1, updated_at: '2026-12-06T20:00:00Z',
  trashed_at: null, file_missing: false, file_state: 'ok', version: 1, body_markdown: body,
});

/* What the next save meets: an answer, or a connection that breaks before or
   after the Library stored it. */
type NextSave = 'answered' | 'lostBefore' | 'lostAfter';

let page: PageDetail;
let library: PageVersionDetail[];
let saves: { base: number; body: string }[];
let nextSave: NextSave;
/* What the next request waits for, by what it reads or writes. */
let waits: { save?: Promise<void>; version?: Promise<void> };
let failing: { list: boolean; versions: number[] };
let pages = 0;

const head = () => library[library.length - 1];

function store(body: string, actor: PageActor, base: number | null = head()?.version ?? null): number {
  const version = (head()?.version ?? 0) + 1;
  library.push({
    page_id: page.page_id, version, base_version: base, body_markdown: body, sha256: 'sha-' + version, actor,
    summary: null, restored_from: null, created_at: page.updated_at,
  });
  return version;
}

beforeEach(() => {
  pages += 1;
  page = pageOf('joined-' + pages);
  library = [];
  saves = [];
  nextSave = 'answered';
  waits = {};
  failing = { list: false, versions: [] };
  store(ONE, BUILD);
  const sent = new Map<string, number>();
  vi.mocked(listVersions).mockImplementation(async () => {
    if (failing.list) throw new TypeError('Failed to fetch');
    return library.map(({ body_markdown: _, ...version }) => version).reverse();
  });
  vi.mocked(readVersion).mockImplementation(async (_, number, signal) => {
    await Promise.race([waits.version, new Promise(resolve => { signal.addEventListener('abort', resolve); })]);
    signal.throwIfAborted();
    const row = library.find(({ version }) => version === number);
    if (!row || failing.versions.includes(number)) throw new TypeError('Failed to fetch');
    return row;
  });
  vi.mocked(readPage).mockImplementation(async () => ({
    ...page, version: head().version, head_version: head().version, body_markdown: head().body_markdown,
  }));
  vi.mocked(savePageVersion).mockImplementation(async (_, save) => {
    saves.push({ base: save.base_version, body: save.body_markdown });
    const fate = nextSave;
    nextSave = 'answered';
    if (fate === 'lostBefore') throw new TypeError('Failed to fetch');
    const before = head().version;
    const version = sent.get(save.save_id) ?? store(save.body_markdown, YOU, save.base_version);
    sent.set(save.save_id, version);
    await waits.save;
    if (fate === 'lostAfter') throw new TypeError('Failed to fetch');
    return { page_id: page.page_id, version, concurrent_with: before === save.base_version || before === version ? null : before };
  });
});

afterEach(async () => {
  vi.useRealTimers();
  cleanup();
  await new Promise(resolve => { setTimeout(resolve, 0); });
  await settledPageSaves(page.page_id);
  clearPageDraft(page.page_id);
  vi.clearAllMocks();
});

interface Shown {
  /* The page's newest version, as its list of pages names it. */
  known?: number;
  latest?: PageDetail;
  visible?: boolean;
  covered?: boolean;
  connected?: boolean;
  /* A User story's edit. */
  story?: boolean;
  handle?: Ref<PageEditHandle>;
}

function session({ known = head().version, latest, visible, covered, connected = true, story, handle }: Shown = {}) {
  return <PageEditSession page={page} headVersion={known} agent="Build" writerSessionId="build" connected={connected} latest={latest}
    visible={visible} covered={covered} savesRestoredDraft={story} handle={handle} idleMs={IDLE} focusOnOpen={false} onFinished={() => {}}>
    {edit => <>
      <div data-testid="title">{edit.statusText}</div>
      <div data-testid="notices">{edit.notices.map(({ key, line }) => <Fragment key={key}>{line}</Fragment>)}</div>
      <div data-testid="spoken">{edit.spoken.map(({ key, line }) => <Fragment key={key}>{line}</Fragment>)}</div>
      <output data-testid="base">{edit.baseVersion}</output>
      <ul aria-label="Outline">{edit.outline?.headings.map(({ line, label }) => <li key={line}>{line + ' ' + label}</li>)}</ul>
      {edit.body}
    </>}
  </PageEditSession>;
}

/* The joins with an editor alone, which opens on its own and tells the page
   nothing of it. */
function BareEdit() {
  const editor = useRef<MarkdownEditorHandle>(null);
  const saver = usePageSave({
    pageId: page.page_id, baseVersion: 1, baseBody: ONE, ...BARE_FILE, idleMs: IDLE,
    getText: () => editor.current?.document()?.toString() ?? ONE, getHeadVersion: () => 2,
  });
  const [joins] = useState(() => new PageJoins(page.page_id, saver, editor, BARE_FILE));
  const [extensions] = useState(() => [joins.extension]);
  usePageJoins(joins, BARE_PAGE);
  return <LoadedLater>
    <MarkdownEditor ref={editor} docKey="bare" initialText={ONE} separator={BARE_FILE.separator} ariaLabel="Markdown" extensions={extensions}
      onChange={() => {}} onSave={() => {}} />
  </LoadedLater>;
}

function LoadedLater({ children }: { children: ReactNode }) {
  const [isLoaded, setLoaded] = useState(false);
  return isLoaded ? children : <button onClick={() => setLoaded(true)}>Load</button>;
}

const BARE_FILE: DraftFile = { separator: '\n', bom: false };

const BARE_PAGE: JoinsPage = {
  getHead: () => 2, versions: [], read: null, isShown: true, idleMs: IDLE,
  isRestored: () => false, onJoined: () => {}, onChosen: () => {}, onFailed: () => {},
};

async function openEditor(): Promise<EditorView> {
  const view = EditorView.findFromDOM(await screen.findByRole('textbox', { name: 'Markdown' }, { timeout: 3000 }));
  if (!view) throw new Error('No editor view is mounted.');
  return view;
}

function openEditorNow(): EditorView {
  const view = EditorView.findFromDOM(screen.getByRole('textbox', { name: 'Markdown' }));
  if (!view) throw new Error('No editor view is mounted.');
  return view;
}

/* happy-dom fires selectionchange inside CodeMirror's own update while the
   editor holds the focus, which CodeMirror refuses, so the editor only
   records that it was asked to take it. */
function spyEditorFocus() {
  const focus = vi.spyOn(EditorView.prototype, 'focus').mockImplementation(() => {});
  onTestFinished(() => focus.mockRestore());
  return focus;
}

beforeEach(() => { spyEditorFocus(); });

const textOf = (view: EditorView) => view.state.sliceDoc();

/* Typed text as lines, whatever break the file joins them with. */
const linesOf = (text: string) => Text.of(text.split('\n'));

function replace(view: EditorView, find: string, insert: string) {
  const from = view.state.doc.toString().indexOf(find);
  expect(from).toBeGreaterThanOrEqual(0);
  act(() => view.dispatch({
    changes: { from, to: from + find.length, insert: linesOf(insert) }, selection: { anchor: from + insert.length }, userEvent: 'input.type',
  }));
}

function append(view: EditorView, insert: string) {
  act(() => view.dispatch({ changes: { from: view.state.doc.length, insert: linesOf(insert) }, userEvent: 'input.type' }));
}

function pressUndo(view: EditorView) {
  act(() => { undo(view); });
}

const press = (name: string) => act(async () => { screen.getByRole('button', { name }).click(); });
const readsOf = (read: typeof readVersion) => vi.mocked(read).mock.calls.map(([, number]) => number);
const title = () => screen.getByTestId('title').textContent;
const base = () => screen.getByTestId('base').textContent;
const notices = () => screen.getByTestId('notices').textContent;
const clashShows = () => screen.queryAllByRole('button', { name: 'Keep yours' }).length;
const draft = () => readPageDraft(page.page_id);

/* From here on a pause ends only as `pause` says. */
function fakeClock() {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
}

const pause = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

/* Every request that answers at once has answered, and what it started too. */
const settle = () => act(async () => {
  for (let turn = 0; turn < 40; turn += 1) await Promise.resolve();
});

function held(): { wait: Promise<void>; release: () => Promise<void> } {
  let resolve = () => {};
  const wait = new Promise<void>(done => { resolve = done; });
  return { wait, release: () => act(async () => { resolve(); }) };
}

function storeDraft(text: string, given: { baseVersion?: number; clash?: StoredClash; race?: number; separator?: LineSeparator } = {}) {
  movePageDraft({
    pageId: page.page_id, baseVersion: 1, bom: false, separator: '\n', text, savedAt: Date.now() - 60_000, ...given,
  });
}

/* The page with the user's paragraph typed, and Build's version clashing with it. */
async function openClash(given: Shown = {}) {
  const shown = render(session(given));
  const view = await openEditor();
  fakeClock();
  replace(view, 'throws.', 'throws twice.');
  store(THEIRS, BUILD);
  shown.rerender(session(given));
  await settle();
  expect(clashShows()).toBe(1);
  return { ...shown, view };
}

/* The page as last read: its newest version. */
const readAgain = () => { page = { ...page, version: head().version, head_version: head().version, body_markdown: head().body_markdown }; };

describe('a newer version that touches other lines', () => {
  it('joins the text the user types, and Cmd-Z then takes back the typing alone', async () => {
    const { rerender } = render(session());
    const view = await openEditor();
    fakeClock();
    replace(view, 'throws.', 'throws twice.');
    store(TWO, BUILD);
    rerender(session());
    await settle();
    expect(textOf(view)).toBe(BOTH);
    expect(base()).toBe('2');
    pressUndo(view);
    expect(textOf(view)).toBe(TWO);
    /* Nothing is left of the user's own, so nothing saves. */
    await pause(IDLE);
    expect(saves).toEqual([]);
    expect(title()).toBe('Saved');
    act(() => { redo(view); });
    await pause(IDLE);
    expect(saves).toEqual([{ base: 2, body: BOTH }]);
  });

  it('shows no line about it and no Merge button, and keeps the usual words in the title row', async () => {
    const { rerender } = render(session());
    const view = await openEditor();
    const read = held();
    fakeClock();
    replace(view, 'throws.', 'throws twice.');
    store(TWO, BUILD);
    waits.version = read.wait;
    rerender(session());
    await settle();
    expect(title()).toBe('Saving…');
    expect(notices()).toBe('');
    await read.release();
    await settle();
    expect(textOf(view)).toBe(BOTH);
    expect(title()).toBe('Saving…');
    expect(notices()).toBe('');
    expect(screen.queryByRole('button', { name: 'Merge' })).toBeNull();
    expect(screen.queryByText(/while you were/)).toBeNull();
    await pause(IDLE);
    expect(title()).toBe('Saved');
  });

  it('doesn’t restart the pause the user’s typing began', async () => {
    const { rerender } = render(session());
    const view = await openEditor();
    fakeClock();
    replace(view, 'throws.', 'throws twice.');
    await pause(1000);
    store(TWO, BUILD);
    rerender(session());
    await settle();
    await pause(499);
    expect(saves).toEqual([]);
    await pause(1);
    expect(saves).toEqual([{ base: 2, body: BOTH }]);
  });

  it('saves what the user types while an agent saves every second', async () => {
    const { rerender } = render(session());
    const view = await openEditor();
    fakeClock();
    for (let second = 1; second <= 6; second += 1) {
      replace(view, 'throws', 'throws and');
      store(head().body_markdown + `Step ${second}.\n`, BUILD);
      rerender(session());
      await pause(1000);
    }
    /* The user stops, and the agent goes on. */
    for (let second = 7; second <= 10; second += 1) {
      store(head().body_markdown + `Step ${second}.\n`, BUILD);
      rerender(session());
      await pause(1000);
    }
    expect(saves).toHaveLength(1);
    expect(saves[0].body).toContain('throws and and and and and and.');
    expect(head().body_markdown).toBe(textOf(view));
    expect(textOf(view)).toMatch(/Step 1\.\n(.*\n)*Step 10\.\n$/);
  });

  it('merges into the words typed while its text loads', async () => {
    const { rerender } = render(session());
    const view = await openEditor();
    const read = held();
    fakeClock();
    store(TWO, BUILD);
    waits.version = read.wait;
    rerender(session());
    await settle();
    replace(view, 'throws.', 'throws twice.');
    await read.release();
    await settle();
    expect(textOf(view)).toBe(BOTH);
    expect(clashShows()).toBe(0);
  });

  it('gives way to a newer one that arrives while it loads', async () => {
    const { rerender } = render(session());
    const view = await openEditor();
    const read = held();
    replace(view, 'throws.', 'throws twice.');
    store(TWO, BUILD);
    waits.version = read.wait;
    rerender(session());
    await settle();
    store(TWO + 'Then report.\n', BUILD);
    /* The older one's request never answers. */
    waits.version = undefined;
    rerender(session());
    await waitFor(() => expect(textOf(view)).toBe(BOTH + 'Then report.\n'));
    expect(base()).toBe('3');
  });

  it('loads once, however often the page renders meanwhile', async () => {
    const { rerender } = render(session());
    const view = await openEditor();
    const read = held();
    replace(view, 'throws.', 'throws twice.');
    store(TWO, BUILD);
    waits.version = read.wait;
    for (let times = 0; times < 3; times += 1) {
      rerender(session());
      await settle();
    }
    await read.release();
    await waitFor(() => expect(textOf(view)).toBe(BOTH));
    /* Not the draft's own base either, which the window holds. */
    expect(readsOf(readVersion)).toEqual([2]);
  });

  it('is read by its own number when the page was last read at another one', async () => {
    const { rerender } = render(session());
    const view = await openEditor();
    store(TWO, BUILD);
    const latest = { ...page, version: 2, head_version: 2, body_markdown: TWO };
    store(TWO + 'Then report.\n', BUILD);
    rerender(session({ latest }));
    await waitFor(() => expect(textOf(view)).toBe(TWO + 'Then report.\n'));
  });

  it('joins as soon as the page is read again, before a list names it', async () => {
    const { rerender } = render(session({ known: 1 }));
    const view = await openEditor();
    replace(view, 'throws.', 'throws twice.');
    store(TWO, BUILD);
    rerender(session({ known: 1, latest: { ...page, version: 2, head_version: 2, body_markdown: TWO } }));
    await waitFor(() => expect(textOf(view)).toBe(BOTH));
  });

  it('needs no other list when the last one holds it', async () => {
    render(session({ known: 1 }));
    const view = await openEditor();
    await settle();
    store(TWO, BUILD);
    const lists = vi.mocked(listVersions).mock.calls.length;
    act(() => { window.dispatchEvent(new FocusEvent('focus')); });
    await waitFor(() => expect(textOf(view)).toBe(TWO));
    expect(vi.mocked(listVersions).mock.calls).toHaveLength(lists + 1);
  });

  it('merges from the version it was built on when the user types while it loads', async () => {
    store(TWO, BUILD);
    page = { ...page, version: 2, head_version: 2, body_markdown: TWO };
    const { rerender } = render(session());
    const view = await openEditor();
    const read = held();
    store(ONE + 'From the first.\n', BUILD, 1);
    waits.version = read.wait;
    rerender(session());
    await settle();
    replace(view, 'throws.', 'throws twice.');
    await read.release();
    await waitFor(() => expect(textOf(view)).toBe(BOTH + 'From the first.\n'));
  });

  it('waits until the input method has finished', async () => {
    const { rerender } = render(session());
    const view = await openEditor();
    act(() => { view.contentDOM.dispatchEvent(new CompositionEvent('compositionstart')); });
    store(TWO, BUILD);
    rerender(session());
    await settle();
    expect(textOf(view)).toBe(ONE);
    act(() => { view.contentDOM.dispatchEvent(new CompositionEvent('compositionend')); });
    await waitFor(() => expect(textOf(view)).toBe(TWO));
  });

  it('merges from the version it was built on when the input method writes while the join waits for it', async () => {
    store(TWO, BUILD);
    page = { ...page, version: 2, head_version: 2, body_markdown: TWO };
    const { rerender } = render(session());
    const view = await openEditor();
    act(() => { view.contentDOM.dispatchEvent(new CompositionEvent('compositionstart')); });
    store(ONE + 'From the first.\n', BUILD, 1);
    rerender(session());
    await settle();
    replace(view, 'throws.', 'throws twice.');
    act(() => { view.contentDOM.dispatchEvent(new CompositionEvent('compositionend')); });
    await waitFor(() => expect(textOf(view)).toBe(BOTH + 'From the first.\n'));
  });

  it('waits when the view hides while the join waits for the input method', async () => {
    const { rerender } = render(session());
    const view = await openEditor();
    act(() => { view.contentDOM.dispatchEvent(new CompositionEvent('compositionstart')); });
    store(TWO, BUILD);
    rerender(session());
    await settle();
    fakeClock();
    rerender(session({ visible: false }));
    act(() => { view.contentDOM.dispatchEvent(new CompositionEvent('compositionend')); });
    await pause(IDLE);
    expect(textOf(view)).toBe(ONE);
    rerender(session());
    await pause(IDLE);
    expect(textOf(view)).toBe(TWO);
  });

  it('is asked for by the editor itself when its code loads after the page has rendered', async () => {
    store(TWO, BUILD);
    render(<BareEdit />);
    await settle();
    expect(readsOf(readVersion)).toEqual([]);
    await press('Load');
    await waitFor(async () => expect(textOf(await openEditor())).toBe(TWO));
  });

  it('brings its line break to the file that the user’s words are saved in', async () => {
    const { rerender } = render(session());
    const view = await openEditor();
    fakeClock();
    replace(view, 'throws.', 'throws twice.');
    store(TWO.replaceAll('\n', '\r\n'), BUILD);
    rerender(session());
    await settle();
    expect(draft()).toMatchObject({ baseVersion: 2, separator: '\r\n' });
    store(('Intro.\n\n' + TWO).replaceAll('\n', '\r\n'), BUILD);
    rerender(session());
    await settle();
    await pause(IDLE);
    expect(saves).toEqual([{ base: 3, body: ('Intro.\n\n' + BOTH).replaceAll('\n', '\r\n') }]);
  });

  it('marks what it changed, and names its writer', async () => {
    const { rerender } = render(session());
    const view = await openEditor();
    store(TWO, BUILD);
    rerender(session());
    await waitFor(() => expect(textOf(view)).toBe(TWO));
    const label = view.contentDOM.querySelector('.library-changed__label');
    expect(label).toHaveTextContent(/^Build, /);
    expect(label?.closest('.cm-line')).toHaveTextContent(/^Retry Build, .+: twice\.$/);
  });

  it('has the outline read the text with the line break the version brings', async () => {
    const { rerender } = render(session());
    const view = await openEditor();
    append(view, 'Mine.\n');
    store(('Intro.\n\n' + ONE).replaceAll('\n', '\r'), BUILD);
    rerender(session());
    await waitFor(() => expect(base()).toBe('2'));
    const headings = () => within(screen.getByRole('list', { name: 'Outline' })).queryAllByRole('listitem').map(item => item.textContent);
    expect(headings()).toEqual(['3 Login']);
    append(view, '\n## Next\n');
    expect(headings()).toEqual(['3 Login', '10 Next']);
  });
});

describe('a clash', () => {
  it('leaves the user’s paragraph in place with the version’s other changes, and Keep yours saves both once, a pause later', async () => {
    const { view } = await openClash();
    expect(textOf(view)).toBe(BOTH);
    await pause(5 * IDLE);
    expect(saves).toEqual([]);
    await press('Keep yours');
    expect(clashShows()).toBe(0);
    expect(textOf(view)).toBe(BOTH);
    await pause(IDLE - 1);
    expect(saves).toEqual([]);
    await pause(1);
    expect(saves).toEqual([{ base: 2, body: BOTH }]);
    await pause(5 * IDLE);
    expect(saves).toHaveLength(1);
    expect(title()).toBe('Saved');
  });

  it('takes the version’s paragraph on Use Build’s, and Cmd-Z brings the user’s back without the clash and saves it', async () => {
    const { view } = await openClash();
    await press('Use Build’s');
    expect(textOf(view)).toBe(THEIRS);
    expect(clashShows()).toBe(0);
    pressUndo(view);
    expect(textOf(view)).toBe(BOTH);
    await settle();
    expect(clashShows()).toBe(0);
    await pause(IDLE);
    expect(saves).toEqual([{ base: 2, body: BOTH }]);
  });

  it('saves nothing after Use Build’s, whose text the page holds', async () => {
    const { view } = await openClash();
    await press('Use Build’s');
    await pause(IDLE);
    expect(textOf(view)).toBe(THEIRS);
    expect(saves).toEqual([]);
    expect(title()).toBe('Saved');
    expect(draft()).toBeNull();
  });

  it('gives the editor the focus after either button', async () => {
    const focus = spyEditorFocus();
    await openClash();
    await press('Keep yours');
    expect(focus).toHaveBeenCalled();
  });

  it.each<[string, string]>([['Keep yours', BOTH], ['Use Build’s', THEIRS]])('leaves the caret’s row where it is as %s closes it', async (button, text) => {
    const { view } = await openClash();
    /* happy-dom lays nothing out: the text fills a box 300 px high, and the caret's row is 120 px down. */
    view.contentDOM.getBoundingClientRect = () => new DOMRect(0, 0, 300, 300);
    vi.spyOn(view, 'coordsAtPos').mockReturnValue(new DOMRect(0, 120, 1, 20));
    screen.getByRole('button', { name: button }).focus();
    const scrollIntoView = vi.spyOn(EditorView, 'scrollIntoView');
    onTestFinished(() => scrollIntoView.mockRestore());
    await press(button);
    expect(clashShows()).toBe(0);
    expect(textOf(view)).toBe(text);
    expect(scrollIntoView.mock.calls).toEqual([[view.state.selection.main.head, { y: 'start', yMargin: 120 }]]);
  });

  it.each<[string, string, number, string]>([
    ['elsewhere goes to the end of the paragraph when it is off screen', '# ', -500, '# Login\n\nThe parser throws twice.'],
    ['elsewhere stays when it is on screen', '# ', 120, '# '],
    ['in the paragraph stays also when it is off screen', '# Login\n\nThe ', -500, '# Login\n\nThe '],
  ])('a caret %s as the clash closes', async (_name, start, top, before) => {
    const { view } = await openClash();
    const caret = start.length;
    act(() => view.dispatch({ selection: { anchor: caret } }));
    view.contentDOM.getBoundingClientRect = () => new DOMRect(0, 0, 300, 300);
    vi.spyOn(view, 'coordsAtPos').mockImplementation(pos => new DOMRect(0, pos === caret ? top : 120, 1, 20));
    screen.getByRole('button', { name: 'Keep yours' }).focus();
    const scrollIntoView = vi.spyOn(EditorView, 'scrollIntoView');
    onTestFinished(() => scrollIntoView.mockRestore());
    await press('Keep yours');
    expect(view.state.sliceDoc(0, view.state.selection.main.head)).toBe(before);
    /* The row that stays in place is the one the caret is on then. */
    if (start !== before || top > 0) expect(scrollIntoView.mock.calls[0]?.[0]).toBe(before.length);
  });

  it.each<[string, string, string, string, string]>([
    ['the user deleted it and Keep yours leaves it out', '', THEIRS, 'Keep yours', '# Login'],
    ['the user deleted it and Use Build’s brings it back', '', THEIRS, 'Use Build’s', THEIRS.slice(0, THEIRS.indexOf('\n\nRetry'))],
    ['Build deleted it and Use Build’s takes it out', 'The parser throws twice.', ONE.replace('The parser throws.\n\n', ''), 'Use Build’s', '# Login'],
  ])('a caret off screen goes to the end of the paragraph, or of the text before it: %s', async (_name, mine, theirs, button, before) => {
    const { rerender } = render(session());
    const view = await openEditor();
    fakeClock();
    replace(view, 'The parser throws.', mine);
    store(theirs, BUILD);
    rerender(session());
    await settle();
    expect(clashShows()).toBe(1);
    const caret = '# '.length;
    act(() => view.dispatch({ selection: { anchor: caret } }));
    view.contentDOM.getBoundingClientRect = () => new DOMRect(0, 0, 300, 300);
    vi.spyOn(view, 'coordsAtPos').mockImplementation(pos => new DOMRect(0, pos === caret ? -500 : 120, 1, 20));
    await press(button);
    expect(view.state.sliceDoc(0, view.state.selection.main.head)).toBe(before);
  });

  it('says so in amber, after a dot, and in the usual color once it is closed', async () => {
    await openClash();
    const line = () => screen.getByTestId('title').firstElementChild;
    const dot = () => line()?.querySelector('.bg-warning');
    expect(line()).toHaveClass('text-warning-text');
    expect(dot()).toHaveAttribute('aria-hidden', 'true');
    await press('Keep yours');
    expect(line()).toHaveClass('text-ink-3');
    expect(line()).not.toHaveClass('text-warning-text');
    expect(dot()).toBeNull();
  });

  it('tells a screen reader of each clash that opens beside another, and how many are left as one closes', async () => {
    const { view, rerender } = await openClash();
    const spoken = screen.getByTestId('spoken');
    const first = spoken.firstElementChild;
    replace(view, 'Retry twice.', 'Retry until noon.');
    store(THEIRS.replace('Retry twice.', 'Retry until it works.'), BUILD);
    rerender(session());
    await settle();
    expect(clashShows()).toBe(2);
    expect(spoken.textContent).toBe('A newer version changed another paragraph that you also changed. 2 clashes are open.');
    /* The buttons share their names, so the other side's lines tell them apart. */
    const [one, two] = screen.getAllByRole('button', { name: 'Keep yours' });
    expect(one).toHaveAccessibleDescription('The parser throws on an empty header.');
    expect(two).toHaveAccessibleDescription('Retry until it works.');
    /* A status region reads a new line, and not new words in one that it showed. */
    expect(spoken.firstElementChild).not.toBe(first);
    const second = spoken.firstElementChild;
    act(() => { screen.getAllByRole('button', { name: 'Keep yours' })[0].click(); });
    await settle();
    expect(clashShows()).toBe(1);
    expect(spoken.textContent).toBe('1 clash is left. The page isn’t saved until you choose which text stays.');
    expect(spoken.firstElementChild).not.toBe(second);
    await press('Keep yours');
    expect(spoken).toBeEmptyDOMElement();
  });

  it('says in the title row that the save waits on it, over Saving…, and tells a screen reader once', async () => {
    const { view } = await openClash();
    expect(title()).toBe('Not saved: waits on the clash');
    const spoken = screen.getByTestId('spoken');
    const words = 'A newer version changed a paragraph that you also changed. The page isn’t saved until you choose which text stays.';
    expect(spoken).toHaveTextContent(words);
    const said = within(spoken).getByText(words);
    expect(said).toHaveClass('sr-only');
    append(view, 'More.\n');
    expect(title()).toBe('Not saved: waits on the clash');
    await pause(IDLE);
    expect(within(spoken).getByText(words)).toBe(said);
    await press('Keep yours');
    expect(spoken).toBeEmptyDOMElement();
    expect(title()).toBe('Saving…');
  });

  /* Each way a save can go out, on an edit that has a clash open. */
  it.each<[string, (edit: PageEditHandle, unmount: () => void) => Promise<unknown> | void]>([
    ['a pause', () => {}],
    ['Cmd-S', edit => edit.save()],
    ['Archive', edit => edit.saveBeforeArchive()],
    ['the save of a to-do’s Start', () => saveOpenPageEdit(page.page_id)],
    ['the tray', () => storeOpenPageEdit(page.page_id)],
    ['closing the page', (_, unmount) => unmount()],
  ])('lets no save out by %s, and keeps the draft with it', async (_, send) => {
    let handle: PageEditHandle | null = null;
    const { unmount } = await openClash({ handle: given => { if (given) handle = given; } });
    await act(async () => { await send(handle!, unmount); });
    await pause(5 * IDLE);
    expect(saves).toEqual([]);
    expect(draft()).toMatchObject({ baseVersion: 2, text: BOTH, clash: { version: 2 } });
  });

  it('answers that the page lacks the draft, and that a clash is why, to what asks for its save', async () => {
    const { unmount } = await openClash();
    let saved: boolean | null = null;
    let stored: StoredEdit | null = null;
    await act(async () => {
      saved = await saveOpenPageEdit(page.page_id);
      stored = await storeOpenPageEdit(page.page_id);
    });
    expect(saved).toBe(false);
    expect(stored).toMatchObject({ save: 'clash' });
    expect(hasOpenClash(page.page_id)).toBe(true);
    /* The stored draft keeps it once the edit has closed. */
    unmount();
    expect(await saveOpenPageEdit(page.page_id)).toBe(false);
    expect(hasOpenClash(page.page_id)).toBe(true);
  });

  it('is no longer why a save fails once one text is chosen', async () => {
    await openClash();
    await press('Keep yours');
    nextSave = 'lostBefore';
    let stored: StoredEdit | null = null;
    await act(async () => { stored = await storeOpenPageEdit(page.page_id); });
    expect(stored).toMatchObject({ save: 'failed' });
    expect(hasOpenClash(page.page_id)).toBe(false);
  });

  it('is not why a save waits on a version that can’t be read', async () => {
    failing.versions = [2];
    const { rerender, unmount } = render(session());
    const view = await openEditor();
    replace(view, 'throws.', 'throws twice.');
    store(THEIRS, BUILD);
    rerender(session());
    let stored: StoredEdit | null = null;
    await act(async () => { stored = await storeOpenPageEdit(page.page_id); });
    expect(stored).toMatchObject({ save: 'newer' });
    expect(hasOpenClash(page.page_id)).toBe(false);
    unmount();
    expect(hasOpenClash(page.page_id)).toBe(false);
  });

  it('closes by itself a pause after the user takes the change back by hand', async () => {
    const { view } = await openClash();
    replace(view, 'throws twice.', 'throws.');
    await pause(IDLE - 1);
    expect(clashShows()).toBe(1);
    await pause(1);
    expect(clashShows()).toBe(0);
    expect(textOf(view)).toBe(THEIRS);
    await pause(IDLE);
    expect(saves).toEqual([]);
    expect(title()).toBe('Saved');
  });

  it('closes at once when Cmd-Z takes back the change it is about, and a redo then brings the change back alone', async () => {
    const { view } = await openClash();
    pressUndo(view);
    await settle();
    expect(clashShows()).toBe(0);
    expect(textOf(view)).toBe(THEIRS);
    expect(title()).toBe('Saved');
    act(() => { redo(view); });
    await settle();
    expect(clashShows()).toBe(0);
    await pause(IDLE);
    expect(saves).toEqual([{ base: 2, body: BOTH }]);
  });

  it('acts on the text as it is now when a button is pressed before the pause ends', async () => {
    const { view } = await openClash();
    replace(view, 'throws twice.', 'throws on an empty header.');
    await press('Keep yours');
    expect(clashShows()).toBe(0);
    expect(textOf(view)).toBe(THEIRS);
    await pause(IDLE);
    expect(saves).toEqual([]);
  });

  it('closes one at a time where there are two, and saves once the last one closes', async () => {
    const { rerender } = render(session());
    const view = await openEditor();
    fakeClock();
    replace(view, 'throws.', 'throws twice.');
    replace(view, 'Retry once.', 'Retry never.');
    store(THEIRS, BUILD);
    rerender(session());
    await settle();
    expect(clashShows()).toBe(2);
    const [, second] = screen.getAllByRole('button', { name: 'Use Build’s' });
    await act(async () => { second.click(); });
    expect(clashShows()).toBe(1);
    expect(textOf(view)).toBe(BOTH);
    await pause(5 * IDLE);
    expect(clashShows()).toBe(1);
    expect(saves).toEqual([]);
    await press('Keep yours');
    await pause(IDLE);
    expect(saves).toEqual([{ base: 2, body: BOTH }]);
  });

  /* Build removed the paragraph beside an item it reworded, and the user
     rewrote both, so the two clashes are neighbors. */
  async function openNeighbors() {
    page = pageOf(page.page_id, '# Login\n\nThe parser throws.\n\n- Retry once\n- Log it\n');
    library = [];
    store(page.body_markdown, BUILD);
    const { rerender } = render(session());
    const view = await openEditor();
    fakeClock();
    replace(view, 'throws.', 'throws early.');
    replace(view, 'Retry once', 'Ask support');
    store('# Login\n\n- Retry twice\n- Log it\n', BUILD);
    rerender(session());
    await settle();
    expect(clashShows()).toBe(2);
    const [first] = screen.getAllByRole('button', { name: 'Keep yours' });
    await act(async () => { first.click(); });
    expect(clashShows()).toBe(1);
    return view;
  }

  it('leaves the paragraph the user kept alone when a button of the clash beside it is pressed next', async () => {
    const view = await openNeighbors();
    await press('Use Build’s');
    expect(clashShows()).toBe(0);
    expect(textOf(view)).toBe('# Login\n\nThe parser throws early.\n\n- Retry twice\n- Log it\n');
    await pause(IDLE);
    expect(saves).toEqual([{ base: 2, body: '# Login\n\nThe parser throws early.\n\n- Retry twice\n- Log it\n' }]);
  });

  it('leaves it alone too when the user took the version’s text of a third clash in between', async () => {
    page = pageOf(page.page_id, '# Login\n\nThe parser throws.\n\n- Retry once\n\nLog it.\n');
    library = [];
    store(page.body_markdown, BUILD);
    const { rerender } = render(session());
    const view = await openEditor();
    fakeClock();
    replace(view, 'throws.', 'throws early.');
    replace(view, 'Retry once', 'Ask support');
    replace(view, 'Log it.', 'Log nothing.');
    store('# Login\n\n- Retry twice\n\nLog it all.\n', BUILD);
    rerender(session());
    await settle();
    expect(clashShows()).toBe(3);
    const [first] = screen.getAllByRole('button', { name: 'Keep yours' });
    await act(async () => { first.click(); });
    const [, last] = screen.getAllByRole('button', { name: 'Use Build’s' });
    await act(async () => { last.click(); });
    expect(clashShows()).toBe(1);
    await press('Use Build’s');
    expect(clashShows()).toBe(0);
    expect(textOf(view)).toBe('# Login\n\nThe parser throws early.\n\n- Retry twice\n\nLog it all.\n');
  });

  it('only shows the new columns when the text typed since widens it, and acts on them at the next press', async () => {
    const view = await openNeighbors();
    replace(view, 'throws early.', 'throws very early.');
    const typed = '# Login\n\nThe parser throws very early.\n\n- Ask support\n- Log it\n';
    await press('Use Build’s');
    expect(textOf(view)).toBe(typed);
    expect(clashShows()).toBe(1);
    await press('Use Build’s');
    expect(clashShows()).toBe(0);
    expect(textOf(view)).toBe('# Login\n\n- Retry twice\n- Log it\n');
  });

  it('only shows the new columns too when an item the user has just deleted joins the version’s side alone', async () => {
    page = pageOf(page.page_id, '# Login\n\n- Log it\n- Retry once\n');
    library = [];
    store(page.body_markdown, BUILD);
    const { rerender } = render(session());
    const view = await openEditor();
    fakeClock();
    replace(view, 'Retry once', 'Ask support');
    store('# Login\n\n- Log it\n- Retry twice\n', BUILD);
    rerender(session());
    await settle();
    expect(clashShows()).toBe(1);
    replace(view, '- Log it\n', '');
    await press('Use Build’s');
    expect(textOf(view)).toBe('# Login\n\n- Ask support\n');
    expect(clashShows()).toBe(1);
    await press('Use Build’s');
    expect(textOf(view)).toBe('# Login\n\n- Log it\n- Retry twice\n');
  });

  it('marks only what is still open in its diff once another one is closed', async () => {
    const { rerender } = render(session());
    const view = await openEditor();
    fakeClock();
    replace(view, 'throws.', 'throws twice.');
    replace(view, 'Retry once.', 'Retry never.');
    store(THEIRS, BUILD);
    rerender(session());
    await settle();
    const [first] = screen.getAllByRole('button', { name: 'Keep yours' });
    await act(async () => { first.click(); });
    await press('Show diff');
    await settle();
    const marked = screen.getByRole('textbox', { name: 'Your draft' }).querySelectorAll('.cm-clashLine');
    expect(marked).toHaveLength(1);
    expect(marked[0]).toHaveTextContent('Retry never.');
  });

  it('gives the editor its place back when the page’s newest version holds the draft while the clash’s diff shows', async () => {
    const focus = spyEditorFocus();
    const { view } = await openClash();
    await press('Show diff');
    await settle();
    expect(view.dom.closest('.hidden')).not.toBeNull();
    store(BOTH, YOU);
    /* The user works elsewhere meanwhile. */
    const elsewhere = document.body.appendChild(document.createElement('input'));
    onTestFinished(() => elsewhere.remove());
    elsewhere.focus();
    focus.mockClear();
    let saved = false;
    await act(async () => { saved = await saveOpenPageEdit(page.page_id); });
    expect(saved).toBe(true);
    expect(focus).not.toHaveBeenCalled();
    expect(view.dom.closest('.hidden')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Back to the draft' })).toBeNull();
    expect(clashShows()).toBe(0);
    expect(title()).toBe('Saved');
    expect(saves).toEqual([]);
  });

  it('scrolls what is around the editor back to where it was as Back to the draft brings the text back', async () => {
    const { container } = await openClash();
    container.scrollTop = 300;
    await press('Show diff');
    /* The shorter diff takes the place that the scroll had. */
    container.scrollTop = 0;
    await press('Back to the draft');
    expect(container.scrollTop).toBe(300);
  });

  it('shows the whole pages side by side in the editor’s place, and Back to the draft brings the clash back', async () => {
    const focus = spyEditorFocus();
    const { view } = await openClash();
    append(view, 'Typed since.\n');
    await press('Show diff');
    await settle();
    expect(screen.getByRole('textbox', { name: 'Your draft' })).toHaveTextContent('Typed since.');
    expect(screen.getByRole('textbox', { name: 'Version 2 · Build' })).toHaveTextContent('throws on an empty header.');
    expect(screen.queryByRole('button', { name: 'Discard' })).toBeNull();
    expect(view.dom.closest('.hidden')).not.toBeNull();
    const back = screen.getByRole('button', { name: 'Back to the draft' });
    expect(back).toHaveFocus();
    focus.mockClear();
    await press('Back to the draft');
    expect(view.dom.closest('.hidden')).toBeNull();
    expect(clashShows()).toBe(1);
    expect(focus).toHaveBeenCalled();
    expect(textOf(view)).toBe(BOTH + 'Typed since.\n');
  });


  it('merges again a pause after the last key, not after the first, and a move of the caret is no key', async () => {
    const { view } = await openClash();
    replace(view, 'throws twice.', 'throws.');
    await pause(1000);
    append(view, 'More.\n');
    await pause(1000);
    expect(clashShows()).toBe(1);
    act(() => view.dispatch({ selection: { anchor: 0 } }));
    await pause(499);
    expect(clashShows()).toBe(1);
    await pause(1);
    expect(clashShows()).toBe(0);
    expect(textOf(view)).toBe(THEIRS + 'More.\n');
  });

  it('closes at once when a redo takes the change back', async () => {
    const { view } = await openClash();
    append(view, 'More.\n');
    replace(view, 'throws twice.', 'throws.');
    pressUndo(view);
    await settle();
    expect(clashShows()).toBe(1);
    act(() => { redo(view); });
    await settle();
    expect(clashShows()).toBe(0);
    expect(textOf(view)).toBe(THEIRS + 'More.\n');
  });

  it('merges again as the editor shows, when the pause ended in a hidden view', async () => {
    const { view, rerender } = await openClash();
    replace(view, 'throws twice.', 'throws.');
    const reverted = textOf(view);
    rerender(session({ visible: false }));
    await pause(IDLE);
    expect(textOf(view)).toBe(reverted);
    rerender(session());
    await settle();
    expect(clashShows()).toBe(0);
    expect(textOf(view)).toBe(THEIRS);
  });

  it('merges again only once the input method has finished', async () => {
    const { view } = await openClash();
    replace(view, 'throws twice.', 'throws.');
    act(() => { view.contentDOM.dispatchEvent(new CompositionEvent('compositionstart')); });
    await pause(IDLE);
    expect(clashShows()).toBe(1);
    act(() => { view.contentDOM.dispatchEvent(new CompositionEvent('compositionend')); });
    await pause(IDLE);
    expect(clashShows()).toBe(0);
  });

  it('has a button do nothing on a change the user has just taken back', async () => {
    const { view } = await openClash();
    replace(view, 'throws twice.', 'throws.');
    await press('Keep yours');
    expect(textOf(view)).toBe(THEIRS);
    await pause(IDLE);
    expect(saves).toEqual([]);
  });

  it('shows no diff once the change is taken back, and gives the editor the focus', async () => {
    const focus = spyEditorFocus();
    const { view } = await openClash();
    replace(view, 'throws twice.', 'throws.');
    await press('Show diff');
    await settle();
    expect(clashShows()).toBe(0);
    expect(view.dom.closest('.hidden')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Back to the draft' })).toBeNull();
    expect(focus).toHaveBeenCalled();
  });

  it('leaves the other clash open on Keep yours, and goes on naming what else the version changed', async () => {
    const { rerender } = render(session());
    const view = await openEditor();
    fakeClock();
    replace(view, 'throws.', 'throws twice.');
    replace(view, 'Retry once.', 'Retry never.');
    store('Intro.\n\n' + THEIRS, BUILD);
    rerender(session());
    await settle();
    expect(screen.getByText(/Its other changes are merged in/)).toBeInTheDocument();
    const [first] = screen.getAllByRole('button', { name: 'Keep yours' });
    await act(async () => { first.click(); });
    expect(clashShows()).toBe(1);
    await pause(IDLE);
    expect(clashShows()).toBe(1);
    expect(screen.getByText(/Its other changes are merged in/)).toBeInTheDocument();
  });
});

describe('a second newer version during a clash', () => {
  it('joins when it builds on the clash’s version, and the clash then stands against it', async () => {
    const { view, rerender } = await openClash();
    const further = THEIRS.replace('an empty header', 'any empty header') + 'Then report.\n';
    store(further, BUILD);
    rerender(session());
    await settle();
    expect(textOf(view)).toBe(BOTH + 'Then report.\n');
    expect(clashShows()).toBe(1);
    expect(base()).toBe('3');
    expect(draft()).toMatchObject({ baseVersion: 3, clash: { version: 3 } });
    await press('Use Build’s');
    expect(textOf(view)).toBe(further);
  });

  it('waits when it builds on another one, and joins before the save once the clash closes', async () => {
    const { view, rerender } = await openClash();
    const apart = ONE + 'Written apart.\n';
    store(apart, YOU, 1);
    rerender(session());
    await settle();
    expect(textOf(view)).toBe(BOTH);
    expect(base()).toBe('2');
    await press('Keep yours');
    await settle();
    await pause(IDLE);
    expect(saves).toEqual([{ base: 3, body: BOTH + 'Written apart.\n' }]);
    expect(textOf(view)).toBe(BOTH + 'Written apart.\n');
  });


  it('names what the second version changed, not what the first one did', async () => {
    const { rerender } = await openClash();
    expect(screen.getByText(/Its change to Login is merged in/)).toBeInTheDocument();
    store('Intro.\n\n' + THEIRS, BUILD);
    rerender(session());
    await settle();
    expect(screen.getByText(/Its other changes are merged in/)).toBeInTheDocument();
  });

  it('joins when it builds on the clash’s version, though one that doesn’t still waits', async () => {
    const { view, rerender } = await openClash();
    store(ONE + 'Written apart.\n', YOU, 1);
    rerender(session());
    await settle();
    expect(base()).toBe('2');
    store(THEIRS + 'Then report.\n', BUILD, 2);
    rerender(session());
    await settle();
    expect(base()).toBe('4');
    expect(textOf(view)).toBe(BOTH + 'Then report.\n');
  });

  it('doesn’t bring back a clash the user closes while it loads', async () => {
    const { view, rerender } = await openClash();
    const read = held();
    store(THEIRS + 'Then report.\n', BUILD);
    waits.version = read.wait;
    rerender(session());
    await settle();
    await press('Keep yours');
    await read.release();
    await settle();
    expect(clashShows()).toBe(0);
    expect(textOf(view)).toBe(BOTH + 'Then report.\n');
  });
});

describe('a save that raced another version', () => {
  it('takes that version in and then saves both on the user’s own', async () => {
    const { rerender } = render(session());
    const view = await openEditor();
    fakeClock();
    replace(view, 'throws.', 'throws twice.');
    store(TWO, BUILD);
    await pause(IDLE);
    expect(saves).toEqual([{ base: 1, body: MINE }]);
    rerender(session());
    await settle();
    expect(textOf(view)).toBe(BOTH);
    expect(base()).toBe('3');
    expect(screen.queryByText(/saved at once/)).toBeNull();
    await pause(IDLE);
    expect(saves).toEqual([{ base: 1, body: MINE }, { base: 3, body: BOTH }]);
    expect(title()).toBe('Saved');
  });

  it('opens a clash with it, which the draft keeps under that version’s own number', async () => {
    render(session());
    const view = await openEditor();
    fakeClock();
    replace(view, 'throws.', 'throws twice.');
    store(THEIRS, BUILD);
    await pause(IDLE);
    await settle();
    expect(clashShows()).toBe(1);
    expect(draft()).toMatchObject({ baseVersion: 3, text: BOTH, clash: { version: 2 } });
    await pause(5 * IDLE);
    expect(saves).toHaveLength(1);
    await press('Keep yours');
    await pause(IDLE);
    expect(saves[1]).toEqual({ base: 3, body: BOTH });
  });


  /* The user's save raced a version that changed the same paragraph, so the
     page's newest version holds the draft's text, and lacks the other's. */
  async function openRace(given: Shown = {}) {
    const shown = render(session(given));
    const view = await openEditor();
    fakeClock();
    replace(view, 'throws.', 'throws twice.');
    store(REWORDED, BUILD);
    await pause(IDLE);
    await settle();
    expect(head()).toMatchObject({ version: 3, body_markdown: MINE });
    return { ...shown, view };
  }

  const RACE_CLASH = { baseVersion: 3, text: MINE, clash: { version: 2 } };

  it('keeps its clash when Start, Sign off, Create or the tray asks for the save, with the edit open or closed', async () => {
    const { unmount } = await openRace();
    let saved: boolean | null = null;
    let stored: StoredEdit | null = null;
    await act(async () => {
      saved = await saveOpenPageEdit(page.page_id);
      stored = await storeOpenPageEdit(page.page_id);
    });
    expect(saved).toBe(false);
    expect(stored).toMatchObject({ save: 'clash' });
    expect(clashShows()).toBe(1);
    unmount();
    await pause(0);
    expect(await saveOpenPageEdit(page.page_id)).toBe(false);
    expect(draft()).toMatchObject(RACE_CLASH);
    expect(saves).toHaveLength(1);
  });

  it.each<[string, () => void]>([
    ['the user leaves the page and comes back', () => {}],
    ['the app stops and starts again', forgetPageDrafts],
  ])('keeps its clash when %s', async (_, between) => {
    const first = await openRace();
    first.unmount();
    await pause(0);
    between();
    readAgain();
    render(session());
    await settle();
    expect(textOf(openEditorNow())).toBe(MINE);
    expect(clashShows()).toBe(1);
    expect(title()).toBe('Not saved: waits on the clash');
    await press('Use Build’s');
    expect(textOf(openEditorNow())).toBe(REWORDED);
    await pause(IDLE);
    expect(saves[1]).toEqual({ base: 3, body: REWORDED });
  });

  it('hands its clash over to a second view of the page', async () => {
    const left = await openRace();
    readAgain();
    render(session());
    await settle();
    left.unmount();
    await pause(0);
    await settle();
    expect(clashShows()).toBe(1);
    expect(draft()).toMatchObject(RACE_CLASH);
  });

  it('has Start and the tray wait for that version while it can’t be read, and keeps it for the next edit', async () => {
    failing.versions = [2];
    const first = await openRace();
    let saved: boolean | null = null;
    let stored: StoredEdit | null = null;
    await act(async () => {
      saved = await saveOpenPageEdit(page.page_id);
      stored = await storeOpenPageEdit(page.page_id);
    });
    expect(saved).toBe(false);
    expect(stored).toMatchObject({ save: 'newer' });
    expect(draft()).toMatchObject({ baseVersion: 3, text: MINE, race: 2 });
    first.unmount();
    await pause(0);
    forgetPageDrafts();
    failing.versions = [];
    readAgain();
    render(session());
    await settle();
    expect(clashShows()).toBe(1);
    expect(draft()).toMatchObject({ baseVersion: 3, text: MINE });
  });

  it('is taken in by the page’s next edit when it was the save of the closing one', async () => {
    const first = render(session());
    const typed = await openEditor();
    fakeClock();
    replace(typed, 'throws.', 'throws twice.');
    store(TWO, BUILD);
    first.unmount();
    await pause(0);
    await settledPageSaves(page.page_id);
    expect(saves).toEqual([{ base: 1, body: MINE }]);
    /* The page moved on before the user came back, so its newest version isn't that save. */
    store(MINE + 'Then report.\n', BUILD);
    readAgain();
    render(session());
    await settle();
    expect(textOf(openEditorNow())).toBe(BOTH + 'Then report.\n');
    expect(base()).toBe('4');
  });

  it('waits for a save on its way, which the page may name before its answer comes', async () => {
    const { rerender } = render(session());
    const view = await openEditor();
    fakeClock();
    const answer = held();
    waits.save = answer.wait;
    replace(view, 'throws.', 'throws twice.');
    await pause(IDLE);
    replace(view, 'throws twice.', 'throws three times.');
    rerender(session());
    await settle();
    expect(clashShows()).toBe(0);
    await answer.release();
    await settle();
    expect(clashShows()).toBe(0);
    await pause(IDLE);
    expect(saves[1]).toEqual({ base: 2, body: ONE.replace('throws.', 'throws three times.') });
  });

  it('is no page with nothing to save, so the version waits for the list that places it', async () => {
    const { rerender } = render(session());
    const view = await openEditor();
    fakeClock();
    replace(view, 'throws.', 'throws twice.');
    store(TWO, BUILD);
    failing.list = true;
    await pause(IDLE);
    rerender(session());
    await settle();
    expect(textOf(view)).toBe(MINE);
    expect(notices()).toMatch(/^Couldn't load the versions to merge\./);
    failing.list = false;
    await press('Retry');
    await settle();
    expect(textOf(view)).toBe(BOTH);
  });
});

describe('a save whose answer never came', () => {
  it('is taken as the user’s own when the page’s newest version is that save', async () => {
    const { rerender } = render(session());
    const view = await openEditor();
    fakeClock();
    nextSave = 'lostAfter';
    replace(view, 'throws.', 'throws twice.');
    await pause(IDLE);
    expect(title()).toMatch(/^Not saved: Cowork can’t reach the Library/);
    rerender(session());
    await settle();
    expect(clashShows()).toBe(0);
    expect(base()).toBe('2');
    expect(title()).toBe('Saved');
    expect(saves).toHaveLength(1);
    expect(readsOf(readVersion)).toEqual([2]);
  });

  it('is that save too when the user typed on since', async () => {
    const { rerender } = render(session());
    const view = await openEditor();
    fakeClock();
    nextSave = 'lostAfter';
    replace(view, 'throws.', 'throws twice.');
    await pause(IDLE);
    replace(view, 'throws twice.', 'throws three times.');
    rerender(session());
    await settle();
    expect(clashShows()).toBe(0);
    await pause(IDLE);
    expect(saves[1]).toEqual({ base: 2, body: ONE.replace('throws.', 'throws three times.') });
  });

  it('is the user’s own too when it lands after a new view of the page opened with its draft', async () => {
    const first = render(session());
    const typed = await openEditor();
    const answer = held();
    fakeClock();
    waits.save = answer.wait;
    replace(typed, 'throws.', 'throws twice.');
    await pause(IDLE);
    expect(saves).toHaveLength(1);
    first.unmount();
    /* Nothing says yet that the save landed. */
    failing.list = true;
    const { rerender } = render(session({ known: 1 }));
    await settle();
    const view = openEditorNow();
    replace(view, 'throws twice.', 'throws three times.');
    await answer.release();
    failing.list = false;
    rerender(session());
    await settle();
    expect(clashShows()).toBe(0);
    await pause(IDLE);
    expect(head().body_markdown).toBe(ONE.replace('throws.', 'throws three times.'));
  });

  it('names the version it replaced when a later save got no answer either, so that version joins', async () => {
    const { rerender } = render(session());
    const view = await openEditor();
    fakeClock();
    nextSave = 'lostBefore';
    replace(view, 'throws.', 'throws twice.');
    await pause(IDLE);
    store(TWO, BUILD);
    rerender(session());
    await settle();
    nextSave = 'lostBefore';
    await pause(IDLE);
    expect(saves).toEqual([{ base: 1, body: MINE }, { base: 2, body: BOTH }]);
    /* Both saves land late, after another version of Build's. */
    store(ONE + 'Then report.\n', BUILD, 1);
    store(MINE, YOU, 1);
    store(BOTH, YOU, 2);
    rerender(session());
    await settle();
    expect(textOf(view)).toBe(BOTH + 'Then report.\n');
    await pause(IDLE);
    expect(saves[2]).toEqual({ base: 5, body: BOTH + 'Then report.\n' });
  });

  it('leaves the clash open that it landed after, for it lacks that version’s words', async () => {
    const { rerender } = render(session());
    const view = await openEditor();
    fakeClock();
    nextSave = 'lostBefore';
    replace(view, 'throws.', 'throws twice.');
    await pause(IDLE);
    store(REWORDED, BUILD);
    rerender(session());
    await settle();
    expect(clashShows()).toBe(1);
    /* The save lands now, and only a read of the page shows it. */
    store(MINE, YOU, 1);
    let saved: boolean | null = null;
    let stored: StoredEdit | null = null;
    await act(async () => {
      saved = await saveOpenPageEdit(page.page_id);
      stored = await storeOpenPageEdit(page.page_id);
    });
    expect(saved).toBe(false);
    expect(stored).toMatchObject({ save: 'clash' });
    expect(clashShows()).toBe(1);
    expect(draft()).toMatchObject({ baseVersion: 3, text: MINE, clash: { version: 2 } });
    await press('Use Build’s');
    await pause(IDLE);
    expect(saves[1]).toEqual({ base: 3, body: REWORDED });
  });

  it('is found on the page when its second try gets no answer either', async () => {
    render(session());
    const view = await openEditor();
    fakeClock();
    nextSave = 'lostAfter';
    replace(view, 'throws.', 'throws twice.');
    await pause(IDLE);
    nextSave = 'lostAfter';
    let stored: StoredEdit | null = null;
    await act(async () => { stored = await storeOpenPageEdit(page.page_id); });
    expect(stored).toMatchObject({ save: 'saved' });
    expect(library).toHaveLength(2);
    expect(title()).toBe('Saved');
  });

  it('is recorded with the version it was saved from when no edit of the page is open', async () => {
    storeDraft(MINE);
    store(MINE, YOU);
    expect(await saveOpenPageEdit(page.page_id)).toBe(true);
    expect(draft()).toBeNull();
    const { result } = renderHook(() => usePageSave({
      pageId: page.page_id, baseVersion: 2, baseBody: MINE, ...BARE_FILE, getText: () => MINE, getHeadVersion: () => 2,
    }));
    expect([...result.current.now().ownParents]).toEqual([[2, 1]]);
  });

  it('is looked for only among the versions that build on its own base', async () => {
    store(TWO, BUILD);
    page = { ...page, version: 2, head_version: 2, body_markdown: TWO };
    const { rerender } = render(session());
    const view = await openEditor();
    fakeClock();
    nextSave = 'lostBefore';
    replace(view, 'throws.', 'throws twice.');
    await pause(IDLE);
    store(TWO + 'Then report.\n', BUILD);
    rerender(session());
    await settle();
    expect(textOf(view)).toBe(BOTH + 'Then report.\n');
    expect(readsOf(readVersion)).toEqual([3]);
  });

  it('never clashes with the words typed since, when a newer version was built on it', async () => {
    const { rerender } = render(session());
    const view = await openEditor();
    fakeClock();
    nextSave = 'lostAfter';
    replace(view, 'throws.', 'throws twice.');
    await pause(IDLE);
    replace(view, 'throws twice.', 'throws three times.');
    store(MINE.replace('Retry once.', 'Retry twice.'), BUILD);
    rerender(session());
    await settle();
    expect(clashShows()).toBe(0);
    expect(textOf(view)).toBe(TWO.replace('throws.', 'throws three times.'));
    await pause(IDLE);
    expect(saves[1]).toEqual({ base: 3, body: TWO.replace('throws.', 'throws three times.') });
  });
});

describe('the save of a closing edit whose answer never came', () => {
  /* What that edit leaves: its draft on version 1, Build's version 2, and the
     page's newest version, which holds the draft's text and lacks Build's words. */
  function leaveLostSave(theirs = TWO) {
    storeDraft(MINE);
    store(theirs, BUILD, 1);
    store(MINE, YOU, 1);
  }

  it.each<[string, (edit: ReactNode) => ReactNode]>([
    ['', edit => edit],
    [' in strict mode', edit => <StrictMode>{edit}</StrictMode>],
  ])('has the page’s next edit join the version it raced, with no line, and save both%s', async (_, wrap) => {
    leaveLostSave();
    readAgain();
    render(wrap(session()));
    expect(notices()).toBe('');
    fakeClock();
    await settle();
    const view = openEditorNow();
    expect(textOf(view)).toBe(BOTH);
    expect(base()).toBe('3');
    expect(notices()).toBe('');
    await pause(IDLE);
    expect(saves).toEqual([{ base: 3, body: BOTH }]);
    expect(title()).toBe('Saved');
    expect(draft()).toBeNull();
  });

  it('joins that version from a list that doesn’t hold the save yet', async () => {
    leaveLostSave();
    readAgain();
    const [, build, first] = library.map(({ body_markdown: _, ...version }) => version).reverse();
    vi.mocked(listVersions).mockResolvedValue([build, first]);
    render(<StrictMode>{session()}</StrictMode>);
    fakeClock();
    await settle();
    expect(textOf(openEditorNow())).toBe(BOTH);
    expect(clashShows()).toBe(0);
  });

  it('opens at once, and joins that version when the list arrives', async () => {
    leaveLostSave();
    readAgain();
    failing.list = true;
    render(session());
    fakeClock();
    await settle();
    const view = openEditorNow();
    expect(textOf(view)).toBe(MINE);
    expect(title()).toBe('Saved');
    expect(draft()).toMatchObject({ baseVersion: 3, text: MINE, race: 2 });
    /* What the user types waits for that version too. */
    append(view, 'More.\n');
    await pause(IDLE);
    expect(saves).toEqual([]);
    failing.list = false;
    await press('Retry');
    await settle();
    expect(textOf(view)).toBe(BOTH + 'More.\n');
    await pause(IDLE);
    expect(saves).toEqual([{ base: 3, body: BOTH + 'More.\n' }]);
  });

  it('clashes with a version it raced that changed the same paragraph', async () => {
    leaveLostSave(REWORDED);
    readAgain();
    render(session());
    await openEditor();
    await waitFor(() => expect(clashShows()).toBe(1));
    expect(notices()).toBe('');
    expect(draft()).toMatchObject({ baseVersion: 3, text: MINE, clash: { version: 2 } });
  });

  it('joins nothing when no version came between', async () => {
    storeDraft(MINE);
    store(MINE, YOU, 1);
    readAgain();
    render(session());
    fakeClock();
    await settle();
    await pause(IDLE);
    expect(textOf(openEditorNow())).toBe(MINE);
    expect(title()).toBe('Saved');
    expect(draft()).toBeNull();
    expect(saves).toEqual([]);
  });

  it('joins nothing on a page with no draft left', async () => {
    leaveLostSave();
    clearPageDraft(page.page_id);
    readAgain();
    render(session());
    fakeClock();
    await settle();
    await pause(IDLE);
    expect(textOf(openEditorNow())).toBe(MINE);
    expect(saves).toEqual([]);
  });

  it('keeps the draft for the next edit when a to-do’s Start finds the save first', async () => {
    leaveLostSave();
    expect(await saveOpenPageEdit(page.page_id)).toBe(true);
    expect(draft()).toMatchObject({ baseVersion: 1, text: MINE });
    readAgain();
    render(session());
    await waitFor(() => expect(textOf(openEditorNow())).toBe(BOTH));
  });

  it('is found by an edit that opened on the page from before it, whose line then goes', async () => {
    storeDraft(MINE);
    const { rerender } = render(session());
    await openEditor();
    expect(notices()).toMatch(/^Unsaved draft restored from/);
    fakeClock();
    store(TWO, BUILD, 1);
    store(MINE, YOU, 1);
    rerender(session());
    await settle();
    expect(notices()).toBe('');
    expect(textOf(openEditorNow())).toBe(BOTH);
    await pause(IDLE);
    expect(saves).toEqual([{ base: 3, body: BOTH }]);
  });

  it('never clashes with what the user typed in the next edit before it landed', async () => {
    storeDraft(MINE);
    const { rerender } = render(session());
    const view = await openEditor();
    fakeClock();
    replace(view, 'throws twice.', 'throws three times.');
    store(TWO, BUILD, 1);
    store(MINE, YOU, 1);
    rerender(session());
    await settle();
    expect(clashShows()).toBe(0);
    await pause(IDLE);
    expect(saves).toEqual([{ base: 3, body: TWO.replace('throws.', 'throws three times.') }]);
  });

  it('saves the version that joined the restored draft before it landed over that one', async () => {
    storeDraft(MINE);
    const { rerender } = render(session());
    const view = await openEditor();
    fakeClock();
    store(TWO, BUILD, 1);
    rerender(session());
    await settle();
    expect(textOf(view)).toBe(BOTH);
    expect(notices()).toMatch(/^Unsaved draft restored from/);
    const landed = Date.now();
    store(MINE, YOU, 1);
    rerender(session());
    await settle();
    expect(notices()).toBe('');
    expect(title()).toBe('Saving…');
    expect(draft()).toMatchObject({ baseVersion: 3, text: BOTH });
    expect(draft()!.savedAt).toBeGreaterThan(landed - 10_000);
    await pause(IDLE);
    expect(saves).toEqual([{ base: 3, body: BOTH }]);
  });
});

describe('a save whose answer never came, after a read that failed', () => {
  it('takes the line about the failed read away once it is found to be that save', async () => {
    const { rerender } = render(session());
    const view = await openEditor();
    fakeClock();
    nextSave = 'lostAfter';
    replace(view, 'throws.', 'throws twice.');
    await pause(IDLE);
    failing.versions = [2];
    rerender(session());
    await settle();
    expect(notices()).toMatch(/^Couldn't load the versions to merge\./);
    failing.versions = [];
    await press('Retry');
    await settle();
    expect(notices()).toBe('');
    expect(title()).toBe('Saved');
    expect(saves).toHaveLength(1);
  });

  it('has the Retry of that line alone when the version list can’t be read, since a save is held', async () => {
    const { rerender } = render(session());
    const view = await openEditor();
    fakeClock();
    nextSave = 'lostAfter';
    replace(view, 'throws.', 'throws twice.');
    await pause(IDLE);
    failing.list = true;
    rerender(session());
    await settle();
    expect(title()).toMatch(/^Not saved: Cowork can’t reach the Library/);
    expect(within(screen.getByTestId('notices')).getByRole('button', { name: 'Retry' })).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'Retry' })).toHaveLength(1);
  });

  it('has no Retry beside a newer version that waits for the editor to show', async () => {
    const { rerender } = render(session({ covered: true }));
    const view = await openEditor();
    fakeClock();
    nextSave = 'lostAfter';
    replace(view, 'throws.', 'throws twice.');
    await pause(IDLE);
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
    store(MINE + 'Then report.\n', BUILD);
    rerender(session({ covered: true }));
    await settle();
    expect(title()).toMatch(/^Not saved: Cowork can’t reach the Library/);
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
  });
});

describe('a page with nothing to save', () => {
  it('takes the newer version in the same document, with the caret and the undo steps kept', async () => {
    const { rerender } = render(session());
    const view = await openEditor();
    fakeClock();
    append(view, 'Mine.\n');
    await pause(IDLE);
    act(() => view.dispatch({ selection: { anchor: textOf(view).indexOf('parser') } }));
    store(TWO + 'Mine.\n', BUILD);
    rerender(session());
    await settle();
    expect(EditorView.findFromDOM(screen.getByRole('textbox', { name: 'Markdown' }))).toBe(view);
    expect(textOf(view)).toBe(TWO + 'Mine.\n');
    expect(view.state.selection.main.head).toBe(textOf(view).indexOf('parser'));
    expect(title()).toBe('Saved');
    pressUndo(view);
    expect(textOf(view)).toBe(TWO);
    expect(saves).toHaveLength(1);
  });

  it('keeps the words the user saved when the version was built on one from before that save', async () => {
    const { rerender } = render(session());
    const view = await openEditor();
    fakeClock();
    replace(view, 'throws.', 'throws twice.');
    await pause(IDLE);
    expect(title()).toBe('Saved');
    store(TWO, BUILD, 1);
    rerender(session());
    await settle();
    expect(textOf(view)).toBe(BOTH);
    await pause(IDLE);
    expect(saves[1]).toEqual({ base: 3, body: BOTH });
  });

  it('keeps the words the user saved before the page was opened too, as the version list names that save', async () => {
    store(MINE, YOU);
    readAgain();
    const { rerender } = render(session());
    const view = await openEditor();
    fakeClock();
    store(TWO, BUILD, 1);
    rerender(session());
    await settle();
    expect(textOf(view)).toBe(BOTH);
    await pause(IDLE);
    expect(saves).toEqual([{ base: 3, body: BOTH }]);
  });

  it('shows the newest version as it is when it opens on one that lacks a save of the user’s, and writes nothing', async () => {
    store(MINE, YOU);
    store(TWO, BUILD, 1);
    readAgain();
    render(session());
    const view = await openEditor();
    fakeClock();
    await settle();
    await pause(5 * IDLE);
    expect(textOf(view)).toBe(TWO);
    expect(title()).toBe('Saved');
    expect(saves).toEqual([]);
  });

  it('takes a version whole that was built on an older one with no save of the user’s since', async () => {
    store(TWO, BUILD);
    page = { ...page, version: 2, head_version: 2, body_markdown: TWO };
    const { rerender } = render(session());
    const view = await openEditor();
    store(ONE + 'From the first.\n', BUILD, 1);
    rerender(session());
    await waitFor(() => expect(textOf(view)).toBe(ONE + 'From the first.\n'));
    expect(title()).toBe('Saved');
    expect(clashShows()).toBe(0);
  });

  it('holds nothing of the versions before one it took whole, so a later version brings theirs back', async () => {
    const { rerender } = render(session());
    const view = await openEditor();
    store(TWO, BUILD);
    rerender(session());
    await waitFor(() => expect(textOf(view)).toBe(TWO));
    store('Intro.\n\n' + ONE, BUILD, 1);
    rerender(session());
    await waitFor(() => expect(textOf(view)).toBe('Intro.\n\n' + ONE));
    fakeClock();
    replace(view, 'throws.', 'throws twice.');
    store(TWO + 'Then report.\n', BUILD, 2);
    rerender(session());
    await settle();
    expect(textOf(view)).toBe('Intro.\n\n' + BOTH + 'Then report.\n');
  });

  it('takes the page as last read when the version list can’t be read', async () => {
    const { rerender } = render(session());
    const view = await openEditor();
    failing.list = true;
    failing.versions = [2];
    store(TWO, BUILD);
    rerender(session({ latest: { ...page, version: 2, head_version: 2, body_markdown: TWO } }));
    await waitFor(() => expect(textOf(view)).toBe(TWO));
    expect(notices()).toBe('');
    expect(title()).toBe('Saved');
  });


  it('waits for the version list when its text is a save of the user’s, since only the list says what the version lacks', async () => {
    const { rerender } = render(session());
    const view = await openEditor();
    fakeClock();
    replace(view, 'throws.', 'throws twice.');
    await pause(IDLE);
    failing.list = true;
    store(TWO, BUILD, 1);
    rerender(session({ latest: { ...page, version: 3, head_version: 3, body_markdown: TWO } }));
    await settle();
    expect(textOf(view)).toBe(MINE);
    expect(notices()).toMatch(/^Couldn't load the versions to merge\./);
    failing.list = false;
    await press('Retry');
    await settle();
    expect(textOf(view)).toBe(BOTH);
    await pause(IDLE);
    expect(saves[1]).toEqual({ base: 3, body: BOTH });
  });

  it('takes a version whole that names no version it was built on, also right after a save', async () => {
    const { rerender } = render(session());
    const view = await openEditor();
    fakeClock();
    replace(view, 'throws.', 'throws twice.');
    await pause(IDLE);
    expect(title()).toBe('Saved');
    library.push({ ...head(), version: 3, base_version: null, body_markdown: TWO, actor: BUILD });
    rerender(session());
    await settle();
    expect(textOf(view)).toBe(TWO);
    expect(clashShows()).toBe(0);
    expect(title()).toBe('Saved');
  });

  it('takes a version whole when the user’s last save came before the one it was built on', async () => {
    const { rerender } = render(session());
    const view = await openEditor();
    fakeClock();
    replace(view, 'throws.', 'throws twice.');
    await pause(IDLE);
    store(BOTH, BUILD);
    store(BOTH + 'Fourth.\n', BUILD);
    rerender(session());
    await settle();
    expect(textOf(view)).toBe(BOTH + 'Fourth.\n');
    store(BOTH + 'From the third.\n', BUILD, 3);
    rerender(session());
    await settle();
    expect(textOf(view)).toBe(BOTH + 'From the third.\n');
    expect(title()).toBe('Saved');
  });

  it('takes the page as last read before the connection is back', async () => {
    const { rerender } = render(session({ connected: false }));
    const view = await openEditor();
    store(TWO, BUILD);
    failing.list = true;
    failing.versions = [2];
    rerender(session({ connected: false, latest: { ...page, version: 2, head_version: 2, body_markdown: TWO } }));
    await waitFor(() => expect(textOf(view)).toBe(TWO));
  });

  it('takes the page once it is read again when no version can be read', async () => {
    const { rerender } = render(session());
    const view = await openEditor();
    failing.list = true;
    failing.versions = [2];
    store(TWO, BUILD);
    rerender(session());
    await waitFor(() => expect(notices()).toMatch(/^Couldn't load the versions to merge\./));
    rerender(session({ latest: { ...page, version: 2, head_version: 2, body_markdown: TWO } }));
    await waitFor(() => expect(textOf(view)).toBe(TWO));
    expect(notices()).toBe('');
  });

  it('takes the version by itself when the version list can’t be read', async () => {
    const { rerender } = render(session());
    const view = await openEditor();
    failing.list = true;
    store(TWO, BUILD);
    rerender(session());
    await waitFor(() => expect(textOf(view)).toBe(TWO));
    expect(notices()).toBe('');
  });
});

describe('a version that can’t be read', () => {
  it('gives the text the focus as Retry is pressed, since its line goes with the press', async () => {
    const { rerender } = render(session());
    await openEditor();
    store(TWO, BUILD);
    failing.versions = [2];
    rerender(session());
    await waitFor(() => expect(notices()).toMatch(/^Couldn't load the versions to merge\./));
    const focus = spyEditorFocus();
    await press('Retry');
    expect(focus).toHaveBeenCalledTimes(1);
  });

  it.each<[string, (rerender: (ui: ReturnType<typeof session>) => void) => Promise<void>]>([
    ['on Retry', () => press('Retry')],
    ['when the connection is back', async rerender => {
      rerender(session({ connected: false }));
      await settle();
      rerender(session());
    }],
    ['when the version list is read again', async () => { act(() => { window.dispatchEvent(new FocusEvent('focus')); }); }],
  ])('is named with Retry, holds the save, and joins %s', async (_, again) => {
    const { rerender } = render(session());
    const view = await openEditor();
    fakeClock();
    replace(view, 'throws.', 'throws twice.');
    store(TWO, BUILD);
    failing.versions = [2];
    rerender(session());
    await settle();
    expect(notices()).toMatch(/^Couldn't load the versions to merge\. Try again\./);
    expect(title()).toBe('Not saved: a newer version is available');
    await pause(5 * IDLE);
    expect(saves).toEqual([]);
    failing.versions = [];
    await again(rerender);
    await settle();
    expect(textOf(view)).toBe(BOTH);
    expect(notices()).toBe('');
    await pause(IDLE);
    expect(saves).toEqual([{ base: 2, body: BOTH }]);
  });


  it('has a draft wait for the version list too, though the page was read', async () => {
    const { rerender } = render(session());
    const view = await openEditor();
    fakeClock();
    replace(view, 'throws.', 'throws twice.');
    failing.list = true;
    store(TWO, BUILD);
    const latest = { ...page, version: 2, head_version: 2, body_markdown: TWO };
    rerender(session({ latest }));
    await settle();
    expect(textOf(view)).toBe(MINE);
    expect(notices()).toMatch(/^Couldn't load the versions to merge\./);
    failing.list = false;
    await press('Retry');
    await settle();
    expect(textOf(view)).toBe(BOTH);
  });

  it('clashes as a whole page when nothing says what it was built on', async () => {
    const { rerender } = render(session());
    const view = await openEditor();
    fakeClock();
    replace(view, 'throws.', 'throws twice.');
    library.push({ ...head(), version: 2, base_version: null, body_markdown: TWO });
    rerender(session());
    await settle();
    expect(clashShows()).toBe(1);
    expect(textOf(view)).toBe(MINE);
    await press('Use Build’s');
    expect(textOf(view)).toBe(TWO);
  });
});

describe('a page that doesn’t show its editor', () => {
  it.each<[string, Shown]>([
    ['in a hidden view', { visible: false }],
    ['under a diff of the page’s own', { covered: true }],
  ])('waits with a newer version %s, sends nothing meanwhile, and joins it as the editor is back', async (_, away) => {
    const { rerender } = render(session());
    const view = await openEditor();
    fakeClock();
    replace(view, 'throws.', 'throws twice.');
    rerender(session(away));
    store(TWO, BUILD);
    rerender(session(away));
    await settle();
    await pause(5 * IDLE);
    expect(textOf(view)).toBe(MINE);
    expect(saves).toEqual([]);
    expect(notices()).toBe('');
    rerender(session());
    await settle();
    expect(textOf(view)).toBe(BOTH);
    await pause(IDLE);
    expect(saves).toEqual([{ base: 2, body: BOTH }]);
  });

  it('drops a join whose page hides while its versions load, and joins once it shows again', async () => {
    const { rerender } = render(session());
    const view = await openEditor();
    const read = held();
    replace(view, 'throws.', 'throws twice.');
    store(TWO, BUILD);
    waits.version = read.wait;
    rerender(session());
    await settle();
    rerender(session({ visible: false }));
    await read.release();
    await settle();
    expect(textOf(view)).toBe(MINE);
    expect(notices()).toBe('');
    rerender(session());
    await waitFor(() => expect(textOf(view)).toBe(BOTH));
  });

  it('waits with it while the clash’s diff stands in the editor’s place', async () => {
    const { view, rerender } = await openClash();
    await press('Show diff');
    await settle();
    store(THEIRS + 'Then report.\n', BUILD);
    rerender(session());
    await settle();
    expect(textOf(view)).toBe(BOTH);
    await press('Back to the draft');
    await settle();
    expect(textOf(view)).toBe(BOTH + 'Then report.\n');
  });


  it('stops reading the version as it closes', async () => {
    const { rerender, unmount } = render(session());
    await openEditor();
    store(TWO, BUILD);
    waits.version = held().wait;
    rerender(session());
    await settle();
    const [[, , signal]] = vi.mocked(readVersion).mock.calls;
    expect(signal.aborted).toBe(false);
    unmount();
    expect(signal.aborted).toBe(true);
  });

  it('takes no version, and leaves its clash, once another view has the edit', async () => {
    const { view, rerender } = await openClash();
    replace(view, 'throws twice.', 'throws.');
    act(() => { finishPageEdit(page.page_id); });
    const left = textOf(view);
    await pause(IDLE);
    store(THEIRS + 'Then report.\n', BUILD);
    rerender(session());
    await settle();
    expect(textOf(view)).toBe(left);
    expect(draft()).toMatchObject({ baseVersion: 2, clash: { version: 2 } });
  });
});

describe('a save the user asks for', () => {
  it.each<[string, (edit: PageEditHandle) => Promise<unknown>]>([
    ['Cmd-S', edit => edit.save()],
    ['Archive', edit => edit.saveBeforeArchive()],
    ['a to-do’s Start', () => saveOpenPageEdit(page.page_id)],
    ['the tray', () => storeOpenPageEdit(page.page_id)],
  ])('waits for the version that is joining and then goes out at once, by %s', async (_, send) => {
    let handle: PageEditHandle | null = null;
    const given: Shown = { handle: ref => { if (ref) handle = ref; } };
    const { rerender } = render(session(given));
    const view = await openEditor();
    const read = held();
    fakeClock();
    replace(view, 'throws.', 'throws twice.');
    store(TWO, BUILD);
    waits.version = read.wait;
    rerender(session(given));
    await settle();
    let sent: Promise<unknown> = Promise.resolve();
    act(() => { sent = send(handle!); });
    await settle();
    expect(saves).toEqual([]);
    await read.release();
    await act(async () => { await sent; });
    expect(saves).toEqual([{ base: 2, body: BOTH }]);
  });

  /* A save the user asked for, and what Build saves before its answer comes. */
  async function saveWhile<T>(send: () => Promise<T>, body: string, from: number, given: Shown = {}): Promise<T> {
    const { rerender } = render(session());
    const view = await openEditor();
    fakeClock();
    const answer = held();
    waits.save = answer.wait;
    replace(view, 'throws.', 'throws twice.');
    let sent!: Promise<T>;
    act(() => { sent = send(); });
    await settle();
    expect(saves).toEqual([{ base: 1, body: MINE }]);
    store(body, BUILD, from);
    rerender(session(given));
    await settle();
    await answer.release();
    return act(() => sent);
  }

  it('joins a version that arrived during the save and lacks its words, and saves both', async () => {
    const stored = await saveWhile(() => storeOpenPageEdit(page.page_id), TWO, 1);
    expect(stored).toMatchObject({ save: 'saved', stored: { version: 4, body: BOTH } });
    expect(saves[1]).toEqual({ base: 3, body: BOTH });
  });

  it('answers that a newer version waits when that one can’t join, as on a hidden page', async () => {
    const stored = await saveWhile(() => storeOpenPageEdit(page.page_id), TWO, 1, { visible: false });
    expect(stored).toMatchObject({ save: 'newer' });
    expect(saves).toHaveLength(1);
  });

  it('answers that the words are saved when the version that waits was built on them', async () => {
    const stored = await saveWhile(() => storeOpenPageEdit(page.page_id), BOTH, 2, { visible: false });
    expect(stored).toMatchObject({ save: 'saved' });
    expect(saves).toHaveLength(1);
  });

  it('has a to-do’s Start read both texts, or answer false', async () => {
    expect(await saveWhile(() => saveOpenPageEdit(page.page_id), TWO, 1)).toBe(true);
    expect(head().body_markdown).toBe(BOTH);
  });

  /* The page opens on the user's save, as after a restart, and Build saves
     while the version list can't be read. */
  async function savesUnlisted(body: string, from: number) {
    store(MINE, YOU);
    readAgain();
    const { rerender } = render(session());
    await openEditor();
    failing.list = true;
    store(body, BUILD, from);
    rerender(session({ visible: false }));
    await settle();
    return { list: async () => {
      failing.list = false;
      rerender(session({ visible: false, connected: false }));
      rerender(session({ visible: false }));
      await settle();
    } };
  }

  async function answers() {
    let saved: boolean | null = null;
    let stored: StoredEdit | null = null;
    await act(async () => {
      stored = await storeOpenPageEdit(page.page_id);
      saved = await saveOpenPageEdit(page.page_id);
    });
    return { saved, stored };
  }

  it('answers that a newer version waits while the version list doesn’t hold that one yet', async () => {
    const { list } = await savesUnlisted(BOTH, 2);
    expect(await answers()).toMatchObject({ saved: false, stored: { save: 'newer' } });
    await list();
    expect(await answers()).toMatchObject({ saved: true, stored: { save: 'saved' } });
    expect(saves).toEqual([]);
  });

  it('goes on answering so when the list says that version lacks the user’s save', async () => {
    const { list } = await savesUnlisted(TWO, 1);
    expect(await answers()).toMatchObject({ saved: false, stored: { save: 'newer' } });
    await list();
    expect(await answers()).toMatchObject({ saved: false, stored: { save: 'newer' } });
  });

  it('has a to-do’s Start answer false while the page lacks the words of its save', async () => {
    expect(await saveWhile(() => saveOpenPageEdit(page.page_id), TWO, 1, { visible: false })).toBe(false);
    expect(head().body_markdown).toBe(TWO);
  });

  it('answers true once the draft is on the page', async () => {
    const { rerender } = render(session());
    const view = await openEditor();
    replace(view, 'throws.', 'throws twice.');
    store(TWO, BUILD);
    rerender(session());
    let saved: boolean | null = null;
    await act(async () => { saved = await saveOpenPageEdit(page.page_id); });
    expect(saved).toBe(true);
    expect(head().body_markdown).toBe(BOTH);
  });
});

describe('a restored draft', () => {
  it('takes a newer version in without a save, and keeps its line and Discard', async () => {
    storeDraft(MINE);
    store(TWO, BUILD);
    page = { ...page, version: 2, head_version: 2, body_markdown: TWO };
    const { unmount } = render(session());
    const view = await openEditor();
    await waitFor(() => expect(textOf(view)).toBe(BOTH));
    expect(notices()).toMatch(/^Unsaved draft restored from .*Discard$/);
    expect(title()).toBe('Unsaved changes');
    fakeClock();
    await pause(5 * IDLE);
    unmount();
    await pause(IDLE);
    expect(saves).toEqual([]);
    expect(draft()).toMatchObject({ text: MINE, baseVersion: 1 });
  });

  it('is saved with the joined version on the user’s first edit', async () => {
    storeDraft(MINE);
    store(TWO, BUILD);
    page = { ...page, version: 2, head_version: 2, body_markdown: TWO };
    render(session());
    const view = await openEditor();
    await waitFor(() => expect(textOf(view)).toBe(BOTH));
    fakeClock();
    append(view, 'More.\n');
    expect(notices()).toBe('');
    await pause(IDLE);
    expect(saves).toEqual([{ base: 2, body: BOTH + 'More.\n' }]);
  });

  it('goes with its line when the newer version holds its text', async () => {
    storeDraft(MINE);
    store(BOTH, BUILD);
    store(BOTH + 'More.\n', BUILD);
    page = { ...page, version: 3, head_version: 3, body_markdown: BOTH + 'More.\n' };
    render(session());
    const view = await openEditor();
    await waitFor(() => expect(textOf(view)).toBe(BOTH + 'More.\n'));
    expect(notices()).toBe('');
    expect(title()).toBe('Saved');
    expect(draft()).toBeNull();
  });

  it('goes with its line when a version arrives that is the same text', async () => {
    storeDraft(MINE);
    const { rerender } = render(session());
    await openEditor();
    expect(notices()).toMatch(/^Unsaved draft restored from/);
    store(MINE, BUILD);
    rerender(session());
    await waitFor(() => expect(notices()).toBe(''));
    expect(draft()).toBeNull();
    expect(title()).toBe('Saved');
  });

  it('is no page with nothing to save, so a version that names no older one clashes with it', async () => {
    storeDraft(MINE);
    const { rerender } = render(session());
    const view = await openEditor();
    library.push({ ...head(), version: 2, base_version: null, body_markdown: TWO });
    rerender(session());
    await waitFor(() => expect(clashShows()).toBe(1));
    expect(textOf(view)).toBe(MINE);
  });

  /* The stored draft stays as it was until the user edits it, so only the
     open edit knows of the clash. */
  it('says that a clash is why its save doesn’t go, though the stored draft doesn’t name the clash', async () => {
    storeDraft(MINE);
    store(THEIRS, BUILD);
    page = { ...page, version: 2, head_version: 2, body_markdown: THEIRS };
    render(session({ story: true }));
    await openEditor();
    await waitFor(() => expect(clashShows()).toBe(1));
    let saved: boolean | null = null;
    let stored: StoredEdit | null = null;
    await act(async () => {
      saved = await saveOpenPageEdit(page.page_id);
      stored = await storeOpenPageEdit(page.page_id);
    });
    expect(draft()?.clash).toBeUndefined();
    expect(saved).toBe(false);
    expect(stored).toMatchObject({ save: 'clash' });
    expect(hasOpenClash(page.page_id)).toBe(true);
    expect(saves).toEqual([]);
  });

  it('opens again with its clash, which holds every save until one text is chosen', async () => {
    const first = await openClash();
    first.unmount();
    vi.useRealTimers();
    expect(saves).toEqual([]);
    page = { ...page, version: 2, head_version: 2, body_markdown: THEIRS };
    render(<StrictMode>{session()}</StrictMode>);
    const view = await openEditor();
    await waitFor(() => expect(clashShows()).toBe(1));
    expect(textOf(view)).toBe(BOTH);
    expect(title()).toBe('Not saved: waits on the clash');
    expect(notices()).toMatch(/^Unsaved draft restored from .*Discard$/);
    fakeClock();
    await pause(5 * IDLE);
    expect(saves).toEqual([]);
    await press('Keep yours');
    expect(notices()).toBe('');
    await pause(IDLE);
    expect(saves).toEqual([{ base: 2, body: BOTH }]);
  });

  it('is the user’s own once one text is chosen, so it no longer keeps a version apart', async () => {
    const first = await openClash();
    first.unmount();
    vi.useRealTimers();
    page = { ...page, version: 2, head_version: 2, body_markdown: THEIRS };
    const { rerender } = render(session());
    const view = await openEditor();
    await waitFor(() => expect(clashShows()).toBe(1));
    fakeClock();
    await press('Keep yours');
    await pause(IDLE);
    expect(title()).toBe('Saved');
    library.push({ ...head(), version: 4, base_version: null, body_markdown: ONE, actor: BUILD });
    rerender(session());
    await settle();
    expect(textOf(view)).toBe(ONE);
    expect(clashShows()).toBe(0);
  });

  it('keeps its line and Discard on a User story while it waits on a clash', async () => {
    const first = await openClash();
    first.unmount();
    page = { ...page, version: 2, head_version: 2, body_markdown: THEIRS };
    render(session({ story: true }));
    await settle();
    expect(clashShows()).toBe(1);
    await pause(2 * DRAFT_IDLE_MS);
    expect(notices()).toMatch(/^Unsaved draft restored from .*Discard$/);
    expect(saves).toEqual([]);
  });

  it('goes with its line when the page’s newest version holds it while the clash’s diff shows', async () => {
    const first = await openClash();
    first.unmount();
    vi.useRealTimers();
    page = { ...page, version: 2, head_version: 2, body_markdown: THEIRS };
    render(session());
    await openEditor();
    await waitFor(() => expect(clashShows()).toBe(1));
    await press('Show diff');
    await screen.findByRole('button', { name: 'Back to the draft' });
    store(BOTH, YOU);
    let saved = false;
    await act(async () => { saved = await saveOpenPageEdit(page.page_id); });
    expect(saved).toBe(true);
    expect(notices()).toBe('');
    expect(draft()).toBeNull();
  });

  it.each<[string, { clash?: StoredClash; race?: number }]>([
    ['clash', { clash: { version: 2, parts: [{ theirs: { from: 3, to: 3 }, base: 'The parser throws.\n' }] } }],
    ['race', { race: 1 }],
  ])('is no draft when a newer version of the page holds its text, whatever %s was stored with it', async (_, waitsOn) => {
    store(THEIRS, BUILD);
    store(BOTH, YOU);
    page = { ...page, version: 3, head_version: 3, body_markdown: BOTH };
    storeDraft(BOTH, { baseVersion: 2, ...waitsOn });
    render(session());
    const view = await openEditor();
    fakeClock();
    await settle();
    expect(clashShows()).toBe(0);
    expect(title()).toBe('Saved');
    append(view, 'More.\n');
    await pause(IDLE);
    expect(saves).toEqual([{ base: 3, body: BOTH + 'More.\n' }]);
  });

  /* The user's save made version 3 from 1, over Build's version 2. */
  function storeRace(text: string, theirs = TWO) {
    store(theirs, BUILD, 1);
    store(MINE, YOU, 1);
    storeDraft(text, { baseVersion: 3, race: 2 });
  }

  it('is no unsaved draft when its base holds its text, so the version that save raced joins with no line', async () => {
    storeRace(MINE);
    readAgain();
    render(session());
    expect(notices()).toBe('');
    fakeClock();
    await settle();
    expect(textOf(openEditorNow())).toBe(BOTH);
    expect(notices()).toBe('');
    expect(title()).toBe('Saving…');
    await pause(IDLE);
    expect(saves).toEqual([{ base: 3, body: BOTH }]);
    expect(draft()).toBeNull();
  });

  it('is none on a page that moved on since either, and takes both versions in', async () => {
    storeRace(MINE);
    store(MINE + 'Then report.\n', BUILD);
    readAgain();
    render(session());
    fakeClock();
    await settle();
    expect(textOf(openEditorNow())).toBe(BOTH + 'Then report.\n');
    expect(notices()).toBe('');
    await pause(IDLE);
    expect(saves).toEqual([{ base: 4, body: BOTH + 'Then report.\n' }]);
  });

  it('writes nothing when the version its save raced has nothing it lacks', async () => {
    storeRace(MINE, MINE);
    readAgain();
    render(session());
    fakeClock();
    await settle();
    await pause(5 * IDLE);
    expect(saves).toEqual([]);
    expect(draft()).toBeNull();
    expect(title()).toBe('Saved');
  });

  it('keeps its line and Discard when the user typed since the save that raced', async () => {
    storeRace(MINE + 'More.\n');
    store(MINE + 'Then report.\n', BUILD);
    readAgain();
    render(session());
    fakeClock();
    await settle();
    expect(notices()).toMatch(/^Unsaved draft restored from .*Discard$/);
    await pause(5 * IDLE);
    expect(saves).toEqual([]);
  });

  it('keeps its line when the version it stands on can’t be read, so nothing says that its text is saved', async () => {
    storeRace(MINE);
    store(MINE + 'Then report.\n', BUILD);
    readAgain();
    failing.versions = [3];
    render(session());
    fakeClock();
    await settle();
    expect(notices()).toMatch(/^Unsaved draft restored from .*Discard/);
    await pause(5 * IDLE);
    expect(saves).toEqual([]);
  });

  it('shows its own clash first, and then takes in the version saved since', async () => {
    const first = await openClash();
    first.unmount();
    vi.useRealTimers();
    store(THEIRS + 'Then report.\n', BUILD);
    page = { ...page, version: 3, head_version: 3, body_markdown: THEIRS + 'Then report.\n' };
    render(session());
    const view = await openEditor();
    await waitFor(() => expect(textOf(view)).toBe(BOTH + 'Then report.\n'));
    expect(clashShows()).toBe(1);
    expect(base()).toBe('3');
  });

  it.each<[string, { clash: StoredClash; baseVersion?: number; opened?: number }]>([
    ['can’t be read', { clash: 'damaged' }],
    ['can’t be read and the page has moved on since', { clash: 'damaged', baseVersion: 1 }],
    ['can’t be read and the window knows only an older version of the page', { clash: 'damaged', opened: 1 }],
    ['names lines its version doesn’t have', { clash: { version: 2, parts: [{ theirs: { from: 90, to: 91 }, base: 'x' }] } }],
  ])('opens as one clash over the whole page when its stored clash %s', async (_, { clash, baseVersion = 2, opened = 2 }) => {
    store(THEIRS, BUILD);
    if (opened === 2) page = { ...page, version: 2, head_version: 2, body_markdown: THEIRS };
    storeDraft(BOTH, { baseVersion, clash });
    render(session({ known: opened }));
    const view = await openEditor();
    await waitFor(() => expect(clashShows()).toBe(1));
    expect(textOf(view)).toBe(BOTH);
    fakeClock();
    append(view, 'More.\n');
    await pause(5 * IDLE);
    expect(saves).toEqual([]);
    expect(clashShows()).toBe(1);
    expect(textOf(view)).toBe(BOTH + 'More.\n');
    await press('Use Build’s');
    expect(textOf(view)).toBe(THEIRS);
  });

  it('tells a screen reader of its damaged clash, also while the page can’t be read to show it', async () => {
    store(THEIRS, BUILD);
    page = { ...page, version: 2, head_version: 2, body_markdown: THEIRS };
    storeDraft(BOTH, { clash: 'damaged' });
    failing.versions = [1, 2];
    failing.list = true;
    render(session());
    await openEditor();
    await waitFor(() => expect(notices()).toMatch(/Couldn't load the versions to merge\./));
    expect(clashShows()).toBe(0);
    expect(title()).toBe('Not saved: waits on the clash');
    expect(screen.getByTestId('spoken').textContent)
      .toBe('A newer version changed a paragraph that you also changed. The page isn’t saved until you choose which text stays.');
  });
});

describe('Discard', () => {
  it('opens the page’s text at once when the window holds the newest version, and gives the editor the focus', async () => {
    const focus = spyEditorFocus();
    storeDraft(MINE);
    render(session());
    await openEditor();
    focus.mockClear();
    await press('Discard');
    expect(textOf(await openEditor())).toBe(ONE);
    expect(focus).toHaveBeenCalled();
    expect(readsOf(readVersion)).toEqual([]);
  });

  it('opens the newest version with nothing left to hold or save, and takes a later version in whole', async () => {
    const first = await openClash();
    first.unmount();
    vi.useRealTimers();
    page = { ...page, version: 2, head_version: 2, body_markdown: THEIRS };
    const { rerender } = render(session());
    await openEditor();
    await waitFor(() => expect(clashShows()).toBe(1));
    /* The page moved on, and the window only knows the number. */
    store(THEIRS + 'Then report.\n', YOU);
    rerender(session());
    await settle();
    await press('Discard');
    await waitFor(async () => expect(textOf(await openEditor())).toBe(THEIRS + 'Then report.\n'));
    const view = await openEditor();
    expect(clashShows()).toBe(0);
    expect(notices()).toBe('');
    expect(title()).toBe('Saved');
    expect(draft()).toBeNull();
    expect(base()).toBe('3');
    /* The text is that version's, and no part of it stands for a join. */
    expect(view.contentDOM.querySelector('.library-changed__label')).toBeNull();
    /* Nothing is left of the draft, so a version that names no older one has nothing to clash with. */
    library.push({ ...head(), version: 4, base_version: null, body_markdown: ONE + 'A later one.\n', actor: BUILD });
    rerender(session());
    await waitFor(() => expect(textOf(view)).toBe(ONE + 'A later one.\n'));
    expect(clashShows()).toBe(0);
    fakeClock();
    append(view, 'Mine.\n');
    await pause(IDLE);
    expect(saves).toEqual([{ base: 4, body: ONE + 'A later one.\nMine.\n' }]);
  });

  /* The user's save made version 3 from 1, over Build's version 2, and the
     user typed on. */
  async function openRacedDraft(
    waitsOn: { race?: number; joinedRace?: number; clash?: StoredClash }, { theirs = TWO, text = MINE + 'More.\n' } = {},
  ) {
    store(theirs, BUILD, 1);
    store(MINE, YOU, 1);
    storeDraft(text, { baseVersion: 3, ...waitsOn });
    readAgain();
    const shown = render(session());
    await openEditor();
    fakeClock();
    await settle();
    expect(notices()).toMatch(/^Unsaved draft restored from .*Discard/);
    return shown;
  }

  it('joins the version that the user’s save raced again, and saves both', async () => {
    await openRacedDraft({ race: 2 });
    expect(textOf(openEditorNow())).toBe(BOTH + 'More.\n');
    await press('Discard');
    await settle();
    expect(textOf(openEditorNow())).toBe(BOTH);
    expect(notices()).toBe('');
    await pause(IDLE);
    expect(saves).toEqual([{ base: 3, body: BOTH }]);
  });

  it('holds the user’s saved text until that version can be read', async () => {
    failing.versions = [2];
    await openRacedDraft({ race: 2 });
    await press('Discard');
    await settle();
    expect(textOf(openEditorNow())).toBe(MINE);
    expect(notices()).toMatch(/^Couldn't load the versions to merge\./);
    failing.versions = [];
    await press('Retry');
    await settle();
    expect(textOf(openEditorNow())).toBe(BOTH);
  });

  it('opens the clash with that version again', async () => {
    const parts = [{ theirs: { from: 3, to: 3 }, base: 'The parser throws.\n' }];
    await openRacedDraft({ joinedRace: 2, clash: { version: 2, parts } }, { theirs: REWORDED });
    expect(clashShows()).toBe(1);
    await press('Discard');
    await settle();
    expect(textOf(openEditorNow())).toBe(MINE);
    expect(clashShows()).toBe(1);
    expect(draft()).toMatchObject({ baseVersion: 3, text: MINE, clash: { version: 2 } });
  });

  it('stands when the save it dropped lands later', async () => {
    storeDraft(MINE);
    const { rerender } = render(session());
    await openEditor();
    fakeClock();
    await press('Discard');
    await settle();
    store(MINE, YOU, 1);
    rerender(session());
    await settle();
    expect(textOf(openEditorNow())).toBe(ONE);
    await pause(IDLE);
    expect(saves).toEqual([{ base: 2, body: ONE }]);
  });

  it.each<[string, () => void]>([
    ['an agent brings the page to', () => { store(MINE, BUILD, 1); }],
    ['an edit outside the app brings the page to', () => { store(MINE, OUTSIDE, 1); }],
    ['the user restores', () => {
      store(MINE, YOU, 1);
      library.push({ ...head(), restored_from: 1 });
      library.splice(-2, 1);
    }],
  ])('takes in the same text that %s later', async (_name, write) => {
    storeDraft(MINE);
    const { rerender } = render(session());
    await openEditor();
    fakeClock();
    await press('Discard');
    await settle();
    write();
    rerender(session());
    await settle();
    expect(textOf(openEditorNow())).toBe(MINE);
    await pause(IDLE);
    expect(saves).toEqual([]);
  });

  it('joins that version again after it joined a draft that no save holds yet', async () => {
    await openRacedDraft({ joinedRace: 2 }, { text: BOTH + 'More.\n' });
    await press('Discard');
    await settle();
    expect(textOf(openEditorNow())).toBe(BOTH);
    await pause(IDLE);
    expect(saves).toEqual([{ base: 3, body: BOTH }]);
  });

  it('opens the user’s save as it is once the user dealt with the version it raced', async () => {
    await openRacedDraft({});
    await press('Discard');
    await settle();
    expect(textOf(openEditorNow())).toBe(MINE);
    await pause(IDLE);
    expect(saves).toEqual([]);
    expect(draft()).toBeNull();
  });

  it('leaves out that version when the newest one was built on it', async () => {
    const { rerender } = await openRacedDraft({ race: 2 });
    store(TWO.replace('Retry twice.', 'Retry until it works.'), BUILD, 2);
    rerender(session());
    await settle();
    await press('Discard');
    await settle();
    expect(textOf(openEditorNow())).toBe(TWO.replace('Retry twice.', 'Retry until it works.'));
    expect(clashShows()).toBe(0);
    await pause(IDLE);
    expect(saves).toEqual([]);
    expect(draft()).toBeNull();
  });

  it('opens the text the window holds when the newest version can’t be read', async () => {
    storeDraft(MINE);
    const { rerender } = render(session());
    await openEditor();
    store(TWO, BUILD);
    failing.versions = [2];
    rerender(session());
    await settle();
    await press('Discard');
    await waitFor(async () => expect(textOf(await openEditor())).toBe(ONE));
    expect(draft()).toBeNull();
    expect(saves).toEqual([]);
  });


  it('takes the line about a failed read away once it reads the version', async () => {
    storeDraft(MINE);
    const { rerender } = render(session());
    await openEditor();
    store(TWO, BUILD);
    failing.versions = [2];
    rerender(session());
    await waitFor(() => expect(notices()).toMatch(/Couldn't load the versions to merge\./));
    failing.versions = [];
    await press('Discard');
    await waitFor(async () => expect(textOf(await openEditor())).toBe(TWO));
    expect(notices()).toBe('');
    expect(title()).toBe('Saved');
  });

  it('opens a file that breaks its lines another way, and what the user types there and what joins it later keep that way', async () => {
    const windows = (text: string) => text.replaceAll('\n', '\r\n');
    storeDraft(MINE);
    store(windows(ONE), BUILD);
    failing.versions = [2];
    const { rerender } = render(session());
    await openEditor();
    await waitFor(() => expect(notices()).toMatch(/Couldn't load the versions to merge\./));
    failing.versions = [];
    await press('Discard');
    await waitFor(async () => expect(textOf(await openEditor())).toBe(windows(ONE)));
    const view = await openEditor();
    fakeClock();
    replace(view, 'throws.', 'throws twice.');
    store(windows(TWO), BUILD);
    rerender(session());
    await settle();
    await pause(IDLE);
    expect(saves).toEqual([{ base: 3, body: windows(BOTH) }]);
  });
});

describe('two views of one page', () => {
  it('hands the clash over with the draft, and the first one sends nothing', async () => {
    const left = await openClash();
    vi.useRealTimers();
    page = { ...page, version: 2, head_version: 2, body_markdown: THEIRS };
    render(session());
    await waitFor(() => expect(screen.getAllByRole('textbox', { name: 'Markdown' })).toHaveLength(2));
    left.unmount();
    await waitFor(() => expect(clashShows()).toBe(1));
    expect(textOf(await openEditor())).toBe(BOTH);
    expect(screen.getByTestId('title')).toHaveTextContent('Not saved: waits on the clash');
    await settledPageSaves(page.page_id);
    expect(saves).toEqual([]);
  });
});
