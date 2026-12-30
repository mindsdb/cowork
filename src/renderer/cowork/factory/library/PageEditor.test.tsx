import { Fragment, Profiler, StrictMode } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { EditorView } from '@codemirror/view';
import { afterAll, afterEach, beforeAll, expect, it, onTestFinished, vi } from 'vitest';
import { authFetch } from '../../api';
/* The session loads the editor as its own chunk. Loading it here first keeps
   that load out of each test's wait for the editor. */
import '../../components/markdown/MarkdownEditor';
import '../../components/markdown/livePreviewEditor';
import { changeLocale, currentLocale } from '../../../lib/i18n';
import { host } from '../../../platform/host';
import { ToastProvider } from '../../components/ui/Toast';
import { blurButtonsAfterMouseClick } from '../../lib/clickFocus';
import { dayLabel } from '../inbox/inboxLabels';
import { acceptsFactoryShortcut } from '../keys/factoryKeys';
import { FactoryWorkspace } from '../workspace/FactoryWorkspace';
import { useWorkspaceTabs } from '../workspace/useWorkspaceTabs';
import { onClosingSaveFailure, type ClosingSaveFailure } from './closingSaveFailures';
import { LibraryPage, WorkItemDescription } from './LibraryPage';
import type { ImageEditor } from './imageIntake';
import { hasOpenPageEdit, PageEditSession, saveOpenPageEdit, storeOpenPageEdit, usePageEditBase } from './PageEditor';
import { clearPageDraft, flushPageDrafts, readPageDraft } from './pageDraft';
import type { StatusLine } from './StatusRegion';
import { settledPageSaves } from './usePageSave';
import type {
  PageActor, PageDetail, PageFileState, PageSave, PageSummary, PageVersion, PageVersionDetail, WrittenVersion,
} from './pages';
import { versionListOf } from './versionListFixtures';

vi.mock('../../api', async importOriginal => ({
  ...await importOriginal<typeof import('../../api')>(),
  authFetch: vi.fn(),
  BASE: 'http://localhost/api/v1',
}));
/* A Mermaid drawing loads a frame that happy-dom never answers, so the live
   preview's tests draw its source in its place. */
vi.mock('./mermaid/LibraryMermaid', () => ({
  LibraryMermaid: ({ source }: { source: string }) => <div data-testid="mermaid-drawing">{source}</div>,
}));

const IDLE_MS = 120_000;
/* CodeMirror reads Mod as Cmd on macOS and as Ctrl elsewhere, from the platform it runs on. */
const MAC = /Mac/.test(navigator.platform);
const CREATED = '2026-12-06T20:00:00Z';
const BUILD: PageActor = { kind: 'session', id: 'build-12a' };
/* Fix login's Plan, which writes the work item's note. */
const START: PageActor = { kind: 'session', id: 'start-12' };
const YOU: PageActor = { kind: 'user', id: 'owner' };

/* A work item's note page, which most tests open in the editor. */
const note: PageSummary = {
  page_id: 'note-1', project_id: 'auth', project_name: 'Auth', kind: 'user_story', title: 'Fix login',
  path: 'note/2026-12-06-fix-login-note-1.md', work_item_id: '3f9a1c2e-7b4d-4c1a-9e2f-5a6b7c8d9e0f', work_item_title: 'Fix login',
  writer_session_id: null, writer_flow_agent: null, read_at: null, asked: null, head_version: 5,
  updated_at: CREATED, trashed_at: null, file_missing: false,
};
/* A findings page from Build. */
const findings: PageSummary = {
  ...note, page_id: 'p1', kind: 'findings', title: 'Clock test', path: 'findings/2026-12-06-clock-test-p1.md',
  work_item_id: null, work_item_title: null, writer_session_id: 'build-12a',
  writer_flow_agent: 'build', head_version: 1,
};
/* A second findings page, for a test that needs a page no earlier test in
   this file saved: the window remembers the versions it saved of each page. */
const compared: PageSummary = {
  ...findings, page_id: 'p2', title: 'Clock test, compared', path: 'findings/2026-12-06-clock-test-compared-p2.md',
};
/* Findings pages that two panes show at once. A test that saves takes one no
   earlier test saved. */
const shownTwice = (pageId: string): PageSummary => ({
  ...findings, page_id: pageId, title: 'Clock test, ' + pageId, path: `findings/2026-12-06-clock-test-${pageId}.md`,
});
const twice = shownTwice('p3');
const twiceUnsaved = shownTwice('p4');
const twiceRestored = shownTwice('p5');
const twiceWaiting = shownTwice('p6');
const twiceClaimed = shownTwice('p7');
/* Findings pages for the tests of a page in a hidden tab, in a pane without
   focus, in a workspace pane and with a scrolled reader. */
const hiddenRestored = shownTwice('p8');
const unfocused = shownTwice('p9');
const inTab = shownTwice('p10');
const scrolled = shownTwice('p11');
const diffOverDiff = shownTwice('p12');
/* Findings pages for the tests of a draft under StrictMode, a draft that
   holds the page's text, Cmd-S in a dialog, two waits for one draft, a page
   moved to the other pane and a page visited again. */
const strictRestored = shownTwice('p13');
const savedDraft = shownTwice('p14');
const inDialog = shownTwice('p15');
const twiceLost = shownTwice('p16');
const splitMarks = shownTwice('p17');
const revisited = shownTwice('p18');
/* A findings page with an image in its text, for the test of the image
   across an edit and its save. */
const imaged = shownTwice('p19');
/* A findings page whose tab hides while its draft waits for the idle save. */
const hiddenTyped = shownTwice('p20');
/* Findings pages for the tests of Archive in Edit, Cmd-S with focus
   outside the page, a click on the save text, the page showing again, Edit
   at the reader's place, a closing save that fails, the bar's order, and
   leaving the page by its tab's close button or by Back. */
const trashed = shownTwice('p21');
const reshownByMouse = shownTwice('p22');
const savedFromBody = shownTwice('p23');
const clickedText = shownTwice('p24');
const reshown = shownTwice('p25');
const placed = shownTwice('p26');
const closedFailing = shownTwice('p27');
const handedOver = shownTwice('p28');
const ordered = shownTwice('p29');
const closedTab = shownTwice('p30');
const backedOut = shownTwice('p31');
/* A findings page whose pane's Back holds keyboard focus while the window
   loses focus or a click lands on text. */
const tabKept = shownTwice('p32');
/* A findings page an image is pasted into. */
const pastedInto = shownTwice('p33');
/* A page in Edit in the first pane while the user clicks in the second pane's bar. */
const otherBarClicked = shownTwice('p34');
/* Findings pages whose pasted image is still on its way when Cmd-S saves, as
   the page closes, and as Discard drops a restored draft. */
const pastedThenSaved = shownTwice('p35');
const pastedThenClosed = shownTwice('p36');
const pastedThenReadOnly = shownTwice('p60');
const pastedThenArchived = shownTwice('p61');
const pastedThenSent = shownTwice('p62');
const archivedRecovery = shownTwice('p63');
const pastedThenLanded = shownTwice('p66');
const pastedThenDiscarded = shownTwice('p37');
/* The same for an image dropped on the editor. */
const droppedThenSaved = shownTwice('p43');
const droppedThenClosed = shownTwice('p44');
const droppedThenDiscarded = shownTwice('p45');
/* Findings pages for the tests of the edit view's outline: its headings as
   the text changes, a heading revealed from it, and a diff in the editor's
   place. */
const outlined = shownTwice('p38');
const outlineRevealed = shownTwice('p39');
const outlineUnderDiff = shownTwice('p40');
/* Findings pages for an idle save and a retry from the title row. */
const idleSaved = shownTwice('p41');
const retrySaved = shownTwice('p42');
const retryMerged = shownTwice('p64');
const lostMerged = shownTwice('p65');
const sharedNote: PageSummary = { ...note, page_id: 'note-9', head_version: 1 };
/* A note whose line breaks are mixed, for a merge no earlier test saved. */
const mixedBreaks: PageSummary = { ...note, page_id: 'note-2', path: 'note/2026-12-06-fix-login-note-2.md' };
/* Notes whose pasted or dropped image is still on its way as Merge takes in a newer version. */
const pastedThenMerged: PageSummary = { ...note, page_id: 'note-3', path: 'note/2026-12-06-fix-login-note-3.md' };
const droppedThenMerged: PageSummary = { ...note, page_id: 'note-4', path: 'note/2026-12-06-fix-login-note-4.md' };
/* Work items' notes an image is pasted into or dropped on in their
   description, one whose drop the Library refuses late, and one a to-do's
   Start saves while its drop is on its way. */
const describedPaste: PageSummary = { ...note, page_id: 'note-5', path: 'note/2026-12-06-fix-login-note-5.md' };
const describedDrop: PageSummary = { ...note, page_id: 'note-6', path: 'note/2026-12-06-fix-login-note-6.md' };
const describedRefusal: PageSummary = { ...note, page_id: 'note-7', path: 'note/2026-12-06-fix-login-note-7.md' };
const describedStart: PageSummary = { ...note, page_id: 'note-8', path: 'note/2026-12-06-fix-login-note-8.md' };
/* Findings pages a Library page's live preview opens: one walked and saved
   back, and one a letter is typed into. */
const previewWalked = shownTwice('p46');
const previewTyped = shownTwice('p47');
/* Findings pages for the live preview's image drops on its blocks, a drag
   of text onto a block, a link in a table, image sources the reader
   decodes, an image across a merge, and the front matter gate on a page
   that opens with a rule and on one that opens with YAML. */
const previewDropped = shownTwice('p48');
const previewDragged = shownTwice('p49');
const previewLinked = shownTwice('p50');
const previewSources = shownTwice('p51');
const previewMerged = shownTwice('p52');
const previewRule = shownTwice('p53');
const previewYaml = shownTwice('p54');
/* Findings pages for the live preview's headings as the user types before
   their first word or unmakes them, and for a caret walk the idle save must
   leave alone. */
const previewHeadingTyped = shownTwice('p55');
const previewHeadingsUnmade = shownTwice('p56');
const previewIdleWalk = shownTwice('p57');
/* Findings pages for the tests of the open edit's base, as a place outside the edit reads it. */
const basePublished = shownTwice('p58');
const baseHandedOver = shownTwice('p59');

const NOTE_5 = '# Fix login\n\nThe cookie parser throws.\n\nRetry once.\n';
const NOTE_6 = '# Fix login\n\nThe cookie parser throws on an empty header.\n\nRetry once.\n';
const PAGE_1 = 'Version 1 of the page.\n';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
/* Lets the answers the test released render. */
const settle = () => act(() => new Promise<void>(resolve => { setTimeout(resolve, 0); }));

/* A browser queues selectionchange as a task, but happy-dom fires it as
   the selection changes, inside CodeMirror's update, where the editor's
   listener refuses to update again. A focused editor that moves its caret
   past a hidden mark, as live preview's caret rules do, hits that. The
   document's selectionchange listeners run after the current script here,
   as they do in a browser. */
const queuedSelectionListeners = new WeakMap<EventListenerOrEventListenerObject, EventListener>();
const documentAddListener = document.addEventListener;
const documentRemoveListener = document.removeEventListener;
beforeAll(() => {
  document.addEventListener = function addListener(this: Document, type: string, listener: EventListenerOrEventListenerObject, options?: boolean | AddEventListenerOptions) {
    if (type !== 'selectionchange') return documentAddListener.call(this, type, listener, options);
    const queued: EventListener = event => queueMicrotask(() => {
      if (typeof listener === 'function') listener.call(this, event);
      else listener.handleEvent(event);
    });
    queuedSelectionListeners.set(listener, queued);
    return documentAddListener.call(this, type, queued, options);
  };
  document.removeEventListener = function removeListener(this: Document, type: string, listener: EventListenerOrEventListenerObject, options?: boolean | EventListenerOptions) {
    const queued = type === 'selectionchange' ? queuedSelectionListeners.get(listener) : undefined;
    return documentRemoveListener.call(this, type, queued ?? listener, options);
  };
});
afterAll(() => {
  document.addEventListener = documentAddListener;
  document.removeEventListener = documentRemoveListener;
});

afterEach(async () => {
  vi.useRealTimers();
  /* Closing an editor can save, so it meets this test's sidecar. The check
     for a restored draft on leaving runs a task after the unmount. */
  cleanup();
  await new Promise(resolve => { setTimeout(resolve, 0); });
  for (const page of [
    note, findings, compared, twice, twiceUnsaved, twiceRestored, twiceWaiting, twiceClaimed, hiddenRestored, unfocused,
    inTab, scrolled, diffOverDiff, strictRestored, savedDraft, inDialog, twiceLost, splitMarks, revisited, mixedBreaks,
    imaged, hiddenTyped, trashed, reshownByMouse, savedFromBody, clickedText, reshown, placed, closedFailing, handedOver,
    ordered, idleSaved, retrySaved, retryMerged, lostMerged, sharedNote, closedTab, backedOut, tabKept, pastedInto,
    otherBarClicked, pastedThenSaved, pastedThenClosed,
    pastedThenReadOnly, pastedThenArchived, pastedThenSent, archivedRecovery,
    pastedThenDiscarded, pastedThenMerged, outlined, outlineRevealed, outlineUnderDiff, droppedThenSaved, droppedThenClosed,
    droppedThenDiscarded, droppedThenMerged, describedPaste, describedDrop, describedRefusal, describedStart,
    previewWalked, previewTyped, previewDropped, previewDragged, previewLinked, previewSources, previewMerged, previewRule,
    previewYaml, previewHeadingTyped, previewHeadingsUnmade, previewIdleWalk, basePublished, baseHandedOver,
  ]) clearPageDraft(page.page_id);
  flushPageDrafts();
  localStorage.clear();
  vi.resetAllMocks();
});

interface StoredVersion {
  version: number;
  body: string;
  actor: PageActor;
  /* The version it was saved from, when not the one before it. */
  base?: number | null;
  /* The launch name and the flow agent of a session other than the page's writer. */
  actorName?: string;
  flowAgent?: PageVersion['actor_flow_agent'];
}

function listed(page: PageSummary, stored: StoredVersion): PageVersion {
  return {
    page_id: page.page_id, version: stored.version, sha256: 'sha-' + stored.version,
    base_version: stored.base !== undefined ? stored.base : stored.version > 1 ? stored.version - 1 : null,
    actor: stored.actor, summary: null,
    restored_from: null, created_at: CREATED,
    ...stored.actorName !== undefined && { actor_name: stored.actorName },
    ...stored.flowAgent !== undefined && { actor_flow_agent: stored.flowAgent },
  };
}

function detail(page: PageSummary, stored: StoredVersion): PageVersionDetail {
  return { ...listed(page, stored), body_markdown: stored.body };
}

/* The test's sidecar for one page. */
interface Sidecar {
  versions: StoredVersion[];
  fileState: PageFileState;
  /* Every save the window posted, as the sidecar read it, without its id. */
  saves: Omit<PageSave, 'save_id'>[];
  /* How the next saves fail, in order: a status, or `network` for no answer. */
  failures: (number | 'network')[];
  /* While set, a save waits for it before it answers. */
  saveWait: Promise<void> | null;
  /* While set, a read of the page waits for it before it answers. */
  readWait: Promise<void> | null;
  /* While set, a read of one version waits for it before it answers. */
  versionWait: Promise<void> | null;
  /* The versions whose read answers 500. */
  failedReads: number[];
}

/* The sidecar's page, version list, version and save routes for one page,
   whose versions hold `bodies` in order. A save answers 201 with the version
   it made, which lists the save's base as the version it was saved from, and
   names the head it raced when its base was older. */
function sidecar(page: PageSummary, bodies: string[]): Sidecar {
  const state: Sidecar = {
    versions: bodies.map((body, index) => ({ version: index + 1, body, actor: BUILD })),
    fileState: 'ok',
    saves: [],
    failures: [],
    saveWait: null,
    readWait: null,
    versionWait: null,
    failedReads: [],
  };
  const head = () => state.versions[state.versions.length - 1];
  /* The version each save id made, which a save sent again answers. */
  const madeBy = new Map<string, number>();
  vi.mocked(authFetch).mockImplementation(async (url, options = {}) => {
    /* The page's comments card reads its lists in Read and in Edit. */
    const list = new URL(url).pathname.match(/\/(notes|sends|threads)$/)?.[1];
    if (list && (options.method ?? 'GET') === 'GET') {
      return json(list === 'notes' ? { notes: [], writer: null, coordinator: null, returned: null } : list === 'sends' ? { sends: [] } : []);
    }
    const [, id, versions, number] = new URL(url).pathname.match(/\/pages\/([^/]+)(\/versions(?:\/(\d+))?)?$/) ?? [];
    if (id !== page.page_id) return json({ detail: 'not_found' }, 404);
    if (versions && options.method === 'POST') {
      const { save_id: saveId, ...save }: PageSave = JSON.parse(String(options.body));
      expect(saveId).toMatch(/^[0-9a-f-]{36}$/);
      state.saves.push(save);
      if (state.saveWait) await state.saveWait;
      const failure = state.failures.shift();
      if (failure === 'network') throw new TypeError('Failed to fetch');
      if (failure !== undefined) return json({}, failure);
      const made = madeBy.get(saveId);
      if (made !== undefined) {
        return json({ page_id: id, version: made, concurrent_with: save.base_version < made - 1 ? made - 1 : null }, 201);
      }
      const raced = save.base_version < head().version ? head().version : null;
      state.versions.push({ version: head().version + 1, body: save.body_markdown, actor: YOU, base: save.base_version });
      madeBy.set(saveId, head().version);
      return json({ page_id: id, version: head().version, concurrent_with: raced }, 201);
    }
    if (number) {
      if (state.versionWait) await state.versionWait;
      if (state.failedReads.includes(Number(number))) return json({}, 500);
      const stored = state.versions.find(row => row.version === Number(number));
      return stored ? json(detail(page, stored)) : json({}, 404);
    }
    if (versions) return json(versionListOf(state.versions.map(stored => listed(page, stored)).reverse()));
    if (state.readWait) await state.readWait;
    return json({
      ...page, head_version: head().version, version: head().version, body_markdown: head().body, file_state: state.fileState,
    });
  });
  return state;
}

/* Adds a version the page's agent, or another session, saved, from the head
   or from the version `by.base` names. */
function agentSaves(state: Sidecar, body: string, by: Omit<StoredVersion, 'version' | 'body'> = { actor: BUILD }) {
  state.versions.push({ version: state.versions.length + 1, body, ...by });
}

function pageDetail(page: PageSummary, version: number, body: string): PageDetail {
  return { ...page, head_version: version, version, body_markdown: body, file_state: 'ok' };
}

/* A draft as an earlier window stored it. */
function storedDraft(page: PageSummary, baseVersion: number, text: string, savedAt: number) {
  localStorage.setItem(`cowork:library-page-draft:${page.page_id}:${baseVersion}`,
    JSON.stringify({ v: 1, text, separator: '\n', bom: false, savedAt }));
}

/* A session's status lines, shown at once: the page's StatusRegion holds a
   new line back for two frames, which its own tests cover. */
function lines(given: StatusLine[]) {
  return given.map(({ key, line }) => <Fragment key={key}>{line}</Fragment>);
}

/* The session as a page hosts it: the bar's save text, the status region
   with the notices, the body, and the status region after it with the lines
   about the last save. `takesImages` is `page` for a Library page's own edit. */
function session(page: PageDetail, headVersion: number, agent: string | null = 'Build', takesImages?: ImageEditor) {
  return <PageEditSession page={page} headVersion={headVersion} agent={agent} writerSessionId={BUILD.id} connected
    takesImages={takesImages} onFinished={() => {}}>
    {edit => <div>
      <div data-testid="bar">{edit.statusText}</div>
      <div role="status">{lines(edit.notices)}</div>
      <span data-testid="base">{edit.baseVersion}</span>
      {edit.body}
      <div role="status">{lines(edit.afterBody)}</div>
    </div>}
  </PageEditSession>;
}

/* In Edit, the page's status region over the body comes first, and the one
   after the body second. */
const noticeRegion = () => screen.getAllByRole('status')[0];
const afterBodyRegion = () => screen.getAllByRole('status')[1];

const pageProps = {
  listed: true, connected: true, onList: () => {}, onLinkedPage: () => {}, onDisplayed: () => {},
  onMarkUnread: () => {}, markDisabled: false, markError: null,
};

function editorView(): EditorView {
  const dom = document.querySelector<HTMLElement>('.cm-editor');
  const view = dom ? EditorView.findFromDOM(dom) : null;
  if (!view) throw new Error('No editor view is mounted.');
  return view;
}

async function openEditor(): Promise<EditorView> {
  await screen.findByRole('textbox', { name: 'Markdown' }, { timeout: 3000 });
  return editorView();
}

/* happy-dom fires selectionchange inside CodeMirror's own update while the
   editor holds the focus, which CodeMirror refuses; a browser queues it as a
   task. A test that moves the caret in an open editor calls this first, so
   the editor never takes the real focus: its focus() is a spy that records
   the hand over, until the test ends. */
function spyEditorFocus() {
  const focus = vi.spyOn(EditorView.prototype, 'focus').mockImplementation(() => {});
  onTestFinished(() => focus.mockRestore());
  return focus;
}

function append(view: EditorView, text: string) {
  act(() => view.dispatch({ changes: { from: view.state.doc.length, insert: text }, userEvent: 'input.type' }));
}

function replace(view: EditorView, find: string, insert: string) {
  const from = view.state.sliceDoc().indexOf(find);
  expect(from).toBeGreaterThanOrEqual(0);
  act(() => view.dispatch({ changes: { from, to: from + find.length, insert }, userEvent: 'input.type' }));
}

/* Cmd-S, or Ctrl-S off macOS, as a browser builds the key, sent to the
   editor or, by default, to the element that has focus, as a person's key is.
   `otherModifier` holds the other platform's modifier instead. */
function pressSave(target: Element = screen.getByRole('textbox', { name: 'Markdown' }), otherModifier = false) {
  const mac = MAC !== otherModifier;
  const event = new KeyboardEvent('keydown', {
    key: 's', code: 'KeyS', keyCode: 83, ctrlKey: !mac, metaKey: mac, bubbles: true, cancelable: true, view: window,
  });
  act(() => { target.dispatchEvent(event); });
}

function pressSaveWhereFocused() {
  pressSave(document.activeElement ?? document.body);
}

/* A promise the test settles, for a held save or page read. */
function hold(): { wait: Promise<void>; release: () => Promise<void> } {
  let resolve = () => {};
  const wait = new Promise<void>(done => { resolve = done; });
  return { wait, release: () => act(async () => { resolve(); }) };
}

/* Records each node that a line was added into, as a live region's change
   is, from the time it starts. A region that mounts with its line already in
   it records nothing, and a screen reader reads nothing of it. */
function watchAdditions() {
  const targets = new Set<Node>();
  const take = (records: MutationRecord[]) => {
    for (const record of records) if (record.addedNodes.length > 0) targets.add(record.target);
  };
  const observer = new MutationObserver(take);
  observer.observe(document.body, { childList: true, subtree: true });
  return {
    addedInto(node: Node | null): boolean {
      take(observer.takeRecords());
      return node !== null && targets.has(node);
    },
    stop: () => observer.disconnect(),
  };
}

/* The status region that holds a line. */
const regionOf = (line: HTMLElement) => line.closest('[role="status"]');

const markdownToggle = () => screen.getByRole('button', { name: 'View Markdown' });

const bar = () => screen.getByTestId('bar');

/* Shows the page's Activity view, which lists its versions. */
async function showActivity(user: ReturnType<typeof userEvent.setup>): Promise<HTMLElement> {
  await user.click(screen.getByRole('tab', { name: 'Activity' }));
  return screen.getByRole('tabpanel', { name: 'Activity' });
}

it('keeps the page read-only before it loads and while its file is unreadable', async () => {
  const state = sidecar(findings, [PAGE_1]);
  state.fileState = 'not_text';
  render(<LibraryPage {...pageProps} summary={findings} />);
  expect(screen.queryByRole('textbox')).toBeNull();
  expect(screen.queryByRole('group', { name: 'View' })).toBeNull();
  expect(await screen.findByText('This file isn’t valid UTF-8 text.')).toBeInTheDocument();
  expect(screen.queryByRole('textbox')).toBeNull();
  expect(screen.queryByRole('button', { name: 'View Markdown' })).toBeNull();
});

it('opens the latest version directly for editing without taking focus', async () => {
  sidecar(findings, [PAGE_1, 'Version 2 of the page.\n']);
  const written: WrittenVersion = { version: 2, concurrent_with: null, concurrent_actor: null, actor_name: null };
  render(<LibraryPage {...pageProps} summary={{ ...findings, head_version: 2 }} written={written} openedVersion={1} />);
  const view = await openEditor();
  expect(view.state.sliceDoc()).toBe('Version 2 of the page.\n');
  expect(document.querySelector('.library-reader')).toBeNull();
  expect(view.contentDOM).not.toHaveFocus();
  expect(screen.queryByRole('group', { name: 'View' })).toBeNull();
  expect(markdownToggle()).toHaveAttribute('aria-pressed', 'false');
  expect(screen.getAllByRole('status')).toHaveLength(2);
  await waitFor(() => expect(noticeRegion()).toHaveTextContent('Build saved version 2'));
  expect(afterBodyRegion()).toBeEmptyDOMElement();
  expect(screen.getByText('Saved')).toBeInTheDocument();
  expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Clock test');
  expect(screen.getByRole('button', { name: 'More actions' })).toBeInTheDocument();
  expect(screen.getByRole('tab', { name: 'Page' })).toHaveAttribute('aria-selected', 'true');
  expect(screen.getByRole('tab', { name: 'Activity' })).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Versions' })).toBeNull();
});

it('keeps the watcher-stopped notice above the editable page and both status regions', async () => {
  const page = { ...findings, watcher_stopped: { entries: 10_001, largest_folder: 'findings' } };
  sidecar(page, [PAGE_1]);
  render(<LibraryPage {...pageProps} summary={findings} />);
  const warning = /^The folder findings\/ holds over 10,000 items, so Cowork stopped watching it for outside edits\./;
  const textbox = (await openEditor()).contentDOM;
  const notice = screen.getByText(warning);
  /* The notice is a status line of its own, ahead of the edit's two regions,
     which it stays out of. */
  const [own, notices, afterBody] = screen.getAllByRole('status');
  expect(own).toBe(notice.closest('[role="status"]'));
  expect(notices).toBeEmptyDOMElement();
  expect(afterBody).toBeEmptyDOMElement();
  const follows = (first: Node, second: Node) => Boolean(first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING);
  expect(follows(markdownToggle(), notice)).toBe(true);
  expect(follows(notice, notices)).toBe(true);
  expect(follows(notices, textbox)).toBe(true);
});

it('shows Mark unread and Archive failures once under the title in preview and Markdown', async () => {
  const user = userEvent.setup();
  sidecar(findings, [PAGE_1]);
  const markError = <><div role="alert">Couldn’t mark Clock test unread.</div><div role="alert">Couldn’t archive Clock test.</div></>;
  render(<LibraryPage {...pageProps} summary={findings} markError={markError} />);
  await openEditor();
  const follows = (first: Node, second: Node) => Boolean(first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING);
  const expectUnderTitleRow = () => {
    const lines = screen.getAllByText(/^Couldn’t (mark|archive) Clock test/);
    expect(lines.map(line => line.textContent)).toEqual(['Couldn’t mark Clock test unread.', 'Couldn’t archive Clock test.']);
    for (const line of lines) {
      expect(follows(screen.getByRole('heading', { level: 1 }), line)).toBe(true);
      expect(follows(line, screen.getByRole('tablist', { name: 'Page views' }))).toBe(true);
    }
  };
  expectUnderTitleRow();

  await user.click(markdownToggle());
  expectUnderTitleRow();
});

it('marks a change unsaved, and says Saved only after the save returns', async () => {
  const state = sidecar(note, [NOTE_5]);
  render(session(pageDetail(note, 1, NOTE_5), 1));
  const view = await openEditor();
  append(view, 'Check the logs.\n');
  expect(bar()).toHaveTextContent('Unsaved changes');

  let release = () => {};
  state.saveWait = new Promise(resolve => { release = resolve; });
  pressSave();
  expect(await within(bar()).findByText('Saving…')).toBeInTheDocument();
  await waitFor(() => expect(state.saves).toEqual([{ base_version: 1, body_markdown: NOTE_5 + 'Check the logs.\n' }]));
  expect(bar()).not.toHaveTextContent('Saved');
  await act(async () => { release(); });
  expect(await within(bar()).findByText('Saved, version 2')).toBeInTheDocument();
  pressSave();
  await settle();
  expect(state.saves).toHaveLength(1);
});

it('shows Saving… from the first change through the idle save, then Saved after acknowledgement, without a Save button', async () => {
  const state = sidecar(idleSaved, [PAGE_1]);
  const save = hold();
  state.saveWait = save.wait;
  render(<LibraryPage {...pageProps} summary={idleSaved} />);
  const view = await openEditor();
  const title = screen.getByRole('heading', { level: 1 }).closest<HTMLElement>('.library-page-title')!;
  const live = within(title).getByText('Saved');
  expect(live).toHaveAttribute('aria-live', 'polite');
  expect(live.querySelector('svg')).toHaveAttribute('aria-hidden', 'true');
  expect(within(title).queryByRole('button', { name: 'Save' })).toBeNull();

  vi.useFakeTimers();
  append(view, 'A second');
  expect(live).toHaveTextContent('Saving…');
  expect(live.querySelector('svg')).toBeNull();
  await act(() => vi.advanceTimersByTimeAsync(1000));
  append(view, ' line.\n');
  await act(() => vi.advanceTimersByTimeAsync(1499));
  expect(state.saves).toEqual([]);
  expect(within(title).queryByRole('button', { name: 'Save' })).toBeNull();
  await act(() => vi.advanceTimersByTimeAsync(1));
  expect(state.saves).toEqual([{ base_version: 1, body_markdown: PAGE_1 + 'A second line.\n' }]);
  expect(live).toHaveTextContent('Saving…');
  vi.useRealTimers();
  await save.release();
  await waitFor(() => expect(live).toHaveTextContent(/^Saved$/));
  expect(state.versions.map(version => version.version)).toEqual([1, 2]);
  expect(state.saves).toHaveLength(1);
});

it('keeps the failure and Retry visible until the retry succeeds', async () => {
  const user = userEvent.setup();
  const state = sidecar(retrySaved, [PAGE_1]);
  state.failures = [500];
  render(<LibraryPage {...pageProps} summary={retrySaved} />);
  append(await openEditor(), 'Kept.\n');
  pressSave();
  expect(await screen.findByText('Not saved: something went wrong')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Retry' }));
  expect(await screen.findByText('Saved')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
  expect(state.saves).toHaveLength(2);
});

it('keeps the same editor across Markdown toggles and saves the change once with Cmd-S', async () => {
  const user = userEvent.setup();
  const state = sidecar(findings, [PAGE_1]);
  render(<LibraryPage {...pageProps} summary={findings} />);
  const view = await openEditor();
  append(view, 'A second line.\n');
  await user.click(markdownToggle());
  expect(markdownToggle()).toHaveAttribute('aria-pressed', 'true');
  expect(editorView()).toBe(view);
  expect(state.saves).toEqual([]);
  pressSave();
  expect(await screen.findByText('Saved')).toBeInTheDocument();
  await user.click(markdownToggle());
  expect(markdownToggle()).toHaveAttribute('aria-pressed', 'false');
  expect(editorView()).toBe(view);
  await settle();
  expect(state.saves).toEqual([{ base_version: 1, body_markdown: PAGE_1 + 'A second line.\n' }]);
  expect(screen.getAllByRole('status')).toHaveLength(2);
});

it('refreshes the image when Build saves the same Markdown with new image bytes', async () => {
  const text = 'Before the trace.\n\n![CI trace](../images/ci-trace.png)\n';
  const state = sidecar(imaged, [text]);
  const pageRoutes = vi.mocked(authFetch).getMockImplementation()!;
  let reads = 0;
  vi.mocked(authFetch).mockImplementation(async (url, options) => {
    if (!new URL(url).pathname.endsWith('/files/images/ci-trace.png')) return pageRoutes(url, options);
    return new Response(new Blob([new Uint8Array([++reads])], { type: 'image/png' }));
  });
  const page = render(<LibraryPage {...pageProps} summary={imaged} />);
  const view = await openEditor();
  const src = () => within(view.contentDOM).getByRole('img', { name: 'CI trace' }).getAttribute('src');
  await waitFor(() => expect(src()).toMatch(/^blob:/));
  const first = src();
  agentSaves(state, text);
  page.rerender(<LibraryPage {...pageProps} summary={{ ...imaged, head_version: 2 }} refreshRead={1} />);
  await waitFor(() => {
    expect(src()).toMatch(/^blob:/);
    expect(src()).not.toBe(first);
  });
  expect(reads).toBe(2);
  expect(state.saves).toEqual([]);
});

it('draws an image in preview, reveals its Markdown at the caret, and draws it again after a save', async () => {
  const image = '![CI trace](../images/ci-trace.png)';
  const state = sidecar(imaged, ['Before the trace.\n\n' + image + '\n']);
  /* The page-file route answers every image with a PNG's bytes, and records
     the path each read asks for. */
  const pageRoutes = vi.mocked(authFetch).getMockImplementation()!;
  const files: string[] = [];
  vi.mocked(authFetch).mockImplementation(async (url, options) => {
    const file = new URL(url).pathname.match(/\/pages\/[^/]+\/files\/(.+)$/);
    if (!file) return pageRoutes(url, options);
    files.push(file[1]);
    return new Response(new Blob([new Uint8Array([1])], { type: 'image/png' }));
  });
  const focusEditor = spyEditorFocus();
  render(<LibraryPage {...pageProps} summary={imaged} />);
  const view = await openEditor();
  expect(focusEditor).not.toHaveBeenCalled();
  expect(view.state.sliceDoc()).toBe('Before the trace.\n\n' + image + '\n');
  const drawn = await within(view.contentDOM).findByRole('img', { name: 'CI trace' });
  await waitFor(() => expect(drawn.getAttribute('src')).toMatch(/^blob:/));
  expect(files.every(file => file === 'images/ci-trace.png')).toBe(true);
  act(() => view.dispatch({ selection: { anchor: view.state.doc.line(3).from }, userEvent: 'select.pointer' }));
  await waitFor(() => expect(screen.getByRole('textbox', { name: 'Markdown' })).toHaveTextContent(image));
  expect(within(view.contentDOM).queryByRole('img', { name: 'CI trace' })).toBeNull();
  replace(view, 'Before the trace.', 'Before the new trace.');
  pressSave();
  expect(await screen.findByText('Saved')).toBeInTheDocument();
  act(() => view.dispatch({ selection: { anchor: 0 }, userEvent: 'select.pointer' }));
  await settle();
  expect(state.saves).toEqual([{ base_version: 1, body_markdown: 'Before the new trace.\n\n' + image + '\n' }]);
  await waitFor(() => {
    const src = screen.getByRole('img', { name: 'CI trace' }).getAttribute('src');
    expect(src).toMatch(/^blob:/);
  });
  expect(screen.queryByText('(image not found)')).toBeNull();
});

/* A 409 and a 507 are refusals: the sidecar saved nothing. A save with no
   answer may have landed, so Retry keeps its id on the same base. */
it.each<[string, number | 'network', string]>([
  ['a 409', 409, 'Not saved: something went wrong'],
  ['a 507', 507, 'Not saved: the disk is full'],
  ['no answer', 'network', 'Not saved: Cowork can’t reach the Library'],
])('keeps the draft when a save meets %s, names the failure with Retry, and posts it once', async (_, failure, line) => {
  const user = userEvent.setup();
  const state = sidecar(findings, [PAGE_1]);
  state.failures = [failure];
  render(<LibraryPage {...pageProps} summary={findings} />);
  const view = await openEditor();
  append(view, 'A second line.\n');
  pressSave();
  expect(await screen.findByText(line)).toBeInTheDocument();
  expect(editorView()).toBe(view);
  expect(view.state.sliceDoc()).toBe(PAGE_1 + 'A second line.\n');
  await settle();
  expect(state.saves).toHaveLength(1);

  await user.click(screen.getByRole('button', { name: 'Retry' }));
  expect(await screen.findByText('Saved')).toBeInTheDocument();
  expect(editorView().state.sliceDoc()).toBe(PAGE_1 + 'A second line.\n');
  expect(state.saves).toEqual([
    { base_version: 1, body_markdown: PAGE_1 + 'A second line.\n' }, { base_version: 1, body_markdown: PAGE_1 + 'A second line.\n' },
  ]);
});

it.each([
  [507, retryMerged, 'Not saved: the disk is full'],
  ['network', lostMerged, 'Not saved: Cowork can’t reach the Library'],
] as const)('offers Merge instead of retrying the old body after a %s failure', async (failure, summary, message) => {
  const user = userEvent.setup();
  const state = sidecar(summary, ['Title\n\nBody\n']);
  state.failures = [failure];
  const page = render(<LibraryPage {...pageProps} summary={summary} />);
  const editor = await openEditor();
  replace(editor, 'Title', 'Mine');
  pressSave();
  await screen.findByText(message);
  expect(screen.getByRole('button', { name: 'Retry' })).toBeVisible();

  agentSaves(state, 'Title\n\nBuild\n', { actor: BUILD, base: 1 });
  page.rerender(<LibraryPage {...pageProps} summary={{ ...summary, head_version: 2 }} refreshRead={1} />);
  const merge = await screen.findByRole('button', { name: 'Merge' });
  expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
  await user.click(merge);
  await waitFor(() => expect(editor.state.sliceDoc()).toBe('Mine\n\nBuild\n'));
  page.unmount();
  await settledPageSaves(summary.page_id);
  expect(state.saves).toEqual([
    { base_version: 1, body_markdown: 'Mine\n\nBody\n' },
    { base_version: 2, body_markdown: 'Mine\n\nBuild\n' },
  ]);
  expect(state.versions.slice(1).map(version => version.body)).toEqual(['Title\n\nBuild\n', 'Mine\n\nBuild\n']);
});

it('keeps editing when a save races an agent and names both versions', async () => {
  const user = userEvent.setup();
  const state = sidecar(findings, [PAGE_1]);
  render(<LibraryPage {...pageProps} summary={findings} />);
  append(await openEditor(), '\nMine.\n');
  agentSaves(state, 'Version 2 of the page.\n');
  const additions = watchAdditions();
  pressSave();
  const line = await screen.findByText('2 versions were saved at once, 2 and 3. Both are kept.');
  /* The line arrives in the status region after the region is in the
     page, so a screen reader reads it. */
  expect(additions.addedInto(regionOf(line))).toBe(true);
  additions.stop();
  expect(editorView().state.sliceDoc()).toBe(PAGE_1 + '\nMine.\n');
  expect(state.saves).toEqual([{ base_version: 1, body_markdown: PAGE_1 + '\nMine.\n' }]);
  await user.click(screen.getByRole('button', { name: 'Show the diff' }));
  expect(await screen.findByRole('region', { name: 'Version 2 and version 3' })).toBeInTheDocument();
});

it('keeps the read-only status line in place when a diff opens and closes', async () => {
  const user = userEvent.setup();
  sidecar(compared, [PAGE_1, 'Version 2 of the page.\n']).fileState = 'not_text';
  const written: WrittenVersion = { version: 2, concurrent_with: 1, concurrent_actor: null, actor_name: null };
  render(<LibraryPage {...pageProps} summary={{ ...compared, head_version: 2 }} written={written} openedVersion={1} />);
  const text = '2 versions were saved at once, 1 and 2. Both are kept.';
  await screen.findByText(text);
  const additions = watchAdditions();
  const frames = () => act(() => new Promise<void>(resolve => { setTimeout(resolve, 50); }));
  await user.click(screen.getByRole('button', { name: 'Show the diff' }));
  expect(await screen.findByRole('region', { name: 'Version 1 and version 2' })).toBeInTheDocument();
  await frames();
  expect(additions.addedInto(regionOf(screen.getByText(text)))).toBe(false);
  await user.click(screen.getByRole('button', { name: 'Close the diff' }));
  await waitFor(() => expect(screen.queryByRole('region', { name: 'Version 1 and version 2' })).toBeNull());
  await frames();
  expect(additions.addedInto(regionOf(screen.getByText(text)))).toBe(false);
  additions.stop();
});

it('waits for the saved text before reopening while the page read is still pending', async () => {
  const state = sidecar(findings, [PAGE_1]);
  const first = render(<LibraryPage {...pageProps} summary={findings} />);
  append(await openEditor(), '\nSaved on Cmd-S.\n');
  const save = hold();
  state.saveWait = save.wait;
  pressSave();
  await waitFor(() => expect(state.saves).toHaveLength(1));
  first.unmount();
  const read = hold();
  state.readWait = read.wait;
  render(<LibraryPage {...pageProps} summary={findings} />);
  await save.release();
  await settle();
  expect(screen.queryByRole('textbox', { name: 'Markdown' })).toBeNull();
  await read.release();
  const view = await openEditor();
  expect(view.state.sliceDoc()).toBe(PAGE_1 + '\nSaved on Cmd-S.\n');
  await settle();
  expect(screen.queryByText(/Unsaved draft restored/)).toBeNull();
  expect(screen.queryByText(/while you were editing/)).toBeNull();
  expect(state.saves).toHaveLength(1);
});

it('waits for the closing save and reopens the editor on the saved text', async () => {
  const state = sidecar(findings, [PAGE_1]);
  const save = hold();
  state.saveWait = save.wait;
  const first = render(<LibraryPage {...pageProps} summary={findings} />);
  append(await openEditor(), '\nLeft the page.\n');
  first.unmount();
  await waitFor(() => expect(state.saves).toHaveLength(1));

  /* The active pane waits for the closing save before showing any text. */
  render(<LibraryPage {...pageProps} summary={findings} />);
  await screen.findByRole('status');
  expect(screen.queryByText('Version 1 of the page.')).toBeNull();
  await settle();
  expect(screen.queryByRole('textbox', { name: 'Markdown' })).toBeNull();
  await save.release();
  expect(await screen.findByText('Saved')).toBeInTheDocument();
  expect(screen.queryByText(/Unsaved draft restored/)).toBeNull();
  expect((await openEditor()).state.sliceDoc()).toBe(PAGE_1 + '\nLeft the page.\n');
  await settle();
  expect(state.saves).toHaveLength(1);
});

it('keeps an untouched restored draft local through close and reopen', async () => {
  const state = sidecar(findings, [PAGE_1]);
  storedDraft(findings, 1, PAGE_1 + '\nRestored.\n', Date.now() - 60_000);
  const first = render(<LibraryPage {...pageProps} summary={findings} />);
  await openEditor();
  first.unmount();
  await settle();
  expect(state.saves).toEqual([]);

  render(<LibraryPage {...pageProps} summary={findings} />);
  expect((await openEditor()).state.sliceDoc()).toBe(PAGE_1 + '\nRestored.\n');
  expect(await screen.findByText(/Unsaved draft restored/)).toBeInTheDocument();
  expect(state.saves).toEqual([]);
});

/* The page in two panes at once, as the workspace's split shows a page in a
   work item's tab and in its own tab. */
function twoPanes(page: PageSummary) {
  const panes = (rightActive: boolean) => <>
    <section aria-label="Left pane"><LibraryPage {...pageProps} summary={page} navigationActive={!rightActive} /></section>
    <section aria-label="Right pane"><LibraryPage {...pageProps} summary={page} navigationActive={rightActive} /></section>
  </>;
  const { rerender } = render(panes(false));
  return {
    left: screen.getByRole('region', { name: 'Left pane' }),
    right: screen.getByRole('region', { name: 'Right pane' }),
    activateRight: () => rerender(panes(true)),
    activateLeft: () => rerender(panes(false)),
  };
}

async function paneEditor(pane: HTMLElement): Promise<EditorView> {
  await within(pane).findByRole('textbox', { name: 'Markdown' }, { timeout: 3000 });
  const view = EditorView.findFromDOM(pane.querySelector<HTMLElement>('.cm-editor')!);
  if (!view) throw new Error('No editor view is mounted in the pane.');
  return view;
}

it('leaves an active edit and draft alone when a second pane opens in the background', async () => {
  const state = sidecar(twice, [PAGE_1]);
  render(<section aria-label="Left pane"><LibraryPage {...pageProps} summary={twice} /></section>);
  const left = screen.getByRole('region', { name: 'Left pane' });
  const view = await paneEditor(left);
  append(view, 'From the left.\n');

  render(<section aria-label="Right pane"><LibraryPage {...pageProps} summary={twice} navigationActive={false} /></section>);
  const right = screen.getByRole('region', { name: 'Right pane' });
  await within(right).findByText('Version 1 of the page.');
  await settle();
  expect(within(right).queryByRole('textbox')).toBeNull();
  expect(await paneEditor(left)).toBe(view);
  expect(view.state.sliceDoc()).toBe(PAGE_1 + 'From the left.\n');
  expect(within(left).getByText('Saving…')).toBeInTheDocument();
  expect(state.saves).toEqual([]);
});

it('returns the editor to the active pane after switching back during a closing save', async () => {
  const state = sidecar(twice, [PAGE_1]);
  const { left, right, activateRight, activateLeft } = twoPanes(twice);
  await within(right).findByText('Version 1 of the page.');
  append(await paneEditor(left), 'Before switching.\n');
  const save = hold();
  state.saveWait = save.wait;
  activateRight();
  await waitFor(() => expect(state.saves).toHaveLength(1));
  activateLeft();
  await save.release();
  await settle();
  await waitFor(() => expect(within(left).getByText('Saved')).toBeInTheDocument());
  expect((await paneEditor(left)).state.sliceDoc()).toBe(PAGE_1 + 'Before switching.\n');
  expect(within(right).queryByRole('textbox')).toBeNull();
  expect(state.saves).toHaveLength(1);
});

it('finishes late typing in a work-item Description before Library opens the same note', async () => {
  const state = sidecar(sharedNote, [PAGE_1]);
  const routes = (library: boolean) => <>
    <div hidden={library}>
      <WorkItemDescription notesPageId={sharedNote.page_id} inPlace visible={!library} navigationActive={!library} />
    </div>
    <div hidden={!library}>
      <LibraryPage {...pageProps} summary={sharedNote} visible={library} navigationActive={library} />
    </div>
  </>;
  const page = render(routes(false));
  const description = await openEditor();
  const before = PAGE_1 + 'Before switching.\n';
  const after = before + 'Back in the work item.\n';
  append(description, 'Before switching.\n');
  const save = hold();
  state.saveWait = save.wait;
  page.rerender(routes(true));
  await waitFor(() => expect(state.saves).toHaveLength(1));
  page.rerender(routes(false));
  expect(description.contentDOM).toBeVisible();
  expect(description.state.readOnly).toBe(false);
  append(description, 'Back in the work item.\n');
  await save.release();
  await settledPageSaves(sharedNote.page_id);
  expect(state.saves).toEqual([
    { base_version: 1, body_markdown: before },
    { base_version: 2, body_markdown: after },
  ]);
  expect(state.versions.at(-1)?.body).toBe(after);
  expect(readPageDraft(sharedNote.page_id)).toBeNull();
  page.rerender(routes(true));
  expect((await openEditor()).state.sliceDoc()).toBe(after);
  expect(screen.queryByText(/Unsaved draft restored/)).toBeNull();
});

it('hands the edit to the newly active pane on the version the first one saved', async () => {
  const state = sidecar(twice, [PAGE_1]);
  const { left, right, activateRight } = twoPanes(twice);
  await within(right).findByText('Version 1 of the page.');
  append(await paneEditor(left), 'From the left.\n');

  const save = hold();
  state.saveWait = save.wait;
  activateRight();
  /* The right pane waits for the save before it opens. */
  await waitFor(() => expect(state.saves).toEqual([{ base_version: 1, body_markdown: PAGE_1 + 'From the left.\n' }]));
  expect(await within(left).findByText('Saving…')).toBeInTheDocument();
  expect(within(right).queryByRole('textbox')).toBeNull();
  expect(screen.getAllByRole('textbox', { name: 'Markdown' })).toHaveLength(1);

  await save.release();
  const view = await paneEditor(right);
  expect(view.state.sliceDoc()).toBe(PAGE_1 + 'From the left.\n');
  expect(within(right).queryByText(/Unsaved draft restored/)).toBeNull();
  expect(await within(left).findByText('Version 1 of the page. From the left.')).toBeInTheDocument();
  expect(within(left).queryByRole('textbox')).toBeNull();
  expect(screen.getAllByRole('textbox', { name: 'Markdown' })).toHaveLength(1);
  /* Focus stays with the edit the user opened. */
  expect(left).not.toContainElement(document.activeElement as HTMLElement | null);

  /* The right edit is the page's one editor now, on the version the left saved. */
  append(view, 'From the right.\n');
  pressSave(view.contentDOM);
  expect(await within(right).findByText('Saved')).toBeInTheDocument();
  await settle();
  expect(state.saves).toEqual([
    { base_version: 1, body_markdown: PAGE_1 + 'From the left.\n' },
    { base_version: 2, body_markdown: PAGE_1 + 'From the left.\nFrom the right.\n' },
  ]);
});

it('sends the finished edit\'s save once when it gets no answer, and the other pane opens with its draft restored', async () => {
  const state = sidecar(twiceUnsaved, [PAGE_1]);
  state.failures = ['network'];
  const { left, right, activateRight } = twoPanes(twiceUnsaved);
  await within(right).findByText('Version 1 of the page.');
  append(await paneEditor(left), 'From the left.\n');

  activateRight();
  const view = await paneEditor(right);
  expect(view.state.sliceDoc()).toBe(PAGE_1 + 'From the left.\n');
  expect(await within(right).findByText(/Unsaved draft restored/)).toBeInTheDocument();
  await waitFor(() => expect(within(left).queryByRole('textbox')).toBeNull());
  expect(screen.getAllByRole('textbox', { name: 'Markdown' })).toHaveLength(1);
  await settle();
  expect(state.saves).toEqual([{ base_version: 1, body_markdown: PAGE_1 + 'From the left.\n' }]);
});

it('hands a recovered draft to the newly active pane without posting it', async () => {
  const state = sidecar(twiceRestored, [PAGE_1]);
  storedDraft(twiceRestored, 1, PAGE_1 + '\nRestored.\n', Date.now() - 60_000);
  const additions = watchAdditions();
  const { left, right, activateRight } = twoPanes(twiceRestored);
  await paneEditor(left);
  /* The status region over the body is in the page before the restored
     line arrives in it, so a screen reader reads the line. */
  const restored = await within(left).findByText(/Unsaved draft restored/);
  expect(additions.addedInto(regionOf(restored))).toBe(true);
  additions.stop();
  await within(right).findByText('Version 1 of the page.');

  activateRight();
  const view = await paneEditor(right);
  expect(view.state.sliceDoc()).toBe(PAGE_1 + '\nRestored.\n');
  expect(await within(right).findByText(/Unsaved draft restored/)).toBeInTheDocument();
  await waitFor(() => expect(within(left).queryByRole('textbox')).toBeNull());
  await settle();
  expect(state.saves).toEqual([]);
});

it('keeps one editor when both panes open while a closing save is pending', async () => {
  const state = sidecar(twiceWaiting, [PAGE_1]);
  const save = hold();
  state.saveWait = save.wait;
  const first = render(<LibraryPage {...pageProps} summary={twiceWaiting} />);
  append(await openEditor(), '\nLeft the page.\n');
  first.unmount();
  await waitFor(() => expect(state.saves).toHaveLength(1));

  const { left, right, activateRight } = twoPanes(twiceWaiting);
  await within(left).findByRole('status');
  await within(right).findByText('Version 1 of the page.');
  activateRight();
  await save.release();
  /* Only the newly active pane holds the claim when both waits finish. */
  await paneEditor(right);
  await settle();
  expect(screen.getAllByRole('textbox', { name: 'Markdown' })).toHaveLength(1);
  expect(within(left).queryByRole('textbox')).toBeNull();
  expect(editorView().state.sliceDoc()).toBe(PAGE_1 + '\nLeft the page.\n');
  expect(state.saves).toHaveLength(1);
});

it('restores one draft after a failed closing save in the newly active pane and leaves the page intact on Discard', async () => {
  const user = userEvent.setup();
  const state = sidecar(twiceLost, [PAGE_1]);
  const save = hold();
  state.saveWait = save.wait;
  state.failures = ['network'];
  const first = render(<LibraryPage {...pageProps} summary={twiceLost} />);
  append(await openEditor(), '\nLeft the page.\n');
  first.unmount();
  await waitFor(() => expect(state.saves).toHaveLength(1));

  const { left, right, activateRight } = twoPanes(twiceLost);
  await within(left).findByRole('status');
  await within(right).findByText('Version 1 of the page.');
  activateRight();
  state.saveWait = null;
  await save.release();
  /* The save got no answer, so the draft stays in the window, and only the
     newly active pane opens it. */
  expect((await paneEditor(right)).state.sliceDoc()).toBe(PAGE_1 + '\nLeft the page.\n');
  expect(await within(right).findByText(/Unsaved draft restored/)).toBeInTheDocument();
  await settle();
  expect(within(left).queryByRole('textbox')).toBeNull();
  expect(screen.getAllByRole('textbox', { name: 'Markdown' })).toHaveLength(1);
  expect(state.saves).toHaveLength(1);

  await user.click(within(right).getByRole('button', { name: 'Discard' }));
  await waitFor(() => expect(editorView().state.sliceDoc()).toBe(PAGE_1));
  pressSave();
  await settle();
  expect(state.saves).toHaveLength(1);
  expect(state.versions.map(stored => stored.body)).toEqual([PAGE_1]);
});

it('saves a changed draft once when the page closes', async () => {
  const state = sidecar(findings, [PAGE_1]);
  const page = render(<LibraryPage {...pageProps} summary={findings} />);
  append(await openEditor(), 'Left before saving.\n');
  page.unmount();
  await waitFor(() => expect(state.saves).toHaveLength(1));
  await settle();
  expect(state.saves).toEqual([{ base_version: 1, body_markdown: PAGE_1 + 'Left before saving.\n' }]);
});

it('saves a draft after two minutes without a change', async () => {
  const state = sidecar(note, [NOTE_5]);
  render(session(pageDetail(note, 1, NOTE_5), 1));
  const view = await openEditor();
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  append(view, 'One.\n');
  await act(() => vi.advanceTimersByTimeAsync(IDLE_MS - 1));
  expect(state.saves).toEqual([]);
  await act(() => vi.advanceTimersByTimeAsync(1));
  /* Runs any timer the save's request starts, then hands the rest of the
     answer to the real clock the queries below wait on. */
  await act(() => vi.advanceTimersByTimeAsync(100));
  vi.useRealTimers();
  await waitFor(() => expect(state.saves).toEqual([{ base_version: 1, body_markdown: NOTE_5 + 'One.\n' }]));
  expect(await within(bar()).findByText('Saved, version 2')).toBeInTheDocument();
});

it.each<[string, number | 'network', string]>([
  ['a 500', 500, 'Not saved: something went wrong'],
  ['no answer', 'network', 'Not saved: Cowork can’t reach the Library'],
])('names %s with Retry, keeps the draft, and saves on Retry', async (_, failure, line) => {
  const user = userEvent.setup();
  const state = sidecar(note, [NOTE_5]);
  state.failures = [failure];
  render(session(pageDetail(note, 1, NOTE_5), 1));
  const view = await openEditor();
  append(view, 'Kept.\n');
  pressSave();
  expect(await within(bar()).findByText(line)).toBeInTheDocument();
  expect(view.state.sliceDoc()).toBe(NOTE_5 + 'Kept.\n');
  await user.click(within(bar()).getByRole('button', { name: 'Retry' }));
  expect(await within(bar()).findByText('Saved, version 2')).toBeInTheDocument();
  expect(state.saves).toEqual([
    { base_version: 1, body_markdown: NOTE_5 + 'Kept.\n' }, { base_version: 1, body_markdown: NOTE_5 + 'Kept.\n' },
  ]);
});

it.each<[string, number, string]>([
  ['a 404', 404, 'Not saved: the page no longer exists'],
  ['a 422', 422, 'Not saved: the Library refused the text'],
])('names %s with no Retry, since no later save of the same text can land, and keeps the draft', async (_, failure, line) => {
  const state = sidecar(note, [NOTE_5]);
  state.failures = [failure];
  render(session(pageDetail(note, 1, NOTE_5), 1));
  const view = await openEditor();
  append(view, 'Kept.\n');
  pressSave();
  expect(await within(bar()).findByText(line)).toBeInTheDocument();
  expect(within(bar()).queryByRole('button', { name: 'Retry' })).toBeNull();
  expect(view.state.sliceDoc()).toBe(NOTE_5 + 'Kept.\n');
  expect(state.saves).toEqual([{ base_version: 1, body_markdown: NOTE_5 + 'Kept.\n' }]);
});

it('restores a draft with its notice as unsaved, and Discard opens the page\'s text with nothing saved', async () => {
  const user = userEvent.setup();
  const state = sidecar(note, [NOTE_5]);
  const savedAt = Date.now() - 5 * 60_000;
  storedDraft(note, 1, NOTE_5 + 'Typed before the crash.\n', savedAt);
  render(session(pageDetail(note, 1, NOTE_5), 1));
  const view = await openEditor();
  expect(view.state.sliceDoc()).toBe(NOTE_5 + 'Typed before the crash.\n');
  const time = dayLabel(new Date(savedAt).toISOString(), Date.now(), currentLocale());
  await waitFor(() => expect(noticeRegion()).toHaveTextContent(`Unsaved draft restored from ${time}.`));
  expect(bar()).toHaveTextContent('Unsaved changes');

  await user.click(within(noticeRegion()).getByRole('button', { name: 'Discard' }));
  await waitFor(() => expect(editorView().state.sliceDoc()).toBe(NOTE_5));
  expect(noticeRegion()).toBeEmptyDOMElement();
  expect(bar()).toHaveTextContent(/^$/);
  expect(localStorage.getItem('cowork:library-page-draft:note-1:1')).toBeNull();
  cleanup();
  await new Promise(resolve => { setTimeout(resolve, 0); });
  expect(state.saves).toEqual([]);
});

it('saves a restored draft the user leaves untouched when the page closes, and only once under React\'s development remount', async () => {
  const state = sidecar(note, [NOTE_5]);
  storedDraft(note, 1, NOTE_5 + 'Typed before the crash.\n', Date.now() - 60_000);
  const page = render(<StrictMode>{session(pageDetail(note, 1, NOTE_5), 1)}</StrictMode>);
  await openEditor();
  await settle();
  expect(state.saves).toEqual([]);
  page.unmount();
  await waitFor(() => expect(state.saves).toHaveLength(1));
  await settle();
  expect(state.saves).toEqual([{ base_version: 1, body_markdown: NOTE_5 + 'Typed before the crash.\n' }]);
});

it('keeps a restored draft\'s own time when the page closes and its save fails, so the next restore names that time', async () => {
  const state = sidecar(note, [NOTE_5]);
  state.failures = ['network'];
  /* Two days back, so the line names a weekday, and a time stamped now would read as a time of day. */
  const savedAt = Date.now() - 2 * 24 * 60 * 60_000;
  storedDraft(note, 1, NOTE_5 + 'Typed before the crash.\n', savedAt);
  const first = render(session(pageDetail(note, 1, NOTE_5), 1));
  await openEditor();
  first.unmount();
  await waitFor(() => expect(state.saves).toHaveLength(1));
  await settle();
  flushPageDrafts();
  expect(JSON.parse(localStorage.getItem('cowork:library-page-draft:note-1:1')!)).toMatchObject({ savedAt });

  render(session(pageDetail(note, 1, NOTE_5), 1));
  await openEditor();
  const time = dayLabel(new Date(savedAt).toISOString(), Date.now(), currentLocale());
  await waitFor(() => expect(noticeRegion()).toHaveTextContent(`Unsaved draft restored from ${time}.`));
});

it('saves a restored draft the user leaves untouched on Cmd-S, once, and drops its notice', async () => {
  const state = sidecar(note, [NOTE_5]);
  storedDraft(note, 1, NOTE_5 + 'Typed before the crash.\n', Date.now() - 60_000);
  render(session(pageDetail(note, 1, NOTE_5), 1));
  await openEditor();
  pressSave();
  expect(await within(bar()).findByText('Saved, version 2')).toBeInTheDocument();
  expect(noticeRegion()).toBeEmptyDOMElement();
  cleanup();
  await new Promise(resolve => { setTimeout(resolve, 0); });
  expect(state.saves).toEqual([{ base_version: 1, body_markdown: NOTE_5 + 'Typed before the crash.\n' }]);
});

it('shows the restored notice and saves an untouched draft once on explicit Cmd-S', async () => {
  const state = sidecar(findings, [PAGE_1]);
  const savedAt = Date.now() - 60_000;
  storedDraft(findings, 1, PAGE_1 + 'Typed before the crash.\n', savedAt);
  render(<LibraryPage {...pageProps} summary={findings} />);
  const view = await openEditor();
  expect(view.state.sliceDoc()).toBe(PAGE_1 + 'Typed before the crash.\n');
  expect(screen.getByText('Unsaved changes')).toBeInTheDocument();
  const time = dayLabel(new Date(savedAt).toISOString(), Date.now(), currentLocale());
  /* The status region mounts empty, so a screen reader reads the line it takes a render later. */
  await waitFor(() => expect(noticeRegion()).toHaveTextContent(`Unsaved draft restored from ${time}.`));
  expect(within(noticeRegion()).getByRole('button', { name: 'Discard' })).toBeInTheDocument();
  pressSave();
  await waitFor(() => expect(state.saves).toHaveLength(1));
  await settle();
  expect(state.saves).toEqual([{ base_version: 1, body_markdown: PAGE_1 + 'Typed before the crash.\n' }]);
});

it('keeps the draft while its file is read-only', async () => {
  const state = sidecar(findings, [PAGE_1]);
  state.fileState = 'not_text';
  storedDraft(findings, 1, PAGE_1 + 'Typed before the crash.\n', Date.now() - 60_000);
  render(<LibraryPage {...pageProps} summary={findings} />);
  expect(await screen.findByText('This file isn’t valid UTF-8 text.')).toBeInTheDocument();
  await settle();
  expect(screen.queryByRole('textbox', { name: 'Markdown' })).toBeNull();
  expect(localStorage.getItem('cowork:library-page-draft:p1:1')).not.toBeNull();
});

it('answers that the page lacks the draft when its file turned read-only while Activity shows', async () => {
  const user = userEvent.setup();
  const state = sidecar(findings, [PAGE_1]);
  const page = render(<LibraryPage {...pageProps} summary={findings} />);
  append(await openEditor(), 'Typed before the file changed.\n');
  await user.click(screen.getByRole('tab', { name: 'Activity' }));
  state.fileState = 'not_text';
  page.rerender(<LibraryPage {...pageProps} summary={findings} refreshRead={1} />);
  await settle();
  expect(hasOpenPageEdit('p1')).toBe(true);
  let saved: boolean | null = null;
  await act(async () => { saved = await saveOpenPageEdit('p1'); });
  expect(saved).toBe(false);
  expect(state.saves).toEqual([]);
});

it('clears a draft that holds its base version\'s text, with no notice', async () => {
  sidecar(note, [NOTE_5]);
  storedDraft(note, 1, NOTE_5, Date.now() - 60_000);
  render(session(pageDetail(note, 1, NOTE_5), 1));
  const view = await openEditor();
  expect(view.state.sliceDoc()).toBe(NOTE_5);
  expect(noticeRegion()).toBeEmptyDOMElement();
  expect(bar()).toHaveTextContent(/^$/);
  await waitFor(() => expect(localStorage.getItem('cowork:library-page-draft:note-1:1')).toBeNull());
});

it('restores a draft on an older version on that version, and saves it from there', async () => {
  const state = sidecar(note, ['One.\n', 'Two.\n', 'Three.\n', 'Four.\n', NOTE_5]);
  storedDraft(note, 3, 'Three, edited.\n', Date.now() - 60_000);
  render(session(pageDetail(note, 5, NOTE_5), 5));
  const view = await openEditor();
  expect(view.state.sliceDoc()).toBe('Three, edited.\n');
  expect(screen.getByTestId('base')).toHaveTextContent('3');
  expect(await screen.findByText('Build saved version 5 while you were editing.')).toBeInTheDocument();
  pressSave();
  await waitFor(() => expect(state.saves).toEqual([{ base_version: 3, body_markdown: 'Three, edited.\n' }]));
  expect(await screen.findByText('2 versions were saved at once, 5 and 6. Both are kept.')).toBeInTheDocument();
});

/* An untouched restored draft on a base behind the head saves itself as the
   head on every trigger, as any draft does: the save keeps the head it
   raced one version back, and the page names both. The newer-version line
   with Merge shows until then. */
it('saves an untouched restored draft on an older version as the new head after two minutes, and names both versions', async () => {
  const state = sidecar(note, ['One.\n', 'Two.\n', 'Three.\n', 'Four.\n', NOTE_5]);
  storedDraft(note, 3, 'Three, edited.\n', Date.now() - 60_000);
  /* Faked from the start, so the restored draft's timer runs out below. */
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'], shouldAdvanceTime: true });
  render(session(pageDetail(note, 5, NOTE_5), 5));
  await openEditor();
  expect(await screen.findByText('Build saved version 5 while you were editing.')).toBeInTheDocument();
  expect(state.saves).toEqual([]);
  await act(() => vi.advanceTimersByTimeAsync(IDLE_MS + 100));
  vi.useRealTimers();
  await waitFor(() => expect(state.saves).toEqual([{ base_version: 3, body_markdown: 'Three, edited.\n' }]));
  expect(await screen.findByText('2 versions were saved at once, 5 and 6. Both are kept.')).toBeInTheDocument();
  expect(state.versions.map(stored => stored.body).slice(-2)).toEqual([NOTE_5, 'Three, edited.\n']);
});

it('allows explicit Cmd-S for an older restored draft and names both versions', async () => {
  const state = sidecar(note, ['One.\n', 'Two.\n', 'Three.\n', 'Four.\n', NOTE_5]);
  storedDraft(note, 3, 'Three, edited.\n', Date.now() - 60_000);
  render(<LibraryPage {...pageProps} summary={note} />);
  expect((await openEditor()).state.sliceDoc()).toBe('Three, edited.\n');
  /* The work item's note has no writer, so the line names the version's session. */
  expect(await screen.findByText(/ saved version 5 while you were editing\.$/)).toBeInTheDocument();
  expect(screen.getByText('Not saved: a newer version is available')).toBeInTheDocument();
  pressSave();
  await waitFor(() => expect(state.saves).toEqual([{ base_version: 3, body_markdown: 'Three, edited.\n' }]));
  expect(await screen.findByText('2 versions were saved at once, 5 and 6. Both are kept.')).toBeInTheDocument();
  expect(state.versions.map(stored => stored.body).slice(-2)).toEqual([NOTE_5, 'Three, edited.\n']);
});

it('saves an untouched restored draft on an older version as the new head when the page closes', async () => {
  const state = sidecar(note, ['One.\n', 'Two.\n', 'Three.\n', 'Four.\n', NOTE_5]);
  storedDraft(note, 3, 'Three, edited.\n', Date.now() - 60_000);
  const page = render(session(pageDetail(note, 5, NOTE_5), 5));
  await openEditor();
  expect(await screen.findByText('Build saved version 5 while you were editing.')).toBeInTheDocument();
  page.unmount();
  await waitFor(() => expect(state.saves).toEqual([{ base_version: 3, body_markdown: 'Three, edited.\n' }]));
  await settle();
  expect(state.versions.map(stored => stored.body).slice(-2)).toEqual([NOTE_5, 'Three, edited.\n']);
});

it('keeps an outside version and a typed description when the work item rereads the note mid-edit', async () => {
  const user = userEvent.setup();
  const itemNote = { ...note, page_id: 'description-external' };
  const state = sidecar(itemNote, ['First sentence.']);
  const page = render(<WorkItemDescription notesPageId={itemNote.page_id} fileRead={1} />);
  const body = await screen.findByText('First sentence.');
  await user.click(body);
  const editor = await openEditor();
  append(editor, '\nTyped in the work item.');
  agentSaves(state, 'First sentence.\nOutside line.', { actor: { kind: 'external', id: null } });
  page.rerender(<WorkItemDescription notesPageId={itemNote.page_id} fileRead={2} />);
  expect(await screen.findByText('An edit outside Cowork saved version 2 while you were editing.')).toBeInTheDocument();
  expect(editorView()).toBe(editor);
  expect(editor.state.sliceDoc()).toBe('First sentence.\nTyped in the work item.');
  expect(screen.getByRole('button', { name: 'Show diff' })).toBeVisible();
  expect(screen.getByRole('button', { name: 'Merge' })).toBeVisible();
  pressSave();
  expect(await screen.findByText('2 versions were saved at once, 2 and 3. Both are kept.')).toBeInTheDocument();
  expect(state.saves).toEqual([{ base_version: 1, body_markdown: 'First sentence.\nTyped in the work item.' }]);
  expect(state.versions.slice(-2).map(v => [v.actor.kind, v.body])).toEqual([
    ['external', 'First sentence.\nOutside line.'], ['user', 'First sentence.\nTyped in the work item.'],
  ]);
  await user.click(screen.getByRole('button', { name: 'Versions' }));
  const panel = await screen.findByRole('complementary', { name: 'Versions' });
  expect(await within(panel).findByText('Version 3')).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Done' }));
  await waitFor(() => expect(screen.queryByRole('textbox', { name: 'Markdown' })).toBeNull());
  expect(await screen.findByText('First sentence. Typed in the work item.')).toBeInTheDocument();
  const history = screen.getByRole('complementary', { name: 'Versions' });
  const saved = (await within(history).findByText('Version 3')).closest('li')!;
  expect(within(saved).getByText('You · edited the page', { exact: true })).toBeVisible();
  const outside = within(history).getByText('Version 2').closest('li')!;
  expect(within(outside).getByText('Your editor · changed outside Cowork', { exact: true })).toBeVisible();
  expect(state.saves).toHaveLength(1);
});

it('leaves selections in the reader, opens with the footer keyboard control, and stays in Edit until Done saves', async () => {
  const user = userEvent.setup();
  const itemNote = { ...note, page_id: 'description-done' };
  const state = sidecar(itemNote, ['Select this sentence.']);
  render(<WorkItemDescription notesPageId={itemNote.page_id} />);
  const text = await screen.findByText('Select this sentence.');
  const selection = window.getSelection()!;
  const range = document.createRange();
  range.selectNodeContents(text);
  selection.removeAllRanges();
  selection.addRange(range);
  try {
    fireEvent.click(text);
    await settle();
    expect(screen.queryByRole('textbox', { name: 'Markdown' })).toBeNull();
  } finally {
    selection.removeAllRanges();
  }
  await user.tab();
  expect(screen.getByRole('button', { name: 'click to edit' })).toHaveFocus();
  await user.keyboard('{Enter}');
  const editor = await openEditor();
  append(editor, '\nPending line.');
  state.failures.push(500);
  await user.click(screen.getByRole('button', { name: 'Done' }));
  expect(await screen.findByRole('button', { name: 'Retry' })).toBeInTheDocument();
  expect(editor.state.sliceDoc()).toBe('Select this sentence.\nPending line.');
  expect(screen.getByRole('button', { name: 'Done' })).toBeVisible();
  await user.click(screen.getByRole('button', { name: 'Retry' }));
  expect(await screen.findByText('Saved, version 2')).toBeInTheDocument();
  append(editor, '\nLast line.');
  await user.click(screen.getByRole('button', { name: 'Done' }));
  expect(await screen.findByText('Select this sentence. Pending line. Last line.')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'click to edit' })).toHaveFocus();
  expect(screen.getByRole('heading', { name: 'User story' })).toHaveClass('sr-only');
});

it('opens a note page, names the agent\'s new version by its label, and Merge keeps both texts on the new base', async () => {
  const user = userEvent.setup();
  const state = sidecar(note, ['One.\n', 'Two.\n', 'Three.\n', 'Four.\n', NOTE_5]);
  /* The work item's note as the Library lists it: no writer, so a version
     names the agent that saved it. */
  const page = render(<LibraryPage {...pageProps} summary={note} />);
  const view = await openEditor();
  append(view, 'Check the logs.\n');
  agentSaves(state, NOTE_6, { actor: START, actorName: 'start-work-12', flowAgent: 'start_work' });
  page.rerender(<LibraryPage {...pageProps} summary={{ ...note, head_version: 6 }} />);
  expect(await screen.findByText('Plan saved version 6 while you were editing.')).toBeInTheDocument();
  /* The line takes no role of its own: the two regions are the page's. */
  expect(screen.getAllByRole('status')).toHaveLength(2);
  expect(noticeRegion()).toHaveTextContent('Plan saved version 6 while you were editing.');

  await user.click(screen.getByRole('button', { name: 'Show diff' }));
  expect(await screen.findByRole('heading', { name: 'Version 5 · you' })).toBeInTheDocument();
  expect(screen.getByRole('heading', { name: 'Version 6 · Plan' })).toBeInTheDocument();
  /* The board draws the editor's diff with no close button: Show diff closes
     it again. */
  expect(screen.queryByRole('button', { name: 'Close the diff' })).toBeNull();
  expect(screen.getByRole('button', { name: 'Show diff' })).toHaveAttribute('aria-pressed', 'true');
  await user.click(screen.getByRole('button', { name: 'Show diff' }));
  expect(screen.queryByRole('heading', { name: 'Version 5 · you' })).toBeNull();
  expect(screen.getByRole('button', { name: 'Show diff' })).toHaveAttribute('aria-pressed', 'false');
  /* The editor takes focus back, so Cmd-S still saves. */
  await waitFor(() => expect(screen.getByRole('textbox', { name: 'Markdown' })).toHaveFocus());

  await user.click(screen.getByRole('button', { name: 'Merge' }));
  await waitFor(() => expect(view.state.sliceDoc()).toBe(NOTE_6 + 'Check the logs.\n'));
  await waitFor(() => expect(screen.queryByText('Plan saved version 6 while you were editing.')).toBeNull());
  expect(screen.getByText('Saving…')).toBeInTheDocument();
  /* Merge's button went with the bar, and the editor has focus again, so
     the person's Cmd-S reaches it. */
  await waitFor(() => expect(screen.getByRole('textbox', { name: 'Markdown' })).toHaveFocus());
  pressSaveWhereFocused();
  await waitFor(() => expect(state.saves).toEqual([{ base_version: 6, body_markdown: NOTE_6 + 'Check the logs.\n' }]));
  expect(await screen.findByText('Saved')).toBeInTheDocument();
  expect(screen.queryByText(/saved at once/)).toBeNull();
});

it('stops Merge on a line both sides changed and opens the clash view in the editor\'s place', async () => {
  const user = userEvent.setup();
  const state = sidecar(note, ['One.\n', 'Two.\n', 'Three.\n', 'Four.\n', NOTE_5]);
  const page = render(session(pageDetail(note, 5, NOTE_5), 5));
  const view = await openEditor();
  replace(view, 'The cookie parser throws.', 'The cookie parser throws twice.');
  agentSaves(state, NOTE_6);
  page.rerender(session(pageDetail(note, 5, NOTE_5), 6));
  await user.click(await screen.findByRole('button', { name: 'Merge' }));
  expect(await screen.findByText('Merge stopped: you and Build changed the same lines. Each clash is marked.'))
    .toBeInTheDocument();
  expect(screen.getByRole('heading', { name: 'Your draft' })).toBeInTheDocument();
  expect(screen.getByRole('heading', { name: 'Version 6 · Build' })).toBeInTheDocument();
  /* The draft stays as the user left it, on its base, in the hidden editor. */
  const editor = screen.getByRole('textbox', { name: 'Markdown' });
  expect(editor.closest('.hidden')).not.toBeNull();
  expect(view.state.sliceDoc()).toBe(NOTE_5.replace('throws.', 'throws twice.'));
  expect(screen.getByTestId('base')).toHaveTextContent('5');
  await user.click(screen.getByRole('button', { name: 'Back to the draft' }));
  expect(screen.queryByRole('heading', { name: 'Your draft' })).toBeNull();
  expect(editor.closest('.hidden')).toBeNull();
  await waitFor(() => expect(editor).toHaveFocus());
  pressSaveWhereFocused();
  await waitFor(() => expect(state.saves).toEqual([
    { base_version: 5, body_markdown: NOTE_5.replace('throws.', 'throws twice.') },
  ]));
});

it('takes in an agent\'s version on Merge with nothing unsaved, and leaves nothing to save', async () => {
  const user = userEvent.setup();
  const state = sidecar(note, ['One.\n', 'Two.\n', 'Three.\n', 'Four.\n', NOTE_5]);
  const page = render(session(pageDetail(note, 5, NOTE_5), 5));
  const view = await openEditor();
  agentSaves(state, NOTE_6);
  page.rerender(session(pageDetail(note, 5, NOTE_5), 6));
  await user.click(await screen.findByRole('button', { name: 'Merge' }));
  /* A draft with no change opens the newer version in a new document. */
  await waitFor(() => expect(editorView()).not.toBe(view));
  expect(editorView().state.sliceDoc()).toBe(NOTE_6);
  expect(screen.getByTestId('base')).toHaveTextContent('6');
  expect(bar()).toHaveTextContent(/^$/);
  await waitFor(() => expect(screen.getByRole('textbox', { name: 'Markdown' })).toHaveFocus());
  pressSave();
  await settle();
  cleanup();
  await new Promise(resolve => { setTimeout(resolve, 0); });
  expect(state.saves).toEqual([]);
  expect(localStorage.getItem('cowork:library-page-draft:note-1:6')).toBeNull();
});

it('compares a version in Activity\'s place in Edit, and gives the Activity view focus when the diff closes', async () => {
  const user = userEvent.setup();
  sidecar(findings, [PAGE_1, 'Version 2 of the page.\n']);
  render(<LibraryPage {...pageProps} summary={{ ...findings, head_version: 2 }} />);
  await openEditor();
  const versions = await showActivity(user);
  await user.click(await within(versions).findByRole('button', { name: /^Version 1/ }));
  await user.click(within(versions).getByRole('button', { name: 'Compare with yours' }));
  expect(await within(versions).findByRole('region', { name: 'Version 1 and version 2' })).toBeInTheDocument();
  expect(within(versions).queryByRole('button', { name: /^Version 1/ })).toBeNull();
  await user.click(within(versions).getByRole('button', { name: 'Close the diff' }));
  await waitFor(() => expect(versions).toHaveFocus());
  expect(await within(versions).findByRole('button', { name: /^Version 1/ })).toBeInTheDocument();
});

it('closes Activity\'s diff on the Page pill, where Merge takes in the newer version and gives the editor focus back', async () => {
  const user = userEvent.setup();
  const state = sidecar(compared, [PAGE_1, 'Version 2 of the page.\n\nA second paragraph.\n']);
  const page = render(<LibraryPage {...pageProps} summary={{ ...compared, head_version: 2 }} />);
  const view = await openEditor();
  replace(view, 'Version 2', 'Version two');
  agentSaves(state, 'Version 2 of the page.\n\nA second paragraph, by Build.\n');
  page.rerender(<LibraryPage {...pageProps} summary={{ ...compared, head_version: 3 }} />);
  expect(await screen.findByText('Build saved version 3 while you were editing.')).toBeInTheDocument();

  const versions = await showActivity(user);
  await user.click(await within(versions).findByRole('button', { name: /^Version 1/ }));
  await user.click(within(versions).getByRole('button', { name: 'Compare with yours' }));
  expect(await within(versions).findByRole('region', { name: 'Version 1 and version 3' })).toBeInTheDocument();
  await user.click(screen.getByRole('tab', { name: 'Page' }));
  expect(screen.queryByRole('region', { name: 'Version 1 and version 3' })).toBeNull();
  expect(screen.getByRole('textbox', { name: 'Markdown' })).toBeVisible();

  await user.click(screen.getByRole('button', { name: 'Merge' }));
  await waitFor(() => expect(view.state.sliceDoc()).toBe('Version two of the page.\n\nA second paragraph, by Build.\n'));
  expect(screen.getByRole('textbox', { name: 'Markdown' }).closest('.hidden')).toBeNull();
  await waitFor(() => expect(screen.getByRole('textbox', { name: 'Markdown' })).toHaveFocus());
});

it('keeps both versions when the draft saves before Merge, and says so', async () => {
  const user = userEvent.setup();
  const state = sidecar(note, ['One.\n', 'Two.\n', 'Three.\n', 'Four.\n', NOTE_5]);
  const page = render(session(pageDetail(note, 5, NOTE_5), 5));
  const view = await openEditor();
  append(view, 'Check the logs.\n');
  agentSaves(state, NOTE_6);
  page.rerender(session(pageDetail(note, 5, NOTE_5), 6));
  await screen.findByText('Build saved version 6 while you were editing.');
  pressSave();
  expect(await screen.findByText('2 versions were saved at once, 6 and 7. Both are kept.')).toBeInTheDocument();
  /* The raced line reports the last save, so it sits after the body, not over it. */
  expect(afterBodyRegion()).toHaveTextContent('2 versions were saved at once, 6 and 7. Both are kept.');
  expect(noticeRegion()).not.toHaveTextContent(/saved at once/);
  expect(state.saves).toEqual([{ base_version: 5, body_markdown: NOTE_5 + 'Check the logs.\n' }]);
  expect(screen.queryByText('Build saved version 6 while you were editing.')).toBeNull();
  expect(within(bar()).getByText('Saved, version 7')).toBeInTheDocument();
  /* Show the diff opens the race's diff in the editor's place and closes it again. */
  const showRace = screen.getByRole('button', { name: 'Show the diff' });
  await user.click(showRace);
  expect(await screen.findByRole('region', { name: 'Version 6 and version 7' })).toBeInTheDocument();
  expect(showRace).toHaveAttribute('aria-pressed', 'true');
  await user.click(showRace);
  expect(screen.queryByRole('region', { name: 'Version 6 and version 7' })).toBeNull();
  await waitFor(() => expect(screen.getByRole('textbox', { name: 'Markdown' })).toHaveFocus());
  /* The next change starts new work, so the line about the last save goes. */
  append(view, 'More.\n');
  expect(screen.queryByText(/saved at once/)).toBeNull();
});

/* NOTE_5 with the user's title, the line the user's own save keeps. */
const SAFARI_5 = NOTE_5.replace('# Fix login', '# Fix login on Safari');

it('keeps the line the user\'s idle save holds on Merge when Build saves from the version before that save', async () => {
  const user = userEvent.setup();
  const state = sidecar(note, ['One.\n', 'Two.\n', 'Three.\n', 'Four.\n', NOTE_5]);
  const page = render(session(pageDetail(note, 5, NOTE_5), 5));
  const view = await openEditor();
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  replace(view, '# Fix login', '# Fix login on Safari');
  await act(() => vi.advanceTimersByTimeAsync(IDLE_MS));
  await act(() => vi.advanceTimersByTimeAsync(100));
  vi.useRealTimers();
  expect(await within(bar()).findByText('Saved, version 6')).toBeInTheDocument();
  expect(state.saves).toEqual([{ base_version: 5, body_markdown: SAFARI_5 }]);
  replace(view, 'Retry once.', 'Retry once, then report.');
  /* Build read version 5 before the user's save landed, and saves 7 from it. */
  agentSaves(state, NOTE_6, { actor: BUILD, base: 5 });
  page.rerender(session(pageDetail(note, 5, NOTE_5), 7));
  expect(await screen.findByText('Build saved version 7 while you were editing.')).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Merge' }));
  const merged = '# Fix login on Safari\n\nThe cookie parser throws on an empty header.\n\nRetry once, then report.\n';
  await waitFor(() => expect(editorView().state.sliceDoc()).toBe(merged));
  expect(screen.getByTestId('base')).toHaveTextContent('7');
  pressSave();
  await waitFor(() => expect(state.saves).toEqual([
    { base_version: 5, body_markdown: SAFARI_5 }, { base_version: 7, body_markdown: merged },
  ]));
});

it('keeps the user\'s raced save and both of Build\'s versions on Merge when Build saves again from its own raced version', async () => {
  const user = userEvent.setup();
  const state = sidecar(note, ['One.\n', 'Two.\n', 'Three.\n', 'Four.\n', NOTE_5]);
  const page = render(session(pageDetail(note, 5, NOTE_5), 5));
  replace(await openEditor(), '# Fix login', '# Fix login on Safari');
  agentSaves(state, NOTE_6);
  page.rerender(session(pageDetail(note, 5, NOTE_5), 6));
  await screen.findByText('Build saved version 6 while you were editing.');
  pressSave();
  expect(await screen.findByText('2 versions were saved at once, 6 and 7. Both are kept.')).toBeInTheDocument();
  /* Build goes on from its own version 6, which the draft never took in, and saves 8. */
  agentSaves(state, NOTE_6.replace('Retry once.', 'Retry twice.'), { actor: BUILD, base: 6 });
  page.rerender(session(pageDetail(note, 5, NOTE_5), 8));
  expect(await screen.findByText('Build saved version 8 while you were editing.')).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Merge' }));
  const merged = '# Fix login on Safari\n\nThe cookie parser throws on an empty header.\n\nRetry twice.\n';
  await waitFor(() => expect(editorView().state.sliceDoc()).toBe(merged));
  expect(screen.getByTestId('base')).toHaveTextContent('8');
  pressSave();
  await waitFor(() => expect(state.saves).toEqual([
    { base_version: 5, body_markdown: SAFARI_5 }, { base_version: 8, body_markdown: merged },
  ]));
});

it('merges a draft with nothing typed since its save, rather than taking whole a newer version saved from before that save', async () => {
  const user = userEvent.setup();
  const state = sidecar(note, ['One.\n', 'Two.\n', 'Three.\n', 'Four.\n', NOTE_5]);
  const page = render(session(pageDetail(note, 5, NOTE_5), 5));
  const view = await openEditor();
  replace(view, '# Fix login', '# Fix login on Safari');
  pressSave();
  expect(await within(bar()).findByText('Saved, version 6')).toBeInTheDocument();
  agentSaves(state, NOTE_6, { actor: BUILD, base: 5 });
  page.rerender(session(pageDetail(note, 5, NOTE_5), 7));
  await user.click(await screen.findByRole('button', { name: 'Merge' }));
  const merged = '# Fix login on Safari\n\nThe cookie parser throws on an empty header.\n\nRetry once.\n';
  await waitFor(() => expect(editorView().state.sliceDoc()).toBe(merged));
  expect(screen.getByTestId('base')).toHaveTextContent('7');
  expect(within(bar()).getByText('Unsaved changes')).toBeInTheDocument();
  pressSave();
  await waitFor(() => expect(state.saves).toEqual([
    { base_version: 5, body_markdown: SAFARI_5 }, { base_version: 7, body_markdown: merged },
  ]));
});

it('stops Merge with every line marked when the version list links the newer version to no version the draft builds on', async () => {
  const user = userEvent.setup();
  const state = sidecar(note, ['One.\n', 'Two.\n', 'Three.\n', 'Four.\n', NOTE_5]);
  const page = render(session(pageDetail(note, 5, NOTE_5), 5));
  const view = await openEditor();
  append(view, 'Check the logs.\n');
  agentSaves(state, NOTE_6, { actor: BUILD, base: null });
  page.rerender(session(pageDetail(note, 5, NOTE_5), 6));
  await user.click(await screen.findByRole('button', { name: 'Merge' }));
  expect(await screen.findByText('Merge stopped: you and Build changed the same lines. Each clash is marked.'))
    .toBeInTheDocument();
  const clashLines = (side: string) => Array.from(
    screen.getByRole('textbox', { name: side }).querySelectorAll('.cm-line.cm-clashLine'), line => line.textContent);
  expect(clashLines('Your draft')).toEqual([
    'Clash: # Fix login', '', 'The cookie parser throws.', '', 'Retry once.', 'Check the logs.',
  ]);
  expect(clashLines('Version 6 · Build')).toEqual([
    'Clash: # Fix login', '', 'The cookie parser throws on an empty header.', '', 'Retry once.',
  ]);
  /* The draft stays as the user left it, on its base. */
  expect(view.state.sliceDoc()).toBe(NOTE_5 + 'Check the logs.\n');
  expect(screen.getByTestId('base')).toHaveTextContent('5');
});

/* Cmd-Z, or Ctrl-Z off macOS, as a browser builds the key, sent to the editor. */
function pressUndo() {
  const event = new KeyboardEvent('keydown', {
    key: 'z', code: 'KeyZ', keyCode: 90, ctrlKey: !MAC, metaKey: MAC, bubbles: true, cancelable: true, view: window,
  });
  act(() => { screen.getByRole('textbox', { name: 'Markdown' }).dispatchEvent(event); });
}

it('keeps the merged text on Cmd-Z after a clean Merge, and saves it on the newer version', async () => {
  const user = userEvent.setup();
  const state = sidecar(note, ['One.\n', 'Two.\n', 'Three.\n', 'Four.\n', NOTE_5]);
  const page = render(session(pageDetail(note, 5, NOTE_5), 5));
  const view = await openEditor();
  append(view, 'Check the logs.\n');
  agentSaves(state, NOTE_6);
  page.rerender(session(pageDetail(note, 5, NOTE_5), 6));
  await user.click(await screen.findByRole('button', { name: 'Merge' }));
  await waitFor(() => expect(view.state.sliceDoc()).toBe(NOTE_6 + 'Check the logs.\n'));
  /* Typing after the merge stays a step that Cmd-Z takes back, and the
     merge itself is where the history starts. */
  append(view, 'More.\n');
  pressUndo();
  expect(view.state.sliceDoc()).toBe(NOTE_6 + 'Check the logs.\n');
  pressUndo();
  expect(view.state.sliceDoc()).toBe(NOTE_6 + 'Check the logs.\n');
  expect(screen.getByTestId('base')).toHaveTextContent('6');
  pressSave();
  await waitFor(() => expect(state.saves).toEqual([{ base_version: 6, body_markdown: NOTE_6 + 'Check the logs.\n' }]));
  expect(await screen.findByText('Saved, version 7')).toBeInTheDocument();
});

it('gives the editor its place and focus back when a save from the clash view moves the base past the version it clashed with', async () => {
  const user = userEvent.setup();
  const state = sidecar(note, ['One.\n', 'Two.\n', 'Three.\n', 'Four.\n', NOTE_5]);
  const page = render(<LibraryPage {...pageProps} summary={note} />);
  replace(await openEditor(), 'The cookie parser throws.', 'The cookie parser throws twice.');
  agentSaves(state, NOTE_6);
  page.rerender(<LibraryPage {...pageProps} summary={{ ...note, head_version: 6 }} />);
  await user.click(await screen.findByRole('button', { name: 'Merge' }));
  const back = await screen.findByRole('button', { name: 'Back to the draft' });
  await waitFor(() => expect(back).toHaveFocus());
  pressSaveWhereFocused();
  expect(await screen.findByText('2 versions were saved at once, 6 and 7. Both are kept.')).toBeInTheDocument();
  expect(state.saves).toEqual([{ base_version: 5, body_markdown: NOTE_5.replace('throws.', 'throws twice.') }]);
  expect(screen.queryByRole('heading', { name: 'Your draft' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Back to the draft' })).toBeNull();
  const editor = screen.getByRole('textbox', { name: 'Markdown' });
  expect(editor.closest('.hidden')).toBeNull();
  await waitFor(() => expect(editor).toHaveFocus());
});

it('marks the base in Activity only while the page has an unsaved change', async () => {
  const user = userEvent.setup();
  sidecar(findings, [PAGE_1, 'Version 2 of the page.\n']);
  render(<LibraryPage {...pageProps} summary={{ ...findings, head_version: 2 }} />);
  const view = await openEditor();
  const clean = await showActivity(user);
  await within(clean).findByRole('button', { name: /^Version 1/ });
  expect(within(clean).queryByText('You · your edit starts here')).toBeNull();
  await user.click(screen.getByRole('tab', { name: 'Page' }));
  append(view, 'Draft.\n');
  const versions = await showActivity(user);
  expect(await within(versions).findByText('You · your edit starts here')).toBeInTheDocument();
  expect(within(versions).getAllByText('You · your edit starts here')).toHaveLength(1);
});

it('leaves Z to the editor in Edit, and keeps the page\'s menu, Remind me later in it, in the bar', async () => {
  const user = userEvent.setup();
  sidecar(findings, [PAGE_1]);
  const onRemind = vi.fn();
  render(<LibraryPage {...pageProps} summary={findings} onRemind={onRemind} />);
  await openEditor();
  const content = screen.getByRole('textbox', { name: 'Markdown' });
  act(() => { content.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', bubbles: true, cancelable: true })); });
  expect(onRemind).not.toHaveBeenCalled();
  const more = screen.getByRole('button', { name: 'More actions' });
  await user.click(more);
  const menu = await screen.findByRole('menu');
  expect(within(menu).getAllByRole('menuitem').map(item => item.textContent)).toEqual([
    'Remind me laterZ', 'Update it with an agent', 'Copy address', 'View Markdown' + (MAC ? '⌘⇧M' : 'Ctrl+Shift+M'),
  ]);
  await user.click(within(menu).getByRole('menuitem', { name: /Remind me later/ }));
  expect(onRemind).toHaveBeenCalledWith(expect.objectContaining({ page_id: findings.page_id }), more);
});

it('leaves h, n, Shift+C and ] to the editor, so they only type', async () => {
  const user = userEvent.setup();
  sidecar(note, [NOTE_5]);
  render(session(pageDetail(note, 1, NOTE_5), 1));
  const view = await openEditor();
  const content = screen.getByRole('textbox', { name: 'Markdown' });
  const taken: string[] = [];
  const listen = (event: KeyboardEvent) => { if (acceptsFactoryShortcut(event)) taken.push(event.key); };
  const keys: [string, boolean][] = [['h', false], ['n', false], ['C', true], [']', false]];
  const press = (target: Element) => {
    for (const [key, shiftKey] of keys) {
      act(() => { target.dispatchEvent(new KeyboardEvent('keydown', { key, shiftKey, bubbles: true, cancelable: true })); });
    }
  };
  window.addEventListener('keydown', listen);
  try {
    /* Outside the editor, with focus on the document's body, the same keys
       reach a Factory shortcut's handler, so the check below can fail. */
    act(() => { content.blur(); });
    expect(document.activeElement).toBe(document.body);
    press(document.body);
    expect(taken).toEqual(['h', 'n', 'C', ']']);
    taken.length = 0;
    act(() => { view.focus(); });
    press(content);
    expect(taken).toEqual([]);
    /* In the editor, each key types its character at the caret. */
    await user.keyboard('hn{Shift>}C{/Shift}]');
    expect(taken).toEqual([]);
  } finally {
    window.removeEventListener('keydown', listen);
  }
  expect(view.state.sliceDoc()).toBe('hnC]' + NOTE_5);
});

it('restores a draft on an older version on that version when that version fails to load, and saves it from there', async () => {
  const state = sidecar(note, ['One.\n', 'Two.\n', 'Three.\n', 'Four.\n', NOTE_5]);
  state.failedReads = [3];
  storedDraft(note, 3, 'Three, edited.\n', Date.now() - 60_000);
  render(session(pageDetail(note, 5, NOTE_5), 5));
  const view = await openEditor();
  expect(view.state.sliceDoc()).toBe('Three, edited.\n');
  expect(screen.getByTestId('base')).toHaveTextContent('3');
  pressSave();
  await waitFor(() => expect(state.saves).toEqual([{ base_version: 3, body_markdown: 'Three, edited.\n' }]));
  expect(await screen.findByText('2 versions were saved at once, 5 and 6. Both are kept.')).toBeInTheDocument();
});

it('gives Back to the draft focus as Merge stops on a clash, so Cmd-S there saves the draft', async () => {
  const user = userEvent.setup();
  const state = sidecar(note, ['One.\n', 'Two.\n', 'Three.\n', 'Four.\n', NOTE_5]);
  const page = render(<LibraryPage {...pageProps} summary={note} />);
  replace(await openEditor(), 'The cookie parser throws.', 'The cookie parser throws twice.');
  agentSaves(state, NOTE_6);
  page.rerender(<LibraryPage {...pageProps} summary={{ ...note, head_version: 6 }} />);
  await user.click(await screen.findByRole('button', { name: 'Merge' }));
  const stopped = /^Merge stopped: you and .+ changed the same lines\. Each clash is marked\.$/;
  expect(await screen.findByRole('alert')).toHaveTextContent(/^Merge stopped:/);
  /* Focus moves into the region the stopped line names, onto its one action. */
  const back = within(screen.getByRole('region', { name: stopped })).getByRole('button', { name: 'Back to the draft' });
  await waitFor(() => expect(back).toHaveFocus());
  pressSaveWhereFocused();
  await waitFor(() => expect(state.saves).toEqual([
    { base_version: 5, body_markdown: NOTE_5.replace('throws.', 'throws twice.') },
  ]));
});

for (const [where, target] of [
  ['another pane', () => screen.getByRole('textbox', { name: 'Other pane' })],
  ['the right panel\'s toggle', () => screen.getByRole('button', { name: 'Details' })],
] as const) {
  it(`leaves focus on ${where}, which the user clicked while Merge loaded its versions, as Merge stops on a clash`, async () => {
    const user = userEvent.setup();
    const state = sidecar(note, ['One.\n', 'Two.\n', 'Three.\n', 'Four.\n', NOTE_5]);
    const shown = (summary: PageSummary) => <>
      <LibraryPage {...pageProps} summary={summary} />
      <textarea aria-label="Other pane" />
    </>;
    const page = render(shown(note));
    replace(await openEditor(), 'The cookie parser throws.', 'The cookie parser throws twice.');
    agentSaves(state, NOTE_6);
    page.rerender(shown({ ...note, head_version: 6 }));
    const read = hold();
    state.versionWait = read.wait;
    await user.click(await screen.findByRole('button', { name: 'Merge' }));
    await user.click(target());
    await read.release();
    expect(await screen.findByRole('alert')).toHaveTextContent(/^Merge stopped:/);
    await settle();
    expect(target()).toHaveFocus();
    /* The next key goes where the user put focus, so a Space presses no
       Back to the draft, and the clash view stays open. */
    await user.keyboard(' ');
    expect(screen.getByRole('alert')).toHaveTextContent(/^Merge stopped:/);
    expect(screen.getByRole('button', { name: 'Back to the draft' })).toBeInTheDocument();
  });
}

it('keeps focus on a button the mouse clicks on an editable page so Cmd-S still saves', async () => {
  const stop = blurButtonsAfterMouseClick();
  try {
    const user = userEvent.setup();
    const state = sidecar(findings, [PAGE_1]);
    render(<LibraryPage {...pageProps} summary={findings} />);
    const toggle = () => screen.getByRole('button', { name: 'Details' });
    append(await openEditor(), 'More.\n');
    await user.click(toggle());
    await new Promise(resolve => { requestAnimationFrame(resolve); });
    expect(toggle()).toHaveFocus();
    pressSaveWhereFocused();
    await waitFor(() => expect(state.saves).toEqual([{ base_version: 1, body_markdown: PAGE_1 + 'More.\n' }]));
  } finally {
    stop();
  }
});

it('gives the editor focus back when Retry starts its save, so Cmd-S keeps working', async () => {
  const user = userEvent.setup();
  const state = sidecar(note, [NOTE_5]);
  state.failures = [500, 500];
  render(session(pageDetail(note, 1, NOTE_5), 1));
  const view = await openEditor();
  append(view, 'Kept.\n');
  pressSave();
  expect(await within(bar()).findByText('Not saved: something went wrong')).toBeInTheDocument();
  await user.click(within(bar()).getByRole('button', { name: 'Retry' }));
  expect(screen.getByRole('textbox', { name: 'Markdown' })).toHaveFocus();
  expect(await within(bar()).findByText('Not saved: something went wrong')).toBeInTheDocument();
  expect(screen.getByRole('textbox', { name: 'Markdown' })).toHaveFocus();
  pressSaveWhereFocused();
  expect(await within(bar()).findByText('Saved, version 2')).toBeInTheDocument();
  expect(state.saves).toHaveLength(3);
});

it('gives the editor its place and focus back when a save takes away the line whose diff shows there', async () => {
  const state = sidecar(note, ['One.\n', 'Two.\n', 'Three.\n', 'Four.\n', NOTE_5]);
  const page = render(session(pageDetail(note, 5, NOTE_5), 5));
  const view = await openEditor();
  agentSaves(state, NOTE_6);
  page.rerender(session(pageDetail(note, 5, NOTE_5), 6));
  const showDiff = await screen.findByRole('button', { name: 'Show diff' });
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  append(view, 'Check the logs.\n');
  act(() => {
    showDiff.focus();
    showDiff.click();
  });
  expect(screen.getByRole('textbox', { name: 'Markdown' }).closest('.hidden')).not.toBeNull();
  /* The idle save lands as 7 over Build's 6, which moves the base past the newer line's version. */
  await act(() => vi.advanceTimersByTimeAsync(IDLE_MS));
  await act(() => vi.advanceTimersByTimeAsync(100));
  vi.useRealTimers();
  await waitFor(() => expect(state.saves).toEqual([{ base_version: 5, body_markdown: NOTE_5 + 'Check the logs.\n' }]));
  expect(await screen.findByText('2 versions were saved at once, 6 and 7. Both are kept.')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Show diff' })).toBeNull();
  expect(screen.queryByRole('region', { name: 'Version 5 and version 6' })).toBeNull();
  const editor = screen.getByRole('textbox', { name: 'Markdown' });
  expect(editor.closest('.hidden')).toBeNull();
  await waitFor(() => expect(editor).toHaveFocus());
});

it('keeps the newer version\'s diff in the editor\'s place while Activity compares versions, and shows it again on the Page pill', async () => {
  const user = userEvent.setup();
  const state = sidecar(diffOverDiff, [PAGE_1, 'Version 2 of the page.\n\nA second paragraph.\n']);
  const page = render(<LibraryPage {...pageProps} summary={{ ...diffOverDiff, head_version: 2 }} />);
  replace(await openEditor(), 'Version 2', 'Version two');
  agentSaves(state, 'Version 2 of the page.\n\nA second paragraph, by Build.\n');
  page.rerender(<LibraryPage {...pageProps} summary={{ ...diffOverDiff, head_version: 3 }} />);
  expect(await screen.findByText('Build saved version 3 while you were editing.')).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Show diff' }));
  expect(await screen.findByRole('region', { name: 'Version 2 and version 3' })).toBeInTheDocument();
  const versions = await showActivity(user);
  await user.click(await within(versions).findByRole('button', { name: /^Version 1/ }));
  await user.click(within(versions).getByRole('button', { name: 'Compare with yours' }));
  expect(await within(versions).findByRole('region', { name: 'Version 1 and version 3' })).toBeInTheDocument();
  await user.click(within(versions).getByRole('button', { name: 'Close the diff' }));
  await waitFor(() => expect(versions).toHaveFocus());
  await user.click(screen.getByRole('tab', { name: 'Page' }));
  expect(screen.getByRole('region', { name: 'Version 2 and version 3' })).toBeVisible();
  expect(screen.getByRole('button', { name: 'Show diff' })).toHaveAttribute('aria-pressed', 'true');
});

it.each([
  ['a CRLF page with a byte order mark, and an agent\'s LF version without one',
    '﻿# Fix login\r\n\r\nBody.\r\n', '# Fix login\n\nBody, by Build.\n'],
  ['a version that adds a byte order mark and nothing else', 'x\n', '﻿x\n'],
])('takes in the newer version whole on Merge with nothing unsaved, from %s, and leaves nothing to save', async (_name, before, after) => {
  const user = userEvent.setup();
  const state = sidecar(note, ['One.\n', 'Two.\n', 'Three.\n', 'Four.\n', before]);
  const page = render(session(pageDetail(note, 5, before), 5));
  await openEditor();
  agentSaves(state, after);
  page.rerender(session(pageDetail(note, 5, before), 6));
  await user.click(await screen.findByRole('button', { name: 'Merge' }));
  await waitFor(() => expect(screen.getByTestId('base')).toHaveTextContent('6'));
  expect(editorView().state.sliceDoc()).toBe(after.replace('﻿', ''));
  expect(bar()).toHaveTextContent(/^$/);
  pressSaveWhereFocused();
  await settle();
  cleanup();
  await new Promise(resolve => { setTimeout(resolve, 0); });
  expect(state.saves).toEqual([]);
});

it('takes the newer version\'s byte order mark and line break on Merge where the draft kept its base\'s', async () => {
  const user = userEvent.setup();
  const state = sidecar(note, ['One.\n', 'Two.\n', 'Three.\n', 'Four.\n', '﻿Title\r\n\r\nBody.\r\n']);
  const page = render(session(pageDetail(note, 5, '﻿Title\r\n\r\nBody.\r\n'), 5));
  replace(await openEditor(), 'Title', 'Title, mine');
  agentSaves(state, 'Title\n\nBody, by Build.\n');
  page.rerender(session(pageDetail(note, 5, '﻿Title\r\n\r\nBody.\r\n'), 6));
  await user.click(await screen.findByRole('button', { name: 'Merge' }));
  await waitFor(() => expect(screen.getByTestId('base')).toHaveTextContent('6'));
  expect(editorView().state.sliceDoc()).toBe('Title, mine\n\nBody, by Build.\n');
  pressSave(screen.getByRole('textbox', { name: 'Markdown' }));
  await waitFor(() => expect(state.saves).toEqual([{ base_version: 6, body_markdown: 'Title, mine\n\nBody, by Build.\n' }]));
});

it('stores the merged text, never the text before the merge, as the draft on the newer version on a Merge that opens a new document', async () => {
  const user = userEvent.setup();
  const before = '﻿Title\r\n\r\nBody.\r\n';
  const merged = 'Title, mine\n\nBody, by Build.\n';
  const state = sidecar(note, ['One.\n', 'Two.\n', 'Three.\n', 'Four.\n', before]);
  const page = render(session(pageDetail(note, 5, before), 5));
  replace(await openEditor(), 'Title', 'Title, mine');
  agentSaves(state, 'Title\n\nBody, by Build.\n');
  page.rerender(session(pageDetail(note, 5, before), 6));
  /* Each text the window stores as the page's draft on version 6. A crash
     right after any of these writes restores that text on version 6. A spy
     on Storage.prototype misses happy-dom's storage calls, so a storage that
     passes every call to the real one takes the window's place. */
  const storedOn6: string[] = [];
  const real = localStorage;
  const storage: Storage = {
    get length() { return real.length; },
    key: index => real.key(index),
    getItem: key => real.getItem(key),
    setItem: (key, value) => {
      if (key === 'cowork:library-page-draft:note-1:6') storedOn6.push((JSON.parse(value) as { text: string }).text);
      real.setItem(key, value);
    },
    removeItem: key => real.removeItem(key),
    clear: () => real.clear(),
  };
  vi.stubGlobal('localStorage', storage);
  try {
    await user.click(await screen.findByRole('button', { name: 'Merge' }));
    await waitFor(() => expect(screen.getByTestId('base')).toHaveTextContent('6'));
    expect(new Set(storedOn6)).toEqual(new Set([merged]));
  } finally {
    vi.unstubAllGlobals();
  }
});

it('keeps each line\'s own break on Merge when the newer version adds lines with another break and flips the most common one', async () => {
  const user = userEvent.setup();
  const base = 'l1\nl2\nl3\nx\r\n';
  const state = sidecar(mixedBreaks, [base]);
  const page = render(session(pageDetail(mixedBreaks, 1, base), 1));
  replace(await openEditor(), 'l1', 'L1');
  agentSaves(state, base + 't1\r\nt2\r\nt3\r\nt4\r\n');
  page.rerender(session(pageDetail(mixedBreaks, 1, base), 2));
  await user.click(await screen.findByRole('button', { name: 'Merge' }));
  await waitFor(() => expect(screen.getByTestId('base')).toHaveTextContent('2'));
  pressSave();
  /* Lines 2 and 3 break with LF in all three texts, so they keep it. */
  await waitFor(() => expect(state.saves).toEqual([
    { base_version: 2, body_markdown: 'L1\nl2\nl3\nx\r\nt1\r\nt2\r\nt3\r\nt4\r\n' },
  ]));
});

it('describes the editor by its page and by the way out of it, Esc then Tab', async () => {
  sidecar(note, [NOTE_5]);
  render(session(pageDetail(note, 1, NOTE_5), 1));
  await openEditor();
  expect(screen.getByRole('textbox', { name: 'Markdown' }))
    .toHaveAccessibleDescription('Editing “Fix login”. Press Esc, then Tab, to leave the editor.');
});

it('names each control character\'s placeholder in the user\'s language, and again when the language changes', async () => {
  /* A stray carriage return, a zero width space and a U+FEFF inside lines of a page that breaks lines with LF. */
  const text = '# Fix login\n\nThe cookie\rparser throws.​\n\nRetry﻿ once.\n';
  /* Each placeholder's title and aria-label, in the order of the text. */
  const placeholderNames = () => Array.from(screen.getByRole('textbox', { name: 'Markdown' }).querySelectorAll('.cm-specialChar'),
    span => [span.getAttribute('title'), span.getAttribute('aria-label')]);
  const named = (description: string) => [description, description];
  await changeLocale('ja');
  try {
    sidecar(note, [text]);
    render(session(pageDetail(note, 1, text), 1));
    await openEditor();
    await waitFor(() => expect(placeholderNames()).toEqual([
      named('制御文字 復帰'), named('制御文字 ゼロ幅スペース'), named('制御文字 ゼロ幅ノーブレークスペース'),
    ]));
    await act(() => changeLocale('de'));
    await waitFor(() => expect(placeholderNames()).toEqual([
      named('Steuerzeichen Wagenrücklauf'), named('Steuerzeichen breitenloses Leerzeichen'),
      named('Steuerzeichen breitenloses geschütztes Leerzeichen'),
    ]));
    expect(editorView().state.sliceDoc()).toBe(text);
  } finally {
    await changeLocale('en');
  }
});

it('opens a stored draft in one pane when two panes of the page mount at once, and saves nothing', async () => {
  const state = sidecar(twiceClaimed, [PAGE_1]);
  storedDraft(twiceClaimed, 1, PAGE_1 + '\nRestored.\n', Date.now() - 60_000);
  const opened = pageDetail(twiceClaimed, 1, PAGE_1);
  render(<>
    <section aria-label="Left pane"><LibraryPage {...pageProps} summary={twiceClaimed} opened={opened} /></section>
    <section aria-label="Right pane"><LibraryPage {...pageProps} summary={twiceClaimed} opened={opened} navigationActive={false} /></section>
  </>);
  await openEditor();
  expect(await screen.findByText(/Unsaved draft restored/)).toBeInTheDocument();
  await settle();
  expect(screen.getAllByRole('textbox', { name: 'Markdown' })).toHaveLength(1);
  expect(screen.getAllByText(/Unsaved draft restored/)).toHaveLength(1);
  expect(state.saves).toEqual([]);
});

it('opens a page that mounts with its detail in Edit on its stored draft under StrictMode, which mounts it twice', async () => {
  const state = sidecar(strictRestored, [PAGE_1]);
  storedDraft(strictRestored, 1, PAGE_1 + '\nTyped before the reload.\n', Date.now() - 60_000);
  render(<StrictMode>
    <LibraryPage {...pageProps} summary={strictRestored} opened={pageDetail(strictRestored, 1, PAGE_1)} />
  </StrictMode>);
  expect((await openEditor()).state.sliceDoc()).toBe(PAGE_1 + '\nTyped before the reload.\n');
  expect(await screen.findByText(/Unsaved draft restored/)).toBeInTheDocument();
  expect(editorView().contentDOM).not.toHaveFocus();
  await settle();
  expect(state.saves).toEqual([]);
});

it('opens without restoring a draft that matches the page after a lost answer', async () => {
  const saved = PAGE_1 + '\nSaved before the reload.\n';
  const state = sidecar(savedDraft, [PAGE_1, saved]);
  storedDraft(savedDraft, 1, saved, Date.now() - 60_000);
  render(<LibraryPage {...pageProps} summary={{ ...savedDraft, head_version: 2 }} />);
  expect((await openEditor()).state.sliceDoc()).toBe(saved);
  await settle();
  expect(screen.queryByText(/Unsaved draft restored/)).toBeNull();
  expect(screen.queryByText(/while you were editing/)).toBeNull();
  expect(screen.queryByText('Unsaved changes')).toBeNull();
  pressSave();
  await settle();
  expect(state.saves).toEqual([]);
});

it('saves nothing on Cmd-S in a dialog or a menu the page opens in Edit, or on the other platform\'s modifier', async () => {
  const user = userEvent.setup();
  const state = sidecar(inDialog, [PAGE_1, 'Version 2 of the page.\n']);
  render(<LibraryPage {...pageProps} summary={{ ...inDialog, head_version: 2 }} />);
  append(await openEditor(), 'Draft line.\n');
  const versions = await showActivity(user);
  pressSave(screen.getByRole('tab', { name: 'Activity' }), true);

  await user.click(await within(versions).findByRole('button', { name: /^Version 1/ }));
  await user.click(within(versions).getByRole('button', { name: 'Restore version 1' }));
  const dialog = await screen.findByRole('dialog', { name: 'Restore version 1?' });
  await waitFor(() => expect(dialog).toContainElement(document.activeElement as HTMLElement | null));
  pressSaveWhereFocused();
  await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));

  const title = screen.getByRole('heading', { level: 1 }).closest<HTMLElement>('.library-page-title')!;
  await user.click(within(title).getByRole('button', { name: 'More actions' }));
  const menu = await screen.findByRole('menu');
  await waitFor(() => expect(menu).toContainElement(document.activeElement as HTMLElement | null));
  pressSaveWhereFocused();
  await settle();
  expect(state.saves).toEqual([]);
});

it('keeps a restored draft and Discard available while hidden and after the page shows', async () => {
  const state = sidecar(hiddenRestored, [PAGE_1]);
  storedDraft(hiddenRestored, 1, PAGE_1 + '\nRestored.\n', Date.now() - 60_000);
  const hidden = { ...pageProps, summary: hiddenRestored, navigationActive: false };
  /* Faked from the start, so a timer the hidden page starts runs out below. */
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'], shouldAdvanceTime: true });
  const page = render(<LibraryPage {...hidden} visible={false} />);
  await settle();
  await act(() => vi.advanceTimersByTimeAsync(IDLE_MS + 100));
  expect(state.saves).toEqual([]);
  page.rerender(<LibraryPage {...hidden} visible />);
  await openEditor();
  await act(() => vi.advanceTimersByTimeAsync(IDLE_MS + 100));
  expect(screen.getByText(/Unsaved draft restored/)).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Discard' })).toBeInTheDocument();
  expect(state.saves).toEqual([]);
});

it('saves typed text after 1500 ms even when the page is hidden', async () => {
  const state = sidecar(hiddenTyped, [PAGE_1]);
  const shown = { ...pageProps, summary: hiddenTyped };
  const page = render(<LibraryPage {...shown} visible />);
  const view = await openEditor();
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  append(view, 'Typed before switching tabs.\n');
  page.rerender(<LibraryPage {...shown} visible={false} />);
  await act(() => vi.advanceTimersByTimeAsync(1499));
  expect(state.saves).toEqual([]);
  await act(() => vi.advanceTimersByTimeAsync(1));
  vi.useRealTimers();
  await waitFor(() => expect(state.saves).toEqual([
    { base_version: 1, body_markdown: PAGE_1 + 'Typed before switching tabs.\n' },
  ]));
});

it('leaves focus where it is when a page restores a draft in a pane without the user\'s focus', async () => {
  sidecar(unfocused, [PAGE_1]);
  storedDraft(unfocused, 1, PAGE_1 + '\nRestored.\n', Date.now() - 60_000);
  render(<>
    <button type="button">Working here</button>
    <LibraryPage {...pageProps} summary={unfocused} navigationActive={false} />
  </>);
  screen.getByRole('button', { name: 'Working here' }).focus();
  await openEditor();
  await settle();
  expect(screen.getByRole('button', { name: 'Working here' })).toHaveFocus();
});

it('restores the saved scroll position on a new visit after navigating away', async () => {
  sidecar(revisited, [PAGE_1]);
  const page = render(<LibraryPage {...pageProps} summary={revisited} />);
  const view = await openEditor();
  view.scrollDOM.scrollTop = 300;
  fireEvent.scroll(view.scrollDOM);

  /* A link opens another page, and Back opens this one at the place its history saved. */
  page.rerender(<LibraryPage {...pageProps} summary={compared} />);
  await settle();
  page.rerender(<LibraryPage {...pageProps} summary={revisited} initialScrollTop={800} />);
  const returned = await openEditor();
  await waitFor(() => expect(returned.scrollDOM.scrollTop).toBe(800));
});

it('keeps the same scroll position and caret when switching to Markdown and back', async () => {
  const user = userEvent.setup();
  sidecar(scrolled, [PAGE_1]);
  render(<LibraryPage {...pageProps} summary={scrolled} line={1} />);
  const view = await openEditor();
  act(() => view.dispatch({ selection: { anchor: 4 } }));
  view.scrollDOM.scrollTop = 300;
  fireEvent.scroll(view.scrollDOM);
  await user.click(markdownToggle());
  await user.click(markdownToggle());
  expect(editorView()).toBe(view);
  expect(view.scrollDOM.scrollTop).toBe(300);
  expect(view.state.selection.main.head).toBe(4);
});

it('scrolls to a requested line without taking focus or changing the caret', async () => {
  const text = Array.from({ length: 6 }, (_, at) => `Paragraph ${at + 1}.`).join('\n\n') + '\n';
  sidecar(placed, [text]);
  const scroll = vi.spyOn(EditorView, 'scrollIntoView');
  onTestFinished(() => scroll.mockRestore());
  render(<LibraryPage {...pageProps} summary={placed} line={5} />);
  const view = await openEditor();
  expect(scroll).toHaveBeenCalledWith(view.state.doc.line(5).from, { y: 'start' });
  expect(view.contentDOM).not.toHaveFocus();
  expect(view.state.selection.main.head).toBe(0);
});

/* The workspace with a work item and a Library page as steps in one pane. */
function WorkspaceWithPage() {
  const tabs = useWorkspaceTabs('account');
  return <>
    <button type="button" onClick={() => tabs.open({ kind: 'workItem', id: '12', title: 'Fix login' })}>Open item</button>
    <button type="button" onClick={() => tabs.open({ kind: 'page', id: inTab.page_id, workItemId: '12', title: inTab.title })}>Open page</button>
    <FactoryWorkspace tabs={tabs} renderRoute={(route, context) => route.kind === 'page'
      ? <LibraryPage {...pageProps} summary={inTab} visible={context.visible} navigationActive={context.active} />
      : <p>{route.title ?? route.kind}</p>} />
  </>;
}

/* The breadcrumb of the pane, or of the pane at `index` when the window is split. */
const breadcrumb = (index = 0) => screen.getAllByRole('navigation', { name: 'Where you are' })[index];

it('marks the page in the breadcrumb while its edit holds unsaved text, and keeps the draft through Back and Forward with no save', async () => {
  const user = userEvent.setup();
  const state = sidecar(inTab, [PAGE_1]);
  render(<WorkspaceWithPage />);
  await user.click(screen.getByRole('button', { name: 'Open item' }));
  await user.click(screen.getByRole('button', { name: 'Open page' }));
  expect(within(breadcrumb()).queryByText('Unsaved changes')).toBeNull();
  append(await openEditor(), 'Typed in the pane.\n');
  expect(breadcrumb()).toHaveTextContent(inTab.title + 'Unsaved changes');

  await user.click(screen.getByRole('button', { name: 'Back' }));
  expect(screen.queryByRole('textbox', { name: 'Markdown' })).toBeNull();
  expect(breadcrumb()).toHaveTextContent('Fix login');
  expect(within(breadcrumb()).queryByText('Unsaved changes')).toBeNull();
  await user.click(screen.getByRole('button', { name: 'Forward' }));
  expect(editorView().state.sliceDoc()).toBe(PAGE_1 + 'Typed in the pane.\n');
  await settle();
  expect(state.saves).toEqual([]);

  pressSave();
  await waitFor(() => expect(within(breadcrumb()).queryByText('Unsaved changes')).toBeNull());
  expect(state.saves).toEqual([{ base_version: 1, body_markdown: PAGE_1 + 'Typed in the pane.\n' }]);
});

it('keeps the editor, unsaved draft and breadcrumb mark when switching work item tabs', async () => {
  const state = sidecar(splitMarks, [PAGE_1]);
  render(<KeyedWorkspace page={splitMarks} />);
  const user = await typeInPane(splitMarks, 'Typed before switching.\n');
  const initial = editorView();
  await user.click(screen.getByRole('button', { name: 'Open another item' }));
  expect(screen.queryByRole('textbox', { name: 'Markdown' })).toBeNull();
  expect(within(breadcrumb()).queryByText('Unsaved changes')).toBeNull();
  await user.click(screen.getByRole('tab', { name: 'Fix login' }));
  expect(editorView()).toBe(initial);
  expect(editorView().state.sliceDoc()).toContain('Typed before switching.');
  expect(breadcrumb()).toHaveTextContent(splitMarks.title + 'Unsaved changes');
  await settle();
  expect(state.saves).toEqual([]);
});

it('keeps the bar\'s live save text in the page from the start, so a screen reader reads its first "Unsaved changes"', async () => {
  sidecar(note, [NOTE_5]);
  render(session(pageDetail(note, 1, NOTE_5), 1));
  const view = await openEditor();
  const live = bar().querySelector('[aria-live="polite"]');
  expect(live).not.toBeNull();
  expect(live).toBeEmptyDOMElement();
  const changes = watchAdditions();
  append(view, 'Typed.\n');
  expect(live).toHaveTextContent('Unsaved changes');
  expect(changes.addedInto(live)).toBe(true);
  changes.stop();
});

it('places the title, save error, Retry, More and Markdown toggle before the editor in reading order', async () => {
  const state = sidecar(ordered, [PAGE_1]);
  state.failures = [500];
  render(<LibraryPage {...pageProps} summary={ordered} />);
  append(await openEditor(), 'Typed.\n');
  pressSave();
  const text = await screen.findByText('Not saved: something went wrong');
  const shown = [
    screen.getByRole('heading', { level: 1 }), text, screen.getByRole('button', { name: 'Retry' }),
    screen.getByRole('button', { name: 'More actions' }), markdownToggle(), screen.getByRole('textbox', { name: 'Markdown' }),
  ];
  for (const [at, element] of shown.entries()) {
    if (at > 0) expect(shown[at - 1].compareDocumentPosition(element) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  }
});

it('saves the draft before Archive moves the page in Edit, since the Library refuses a save of an archived page', async () => {
  const user = userEvent.setup();
  const state = sidecar(trashed, [PAGE_1]);
  const onMoveToTrash = vi.fn();
  render(<LibraryPage {...pageProps} summary={trashed} onMoveToTrash={onMoveToTrash} />);
  append(await openEditor(), 'Typed before the move.\n');
  const save = hold();
  state.saveWait = save.wait;
  await user.click(screen.getByRole('button', { name: 'More actions' }));
  await user.click(await screen.findByRole('menuitem', { name: 'Archive' }));
  await waitFor(() => expect(state.saves).toHaveLength(1));
  expect(onMoveToTrash).not.toHaveBeenCalled();
  await save.release();
  await waitFor(() => expect(onMoveToTrash).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ page_id: trashed.page_id })));
  expect(state.saves).toEqual([{ base_version: 1, body_markdown: PAGE_1 + 'Typed before the move.\n' }]);
  expect(state.versions.map(stored => stored.body)).toEqual([PAGE_1, PAGE_1 + 'Typed before the move.\n']);
});

it('leaves an untouched recovered draft local when the page is archived', async () => {
  const user = userEvent.setup();
  const state = sidecar(archivedRecovery, [PAGE_1]);
  const onMoveToTrash = vi.fn();
  storedDraft(archivedRecovery, 1, 'From last time.', Date.now() - 60_000);
  const page = render(<LibraryPage {...pageProps} summary={archivedRecovery} onMoveToTrash={onMoveToTrash} />);
  expect((await openEditor()).state.sliceDoc()).toBe('From last time.');
  await user.click(screen.getByRole('button', { name: 'More actions' }));
  await user.click(await screen.findByRole('menuitem', { name: 'Archive' }));
  await waitFor(() => expect(onMoveToTrash).toHaveBeenCalledTimes(1));
  page.unmount();
  await settledPageSaves(archivedRecovery.page_id);
  expect(state.saves).toEqual([]);
  expect(readPageDraft(archivedRecovery.page_id)?.text).toBe('From last time.');
});

it('keeps focus in the page after a click on its save text, so Cmd-S there saves', async () => {
  const user = userEvent.setup();
  const state = sidecar(clickedText, [PAGE_1]);
  render(<LibraryPage {...pageProps} summary={clickedText} />);
  append(await openEditor(), 'Typed.\n');
  await user.click(screen.getByText('Saving…'));
  expect(document.activeElement).not.toBe(document.body);
  pressSaveWhereFocused();
  await waitFor(() => expect(state.saves).toEqual([{ base_version: 1, body_markdown: PAGE_1 + 'Typed.\n' }]));
});

it('leaves focus alone when a page shows again, including when nothing else has focus', async () => {
  sidecar(reshown, [PAGE_1]);
  const shown = (visible: boolean) => <>
    <button type="button">Elsewhere</button>
    <LibraryPage {...pageProps} summary={reshown} visible={visible} />
  </>;
  const page = render(shown(true));
  const editor = (await openEditor()).contentDOM;
  page.rerender(shown(false));
  act(() => { editor.blur(); });
  page.rerender(shown(true));
  expect(editor).not.toHaveFocus();

  page.rerender(shown(false));
  act(() => { screen.getByRole('button', { name: 'Elsewhere' }).focus(); });
  page.rerender(shown(true));
  expect(screen.getByRole('button', { name: 'Elsewhere' })).toHaveFocus();
});

/* The workspace with its keys on, as Factory mounts it. Its buttons open a
   work item, `page` after it, and another work item, which clears the steps
   ahead of the pane's step. */
function KeyedWorkspace({ page }: { page: PageSummary }) {
  const tabs = useWorkspaceTabs('account');
  const route = { kind: 'page', id: page.page_id, workItemId: '12', title: page.title } as const;
  return <>
    <button type="button" onClick={() => tabs.open({ kind: 'workItem', id: '12', title: 'Fix login' })}>Open item</button>
    <button type="button" onClick={() => tabs.open(route)}>Open page</button>
    <button type="button" onClick={() => tabs.open({ kind: 'workItem', id: '13', title: 'Speed up the tests' })}>Open another item</button>
    <button type="button" onClick={() => tabs.open({ kind: 'agent', id: 'build', title: 'Build', workItemId: '12' })}>Open Build</button>
    <FactoryWorkspace tabs={tabs} keysActive renderRoute={(shown, context) => shown.kind === 'page'
      ? <LibraryPage {...pageProps} summary={page} visible={context.visible} navigationActive={context.active} />
      : <p>{shown.title ?? shown.kind}</p>} />
  </>;
}

/* Opens `page` in Edit after a work item in the keyed workspace, and types `text`. */
async function typeInPane(page: PageSummary, text: string) {
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: 'Open item' }));
  await user.click(screen.getByRole('button', { name: 'Open page' }));
  const view = await openEditor();
  expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(page.title);
  act(() => view.focus());
  append(view, text);
  return user;
}

/* Back and a fresh visit in the same tab remove the page from its Forward history. */
async function leavePage(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole('button', { name: 'Back' }));
  await user.click(screen.getByRole('button', { name: 'Open Build' }));
}

it('leaves focus outside the editor when Forward shows the page and saves once on Cmd-S', async () => {
  const stop = blurButtonsAfterMouseClick();
  try {
    const state = sidecar(reshownByMouse, [PAGE_1]);
    render(<KeyedWorkspace page={reshownByMouse} />);
    const user = await typeInPane(reshownByMouse, 'Typed in the pane.\n');
    await user.click(screen.getByRole('button', { name: 'Back' }));
    await user.click(screen.getByRole('button', { name: 'Forward' }));
    /* The shell drops focus from the clicked button a frame after the click. */
    await new Promise(resolve => { requestAnimationFrame(resolve); });
    expect(screen.getByRole('textbox', { name: 'Markdown' })).not.toHaveFocus();
    pressSaveWhereFocused();
    await waitFor(() => expect(state.saves).toHaveLength(1));
    await settle();
    expect(state.saves).toEqual([{ base_version: 1, body_markdown: PAGE_1 + 'Typed in the pane.\n' }]);
  } finally {
    stop();
  }
});

it('leaves keyboard focus on the pane\'s Back when the window loses focus, and on the body after a click on text', async () => {
  const stop = blurButtonsAfterMouseClick();
  try {
    sidecar(tabKept, [PAGE_1]);
    render(<><KeyedWorkspace page={tabKept} /><p>Notes beside the workspace.</p></>);
    const user = await typeInPane(tabKept, '');
    const back = screen.getByRole('button', { name: 'Back' });
    act(() => { back.focus(); });
    /* A switch to another app: Back loses focus with no target while the
       window has none, and keeps it in the page for the user's return. */
    const hasFocus = vi.spyOn(document, 'hasFocus').mockReturnValue(false);
    try {
      fireEvent.focusOut(back, { relatedTarget: null });
    } finally {
      hasFocus.mockRestore();
    }
    expect(back).toHaveFocus();
    /* A press on text drops focus to the body while the button is down. */
    await user.click(screen.getByText('Notes beside the workspace.'));
    await new Promise(resolve => { requestAnimationFrame(resolve); });
    expect(document.activeElement).toBe(document.body);
  } finally {
    stop();
  }
});

it('keeps keyboard focus out of a hidden tab’s editor', async () => {
  sidecar(otherBarClicked, [PAGE_1]);
  render(<KeyedWorkspace page={otherBarClicked} />);
  const user = await typeInPane(otherBarClicked, '');
  const editor = editorView().contentDOM;
  await user.click(screen.getByRole('button', { name: 'Open another item' }));
  await new Promise(resolve => { requestAnimationFrame(resolve); });
  expect(editor).not.toHaveFocus();
  expect(editor).not.toBeVisible();
});

it('saves once on Cmd-S in the editor, and once through the workspace with focus on the document\'s body or the pane\'s bar', async () => {
  const state = sidecar(savedFromBody, [PAGE_1]);
  render(<KeyedWorkspace page={savedFromBody} />);
  await typeInPane(savedFromBody, 'One.\n');
  pressSave();
  await waitFor(() => expect(state.saves).toHaveLength(1));
  await settle();
  expect(state.saves).toHaveLength(1);

  append(editorView(), 'Two.\n');
  act(() => { editorView().contentDOM.blur(); });
  expect(document.activeElement).toBe(document.body);
  /* The other platform's modifier saves nothing there, as in the page. */
  pressSave(document.body, true);
  await settle();
  expect(state.saves).toHaveLength(1);
  pressSave(document.body);
  await waitFor(() => expect(state.saves).toHaveLength(2));

  append(editorView(), 'Three.\n');
  const back = screen.getByRole('button', { name: 'Back' });
  act(() => { back.focus(); });
  pressSaveWhereFocused();
  await waitFor(() => expect(state.saves).toHaveLength(3));
  await settle();
  expect(state.saves).toEqual([
    { base_version: 1, body_markdown: PAGE_1 + 'One.\n' },
    { base_version: 2, body_markdown: PAGE_1 + 'One.\nTwo.\n' },
    { base_version: 3, body_markdown: PAGE_1 + 'One.\nTwo.\nThree.\n' },
  ]);
});

it('saves a changed draft once when the page leaves the pane\'s history', async () => {
  const state = sidecar(closedTab, [PAGE_1]);
  render(<KeyedWorkspace page={closedTab} />);
  const user = await typeInPane(closedTab, 'Left by a new step.\n');
  await leavePage(user);
  expect(screen.queryByRole('textbox', { name: 'Markdown' })).toBeNull();
  await waitFor(() => expect(state.saves).toHaveLength(1));
  await settle();
  expect(state.saves).toEqual([{ base_version: 1, body_markdown: PAGE_1 + 'Left by a new step.\n' }]);
});

it('keeps a changed draft, unsaved, while a new step hides the page, and the "Back to" menu marks the page\'s step', async () => {
  const state = sidecar(backedOut, [PAGE_1]);
  render(<KeyedWorkspace page={backedOut} />);
  const user = await typeInPane(backedOut, 'Kept behind a new step.\n');
  await user.click(screen.getByRole('button', { name: 'Open Build' }));
  expect(screen.queryByRole('textbox', { name: 'Markdown' })).toBeNull();
  expect(screen.getByText('Build', { selector: 'p' })).toBeVisible();
  await settle();
  expect(state.saves).toEqual([]);
  fireEvent.contextMenu(screen.getByRole('button', { name: 'Back' }));
  const step = await screen.findByRole('menuitem', { name: /Unsaved changes/ });
  expect(step).toHaveTextContent(backedOut.title);
  await user.click(step);
  expect(editorView().state.sliceDoc()).toBe(PAGE_1 + 'Kept behind a new step.\n');
});

it('shows one toast that names the page when the save sent as it left the history fails, and keeps the draft', async () => {
  const state = sidecar(closedFailing, [PAGE_1]);
  state.failures = ['network'];
  render(<KeyedWorkspace page={closedFailing} />, { wrapper: ToastProvider });
  const user = await typeInPane(closedFailing, 'Kept after the close.\n');
  await leavePage(user);
  const toast = `Couldn’t save your changes to “${closedFailing.title}”. Cowork keeps the draft, and opening the page again restores it.`;
  expect(await screen.findByText(toast)).toBeInTheDocument();
  await settle();
  expect(screen.getAllByText(toast)).toHaveLength(1);
  expect(state.saves).toEqual([{ base_version: 1, body_markdown: PAGE_1 + 'Kept after the close.\n' }]);
  flushPageDrafts();
  expect(localStorage.getItem(`cowork:library-page-draft:${closedFailing.page_id}:1`)).not.toBeNull();
});

it('reports no failed closing save while another edit of the page holds the draft that save kept', async () => {
  const reported: ClosingSaveFailure[] = [];
  const stop = onClosingSaveFailure(failure => reported.push(failure));
  try {
    const state = sidecar(handedOver, [PAGE_1]);
    state.failures = ['network'];
    const { left, right, activateRight } = twoPanes(handedOver);
    await within(right).findByText('Version 1 of the page.');
    append(await paneEditor(left), 'From the left.\n');
    activateRight();
    await paneEditor(right);
    await waitFor(() => expect(within(left).queryByRole('textbox')).toBeNull());
    await settle();
    expect(state.saves).toHaveLength(1);
    expect(within(right).getByText(/Unsaved draft restored/)).toBeInTheDocument();
    expect(reported).toEqual([]);
  } finally {
    stop();
  }
});

/* Image files on the clipboard, as Chromium fills a paste's clipboard. */
function pasteImage(target: HTMLElement, ...files: File[]) {
  const items = files.map(file => ({ kind: 'file', type: file.type, getAsFile: () => file, getAsString: () => {} }));
  fireEvent.paste(target, { clipboardData: { files, items, types: ['Files'], getData: () => '' } });
}

/* Image files dropped on the editor at a point the view reads as `at`.
   happy-dom lays nothing out, so the view's reading of the point is the
   test's. */
function dropImage(view: EditorView, at: number, ...files: File[]) {
  dropImageOn(view.contentDOM, view, at, ...files);
}

/* The same, with the drop's target `target`, such as a block the live preview draws. */
function dropImageOn(target: Element, view: EditorView, at: number, ...files: File[]) {
  const items = files.map(file => ({ kind: 'file', type: file.type, getAsFile: () => file, getAsString: () => {} }));
  const posAtCoords = vi.spyOn(view, 'posAtCoords').mockReturnValue(at);
  fireEvent.drop(target, { dataTransfer: { files, items, types: ['Files'], getData: () => '' } });
  posAtCoords.mockRestore();
}

/* Image files a paste or a drop brings to the editor at its caret. */
function addImages(how: 'paste' | 'drop', view: EditorView, ...files: File[]) {
  if (how === 'paste') pasteImage(view.contentDOM, ...files);
  else dropImage(view, view.state.selection.main.head, ...files);
}

/* A 4-byte PNG on the clipboard. */
const pngFile = (name: string) => new File([new Uint8Array(4)], name, { type: 'image/png' });

const IMAGE_LINK = '../images/0123456789abcdef0123456789abcdef.png';

/* The sidecar's answer to an image upload, with every other route left to
   `sidecar`. While `wait` is set, each upload waits for it before it answers. */
function storesImages(link: string, wait?: Promise<void>): string[] {
  const posted: string[] = [];
  const pages = vi.mocked(authFetch).getMockImplementation()!;
  vi.mocked(authFetch).mockImplementation(async (url, options) => {
    if (!new URL(url).pathname.endsWith('/images')) return pages(url, options);
    posted.push(`${options?.method} ${new URL(url).pathname}`);
    if (wait) await wait;
    return json({ path: link.replace('../', ''), link, size: 4, media_type: 'image/png' }, 201);
  });
  return posted;
}

/* Whether the page bar's save text says "Saving image…", as it does while a
   save waits for a pasted image. The editor shows the same words at the paste. */
const barSaysSavingImage = () => screen.queryAllByText('Saving image…')
  .some(node => node.getAttribute('aria-live') === 'polite' && node.closest('.cm-editor') === null);

it("writes a pasted image's link into a Library page's draft, once the page's project Library folder holds the image", async () => {
  sidecar(pastedInto, [PAGE_1]);
  const posted = storesImages('../images/0123456789abcdef0123456789abcdef.png');
  render(<LibraryPage {...pageProps} summary={pastedInto} />);
  const view = await openEditor();
  /* happy-dom reports a focused editor's selection change while CodeMirror
     still applies the change that moved it, so the paste lands unfocused. */
  act(() => view.contentDOM.blur());
  const at = view.state.selection.main.head;
  pasteImage(view.contentDOM, pngFile('ci-failure.png'));
  expect(await screen.findByText('ci-failure.png · pasted · 1 KB')).toBeInTheDocument();
  expect(posted).toEqual([`POST /api/v1/factory/library/pages/${pastedInto.page_id}/images`]);
  const link = '![ci-failure](../images/0123456789abcdef0123456789abcdef.png)';
  expect(view.state.sliceDoc()).toBe(PAGE_1.slice(0, at) + link + PAGE_1.slice(at));
  expect(screen.getByText('Saving…')).toBeInTheDocument();
});

it("writes an image pasted into a work item's description into the note's draft, in the words that say images can be added", async () => {
  const user = userEvent.setup();
  sidecar(describedPaste, ['First sentence.']);
  const posted = storesImages(IMAGE_LINK);
  render(<WorkItemDescription notesPageId={describedPaste.page_id} />);
  await user.click(await screen.findByText('First sentence.'));
  const view = await openEditor();
  act(() => view.contentDOM.blur());
  act(() => view.dispatch({ selection: { anchor: 'First '.length } }));
  pasteImage(view.contentDOM, pngFile('ci-failure.png'));
  expect(await screen.findByText('ci-failure.png · added · 1 KB')).toBeInTheDocument();
  expect(posted).toEqual([`POST /api/v1/factory/library/pages/${describedPaste.page_id}/images`]);
  expect(view.state.sliceDoc()).toBe(`First ![ci-failure](${IMAGE_LINK})sentence.`);
});

it("writes an image dropped on a work item's description where it lands, and refuses one over the limit in the same words", async () => {
  const user = userEvent.setup();
  sidecar(describedDrop, ['First sentence.']);
  const posted = storesImages(IMAGE_LINK);
  render(<WorkItemDescription notesPageId={describedDrop.page_id} />);
  await user.click(await screen.findByText('First sentence.'));
  const view = await openEditor();
  act(() => view.contentDOM.blur());
  const huge = new File([new Uint8Array(4)], 'huge.png', { type: 'image/png' });
  Object.defineProperty(huge, 'size', { value: 10 * 1024 * 1024 + 1 });
  dropImage(view, 'First '.length, huge);
  expect(screen.getByRole('alert')).toHaveTextContent('That image is 10.1 MB. Images up to 10 MB can be added.');
  dropImage(view, 'First '.length, pngFile('shot.png'));
  expect(await screen.findByText('shot.png · added · 1 KB')).toBeInTheDocument();
  expect(posted).toEqual([`POST /api/v1/factory/library/pages/${describedDrop.page_id}/images`]);
  expect(view.state.sliceDoc()).toBe(`First ![shot](${IMAGE_LINK})sentence.`);
});

it("keeps a refusal that arrives after a description's drop on screen through the next keystroke", async () => {
  const user = userEvent.setup();
  sidecar(describedRefusal, ['First sentence.']);
  const upload = hold();
  const pages = vi.mocked(authFetch).getMockImplementation()!;
  vi.mocked(authFetch).mockImplementation(async (url, options) => {
    if (!new URL(url).pathname.endsWith('/images')) return pages(url, options);
    await upload.wait;
    return json({ detail: { error: 'disk_full' } }, 507);
  });
  render(<WorkItemDescription notesPageId={describedRefusal.page_id} />);
  await user.click(await screen.findByText('First sentence.'));
  const view = await openEditor();
  act(() => view.contentDOM.blur());
  dropImage(view, 'First sentence.'.length, pngFile('shot.png'));
  /* The user keeps typing while the image uploads. */
  append(view, ' Second');
  await upload.release();
  await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Couldn’t save the image: the disk is full.'));
  append(view, ' sentence.');
  expect(screen.getByRole('alert')).toHaveTextContent('Couldn’t save the image: the disk is full.');
  expect(view.state.sliceDoc()).toBe('First sentence. Second sentence.');
});

it("saves a description open in Edit for a to-do's Start once a dropped image on its way has its link in the draft", async () => {
  const user = userEvent.setup();
  const state = sidecar(describedStart, ['First sentence.']);
  const upload = hold();
  const posted = storesImages(IMAGE_LINK, upload.wait);
  render(<WorkItemDescription notesPageId={describedStart.page_id} />);
  await user.click(await screen.findByText('First sentence.'));
  const view = await openEditor();
  act(() => view.contentDOM.blur());
  dropImage(view, 'First sentence.'.length, pngFile('shot.png'));
  await waitFor(() => expect(posted).toHaveLength(1));

  let saved: boolean | null = null;
  act(() => { void saveOpenPageEdit(describedStart.page_id).then(landed => { saved = landed; }); });
  await settle();
  expect(state.saves).toEqual([]);
  expect(saved).toBeNull();
  await upload.release();
  await waitFor(() => expect(saved).toBe(true));
  expect(state.saves).toEqual([{ base_version: 1, body_markdown: `First sentence.![shot](${IMAGE_LINK})` }]);
  /* A page with no edit open saves nothing, and leaves nothing unsaved. */
  expect(await saveOpenPageEdit('no-open-edit')).toBe(true);
  expect(state.saves).toHaveLength(1);
});

it.each([
  ['paste', pastedThenSaved], ['drop', droppedThenSaved],
] as const)('holds Cmd-S until the image of a %s has its link in the draft and saves it once', async (how, summary) => {
  const state = sidecar(summary, [PAGE_1]);
  const upload = hold();
  const posted = storesImages(IMAGE_LINK, upload.wait);
  render(<LibraryPage {...pageProps} summary={summary} />);
  const view = await openEditor();
  act(() => view.contentDOM.blur());
  const at = view.state.selection.main.head;
  addImages(how, view, pngFile('ci-failure.png'));
  await waitFor(() => expect(posted).toHaveLength(1));

  pressSave();
  await waitFor(() => expect(barSaysSavingImage()).toBe(true));
  await settle();
  expect(state.saves).toEqual([]);
  expect(screen.getByRole('textbox', { name: 'Markdown' })).toBeInTheDocument();
  await upload.release();
  expect(await screen.findByText('Saved')).toBeInTheDocument();
  expect(editorView()).toBe(view);
  expect(state.saves).toEqual([
    { base_version: 1, body_markdown: PAGE_1.slice(0, at) + `![ci-failure](${IMAGE_LINK})` + PAGE_1.slice(at) },
  ]);
});

it.each([
  ['paste', pastedThenClosed], ['drop', droppedThenClosed],
] as const)("saves the link of a %s's image as the page closes during its upload, and sends no image of it still waiting", async (how, summary) => {
  const state = sidecar(summary, [PAGE_1]);
  const upload = hold();
  const posted = storesImages(IMAGE_LINK, upload.wait);
  const page = render(<LibraryPage {...pageProps} summary={summary} />);
  const view = await openEditor();
  act(() => view.contentDOM.blur());
  const at = view.state.selection.main.head;
  addImages(how, view, pngFile('first.png'), pngFile('second.png'));
  await waitFor(() => expect(posted).toHaveLength(1));

  page.unmount();
  await settle();
  /* The closing save waits for the image on its way, and an edit that opens
     on the page meanwhile waits for both. */
  expect(state.saves).toEqual([]);
  let settled = false;
  void settledPageSaves(summary.page_id).then(() => { settled = true; });
  await settle();
  expect(settled).toBe(false);
  await upload.release();
  await waitFor(() => expect(state.saves).toHaveLength(1));
  await waitFor(() => expect(settled).toBe(true));
  await settle();
  expect(state.saves).toEqual([
    { base_version: 1, body_markdown: PAGE_1.slice(0, at) + `![first](${IMAGE_LINK})` + PAGE_1.slice(at) },
  ]);
  expect(posted).toHaveLength(1);
});

it.each([
  ['Archive', pastedThenArchived], ['Send', pastedThenSent],
] as const)('rechecks the head after %s waits for a pasted image', async (action, summary) => {
  const user = userEvent.setup();
  const state = sidecar(summary, [PAGE_1]);
  const upload = hold();
  const posted = storesImages(IMAGE_LINK, upload.wait);
  const onMoveToTrash = vi.fn();
  const show = (head: number) => <LibraryPage {...pageProps} summary={{ ...summary, head_version: head }} onMoveToTrash={onMoveToTrash} />;
  const page = render(show(1));
  const view = await openEditor();
  append(view, 'Mine.\n');
  pasteImage(view.contentDOM, pngFile('trace.png'));
  await waitFor(() => expect(posted).toHaveLength(1));

  let sending!: ReturnType<typeof storeOpenPageEdit>;
  if (action === 'Archive') {
    await user.click(screen.getByRole('button', { name: 'More actions' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Archive' }));
  } else {
    act(() => { sending = storeOpenPageEdit(summary.page_id); });
  }
  expect(barSaysSavingImage()).toBe(true);
  expect(onMoveToTrash).not.toHaveBeenCalled();
  agentSaves(state, 'From Build.\n');
  page.rerender(show(2));
  await screen.findByRole('button', { name: 'Merge' });
  await upload.release();
  if (action === 'Archive') await waitFor(() => expect(onMoveToTrash).toHaveBeenCalledTimes(1));
  else expect(await sending).toMatchObject({ save: 'newer', stored: { version: 2, body: 'From Build.\n' } });

  expect(view.state.sliceDoc()).toContain('![trace](' + IMAGE_LINK + ')');
  expect(view.state.sliceDoc()).toContain('Mine.');
  page.unmount();
  await settledPageSaves(summary.page_id);
  expect(state.saves).toEqual([]);
  expect(readPageDraft(summary.page_id)?.text).toContain('![trace](' + IMAGE_LINK + ')');
});

it('counts a draft as unsaved while its image is on its way, though the page holds the text typed so far', async () => {
  const summary = pastedThenLanded;
  const state = sidecar(summary, [PAGE_1]);
  const upload = hold();
  const posted = storesImages(IMAGE_LINK, upload.wait);
  const show = (head: number) => <LibraryPage {...pageProps} summary={{ ...summary, head_version: head }} />;
  const page = render(show(1));
  const view = await openEditor();
  append(view, 'Mine.\n');
  agentSaves(state, PAGE_1 + 'Mine.\n', { actor: YOU, base: 1 });
  pasteImage(view.contentDOM, pngFile('trace.png'));
  await waitFor(() => expect(posted).toHaveLength(1));
  page.rerender(show(2));
  await screen.findByRole('button', { name: 'Merge' });

  let saved: boolean | null = null;
  await act(async () => { saved = await saveOpenPageEdit(summary.page_id, { overNewer: false }); });
  expect(saved).toBe(false);
  expect(readPageDraft(summary.page_id)).toMatchObject({ baseVersion: 1, text: PAGE_1 + 'Mine.\n' });
  await upload.release();
  await waitFor(() => expect(readPageDraft(summary.page_id)?.text).toContain('![trace](' + IMAGE_LINK + ')'));
  await act(async () => { saved = await saveOpenPageEdit(summary.page_id, { overNewer: false }); });
  expect(saved).toBe(false);
  expect(state.saves).toEqual([]);
});

it.each(['before', 'after'])('restores a delayed paste when a read-only file becomes writable %s upload finishes', async when => {
  const summary = pastedThenReadOnly;
  const state = sidecar(summary, [PAGE_1]);
  const upload = hold();
  const posted = storesImages(IMAGE_LINK, upload.wait);
  const page = render(<LibraryPage {...pageProps} summary={summary} />);
  const view = await openEditor();
  append(view, 'Trace: ');
  act(() => view.dispatch({ selection: { anchor: view.state.doc.length } }));
  pasteImage(view.contentDOM, pngFile('ci-failure.png'));
  await waitFor(() => expect(posted).toHaveLength(1));

  state.fileState = 'not_text';
  page.rerender(<LibraryPage {...pageProps} summary={summary} refreshRead={1} />);
  expect(await screen.findByText('This file isn’t valid UTF-8 text.')).toBeInTheDocument();
  expect(screen.queryByRole('textbox', { name: 'Markdown' })).toBeNull();
  function makeWritable() {
    state.fileState = 'ok';
    page.rerender(<LibraryPage {...pageProps} summary={summary} refreshRead={2} />);
  }
  if (when === 'before') {
    makeWritable();
    await waitFor(() => expect(screen.queryByText('This file isn’t valid UTF-8 text.')).toBeNull());
    expect(screen.queryByRole('textbox', { name: 'Markdown' })).toBeNull();
  }
  await upload.release();
  await settledPageSaves(summary.page_id);
  const text = PAGE_1 + `Trace: ![ci-failure](${IMAGE_LINK})`;
  expect(readPageDraft(summary.page_id)).toMatchObject({ baseVersion: 1, text });
  expect(state.saves).toEqual([]);

  if (when === 'after') makeWritable();
  expect((await openEditor()).state.sliceDoc()).toBe(text);
  expect(await screen.findByText(/Unsaved draft restored/)).toBeInTheDocument();
  expect(posted).toHaveLength(1);
  expect(state.saves).toEqual([]);
});

it.each([
  ['paste', pastedThenMerged, 'pasted'], ['drop', droppedThenMerged, 'added'],
] as const)('holds Merge until the image of a %s on its way has its link in the draft, so the merged text keeps the link in its place', async (how, summary, block) => {
  const user = userEvent.setup();
  const state = sidecar(summary, ['One.\n', 'Two.\n', 'Three.\n', 'Four.\n', NOTE_5]);
  const upload = hold();
  const posted = storesImages(IMAGE_LINK, upload.wait);
  const page = render(session(pageDetail(summary, 5, NOTE_5), 5, 'Build', 'page'));
  const view = await openEditor();
  append(view, 'Check the logs.\n');
  act(() => view.contentDOM.blur());
  act(() => view.dispatch({ selection: { anchor: NOTE_5.indexOf('Retry once.') + 'Retry once.'.length } }));
  addImages(how, view, pngFile('ci-failure.png'));
  await waitFor(() => expect(posted).toHaveLength(1));
  agentSaves(state, NOTE_6);
  page.rerender(session(pageDetail(summary, 5, NOTE_5), 6, 'Build', 'page'));

  await user.click(await screen.findByRole('button', { name: 'Merge' }));
  /* Merge read both versions, and waits for the image before it replaces the text. */
  await waitFor(() => expect(barSaysSavingImage()).toBe(true));
  expect(view.state.sliceDoc()).toBe(NOTE_5 + 'Check the logs.\n');
  await upload.release();
  const link = `![ci-failure](${IMAGE_LINK})`;
  await waitFor(() => expect(view.state.sliceDoc())
    .toBe(NOTE_6.replace('Retry once.', 'Retry once.' + link) + 'Check the logs.\n'));
  expect(screen.getByTestId('base')).toHaveTextContent('6');
  expect(barSaysSavingImage()).toBe(false);
  /* The merge swapped the whole text, and the image's block stays under its link. */
  expect(screen.getByText(`ci-failure.png · ${block} · 1 KB`).previousElementSibling).toHaveTextContent(`Retry once.${link}`);
});

it.each([
  ['paste', pastedThenDiscarded], ['drop', droppedThenDiscarded],
] as const)('holds Discard until the image of a %s on its way has its link in the restored draft, then drops the draft and the link', async (how, summary) => {
  const user = userEvent.setup();
  const state = sidecar(summary, [PAGE_1]);
  const upload = hold();
  const posted = storesImages(IMAGE_LINK, upload.wait);
  storedDraft(summary, 1, PAGE_1 + 'Typed before the crash.\n', Date.now() - 5 * 60_000);
  render(session(pageDetail(summary, 1, PAGE_1), 1, 'Build', 'page'));
  const view = await openEditor();
  act(() => view.contentDOM.blur());
  act(() => view.dispatch({ selection: { anchor: view.state.doc.length } }));
  addImages(how, view, pngFile('ci-failure.png'));
  await waitFor(() => expect(posted).toHaveLength(1));

  await user.click(within(noticeRegion()).getByRole('button', { name: 'Discard' }));
  await settle();
  /* Discard waits, so the editor still holds the draft. */
  expect(editorView()).toBe(view);
  expect(barSaysSavingImage()).toBe(true);
  await upload.release();
  await waitFor(() => expect(editorView().state.sliceDoc()).toBe(PAGE_1));
  expect(editorView()).not.toBe(view);
  expect(noticeRegion()).toBeEmptyDOMElement();
  expect(localStorage.getItem(`cowork:library-page-draft:${summary.page_id}:1`)).toBeNull();
  cleanup();
  await new Promise(resolve => { setTimeout(resolve, 0); });
  expect(state.saves).toEqual([]);
});

/* A findings page with three sections, for the edit view's outline. */
const OUTLINED_1 = '# Clock test\n\n## What I found\n\nThe clock skews.\n\n## How I checked\n\nRan it twice.\n';

/* The session with its outline drawn as a list of buttons, each naming its
   heading's line and words, which reveals that line in the editor. */
function outlinedSession(page: PageDetail, headVersion: number) {
  return <PageEditSession page={page} headVersion={headVersion} agent="Build" writerSessionId={BUILD.id} connected
    onFinished={() => {}}>
    {edit => {
      const outline = edit.outline;
      return <div>
        <div role="status">{lines(edit.notices)}</div>
        {outline && <ul aria-label="Outline">{outline.headings.map(heading => <li key={heading.line}>
          <button type="button" aria-current={outline.current === heading.line ? 'location' : undefined}
            onClick={() => outline.reveal(heading.line)}>{`${heading.line} ${heading.label}`}</button>
        </li>)}</ul>}
        {edit.body}
      </div>;
    }}
  </PageEditSession>;
}

/* The outline's entries, each as its heading's line and words. */
async function outlineEntries(): Promise<(string | null)[]> {
  const outline = await screen.findByRole('list', { name: 'Outline' });
  return within(outline).getAllByRole('button').map(button => button.textContent);
}

it('lists the page\'s headings in the edit view\'s outline, and follows the text as it gains and renames one', async () => {
  sidecar(outlined, [OUTLINED_1]);
  render(outlinedSession(pageDetail(outlined, 1, OUTLINED_1), 1));
  const view = await openEditor();
  expect(await outlineEntries()).toEqual(['1 Clock test', '3 What I found', '7 How I checked']);
  /* happy-dom lays nothing out, so the reading band sits on the first line. */
  expect(screen.getByRole('button', { name: '1 Clock test' })).toHaveAttribute('aria-current', 'location');
  append(view, '\n## What I recommend\n');
  expect(await outlineEntries()).toEqual(['1 Clock test', '3 What I found', '7 How I checked', '11 What I recommend']);
  replace(view, '## What I found', '## What we found');
  expect(await outlineEntries()).toEqual(['1 Clock test', '3 What we found', '7 How I checked', '11 What I recommend']);
});

it('reveals a heading\'s line in the editor from the edit view\'s outline, and keeps that heading current', async () => {
  const user = userEvent.setup();
  sidecar(outlineRevealed, [OUTLINED_1]);
  render(outlinedSession(pageDetail(outlineRevealed, 1, OUTLINED_1), 1));
  const view = await openEditor();
  await user.click(await screen.findByRole('button', { name: '7 How I checked' }));
  expect(view.state.selection.main.head).toBe(view.state.doc.line(7).from);
  await waitFor(() => expect(screen.getByRole('textbox', { name: 'Markdown' })).toHaveFocus());
  /* happy-dom lays nothing out, so the band stays on the first line, as on
     a page too short to scroll its last section up. The heading the user
     chose stays current all the same. */
  await new Promise(resolve => { requestAnimationFrame(resolve); });
  expect(screen.getByRole('button', { name: '7 How I checked' })).toHaveAttribute('aria-current', 'location');
  expect(screen.getByRole('button', { name: '1 Clock test' })).not.toHaveAttribute('aria-current');
});

it('has no outline while a diff shows in the editor\'s place, and lists the headings again once the editor shows', async () => {
  const user = userEvent.setup();
  const state = sidecar(outlineUnderDiff, [OUTLINED_1]);
  const page = render(outlinedSession(pageDetail(outlineUnderDiff, 1, OUTLINED_1), 1));
  await openEditor();
  expect(await outlineEntries()).toHaveLength(3);
  agentSaves(state, OUTLINED_1 + '\n## What I recommend\n');
  page.rerender(outlinedSession(pageDetail(outlineUnderDiff, 1, OUTLINED_1), 2));
  await user.click(await screen.findByRole('button', { name: 'Show diff' }));
  expect(screen.getByRole('textbox', { name: 'Markdown' }).closest('.hidden')).not.toBeNull();
  expect(screen.queryByRole('list', { name: 'Outline' })).toBeNull();
  await user.click(screen.getByRole('button', { name: 'Show diff' }));
  expect(await outlineEntries()).toEqual(['1 Clock test', '3 What I found', '7 How I checked']);
});

/* A Library page as its file holds it: a byte order mark, CRLF line breaks,
   front matter, a table and a Mermaid block. */
const PREVIEWED_LINES = [
  '---', // 1
  'title: Clock test', // 2
  'tags: [clock]', // 3
  '---', // 4
  '# Clock test', // 5
  '', // 6
  '| Run | Skew |', // 7
  '| :--- | ---: |', // 8
  '| 1 | 3 ms |', // 9
  '', // 10
  '```mermaid', // 11
  'graph TD', // 12
  '  A --> B', // 13
  '```', // 14
  '', // 15
  'The clock **skews**.', // 16
  '', // 17: the file ends with a line break
];
const PREVIEWED = '\uFEFF' + PREVIEWED_LINES.join('\r\n');

const utf8 = (text: string) => new TextEncoder().encode(text);

/* The bytes two files differ in: where they first differ, and how many bytes
   each holds from there up to the tail the two share. */
function changedBytes(before: Uint8Array, after: Uint8Array): { at: number; removed: number; added: number } {
  let at = 0;
  while (at < before.length && at < after.length && before[at] === after[at]) at += 1;
  let tail = 0;
  while (tail < before.length - at && tail < after.length - at
    && before[before.length - 1 - tail] === after[after.length - 1 - tail]) tail += 1;
  return { at, removed: before.length - at - tail, added: after.length - at - tail };
}

/* The session as a Library page hosts it, in the editor's live preview: the
   bar's save text, the notices, the outline's headings, each as its line
   and words, and the body. */
function previewSession(page: PageDetail, headVersion: number) {
  return <PageEditSession page={page} headVersion={headVersion} agent="Build" writerSessionId={BUILD.id} connected
    takesImages="page" livePreview onFinished={() => {}}>
    {edit => <div>
      <div data-testid="bar">{edit.statusText}</div>
      <div>{lines(edit.notices)}</div>
      {edit.outline && <ul aria-label="Outline">{edit.outline.headings.map(heading => <li key={heading.line}>
        <button type="button">{`${heading.line} ${heading.label}`}</button>
      </li>)}</ul>}
      {edit.body}
    </div>}
  </PageEditSession>;
}

/* Puts the caret at `at` as a click does. */
function clickAt(view: EditorView, at: number) {
  act(() => view.dispatch({ selection: { anchor: at }, userEvent: 'select.pointer' }));
}

it('keeps a page\'s bytes in the live preview through a caret walk and a letter typed and deleted on every line, and saves them back unchanged', async () => {
  const state = sidecar(previewWalked, [PREVIEWED]);
  const focusEditor = spyEditorFocus();
  render(previewSession(pageDetail(previewWalked, 1, PREVIEWED), 1));
  const view = await openEditor();
  await waitFor(() => expect(focusEditor).toHaveBeenCalled());
  const text = PREVIEWED.slice(1);
  expect(view.dom).toHaveClass('cm-live-preview');
  expect(view.state.sliceDoc()).toBe(text);
  /* The Mermaid block draws, and the front matter, read as YAML, lists no heading. */
  expect(await screen.findByTestId('mermaid-drawing')).toHaveTextContent('graph TD');
  expect(await outlineEntries()).toEqual(['5 Clock test']);

  /* The caret visits each line's start and end, which opens and closes each
     block, and changes nothing: no change reaches the saver. */
  for (let number = 1; number <= view.state.doc.lines; number += 1) {
    const line = view.state.doc.line(number);
    clickAt(view, line.from);
    clickAt(view, line.to);
    expect(view.state.sliceDoc()).toBe(text);
  }
  expect(bar()).toHaveTextContent(/^$/);

  /* A letter typed at each line's start and deleted again leaves the text as it was. */
  for (let number = 1; number <= view.state.doc.lines; number += 1) {
    const at = view.state.doc.line(number).from;
    clickAt(view, at);
    act(() => view.dispatch({ changes: { from: at, insert: 'x' }, selection: { anchor: at + 1 }, userEvent: 'input.type' }));
    act(() => view.dispatch({ changes: { from: at, to: at + 1 }, selection: { anchor: at }, userEvent: 'delete.backward' }));
    expect(view.state.sliceDoc()).toBe(text);
  }
  /* The saver posts nothing for a draft whose bytes are the stored body's. */
  pressSave();
  await settle();
  expect(state.saves).toEqual([]);

  /* A save with a letter in it, then one without, posts the file's own bytes. */
  const end = view.state.doc.line(16).to;
  clickAt(view, end);
  act(() => view.dispatch({ changes: { from: end, insert: 'x' }, selection: { anchor: end + 1 }, userEvent: 'input.type' }));
  pressSave();
  await waitFor(() => expect(state.saves).toHaveLength(1));
  act(() => view.dispatch({ changes: { from: end, to: end + 1 }, selection: { anchor: end }, userEvent: 'delete.backward' }));
  pressSave();
  await waitFor(() => expect(state.saves).toHaveLength(2));
  expect(state.saves[0].body_markdown).toBe(PREVIEWED.replace('**skews**.', '**skews**.x'));
  expect(state.saves[1].base_version).toBe(2);
  expect(utf8(state.saves[1].body_markdown)).toEqual(utf8(PREVIEWED));
});

it('saves a letter typed into a table the live preview draws as exactly that one byte of the file', async () => {
  const state = sidecar(previewTyped, [PREVIEWED]);
  const focusEditor = spyEditorFocus();
  render(previewSession(pageDetail(previewTyped, 1, PREVIEWED), 1));
  const view = await openEditor();
  await waitFor(() => expect(focusEditor).toHaveBeenCalled());
  /* The table draws as the reader's table until the caret goes into it, which shows its source. */
  await waitFor(() => expect(view.contentDOM.querySelector('table')).not.toBeNull());
  const at = view.state.doc.line(9).from + '| 1'.length;
  clickAt(view, at);
  await waitFor(() => expect(view.contentDOM.querySelector('table')).toBeNull());
  act(() => view.dispatch({ changes: { from: at, insert: 'x' }, selection: { anchor: at + 1 }, userEvent: 'input.type' }));
  pressSave();
  await waitFor(() => expect(state.saves).toHaveLength(1));

  const saved = utf8(state.saves[0].body_markdown);
  const before = '\uFEFF' + PREVIEWED_LINES.slice(0, 8).join('\r\n') + '\r\n| 1';
  expect(changedBytes(utf8(PREVIEWED), saved)).toEqual({ at: utf8(before).length, removed: 0, added: 1 });
  expect(saved[utf8(before).length]).toBe('x'.charCodeAt(0));
});

/* The drawn block of `kind` in the live preview. */
function drawnBlock(view: EditorView, kind: string): Element {
  const block = view.contentDOM.querySelector(`.cm-lp-block[data-lp-kind="${kind}"]`);
  if (!block) throw new Error(`No ${kind} block is drawn.`);
  return block;
}

/* The first line of the editor's text that reads `text`. */
function lineReading(view: EditorView, text: string) {
  for (let number = 1; number <= view.state.doc.lines; number += 1) {
    const line = view.state.doc.line(number);
    if (line.text === text) return line;
  }
  throw new Error(`No line reads ${text}.`);
}

it('writes an image dropped on a drawn block on a line of its own beside the block, by the half it lands on, and after front matter', async () => {
  const state = sidecar(previewDropped, [PREVIEWED]);
  storesImages(IMAGE_LINK);
  const focusEditor = spyEditorFocus();
  render(previewSession(pageDetail(previewDropped, 1, PREVIEWED), 1));
  const view = await openEditor();
  await waitFor(() => expect(focusEditor).toHaveBeenCalled());
  await screen.findByTestId('mermaid-drawing');
  /* The caret sits on the text's last line, outside every block, so each block stays drawn. */
  clickAt(view, view.state.doc.length);
  const link = (name: string) => `![${name}](${IMAGE_LINK})`;
  /* posAtCoords reads a drop on a block's upper half as its first line's
     start, and one on its lower half as its last line's end. */
  const dropOn = async (kind: string, at: number, name: string) => {
    dropImageOn(drawnBlock(view, kind), view, at, pngFile(name + '.png'));
    await waitFor(() => expect(view.state.sliceDoc()).toContain(link(name)));
  };
  await dropOn('properties', 0, 'on-properties');
  await dropOn('table', lineReading(view, '| Run | Skew |').from, 'above-table');
  await dropOn('table', lineReading(view, '| 1 | 3 ms |').to, 'below-table');
  await dropOn('mermaid', lineReading(view, '```mermaid').from, 'above-diagram');
  await dropOn('mermaid', view.state.doc.line(lineReading(view, '  A --> B').number + 1).to, 'below-diagram');
  pressSave();
  await waitFor(() => expect(state.saves).toHaveLength(1));
  /* Each link has a line of its own with a blank line on each side where
     its neighbor isn't blank, every other line keeps its bytes, and the file keeps its CRLF
     breaks and byte order mark. */
  const expected = '\uFEFF' + [
    ...PREVIEWED_LINES.slice(0, 4), '', link('on-properties'), '', ...PREVIEWED_LINES.slice(4, 6),
    link('above-table'), '', ...PREVIEWED_LINES.slice(6, 9), '', link('below-table'),
    PREVIEWED_LINES[9], link('above-diagram'), '', ...PREVIEWED_LINES.slice(10, 14), '', link('below-diagram'),
    ...PREVIEWED_LINES.slice(14),
  ].join('\r\n');
  expect(utf8(state.saves[0].body_markdown)).toEqual(utf8(expected));
});

it('refuses a drag of text dropped on a drawn block, which would join the block\'s first line', async () => {
  sidecar(previewDragged, [PREVIEWED]);
  const focusEditor = spyEditorFocus();
  render(previewSession(pageDetail(previewDragged, 1, PREVIEWED), 1));
  const view = await openEditor();
  await waitFor(() => expect(focusEditor).toHaveBeenCalled());
  await waitFor(() => expect(view.contentDOM.querySelector('table')).not.toBeNull());
  const posAtCoords = vi.spyOn(view, 'posAtCoords').mockReturnValue(lineReading(view, '| Run | Skew |').from);
  /* The editor's own drop writes through dispatch, which happy-dom can't
     run inside a drop, so the spy records it instead. */
  const dispatch = vi.spyOn(view, 'dispatch').mockImplementation(() => {});
  let taken = false;
  act(() => {
    taken = !fireEvent.drop(drawnBlock(view, 'table'), {
      dataTransfer: { files: [], items: [], types: ['text/plain'], getData: (type: string) => (type === 'Text' ? ' dragged' : '') },
    });
  });
  expect(taken).toBe(true);
  expect(dispatch).not.toHaveBeenCalled();
  dispatch.mockRestore();
  posAtCoords.mockRestore();
  expect(view.state.sliceDoc()).toBe(PREVIEWED.slice(1));
});

it('opens a link in a drawn table without changing the text and keeps Factory keys away from the link', async () => {
  const text = '| Source | Runs |\n| --- | --- |\n| [docs](https://example.test/docs) | 3 |\n\nAfter.\n';
  sidecar(previewLinked, [text]);
  const open = vi.spyOn(host, 'openExternal').mockResolvedValue(undefined);
  onTestFinished(() => open.mockRestore());
  const focusEditor = spyEditorFocus();
  render(previewSession(pageDetail(previewLinked, 1, text), 1));
  const view = await openEditor();
  await waitFor(() => expect(focusEditor).toHaveBeenCalled());
  const link = await waitFor(() => {
    const found = view.contentDOM.querySelector('table a[href="https://example.test/docs"]');
    expect(found).not.toBeNull();
    return found!;
  });
  /* A Factory key pressed on a control inside a drawn block stays with the
     editor, as one typed in the editor's text does. */
  let taken: boolean | undefined;
  const listen = (event: KeyboardEvent) => { taken = acceptsFactoryShortcut(event); };
  window.addEventListener('keydown', listen);
  try {
    act(() => { link.dispatchEvent(new KeyboardEvent('keydown', { key: 'c', bubbles: true, cancelable: true })); });
  } finally {
    window.removeEventListener('keydown', listen);
  }
  expect(taken).toBe(false);

  fireEvent.click(link);
  expect(open).toHaveBeenCalledExactlyOnceWith('https://example.test/docs');
  expect(view.contentDOM.querySelector('table')).not.toBeNull();
  expect(view.state.sliceDoc()).toBe(text);
});

it('draws images whose sources hold an escape, a percent sign or a character reference from the files the reader loads', async () => {
  const text = 'See ![shot](my\\_shot.png) and ![odd](100%.png) here.\n\n![amp](a&amp;b.png)\n';
  sidecar(previewSources, [text]);
  /* The page-file route answers every image with a PNG's bytes, and records
     the decoded path each read asks for. */
  const pageRoutes = vi.mocked(authFetch).getMockImplementation()!;
  const files: string[] = [];
  vi.mocked(authFetch).mockImplementation(async (url, options) => {
    const file = new URL(url).pathname.match(/\/pages\/[^/]+\/files\/(.+)$/);
    if (!file) return pageRoutes(url, options);
    files.push(file[1].split('/').map(decodeURIComponent).join('/'));
    return new Response(new Blob([new Uint8Array([1])], { type: 'image/png' }));
  });
  const focusEditor = spyEditorFocus();
  render(previewSession(pageDetail(previewSources, 1, text), 1));
  const view = await openEditor();
  await waitFor(() => expect(focusEditor).toHaveBeenCalled());
  clickAt(view, view.state.doc.length);
  for (const name of ['shot', 'odd', 'amp']) {
    const image = await within(view.contentDOM).findByRole('img', { name });
    await waitFor(() => expect(image.getAttribute('src')).toMatch(/^blob:/));
  }
  expect(new Set(files)).toEqual(new Set(['findings/my_shot.png', 'findings/100%.png', 'findings/a&b.png']));
});

it('keeps showing an image the page holds while a merge opens a new document, until the new read answers', async () => {
  const user = userEvent.setup();
  const image = '![CI trace](../images/ci-trace.png)';
  const before = 'Intro.\n\n' + image + '\n';
  const after = 'Intro, merged.\n\n' + image + '\n';
  const state = sidecar(previewMerged, [before]);
  /* The page-file route answers the first read at once and holds every later one. */
  const pageRoutes = vi.mocked(authFetch).getMockImplementation()!;
  const later = hold();
  let reads = 0;
  vi.mocked(authFetch).mockImplementation(async (url, options) => {
    if (!/\/pages\/[^/]+\/files\//.test(new URL(url).pathname)) return pageRoutes(url, options);
    reads += 1;
    if (reads > 1) await later.wait;
    return new Response(new Blob([new Uint8Array([reads])], { type: 'image/png' }));
  });
  const focusEditor = spyEditorFocus();
  const page = render(previewSession(pageDetail(previewMerged, 1, before), 1));
  const view = await openEditor();
  await waitFor(() => expect(focusEditor).toHaveBeenCalled());
  const first = await within(view.contentDOM).findByRole('img', { name: 'CI trace' });
  await waitFor(() => expect(first.getAttribute('src')).toMatch(/^blob:/));
  const shown = first.getAttribute('src');

  agentSaves(state, after);
  page.rerender(previewSession(pageDetail(previewMerged, 1, before), 2));
  await user.click(await screen.findByRole('button', { name: 'Merge' }));
  await waitFor(() => expect(editorView().state.sliceDoc()).toBe(after));
  /* The new document's image asks again, since a version can rewrite its
     file in place, and shows the bytes it held while the read runs. */
  await waitFor(() => expect(reads).toBe(2));
  expect(within(editorView().contentDOM).getByRole('img', { name: 'CI trace' }).getAttribute('src')).toBe(shown);
  await later.release();
  await waitFor(() => expect(within(editorView().contentDOM).getByRole('img', { name: 'CI trace' }).getAttribute('src'))
    .not.toBe(shown));
});

it('reads a page that opens with a rule above a setext heading as a rule and a heading, with the heading in the outline', async () => {
  const text = '---\nIntro\n---\n\nBody.\n';
  sidecar(previewRule, [text]);
  const focusEditor = spyEditorFocus();
  render(previewSession(pageDetail(previewRule, 1, text), 1));
  const view = await openEditor();
  await waitFor(() => expect(focusEditor).toHaveBeenCalled());
  clickAt(view, view.state.doc.length);
  expect(await outlineEntries()).toEqual(['2 Intro']);
  await waitFor(() => {
    const heading = [...view.contentDOM.querySelectorAll('.cm-line')].find(line => line.textContent === 'Intro');
    expect(heading).toHaveClass('cm-lp-h2');
  });
  expect(view.contentDOM.querySelector('.cm-lp-block')).toBeNull();
});

it('reads a closed front matter block whose lines read as YAML as Properties, and lists no heading for its lines', async () => {
  const text = '---\ntitle: Clock test\n---\n# Clock test\n\nBody.\n';
  sidecar(previewYaml, [text]);
  const focusEditor = spyEditorFocus();
  render(previewSession(pageDetail(previewYaml, 1, text), 1));
  const view = await openEditor();
  await waitFor(() => expect(focusEditor).toHaveBeenCalled());
  clickAt(view, view.state.doc.length);
  expect(await outlineEntries()).toEqual(['4 Clock test']);
  await waitFor(() => expect(view.contentDOM.querySelector('.cm-lp-block[data-lp-kind="properties"]')).not.toBeNull());
});

/* The outline's entries as the session draws them now, with no wait, so a
   check right after a change reads the update that change made. */
function outlineNow(): (string | null)[] {
  const outline = screen.getByRole('list', { name: 'Outline' });
  return within(outline).queryAllByRole('button').map(button => button.textContent);
}

/* The heading classes live preview gives the drawn line `number`. */
function headingClasses(view: EditorView, number: number): string[] {
  const line = [...view.contentDOM.querySelectorAll<HTMLElement>('.cm-line')]
    .find(drawn => view.state.doc.lineAt(view.posAtDOM(drawn)).number === number);
  if (!line) throw new Error(`Line ${number} is not drawn.`);
  return [...line.classList].filter(name => /^cm-lp-h[1-6]$/.test(name));
}

/* Text typed at the caret, as the editor's input applies a key. */
function typeAtCaret(view: EditorView, text: string) {
  act(() => view.dispatch(view.state.update(view.state.replaceSelection(text), { userEvent: 'input.type' })));
}

it('keeps a heading\'s look and its outline entry after a click before its first word and "r, " typed there', async () => {
  const text = '# Clock test\n\nThe clock skews.\n\n## What I found\n\nBody.\n';
  sidecar(previewHeadingTyped, [text]);
  const focusEditor = spyEditorFocus();
  render(previewSession(pageDetail(previewHeadingTyped, 1, text), 1));
  const view = await openEditor();
  await waitFor(() => expect(focusEditor).toHaveBeenCalled());
  /* The caret starts off both headings, so their hashes hide. */
  clickAt(view, view.state.doc.length);
  expect(await outlineEntries()).toEqual(['1 Clock test', '5 What I found']);

  for (const [number, marks, words, level] of [[1, '# ', 'Clock test', 'cm-lp-h1'], [5, '## ', 'What I found', 'cm-lp-h2']] as const) {
    expect(headingClasses(view, number)).toEqual([level]);
    const line = view.state.doc.line(number);
    /* A click before the first word lands before the hidden hashes, and the caret moves past them. */
    clickAt(view, line.from);
    expect(view.state.selection.main.head).toBe(line.from + marks.length);
    typeAtCaret(view, 'r, ');
    expect(view.state.doc.line(number).text).toBe(`${marks}r, ${words}`);
    expect(headingClasses(view, number)).toEqual([level]);
  }
  expect(outlineNow()).toEqual(['1 r, Clock test', '5 r, What I found']);
});

it('drops a heading from the outline in the same update that deletes its hash, types before it or deletes its underline', async () => {
  const text = '# One\n\n## Two\n\nThree\n=====\n\nBody.\n';
  sidecar(previewHeadingsUnmade, [text]);
  const focusEditor = spyEditorFocus();
  render(previewSession(pageDetail(previewHeadingsUnmade, 1, text), 1));
  const view = await openEditor();
  await waitFor(() => expect(focusEditor).toHaveBeenCalled());
  clickAt(view, view.state.doc.length);
  expect(await outlineEntries()).toEqual(['1 One', '3 Two', '5 Three']);
  expect([1, 3, 5].map(number => headingClasses(view, number))).toEqual([['cm-lp-h1'], ['cm-lp-h2'], ['cm-lp-h1']]);

  /* The hash of line 1, deleted. */
  act(() => view.dispatch({ changes: { from: 0, to: 1 }, selection: { anchor: 0 }, userEvent: 'delete.backward' }));
  expect(view.state.doc.line(1).text).toBe(' One');
  expect(outlineNow()).toEqual(['3 Two', '5 Three']);
  expect(headingClasses(view, 1)).toEqual([]);

  /* A letter typed before the hashes of line 3. */
  const two = view.state.doc.line(3).from;
  act(() => view.dispatch({ changes: { from: two, insert: 'x' }, selection: { anchor: two + 1 }, userEvent: 'input.type' }));
  expect(view.state.doc.line(3).text).toBe('x## Two');
  expect(outlineNow()).toEqual(['5 Three']);
  expect(headingClasses(view, 3)).toEqual([]);

  /* The setext underline under line 5, deleted. */
  const underline = view.state.doc.line(6);
  act(() => view.dispatch({
    changes: { from: underline.from, to: underline.to }, selection: { anchor: underline.from }, userEvent: 'delete.backward',
  }));
  expect(view.state.doc.line(5).text).toBe('Three');
  expect(outlineNow()).toEqual([]);
  expect(headingClasses(view, 5)).toEqual([]);
});

it('posts no save and makes no version past the idle wait after the caret walks every position of a live preview page', async () => {
  const state = sidecar(previewIdleWalk, [PREVIEWED]);
  const focusEditor = spyEditorFocus();
  render(previewSession(pageDetail(previewIdleWalk, 1, PREVIEWED), 1));
  const view = await openEditor();
  await waitFor(() => expect(focusEditor).toHaveBeenCalled());
  await screen.findByTestId('mermaid-drawing');
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const text = PREVIEWED.slice(1);
  /* Every position, which opens each block and each hidden mark in turn,
     then a click on each block that draws again once the caret leaves it. */
  for (let at = 0; at <= view.state.doc.length; at += 1) clickAt(view, at);
  clickAt(view, view.state.doc.length);
  for (const kind of ['properties', 'table', 'mermaid']) fireEvent.click(drawnBlock(view, kind));
  expect(view.state.sliceDoc()).toBe(text);
  await act(() => vi.advanceTimersByTimeAsync(IDLE_MS + 1_000));
  vi.useRealTimers();
  await settle();
  expect(state.saves).toEqual([]);
  expect(state.versions).toHaveLength(1);
  expect(bar()).toHaveTextContent(/^$/);
});

/* A place outside the page's edit that reads its base. */
function BaseReader({ pageId }: { pageId: string }) {
  return <output data-testid="edit-base">{usePageEditBase(pageId) ?? 'none'}</output>;
}

it('tells a place outside the edit which version a changed draft builds on, and draws nothing there as the user types', async () => {
  const user = userEvent.setup();
  const state = sidecar(basePublished, [NOTE_5]);
  const drawn = vi.fn();
  const shown = (headVersion: number) => <>
    <Profiler id="base" onRender={drawn}><BaseReader pageId={basePublished.page_id} /></Profiler>
    {session(pageDetail(basePublished, 1, NOTE_5), headVersion)}
  </>;
  const page = render(shown(1));
  const view = await openEditor();
  const base = screen.getByTestId('edit-base');
  expect(base).toHaveTextContent('none');

  append(view, 'Check');
  expect(base).toHaveTextContent('1');
  drawn.mockClear();
  append(view, ' the logs.\n');
  expect(drawn).not.toHaveBeenCalled();

  /* Merge moves the draft onto the newer version, with its change still unsaved. */
  agentSaves(state, NOTE_6);
  page.rerender(shown(2));
  await user.click(await screen.findByRole('button', { name: 'Merge' }));
  await waitFor(() => expect(base).toHaveTextContent('2'));
  expect(screen.getByText('Unsaved changes')).toBeInTheDocument();

  pressSave();
  expect(await screen.findByText('Saved, version 3')).toBeInTheDocument();
  expect(base).toHaveTextContent('none');

  append(view, 'More.\n');
  expect(base).toHaveTextContent('3');
  page.rerender(<BaseReader pageId={basePublished.page_id} />);
  expect(screen.getByTestId('edit-base')).toHaveTextContent('none');
});

it('keeps the base of the page\'s newest edit when the edit it replaced ends after it opened', async () => {
  const state = sidecar(baseHandedOver, [PAGE_1]);
  const held = hold();
  const edit = (key: string) => <Fragment key={key}>{session(pageDetail(baseHandedOver, 1, PAGE_1), 1)}</Fragment>;
  const reader = <BaseReader pageId={baseHandedOver.page_id} />;
  const page = render(<>{reader}{edit('first')}</>);
  append(await openEditor(), 'More.\n');
  state.saveWait = held.wait;
  /* The second edit restores the draft the first one is saving. */
  page.rerender(<>{reader}{edit('first')}{edit('second')}</>);
  await waitFor(() => expect(state.saves).toHaveLength(1));
  await held.release();
  expect(await screen.findByText('Saved, version 2')).toBeInTheDocument();
  expect(screen.getByTestId('edit-base')).toHaveTextContent('1');
});
