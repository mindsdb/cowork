import { act, fireEvent, render as renderBare, screen, waitFor, within } from '@testing-library/react';
import { useState, type ReactElement } from 'react';
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest';
import userEvent from '@testing-library/user-event';
import { ToastProvider } from '../../components/ui/Toast';
import { FactoryLibrary, FactoryLibraryWindow } from './FactoryLibrary';
import { LibraryPage, WorkItemDescription, type LibraryTabTarget } from './LibraryPage';
import { FactoryLibraryTab } from './FactoryLibraryTab';
import { LibraryRequests, useLibraryRequests } from './libraryRequests';
import { DRAW_EVERY_ROW_UP_TO, ESTIMATED_ROW_PX } from './LibraryRows';
import { MISSING_LINES_UP_TO } from './PageFileLines';
import { authFetch } from '../../api';
import {
  defaultPreferences, isDeletable, libraryKinds, readCursor, type FileRestore, type PageActionRequest,
  type PageFileState, type PageKind, type PageSummary, type WatcherStopped,
} from './pages';

/* The app mounts one ToastProvider above the Library, which shows Move to Trash's Undo. */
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
  trashed_at: null, purge_at: null, file_missing: false,
};
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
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
    /* The statuses of Move to Trash, Restore from the Trash and Restore file. */
    trashStatus: 204, restoreStatus: 204, fileStatus: 204,
    /* While set, those three requests wait for it. */
    writesWait: null as Promise<void> | null,
    /* Each page's file state on its read; `ok` when absent. */
    fileStates: new Map<string, PageFileState>(),
    /* The page files the reader asked for, as `<page id>/<path>`. Every one answers 404. */
    pageFiles: [] as string[],
    stopped: new Map<string, WatcherStopped>(),
  };
  function update(id: string, changes: Partial<PageSummary>) {
    state.pages = state.pages.map(row => row.page_id === id ? { ...row, ...changes } : row);
  }
  vi.mocked(authFetch).mockImplementation(async (url, options = {}) => {
    const { pathname, searchParams } = new URL(url);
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
      const q = (searchParams.get('q') ?? '').toLowerCase();
      return state.errorStatus ? json({}, state.errorStatus) : json({
        watcher_stopped: state.stopped.get(searchParams.get('project_id') ?? '') ?? null,
        pages: state.pages.filter(page => page.project_id === searchParams.get('project_id')
          && (searchParams.get('include_trashed') === 'true' || !page.trashed_at)
          && (searchParams.get('include_reminded') === 'true' || !page.remind_later)
          && (page.title + ' ' + (state.bodies.get(page.page_id) ?? state.markdown)).toLowerCase().includes(q)),
      });
    }
    const [, id, action] = pathname.match(/\/pages\/([^/]+)(?:\/(read|unread|restore|file))?$/) ?? [];
    const write = options.method === 'DELETE' || action === 'restore' || action === 'file';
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
      update(id, { trashed_at: new Date().toISOString(), purge_at: new Date(Date.now() + 30 * DAY).toISOString() });
      return new Response(null, { status: 204 });
    }
    if (action === 'restore') {
      if (!page.trashed_at) return json({}, 404);
      if (state.restoreStatus !== 204) return json({}, state.restoreStatus);
      update(id, { trashed_at: null, purge_at: null });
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
      watcher_stopped: state.stopped.get(page.project_id) ?? null,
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
    { ...summary, kind: 'note', page_id: 'note', title: 'Private description' },
  ]);
  state.markdown = 'A ![trace](https://example.org/a.png) and ![local](local.png).\n\n' +
    '```chartjs\n{"type":"pie"}\n```\n\n```data-vault-form\n{"title":"Interactive"}\n```';
  const view = render(<FactoryLibrary projects={[project]} serverOnline />);
  expect(await screen.findByRole('tab', { name: 'All 3' })).toBeInTheDocument();
  expect(screen.getByRole('tab', { name: 'Findings 1' })).toBeInTheDocument();
  expect(screen.getByRole('tab', { name: 'Project notes 1' })).toBeInTheDocument();
  expect(screen.getAllByText('Fix login')).toHaveLength(2);
  expect(screen.getByText('Auth · Fix login')).toBeInTheDocument();
  expect(screen.queryByText('Private description')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('tab', { name: 'Plans 0' }));
  expect(screen.getByText('No pages in Plans.')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Show all pages' }));
  fireEvent.click(screen.getByRole('button', { name: 'The retry race' }));
  expect(screen.getByRole('heading', { name: summary.title })).toHaveFocus();
  expect(screen.getByText('Written by Start work on Fix login')).toBeInTheDocument();
  const imageAlt = await screen.findByRole('img', { name: 'trace' });
  expect(await screen.findByText('(image not found)')).toBeInTheDocument();
  expect(imageAlt.closest('p')).toHaveTextContent('A trace and local(image not found).');
  expect(screen.getByRole('img', { name: 'local' })).toBeInTheDocument();
  // The https image sends nothing; the page's own file goes to the sidecar's route.
  expect(state.pageFiles).toEqual([summary.page_id + '/' + summary.path.replace(/[^/]+$/, '') + 'local.png']);
  expect(view.container.querySelector('img, iframe, form, canvas')).toBeNull();
  expect(screen.getByText('{"type":"pie"}')).toBeInTheDocument();
  expect(screen.getByText('{"title":"Interactive"}')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Library' }));
  expect(screen.getByRole('tab', { name: 'All 3' })).toBeInTheDocument();
  expect(screen.getByRole('button', { name: summary.title })).toHaveFocus();
});

/* The row's kind sits in its title line, right after the title, as a badge
   that doesn't shrink; the gray line under it no longer names the kind. */
function expectKindBadge(pageId: string, title: string, kind: string) {
  const row = document.querySelector<HTMLElement>(`[data-page-id="${pageId}"]`)!;
  const badge = within(row).getByText(kind);
  expect(badge).toHaveClass('shrink-0');
  expect(badge.previousElementSibling).toHaveTextContent(title);
  expect(within(row).queryByText(new RegExp('^' + kind + 's? · '))).toBeNull();
}

it('shows each page’s kind as a badge after its title, read or unread, and keeps the gray line', async () => {
  const read = '2026-12-03T12:00:00Z';
  fixture([
    summary,
    { ...summary, page_id: 'plan', kind: 'plan', title: 'Retry plan', read_at: read },
    { ...summary, page_id: 'answer', kind: 'answer', title: 'Why it retries', asked: 'Why retry?', read_at: read },
    { ...summary, page_id: 'state', kind: 'state', title: 'Project state' },
    { ...summary, page_id: 'source', kind: 'source', title: 'Pasted thread', work_item_id: null,
      work_item_title: null, writer_session_id: null, writer_flow_agent: null, read_at: read },
  ]);
  render(<FactoryLibrary projects={[project]} serverOnline />);
  expect(await screen.findByRole('tab', { name: 'All 5' })).toBeInTheDocument();
  expectKindBadge('p1', summary.title, 'Finding');
  expectKindBadge('plan', 'Retry plan', 'Plan');
  expectKindBadge('answer', 'Why it retries', 'Answer');
  expectKindBadge('state', 'Project state', 'Project notes');
  expectKindBadge('source', 'Pasted thread', 'Source');
  expect(screen.getByText('Auth · Fix login')).toBeInTheDocument();
  expect(screen.getByText(/^You asked: Why retry\?/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole('tab', { name: 'Plans 1' }));
  expectKindBadge('plan', 'Retry plan', 'Plan');
});

it('names the work item alone on a row, and the writer only in the open page\'s byline', async () => {
  const first = { ...summary, writer_flow_agent: 'build' as const, writer_name: 'Build 1' };
  const second = { ...first, page_id: 'p2', writer_session_id: 'part-2', writer_name: 'Build 2' };
  fixture([first, second]);
  render(<FactoryLibrary projects={[project]} serverOnline />);
  await waitFor(() => expect(screen.getAllByText('Fix login')).toHaveLength(2));
  expect(screen.queryByText(new RegExp(FIX_LOGIN.slice(0, 8)))).toBeNull();
  expect(screen.queryByText(/Build [12]/)).toBeNull();
  fireEvent.click(screen.getAllByRole('button', { name: summary.title })[1]);
  expect(screen.getByText('Written by Build 2 on Fix login')).toBeInTheDocument();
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
  state.stopped.set('auth', { entries: 10_001, largest_folder: 'findings' });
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
  view.rerender(<FactoryLibrary {...props} />);
  await waitFor(() => expect(screen.queryByText(warning)).toBeNull());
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
  await screen.findByText('Start work saved version 2');
  state.markdown = 'Saved by an outside editor.';
  state.pages = [{ ...summary, head_version: 3 }];
  const notify = () => act(() => { Stream.instances[0].dispatchEvent(new Event('factory-state-changed')); });
  notify();
  expect(await screen.findByText(state.markdown)).toBeInTheDocument();
  await frames();
  expect(screen.queryByText(/Start work saved version/)).toBeNull();
  state.fileStates.set('p1', 'link');
  state.pages = [{ ...summary, head_version: 3, file_link: true }];
  notify();
  const warning = "This file is a link, so Cowork doesn't read it.";
  expect(await screen.findByText(warning)).toBeInTheDocument();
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
  expect(await screen.findByText('This file isn’t valid UTF-8 text.')).toBeInTheDocument();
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
    { ...summary, page_id: 'trashed', title: 'Trashed', trashed_at: '2026-12-03T12:00:00Z', purge_at: '2027-01-02T12:00:00Z' },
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
  await waitFor(() => expect(vi.mocked(authFetch).mock.results.at(-1)?.value).toBe(delayed));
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
  const state = fixture([{ ...summary, kind: 'note' }]);
  state.markdown = "  'draft'\nhttps://example.com/  ";
  const view = render(<WorkItemDescription notesPageId="p1" />);
  await waitFor(() => expect(view.container.querySelector('p')?.textContent).toBe(state.markdown));
  view.rerender(<WorkItemDescription notesPageId="gone" />);
  expect(await screen.findByRole('button', { name: 'Retry' })).toBeInTheDocument();
  expect(view.container.querySelector('p')?.textContent).not.toBe(state.markdown);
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
  expect(await screen.findByText('Written by Start work on Investigate login retries')).toBeInTheDocument();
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
  await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Start work saved version 2'));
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
  await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('start-14 saved version 2'));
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
  const status = screen.getByRole('status');
  expect(status).toBeEmptyDOMElement();
  await act(async () => { release(); });
  expect(await screen.findByText('Version two.')).toBeInTheDocument();
  expect(screen.getByRole('status')).toBe(status);
  await waitFor(() => expect(status).toHaveTextContent('Start work saved version 2'));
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
  await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('2 versions were saved at once, 3 and 4. Both are kept.'));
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
  await waitFor(() => expect(screen.getByRole('status'))
    .toHaveTextContent('Start work saved version 6 after an edit outside Cowork, version 5. Both are kept.'));
});

it('shows no line for a version saved before the page opened, or for an event that names no version', async () => {
  const state = fixture([summary]);
  render(<FactoryLibrary projects={[project]} serverOnline />);
  await screen.findByRole('button', { name: 'The retry race' });
  state.pages = [{ ...summary, head_version: 2 }];
  act(() => Stream.instances[0].event('auth', 8, 'report.written',
    { page_id: 'p1', report_kind: 'findings', version: 2, concurrent_with: null }));
  await waitFor(() => expect(authFetch).toHaveBeenLastCalledWith(expect.stringContaining('/pages?'), expect.anything()));
  fireEvent.click(await screen.findByRole('button', { name: 'The retry race' }));
  await screen.findByText('Initial body');
  state.pages = [{ ...summary, head_version: 3 }];
  state.markdown = 'Saved by an older sidecar.';
  act(() => Stream.instances[0].event('auth', 9, 'report.written', { page_id: 'p1', report_kind: 'findings' }));
  expect(await screen.findByText('Saved by an older sidecar.')).toBeInTheDocument();
  await frames();
  expect(screen.getByRole('status')).toBeEmptyDOMElement();
});

it('stays on a linked page when the open page gets a new version, and shows it with its line on the way back', async () => {
  const other = { ...summary, page_id: 'p2', title: 'The other report', writer_flow_agent: 'review' as const };
  const state = fixture([summary, other]);
  state.markdown = 'See [the other report](library:p2).';
  state.bodies.set('p2', 'Body of the other report. Back to [the retry race](library:p1).');
  render(<FactoryLibrary projects={[project]} serverOnline />);
  fireEvent.click(await screen.findByRole('button', { name: 'The retry race' }));
  fireEvent.click(await screen.findByRole('button', { name: 'the other report' }));
  expect(await screen.findByRole('heading', { name: 'The other report' })).toBeInTheDocument();
  expect(screen.getByText('Written by Review on Fix login')).toBeInTheDocument();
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
  expect(screen.getByRole('status')).toBeEmptyDOMElement();

  fireEvent.click(screen.getByRole('button', { name: 'the retry race' }));
  expect(await screen.findByText('The retry race, version 2.')).toBeInTheDocument();
  expect(screen.getByRole('heading', { name: 'The retry race' })).toBeInTheDocument();
  await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Start work saved version 2'));
});

it('keeps the header on the page the reader shows when the open page saves the same body again', async () => {
  const other = { ...summary, page_id: 'p2', title: 'The other report', writer_flow_agent: 'review' as const };
  const state = fixture([summary, other]);
  state.markdown = 'See [the other report](library:p2).';
  state.bodies.set('p2', 'Body of the other report.');
  const view = render(<FactoryLibrary projects={[project]} serverOnline />);
  fireEvent.click(await screen.findByRole('button', { name: 'The retry race' }));
  fireEvent.click(await screen.findByRole('button', { name: 'the other report' }));
  await screen.findByRole('heading', { name: 'The other report' });
  const beforeSave = listReads();
  state.pages = [{ ...summary, head_version: 2 }, other];
  act(() => Stream.instances[0].event('auth', 8, 'report.written',
    { page_id: 'p1', report_kind: 'findings', version: 2, concurrent_with: null }));
  await waitFor(() => expect(listReads()).toBeGreaterThan(beforeSave));
  await settle();
  await frames();
  const header = screen.getByRole('heading', { level: 1 }).textContent;
  const reader = view.container.querySelector('.library-reader [data-line="1"]')?.textContent;
  const status = screen.getByRole('status').textContent;
  expect(`HEADER=${header} | READER=${reader} | STATUS=${status}`)
    .toBe('HEADER=The other report | READER=Body of the other report. | STATUS=');
});

it('says a linked page is missing when its read answers 404, and that it could not open it on a 500', async () => {
  const state = fixture([summary]);
  state.markdown = 'See [the missing report](library:p404) and [the failing report](library:p500).';
  state.pageErrors.p500 = 500;
  render(<FactoryLibrary projects={[project]} serverOnline />);
  fireEvent.click(await screen.findByRole('button', { name: 'The retry race' }));
  fireEvent.click(await screen.findByRole('button', { name: 'the missing report' }));
  await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Page not found'));
  fireEvent.click(screen.getByRole('button', { name: 'the failing report' }));
  await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent("Couldn't open this page"));
  expect(screen.getByRole('alert')).not.toHaveTextContent('Page not found');
});

it('discards an outstanding read when a different store opens the same project id', async () => {
  let resolveOld!: (response: Response) => void;
  let newStore = false;
  vi.mocked(authFetch).mockImplementation(async url => {
    if (url.includes('/library/preferences?')) return json(defaultPreferences);
    if (url.endsWith('/factory/state')) return json({ epoch: 1, as_of_seq: 0 });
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

it('attributes the answer to its agent and day while dating the row by the latest edit', async () => {
  const monday = new Date(2026, 10, 30, 12).toISOString();
  const tuesday = new Date(2026, 11, 1, 12).toISOString();
  fixture([{ ...summary, writer_name: 'start-12', asked: 'What breaks on retry?', answered_at: monday, updated_at: tuesday }]);
  const view = render(<FactoryLibrary projects={[project]} serverOnline />);
  expect(await screen.findByText('You asked: What breaks on retry? · Start work answered on Mon')).toBeInTheDocument();
  expect(view.container.querySelector('time')).toHaveAttribute('datetime', tuesday);
  /* As R8-List draws an answer: the question's line alone, with no work item line under it. */
  expect(screen.queryByText('Fix login')).toBeNull();
});

it('opens the viewed version once, keeps the reader open in unread only, and marks unread from either surface', async () => {
  const state = fixture([{ ...summary, writer_name: 'start-12', asked: 'Why does the login test flake?' }]);
  state.preferences.unread_only = true;
  render(<FactoryLibrary projects={[project]} serverOnline />);
  const open = await screen.findByRole('button', { name: summary.title });
  expect(screen.getByRole('img', { name: 'Unread' })).toBeInTheDocument();
  expect(screen.getByText(/You asked: Why does the login test flake\? · Start work answered on/)).toBeInTheDocument();
  expect(markRequests()).toHaveLength(0);
  const start = performance.now();
  fireEvent.click(open);
  await screen.findByText('You asked: Why does the login test flake?');
  const markUnread = screen.getByRole('button', { name: 'Mark unread' });
  await waitFor(() => expect(markUnread).toBeEnabled());
  expect(performance.now() - start).toBeLessThan(2000);
  expect(markRequests().map(([url, opts]) => [url.split('/').at(-1), opts?.body])).toEqual([['read', '{"version":1}']]);
  fireEvent.click(markUnread);
  await waitFor(() => expect(state.pages[0].read_at).toBeNull());
  openList();
  fireEvent.click(await screen.findByRole('button', { name: summary.title }));
  await waitFor(() => expect(screen.getByRole('button', { name: 'Mark unread' })).toBeEnabled());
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
  await waitFor(() => expect(screen.getByRole('button', { name: 'Mark unread' })).toBeEnabled());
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

it('intersects a body search, the work item, kind and unread pick, and restores only the saved picks', async () => {
  const user = userEvent.setup();
  const state = fixture([
    { ...summary, page_id: 'old', kind: 'plan', title: 'Already read', read_at: summary.updated_at },
    { ...summary, page_id: 'new', kind: 'plan', title: 'Next steps' },
    { ...summary, page_id: 'other', kind: 'plan', title: 'Other ticket', work_item_id: SYNC, work_item_title: 'Sync' },
    { ...summary, kind: 'findings' },
  ]);
  state.bodies.set('new', 'A timeout in the login flow');
  state.bodies.set('other', 'A timeout in the other flow');
  const props = { projects: [project], serverOnline: true };
  const view = render(<FactoryLibrary {...props} />);
  await screen.findByRole('button', { name: 'Next steps' });
  expect(screen.getByRole('combobox', { name: 'Work item' })).toHaveTextContent('All work items');
  const all = within(screen.getByRole('tabpanel')).getAllByRole('button');
  expect(all.indexOf(screen.getByRole('button', { name: 'Next steps' }))).toBeLessThan(all.indexOf(screen.getByRole('button', { name: 'Already read' })));
  await user.click(screen.getByRole('tab', { name: 'Plans 3' }));
  await user.click(screen.getByRole('combobox', { name: 'Work item' }));
  await user.click(screen.getByRole('option', { name: 'Fix login' }));
  await user.click(screen.getByRole('combobox', { name: 'Read state' }));
  await user.click(screen.getByRole('option', { name: 'Show: unread only' }));
  fireEvent.change(screen.getByRole('textbox', { name: 'Search the Library' }), { target: { value: 'timeout' } });
  await screen.findByRole('button', { name: 'Next steps' });
  expect(screen.queryByRole('button', { name: 'Other ticket' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Already read' })).toBeNull();
  const query = vi.mocked(authFetch).mock.calls.map(([url]) => new URL(url).searchParams)
    .find(params => params.get('q') === 'timeout')!;
  expect(query.getAll('kind')).toEqual(['plan', 'design']);
  expect(query.get('unread_only')).toBe('true');
  expect(query.get('work_item_id')).toBe(FIX_LOGIN);
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'timeoutzzz' } });
  expect(await screen.findByText('No pages match “timeoutzzz” with these filters: Plans · Fix login · Unread.')).toBeInTheDocument();
  expect(markRequests()).toHaveLength(0);
  await waitFor(() => expect(state.preferences).toEqual({ unread_only: true, kind_tab: 'plans', work_item_id: FIX_LOGIN }));
  view.unmount();
  render(<FactoryLibrary {...props} />);
  await screen.findByRole('button', { name: 'Next steps' });
  expect(screen.getByRole('textbox')).toHaveValue('');
  expect(screen.getByRole('tab', { name: 'Plans 2' })).toHaveAttribute('aria-selected', 'true');
  expect(screen.getByRole('combobox', { name: 'Read state' })).toHaveTextContent('Show: unread only');
  expect(screen.getByRole('combobox', { name: 'Work item' })).toHaveTextContent('Fix login');
  expect(screen.queryByText(/You asked:/)).toBeNull();
});

it('clears a saved work-item filter and shows All work items on the closed selector', async () => {
  const state = fixture([summary, { ...summary, page_id: 'other', title: 'Other ticket', work_item_id: SYNC }]);
  state.preferences.work_item_id = FIX_LOGIN;
  const user = userEvent.setup();
  render(<FactoryLibrary projects={[project]} serverOnline />);
  await screen.findByRole('button', { name: summary.title });
  expect(screen.queryByRole('button', { name: 'Other ticket' })).toBeNull();
  await user.click(screen.getByRole('combobox', { name: 'Work item' }));
  await user.click(screen.getByRole('option', { name: 'All work items' }));
  await waitFor(() => expect(state.preferences.work_item_id).toBeNull());
  expect(screen.getByRole('combobox', { name: 'Work item' })).toHaveTextContent('All work items');
  expect(screen.getByRole('button', { name: 'Other ticket' })).toBeInTheDocument();
});

it("names a work item by its short ID where its pages carry no title: on a row, in the filter and in the Trash", async () => {
  const user = userEvent.setup();
  const untitled = { work_item_id: SYNC, work_item_title: null };
  fixture([{ ...summary, ...untitled }, { ...trashed('old', 'Old plan', 'plan', 30 * DAY), ...untitled }]);
  render(<FactoryLibrary projects={[project]} serverOnline />);
  expect(await screen.findByText('8b2d4e6f')).toBeInTheDocument();
  await user.click(screen.getByRole('combobox', { name: 'Work item' }));
  await user.click(screen.getByRole('option', { name: '8b2d4e6f' }));
  expect(screen.getByRole('combobox', { name: 'Work item' })).toHaveTextContent('8b2d4e6f');
  await user.click(screen.getByRole('tab', { name: 'Trash 1' }));
  expect(within(screen.getByRole('tabpanel')).getByText('8b2d4e6f')).toBeInTheDocument();
  expect(screen.queryByText(new RegExp(SYNC))).toBeNull();
});

it('adds the short ID to each work item whose title another shares in the filter, and keeps a title no other has alone', async () => {
  const user = userEvent.setup();
  const state = fixture([
    summary,
    { ...summary, page_id: 'retried', title: 'Retried findings', work_item_id: SYNC },
    { ...summary, page_id: 'other', title: 'Other ticket', work_item_id: OTHER, work_item_title: 'Other' },
  ]);
  render(<FactoryLibrary projects={[project]} serverOnline />);
  await screen.findByRole('button', { name: summary.title });
  await user.click(screen.getByRole('combobox', { name: 'Work item' }));
  const [all, ...items] = screen.getAllByRole('option').map(option => option.textContent);
  expect(all).toBe('All work items');
  expect(items.sort()).toEqual(['Fix login · 3f9a1c2e', 'Fix login · 8b2d4e6f', 'Other']);
  await user.click(screen.getByRole('option', { name: 'Fix login · 8b2d4e6f' }));
  await waitFor(() => expect(state.preferences.work_item_id).toBe(SYNC));
  expect(screen.getByRole('combobox', { name: 'Work item' })).toHaveTextContent(/^Fix login · 8b2d4e6f$/);
  expect(screen.getByRole('button', { name: 'Retried findings' })).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: summary.title })).toBeNull();
});

it('names a saved work item filter that no page carries by its short ID, on the closed selector and when nothing matches', async () => {
  const state = fixture([summary]);
  state.preferences.work_item_id = SYNC;
  render(<FactoryLibrary projects={[project]} serverOnline />);
  expect(await screen.findByText('No pages in All match 8b2d4e6f.')).toBeInTheDocument();
  expect(screen.getByRole('combobox', { name: 'Work item' })).toHaveTextContent(/^8b2d4e6f$/);
  expect(screen.queryByText(new RegExp(SYNC))).toBeNull();
  fireEvent.change(screen.getByRole('textbox', { name: 'Search the Library' }), { target: { value: 'timeout' } });
  expect(await screen.findByText('No pages match “timeout” with these filters: All · 8b2d4e6f.')).toBeInTheDocument();
});

it('names a saved work item filter by its short ID when only an untitled page in the Trash carries it', async () => {
  const state = fixture([summary, { ...trashed('old', 'Old plan', 'plan', 30 * DAY), work_item_id: SYNC, work_item_title: null }]);
  state.preferences.work_item_id = SYNC;
  render(<FactoryLibrary projects={[project]} serverOnline />);
  /* The line names an item that no page carries by the same short ID, so the
     checks first see the Trash count the one page that carries it. */
  await screen.findByRole('tab', { name: 'Trash 1' });
  expect(await screen.findByText('No pages in All match 8b2d4e6f.')).toBeInTheDocument();
  expect(screen.getByRole('combobox', { name: 'Work item' })).toHaveTextContent(/^8b2d4e6f$/);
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

it('retries a failed search refresh when an agent removes the matching text from a page', async () => {
  const state = fixture([summary]);
  state.bodies.set(summary.page_id, 'Timeout details');
  const serve = vi.mocked(authFetch).getMockImplementation()!;
  let refuseSearch = false;
  vi.mocked(authFetch).mockImplementation((url, options) => refuseSearch && new URL(url).searchParams.has('q')
    ? Promise.resolve(json({}, 503)) : serve(url, options));
  render(<FactoryLibrary projects={[project]} serverOnline />);
  await screen.findByRole('button', { name: summary.title });
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'timeout' } });
  await screen.findByRole('button', { name: summary.title });

  state.bodies.set(summary.page_id, 'Updated notes');
  state.pages = [{ ...summary, head_version: 2 }];
  refuseSearch = true;
  act(() => Stream.instances[0].event('auth', 8));
  const retry = await screen.findByRole('button', { name: 'Retry' });
  expect(screen.queryByRole('button', { name: summary.title })).toBeNull();
  refuseSearch = false;
  fireEvent.click(retry);
  expect(await screen.findByText('No pages in All match “timeout”.')).toBeInTheDocument();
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
  fireEvent.click(screen.getByRole('button', { name: 'Mark unread' }));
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

it('identifies the unread filter when a read Plan matches the search', async () => {
  const state = fixture([{ ...summary, read_at: summary.updated_at, kind: 'plan', title: 'Retry plan' }]);
  state.preferences.kind_tab = 'plans';
  state.preferences.unread_only = true;
  render(<FactoryLibrary projects={[project]} serverOnline />);
  await screen.findByText('No pages are unread.');
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'retry' } });
  expect(await screen.findByText('No pages are unread.')).toBeInTheDocument();
  expect(screen.queryByText('No pages in Plans match “retry”.')).toBeNull();
});

it('clears an uncached offline search and shows cached read pages without saving new preferences', async () => {
  const state = fixture([{ ...summary, read_at: summary.updated_at }]);
  state.preferences.unread_only = true;
  const view = render(<FactoryLibrary projects={[project]} serverOnline />);
  await screen.findByText('No pages are unread.');
  view.rerender(<FactoryLibrary projects={[project]} serverOnline={false} />);
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'retry' } });
  expect(screen.getByText('Reconnect to search page text.')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Show all pages' }));
  expect(screen.getByRole('button', { name: summary.title })).toBeInTheDocument();
  expect(state.preferences.unread_only).toBe(true);
  view.rerender(<FactoryLibrary projects={[project]} serverOnline />);
  expect(await screen.findByText('No pages are unread.')).toBeInTheDocument();
});

it('starts the query during list updates and coalesces updates received during search', async () => {
  const state = fixture([summary]);
  const serve = vi.mocked(authFetch).getMockImplementation()!;
  const hold = deferred();
  const searches: RequestInit[] = [];
  vi.mocked(authFetch).mockImplementation(async (url, options) => {
    if (new URL(url).searchParams.has('q')) {
      searches.push(options ?? {});
      if (searches.length === 1) {
        const first = await serve(url, options);
        await hold.promise;
        return first;
      }
    }
    return serve(url, options);
  });
  render(<FactoryLibrary projects={[project]} serverOnline />);
  await screen.findByRole('button', { name: summary.title });
  vi.useFakeTimers();
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'retry' } });
  for (let seq = 8; seq < 16; seq++) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(45);
      Stream.instances[0].event('auth', seq, 'work_item.changed');
    });
  }
  expect(searches).toHaveLength(1);
  expect(searches[0].signal?.aborted).toBe(false);
  state.pages = [{ ...summary, title: 'Different subject' }];
  await act(async () => Stream.instances[0].event('auth', 16));
  await act(async () => hold.resolve());
  expect(searches).toHaveLength(2);
  expect(screen.getByText('No pages in All match “retry”.')).toBeInTheDocument();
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

it.each([false, true])('focuses Library search with slash (Shift: %s) and leaves Cmd+K available', async shiftKey => {
  fixture([summary]);
  render(<FactoryLibrary projects={[project]} serverOnline />);
  const field = screen.getByRole('textbox', { name: 'Search the Library' });
  const heading = await screen.findByRole('heading', { name: 'Library' });
  expect(fireEvent.keyDown(heading, { key: '/', shiftKey })).toBe(false);
  expect(field).toHaveFocus();
  expect(fireEvent.keyDown(field, { key: 'k', metaKey: true })).toBe(true);
  expect(fireEvent.keyDown(field, { key: '/' })).toBe(true);
});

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
  expect(within(read).getByText(summary.title)).toHaveClass('text-ink-2');
  expect(read.querySelector('[aria-hidden="true"]')).not.toBeNull();
  const unread = rowOf('Unread page');
  expect(within(unread).getByRole('img', { name: 'Unread' })).toBeInTheDocument();
  expect(within(unread).getByText('Unread page')).not.toHaveClass('text-ink-2');
});

it('lists a row\'s actions in the board\'s order, with Mark unread only on a read row', async () => {
  const user = userEvent.setup();
  fixture([{ ...summary, read_at: summary.updated_at }, { ...summary, page_id: 'p2', title: 'Unread page' },
    { ...summary, page_id: 'readme', kind: 'readme', title: 'README', read_at: summary.updated_at }]);
  render(<FactoryLibrary projects={[project]} serverOnline />);
  await user.click(await screen.findByRole('button', { name: 'Page actions · ' + summary.title }));
  await screen.findByRole('menuitem', { name: 'Move to Trash' });
  const names = (items: HTMLElement[]) => items.map(item => item.textContent!.replace(/Z$/, ''));
  const finding = names(screen.getAllByRole('menuitem'));
  expect(finding[0]).toBe('Remind me later');
  expect(finding.slice(-3)).toStrictEqual(['Mark unread', 'Copy address', 'Move to Trash']);
  expect(screen.getByRole('menuitem', { name: 'Move to Trash' }).previousElementSibling).toBe(screen.getByRole('separator'));
  await user.keyboard('{Escape}');
  await user.click(screen.getByRole('button', { name: 'Page actions · Unread page' }));
  await screen.findByRole('menuitem', { name: 'Copy address' });
  expect(screen.queryByRole('menuitem', { name: 'Mark unread' })).toBeNull();
  await user.keyboard('{Escape}');
  await user.click(screen.getByRole('button', { name: 'Page actions · README' }));
  await screen.findByRole('menuitem', { name: 'Copy address' });
  expect(screen.queryByRole('menuitem', { name: 'Move to Trash' })).toBeNull();
  expect(screen.queryByRole('separator')).toBeNull();
});

it('copies a row\'s library address while Cowork is offline, with only the writes disabled', async () => {
  const user = userEvent.setup();
  fixture([{ ...summary, read_at: summary.updated_at }]);
  const view = render(<FactoryLibrary projects={[project]} serverOnline />);
  await screen.findByRole('button', { name: summary.title });
  view.rerender(<FactoryLibrary projects={[project]} serverOnline={false} />);
  await user.click(screen.getByRole('button', { name: 'Page actions · ' + summary.title }));
  expect(await screen.findByRole('menuitem', { name: 'Move to Trash' })).toHaveAttribute('aria-disabled', 'true');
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

it.each([...Object.values(libraryKinds).flat(), 'note', 'resume'] as PageKind[])(
  'opens a relative %s page through the Library, even when missing from the list', async kind => {
    const linked = linkedPage(kind);
    const state = fixture([summary, linked]);
    state.bodies.set(summary.page_id, '[Follow the link](../' + linked.path + '#doc-cause)');
    state.bodies.set(linked.page_id, '## Cause\n\nLinked passage');
    render(<FactoryLibrary projects={[project]} serverOnline />);
    fireEvent.click(await screen.findByRole('button', { name: summary.title }));
    fireEvent.click(await screen.findByRole('button', { name: 'Follow the link' }));
    expect(await screen.findByRole('heading', { name: linked.title })).toHaveFocus();
    expect(screen.getByText('Linked passage')).toBeInTheDocument();
    await waitFor(() => expect(state.pages.find(page => page.page_id === linked.page_id)?.read_at).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: /Back/ }));
    expect(await screen.findByRole('button', { name: 'Follow the link' })).toBeInTheDocument();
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
  fireEvent.click(await screen.findByRole('button', { name: 'Follow tools' }));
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
  fireEvent.click(await screen.findByRole('button', { name: 'Missing link' }));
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
  fireEvent.click(await screen.findByRole('button', { name: 'Store' }));
  expect(await screen.findByRole('heading', { name: to.title })).toHaveFocus();
  expect(screen.getByText('Store passage')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: /Back/ }));
  fireEvent.click(await screen.findByRole('button', { name: 'Later' }));
  expect(await screen.findByText('Later passage')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: /Back/ }));
  fireEvent.click(await screen.findByRole('button', { name: 'Gone' }));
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
  fireEvent.click(await screen.findByRole('button', { name: 'Review' }));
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
  fireEvent.click(await screen.findByRole('button', { name: 'Open runbook' }));
  expect(await screen.findByText('Runbook passage')).toBeInTheDocument();
  expect(screen.queryByRole('alert')).toBeNull();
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
  fireEvent.click(await screen.findByRole('button', { name: 'Open store' }));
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
  fireEvent.click(await screen.findByRole('button', { name: 'Moved' }));
  expect(await screen.findByText('Moved passage')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: /Back/ }));
  fireEvent.click(await screen.findByRole('button', { name: 'Copied' }));
  expect(await screen.findByText('Copied passage')).toBeInTheDocument();
  expect(screen.queryByRole('alert')).toBeNull();
});

it('opens an owned page by id across projects and resolves its relative links within its own project', async () => {
  const remote = { ...linkedPage('findings'), project_id: 'other' };
  const remotePlan = { ...linkedPage('plan', 'pg_' + 'a'.repeat(32)), project_id: 'other' };
  const localSource = linkedPage('source', 'pg_' + 'b'.repeat(32));
  const state = fixture([summary, remote, remotePlan, localSource]);
  state.bodies.set(summary.page_id, '[Open the other project](library:' + remote.page_id + ')');
  state.bodies.set(remote.page_id, '[Plan](../' + remotePlan.path + ') [Missing here](../' + localSource.path + ')');

  render(<FactoryLibrary projects={[project]} serverOnline />);
  fireEvent.click(await screen.findByRole('button', { name: summary.title }));
  fireEvent.click(await screen.findByRole('button', { name: 'Open the other project' }));
  expect(await screen.findByRole('heading', { name: remote.title })).toHaveFocus();
  const markUnread = screen.getByRole('button', { name: 'Mark unread' });
  await waitFor(() => expect(markUnread).toBeEnabled());
  state.markStatus = 403;
  fireEvent.click(markUnread);
  const retry = await screen.findByRole('button', { name: 'Retry · ' + remote.title });
  state.markStatus = 204;
  fireEvent.click(retry);
  await waitFor(() => expect(state.pages.find(row => row.page_id === remote.page_id)?.read_at).toBeNull());
  fireEvent.click(screen.getByRole('button', { name: 'Missing here' }));
  expect(await screen.findByText('../' + localSource.path)).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Plan' }));
  expect(await screen.findByRole('heading', { name: remotePlan.title })).toHaveFocus();
  expect(state.pages.find(row => row.page_id === localSource.page_id)?.read_at).toBeNull();
});

it('shows the displayed project’s watcher status across links, stops and reconnects', async () => {
  const remote = { ...linkedPage('findings'), project_id: 'other' };
  const state = fixture([summary, remote]);
  state.bodies.set(summary.page_id, '[Other project](library:' + remote.page_id + ')');
  const props = { projects: [project], serverOnline: true };
  const stop = { entries: 10_001, largest_folder: 'findings' };
  state.stopped.set(summary.project_id, stop);
  state.stopped.set(remote.project_id, { ...stop, largest_folder: 'plan' });
  const view = render(<FactoryLibrary {...props} />);
  fireEvent.click(await screen.findByRole('button', { name: summary.title }));
  fireEvent.click(await screen.findByRole('button', { name: 'Other project' }));
  expect(await screen.findByText(/^The folder plan\/ holds/)).toBeInTheDocument();
  expect(screen.queryByText(/^The folder findings\/ holds/)).toBeNull();

  view.rerender(<FactoryLibrary {...props} serverOnline={false} />);
  expect(screen.getByText(/^The folder plan\/ holds/)).toBeInTheDocument();
  state.stopped.delete(remote.project_id);
  view.rerender(<FactoryLibrary {...props} />);
  await waitFor(() => expect(screen.queryByText(/Cowork stopped watching/)).toBeNull());

  state.stopped.set(remote.project_id, { ...stop, largest_folder: 'source' });
  act(() => Stream.instances.at(-1)!.event(remote.project_id, 8, 'library.watcher_stopped', {
    project_id: remote.project_id, ...state.stopped.get(remote.project_id),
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
  fireEvent.click(await screen.findByRole('button', { name: 'Follow the finding' }));
  expect(await screen.findByText('First observation.')).toBeInTheDocument();
  await frames();
  expect(screen.getByRole('status')).toBeEmptyDOMElement();

  state.pages = state.pages.map(page => page.page_id === remote.page_id ? { ...page, head_version: 2 } : page);
  state.bodies.set(remote.page_id, '## Evidence\n\nNew observation.');
  act(() => Stream.instances[0].event(remote.project_id, 8, 'report.written',
    { page_id: remote.page_id, version: 2, concurrent_with: null }));
  expect(await screen.findByText('New observation.')).toBeInTheDocument();
  expect(screen.getByRole('heading', { name: remote.title })).toBeInTheDocument();
  await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Review saved version 2'));
});

it('copies the displayed linked page from its actions and returns focus to that page in the list', async () => {
  const user = userEvent.setup();
  const linked = linkedPage('plan');
  const state = fixture([summary, linked]);
  state.bodies.set(summary.page_id, '[To plan](library:' + linked.page_id + ')');
  render(<FactoryLibrary projects={[project]} serverOnline />);
  await user.click(await screen.findByRole('button', { name: summary.title }));
  await user.click(await screen.findByRole('button', { name: 'To plan' }));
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
  await user.click(await screen.findByRole('button', { name: 'Fix' }));
  const contents = within(await screen.findByRole('navigation', { name: 'On this page' }));
  expect(contents.getByRole('button', { name: 'Fix' })).toHaveAttribute('aria-current', 'location');
  await user.click(screen.getByRole('button', { name: /Back/ }));
  await user.click(await screen.findByRole('button', { name: 'Release the lock.' }));
  expect(await screen.findByRole('heading', { name: plan.title })).toBeInTheDocument();
  expect(view.container.querySelector('.library-reader-flash')).toHaveAttribute('data-line', '3');
});

it('restores the position of each visit when Back reloads a page visited twice', async () => {
  const plan = linkedPage('plan');
  const state = fixture([summary, plan]);
  state.bodies.set(summary.page_id, '## Findings\n\n[Follow plan](library:' + plan.page_id + '#doc-plan)');
  state.bodies.set(plan.page_id, '## Plan\n\n[Follow findings](library:' + summary.page_id + ')');
  const view = render(<FactoryLibrary projects={[project]} serverOnline />);
  const pane = () => view.container.querySelector<HTMLElement>('.library-reader')!;
  async function click(name: string | RegExp) {
    fireEvent.click(await screen.findByRole('button', { name }));
  }

  await click(summary.title);
  await screen.findByRole('button', { name: 'Follow plan' });
  pane().scrollTop = 420;
  await click('Follow plan');
  await screen.findByRole('button', { name: 'Follow findings' });
  pane().scrollTop = 280;
  await click('Follow findings');
  await screen.findByRole('button', { name: 'Follow plan' });
  expect(pane().scrollTop).toBe(0);
  pane().scrollTop = 160;
  await click('Follow plan');
  await screen.findByRole('button', { name: 'Follow findings' });

  for (const [link, top] of [['Follow plan', 160], ['Follow findings', 280], ['Follow plan', 420]] as const) {
    await click(/Back/);
    await screen.findByRole('button', { name: link });
    expect(pane().scrollTop).toBe(top);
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
  fireEvent.click(await screen.findByRole('button', { name: 'To plan' }));
  fireEvent.click(screen.getByRole('button', { name: 'Library' }));
  expect(signal?.aborted).toBe(true);
  await act(async () => hold.resolve());
  expect(screen.getByRole('button', { name: summary.title })).toHaveFocus();
  expect(state.pages.find(row => row.page_id === linked.page_id)?.read_at).toBeNull();
});

/* The Trash and Restore file requests the window sent, as their method and
   their path under the Library's pages route. */
function pageWrites() {
  return vi.mocked(authFetch).mock.calls.flatMap(([url, options]) => {
    const path = new URL(url).pathname.split('/factory/library')[1];
    return options?.method === 'DELETE' || /^\/pages\/[^/]+\/(restore|file)$/.test(path) ? [[options?.method, path]] : [];
  });
}
const pageReads = (id: string) => vi.mocked(authFetch).mock.calls.filter(([url, options]) =>
  new URL(url).pathname.endsWith('/pages/' + id) && options?.method === undefined);
/* The body of each Restore file request the window sent. */
const fileRestores = () => vi.mocked(authFetch).mock.calls.flatMap(([url, options]) =>
  new URL(url).pathname.endsWith('/file') ? [JSON.parse(String(options?.body)) as FileRestore] : []);
function trashed(id: string, title: string, kind: PageKind, purgeIn: number): PageSummary {
  return {
    ...summary, page_id: id, title, kind,
    trashed_at: new Date(Date.now() - DAY).toISOString(), purge_at: new Date(Date.now() + purgeIn).toISOString(),
  };
}
const libraryPageProps = {
  listed: true, connected: true, onList: () => {}, onLinkedPage: () => {}, onDisplayed: () => {},
  onMarkUnread: () => {}, markDisabled: false, markError: null,
};

it('offers Move to Trash on the row of a deletable kind and on no kept kind’s row', async () => {
  const user = userEvent.setup();
  fixture([summary, { ...summary, page_id: 'st', kind: 'state', title: 'Project state' }]);
  render(<FactoryLibrary projects={[project]} serverOnline />);
  await screen.findByRole('button', { name: 'Project state' });
  await user.click(screen.getByRole('button', { name: 'Page actions · Project state' }));
  expect(await screen.findByRole('menuitem', { name: /Remind me later/ })).toBeInTheDocument();
  expect(screen.queryByRole('menuitem', { name: 'Move to Trash' })).toBeNull();
  expect(screen.queryByRole('separator')).toBeNull();
  await user.keyboard('{Escape}');
  await user.click(screen.getByRole('button', { name: 'Page actions · ' + summary.title }));
  const trash = await screen.findByRole('menuitem', { name: 'Move to Trash' });
  expect(trash.previousElementSibling).toBe(screen.getByRole('separator'));
});

it.each([['findings', true], ['state', false], ['note', false]] as const)(
  'offers Move to Trash in the actions of a %s page: %s', async (kind, offered) => {
    const user = userEvent.setup();
    const page = { ...summary, kind };
    fixture([page]);
    const onMoveToTrash = vi.fn();
    render(<LibraryPage {...libraryPageProps} summary={page} onMoveToTrash={onMoveToTrash} />);
    await screen.findByText('Initial body');
    await user.click(screen.getByRole('button', { name: 'More actions' }));
    expect(await screen.findByRole('menuitem', { name: 'Copy address' })).toBeInTheDocument();
    const item = screen.queryByRole('menuitem', { name: 'Move to Trash' });
    expect(item !== null).toBe(offered);
    if (item) {
      await user.click(item);
      expect(onMoveToTrash).toHaveBeenCalledWith(expect.objectContaining({ page_id: 'p1' }));
    }
  },
);

it('hides a page moved to the Trash from its tabs at once, then Undo shows it again at once', async () => {
  const user = userEvent.setup();
  const state = fixture([summary, { ...summary, page_id: 'p2', title: 'Second finding' }]);
  render(<FactoryLibrary projects={[project]} serverOnline />);
  await screen.findByRole('tab', { name: 'All 2' });
  const deleted = deferred();
  state.writesWait = deleted.promise;
  await user.click(screen.getByRole('button', { name: 'Page actions · ' + summary.title }));
  await user.click(await screen.findByRole('menuitem', { name: 'Move to Trash' }));
  /* The DELETE hasn't answered yet: the toast waits for its answer. */
  expect(screen.queryByText('Page moved to the trash.')).toBeNull();
  expect(screen.queryByRole('button', { name: summary.title })).toBeNull();
  expect(screen.getByRole('tab', { name: 'All 1' })).toBeInTheDocument();
  expect(screen.getByRole('tab', { name: 'Findings 1' })).toBeInTheDocument();
  expect(pageWrites()).toEqual([['DELETE', '/pages/p1']]);
  await waitFor(() => expect(screen.getByRole('heading', { name: 'Library' })).toHaveFocus());
  await act(async () => deleted.resolve());
  expect(await screen.findByText('Page moved to the trash.')).toBeInTheDocument();
  expect(await screen.findByRole('tab', { name: 'Trash 1' })).toBeInTheDocument();

  const restored = deferred();
  state.writesWait = restored.promise;
  await user.click(screen.getByRole('button', { name: 'Undo · ' + summary.title }));
  /* The restore hasn't answered yet. Focus is on the row Undo put back. */
  expect(screen.getByRole('button', { name: summary.title })).toHaveFocus();
  expect(screen.getByRole('tab', { name: 'All 2' })).toBeInTheDocument();
  expect(screen.getByRole('tab', { name: 'Trash 0' })).toBeInTheDocument();
  expect(pageWrites()).toEqual([['DELETE', '/pages/p1'], ['POST', '/pages/p1/restore']]);
  await act(async () => restored.resolve());
  await waitFor(() => expect(state.pages[0].trashed_at).toBeNull());
  await settle();
  expect(screen.getByRole('button', { name: summary.title })).toBeInTheDocument();
  expect(screen.getByRole('tab', { name: 'Trash 0' })).toBeInTheDocument();
});

it('moves focus to the heading when the restore Undo started fails and takes away the row focus moved to', async () => {
  const user = userEvent.setup();
  const state = fixture([summary, { ...summary, page_id: 'p2', title: 'Second finding' }]);
  render(<FactoryLibrary projects={[project]} serverOnline />);
  await user.click(await screen.findByRole('button', { name: 'Page actions · ' + summary.title }));
  await user.click(await screen.findByRole('menuitem', { name: 'Move to Trash' }));
  expect(await screen.findByText('Page moved to the trash.')).toBeInTheDocument();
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

it('puts a page back with a Retry line when its move to the Trash fails', async () => {
  const user = userEvent.setup();
  const state = fixture([summary]);
  state.trashStatus = 500;
  render(<FactoryLibrary projects={[project]} serverOnline />);
  await user.click(await screen.findByRole('button', { name: 'Page actions · ' + summary.title }));
  await user.click(await screen.findByRole('menuitem', { name: 'Move to Trash' }));
  expect(await screen.findByText('Couldn’t move “The retry race” to the Trash.')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: summary.title })).toBeInTheDocument();
  expect(screen.getByRole('tab', { name: 'All 1' })).toBeInTheDocument();
  expect(screen.queryByText('Page moved to the trash.')).toBeNull();
  state.trashStatus = 204;
  await user.click(screen.getByRole('button', { name: 'Retry · ' + summary.title }));
  expect(await screen.findByText('Page moved to the trash.')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: summary.title })).toBeNull();
  expect(screen.queryByText('Couldn’t move “The retry race” to the Trash.')).toBeNull();
  expect(pageWrites()).toEqual([['DELETE', '/pages/p1'], ['DELETE', '/pages/p1']]);
});

it('moves the open page to the Trash from its actions and returns to the list', async () => {
  const user = userEvent.setup();
  fixture([summary, { ...summary, page_id: 'p2', title: 'Second finding' }]);
  render(<FactoryLibrary projects={[project]} serverOnline />);
  await user.click(await screen.findByRole('button', { name: summary.title }));
  await screen.findByText('Initial body');
  await user.click(screen.getByRole('button', { name: 'More actions' }));
  await user.click(await screen.findByRole('menuitem', { name: 'Move to Trash' }));
  expect(screen.queryByRole('heading', { name: summary.title })).toBeNull();
  expect(screen.getByRole('tab', { name: 'All 1' })).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: summary.title })).toBeNull();
  expect(await screen.findByText('Page moved to the trash.')).toBeInTheDocument();
  expect(pageWrites()).toEqual([['DELETE', '/pages/p1']]);
});

it('counts the Trash, shows each page’s days left, restores a page, and opens none', async () => {
  const user = userEvent.setup();
  const state = fixture([
    summary,
    trashed('old', 'Old plan', 'plan', 30 * DAY),
    trashed('last', 'Last-day finding', 'findings', 2 * 60 * 60 * 1000),
  ]);
  render(<FactoryLibrary projects={[project]} serverOnline />);
  expect(await screen.findByRole('tab', { name: 'All 1' })).toBeInTheDocument();
  expect(screen.getByRole('tab', { name: 'Findings 1' })).toBeInTheDocument();
  expect(screen.getByRole('tab', { name: 'Plans 0' })).toBeInTheDocument();
  await user.click(screen.getByRole('tab', { name: 'Trash 2' }));
  const trash = within(screen.getByRole('tabpanel'));
  expect(trash.getByText('30 days left')).toBeInTheDocument();
  expect(trash.getByText('1 day left')).toBeInTheDocument();
  expect(trash.getAllByText('Fix login')).toHaveLength(2);
  expectKindBadge('old', 'Old plan', 'Plan');
  expect(trash.queryByText(summary.title)).toBeNull();
  /* A Trash row has no button that opens its page. */
  expect(trash.queryByRole('button', { name: 'Old plan' })).toBeNull();
  fireEvent.click(trash.getByText('Old plan'));
  expect(pageReads('old')).toHaveLength(0);

  state.restoreStatus = 500;
  await user.click(trash.getByRole('button', { name: 'Restore · Old plan' }));
  expect(await screen.findByText('Couldn’t restore “Old plan”.')).toBeInTheDocument();
  expect(screen.getByRole('tab', { name: 'Trash 2' })).toBeInTheDocument();
  state.restoreStatus = 204;
  const restored = deferred();
  state.writesWait = restored.promise;
  await user.click(trash.getByRole('button', { name: 'Restore · Old plan' }));
  expect(screen.getByRole('tab', { name: 'Trash 1' })).toBeInTheDocument();
  expect(screen.getByRole('tab', { name: 'Plans 1' })).toBeInTheDocument();
  /* The row and its Restore left the Trash, so focus moved to the heading. */
  expect(screen.getByRole('heading', { level: 1, name: 'Library' })).toHaveFocus();
  await act(async () => restored.resolve());
  await waitFor(() => expect(state.pages.find(row => row.page_id === 'old')?.trashed_at).toBeNull());
  expect(pageWrites()).toEqual([['POST', '/pages/old/restore'], ['POST', '/pages/old/restore']]);
  expect(screen.queryByText('Couldn’t restore “Old plan”.')).toBeNull();
  /* The Trash is a view: choosing it and leaving it save no filter. */
  await user.click(screen.getByRole('tab', { name: 'All 2' }));
  expect(screen.getByRole('button', { name: 'Old plan' })).toBeInTheDocument();
  expect(vi.mocked(authFetch).mock.calls.filter(([, options]) => options?.method === 'PATCH')).toEqual([]);
});

it('says the Trash is empty and how long a page stays there', async () => {
  fixture([summary]);
  render(<FactoryLibrary projects={[project]} serverOnline />);
  await screen.findByRole('tab', { name: 'All 1' });
  fireEvent.click(screen.getByRole('tab', { name: 'Trash 0' }));
  expect(screen.getByText('The Trash is empty.')).toBeInTheDocument();
  expect(screen.getByText('A page you move to the Trash stays here for 30 days, then Cowork removes it for good.'))
    .toBeInTheDocument();
});

it('leaves a trashed page out of All, its kind tab and search, and asks for the Trash only in the list read', async () => {
  const state = fixture([summary, trashed('gone', 'Trashed retry notes', 'findings', 10 * DAY)]);
  /* The search answer carries the trashed page too, as a sidecar that ignored the default would send it. */
  const serve = vi.mocked(authFetch).getMockImplementation()!;
  vi.mocked(authFetch).mockImplementation((url, options) => new URL(url).searchParams.has('q')
    ? Promise.resolve(json({ pages: state.pages })) : serve(url, options));
  render(<FactoryLibrary projects={[project]} serverOnline />);
  expect(await screen.findByRole('tab', { name: 'All 1' })).toBeInTheDocument();
  expect(screen.getByRole('tab', { name: 'Findings 1' })).toBeInTheDocument();
  expect(screen.getByRole('tab', { name: 'Trash 1' })).toBeInTheDocument();
  fireEvent.change(screen.getByRole('textbox', { name: 'Search the Library' }), { target: { value: 'retry' } });
  expect(await screen.findByRole('button', { name: summary.title })).toBeInTheDocument();
  expect(screen.queryByText('Trashed retry notes')).toBeNull();
  const reads = vi.mocked(authFetch).mock.calls.map(([url]) => new URL(url)).filter(url => url.pathname.endsWith('/pages'));
  const searches = reads.filter(url => url.searchParams.has('q'));
  expect(searches.length).toBeGreaterThan(0);
  expect(searches.map(url => url.searchParams.get('include_trashed'))).toEqual(searches.map(() => null));
  const lists = reads.filter(url => !url.searchParams.has('q'));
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
  expect(await screen.findByText('Page moved to the trash.')).toBeInTheDocument();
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
  expect(await screen.findByRole('heading', { level: 1, name: summary.title })).toHaveFocus();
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
  expect(await screen.findByText('Page moved to the trash.')).toBeInTheDocument();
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
  expect(await screen.findByText('Page moved to the trash.')).toBeInTheDocument();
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
  await user.click(await screen.findByRole('menuitem', { name: 'Move to Trash' }));
  expect(await screen.findByText('Couldn’t move “The retry race” to the Trash.')).toBeInTheDocument();
  /* The list read after the failure shows the page where the sidecar put it. */
  expect(await screen.findByRole('tab', { name: 'Trash 1' })).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Retry · ' + summary.title }));
  expect(await screen.findByText('Page moved to the trash.')).toBeInTheDocument();
  expect(screen.queryByText('Couldn’t move “The retry race” to the Trash.')).toBeNull();
  expect(screen.getByRole('tab', { name: 'Trash 1' })).toBeInTheDocument();

  await user.click(screen.getByRole('tab', { name: 'Trash 1' }));
  await user.click(within(screen.getByRole('tabpanel')).getByRole('button', { name: 'Restore · ' + summary.title }));
  await waitFor(() => expect(state.pages[0].trashed_at).toBeNull());
  await user.click(screen.getByRole('button', { name: 'Undo · ' + summary.title }));
  await waitFor(() => expect(pageWrites()).toHaveLength(4));
  await settle();
  expect(screen.queryByText('Couldn’t restore “The retry race”.')).toBeNull();
  expect(screen.getByRole('tab', { name: 'All 1' })).toBeInTheDocument();
  /* The Trash tab, still shown, doesn't hold the page Undo put back. */
  expect(screen.getByRole('heading', { level: 1, name: 'Library' })).toHaveFocus();
  expect(pageWrites()).toEqual([
    ['DELETE', '/pages/p1'], ['DELETE', '/pages/p1'], ['POST', '/pages/p1/restore'], ['POST', '/pages/p1/restore'],
  ]);
});

it('follows a page moved to the Trash into the Trash tab with 30 days left before the sidecar answers', async () => {
  const user = userEvent.setup();
  const state = fixture([summary]);
  render(<FactoryLibrary projects={[project]} serverOnline />);
  await screen.findByRole('tab', { name: 'All 1' });
  const deleted = deferred();
  state.writesWait = deleted.promise;
  await user.click(screen.getByRole('button', { name: 'Page actions · ' + summary.title }));
  await user.click(await screen.findByRole('menuitem', { name: 'Move to Trash' }));
  await user.click(screen.getByRole('tab', { name: 'Trash 1' }));
  let trash = within(screen.getByRole('tabpanel'));
  expect(trash.getByText(summary.title)).toBeInTheDocument();
  expect(trash.getByText('30 days left')).toBeInTheDocument();
  await act(async () => deleted.resolve());
  await waitFor(() => expect(state.pages[0].purge_at).not.toBeNull());
  await settle();
  trash = within(screen.getByRole('tabpanel'));
  expect(trash.getByText('30 days left')).toBeInTheDocument();
});

it('puts the Trash after the kind tabs, lists the newest move first, and turns search and the filters off there', async () => {
  const user = userEvent.setup();
  const now = Date.now();
  fixture([
    summary,
    { ...trashed('older', 'Older plan', 'plan', 25 * DAY), trashed_at: new Date(now - 5 * DAY).toISOString() },
    { ...trashed('due', 'Due finding', 'findings', -2 * 60 * 60 * 1000), trashed_at: new Date(now - 31 * DAY).toISOString() },
    { ...trashed('newer', 'Newer plan', 'plan', 29 * DAY), trashed_at: new Date(now - DAY / 2).toISOString() },
  ]);
  render(<FactoryLibrary projects={[project]} serverOnline />);
  await screen.findByRole('tab', { name: 'All 1' });
  expect(screen.getAllByRole('tab').map(tab => tab.textContent)).toEqual([
    'All 1', 'Findings 1', 'Plans 0', 'Answers 0', 'Project notes 0', 'Sources 0', 'Trash 3',
  ]);
  const controls = () => [
    screen.getByRole('textbox', { name: 'Search the Library' }),
    screen.getByRole('combobox', { name: 'Work item' }),
    screen.getByRole('combobox', { name: 'Read state' }),
  ];
  await waitFor(() => { for (const control of controls()) expect(control).toBeEnabled(); });
  await user.click(screen.getByRole('tab', { name: 'Trash 3' }));
  for (const control of controls()) expect(control).toBeDisabled();
  const panel = screen.getByRole('tabpanel');
  expect([...panel.querySelectorAll('[data-page-id]')].map(row => row.getAttribute('data-page-id')))
    .toEqual(['newer', 'older', 'due']);
  /* A page past its purge time reads as its last day until the sidecar's purge removes it. */
  expect(within(panel).getByText('1 day left')).toBeInTheDocument();
  expect(within(panel).queryByText('0 days left')).toBeNull();
  await user.click(screen.getByRole('tab', { name: 'All 1' }));
  for (const control of controls()) expect(control).toBeEnabled();
});

it('makes no search read for a move the list shows first, and searches again once the list read lands', async () => {
  const user = userEvent.setup();
  const state = fixture([summary, { ...summary, page_id: 'p2', title: 'Second retry note' }]);
  render(<FactoryLibrary projects={[project]} serverOnline />);
  await screen.findByRole('tab', { name: 'All 2' });
  const searches = () => vi.mocked(authFetch).mock.calls.filter(([url]) => new URL(url).searchParams.has('q')).length;
  fireEvent.change(screen.getByRole('textbox', { name: 'Search the Library' }), { target: { value: 'retry' } });
  expect(await screen.findByRole('button', { name: 'Second retry note' })).toBeInTheDocument();
  await settle();
  const before = searches();
  expect(before).toBeGreaterThan(0);
  const deleted = deferred();
  state.writesWait = deleted.promise;
  await user.click(screen.getByRole('button', { name: 'Page actions · ' + summary.title }));
  await user.click(await screen.findByRole('menuitem', { name: 'Move to Trash' }));
  expect(screen.queryByRole('button', { name: summary.title })).toBeNull();
  await settle();
  expect(searches()).toBe(before);
  await act(async () => deleted.resolve());
  await waitFor(() => expect(searches()).toBe(before + 1));
  await settle();
  expect(searches()).toBe(before + 1);
  expect(screen.getByRole('button', { name: 'Second retry note' })).toBeInTheDocument();
});

it('keeps the Undo of a move to the Trash for 10 seconds', async () => {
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

it('applies one action to the displayed range, skips protected pages in Trash, and undoes once', async () => {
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
  fireEvent.click(selectRange().getByRole('button', { name: 'Move to Trash' }));
  expect(await screen.findByText('2 pages moved to the trash.')).toBeInTheDocument();
  await screen.findByRole('tab', { name: 'Trash 2' });
  expect(screen.getByRole('button', { name: 'State' })).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Undo · 2 pages moved to the trash.' }));
  await screen.findByRole('tab', { name: 'All 3' });
  const box = screen.getByRole('checkbox', { name: 'Select State' });
  await user.click(box);
  expect(screen.getByRole('toolbar', { name: '1 selected' })).toBeInTheDocument();
  fireEvent.keyDown(box, { key: 'Escape' });
  expect(screen.queryByRole('toolbar')).toBeNull();
  expect(markRequests()).toHaveLength(0);
});

it('snoozes from the row menu and the reader, and searches waiting pages by body', async () => {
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
  const readState = screen.getByRole('combobox', { name: 'Read state' });
  await user.click(readState);
  await user.click(screen.getByRole('option', { name: 'Remind me later' }));
  expect(screen.getByText(/^Until /)).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: summary.title })).toBeNull();
  const checkbox = screen.getByRole('checkbox', { name: 'Select State' });
  await user.click(checkbox);
  fireEvent.keyDown(checkbox, { key: 'z' });
  expect(await screen.findByRole('menuitem', { name: /Tomorrow/ })).toBeInTheDocument();
  await user.keyboard('{Escape}');
  const search = screen.getByRole('textbox');
  await user.type(search, 'z');
  expect(screen.queryByRole('menu')).toBeNull();
  expect(search).toHaveValue('z');
  fireEvent.change(search, { target: { value: 'only inside' } });
  await user.click(await screen.findByRole('button', { name: 'Remind now · State' }));
  await screen.findByText('No pages are waiting for a reminder.');
  expect(actions.calls.map(({ action }) => action)).toEqual(['remind', 'remind_now']);
  fireEvent.change(search, { target: { value: '' } });
  await user.click(readState);
  await user.click(screen.getByRole('option', { name: 'Unread first' }));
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
    await user.click(await screen.findByRole('button', { name: 'Remote finding' }));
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
  await user.click(within(screen.getByRole('toolbar', { name: '1 selected' })).getByRole('button', { name: 'Move to Trash' }));
  expect(await screen.findByText('0 pages moved to the trash.')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: /^Undo/ })).toBeNull();
  expect(screen.getByRole('tab', { name: 'Trash 0' })).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Project state' })).toBeInTheDocument();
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
  const select = screen.getByRole('combobox', { name: 'Read state' });
  await user.click(select);
  await user.click(screen.getByRole('option', { name: 'Remind me later' }));
  expect(screen.getByText('No pages are waiting for a reminder.')).toBeInTheDocument();
  if (condition === 'offline') view.rerender(<FactoryLibrary projects={[project]} serverOnline={false} />);
  await user.click(select);
  await user.click(screen.getByRole('option', { name: 'Unread first' }));
  expect(screen.getByRole('button', { name: summary.title })).toBeInTheDocument();
  await user.click(select);
  await user.click(screen.getByRole('option', { name: 'Remind me later' }));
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
  const item = screen.getByRole('combobox', { name: 'Work item' });
  await user.click(item);
  await user.click(screen.getByRole('option', { name: 'Fix login' }));
  expect(screen.queryByRole('toolbar')).toBeNull();
  await user.click(screen.getByRole('combobox', { name: 'Read state' }));
  await user.click(screen.getByRole('option', { name: 'Remind me later' }));
  expect(item).toHaveTextContent('Fix login');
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
  expect(screen.getByRole('combobox', { name: 'Read state' })).toHaveTextContent('Remind me later');
});

it('opens a Library list row in the workspace without changing the list view', async () => {
  fixture([summary]);
  const open = vi.fn();
  render(<FactoryLibrary projects={[project]} serverOnline onOpenPage={open} />);
  fireEvent.click(await screen.findByRole('button', { name: summary.title }));
  expect(open).toHaveBeenCalledExactlyOnceWith({ id: summary.page_id, title: summary.title, projectId: summary.project_id }, false);
  expect(screen.getByRole('tab', { name: 'All 1' })).toBeVisible();
});

it('restores a page by ID, marks it read only when shown, and keeps its Versions panel', async () => {
  const state = fixture([summary]);
  const props = { pageId: summary.page_id, requests: new LibraryRequests(), serverOnline: true,
    onOpenPage: vi.fn(), onOutcome: vi.fn(), onList: vi.fn(), onBack: vi.fn() };
  const view = render(<FactoryLibraryTab {...props} active={false} />);
  await screen.findByText(state.markdown);
  expect(state.pages[0].read_at).toBeNull();
  view.rerender(<FactoryLibraryTab {...props} active />);
  await waitFor(() => expect(state.pages[0].read_at).not.toBeNull());
  expect(props.onOutcome).toHaveBeenCalledWith('ready', summary.title, { id: FIX_LOGIN, title: 'Fix login' });
  expect(screen.getByRole('button', { name: 'Versions' })).toBeVisible();
});

it('closes only an absent restored page and retries an unreachable page', async () => {
  const state = fixture([summary]);
  state.pageErrors[summary.page_id] = 503;
  const props = { pageId: summary.page_id, requests: new LibraryRequests(), serverOnline: true,
    onOpenPage: vi.fn(), onOutcome: vi.fn(), onList: vi.fn(), onBack: vi.fn() };
  render(<FactoryLibraryTab {...props} />);
  await screen.findByRole('button', { name: 'Retry' });
  expect(props.onOutcome).toHaveBeenCalledWith('error');
  expect(props.onOutcome).not.toHaveBeenCalledWith('missing');
  state.pageErrors[summary.page_id] = 404;
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
  await waitFor(() => expect(props.onOutcome).toHaveBeenCalledWith('missing'));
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
  await user.click(await screen.findByRole('button', { name: 'Remote finding' }));
  const heading = await screen.findByRole('heading', { name: remote.title });
  await waitFor(() => expect(screen.getByRole('button', { name: 'Mark unread' })).toBeEnabled());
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

it('keeps the open Versions panel when the initial epoch arrives and marks the displayed version once', async () => {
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
  fireEvent.click(await screen.findByRole('button', { name: 'Versions' }));
  await waitFor(() => expect(markRequests()).toHaveLength(1));
  await act(async () => initialListing.resolve());
  await waitFor(() => expect(Stream.instances).toHaveLength(1));
  expect(markRequests()[0][1]?.signal?.aborted).toBe(false);
  await act(async () => readMark.resolve());
  await waitFor(() => expect(state.pages[0].read_at).not.toBeNull());
  expect(markRequests()).toHaveLength(1);
  expect(screen.getByRole('button', { name: 'Versions' })).toHaveAttribute('aria-pressed', 'true');
});

it.each(['reactivated', 'opened again'])('marks a page read again when it is %s after Mark unread', async transition => {
  const state = fixture([summary]);
  const props = workspacePageProps();
  const visit = {};
  const view = render(<FactoryLibraryTab {...props} navigation={visit} />);
  const unread = await screen.findByRole('button', { name: 'Mark unread' });
  await waitFor(() => expect(unread).toBeEnabled());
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
  const state = fixture([{ ...summary, kind: 'note' }]);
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
  await user.click(await screen.findByRole('menuitem', { name: 'Move to Trash' }));
  await screen.findByRole('tab', { name: 'Trash 1' });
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
  const reader = view.container.querySelector<HTMLElement>('.library-reader')!;
  reader.scrollTop = 420;
  fireEvent.scroll(reader);
  view.unmount();
  const back = render(<FactoryLibraryTab {...props} navigation={visit} epoch={state.epoch} />);
  await screen.findByText(state.markdown);
  expect(back.container.querySelector('.library-reader')!.scrollTop).toBe(420);
  expect(reads()).toHaveLength(1);
});

it('shows the project picker only when there is a second project to pick', async () => {
  fixture([summary]);
  const view = render(<FactoryLibrary projects={[project]} serverOnline />);
  await screen.findByRole('button', { name: summary.title });
  expect(screen.getByRole('heading', { name: 'Library' })).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Add to the Library' })).toBeInTheDocument();
  expect(screen.queryByRole('combobox', { name: 'Project' })).toBeNull();
  expect(screen.getByRole('textbox', { name: 'Search the Library' })).toHaveAttribute('placeholder', 'Search the Library');
  view.rerender(<FactoryLibrary projects={[project, { id: 'second', name: 'Second' }]} serverOnline />);
  expect(screen.getByRole('combobox', { name: 'Project' })).toHaveTextContent('Auth');
  expect(screen.getByRole('button', { name: 'Add to the Library' })).toBeInTheDocument();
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
  await user.click(screen.getByRole('combobox', { name: 'Read state' }));
  await user.click(screen.getByRole('option', { name: 'Show: unread only' }));
  expect(await screen.findByRole('tab', { name: 'All 3' })).toBeInTheDocument();
  expect(screen.getByRole('tab', { name: 'Findings 3' })).toBeInTheDocument();
  expect(screen.getByRole('tab', { name: 'Plans 0' })).toBeInTheDocument();
  expect(screen.getByRole('tab', { name: 'Sources 0' })).toBeInTheDocument();
  expect(screen.getByRole('tab', { name: 'Trash 0' })).toBeInTheDocument();
  await user.click(screen.getByRole('combobox', { name: 'Read state' }));
  await user.click(screen.getByRole('option', { name: 'Unread first' }));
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

it('names a folder page’s file on its gray line and its date in the time column, and keeps a Cowork page’s line', async () => {
  const now = new Date().toISOString();
  fixture([
    folderPage('flake', 'source', 'Login flake: the cookie parser throws', 'reports/2026-12-04-login-flake.md',
      { updated_at: '2025-12-04T10:00:00Z' }),
    folderPage('readme', 'readme', 'README', 'README.md', { updated_at: now }),
    { ...summary, file_origin: 'cowork' },
    { ...summary, page_id: 'older', title: 'Written before the field' },
    { ...folderPage('context', 'context', 'Context', 'context.md'), file_origin: 'cowork' },
    folderPage('trashed', 'source', 'Session store', 'design/Session store.md', {
      trashed_at: summary.updated_at, purge_at: new Date(Date.now() + 20 * DAY).toISOString(),
    }),
  ]);
  render(<FactoryLibrary projects={[project]} serverOnline />);
  expect(await screen.findByRole('tab', { name: 'All 5' })).toBeInTheDocument();
  const path = within(pageRow('flake')!).getByText('reports/2026-12-04-login-flake.md');
  // The gray line holds the path alone and cuts it short rather than wrapping.
  expect(path).toHaveClass('truncate', 'text-ink-3');
  expect(within(pageRow('flake')!).getByText('Dec 4').closest('time')).toHaveAttribute('dateTime', '2025-12-04T10:00:00Z');
  expect(within(pageRow('readme')!).getByText('README.md')).toHaveClass('truncate');
  expect(within(pageRow('readme')!).queryByText(/Auth/)).toBeNull();
  expect(within(pageRow('readme')!).getByText('today').tagName).toBe('TIME');
  // A page Cowork wrote, or one from a sidecar that sends no origin, keeps its work item or project.
  expect(within(pageRow('p1')!).getByText('Fix login')).toHaveClass('truncate');
  expect(within(pageRow('p1')!).queryByText(summary.path)).toBeNull();
  expect(within(pageRow('older')!).getByText('Fix login')).toBeInTheDocument();
  expect(within(pageRow('context')!).getByText('Auth')).toBeInTheDocument();
  expect(within(pageRow('context')!).queryByText('context.md')).toBeNull();
  fireEvent.click(screen.getByRole('tab', { name: 'Sources 1' }));
  expect(within(pageRow('flake')!).getByText('reports/2026-12-04-login-flake.md')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('tab', { name: 'Trash 1' }));
  expect(within(pageRow('trashed')!).getByText('design/Session store.md')).toHaveClass('truncate');
});

/* happy-dom has no layout. This gives the Library's scroll element a 600 px
   view and each drawn row the height the list estimates for a row it hasn't
   measured, stacked from the top of the scroll element's content, so the list
   draws the rows a real window would, and each window below is exact. */
const ROW_PX = ESTIMATED_ROW_PX;
function layOutRows() {
  const scroller = () => document.querySelector<HTMLElement>('.overflow-y-auto');
  const rect = Element.prototype.getBoundingClientRect;
  const spies = [
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(function (this: HTMLElement) {
      return this === scroller() ? 600 : 0;
    }),
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) {
      return this.dataset.index === undefined ? 0 : ROW_PX;
    }),
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      const index = this instanceof HTMLElement ? this.dataset.index : undefined;
      if (index === undefined) return rect.call(this);
      return new DOMRect(0, Number(index) * ROW_PX - (scroller()?.scrollTop ?? 0), 800, ROW_PX);
    }),
  ];
  onTestFinished(() => { for (const spy of spies) spy.mockRestore(); });
  return {
    drawn: () => [...document.querySelectorAll<HTMLElement>('[role="tabpanel"] [data-page-id]')].map(row => row.dataset.pageId),
    scrollTo(top: number) {
      const element = scroller()!;
      element.scrollTop = top;
      fireEvent.scroll(element);
    },
  };
}
const findings = (count: number, title = (n: number) => 'Finding ' + n) =>
  Array.from({ length: count }, (_, n) => ({ ...summary, page_id: 'f' + n, title: title(n) }));

it('draws every row of a list that holds up to DRAW_EVERY_ROW_UP_TO pages, and only the rows in view of a longer one', async () => {
  const state = fixture(findings(DRAW_EVERY_ROW_UP_TO));
  const layout = layOutRows();
  render(<FactoryLibrary projects={[project]} serverOnline />);
  expect(await screen.findByRole('tab', { name: 'All 100' })).toBeInTheDocument();
  expect(layout.drawn()).toHaveLength(DRAW_EVERY_ROW_UP_TO);
  state.pages = findings(DRAW_EVERY_ROW_UP_TO + 1);
  act(() => Stream.instances[0].event('auth', 8));
  expect(await screen.findByRole('tab', { name: 'All 101' })).toBeInTheDocument();
  // The ten rows that meet the 600 px view, and 8 rows past its bottom edge.
  expect(layout.drawn()).toEqual(Array.from({ length: 18 }, (_, n) => 'f' + n));
  layout.scrollTo(50 * ROW_PX);
  // Rows 50 to 59 meet the view; 8 rows past each edge.
  expect(layout.drawn()).toEqual(Array.from({ length: 26 }, (_, n) => 'f' + (n + 42)));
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
  expect(layout.drawn()).toEqual([...Array.from({ length: 18 }, (_, n) => 'f' + n), 'f95']);
  expect(focused, 'the row stayed in the document').toBeInTheDocument();
  expect(focused).toHaveFocus();
});

it('counts, searches, switches tabs and selects a range across rows a long list hasn’t drawn', async () => {
  const user = userEvent.setup();
  fixture([
    ...findings(150, n => (n % 4 ? 'Retry needle ' : 'Finding ') + n),
    ...Array.from({ length: 1120 }, (_, n) => folderPage('s' + n, 'source', 'Note ' + n, `archive/2025/drafts/n${n}.md`)),
  ]);
  const layout = layOutRows();
  render(<FactoryLibrary projects={[project]} serverOnline />);
  // Counts take the locale's grouping, as the boards draw them.
  expect(await screen.findByRole('tab', { name: 'All 1,270' })).toBeInTheDocument();
  expect(screen.getByRole('tab', { name: 'Findings 150' })).toBeInTheDocument();
  expect(screen.getByRole('tab', { name: 'Sources 1,120' })).toBeInTheDocument();
  expect(layout.drawn()).toHaveLength(18);
  expect(pageRow('s1119')).toBeNull();

  // Shift-click picks every page between the two rows, drawn or not, and the first row keeps focus drawn.
  fireEvent.click(screen.getByRole('button', { name: 'Finding 0' }), { metaKey: true });
  expect(pageRow('f0')).toHaveFocus();
  layout.scrollTo(1270 * ROW_PX - 600);
  expect(pageRow('f0')).not.toBeNull();
  expect(pageRow('f60')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Note 1119' }), { shiftKey: true });
  expect(screen.getByRole('toolbar', { name: '1,270 selected' })).toBeInTheDocument();

  await user.click(screen.getByRole('tab', { name: 'Sources 1,120' }));
  expect(screen.queryByRole('toolbar')).toBeNull();
  // The tab keeps the scroll element's place, past the shorter tab's end, so it shows its last rows.
  expect(layout.drawn()).toEqual(Array.from({ length: 18 }, (_, n) => 's' + (n + 1102)));
  layout.scrollTo(0);
  expect(layout.drawn()).toEqual(Array.from({ length: 18 }, (_, n) => 's' + n));
  expect(within(pageRow('s0')!).getByText('archive/2025/drafts/n0.md')).toBeInTheDocument();

  await user.click(screen.getByRole('tab', { name: 'All 1,270' }));
  await user.type(screen.getByRole('textbox', { name: 'Search the Library' }), 'needle');
  // 112 pages match, so the list still draws only the rows in view, and only matches.
  await waitFor(() => expect(layout.drawn()[0]).toBe('f1'));
  expect(layout.drawn()).toHaveLength(18);
  expect(layout.drawn().every(id => Number(id!.slice(1)) % 4)).toBe(true);
  expect(screen.getByRole('tab', { name: 'All 1,270' })).toBeInTheDocument();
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
