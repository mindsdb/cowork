import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';
import { authFetch } from '../../api';
import { LibraryPage, WorkItemDescription } from './LibraryPage';
import type { TraySendRow } from '../../../../shared/factory-contract';
import type { FileRestore, PageActor, PageFileState, PageSummary } from './pages';
import { emptyTrayAnswer } from './trayFixtures';
import { WorkItemOpenerProvider } from '../inbox/workItemOpener';
import { openFactoryAgentPage } from '../agent/agentPage';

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
    /* Who saved each version the list carries. */
    actor: { kind: 'session', id: 'build-12a' } as PageActor,
  };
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
      return json({ versions: Array.from({ length: state.head }, (_, index) => ({
        page_id: id, version: state.head - index, sha256: 'sha', base_version: null, actor: state.actor,
        summary: state.summaries[state.head - index] ?? null, restored_from: null, created_at: '2026-12-04T22:41:00Z',
      })) });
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
  expect(screen.getAllByText(READ_ONLY)).toHaveLength(2);
  await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(within(versions).queryByRole('button', { name: 'Restore version 1' })).toBeNull();
  await waitFor(() => expect(versions).toHaveFocus());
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

it("draws an agent's label in bold at the start of the block it added, and moves no block off its line", async () => {
  const note = { ...summary, version: 2, body_markdown: 'Retry the sync job.\n\n- Keep the timeout.' };
  vi.mocked(authFetch).mockImplementation(async () => json(note));
  const labels = [{ line: '- Keep the timeout.', label: 'Build, 12 min ago:' }];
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

it.each([
  ['findings', 'Finding'], ['design', 'Plan'], ['how_to', 'Answer'], ['state', 'Project notes'], ['source', 'Source'],
] as const)('names a %s page\'s kind in the singular in a chip after the title, and draws no byline', (kind, word) => {
  const page = { ...summary, kind };
  sidecar(page, 'ok');
  const opened = { ...page, file_state: 'ok' as const, version: page.head_version, body_markdown: 'Text.' };
  render(<LibraryPage {...pageProps} summary={page} opened={opened} />);
  const chip = screen.getByText(`Kind: ${word}`).closest('.factory-kind-chip')!;
  expect(heading()).not.toContainElement(chip as HTMLElement);
  expect(heading()).toHaveAccessibleName(summary.title);
  expect(heading().compareDocumentPosition(chip) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(screen.queryByText(/^Written by Build/)).toBeNull();
});

it('lines the title row up as the title, the kind, Mark unread, then Read and Edit, with the menu in the row outside the workspace', () => {
  const page = { ...summary, read_at: '2026-12-04T22:45:00Z' };
  sidecar(page, 'ok');
  const opened = { ...page, file_state: 'ok' as const, version: page.head_version, body_markdown: 'Text.' };
  render(<LibraryPage {...pageProps} summary={page} opened={opened} />);
  const row = heading().closest<HTMLElement>('.library-page-title')!;
  const order = [heading(), within(row).getByText('Kind: Finding'), within(row).getByRole('button', { name: 'Mark unread' }),
    within(row).getByRole('button', { name: 'Read' }), within(row).getByRole('button', { name: 'More actions' })];
  order.slice(1).forEach((element, index) =>
    expect(order[index].compareDocumentPosition(element) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy());
  expect(heading()).toHaveClass('library-page-title__name');
  expect(within(row).getByRole('button', { name: 'Mark unread' })).not.toBeDisabled();
});

it('puts the page updates, Remind me later, Copy address and Archive in its menu', async () => {
  const user = userEvent.setup();
  sidecar(summary, 'ok');
  const opened = { ...summary, file_state: 'ok' as const, version: summary.head_version, body_markdown: 'Text.' };
  render(<LibraryPage {...pageProps} summary={summary} opened={opened} onRemind={() => {}} onMoveToTrash={() => {}} />);
  await user.click(screen.getByRole('button', { name: 'More actions' }));
  expect((await screen.findAllByRole('menuitem')).map(item => item.textContent))
    .toEqual(['Update it with an agent', expect.stringMatching(/^Remind me later/), 'Copy address', 'Archive']);
});

it('holds Mark unread back while the page is unread', () => {
  sidecar(summary, 'ok');
  const opened = { ...summary, file_state: 'ok' as const, version: summary.head_version, body_markdown: 'Text.' };
  render(<LibraryPage {...pageProps} summary={summary} opened={opened} />);
  expect(screen.getByRole('button', { name: 'Mark unread' })).toBeDisabled();
});

it('draws no Library crumb, byline, Tray button or Versions button, and one aside, the right panel', () => {
  sidecar(summary, 'ok');
  const opened = { ...summary, file_state: 'ok' as const, version: summary.head_version, body_markdown: 'Text.' };
  render(<LibraryPage {...pageProps} summary={summary} opened={opened} />);
  expect(screen.queryByRole('button', { name: 'Library' })).toBeNull();
  expect(screen.queryByRole('navigation')).toBeNull();
  expect(screen.queryByText(/^Written by /)).toBeNull();
  expect(screen.queryByRole('button', { name: /^Tray/ })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Versions' })).toBeNull();
  expect(screen.getAllByRole('complementary')).toEqual([screen.getByRole('complementary', { name: 'Details' })]);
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
  const panel = screen.getByRole('complementary', { name: 'Details' });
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

/* The toggle shows and hides the panel, so it says whether the panel is
   expanded and names the panel it controls while the panel is there, rather
   than reading as pressed. */
it('says on its toggle whether the right panel is expanded, and names the panel it controls', () => {
  sidecar(summary, 'ok');
  const opened = { ...summary, file_state: 'ok' as const, version: summary.head_version, body_markdown: 'Text.' };
  render(<LibraryPage {...pageProps} summary={summary} opened={opened} />);
  const toggle = screen.getByRole('button', { name: 'Details' });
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

it('closes the right panel from its toggle and widens the text column, and opens it again', () => {
  sidecar(summary, 'ok');
  const opened = { ...summary, file_state: 'ok' as const, version: summary.head_version, body_markdown: 'Text.' };
  render(<LibraryPage {...pageProps} summary={summary} opened={opened} />);
  const toggle = screen.getByRole('button', { name: 'Details' });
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

it('starts with the right panel closed in a pane under 720 px, and its toggle opens it', () => {
  const pane = paneOf(600);
  try {
    sidecar(summary, 'ok');
    const opened = { ...summary, file_state: 'ok' as const, version: summary.head_version, body_markdown: 'Text.' };
    render(<LibraryPage {...pageProps} summary={summary} opened={opened} />);
    const toggle = screen.getByRole('button', { name: 'Details' });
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

it('opens the right panel in a pane of 720 px, follows the pane until the user toggles it, and keeps the user\'s choice', () => {
  const pane = paneOf(720);
  try {
    sidecar(summary, 'ok');
    const opened = { ...summary, file_state: 'ok' as const, version: summary.head_version, body_markdown: 'Text.' };
    render(<LibraryPage {...pageProps} summary={summary} opened={opened} />);
    const toggle = screen.getByRole('button', { name: 'Details' });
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
it('keeps the right panel closed while a narrow pane hides, and follows the pane again once it shows wide', () => {
  const pane = paneOf(600);
  try {
    sidecar(summary, 'ok');
    const opened = { ...summary, file_state: 'ok' as const, version: summary.head_version, body_markdown: 'Text.' };
    render(<LibraryPage {...pageProps} summary={summary} opened={opened} />);
    const toggle = screen.getByRole('button', { name: 'Details' });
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
])('closes the right panel with ] from %s, and gives focus back to the toggle', (_, control) => {
  sidecar(summary, 'ok');
  const opened = { ...summary, file_state: 'ok' as const, version: summary.head_version, body_markdown: 'Text.' };
  render(<LibraryPage {...pageProps} summary={summary} opened={opened} />);
  const target = control();
  target.focus();
  fireEvent.keyDown(target, { key: ']', metaKey: true });
  expect(screen.getByRole('complementary', { name: 'Details' })).toBeInTheDocument();
  fireEvent.keyDown(target, { key: ']' });
  expect(screen.queryByRole('complementary')).toBeNull();
  expect(screen.getByRole('button', { name: 'Details' })).toHaveFocus();
});

it('lists the page\'s work item, kind, writer, version and update time in Properties, with links to the work item and the writer', async () => {
  const openItem = vi.fn();
  const page = { ...summary, work_item_id: '3f9a1c2e-7b4d-4c1a-9e2f-5a6b7c8d9e0f', work_item_title: 'Add retry to the sync job' };
  sidecar(page, 'ok');
  const opened = { ...page, file_state: 'ok' as const, version: page.head_version, body_markdown: 'Text.' };
  const view = render(<WorkItemOpenerProvider value={openItem}><LibraryPage {...pageProps} summary={page} opened={opened} /></WorkItemOpenerProvider>);
  const properties = screen.getByRole('group', { name: 'Properties' });
  const rows = () => [...properties.querySelectorAll('dt')].map(term => [term.textContent, term.nextElementSibling!.textContent]);
  expect(rows().map(([term]) => term)).toEqual(['Work item', 'Kind', 'Written by', 'Version', 'Updated']);
  /* The version's saver joins its row once the version list names it. */
  await waitFor(() => expect(rows().slice(0, 4)).toEqual([
    ['Work item', 'Add retry to the sync job'], ['Kind', 'Finding'], ['Written by', 'Build'], ['Version', 'Version 1· Build'],
  ]));
  expect(properties.querySelector('time')).toHaveAttribute('dateTime', summary.updated_at);
  expect(properties.querySelector('time')).toHaveAttribute('title', expect.stringMatching(/^Friday, December 4, 2026(?:,| at) 10:41\sPM$/));
  fireEvent.click(within(properties).getByRole('button', { name: 'Add retry to the sync job' }));
  expect(openItem).toHaveBeenCalledExactlyOnceWith(page.work_item_id);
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
  const properties = screen.getByRole('group', { name: 'Properties' });
  const rows = () => [...properties.querySelectorAll('dt')].map(term => [term.textContent, term.nextElementSibling!.textContent]);
  await waitFor(() => expect(rows()).toContainEqual(['Written by', 'Auto']));
  expect(rows()).toContainEqual(['Version', 'Version 2· Auto']);
  expect(within(properties).queryByRole('button', { name: 'Auto' })).toBeNull();
  const card = screen.getByRole('group', { name: 'Activity' });
  expect(within(card).getAllByRole('listitem').map(item => item.querySelector('.library-activity__what')!.textContent))
    .toEqual(['Auto saved version 2', 'Auto saved version 1']);
});

it('names the project in Properties for a page with no work item', () => {
  sidecar(summary, 'ok');
  const opened = { ...summary, file_state: 'ok' as const, version: summary.head_version, body_markdown: 'Text.' };
  render(<LibraryPage {...pageProps} summary={summary} opened={opened} />);
  const properties = screen.getByRole('group', { name: 'Properties' });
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
  const card = screen.getByRole('group', { name: 'Activity' });
  await waitFor(() => expect(within(card).getAllByRole('listitem')).toHaveLength(2));
  const lines = within(card).getAllByRole('listitem').map(item => item.querySelector('.library-activity__what')!);
  expect(lines.map(line => line.textContent)).toEqual(['Build Add the cause', 'Build saved version 1']);
  for (const line of lines) expect(line.querySelector('b')).toHaveTextContent(/^Build$/);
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
  fireEvent.click(within(activity).getByRole('button', { name: 'Open version 1' }));
  const dialog = await screen.findByRole('dialog');
  expect(await within(dialog).findByText('Version 1 of the page.')).toBeInTheDocument();
});

it('draws no kind chip for a page whose kind is in no Library group', () => {
  const note: PageSummary = { ...summary, page_id: 'note-2', kind: 'note', title: 'Clock test' };
  sidecar(note, 'ok');
  const opened = { ...note, file_state: 'ok' as const, version: note.head_version, body_markdown: 'Text.' };
  const { container } = render(<LibraryPage {...pageProps} summary={note} opened={opened} />);
  expect(heading()).toBeInTheDocument();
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
