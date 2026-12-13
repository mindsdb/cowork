import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';
import { authFetch } from '../../api';
import { LibraryPage, WorkItemDescription } from './LibraryPage';
import type { FileRestore, PageFileState, PageSummary } from './pages';

vi.mock('../../api', async importOriginal => ({
  ...await importOriginal<typeof import('../../api')>(),
  authFetch: vi.fn(),
  BASE: 'http://localhost/api/v1',
}));
afterEach(() => { vi.resetAllMocks(); });

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

const summary: PageSummary = {
  page_id: 'p1', project_id: 'auth', project_name: 'Auth', kind: 'findings', title: 'Clock test',
  path: 'findings/2026-12-04-clock-test-p1.md', work_item_id: null, work_item_title: null,
  writer_session_id: 'build-12a', writer_flow_agent: 'build', read_at: null, asked: null, head_version: 1,
  updated_at: '2026-12-04T22:41:00Z', trashed_at: null, purge_at: null, file_missing: false,
};

/* What the page's file holds on disk. `other_text` is valid text that
   differs from the head, which the sidecar keeps as a new version. */
type Disk = PageFileState | 'other_text';

/* The sidecar's page, Restore file, version list and version restore routes
   for one page, with its file on disk as `disk` says. */
function sidecar(page: PageSummary, disk: Disk) {
  const state = {
    disk, head: page.head_version,
    /* A status Restore file fails with instead of looking at the file. */
    fileStatus: 0,
    /* While set, Restore file waits for it. */
    fileWait: null as Promise<void> | null,
    /* Each Restore file request's body. */
    fileRequests: [] as FileRestore[],
    pageReads: 0,
    /* A status the page read fails with. */
    readStatus: 0,
    /* The code a version restore's 409 names, or null for a restore that saves. */
    restoreRefusal: null as string | null,
  };
  vi.mocked(authFetch).mockImplementation(async (url, options = {}) => {
    const [, id, route] = new URL(url).pathname.match(/\/pages\/([^/]+)(\/.+)?$/) ?? [];
    if (id !== page.page_id) return json({ detail: 'not_found' }, 404);
    if (route === '/file') {
      const request: FileRestore = JSON.parse(String(options.body));
      state.fileRequests.push(request);
      if (state.fileWait) await state.fileWait;
      if (state.fileStatus) return json({}, state.fileStatus);
      if (state.disk === 'other_text') {
        state.head += 1;
        state.disk = 'ok';
        return json({ detail: { error: 'file_changed' } }, 409);
      }
      if (state.disk !== 'ok' && state.disk !== 'missing' && !request.confirmed) {
        return json({ detail: { error: 'file_state_changed' } }, 409);
      }
      state.disk = 'ok';
      return new Response(null, { status: 204 });
    }
    if (route === '/versions') {
      return json({ versions: Array.from({ length: state.head }, (_, index) => ({
        page_id: id, version: state.head - index, sha256: 'sha', base_version: null, actor: { kind: 'session', id: 'build-12a' },
        summary: null, restored_from: null, created_at: '2026-12-04T22:41:00Z',
      })) });
    }
    if (route?.endsWith('/restore')) {
      return state.restoreRefusal ? json({ detail: { error: state.restoreRefusal } }, 409)
        : json({ page_id: id, version: ++state.head, concurrent_with: null }, 201);
    }
    state.pageReads += 1;
    if (state.readStatus) return json({}, state.readStatus);
    /* A read keeps valid outside text as a new version, as the sidecar's outside-change check does. */
    if (state.disk === 'other_text') {
      state.head += 1;
      state.disk = 'ok';
    }
    return json({
      ...page, head_version: state.head, version: state.head, body_markdown: 'Version ' + state.head + ' of the page.',
      file_state: state.disk,
    });
  });
  return state;
}

const pageProps = {
  listed: true, connected: true, onList: () => {}, onLinkedPage: () => {}, onDisplayed: () => {},
  onMarkUnread: () => {}, markDisabled: false, markError: null,
};

const heading = () => screen.getByRole('heading', { level: 1, name: summary.title });
const MISSING = 'Clock test: its file is missing on disk.';
/* The page's line names only the reason, as the canvas draws it. The Versions
   panel, which holds Restore back, adds that the page is read-only. */
const NOT_TEXT = 'This file isn’t valid UTF-8 text.';
const READ_ONLY = NOT_TEXT + ' The page shows its last version, read-only.';

it('checks a linked page again when its file changes into a link and back at the same version', async () => {
  const state = sidecar(summary, 'ok');
  const opened = { ...summary, file_state: 'ok' as const, version: summary.head_version, body_markdown: 'Original version.' };
  const view = render(<LibraryPage {...pageProps} summary={summary} opened={opened} />);
  expect(screen.getByText('Original version.')).toBeInTheDocument();
  expect(state.pageReads).toBe(0);
  state.disk = 'link';
  view.rerender(<LibraryPage {...pageProps} summary={{ ...summary, file_link: true }} opened={opened} />);
  const warning = "This file is a link, so Cowork doesn't read it.";
  expect(await screen.findByText(warning)).toBeInTheDocument();
  state.disk = 'unreadable';
  view.rerender(<LibraryPage {...pageProps} summary={summary} opened={opened} />);
  expect(await screen.findByText('Cowork can’t read this file.')).toBeInTheDocument();
  expect(screen.queryByText(warning)).toBeNull();
});

it('rechecks an initially opened detail when the list already reports its file missing', async () => {
  const state = sidecar(summary, 'missing');
  const opened = { ...summary, file_state: 'ok' as const, version: 1, body_markdown: 'Earlier read.' };
  render(<LibraryPage {...pageProps} summary={{ ...summary, file_missing: true }} opened={opened} />);
  expect(await screen.findByText(MISSING)).toBeInTheDocument();
  expect(state.pageReads).toBe(1);
});

it('writes a missing file at once, keeps Restore file focused while it runs, then moves focus to the heading', async () => {
  const user = userEvent.setup();
  const state = sidecar(summary, 'missing');
  const onFileRestored = vi.fn();
  render(<LibraryPage {...pageProps} summary={summary} onFileRestored={onFileRestored} />);
  expect(await screen.findByText(MISSING)).toBeInTheDocument();
  let release = () => {};
  state.fileWait = new Promise(resolve => { release = resolve; });
  const restore = screen.getByRole('button', { name: 'Restore file' });
  await user.click(restore);
  expect(restore).toHaveAttribute('aria-disabled', 'true');
  expect(restore).toHaveFocus();
  await act(async () => { release(); });
  await waitFor(() => expect(screen.queryByText(MISSING)).toBeNull());
  expect(heading()).toHaveFocus();
  expect(state.fileRequests).toEqual([{ confirmed: false }]);
  expect(onFileRestored).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole('dialog')).toBeNull();
});

it('names the page, not the Library, when the page fails to load, and Retry reads it again', async () => {
  const user = userEvent.setup();
  const state = sidecar(summary, 'ok');
  state.readStatus = 500;
  render(<LibraryPage {...pageProps} summary={summary} />);
  expect(await screen.findByRole('alert')).toHaveTextContent('Couldn’t load this page.');
  state.readStatus = 0;
  await user.click(screen.getByRole('button', { name: 'Retry' }));
  await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
});

it('shows a failed Restore file with Retry, and the retry that writes the file clears both lines', async () => {
  const user = userEvent.setup();
  const state = sidecar(summary, 'missing');
  render(<LibraryPage {...pageProps} summary={summary} />);
  await screen.findByText(MISSING);
  state.fileStatus = 500;
  await user.click(screen.getByRole('button', { name: 'Restore file' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Couldn’t restore the file of “Clock test”.');
  expect(screen.getByText(MISSING)).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Restore file' })).toHaveFocus();
  state.fileStatus = 0;
  await user.click(screen.getByRole('button', { name: 'Retry' }));
  await waitFor(() => expect(screen.queryByText(MISSING)).toBeNull());
  expect(screen.queryByRole('alert')).toBeNull();
  expect(heading()).toHaveFocus();
  expect(state.fileRequests).toEqual([{ confirmed: false }, { confirmed: false }]);
});

it('says the file changed when Restore file finds valid text there, which the sidecar kept as a version', async () => {
  const user = userEvent.setup();
  const state = sidecar(summary, 'missing');
  render(<LibraryPage {...pageProps} summary={summary} />);
  await screen.findByText(MISSING);
  state.disk = 'other_text';
  await user.click(screen.getByRole('button', { name: 'Restore file' }));
  expect(await screen.findByText(
    'The file changed outside Cowork, so Cowork kept it as a new version and left the file as it is.')).toBeInTheDocument();
  await waitFor(() => expect(screen.queryByText(MISSING)).toBeNull());
  expect(await screen.findByText('Version 2 of the page.')).toBeInTheDocument();
  expect(heading()).toHaveFocus();
  expect(state.fileRequests).toEqual([{ confirmed: false }]);
});

it('reads the page again when the file now holds what Cowork can\'t keep, and asks before writing over it', async () => {
  const user = userEvent.setup();
  const state = sidecar(summary, 'missing');
  const onFileRestored = vi.fn();
  render(<LibraryPage {...pageProps} summary={summary} onFileRestored={onFileRestored} />);
  await screen.findByText(MISSING);
  /* An editor puts a Latin-1 copy back at the page's path after the page read. */
  state.disk = 'not_text';
  await user.click(screen.getByRole('button', { name: 'Restore file' }));
  expect(await screen.findByText(NOT_TEXT)).toBeInTheDocument();
  expect(screen.queryByText(MISSING)).toBeNull();
  expect(screen.queryByRole('alert')).toBeNull();
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(state.pageReads).toBe(2);
  expect(onFileRestored).toHaveBeenCalledTimes(1);
  expect(state.disk).toBe('not_text');

  await user.click(screen.getByRole('button', { name: 'Restore file' }));
  const dialog = await screen.findByRole('dialog', { name: 'Restore the file?' });
  expect(dialog).toHaveTextContent('Restore file writes version 1 over the file on disk. '
    + 'Cowork can’t keep that file as a version, so its text is gone after this.');
  await user.click(within(dialog).getByRole('button', { name: 'Restore file' }));
  await waitFor(() => expect(screen.queryByText(NOT_TEXT)).toBeNull());
  expect(state.fileRequests).toEqual([{ confirmed: false }, { confirmed: true }]);
  expect(state.disk).toBe('ok');
});

it('confirms with Cowork\'s primary button, and returns focus through the busy Restore file to the heading', async () => {
  const user = userEvent.setup();
  const state = sidecar(summary, 'not_text');
  render(<LibraryPage {...pageProps} summary={summary} />);
  expect(await screen.findByText(NOT_TEXT)).toBeInTheDocument();
  const restore = screen.getByRole('button', { name: 'Restore file' });
  await user.click(restore);
  let dialog = await screen.findByRole('dialog', { name: 'Restore the file?' });
  await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(restore).toHaveFocus();

  await user.click(restore);
  dialog = await screen.findByRole('dialog', { name: 'Restore the file?' });
  const confirm = within(dialog).getByRole('button', { name: 'Restore file' });
  expect(confirm).toHaveClass('primary');
  expect(confirm).not.toHaveClass('danger-solid');
  let release = () => {};
  state.fileWait = new Promise(resolve => { release = resolve; });
  await user.click(confirm);
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(restore).toHaveFocus();
  expect(restore).toHaveAttribute('aria-disabled', 'true');
  await act(async () => { release(); });
  await waitFor(() => expect(screen.queryByText(NOT_TEXT)).toBeNull());
  expect(heading()).toHaveFocus();
  expect(state.fileRequests).toEqual([{ confirmed: true }]);
});

it('shows a kept kind\'s missing-file line with Restore file alone, and a deletable kind\'s with Remove from the Library', async () => {
  const user = userEvent.setup();
  const kept: PageSummary = { ...summary, kind: 'state', title: 'State' };
  sidecar(kept, 'missing');
  const onMoveToTrash = vi.fn();
  const view = render(<LibraryPage {...pageProps} summary={kept} onMoveToTrash={onMoveToTrash} />);
  expect(await screen.findByText('State: its file is missing on disk.')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Restore file' })).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Remove from the Library' })).toBeNull();
  view.unmount();

  sidecar(summary, 'missing');
  render(<LibraryPage {...pageProps} summary={summary} onMoveToTrash={onMoveToTrash} />);
  await screen.findByText(MISSING);
  await user.click(screen.getByRole('button', { name: 'Remove from the Library' }));
  expect(onMoveToTrash).toHaveBeenCalledWith(summary);
});

it('holds Restore version back on a read-only page and shows why in its place', async () => {
  const user = userEvent.setup();
  sidecar({ ...summary, head_version: 2 }, 'not_text');
  render(<LibraryPage {...pageProps} summary={{ ...summary, head_version: 2 }} />);
  await screen.findByText(NOT_TEXT);
  await user.click(screen.getByRole('button', { name: 'Versions' }));
  const versions = screen.getByRole('complementary', { name: 'Versions' });
  await user.click(await within(versions).findByRole('button', { name: /^Version 1/ }));
  expect(within(versions).getByRole('button', { name: 'Compare with yours' })).toBeInTheDocument();
  expect(within(versions).queryByRole('button', { name: 'Restore version 1' })).toBeNull();
  expect(within(versions).getByText(READ_ONLY)).toBeInTheDocument();
});

it('reads the page again when its file holds a version restore back, and then holds Restore version back', async () => {
  const user = userEvent.setup();
  const state = sidecar({ ...summary, head_version: 2 }, 'ok');
  render(<LibraryPage {...pageProps} summary={{ ...summary, head_version: 2 }} />);
  await screen.findByText('Version 2 of the page.');
  await user.click(screen.getByRole('button', { name: 'Versions' }));
  const versions = screen.getByRole('complementary', { name: 'Versions' });
  await user.click(await within(versions).findByRole('button', { name: /^Version 1/ }));
  await user.click(within(versions).getByRole('button', { name: 'Restore version 1' }));
  const dialog = await screen.findByRole('dialog', { name: 'Restore version 1?' });
  /* The file stopped being valid UTF-8 after the page opened. */
  state.disk = 'not_text';
  state.restoreRefusal = 'page_file_not_text';
  await user.click(within(dialog).getByRole('button', { name: 'Restore' }));
  expect(await within(dialog).findByRole('alert')).toHaveTextContent(READ_ONLY);
  expect(within(dialog).getByRole('button', { name: 'Restore' })).toBeDisabled();
  /* The page read again, so its own line names the reason, and the panel holds Restore back. */
  expect(await screen.findByText(NOT_TEXT)).toBeInTheDocument();
  expect(screen.getAllByText(READ_ONLY)).toHaveLength(2);
  await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(within(versions).queryByRole('button', { name: 'Restore version 1' })).toBeNull();
  await waitFor(() => expect(within(versions).getByRole('heading', { name: 'Versions' })).toHaveFocus());
});

it('shows a work item note\'s missing-file line with Restore file alone, and puts focus on Description after it', async () => {
  const user = userEvent.setup();
  const note: PageSummary = { ...summary, page_id: 'note-1', kind: 'note', title: 'Fix login' };
  const state = sidecar(note, 'missing');
  render(<WorkItemDescription notesPageId="note-1" />);
  expect(await screen.findByText('Fix login: its file is missing on disk.')).toBeInTheDocument();
  expect(screen.getByText('Version 1 of the page.')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Remove from the Library' })).toBeNull();
  await user.click(screen.getByRole('button', { name: 'Restore file' }));
  await waitFor(() => expect(screen.queryByText('Fix login: its file is missing on disk.')).toBeNull());
  expect(screen.getByRole('region', { name: 'Description' })).toHaveFocus();
  expect(state.fileRequests).toEqual([{ confirmed: false }]);
});

it('shows a work item note\'s read-only line and asks before Restore file writes over it', async () => {
  const user = userEvent.setup();
  const note: PageSummary = { ...summary, page_id: 'note-1', kind: 'note', title: 'Fix login' };
  const state = sidecar(note, 'not_text');
  render(<WorkItemDescription notesPageId="note-1" />);
  expect(await screen.findByText(NOT_TEXT)).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Restore file' }));
  const dialog = await screen.findByRole('dialog', { name: 'Restore the file?' });
  await user.click(within(dialog).getByRole('button', { name: 'Restore file' }));
  await waitFor(() => expect(screen.queryByText(NOT_TEXT)).toBeNull());
  expect(state.fileRequests).toEqual([{ confirmed: true }]);
});

it('opens a note link at its fragment in the requested pane and ignores it after leaving', async () => {
  const open = vi.fn();
  let resolve!: (value: Response) => void;
  const note = { ...summary, version: 1, body_markdown: '[Plan](library:plan#L4)' };
  const target = { ...summary, title: 'The plan', page_id: 'plan', version: 1, body_markdown: 'Plan.' };
  vi.mocked(authFetch).mockImplementation(async path => path.endsWith('/p1') ? json(note)
    : new Promise<Response>(done => { resolve = done; }));
  const view = render(<WorkItemDescription notesPageId="p1" onOpenPage={open} />);
  const link = await screen.findByRole('button', { name: 'Plan' });
  fireEvent.click(link, { metaKey: true });
  await act(async () => resolve(json(target)));
  expect(open).toHaveBeenCalledExactlyOnceWith({ id: 'plan', title: 'The plan', projectId: 'auth', line: 4 }, true, target);
  fireEvent.click(link);
  view.rerender(<WorkItemDescription notesPageId="p1" onOpenPage={open} navigationActive={false} />);
  await act(async () => resolve(json(target)));
  expect(open).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole('button', { name: 'Done' })).toBeNull();
});

/* A file from the project's own Library folder, listed at `path`. */
const folderSource = (page_id: string, title: string, path: string): PageSummary => ({
  ...summary, page_id, kind: 'source', title, path, file_origin: 'folder', writer_session_id: null, writer_flow_agent: null,
});

/* A file the listing found in the project's own Library folder keeps its own
   name, with no page id in it, so the note's link finds the page by its path
   in the project's list. */
it('opens a note link to a file from the project\'s own Library folder by its path in the project\'s list', async () => {
  const open = vi.fn();
  const note = { ...summary, kind: 'note', version: 1, path: 'note/2026-12-04-auth-p1.md',
    body_markdown: '[Session store](../design/Session%20store.md#L2) [Gone](../design/gone.md)' } as const;
  const folderPage = folderSource('pg_folder', 'Session store', 'design/Session store.md');
  const target = { ...folderPage, version: 1, body_markdown: 'Store.' };
  const lists: string[] = [];
  vi.mocked(authFetch).mockImplementation(async url => {
    const { pathname, searchParams } = new URL(url);
    if (pathname.endsWith('/pages')) {
      lists.push(searchParams.toString());
      return json({ pages: [summary, folderPage], watcher_stopped: null });
    }
    return pathname.endsWith('/p1') ? json(note) : pathname.endsWith('/pg_folder') ? json(target) : json({}, 404);
  });
  render(<WorkItemDescription notesPageId="p1" onOpenPage={open} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Session store' }));
  await waitFor(() => expect(open).toHaveBeenCalledExactlyOnceWith(
    { id: 'pg_folder', title: 'Session store', projectId: 'auth', line: 2 }, false, target));
  expect(lists).toEqual(['project_id=auth&include_reminded=true']);

  fireEvent.click(screen.getByRole('button', { name: 'Gone' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Page not found');
  expect(open).toHaveBeenCalledTimes(1);
});

/* The sidecar takes a page id from a file's name only at a path in Cowork's
   own pattern (created_page_id), so it lists a user's copy of Cowork's file
   at another path as a page of its own under a new id. The note's link opens
   the page the project lists at that path. */
it('opens a note link to a file from the project\'s own Library folder whose name carries another page\'s id', async () => {
  const open = vi.fn();
  const id = 'pg_0123456789abcdef0123456789abcdef';
  const original = { ...summary, page_id: id, path: `findings/2026-01-01-trace-${id}.md`, version: 1, body_markdown: 'Original.' };
  const folderPage = folderSource('pg_folder', 'Trace', `archive/2026-01-01-trace-${id}.md`);
  const target = { ...folderPage, version: 1, body_markdown: 'Archived.' };
  const note = { ...summary, kind: 'note', version: 1, path: 'note/2026-12-04-auth-p1.md',
    body_markdown: `[Trace](../${folderPage.path})` } as const;
  vi.mocked(authFetch).mockImplementation(async url => {
    const { pathname } = new URL(url);
    if (pathname.endsWith('/pages')) return json({ pages: [summary, original, folderPage], watcher_stopped: null });
    const read = [note, original, target].find(page => pathname.endsWith('/' + page.page_id));
    return read ? json(read) : json({}, 404);
  });
  render(<WorkItemDescription notesPageId="p1" onOpenPage={open} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Trace' }));
  await waitFor(() => expect(open).toHaveBeenCalledExactlyOnceWith(
    { id: 'pg_folder', title: 'Trace', projectId: 'auth' }, false, target));
  expect(screen.queryByRole('alert')).toBeNull();
});

/* Git on macOS can write a file's name in NFD, and the listing stores the name
   as the disk spells it, while a link typed on a keyboard is in NFC. APFS
   opens either spelling, so the note's link opens the page. */
it('opens a note link typed in NFC to a file from the project\'s own Library folder whose name is in NFD', async () => {
  const open = vi.fn();
  const note = { ...summary, kind: 'note', version: 1, path: 'note/2026-12-04-auth-p1.md',
    body_markdown: '[Résumé](../reports/R%C3%A9sum%C3%A9.md)' } as const;
  const folderPage = folderSource('pg_folder', 'Résumé', 'reports/Résumé.md');
  const target = { ...folderPage, version: 1, body_markdown: 'Résumé.' };
  vi.mocked(authFetch).mockImplementation(async url => {
    const { pathname } = new URL(url);
    if (pathname.endsWith('/pages')) return json({ pages: [summary, folderPage], watcher_stopped: null });
    return pathname.endsWith('/p1') ? json(note) : pathname.endsWith('/pg_folder') ? json(target) : json({}, 404);
  });
  render(<WorkItemDescription notesPageId="p1" onOpenPage={open} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Résumé' }));
  await waitFor(() => expect(open).toHaveBeenCalledExactlyOnceWith(
    { id: 'pg_folder', title: 'Résumé', projectId: 'auth' }, false, target));
  expect(screen.queryByRole('alert')).toBeNull();
});

/* APFS by default opens a name in any case, so a note's link whose path
   differs from the one listed file's only in case opens that page: no page
   sits at the link's exact path, and one page shares its folded key
   (samePagePath). */
it('opens a note link to a file from the project\'s own Library folder whose path differs only in case', async () => {
  const open = vi.fn();
  const note = { ...summary, kind: 'note', version: 1, path: 'note/2026-12-04-auth-p1.md',
    body_markdown: '[Runbook](../reports/runbook.md)' } as const;
  const folderPage = folderSource('pg_folder', 'Runbook', 'Reports/Runbook.md');
  const target = { ...folderPage, version: 1, body_markdown: 'Runbook.' };
  vi.mocked(authFetch).mockImplementation(async url => {
    const { pathname } = new URL(url);
    if (pathname.endsWith('/pages')) return json({ pages: [summary, folderPage], watcher_stopped: null });
    return pathname.endsWith('/p1') ? json(note) : pathname.endsWith('/pg_folder') ? json(target) : json({}, 404);
  });
  render(<WorkItemDescription notesPageId="p1" onOpenPage={open} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Runbook' }));
  await waitFor(() => expect(open).toHaveBeenCalledExactlyOnceWith(
    { id: 'pg_folder', title: 'Runbook', projectId: 'auth' }, false, target));
  expect(screen.queryByRole('alert')).toBeNull();
});

/* When two listed files' paths differ from the link's only in case, the link
   can't say which one it means, so it opens neither. */
it('shows Page not found for a note link whose path two listed files match only in case', async () => {
  const open = vi.fn();
  const note = { ...summary, kind: 'note', version: 1, path: 'note/2026-12-04-auth-p1.md',
    body_markdown: '[Runbook](../reports/runbook.md)' } as const;
  const pages = [
    folderSource('pg_title', 'Title case', 'Reports/Runbook.md'), folderSource('pg_upper', 'Upper case', 'REPORTS/RUNBOOK.md'),
  ];
  const reads: string[] = [];
  vi.mocked(authFetch).mockImplementation(async url => {
    const { pathname } = new URL(url);
    reads.push(pathname);
    if (pathname.endsWith('/pages')) return json({ pages: [summary, ...pages], watcher_stopped: null });
    const page = pages.find(listed => pathname.endsWith('/' + listed.page_id));
    return pathname.endsWith('/p1') ? json(note) : page ? json({ ...page, version: 1, body_markdown: page.title }) : json({}, 404);
  });
  render(<WorkItemDescription notesPageId="p1" onOpenPage={open} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Runbook' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Page not found');
  expect(open).not.toHaveBeenCalled();
  expect(reads.filter(path => path.endsWith('/pg_title') || path.endsWith('/pg_upper'))).toEqual([]);
});

it.each([
  ['findings', 'Finding'], ['design', 'Plan'], ['how_to', 'Answer'], ['state', 'Project notes'], ['source', 'Source'],
] as const)('names a %s page\'s kind in the singular in a chip above the title, and starts the byline at "Written by"', (kind, word) => {
  const page = { ...summary, kind };
  sidecar(page, 'ok');
  const opened = { ...page, file_state: 'ok' as const, version: page.head_version, body_markdown: 'Text.' };
  render(<LibraryPage {...pageProps} summary={page} opened={opened} />);
  const chip = screen.getByText(word, { selector: '.library-kind-chip' });
  expect(heading()).not.toContainElement(chip);
  expect(heading()).toHaveAccessibleName(summary.title);
  expect(chip.compareDocumentPosition(heading()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  const byline = screen.getByText('Written by Build');
  expect(byline.parentElement?.textContent).toBe('Written by Build');
});

it("names the page's work item in the byline by its title, or by its short ID when the page carries no title", () => {
  const page = { ...summary, work_item_id: '3f9a1c2e-7b4d-4c1a-9e2f-5a6b7c8d9e0f', work_item_title: 'Add retry to the sync job' };
  sidecar(page, 'ok');
  const opened = { ...page, file_state: 'ok' as const, version: page.head_version, body_markdown: 'Text.' };
  const view = render(<LibraryPage {...pageProps} summary={page} opened={opened} />);
  expect(screen.getByText('Written by Build on Add retry to the sync job')).toBeInTheDocument();
  const untitled = { ...page, work_item_title: null };
  view.rerender(<LibraryPage {...pageProps} summary={untitled} opened={{ ...opened, work_item_title: null }} />);
  expect(screen.getByText('Written by Build on 3f9a1c2e')).toBeInTheDocument();
  expect(screen.queryByText(/7b4d-4c1a/)).toBeNull();
});

it('draws no kind chip for a page whose kind is in no Library group', () => {
  const note: PageSummary = { ...summary, page_id: 'note-2', kind: 'note', title: 'Clock test' };
  sidecar(note, 'ok');
  const opened = { ...note, file_state: 'ok' as const, version: note.head_version, body_markdown: 'Text.' };
  const { container } = render(<LibraryPage {...pageProps} summary={note} opened={opened} />);
  expect(heading()).toBeInTheDocument();
  expect(container.querySelector('.library-kind-chip')).toBeNull();
});
