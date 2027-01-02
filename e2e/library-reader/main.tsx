/* Test-only entry: the real Library page with its reads answered here, so
   Playwright can measure where the reader stays when a new version arrives
   (happy-dom has no layout). `?scenario=saved` scrolls the reader to Finding 9,
   saves version 4 with two new blocks above it, and sets body[data-ready]
   with `window.placement` once the new version shows. `?scenario=failed` makes
   the next page read fail, so the load error shows above the reader, then
   scrolls the reader to its end and sets body[data-ready]. `?height=560` sets
   the shell's height in pixels, for a compact screenshot, and `?frame=1100x700`
   sets its width and height, for a side-by-side capture. `?lang=de` shows
   the page in one of the app's locales, and `?locale=fr` does too, after the
   locale loads. `&watch=trust_declined`, or another
   watch cause, lists the page's writer in the Inbox snapshot below full
   watch for that cause, as the Agents row shows it, and `&state=working` or
   `&state=needs_you` names its row's state, idle without it. `&ask=permission`,
   or another ask kind, gives the writer an open ask of that kind in the
   snapshot's open asks, which hold none without it. `&item=1` names a work
   item in the page record and opens it from Properties, so its title
   shows there as a link. `&file=long` gives the page a file name as long as
   a saved finding's, and `&context=unknown` gives its writer a context Cowork
   can't read, whose line carries Retry. versions-pages.ts
   describes `?versions`, which `&panel=1` lists in the Versions panel alone, tray-pages.ts `?tray`, images-pages.ts
   `?scenario=images`, needs-word-pages.tsx `?scenario=needs-word` and
   `?scenario=question-card`, and editor-pages.ts `?editor` and `?proof`. An
   `?editor` page drops focus from a button a mouse clicks, as the app's shell
   does, and `?editor=story` shows its page as a work item's User story. */
import React, { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { LibraryPage, WorkItemDescription } from '../../src/renderer/cowork/factory/library/LibraryPage';
import { VersionsPanel } from '../../src/renderer/cowork/factory/library/VersionsPanel';
import { changeLocale } from '../../src/renderer/lib/i18n';
import { SUPPORTED_LOCALES } from '../../src/shared/i18n/locales';
import { FactoryStartBox, type PageUpdateOpening } from '../../src/renderer/cowork/factory/start/FactoryStartBox';
import { usePageUpdateStart } from '../../src/renderer/cowork/factory/start/pageUpdateStart';
import { FactoryLibrary } from '../../src/renderer/cowork/factory/library/FactoryLibrary';
import { ToastProvider } from '../../src/renderer/cowork/components/ui/Toast';
import { mermaidFixture } from './mermaid-pages';
import { imageFile, imagesFixture } from './images-pages';
import { clockFixture } from './versions-pages';
import { editorFixture } from './editor-pages';
import { blurButtonsAfterMouseClick } from '../../src/renderer/cowork/lib/clickFocus';
import { trayFixture } from './tray-pages';
import { needsWordFixture, QuestionCards } from './needs-word-pages';
import { InboxSnapshotProvider } from '../../src/renderer/cowork/factory/inbox/inboxSnapshot';
import { WATCH_CAUSES, type InboxSnapshot } from '../../src/renderer/cowork/factory/inbox/inboxModel';
import { WorkItemOpenerProvider } from '../../src/renderer/cowork/factory/inbox/workItemOpener';
import type { PageSummary, PageVersionDetail, WrittenVersion } from '../../src/renderer/cowork/factory/library/pages';
import '../../src/renderer/cowork/styles/tailwind.css';
import '../../src/renderer/cowork/styles/globals.css';
import '../../src/renderer/cowork/factory/inbox/work-item-page.css';

const FINDINGS = Array.from({ length: 24 }, (_, index) => [
  `## Finding ${index + 1}`,
  `The planner reads file ${index + 1} of the checkout again on every turn, which adds about ${(index + 1) * 12} ms to each step. Keying the read by the file's hash removes the cost without changing what the planner sees.`,
].join('\n\n'));
const INTRO = '# Why the planner re-reads every file\n\nEach finding names one file the planner reads more than once per turn.';
const ADDED = '## Summary\n\nTwo of the 24 reads account for most of the time.\n\nThe rest cost under 50 ms each.';
const BODIES: Record<number, string> = {
  3: [INTRO, ...FINDINGS].join('\n\n'),
  4: [INTRO, ADDED, ...FINDINGS].join('\n\n'),
};

const params = new URLSearchParams(location.search);
if (params.get('tray') === 'threads') {
  BODIES[5] = [INTRO, ADDED, ...FINDINGS.filter((_, index) => index !== 1)].join('\n\n');
}
const fixturePage = mermaidFixture(params) ?? imagesFixture(params) ?? needsWordFixture(params);
const clock = clockFixture(params);
const editor = editorFixture(params);
if (editor) {
  Object.assign(window, editor.hooks);
  blurButtonsAfterMouseClick();
}
const tray = trayFixture(params);
const theme = params.get('theme') === 'dark' ? 'dark' : 'light';
document.body.setAttribute('data-theme', theme);
document.body.style.background = 'var(--bg)';
if (params.has('watcher')) {
  void import('../../src/renderer/styles.css');
  document.body.classList.add(`gf-theme-${theme}`);
}
const lang = SUPPORTED_LOCALES.find(locale => locale === params.get('lang'));
if (lang) void changeLocale(lang);

const withItem = params.get('item') === '1';
const SUMMARY: PageSummary = {
  page_id: 'page-findings', project_id: 'project-alpha', project_name: 'alpha', kind: 'findings',
  title: fixturePage?.title ?? 'Why the planner re-reads every file', writer_name: null, writer_session_id: 'session-1',
  writer_flow_agent: 'start_work', work_item_id: withItem ? 'item-1' : null,
  work_item_title: withItem ? 'Fix the flaky login test' : null,
  path: params.get('file') === 'long' ? 'findings/2026-12-16-planner-reads-pg_032506cbab274eff96cc890b49e2957a.md' : 'findings/planner-reads.md', asked: null, read_at: null,
  head_version: 3, updated_at: '2026-12-03T12:00:00Z', trashed_at: null, file_missing: false,
};

/* The writer's states `&state=` can name, with each one's Agents group. */
const WATCH_STATES = { idle: 'idle', working: 'working', needs_you: 'needs_you' } as const;

/* The Inbox snapshot `&watch=` names, with only the writer's row, the open
   ask `&ask=` names and the fields the tray reads from them, or null without
   it. */
function watchSnapshot(): InboxSnapshot | null {
  const named = params.get('watch');
  if (named === null) return null;
  const cause = WATCH_CAUSES.find(known => known === named);
  if (!cause) throw new Error(`No watch cause ${named}`);
  const state = params.get('state') ?? 'idle';
  if (!Object.hasOwn(WATCH_STATES, state)) throw new Error(`No writer state ${state}`);
  const writer = {
    session_id: SUMMARY.writer_session_id, name: 'Plan', harness: 'claude_code', state,
    group: WATCH_STATES[state as keyof typeof WATCH_STATES],
    watch_level: 'agent_list', watch_cause: cause, work_item_id: null,
  };
  const ask = params.get('ask');
  const openAsks = ask === null ? [] : [{ ask_id: 'ask-1', kind: ask, state: 'open', session_id: SUMMARY.writer_session_id }];
  return { sessions: [writer], work_items: [], open_asks: openAsks } as unknown as InboxSnapshot;
}
const inbox = watchSnapshot();

let head = 3;
let readsFail = false;
/* The page files the reader asked for, as the route's path names them. */
const imageRequests: string[] = [];
(window as unknown as { imageRequests: string[] }).imageRequests = imageRequests;
const realFetch = window.fetch.bind(window);
window.fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : String(input), location.href);
  if (/\/factory\/library\/pages\/[^/]+\/threads$/.test(url.pathname) && !params.has('margin')) {
    return Response.json([]);
  }
  /* An editor page has no notes and no sends unless `tray` names some. */
  if (editor && !tray && url.pathname.endsWith('/factory/library/tray/notes')) {
    return Response.json({ notes: [], writer: null, coordinator: null, returned: null });
  }
  if (editor && !tray && url.pathname.endsWith('/factory/library/tray/sends')) return Response.json({ sends: [] });
  const answered = clock?.answer(url, init) ?? tray?.answer(url, init) ?? await editor?.answer(url, init);
  if (answered) return answered;
  const filesAt = '/factory/library/pages/' + (editor?.summary.page_id ?? SUMMARY.page_id) + '/files/';
  if (url.pathname.includes(filesAt)) {
    const path = url.pathname.slice(url.pathname.indexOf(filesAt) + filesAt.length).split('/').map(decodeURIComponent).join('/');
    imageRequests.push(path);
    const file = await imageFile(path, head);
    return file ? new Response(file, { headers: { 'Content-Type': file.type } })
      : Response.json({ detail: 'not_found' }, { status: 404 });
  }
  if (params.get('tray') === 'threads' && url.pathname.endsWith('/factory/library/pages/' + SUMMARY.page_id + '/versions/3')) {
    const detail: PageVersionDetail = {
      page_id: SUMMARY.page_id, version: 3, sha256: '3', base_version: 2,
      actor: { kind: 'session', id: 'session-1' }, actor_name: 'Plan',
      summary: null, restored_from: null, created_at: SUMMARY.updated_at, body_markdown: BODIES[3],
    };
    return Response.json(detail);
  }
  if (url.pathname.endsWith('/factory/library/pages/' + SUMMARY.page_id)) {
    if (readsFail) return Response.json({}, { status: 500 });
    const body = mermaidFixture(params, head)?.body ?? imagesFixture(params, head)?.body ?? needsWordFixture(params)?.body
      ?? tray?.body ?? BODIES[head];
    /* Reader scenarios display the most recent stored version of an unreadable file.
       Writable pages use the editor and clock fixtures above. */
    return Response.json({ ...SUMMARY, writer_context: params.get('context') ?? (params.get('tray') === 'delivery' ? 'restarted' : undefined), head_version: head, version: head, body_markdown: body, file_state: 'unreadable' });
  }
  return realFetch(input, init);
};

interface HarnessWindow {
  saveVersion: () => void;
  /* The Library's stream drops, as when the sidecar is unreachable. */
  disconnect: () => void;
  failNextRead: () => void;
  placement: { before: number; after: number };
}
const harness = window as unknown as HarnessWindow;

const frames = () => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
async function until<T>(read: () => T | null | undefined): Promise<T> {
  for (;;) {
    const value = read();
    if (value) return value;
    await frames();
  }
}
const heading = (text: string) => Array.from(document.querySelectorAll('h2')).find(h => h.textContent === text);
function scroller(element: Element): HTMLElement {
  for (let at = element.parentElement; at; at = at.parentElement) {
    if (/(auto|scroll)/.test(getComputedStyle(at).overflowY) && at.scrollHeight > at.clientHeight) return at;
  }
  throw new Error('No scroll container');
}
const offset = (element: Element, container: HTMLElement) =>
  element.getBoundingClientRect().top - container.getBoundingClientRect().top;

function Harness() {
  const [state, setState] = useState<{ summary: PageSummary; written: WrittenVersion | null }>(
    { summary: clock?.summary ?? editor?.summary ?? SUMMARY, written: null });
  const [connected, setConnected] = useState(true);
  const [closed, setClosed] = useState(false);
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    if (!editor) return;
    window.closePage = () => setClosed(true);
    window.openPage = (readOnly = false) => {
      editor.setReadOnly(readOnly);
      setClosed(false);
    };
    const readAgain = (readOnly: boolean) => {
      editor.setReadOnly(readOnly);
      setRefresh(value => value + 1);
    };
    window.makeWritable = () => readAgain(false);
    window.makeReadOnly = () => readAgain(true);
  }, []);
  /* A version an agent or an outside edit saved names itself as the list's
     stream would; the window's own save only moves the list's head. */
  useEffect(() => editor?.subscribe((summary, written) =>
    setState(current => current.summary.page_id === summary.page_id
      ? { summary, written: written ?? current.written } : current)), []);
  useEffect(() => {
    harness.disconnect = () => setConnected(false);
    harness.saveVersion = () => {
      head += 1;
      setState({
        summary: { ...SUMMARY, head_version: head },
        written: { version: head, concurrent_with: null, concurrent_actor: null, actor_name: null },
      });
    };
    /* The list names a new head, and the page's read of it fails. */
    harness.failNextRead = () => {
      readsFail = true;
      setState({ summary: { ...SUMMARY, head_version: head + 1 }, written: null });
    };
  }, []);
  /* The clock page's held-back versions land once the page shows its first
     read, and the list's stream names the newest. */
  const displayed = () => {
    const landed = clock?.landAfterOpening();
    if (landed) setState(landed);
  };
  if (params.get('panel') === '1') return <VersionsPanel pageId={state.summary.page_id} headVersion={state.summary.head_version} connected={connected}
    readOnlyReason={null} agent={null} writerSessionId={null} onCompare={() => {}} onRestored={() => {}} onFileRefused={() => {}} />;
  if (closed) return null;
  if (params.get('editor') === 'story') return <StorySide pageId={state.summary.page_id} version={state.summary.head_version} connected={connected} />;
  return <LibraryPage key={state.summary.page_id} summary={state.summary} written={state.written} listed connected={connected}
    line={params.has('line') ? Number(params.get('line')) : undefined} refreshRead={refresh}
    onList={() => {}} onLinkedPage={summary => setState({ summary, written: null })} onDisplayed={displayed}
    onRemind={editor ? summary => { document.body.dataset.reminded = summary.page_id; } : undefined}
    onMoveToTrash={editor ? () => {} : undefined}
    onMarkUnread={summary => { document.body.dataset.markedUnread = summary.page_id; }} markDisabled={false} markError={null} />;
}

/* The User story as WorkItemPage.tsx mounts it: in the side column, which
   scrolls it and the cards under it as one. */
function StorySide({ pageId, version, connected }: { pageId: string; version: number; connected: boolean }) {
  return <div className="factory-wi__side" style={{ flex: 1 }}>
    <div className="factory-wi__doc select-text">
      <WorkItemDescription notesPageId={pageId} fileRead={version} connected={connected} caption="shared" />
    </div>
    <div className="factory-wi__rest" style={{ minHeight: 400 }} />
  </div>;
}

function DeliveryHarness() {
  const [start, setStart] = useState<{ project: string; opening: PageUpdateOpening | null } | null>(null);
  usePageUpdateStart('reader-fixture', (project, opening) => setStart({ project, opening }));
  return start ? <FactoryStartBox storeKey="reader-fixture" initialProjectId={start.project}
    projects={[{ id: SUMMARY.project_id, name: SUMMARY.project_name ?? SUMMARY.project_id }]} pageUpdate={start.opening} /> : <Harness />;
}

async function saved() {
  const before = await until(() => heading('Finding 9'));
  const container = scroller(before);
  container.scrollTop += offset(before, container) - 24;
  await frames();
  const was = offset(before, container);
  harness.saveVersion();
  await until(() => heading('Summary'));
  await frames();
  const after = heading('Finding 9')!;
  harness.placement = { before: was, after: offset(after, scroller(after)) };
  document.body.dataset.ready = '1';
}

async function failed() {
  const last = await until(() => heading('Finding 24'));
  harness.failNextRead();
  /* The page's own load error, not the tray's, which fails its reads too. */
  await until(() => document.querySelector('[role="tabpanel"] [role="alert"]'));
  await frames();
  const container = scroller(last);
  container.scrollTop = container.scrollHeight;
  await frames();
  document.body.dataset.ready = '1';
}

/* The shell's <main>: a full-height flex column the view scrolls inside,
   which clips what overflows it, as .workspace-mode-panel does. */
const frame = /^(\d+)x(\d+)$/.exec(params.get('frame') ?? '');
const height = frame ? `${frame[2]}px` : Number(params.get('height')) > 0 ? `${Number(params.get('height'))}px` : '100vh';
const width = frame ? `${frame[1]}px` : undefined;
function render() {
  performance.mark('library-page-open');
  createRoot(document.getElementById('root')!).render(
    <main data-testid="main" style={{ width, height, display: 'flex', flexDirection: 'column', minWidth: 0, overflow: 'hidden' }}>
      {params.get('scenario') === 'question-card' ? <QuestionCards layout={params.get('layout') === 'rows' ? 'rows' : 'cards'} /> : params.has('watcher') && clock ? <ToastProvider>
        <FactoryLibrary projects={[{ id: clock.summary.project_id, name: 'cowork' }]} serverOnline />
      </ToastProvider> : <InboxSnapshotProvider value={inbox}>
        <WorkItemOpenerProvider value={withItem ? () => {} : null}>
          {params.get('tray') === 'delivery' ? <DeliveryHarness /> : <Harness />}
        </WorkItemOpenerProvider>
      </InboxSnapshotProvider>}
    </main>,
  );
  if (params.get('scenario') === 'saved') void saved();
  if (params.get('scenario') === 'failed') void failed();
}
const locale = SUPPORTED_LOCALES.find(supported => supported === params.get('locale'));
if (locale) void changeLocale(locale).then(render);
else render();
