import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';
import { authFetch } from '../../api';
import { changeLocale } from '../../../lib/i18n';
import { LibraryPage, WorkItemDescription } from './LibraryPage';
import type { TraySendRow } from '../../../../shared/factory-contract';
import type { FileRestore, PageActor, PageFileState, PageSummary, WrittenVersion } from './pages';
import { settledPageSaves } from './usePageSave';
import { emptyTrayAnswer } from './trayFixtures';
import { WorkItemOpenerProvider } from '../inbox/workItemOpener';
import { openFactoryAgentPage } from '../agent/agentPage';
import { pickMore } from '../asks/askRowsTesting';
import { versionListOf } from './versionListFixtures';

vi.mock('../../api', async importOriginal => ({
  ...await importOriginal<typeof import('../../api')>(),
  authFetch: vi.fn(),
  BASE: 'http://localhost/api/v1',
}));
vi.mock('../agent/agentPage', async actual => ({ ...await actual<typeof import('../agent/agentPage')>(), openFactoryAgentPage: vi.fn() }));
afterEach(() => { vi.resetAllMocks(); });

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

const summary: PageSummary = {
  page_id: 'p1', project_id: 'auth', project_name: 'Auth', kind: 'findings', title: 'Clock test',
  path: 'findings/2026-12-04-clock-test-p1.md', work_item_id: null, work_item_title: null,
  writer_session_id: 'build-12a', writer_flow_agent: 'build', read_at: null, asked: null, head_version: 1,
  updated_at: '2026-12-04T22:41:00Z', trashed_at: null, file_missing: false,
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
    /* What a version says it did, by its number, which the version list carries. */
    summaries: {} as Record<number, string>,
    /* The version a restore brought back, by the restore's own number. */
    restored: {} as Record<number, number>,
    /* Who saved each version the list carries. */
    actor: { kind: 'session', id: 'build-12a' } as PageActor,
    /* The code a first read of a page with no version answers 409 with, or
       null for a first read that keeps the file as version 1. */
    firstReadRefusal: null as string | null,
  };
  /* A read of a page with no version takes version 1 from its file, as the
     sidecar's first read does, or answers the code it refuses the file
     with: `page_file_missing` when no file is there. */
  function firstReadRefusal(): string | null {
    if (state.head > 0) return null;
    const refusal = state.disk === 'missing' ? 'page_file_missing' : state.firstReadRefusal;
    if (!refusal) state.head = 1;
    return refusal;
  }
  vi.mocked(authFetch).mockImplementation(async (url, options = {}) => {
    const tray = emptyTrayAnswer(url);
    if (tray) return tray;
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
      /* The list checks the file first, as a read does: a page still at
         version 0, whose first read the sidecar refuses, lists none. */
      firstReadRefusal();
      return json(versionListOf(Array.from({ length: state.head }, (_, index) => ({
        page_id: id, version: state.head - index, sha256: 'sha', base_version: null, actor: state.actor,
        summary: state.summaries[state.head - index] ?? null, restored_from: state.restored[state.head - index] ?? null, created_at: '2026-12-04T22:41:00Z',
      }))));
    }
    const version = route?.match(/^\/versions\/(\d+)$/)?.[1];
    if (version) {
      return json({
        page_id: id, version: Number(version), sha256: 'sha', base_version: null, actor: state.actor,
        summary: null, restored_from: null, created_at: '2026-12-04T22:41:00Z', body_markdown: 'Version ' + version + ' of the page.',
      });
    }
    if (route?.endsWith('/restore')) {
      return state.restoreRefusal ? json({ detail: { error: state.restoreRefusal } }, 409)
        : json({ page_id: id, version: ++state.head, concurrent_with: null }, 201);
    }
    state.pageReads += 1;
    if (state.readStatus) return json({}, state.readStatus);
    const refusal = firstReadRefusal();
    if (refusal) return json({ detail: { error: refusal } }, 409);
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
  listed: true, connected: true, onLinkedPage: () => {}, onDisplayed: () => {},
  onMarkUnread: () => {}, markDisabled: false, markError: null,
};

const heading = () => screen.getByRole('heading', { level: 1, name: summary.title });
/* A fetched page may show its panel before it opens the editor. Wait for
   the editor's controls before keeping a reference to a panel element. */
const waitForPageEditor = () => screen.findByRole('button', { name: 'View Markdown' });

/* The warning can appear while the edit session is still closing. Check
   the warning on the read-only page, once its editor has left. */
function waitForReadOnly(reason: string) {
  return waitFor(() => {
    expect(screen.getByText(reason)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'View Markdown' })).toBeNull();
    expect(screen.queryByRole('textbox', { name: 'Markdown' })).toBeNull();
  });
}

const MISSING = 'Clock test: its file is missing on disk.';
/* The page's line names only the reason, as the canvas draws it. The Versions
   panel, which holds Restore back, adds that the page is read-only. */
const NOT_TEXT = 'This file isn’t valid UTF-8 text.';
const READ_ONLY = NOT_TEXT + ' The page shows its last version, read-only.';

it('checks a linked page again when its file changes into a link and back at the same version', async () => {
  const state = sidecar(summary, 'ok');
  const opened = { ...summary, file_state: 'ok' as const, version: summary.head_version, body_markdown: 'Original version.' };
  const view = render(<LibraryPage {...pageProps} summary={summary} opened={opened} />);
  expect(await screen.findByText('Original version.')).toBeInTheDocument();
  expect(state.pageReads).toBe(0);
  state.disk = 'link';
  view.rerender(<LibraryPage {...pageProps} summary={{ ...summary, file_link: true }} opened={opened} />);
  const warning = "This file is a link, so Cowork doesn't read it.";
  await waitForReadOnly(warning);
  state.disk = 'unreadable';
  view.rerender(<LibraryPage {...pageProps} summary={summary} opened={opened} />);
  await waitForReadOnly('Cowork can’t read this file.');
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
  await waitForReadOnly(NOT_TEXT);
  await act(async () => { await settledPageSaves(summary.page_id); });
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
  await waitForPageEditor();
  expect(screen.queryByText(NOT_TEXT)).toBeNull();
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
  await user.click(screen.getByRole('tab', { name: 'Activity' }));
  const versions = screen.getByRole('tabpanel', { name: 'Activity' });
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
  await user.click(screen.getByRole('tab', { name: 'Activity' }));
  const versions = screen.getByRole('tabpanel', { name: 'Activity' });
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
  await waitFor(() => expect(screen.getAllByText(READ_ONLY)).toHaveLength(2));
  await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(within(versions).queryByRole('button', { name: 'Restore version 1' })).toBeNull();
  await waitFor(() => expect(versions).toHaveFocus());
});

it('shows a work item note\'s missing-file line with Restore file alone, and puts focus on Description after it', async () => {
  const user = userEvent.setup();
  const note: PageSummary = { ...summary, page_id: 'note-1', kind: 'user_story', title: 'Fix login' };
  const state = sidecar(note, 'missing');
  render(<WorkItemDescription notesPageId="note-1" />);
  expect(await screen.findByText('Fix login: its file is missing on disk.')).toBeInTheDocument();
  expect(screen.getByText('Version 1 of the page.')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Remove from the Library' })).toBeNull();
  await user.click(screen.getByRole('button', { name: 'Restore file' }));
  await waitFor(() => expect(screen.queryByText('Fix login: its file is missing on disk.')).toBeNull());
  expect(screen.getByRole('region', { name: 'User story' })).toHaveFocus();
  expect(state.fileRequests).toEqual([{ confirmed: false }]);
});

it('shows a work item note\'s read-only line and asks before Restore file writes over it', async () => {
  const user = userEvent.setup();
  const note: PageSummary = { ...summary, page_id: 'note-1', kind: 'user_story', title: 'Fix login' };
  const state = sidecar(note, 'not_text');
  render(<WorkItemDescription notesPageId="note-1" />);
  expect(await screen.findByText(NOT_TEXT)).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Restore file' }));
  const dialog = await screen.findByRole('dialog', { name: 'Restore the file?' });
  await user.click(within(dialog).getByRole('button', { name: 'Restore file' }));
  await waitFor(() => expect(screen.queryByText(NOT_TEXT)).toBeNull());
  expect(state.fileRequests).toEqual([{ confirmed: true }]);
});

it("draws an agent's label in bold at the start of the block it added, and moves no block off its line", async () => {
  const note = { ...summary, version: 2, body_markdown: 'Retry the sync job.\n\n- Keep the timeout.' };
  vi.mocked(authFetch).mockImplementation(async () => json(note));
  const labels = [{ line: '- Keep the timeout.', occurrence: 0, place: 'line' as const, label: 'Build, 12 min ago:' }];
  const view = render(<WorkItemDescription notesPageId="p1" onOpenPage={vi.fn()} blockLabels={labels} />);
  const label = await screen.findByText('Build, 12 min ago:');
  expect(label.tagName).toBe('STRONG');
  const item = label.closest('li') as HTMLElement;
  expect(item).toHaveTextContent('Build, 12 min ago: Keep the timeout.');
  expect(item.closest('[data-line]')?.getAttribute('data-line')).toBe('3');
  view.rerender(<WorkItemDescription notesPageId="p1" onOpenPage={vi.fn()} />);
  expect(screen.queryByText('Build, 12 min ago:')).toBeNull();
  expect(screen.getByText('Keep the timeout.')).toBeVisible();
});

it('draws an image the description links from the project\'s Library, not only its alt text', async () => {
  const note = { ...summary, version: 2, body_markdown: 'Describe what the screenshot shows\n\n![shot](../images/0b6c.png)' };
  const asked: string[] = [];
  vi.mocked(authFetch).mockImplementation(async (url) => {
    if (!String(url).includes('/files/')) return json(note);
    asked.push(String(url).split('/files/')[1]);
    return new Response(new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' }), { status: 200 });
  });
  vi.stubGlobal('URL', class extends URL {
    static createObjectURL = () => 'blob:shot';
    static revokeObjectURL = () => {};
  });
  try {
    render(<WorkItemDescription notesPageId="p1" onOpenPage={vi.fn()} />);
    const image = await screen.findByRole('img', { name: 'shot' });
    expect(image.getAttribute('src')).toBe('blob:shot');
    expect(asked).toEqual(['images/0b6c.png']);
  } finally {
    vi.unstubAllGlobals();
  }
});

/* A code block under the person's paragraph has no place for a label in the
   Markdown, so the reader draws the label as a paragraph of its own before it. */
it("draws the label of a block with no place for one in its Markdown right before that block", async () => {
  const note = { ...summary, version: 2, body_markdown: 'Retry the sync job.\n\n```\nretry()\n```' };
  vi.mocked(authFetch).mockImplementation(async () => json(note));
  const labels = [{ line: '```', occurrence: 0, place: 'block' as const, label: 'Build, 12 min ago:' }];
  render(<WorkItemDescription notesPageId="p1" onOpenPage={vi.fn()} blockLabels={labels} />);
  const label = await screen.findByText('Build, 12 min ago:');
  expect(label.tagName).toBe('STRONG');
  expect(label.closest('p')).toHaveTextContent(/^Build, 12 min ago:$/);
  const paragraph = screen.getByText('Retry the sync job.');
  const code = document.querySelector('.anton-code-block') as HTMLElement;
  expect(code.getAttribute('data-line')).toBe('3');
  expect(paragraph.compareDocumentPosition(label) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(label.compareDocumentPosition(code) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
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
  expect(open).toHaveBeenCalledExactlyOnceWith({ id: 'plan', title: 'The plan', projectId: 'auth', line: 4 }, target);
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
  const note = { ...summary, kind: 'user_story', version: 1, path: 'note/2026-12-04-auth-p1.md',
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
    { id: 'pg_folder', title: 'Session store', projectId: 'auth', line: 2 }, target));
  // The list read asks for the one page at the link's path, which the folder group may hold out of the list.
  expect(lists).toEqual(['project_id=auth&include_reminded=true&path=design%2FSession+store.md']);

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
  const note = { ...summary, kind: 'user_story', version: 1, path: 'note/2026-12-04-auth-p1.md',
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
    { id: 'pg_folder', title: 'Trace', projectId: 'auth' }, target));
  expect(screen.queryByRole('alert')).toBeNull();
});

/* Git on macOS can write a file's name in NFD, and the listing stores the name
   as the disk spells it, while a link typed on a keyboard is in NFC. APFS
   opens either spelling, so the note's link opens the page. */
it('opens a note link typed in NFC to a file from the project\'s own Library folder whose name is in NFD', async () => {
  const open = vi.fn();
  const note = { ...summary, kind: 'user_story', version: 1, path: 'note/2026-12-04-auth-p1.md',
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
    { id: 'pg_folder', title: 'Résumé', projectId: 'auth' }, target));
  expect(screen.queryByRole('alert')).toBeNull();
});

/* APFS by default opens a name in any case, so a note's link whose path
   differs from the one listed file's only in case opens that page: no page
   sits at the link's exact path, and one page shares its folded key
   (samePagePath). */
it('opens a note link to a file from the project\'s own Library folder whose path differs only in case', async () => {
  const open = vi.fn();
  const note = { ...summary, kind: 'user_story', version: 1, path: 'note/2026-12-04-auth-p1.md',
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
    { id: 'pg_folder', title: 'Runbook', projectId: 'auth' }, target));
  expect(screen.queryByRole('alert')).toBeNull();
});

/* When two listed files' paths differ from the link's only in case, the link
   can't say which one it means, so it opens neither. */
it('shows Page not found for a note link whose path two listed files match only in case', async () => {
  const open = vi.fn();
  const note = { ...summary, kind: 'user_story', version: 1, path: 'note/2026-12-04-auth-p1.md',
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
] as const)('names a %s page\'s kind in the singular in a chip after the title, and draws no byline', async (kind, word) => {
  const page = { ...summary, kind };
  sidecar(page, 'ok');
  const opened = { ...page, file_state: 'ok' as const, version: page.head_version, body_markdown: 'Text.' };
  render(<LibraryPage {...pageProps} summary={page} opened={opened} />);
  const chip = (await screen.findByText(`Kind: ${word}`)).closest('.factory-kind-chip')!;
  expect(heading()).not.toContainElement(chip as HTMLElement);
  expect(heading()).toHaveAccessibleName(summary.title);
  expect(heading().compareDocumentPosition(chip) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(screen.queryByText(/^Written by Build/)).toBeNull();
});

it('leaves a workspace panel focused and handles Z there until the user clicks into text', async () => {
  sidecar(summary, 'ok');
  const remind = vi.fn();
  const view = render(<div data-factory-key-view="" tabIndex={-1}>
    <LibraryPage {...pageProps} summary={summary} onRemind={remind} />
  </div>);
  const panel = view.container.firstElementChild as HTMLElement;
  panel.focus();
  const editor = await screen.findByRole('textbox', { name: 'Markdown' });
  expect(panel).toHaveFocus();
  fireEvent.keyDown(panel, { key: 'z' });
  expect(remind).toHaveBeenCalledTimes(1);
  act(() => editor.focus());
  fireEvent.keyDown(editor, { key: 'z' });
  expect(remind).toHaveBeenCalledTimes(1);
});

it('opens a writable finding without focus and puts the save state after the kind', async () => {
  const page = { ...summary, read_at: '2026-12-04T22:45:00Z' };
  sidecar(page, 'ok');
  const opened = { ...page, file_state: 'ok' as const, version: page.head_version, body_markdown: 'Text.' };
  render(<LibraryPage {...pageProps} summary={page} opened={opened} />);
  await waitForPageEditor();
  const row = heading().closest<HTMLElement>('.library-page-title')!;
  const order = [heading(), within(row).getByText('Kind: Finding'), within(row).getByText('Saved'),
    within(row).getByRole('button', { name: 'More actions' })];
  order.slice(1).forEach((element, index) =>
    expect(order[index].compareDocumentPosition(element) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy());
  expect(heading()).toHaveClass('library-page-title__name');
  expect(screen.queryByRole('button', { name: /^(Read|Edit|Save|Done|Mark unread)$/ })).toBeNull();
  expect(document.body).toHaveFocus();
});

it.each([true, false])('keeps page actions in row order and offers Mark unread only for a read page (read %s)', async read => {
  const user = userEvent.setup();
  const page = { ...summary, read_at: read ? summary.updated_at : null };
  sidecar(page, 'ok');
  const opened = { ...page, file_state: 'ok' as const, version: page.head_version, body_markdown: 'Text.' };
  const mark = vi.fn();
  render(<LibraryPage {...pageProps} summary={page} opened={opened} onRemind={() => {}} onMoveToTrash={() => {}} onMarkUnread={mark} />);
  await waitForPageEditor();
  await user.click(screen.getByRole('button', { name: 'More actions' }));
  expect((await screen.findAllByRole('menuitem')).map(item => item.textContent))
    .toEqual([expect.stringMatching(/^Remind me later/), 'Update it with an agent', ...(read ? ['Mark unread'] : []),
      'Copy address', expect.stringMatching(/^View Markdown/), 'Archive']);
  if (read) {
    await user.click(screen.getByRole('menuitem', { name: 'Mark unread' }));
    expect(mark).toHaveBeenCalledWith(page);
  }
});

it('draws no Library crumb, byline, Tray button or Versions button, and one aside, the right panel', async () => {
  sidecar(summary, 'ok');
  const opened = { ...summary, file_state: 'ok' as const, version: summary.head_version, body_markdown: 'Text.' };
  render(<LibraryPage {...pageProps} summary={summary} opened={opened} />);
  const panel = await screen.findByRole('complementary', { name: 'Details' });
  expect(screen.queryByRole('button', { name: 'Library' })).toBeNull();
  expect(screen.queryByRole('navigation')).toBeNull();
  expect(screen.queryByText(/^Written by /)).toBeNull();
  expect(screen.queryByRole('button', { name: /^Tray/ })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Versions' })).toBeNull();
  expect(screen.getAllByRole('complementary')).toEqual([panel]);
});

it('opens on the Page pill, and the Activity pill lists every version and compares one in its place', async () => {
  sidecar({ ...summary, head_version: 2 }, 'ok');
  render(<LibraryPage {...pageProps} summary={{ ...summary, head_version: 2 }} />);
  await screen.findByText('Version 2 of the page.');
  const views = screen.getByRole('tablist', { name: 'Page views' });
  expect(within(views).getByRole('tab', { name: 'Page' })).toHaveAttribute('aria-selected', 'true');
  fireEvent.click(within(views).getByRole('tab', { name: 'Activity' }));
  const activity = screen.getByRole('tabpanel', { name: 'Activity' });
  fireEvent.click(await within(activity).findByRole('button', { name: /^Version 1/ }));
  expect(screen.getByText('Version 2 of the page.')).not.toBeVisible();
  fireEvent.click(within(activity).getByRole('button', { name: 'Compare with yours' }));
  expect(await within(activity).findByRole('heading', { name: 'Version 1 · Build' })).toBeInTheDocument();
  expect(within(activity).getByRole('heading', { name: 'Version 2 · Build' })).toBeInTheDocument();
  /* The diff takes the list's place, and the page's text stays hidden under the Page pill. */
  expect(within(activity).queryByRole('button', { name: /^Version 1/ })).toBeNull();
  expect(screen.getAllByText('Version 2 of the page.')[0]).not.toBeVisible();
});

it('shows the right panel by default with Properties, Comments and notes, and Activity, each folding from its caret', async () => {
  sidecar(summary, 'ok');
  const opened = { ...summary, file_state: 'ok' as const, version: summary.head_version, body_markdown: 'Text.' };
  render(<LibraryPage {...pageProps} summary={summary} opened={opened} />);
  const panel = await screen.findByRole('complementary', { name: 'Details' });
  expect(within(panel).getAllByRole('group').map(card => card.querySelector('b')!.textContent))
    .toEqual(['Properties', 'Comments and notes', 'Activity']);
  const properties = within(panel).getByRole('group', { name: 'Properties' });
  const caret = within(properties).getByRole('button', { name: 'Properties' });
  expect(caret).toHaveAttribute('aria-expanded', 'true');
  fireEvent.click(caret);
  expect(caret).toHaveAttribute('aria-expanded', 'false');
  expect(within(properties).getByText('Written by')).not.toBeVisible();
  expect(within(panel).getByRole('group', { name: 'Comments and notes' })).toHaveTextContent('Notes in the tray');
});

/* A comment thread later sent keeps its own th_ id and shows as its send's
   card under Sent, so the list of thread links leaves it out. The list's
   class gives each link the two-line clamp, which happy-dom can't measure. */
it('links in Comments and notes only the threads no send carries, each in the clamped list', async () => {
  sidecar(summary, 'ok');
  const page = vi.mocked(authFetch).getMockImplementation()!;
  const thread = (id: string, quote: string, sendIds: string[]) => ({
    thread_id: id, page_id: summary.page_id, state: 'open', revision: 1, to: 'writer', resolve_wait: null, send_ids: sendIds,
    anchor: { page_id: summary.page_id, version: 1, block_line: 1, quote, end_quote: null, prefix: '', suffix: '' },
    entries: [{ author: 'user', text: 'Why this?', created_at: '2026-12-04T22:41:00Z', send_id: null }],
  });
  const rows = [thread('th_local', 'kept on the page', []), thread('th_sent', 'sent to Build', ['snd_one'])];
  vi.mocked(authFetch).mockImplementation(async (url, options) =>
    new URL(url).pathname.endsWith('/pages/' + summary.page_id + '/threads') ? json(rows) : page(url, options));
  const opened = { ...summary, file_state: 'ok' as const, version: summary.head_version, body_markdown: 'Text.' };
  render(<LibraryPage {...pageProps} summary={summary} opened={opened} />);
  const panel = await screen.findByRole('complementary', { name: 'Details' });
  const card = within(panel).getByRole('group', { name: 'Comments and notes' });
  const link = await within(card).findByRole('button', { name: 'Open the thread · kept on the page' });
  expect(link).toHaveClass('btn-link', 'library-props__link');
  expect(link.closest('ul')).toHaveClass('library-props__threads');
  expect(within(card).queryByRole('button', { name: /sent to Build/ })).toBeNull();
  expect(card).not.toHaveTextContent('sent to Build');
});

/* The toggle shows and hides the panel, so it says whether the panel is
   expanded and names the panel it controls while the panel is there, rather
   than reading as pressed. */
it('says on its toggle whether the right panel is expanded, and names the panel it controls', async () => {
  sidecar(summary, 'ok');
  const opened = { ...summary, file_state: 'ok' as const, version: summary.head_version, body_markdown: 'Text.' };
  render(<LibraryPage {...pageProps} summary={summary} opened={opened} />);
  const toggle = await screen.findByRole('button', { name: 'Details' });
  const panel = screen.getByRole('complementary', { name: 'Details' });
  /* An info icon, where the split button draws two columns. */
  expect(toggle.querySelector('svg.lucide-info')).not.toBeNull();
  expect(toggle).toHaveAttribute('aria-expanded', 'true');
  expect(toggle).not.toHaveAttribute('aria-pressed');
  expect(panel.id).not.toBe('');
  expect(toggle).toHaveAttribute('aria-controls', panel.id);
  fireEvent.click(toggle);
  expect(toggle).toHaveAttribute('aria-expanded', 'false');
  expect(toggle).not.toHaveAttribute('aria-controls');
});

it('closes the right panel from its toggle and widens the text column, and opens it again', async () => {
  sidecar(summary, 'ok');
  const opened = { ...summary, file_state: 'ok' as const, version: summary.head_version, body_markdown: 'Text.' };
  render(<LibraryPage {...pageProps} summary={summary} opened={opened} />);
  const toggle = await screen.findByRole('button', { name: 'Details' });
  const main = screen.getByRole('tabpanel', { name: 'Page' });
  expect(main).toHaveAttribute('data-panel', 'open');
  fireEvent.click(toggle);
  expect(screen.queryByRole('complementary')).toBeNull();
  expect(toggle).toHaveAttribute('aria-expanded', 'false');
  expect(main).toHaveAttribute('data-panel', 'closed');
  fireEvent.click(toggle);
  expect(screen.getByRole('complementary', { name: 'Details' })).toBeInTheDocument();
  expect(main).toHaveAttribute('data-panel', 'open');
});

/* Lays the page's box out `width` px wide, as its pane gives it, and
   reports later widths to the observer that watches it (useElementWidth). */
function paneOf(width: number) {
  let current = width;
  const watched: { element: Element; report: ResizeObserverCallback }[] = [];
  vi.stubGlobal('ResizeObserver', class {
    constructor(private readonly report: ResizeObserverCallback) {}
    observe(element: Element) { watched.push({ element, report: this.report }); }
    unobserve() {}
    disconnect() {}
  });
  const clientWidth = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get')
    .mockImplementation(function (this: HTMLElement) { return this.classList.contains('library-page') ? current : 0; });
  return {
    resize(next: number) {
      current = next;
      act(() => {
        for (const { report } of watched.filter(entry => entry.element.classList.contains('library-page'))) {
          report([{ contentRect: { width: next } } as ResizeObserverEntry], {} as ResizeObserver);
        }
      });
    },
    restore() {
      clientWidth.mockRestore();
      vi.unstubAllGlobals();
    },
  };
}

it('starts with the right panel closed in a pane under 720 px, and its toggle opens it', async () => {
  const pane = paneOf(600);
  try {
    sidecar(summary, 'ok');
    const opened = { ...summary, file_state: 'ok' as const, version: summary.head_version, body_markdown: 'Text.' };
    render(<LibraryPage {...pageProps} summary={summary} opened={opened} />);
    const toggle = await screen.findByRole('button', { name: 'Details' });
    expect(screen.queryByRole('complementary')).toBeNull();
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.getByRole('tabpanel', { name: 'Page' })).toHaveAttribute('data-panel', 'closed');
    fireEvent.click(toggle);
    expect(screen.getByRole('complementary', { name: 'Details' })).toBeInTheDocument();
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
  } finally {
    pane.restore();
  }
});

it('opens the right panel in a pane of 720 px, follows the pane until the user toggles it, and keeps the user\'s choice', async () => {
  const pane = paneOf(720);
  try {
    sidecar(summary, 'ok');
    const opened = { ...summary, file_state: 'ok' as const, version: summary.head_version, body_markdown: 'Text.' };
    render(<LibraryPage {...pageProps} summary={summary} opened={opened} />);
    const toggle = await screen.findByRole('button', { name: 'Details' });
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    pane.resize(500);
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    pane.resize(480);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    fireEvent.click(toggle);
    pane.resize(1000);
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('complementary')).toBeNull();
  } finally {
    pane.restore();
  }
});

/* The workspace hides a pane it doesn't show, which lays the page's box out
   0 px wide. That width says nothing about the pane, so the panel keeps the
   state its last width gave it. */
it('keeps the right panel closed while a narrow pane hides, and follows the pane again once it shows wide', async () => {
  const pane = paneOf(600);
  try {
    sidecar(summary, 'ok');
    const opened = { ...summary, file_state: 'ok' as const, version: summary.head_version, body_markdown: 'Text.' };
    render(<LibraryPage {...pageProps} summary={summary} opened={opened} />);
    const toggle = await screen.findByRole('button', { name: 'Details' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    pane.resize(0);
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('complementary')).toBeNull();
    pane.resize(900);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
  } finally {
    pane.restore();
  }
});

/* ] closes the panel from any card, not only from the tray's. */
it.each([
  ['Properties\' caret', () => within(screen.getByRole('group', { name: 'Properties' })).getByRole('button', { name: 'Properties' })],
  ['Activity\'s See all', () => within(screen.getByRole('group', { name: 'Activity' })).getByRole('button', { name: 'See all' })],
])('closes the right panel with ] from %s, and gives focus back to the toggle', async (_, control) => {
  sidecar(summary, 'ok');
  const opened = { ...summary, file_state: 'ok' as const, version: summary.head_version, body_markdown: 'Text.' };
  render(<LibraryPage {...pageProps} summary={summary} opened={opened} />);
  await screen.findByRole('complementary', { name: 'Details' });
  const target = control();
  target.focus();
  fireEvent.keyDown(target, { key: ']', metaKey: true });
  expect(screen.getByRole('complementary', { name: 'Details' })).toBeInTheDocument();
  fireEvent.keyDown(target, { key: ']' });
  expect(screen.queryByRole('complementary')).toBeNull();
  expect(screen.getByRole('button', { name: 'Details' })).toHaveFocus();
});

it('names the writer and each version’s saver by kind in Properties, never by session name', async () => {
  const page = { ...summary, writer_name: 'build-8cb51212', writer_flow_agent: 'build' as const };
  sidecar(page, 'ok');
  const opened = { ...page, file_state: 'ok' as const, version: page.head_version, body_markdown: 'Text.' };
  render(<LibraryPage {...pageProps} summary={page} opened={opened} />);
  const properties = await screen.findByRole('group', { name: 'Properties' });
  expect(within(properties).getByText('Written by').nextElementSibling).toHaveTextContent(/^Build$/);
  expect(properties).not.toHaveTextContent('build-8cb51212');
});

it('lists the page\'s work item, kind, writer, version and update time in Properties, with links to the work item and the writer', async () => {
  const openItem = vi.fn();
  const page = { ...summary, work_item_id: '3f9a1c2e-7b4d-4c1a-9e2f-5a6b7c8d9e0f', work_item_title: 'Add retry to the sync job' };
  sidecar(page, 'ok');
  const opened = { ...page, file_state: 'ok' as const, version: page.head_version, body_markdown: 'Text.' };
  const view = render(<WorkItemOpenerProvider value={openItem}><LibraryPage {...pageProps} summary={page} opened={opened} /></WorkItemOpenerProvider>);
  const properties = await screen.findByRole('group', { name: 'Properties' });
  const rows = () => [...properties.querySelectorAll('dt')].map(term => [term.textContent, term.nextElementSibling!.textContent]);
  expect(rows().map(([term]) => term)).toEqual(['Work item', 'Kind', 'Written by', 'Version', 'Updated']);
  /* The version's saver joins its row once the version list names it. */
  await waitFor(() => expect(rows().slice(0, 4)).toEqual([
    ['Work item', 'Add retry to the sync job'], ['Kind', 'Finding'], ['Written by', 'Build'], ['Version', 'Version 1· Build'],
  ]));
  expect(properties.querySelector('time')).toHaveAttribute('dateTime', summary.updated_at);
  expect(properties.querySelector('time')).toHaveAttribute('title', expect.stringMatching(/^Friday, December 4, 2026(?:,| at) 10:41\sPM$/));
  fireEvent.click(within(properties).getByRole('button', { name: 'Add retry to the sync job' }));
  expect(openItem).toHaveBeenCalledExactlyOnceWith(page.work_item_id, 'Add retry to the sync job');
  fireEvent.click(within(properties).getByRole('button', { name: 'Build' }));
  expect(openFactoryAgentPage).toHaveBeenCalledExactlyOnceWith('build-12a');

  /* Without a title the work item reads as its short ID, and without a
     session the writer is plain text. */
  const untitled = { ...page, work_item_title: null, writer_session_id: null };
  view.rerender(<WorkItemOpenerProvider value={openItem}>
    <LibraryPage {...pageProps} summary={untitled} opened={{ ...opened, ...untitled }} /></WorkItemOpenerProvider>);
  expect(within(properties).getByRole('button', { name: '3f9a1c2e' })).toBeInTheDocument();
  expect(screen.queryByText(/7b4d-4c1a/)).toBeNull();
  expect(within(properties).queryByRole('button', { name: 'Build' })).toBeNull();
  expect(within(properties).getByText('Build')).toBeInTheDocument();
});

it("names Auto as the writer of a page with no writer whose versions Auto saves, the work item's Auto decision log", async () => {
  const log = { ...summary, title: 'Auto decision log: Add retry', writer_session_id: null, writer_flow_agent: null, head_version: 2 };
  const state = sidecar(log, 'ok');
  state.actor = { kind: 'auto', id: null };
  render(<LibraryPage {...pageProps} summary={log} />);
  await waitForPageEditor();
  const properties = screen.getByRole('group', { name: 'Properties' });
  const rows = () => [...properties.querySelectorAll('dt')].map(term => [term.textContent, term.nextElementSibling!.textContent]);
  await waitFor(() => expect(rows()).toContainEqual(['Written by', 'Auto']));
  expect(rows()).toContainEqual(['Version', 'Version 2· Auto']);
  expect(within(properties).queryByRole('button', { name: 'Auto' })).toBeNull();
  const card = screen.getByRole('group', { name: 'Activity' });
  expect(within(card).getAllByRole('listitem').map(item => item.querySelector('.library-activity__what')!.textContent))
    .toEqual(['Auto saved version 2', 'Auto saved version 1']);
});

it('names the project in Properties for a page with no work item', async () => {
  sidecar(summary, 'ok');
  const opened = { ...summary, file_state: 'ok' as const, version: summary.head_version, body_markdown: 'Text.' };
  render(<LibraryPage {...pageProps} summary={summary} opened={opened} />);
  const properties = await screen.findByRole('group', { name: 'Properties' });
  const first = properties.querySelector('dt')!;
  expect(first).toHaveTextContent('Project');
  expect(first.nextElementSibling).toHaveTextContent('Auth');
  expect(within(properties).queryByText('Work item')).toBeNull();
});

it('lists the latest 3 versions in the Activity card, and See all opens the Activity view', async () => {
  const state = sidecar(summary, 'ok');
  state.head = 5;
  const page = { ...summary, head_version: 5 };
  render(<LibraryPage {...pageProps} summary={page} />);
  await waitForPageEditor();
  const card = screen.getByRole('group', { name: 'Activity' });
  await waitFor(() => expect(within(card).getAllByRole('listitem')).toHaveLength(3));
  expect(within(card).getAllByRole('listitem').map(item => item.querySelector('.library-activity__what')!.textContent))
    .toEqual(['Build saved version 5', 'Build saved version 4', 'Build saved version 3']);
  expect(within(card).getAllByRole('listitem')[0].querySelector('time'))
    .toHaveAttribute('title', expect.stringMatching(/^Friday, December 4, 2026(?:,| at) 10:41\sPM$/));
  fireEvent.click(within(card).getByRole('button', { name: 'See all' }));
  expect(screen.getByRole('tab', { name: 'Activity' })).toHaveAttribute('aria-selected', 'true');
  const activity = screen.getByRole('tabpanel', { name: 'Activity' });
  expect(await within(activity).findAllByRole('listitem')).toHaveLength(5);
});

/* See all takes the keyboard to the list it shows, from the Page view and
   from the Activity view that already shows it. */
it('moves focus into the Activity view after See all', async () => {
  const state = sidecar(summary, 'ok');
  state.head = 5;
  const page = { ...summary, head_version: 5 };
  render(<LibraryPage {...pageProps} summary={page} />);
  await waitForPageEditor();
  const seeAll = within(screen.getByRole('group', { name: 'Activity' })).getByRole('button', { name: 'See all' });
  seeAll.focus();
  fireEvent.click(seeAll);
  const activity = screen.getByRole('tabpanel', { name: 'Activity' });
  expect(activity).toHaveFocus();
  seeAll.focus();
  fireEvent.click(seeAll);
  expect(activity).toHaveFocus();
});

it('reads a version that names what it did as the saver, bold, then what it did with no dot between, in the Activity card, as the reader boards draw it', async () => {
  const state = sidecar(summary, 'ok');
  state.head = 2;
  state.summaries[2] = 'Add the cause';
  const page = { ...summary, head_version: 2 };
  render(<LibraryPage {...pageProps} summary={page} />);
  await waitForPageEditor();
  const card = screen.getByRole('group', { name: 'Activity' });
  await waitFor(() => expect(within(card).getAllByRole('listitem')).toHaveLength(2));
  const lines = within(card).getAllByRole('listitem').map(item => item.querySelector('.library-activity__what')!);
  expect(lines.map(line => line.textContent)).toEqual(['Build Add the cause', 'Build saved version 1']);
  for (const line of lines) expect(line.querySelector('b')).toHaveTextContent(/^Build$/);
});

/* "You" takes another verb form than an agent's name in these languages. */
it.each([
  ['en', ['You restored version 1', 'You saved version 1']],
  ['de', ['Sie stellten Version 1 wieder her', 'Sie haben Version 1 gespeichert']],
  ['es', ['Tú restauraste la versión 1', 'Tú guardaste la versión 1']],
  ['fr', ['Vous avez restauré la version 1', 'Vous avez enregistré la version 1']],
  ['it', ['Tu hai ripristinato la versione 1', 'Tu hai salvato la versione 1']],
] as const)("words the user's own save and restore for You in the Activity card, in %s", async (locale, expected) => {
  await act(async () => { await changeLocale(locale); });
  try {
    const state = sidecar(summary, 'ok');
    state.head = 2;
    state.actor = { kind: 'user', id: 'owner' };
    state.restored[2] = 1;
    const { container } = render(<LibraryPage {...pageProps} summary={{ ...summary, head_version: 2 }} />);
    await waitFor(() => expect([...container.querySelectorAll('.library-activity__what')].map(line => line.textContent)).toEqual(expected));
  } finally {
    await act(async () => { await changeLocale('en'); });
  }
});

/* Activity's list opens an old version in its own dialog, as the Versions
   panel did. */
it('opens an old version from the Activity view with Open version', async () => {
  const state = sidecar(summary, 'ok');
  state.head = 2;
  const page = { ...summary, head_version: 2 };
  render(<LibraryPage {...pageProps} summary={page} />);
  await screen.findByText('Version 2 of the page.');
  fireEvent.click(screen.getByRole('tab', { name: 'Activity' }));
  const activity = screen.getByRole('tabpanel', { name: 'Activity' });
  fireEvent.click(await within(activity).findByRole('button', { name: /^Version 1/ }));
  await pickMore('Open version 1', activity);
  const dialog = await screen.findByRole('dialog');
  expect(await within(dialog).findByText('Version 1 of the page.')).toBeInTheDocument();
});

it('draws no kind chip for a page whose kind is in no Library group', async () => {
  const note: PageSummary = { ...summary, page_id: 'note-2', kind: 'user_story', title: 'Clock test' };
  sidecar(note, 'ok');
  const opened = { ...note, file_state: 'ok' as const, version: note.head_version, body_markdown: 'Text.' };
  const { container } = render(<LibraryPage {...pageProps} summary={note} opened={opened} />);
  expect(await screen.findByRole('heading', { level: 1, name: note.title })).toBeInTheDocument();
  expect(container.querySelector('.factory-kind-chip')).toBeNull();
});

/* A page with one resolved send, whose thread sits under "Resolved (1)", and
   a link to that thread on the page, as the writer's "Replies to your notes"
   writes it. */
function threadPage() {
  const sendId = 'snd_' + 'd'.repeat(32);
  const page = { ...summary, head_version: 3 };
  const opened = { ...page, file_state: 'ok' as const, version: 3,
    body_markdown: `Please reset the clock.\n\n[Replies to your notes](library:${page.page_id}#${sendId})` };
  const resolved: TraySendRow = {
    send_id: sendId, page_id: page.page_id, project_id: page.project_id, session_id: 'build-12a', agent_name: 'Build',
    state: 'resolved', reason: null, note_count: 1, created_at: '2026-12-04T22:41:00Z', updated_at: '2026-12-04T22:45:00Z',
    read_at: null, answered_at: '2026-12-04T22:43:00Z', resolved_at: '2026-12-04T22:45:00Z', closed: true,
    reply: 'The clock resets now.', answered_version: null, notes: [], work_item_id: null, sent_notes: [], sent_message: null,
    passages: [{ note_id: 'n1', number: 1, resolved_version: 3, line: 1, anchor: {
      page_id: page.page_id, version: 3, block_line: 1, quote: 'reset the clock', end_quote: null, prefix: '', suffix: '' } }],
  };
  vi.mocked(authFetch).mockImplementation(async url => {
    const path = new URL(String(url)).pathname;
    if (path.endsWith('/tray/notes')) return json({ notes: [], writer: null, returned: null });
    if (path.endsWith('/tray/sends')) return json({ sends: [resolved] });
    if (path.endsWith('/pages/' + page.page_id)) return json(opened);
    return json({ detail: 'not_found' }, 404);
  });
  return { sendId, page, opened };
}

it('brings the thread a visit names into view, opening the Resolved fold that holds it, and again from its address on the page', async () => {
  const { sendId, page, opened } = threadPage();
  const scroll = vi.spyOn(HTMLElement.prototype, 'scrollIntoView');
  const { container } = render(<LibraryPage {...pageProps} summary={page} opened={opened} sendId={sendId} navigation={{}} />);
  const card = await waitFor(() => {
    const found = container.querySelector<HTMLElement>(`[data-send-thread="${sendId}"]`);
    expect(found).not.toBeNull();
    return found!;
  });
  await waitFor(() => expect(scroll.mock.contexts).toEqual([card]));
  expect(screen.getByRole('button', { name: 'Resolved (1)' })).toHaveAttribute('aria-expanded', 'true');
  expect(card).toHaveFocus();

  fireEvent.click(screen.getByText('Replies to your notes'));
  await waitFor(() => expect(scroll).toHaveBeenCalledTimes(2));
  expect(scroll.mock.contexts[1]).toBe(card);
  scroll.mockRestore();
});

it('brings the thread into view on a new visit to the page it already shows', async () => {
  const { sendId, page, opened } = threadPage();
  const view = render(<LibraryPage {...pageProps} summary={page} opened={opened} navigation={{}} />);
  await waitFor(() => expect(screen.getByRole('button', { name: 'Resolved (1)' })).toBeInTheDocument());
  expect(screen.getByRole('button', { name: 'Resolved (1)' })).toHaveAttribute('aria-expanded', 'false');
  const scroll = vi.spyOn(HTMLElement.prototype, 'scrollIntoView');
  view.rerender(<LibraryPage {...pageProps} summary={page} opened={opened} sendId={sendId} navigation={{}} />);
  await waitFor(() => expect(scroll).toHaveBeenCalledOnce());
  expect(scroll.mock.contexts[0]).toHaveAttribute('data-send-thread', sendId);
  scroll.mockRestore();
});

/* A file the Save of the project's own Library folder listed, which Cowork
   hasn't read yet: its row says version 0 and names the file. */
const unread: PageSummary = { ...summary, head_version: 0, title: 'clock-test.md', file_origin: 'folder' };
/* The stream's word on the version a page's first read took. */
const firstVersion: WrittenVersion = { version: 1, concurrent_with: null, concurrent_actor: null, actor_name: null };
/* Two animation frames: the page's StatusRegion holds a new line back that
   long, so a check that no line shows runs after them. */
const frames = () => act(() => new Promise<void>(resolve => {
  requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
}));
/* The page's main column, apart from the right panel's Activity card. */
const article = () => screen.getByRole('article');
/* Properties' value for one term. */
function property(term: string) {
  const terms = [...screen.getByRole('group', { name: 'Properties' }).querySelectorAll('dt')];
  return terms.find(dt => dt.textContent === term)?.nextElementSibling?.textContent;
}

it("opens a listed file's page whose row says version 0 on the version its first read took, with no line about that version", async () => {
  sidecar(unread, 'ok');
  const onDisplayed = vi.fn();
  /* The row still says 0 while the stream already names the read's version 1. */
  render(<LibraryPage {...pageProps} summary={unread} written={firstVersion} onDisplayed={onDisplayed} />);
  expect(await screen.findByText('Version 1 of the page.')).toBeInTheDocument();
  expect(onDisplayed).toHaveBeenLastCalledWith(expect.objectContaining({ page_id: 'p1', version: 1 }));
  await waitFor(() => expect(property('Version')).toBe('Version 1· Build'));
  await frames();
  expect(within(article()).queryByText(/saved version/)).toBeNull();
});

it("counts the line about a saved version from each page's own first read, as the page's version and then the page change", async () => {
  const state = sidecar(unread, 'ok');
  const view = render(<LibraryPage {...pageProps} summary={unread} />);
  expect(await screen.findByText('Version 1 of the page.')).toBeInTheDocument();

  /* The same page's next version: the row moves to 2 and the stream names it. */
  state.head = 2;
  view.rerender(<LibraryPage {...pageProps} summary={{ ...unread, head_version: 2 }} written={{ ...firstVersion, version: 2 }} />);
  expect(await screen.findByText('Version 2 of the page.')).toBeInTheDocument();
  await waitFor(() => expect(within(article()).getByText('Build saved version 2')).toBeInTheDocument());

  /* Another listed file, whose row also says 0, counts from its own first read. */
  const other = { ...unread, page_id: 'p2', title: 'other.md' };
  const otherState = sidecar(other, 'ok');
  view.rerender(<LibraryPage {...pageProps} summary={other} written={firstVersion} />);
  expect(await screen.findByText('Version 1 of the page.')).toBeInTheDocument();
  await frames();
  expect(within(article()).queryByText(/saved version/)).toBeNull();

  /* Its next version names itself. */
  otherState.head = 2;
  view.rerender(<LibraryPage {...pageProps} summary={{ ...other, head_version: 2 }} written={{ ...firstVersion, version: 2 }} />);
  expect(await screen.findByText('Version 2 of the page.')).toBeInTheDocument();
  await waitFor(() => expect(within(article()).getByText('Build saved version 2')).toBeInTheDocument());
});

it.each([
  ['page_file_not_text', 'This file isn’t valid UTF-8 text, so Cowork can’t show the page. Fix or replace the file, then open the page again.'],
  ['page_file_unreadable', 'Cowork can’t read this file, so it can’t show the page. Fix the file’s permissions or replace the file, then open the page again.'],
  ['page_file_link', 'This file is a link, so Cowork doesn’t read it and can’t show the page. Replace the link with the file, then open the page again.'],
  ['page_file_too_large', 'This file is over 2 MB, so Cowork can’t show the page. Shorten the file, then open the page again.'],
])('says why a page with no version shows no text when its first read is refused with %s, with no Retry or Restore file', async (code, line) => {
  const user = userEvent.setup();
  const state = sidecar(unread, 'ok');
  state.firstReadRefusal = code;
  const onDisplayed = vi.fn();
  render(<LibraryPage {...pageProps} summary={unread} onDisplayed={onDisplayed} onMoveToTrash={vi.fn()} />);
  expect(await screen.findByText(line)).toBeInTheDocument();
  expect(screen.queryByText('Couldn’t load this page.')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Restore file' })).toBeNull();
  expect(screen.queryByText('Loading…')).toBeNull();
  expect(property('Version')).toBeUndefined();
  expect(onDisplayed).not.toHaveBeenCalled();
  expect(state.pageReads).toBe(1);

  /* Activity says the page has no version, where it would load forever. */
  await user.click(screen.getByRole('tab', { name: 'Activity' }));
  const activity = screen.getByRole('tabpanel', { name: 'Activity' });
  expect(await within(activity).findByText('This page has no versions yet.')).toBeInTheDocument();
  expect(within(activity).queryByText('Loading the versions…')).toBeNull();
});

it('drops the refusal of a first read once a read after the file changed keeps it as version 1, and shows a failure that a Retry can fix with Retry', async () => {
  const user = userEvent.setup();
  const state = sidecar(unread, 'ok');
  state.firstReadRefusal = 'page_file_not_text';
  const view = render(<LibraryPage {...pageProps} summary={unread} />);
  const refusal = 'This file isn’t valid UTF-8 text, so Cowork can’t show the page. Fix or replace the file, then open the page again.';
  expect(await screen.findByText(refusal)).toBeInTheDocument();

  /* A read that fails for another reason offers Retry, which a refusal doesn't. */
  state.readStatus = 500;
  view.rerender(<LibraryPage {...pageProps} summary={unread} refreshRead={1} />);
  expect(await screen.findByText('Couldn’t load this page.')).toBeInTheDocument();
  expect(screen.queryByText(refusal)).toBeNull();
  state.readStatus = 0;
  await user.click(screen.getByRole('button', { name: 'Retry' }));
  expect(await screen.findByText(refusal)).toBeInTheDocument();

  /* The person fixed the file, and the watcher's word reads the page again. */
  state.firstReadRefusal = null;
  view.rerender(<LibraryPage {...pageProps} summary={unread} refreshRead={2} />);
  expect(await screen.findByText('Version 1 of the page.')).toBeInTheDocument();
  expect(screen.queryByText(refusal)).toBeNull();
  expect(screen.queryByRole('alert')).toBeNull();
});

it('shows the missing-file line in place of the refusal when a page with no version has no file, without Restore file or Retry', async () => {
  const user = userEvent.setup();
  const onMoveToTrash = vi.fn();
  const state = sidecar({ ...unread, file_missing: true }, 'missing');
  const onDisplayed = vi.fn();
  render(<LibraryPage {...pageProps} summary={{ ...unread, file_missing: true }} onMoveToTrash={onMoveToTrash} onDisplayed={onDisplayed} />);
  expect(await screen.findByText('clock-test.md: its file is missing on disk.')).toBeInTheDocument();
  /* The sidecar refuses the read as one of a file it can't read, whose words would ask to fix permissions. */
  expect(screen.queryByText(/Cowork can’t read this file/)).toBeNull();
  expect(screen.queryByText('Couldn’t load this page.')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Restore file' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
  expect(screen.queryByText('Loading…')).toBeNull();
  expect(onDisplayed).not.toHaveBeenCalled();
  expect(state.pageReads).toBe(1);
  await user.click(screen.getByRole('button', { name: 'Remove from the Library' }));
  expect(onMoveToTrash).toHaveBeenCalledWith(expect.objectContaining({ page_id: 'p1' }));
});
