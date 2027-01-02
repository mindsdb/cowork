import { act, fireEvent, render as renderBare, screen, waitFor, within } from '@testing-library/react';
import { useState, type ReactElement } from 'react';
import { EditorView } from '@codemirror/view';
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest';
import userEvent from '@testing-library/user-event';
import { ToastProvider } from '../../components/ui/Toast';
import { FactoryLibrary, FactoryLibraryWindow } from './FactoryLibrary';
import { LibraryPage, WorkItemDescription, type LibraryTabTarget } from './LibraryPage';
import { FactoryLibraryTab } from './FactoryLibraryTab';
import { LibraryRequests, useLibraryRequests } from './libraryRequests';
import { DRAW_EVERY_ROW_UP_TO, ESTIMATED_ROW_PX, ESTIMATED_TWO_LINE_ROW_PX } from './LibraryRows';
import { MISSING_LINES_UP_TO } from './PageFileLines';
import { authFetch } from '../../api';
import { snapshot as inboxSnapshot, workItem as inboxItem } from '../inbox/inboxFixtures';
import { buildEntries } from '../inbox/inboxModel';
import { InboxEntriesProvider } from '../inbox/inboxSnapshot';
import { WorkItemOpenerProvider } from '../inbox/workItemOpener';
import {
  defaultPreferences, isDeletable, libraryKinds, readCursor, type ArchivedPageDelete, type FileRestore, type FirstReadRefusal,
  type PageActionRequest, type PageFileState, type PageKind, type PageSummary, type WatcherStopped,
} from './pages';
import type { PageSyncSummary } from '../../../../shared/library-linear';
import { emptyTrayAnswer } from './trayFixtures';
import { folderLevelAnswer, leftForFolderTree } from './folderTreeFixtures';
import { resetFactoryVersionStoreForTests } from '../useFactoryVersion';

/* The app mounts one ToastProvider above the Library, which shows Archive's Undo. */
const render = (ui: ReactElement) => renderBare(ui, { wrapper: ToastProvider });

vi.mock('../../api', async importOriginal => ({
  ...await importOriginal<typeof import('../../api')>(),
  authFetch: vi.fn(),
  BASE: 'http://localhost/api/v1',
}));
class Stream extends EventTarget {
  static instances: Stream[] = [];
  onopen?: () => void;
  onerror?: () => void;
  close = vi.fn();
  constructor(readonly url: string) { super(); Stream.instances.push(this); }
  event(projectId: string, seq: number, kind = 'report.written', data: object = {}) {
    this.dispatchEvent(new MessageEvent('factory-event', { data: JSON.stringify({
      seq, project_id: projectId, kind, data,
    }) }));
  }
}
const project = { id: 'auth', name: 'Auth' };
/* Work item IDs as the sidecar sends them. A row that knows no title shows the first 8 characters. */
const FIX_LOGIN = '3f9a1c2e-7b4d-4c1a-9e2f-5a6b7c8d9e0f';
const SYNC = '8b2d4e6f-1a3c-4e5d-8f7a-9b0c1d2e3f4a';
const OTHER = 'c4e8a2f6-3b1d-4f7e-a9c5-2d6b8e0f1a3c';
const summary: PageSummary = {
  page_id: 'p1', project_id: 'auth', project_name: 'Auth', kind: 'findings', title: 'The retry race',
  path: 'findings/2026-12-03-the-retry-race-p1.md',
  work_item_id: FIX_LOGIN, work_item_title: 'Fix login', writer_session_id: 'start-12',
  writer_flow_agent: 'start_work', read_at: null, asked: null, head_version: 1, updated_at: '2026-12-03T11:10:00Z',
  trashed_at: null, file_missing: false,
};
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

/* The open page's status line, in its main column apart from the right panel's tray. */
const pageStatus = () => within(screen.getByRole('article')).getAllByRole('status')[0];

/* The open page's writer and work item, as its Properties card lists them. */
function writtenBy() {
  const terms = [...screen.getByRole('group', { name: 'Properties' }).querySelectorAll('dt')];
  const value = (term: string) => terms.find(dt => dt.textContent === term)?.nextElementSibling?.textContent;
  return `Written by ${value('Written by')} on ${value('Work item')}`;
}
const DAY = 24 * 60 * 60 * 1000;
function fixture(pages: PageSummary[]) {
  const state = {
    epoch: 5, as_of_seq: 7, pages, errorStatus: 0, markdown: 'Initial body',
    preferences: { ...defaultPreferences }, markStatus: 204, bodies: new Map<string, string>(),
    /* The status a page's read answers with instead of the page. */
    pageErrors: {} as Record<string, number>,
    attachments: new Map<string, { name: string }>(),
    /* While set, a page read waits for it, as a slow sidecar's would. */
    pageReadsWait: null as Promise<void> | null,
    /* The statuses of Archive, Restore, Delete for good and Restore file. */
    trashStatus: 204, restoreStatus: 204, deleteStatus: 204, fileStatus: 204,
    /* While set, those four requests wait for it. */
    writesWait: null as Promise<void> | null,
    /* Each page's file state on its read; `ok` when absent. */
    fileStates: new Map<string, PageFileState>(),
    /* The page files the reader asked for, as `<page id>/<path>`. Every one answers 404. */
    pageFiles: [] as string[],
    stopped: new Map<string, WatcherStopped>(),
    pageStops: new Map<string, WatcherStopped>(),
    /* The code each page with no version answers its first read with, at
       the status the sidecar answers it with. */
    firstReadRefusals: new Map<string, FirstReadRefusal>(),
    /* The project's own Library folder: its name, and whether it is missing on disk. */
    folder: { folderName: 'notes', away: false },
    /* The folder group's level reads, by `dir`, in the order they came. */
    levelReads: [] as string[],
  };
  function update(id: string, changes: Partial<PageSummary>) {
    state.pages = state.pages.map(row => row.page_id === id ? { ...row, ...changes } : row);
  }
  vi.mocked(authFetch).mockImplementation(async (url, options = {}) => {
    const tray = emptyTrayAnswer(url);
    if (tray) return tray;
    const { pathname, searchParams } = new URL(url);
    const level = folderLevelAnswer(state.pages, url, state.folder);
    if (level) {
      state.levelReads.push(searchParams.get('dir') ?? '');
      return state.errorStatus ? json({}, state.errorStatus) : level;
    }
    const file = pathname.match(/\/pages\/([^/]+)\/files\/(.+)$/);
    if (file) {
      state.pageFiles.push(file[1] + '/' + file[2]);
      return json({ detail: 'not_found' }, 404);
    }
    if (pathname.endsWith('/state')) return json(state);
    if (pathname.endsWith('/preferences')) {
      if (options.method === 'PATCH') Object.assign(state.preferences, JSON.parse(String(options.body)));
      return json(state.preferences);
    }
    if (pathname.endsWith('/pages')) {
      return state.errorStatus ? json({}, state.errorStatus) : json({
        watcher_stopped: state.stopped.get(searchParams.get('project_id') ?? '') ?? null,
        pages: state.pages.filter(page => page.project_id === searchParams.get('project_id')
          && (searchParams.get('include_trashed') === 'true' || !page.trashed_at)
          && (searchParams.get('include_reminded') === 'true' || !page.remind_later)
          && !leftForFolderTree(page, searchParams)),
      });
    }
    const [, id, action] = pathname.match(/\/pages\/([^/]+)(?:\/(read|unread|restore|delete|file))?$/) ?? [];
    const write = options.method === 'DELETE' || action === 'restore' || action === 'delete' || action === 'file';
    if (!action && !write) {
      if (state.pageReadsWait) await state.pageReadsWait;
      if (state.pageErrors[id]) return json({}, state.pageErrors[id]);
    }
    if (write && state.writesWait) await state.writesWait;
    const page = state.pages.find(row => row.page_id === id);
    if (!page) return json({}, 404);
    if (options.method === 'DELETE') {
      if (page.trashed_at) return json({}, 404);
      if (state.trashStatus !== 204) return json({ detail: { error: 'kind_not_deletable' } }, state.trashStatus);
      /* The list says Delete for good keeps the file of a page listed from the project's own Library folder. */
      update(id, { trashed_at: new Date().toISOString(), delete_keeps_file: page.file_origin === 'folder' });
      return new Response(null, { status: 204 });
    }
    if (action === 'restore') {
      if (!page.trashed_at) return json({}, 404);
      if (state.restoreStatus !== 204) return json({}, state.restoreStatus);
      update(id, { trashed_at: null, delete_keeps_file: false });
      return new Response(null, { status: 204 });
    }
    if (action === 'delete') {
      /* Delete for good takes the dialog's word on the file, and the sidecar answers 422 without it. */
      if (typeof options.body !== 'string') return json({ detail: [{ type: 'missing', loc: ['body'] }] }, 422);
      const { keep_file } = JSON.parse(options.body) as ArchivedPageDelete;
      if (!page.trashed_at) return json({ detail: { error: 'not_archived' } }, 409);
      if (state.deleteStatus !== 204) return json({}, state.deleteStatus);
      /* A file the delete keeps, as one the person changed after the list was read, stays unless the dialog said so. */
      if (page.delete_keeps_file && !keep_file) return json({ detail: { error: 'page_file_kept' } }, 409);
      state.pages = state.pages.filter(row => row.page_id !== id);
      return new Response(null, { status: 204 });
    }
    if (action === 'file') {
      if (state.fileStatus === 409) {
        /* The file holds other valid text: the sidecar keeps it as a new version. */
        update(id, { file_missing: false, head_version: page.head_version + 1 });
        state.fileStates.delete(id);
        return json({ detail: { error: 'file_changed' } }, 409);
      }
      /* The file holds what Cowork can't keep, and the user didn't confirm writing over it. */
      const kept = state.fileStates.get(id) ?? 'ok';
      const { confirmed } = JSON.parse(String(options.body)) as FileRestore;
      if (kept !== 'ok' && kept !== 'missing' && !confirmed) return json({ detail: { error: 'file_state_changed' } }, 409);
      if (state.fileStatus !== 204) return json({}, state.fileStatus);
      update(id, { file_missing: false });
      state.fileStates.delete(id);
      return new Response(null, { status: 204 });
    }
    if (!action && page.trashed_at) return json({}, 404);
    /* The first read of a page with no version, but an image's, keeps its file as version 1,
       unless Cowork can't keep it, or answers `page_file_missing` when no
       file is there. */
    if (!action && page.head_version === 0 && page.kind !== 'image') {
      const refusal = page.file_missing ? 'page_file_missing' : state.firstReadRefusals.get(id);
      if (refusal) return json({ detail: { error: refusal } }, refusal === 'store_busy' ? 503 : refusal === 'disk_full' ? 507 : 409);
      update(id, { head_version: 1 });
      return json({
        ...page, head_version: 1, version: 1, watcher_stopped: null, body_markdown: state.bodies.get(id) ?? state.markdown, file_state: 'ok',
      });
    }
    if (action) {
      if (state.markStatus !== 204) return json({}, state.markStatus);
      if (action === 'unread' || JSON.parse(String(options.body)).version === page.head_version) {
        state.pages = state.pages.map(row => row.page_id !== id ? row :
          { ...row, read_at: action === 'read' ? '2026-12-03T12:00:00Z' : null });
      }
      return new Response(null, { status: 204 });
    }
    return json({
      ...page, attachment: state.attachments.get(id), version: page.head_version,
      watcher_stopped: state.pageStops.get(id) ?? null,
      body_markdown: state.bodies.get(id) ?? state.markdown, file_state: state.fileStates.get(id) ?? 'ok',
    });
  });
  return state;
}
/* Lets a page read the test started answer and render. */
const settle = () => act(() => new Promise<void>(resolve => { setTimeout(resolve, 0); }));
/* Two animation frames: the page's StatusRegion holds a new line back that
   long, so a check that no line shows runs after them. */
const frames = () => act(() => new Promise<void>(resolve => {
  requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
}));
beforeEach(() => { Stream.instances = []; vi.stubGlobal('EventSource', Stream); });
afterEach(() => { vi.useRealTimers(); vi.resetAllMocks(); vi.unstubAllGlobals(); });

it('groups every visible kind, omits descriptions, and opens the current report under its writer', async () => {
  const state = fixture([
    summary, { ...summary, kind: 'source', page_id: 'source', title: 'Log' },
    { ...summary, kind: 'learned', page_id: 'learned', title: 'Project discovery' },
    { ...summary, kind: 'user_story', page_id: 'note', title: 'Private description' },
  ]);
  state.markdown = 'A ![trace](https://example.org/a.png) and ![local](local.png).\n\n' +
    '```chartjs\n{"type":"pie"}\n```\n\n```data-vault-form\n{"title":"Interactive"}\n```';
  const view = render(<FactoryLibrary projects={[project]} serverOnline />);
  expect(await screen.findByRole('tab', { name: 'All 3' })).toBeInTheDocument();
  expect(screen.getByRole('tab', { name: 'Findings 1' })).toBeInTheDocument();
  expect(screen.getByRole('tab', { name: 'Project notes 1' })).toBeInTheDocument();
  /* Every page carries the work item, so one bar holds all three. */
  expect(screen.getByRole('button', { name: 'Fix login 3' })).toHaveAttribute('aria-expanded', 'true');
  expect(screen.queryByText('Private description')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('tab', { name: 'Plans 0' }));
  expect(screen.getByText('No pages in Plans.')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Show all pages' }));
  fireEvent.click(screen.getByRole('button', { name: 'The retry race' }));
  expect(screen.getByRole('heading', { name: summary.title })).not.toHaveFocus();
  expect(writtenBy()).toBe('Written by Plan on Fix login');
  const imageAlt = await screen.findByRole('img', { name: 'trace' });
  expect(await screen.findByText('(image not found)')).toBeInTheDocument();
  expect(imageAlt.closest('.cm-line')).toHaveTextContent('A trace and local(image not found).');
  expect(screen.getByRole('img', { name: 'local' })).toBeInTheDocument();
  // The https image sends nothing; the page's own file goes to the sidecar's route.
  expect(state.pageFiles).toEqual([summary.page_id + '/' + summary.path.replace(/[^/]+$/, '') + 'local.png']);
  expect(view.container.querySelector('img:not(.cm-widgetBuffer), iframe, form, canvas')).toBeNull();
  expect(screen.getByText('{"type":"pie"}')).toBeInTheDocument();
  expect(screen.getByText('{"title":"Interactive"}')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Library' }));
  expect(screen.getByRole('tab', { name: 'All 3' })).toBeInTheDocument();
  expect(screen.getByRole('button', { name: summary.title })).toHaveFocus();
});

/* The row's kind sits in the row's one chip column, as its icon and name on
   the plain chip with no colored dot, and no writer chip beside it. */
function expectKindChip(pageId: string, kind: string) {
  const row = document.querySelector<HTMLElement>(`[data-page-id="${pageId}"]`)!;
  const chips = row.querySelector<HTMLElement>('.factory-row__chips')!;
  expect(chips.children).toHaveLength(1);
  expect(within(chips).getByText('Kind: ' + kind)).toHaveClass('sr-only');
  expect(chips.querySelector('.factory-chip svg')).not.toBeNull();
  expect(chips.querySelector('.factory-chip__dot')).toBeNull();
  expect(chips.nextElementSibling).toBeNull();
  expect(chips.parentElement!.nextElementSibling).toHaveClass('factory-row__time');
}

it('shows each page’s kind as a chip with its icon in one column after the title, and no writer chip', async () => {
  const read = '2026-12-03T12:00:00Z';
  fixture([
    { ...summary, writer_flow_agent: 'build', writer_name: 'Build 1' },
    { ...summary, page_id: 'plan', kind: 'plan', title: 'Retry plan', read_at: read },
    { ...summary, page_id: 'answer', kind: 'answer', title: 'Why it retries', asked: 'Why retry?', read_at: read },
    { ...summary, page_id: 'state', kind: 'state', title: 'Project state' },
    { ...summary, page_id: 'source', kind: 'source', title: 'Pasted thread', work_item_id: null,
      work_item_title: null, writer_session_id: null, writer_flow_agent: null, read_at: read },
  ]);
  render(<FactoryLibrary projects={[project]} serverOnline />);
  expect(await screen.findByRole('tab', { name: 'All 5' })).toBeInTheDocument();
  expectKindChip('p1', 'Finding');
  expectKindChip('plan', 'Plan');
  expectKindChip('answer', 'Answer');
  expectKindChip('state', 'Project notes');
  expectKindChip('source', 'Source');
  for (const icon of ['lightbulb', 'factory-checklist', 'factory-bubble', 'factory-note', 'factory-paperclip']) {
    expect(document.querySelector(`.factory-row__chips svg.lucide-${icon}`)).not.toBeNull();
  }
  expect(screen.queryByText(/Build 1|Build$/)).toBeNull();
  expect(screen.queryAllByText('Plan').filter(node => !node.closest('.factory-row__chips'))).toEqual([]);
  expect(screen.getByText(/^You asked: Why retry\?$/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole('tab', { name: 'Plans 1' }));
  expectKindChip('plan', 'Plan');
});

it('names the work item alone on a row, and the writer only in the open page\'s byline', async () => {
  const first = { ...summary, writer_flow_agent: 'build' as const, writer_name: 'Build 1' };
  const second = { ...first, page_id: 'p2', writer_session_id: 'part-2', writer_name: 'Build 2' };
  fixture([first, second]);
  render(<FactoryLibrary projects={[project]} serverOnline />);
  expect(await screen.findByRole('button', { name: 'Fix login 2' })).toBeInTheDocument();
  expect(screen.getAllByText('Fix login')).toHaveLength(1);
  expect(screen.queryByText(new RegExp(FIX_LOGIN.slice(0, 8)))).toBeNull();
  expect(screen.queryByText(/Build [12]/)).toBeNull();
  fireEvent.click(screen.getAllByRole('button', { name: summary.title })[1]);
  expect(writtenBy()).toBe('Written by Build on Fix login');
});

it('retains just the stream position from the Factory snapshot', async () => {
  fixture([summary]);
  expect(await readCursor(new AbortController().signal)).toStrictEqual({ epoch: 5, as_of_seq: 7 });
});

/* The two sentences after each watcher stop line's first. */
const WATCH_AGAIN = " Each page is still checked when you open or save it. Remove the items you don't need and restart Cowork to watch it again.";

it('shows the watcher stop for this project, keeps it in the open reader, and clears it after restart', async () => {
  const state = fixture([summary]);
  state.stopped.set('other', { entries: 12_000, largest_folder: 'plans' });
  const props = { projects: [project], serverOnline: true };
  const view = render(<FactoryLibrary {...props} />);
  await screen.findByText(summary.title);
  expect(screen.queryByText(/Cowork stopped watching/)).toBeNull();
  const stop = { entries: 10_001, largest_folder: 'findings' };
  state.stopped.set('auth', stop);
  state.pageStops.set(summary.page_id, stop);
  act(() => Stream.instances[0].event('auth', 8, 'library.watcher_stopped', {
    project_id: 'auth', entries: 10_001, largest_folder: 'findings',
  }));
  const warning = 'The folder findings/ holds over 10,000 items, so Cowork stopped watching it for outside edits.'
    + WATCH_AGAIN;
  expect(await screen.findByText(warning)).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: summary.title }));
  expect(await screen.findByText('Initial body')).toBeInTheDocument();
  expect(screen.getByText(warning)).toBeInTheDocument();
  view.rerender(<FactoryLibrary {...props} serverOnline={false} />);
  expect(screen.getByText(warning)).toBeInTheDocument();
  state.stopped.delete('auth');
  state.pageStops.delete(summary.page_id);
  view.rerender(<FactoryLibrary {...props} />);
  await waitFor(() => expect(screen.queryByText(warning)).toBeNull());
});

it('shows only the open page’s own stop and refreshes it when the set of stopped folders changes', async () => {
  const state = fixture([summary]);
  state.stopped.set('auth', { entries: 12_000, largest_folder: 'plans' });
  render(<FactoryLibrary projects={[project]} serverOnline />);
  expect(await screen.findByText(/^The folder plans\/ holds/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: summary.title }));
  await screen.findByText('Initial body');
  expect(screen.queryByText(/Cowork stopped watching/)).toBeNull();

  const stop = { entries: 10_001, largest_folder: 'findings' };
  state.pageStops.set(summary.page_id, stop);
  act(() => Stream.instances[0].event('auth', 8, 'library.watcher_stopped', { project_id: 'auth', ...stop }));
  expect(await screen.findByText(/^The folder findings\/ holds/)).toBeInTheDocument();
  state.pageStops.delete(summary.page_id);
  act(() => { Stream.instances[0].dispatchEvent(new Event('factory-state-changed')); });
  await waitFor(() => expect(screen.queryByText(/Cowork stopped watching/)).toBeNull());
});

it('loads an existing watcher stop when the Library opens, even if the project has no listed pages', async () => {
  const state = fixture([]);
  state.stopped.set('auth', { entries: 11_000, largest_folder: 'sources' });
  render(<FactoryLibrary projects={[project]} serverOnline />);
  expect(await screen.findByText(/^The folder sources\/ holds/)).toBeInTheDocument();
  expect(screen.getByText('No pages yet.')).toBeInTheDocument();
});

it.each([
  ['a folder inside the Library folder', 'reports/2026',
    'The folder reports/2026/ holds over 10,000 items, so Cowork stopped watching it for outside edits.'
      + WATCH_AGAIN],
  ['the Library folder itself', '.',
    "This project's Library folder holds over 10,000 items, so Cowork stopped watching it for outside edits."
      + WATCH_AGAIN],
])('names the stopped folder when it is %s', async (_label, largestFolder, warning) => {
  const state = fixture([]);
  state.stopped.set('auth', { entries: 10_001, largest_folder: largestFolder });
  render(<FactoryLibrary projects={[project]} serverOnline />);
  expect(await screen.findByText(warning)).toBeInTheDocument();
  expect(screen.queryByText(/\.\/ holds/)).toBeNull();
});

async function openWatchedPage(mode: string) {
  if (mode === 'page view') {
    render(<FactoryLibraryTab {...workspacePageProps()} />);
  } else {
    render(<FactoryLibrary projects={[project]} serverOnline />);
    fireEvent.click(await screen.findByRole('button', { name: summary.title }));
  }
  await screen.findByText('Initial body');
  await waitFor(() => expect(Stream.instances).toHaveLength(1));
}

it.each(['Library', 'page view'])('refreshes an outside edit and a link change from the %s without announcing a save by the writer', async mode => {
  const state = fixture([summary]);
  await openWatchedPage(mode);
  state.markdown = 'Saved by the agent.';
  state.pages = [{ ...summary, head_version: 2 }];
  act(() => Stream.instances[0].event('auth', 8, 'report.written', { page_id: 'p1', version: 2 }));
  await screen.findByText('Plan saved version 2');
  state.markdown = 'Saved by an outside editor.';
  state.pages = [{ ...summary, head_version: 3 }];
  const notify = () => act(() => { Stream.instances[0].dispatchEvent(new Event('factory-state-changed')); });
  notify();
  expect(await screen.findByText(state.markdown)).toBeInTheDocument();
  await frames();
  expect(screen.queryByText(/Plan saved version/)).toBeNull();
  state.fileStates.set('p1', 'link');
  state.pages = [{ ...summary, head_version: 3, file_link: true }];
  notify();
  const warning = "This file is a link, so Cowork doesn't read it.";
  await waitFor(() => expect(screen.getByText(warning)).toBeInTheDocument());
  expect(screen.queryByRole('textbox', { name: 'Markdown' })).toBeNull();
  expect(screen.getByText(state.markdown)).toBeInTheDocument();
  state.fileStates.delete('p1');
  state.pages = [{ ...summary, head_version: 3, file_link: false }];
  notify();
  await waitFor(() => expect(screen.queryByText(warning)).toBeNull());
});

it.each(['Library', 'page view'])('rechecks the open file in the %s when a watcher notification keeps the same version', async mode => {
  const state = fixture([summary]);
  await openWatchedPage(mode);
  const notify = () => act(() => { Stream.instances[0].dispatchEvent(new Event('factory-state-changed')); });

  state.pages = [{ ...summary, file_missing: true }];
  state.fileStates.set(summary.page_id, 'missing');
  notify();
  const missing = summary.title + ': its file is missing on disk.';
  expect(await screen.findByText(missing)).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Restore file' })).toBeEnabled();

  state.pages = [summary];
  state.fileStates.delete(summary.page_id);
  notify();
  await waitFor(() => expect(screen.queryByText(missing)).toBeNull());
  expect(screen.queryByRole('button', { name: 'Restore file' })).toBeNull();

  /* A state-only change just before the stream opens has no event to replay. */
  state.fileStates.set(summary.page_id, 'not_text');
  act(() => Stream.instances[0].onopen?.());
  await waitFor(() => expect(screen.getByText('This file isn’t valid UTF-8 text.')).toBeInTheDocument());
  expect(screen.queryByRole('textbox', { name: 'Markdown' })).toBeNull();
  expect(screen.getByText('Initial body')).toBeInTheDocument();
  state.fileStates.delete(summary.page_id);
  notify();
  await waitFor(() => expect(screen.queryByRole('button', { name: 'Restore file' })).toBeNull());
});

it('reflects a write, keeps cached rows while offline, and resumes from the last consumed sequence', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(2026, 11, 4, 22, 41));
  const state = fixture([]);
  const props = { projects: [project], serverOnline: true };
  const view = render(<FactoryLibrary {...props} />);
  expect(await screen.findByText('No pages yet.')).toBeInTheDocument();
  expect(Stream.instances[0].url).toContain('after=5%3A7');
  act(() => { Stream.instances[0].onopen?.(); });
  state.pages.push(summary);
  const start = performance.now();
  act(() => Stream.instances[0].event('auth', 8));
  expect(await screen.findByRole('tab', { name: 'Findings 1' })).toBeInTheDocument();
  expect(performance.now() - start).toBeLessThan(2000);
  vi.setSystemTime(new Date(2026, 11, 4, 23, 5));
  view.rerender(<FactoryLibrary {...props} serverOnline={false} />);
  /* ST-Lists: the bar names when the list last loaded, and the rows under it fade. */
  expect(screen.getByText('Reconnecting… pages as of 10:41 PM')).toBeInTheDocument();
  expect(screen.getByText('The retry race').closest('.opacity-\\[\\.55\\]')).not.toBeNull();
  state.as_of_seq = 10;
  state.pages = [{ ...summary, title: 'Second version', head_version: 2 }];
  view.rerender(<FactoryLibrary {...props} />);
  await screen.findByText('Second version');
  expect(Stream.instances[1].url).toContain('after=5%3A8');
  act(() => Stream.instances[1].onopen?.());
  expect(screen.queryByText(/Reconnecting/)).toBeNull();
  expect(screen.getByText('Second version').closest('.opacity-\\[\\.55\\]')).toBeNull();
});

it('shows Retry after a failed first load and clears cached rows on a project change', async () => {
  const state = fixture([summary]);
  state.errorStatus = 503;
  const view = render(<FactoryLibrary projects={[project]} serverOnline />);
  expect(await screen.findByText('Couldn’t load the Library.')).toBeInTheDocument();
  expect(screen.queryByText(/Reconnecting/)).toBeNull();
  fireEvent.click(await screen.findByRole('button', { name: 'Retry' }));
  state.errorStatus = 0;
  await screen.findByText('The retry race');
  state.pages = [{ ...summary, project_id: 'other', title: 'Other report' }];
  view.rerender(<FactoryLibrary projects={[{ id: 'other', name: 'Other' }]} serverOnline />);
  expect(screen.queryByText('The retry race')).toBeNull();
  expect(await screen.findByText('Other report')).toBeInTheDocument();
});

it.each([401, 403, 404])('waits for an explicit retry after HTTP %i', async status => {
  vi.useFakeTimers();
  const state = fixture([summary]);
  state.errorStatus = status;
  await act(async () => { render(<FactoryLibrary projects={[project]} serverOnline />); });
  const requests = vi.mocked(authFetch).mock.calls.length;
  expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
  await act(async () => { await vi.advanceTimersByTimeAsync(3100); });
  expect(authFetch).toHaveBeenCalledTimes(requests);
  state.errorStatus = 0;
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Retry' })); });
  expect(screen.getByRole('button', { name: summary.title })).toBeInTheDocument();
});

it('automatically recovers from a transient list failure', async () => {
  vi.useFakeTimers();
  const state = fixture([summary]);
  state.errorStatus = 503;
  await act(async () => { render(<FactoryLibrary projects={[project]} serverOnline />); });
  expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
  state.errorStatus = 0;
  await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
  expect(screen.getByRole('button', { name: summary.title })).toBeInTheDocument();
});

it('drops the stored drafts of pages its whole list no longer holds once that list loads, and keeps the rest', async () => {
  localStorage.clear();
  const draftKey = (pageId: string) => `cowork:library-page-draft:${pageId}:1`;
  const store = (pageId: string, listedIn: string) => localStorage.setItem(draftKey(pageId),
    JSON.stringify({ v: 1, text: 'Draft of ' + pageId, separator: '\n', bom: false, savedAt: 1, listedIn }));
  for (const pageId of ['p1', 'plan', 'trashed', 'waiting', 'gone']) store(pageId, 'auth');
  store('elsewhere', 'billing');
  const state = fixture([
    summary, { ...summary, page_id: 'plan', kind: 'plan', title: 'Retry plan' },
    { ...summary, page_id: 'trashed', title: 'Trashed', trashed_at: '2026-12-03T12:00:00Z' },
    { ...summary, page_id: 'waiting', title: 'Waiting', remind_later: { until: '2026-12-09T09:00:00Z' } },
  ]);
  /* The Findings tab shows, so the plan's row is filtered out of view. */
  state.preferences = { ...defaultPreferences, kind_tab: 'findings' };
  state.errorStatus = 503;
  render(<FactoryLibrary projects={[project]} serverOnline />);
  const retry = await screen.findByRole('button', { name: 'Retry' });
  expect(localStorage.getItem(draftKey('gone'))).not.toBeNull();

  state.errorStatus = 0;
  fireEvent.click(retry);
  await screen.findByText(summary.title);
  expect(screen.queryByText('Retry plan')).toBeNull();
  await waitFor(() => expect(localStorage.getItem(draftKey('gone'))).toBeNull());
  for (const pageId of ['p1', 'plan', 'trashed', 'waiting', 'elsewhere']) {
    expect(localStorage.getItem(draftKey(pageId))).not.toBeNull();
  }
  localStorage.clear();
});

it('keeps the list marked stale until the new connection has both rows and a stream', async () => {
  fixture([summary]);
  const view = render(<FactoryLibrary projects={[project]} serverOnline />);
  await screen.findByText(summary.title);
  act(() => { Stream.instances[0].onopen?.(); });
  view.rerender(<FactoryLibrary projects={[project]} serverOnline={false} />);
  let release!: (response: Response) => void;
  const delayed = new Promise<Response>(resolve => { release = resolve; });
  const serve = vi.mocked(authFetch).getMockImplementation()!;
  vi.mocked(authFetch).mockImplementation((url, options) =>
    url.includes('/library/pages?') ? delayed : serve(url, options));
  view.rerender(<FactoryLibrary projects={[project]} serverOnline />);
  await waitFor(() => expect(vi.mocked(authFetch).mock.results.map(result => result.value)).toContain(delayed));
  expect(screen.getByText(summary.title)).toBeInTheDocument();
  expect(screen.getByText(/Reconnecting/)).toBeInTheDocument();
  await act(async () => { release(json({ pages: [{ ...summary, title: 'Fresh list' }] })); });
  expect(screen.getByText('Fresh list')).toBeInTheDocument();
  expect(screen.getByText(/Reconnecting/)).toBeInTheDocument();
  act(() => { Stream.instances[1].onopen?.(); });
  expect(screen.queryByText(/Reconnecting/)).toBeNull();
});

it('reloads a restored report at the same ID and version, and closes one absent from the restored list', async () => {
  const state = fixture([summary]);
  const view = render(<FactoryLibrary projects={[project]} serverOnline />);
  fireEvent.click(await screen.findByRole('button', { name: summary.title }));
  await screen.findByText('Initial body');
  view.rerender(<FactoryLibrary projects={[project]} serverOnline={false} />);
  expect(screen.getByText('Initial body')).toBeInTheDocument();
  state.epoch++;
  state.markdown = 'Body from backup';
  view.rerender(<FactoryLibrary projects={[project]} serverOnline />);
  await screen.findByText('Body from backup');
  expect(markRequests()).toHaveLength(1);
  view.rerender(<FactoryLibrary projects={[project]} serverOnline={false} />);
  state.epoch++;
  state.pages = [];
  view.rerender(<FactoryLibrary projects={[project]} serverOnline />);
  await screen.findByText('No pages yet.');
  expect(screen.queryByText('Body from backup')).toBeNull();
  expect(screen.getByRole('heading', { name: 'Library' })).toHaveFocus();
});

it('draws the recorded attachment on a source page and keeps imported Markdown and quotations inert', async () => {
  const state = fixture([
    { ...summary, kind: 'source', page_id: 'src', title: 'CI flake report' },
    { ...summary, page_id: 'p1', title: 'The retry race' },
  ]);
  state.attachments.set('src', { name: 'ci-flake-report.pdf' });
  state.pages.push({ ...summary, kind: 'source', page_id: 'text', title: 'Imported text' });
  state.bodies.set('text', '[first](project-file:ci-flake-report.pdf)\n\n> [second](project-file:ci-flake-report.pdf)');
  state.markdown = '# CI flake report\n\n[ci-flake-report.pdf](project-file:ci-flake-report.pdf)\n';
  const view = render(<FactoryLibrary projects={[project]} serverOnline />);
  fireEvent.click(await screen.findByRole('button', { name: 'CI flake report' }));
  await waitFor(() => expect(view.container.querySelector('[data-project-file="ci-flake-report.pdf"]')).not.toBeNull());
  fireEvent.click(screen.getByRole('button', { name: 'Library' }));
  fireEvent.click(await screen.findByRole('button', { name: 'The retry race' }));
  const link = await screen.findByText('ci-flake-report.pdf');
  expect(link.closest('a, button')).toBeNull();
  expect(view.container.querySelector('[data-project-file]')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Library' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Imported text' }));
  expect((await screen.findByText('first')).closest('button, a')).toBeNull();
  expect(screen.getByText('second').closest('button, a')).toBeNull();
  expect(view.container.querySelector('[data-project-file]')).toBeNull();
});

it('loads the work-item description with its exact text and reports a missing note', async () => {
  const state = fixture([{ ...summary, kind: 'user_story' }]);
  state.markdown = "  'draft'\nhttps://example.com/  ";
  const view = render(<WorkItemDescription notesPageId="p1" />);
  await waitFor(() => expect(view.container.querySelector('.cm-content')).not.toBeNull(), { timeout: 3000 });
  expect(EditorView.findFromDOM(view.container.querySelector('.cm-editor') as HTMLElement)?.state.sliceDoc()).toBe(state.markdown);
  view.rerender(<WorkItemDescription notesPageId="gone" />);
  expect(await screen.findByRole('button', { name: 'Retry' })).toBeInTheDocument();
  expect(view.container.querySelector('.cm-editor')).toBeNull();
  expect(markRequests()).toHaveLength(0);
});

it('refreshes the open page after a second write and ignores events for other projects', async () => {
  const state = fixture([summary]);
  render(<FactoryLibrary projects={[project]} serverOnline />);
  fireEvent.click(await screen.findByRole('button', { name: 'The retry race' }));
  await screen.findByText('Initial body');
  const callsBefore = vi.mocked(authFetch).mock.calls.length;
  act(() => Stream.instances[0].event('other', 8));
  expect(authFetch).toHaveBeenCalledTimes(callsBefore);
  state.pages = [{ ...summary, head_version: 2 }];
  state.markdown = 'A new finding';
  act(() => Stream.instances[0].event('auth', 9));
  expect(await screen.findByText('A new finding')).toBeInTheDocument();
  expect(screen.queryByText('Initial body')).toBeNull();
  state.pages = [{ ...state.pages[0], work_item_title: 'Investigate login retries' }];
  act(() => Stream.instances[0].event('auth', 10, 'work_item.changed'));
  await waitFor(() => expect(writtenBy()).toBe('Written by Plan on Investigate login retries'));
  expect(screen.getByText('A new finding')).toBeInTheDocument();
});

it('names the writer and version of a new version once the open page shows it', async () => {
  const state = fixture([summary]);
  render(<FactoryLibrary projects={[project]} serverOnline />);
  fireEvent.click(await screen.findByRole('button', { name: 'The retry race' }));
  await screen.findByText('Initial body');
  state.pages = [{ ...summary, writer_name: 'start-12', head_version: 2 }];
  state.markdown = 'Two lines added.';
  const start = performance.now();
  act(() => Stream.instances[0].event('auth', 8, 'report.written',
    { page_id: 'p1', report_kind: 'findings', version: 2, concurrent_with: null }));
  expect(await screen.findByText('Two lines added.')).toBeInTheDocument();
  expect(performance.now() - start).toBeLessThan(2000);
  // The line names the writer's agent, not its launch name.
  await waitFor(() => expect(pageStatus()).toHaveTextContent('Plan saved version 2'));
});

it('names the agent that saved a new version when it is not the page\'s writer', async () => {
  const state = fixture([summary]);
  render(<FactoryLibrary projects={[project]} serverOnline />);
  fireEvent.click(await screen.findByRole('button', { name: 'The retry race' }));
  await screen.findByText('Initial body');
  state.pages = [{ ...summary, writer_name: 'start-12', head_version: 2 }];
  state.markdown = 'A Cause section.';
  act(() => Stream.instances[0].event('auth', 8, 'report.written',
    { page_id: 'p1', report_kind: 'findings', version: 2, concurrent_with: null, actor_name: 'start-14' }));
  expect(await screen.findByText('A Cause section.')).toBeInTheDocument();
  // An agent started to update the page saves it under its own name.
  await waitFor(() => expect(pageStatus()).toHaveTextContent('start-14 saved version 2'));
});

it('waits to name a new version until the page shows its text', async () => {
  const state = fixture([summary]);
  render(<FactoryLibrary projects={[project]} serverOnline />);
  fireEvent.click(await screen.findByRole('button', { name: 'The retry race' }));
  await screen.findByText('Initial body');
  let release = () => {};
  state.pageReadsWait = new Promise(resolve => { release = resolve; });
  state.pages = [{ ...summary, head_version: 2 }];
  state.markdown = 'Version two.';
  act(() => Stream.instances[0].event('auth', 8, 'report.written',
    { page_id: 'p1', report_kind: 'findings', version: 2, concurrent_with: null }));
  await waitFor(() => expect(authFetch).toHaveBeenLastCalledWith(expect.stringContaining('/pages/p1'), expect.anything()));
  expect(screen.getByText('Initial body')).toBeInTheDocument();
  /* The status region is there, empty, before the line, so a screen reader
     announces the line's text when it arrives. */
  const status = pageStatus();
  expect(status).toBeEmptyDOMElement();
  await act(async () => { release(); });
  expect(await screen.findByText('Version two.')).toBeInTheDocument();
  expect(pageStatus()).toBe(status);
  await waitFor(() => expect(status).toHaveTextContent('Plan saved version 2'));
});

it.each([
  ['a session', { concurrent_actor: 'session' }],
  ['an actor an older sidecar leaves out', {}],
  ['an actor this window does not know', { concurrent_actor: 'robot' }],
])('names both versions of a save that raced %s', async (_, actor) => {
  const state = fixture([{ ...summary, head_version: 2 }]);
  render(<FactoryLibrary projects={[project]} serverOnline />);
  fireEvent.click(await screen.findByRole('button', { name: 'The retry race' }));
  await screen.findByText('Initial body');
  state.pages = [{ ...summary, head_version: 4 }];
  state.markdown = 'Line A. Line B.';
  act(() => Stream.instances[0].event('auth', 8, 'report.written',
    { page_id: 'p1', report_kind: 'findings', version: 4, concurrent_with: 3, ...actor }));
  expect(await screen.findByText('Line A. Line B.')).toBeInTheDocument();
  await waitFor(() => expect(pageStatus()).toHaveTextContent('2 versions were saved at once, 3 and 4. Both are kept.'));
});

it('names an edit made outside Cowork that a save kept before its own version', async () => {
  const state = fixture([{ ...summary, head_version: 4 }]);
  render(<FactoryLibrary projects={[project]} serverOnline />);
  fireEvent.click(await screen.findByRole('button', { name: 'The retry race' }));
  await screen.findByText('Initial body');
  state.pages = [{ ...summary, head_version: 6 }];
  state.markdown = 'Saved after the outside edit.';
  act(() => Stream.instances[0].event('auth', 8, 'report.written',
    { page_id: 'p1', report_kind: 'findings', version: 6, concurrent_with: 5, concurrent_actor: 'external' }));
  expect(await screen.findByText('Saved after the outside edit.')).toBeInTheDocument();
  await waitFor(() => expect(pageStatus())
    .toHaveTextContent('Plan saved version 6 after an edit outside Cowork, version 5. Both are kept.'));
});

it('shows no line for a version saved before the page opened, or for an event that names no version', async () => {
  const state = fixture([summary]);
  render(<FactoryLibrary projects={[project]} serverOnline />);
  await screen.findByRole('button', { name: 'The retry race' });
  state.pages = [{ ...summary, head_version: 2 }];
  const reads = listReads();
  act(() => Stream.instances[0].event('auth', 8, 'report.written',
    { page_id: 'p1', report_kind: 'findings', version: 2, concurrent_with: null }));
  await waitFor(() => expect(listReads()).toBeGreaterThan(reads));
  fireEvent.click(await screen.findByRole('button', { name: 'The retry race' }));
  await screen.findByText('Initial body');
  state.pages = [{ ...summary, head_version: 3 }];
  state.markdown = 'Saved by an older sidecar.';
  act(() => Stream.instances[0].event('auth', 9, 'report.written', { page_id: 'p1', report_kind: 'findings' }));
  expect(await screen.findByText('Saved by an older sidecar.')).toBeInTheDocument();
  await frames();
  expect(pageStatus()).toBeEmptyDOMElement();
});

it('stays on a linked page when the open page gets a new version, and shows it with its line on the way back', async () => {
  const other = { ...summary, page_id: 'p2', title: 'The other report', writer_flow_agent: 'review' as const };
  const state = fixture([summary, other]);
  state.markdown = 'See [the other report](library:p2).';
  state.bodies.set('p2', 'Body of the other report. Back to [the retry race](library:p1).');
  render(<FactoryLibrary projects={[project]} serverOnline />);
  fireEvent.click(await screen.findByRole('button', { name: 'The retry race' }));
  fireEvent.click(await screen.findByRole('link', { name: 'the other report' }));
  expect(await screen.findByRole('heading', { name: 'The other report' })).toBeInTheDocument();
  expect(writtenBy()).toBe('Written by Review on Fix login');
  const beforeSave = listReads();
  state.pages = [{ ...summary, head_version: 2 }, other];
  state.markdown = 'The retry race, version 2.';
  act(() => Stream.instances[0].event('auth', 8, 'report.written',
    { page_id: 'p1', report_kind: 'findings', version: 2, concurrent_with: null }));
  await waitFor(() => expect(listReads()).toBeGreaterThan(beforeSave));
  await settle();
  expect(screen.getByRole('heading', { name: 'The other report' })).toBeInTheDocument();
  expect(screen.getByText(/^Body of the other report\./)).toBeInTheDocument();
  expect(screen.queryByText('The retry race, version 2.')).toBeNull();
  await frames();
  expect(pageStatus()).toBeEmptyDOMElement();

  fireEvent.click(screen.getByRole('link', { name: 'the retry race' }));
  expect(await screen.findByText('The retry race, version 2.')).toBeInTheDocument();
  expect(screen.getByRole('heading', { name: 'The retry race' })).toBeInTheDocument();
  await waitFor(() => expect(pageStatus()).toHaveTextContent('Plan saved version 2'));
});

it('keeps the header on the page the reader shows when the open page saves the same body again', async () => {
  const other = { ...summary, page_id: 'p2', title: 'The other report', writer_flow_agent: 'review' as const };
  const state = fixture([summary, other]);
  state.markdown = 'See [the other report](library:p2).';
  state.bodies.set('p2', 'Body of the other report.');
  const view = render(<FactoryLibrary projects={[project]} serverOnline />);
  fireEvent.click(await screen.findByRole('button', { name: 'The retry race' }));
  fireEvent.click(await screen.findByRole('link', { name: 'the other report' }));
  await screen.findByRole('heading', { name: 'The other report' });
  const beforeSave = listReads();
  state.pages = [{ ...summary, head_version: 2 }, other];
  act(() => Stream.instances[0].event('auth', 8, 'report.written',
    { page_id: 'p1', report_kind: 'findings', version: 2, concurrent_with: null }));
  await waitFor(() => expect(listReads()).toBeGreaterThan(beforeSave));
  await settle();
  await frames();
  const header = screen.getByRole('heading', { level: 1 }).textContent;
  const reader = view.container.querySelector('.cm-content .cm-line')?.textContent;
  const status = pageStatus().textContent;
  expect(`HEADER=${header} | READER=${reader} | STATUS=${status}`)
    .toBe('HEADER=The other report | READER=Body of the other report. | STATUS=');
});

it('says a linked page is missing when its read answers 404, and that it could not open it on a 500', async () => {
  const state = fixture([summary]);
  state.markdown = 'See [the missing report](library:p404) and [the failing report](library:p500).';
  state.pageErrors.p500 = 500;
  render(<FactoryLibrary projects={[project]} serverOnline />);
  fireEvent.click(await screen.findByRole('button', { name: 'The retry race' }));
  fireEvent.click(await screen.findByRole('link', { name: 'the missing report' }));
  await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Page not found'));
  fireEvent.click(screen.getByRole('link', { name: 'the failing report' }));
  await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent("Couldn't open this page"));
  expect(screen.getByRole('alert')).not.toHaveTextContent('Page not found');
});

it('discards an outstanding read when a different store opens the same project id', async () => {
  let resolveOld!: (response: Response) => void;
  let newStore = false;
  vi.mocked(authFetch).mockImplementation(async url => {
    if (url.includes('/library/preferences?')) return json(defaultPreferences);
    if (url.split('?')[0].endsWith('/factory/state')) return json({ epoch: 1, as_of_seq: 0 });
    if (newStore) return json({ pages: [{ ...summary, title: 'Other store report' }] });
    return new Promise<Response>(resolve => { resolveOld = resolve; });
  });
  const view = render(<FactoryLibrary key="first-store" projects={[project]} serverOnline />);
  await waitFor(() => expect(resolveOld).toBeTypeOf('function'));
  newStore = true;
  view.rerender(<FactoryLibrary key="second-store" projects={[project]} serverOnline />);
  await screen.findByText('Other store report');
  await act(async () => resolveOld(json({ pages: [summary] })));
  expect(screen.queryByText('The retry race')).toBeNull();
  expect(screen.getByText('Other store report')).toBeInTheDocument();
});

it('distinguishes missing project data from an empty Library and retries a failed project read', async () => {
  let reject!: (e: Error) => void;
  const loadProjects = vi.fn<() => Promise<typeof project[]>>()
    .mockImplementationOnce(() => new Promise((_resolve, fail) => { reject = fail; }))
    .mockResolvedValue([project]);
  fixture([summary]);
  render(<FactoryLibraryWindow serverOnline loadProjects={loadProjects} />);
  expect(screen.getByText('Loading…')).toBeInTheDocument();
  expect(screen.queryByText('No pages yet.')).toBeNull();
  await act(async () => reject(new Error('offline')));
  expect(screen.queryByText('No pages yet.')).toBeNull();
  fireEvent.click(await screen.findByRole('button', { name: 'Retry' }));
  expect(await screen.findByText('The retry race')).toBeInTheDocument();
});

it('keeps an explicitly selected project, its tab and its cached rows across a failed project refresh', async () => {
  const user = userEvent.setup();
  const other = { id: 'second', name: 'Second' };
  const loadProjects = vi.fn<() => Promise<typeof project[]>>().mockResolvedValue([project, other]);
  fixture([summary, { ...summary, project_id: 'second', title: 'Second project report' }]);
  const view = render(<FactoryLibraryWindow loadProjects={loadProjects} initialProjectId={project.id} serverOnline />);
  await screen.findByText('The retry race');
  await user.click(screen.getByRole('combobox', { name: 'Project' }));
  await user.click(screen.getByRole('option', { name: 'Second' }));
  await screen.findByText('Second project report');
  await user.click(screen.getByRole('tab', { name: 'Findings 1' }));
  view.rerender(<FactoryLibraryWindow loadProjects={loadProjects} initialProjectId={project.id} serverOnline={false} />);
  expect(screen.getByText(/Reconnecting/)).toBeInTheDocument();
  expect(screen.getByText('Second project report')).toBeInTheDocument();
  loadProjects.mockRejectedValueOnce(new Error('unavailable'));
  view.rerender(<FactoryLibraryWindow loadProjects={loadProjects} initialProjectId={project.id} serverOnline />);
  await screen.findByRole('button', { name: 'Retry' });
  expect(screen.getByRole('tab', { name: 'Findings 1' })).toHaveAttribute('aria-selected', 'true');
  expect(screen.queryByText('The retry race')).toBeNull();
  await user.click(screen.getByRole('button', { name: 'Retry' }));
  await waitFor(() => expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull());
  expect(screen.getByText('Second project report')).toBeInTheDocument();
});

const listReads = () => vi.mocked(authFetch).mock.calls.filter(([url]) => url.includes('/library/pages?')).length;
const markRequests = () => vi.mocked(authFetch).mock.calls.filter(([url]) => /\/pages\/[^/]+\/(read|unread)$/.test(url));
const openList = () => fireEvent.click(screen.getByRole('button', { name: 'Library' }));
type User = ReturnType<typeof userEvent.setup>;
/* Picks a work item in the filter: the funnel, "Work item", then its checkbox. */
async function filterWorkItem(user: User, name: string) {
  await user.click(screen.getByRole('button', { name: 'Filter' }));
  await user.click(within(await screen.findByRole('dialog', { name: 'Filter' })).getByRole('button', { name: 'Work item' }));
  await user.click(await screen.findByRole('checkbox', { name }));
  await user.keyboard('{Escape}');
}
/* The filter bar's chip for the work item filter, which names the pick, or null with none set. */
const workItemChip = () => screen.queryByRole('button', { name: /^Work item is / });
/* The display button, which names the read state it shows. */
const displayButton = () => screen.getByRole('button', { name: /^Display options/ });
/* Picks one of the display menu's read states. */
async function display(user: User, choice: 'Unread first' | 'Show: unread only' | 'Remind me later') {
  await user.click(displayButton());
  await user.click(await screen.findByRole('menuitemradio', { name: choice }));
}

it('shows an answer\'s question as its gray second line, dates the row by the latest edit, and files it under its work item', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(2026, 11, 4, 22, 41));
  const monday = new Date(2026, 10, 30, 12).toISOString();
  const tuesday = new Date(2026, 11, 1, 12).toISOString();
  fixture([
    { ...summary, kind: 'answer', writer_name: 'start-12', asked: 'What breaks on retry?', answered_at: monday, updated_at: tuesday },
    { ...summary, page_id: 'loose', kind: 'answer', title: 'How sessions are stored', asked: 'How do we store sessions?',
      work_item_id: null, work_item_title: null },
  ]);
  render(<FactoryLibrary projects={[project]} serverOnline />);
  const question = await screen.findByText('You asked: What breaks on retry?');
  expect(question).toHaveClass('factory-library-row__second');
  const row = rowOf(summary.title);
  expect(row).toHaveClass('factory-library-row--two');
  expect(row.querySelector('time')).toHaveAttribute('datetime', tuesday);
  expect(row.querySelector('time')).toHaveTextContent(/^Tue, Dec 1$/);
  expect(row.querySelector('time')).toHaveAttribute('title', expect.stringMatching(/^Tuesday, December 1, 2026(?:,| at) 12:00\sPM$/));
  /* As R8-List-Linear-v3 draws an answer: the question alone, with no writer or answer day. */
  expect(screen.queryByText(/answered on/)).toBeNull();
  /* The answer with a work item sits under that work item's bar; the one with none under the project's. */
  const [item, projectBar] = screen.getAllByRole('region').filter(region => region.tagName === 'SECTION');
  expect(item).toHaveAccessibleName('Fix login');
  expect(within(item).getByRole('button', { name: summary.title })).toBeInTheDocument();
  expect(projectBar).toHaveAccessibleName('Auth');
  expect(within(projectBar).getByText('You asked: How do we store sessions?')).toBeInTheDocument();
});

it('opens the viewed version once, keeps the reader open in unread only, and marks unread from either surface', async () => {
  const state = fixture([{ ...summary, writer_name: 'start-12', asked: 'Why does the login test flake?' }]);
  state.preferences.unread_only = true;
  render(<FactoryLibrary projects={[project]} serverOnline />);
  const open = await screen.findByRole('button', { name: summary.title });
  expect(screen.getByRole('img', { name: 'Unread' })).toBeInTheDocument();
  expect(screen.getByText('You asked: Why does the login test flake?')).toBeInTheDocument();
  expect(markRequests()).toHaveLength(0);
  const start = performance.now();
  fireEvent.click(open);
  await screen.findByText('You asked: Why does the login test flake?');
  const markUnread = await pageUnreadAction();
  expect(performance.now() - start).toBeLessThan(2000);
  expect(markRequests().map(([url, opts]) => [url.split('/').at(-1), opts?.body])).toEqual([['read', '{"version":1}']]);
  fireEvent.click(markUnread);
  await waitFor(() => expect(state.pages[0].read_at).toBeNull());
  openList();
  fireEvent.click(await screen.findByRole('button', { name: summary.title }));
  await waitFor(() => expect(state.pages[0].read_at).not.toBeNull());
  openList();
  expect(await screen.findByText('No pages are unread.')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Show all pages' }));
  await markUnreadFromMenu(summary.title);
  expect(await screen.findByRole('img', { name: 'Unread' })).toBeInTheDocument();
  expect(screen.queryByText('Initial body')).toBeNull();
});

it('leaves a new agent version unread when the open reader refreshes, then retries a refused mark explicitly', async () => {
  const state = fixture([summary]);
  state.markStatus = 403;
  render(<FactoryLibrary projects={[project]} serverOnline />);
  fireEvent.click(await screen.findByRole('button', { name: summary.title }));
  expect(await screen.findByText('Couldn’t update the read state of “The retry race”.')).toBeInTheDocument();
  expect(state.pages[0].read_at).toBeNull();
  state.markStatus = 204;
  fireEvent.click(screen.getByRole('button', { name: 'Retry · ' + summary.title }));
  await waitFor(() => expect(state.pages[0].read_at).not.toBeNull());
  state.pages = [{ ...summary, head_version: 2, read_at: null }];
  state.markdown = 'Fresh from the writer';
  const start = performance.now();
  act(() => Stream.instances[0].event('auth', 8));
  await screen.findByText('Fresh from the writer');
  openList();
  expect(await screen.findByRole('img', { name: 'Unread' })).toBeInTheDocument();
  expect(performance.now() - start).toBeLessThan(2000);
  expect(markRequests()).toHaveLength(2);
  expect(state.pages[0].read_at).toBeNull();
});

it('intersects the work item, kind and unread pick, and restores only the saved picks', async () => {
  const user = userEvent.setup();
  const state = fixture([
    { ...summary, page_id: 'old', kind: 'plan', title: 'Already read', read_at: summary.updated_at },
    { ...summary, page_id: 'new', kind: 'plan', title: 'Next steps' },
    { ...summary, page_id: 'other', kind: 'plan', title: 'Other ticket', work_item_id: SYNC, work_item_title: 'Sync' },
    { ...summary, kind: 'findings' },
  ]);
  const props = { projects: [project], serverOnline: true };
  const view = render(<FactoryLibrary {...props} />);
  await screen.findByRole('button', { name: 'Next steps' });
  expect(workItemChip()).toBeNull();
  expect(displayButton()).toHaveAccessibleName('Display options: Unread first');
  const all = within(screen.getByRole('tabpanel')).getAllByRole('button');
  expect(all.indexOf(screen.getByRole('button', { name: 'Next steps' }))).toBeLessThan(all.indexOf(screen.getByRole('button', { name: 'Already read' })));
  await user.click(screen.getByRole('tab', { name: 'Plans 3' }));
  await filterWorkItem(user, 'Fix login');
  await display(user, 'Show: unread only');
  expect(await screen.findByRole('button', { name: 'Next steps' })).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Other ticket' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Already read' })).toBeNull();
  /* The filter hides the read plan, so the bar counts what it shows out of its pages in the pill. */
  expect(screen.getByRole('button', { name: 'Fix login 1 of 2 shown' })).toBeInTheDocument();
  expect(markRequests()).toHaveLength(0);
  await waitFor(() => expect(state.preferences).toEqual({ unread_only: true, kind_tab: 'plans', work_item_id: FIX_LOGIN }));
  view.unmount();
  render(<FactoryLibrary {...props} />);
  await screen.findByRole('button', { name: 'Next steps' });
  /* The pill counts the unread plans the work item filter lets in: Sync's plan stays out. */
  expect(screen.getByRole('tab', { name: 'Plans 1' })).toHaveAttribute('aria-selected', 'true');
  expect(displayButton()).toHaveAccessibleName('Display options: Show: unread only');
  expect(workItemChip()).toHaveAccessibleName('Work item is Fix login');
  expect(screen.queryByText(/You asked:/)).toBeNull();
});

it('clears a saved work-item filter from the filter bar\'s Clear', async () => {
  const state = fixture([summary, { ...summary, page_id: 'other', title: 'Other ticket', work_item_id: SYNC, work_item_title: 'Sync' }]);
  state.preferences.work_item_id = FIX_LOGIN;
  const user = userEvent.setup();
  render(<FactoryLibrary projects={[project]} serverOnline />);
  await screen.findByRole('button', { name: summary.title });
  expect(screen.queryByRole('button', { name: 'Other ticket' })).toBeNull();
  const bar = screen.getByRole('group', { name: 'Filters' });
  expect(workItemChip()).toHaveAccessibleName('Work item is Fix login');
  await user.click(within(bar).getByRole('button', { name: 'Clear' }));
  await waitFor(() => expect(state.preferences.work_item_id).toBeNull());
  expect(screen.queryByRole('group', { name: 'Filters' })).toBeNull();
  expect(screen.getByRole('button', { name: 'Filter' })).toHaveFocus();
  expect(screen.getByRole('button', { name: 'Other ticket' })).toBeInTheDocument();
});

it("names a work item by its short ID where its pages carry no title: on its bar, in the filter and in Archived", async () => {
  const user = userEvent.setup();
  const untitled = { work_item_id: SYNC, work_item_title: null };
  fixture([{ ...summary, ...untitled }, { ...trashed('old', 'Old plan', 'plan'), ...untitled }]);
  render(<FactoryLibrary projects={[project]} serverOnline />);
  expect(await screen.findByText('8b2d4e6f')).toBeInTheDocument();
  await filterWorkItem(user, '8b2d4e6f');
  expect(workItemChip()).toHaveAccessibleName('Work item is 8b2d4e6f');
  await user.click(screen.getByRole('tab', { name: 'Archived 1' }));
  expect(within(screen.getByRole('tabpanel')).getByText('8b2d4e6f')).toBeInTheDocument();
  expect(screen.queryByText(new RegExp(SYNC))).toBeNull();
});

it('adds the short ID to each work item whose title another shares in the filter and on its bar, and keeps a title no other has alone', async () => {
  const user = userEvent.setup();
  const state = fixture([
    summary,
    { ...summary, page_id: 'retried', title: 'Retried findings', work_item_id: SYNC },
    { ...summary, page_id: 'other', title: 'Other ticket', work_item_id: OTHER, work_item_title: 'Other' },
  ]);
  render(<FactoryLibrary projects={[project]} serverOnline />);
  await screen.findByRole('button', { name: summary.title });
  expect(screen.getByRole('button', { name: 'Fix login · 8b2d4e6f 1' })).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Filter' }));
  await user.click(within(await screen.findByRole('dialog', { name: 'Filter' })).getByRole('button', { name: 'Work item' }));
  const options = await screen.findByRole('group', { name: 'Work item' });
  const items = within(options).getAllByRole('checkbox').map(option => option.textContent!.replace(/\d+$/, ''));
  expect(items.sort()).toEqual(['Fix login · 3f9a1c2e', 'Fix login · 8b2d4e6f', 'Other']);
  await user.click(screen.getByRole('checkbox', { name: 'Fix login · 8b2d4e6f' }));
  await user.keyboard('{Escape}');
  await waitFor(() => expect(state.preferences.work_item_id).toBe(SYNC));
  expect(workItemChip()).toHaveAccessibleName('Work item is Fix login · 8b2d4e6f');
  expect(screen.getByRole('button', { name: 'Retried findings' })).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: summary.title })).toBeNull();
});

it('names a saved work item filter that no page carries by its short ID, on its chip and when nothing matches', async () => {
  const state = fixture([summary]);
  state.preferences.work_item_id = SYNC;
  render(<FactoryLibrary projects={[project]} serverOnline />);
  expect(await screen.findByText('No pages in All match 8b2d4e6f.')).toBeInTheDocument();
  expect(workItemChip()).toHaveAccessibleName('Work item is 8b2d4e6f');
  expect(screen.queryByText(new RegExp(SYNC))).toBeNull();
});

it('names a saved work item filter by its short ID when only an untitled archived page carries it', async () => {
  const state = fixture([summary, { ...trashed('old', 'Old plan', 'plan'), work_item_id: SYNC, work_item_title: null }]);
  state.preferences.work_item_id = SYNC;
  render(<FactoryLibrary projects={[project]} serverOnline />);
  /* The line names an item that no page carries by the same short ID, so the
     checks first see Archived count the one page that carries it. */
  await screen.findByRole('tab', { name: 'Archived 1' });
  expect(await screen.findByText('No pages in All match 8b2d4e6f.')).toBeInTheDocument();
  expect(workItemChip()).toHaveAccessibleName('Work item is 8b2d4e6f');
  expect(screen.queryByText(new RegExp(SYNC))).toBeNull();
});

it('shows a save failure, restores the saved tab, and retries the original pick', async () => {
  const state = fixture([summary]);
  const serve = vi.mocked(authFetch).getMockImplementation()!;
  let refuse = true;
  vi.mocked(authFetch).mockImplementation((url, options) => options?.method === 'PATCH' && refuse
    ? Promise.resolve(json({}, 503)) : serve(url, options));
  render(<FactoryLibrary projects={[project]} serverOnline />);
  await screen.findByRole('button', { name: summary.title });
  fireEvent.click(screen.getByRole('tab', { name: 'Findings 1' }));
  expect(await screen.findByText('Couldn’t load or save the Library filters.')).toBeInTheDocument();
  expect(screen.getByRole('tab', { name: 'All 1' })).toHaveAttribute('aria-selected', 'true');
  refuse = false;
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
  await waitFor(() => expect(state.preferences.kind_tab).toBe('findings'));
  expect(screen.getByRole('tab', { name: 'Findings 1' })).toHaveAttribute('aria-selected', 'true');
  expect(screen.queryByText('Couldn’t load or save the Library filters.')).toBeNull();
});

it('marks the first displayed version after a failed open, even if another version arrives while the mark is in flight', async () => {
  const state = fixture([summary]);
  const serve = vi.mocked(authFetch).getMockImplementation()!;
  let detailAvailable = false;
  let releaseMark!: () => void;
  const delay = new Promise<void>(resolve => { releaseMark = resolve; });
  vi.mocked(authFetch).mockImplementation(async (url, options) => {
    if (url.endsWith('/pages/p1') && !detailAvailable) return json({}, 503);
    if (url.endsWith('/p1/read')) await delay;
    return serve(url, options);
  });
  render(<FactoryLibrary projects={[project]} serverOnline />);
  fireEvent.click(await screen.findByRole('button', { name: summary.title }));
  await screen.findByRole('button', { name: 'Retry' });
  expect(markRequests()).toHaveLength(0);
  detailAvailable = true;
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
  await screen.findByText('Initial body');
  await waitFor(() => expect(markRequests()).toHaveLength(1));
  state.pages = [{ ...summary, head_version: 2 }];
  state.markdown = 'Newer than the user’s open';
  act(() => Stream.instances[0].event('auth', 8));
  await screen.findByText('Newer than the user’s open');
  await act(async () => releaseMark());
  openList();
  expect(await screen.findByRole('img', { name: 'Unread' })).toBeInTheDocument();
  expect(markRequests().map(([, options]) => options?.body)).toEqual(['{"version":1}']);
});

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}

function LibraryRoute({ active = true, store = 'first' }: { active?: boolean; store?: string }) {
  const requests = useLibraryRequests(store);
  return active ? <FactoryLibrary key={store} projects={[project]} serverOnline requests={requests} /> : null;
}

it('honors Mark unread when the user chooses it before the report body arrives', async () => {
  const state = fixture([{ ...summary, read_at: summary.updated_at }]);
  const serve = vi.mocked(authFetch).getMockImplementation()!;
  const hold = deferred();
  vi.mocked(authFetch).mockImplementation(async (url, options) => {
    if (url.endsWith('/pages/p1')) await hold.promise;
    return serve(url, options);
  });
  render(<FactoryLibrary projects={[project]} serverOnline />);
  fireEvent.click(await screen.findByRole('button', { name: summary.title }));
  fireEvent.click(await pageUnreadAction());
  await waitFor(() => expect(state.pages[0].read_at).toBeNull());
  await act(async () => hold.resolve());
  await screen.findByText('Initial body');
  expect(markRequests().map(([url]) => url.split('/').at(-1))).toEqual(['unread']);
  expect(state.pages[0].read_at).toBeNull();
});

it.each([true, false])('finishes queued picks after leaving only for the original store (same store: %s)', async sameStore => {
  const state = fixture([summary]);
  const serve = vi.mocked(authFetch).getMockImplementation()!;
  const hold = deferred();
  const patches: string[] = [];
  vi.mocked(authFetch).mockImplementation(async (url, options) => {
    if (options?.method === 'PATCH') {
      patches.push(JSON.parse(String(options.body)).kind_tab);
      if (patches.length === 1) await hold.promise;
      options.signal?.throwIfAborted();
    }
    return serve(url, options);
  });
  const view = render(<LibraryRoute />);
  await screen.findByRole('button', { name: summary.title });
  fireEvent.click(screen.getByRole('tab', { name: 'Plans 0' }));
  await waitFor(() => expect(patches).toEqual(['plans']));
  fireEvent.click(screen.getByRole('tab', { name: 'Findings 1' }));
  view.rerender(<LibraryRoute active={false} store={sameStore ? 'first' : 'second'} />);
  await act(async () => hold.resolve());
  expect(patches).toEqual(sameStore ? ['plans', 'findings'] : ['plans']);
  expect(state.preferences.kind_tab).toBe(sameStore ? 'findings' : 'all');
});

it('finishes a displayed-version mark queued behind Mark unread after navigating away', async () => {
  const state = fixture([{ ...summary, read_at: summary.updated_at }]);
  const serve = vi.mocked(authFetch).getMockImplementation()!;
  const hold = deferred();
  vi.mocked(authFetch).mockImplementation(async (url, options) => {
    if (url.endsWith('/unread')) await hold.promise;
    return serve(url, options);
  });
  const view = render(<LibraryRoute />);
  await markUnreadFromMenu(summary.title);
  await waitFor(() => expect(markRequests()).toHaveLength(1));
  fireEvent.click(screen.getByRole('button', { name: summary.title }));
  await screen.findByText('Initial body');
  view.rerender(<LibraryRoute active={false} />);
  await act(async () => hold.resolve());
  expect(markRequests().map(([url]) => url.split('/').at(-1))).toEqual(['unread', 'read']);
  expect(state.pages[0].read_at).toBeTruthy();
});

it('shows cached read pages offline from Show all pages without saving new preferences', async () => {
  const state = fixture([{ ...summary, read_at: summary.updated_at }]);
  state.preferences.unread_only = true;
  const view = render(<FactoryLibrary projects={[project]} serverOnline />);
  await screen.findByText('No pages are unread.');
  view.rerender(<FactoryLibrary projects={[project]} serverOnline={false} />);
  fireEvent.click(screen.getByRole('button', { name: 'Show all pages' }));
  expect(screen.getByRole('button', { name: summary.title })).toBeInTheDocument();
  expect(state.preferences.unread_only).toBe(true);
  view.rerender(<FactoryLibrary projects={[project]} serverOnline />);
  expect(await screen.findByText('No pages are unread.')).toBeInTheDocument();
});

it('keeps each page’s failed mark until its own retry succeeds', async () => {
  const readPage = { ...summary, read_at: summary.updated_at };
  const state = fixture([readPage, { ...readPage, page_id: 'p2', title: 'Second page' }]);
  state.markStatus = 503;
  render(<FactoryLibrary projects={[project]} serverOnline />);
  await markUnreadFromMenu(summary.title);
  await markUnreadFromMenu('Second page');
  const first = await screen.findByRole('button', { name: 'Retry · ' + summary.title });
  const second = await screen.findByRole('button', { name: 'Retry · Second page' });
  state.markStatus = 204;
  fireEvent.click(second);
  await waitFor(() => expect(second).not.toBeInTheDocument());
  expect(first).toBeInTheDocument();
  fireEvent.click(first);
  await waitFor(() => expect(first).not.toBeInTheDocument());
  expect(state.pages.every(page => page.read_at === null)).toBe(true);
});

it.each([false, true])('opens Factory\'s search with slash (Shift: %s), draws no search box, and leaves Cmd+K alone', async shiftKey => {
  fixture([summary]);
  const onOpenSearch = vi.fn();
  render(<FactoryLibrary projects={[project]} serverOnline onOpenSearch={onOpenSearch} />);
  const row = await screen.findByRole('button', { name: summary.title });
  expect(screen.queryByRole('textbox')).toBeNull();
  expect(screen.queryByRole('searchbox')).toBeNull();
  expect(fireEvent.keyDown(row, { key: '/', shiftKey })).toBe(false);
  expect(onOpenSearch).toHaveBeenCalledOnce();
  expect(fireEvent.keyDown(row, { key: 'k', metaKey: true })).toBe(true);
  expect(onOpenSearch).toHaveBeenCalledOnce();
});

it('leaves slash alone when the workspace has no search', async () => {
  fixture([summary]);
  render(<FactoryLibrary projects={[project]} serverOnline />);
  const row = await screen.findByRole('button', { name: summary.title });
  expect(fireEvent.keyDown(row, { key: '/' })).toBe(true);
});

async function pageUnreadAction() {
  fireEvent.click(await screen.findByRole('button', { name: 'More actions' }));
  const action = await screen.findByRole('menuitem', { name: 'Mark unread' });
  await waitFor(() => expect(action).not.toHaveAttribute('aria-disabled', 'true'));
  return action;
}

async function markUnreadFromMenu(title: string) {
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: 'Page actions · ' + title }));
  await user.click(await screen.findByRole('menuitem', { name: 'Mark unread' }));
}

function rowOf(title: string) {
  return screen.getByRole('button', { name: title }).closest<HTMLElement>('[data-page-id]')!;
}

it('draws a read row with an empty leading slot, a dimmer title and no Mark unread button', async () => {
  fixture([{ ...summary, read_at: summary.updated_at }, { ...summary, page_id: 'p2', title: 'Unread page' }]);
  render(<FactoryLibrary projects={[project]} serverOnline />);
  await screen.findByRole('button', { name: summary.title });
  const read = rowOf(summary.title);
  expect(within(read).queryByRole('img')).toBeNull();
  expect(within(read).queryByRole('button', { name: /Mark unread/ })).toBeNull();
  /* The unread dot's slot stays, empty, so both titles start at one x. */
  expect(read.querySelector('.factory-library-row__unread')).toBeEmptyDOMElement();
  expect(read).not.toHaveAttribute('data-unread');
  const unread = rowOf('Unread page');
  expect(within(unread).getByRole('img', { name: 'Unread' })).toHaveClass('factory-library-row__dot');
  expect(unread).toHaveAttribute('data-unread');
  /* Each row leads with the book and carries no state dot. */
  for (const row of [read, unread]) {
    expect(row.querySelector('svg.lucide-factory-book')).not.toBeNull();
    expect(row.querySelector('.factory-dot')).toBeNull();
    expect(row).toHaveClass('factory-row');
  }
});

it('lists a row\'s actions in the board\'s order, with Mark unread only on a read row', async () => {
  const user = userEvent.setup();
  fixture([{ ...summary, read_at: summary.updated_at }, { ...summary, page_id: 'p2', title: 'Unread page' },
    { ...summary, page_id: 'readme', kind: 'readme', title: 'README', read_at: summary.updated_at }]);
  render(<FactoryLibrary projects={[project]} serverOnline />);
  await user.click(await screen.findByRole('button', { name: 'Page actions · ' + summary.title }));
  await screen.findByRole('menuitem', { name: 'Archive' });
  const names = (items: HTMLElement[]) => items.map(item => item.textContent!.replace(/Z$/, ''));
  const finding = names(screen.getAllByRole('menuitem'));
  expect(finding[0]).toBe('Remind me later');
  expect(finding.slice(-3)).toStrictEqual(['Mark unread', 'Copy address', 'Archive']);
  expect(screen.getByRole('menuitem', { name: 'Archive' }).previousElementSibling).toBe(screen.getByRole('separator'));
  await user.keyboard('{Escape}');
  await user.click(screen.getByRole('button', { name: 'Page actions · Unread page' }));
  await screen.findByRole('menuitem', { name: 'Copy address' });
  expect(screen.queryByRole('menuitem', { name: 'Mark unread' })).toBeNull();
  await user.keyboard('{Escape}');
  await user.click(screen.getByRole('button', { name: 'Page actions · README' }));
  await screen.findByRole('menuitem', { name: 'Copy address' });
  expect(screen.queryByRole('menuitem', { name: 'Archive' })).toBeNull();
  expect(screen.queryByRole('separator')).toBeNull();
});

it('copies a row\'s library address while Cowork is offline, with only the writes disabled', async () => {
  const user = userEvent.setup();
  fixture([{ ...summary, read_at: summary.updated_at }]);
  const view = render(<FactoryLibrary projects={[project]} serverOnline />);
  await screen.findByRole('button', { name: summary.title });
  view.rerender(<FactoryLibrary projects={[project]} serverOnline={false} />);
  await user.click(screen.getByRole('button', { name: 'Page actions · ' + summary.title }));
  expect(await screen.findByRole('menuitem', { name: 'Archive' })).toHaveAttribute('aria-disabled', 'true');
  expect(screen.getByRole('menuitem', { name: 'Mark unread' })).toHaveAttribute('aria-disabled', 'true');
  await user.click(screen.getByRole('menuitem', { name: 'Copy address' }));
  await waitFor(async () => expect(await navigator.clipboard.readText()).toBe('[' + summary.title + '](library:p1)'));
});

it('says so when a row\'s address doesn\'t copy', async () => {
  const user = userEvent.setup();
  Object.defineProperty(navigator, 'clipboard', { value: { writeText: vi.fn().mockRejectedValue(new Error('denied')) }, configurable: true });
  fixture([summary]);
  render(<FactoryLibrary projects={[project]} serverOnline />);
  await user.click(await screen.findByRole('button', { name: 'Page actions · ' + summary.title }));
  await user.click(await screen.findByRole('menuitem', { name: 'Copy address' }));
  expect(await screen.findByText('Couldn’t copy address')).toBeInTheDocument();
});

function linkedPage(kind: PageKind, id = 'pg_0123456789abcdef0123456789abcdef'): PageSummary {
  return { ...summary, page_id: id, kind, title: 'Linked ' + kind, path: kind + '/2026-12-03-linked-' + id + '.md' };
}

/* An image opens on its own page, which shows no text (ImagePage). */
const TEXT_KINDS = ([...Object.values(libraryKinds).flat(), 'user_story', 'resume'] as PageKind[]).filter(kind => kind !== 'image');
it.each(TEXT_KINDS)(
  'opens a relative %s page through the Library, even when missing from the list', async kind => {
    const linked = linkedPage(kind);
    const state = fixture([summary, linked]);
    state.bodies.set(summary.page_id, '[Follow the link](../' + linked.path + '#doc-cause)');
    state.bodies.set(linked.page_id, '## Cause\n\nLinked passage');
    render(<FactoryLibrary projects={[project]} serverOnline />);
    fireEvent.click(await screen.findByRole('button', { name: summary.title }));
    fireEvent.click(await screen.findByRole('link', { name: 'Follow the link' }));
    expect(await screen.findByRole('heading', { name: linked.title })).not.toHaveFocus();
    expect(screen.getByText('Linked passage')).toBeInTheDocument();
    await waitFor(() => expect(state.pages.find(page => page.page_id === linked.page_id)?.read_at).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: /Back/ }));
    expect(await screen.findByRole('link', { name: 'Follow the link' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Library' }));
    expect(screen.getByRole('button', { name: summary.title })).toHaveFocus();
  },
);

/* A workspace opens a relative link in a tab of its own. The tab carries both
   readings of a Markdown link's `doc-…` fragment, so a page without the
   heading its slug names opens at the heading whose id is the fragment. */
it('opens a relative link\'s doc- fragment in a workspace tab at the heading with that id when the page lacks its slug', async () => {
  const linked = linkedPage('plan');
  const state = fixture([summary, linked]);
  state.bodies.set(summary.page_id, '[Follow tools](../' + linked.path + '#doc-tools)');
  state.bodies.set(linked.page_id, '## Tools\n\nTool passage');
  const props = workspacePageProps();
  const opened: LibraryTabTarget[] = [];
  function Workspace() {
    const [target, setTarget] = useState<LibraryTabTarget | null>(null);
    return <FactoryLibraryTab {...props} key={target?.id} pageId={target?.id ?? summary.page_id} heading={target?.heading}
      fallbackHeading={target?.fallbackHeading} onOpenPage={next => { opened.push(next); setTarget(next); }} />;
  }
  render(<Workspace />);
  fireEvent.click(await screen.findByRole('link', { name: 'Follow tools' }));
  expect(await screen.findByText('Tool passage')).toBeInTheDocument();
  expect(opened).toEqual([expect.objectContaining({ id: linked.page_id, heading: 'doc-doc-tools', fallbackHeading: 'doc-tools' })]);
  expect(screen.queryByText('Section not found')).toBeNull();
});

it.each(['wrong project', 'wrong directory', 'wrong file', 'missing'])('keeps a relative link with a %s on the source page', async reason => {
  const linked = linkedPage('plan');
  const address = '../' + linked.path;
  if (reason === 'wrong project') linked.project_id = 'another';
  if (reason === 'wrong directory') linked.path = linked.path.replace('plan/', 'answer/');
  if (reason === 'wrong file') linked.path = linked.path.replace('-linked-', '-different-');
  const state = fixture(reason === 'missing' ? [summary] : [summary, linked]);
  state.bodies.set(summary.page_id, '[Missing link](' + address + ')');
  render(<FactoryLibrary projects={[project]} serverOnline />);
  fireEvent.click(await screen.findByRole('button', { name: summary.title }));
  fireEvent.click(await screen.findByRole('link', { name: 'Missing link' }));
  expect(await screen.findByRole('alert')).toHaveTextContent(address);
  expect(screen.getByRole('heading', { name: summary.title })).toBeInTheDocument();
  expect(state.pages.find(page => page.page_id === linked.page_id)?.read_at).toBeFalsy();
});

/* A file from the project's own Library folder, listed at `path`. */
const folderSource = (page_id: string, title: string, path: string): PageSummary => ({
  ...summary, page_id, kind: 'source', title, path, file_origin: 'folder', writer_session_id: null, writer_flow_agent: null,
});

/* Files the listing found in the project's own Library folder keep their own
   names, at any depth, so a link between them names a path and no page id. */
it('opens a relative link between files from the project\'s own Library folder by their paths in the list', async () => {
  const from = folderSource('pg_from', 'Login flake', 'reports/2026/login-flake.md');
  const to = folderSource('pg_to', 'Session store', 'design/Session store.md');
  const reminded = { ...folderSource('pg_later', 'Later', 'reports/later.md'), remind_later: { until: '2099-01-01T00:00:00Z' } };
  const state = fixture([summary, from, to, reminded]);
  state.bodies.set(from.page_id, '[Store](../../design/Session%20store.md#doc-keys) [Later](../later.md) [Gone](gone.md)');
  state.bodies.set(to.page_id, '## Keys\n\nStore passage');
  state.bodies.set(reminded.page_id, 'Later passage');
  render(<FactoryLibrary projects={[project]} serverOnline />);
  fireEvent.click(await screen.findByRole('button', { name: from.title }));
  fireEvent.click(await screen.findByRole('link', { name: 'Store' }));
  expect(await screen.findByRole('heading', { name: to.title })).not.toHaveFocus();
  expect(screen.getByText('Store passage')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: /Back/ }));
  fireEvent.click(await screen.findByRole('link', { name: 'Later' }));
  expect(await screen.findByText('Later passage')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: /Back/ }));
  fireEvent.click(await screen.findByRole('link', { name: 'Gone' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('gone.md');
  expect(screen.getByRole('heading', { name: from.title })).toBeInTheDocument();
});

/* Git on macOS can write a file's name in NFD, and the listing stores the name
   as the disk spells it, while a link typed on a keyboard is in NFC. APFS
   opens either spelling, so the reader's link opens the page. */
it('opens a relative link typed in NFC to a file from the project\'s own Library folder whose name is in NFD', async () => {
  const from = folderSource('pg_from', 'Login flake', 'reports/2026/login-flake.md');
  const to = folderSource('pg_to', 'Résumé', 'reports/Q4 review/Résumé.md');
  const state = fixture([summary, from, to]);
  state.bodies.set(from.page_id, '[Review](../Q4%20review/R%C3%A9sum%C3%A9.md)');
  state.bodies.set(to.page_id, 'Review passage');
  render(<FactoryLibrary projects={[project]} serverOnline />);
  fireEvent.click(await screen.findByRole('button', { name: from.title }));
  fireEvent.click(await screen.findByRole('link', { name: 'Review' }));
  expect(await screen.findByText('Review passage')).toBeInTheDocument();
  expect(screen.queryByRole('alert')).toBeNull();
});

/* APFS by default opens a name in any case, so the reader's link whose path
   differs from the one listed file's only in case opens that page: no page
   sits at the link's exact path, and one page shares its folded key
   (samePagePath). */
it('opens a relative link to a file from the project\'s own Library folder whose path differs only in case', async () => {
  const from = folderSource('pg_from', 'Login flake', 'reports/2026/login-flake.md');
  const to = folderSource('pg_to', 'Runbook', 'Reports/Runbook.md');
  const state = fixture([summary, from, to]);
  state.bodies.set(from.page_id, '[Open runbook](../runbook.md)');
  state.bodies.set(to.page_id, 'Runbook passage');
  render(<FactoryLibrary projects={[project]} serverOnline />);
  fireEvent.click(await screen.findByRole('button', { name: from.title }));
  fireEvent.click(await screen.findByRole('link', { name: 'Open runbook' }));
  expect(await screen.findByText('Runbook passage')).toBeInTheDocument();
  expect(screen.queryByRole('alert')).toBeNull();
  // Only the sidecar knows whether the link names a different file on this volume.
  const linkListReads = vi.mocked(authFetch).mock.calls.filter(([url]) => {
    const { pathname, searchParams } = new URL(String(url));
    return pathname.endsWith('/pages') && !searchParams.has('include_trashed');
  });
  expect(linkListReads.map(([url]) => new URL(String(url)).searchParams.get('path'))).toEqual(['reports/runbook.md']);
});

/* When two listed files' paths differ from the link's only in case, the link
   can't say which one it means, so the reader opens neither and stays on the
   source page. */
it('keeps a relative link whose path two listed files match only in case on the source page', async () => {
  const from = folderSource('pg_from', 'Login flake', 'reports/2026/login-flake.md');
  const titleCase = folderSource('pg_title', 'Title case', 'Design/Store.md');
  const upperCase = folderSource('pg_upper', 'Upper case', 'DESIGN/STORE.md');
  const state = fixture([summary, from, titleCase, upperCase]);
  state.bodies.set(from.page_id, '[Open store](../../design/store.md)');
  state.bodies.set(titleCase.page_id, 'Title case passage');
  state.bodies.set(upperCase.page_id, 'Upper case passage');
  render(<FactoryLibrary projects={[project]} serverOnline />);
  fireEvent.click(await screen.findByRole('button', { name: from.title }));
  fireEvent.click(await screen.findByRole('link', { name: 'Open store' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('../../design/store.md');
  expect(screen.getByRole('heading', { name: from.title })).toBeInTheDocument();
  expect(screen.queryByText(/Title case passage|Upper case passage/)).toBeNull();
});

/* The sidecar takes a page id from a file's name only at a path in Cowork's
   own pattern that no other project's page holds (created_page_id). A copy or
   a move of Cowork's file anywhere else is a page of its own under a new id,
   listed at its path, so the link opens that page. */
it('opens a relative link to a file from the project\'s own Library folder whose name carries another page\'s id', async () => {
  const original = linkedPage('findings');
  const theirs = { ...linkedPage('plan', 'pg_' + 'c'.repeat(32)), project_id: 'other' };
  const index = folderSource('pg_index', 'Index', 'index.md');
  const moved = folderSource('pg_moved', 'Moved trace', 'archive/' + original.path.split('/')[1]);
  const copied = folderSource('pg_copied', 'Copied plan', theirs.path);
  const state = fixture([summary, original, theirs, index, moved, copied]);
  state.bodies.set(index.page_id, '[Moved](' + moved.path + ') [Copied](' + copied.path + ')');
  state.bodies.set(original.page_id, 'Original passage');
  state.bodies.set(moved.page_id, 'Moved passage');
  state.bodies.set(theirs.page_id, 'Their passage');
  state.bodies.set(copied.page_id, 'Copied passage');
  render(<FactoryLibrary projects={[project]} serverOnline />);
  fireEvent.click(await screen.findByRole('button', { name: index.title }));
  fireEvent.click(await screen.findByRole('link', { name: 'Moved' }));
  expect(await screen.findByText('Moved passage')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: /Back/ }));
  fireEvent.click(await screen.findByRole('link', { name: 'Copied' }));
  expect(await screen.findByText('Copied passage')).toBeInTheDocument();
  expect(screen.queryByRole('alert')).toBeNull();
});

it('opens an owned page by id across projects and resolves its relative links within its own project', async () => {
  const remote = { ...linkedPage('findings'), project_id: 'other' };
  const remotePlan = { ...linkedPage('plan', 'pg_' + 'a'.repeat(32)), project_id: 'other' };
  const localSource = linkedPage('source', 'pg_' + 'b'.repeat(32));
  const state = fixture([summary, remote, remotePlan, localSource]);
  state.bodies.set(summary.page_id, '[Open the other project](library:' + remote.page_id + ')');
  state.bodies.set(remote.page_id, '[The plan](../' + remotePlan.path + ') [Missing here](../' + localSource.path + ')');

  render(<FactoryLibrary projects={[project]} serverOnline />);
  fireEvent.click(await screen.findByRole('button', { name: summary.title }));
  fireEvent.click(await screen.findByRole('link', { name: 'Open the other project' }));
  expect(await screen.findByRole('heading', { name: remote.title })).not.toHaveFocus();
  const markUnread = await pageUnreadAction();
  state.markStatus = 403;
  fireEvent.click(markUnread);
  const retry = await screen.findByRole('button', { name: 'Retry · ' + remote.title });
  state.markStatus = 204;
  fireEvent.click(retry);
  await waitFor(() => expect(state.pages.find(row => row.page_id === remote.page_id)?.read_at).toBeNull());
  fireEvent.click(screen.getByRole('link', { name: 'Missing here' }));
  expect(await screen.findByText('../' + localSource.path)).toBeInTheDocument();
  fireEvent.click(screen.getByRole('link', { name: 'The plan' }));
  expect(await screen.findByRole('heading', { name: remotePlan.title })).not.toHaveFocus();
  expect(state.pages.find(row => row.page_id === localSource.page_id)?.read_at).toBeNull();
});

it('shows the displayed project’s watcher status across links, stops and reconnects', async () => {
  const remote = { ...linkedPage('findings'), project_id: 'other' };
  const state = fixture([summary, remote]);
  state.bodies.set(summary.page_id, '[Other project](library:' + remote.page_id + ')');
  const props = { projects: [project], serverOnline: true };
  const stop = { entries: 10_001, largest_folder: 'findings' };
  state.stopped.set(summary.project_id, stop);
  state.pageStops.set(remote.page_id, { ...stop, largest_folder: 'plan' });
  const view = render(<FactoryLibrary {...props} />);
  fireEvent.click(await screen.findByRole('button', { name: summary.title }));
  fireEvent.click(await screen.findByRole('link', { name: 'Other project' }));
  expect(await screen.findByText(/^The folder plan\/ holds/)).toBeInTheDocument();
  expect(screen.queryByText(/^The folder findings\/ holds/)).toBeNull();

  view.rerender(<FactoryLibrary {...props} serverOnline={false} />);
  expect(screen.getByText(/^The folder plan\/ holds/)).toBeInTheDocument();
  state.pageStops.delete(remote.page_id);
  view.rerender(<FactoryLibrary {...props} />);
  await waitFor(() => expect(screen.queryByText(/Cowork stopped watching/)).toBeNull());

  state.pageStops.set(remote.page_id, { ...stop, largest_folder: 'source' });
  act(() => Stream.instances.at(-1)!.event(remote.project_id, 8, 'library.watcher_stopped', {
    project_id: remote.project_id, ...state.pageStops.get(remote.page_id),
  }));
  expect(await screen.findByText(/^The folder source\/ holds/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Library' }));
  expect(await screen.findByText(/^The folder findings\/ holds/)).toBeInTheDocument();
});

it('shows a save to a linked page from another project while its heading is open', async () => {
  const remote = { ...linkedPage('findings'), project_id: 'other', writer_flow_agent: 'review' as const };
  const state = fixture([summary, remote]);
  state.bodies.set(summary.page_id, '[Follow the finding](library:' + remote.page_id + '#doc-evidence)');
  state.bodies.set(remote.page_id, '## Evidence\n\nFirst observation.');
  render(<FactoryLibrary projects={[project]} serverOnline />);
  fireEvent.click(await screen.findByRole('button', { name: summary.title }));
  fireEvent.click(await screen.findByRole('link', { name: 'Follow the finding' }));
  expect(await screen.findByText('First observation.')).toBeInTheDocument();
  await frames();
  expect(pageStatus()).toBeEmptyDOMElement();

  state.pages = state.pages.map(page => page.page_id === remote.page_id ? { ...page, head_version: 2 } : page);
  state.bodies.set(remote.page_id, '## Evidence\n\nNew observation.');
  act(() => Stream.instances[0].event(remote.project_id, 8, 'report.written',
    { page_id: remote.page_id, version: 2, concurrent_with: null }));
  expect(await screen.findByText('New observation.')).toBeInTheDocument();
  expect(screen.getByRole('heading', { name: remote.title })).toBeInTheDocument();
  await waitFor(() => expect(pageStatus()).toHaveTextContent('Review saved version 2'));
});

it('copies the displayed linked page from its actions and returns focus to that page in the list', async () => {
  const user = userEvent.setup();
  const linked = linkedPage('plan');
  const state = fixture([summary, linked]);
  state.bodies.set(summary.page_id, '[To plan](library:' + linked.page_id + ')');
  render(<FactoryLibrary projects={[project]} serverOnline />);
  await user.click(await screen.findByRole('button', { name: summary.title }));
  await user.click(await screen.findByRole('link', { name: 'To plan' }));
  await user.click(screen.getByRole('button', { name: 'More actions' }));
  await user.click(await screen.findByRole('menuitem', { name: 'Copy address' }));
  expect(await navigator.clipboard.readText()).toBe('[Linked plan](library:' + linked.page_id + ')');
  await user.click(screen.getByRole('button', { name: 'Library' }));
  expect(screen.getByRole('button', { name: linked.title })).toHaveFocus();
});

it('reopens a heading and a line from the Markdown copied into another Library page', async () => {
  const user = userEvent.setup();
  const plan = linkedPage('plan');
  const state = fixture([summary, plan]);
  // Copy from the read-only reader, then follow the links in live preview.
  state.fileStates.set(plan.page_id, 'unreadable');
  state.bodies.set(plan.page_id, '## Fix\n\nRelease the lock.');
  const view = render(<FactoryLibrary projects={[project]} serverOnline />);
  await user.click(await screen.findByRole('button', { name: plan.title }));
  await user.click(await screen.findByRole('button', { name: 'Copy address to Fix, line 1' }));
  const heading = await navigator.clipboard.readText();
  await user.click(view.container.querySelector<HTMLButtonElement>('[data-copy-line="3"]')!);
  const line = await navigator.clipboard.readText();
  state.bodies.set(summary.page_id, heading + '\n\n' + line);

  await user.click(screen.getByRole('button', { name: 'Library' }));
  await user.click(await screen.findByRole('button', { name: summary.title }));
  await user.click(await screen.findByRole('link', { name: 'Fix' }));
  const contents = within(await screen.findByRole('navigation', { name: 'On this page' }));
  expect(contents.getByRole('button', { name: 'Fix' })).toHaveAttribute('aria-current', 'location');
  await user.click(screen.getByRole('button', { name: /Back/ }));
  await user.click(await screen.findByRole('link', { name: 'Release the lock.' }));
  expect(await screen.findByRole('heading', { name: plan.title })).toBeInTheDocument();
  expect(view.container.querySelector('.library-reader-flash')).toHaveAttribute('data-line', '3');
});

it('round-trips a deep heading and a paragraph address between two writable pages', async () => {
  const user = userEvent.setup();
  const plan = linkedPage('plan');
  const state = fixture([summary, plan]);
  const text = 'Intro.\n\n#### Details\n\n## Details\n\nRelease the lock.';
  state.bodies.set(plan.page_id, text);
  const view = render(<FactoryLibrary projects={[project]} serverOnline />);
  await user.click(await screen.findByRole('button', { name: plan.title }));
  const copyHeading = await screen.findByRole('button', { name: 'Copy address to Details, line 3' });
  const editor = EditorView.findFromDOM(view.container.querySelector<HTMLElement>('.cm-editor')!)!;
  const selection = editor.state.selection;
  await user.click(copyHeading);
  const heading = await navigator.clipboard.readText();
  expect(heading).toBe('[Details](library:' + plan.page_id + '#doc-details)');
  await user.click(screen.getByRole('button', { name: 'Copy address to line 7' }));
  const line = await navigator.clipboard.readText();
  expect(line).toBe('[Release the lock.](library:' + plan.page_id + '#L7)');
  expect(editor.state.selection.eq(selection)).toBe(true);
  expect(editor.state.sliceDoc()).toBe(text);
  state.bodies.set(summary.page_id, heading + '\n\n' + line);

  await user.click(screen.getByRole('button', { name: 'Library' }));
  await user.click(await screen.findByRole('button', { name: summary.title }));
  const scroll = vi.spyOn(EditorView, 'scrollIntoView');
  onTestFinished(() => { scroll.mockRestore(); });
  await user.click(await screen.findByRole('link', { name: 'Details' }));
  await waitFor(() => expect(scroll).toHaveBeenCalledWith(text.indexOf('####'), { y: 'start' }));
  const outline = await screen.findByRole('navigation', { name: 'On this page' });
  expect(within(outline).getAllByRole('button', { name: 'Details' })).toHaveLength(1);
  await user.click(screen.getByRole('button', { name: /Back/ }));
  await user.click(await screen.findByRole('link', { name: 'Release the lock.' }));
  await waitFor(() => expect(scroll).toHaveBeenCalledWith(text.indexOf('Release'), { y: 'start' }));
  expect(vi.mocked(authFetch).mock.calls.some(([, options]) =>
    options?.method === 'POST' && String(options.body).includes('body_markdown'))).toBe(false);
});

it.each([false, true])('reopens the table and section links copied from embedded blocks with definitions = %s', async definitions => {
  const user = userEvent.setup();
  const plan = linkedPage('plan');
  const state = fixture([summary, plan]);
  const link = definitions ? '[Docs][docs]' : '[Docs](#fix)';
  const text = [
    '### Fix', '', '| Source |', '| --- |', '| ' + link + ' |', '',
    '## Needs your word', '', '### Fix', '', '- [q1] Read ' + link + '?', '', '## After',
    ...(definitions ? ['', '[docs]: #fix'] : []),
  ].join('\n');
  state.bodies.set(plan.page_id, text);
  const { container } = render(<FactoryLibrary projects={[project]} serverOnline />);
  await user.click(await screen.findByRole('button', { name: plan.title }));
  const targets = [
    ['Copy address to line 3', 'L3', '| Source'],
    ['Copy address to Fix, line 9', 'doc-fix-1', '### Fix\n\n-'],
    ['Copy address to line 11', 'L11', '- [q1]'],
  ];
  const copied: string[] = [];
  for (const [name] of targets) {
    await user.click(await screen.findByRole('button', { name }));
    copied.push(await navigator.clipboard.readText());
  }
  state.bodies.set(summary.page_id, copied.join('\n\n'));
  await user.click(screen.getByRole('button', { name: 'Library' }));
  await user.click(await screen.findByRole('button', { name: summary.title }));
  const scroll = vi.spyOn(EditorView, 'scrollIntoView');
  onTestFinished(() => { scroll.mockRestore(); });
  for (const [, fragment, marker] of targets) {
    const selector = '[data-lp-href="library:' + plan.page_id + '#' + fragment + '"]';
    await waitFor(() => expect(container.querySelector(selector)).toBeInTheDocument());
    scroll.mockClear();
    fireEvent.click(container.querySelector(selector)!);
    await waitFor(() => expect(scroll).toHaveBeenCalledWith(text.indexOf(marker), { y: 'start' }));
    await user.click(screen.getByRole('button', { name: /Back/ }));
  }
});

it.each([
  ['the reader', true, true],
  ['the reader', false, true],
  ['the editor', true, false],
  ['the editor', false, false],
] as const)('marks the questions the sidecar reads in %s, on shared findings = %s', async (_surface, shared, readOnly) => {
  const user = userEvent.setup();
  const findings = { ...linkedPage('findings'), ...shared && { is_findings_document: true } };
  const state = fixture([summary, findings]);
  for (const page of [summary, findings]) if (readOnly) state.fileStates.set(page.page_id, 'unreadable');
  state.bodies.set(findings.page_id, 'Intro.\n\n## Needs your word\n\n- [q1] One?\n\n* [q2] Two?\n\n+ [q3] Three?\n');
  state.bodies.set(summary.page_id, '[To findings](library:' + findings.page_id + ')\n\n## Needs your word\n\n* [q1] Not shared?\n');
  const { container } = render(<FactoryLibrary projects={[project]} serverOnline />);
  const questions = () => [...container.querySelectorAll('li[data-needs-word="open"]')].map(item => item.textContent?.match(/\w+\?/)?.[0]);
  const expected = shared ? ['One?', 'Two?', 'Three?'] : ['One?'];

  await user.click(await screen.findByRole('button', { name: findings.title }));
  await waitFor(() => expect(questions()).toEqual(expected));

  /* A link from a page with its own rule opens the findings with theirs. */
  await user.click(screen.getByRole('button', { name: 'Library' }));
  await user.click(await screen.findByRole('button', { name: summary.title }));
  const link = await screen.findByRole(readOnly ? 'button' : 'link', { name: 'To findings' });
  expect(questions()).toEqual([]);
  await user.click(link);
  await waitFor(() => expect(questions()).toEqual(expected));
});

it('restores the position of each visit when Back reloads a page visited twice', async () => {
  const plan = linkedPage('plan');
  const state = fixture([summary, plan]);
  state.bodies.set(summary.page_id, '## Findings\n\n[Follow plan](library:' + plan.page_id + '#doc-plan)');
  state.bodies.set(plan.page_id, '## Plan\n\n[Follow findings](library:' + summary.page_id + ')');
  const view = render(<FactoryLibrary projects={[project]} serverOnline />);
  const pane = () => view.container.querySelector<HTMLElement>('.cm-scroller')!;
  async function click(name: string | RegExp) {
    fireEvent.click(await screen.findByRole(String(name).startsWith('Follow') ? 'link' : 'button', { name }));
  }

  await click(summary.title);
  await screen.findByRole('link', { name: 'Follow plan' });
  pane().scrollTop = 420;
  fireEvent.scroll(pane());
  await click('Follow plan');
  await screen.findByRole('link', { name: 'Follow findings' });
  pane().scrollTop = 280;
  fireEvent.scroll(pane());
  await click('Follow findings');
  await screen.findByRole('link', { name: 'Follow plan' });
  expect(pane().scrollTop).toBe(0);
  pane().scrollTop = 160;
  fireEvent.scroll(pane());
  await click('Follow plan');
  await screen.findByRole('link', { name: 'Follow findings' });

  for (const [link, top] of [['Follow plan', 160], ['Follow findings', 280], ['Follow plan', 420]] as const) {
    await click(/Back/);
    await screen.findByRole('link', { name: link });
    await waitFor(() => expect(pane().scrollTop).toBe(top));
  }
});

it('drops a pending linked page read when the user goes back to the Library', async () => {
  const linked = linkedPage('plan');
  const state = fixture([summary, linked]);
  state.bodies.set(summary.page_id, '[To plan](library:' + linked.page_id + ')');
  const hold = deferred();
  const serve = vi.mocked(authFetch).getMockImplementation()!;
  let signal: AbortSignal | null | undefined;
  vi.mocked(authFetch).mockImplementation(async (url, options) => {
    if (url.endsWith('/pages/' + linked.page_id)) {
      signal = options?.signal;
      await hold.promise;
    }
    return serve(url, options);
  });
  render(<FactoryLibrary projects={[project]} serverOnline />);
  fireEvent.click(await screen.findByRole('button', { name: summary.title }));
  fireEvent.click(await screen.findByRole('link', { name: 'To plan' }));
  fireEvent.click(screen.getByRole('button', { name: 'Library' }));
  expect(signal?.aborted).toBe(true);
  await act(async () => hold.resolve());
  expect(screen.getByRole('button', { name: summary.title })).toHaveFocus();
  expect(state.pages.find(row => row.page_id === linked.page_id)?.read_at).toBeNull();
});

/* The Archive, Restore, Delete and Restore file requests the window sent, as their method and
   their path under the Library's pages route. */
function pageWrites() {
  return vi.mocked(authFetch).mock.calls.flatMap(([url, options]) => {
    const path = new URL(url).pathname.split('/factory/library')[1];
    return options?.method === 'DELETE' || /^\/pages\/[^/]+\/(restore|delete|file)$/.test(path) ? [[options?.method, path]] : [];
  });
}
const pageReads = (id: string) => vi.mocked(authFetch).mock.calls.filter(([url, options]) =>
  new URL(url).pathname.endsWith('/pages/' + id) && options?.method === undefined);
/* The body of each Restore file request the window sent. */
const fileRestores = () => vi.mocked(authFetch).mock.calls.flatMap(([url, options]) =>
  new URL(url).pathname.endsWith('/file') ? [JSON.parse(String(options?.body)) as FileRestore] : []);
/* Each Delete for good the window sent: its page and its body. */
const deleteRequests = () => vi.mocked(authFetch).mock.calls.flatMap(([url, options]) => {
  const id = new URL(url).pathname.match(/\/pages\/([^/]+)\/delete$/)?.[1];
  return id ? [[id, JSON.parse(String(options?.body)) as ArchivedPageDelete]] : [];
});
/* A page archived `archivedAgo` milliseconds ago. */
function trashed(id: string, title: string, kind: PageKind, archivedAgo = DAY): PageSummary {
  return { ...summary, page_id: id, title, kind, trashed_at: new Date(Date.now() - archivedAgo).toISOString() };
}
const libraryPageProps = {
  listed: true, connected: true, onList: () => {}, onLinkedPage: () => {}, onDisplayed: () => {},
  onMarkUnread: () => {}, markDisabled: false, markError: null,
};

it('offers Archive on the row of a deletable kind and on no kept kind’s row', async () => {
  const user = userEvent.setup();
  fixture([summary, { ...summary, page_id: 'st', kind: 'state', title: 'Project state' }]);
  render(<FactoryLibrary projects={[project]} serverOnline />);
  await screen.findByRole('button', { name: 'Project state' });
  await user.click(screen.getByRole('button', { name: 'Page actions · Project state' }));
  expect(await screen.findByRole('menuitem', { name: /Remind me later/ })).toBeInTheDocument();
  expect(screen.queryByRole('menuitem', { name: 'Archive' })).toBeNull();
  expect(screen.queryByRole('separator')).toBeNull();
  await user.keyboard('{Escape}');
  await user.click(screen.getByRole('button', { name: 'Page actions · ' + summary.title }));
  const trash = await screen.findByRole('menuitem', { name: 'Archive' });
  expect(trash.previousElementSibling).toBe(screen.getByRole('separator'));
});

it.each([['findings', true], ['state', false], ['user_story', false]] as const)(
  'offers Archive in the actions of a %s page: %s', async (kind, offered) => {
    const user = userEvent.setup();
    const page = { ...summary, kind };
    fixture([page]);
    const onMoveToTrash = vi.fn();
    render(<LibraryPage {...libraryPageProps} summary={page} onMoveToTrash={onMoveToTrash} />);
    await screen.findByText('Initial body');
    await user.click(screen.getByRole('button', { name: 'More actions' }));
    expect(await screen.findByRole('menuitem', { name: 'Copy address' })).toBeInTheDocument();
    const item = screen.queryByRole('menuitem', { name: 'Archive' });
    expect(item !== null).toBe(offered);
    if (item) {
      await user.click(item);
      expect(onMoveToTrash).toHaveBeenCalledWith(expect.objectContaining({ page_id: 'p1' }));
    }
  },
);

it('hides an archived page from its pills at once, then Undo shows it again at once', async () => {
  const user = userEvent.setup();
  const state = fixture([summary, { ...summary, page_id: 'p2', title: 'Second finding' }]);
  render(<FactoryLibrary projects={[project]} serverOnline />);
  await screen.findByRole('tab', { name: 'All 2' });
  const deleted = deferred();
  state.writesWait = deleted.promise;
  await user.click(screen.getByRole('button', { name: 'Page actions · ' + summary.title }));
  await user.click(await screen.findByRole('menuitem', { name: 'Archive' }));
  /* The DELETE hasn't answered yet: the toast waits for its answer. */
  expect(screen.queryByText('Page archived.')).toBeNull();
  expect(screen.queryByRole('button', { name: summary.title })).toBeNull();
  expect(screen.getByRole('tab', { name: 'All 1' })).toBeInTheDocument();
  expect(screen.getByRole('tab', { name: 'Findings 1' })).toBeInTheDocument();
  expect(pageWrites()).toEqual([['DELETE', '/pages/p1']]);
  await waitFor(() => expect(screen.getByRole('heading', { name: 'Library' })).toHaveFocus());
  await act(async () => deleted.resolve());
  expect(await screen.findByText('Page archived.')).toBeInTheDocument();
  expect(await screen.findByRole('tab', { name: 'Archived 1' })).toBeInTheDocument();

  const restored = deferred();
  state.writesWait = restored.promise;
  await user.click(screen.getByRole('button', { name: 'Undo · ' + summary.title }));
  /* The restore hasn't answered yet. Focus is on the row Undo put back. */
  expect(screen.getByRole('button', { name: summary.title })).toHaveFocus();
  expect(screen.getByRole('tab', { name: 'All 2' })).toBeInTheDocument();
  expect(screen.getByRole('tab', { name: 'Archived 0' })).toBeInTheDocument();
  expect(pageWrites()).toEqual([['DELETE', '/pages/p1'], ['POST', '/pages/p1/restore']]);
  await act(async () => restored.resolve());
  await waitFor(() => expect(state.pages[0].trashed_at).toBeNull());
  await settle();
  expect(screen.getByRole('button', { name: summary.title })).toBeInTheDocument();
  expect(screen.getByRole('tab', { name: 'Archived 0' })).toBeInTheDocument();
});

it('moves focus to the heading when the restore Undo started fails and takes away the row focus moved to', async () => {
  const user = userEvent.setup();
  const state = fixture([summary, { ...summary, page_id: 'p2', title: 'Second finding' }]);
  render(<FactoryLibrary projects={[project]} serverOnline />);
  await user.click(await screen.findByRole('button', { name: 'Page actions · ' + summary.title }));
  await user.click(await screen.findByRole('menuitem', { name: 'Archive' }));
  expect(await screen.findByText('Page archived.')).toBeInTheDocument();
  const restored = deferred();
  state.writesWait = restored.promise;
  state.restoreStatus = 500;
  await user.click(screen.getByRole('button', { name: 'Undo · ' + summary.title }));
  expect(screen.getByRole('button', { name: summary.title })).toHaveFocus();
  await act(async () => restored.resolve());
  expect(await screen.findByText('Couldn’t restore “The retry race”.')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: summary.title })).toBeNull();
  expect(screen.getByRole('heading', { level: 1, name: 'Library' })).toHaveFocus();
});

it('puts a page back with a Retry line when its archive fails', async () => {
  const user = userEvent.setup();
  const state = fixture([summary]);
  state.trashStatus = 500;
  render(<FactoryLibrary projects={[project]} serverOnline />);
  await user.click(await screen.findByRole('button', { name: 'Page actions · ' + summary.title }));
  await user.click(await screen.findByRole('menuitem', { name: 'Archive' }));
  expect(await screen.findByText('Couldn’t archive “The retry race”.')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: summary.title })).toBeInTheDocument();
  expect(screen.getByRole('tab', { name: 'All 1' })).toBeInTheDocument();
  expect(screen.queryByText('Page archived.')).toBeNull();
  state.trashStatus = 204;
  await user.click(screen.getByRole('button', { name: 'Retry · ' + summary.title }));
  expect(await screen.findByText('Page archived.')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: summary.title })).toBeNull();
  expect(screen.queryByText('Couldn’t archive “The retry race”.')).toBeNull();
  expect(pageWrites()).toEqual([['DELETE', '/pages/p1'], ['DELETE', '/pages/p1']]);
});

it('archives the open page from its actions and returns to the list', async () => {
  const user = userEvent.setup();
  fixture([summary, { ...summary, page_id: 'p2', title: 'Second finding' }]);
  render(<FactoryLibrary projects={[project]} serverOnline />);
  await user.click(await screen.findByRole('button', { name: summary.title }));
  await screen.findByText('Initial body');
  await user.click(screen.getByRole('button', { name: 'More actions' }));
  await user.click(await screen.findByRole('menuitem', { name: 'Archive' }));
  expect(screen.queryByRole('heading', { name: summary.title })).toBeNull();
  expect(screen.getByRole('tab', { name: 'All 1' })).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: summary.title })).toBeNull();
  expect(await screen.findByText('Page archived.')).toBeInTheDocument();
  expect(pageWrites()).toEqual([['DELETE', '/pages/p1']]);
});

it('counts the archived pages, groups them as the list does, restores a page, and opens none', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(2026, 11, 4, 22, 41));
  const user = userEvent.setup();
  const state = fixture([
    summary,
    trashed('old', 'Old plan', 'plan', 3 * DAY),
    trashed('last', 'Newer finding', 'findings', 60 * 60 * 1000),
    { ...trashed('loose', 'Loose source', 'source', 2 * DAY), work_item_id: null, work_item_title: null },
  ]);
  render(<FactoryLibrary projects={[project]} serverOnline />);
  expect(await screen.findByRole('tab', { name: 'All 1' })).toBeInTheDocument();
  expect(screen.getByRole('tab', { name: 'Findings 1' })).toBeInTheDocument();
  expect(screen.getByRole('tab', { name: 'Plans 0' })).toBeInTheDocument();
  await user.click(screen.getByRole('tab', { name: 'Archived 3' }));
  const archived = within(screen.getByRole('tabpanel'));
  /* The work item's bar, then the project's bar; the newest archive first in each. */
  expect(archived.getAllByRole('button', { name: /^(Fix login|Auth) \d/ }).map(bar => bar.textContent))
    .toEqual(['Fix login 2', 'Auth 1']);
  expect(archived.getAllByText(/^(Old plan|Newer finding|Loose source)$/).map(title => title.textContent))
    .toEqual(['Newer finding', 'Old plan', 'Loose source']);
  expectKindChip('old', 'Plan');
  /* No unread dot and no count of days: the time column shows the day the page was archived. */
  expect(archived.queryByRole('img', { name: 'Unread' })).toBeNull();
  expect(screen.queryByText(/days? left/)).toBeNull();
  expect(rowById('old').querySelector('time')).toHaveAttribute('datetime', state.pages[1].trashed_at);
  expect(rowById('old').querySelector('time')).toHaveTextContent(/^Tue, Dec 1$/);
  expect(rowById('old').querySelector('time')).toHaveAttribute('title', expect.stringMatching(/^Tuesday, December 1, 2026(?:,| at) 10:41\sPM$/));
  /* Restore and Delete sit before the chip column. */
  const buttons = rowById('old').querySelector('.factory-library-row__actions')!;
  expect(buttons.parentElement!.nextElementSibling).toHaveClass('factory-row__chips');
  expect(archived.queryByText(summary.title)).toBeNull();
  /* An archived row has no button that opens its page. */
  expect(archived.queryByRole('button', { name: 'Old plan' })).toBeNull();
  fireEvent.click(archived.getByText('Old plan'));
  expect(pageReads('old')).toHaveLength(0);

  state.restoreStatus = 500;
  await user.click(archived.getByRole('button', { name: 'Restore · Old plan' }));
  expect(await screen.findByText('Couldn’t restore “Old plan”.')).toBeInTheDocument();
  expect(screen.getByRole('tab', { name: 'Archived 3' })).toBeInTheDocument();
  state.restoreStatus = 204;
  const restored = deferred();
  state.writesWait = restored.promise;
  await user.click(archived.getByRole('button', { name: 'Restore · Old plan' }));
  expect(screen.getByRole('tab', { name: 'Archived 2' })).toBeInTheDocument();
  expect(screen.getByRole('tab', { name: 'Plans 1' })).toBeInTheDocument();
  /* The row and its Restore left Archived, so focus moved to the heading. */
  expect(screen.getByRole('heading', { level: 1, name: 'Library' })).toHaveFocus();
  await act(async () => restored.resolve());
  await waitFor(() => expect(state.pages.find(row => row.page_id === 'old')?.trashed_at).toBeNull());
  expect(pageWrites()).toEqual([['POST', '/pages/old/restore'], ['POST', '/pages/old/restore']]);
  expect(screen.queryByText('Couldn’t restore “Old plan”.')).toBeNull();
  /* Archived is a view: choosing it and leaving it save no filter. */
  await user.click(screen.getByRole('tab', { name: 'All 2' }));
  expect(screen.getByRole('button', { name: 'Old plan' })).toBeInTheDocument();
  expect(vi.mocked(authFetch).mock.calls.filter(([, options]) => options?.method === 'PATCH')).toEqual([]);
});

function rowById(id: string) {
  return document.querySelector<HTMLElement>(`[data-page-id="${id}"]`)!;
}

it('asks before Delete, and Cancel deletes nothing', async () => {
  const user = userEvent.setup();
  const state = fixture([summary, trashed('old', 'Old plan', 'plan')]);
  render(<FactoryLibrary projects={[project]} serverOnline />);
  await user.click(await screen.findByRole('tab', { name: 'Archived 1' }));
  await user.click(screen.getByRole('button', { name: 'Delete · Old plan' }));
  const dialog = await screen.findByRole('dialog', { name: 'Delete this page for good?' });
  expect(within(dialog).getByText('Old plan')).toHaveClass('font-semibold');
  expect(within(dialog).getByText('Cowork removes the page, every version and its file. You can’t undo this.')).toBeInTheDocument();
  expect(within(dialog).getByRole('button', { name: 'Delete' })).toHaveClass('danger-solid');
  await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(pageWrites()).toEqual([]);
  expect(state.pages).toHaveLength(2);
  expect(screen.getByRole('tab', { name: 'Archived 1' })).toBeInTheDocument();
  expect(screen.getByText('Old plan')).toBeInTheDocument();
});

it('deletes an archived page for good once Delete is confirmed, and removes its row', async () => {
  const user = userEvent.setup();
  const state = fixture([summary, trashed('old', 'Old plan', 'plan'), trashed('kept', 'Kept finding', 'findings')]);
  render(<FactoryLibrary projects={[project]} serverOnline />);
  await user.click(await screen.findByRole('tab', { name: 'Archived 2' }));
  const deleted = deferred();
  state.writesWait = deleted.promise;
  await user.click(screen.getByRole('button', { name: 'Delete · Old plan' }));
  await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Delete' }));
  expect(pageWrites()).toEqual([['POST', '/pages/old/delete']]);
  /* While the request runs, the row's buttons wait. */
  expect(screen.getByRole('button', { name: 'Restore · Old plan' })).toBeDisabled();
  await act(async () => deleted.resolve());
  await waitFor(() => expect(screen.queryByText('Old plan')).toBeNull());
  expect(screen.getByRole('tab', { name: 'Archived 1' })).toBeInTheDocument();
  expect(screen.getByText('Kept finding')).toBeInTheDocument();
  expect(state.pages.map(page => page.page_id)).toEqual(['p1', 'kept']);
});

it('shows a Delete that failed with Retry, and one the sidecar refused for good without it', async () => {
  const user = userEvent.setup();
  const state = fixture([summary, trashed('old', 'Old plan', 'plan')]);
  state.deleteStatus = 503;
  render(<FactoryLibrary projects={[project]} serverOnline />);
  await user.click(await screen.findByRole('tab', { name: 'Archived 1' }));
  await user.click(screen.getByRole('button', { name: 'Delete · Old plan' }));
  await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Delete' }));
  expect(await screen.findByText('Couldn’t delete “Old plan”.')).toBeInTheDocument();
  expect(screen.getByText('Old plan')).toBeInTheDocument();
  state.deleteStatus = 204;
  await user.click(screen.getByRole('button', { name: 'Retry · Old plan' }));
  await waitFor(() => expect(screen.queryByText('Couldn’t delete “Old plan”.')).toBeNull());
  await waitFor(() => expect(screen.queryByText('Old plan')).toBeNull());
  expect(pageWrites()).toEqual([['POST', '/pages/old/delete'], ['POST', '/pages/old/delete']]);
  /* A page the list still shows as archived but the sidecar holds as listed,
     as after a Restore in another window, answers 409 `not_archived`. Its
     line has no Retry, and it goes once a list read shows the page listed. */
  state.pages = [...state.pages, trashed('moved', 'Moved back', 'plan')];
  act(() => Stream.instances[0].event('auth', 8));
  await user.click(await screen.findByRole('button', { name: 'Delete · Moved back' }));
  state.pages = state.pages.map(page => page.page_id === 'moved' ? { ...page, trashed_at: null } : page);
  const listRead = holdListReads();
  await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Delete' }));
  expect(await screen.findByText('Couldn’t delete “Moved back”.')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Retry · Moved back' })).toBeNull();
  expect(screen.getByRole('button', { name: 'Dismiss · Moved back' })).toBeInTheDocument();
  await act(async () => listRead.resolve());
  await waitFor(() => expect(screen.queryByText('Couldn’t delete “Moved back”.')).toBeNull());
  expect(screen.getByRole('tab', { name: 'Archived 0' })).toBeInTheDocument();
  expect(pageWrites().at(-1)).toEqual(['POST', '/pages/moved/delete']);
});

/* Holds every list read until the test releases it, so a line the next list
   read would settle stays in view. */
function holdListReads() {
  const hold = deferred();
  const serve = vi.mocked(authFetch).getMockImplementation()!;
  vi.mocked(authFetch).mockImplementation(async (url, options) => {
    if (new URL(url).pathname.endsWith('/pages')) await hold.promise;
    return serve(url, options);
  });
  return hold;
}

it('reads a 404 on Delete as a page already gone: a Retry after a lost answer leaves no line and removes the row', async () => {
  const user = userEvent.setup();
  const state = fixture([summary, trashed('old', 'Old plan', 'plan'), trashed('kept', 'Kept finding', 'findings')]);
  render(<FactoryLibrary projects={[project]} serverOnline />);
  await user.click(await screen.findByRole('tab', { name: 'Archived 2' }));
  const listRead = holdListReads();
  const serve = vi.mocked(authFetch).getMockImplementation()!;
  let loseAnswer = true;
  vi.mocked(authFetch).mockImplementation(async (url, options) => {
    const response = await serve(url, options);
    if (new URL(url).pathname.endsWith('/old/delete') && loseAnswer) {
      /* The sidecar deleted the page, and its answer never came back. */
      loseAnswer = false;
      throw new TypeError('Failed to fetch');
    }
    return response;
  });
  await user.click(screen.getByRole('button', { name: 'Delete · Old plan' }));
  await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Delete' }));
  expect(await screen.findByText('Couldn’t delete “Old plan”.')).toBeInTheDocument();
  expect(state.pages.map(page => page.page_id)).toEqual(['p1', 'kept']);
  await user.click(screen.getByRole('button', { name: 'Retry · Old plan' }));
  /* The list read still holds the page; the 404 alone removes its row. */
  await waitFor(() => expect(screen.queryByText('Old plan')).toBeNull());
  expect(screen.queryByText('Couldn’t delete “Old plan”.')).toBeNull();
  expect(screen.getByRole('tab', { name: 'Archived 1' })).toBeInTheDocument();
  expect(pageWrites()).toEqual([['POST', '/pages/old/delete'], ['POST', '/pages/old/delete']]);
  await act(async () => listRead.resolve());
  await settle();
  expect(screen.queryByRole('alert')).toBeNull();
  expect(screen.getByText('Kept finding')).toBeInTheDocument();
});

it("says when Cowork couldn't remove a page's file, keeps the page archived with Retry, and drops the line on Dismiss", async () => {
  const user = userEvent.setup();
  const state = fixture([summary, trashed('old', 'Old plan', 'plan')]);
  const serve = vi.mocked(authFetch).getMockImplementation()!;
  let unwritable = true;
  vi.mocked(authFetch).mockImplementation((url, options) => new URL(url).pathname.endsWith('/old/delete') && unwritable
    ? Promise.resolve(json({ detail: { error: 'page_file_unwritable' } }, 409)) : serve(url, options));
  render(<FactoryLibrary projects={[project]} serverOnline />);
  await user.click(await screen.findByRole('tab', { name: 'Archived 1' }));
  const unwritableLine = 'Couldn’t delete “Old plan”, because Cowork couldn’t remove its file. The page stays in Archived.';
  const deleteOld = async () => {
    await user.click(screen.getByRole('button', { name: 'Delete · Old plan' }));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Delete' }));
    expect(await screen.findByText(unwritableLine)).toBeInTheDocument();
  };
  await deleteOld();
  await settle();
  /* The list read after the refusal still holds the page in Archived, so the line stays. */
  expect(screen.getByText(unwritableLine)).toBeInTheDocument();
  expect(screen.getByRole('tab', { name: 'Archived 1' })).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Dismiss · Old plan' }));
  expect(screen.queryByText(unwritableLine)).toBeNull();
  expect(screen.getByRole('heading', { level: 1, name: 'Library' })).toHaveFocus();

  await deleteOld();
  unwritable = false;
  await user.click(screen.getByRole('button', { name: 'Retry · Old plan' }));
  await waitFor(() => expect(screen.queryByText('Old plan')).toBeNull());
  expect(screen.queryByText(unwritableLine)).toBeNull();
  expect(state.pages.map(page => page.page_id)).toEqual(['p1']);
  expect(pageWrites()).toEqual([['POST', '/pages/old/delete'], ['POST', '/pages/old/delete'], ['POST', '/pages/old/delete']]);
});

/* What the dialogs say about a page's file. */
const DELETE_KEEPS_FILE = 'Cowork removes the page and every version. Your file stays in the folder. You can’t undo this.';
const DELETE_REMOVES_FILE = 'Cowork removes the page, every version and its file. You can’t undo this.';

/* Deletes the archived page titled `title` from its row and its dialog,
   which says `body` about the page's file and not the other, and names the
   file at `path` only when the file stays. */
async function deleteFromDialog(user: ReturnType<typeof userEvent.setup>, title: string, body: string, path?: string) {
  await user.click(screen.getByRole('button', { name: 'Delete · ' + title }));
  const dialog = await screen.findByRole('dialog', { name: 'Delete this page for good?' });
  expect(within(dialog).getByText(body)).toBeInTheDocument();
  expect(within(dialog).queryByText(body === DELETE_KEEPS_FILE ? DELETE_REMOVES_FILE : DELETE_KEEPS_FILE)).toBeNull();
  expect(dialog).toHaveAccessibleDescription([title, body, path].filter(Boolean).join(' '));
  if (path) expect(within(dialog).getByText(path)).toHaveClass('font-mono', 'break-words');
  await user.click(within(dialog).getByRole('button', { name: 'Delete' }));
}

/* The list says for each archived page whether Delete for good leaves its
   file (delete_keeps_file): a page listed from the project's own Library
   folder always does, and a page Cowork made there does once the person
   changed its file. The dialog says which, and Delete sends back what it
   said, so the sidecar never removes a file the dialog said stays. */
it('archives pages of the project’s own Library folder, says on Delete for good whether each file stays, and sends what it said', async () => {
  const user = userEvent.setup();
  const state = fixture([
    summary,
    folderPage('listed', 'source', 'Session store', 'design/Session store.md'),
    { ...summary, page_id: 'made', kind: 'plan', title: 'Login plan', file_origin: 'cowork' },
    { ...trashed('edited', 'Cookie notes', 'findings'), file_origin: 'cowork', delete_keeps_file: true },
  ]);
  render(<FactoryLibrary projects={[project]} serverOnline />);
  await screen.findByRole('tab', { name: 'Archived 1' });
  await openFolder('design');
  /* Archive sends the same request for a listed page as for any other, one
     in the folder group too. */
  for (const title of ['Session store', 'Login plan']) {
    await user.click(await screen.findByRole('button', { name: 'Page actions · ' + title }));
    await user.click(await screen.findByRole('menuitem', { name: 'Archive' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: title })).toBeNull());
  }
  expect(pageWrites()).toEqual([['DELETE', '/pages/listed'], ['DELETE', '/pages/made']]);
  await user.click(screen.getByRole('tab', { name: 'Archived 3' }));
  /* Archived names the listed page's file on its gray line, as the list does. */
  await waitFor(() => expect(within(pageRow('listed')!).getByText('design/Session store.md'))
    .toHaveClass('factory-library-row__second'));
  expect(pageRow('made')!.querySelector('.factory-library-row__second')).toBeNull();
  await waitFor(() => expect(screen.getByRole('button', { name: 'Delete · Session store' })).toBeEnabled());
  await deleteFromDialog(user, 'Session store', DELETE_KEEPS_FILE, 'design/Session store.md');
  await waitFor(() => expect(pageRow('listed')).toBeNull());
  await deleteFromDialog(user, 'Login plan', DELETE_REMOVES_FILE);
  await waitFor(() => expect(pageRow('made')).toBeNull());
  await deleteFromDialog(user, 'Cookie notes', DELETE_KEEPS_FILE, summary.path);
  await waitFor(() => expect(pageRow('edited')).toBeNull());
  expect(deleteRequests()).toEqual([['listed', { keep_file: true }], ['made', { keep_file: false }], ['edited', { keep_file: true }]]);
  expect(state.pages.map(page => page.page_id)).toEqual(['p1']);
  expect(screen.queryByRole('alert')).toBeNull();
});

/* A listing makes the person's own README.md, context.md, state.md or log.md
   at the top of the project's Library folder the project's page of that kind
   only while the project has none. That page lists under Project notes with
   its path, and no window archives its kind. */
it('lists the person’s own README.md as the project’s README while the project has none, with its path and no Archive', async () => {
  const user = userEvent.setup();
  fixture([summary, folderPage('file', 'readme', 'Auth service', 'README.md')]);
  render(<FactoryLibrary projects={[project]} serverOnline />);
  await user.click(await screen.findByRole('tab', { name: 'Project notes 1' }));
  expectKindChip('file', 'Project notes');
  expect(within(pageRow('file')!).getByText('README.md')).toHaveClass('factory-library-row__second');
  await user.click(screen.getByRole('button', { name: 'Page actions · Auth service' }));
  expect(await screen.findByRole('menuitem', { name: /Remind me later/ })).toBeInTheDocument();
  expect(screen.queryByRole('menuitem', { name: 'Archive' })).toBeNull();
});

/* Beside the project's page of that kind, such as the README the
   coordinator's go made from its template, the file lists as a Source with
   its path, and Archive takes it as any Source. The project's own page stays
   under Project notes, and no listing archives it. */
it('lists the person’s own README.md as a Source beside the project’s README, and archives it as any Source', async () => {
  const user = userEvent.setup();
  fixture([
    summary,
    { ...summary, page_id: 'template', kind: 'readme', title: 'README', path: 'README-template.md', work_item_id: null,
      work_item_title: null, writer_session_id: null, writer_flow_agent: null, file_origin: 'cowork' },
    folderPage('file', 'source', 'Auth service', 'README.md'),
  ]);
  render(<FactoryLibrary projects={[project]} serverOnline />);
  await user.click(await screen.findByRole('tab', { name: 'Project notes 1' }));
  expect(screen.getByRole('button', { name: 'README' })).toBeInTheDocument();
  expect(pageRow('file')).toBeNull();

  /* The file sits at the top of the Library folder, so the folder group
     draws it under its bar with no folder to open, and names no path: the
     folders above a row say where it is. */
  await user.click(screen.getByRole('tab', { name: 'Sources 1' }));
  expectKindChip('file', 'Source');
  expect(pageRow('file')!.closest('section')).toHaveAccessibleName('notes');
  expect(pageRow('file')!.querySelector('.factory-library-row__second')).toBeNull();
  expect(pageRow('template')).toBeNull();
  await user.click(screen.getByRole('button', { name: 'Page actions · Auth service' }));
  await user.click(await screen.findByRole('menuitem', { name: 'Archive' }));
  await waitFor(() => expect(pageRow('file')).toBeNull());
  expect(pageWrites()).toEqual([['DELETE', '/pages/file']]);
  await user.click(screen.getByRole('tab', { name: 'Archived 1' }));
  await waitFor(() => expect(within(pageRow('file')!).getByText('README.md')).toHaveClass('factory-library-row__second'));
  expect(pageRow('template')).toBeNull();
});

/* An archived page stays in Archived while its archive runs and until a list
   read shows it archived: only that read carries the sidecar's word on its
   file, so Delete waits for it. */
it('turns Delete on for a page just archived once a list read carries the sidecar’s word on its file', async () => {
  const user = userEvent.setup();
  fixture([summary, folderPage('listed', 'source', 'Session store', 'design/Session store.md')]);
  render(<FactoryLibrary projects={[project]} serverOnline />);
  await openFolder('design');
  await user.click(await screen.findByRole('button', { name: 'Page actions · Session store' }));
  const listRead = holdListReads();
  await user.click(await screen.findByRole('menuitem', { name: 'Archive' }));
  expect(await screen.findByText('Page archived.')).toBeInTheDocument();
  await user.click(screen.getByRole('tab', { name: 'Archived 1' }));
  expect(screen.getByRole('button', { name: 'Delete · Session store' })).toBeDisabled();
  await act(async () => listRead.resolve());
  await waitFor(() => expect(screen.getByRole('button', { name: 'Delete · Session store' })).toBeEnabled());
  await deleteFromDialog(user, 'Session store', DELETE_KEEPS_FILE, 'design/Session store.md');
  await waitFor(() => expect(pageRow('listed')).toBeNull());
  expect(deleteRequests()).toEqual([['listed', { keep_file: true }]]);
});

/* The person changed a file Cowork made after the list was read, so the
   sidecar now keeps it, and refuses the delete the dialog described with
   409 `page_file_kept`. Nothing changed: the line says so, with no Retry,
   which would send the same word again, and the list read that follows has
   the next dialog say the file stays. */
it('says a Delete found the file changed and kept, and the next Delete says the file stays', async () => {
  const user = userEvent.setup();
  const state = fixture([summary, { ...trashed('edited', 'Cookie notes', 'findings'), file_origin: 'cowork', delete_keeps_file: false }]);
  render(<FactoryLibrary projects={[project]} serverOnline />);
  await user.click(await screen.findByRole('tab', { name: 'Archived 1' }));
  state.pages = state.pages.map(page => page.page_id === 'edited' ? { ...page, delete_keeps_file: true } : page);
  await deleteFromDialog(user, 'Cookie notes', DELETE_REMOVES_FILE);
  const kept = 'Couldn’t delete “Cookie notes”, because its file changed and now stays in the folder. '
    + 'The page stays in Archived. Delete it again to remove only the page.';
  expect(await screen.findByText(kept)).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Retry · Cookie notes' })).toBeNull();
  expect(screen.getByText('Cookie notes')).toBeInTheDocument();
  expect(screen.getByRole('tab', { name: 'Archived 1' })).toBeInTheDocument();
  await settle();
  await deleteFromDialog(user, 'Cookie notes', DELETE_KEEPS_FILE, summary.path);
  await waitFor(() => expect(pageRow('edited')).toBeNull());
  expect(screen.queryByText(kept)).toBeNull();
  expect(deleteRequests()).toEqual([['edited', { keep_file: false }], ['edited', { keep_file: true }]]);
  expect(state.pages.map(page => page.page_id)).toEqual(['p1']);
});

/* A delete that keeps the file removes nothing of the person's, so a file
   Cowork couldn't reach then fails the delete without naming a removal. */
it('names no file removal when a Delete that keeps the file fails on it, and offers Retry', async () => {
  const user = userEvent.setup();
  const state = fixture([summary, { ...trashed('listed', 'Session store', 'source'), file_origin: 'folder', delete_keeps_file: true }]);
  const serve = vi.mocked(authFetch).getMockImplementation()!;
  let unwritable = true;
  vi.mocked(authFetch).mockImplementation((url, options) => new URL(url).pathname.endsWith('/listed/delete') && unwritable
    ? Promise.resolve(json({ detail: { error: 'page_file_unwritable' } }, 409)) : serve(url, options));
  render(<FactoryLibrary projects={[project]} serverOnline />);
  await user.click(await screen.findByRole('tab', { name: 'Archived 1' }));
  await deleteFromDialog(user, 'Session store', DELETE_KEEPS_FILE, summary.path);
  expect(await screen.findByText('Couldn’t delete “Session store”.')).toBeInTheDocument();
  expect(screen.queryByText(/couldn’t remove its file/)).toBeNull();
  unwritable = false;
  await user.click(screen.getByRole('button', { name: 'Retry · Session store' }));
  await waitFor(() => expect(pageRow('listed')).toBeNull());
  expect(deleteRequests()).toEqual([['listed', { keep_file: true }], ['listed', { keep_file: true }]]);
  expect(state.pages.map(page => page.page_id)).toEqual(['p1']);
});

it('moves focus to the heading after a Delete fails, since the dialog closed while the row\'s Delete was off', async () => {
  const user = userEvent.setup();
  const state = fixture([summary, trashed('old', 'Old plan', 'plan')]);
  state.deleteStatus = 503;
  render(<FactoryLibrary projects={[project]} serverOnline />);
  await user.click(await screen.findByRole('tab', { name: 'Archived 1' }));
  await user.click(screen.getByRole('button', { name: 'Delete · Old plan' }));
  await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Delete' }));
  expect(await screen.findByText('Couldn’t delete “Old plan”.')).toBeInTheDocument();
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(screen.getByRole('heading', { level: 1, name: 'Library' })).toHaveFocus();
});

it('says Archived is empty, keeps a page there until it is deleted, and shows no Trash or days left anywhere', async () => {
  fixture([summary]);
  render(<FactoryLibrary projects={[project]} serverOnline />);
  await screen.findByRole('tab', { name: 'All 1' });
  fireEvent.click(screen.getByRole('tab', { name: 'Archived 0' }));
  expect(screen.getByText('No archived pages.')).toBeInTheDocument();
  expect(screen.getByText('A page you archive stays here until you delete it.')).toBeInTheDocument();
  expect(document.body).not.toHaveTextContent(/Trash|days? left/);
});

it('leaves an archived page out of All and its kind pill, and asks for the archived pages in the list read', async () => {
  fixture([summary, trashed('gone', 'Archived retry notes', 'findings')]);
  render(<FactoryLibrary projects={[project]} serverOnline />);
  expect(await screen.findByRole('tab', { name: 'All 1' })).toBeInTheDocument();
  expect(screen.getByRole('tab', { name: 'Findings 1' })).toBeInTheDocument();
  expect(screen.getByRole('tab', { name: 'Archived 1' })).toBeInTheDocument();
  expect(screen.queryByText('Archived retry notes')).toBeNull();
  const lists = vi.mocked(authFetch).mock.calls.map(([url]) => new URL(url)).filter(url => url.pathname.endsWith('/pages'));
  expect(lists.length).toBeGreaterThan(0);
  expect(lists.map(url => url.searchParams.get('include_trashed'))).toEqual(lists.map(() => 'true'));
});

it('shows a line under the tabs, above the list, for each missing file, with Remove from the Library only for a deletable kind', async () => {
  const user = userEvent.setup();
  const state = fixture([
    { ...summary, file_missing: true },
    { ...summary, page_id: 'st', kind: 'state', title: 'Project state', file_missing: true },
    { ...summary, page_id: 'pl', kind: 'plan', title: 'Retry plan', file_missing: true },
  ]);
  render(<FactoryLibrary projects={[project]} serverOnline />);
  const line = await screen.findByText('The retry race: its file is missing on disk.');
  expect(screen.getByRole('tablist').compareDocumentPosition(line) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(line.compareDocumentPosition(document.querySelector('[data-page-id="p1"]')!) & Node.DOCUMENT_POSITION_FOLLOWING)
    .toBeTruthy();
  expect(screen.getByRole('button', { name: 'Remove from the Library · The retry race' })).toBeInTheDocument();
  expect(screen.getByText('Project state: its file is missing on disk.')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Restore file · Project state' })).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Remove from the Library · Project state' })).toBeNull();

  state.fileStatus = 500;
  await user.click(screen.getByRole('button', { name: 'Restore file · The retry race' }));
  expect(await screen.findByText('Couldn’t restore the file of “The retry race”.')).toBeInTheDocument();
  state.fileStatus = 204;
  await user.click(screen.getByRole('button', { name: 'Retry · The retry race' }));
  await waitFor(() => expect(screen.queryByText('The retry race: its file is missing on disk.')).toBeNull());
  expect(screen.queryByText('Couldn’t restore the file of “The retry race”.')).toBeNull();
  expect(screen.queryByRole('dialog')).toBeNull();
  /* Retry and its line went first, so focus moved to the heading. */
  expect(screen.getByRole('heading', { level: 1, name: 'Library' })).toHaveFocus();

  state.fileStatus = 409;
  await user.click(screen.getByRole('button', { name: 'Restore file · Project state' }));
  expect(await screen.findByText(
    'The file changed outside Cowork, so Cowork kept it as a new version and left the file as it is.')).toBeInTheDocument();
  await waitFor(() => expect(screen.queryByText('Project state: its file is missing on disk.')).toBeNull());
  /* The line stays once its page's file is back, until its Dismiss. */
  await settle();
  expect(screen.getByText(
    'The file changed outside Cowork, so Cowork kept it as a new version and left the file as it is.')).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Dismiss · Project state' }));
  expect(screen.queryByText(/The file changed outside Cowork/)).toBeNull();
  expect(screen.getByRole('heading', { level: 1, name: 'Library' })).toHaveFocus();

  await user.click(screen.getByRole('button', { name: 'Remove from the Library · Retry plan' }));
  expect(screen.queryByRole('button', { name: 'Retry plan' })).toBeNull();
  expect(screen.queryByText('Retry plan: its file is missing on disk.')).toBeNull();
  expect(screen.getByRole('heading', { level: 1, name: 'Library' })).toHaveFocus();
  expect(await screen.findByText('Page archived.')).toBeInTheDocument();
  expect(pageWrites()).toEqual([
    ['POST', '/pages/p1/file'], ['POST', '/pages/p1/file'], ['POST', '/pages/st/file'], ['DELETE', '/pages/pl'],
  ]);
});

it('counts the missing files in one line past MISSING_LINES_UP_TO pages, as when a folder of pages moves away', async () => {
  const missingPages = (count: number) => Array.from({ length: count },
    (_, n) => ({ ...summary, page_id: 'm' + n, title: 'Missing ' + n, file_missing: true }));
  const state = fixture(missingPages(MISSING_LINES_UP_TO));
  render(<FactoryLibrary projects={[project]} serverOnline />);
  expect(await screen.findByText('Missing 0: its file is missing on disk.')).toBeInTheDocument();
  expect(screen.getAllByRole('button', { name: /^Restore file · Missing / })).toHaveLength(MISSING_LINES_UP_TO);

  state.pages = missingPages(1_234);
  act(() => Stream.instances[0].event('auth', 8));
  const line = await screen.findByText('1,234 pages’ files are missing on disk.');
  expect(line.closest('[role="status"]')).not.toBeNull();
  expect(screen.getByRole('tablist').compareDocumentPosition(line) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(screen.queryByText(/its file is missing on disk/)).toBeNull();
  expect(screen.queryAllByRole('button', { name: /^Restore file|^Remove from the Library/ })).toHaveLength(0);
});

it('says why a page shows its last version read-only, and restores its file only after a confirm', async () => {
  const user = userEvent.setup();
  const state = fixture([summary]);
  state.fileStates.set('p1', 'not_text');
  render(<FactoryLibrary projects={[project]} serverOnline />);
  await screen.findByRole('button', { name: summary.title });
  /* The page holds Restore file back until the stream is live. */
  act(() => { Stream.instances[0].onopen?.(); });
  await user.click(screen.getByRole('button', { name: summary.title }));
  expect(await screen.findByText(
    'This file isn’t valid UTF-8 text.')).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Restore file' }));
  let dialog = await screen.findByRole('dialog', { name: 'Restore the file?' });
  expect(dialog).toHaveTextContent('Restore file writes version 1 over the file on disk. '
    + 'Cowork can’t keep that file as a version, so its text is gone after this.');
  await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(pageWrites()).toEqual([]);

  await user.click(screen.getByRole('button', { name: 'Restore file' }));
  dialog = await screen.findByRole('dialog', { name: 'Restore the file?' });
  await user.click(within(dialog).getByRole('button', { name: 'Restore file' }));
  await waitFor(() => expect(screen.queryByText(/isn’t valid UTF-8/)).toBeNull());
  expect(pageWrites()).toEqual([['POST', '/pages/p1/file']]);
});

it.each([
  ['unreadable', 'Cowork can’t read this file.'],
  ['too_large', 'This file is over 2 MB.'],
] as const)('names why a page with a file that is %s shows its last version read-only', async (fileState, line) => {
  const state = fixture([summary]);
  state.fileStates.set('p1', fileState);
  render(<FactoryLibrary projects={[project]} serverOnline />);
  fireEvent.click(await screen.findByRole('button', { name: summary.title }));
  expect(await screen.findByText(line)).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Restore file' })).toBeInTheDocument();
});

it('shows the missing-file line on its page and restores the file there without a confirm', async () => {
  const user = userEvent.setup();
  const state = fixture([{ ...summary, file_missing: true }]);
  state.fileStates.set('p1', 'missing');
  render(<FactoryLibrary projects={[project]} serverOnline />);
  await screen.findByRole('button', { name: summary.title });
  act(() => { Stream.instances[0].onopen?.(); });
  await user.click(screen.getByRole('button', { name: summary.title }));
  expect(await screen.findByText('The retry race: its file is missing on disk.')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Remove from the Library' })).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Restore file' }));
  await waitFor(() => expect(screen.queryByText('The retry race: its file is missing on disk.')).toBeNull());
  expect(screen.getByRole('heading', { name: summary.title })).toHaveFocus();
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(pageWrites()).toEqual([['POST', '/pages/p1/file']]);
});

it('opens a page from the list when its file now holds what Cowork can\'t keep, and asks there before writing over it', async () => {
  const user = userEvent.setup();
  const state = fixture([{ ...summary, file_missing: true }, { ...summary, page_id: 'p2', title: 'Second finding' }]);
  render(<FactoryLibrary projects={[project]} serverOnline />);
  await screen.findByText('The retry race: its file is missing on disk.');
  act(() => { Stream.instances[0].onopen?.(); });
  /* An editor puts a Latin-1 copy back at the page's path after the list read. */
  state.fileStates.set('p1', 'not_text');
  state.pages = state.pages.map(row => ({ ...row, file_missing: false }));
  await user.click(screen.getByRole('button', { name: 'Restore file · The retry race' }));
  expect(await screen.findByRole('heading', { level: 1, name: summary.title })).not.toHaveFocus();
  expect(await screen.findByText('This file isn’t valid UTF-8 text.')).toBeInTheDocument();
  expect(screen.queryByRole('alert')).toBeNull();
  expect(fileRestores()).toEqual([{ confirmed: false }]);
  expect(state.fileStates.get('p1')).toBe('not_text');

  await user.click(screen.getByRole('button', { name: 'Restore file' }));
  const dialog = await screen.findByRole('dialog', { name: 'Restore the file?' });
  await user.click(within(dialog).getByRole('button', { name: 'Restore file' }));
  await waitFor(() => expect(screen.queryByText('This file isn’t valid UTF-8 text.')).toBeNull());
  expect(fileRestores()).toEqual([{ confirmed: false }, { confirmed: true }]);
  /* Back in the list, focus returns to the page's row, and no line is left. */
  fireEvent.click(screen.getByRole('button', { name: 'Library' }));
  expect(screen.getByRole('button', { name: summary.title })).toHaveFocus();
  expect(screen.queryByText(/its file is missing on disk/)).toBeNull();
});

it('moves focus to the Library heading after Remove from the Library on a page', async () => {
  const user = userEvent.setup();
  const state = fixture([{ ...summary, file_missing: true }]);
  state.fileStates.set('p1', 'missing');
  render(<FactoryLibrary projects={[project]} serverOnline />);
  await screen.findByRole('button', { name: summary.title });
  act(() => { Stream.instances[0].onopen?.(); });
  await user.click(screen.getByRole('button', { name: summary.title }));
  await user.click(await screen.findByRole('button', { name: 'Remove from the Library' }));
  expect(await screen.findByText('Page archived.')).toBeInTheDocument();
  expect(screen.getByRole('heading', { level: 1, name: 'Library' })).toHaveFocus();
  expect(pageWrites()).toEqual([['DELETE', '/pages/p1']]);
});

it('drops a failed Restore file line once Remove from the Library takes its page out of the list', async () => {
  const user = userEvent.setup();
  const state = fixture([{ ...summary, file_missing: true }, { ...summary, page_id: 'p2', title: 'Second finding' }]);
  render(<FactoryLibrary projects={[project]} serverOnline />);
  await screen.findByText('The retry race: its file is missing on disk.');
  state.fileStatus = 500;
  await user.click(screen.getByRole('button', { name: 'Restore file · The retry race' }));
  expect(await screen.findByText('Couldn’t restore the file of “The retry race”.')).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Remove from the Library · The retry race' }));
  expect(screen.queryByText('Couldn’t restore the file of “The retry race”.')).toBeNull();
  expect(screen.queryByText('The retry race: its file is missing on disk.')).toBeNull();
  expect(screen.getByRole('heading', { level: 1, name: 'Library' })).toHaveFocus();
  expect(await screen.findByText('Page archived.')).toBeInTheDocument();
  /* Undo brings the page and its missing file back, without the old failure. */
  await user.click(screen.getByRole('button', { name: 'Undo · ' + summary.title }));
  expect(await screen.findByText('The retry race: its file is missing on disk.')).toBeInTheDocument();
  expect(screen.queryByText('Couldn’t restore the file of “The retry race”.')).toBeNull();
  expect(screen.getByRole('button', { name: summary.title })).toHaveFocus();
  expect(pageWrites()).toEqual([['POST', '/pages/p1/file'], ['DELETE', '/pages/p1'], ['POST', '/pages/p1/restore']]);
});

it('reads a 404 as a move already made: a Retry after a lost answer and an Undo after a Restore leave no line', async () => {
  const user = userEvent.setup();
  const state = fixture([summary]);
  const serve = vi.mocked(authFetch).getMockImplementation()!;
  let loseAnswer = true;
  vi.mocked(authFetch).mockImplementation(async (url, options) => {
    const response = await serve(url, options);
    if (options?.method === 'DELETE' && loseAnswer) {
      /* The sidecar moved the page, and its answer never came back. */
      loseAnswer = false;
      throw new TypeError('Failed to fetch');
    }
    return response;
  });
  render(<FactoryLibrary projects={[project]} serverOnline />);
  await user.click(await screen.findByRole('button', { name: 'Page actions · ' + summary.title }));
  await user.click(await screen.findByRole('menuitem', { name: 'Archive' }));
  expect(await screen.findByText('Couldn’t archive “The retry race”.')).toBeInTheDocument();
  /* The list read after the failure shows the page where the sidecar put it. */
  expect(await screen.findByRole('tab', { name: 'Archived 1' })).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Retry · ' + summary.title }));
  expect(await screen.findByText('Page archived.')).toBeInTheDocument();
  expect(screen.queryByText('Couldn’t archive “The retry race”.')).toBeNull();
  expect(screen.getByRole('tab', { name: 'Archived 1' })).toBeInTheDocument();

  await user.click(screen.getByRole('tab', { name: 'Archived 1' }));
  await user.click(within(screen.getByRole('tabpanel')).getByRole('button', { name: 'Restore · ' + summary.title }));
  await waitFor(() => expect(state.pages[0].trashed_at).toBeNull());
  await user.click(screen.getByRole('button', { name: 'Undo · ' + summary.title }));
  await waitFor(() => expect(pageWrites()).toHaveLength(4));
  await settle();
  expect(screen.queryByText('Couldn’t restore “The retry race”.')).toBeNull();
  expect(screen.getByRole('tab', { name: 'All 1' })).toBeInTheDocument();
  /* Archived, still shown, doesn't hold the page Undo put back. */
  expect(screen.getByRole('heading', { level: 1, name: 'Library' })).toHaveFocus();
  expect(pageWrites()).toEqual([
    ['DELETE', '/pages/p1'], ['DELETE', '/pages/p1'], ['POST', '/pages/p1/restore'], ['POST', '/pages/p1/restore'],
  ]);
});

it('follows an archived page into Archived before the sidecar answers, with no count of days', async () => {
  const user = userEvent.setup();
  const state = fixture([summary]);
  render(<FactoryLibrary projects={[project]} serverOnline />);
  await screen.findByRole('tab', { name: 'All 1' });
  const deleted = deferred();
  state.writesWait = deleted.promise;
  await user.click(screen.getByRole('button', { name: 'Page actions · ' + summary.title }));
  await user.click(await screen.findByRole('menuitem', { name: 'Archive' }));
  await user.click(screen.getByRole('tab', { name: 'Archived 1' }));
  let archived = within(screen.getByRole('tabpanel'));
  expect(archived.getByText(summary.title)).toBeInTheDocument();
  expect(archived.getByRole('button', { name: 'Delete · ' + summary.title })).toBeDisabled();
  await act(async () => deleted.resolve());
  await waitFor(() => expect(state.pages[0].trashed_at).not.toBeNull());
  await settle();
  archived = within(screen.getByRole('tabpanel'));
  expect(archived.getByRole('button', { name: 'Delete · ' + summary.title })).toBeEnabled();
  expect(screen.queryByText(/days? left/)).toBeNull();
});

it('puts Archived after the kind pills, lists the newest archive first, and turns the display menu off there', async () => {
  const user = userEvent.setup();
  const now = Date.now();
  fixture([
    summary,
    { ...trashed('older', 'Older plan', 'plan'), trashed_at: new Date(now - 5 * DAY).toISOString() },
    { ...trashed('due', 'Old finding', 'findings'), trashed_at: new Date(now - 31 * DAY).toISOString() },
    { ...trashed('newer', 'Newer plan', 'plan'), trashed_at: new Date(now - DAY / 2).toISOString() },
  ]);
  render(<FactoryLibrary projects={[project]} serverOnline />);
  await screen.findByRole('tab', { name: 'All 1' });
  expect(screen.getAllByRole('tab').map(tab => tab.textContent)).toEqual([
    'All 1', 'Findings 1', 'Plans 0', 'Answers 0', 'Project notes 0', 'Sources 0', 'Images 0', 'Archived 3',
  ]);
  await waitFor(() => expect(displayButton()).toBeEnabled());
  await user.click(screen.getByRole('tab', { name: 'Archived 3' }));
  expect(displayButton()).toBeDisabled();
  expect(screen.getByRole('button', { name: 'Filter' })).toBeEnabled();
  const panel = screen.getByRole('tabpanel');
  expect([...panel.querySelectorAll('[data-page-id]')].map(row => row.getAttribute('data-page-id')))
    .toEqual(['newer', 'older', 'due']);
  await user.click(screen.getByRole('tab', { name: 'All 1' }));
  expect(displayButton()).toBeEnabled();
});

it('keeps the Undo of an archive for 10 seconds', async () => {
  vi.useFakeTimers();
  fixture([{ ...summary, file_missing: true }]);
  await act(async () => { render(<FactoryLibrary projects={[project]} serverOnline />); });
  await act(async () => { await vi.advanceTimersByTimeAsync(0); });
  fireEvent.click(screen.getByRole('button', { name: 'Remove from the Library · ' + summary.title }));
  await act(async () => { await vi.advanceTimersByTimeAsync(0); });
  expect(screen.getByRole('button', { name: 'Undo · ' + summary.title })).toBeInTheDocument();
  await act(async () => { await vi.advanceTimersByTimeAsync(9_000); });
  expect(screen.getByRole('button', { name: 'Undo · ' + summary.title })).toBeInTheDocument();
  await act(async () => { await vi.advanceTimersByTimeAsync(2_000); });
  expect(screen.queryByRole('button', { name: 'Undo · ' + summary.title })).toBeNull();
});

it('keeps the page\'s file-changed line after its file is back, until its Dismiss moves focus to the heading', async () => {
  const user = userEvent.setup();
  const state = fixture([{ ...summary, file_missing: true }]);
  state.fileStates.set('p1', 'missing');
  render(<FactoryLibrary projects={[project]} serverOnline />);
  await screen.findByRole('button', { name: summary.title });
  act(() => { Stream.instances[0].onopen?.(); });
  await user.click(screen.getByRole('button', { name: summary.title }));
  await screen.findByText('The retry race: its file is missing on disk.');
  state.fileStatus = 409;
  await user.click(screen.getByRole('button', { name: 'Restore file' }));
  expect(await screen.findByText(/The file changed outside Cowork/)).toBeInTheDocument();
  await waitFor(() => expect(screen.queryByText('The retry race: its file is missing on disk.')).toBeNull());
  await settle();
  expect(screen.getByText(/The file changed outside Cowork/)).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Dismiss' }));
  expect(screen.queryByText(/The file changed outside Cowork/)).toBeNull();
  expect(screen.getByRole('heading', { level: 1, name: summary.title })).toHaveFocus();
});

it('drops a page\'s failed Restore file line once its file is back, so a file that goes missing again shows no old failure', async () => {
  const user = userEvent.setup();
  const missing = 'The retry race: its file is missing on disk.';
  const failed = 'Couldn’t restore the file of “The retry race”.';
  const state = fixture([{ ...summary, file_missing: true }]);
  state.fileStates.set('p1', 'missing');
  render(<FactoryLibrary projects={[project]} serverOnline />);
  await screen.findByRole('button', { name: summary.title });
  act(() => { Stream.instances[0].onopen?.(); });
  await user.click(screen.getByRole('button', { name: summary.title }));
  await screen.findByText(missing);
  state.fileStatus = 500;
  await user.click(screen.getByRole('button', { name: 'Restore file' }));
  expect(await screen.findByText(failed)).toBeInTheDocument();
  /* An editor puts the file back, and the sidecar keeps its text as version 2. */
  state.fileStates.delete('p1');
  state.pages = state.pages.map(row => ({ ...row, file_missing: false, head_version: 2 }));
  act(() => Stream.instances[0].event('auth', 8, 'report.written', { page_id: 'p1', version: 2 }));
  await waitFor(() => expect(screen.queryByText(missing)).toBeNull());
  expect(screen.queryByText(failed)).toBeNull();
  /* The file goes missing again. */
  state.fileStates.set('p1', 'missing');
  state.pages = state.pages.map(row => ({ ...row, file_missing: true, head_version: 3 }));
  act(() => Stream.instances[0].event('auth', 9, 'report.written', { page_id: 'p1', version: 3 }));
  expect(await screen.findByText(missing)).toBeInTheDocument();
  await settle();
  expect(screen.queryByText(failed)).toBeNull();
});

function servePageActions(state: ReturnType<typeof fixture>) {
  const serve = vi.mocked(authFetch).getMockImplementation()!;
  const calls: PageActionRequest[] = [];
  const before = new Map<string, PageSummary[]>();
  const behavior = { loseResponse: false, rejectPastReminder: false, calls };
  vi.mocked(authFetch).mockImplementation(async (url, options) => {
    const path = new URL(url).pathname;
    if (path.endsWith('/pages/actions')) {
      const request = JSON.parse(String(options?.body)) as PageActionRequest;
      calls.push(request);
      if (behavior.rejectPastReminder && request.action === 'remind') {
        behavior.rejectPastReminder = false;
        return json({ detail: 'reminder_in_past' }, 422);
      }
      const ids = new Set(request.pages.map(page => page.page_id));
      if (!before.has(request.request_id)) {
        const changed = state.pages.filter(page => ids.has(page.page_id) &&
          (request.action !== 'trash' || isDeletable(page.kind)) &&
          (request.action !== 'mark_read' || !page.read_at));
        before.set(request.request_id, changed);
        state.pages = state.pages.map(page => {
          if (!changed.includes(page)) return page;
          switch (request.action) {
            case 'mark_read': return { ...page, read_at: summary.updated_at };
            case 'remind': return { ...page, remind_later: { until: request.until! } };
            case 'remind_now': return { ...page, read_at: null, remind_later: null };
            case 'trash': return { ...page, trashed_at: summary.updated_at };
          }
        });
      }
      if (behavior.loseResponse) {
        behavior.loseResponse = false;
        throw new Error('Response lost');
      }
      return json({ action_id: request.request_id, changed_page_ids: before.get(request.request_id)!.map(page => page.page_id) });
    }
    const undo = path.match(/\/pages\/actions\/([^/]+)\/undo$/);
    if (undo) {
      const request = calls.find(call => call.request_id === undo[1])!;
      expect(JSON.parse(String(options?.body))).toEqual({ project_id: request.project_id });
      const originals = before.get(undo[1])!;
      state.pages = state.pages.map(page => originals.find(original => original.page_id === page.page_id) ?? page);
      return json({ action_id: undo[1], changed_page_ids: originals.map(page => page.page_id) });
    }
    return serve(url, options);
  });
  return behavior;
}

it('applies one action to the displayed range, skips protected pages in Archive, and undoes once', async () => {
  const user = userEvent.setup();
  const state = fixture([
    summary,
    { ...summary, page_id: 'st', title: 'State', kind: 'state' },
    { ...summary, page_id: 'p3', title: 'Last', read_at: summary.updated_at },
  ]);
  const actions = servePageActions(state);
  render(<FactoryLibrary projects={[project]} serverOnline />);
  const first = await screen.findByRole('button', { name: summary.title });
  const last = screen.getByRole('button', { name: 'Last' });
  const selectRange = () => {
    fireEvent.click(first, { metaKey: true });
    fireEvent.click(last, { shiftKey: true });
    return within(screen.getByRole('toolbar', { name: '3 selected' }));
  };
  fireEvent.click(selectRange().getByRole('button', { name: 'Mark read' }));
  expect(await screen.findByText('2 pages marked read.')).toBeInTheDocument();
  expect(actions.calls[0].pages).toEqual(['p1', 'st', 'p3'].map(page_id => ({ page_id, head_version: 1 })));
  await user.click(screen.getByRole('button', { name: 'Undo · 2 pages marked read.' }));
  await waitFor(() => expect(screen.getAllByRole('img', { name: 'Unread' })).toHaveLength(2));
  fireEvent.click(selectRange().getByRole('button', { name: 'Archive' }));
  expect(await screen.findByText('2 pages archived.')).toBeInTheDocument();
  await screen.findByRole('tab', { name: 'Archived 2' });
  expect(screen.getByRole('button', { name: 'State' })).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Undo · 2 pages archived.' }));
  await screen.findByRole('tab', { name: 'All 3' });
  const box = screen.getByRole('checkbox', { name: 'Select State' });
  await user.click(box);
  expect(screen.getByRole('toolbar', { name: '1 selected' })).toBeInTheDocument();
  fireEvent.keyDown(box, { key: 'Escape' });
  expect(screen.queryByRole('toolbar')).toBeNull();
  expect(markRequests()).toHaveLength(0);
});

it('snoozes from the row menu and the reader, and wakes a waiting page with Remind now', async () => {
  const user = userEvent.setup();
  const state = fixture([summary, { ...summary, page_id: 'st', title: 'State', kind: 'state' }]);
  state.bodies.set('st', 'Term only inside this body');
  const actions = servePageActions(state);
  render(<FactoryLibrary projects={[project]} serverOnline />);
  await user.click(await screen.findByRole('button', { name: 'Page actions · State' }));
  await user.click(await screen.findByRole('menuitem', { name: /Remind me later/ }));
  await user.click(await screen.findByRole('menuitem', { name: /Tomorrow/ }));
  await screen.findByRole('tab', { name: 'All 1' });
  expect(screen.queryByRole('button', { name: 'State' })).toBeNull();
  await display(user, 'Remind me later');
  expect(screen.getByText(/^Until /)).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: summary.title })).toBeNull();
  const checkbox = screen.getByRole('checkbox', { name: 'Select State' });
  await user.click(checkbox);
  fireEvent.keyDown(checkbox, { key: 'z' });
  expect(await screen.findByRole('menuitem', { name: /Tomorrow/ })).toBeInTheDocument();
  await user.keyboard('{Escape}');
  await user.click(await screen.findByRole('button', { name: 'Remind now · State' }));
  await screen.findByText('No pages are waiting for a reminder.');
  expect(actions.calls.map(({ action }) => action)).toEqual(['remind', 'remind_now']);
  await display(user, 'Unread first');
  await user.click(screen.getByRole('button', { name: summary.title }));
  const heading = await screen.findByRole('heading', { name: summary.title });
  fireEvent.keyDown(heading, { key: 'z' });
  expect(await screen.findByRole('menuitem', { name: /Tomorrow/ })).toBeInTheDocument();
  await user.keyboard('{Escape}');
  await user.click(screen.getByRole('button', { name: 'More actions' }));
  await user.click(await screen.findByRole('menuitem', { name: /Remind me later/ }));
  await user.click(await screen.findByRole('menuitem', { name: /Tomorrow/ }));
  await screen.findByRole('tab', { name: 'All 1' });
  expect(screen.getByRole('button', { name: 'State' })).toBeInTheDocument();
});

it('recovers a bulk reminder receipt after a lost response and restores all waiting times with one Undo', async () => {
  const user = userEvent.setup();
  const state = fixture([summary, { ...summary, page_id: 'p2', title: 'Second' }]);
  const actions = servePageActions(state);
  actions.loseResponse = true;
  render(<FactoryLibrary projects={[project]} serverOnline />);
  await user.click(await screen.findByRole('checkbox', { name: 'Select ' + summary.title }));
  await user.click(screen.getByRole('checkbox', { name: 'Select Second' }));
  const bar = within(screen.getByRole('toolbar', { name: '2 selected' }));
  await user.click(bar.getByRole('button', { name: 'Remind me later' }));
  await user.click(await screen.findByRole('menuitem', { name: /Tomorrow/ }));
  await user.click(await screen.findByRole('button', { name: 'Retry' }));
  expect(await screen.findByText('Reminders set for 2 pages.')).toBeInTheDocument();
  expect(actions.calls).toHaveLength(2);
  expect(actions.calls[0]).toEqual(actions.calls[1]);
  await screen.findByRole('tab', { name: 'All 0' });
  await user.click(screen.getByRole('button', { name: 'Undo · Reminders set for 2 pages.' }));
  await screen.findByRole('tab', { name: 'All 2' });
  expect(state.pages.every(page => !page.remind_later)).toBe(true);
});

it('shows an expired page unread when the sidecar signals a change, and reads its state again at startup', async () => {
  const waitingPage = { ...summary, remind_later: { until: '2030-01-01T09:00:00Z' }, read_at: summary.updated_at };
  const state = fixture([waitingPage]);
  const app = <FactoryLibrary projects={[project]} serverOnline />;
  const view = render(app);
  await screen.findByRole('tab', { name: 'All 0' });
  state.pages = [summary];
  act(() => Stream.instances[0].dispatchEvent(new Event('factory-state-changed')));
  expect(await screen.findByRole('button', { name: summary.title })).toBeInTheDocument();
  expect(screen.getByRole('img', { name: 'Unread' })).toBeInTheDocument();
  view.unmount();
  render(app);
  expect(await screen.findByRole('button', { name: summary.title })).toBeInTheDocument();
  expect(screen.getByRole('img', { name: 'Unread' })).toBeInTheDocument();
});

it.each(['selection', 'linked reader'])('chooses a new deadline and request ID for a refused reminder from the %s', async source => {
  const user = userEvent.setup();
  const remote = { ...linkedPage('findings'), project_id: 'other' };
  const target = source === 'selection' ? summary : remote;
  const state = fixture([summary, remote]);
  state.bodies.set(summary.page_id, '[Remote finding](library:' + remote.page_id + ')');
  const actions = servePageActions(state);
  actions.rejectPastReminder = true;
  render(<FactoryLibrary projects={[project]} serverOnline />);
  if (source === 'selection') {
    await user.click(await screen.findByRole('checkbox', { name: 'Select ' + summary.title }));
    await user.click(within(screen.getByRole('toolbar')).getByRole('button', { name: 'Remind me later' }));
  } else {
    await user.click(await screen.findByRole('button', { name: summary.title }));
    await user.click(await screen.findByRole('link', { name: 'Remote finding' }));
    const heading = await screen.findByRole('heading', { name: remote.title });
    fireEvent.keyDown(heading, { key: 'z' });
  }
  await user.click(await screen.findByRole('menuitem', { name: /Tomorrow/ }));
  await user.click(await screen.findByRole('button', { name: 'Choose a new time' }));
  await user.click(await screen.findByRole('menuitem', { name: /In a week/ }));
  await screen.findByText('Reminder set for 1 page.');
  expect(actions.calls).toHaveLength(2);
  const [refused, accepted] = actions.calls;
  expect(accepted.pages).toEqual(refused.pages);
  expect(accepted.request_id).not.toBe(refused.request_id);
  expect(accepted.until).not.toBe(refused.until);
  expect(accepted.project_id).toBe(target.project_id);
  expect(state.pages.find(page => page.page_id === target.page_id)?.remind_later?.until).toBe(accepted.until);
});

it('reports zero moves when the whole selection consists of protected pages', async () => {
  const user = userEvent.setup();
  const state = fixture([{ ...summary, kind: 'state', title: 'Project state' }]);
  servePageActions(state);
  render(<FactoryLibrary projects={[project]} serverOnline />);
  await user.click(await screen.findByRole('checkbox', { name: 'Select Project state' }));
  await user.click(within(screen.getByRole('toolbar', { name: '1 selected' })).getByRole('button', { name: 'Archive' }));
  expect(await screen.findByText('0 pages archived.')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: /^Undo/ })).toBeNull();
  expect(screen.getByRole('tab', { name: 'Archived 0' })).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Project state' })).toBeInTheDocument();
});

it('marks the list while a row is selected, so every row shows its checkbox', async () => {
  const user = userEvent.setup();
  servePageActions(fixture([summary]));
  const { container } = render(<FactoryLibrary projects={[project]} serverOnline />);
  const box = await screen.findByRole('checkbox', { name: `Select ${summary.title}` });
  const list = container.querySelector('.factory-library')!;
  expect(list).not.toHaveAttribute('data-selecting');
  await user.click(box);
  expect(list).toHaveAttribute('data-selecting');
  await user.click(box);
  expect(list).not.toHaveAttribute('data-selecting');
});

it('reminds only the still-selected pages when an open picker receives a list update', async () => {
  const user = userEvent.setup();
  const state = fixture([summary, { ...summary, page_id: 'two', title: 'Second' }]);
  const actions = servePageActions(state);
  render(<FactoryLibrary projects={[project]} serverOnline />);
  await user.click(await screen.findByRole('checkbox', { name: 'Select ' + summary.title }));
  await user.click(screen.getByRole('checkbox', { name: 'Select Second' }));
  await user.click(within(screen.getByRole('toolbar')).getByRole('button', { name: 'Remind me later' }));
  const tomorrow = await screen.findByRole('menuitem', { name: /Tomorrow/ });
  const later = { until: '2031-11-05T09:00:00Z' };
  state.pages = [summary, { ...state.pages[1], remind_later: later }];
  act(() => Stream.instances[0].dispatchEvent(new Event('factory-state-changed')));
  await waitFor(() => expect(document.querySelector('[role=toolbar]')).toHaveAttribute('aria-label', '1 selected'));
  await user.click(tomorrow);
  await waitFor(() => expect(actions.calls).toHaveLength(1));
  expect(actions.calls[0].pages).toEqual([{ page_id: summary.page_id, head_version: summary.head_version }]);
  expect(state.pages[1].remind_later).toEqual(later);
});

it.each(['offline', 'preferences unavailable'])('lets a user navigate between cached pages and reminders with %s', async condition => {
  const user = userEvent.setup();
  fixture([summary]);
  if (condition === 'preferences unavailable') {
    const serve = vi.mocked(authFetch).getMockImplementation()!;
    vi.mocked(authFetch).mockImplementation((url, options) =>
      new URL(url).pathname.endsWith('/preferences') ? Promise.resolve(json({}, 503)) : serve(url, options));
  }
  const view = render(<FactoryLibrary projects={[project]} serverOnline />);
  await screen.findByRole('button', { name: summary.title });
  await display(user, 'Remind me later');
  expect(screen.getByText('No pages are waiting for a reminder.')).toBeInTheDocument();
  if (condition === 'offline') view.rerender(<FactoryLibrary projects={[project]} serverOnline={false} />);
  await display(user, 'Unread first');
  expect(screen.getByRole('button', { name: summary.title })).toBeInTheDocument();
  await display(user, 'Remind me later');
  expect(screen.getByText('No pages are waiting for a reminder.')).toBeInTheDocument();
  expect(vi.mocked(authFetch).mock.calls.filter(([, options]) => options?.method === 'PATCH')).toHaveLength(0);
});

it('keeps the active work item named across views and clears the selection when its filter changes', async () => {
  const user = userEvent.setup();
  fixture([summary, { ...summary, page_id: 'other', title: 'Other item', work_item_id: OTHER,
    work_item_title: 'Other' }, { ...summary, page_id: 'waiting', title: 'Waiting',
    work_item_id: OTHER, work_item_title: 'Other', remind_later: { until: '2030-01-01T09:00:00Z' } }]);
  render(<FactoryLibrary projects={[project]} serverOnline />);
  await user.click(await screen.findByRole('checkbox', { name: 'Select ' + summary.title }));
  await user.click(screen.getByRole('checkbox', { name: 'Select Other item' }));
  expect(screen.getByRole('toolbar', { name: '2 selected' })).toBeInTheDocument();
  await filterWorkItem(user, 'Fix login');
  expect(screen.queryByRole('toolbar')).toBeNull();
  await display(user, 'Remind me later');
  expect(workItemChip()).toHaveAccessibleName('Work item is Fix login');
  expect(screen.getByText('No pages in All match Fix login.')).toBeInTheDocument();
});

it('starts the first Shift-click range at the row reached by keyboard', async () => {
  fixture([summary, { ...summary, page_id: 'middle', title: 'Middle' }, { ...summary, page_id: 'last', title: 'Last' }]);
  render(<FactoryLibrary projects={[project]} serverOnline />);
  const first = await screen.findByRole('button', { name: summary.title });
  const last = screen.getByRole('button', { name: 'Last' });
  first.focus();
  fireEvent.mouseDown(last, { shiftKey: true });
  last.focus();
  fireEvent.click(last, { shiftKey: true });
  expect(screen.getByRole('toolbar', { name: '3 selected' })).toBeInTheDocument();
});

it('links an all-snoozed Library to its waiting pages', async () => {
  const user = userEvent.setup();
  fixture([{ ...summary, remind_later: { until: '2030-01-01T09:00:00Z' } }]);
  render(<FactoryLibrary projects={[project]} serverOnline />);
  expect(await screen.findByText('All pages are waiting for reminders.')).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'View reminders' }));
  expect(screen.getByRole('button', { name: summary.title })).toBeInTheDocument();
  expect(displayButton()).toHaveAccessibleName('Display options: Remind me later');
});

it('opens a Library list row in the workspace without changing the list view', async () => {
  fixture([summary]);
  const open = vi.fn();
  render(<FactoryLibrary projects={[project]} serverOnline onOpenPage={open} />);
  fireEvent.click(await screen.findByRole('button', { name: summary.title }));
  expect(open).toHaveBeenCalledExactlyOnceWith({ id: summary.page_id, title: summary.title, projectId: summary.project_id, workItemId: FIX_LOGIN, workItemTitle: 'Fix login' });
  expect(screen.getByRole('tab', { name: 'All 1' })).toBeVisible();
});

it('restores a page by ID, marks it read only when shown, and keeps its Activity view', async () => {
  const state = fixture([summary]);
  const props = { pageId: summary.page_id, requests: new LibraryRequests(), serverOnline: true,
    onOpenPage: vi.fn(), onOutcome: vi.fn(), onList: vi.fn(), onBack: vi.fn() };
  const view = render(<FactoryLibraryTab {...props} active={false} />);
  await screen.findByText(state.markdown);
  expect(state.pages[0].read_at).toBeNull();
  view.rerender(<FactoryLibraryTab {...props} active />);
  await waitFor(() => expect(state.pages[0].read_at).not.toBeNull());
  expect(props.onOutcome).toHaveBeenCalledWith({ outcome: 'ready', title: summary.title, workItem: { id: FIX_LOGIN, title: 'Fix login' },
    kind: summary.kind, project: { id: 'auth', name: 'Auth' } });
  expect(screen.getByRole('tab', { name: 'Activity' })).toBeVisible();
});

/* The workspace's pane bar names where the page sits and takes Back, so a
   page the workspace hosts draws no crumb row of its own. */
it('draws no Library crumb or button on a page the workspace hosts', async () => {
  const state = fixture([summary]);
  render(<FactoryLibraryTab {...workspacePageProps()} />);
  await screen.findByText(state.markdown);
  expect(screen.queryByRole('navigation', { name: 'Breadcrumb' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Library' })).toBeNull();
  expect(screen.queryByRole('button', { name: /^← / })).toBeNull();
});

it('closes only an absent restored page and retries an unreachable page', async () => {
  const state = fixture([summary]);
  state.pageErrors[summary.page_id] = 503;
  const props = { pageId: summary.page_id, requests: new LibraryRequests(), serverOnline: true,
    onOpenPage: vi.fn(), onOutcome: vi.fn(), onList: vi.fn(), onBack: vi.fn() };
  render(<FactoryLibraryTab {...props} />);
  await screen.findByRole('button', { name: 'Retry' });
  expect(props.onOutcome).toHaveBeenCalledWith({ outcome: 'error' });
  expect(props.onOutcome).not.toHaveBeenCalledWith({ outcome: 'missing' });
  state.pageErrors[summary.page_id] = 404;
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
  await waitFor(() => expect(props.onOutcome).toHaveBeenCalledWith({ outcome: 'missing' }));
});

function workspacePageProps() {
  return { pageId: summary.page_id, requests: new LibraryRequests(), serverOnline: true,
    onOpenPage: vi.fn(), onOutcome: vi.fn(), onList: vi.fn(), onBack: vi.fn(), onRemoved: vi.fn() };
}

it('returns a cross-project page reminder to its owning workspace list with its retry and Undo', async () => {
  const user = userEvent.setup();
  const other = { id: 'other', name: 'Other' };
  const remote = { ...linkedPage('findings'), project_id: other.id, project_name: other.name };
  const state = fixture([summary, remote]);
  state.bodies.set(summary.page_id, '[Remote finding](library:' + remote.page_id + ')');
  const actions = servePageActions(state);
  actions.loseResponse = true;
  const props = workspacePageProps();
  function Workspace() {
    const [pageId, setPageId] = useState<string | null>(summary.page_id);
    const [projectId, setProjectId] = useState<string>();
    return pageId ? <FactoryLibraryTab {...props} key={pageId} pageId={pageId}
      onOpenPage={target => setPageId(target.id)} onList={id => { setProjectId(id); setPageId(null); }} />
      : <FactoryLibrary projects={[project, other]} initialProjectId={projectId} requests={props.requests} serverOnline />;
  }
  render(<Workspace />);
  await user.click(await screen.findByRole('link', { name: 'Remote finding' }));
  const heading = await screen.findByRole('heading', { name: remote.title });
  await waitFor(() => expect(state.pages.find(row => row.page_id === remote.page_id)?.read_at).toBeTruthy());
  fireEvent.keyDown(heading, { key: 'z' });
  await user.click(await screen.findByRole('menuitem', { name: /Tomorrow/ }));
  await user.click(await screen.findByRole('button', { name: 'Retry' }));
  expect(actions.calls).toHaveLength(2);
  expect(actions.calls[0]).toMatchObject({ project_id: other.id, pages: [{ page_id: remote.page_id, head_version: 1 }] });
  expect(actions.calls[1]).toEqual(actions.calls[0]);
  await user.click(await screen.findByRole('button', { name: 'Undo · Reminder set for 1 page.' }));
  expect(await screen.findByRole('button', { name: remote.title })).toBeVisible();
  expect(screen.queryByRole('button', { name: summary.title })).toBeNull();
});

it('keeps the open Activity view when the initial epoch arrives and marks the displayed version once', async () => {
  const state = fixture([summary]);
  const initialListing = deferred();
  const readMark = deferred();
  const serve = vi.mocked(authFetch).getMockImplementation()!;
  vi.mocked(authFetch).mockImplementation(async (url, options) => {
    if (new URL(url).pathname.endsWith('/pages')) await initialListing.promise;
    if (new URL(url).pathname.endsWith('/read')) await readMark.promise;
    return serve(url, options);
  });
  render(<FactoryLibraryTab {...workspacePageProps()} />);
  fireEvent.click(await screen.findByRole('tab', { name: 'Activity' }));
  await waitFor(() => expect(markRequests()).toHaveLength(1));
  await act(async () => initialListing.resolve());
  await waitFor(() => expect(Stream.instances).toHaveLength(1));
  expect(markRequests()[0][1]?.signal?.aborted).toBe(false);
  await act(async () => readMark.resolve());
  await waitFor(() => expect(state.pages[0].read_at).not.toBeNull());
  expect(markRequests()).toHaveLength(1);
  expect(screen.getByRole('tab', { name: 'Activity' })).toHaveAttribute('aria-selected', 'true');
});

it.each(['reactivated', 'opened again'])('marks a page read again when it is %s after Mark unread', async transition => {
  const state = fixture([summary]);
  const props = workspacePageProps();
  const visit = {};
  const view = render(<FactoryLibraryTab {...props} navigation={visit} />);
  const unread = await pageUnreadAction();
  fireEvent.click(unread);
  await waitFor(() => expect(state.pages[0].read_at).toBeNull());
  if (transition === 'reactivated') {
    view.rerender(<FactoryLibraryTab {...props} navigation={visit} active={false} />);
    view.rerender(<FactoryLibraryTab {...props} navigation={visit} active />);
  } else {
    view.rerender(<FactoryLibraryTab {...props} navigation={visit} readVisit={1} active />);
  }
  await waitFor(() => expect(state.pages[0].read_at).not.toBeNull());
  expect(markRequests().map(([url]) => url.split('/').at(-1))).toEqual(['read', 'unread', 'read']);
});

it('replaces a background reader’s body when the store restores the same page ID and version', async () => {
  const state = fixture([summary]);
  const props = workspacePageProps();
  const view = render(<FactoryLibraryTab {...props} />);
  await screen.findByText('Initial body');
  await waitFor(() => expect(Stream.instances).toHaveLength(1));
  view.rerender(<FactoryLibraryTab {...props} active={false} />);
  state.epoch++;
  state.markdown = 'Body from backup';
  view.rerender(<FactoryLibraryTab {...props} active />);
  await screen.findByText('Body from backup');
  expect(screen.queryByText('Initial body')).toBeNull();
});

it('removes a confirmed trashed page from the workspace when its open reader refreshes', async () => {
  const state = fixture([summary]);
  const props = workspacePageProps();
  render(<FactoryLibraryTab {...props} />);
  await screen.findByText('Initial body');
  await waitFor(() => expect(Stream.instances).toHaveLength(1));
  state.pages = [{ ...summary, trashed_at: new Date().toISOString() }];
  state.pageErrors[summary.page_id] = 503;
  act(() => { Stream.instances[0].dispatchEvent(new Event('factory-state-changed')); });
  await waitFor(() => expect(props.onRemoved).toHaveBeenCalledWith(summary.page_id));
  expect(props.onBack).not.toHaveBeenCalled();
});

it('keeps an unlisted private note until its own endpoint confirms removal', async () => {
  const state = fixture([{ ...summary, kind: 'user_story' }]);
  const serve = vi.mocked(authFetch).getMockImplementation()!;
  vi.mocked(authFetch).mockImplementation((url, options) => new URL(url).pathname.endsWith('/pages')
    ? Promise.resolve(json({ pages: [] })) : serve(url, options));
  const props = workspacePageProps();
  render(<FactoryLibraryTab {...props} />);
  await screen.findByText(state.markdown);
  await waitFor(() => expect(Stream.instances).toHaveLength(1));
  await act(async () => { Stream.instances[0].dispatchEvent(new Event('factory-state-changed')); });
  expect(props.onRemoved).not.toHaveBeenCalled();
  expect(screen.getByText(state.markdown)).toBeVisible();
  state.pageErrors[summary.page_id] = 404;
  act(() => { Stream.instances[0].dispatchEvent(new Event('factory-state-changed')); });
  await waitFor(() => expect(props.onRemoved).toHaveBeenCalledWith(summary.page_id));
});

it('offers a working Retry if Undo fails after trashing and unmounting a page tab', async () => {
  const user = userEvent.setup();
  const state = fixture([summary]);
  const props = workspacePageProps();
  function Workspace() {
    const [open, setOpen] = useState(true);
    return open
      ? <FactoryLibraryTab {...props} onRemoved={() => setOpen(false)} />
      : <FactoryLibrary projects={[project]} requests={props.requests} serverOnline onOpenPage={vi.fn()} />;
  }
  render(<Workspace />);
  await user.click(await screen.findByRole('button', { name: 'More actions' }));
  await user.click(await screen.findByRole('menuitem', { name: 'Archive' }));
  await screen.findByRole('tab', { name: 'Archived 1' });
  state.restoreStatus = 503;
  await user.click(await screen.findByRole('button', { name: 'Undo · ' + summary.title }));
  await screen.findByText('Couldn’t restore “The retry race”.');
  expect(state.pages[0].trashed_at).not.toBeNull();
  state.restoreStatus = 204;
  await user.click(screen.getByRole('button', { name: 'Retry · ' + summary.title }));
  await waitFor(() => expect(state.pages[0].trashed_at).toBeNull());
});

it('reuses a link’s resolved body in its epoch and restores the scroll for its history visit', async () => {
  const state = fixture([summary]);
  const props = workspacePageProps();
  const visit = {};
  const detail = { ...summary, body_markdown: 'Resolved body', version: 1, file_state: 'ok' as const };
  props.requests.seedPage(visit, detail, state.epoch);
  const view = render(<FactoryLibraryTab {...props} navigation={visit} epoch={state.epoch} />);
  await screen.findByText('Resolved body');
  await waitFor(() => expect(Stream.instances).toHaveLength(1));
  const reads = () => vi.mocked(authFetch).mock.calls.filter(([url]) => url.endsWith('/p1'));
  expect(reads()).toHaveLength(0);
  const reader = view.container.querySelector<HTMLElement>('.cm-scroller')!;
  reader.scrollTop = 420;
  fireEvent.scroll(reader);
  view.unmount();
  const back = render(<FactoryLibraryTab {...props} navigation={visit} epoch={state.epoch} />);
  await screen.findByText(state.markdown);
  await waitFor(() => expect(back.container.querySelector('.cm-scroller')!.scrollTop).toBe(420));
  expect(reads()).toHaveLength(1);
});

/* Three work items and pages under each, with two pages under no work item. */
function groupedPages(): PageSummary[] {
  const at = (hours: number) => new Date(Date.UTC(2026, 11, 10, hours)).toISOString();
  const read = at(23);
  return [
    { ...summary, page_id: 'login-old', title: 'Login notes', updated_at: at(1), read_at: read },
    { ...summary, page_id: 'login-new', title: 'Login plan', kind: 'plan', updated_at: at(9), read_at: read },
    { ...summary, page_id: 'sync-read', title: 'Sync findings', work_item_id: SYNC, work_item_title: 'Sync',
      updated_at: at(12), read_at: read },
    { ...summary, page_id: 'other-unread', title: 'Other question', kind: 'answer', asked: 'Why?',
      work_item_id: OTHER, work_item_title: 'Other', updated_at: at(2) },
    { ...summary, page_id: 'other-read', title: 'Other plan', kind: 'plan', work_item_id: OTHER,
      work_item_title: 'Other', updated_at: at(8), read_at: read },
    { ...summary, page_id: 'loose-new', title: 'Loose source', kind: 'source', work_item_id: null,
      work_item_title: null, updated_at: at(20) },
    { ...summary, page_id: 'loose-old', title: 'Project state', kind: 'state', work_item_id: null,
      work_item_title: null, updated_at: at(3), read_at: read },
  ];
}
const bars = () => [...document.querySelectorAll<HTMLElement>('.factory-group-bar')];
const rowIds = () => [...document.querySelectorAll('[data-page-id]')].map(row => row.getAttribute('data-page-id'));

it('groups pages under a bar per work item and the project\'s bar last, unread groups first, then by the newest page', async () => {
  fixture(groupedPages());
  render(<FactoryLibrary projects={[project]} serverOnline />);
  await screen.findByRole('tab', { name: 'All 7' });
  /* Other has the one unread page, so it leads though its pages are older; then
     Sync's newest page beats Fix login's; the project's bar comes last though it
     holds the newest page and an unread one. */
  expect(bars().map(bar => bar.textContent)).toEqual(['Other 2', 'Sync 1', 'Fix login 2', 'Auth 2']);
  /* Inside a group: unread first, then newest first. */
  expect(rowIds()).toEqual(['other-unread', 'other-read', 'sync-read', 'login-new', 'login-old', 'loose-new', 'loose-old']);
  /* The project's bar leads with a folder, carries no link and is one fold button. */
  const projectBar = bars().at(-1)!;
  expect(projectBar.querySelector('svg.lucide-folder')).not.toBeNull();
  expect(projectBar.querySelector('.factory-dot')).toBeNull();
  expect(projectBar.tagName).toBe('BUTTON');
  expect(screen.queryByRole('button', { name: /^Open the work item Auth/ })).toBeNull();
  /* A pill shows only its kind, and a bar counts only its pages there. */
  fireEvent.click(screen.getByRole('tab', { name: 'Plans 2' }));
  expect(bars().map(bar => bar.textContent)).toEqual(['Fix login 1', 'Other 1']);
});

it('opens a work item from its bar\'s name and arrow, while its caret only folds the group', async () => {
  const user = userEvent.setup();
  fixture(groupedPages());
  const open = vi.fn();
  render(<WorkItemOpenerProvider value={open}><FactoryLibrary projects={[project]} serverOnline /></WorkItemOpenerProvider>);
  await screen.findByRole('tab', { name: 'All 7' });
  const link = screen.getByRole('button', { name: 'Open the work item Fix login' });
  expect(link).toHaveTextContent('Fix login');
  expect(link.querySelector('svg.lucide-arrow-up-right')).not.toBeNull();
  /* The caret is named for the group and its count, as an unlinked bar is. */
  const caret = screen.getByRole('button', { name: 'Fix login 2', expanded: true });
  await user.click(caret);
  expect(open).not.toHaveBeenCalled();
  expect(caret).toHaveAttribute('aria-expanded', 'false');
  expect(screen.queryByRole('button', { name: 'Login plan' })).toBeNull();
  expect(screen.getByRole('button', { name: 'Other plan' })).toBeInTheDocument();
  await user.click(link);
  expect(open).toHaveBeenCalledExactlyOnceWith(FIX_LOGIN, 'Fix login');
  expect(caret).toHaveAttribute('aria-expanded', 'false');
  await user.click(caret);
  expect(screen.getByRole('button', { name: 'Login plan' })).toBeInTheDocument();
  /* The project's bar folds and opens nothing. */
  await user.click(screen.getByRole('button', { name: 'Auth 2' }));
  expect(screen.queryByRole('button', { name: 'Project state' })).toBeNull();
  expect(open).toHaveBeenCalledOnce();
});

it('draws no link on a work item bar where nothing opens work items', async () => {
  fixture(groupedPages());
  render(<FactoryLibrary projects={[project]} serverOnline />);
  await screen.findByRole('tab', { name: 'All 7' });
  expect(screen.queryByRole('button', { name: /^Open the work item/ })).toBeNull();
  expect(screen.getByRole('button', { name: 'Fix login 2' })).toHaveAttribute('aria-expanded', 'true');
});

it('dots each work item bar with its Inbox state, and draws no dot for a work item the Inbox doesn\'t hold', async () => {
  fixture(groupedPages());
  const inbox = inboxSnapshot({ work_items: [
    inboxItem(1, { id: FIX_LOGIN, state: 'done', project_id: 'auth' }),
    inboxItem(2, { id: SYNC, state: 'dropped', project_id: 'auth' }),
  ] });
  render(<InboxEntriesProvider value={buildEntries(inbox)}><FactoryLibrary projects={[project]} serverOnline /></InboxEntriesProvider>);
  await screen.findByRole('tab', { name: 'All 7' });
  const dot = (name: string) => bars().find(bar => bar.textContent?.startsWith(name))!.querySelector('.factory-dot');
  expect(dot('Fix login')).toHaveAttribute('data-state', 'done');
  expect(dot('Sync')).toHaveAttribute('data-state', 'stopped');
  expect(dot('Other')).toBeNull();
  expect(dot('Auth')).toBeNull();
});

it('puts the project picker, shown only when there is a second project, and Add after the filter and display buttons', async () => {
  fixture([summary]);
  const view = render(<FactoryLibrary projects={[project]} serverOnline />);
  await screen.findByRole('button', { name: summary.title });
  expect(screen.getByRole('heading', { name: 'Library' })).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Add to the Library' })).toBeInTheDocument();
  expect(screen.queryByRole('combobox', { name: 'Project' })).toBeNull();
  /* No page header: the heading is for screen readers alone. */
  expect(screen.getByRole('heading', { name: 'Library' })).toHaveClass('sr-only');
  view.rerender(<FactoryLibrary projects={[project, { id: 'second', name: 'Second' }]} serverOnline />);
  expect(screen.getByRole('combobox', { name: 'Project' })).toHaveTextContent('Auth');
  const actions = document.querySelector<HTMLElement>('.factory-pills-row__actions')!;
  const controls = [
    screen.getByRole('button', { name: 'Filter' }), displayButton(),
    screen.getByRole('combobox', { name: 'Project' }), screen.getByRole('button', { name: 'Add to the Library' }),
  ];
  for (const control of controls) expect(actions).toContainElement(control);
  for (const [index, control] of controls.slice(1).entries()) {
    expect(controls[index].compareDocumentPosition(control) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  }
});

it('counts only unread pages on the kind tabs with unread only, and every page with unread first', async () => {
  const user = userEvent.setup();
  const read = summary.updated_at;
  fixture([
    { ...summary, page_id: 'f1', title: 'First finding' },
    { ...summary, page_id: 'f2', title: 'Second finding' },
    { ...summary, page_id: 'f3', title: 'Third finding' },
    { ...summary, page_id: 'f4', title: 'Read finding', read_at: read },
    { ...summary, page_id: 'p1', kind: 'plan', title: 'Read plan', read_at: read },
    { ...summary, page_id: 's1', kind: 'source', title: 'Read source', read_at: read },
  ]);
  render(<FactoryLibrary projects={[project]} serverOnline />);
  expect(await screen.findByRole('tab', { name: 'All 6' })).toBeInTheDocument();
  expect(screen.getByRole('tab', { name: 'Findings 4' })).toBeInTheDocument();
  expect(screen.getByRole('tab', { name: 'Plans 1' })).toBeInTheDocument();
  await display(user, 'Show: unread only');
  expect(await screen.findByRole('tab', { name: 'All 3' })).toBeInTheDocument();
  expect(screen.getByRole('tab', { name: 'Findings 3' })).toBeInTheDocument();
  expect(screen.getByRole('tab', { name: 'Plans 0' })).toBeInTheDocument();
  expect(screen.getByRole('tab', { name: 'Sources 0' })).toBeInTheDocument();
  expect(screen.getByRole('tab', { name: 'Archived 0' })).toBeInTheDocument();
  await display(user, 'Unread first');
  expect(await screen.findByRole('tab', { name: 'All 6' })).toBeInTheDocument();
  expect(screen.getByRole('tab', { name: 'Plans 1' })).toBeInTheDocument();
});

/* A page the listing found in the project's Library folder, as the boards
   R8-List v2 and E-Project v2 draw it: no work item, no writer. */
function folderPage(page_id: string, kind: PageKind, title: string, path: string, changes: Partial<PageSummary> = {}): PageSummary {
  return {
    ...summary, page_id, kind, title, path, file_origin: 'folder', work_item_id: null, work_item_title: null,
    writer_session_id: null, writer_flow_agent: null, read_at: summary.updated_at, ...changes,
  };
}
const pageRow = (pageId: string) => document.querySelector<HTMLElement>(`[data-page-id="${pageId}"]`);
/* Opens a folder of the project's own Library folder in the list's folder group. */
async function openFolder(name: string) {
  fireEvent.click(await screen.findByRole('button', { name: new RegExp(`^${name}, `) }));
}

it('names a folder page’s file on its gray line and its date in the time column, and gives a Cowork page no gray line', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(2026, 11, 4, 22, 41));
  const now = new Date().toISOString();
  fixture([
    folderPage('flake', 'source', 'Login flake: the cookie parser throws', 'reports/2026-12-04-login-flake.md',
      { updated_at: '2025-12-04T10:00:00Z' }),
    folderPage('readme', 'readme', 'README', 'README.md', { updated_at: now }),
    { ...summary, file_origin: 'cowork' },
    { ...summary, page_id: 'older', title: 'Written before the field' },
    { ...folderPage('context', 'context', 'Context', 'context.md'), file_origin: 'cowork' },
    folderPage('trashed', 'source', 'Session store', 'design/Session store.md', { trashed_at: summary.updated_at }),
  ]);
  render(<FactoryLibrary projects={[project]} serverOnline />);
  expect(await screen.findByRole('tab', { name: 'All 5' })).toBeInTheDocument();
  // The gray line holds the path alone, and library-list.css cuts it short rather than wrapping it.
  expect(within(pageRow('readme')!).getByText('README.md')).toHaveClass('factory-library-row__second');
  expect(pageRow('readme')).toHaveClass('factory-library-row--two');
  expect(within(pageRow('readme')!).queryByText(/Auth/)).toBeNull();
  expect(within(pageRow('readme')!).getByText(/^today, 10:41\sPM$/).tagName).toBe('TIME');
  // A page Cowork wrote, or one from a sidecar that sends no origin, names no path: its bar names its work item or project.
  for (const id of ['p1', 'older', 'context']) {
    expect(pageRow(id)!.querySelector('.factory-library-row__second')).toBeNull();
    expect(pageRow(id)).not.toHaveClass('factory-library-row--two');
  }
  expect(within(pageRow('p1')!).queryByText(summary.path)).toBeNull();
  expect(within(pageRow('context')!).queryByText('context.md')).toBeNull();
  // A Source from the folder shows in the folder group, named for the Library folder, under its own folder.
  expect(bars().map(bar => bar.textContent)).toEqual(['Fix login 2', 'Auth 2', 'notes 1']);
  expect(pageRow('flake')).toBeNull();
  await openFolder('reports');
  // Its folders say where it is, so it names no path, and its time column holds its date.
  await waitFor(() => expect(pageRow('flake')).not.toBeNull());
  expect(pageRow('flake')!.querySelector('.factory-library-row__second')).toBeNull();
  expect(pageRow('flake')).not.toHaveClass('factory-library-row--two');
  expect(within(pageRow('flake')!).getByText('Dec 4, 2025').closest('time')).toHaveAttribute('dateTime', '2025-12-04T10:00:00Z');
  fireEvent.click(screen.getByRole('tab', { name: 'Sources 1' }));
  expect(bars().map(bar => bar.textContent)).toEqual(['notes 1']);
  fireEvent.click(screen.getByRole('tab', { name: 'Archived 1' }));
  expect(within(pageRow('trashed')!).getByText('design/Session store.md')).toHaveClass('factory-library-row__second');
});

/* happy-dom has no layout. This gives the Library's scroll element a 600 px
   view and each drawn row the height the list estimates for a row it hasn't
   measured: 40 px, or 56 px for a row with a gray second line. A group's rows
   stack from where the groups above it end, each group as tall as its rows
   and the gaps that stand for the rows it doesn't draw; a group bar takes no
   height. The scroll element's place stays within its content, as a
   browser keeps it when the content shrinks. So each group's list draws the
   rows a real window would, and each window below is exact. */
const ROW_PX = ESTIMATED_ROW_PX;
const TWO_LINE_PX = ESTIMATED_TWO_LINE_ROW_PX;
const VIEW_PX = 600;
function layOutRows() {
  const scroller = () => document.querySelector<HTMLElement>('.overflow-y-auto');
  const lists = () => [...document.querySelectorAll<HTMLElement>('[role="tabpanel"] [role="list"]')];
  const rect = Element.prototype.getBoundingClientRect;
  const rowHeight = (row: HTMLElement) => (row.classList.contains('factory-library-row--two') ? TWO_LINE_PX : ROW_PX);
  const height = (child: Element) => child instanceof HTMLElement && child.dataset.rowKey !== undefined
    ? rowHeight(child) : parseFloat((child as HTMLElement).style.height) || 0;
  const listHeight = (list: Element) => [...list.children].reduce((sum, child) => sum + height(child), 0);
  /* Where a list's first row starts in the scroll element's content: under every list above it. */
  function listTop(list: Element | null) {
    let top = 0;
    for (const other of lists()) {
      if (other === list) break;
      top += listHeight(other);
    }
    return top;
  }
  /* Where a row starts: under its list's rows and gaps before it. */
  function rowTop(row: Element) {
    let top = listTop(row.parentElement);
    for (let before = row.previousElementSibling; before; before = before.previousElementSibling) top += height(before);
    return top;
  }
  /* Each element's scroll place, as happy-dom keeps it; the scroll element's within its content. */
  const tops = new WeakMap<Element, number>();
  const place = (element = scroller()) => {
    const top = (element && tops.get(element)) ?? 0;
    if (element !== scroller()) return top;
    return Math.max(0, Math.min(top, lists().reduce((sum, list) => sum + listHeight(list), 0) - VIEW_PX));
  };
  /* A windowed list's row carries its index. The tab panel that scrolls the
     list carries an index of its own, and isn't a row. */
  const isRow = (element: Element) => element instanceof HTMLElement && element.dataset.rowKey !== undefined
    && element.dataset.index !== undefined;
  const isList = (element: Element) => element.getAttribute('role') === 'list' && element.closest('[role="tabpanel"]') !== null;
  const spies = [
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(function (this: HTMLElement) {
      return this === scroller() ? VIEW_PX : 0;
    }),
    vi.spyOn(HTMLElement.prototype, 'scrollTop', 'get').mockImplementation(function (this: HTMLElement) {
      return place(this);
    }),
    vi.spyOn(HTMLElement.prototype, 'scrollTop', 'set').mockImplementation(function (this: HTMLElement, top: number) {
      tops.set(this, top);
    }),
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) {
      return isRow(this) ? rowHeight(this) : 0;
    }),
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      if (isList(this)) return new DOMRect(0, listTop(this) - place(), 800, listHeight(this));
      if (!isRow(this)) return rect.call(this);
      return new DOMRect(0, rowTop(this) - place(), 800, rowHeight(this as HTMLElement));
    }),
  ];
  onTestFinished(() => { for (const spy of spies) spy.mockRestore(); });
  return {
    drawn: () => [...document.querySelectorAll<HTMLElement>('[role="tabpanel"] [data-page-id]')].map(row => row.dataset.pageId),
    scrollTo(top: number) {
      tops.set(scroller()!, top);
      fireEvent.scroll(scroller()!);
    },
  };
}
const findings = (count: number, title = (n: number) => 'Finding ' + n) =>
  Array.from({ length: count }, (_, n) => ({ ...summary, page_id: 'f' + n, title: title(n) }));
/* Folder pages a second work item holds, so the main list shows them, each
   with its path on a gray line. */
const syncedFolderPages = (count: number, path: (n: number) => string) =>
  Array.from({ length: count }, (_, n) => folderPage('s' + n, 'source', 'Note ' + n, path(n), { work_item_id: SYNC, work_item_title: 'Sync' }));
/* Two long groups in All: the work item's 150 findings, 40 px rows from the
   top, then the second work item's 1,120 folder pages, 56 px rows from
   6,000 px down. */
const twoLongGroups = () => [...findings(150), ...syncedFolderPages(1120, n => `archive/2025/drafts/n${n}.md`)];

it('draws every row of a list that holds up to DRAW_EVERY_ROW_UP_TO pages, and only the rows in view of a longer one', async () => {
  const state = fixture(findings(DRAW_EVERY_ROW_UP_TO));
  const layout = layOutRows();
  render(<FactoryLibrary projects={[project]} serverOnline />);
  expect(await screen.findByRole('tab', { name: 'All 100' })).toBeInTheDocument();
  expect(layout.drawn()).toHaveLength(DRAW_EVERY_ROW_UP_TO);
  state.pages = findings(DRAW_EVERY_ROW_UP_TO + 1);
  act(() => Stream.instances[0].event('auth', 8));
  expect(await screen.findByRole('tab', { name: 'All 101' })).toBeInTheDocument();
  // The fifteen rows that meet the 600 px view, and 8 rows past its bottom edge.
  expect(layout.drawn()).toEqual(Array.from({ length: 23 }, (_, n) => 'f' + n));
  layout.scrollTo(50 * ROW_PX);
  // Rows 50 to 64 meet the view; 8 rows past each edge.
  expect(layout.drawn()).toEqual(Array.from({ length: 31 }, (_, n) => 'f' + (n + 42)));
});

it('keeps focus on its row when the list grows past DRAW_EVERY_ROW_UP_TO pages', async () => {
  const state = fixture(findings(DRAW_EVERY_ROW_UP_TO));
  const layout = layOutRows();
  render(<FactoryLibrary projects={[project]} serverOnline />);
  expect(await screen.findByRole('tab', { name: 'All 100' })).toBeInTheDocument();
  // A row near the end holds focus while the list shows its top, as after the wheel scrolls it away.
  const focused = screen.getByRole('button', { name: 'Finding 95' });
  act(() => focused.focus());
  state.pages = findings(DRAW_EVERY_ROW_UP_TO + 1);
  act(() => Stream.instances[0].event('auth', 8));
  expect(await screen.findByRole('tab', { name: 'All 101' })).toBeInTheDocument();
  // The focused row, and the row on each side of it, so Tab and Shift+Tab reach the rows a full list would.
  expect(layout.drawn()).toEqual([...Array.from({ length: 23 }, (_, n) => 'f' + n), 'f94', 'f95', 'f96']);
  expect(focused, 'the row stayed in the document').toBeInTheDocument();
  expect(focused).toHaveFocus();
});

it('counts, switches pills and selects a range across rows two long groups haven’t drawn', async () => {
  const user = userEvent.setup();
  fixture(twoLongGroups());
  const layout = layOutRows();
  render(<FactoryLibrary projects={[project]} serverOnline />);
  // Counts take the locale's grouping, as the boards draw them.
  expect(await screen.findByRole('tab', { name: 'All 1,270' })).toBeInTheDocument();
  expect(screen.getByRole('tab', { name: 'Findings 150' })).toBeInTheDocument();
  expect(screen.getByRole('tab', { name: 'Sources 1,120' })).toBeInTheDocument();
  expect(bars().map(bar => bar.textContent)).toEqual(['Fix login 150', 'Sync 1,120']);
  /* The work item's group draws the fifteen rows in the 600 px view and 8
     past its bottom edge. The second work item's group starts 6,000 px down, under the
     work item's 150 rows, far past the view, so it draws none. */
  expect(layout.drawn()).toEqual(Array.from({ length: 23 }, (_, n) => 'f' + n));
  expect(pageRow('s0')).toBeNull();

  /* Shift-click picks every page between the two rows, drawn or not, and the
     first row keeps focus drawn. The work item's group lies wholly above the
     view at the list's end, so it draws only that row and the one after it.
     The second work item's 1,120 rows are 56 px each, as a folder page's
     path is a second line, so the list ends 68,720 px down: its group draws
     the eleven rows that meet the view and 8 above them. */
  fireEvent.click(screen.getByRole('button', { name: 'Finding 0' }), { metaKey: true });
  expect(pageRow('f0')).toHaveFocus();
  layout.scrollTo(150 * ROW_PX + 1120 * TWO_LINE_PX - 600);
  expect(layout.drawn()).toEqual(['f0', 'f1', ...Array.from({ length: 19 }, (_, n) => 's' + (n + 1101))]);
  fireEvent.click(screen.getByRole('button', { name: 'Note 1119' }), { shiftKey: true });
  expect(screen.getByRole('toolbar', { name: '1,270 selected' })).toBeInTheDocument();
  // Focus moved to another group's row, so the work item's group lets its rows go.
  expect(pageRow('f0')).toBeNull();

  await user.click(screen.getByRole('tab', { name: 'Sources 1,120' }));
  expect(screen.queryByRole('toolbar')).toBeNull();
  /* The scroll element keeps its place within the shorter pill's content, as
     a browser does, so the pill shows its last eleven rows and 8 above them.
     The second work item's group is the same list in both pills, and focus left it
     for the pills, outside the scroll element, so Note 1119's row, which
     last held focus, stays drawn with the row before it when the list
     scrolls back to its top. */
  expect(layout.drawn()).toEqual(Array.from({ length: 19 }, (_, n) => 's' + (n + 1101)));
  layout.scrollTo(0);
  expect(layout.drawn()).toEqual([...Array.from({ length: 19 }, (_, n) => 's' + n), 's1118', 's1119']);
  expect(within(pageRow('s0')!).getByText('archive/2025/drafts/n0.md')).toBeInTheDocument();
});

it('draws no row of a long group far from the view, and draws its rows again when a scroll brings it within reach', async () => {
  fixture(twoLongGroups());
  const layout = layOutRows();
  render(<FactoryLibrary projects={[project]} serverOnline />);
  expect(await screen.findByRole('tab', { name: 'All 1,270' })).toBeInTheDocument();
  const findingRows = () => layout.drawn().filter(id => id?.startsWith('f'));
  /* The virtualizer ends its scrolling state 150 ms after a scroll, and the
     next scroll turns it on again and re-renders the group. Held timers keep
     that state on between the scrolls however slowly the test runs, so only
     the group's own scroll listener can redraw its rows. */
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  // At the end of All, the work item's group lies far above the view, so it draws none of its rows.
  layout.scrollTo(150 * ROW_PX + 1120 * TWO_LINE_PX - 600);
  expect(findingRows()).toEqual([]);
  /* Where the group's last 200 px meet the view, it draws its last fifteen
     rows and 8 above them. Its range is the one it held at the end of All,
     so only the scroll itself tells the group it came back within reach. */
  const lastRows = Array.from({ length: 23 }, (_, n) => 'f' + (n + 127));
  layout.scrollTo(150 * ROW_PX - 200);
  expect(findingRows()).toEqual(lastRows);
  // 100 px past the group's end, within OVERSCAN rows of the view, it still draws them.
  layout.scrollTo(150 * ROW_PX + 100);
  expect(findingRows()).toEqual(lastRows);
});

it('draws the rows of a long group that folding the group above it brings to the top of the view', async () => {
  fixture(twoLongGroups());
  const layout = layOutRows();
  render(<FactoryLibrary projects={[project]} serverOnline />);
  expect(await screen.findByRole('tab', { name: 'All 1,270' })).toBeInTheDocument();
  expect(layout.drawn()).toEqual(Array.from({ length: 23 }, (_, n) => 'f' + n));
  /* The second work item's group drew no row 6,000 px down, so it knows where it
     starts from its list's own top: the eleven 56 px rows that meet the
     600 px view, and 8 past its bottom edge. */
  fireEvent.click(bars()[0]);
  expect(layout.drawn()).toEqual(Array.from({ length: 19 }, (_, n) => 's' + n));
});

it('draws a row the list scrolled away when focus returns to it from its page', async () => {
  fixture(findings(300));
  const layout = layOutRows();
  render(<FactoryLibrary projects={[project]} serverOnline />);
  expect(await screen.findByRole('tab', { name: 'All 300' })).toBeInTheDocument();
  layout.scrollTo(200 * ROW_PX);
  fireEvent.click(screen.getByRole('button', { name: 'Finding 205' }));
  await settle();
  expect(screen.getByRole('heading', { name: 'Finding 205' })).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Library' }));
  expect(screen.getByRole('button', { name: 'Finding 205' })).toHaveFocus();
  expect(pageRow('f0')).not.toBeNull();
});

it('estimates a folder page\'s row at its two-line height, so a long folder list draws the rows where it scrolls to', async () => {
  fixture(syncedFolderPages(300, n => `notes/n${n}.md`));
  const layout = layOutRows();
  render(<FactoryLibrary projects={[project]} serverOnline />);
  expect(await screen.findByRole('tab', { name: 'All 300' })).toBeInTheDocument();
  // The eleven 56 px rows that meet the 600 px view, and 8 past its bottom edge.
  expect(layout.drawn()).toEqual(Array.from({ length: 19 }, (_, n) => 's' + n));
  layout.scrollTo(200 * TWO_LINE_PX);
  // Rows 200 to 210 meet the view; 8 rows past each edge.
  expect(layout.drawn()).toEqual(Array.from({ length: 27 }, (_, n) => 's' + (n + 192)));
});

it('tells assistive tech each row\'s place in its whole group, in a full list and in one that draws only the rows in view', async () => {
  const state = fixture(findings(3));
  const layout = layOutRows();
  render(<FactoryLibrary projects={[project]} serverOnline />);
  expect(await screen.findByRole('tab', { name: 'All 3' })).toBeInTheDocument();
  expect(['f0', 'f1', 'f2'].map(id => [pageRow(id)!.getAttribute('aria-posinset'), pageRow(id)!.getAttribute('aria-setsize')]))
    .toEqual([['1', '3'], ['2', '3'], ['3', '3']]);
  state.pages = findings(300);
  act(() => Stream.instances[0].event('auth', 8));
  expect(await screen.findByRole('tab', { name: 'All 300' })).toBeInTheDocument();
  layout.scrollTo(200 * ROW_PX);
  const row = pageRow('f200')!;
  expect(row).toHaveAttribute('role', 'listitem');
  expect([row.getAttribute('aria-posinset'), row.getAttribute('aria-setsize')]).toEqual(['201', '300']);
  expect(screen.getAllByRole('listitem')).toHaveLength(31);
});

it('keeps the rows on each side of a focused row the list scrolled away, so Tab and Shift+Tab reach them, until focus moves elsewhere in the list', async () => {
  const user = userEvent.setup();
  fixture(findings(300));
  const layout = layOutRows();
  render(<FactoryLibrary projects={[project]} serverOnline />);
  expect(await screen.findByRole('tab', { name: 'All 300' })).toBeInTheDocument();
  act(() => screen.getByRole('button', { name: 'Finding 5' }).focus());
  layout.scrollTo(200 * ROW_PX);
  const inView = Array.from({ length: 31 }, (_, n) => 'f' + (n + 192));
  expect(layout.drawn()).toEqual(['f4', 'f5', 'f6', ...inView]);
  const focusedRow = () => (document.activeElement as HTMLElement | null)?.closest<HTMLElement>('[data-page-id]')?.dataset.pageId;
  // Tab leaves Finding 5's row for Finding 6's, as in a full list, not for the first row in view.
  while (focusedRow() === 'f5') await user.tab();
  expect(focusedRow()).toBe('f6');
  while (focusedRow() === 'f6') await user.tab({ shift: true });
  expect(focusedRow()).toBe('f5');
  while (focusedRow() === 'f5') await user.tab({ shift: true });
  expect(focusedRow()).toBe('f4');
  // Focus on another part of the scroll element, here the group's bar, lets the rows go.
  act(() => bars()[0].focus());
  expect(layout.drawn()).toEqual(inView);
});

it("leaves a folded group's rows out of a Shift-click range, and drops a selected row from the selection when its group folds", async () => {
  const user = userEvent.setup();
  const at = (hours: number) => new Date(Date.UTC(2026, 11, 10, hours)).toISOString();
  fixture([
    { ...summary, page_id: 'login', title: 'Login notes', updated_at: at(3) },
    { ...summary, page_id: 'sync', title: 'Sync notes', work_item_id: SYNC, work_item_title: 'Sync', updated_at: at(2) },
    { ...summary, page_id: 'other', title: 'Other notes', work_item_id: OTHER, work_item_title: 'Other', updated_at: at(1) },
  ]);
  render(<FactoryLibrary projects={[project]} serverOnline />);
  await screen.findByRole('tab', { name: 'All 3' });
  expect(bars().map(bar => bar.textContent)).toEqual(['Fix login 1', 'Sync 1', 'Other 1']);
  await user.click(screen.getByRole('button', { name: 'Sync 1' }));
  expect(screen.queryByRole('button', { name: 'Sync notes' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Login notes' }), { metaKey: true });
  fireEvent.click(screen.getByRole('button', { name: 'Other notes' }), { shiftKey: true });
  expect(screen.getByRole('toolbar', { name: '2 selected' })).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Other 1' }));
  expect(screen.getByRole('toolbar', { name: '1 selected' })).toBeInTheDocument();
  /* Another pill opens with every group unfolded. */
  await user.click(screen.getByRole('tab', { name: 'Findings 3' }));
  expect(screen.getByRole('button', { name: 'Sync notes' })).toBeInTheDocument();
});

it('counts on every pill only the pages the work item filter lets in, Archived too', async () => {
  const user = userEvent.setup();
  const sync = { work_item_id: SYNC, work_item_title: 'Sync' };
  const state = fixture([
    summary,
    { ...summary, page_id: 'login-plan', kind: 'plan', title: 'Login plan' },
    { ...summary, ...sync, page_id: 'sync-plan', kind: 'plan', title: 'Sync plan' },
    { ...summary, ...sync, page_id: 'sync-source', kind: 'source', title: 'Sync source' },
    trashed('old-login', 'Old login plan', 'plan'),
    { ...trashed('old-sync', 'Old sync plan', 'plan'), ...sync },
    { ...trashed('old-sync-notes', 'Old sync notes', 'findings', DAY + 60_000), ...sync },
  ]);
  render(<FactoryLibrary projects={[project]} serverOnline />);
  await screen.findByRole('tab', { name: 'All 4' });
  const pills = () => screen.getAllByRole('tab').map(tab => tab.textContent);
  expect(pills()).toEqual(['All 4', 'Findings 1', 'Plans 2', 'Answers 0', 'Project notes 0', 'Sources 1', 'Images 0', 'Archived 3']);
  await filterWorkItem(user, 'Sync');
  await waitFor(() => expect(state.preferences.work_item_id).toBe(SYNC));
  expect(pills()).toEqual(['All 2', 'Findings 0', 'Plans 1', 'Answers 0', 'Project notes 0', 'Sources 1', 'Images 0', 'Archived 2']);
  await user.click(screen.getByRole('tab', { name: 'Archived 2' }));
  expect(within(screen.getByRole('tabpanel')).getAllByText(/^Old /).map(title => title.textContent))
    .toEqual(['Old sync plan', 'Old sync notes']);
});

it("counts in the work item filter only the pages the read-state pick lets in", async () => {
  const user = userEvent.setup();
  const read = summary.updated_at;
  fixture([
    summary,
    { ...summary, page_id: 'read', title: 'Read login notes', read_at: read },
    { ...summary, page_id: 'sync', title: 'Sync notes', work_item_id: SYNC, work_item_title: 'Sync', read_at: read },
  ]);
  render(<FactoryLibrary projects={[project]} serverOnline />);
  await screen.findByRole('button', { name: summary.title });
  const counts = async () => {
    await user.click(screen.getByRole('button', { name: 'Filter' }));
    await user.click(within(await screen.findByRole('dialog', { name: 'Filter' })).getByRole('button', { name: 'Work item' }));
    const options = within(await screen.findByRole('group', { name: 'Work item' })).getAllByRole('checkbox');
    const shown = Object.fromEntries(options.map(option => {
      const [, label, count] = option.textContent!.match(/^(.*?)(\d+)$/)!;
      return [label, Number(count)];
    }));
    await user.keyboard('{Escape}');
    return shown;
  };
  expect(await counts()).toEqual({ 'Fix login': 2, Sync: 1 });
  await display(user, 'Show: unread only');
  await screen.findByRole('tab', { name: 'All 1' });
  expect(await counts()).toEqual({ 'Fix login': 1, Sync: 0 });
});

it("turns off the filter, the filter bar's buttons and every kind pill but the saved one while picks can't save", async () => {
  const user = userEvent.setup();
  const state = fixture([summary, { ...summary, page_id: 'plan', kind: 'plan', title: 'Retry plan' }, trashed('old', 'Old plan', 'plan')]);
  state.preferences.work_item_id = FIX_LOGIN;
  const view = render(<FactoryLibrary projects={[project]} serverOnline />);
  await screen.findByRole('button', { name: summary.title });
  const bar = screen.getByRole('group', { name: 'Filters' });
  expect(screen.getByRole('button', { name: 'Filter' })).toBeEnabled();
  expect(within(bar).getByRole('button', { name: 'Clear' })).toBeEnabled();
  expect(screen.getByRole('tab', { name: 'Plans 1' })).not.toHaveAttribute('aria-disabled', 'true');

  view.rerender(<FactoryLibrary projects={[project]} serverOnline={false} />);
  expect(screen.getByRole('button', { name: 'Filter' })).toBeDisabled();
  expect(within(bar).getByRole('button', { name: 'Clear' })).toBeDisabled();
  expect(within(bar).getByRole('button', { name: 'Remove filter: Work item' })).toBeDisabled();
  for (const name of ['Findings 1', 'Plans 1', 'Answers 0', 'Project notes 0', 'Sources 0', 'Images 0']) {
    expect(screen.getByRole('tab', { name })).toHaveAttribute('aria-disabled', 'true');
  }
  /* The shown pill and Archived stay open. */
  expect(screen.getByRole('tab', { name: 'All 2' })).not.toHaveAttribute('aria-disabled', 'true');
  expect(screen.getByRole('tab', { name: 'Archived 1' })).not.toHaveAttribute('aria-disabled', 'true');
  await user.click(screen.getByRole('tab', { name: 'Plans 1' }));
  expect(screen.getByRole('tab', { name: 'All 2' })).toHaveAttribute('aria-selected', 'true');
  /* From Archived, the saved pill opens again, which saves nothing. */
  await user.click(screen.getByRole('tab', { name: 'Archived 1' }));
  expect(screen.getByRole('tab', { name: 'All 2' })).not.toHaveAttribute('aria-disabled', 'true');
  await user.click(screen.getByRole('tab', { name: 'All 2' }));
  expect(screen.getByRole('tab', { name: 'All 2' })).toHaveAttribute('aria-selected', 'true');
  expect(vi.mocked(authFetch).mock.calls.filter(([, options]) => options?.method === 'PATCH')).toEqual([]);
});

it('gives the reminders view its own wider time column, which holds "Until …" on one line', async () => {
  const user = userEvent.setup();
  fixture([summary, { ...summary, page_id: 'waiting', title: 'Waiting page', remind_later: { until: '2030-01-01T09:00:00Z' } }]);
  render(<FactoryLibrary projects={[project]} serverOnline />);
  await screen.findByRole('button', { name: summary.title });
  expect(rowById('p1')).not.toHaveClass('factory-library-row--reminder');
  await display(user, 'Remind me later');
  /* library-list.css gives this class's time column one width with no wrap; e2e/library-list.spec.ts measures it. */
  expect(rowById('waiting')).toHaveClass('factory-library-row--reminder');
  expect(rowById('waiting').querySelector('.factory-row__time time')).toHaveTextContent(/^Until /);
});

const synced: PageSyncSummary = { state: 'synced', last_synced_at: '2026-12-03T11:00:00Z', error: null, error_image: null };
const imageFailed: PageSyncSummary = { ...synced, state: 'unavailable', error: 'image_upload_failed', error_image: 'images/backoff.png' };
const badge = (pageId: string) => rowById(pageId).querySelector<HTMLElement>('[data-sync]');
const retryButton = (title = summary.title) => screen.getByRole('button', { name: 'Linear: Sync failed · ' + title });
/* Every request the window sent to a route of either Linear sync. */
const syncRequests = () => vi.mocked(authFetch).mock.calls.map(([url]) => new URL(url).pathname)
  .filter(path => /\/(linear-sync|findings-sync)(\/|$)/.test(path));
/* Answers each Linear retry with `answer`. */
function answerRetries(answer: () => Promise<Response>) {
  const serve = vi.mocked(authFetch).getMockImplementation()!;
  vi.mocked(authFetch).mockImplementation(async (url, options) =>
    new URL(url).pathname.endsWith('/retry') ? answer() : serve(url, options));
}
/* Draws the list with its stream open. Until then its rows are stale and send nothing. */
async function renderLive(props: Partial<Parameters<typeof FactoryLibrary>[0]> = {}) {
  const view = render(<FactoryLibrary projects={[project]} serverOnline {...props} />);
  await screen.findByRole('tab', { name: /^All [1-9]/ });
  await waitFor(() => expect(Stream.instances).toHaveLength(1));
  act(() => Stream.instances[0].onopen?.());
  await settle();
  return view;
}

it('shows a linked page’s sync in a badge right before its kind chip, none on any other row, and asks Linear nothing', async () => {
  const states = [['synced', 'Synced'], ['pending', 'Syncing'], ['conflict', 'Synced'], ['stopped', 'Not synced']] as const;
  fixture([
    ...states.map(([state]): PageSummary => ({ ...summary, page_id: state, title: 'Page ' + state, linear_sync: { ...synced, state } })),
    { ...summary, page_id: 'failed', title: 'Page failed', linear_sync: imageFailed },
    { ...summary, page_id: 'unlinked', title: 'Unlinked', linear_sync: null },
    { ...summary, page_id: 'older', title: 'From an older sidecar' },
    { ...trashed('old', 'Old plan', 'plan'), linear_sync: synced },
  ]);
  await renderLive();
  for (const [state, word] of [...states, ['failed', 'Sync failed']] as const) {
    expect(badge(state)!.querySelector('.factory-sync-word')).toHaveTextContent(word);
    expect(badge(state)!.closest('.factory-row__context')!.nextElementSibling).toHaveClass('factory-row__chips');
    expectKindChip(state, 'Finding');
  }
  for (const id of ['unlinked', 'older']) {
    expect(badge(id)).toBeNull();
    /* library-list.css hides the slot only while it holds nothing at all. */
    expect(rowById(id).querySelector('.factory-row__context')).toBeEmptyDOMElement();
  }
  const reads = listReads();
  act(() => Stream.instances[0].event('auth', 8));
  await waitFor(() => expect(listReads()).toBeGreaterThan(reads));
  await settle();
  expect(syncRequests()).toEqual([]);
  fireEvent.click(screen.getByRole('tab', { name: 'Archived 1' }));
  expect(rowById('old')).toBeInTheDocument();
  expect(badge('old')).toBeNull();
});

it('reads the list again when the person comes back to it from a linked page, whose own time can be newer', async () => {
  const user = userEvent.setup();
  fixture([{ ...summary, linear_sync: synced }]);
  await renderLive();
  await user.click(badge('p1')!);
  const back = await screen.findByRole('button', { name: 'Library' });
  await settle();
  const reads = listReads();
  await user.click(back);
  await waitFor(() => expect(listReads()).toBeGreaterThan(reads));
  expect(rowById('p1')).toBeInTheDocument();
});

it('retries a page from its Sync failed badge without opening it, and reads Syncing until the read after the answer', async () => {
  const state = fixture([{ ...summary, linear_sync: imageFailed }]);
  const answer = deferred();
  answerRetries(async () => { await answer.promise; return json({}); });
  const onOpenPage = vi.fn();
  await renderLive({ onOpenPage });
  expect(retryButton()).toHaveAccessibleDescription('“images/backoff.png” didn’t upload. Click to retry.');
  fireEvent.click(retryButton());
  expect(badge('p1')).toHaveAttribute('data-sync', 'syncing');
  // The second press of a double click neither retries again nor opens the page.
  fireEvent.click(badge('p1')!);
  const reads = listReads();
  act(() => Stream.instances[0].event('auth', 8));
  await waitFor(() => expect(listReads()).toBeGreaterThan(reads));
  await settle();
  expect(badge('p1')).toHaveAttribute('data-sync', 'syncing');
  state.pages = [{ ...summary, linear_sync: synced }];
  await act(async () => answer.resolve());
  await waitFor(() => expect(badge('p1')).toHaveAttribute('data-sync', 'synced'));
  expect(syncRequests()).toEqual(['/api/v1/factory/library/pages/p1/linear-sync/retry']);
  expect(onOpenPage).not.toHaveBeenCalled();
});

it('retries a findings document through its work item', async () => {
  fixture([{ ...summary, is_findings_document: true, linear_sync: { ...synced, state: 'unavailable', error: 'document_unavailable' } }]);
  answerRetries(async () => json({}));
  await renderLive();
  expect(retryButton()).toHaveAccessibleDescription(/^Cowork can’t find the linked document\./);
  fireEvent.click(retryButton());
  await waitFor(() => expect(syncRequests()).toEqual([`/api/v1/factory/work-items/${FIX_LOGIN}/findings-sync/retry`]));
});

it('says on the badge why a retry was refused', async () => {
  fixture([{ ...summary, linear_sync: imageFailed }]);
  answerRetries(async () => json({ detail: 'missing_connection' }, 409));
  await renderLive();
  fireEvent.click(retryButton());
  await waitFor(() => expect(badge('p1')).toHaveAccessibleDescription('Linear isn’t connected. Click to retry.'));
});

it('opens Review and upload from the badge of a page that changed after its approval', async () => {
  fixture([{ ...summary, linear_sync: { ...synced, state: 'needs_consent' } }]);
  const onOpenPage = vi.fn();
  await renderLive({ onOpenPage });
  fireEvent.click(retryButton());
  expect(await screen.findByRole('dialog', { name: 'Upload to Linear' })).toBeInTheDocument();
  expect(syncRequests().filter(path => path.endsWith('/retry'))).toEqual([]);
  expect(onOpenPage).not.toHaveBeenCalled();
});

it('opens the page from a badge with nothing to do, and selects the row on a click with ⌘ or Shift', async () => {
  fixture([{ ...summary, linear_sync: synced }, { ...summary, page_id: 'p2', title: 'Retry policy', linear_sync: imageFailed }]);
  const onOpenPage = vi.fn();
  await renderLive({ onOpenPage });
  fireEvent.click(badge('p1')!);
  expect(onOpenPage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: 'p1', title: summary.title }));
  fireEvent.click(retryButton('Retry policy'), { metaKey: true });
  expect(screen.getByRole('toolbar', { name: '1 selected' })).toBeInTheDocument();
  expect(rowById('p2')).toHaveAttribute('data-selected');
  fireEvent.click(badge('p1')!, { shiftKey: true });
  expect(screen.getByRole('toolbar', { name: '2 selected' })).toBeInTheDocument();
  expect(onOpenPage).toHaveBeenCalledOnce();
  expect(syncRequests()).toEqual([]);
});

it('keeps the reason but not the retry on the badge while the list has no connection', async () => {
  fixture([{ ...summary, linear_sync: imageFailed }]);
  const onOpenPage = vi.fn();
  const view = await renderLive({ onOpenPage });
  expect(retryButton()).toBeInTheDocument();
  view.rerender(<FactoryLibrary projects={[project]} serverOnline={false} onOpenPage={onOpenPage} />);
  expect(screen.queryByRole('button', { name: /^Linear:/ })).toBeNull();
  expect(badge('p1')).toHaveAccessibleDescription('“images/backoff.png” didn’t upload.');
  fireEvent.click(badge('p1')!);
  expect(onOpenPage).toHaveBeenCalledOnce();
  expect(syncRequests()).toEqual([]);
});

it('keeps a retry’s Syncing on a row that the list scrolled away and drew again', async () => {
  fixture(findings(300).map(page => ({ ...page, linear_sync: imageFailed })));
  const layout = layOutRows();
  answerRetries(() => new Promise<Response>(() => {}));
  await renderLive();
  fireEvent.click(retryButton('Finding 0'));
  expect(badge('f0')).toHaveAttribute('data-sync', 'syncing');
  layout.scrollTo(100 * ROW_PX);
  expect(pageRow('f0')).toBeNull();
  layout.scrollTo(0);
  expect(badge('f0')).toHaveAttribute('data-sync', 'syncing');
  expect(badge('f1')).toHaveAttribute('data-sync', 'failed');
  expect(syncRequests()).toHaveLength(1);
});

it('ends every row that has a time with the menu’s place, empty on a folder’s and an archived page’s row', async () => {
  fixture([...notesFolder(), trashed('old', 'Old plan', 'plan')]);
  await renderLive();
  const last = (row: HTMLElement) => {
    const end = row.querySelector('.factory-row__line')!.lastElementChild as HTMLElement;
    expect(end).toHaveClass('factory-library-row__menu');
    expect(end.previousElementSibling).toHaveClass('factory-row__time');
    return end;
  };
  expect(within(last(rowById('p1'))).getByRole('button')).toHaveAccessibleName('Page actions · ' + summary.title);
  expect(last(folderRow('design').closest<HTMLElement>('.factory-row')!)).toBeEmptyDOMElement();
  fireEvent.click(screen.getByRole('tab', { name: 'Archived 1' }));
  expect(last(rowById('old'))).toBeEmptyDOMElement();
});

it("files a page whose work item id is empty under the project's bar, last and with no link", async () => {
  fixture([
    { ...summary, page_id: 'blank', title: 'Blank item', work_item_id: '', work_item_title: null, updated_at: '2026-12-04T11:10:00Z' },
    summary,
  ]);
  render(<WorkItemOpenerProvider value={vi.fn()}><FactoryLibrary projects={[project]} serverOnline /></WorkItemOpenerProvider>);
  await screen.findByRole('tab', { name: 'All 2' });
  expect(bars().map(bar => bar.textContent)).toEqual(['Fix login 1', 'Auth 1']);
  expect(bars().at(-1)!.querySelector('svg.lucide-folder')).not.toBeNull();
  expect(screen.getAllByRole('button', { name: /^Open the work item/ })).toHaveLength(1);
});

/* A file the Save of the project's own Library folder listed, which Cowork
   hasn't read yet: its row says version 0. */
const unreadFile: PageSummary = { ...summary, head_version: 0, file_origin: 'folder' };

it("opens a row that says version 0 on the version its first read took, marks that version read, and names only a later version", async () => {
  const state = fixture([unreadFile]);
  render(<FactoryLibrary projects={[project]} serverOnline />);
  fireEvent.click(await screen.findByRole('button', { name: unreadFile.title }));
  await screen.findByText('Initial body');
  await waitFor(() => expect(markRequests().map(([, options]) => options?.body)).toEqual(['{"version":1}']));
  /* The stream names the version the read took, as the list's row moves to it. */
  act(() => Stream.instances[0].event('auth', 8, 'report.written', { page_id: 'p1', version: 1, concurrent_with: null }));
  await waitFor(() => expect(listReads()).toBeGreaterThan(1));
  await settle();
  await frames();
  expect(pageStatus()).toBeEmptyDOMElement();

  state.pages = [{ ...state.pages[0], head_version: 2 }];
  state.markdown = 'Saved by the agent.';
  act(() => Stream.instances[0].event('auth', 9, 'report.written', { page_id: 'p1', version: 2, concurrent_with: null }));
  expect(await screen.findByText('Saved by the agent.')).toBeInTheDocument();
  await waitFor(() => expect(pageStatus()).toHaveTextContent('Plan saved version 2'));
});

it('shows the missing-file line of a row with no version without Restore file, and again on its page, whose read the sidecar refuses', async () => {
  fixture([{ ...unreadFile, file_missing: true }]);
  render(<FactoryLibrary projects={[project]} serverOnline />);
  expect(await screen.findByText('The retry race: its file is missing on disk.')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Restore file · The retry race' })).toBeNull();
  expect(screen.getByRole('button', { name: 'Remove from the Library · The retry race' })).toBeInTheDocument();

  fireEvent.click(screen.getByRole('button', { name: unreadFile.title }));
  expect(await screen.findByRole('heading', { level: 1, name: unreadFile.title })).toBeInTheDocument();
  /* The sidecar answers 409 page_file_missing, and the page names the missing file, not a file to fix. */
  await waitFor(() => expect(pageReads('p1')).toHaveLength(1));
  const article = screen.getByRole('article');
  expect(await within(article).findByText('The retry race: its file is missing on disk.')).toBeInTheDocument();
  expect(within(article).getByRole('button', { name: 'Remove from the Library' })).toBeInTheDocument();
  expect(screen.queryByText(/Cowork can’t read this file/)).toBeNull();
  expect(screen.queryByText('Initial body')).toBeNull();
  expect(screen.queryByRole('button', { name: /^Restore file/ })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
  await settle();
  expect(markRequests()).toHaveLength(0);
});

it('says why a page tab with no version shows no text when its first read is refused, with Back and no Retry', async () => {
  const state = fixture([unreadFile]);
  state.firstReadRefusals.set('p1', 'page_file_link');
  const props = workspacePageProps();
  render(<FactoryLibraryTab {...props} />);
  expect(await screen.findByText(
    'This file is a link, so Cowork doesn’t read it and can’t show the page. Replace the link with the file, then open the page again.',
  )).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
  expect(screen.queryByText('Couldn’t load the Library.')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Back' }));
  expect(props.onBack).toHaveBeenCalledOnce();
  expect(props.onOutcome).toHaveBeenLastCalledWith({ outcome: 'error' });
});

it('names the page by the title its open knew in a page tab whose file is missing, and by no heading when the open knew none', async () => {
  fixture([{ ...unreadFile, file_missing: true }]);
  const view = render(<FactoryLibraryTab {...workspacePageProps()} title={unreadFile.title} heading="setup" />);
  expect(await screen.findByText('The retry race: its file is missing on disk.')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: /^Restore file/ })).toBeNull();
  view.unmount();

  render(<FactoryLibraryTab {...workspacePageProps()} heading="setup" />);
  expect(await screen.findByText('This page’s file is missing on disk.')).toBeInTheDocument();
  expect(screen.queryByText(/^setup/)).toBeNull();
});

it('offers Retry on a page tab whose first read found the store busy, and the retry shows the page', async () => {
  const state = fixture([unreadFile]);
  state.firstReadRefusals.set('p1', 'store_busy');
  render(<FactoryLibraryTab {...workspacePageProps()} />);
  expect(await screen.findByText('Couldn’t load the Library.')).toBeInTheDocument();
  expect(screen.queryByText(/open the page again/)).toBeNull();
  state.firstReadRefusals.delete('p1');
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
  expect(await screen.findByText('Initial body')).toBeInTheDocument();
});

it('opens a linked page whose first read the sidecar refuses in its own tab, named as its row names it, with no line about the link', async () => {
  const unreadNotes: PageSummary = { ...unreadFile, page_id: 'p2', title: 'notes.md', path: 'notes.md' };
  const state = fixture([summary, unreadNotes]);
  state.markdown = 'See [the notes](library:p2#L3).';
  state.firstReadRefusals.set('p2', 'page_file_not_text');
  const props = workspacePageProps();
  render(<FactoryLibraryTab {...props} />);
  const link = await screen.findByRole('link', { name: 'the notes' });
  /* The project's list, which names the unread page, has loaded. */
  await waitFor(() => expect(listReads()).toBeGreaterThan(0));
  await settle();
  fireEvent.click(link);
  await waitFor(() => expect(props.onOpenPage).toHaveBeenCalledOnce());
  expect(props.onOpenPage).toHaveBeenCalledWith({ id: 'p2', title: 'notes.md', projectId: 'auth', line: 3 });
  expect(props.onOpenPage.mock.calls[0]).toHaveLength(1);
  expect(screen.queryByText("Couldn't open this page")).toBeNull();
});

it('opens the page a relative link leads to in its own tab when the sidecar refuses its first read', async () => {
  const unreadNotes: PageSummary = { ...unreadFile, page_id: 'p2', title: 'notes.md', path: 'findings/notes.md' };
  const state = fixture([summary, unreadNotes]);
  state.markdown = 'See [the notes](notes.md).';
  state.firstReadRefusals.set('p2', 'page_file_not_text');
  const props = workspacePageProps();
  render(<FactoryLibraryTab {...props} />);
  const link = await screen.findByRole('link', { name: 'the notes' });
  await waitFor(() => expect(listReads()).toBeGreaterThan(0));
  await settle();
  fireEvent.click(link);
  await waitFor(() => expect(props.onOpenPage).toHaveBeenCalledOnce());
  expect(props.onOpenPage).toHaveBeenCalledWith({ id: 'p2', title: 'notes.md', projectId: 'auth' });
  expect(props.onOpenPage.mock.calls[0]).toHaveLength(1);
  expect(screen.queryByText("Couldn't open this page")).toBeNull();
});

it('reads a refused page tab again each time the page opens again, and shows the page once the file is fixed', async () => {
  const state = fixture([unreadFile]);
  state.firstReadRefusals.set('p1', 'page_file_not_text');
  const props = workspacePageProps();
  const view = render(<FactoryLibraryTab {...props} />);
  const refusal = 'This file isn’t valid UTF-8 text, so Cowork can’t show the page. Fix or replace the file, then open the page again.';
  expect(await screen.findByText(refusal)).toBeInTheDocument();
  expect(pageReads('p1')).toHaveLength(1);

  /* A render that is no new visit reads nothing. */
  view.rerender(<FactoryLibraryTab {...props} active={false} />);
  await settle();
  expect(pageReads('p1')).toHaveLength(1);

  /* Opened again before the fix, the page reads the file again and gets the same refusal. */
  view.rerender(<FactoryLibraryTab {...props} readVisit={1} />);
  await waitFor(() => expect(pageReads('p1')).toHaveLength(2));
  expect(await screen.findByText(refusal)).toBeInTheDocument();

  /* The person saves the file as UTF-8, which the sidecar publishes no change for, and opens the page again. */
  state.firstReadRefusals.delete('p1');
  view.rerender(<FactoryLibraryTab {...props} readVisit={2} />);
  expect(await screen.findByText('Initial body')).toBeInTheDocument();
  expect(screen.queryByText(refusal)).toBeNull();
  expect(pageReads('p1')).toHaveLength(3);
});

/* The project's own Library folder as the list's folder group: its Sources
   that belong to no work item and wait for no reminder, folder by folder,
   each folder folded until it opens. Only an open folder's level is read. */
const notesFolder = () => [
  summary,
  folderPage('top', 'source', 'Top note', 'top.md'),
  folderPage('r1', 'source', 'Report one', 'reports/one.md', { read_at: null, updated_at: '2026-12-03T12:00:00Z' }),
  folderPage('r2', 'source', 'Report two', 'reports/two.md'),
  folderPage('r3', 'source', 'Report three', 'reports/2026/three.md'),
  folderPage('d1', 'source', 'Design one', 'design/one.md'),
  folderPage('d2', 'source', 'Design two', 'design/two.md'),
];
const folderRow = (name: string) => screen.getByRole('button', { name: new RegExp(`^${name}, `) });

it('shows the Library folder as a group of folded folders, each with its count, and reads no folder before it opens', async () => {
  const state = fixture(notesFolder());
  render(<FactoryLibrary projects={[project]} serverOnline />);
  // The group's count and the pills' take every page in the folder before any folder opens.
  expect(await screen.findByRole('tab', { name: 'All 7' })).toBeInTheDocument();
  expect(screen.getByRole('tab', { name: 'Sources 6' })).toBeInTheDocument();
  expect(bars().map(bar => bar.textContent)).toEqual(['Fix login 1', 'notes 6']);
  expect(folderRow('design')).toHaveAccessibleName('design, 2 pages');
  expect(folderRow('reports')).toHaveAccessibleName('reports, 3 pages');
  expect(folderRow('design')).toHaveAttribute('aria-expanded', 'false');
  // The folder's own file shows under its bar; a folder's files wait for it to open.
  expect(pageRow('top')).not.toBeNull();
  expect(pageRow('r1')).toBeNull();
  expect(new Set(state.levelReads)).toEqual(new Set(['']));

  await openFolder('reports');
  await waitFor(() => expect(pageRow('r1')).not.toBeNull());
  expect(folderRow('reports')).toHaveAttribute('aria-expanded', 'true');
  // A folder's folders come before its files, and its files unread first.
  const rows = [...document.querySelectorAll<HTMLElement>('.factory-library-tree [data-row-key]')].map(row => row.dataset.rowKey);
  expect(rows).toEqual(['folder:design', 'folder:reports', 'folder:reports/2026', 'r1', 'r2', 'top']);
  expect(state.levelReads).toContain('reports');
  expect(state.levelReads).not.toContain('reports/2026');

  // Folding a folder folds the folders inside it, so it opens again with them folded.
  await openFolder('reports/2026'.split('/')[1]);
  await waitFor(() => expect(pageRow('r3')).not.toBeNull());
  fireEvent.click(folderRow('reports'));
  expect(pageRow('r1')).toBeNull();
  await openFolder('reports');
  await waitFor(() => expect(pageRow('r1')).not.toBeNull());
  expect(folderRow('2026')).toHaveAttribute('aria-expanded', 'false');
  expect(pageRow('r3')).toBeNull();
});

it('shows only the folders that hold an unread page under Show: unread only, each with its unread count', async () => {
  const state = fixture(notesFolder());
  state.preferences = { ...defaultPreferences, unread_only: true };
  render(<FactoryLibrary projects={[project]} serverOnline />);
  expect(await screen.findByRole('tab', { name: 'All 2' })).toBeInTheDocument();
  // The group's bar counts the folder's unread pages out of all of them.
  expect(bars()[1]).toHaveAccessibleName('notes 1 of 6 shown');
  expect(bars()[1].querySelector('.factory-group-bar__count')).toHaveTextContent('1 / 6');
  expect(folderRow('reports')).toHaveAccessibleName('reports, 1 unread page');
  expect(screen.queryByRole('button', { name: /^design, / })).toBeNull();
  expect(pageRow('top')).toBeNull();
  await openFolder('reports');
  await waitFor(() => expect(pageRow('r1')).not.toBeNull());
  expect(pageRow('r2')).toBeNull();
  expect(screen.queryByRole('button', { name: /^2026, / })).toBeNull();
});

it('loads an open folder\'s files a part at a time as the list scrolls to its end, and shows every one', async () => {
  const many = Array.from({ length: 618 }, (_, n) => folderPage('m' + n, 'source', 'Memo ' + n, `memos/m${n}.md`,
    { updated_at: new Date(Date.UTC(2026, 0, 1) + n * 60_000).toISOString() }));
  const state = fixture([summary, ...many]);
  const layout = layOutRows();
  render(<FactoryLibrary projects={[project]} serverOnline />);
  expect(await screen.findByRole('tab', { name: 'All 619' })).toBeInTheDocument();
  await openFolder('memos');
  // The newest change first: the first part's rows meet the view.
  await waitFor(() => expect(pageRow('m617')).not.toBeNull());
  const memoReads = () => state.levelReads.filter(dir => dir === 'memos').length;
  expect(memoReads()).toBe(1);
  /* Each scroll to the list's end draws the row that stands for the rest,
     which reads the next part, until the last part holds the oldest file. */
  for (let part = 0; part < 5 && !pageRow('m0'); part++) {
    const loaded = document.querySelectorAll('.factory-library-tree [data-row-key]').length;
    layout.scrollTo(1_000_000);
    await waitFor(() => expect(memoReads()).toBe(part + 2));
    await waitFor(() => expect(document.querySelectorAll('.factory-library-tree [data-row-key]').length).not.toBe(loaded));
    layout.scrollTo(1_000_000);
  }
  await waitFor(() => expect(pageRow('m0')).not.toBeNull());
  // 618 files in parts of 200: the first part and three more.
  expect(memoReads()).toBe(4);
  expect(document.querySelector('.factory-library-tree__more')).toBeNull();
});

it('keeps a folder page open across a list read, opened from its folder or by a link while its folder is folded', async () => {
  const state = fixture(notesFolder());
  state.bodies.set('top', 'See [design one](design/one.md).');
  state.bodies.set('d1', 'Design passage');
  state.bodies.set('r1', 'Report passage');
  render(<FactoryLibrary projects={[project]} serverOnline />);
  await openFolder('reports');
  fireEvent.click(await screen.findByRole('button', { name: 'Report one' }));
  expect(await screen.findByText('Report passage')).toBeInTheDocument();
  const reads = listReads();
  act(() => Stream.instances[0].event('auth', 8));
  await waitFor(() => expect(listReads()).toBeGreaterThan(reads));
  await settle();
  expect(screen.getByRole('heading', { name: 'Report one' })).toBeInTheDocument();

  openList();
  fireEvent.click(await screen.findByRole('button', { name: 'Top note' }));
  fireEvent.click(await screen.findByRole('link', { name: 'design one' }));
  expect(await screen.findByText('Design passage')).toBeInTheDocument();
  const before = listReads();
  act(() => Stream.instances[0].event('auth', 9));
  await waitFor(() => expect(listReads()).toBeGreaterThan(before));
  await settle();
  expect(screen.getByRole('heading', { name: 'Design one' })).toBeInTheDocument();
  expect(screen.getByText('Design passage')).toBeInTheDocument();
});

it('keeps a folder page open when a list read leaves it past the files its folder has loaded', async () => {
  const state = fixture(notesFolder());
  state.bodies.set('r1', 'Report passage');
  render(<FactoryLibrary projects={[project]} serverOnline />);
  await openFolder('reports');
  fireEvent.click(await screen.findByRole('button', { name: 'Report one' }));
  expect(await screen.findByText('Report passage')).toBeInTheDocument();
  // 200 newer unread files now come first, so the refresh's read of the folder's first 200 files leaves Report one out.
  state.pages = [...state.pages, ...Array.from({ length: 200 }, (_, index) => folderPage(
    `n${index}`, 'source', `New report ${index}`, `reports/new-${index}.md`, { read_at: null, updated_at: '2026-12-10T12:00:00Z' },
  ))];
  const reads = listReads();
  act(() => Stream.instances[0].event('auth', 8));
  await waitFor(() => expect(listReads()).toBeGreaterThan(reads));
  await settle();
  expect(screen.getByRole('heading', { name: 'Report one' })).toBeInTheDocument();
  expect(screen.getByText('Report passage')).toBeInTheDocument();
});

it('moves an archived folder page to Archived and out of its folder at once', async () => {
  const user = userEvent.setup();
  fixture(notesFolder());
  render(<FactoryLibrary projects={[project]} serverOnline />);
  await openFolder('design');
  await user.click(await screen.findByRole('button', { name: 'Page actions · Design one' }));
  await user.click(await screen.findByRole('menuitem', { name: 'Archive' }));
  await waitFor(() => expect(pageRow('d1')).toBeNull());
  expect(pageWrites()).toEqual([['DELETE', '/pages/d1']]);
  await waitFor(() => expect(folderRow('design')).toHaveAccessibleName('design, 1 page'));
  expect(bars().map(bar => bar.textContent)).toEqual(['Fix login 1', 'notes 5']);
  await user.click(screen.getByRole('tab', { name: 'Archived 1' }));
  expect(within(pageRow('d1')!).getByText('design/one.md')).toHaveClass('factory-library-row__second');
});

it('selects a folder page with the other rows, and never a folder', async () => {
  fixture(notesFolder());
  render(<FactoryLibrary projects={[project]} serverOnline />);
  await openFolder('design');
  await waitFor(() => expect(pageRow('d2')).not.toBeNull());
  fireEvent.click(screen.getByRole('button', { name: summary.title }), { metaKey: true });
  fireEvent.click(screen.getByRole('button', { name: 'Top note' }), { shiftKey: true });
  // The range runs from the work item's row to the folder's own file, past the folder rows and the open folder's files.
  expect(screen.getByRole('toolbar', { name: '4 selected' })).toBeInTheDocument();
});

it('keeps the stored draft of a folder page the list hasn\'t loaded, and drops one whose page is gone', async () => {
  localStorage.clear();
  const draftKey = (pageId: string) => `cowork:library-page-draft:${pageId}:1`;
  const store = (pageId: string) => localStorage.setItem(draftKey(pageId),
    JSON.stringify({ v: 1, text: 'Draft of ' + pageId, separator: '\n', bom: false, savedAt: 1, listedIn: 'auth' }));
  for (const pageId of ['d1', 'gone']) store(pageId);
  fixture(notesFolder());
  render(<FactoryLibrary projects={[project]} serverOnline />);
  await screen.findByText(summary.title);
  // The page read that checks each draft's page has answered, and a list read follows it.
  await waitFor(() => expect(vi.mocked(authFetch).mock.calls.some(([url]) => /\/pages\/gone$/.test(url))).toBe(true));
  await settle();
  act(() => Stream.instances[0].event('auth', 8));
  await waitFor(() => expect(localStorage.getItem(draftKey('gone'))).toBeNull());
  expect(localStorage.getItem(draftKey('d1'))).not.toBeNull();
  localStorage.clear();
});

/* The notes folder with images beside its notes: one at its root, two in a
   folder of images alone, and one in a folder that also holds notes. */
const image = (page_id: string, path: string, changes: Partial<PageSummary> = {}) =>
  folderPage(page_id, 'image', path.split('/').at(-1)!, path, { head_version: 0, ...changes });
const imagesFolder = () => [
  ...notesFolder(),
  image('i-top', 'overview.png'),
  image('i-shot', 'shots/login.PNG'),
  image('i-old', 'shots/old/login.gif'),
  image('i-report', 'reports/trace.webp'),
];
const pillTexts = () => screen.getAllByRole('tab').map(tab => tab.textContent);
async function pickImages(user: User) {
  await user.click(await screen.findByRole('tab', { name: /^Images / }));
  await waitFor(() => expect(screen.queryByText('Loading…')).toBeNull());
}

it('counts the images on their own pill alone, and lists there only the folders that hold one', async () => {
  const user = userEvent.setup();
  const state = fixture(imagesFolder());
  render(<FactoryLibrary projects={[project]} serverOnline />);
  await screen.findByRole('tab', { name: 'All 7' });
  const pills = ['All 7', 'Findings 1', 'Plans 0', 'Answers 0', 'Project notes 0', 'Sources 6', 'Images 4', 'Archived 0'];
  expect(pillTexts()).toEqual(pills);
  expect(pageRow('i-top')).toBeNull();
  expect(screen.queryByRole('button', { name: /^shots, / })).toBeNull();

  await pickImages(user);
  expect(state.preferences.kind_tab).toBe('images');
  expect(pillTexts()).toEqual(pills);
  expect(bars().map(bar => bar.textContent)).toEqual(['notes 4']);
  expect(folderRow('shots')).toHaveAccessibleName('shots, 2 images');
  expect(folderRow('reports')).toHaveAccessibleName('reports, 1 image');
  expect(screen.queryByRole('button', { name: /^design, / })).toBeNull();
  expect(pageRow('top')).toBeNull();
  await openFolder('shots');
  await waitFor(() => expect(pageRow('i-shot')).not.toBeNull());
  expect(pageRow('i-old')).toBeNull();
  const row = pageRow('i-shot')!;
  expect(within(row).getByRole('button', { name: 'login.PNG' })).toBeInTheDocument();
  expect(row.querySelector('.factory-library-row__book')).toHaveClass('lucide-image');
  expect(row.querySelector('.factory-library-row__second')).toBeNull();
  expectKindChip('i-shot', 'Image');

  // Back in Sources, its folders and rows are as they were.
  await user.click(screen.getByRole('tab', { name: 'Sources 6' }));
  await waitFor(() => expect(pageRow('top')).not.toBeNull());
  expect(pageRow('i-top')).toBeNull();
  expect(folderRow('reports')).toHaveAccessibleName('reports, 3 pages');
});

it('keeps the pills\' counts and the folder\'s bar while a switch to Images reads the folder again', async () => {
  const user = userEvent.setup();
  fixture(imagesFolder());
  render(<FactoryLibrary projects={[project]} serverOnline />);
  await screen.findByRole('tab', { name: 'Images 4' });
  const serve = vi.mocked(authFetch).getMockImplementation()!;
  let release = () => {};
  const held = new Promise<void>(resolve => { release = resolve; });
  vi.mocked(authFetch).mockImplementation(async (url, options) => {
    if (new URL(url).searchParams.get('kind') === 'image') await held;
    return serve(url, options);
  });
  await user.click(screen.getByRole('tab', { name: 'Images 4' }));
  expect(await screen.findByText('Loading…')).toBeInTheDocument();
  expect(screen.getByRole('tab', { name: 'All 7' })).toBeInTheDocument();
  expect(screen.getByRole('tab', { name: 'Images 4' })).toBeInTheDocument();
  expect(bars().map(bar => bar.textContent)).toEqual(['notes 4']);
  expect(screen.queryByText('No images yet.')).toBeNull();
  release();
  await waitFor(() => expect(pageRow('i-top')).not.toBeNull());
  expect(screen.queryByText('Loading…')).toBeNull();
});

it('offers an image only what an image can take: Remind me later, Copy address and Archive', async () => {
  const user = userEvent.setup();
  const state = fixture(imagesFolder());
  const actions = servePageActions(state);
  const serve = vi.mocked(authFetch).getMockImplementation()!;
  resetFactoryVersionStoreForTests();
  onTestFinished(resetFactoryVersionStoreForTests);
  vi.mocked(authFetch).mockImplementation(async (url, options) => new URL(url).pathname.endsWith('/factory/version')
    ? json({ factory_api_version: '0123456789ab', factory_api_markers: ['library-linear-upload'] }) : serve(url, options));
  render(<FactoryLibrary projects={[project]} serverOnline />);
  const menuOf = async (title: string) => {
    await user.click(await screen.findByRole('button', { name: 'Page actions · ' + title }));
    const items = (await screen.findAllByRole('menuitem')).map(item => item.textContent);
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('menuitem')).toBeNull());
    return items;
  };
  expect(await menuOf('Top note')).toEqual(['Remind me laterZ', 'Mark unread', 'Copy address', 'Upload to Linear…', 'Archive']);
  await pickImages(user);
  expect(await menuOf('overview.png')).toEqual(['Remind me laterZ', 'Copy address', 'Archive']);

  await user.click(screen.getByRole('checkbox', { name: 'Select overview.png' }));
  const toolbar = within(screen.getByRole('toolbar', { name: '1 selected' }));
  expect(toolbar.getAllByRole('button').map(button => button.textContent)).toEqual(['Remind me later', 'Archive']);
  await user.click(toolbar.getByRole('button', { name: 'Archive' }));
  await screen.findByRole('tab', { name: 'Archived 1' });
  expect(actions.calls.map(call => [call.action, call.pages])).toEqual([['trash', [{ page_id: 'i-top', head_version: 0 }]]]);
});

it('keeps a waiting image out of All, its count and its selection, and lists it under Images', async () => {
  const user = userEvent.setup();
  const until = { until: '2030-01-01T09:00:00Z' };
  const note = folderPage('note', 'source', 'Top note', 'top.md', { read_at: null, remind_later: until });
  const state = fixture([note, image('i-wait', 'shots/wait.png', { read_at: null, remind_later: until })]);
  const actions = servePageActions(state);
  render(<FactoryLibrary projects={[project]} serverOnline />);
  await display(user, 'Remind me later');
  expect(pillTexts()).toEqual(expect.arrayContaining(['All 1', 'Sources 1', 'Images 1']));
  expect(pageRow('i-wait')).toBeNull();
  await user.click(screen.getByRole('checkbox', { name: 'Select Top note' }));
  await user.click(screen.getByRole('button', { name: 'Mark read' }));
  await waitFor(() => expect(actions.calls).toHaveLength(1));
  expect(actions.calls[0].pages.map(page => page.page_id)).toEqual(['note']);
  await user.click(screen.getByRole('tab', { name: 'Sources 1' }));
  expect(pageRow('note')).not.toBeNull();
  expect(pageRow('i-wait')).toBeNull();
  await pickImages(user);
  expect(pageRow('note')).toBeNull();
  const row = pageRow('i-wait')!;
  expect(row.querySelector('.factory-library-row__book')).toHaveClass('lucide-image');
  expect(within(row).getByText('shots/wait.png')).toHaveClass('factory-library-row__second');
  // A reminder that falls due clears a page's read time, and an image still shows no unread dot.
  expect(within(row).queryByRole('img', { name: 'Unread' })).toBeNull();
  await user.click(screen.getByRole('checkbox', { name: 'Select wait.png' }));
  expect(screen.queryByRole('button', { name: 'Mark read' })).toBeNull();
  await user.click(screen.getByRole('tab', { name: 'All 1' }));
  expect(screen.queryByRole('toolbar')).toBeNull();
  expect(pageRow('i-wait')).toBeNull();
});

it('shows an empty All and Sources when only an image waits for a reminder', async () => {
  const user = userEvent.setup();
  fixture([image('i-wait', 'shots/wait.png', { remind_later: { until: '2030-01-01T09:00:00Z' } })]);
  render(<FactoryLibrary projects={[project]} serverOnline />);
  await display(user, 'Remind me later');
  expect(pillTexts()).toEqual(expect.arrayContaining(['All 0', 'Sources 0', 'Images 1']));
  expect(screen.getByText('No pages are waiting for a reminder.')).toBeInTheDocument();
  expect(screen.queryByRole('checkbox')).toBeNull();
  await user.click(screen.getByRole('tab', { name: 'Sources 0' }));
  expect(screen.getByText('No pages are waiting for a reminder.')).toBeInTheDocument();
  await pickImages(user);
  expect(pageRow('i-wait')).not.toBeNull();
});

it('shows every image while Show: unread only is saved, with that choice off and the saved pick kept', async () => {
  const user = userEvent.setup();
  const state = fixture(imagesFolder());
  state.preferences = { ...defaultPreferences, unread_only: true };
  render(<FactoryLibrary projects={[project]} serverOnline />);
  await screen.findByRole('tab', { name: 'All 2' });
  expect(displayButton()).toHaveAttribute('data-active');
  await pickImages(user);
  expect(screen.getByRole('tab', { name: 'All 2' })).toBeInTheDocument();
  expect(bars().map(bar => bar.textContent)).toEqual(['notes 4']);
  expect(folderRow('shots')).toHaveAccessibleName('shots, 2 images');
  expect(displayButton()).toHaveAccessibleName('Display options: Unread first');
  expect(displayButton()).not.toHaveAttribute('data-active');
  await user.click(displayButton());
  expect(await screen.findByRole('menuitemradio', { name: 'Show: unread only' })).toHaveAttribute('aria-disabled', 'true');
  await user.click(screen.getByRole('menuitemradio', { name: 'Unread first' }));
  expect(state.preferences.unread_only).toBe(true);
});

it('says there are no images, or that all of them wait for reminders, with a way to those', async () => {
  const user = userEvent.setup();
  const state = fixture(notesFolder());
  render(<FactoryLibrary projects={[project]} serverOnline />);
  await pickImages(user);
  expect(await screen.findByText('No images yet.')).toBeInTheDocument();
  expect(screen.getByText('PNG, JPEG, GIF and WebP files show here from the Library folder you pick in Project settings.')).toBeInTheDocument();
  expect(bars()).toEqual([]);

  state.pages = [...state.pages, { ...summary, page_id: 'w1', title: 'Waiting finding', remind_later: { until: '2030-01-01T09:00:00Z' } }];
  act(() => Stream.instances[0].event('auth', 8));
  await display(user, 'Remind me later');
  expect(await screen.findByText('No images are waiting for a reminder.')).toBeInTheDocument();
  await display(user, 'Unread first');
  // A note that waits says nothing about the images.
  expect(screen.getByText('No images yet.')).toBeInTheDocument();

  state.pages = [...state.pages, image('i-wait', 'wait.png', { remind_later: { until: '2030-01-01T09:00:00Z' } })];
  act(() => Stream.instances[0].event('auth', 9));
  expect(await screen.findByText('All images are waiting for reminders.')).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'View reminders' }));
  expect(pageRow('i-wait')).not.toBeNull();
  expect(pageRow('w1')).toBeNull();
});

it('restores an archived image to its folder, and deletes one for good without its file', async () => {
  const user = userEvent.setup();
  const state = fixture([...imagesFolder(), image('i-gone', 'shots/gone.jpg', { trashed_at: summary.updated_at, delete_keeps_file: true })]);
  render(<FactoryLibrary projects={[project]} serverOnline />);
  await pickImages(user);
  await user.click(await screen.findByRole('button', { name: 'Page actions · overview.png' }));
  await user.click(await screen.findByRole('menuitem', { name: 'Archive' }));
  await waitFor(() => expect(screen.getByRole('tab', { name: 'Images 3' })).toBeInTheDocument());
  await user.click(screen.getByRole('tab', { name: 'Archived 2' }));
  const row = pageRow('i-top')!;
  expect(row.querySelector('.factory-library-row__book')).toHaveClass('lucide-image');
  expectKindChip('i-top', 'Image');
  await user.click(within(row).getByRole('button', { name: 'Restore · overview.png' }));
  await user.click(await screen.findByRole('tab', { name: 'Images 4' }));
  await waitFor(() => expect(pageRow('i-top')).not.toBeNull());

  await user.click(screen.getByRole('tab', { name: 'Archived 1' }));
  await user.click(screen.getByRole('button', { name: 'Delete · gone.jpg' }));
  const dialog = within(await screen.findByRole('dialog', { name: 'Delete this page for good?' }));
  expect(dialog.getByText('shots/gone.jpg')).toBeInTheDocument();
  await user.click(dialog.getByRole('button', { name: 'Delete' }));
  await waitFor(() => expect(state.pages.some(page => page.page_id === 'i-gone')).toBe(false));
});

it('counts the images as missing under Images while the Library folder is away, and the notes under the other pills', async () => {
  const user = userEvent.setup();
  const state = fixture(imagesFolder());
  state.folder.away = true;
  render(<FactoryLibrary projects={[project]} serverOnline />);
  expect(await screen.findByText('6 pages’ files are missing on disk.')).toBeInTheDocument();
  await pickImages(user);
  expect(screen.getByText('4 images are missing on disk.')).toBeInTheDocument();
  expect(screen.queryByText(/pages’ files are missing/)).toBeNull();
  // A Cowork page's file in the same folder is missing too, and it is no image.
  state.pages = state.pages.map(page => page.page_id === 'p1' ? { ...page, file_missing: true } : page);
  act(() => Stream.instances[0].event('auth', 8));
  expect(await screen.findByText('1 page’s file is missing on disk.')).toBeInTheDocument();
  expect(screen.getByText('4 images are missing on disk.')).toBeInTheDocument();
});

it('shows no missing line under Images while the away Library folder holds no image', async () => {
  const user = userEvent.setup();
  const state = fixture(notesFolder());
  state.folder.away = true;
  render(<FactoryLibrary projects={[project]} serverOnline />);
  expect(await screen.findByText('6 pages’ files are missing on disk.')).toBeInTheDocument();
  await pickImages(user);
  expect(await screen.findByText('No images yet.')).toBeInTheDocument();
  expect(screen.queryByText(/missing on disk/)).toBeNull();
});

it('shows the folder\'s bar and no loading row offline from Show all pages, when only its images were read', async () => {
  const state = fixture(imagesFolder());
  state.preferences = { ...defaultPreferences, kind_tab: 'images', work_item_id: FIX_LOGIN };
  const view = render(<FactoryLibrary projects={[project]} serverOnline />);
  await screen.findByText('No pages in Images match Fix login.');
  view.rerender(<FactoryLibrary projects={[project]} serverOnline={false} />);
  fireEvent.click(screen.getByRole('button', { name: 'Show all pages' }));
  expect(screen.getByRole('button', { name: summary.title })).toBeInTheDocument();
  expect(bars().map(bar => bar.textContent)).toEqual(['Fix login 1', 'notes 6']);
  expect(screen.queryByText('Loading…')).toBeNull();
  // The sidecar is back, and so is the saved pick.
  view.rerender(<FactoryLibrary projects={[project]} serverOnline />);
  expect(await screen.findByText('No pages in Images match Fix login.')).toBeInTheDocument();
});

it('keeps a note\'s failed Restore file through a visit to Images, and drops it once the list shows its file is back', async () => {
  const user = userEvent.setup();
  const state = fixture(imagesFolder().map(page => page.page_id === 'top' ? { ...page, file_missing: true } : page));
  state.fileStatus = 500;
  render(<FactoryLibrary projects={[project]} serverOnline />);
  await user.click(await screen.findByRole('button', { name: 'Restore file · Top note' }));
  const failed = 'Couldn’t restore the file of “Top note”.';
  expect(await screen.findByText(failed)).toBeInTheDocument();
  await pickImages(user);
  await waitFor(() => expect(pageRow('i-top')).not.toBeNull());
  expect(screen.getByText(failed)).toBeInTheDocument();
  await user.click(screen.getByRole('tab', { name: /^All / }));
  await waitFor(() => expect(pageRow('top')).not.toBeNull());
  expect(screen.getByText(failed)).toBeInTheDocument();
  state.pages = state.pages.map(page => ({ ...page, file_missing: false }));
  act(() => Stream.instances[0].event('auth', 8));
  await waitFor(() => expect(screen.queryByText(failed)).toBeNull());
});

it('chooses a new time under Images for a note whose reminder the sidecar refused, and reads no page to do it', async () => {
  const user = userEvent.setup();
  const state = fixture(imagesFolder());
  const actions = servePageActions(state);
  actions.rejectPastReminder = true;
  render(<FactoryLibrary projects={[project]} serverOnline />);
  await user.click(await screen.findByRole('button', { name: 'Page actions · Top note' }));
  await user.click(await screen.findByRole('menuitem', { name: /^Remind me later/ }));
  await user.click(await screen.findByRole('menuitem', { name: /Tomorrow/ }));
  await screen.findByRole('button', { name: 'Choose a new time' });
  await pickImages(user);
  await waitFor(() => expect(pageRow('i-top')).not.toBeNull());
  await user.click(screen.getByRole('button', { name: 'Choose a new time' }));
  await user.click(await screen.findByRole('menuitem', { name: /In a week/ }));
  await screen.findByText('Reminder set for 1 page.');
  expect(actions.calls.map(call => call.pages)).toEqual([[{ page_id: 'top', head_version: 1 }], [{ page_id: 'top', head_version: 1 }]]);
  expect(pageReads('top')).toHaveLength(0);
});

it('retries a reminder across a folded folder and a second part after visiting Images', async () => {
  const user = userEvent.setup();
  const many = Array.from({ length: 250 }, (_, n) => folderPage('m' + n, 'source', 'Memo ' + n, `m${n}.md`,
    { updated_at: new Date(Date.UTC(2026, 0, 1) + n * 60_000).toISOString() }));
  const state = fixture([...many, folderPage('deep', 'source', 'Nested', 'saved/deep.md'), image('shot', 'test.png')]);
  const actions = servePageActions(state);
  actions.rejectPastReminder = true;
  const layout = layOutRows();
  render(<FactoryLibrary projects={[project]} serverOnline />);
  await openFolder('saved');
  await user.click(await screen.findByRole('checkbox', { name: 'Select Nested' }));
  await user.click(screen.getByRole('checkbox', { name: 'Select Memo 249' }));
  const before = state.levelReads.length;
  layout.scrollTo(1_000_000);
  await waitFor(() => expect(state.levelReads.length).toBeGreaterThan(before));
  layout.scrollTo(1_000_000);
  await user.click(await screen.findByRole('checkbox', { name: 'Select Memo 0' }));
  await user.click(within(screen.getByRole('toolbar', { name: '3 selected' })).getByRole('button', { name: 'Remind me later' }));
  await user.click(await screen.findByRole('menuitem', { name: /Tomorrow/ }));
  await screen.findByRole('button', { name: 'Choose a new time' });
  layout.scrollTo(0);
  await user.click(await screen.findByRole('button', { name: /^saved, / }));
  await waitFor(() => expect(pageRow('deep')).toBeNull());
  await pickImages(user);
  await waitFor(() => expect(pageRow('shot')).not.toBeNull());
  await user.click(screen.getByRole('tab', { name: 'Sources 251' }));
  await waitFor(() => expect(pageRow('m249')).not.toBeNull());
  await user.click(screen.getByRole('button', { name: 'Choose a new time' }));
  await screen.findByRole('menuitem', { name: /In a week/ });
  // While the picker is open another window pushes Memo 249 out of the loaded part too.
  state.pages = state.pages.map(page => page.page_id === 'm249' ? { ...page, updated_at: '2025-01-01T00:00:00Z' } : page);
  await act(async () => Stream.instances[0].event('auth', 8));
  await waitFor(() => expect(pageRow('m249')).toBeNull());
  await user.click(await screen.findByRole('menuitem', { name: /In a week/ }));
  await screen.findByText('Reminders set for 3 pages.');
  expect(actions.calls[1].pages).toEqual(actions.calls[0].pages);
  expect(vi.mocked(authFetch).mock.calls.map(([url]) => new URL(url).searchParams.get('path')).filter(Boolean))
    .toEqual(['saved/deep.md', 'm0.md']);
});

it('bounds reminder reads, cancels on navigation and retries the original batch after a failed lookup', async () => {
  const user = userEvent.setup();
  const shots = Array.from({ length: 6 }, (_, n) => image('shot' + n, `shot${n}.png`));
  const state = fixture([...shots, summary]);
  const actions = servePageActions(state);
  actions.rejectPastReminder = true;
  render(<FactoryLibrary projects={[project]} serverOnline />);
  await pickImages(user);
  for (const shot of shots) fireEvent.click(await screen.findByRole('checkbox', { name: 'Select ' + shot.title }));
  await user.click(within(screen.getByRole('toolbar')).getByRole('button', { name: 'Remind me later' }));
  await user.click(await screen.findByRole('menuitem', { name: /Tomorrow/ }));
  const retry = () => screen.findByRole('button', { name: 'Choose a new time' });
  await retry();
  await user.click(screen.getByRole('tab', { name: 'All 1' }));
  const serve = vi.mocked(authFetch).getMockImplementation()!;
  const pending: { signal: AbortSignal; fail: () => void }[] = [];
  vi.mocked(authFetch).mockImplementation(async (url, options) => {
    if (!new URL(url).searchParams.has('path')) return serve(url, options);
    return new Promise<Response>((resolve, reject) => {
      const signal = options!.signal!;
      pending.push({ signal, fail: () => resolve(json({}, 503)) });
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    });
  });
  await user.click(await retry());
  expect(pending).toHaveLength(4);
  await pickImages(user);
  expect(pending.splice(0).every(read => read.signal.aborted)).toBe(true);
  await user.click(screen.getByRole('tab', { name: 'All 1' }));
  await user.click(await retry());
  expect(pending).toHaveLength(4);
  await act(async () => pending[0].fail());
  await screen.findByText("Couldn't open this page");
  expect(pending.slice(1).every(read => read.signal.aborted)).toBe(true);
  vi.mocked(authFetch).mockImplementation(serve);
  await user.click(await retry());
  await screen.findByRole('menuitem', { name: /In a week/ });
  // Another window sets one of the reminders while the picker is open.
  state.pages = state.pages.map(page => page.page_id === 'shot3' ? { ...page, remind_later: { until: '2030-01-01T09:00:00Z' } } : page);
  await act(async () => Stream.instances[0].event('auth', 8));
  await user.click(screen.getByRole('menuitem', { name: /In a week/ }));
  await screen.findByText('Reminders set for 5 pages.');
  expect(actions.calls[1].pages).toEqual(actions.calls[0].pages.filter(page => page.page_id !== 'shot3'));
});

it.each([['read', summary.updated_at], ['unread', null]])(
  'says no image matches the work item filter, with no word of unread pages, while the listed page is %s and unread only is saved', async (_state, read_at) => {
    const state = fixture([{ ...summary, read_at }, image('i-top', 'overview.png')]);
    state.preferences = { ...defaultPreferences, kind_tab: 'images', unread_only: true, work_item_id: FIX_LOGIN };
    render(<FactoryLibrary projects={[project]} serverOnline />);
    expect(await screen.findByText('No pages in Images match Fix login.')).toBeInTheDocument();
  });

it('leaves Unread first on under Images while picks can\'t save, since it is the choice shown there', async () => {
  const user = userEvent.setup();
  const state = fixture(imagesFolder());
  state.preferences = { ...defaultPreferences, kind_tab: 'images', unread_only: true };
  const view = render(<FactoryLibrary projects={[project]} serverOnline />);
  await waitFor(() => expect(pageRow('i-top')).not.toBeNull());
  view.rerender(<FactoryLibrary projects={[project]} serverOnline={false} />);
  await user.click(displayButton());
  expect(await screen.findByRole('menuitemradio', { name: 'Unread first' })).not.toHaveAttribute('aria-disabled', 'true');
});

it('names images while a folder\'s next part of them loads', async () => {
  const many = Array.from({ length: 250 }, (_, n) => image('i' + n, `shot-${n}.png`));
  const state = fixture(many);
  state.preferences = { ...defaultPreferences, kind_tab: 'images' };
  const layout = layOutRows();
  const serve = vi.mocked(authFetch).getMockImplementation()!;
  vi.mocked(authFetch).mockImplementation(async (url, options) => new URL(url).searchParams.has('after')
    ? new Promise<Response>(() => {}) : serve(url, options));
  render(<FactoryLibrary projects={[project]} serverOnline />);
  await waitFor(() => expect(document.querySelector('.factory-library-tree [data-row-key]')).not.toBeNull());
  await waitFor(() => {
    layout.scrollTo(1_000_000);
    expect(screen.getByText('Loading more images…')).toBeInTheDocument();
  });
});

it('puts an image whose reminder fell due back in its place by date once it opens', async () => {
  const user = userEvent.setup();
  const state = fixture([
    image('i-due', 'old.png', { read_at: null, updated_at: '2026-03-01T09:00:00Z' }),
    image('i-new', 'new.png', { updated_at: '2026-12-10T09:00:00Z' }),
  ]);
  state.preferences = { ...defaultPreferences, kind_tab: 'images' };
  render(<FactoryLibrary projects={[project]} serverOnline />);
  const order = () => [...document.querySelectorAll<HTMLElement>('.factory-library-tree [data-page-id]')].map(row => row.dataset.pageId);
  await waitFor(() => expect(order()).toEqual(['i-due', 'i-new']));
  await user.click(screen.getByRole('button', { name: 'old.png' }));
  await waitFor(() => expect(state.pages[0].read_at).not.toBeNull());
  openList();
  await waitFor(() => expect(order()).toEqual(['i-new', 'i-due']));
});

it('opens a relative link to an image the Library lists on the image\'s own page', async () => {
  /* The note's partial list holds only the other spelling, in Reminders. */
  const state = fixture([...imagesFolder(), image('other', 'shots/login.png', { remind_later: { until: '2030-01-01T09:00:00Z' } })]);
  state.bodies.set('top', 'See [the screenshot](shots/login.PNG).');
  render(<FactoryLibrary projects={[project]} serverOnline />);
  fireEvent.click(await screen.findByRole('button', { name: 'Top note' }));
  fireEvent.click(await screen.findByRole('link', { name: 'the screenshot' }));
  expect(await screen.findByRole('heading', { level: 1, name: 'login.PNG' })).toBeInTheDocument();
  expect(pageReads('other')).toHaveLength(0);
  expect(screen.getByText('Kind: Image')).toBeInTheDocument();
  expect(screen.getByText('notes/shots')).toBeInTheDocument();
  expect(screen.queryByRole('tab')).toBeNull();
});

it('offers a missing image Remove from the Library and no Restore file, since it has no version to write back', async () => {
  const user = userEvent.setup();
  fixture([...notesFolder(), image('i-top', 'overview.png', { file_missing: true })]);
  render(<FactoryLibrary projects={[project]} serverOnline />);
  await screen.findByRole('tab', { name: 'Images 1' });
  await pickImages(user);
  expect(await screen.findByText('overview.png: its file is missing on disk.')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: /^Remove from the Library/ })).toBeEnabled();
  expect(screen.queryByRole('button', { name: /^Restore file/ })).toBeNull();
});
