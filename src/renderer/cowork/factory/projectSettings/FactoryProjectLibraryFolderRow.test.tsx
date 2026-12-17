import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import {
  FACTORY_PROJECT_LIBRARY_FOLDER_LISTING_PATH, FACTORY_PROJECT_LIBRARY_FOLDER_PATH, FACTORY_PROJECT_LIBRARY_FOLDER_PLAN_PATH,
  LIBRARY_SKIP_REASONS, type LibraryFolderLimit, type LibraryFolderRefusal, type LibrarySkipReason, type ProjectLibraryFolder,
  type ProjectLibraryFolderListing, type ProjectPageFileOffer, type SkippedFile,
} from '../../../../shared/factory-contract';

const { pickCodeFolder, checkLibraryFolder } = vi.hoisted(() => ({ pickCodeFolder: vi.fn(), checkLibraryFolder: vi.fn() }));
vi.mock('../../../platform/host', async (original) => {
  const host = await original<typeof import('../../../platform/host')>();
  return {
    ...host,
    host: { getApiOrigin: () => 'http://sidecar.test', isWeb: false, pickCodeFolder, homeDir: '/Users/me' },
    /* Desktop main's check of the picked folder before the Save. */
    factoryLaunch: { ...host.factoryLaunch, checkLibraryFolder },
  };
});
vi.mock('../workPicks/api', async (original) => ({
  ...await original<typeof import('../workPicks/api')>(), listKindPicks: vi.fn(async () => []),
}));
/* The Claude Code memory folder row reads its own setting; its tests live beside it. */
vi.mock('../standards/standardsApi', async (original) => ({
  ...await original<typeof import('../standards/standardsApi')>(),
  readMemoryFolders: vi.fn(async () => ({ default: null, project: null, effective: null })),
}));
/* The Worktrees row reads its own folder setting; its tests live beside it. */
vi.mock('../work/worktreesFolder', async (original) => ({
  ...await original<typeof import('../work/worktreesFolder')>(),
  readWorktreesFolder: vi.fn(async () => ({ folder: null, default_folder: '/worktrees' })),
}));
/* The Extra folders row reads its own list; its tests live beside it. */
vi.mock('./extraFolders', async (original) => ({
  ...await original<typeof import('./extraFolders')>(),
  readExtraFolders: vi.fn(async ({ projectId }: { projectId: string }) => ({ project_id: projectId, folders: [] })),
}));

import { factoryLaunch } from '../../../platform/host';
import { Modal } from '../../components/ui/Modal';
import { readMemoryFolders } from '../standards/standardsApi';
import { readWorktreesFolder } from '../work/worktreesFolder';
import { listKindPicks } from '../workPicks/api';
import { KindsRow } from './factoryCardTesting';
import { unsavedLibraryFolder } from './libraryFolderTesting';
import { FactoryProjectLibraryFolderRow, type PendingLibraryFolder } from './FactoryProjectLibraryFolderRow';
import { handOverOf } from './LibraryFolderProjectPageFiles';

const FOLDER_URL = 'http://sidecar.test' + FACTORY_PROJECT_LIBRARY_FOLDER_PATH.replace('{project_id}', 'alpha');
const LISTING_URL = 'http://sidecar.test' + FACTORY_PROJECT_LIBRARY_FOLDER_LISTING_PATH.replace('{project_id}', 'alpha');
const PLAN_URL = 'http://sidecar.test' + FACTORY_PROJECT_LIBRARY_FOLDER_PLAN_PATH.replace('{project_id}', 'alpha');
const PICKED = '/Users/me/auth-docs';
const HINT = 'Cowork lists this folder’s Markdown files as pages and saves new pages here. It skips what the folder’s .gitignore and .coworkignore files name. It never commits or pushes the folder.';
/* The row's own Save folder… and Saving…, named apart from Project settings' Save changes. */
const SAVE = 'Save folder… · Library folder';
const SAVING = 'Saving… · Library folder';
/* The line after a pick, and the dialog Save folder… opens. */
const FINAL = 'You can’t change or clear the Library folder after you save it.';
const DIALOG = 'Save this Library folder?';
const CONFIRM = 'Save folder';
/* The row's Change folder… and Try again, named apart from the memory folder and Worktrees rows'. */
const CHANGE = 'Change folder… · Library folder';
const RETRY = 'Try again · Library folder';
const OVER_LIMIT = 'This folder now holds over 50,000 Markdown files, so Cowork stopped listing new ones.';
const OVER_ENTRY_LIMIT = 'This folder now holds over 1,000,000 files and folders, so Cowork stopped listing new ones.';
/* Each limit a listing can find the folder over, the line it shows, and the
   other limit's line, which it must not show. */
const OVER: [LibraryFolderLimit, string, string][] = [
  ['markdown_files', OVER_LIMIT, OVER_ENTRY_LIMIT],
  ['entries', OVER_ENTRY_LIMIT, OVER_LIMIT],
];
const OVER_LIMIT_AT = '2026-12-09T21:00:00Z';

const setting = (changes: Partial<ProjectLibraryFolder> = {}): ProjectLibraryFolder => unsavedLibraryFolder('alpha', changes);
const SAVED = setting({ folder: PICKED, saved_at: '2026-12-09T20:00:00Z', listed_at: '2026-12-09T20:00:01Z' });
const listing = (listed: number, changes: Partial<ProjectLibraryFolderListing> = {}): ProjectLibraryFolderListing =>
  ({ ...SAVED, unlisted_files: 0, unread_folders: 0, skipped_files: [], ...changes, listed });
const UNSAVED = 'This folder isn’t saved yet. Save it with the button beside it, or close the dialog to drop it.';
const refused = (error: string, extras: Record<string, unknown> = {}) =>
  Response.json({ detail: { error, ...extras } }, { status: 409 });

type Route = () => Response | Promise<Response>;
interface SentRequest { method: string; url: string; body: unknown }

/* The plans Save folder… asked for, each request as it went. */
let plans: SentRequest[] = [];
const NO_OFFER: Route = () => Response.json({ project_page_files: [] });

/* The sidecar's Library folder routes. Any other request fails the test. The
   plan Save folder… asks before its dialog opens offers no file unless a
   test says otherwise, and goes in `plans`, apart from the setting's reads
   and writes. */
function sidecar(routes: { get: Route; patch?: Route; post?: Route; plan?: Route }): SentRequest[] {
  const sent: SentRequest[] = [];
  plans = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const method = init?.method ?? 'GET';
    const url = String(input);
    const request = { method, url, body: init?.body === undefined ? undefined : JSON.parse(String(init.body)) };
    if (url === PLAN_URL && method === 'POST') {
      plans.push(request);
      return (routes.plan ?? NO_OFFER)();
    }
    sent.push(request);
    let route: Route | undefined;
    if (url === FOLDER_URL && method === 'GET') route = routes.get;
    if (url === FOLDER_URL && method === 'PATCH') route = routes.patch;
    if (url === LISTING_URL && method === 'POST') route = routes.post;
    if (!route) throw new Error(`Unexpected ${method} ${url}`);
    return route();
  });
  return sent;
}

/* A route answer the test hands out when it chooses. */
function held() {
  let answer!: (response: Response) => void;
  const response = new Promise<Response>((resolve) => { answer = resolve; });
  return { route: () => response, answer };
}

/* The row's "Folder: …" line, which holds the path as code. The Save dialog
   names the path as code too. */
function folderLine(path: string) {
  const lines = screen.getAllByText(path).map((code) => code.closest('p')).filter((line) => line?.textContent?.startsWith('Folder:'));
  expect(lines).toHaveLength(1);
  return lines[0];
}

async function pickFolder(user: ReturnType<typeof userEvent.setup>, path = PICKED) {
  pickCodeFolder.mockResolvedValueOnce({ ok: true, path });
  await user.click(screen.getByRole('button', { name: CHANGE }));
}

/* The row's Save folder…, then the dialog's Save folder. */
async function saveFolder(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole('button', { name: SAVE }));
  await user.click(within(screen.getByRole('dialog', { name: DIALOG })).getByRole('button', { name: CONFIRM }));
}

beforeEach(() => {
  pickCodeFolder.mockReset();
  checkLibraryFolder.mockReset();
  checkLibraryFolder.mockResolvedValue(null);
});
afterEach(() => vi.restoreAllMocks());

describe('the Library folder row', () => {
  it("reads the setting when it mounts and shows Cowork's data folder with Change folder…", async () => {
    const sent = sidecar({ get: () => Response.json(setting()) });
    render(<FactoryProjectLibraryFolderRow projectName="auth" projectId="alpha" />);
    expect(screen.getByRole('status')).toHaveTextContent('Loading the Library folder…');
    expect(await screen.findByText('Folder: Cowork’s data folder')).toBeVisible();
    expect(screen.getByRole('button', { name: CHANGE })).toBeEnabled();
    expect(screen.queryByRole('button', { name: SAVE })).toBeNull();
    expect(screen.queryByText(HINT)).toBeNull();
    expect(sent).toEqual([{ method: 'GET', url: FOLDER_URL, body: undefined }]);
  });

  it('changes nothing when the picker is cancelled', async () => {
    const sent = sidecar({ get: () => Response.json(setting()) });
    const user = userEvent.setup({ delay: null });
    render(<FactoryProjectLibraryFolderRow projectName="auth" projectId="alpha" />);
    await screen.findByText('Folder: Cowork’s data folder');
    pickCodeFolder.mockResolvedValueOnce({ ok: false, cancelled: true });
    await user.click(screen.getByRole('button', { name: CHANGE }));
    expect(pickCodeFolder).toHaveBeenCalledOnce();
    expect(screen.getByText('Folder: Cowork’s data folder')).toBeVisible();
    expect(screen.queryByRole('button', { name: SAVE })).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(sent).toHaveLength(1);
  });

  it('keeps a picked folder after a cancelled second pick', async () => {
    sidecar({ get: () => Response.json(setting()) });
    const user = userEvent.setup({ delay: null });
    render(<FactoryProjectLibraryFolderRow projectName="auth" projectId="alpha" />);
    await screen.findByText('Folder: Cowork’s data folder');
    await pickFolder(user);
    pickCodeFolder.mockResolvedValueOnce({ ok: false, cancelled: true });
    await user.click(screen.getByRole('button', { name: CHANGE }));
    expect(folderLine('~/auth-docs')).toHaveTextContent('Folder: ~/auth-docs');
    expect(screen.getByRole('button', { name: SAVE })).toBeEnabled();
  });

  it("shows a picker failure in the field error's line", async () => {
    sidecar({ get: () => Response.json(setting()) });
    const user = userEvent.setup({ delay: null });
    render(<FactoryProjectLibraryFolderRow projectName="auth" projectId="alpha" />);
    await screen.findByText('Folder: Cowork’s data folder');
    pickCodeFolder.mockResolvedValueOnce({ ok: false, reason: 'window unavailable' });
    await user.click(screen.getByRole('button', { name: CHANGE }));
    expect(screen.getByRole('alert')).toHaveTextContent('Could not choose that folder.');
    expect(screen.getByRole('alert')).toHaveClass('text-xs', 'text-danger-text');
    expect(screen.getByRole('button', { name: CHANGE })).toHaveAccessibleDescription('Could not choose that folder.');
    expect(screen.queryByRole('button', { name: SAVE })).toBeNull();
  });

  it('saves the picked folder with PATCH, shows Saving… while it saves, then the saved folder with no count', async () => {
    const save = held();
    const sent = sidecar({ get: () => Response.json(setting()), patch: save.route });
    const user = userEvent.setup({ delay: null });
    render(<FactoryProjectLibraryFolderRow projectName="auth" projectId="alpha" />);
    await screen.findByText('Folder: Cowork’s data folder');

    await pickFolder(user);
    expect(folderLine('~/auth-docs')).toHaveTextContent('Folder: ~/auth-docs');
    expect(screen.getByText('~/auth-docs').tagName).toBe('CODE');
    expect(screen.getByText('~/auth-docs')).toHaveAttribute('title', PICKED);
    expect(screen.getByRole('button', { name: CHANGE })).toBeEnabled();
    const region = screen.getByRole('status');
    expect(region).toBeEmptyDOMElement();

    await saveFolder(user);
    const saving = screen.getByRole('button', { name: SAVING });
    expect(saving).toHaveTextContent(/^Saving…$/);
    expect(saving).toHaveAttribute('aria-disabled', 'true');
    expect(saving, 'Saving… keeps focus while it saves').toHaveFocus();
    expect(screen.getByRole('button', { name: CHANGE })).toBeDisabled();
    expect(sent.at(-1)).toEqual({ method: 'PATCH', url: FOLDER_URL, body: { folder: PICKED, hand_over: [] } });

    save.answer(Response.json(listing(3)));
    expect(await screen.findByText(HINT)).toBeVisible();
    expect(screen.getByRole('status'), 'the live region that was there before the Save stays').toBe(region);
    expect(region, 'only a Look for new files says how many files it listed').toBeEmptyDOMElement();
    expect(screen.queryByText(/^Listed|^No new files/)).toBeNull();
    expect(folderLine('~/auth-docs')).toHaveTextContent('Folder: ~/auth-docs');
    const look = screen.getByRole('button', { name: 'Look for new files' });
    expect(look).toBeEnabled();
    expect(look, 'the Save hands focus to Look for new files').toHaveFocus();
    expect(screen.queryByRole('button', { name: CHANGE })).toBeNull();
    expect(screen.queryByRole('button', { name: /Save/ })).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it("sends one PATCH when the dialog's Save folder is clicked twice", async () => {
    const save = held();
    const sent = sidecar({ get: () => Response.json(setting()), patch: save.route });
    const user = userEvent.setup({ delay: null });
    render(<FactoryProjectLibraryFolderRow projectName="auth" projectId="alpha" />);
    await screen.findByText('Folder: Cowork’s data folder');
    await pickFolder(user);
    await user.click(screen.getByRole('button', { name: SAVE }));
    await user.dblClick(within(screen.getByRole('dialog', { name: DIALOG })).getByRole('button', { name: CONFIRM }));
    expect(sent.filter((request) => request.method === 'PATCH')).toHaveLength(1);
    save.answer(Response.json(listing(0)));
    expect(await screen.findByText(HINT)).toBeVisible();
    expect(screen.getByRole('status')).toBeEmptyDOMElement();
  });

  it('leaves focus where it is when it moved away from Saving… during the Save', async () => {
    const save = held();
    sidecar({ get: () => Response.json(setting()), patch: save.route });
    const user = userEvent.setup({ delay: null });
    render(<><FactoryProjectLibraryFolderRow projectName="auth" projectId="alpha" /><button type="button">Elsewhere</button></>);
    await screen.findByText('Folder: Cowork’s data folder');
    await pickFolder(user);
    await saveFolder(user);
    screen.getByRole('button', { name: 'Elsewhere' }).focus();
    save.answer(Response.json(listing(0)));
    await screen.findByText(HINT);
    expect(screen.getByRole('button', { name: 'Elsewhere' })).toHaveFocus();
  });

  it('shows the folder the project already has after a Save refused as already set, and moves focus to Look for new files', async () => {
    const reread = held();
    let answer: Route = () => Response.json(setting());
    const sent = sidecar({ get: () => answer(), patch: () => refused('library_folder_already_set') });
    const user = userEvent.setup({ delay: null });
    render(<FactoryProjectLibraryFolderRow projectName="auth" projectId="alpha" />);
    await screen.findByText('Folder: Cowork’s data folder');
    await pickFolder(user, '/Users/me/notes');
    answer = reread.route;
    await saveFolder(user);

    const alert = await screen.findByRole('alert');
    expect(alert, 'the refusal shows while the row reads the setting again').toHaveTextContent('This project already has a Library folder.');
    expect(screen.getByRole('status')).toHaveTextContent('Loading the Library folder…');
    reread.answer(Response.json(SAVED));
    expect(await screen.findByText(HINT)).toBeVisible();
    expect(folderLine('~/auth-docs')).toHaveTextContent('Folder: ~/auth-docs');
    expect(screen.getByRole('alert'), 'the line stays the same element, so it is not announced twice').toBe(alert);
    expect(screen.queryByRole('button', { name: SAVE })).toBeNull();
    const look = screen.getByRole('button', { name: 'Look for new files' });
    expect(look).toHaveFocus();
    expect(look, 'Look for new files names the refusal').toHaveAccessibleDescription('This project already has a Library folder.');
    expect(sent.map((request) => request.method)).toEqual(['GET', 'PATCH', 'GET']);
  });

  it('keeps the already-set line, and focus in the row, when the read after it fails', async () => {
    let answer: Route = () => Response.json(setting());
    sidecar({ get: () => answer(), patch: () => refused('library_folder_already_set') });
    const user = userEvent.setup({ delay: null });
    render(<FactoryProjectLibraryFolderRow projectName="auth" projectId="alpha" />);
    await screen.findByText('Folder: Cowork’s data folder');
    await pickFolder(user, '/Users/me/notes');
    answer = () => Response.json({ detail: 'boom' }, { status: 500 });
    await saveFolder(user);

    expect(await screen.findByText('Couldn’t load the Library folder.')).toBeVisible();
    expect(screen.getByRole('alert')).toHaveTextContent('This project already has a Library folder.');
    expect(screen.getByRole('button', { name: RETRY })).toHaveFocus();
  });

  it('shows the saved folder with its hint and Look for new files, and no Change folder…', async () => {
    sidecar({ get: () => Response.json(SAVED) });
    render(<FactoryProjectLibraryFolderRow projectName="auth" projectId="alpha" />);
    expect(await screen.findByText(HINT)).toBeVisible();
    expect(folderLine('~/auth-docs')).toHaveTextContent('Folder: ~/auth-docs');
    expect(screen.getByRole('button', { name: 'Look for new files' })).toBeEnabled();
    expect(screen.queryByRole('button', { name: CHANGE })).toBeNull();
    expect(screen.getByRole('status')).toBeEmptyDOMElement();
  });

  it('shows a folder outside the home folder in full', async () => {
    sidecar({ get: () => Response.json(setting({ ...SAVED, folder: '/Volumes/notes/auth' })) });
    render(<FactoryProjectLibraryFolderRow projectName="auth" projectId="alpha" />);
    await screen.findByText(HINT);
    expect(folderLine('/Volumes/notes/auth')).toHaveTextContent('Folder: /Volumes/notes/auth');
  });

  it('looks for new files with POST, shows Looking… while it looks, then the count in the same live region', async () => {
    const first = held();
    let look: Route = first.route;
    const sent = sidecar({ get: () => Response.json(SAVED), post: () => look() });
    const user = userEvent.setup({ delay: null });
    render(<FactoryProjectLibraryFolderRow projectName="auth" projectId="alpha" />);
    await user.click(await screen.findByRole('button', { name: 'Look for new files' }));
    const region = screen.getByRole('status');
    const looking = screen.getByRole('button', { name: 'Looking…' });
    expect(looking).toHaveAttribute('aria-disabled', 'true');
    expect(looking, 'Looking… keeps focus while it looks').toHaveFocus();
    expect(sent.at(-1)).toEqual({ method: 'POST', url: LISTING_URL, body: undefined });

    first.answer(Response.json(listing(1)));
    await waitFor(() => expect(region).toHaveTextContent('Listed 1 new file.'));
    expect(screen.getByRole('status'), 'the live region stays in the document').toBe(region);
    expect(screen.getByText(HINT)).toBeVisible();
    expect(screen.getByRole('button', { name: 'Look for new files' })).toHaveFocus();

    look = () => Response.json(listing(0));
    await user.click(screen.getByRole('button', { name: 'Look for new files' }));
    await waitFor(() => expect(region).toHaveTextContent('No new files.'));
    expect(screen.getByRole('status')).toBe(region);
  });

  it.each(OVER)("shows a folder that has grown past the %s limit, in the locale's number format, until a listing clears it", async (
    limit, line, otherLine,
  ) => {
    sidecar({
      get: () => Response.json({ ...SAVED, over_limit_at: OVER_LIMIT_AT, over_limit: limit }),
      post: () => Response.json(listing(2)),
    });
    const user = userEvent.setup({ delay: null });
    render(<FactoryProjectLibraryFolderRow projectName="auth" projectId="alpha" />);
    await screen.findByText(HINT);
    expect(screen.getByRole('status')).toHaveTextContent(line);
    expect(screen.getByText(line).closest('p')).toHaveClass('text-warning-text');
    expect(screen.queryByText(otherLine)).toBeNull();
    expect(screen.getByText(HINT)).toBeVisible();

    await user.click(screen.getByRole('button', { name: 'Look for new files' }));
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Listed 2 new files.'));
    expect(screen.queryByText(line)).toBeNull();
  });

  it.each(OVER)('shows the %s over-limit line, and no count, when a listing finds the folder over that limit', async (
    limit, line, otherLine,
  ) => {
    sidecar({
      get: () => Response.json(SAVED),
      post: () => Response.json(listing(0, { over_limit_at: OVER_LIMIT_AT, over_limit: limit })),
    });
    const user = userEvent.setup({ delay: null });
    render(<FactoryProjectLibraryFolderRow projectName="auth" projectId="alpha" />);
    await user.click(await screen.findByRole('button', { name: 'Look for new files' }));
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent(line));
    expect(screen.getByText(line).closest('p')).toHaveClass('text-warning-text');
    expect(screen.queryByText(otherLine)).toBeNull();
    expect(screen.queryByText('No new files.')).toBeNull();
  });

  const PAGE_FILE = 'findings/2026-12-04-clock-test-pg_0123456789abcdef0123456789abcdef.md';
  const refusals: [LibraryFolderRefusal, Record<string, unknown>, string][] = [
    ['library_folder_link', {}, 'This folder is a link. Pick the folder it points to.'],
    ['library_folder_data_folder', {},
      'This is Cowork’s data folder, a folder inside it, or a folder that holds it. Pick a folder of your own.'],
    ['library_folder_worktrees_folder', {},
      'Factory keeps worktrees in this folder, a folder inside it, or a folder that holds it. Pick a different folder.'],
    ['library_folder_memory_folder', {},
      'Claude Code’s memory folder or settings folder is this folder, a folder inside it, or a folder that holds it, and agents save files there without asking. Pick a different folder.'],
    ['library_folder_agent_config', {},
      'Another agent’s or tool’s settings folder is this folder, a folder inside it, or a folder that holds it, and page edits here would change those settings. Pick a different folder.'],
    ['library_folder_project_folder', { project_name: 'billing', folder: '/Users/me/code/billing', folder_kind: 'location', this_project: false },
      'This folder overlaps ~/code/billing, the working folder of billing, whose agents edit files there without asking. Pick a folder outside it.'],
    ['library_folder_in_use', { project_name: 'billing', folder: '/Users/me/notes', folder_kind: 'library', this_project: false },
      'This folder overlaps ~/notes, the Library folder of billing. A Library folder can’t change, so pick a different folder.'],
    ['library_folder_too_large', { limit: 50_000 },
      'With the project’s earlier pages, this folder would hold over 50,000 Markdown files. Pick a smaller folder, such as one project’s notes.'],
    ['library_folder_file_exists', { path: PAGE_FILE },
      'This folder already holds findings/2026-12-04-clock-test-pg_….md, where Cowork would copy an earlier page. Move that file or pick another folder.'],
    ['library_folder_not_found', {}, 'Cowork can’t find this folder. Pick another folder.'],
    ['library_folder_unreadable', {}, 'Cowork can’t open this folder. Check that Cowork may read it, or pick another folder.'],
    ['library_folder_unwritable', {},
      'Cowork can’t save files in this folder. Check that Cowork may write to it and that its disk has room, or pick another folder.'],
    ['library_folder_too_many_entries', { limit: 1_000_000 },
      'This folder holds over 1,000,000 files and folders. Pick a smaller folder, such as one project’s notes.'],
    ['library_folder_page_file_unkept', { path: PAGE_FILE },
      'Cowork can’t read an earlier page’s file, findings/2026-12-04-clock-test-pg_….md, to copy it here. Open that page in the Library, then try again.'],
    ['library_folder_images_read_only', {},
      'Cowork can’t copy the project’s pasted images into this folder’s images folder. Check that Cowork may write to it, or pick another folder.'],
    ['library_folder_images_link', {},
      'This folder’s images folder, where Cowork would copy the project’s pasted images, is a link. Replace the link with a folder, or pick another folder.'],
    ['library_folder_images_not_a_folder', {},
      'This folder holds a file named images, where Cowork would copy the project’s pasted images. Move that file or pick another folder.'],
    ['library_folder_image_exists', { path: 'images/0f8e2a4c9b1d4e6f8a2c4e6b8d0f1a3c.png' },
      'This folder already holds images/0f8e2a4c9b1d4e6f8a2c4e6b8d0f1a3c.png, where Cowork would copy a pasted image. Move that file or pick another folder.'],
    ['library_folder_images_unreadable', {},
      'Cowork can’t read this project’s pasted images in its own data folder. Check that Cowork may read its data folder, then save again.'],
  ];

  it.each(refusals)('shows %s as one error line under the row, keeps the picked folder and leaves Save on', async (code, extras, line) => {
    sidecar({ get: () => Response.json(setting()), patch: () => refused(code, extras) });
    const user = userEvent.setup({ delay: null });
    render(<FactoryProjectLibraryFolderRow projectName="auth" projectId="alpha" />);
    await screen.findByText('Folder: Cowork’s data folder');
    await pickFolder(user);
    await saveFolder(user);

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(line);
    expect(alert.tagName).toBe('P');
    expect(alert).toHaveClass('text-xs', 'text-danger-text');
    expect(folderLine('~/auth-docs')).toHaveTextContent('Folder: ~/auth-docs');
    const save = screen.getByRole('button', { name: SAVE });
    expect(save).toBeEnabled();
    expect(save).not.toHaveAttribute('aria-disabled', 'true');
    expect(save, 'Save folder… names the line that the choice is final, then the refusal').toHaveAccessibleDescription(`${FINAL} ${line}`);
    expect(save, 'Save folder… keeps focus through the refusal').toHaveFocus();
    expect(screen.getByRole('button', { name: CHANGE })).toBeEnabled();
    expect(screen.queryByText(HINT)).toBeNull();
  });

  /* The sidecar's own check reads the config folders its environment names,
     which a login shell can move, so desktop main checks the picked folder
     against the shell's first, and its refusal sends no Save. */
  it.each([
    ['library_folder_memory_folder',
      'Claude Code’s memory folder or settings folder is this folder, a folder inside it, or a folder that holds it, and agents save files there without asking. Pick a different folder.'],
    ['library_folder_agent_config',
      'Another agent’s or tool’s settings folder is this folder, a folder inside it, or a folder that holds it, and page edits here would change those settings. Pick a different folder.'],
  ] as const)("shows desktop main's %s for the picked folder without sending the Save, and leaves Save on", async (code, line) => {
    checkLibraryFolder.mockResolvedValueOnce(code);
    const sent = sidecar({ get: () => Response.json(setting()), patch: () => Response.json(listing(0)) });
    const user = userEvent.setup({ delay: null });
    render(<FactoryProjectLibraryFolderRow projectName="auth" projectId="alpha" />);
    await screen.findByText('Folder: Cowork’s data folder');
    await pickFolder(user, '/Users/me/dotfiles');
    await saveFolder(user);

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(line);
    expect(checkLibraryFolder).toHaveBeenCalledExactlyOnceWith('/Users/me/dotfiles');
    expect(sent.map((request) => request.method)).toEqual(['GET']);
    expect(folderLine('~/dotfiles')).toHaveTextContent('Folder: ~/dotfiles');
    const save = screen.getByRole('button', { name: SAVE });
    expect(save).toBeEnabled();
    expect(save, 'Save folder… names the line that the choice is final, then the refusal').toHaveAccessibleDescription(`${FINAL} ${line}`);
    expect(save, 'Save folder… keeps focus through the refusal').toHaveFocus();
  });

  it("sends the Save once desktop main's check finds no config folder", async () => {
    const sent = sidecar({ get: () => Response.json(setting()), patch: () => Response.json(listing(0)) });
    const user = userEvent.setup({ delay: null });
    render(<FactoryProjectLibraryFolderRow projectName="auth" projectId="alpha" />);
    await screen.findByText('Folder: Cowork’s data folder');
    await pickFolder(user, '/Users/me/notes');
    await saveFolder(user);
    expect(await screen.findByText(HINT)).toBeVisible();
    expect(checkLibraryFolder).toHaveBeenCalledExactlyOnceWith('/Users/me/notes');
    expect(sent.at(-1)).toEqual({ method: 'PATCH', url: FOLDER_URL, body: { folder: '/Users/me/notes', hand_over: [] } });
  });

  it.each([
    ['a 409 the contract does not name', () => refused('library_folder_unknown'), 'Couldn’t save that change. Try again.'],
    ['a 409 without its extra', () => refused('library_folder_in_use'), 'Couldn’t save that change. Try again.'],
    ['a 500', () => Response.json({ detail: 'boom' }, { status: 500 }), 'Couldn’t save that change. Try again.'],
    ['a 404', () => Response.json({ detail: 'not_found' }, { status: 404 }), 'This project no longer exists.'],
    ['a 404 from a sidecar without the route', () => Response.json({ detail: 'Not Found' }, { status: 404 }),
      'Couldn’t save that change. Try again.'],
    ['a 401', () => Response.json({ detail: 'signed_out' }, { status: 401 }),
      'Reopen these settings in the signed-in Cowork window.'],
    ['an answer the contract does not name', () => Response.json({ folder: PICKED }), 'Couldn’t save that change. Try again.'],
  ])('shows %s on Save as its own line and keeps the picked folder', async (_label, answer, line) => {
    sidecar({ get: () => Response.json(setting()), patch: answer });
    const user = userEvent.setup({ delay: null });
    render(<FactoryProjectLibraryFolderRow projectName="auth" projectId="alpha" />);
    await screen.findByText('Folder: Cowork’s data folder');
    await pickFolder(user);
    await saveFolder(user);
    expect(await screen.findByRole('alert')).toHaveTextContent(line);
    expect(folderLine('~/auth-docs')).toHaveTextContent('Folder: ~/auth-docs');
    expect(screen.getByRole('button', { name: SAVE })).toBeEnabled();
  });

  it('clears the error line when another folder is picked', async () => {
    sidecar({ get: () => Response.json(setting()), patch: () => refused('library_folder_link') });
    const user = userEvent.setup({ delay: null });
    render(<FactoryProjectLibraryFolderRow projectName="auth" projectId="alpha" />);
    await screen.findByText('Folder: Cowork’s data folder');
    await pickFolder(user);
    await saveFolder(user);
    await screen.findByRole('alert');
    await pickFolder(user, '/Users/me/notes');
    expect(folderLine('~/notes')).toHaveTextContent('Folder: ~/notes');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByRole('button', { name: SAVE }), 'the new pick drops the refusal').toHaveAccessibleDescription(FINAL);
  });

  /* The saved row has no Change folder…, so a Look's refusal never asks for
     another folder. */
  it.each([
    ['a gone folder', () => refused('library_folder_not_found'),
      'Cowork can’t find this folder. Move it back, then look for new files again.'],
    ['a folder that is now a link', () => refused('library_folder_link'),
      'This folder is now a link. Replace the link with the folder, then look for new files again.'],
    ['a folder Cowork may no longer read', () => refused('library_folder_unreadable'),
      'Cowork can’t open this folder. Check that Cowork may read it, then look for new files again.'],
    ['a 500', () => Response.json({ detail: 'boom' }, { status: 500 }), 'Couldn’t look for new files. Try again.'],
  ])('shows %s on Look for new files and keeps the saved folder', async (_label, answer, line) => {
    sidecar({ get: () => Response.json(SAVED), post: answer });
    const user = userEvent.setup({ delay: null });
    render(<FactoryProjectLibraryFolderRow projectName="auth" projectId="alpha" />);
    await user.click(await screen.findByRole('button', { name: 'Look for new files' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(line);
    expect(screen.getByRole('alert')).not.toHaveTextContent(/[Pp]ick/);
    expect(screen.getByText(HINT)).toBeVisible();
    const look = screen.getByRole('button', { name: 'Look for new files' });
    expect(look).toBeEnabled();
    expect(look).not.toHaveAttribute('aria-disabled', 'true');
    expect(look).toHaveAccessibleDescription(line);
    expect(look).toHaveFocus();
  });

  it('says when the setting could not be read, and reads it again on Try again', async () => {
    let answer: Route = () => Response.json({ detail: 'boom' }, { status: 500 });
    sidecar({ get: () => answer() });
    const user = userEvent.setup({ delay: null });
    render(<FactoryProjectLibraryFolderRow projectName="auth" projectId="alpha" />);
    expect(await screen.findByText('Couldn’t load the Library folder.')).toBeVisible();
    expect(screen.queryByRole('button', { name: CHANGE })).toBeNull();
    answer = () => Response.json(setting());
    await user.click(screen.getByRole('button', { name: RETRY }));
    expect(await screen.findByText('Folder: Cowork’s data folder')).toBeVisible();
  });

  it('keeps keyboard focus in the row after Try again, whether the read lands or fails again', async () => {
    let answer: Route = () => Response.json({ detail: 'boom' }, { status: 500 });
    sidecar({ get: () => answer() });
    const user = userEvent.setup({ delay: null });
    render(<FactoryProjectLibraryFolderRow projectName="auth" projectId="alpha" />);
    await screen.findByText('Couldn’t load the Library folder.');
    await user.click(screen.getByRole('button', { name: RETRY }));
    await waitFor(() => expect(screen.getByRole('button', { name: RETRY })).toHaveFocus());

    answer = () => Response.json(SAVED);
    await user.click(screen.getByRole('button', { name: RETRY }));
    expect(await screen.findByText(HINT)).toBeVisible();
    expect(screen.getByRole('button', { name: 'Look for new files' })).toHaveFocus();
  });

  it('moves focus to Change folder… after Try again reads a folder that is not set', async () => {
    let answer: Route = () => Response.json({ detail: 'boom' }, { status: 500 });
    sidecar({ get: () => answer() });
    const user = userEvent.setup({ delay: null });
    render(<FactoryProjectLibraryFolderRow projectName="auth" projectId="alpha" />);
    await screen.findByText('Couldn’t load the Library folder.');
    answer = () => Response.json(setting());
    await user.click(screen.getByRole('button', { name: RETRY }));
    expect(await screen.findByText('Folder: Cowork’s data folder')).toBeVisible();
    expect(screen.getByRole('button', { name: CHANGE })).toHaveFocus();
  });

  it('reads a 404 from a sidecar without the routes as a failed read, with Try again', async () => {
    sidecar({ get: () => Response.json({ detail: 'Not Found' }, { status: 404 }) });
    render(<FactoryProjectLibraryFolderRow projectName="auth" projectId="alpha" />);
    expect(await screen.findByText('Couldn’t load the Library folder.')).toBeVisible();
    expect(screen.queryByText('This project no longer exists.')).toBeNull();
    expect(screen.getByRole('button', { name: RETRY })).toBeEnabled();
  });

  it('offers no Try again once the project is gone', async () => {
    sidecar({ get: () => Response.json({ detail: 'not_found' }, { status: 404 }) });
    render(<FactoryProjectLibraryFolderRow projectName="auth" projectId="alpha" />);
    expect(await screen.findByText('This project no longer exists.')).toBeVisible();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it("says how many files and folders a Save's listing couldn't list, each on its own line in the live region", async () => {
    sidecar({ get: () => Response.json(setting()), patch: () => Response.json(listing(3, { unlisted_files: 1, unread_folders: 2 })) });
    const user = userEvent.setup({ delay: null });
    render(<FactoryProjectLibraryFolderRow projectName="auth" projectId="alpha" />);
    await screen.findByText('Folder: Cowork’s data folder');
    await pickFolder(user);
    await saveFolder(user);
    expect(await screen.findByText(HINT)).toBeVisible();
    const region = screen.getByRole('status');
    const files = within(region).getByText('1 Markdown file wasn’t listed: it isn’t UTF-8 text, it’s over 2 MB, or Cowork can’t read it.');
    const folders = within(region).getByText('2 folders couldn’t be opened, so their files weren’t listed.');
    for (const line of [files, folders]) {
      const warning = line.closest('p');
      expect(warning).toHaveClass('text-xs', 'text-warning-text');
      expect(warning?.querySelector('svg')).toBeInTheDocument();
    }
    expect(screen.queryByText(/^Listed|^No new files/), 'only a Look says how many files it listed').toBeNull();
  });

  it('keeps the last listing’s warnings through a failed Look until a new listing replaces them', async () => {
    let look: Route = () => Response.json(listing(2, { unlisted_files: 4_200, unread_folders: 1 }));
    sidecar({ get: () => Response.json(SAVED), post: () => look() });
    const user = userEvent.setup({ delay: null });
    render(<FactoryProjectLibraryFolderRow projectName="auth" projectId="alpha" />);
    await user.click(await screen.findByRole('button', { name: 'Look for new files' }));
    const region = screen.getByRole('status');
    await waitFor(() => expect(region).toHaveTextContent('Listed 2 new files.'));
    expect(region).toHaveTextContent(
      '4,200 Markdown files weren’t listed: they aren’t UTF-8 text, they’re over 2 MB, or Cowork can’t read them.');
    expect(region).toHaveTextContent('1 folder couldn’t be opened, so its files weren’t listed.');

    look = () => new Response(null, { status: 500 });
    await user.click(screen.getByRole('button', { name: 'Look for new files' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Couldn’t look for new files. Try again.');
    expect(region).not.toHaveTextContent('Listed 2 new files.');
    expect(region).toHaveTextContent('4,200 Markdown files weren’t listed');
    expect(region).toHaveTextContent('1 folder couldn’t be opened');

    look = () => Response.json(listing(0));
    await user.click(screen.getByRole('button', { name: 'Look for new files' }));
    await waitFor(() => expect(region).toHaveTextContent(/^No new files\.$/));
  });

  it("reads a listing from a sidecar older than the skipped counts as skipping nothing", async () => {
    sidecar({ get: () => Response.json(SAVED), post: () => Response.json({ ...SAVED, listed: 1 }) });
    const user = userEvent.setup({ delay: null });
    render(<FactoryProjectLibraryFolderRow projectName="auth" projectId="alpha" />);
    await user.click(await screen.findByRole('button', { name: 'Look for new files' }));
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent(/^Listed 1 new file\.$/));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  /* The dialog's own Save changes never saves a picked folder, since that
     Save can't be undone. It calls pendingRef, and the row asks for its own
     Save or a discard. */
  it("asks for its own Save when the dialog's Save finds a picked folder unsaved, and scrolls the line into view", async () => {
    sidecar({ get: () => Response.json(setting()), patch: () => Response.json(listing(0)) });
    const scrolled: Element[] = [];
    vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(function (this: Element) { scrolled.push(this); });
    const pending: PendingLibraryFolder = { current: null };
    const user = userEvent.setup({ delay: null });
    render(<FactoryProjectLibraryFolderRow projectName="auth" projectId="alpha" pendingRef={pending} />);
    await screen.findByText('Folder: Cowork’s data folder');
    expect(pending.current, 'nothing is pending before a pick').toBeNull();

    await pickFolder(user);
    await waitFor(() => expect(pending.current).toBeTypeOf('function'));
    act(() => pending.current!());
    const line = screen.getByRole('alert');
    expect(line).toHaveTextContent(UNSAVED);
    expect(line).toHaveClass('text-xs', 'text-danger-text');
    expect(line.querySelector('svg')).toBeInTheDocument();
    expect(scrolled).toEqual([line]);
    expect(screen.getByRole('button', { name: SAVE })).toHaveAccessibleDescription(`${FINAL} ${UNSAVED}`);
    act(() => pending.current!());
    expect(scrolled, "the dialog's next Save scrolls the line into view again").toEqual([line, line]);

    await pickFolder(user, '/Users/me/notes');
    await waitFor(() => expect(screen.queryByRole('alert'), 'another pick clears the line').toBeNull());
    expect(pending.current, 'the new pick is pending').toBeTypeOf('function');
    act(() => pending.current!());
    expect(screen.getByRole('alert')).toHaveTextContent(UNSAVED);

    await saveFolder(user);
    expect(await screen.findByText(HINT)).toBeVisible();
    expect(screen.queryByRole('alert'), 'the Save clears the line').toBeNull();
    await waitFor(() => expect(pending.current, 'a saved folder leaves nothing pending').toBeNull());
  });

  it("clears the unsaved line when the row's own Save starts, and leaves only the refusal's line if that Save is refused", async () => {
    const save = held();
    sidecar({ get: () => Response.json(setting()), patch: save.route });
    const pending: PendingLibraryFolder = { current: null };
    const user = userEvent.setup({ delay: null });
    render(<FactoryProjectLibraryFolderRow projectName="auth" projectId="alpha" pendingRef={pending} />);
    await screen.findByText('Folder: Cowork’s data folder');
    await pickFolder(user);
    await waitFor(() => expect(pending.current).toBeTypeOf('function'));
    act(() => pending.current!());
    expect(screen.getByRole('alert')).toHaveTextContent(UNSAVED);

    await saveFolder(user);
    screen.getByRole('button', { name: SAVING });
    expect(screen.queryByText(UNSAVED), 'the Save answers the ask').toBeNull();
    save.answer(refused('library_folder_link'));
    expect(await screen.findByRole('alert')).toHaveTextContent(/^This folder is a link\. Pick the folder it points to\.$/);
    expect(screen.queryByText(UNSAVED)).toBeNull();
  });

  /* The dialog's Save changes stays on while the row's own Save runs. */
  it.each([
    ['saves the folder', () => Response.json(listing(0)), HINT],
    ['finds a folder already set', () => refused('library_folder_already_set'), 'This project already has a Library folder.'],
  ])("never offers to discard a pending Save that %s", async (_case, answer, after) => {
    const save = held();
    sidecar({ get: () => Response.json(setting()), patch: save.route });
    const pending: PendingLibraryFolder = { current: null };
    const user = userEvent.setup({ delay: null });
    render(<FactoryProjectLibraryFolderRow projectName="auth" projectId="alpha" pendingRef={pending} />);
    await screen.findByText('Folder: Cowork’s data folder');
    await pickFolder(user);
    await saveFolder(user);
    screen.getByRole('button', { name: SAVING });
    act(() => pending.current!());
    expect(screen.queryByText(UNSAVED)).toBeNull();

    save.answer(answer());
    expect(await screen.findByText(after)).toBeVisible();
    expect(screen.queryByText(UNSAVED)).toBeNull();
    expect(screen.queryByRole('button', { name: SAVE })).toBeNull();
    await waitFor(() => expect(pending.current, 'nothing is pending once the folder is no longer picked').toBeNull());
  });

  it('keeps the unsaved line beside a refusal, and leaves nothing pending once the row unmounts', async () => {
    sidecar({ get: () => Response.json(setting()), patch: () => refused('library_folder_link') });
    const pending: PendingLibraryFolder = { current: null };
    const user = userEvent.setup({ delay: null });
    const { unmount } = render(<FactoryProjectLibraryFolderRow projectName="auth" projectId="alpha" pendingRef={pending} />);
    await screen.findByText('Folder: Cowork’s data folder');
    await pickFolder(user);
    await saveFolder(user);
    expect(await screen.findByRole('alert')).toHaveTextContent('This folder is a link. Pick the folder it points to.');
    await waitFor(() => expect(pending.current).toBeTypeOf('function'));
    act(() => pending.current!());
    expect(screen.getAllByRole('alert').map((alert) => alert.textContent))
      .toEqual(['This folder is a link. Pick the folder it points to.', UNSAVED]);
    expect(screen.getByRole('button', { name: SAVE }))
      .toHaveAccessibleDescription(`${FINAL} This folder is a link. Pick the folder it points to. ${UNSAVED}`);
    unmount();
    expect(pending.current).toBeNull();
  });

  /* A renderer updated over the air can run on a shell whose preload
     predates the check. The Save then goes, and the sidecar's own check
     decides it. */
  it('sends the Save from a shell whose preload has no Library folder check', async () => {
    const launch = factoryLaunch as { checkLibraryFolder?: unknown };
    launch.checkLibraryFolder = undefined;
    onTestFinished(() => { launch.checkLibraryFolder = checkLibraryFolder; });
    const sent = sidecar({ get: () => Response.json(setting()), patch: () => Response.json(listing(0)) });
    const user = userEvent.setup({ delay: null });
    render(<FactoryProjectLibraryFolderRow projectName="auth" projectId="alpha" />);
    await screen.findByText('Folder: Cowork’s data folder');
    await pickFolder(user, '/Users/me/notes');
    await saveFolder(user);
    expect(await screen.findByText(HINT)).toBeVisible();
    expect(sent.at(-1)).toEqual({ method: 'PATCH', url: FOLDER_URL, body: { folder: '/Users/me/notes', hand_over: [] } });
  });

  it('turns Change folder… off while the dialog is busy', async () => {
    sidecar({ get: () => Response.json(setting()) });
    render(<FactoryProjectLibraryFolderRow projectName="auth" projectId="alpha" disabled />);
    expect(await screen.findByRole('button', { name: CHANGE })).toBeDisabled();
  });

  it('turns Look for new files off while the dialog is busy, and sends nothing on a click', async () => {
    const sent = sidecar({ get: () => Response.json(SAVED) });
    const user = userEvent.setup({ delay: null });
    render(<FactoryProjectLibraryFolderRow projectName="auth" projectId="alpha" disabled />);
    const look = await screen.findByRole('button', { name: 'Look for new files' });
    expect(look).toHaveAttribute('aria-disabled', 'true');
    await user.click(look);
    expect(sent).toHaveLength(1);
  });
});

describe("the files a listing skipped", () => {
  /* Each reason's text beside a skipped file's path. */
  const REASONS: Record<LibrarySkipReason, string> = {
    too_large: 'over 2 MB', not_utf8: 'isn’t UTF-8 text', unreadable: 'Cowork can’t read it', name: 'Cowork can’t use its name',
  };
  const TITLE = 'Markdown files Cowork didn’t list';
  /* The first `count` skipped files, sorted by path, one reason after another. */
  const skippedFiles = (count: number): SkippedFile[] => Array.from({ length: count }, (_, index) => ({
    path: `notes/file-${index + 1}.md`, reason: LIBRARY_SKIP_REASONS[index % LIBRARY_SKIP_REASONS.length],
  }));
  const lineOf = (file: SkippedFile) => `${file.path} · ${REASONS[file.reason]}`;
  const textsOf = (lines: HTMLElement[]) => lines.map((line) => line.textContent);

  /* Draws the saved row, runs one Look whose answer is `answer`, and hands
     back the row's live region once the Look's count shows. */
  async function lookOnce(answer: object) {
    sidecar({ get: () => Response.json(SAVED), post: () => Response.json(answer) });
    const user = userEvent.setup({ delay: null });
    render(<FactoryProjectLibraryFolderRow projectName="auth" projectId="alpha" />);
    await user.click(await screen.findByRole('button', { name: 'Look for new files' }));
    const region = screen.getByRole('status');
    await waitFor(() => expect(region).toHaveTextContent(/^(Listed|No new files)/));
    return { user, region };
  }

  it('draws no warning when the listing skipped no file', async () => {
    const { region } = await lookOnce(listing(2));
    expect(region).toHaveTextContent(/^Listed 2 new files\.$/);
    expect(region.querySelector('svg')).toBeNull();
    expect(within(region).queryByRole('listitem')).toBeNull();
  });

  it('names one skipped file under the count line, with its path as code and its reason, and offers no Show all', async () => {
    const [file] = skippedFiles(1);
    const { region } = await lookOnce(listing(0, { unlisted_files: 1, skipped_files: [file] }));
    const count = within(region).getByText('1 Markdown file wasn’t listed:');
    expect(count.closest('p')).toHaveClass('text-warning-text');
    expect(count.closest('p')?.querySelector('svg')).toBeInTheDocument();
    expect(region).not.toHaveTextContent('it isn’t UTF-8 text, it’s over');
    expect(textsOf(within(region).getAllByRole('listitem'))).toEqual([lineOf(file)]);
    expect(within(region).getByText(file.path).tagName).toBe('CODE');
    expect(within(region).getByText(file.path)).toHaveClass('break-all', 'font-mono');
    expect(screen.queryByRole('button', { name: /^Show all/ })).toBeNull();
  });

  it('names all three of three skipped files and offers no Show all', async () => {
    const files = skippedFiles(3);
    const { region } = await lookOnce(listing(0, { unlisted_files: 3, skipped_files: files }));
    expect(within(region).getByText('3 Markdown files weren’t listed:')).toBeVisible();
    expect(textsOf(within(region).getAllByRole('listitem'))).toEqual(files.map(lineOf));
    expect(screen.queryByRole('button', { name: /^Show all/ })).toBeNull();
  });

  it('names the first three of four skipped files, and Show all opens a dialog that lists all four until Close', async () => {
    const files = skippedFiles(4);
    const { user, region } = await lookOnce(listing(0, { unlisted_files: 4, skipped_files: files }));
    expect(textsOf(within(region).getAllByRole('listitem'))).toEqual(files.slice(0, 3).map(lineOf));
    await user.click(screen.getByRole('button', { name: 'Show all 4' }));
    const dialog = screen.getByRole('dialog', { name: TITLE });
    expect(textsOf(within(dialog).getAllByRole('listitem'))).toEqual(files.map(lineOf));
    for (const reason of LIBRARY_SKIP_REASONS) expect(within(dialog).getAllByText(REASONS[reason], { exact: false })).toHaveLength(1);
    expect(dialog).not.toHaveTextContent(/more files? (isn|aren)’t shown/);
    const close = within(dialog).getAllByRole('button', { name: 'Close' });
    await user.click(close[close.length - 1]);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it.each([
    ['Esc', (user: ReturnType<typeof userEvent.setup>) => user.keyboard('{Escape}')],
    ['the X', (user: ReturnType<typeof userEvent.setup>) => user.click(within(screen.getByRole('dialog')).getAllByRole('button', { name: 'Close' })[0])],
  ])('closes the dialog on %s', async (_label, dismiss) => {
    const { user } = await lookOnce(listing(0, { unlisted_files: 4, skipped_files: skippedFiles(4) }));
    await user.click(screen.getByRole('button', { name: 'Show all 4' }));
    expect(screen.getByRole('dialog', { name: TITLE })).toBeVisible();
    await dismiss(user);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('says in the dialog how many more files the capped list leaves out', async () => {
    const files = skippedFiles(2);
    const { user, region } = await lookOnce(listing(0, { unlisted_files: 4_200, skipped_files: files }));
    expect(within(region).getByText('4,200 Markdown files weren’t listed:')).toBeVisible();
    expect(textsOf(within(region).getAllByRole('listitem'))).toEqual(files.map(lineOf));
    await user.click(screen.getByRole('button', { name: 'Show all 4,200' }));
    const dialog = screen.getByRole('dialog', { name: TITLE });
    expect(textsOf(within(dialog).getAllByRole('listitem'))).toEqual(files.map(lineOf));
    expect(within(dialog).getByText('4,198 more files aren’t shown.')).toBeVisible();
  });

  it("keeps the full sentence for a sidecar older than the list, which names no file", async () => {
    const { region } = await lookOnce({ ...SAVED, listed: 0, unlisted_files: 2, unread_folders: 0 });
    expect(within(region).getByText(
      '2 Markdown files weren’t listed: they aren’t UTF-8 text, they’re over 2 MB, or Cowork can’t read them.')).toBeVisible();
    expect(within(region).queryByRole('listitem')).toBeNull();
    expect(screen.queryByRole('button', { name: /^Show all/ })).toBeNull();
  });

  it("keeps the count line and the folders line as the same elements when a later Look names the files", async () => {
    let answer: object = { ...SAVED, listed: 0, unlisted_files: 4, unread_folders: 1 };
    sidecar({ get: () => Response.json(SAVED), post: () => Response.json(answer) });
    const user = userEvent.setup({ delay: null });
    render(<FactoryProjectLibraryFolderRow projectName="auth" projectId="alpha" />);
    await user.click(await screen.findByRole('button', { name: 'Look for new files' }));
    const folders = (await screen.findByText('1 folder couldn’t be opened, so its files weren’t listed.')).closest('p');
    const count = screen.getByText(/^4 Markdown files weren’t listed: they/).closest('p');

    answer = listing(0, { unlisted_files: 4, unread_folders: 1, skipped_files: skippedFiles(4) });
    await user.click(screen.getByRole('button', { name: 'Look for new files' }));
    expect(await screen.findByRole('button', { name: 'Show all 4' })).toBeVisible();
    expect(screen.getByText('4 Markdown files weren’t listed:').closest('p')).toBe(count);
    expect(screen.getByText('1 folder couldn’t be opened, so its files weren’t listed.').closest('p')).toBe(folders);
  });
});

describe('the Save dialog', () => {
  type User = ReturnType<typeof userEvent.setup>;

  /* Every way to close the dialog without its Save folder, and whether focus
     goes back to Save folder… here. After a click outside, Base UI gives focus
     back only where focus() reads its preventScroll option, which happy-dom's
     doesn't, so this case leaves focus be. The factory-parts browser suite
     checks that a click outside gives focus back to Save folder…. */
  const dismissals: [string, (user: User, dialog: HTMLElement) => Promise<void>, boolean][] = [
    ['Cancel', (user, dialog) => user.click(within(dialog).getByRole('button', { name: 'Cancel' })), true],
    ['Esc', (user) => user.keyboard('{Escape}'), true],
    ['the X', (user, dialog) => user.click(within(dialog).getByRole('button', { name: 'Close' })), true],
    ['a click outside', (user, dialog) => user.click(dialog.parentElement!), false],
  ];

  it("says after a pick that a saved folder is final, and Save folder… names that line", async () => {
    sidecar({ get: () => Response.json(setting()) });
    const user = userEvent.setup({ delay: null });
    render(<FactoryProjectLibraryFolderRow projectName="auth" projectId="alpha" />);
    await screen.findByText('Folder: Cowork’s data folder');
    expect(screen.queryByText(FINAL), 'no line before a pick').toBeNull();

    await pickFolder(user);
    const line = screen.getByText(FINAL);
    expect(line.tagName).toBe('P');
    expect(line).toHaveClass('text-xs', 'text-ink-3');
    const save = screen.getByRole('button', { name: SAVE });
    expect(save).toHaveTextContent(/^Save folder…$/);
    expect(save).toHaveAccessibleDescription(FINAL);
  });

  it('draws no final line for a saved folder', async () => {
    sidecar({ get: () => Response.json(SAVED) });
    render(<FactoryProjectLibraryFolderRow projectName="auth" projectId="alpha" />);
    expect(await screen.findByText(HINT)).toBeVisible();
    expect(screen.queryByText(FINAL)).toBeNull();
  });

  it('opens on Save folder… and names the folder, what Cowork does with it, its path and that the choice is final, with nothing sent', async () => {
    const sent = sidecar({ get: () => Response.json(setting()), patch: () => Response.json(listing(0)) });
    const user = userEvent.setup({ delay: null });
    render(<FactoryProjectLibraryFolderRow projectName="auth" projectId="alpha" />);
    await screen.findByText('Folder: Cowork’s data folder');
    await pickFolder(user);
    await user.click(screen.getByRole('button', { name: SAVE }));

    const dialog = screen.getByRole('dialog', { name: DIALOG });
    expect(dialog).toHaveTextContent(
      'Cowork copies this project’s pages into ~/auth-docs, lists the Markdown files already there as pages, and saves new pages there. This project’s agents can read and change the files in this folder.');
    expect(dialog).toHaveTextContent(
      'Keep the folder at this path, since Cowork finds it there. You can’t change or clear the Library folder after you save it.');
    const path = within(dialog).getByText('~/auth-docs');
    expect(path.tagName).toBe('CODE');
    expect(path).toHaveAttribute('title', PICKED);
    expect(within(dialog).getByRole('button', { name: 'Cancel' })).toBeEnabled();
    await waitFor(() => expect(within(dialog).getByRole('button', { name: CONFIRM })).toHaveFocus());
    expect(sent.map((request) => request.method)).toEqual(['GET']);
    expect(checkLibraryFolder).not.toHaveBeenCalled();
  });

  it.each(dismissals)('closes on %s, sends nothing and keeps the pick', async (_way, dismiss, focusBack) => {
    const sent = sidecar({ get: () => Response.json(setting()), patch: () => Response.json(listing(0)) });
    const user = userEvent.setup({ delay: null });
    render(<FactoryProjectLibraryFolderRow projectName="auth" projectId="alpha" />);
    await screen.findByText('Folder: Cowork’s data folder');
    await pickFolder(user);
    await user.click(screen.getByRole('button', { name: SAVE }));
    await dismiss(user, screen.getByRole('dialog', { name: DIALOG }));

    await waitFor(() => expect(screen.queryByRole('dialog', { name: DIALOG })).toBeNull());
    expect(sent.map((request) => request.method)).toEqual(['GET']);
    expect(checkLibraryFolder).not.toHaveBeenCalled();
    expect(folderLine('~/auth-docs')).toHaveTextContent('Folder: ~/auth-docs');
    expect(screen.getByText(FINAL)).toBeVisible();
    if (focusBack) await waitFor(() => expect(screen.getByRole('button', { name: SAVE })).toHaveFocus());

    await saveFolder(user);
    expect(await screen.findByText(HINT)).toBeVisible();
    expect(sent.filter((request) => request.method === 'PATCH'), 'the dialog opens again and its Save folder saves').toHaveLength(1);
  });

  /* Project settings is a dialog too. */
  it.each(dismissals)('closes on %s inside Project settings and leaves Project settings open', async (_way, dismiss) => {
    const sent = sidecar({ get: () => Response.json(setting()), patch: () => Response.json(listing(0)) });
    const closeSettings = vi.fn();
    const user = userEvent.setup({ delay: null });
    render(<Modal open onClose={closeSettings} ariaLabel="Project settings"><FactoryProjectLibraryFolderRow projectName="auth" projectId="alpha" /></Modal>);
    await screen.findByText('Folder: Cowork’s data folder');
    await pickFolder(user);
    await user.click(screen.getByRole('button', { name: SAVE }));
    await dismiss(user, screen.getByRole('dialog', { name: DIALOG }));

    await waitFor(() => expect(screen.queryByRole('dialog', { name: DIALOG })).toBeNull());
    expect(closeSettings).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog', { name: 'Project settings' })).toBeVisible();
    expect(sent.map((request) => request.method)).toEqual(['GET']);
    expect(folderLine('~/auth-docs')).toHaveTextContent('Folder: ~/auth-docs');
  });

  it('saves on Enter, since its Save folder holds focus', async () => {
    const sent = sidecar({ get: () => Response.json(setting()), patch: () => Response.json(listing(0)) });
    const user = userEvent.setup({ delay: null });
    render(<FactoryProjectLibraryFolderRow projectName="auth" projectId="alpha" />);
    await screen.findByText('Folder: Cowork’s data folder');
    await pickFolder(user);
    await user.click(screen.getByRole('button', { name: SAVE }));
    const confirm = within(screen.getByRole('dialog', { name: DIALOG })).getByRole('button', { name: CONFIRM });
    await waitFor(() => expect(confirm).toHaveFocus());
    await user.keyboard('{Enter}');

    expect(await screen.findByText(HINT)).toBeVisible();
    expect(sent.filter((request) => request.method === 'PATCH')).toEqual([{ method: 'PATCH', url: FOLDER_URL, body: { folder: PICKED, hand_over: [] } }]);
    expect(screen.getByRole('button', { name: 'Look for new files' }), 'the Save hands focus to Look for new files').toHaveFocus();
  });

  /* Two clicks that both land before the closing dialog leaves the page. */
  it('sends one PATCH when Save folder is clicked twice before the dialog closes', async () => {
    const save = held();
    const sent = sidecar({ get: () => Response.json(setting()), patch: save.route });
    const user = userEvent.setup({ delay: null });
    render(<FactoryProjectLibraryFolderRow projectName="auth" projectId="alpha" />);
    await screen.findByText('Folder: Cowork’s data folder');
    await pickFolder(user);
    await user.click(screen.getByRole('button', { name: SAVE }));
    const confirm = within(screen.getByRole('dialog', { name: DIALOG })).getByRole('button', { name: CONFIRM });
    act(() => { confirm.click(); confirm.click(); });
    await waitFor(() => expect(sent.filter((request) => request.method === 'PATCH')).toHaveLength(1));
    save.answer(Response.json(listing(0)));
    expect(await screen.findByText(HINT)).toBeVisible();
    expect(sent.filter((request) => request.method === 'PATCH')).toHaveLength(1);
  });

  /* Save folder holds focus as the dialog opens, so a held Enter's repeats
     would press it. The factory-parts suite holds Enter in a browser. */
  it('prevents the repeats of a held Enter on its Save folder, not a press of its own', async () => {
    sidecar({ get: () => Response.json(setting()) });
    const user = userEvent.setup({ delay: null });
    render(<FactoryProjectLibraryFolderRow projectName="auth" projectId="alpha" />);
    await screen.findByText('Folder: Cowork’s data folder');
    await pickFolder(user);
    await user.click(screen.getByRole('button', { name: SAVE }));
    const save = within(screen.getByRole('dialog', { name: DIALOG })).getByRole('button', { name: 'Save folder' });
    expect(fireEvent.keyDown(save, { key: 'Enter', repeat: true }), 'a repeat is prevented').toBe(false);
    expect(fireEvent.keyDown(save, { key: 'Enter' }), 'a press of its own is not').toBe(true);
  });

  /* user-event sends both clicks to the row's button. In a browser the
     second lands on the dialog's viewport, which the factory-parts suite
     checks. */
  it('keeps one dialog open on a double click of Save folder…', async () => {
    const sent = sidecar({ get: () => Response.json(setting()) });
    const user = userEvent.setup({ delay: null });
    render(<FactoryProjectLibraryFolderRow projectName="auth" projectId="alpha" />);
    await screen.findByText('Folder: Cowork’s data folder');
    await pickFolder(user);
    await user.dblClick(screen.getByRole('button', { name: SAVE }));
    expect(screen.getAllByRole('dialog', { name: DIALOG })).toHaveLength(1);
    expect(sent.map((request) => request.method)).toEqual(['GET']);
  });

  /* The row in a stand-in Project settings that a button opened, as the app
     opens it. Base UI then holds that button as the place focus falls back
     to when a closing dialog's own return target has gone. */
  function OpenedSettings() {
    const [open, setOpen] = useState(false);
    return <>
      <button type="button" onClick={() => setOpen(true)}>Open Project settings</button>
      <Modal open={open} onClose={() => setOpen(false)} ariaLabel="Project settings">
        <FactoryProjectLibraryFolderRow projectName="auth" projectId="alpha" />
      </Modal>
    </>;
  }
  type Mount = (user: ReturnType<typeof userEvent.setup>) => Promise<void>;
  const hosts: readonly [string, Mount][] = [
    ['alone', async () => { render(<FactoryProjectLibraryFolderRow projectName="auth" projectId="alpha" />); }],
    ['inside Project settings that a button opened', async (user) => {
      render(<OpenedSettings />);
      await user.click(screen.getByRole('button', { name: 'Open Project settings' }));
    }],
  ];
  const answers: readonly [string, Route][] = [
    ['saves the folder', () => Response.json(listing(0))],
    ['finds a folder already set', () => refused('library_folder_already_set')],
  ];

  /* A browser keeps a closing dialog, with focus in it, until its fade ends,
     and the Save can answer first. The test setup turns Base UI's animations
     off, so this test turns them on and holds the fade itself. */
  it.each(answers.flatMap(([way, answer]) => hosts.map(([where, mount]) => [way, where, answer, mount] as const)))(
    'keeps focus in the row when the Save %s before the closing dialog gives focus back, %s', async (_way, _where, answer, mount) => {
    const focused = 'Look for new files';
    let endFade!: () => void;
    const fade = new Promise<void>((resolve) => { endFade = resolve; });
    const flags = globalThis as { BASE_UI_ANIMATIONS_DISABLED?: boolean };
    flags.BASE_UI_ANIMATIONS_DISABLED = false;
    onTestFinished(() => { flags.BASE_UI_ANIMATIONS_DISABLED = true; });
    vi.spyOn(Element.prototype, 'getAnimations').mockImplementation(function (this: Element) {
      return this.matches('[data-ending-style]') ? [{ finished: fade } as unknown as Animation] : [];
    });
    let answered = false;
    let get: Route = () => Response.json(setting());
    sidecar({ get: () => get(), patch: () => { answered = true; return answer(); } });
    const user = userEvent.setup({ delay: null });
    await mount(user);
    await screen.findByText('Folder: Cowork’s data folder');
    await pickFolder(user);
    get = () => Response.json(SAVED);
    await saveFolder(user);

    await waitFor(() => expect(answered).toBe(true));
    await waitFor(() => expect(screen.getByRole('button', { name: focused })).toBeVisible());
    expect(document.querySelector('[data-ending-style]'), 'the dialog is still closing').not.toBeNull();
    await act(async () => { endFade(); await fade; });
    await waitFor(() => expect(document.querySelector('[data-ending-style]')).toBeNull());
    expect(screen.getByRole('button', { name: focused })).toHaveFocus();
  });

  it('moves focus to Look for new files when the Save answers at once', async () => {
    sidecar({ get: () => Response.json(setting()), patch: () => Response.json(listing(0)) });
    const user = userEvent.setup({ delay: null });
    render(<FactoryProjectLibraryFolderRow projectName="auth" projectId="alpha" />);
    await screen.findByText('Folder: Cowork’s data folder');
    await pickFolder(user);
    await saveFolder(user);
    expect(await screen.findByText(HINT)).toBeVisible();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Look for new files' })).toHaveFocus());
  });
});

describe("the Save dialog's project page files", () => {
  type User = ReturnType<typeof userEvent.setup>;
  const SHA = (n: number) => String(n).repeat(64);
  const README: ProjectPageFileOffer = {
    path: 'README.md', kind: 'readme', holds_text: true, sha256: SHA(1), may_take: true, project_page_path: null,
  };
  const STATE: ProjectPageFileOffer = {
    path: 'state.md', kind: 'state', holds_text: true, sha256: SHA(2), may_take: true, project_page_path: null,
  };
  const LOG: ProjectPageFileOffer = {
    path: 'log.md', kind: 'log', holds_text: false, sha256: SHA(3), may_take: true, project_page_path: null,
  };
  const CONTEXT: ProjectPageFileOffer = {
    path: 'context.md', kind: 'context', holds_text: true, sha256: SHA(4), may_take: false, project_page_path: 'projects/auth/context.md',
  };
  const TITLE = 'Files that could be this project’s own pages';
  const ONCE = 'You can’t undo making a file the project’s page in m0. Agents read and write that page as the project’s own.';
  const offering = (...offers: ProjectPageFileOffer[]): Route => () => Response.json({ project_page_files: offers });

  async function openDialog(user: User) {
    await screen.findByText('Folder: Cowork’s data folder');
    await pickFolder(user);
    await user.click(screen.getByRole('button', { name: SAVE }));
    return screen.findByRole('dialog', { name: DIALOG });
  }

  /* The radio group a file's choice sits in, named by the file's line. */
  const choice = (dialog: HTMLElement, path: string) => within(dialog).getByRole('radiogroup', { name: new RegExp(`^${path.replace('.', '\\.')} `) });

  it('hands over only a file the Save may take, whatever its choice says', () => {
    expect(handOverOf([README, CONTEXT, LOG], { 'README.md': 'keep', 'context.md': 'make', 'log.md': 'make' }))
      .toEqual([{ path: 'log.md', sha256: SHA(3) }]);
  });

  it('asks the plan for the picked folder, then lists each file: Keep for one that holds text, Make for an empty one, and a kept page named', async () => {
    const sent = sidecar({ get: () => Response.json(setting()), plan: offering(README, CONTEXT, STATE, LOG) });
    const user = userEvent.setup({ delay: null });
    render(<FactoryProjectLibraryFolderRow projectName="auth" projectId="alpha" />);
    const dialog = await openDialog(user);

    expect(plans).toEqual([{ method: 'POST', url: PLAN_URL, body: { folder: PICKED } }]);
    expect(sent.map((request) => request.method), 'the plan writes nothing').toEqual(['GET']);
    expect(within(dialog).getByText(TITLE)).toBeVisible();
    expect(within(choice(dialog, 'README.md')).getByRole('radio', { name: 'Make it the project’s README' })).not.toBeChecked();
    expect(within(choice(dialog, 'README.md')).getByRole('radio', { name: 'Keep it as an ordinary page' })).toBeChecked();
    expect(within(choice(dialog, 'state.md')).getByRole('radio', { name: 'Keep it as an ordinary page' })).toBeChecked();
    expect(within(choice(dialog, 'log.md')).getByRole('radio', { name: 'Make it the project’s Log' })).toBeChecked();
    expect(within(dialog).getAllByText('holds text')).toHaveLength(2);
    expect(within(dialog).getByText('empty')).toBeVisible();
    expect(within(dialog).queryByRole('radiogroup', { name: /^context\.md/ }), 'a kept file offers no choice').toBeNull();
    const kept = within(dialog).getByText('projects/auth/context.md');
    expect(kept.tagName, 'the page that stays reads as a path').toBe('CODE');
    expect(kept.parentElement).toHaveTextContent('Cowork keeps it an ordinary page, since auth’s Context already holds what you or an agent wrote. That page stays at projects/auth/context.md.');
    const files = [...dialog.querySelectorAll('code')].map((code) => code.textContent).filter((text) => text?.endsWith('.md') && !text.includes('/'));
    expect(files, 'the files to choose about come first, the kept one last').toEqual(['README.md', 'state.md', 'log.md', 'context.md']);
    expect(within(dialog).getByText(ONCE)).toBeVisible();
  });

  it('sends the files left on Make as the hand-over, with the digest the plan read', async () => {
    const sent = sidecar({ get: () => Response.json(setting()), plan: offering(README, CONTEXT, STATE, LOG), patch: () => Response.json(listing(4)) });
    const user = userEvent.setup({ delay: null });
    render(<FactoryProjectLibraryFolderRow projectName="auth" projectId="alpha" />);
    const dialog = await openDialog(user);
    await user.click(within(choice(dialog, 'README.md')).getByRole('radio', { name: 'Make it the project’s README' }));
    await user.click(within(choice(dialog, 'log.md')).getByRole('radio', { name: 'Keep it as an ordinary page' }));
    await user.click(within(dialog).getByRole('button', { name: CONFIRM }));

    await waitFor(() => expect(sent.filter((request) => request.method === 'PATCH')).toEqual([
      { method: 'PATCH', url: FOLDER_URL, body: { folder: PICKED, hand_over: [{ path: 'README.md', sha256: SHA(1) }] } },
    ]));
  });

  it('sends an empty file on its default Make, and nothing for files on Keep or kept', async () => {
    const sent = sidecar({ get: () => Response.json(setting()), plan: offering(README, CONTEXT, LOG), patch: () => Response.json(listing(3)) });
    const user = userEvent.setup({ delay: null });
    render(<FactoryProjectLibraryFolderRow projectName="auth" projectId="alpha" />);
    const dialog = await openDialog(user);
    await user.click(within(dialog).getByRole('button', { name: CONFIRM }));

    await waitFor(() => expect(sent.at(-1)).toEqual(
      { method: 'PATCH', url: FOLDER_URL, body: { folder: PICKED, hand_over: [{ path: 'log.md', sha256: SHA(3) }] } }));
  });

  it('draws no list and no warning for a folder with no such file', async () => {
    sidecar({ get: () => Response.json(setting()) });
    const user = userEvent.setup({ delay: null });
    render(<FactoryProjectLibraryFolderRow projectName="auth" projectId="alpha" />);
    const dialog = await openDialog(user);
    expect(within(dialog).queryByText(TITLE)).toBeNull();
    expect(within(dialog).queryByText(ONCE)).toBeNull();
    expect(within(dialog).queryByRole('radiogroup')).toBeNull();
  });

  it('draws no warning when every file stays an ordinary page', async () => {
    sidecar({ get: () => Response.json(setting()), plan: offering(CONTEXT) });
    const user = userEvent.setup({ delay: null });
    render(<FactoryProjectLibraryFolderRow projectName="auth" projectId="alpha" />);
    const dialog = await openDialog(user);
    expect(within(dialog).getByText(TITLE)).toBeVisible();
    expect(within(dialog).queryByText(ONCE)).toBeNull();
  });

  it('keeps Save folder… off while the plan reads, and opens the dialog once it answers', async () => {
    const plan = held();
    sidecar({ get: () => Response.json(setting()), plan: plan.route });
    const user = userEvent.setup({ delay: null });
    render(<FactoryProjectLibraryFolderRow projectName="auth" projectId="alpha" />);
    await screen.findByText('Folder: Cowork’s data folder');
    await pickFolder(user);
    await user.click(screen.getByRole('button', { name: SAVE }));
    expect(screen.getByRole('button', { name: SAVE })).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByRole('button', { name: CHANGE })).toBeDisabled();
    expect(screen.queryByRole('dialog')).toBeNull();

    plan.answer(Response.json({ project_page_files: [LOG] }));
    expect(await screen.findByRole('dialog', { name: DIALOG })).toBeVisible();
  });

  it('opens nothing when the plan answers after focus left the row, and the next Save folder… asks again', async () => {
    const plan = held();
    sidecar({ get: () => Response.json(setting()), plan: plan.route });
    const user = userEvent.setup({ delay: null });
    render(<>
      <FactoryProjectLibraryFolderRow projectName="auth" projectId="alpha" />
      <input aria-label="Elsewhere" />
    </>);
    await screen.findByText('Folder: Cowork’s data folder');
    await pickFolder(user);
    await user.click(screen.getByRole('button', { name: SAVE }));
    await user.click(screen.getByRole('textbox', { name: 'Elsewhere' }));
    plan.answer(Response.json({ project_page_files: [LOG] }));
    await waitFor(() => expect(screen.getByRole('button', { name: SAVE })).not.toHaveAttribute('aria-disabled', 'true'));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByRole('textbox', { name: 'Elsewhere' })).toHaveFocus();

    sidecar({ get: () => Response.json(setting()), plan: offering(LOG) });
    await user.click(screen.getByRole('button', { name: SAVE }));
    expect(await screen.findByRole('dialog', { name: DIALOG })).toBeVisible();
    expect(plans).toHaveLength(1);
  });

  it.each([
    ['a refusal', () => refused('library_folder_link'), 'This folder is a link. Pick the folder it points to.'],
    ['a 500', () => new Response('boom', { status: 500 }), 'Couldn’t save that change. Try again.'],
  ])('shows %s from the plan as the Save’s line, opens no dialog and keeps the pick', async (_name, answer, line) => {
    const sent = sidecar({ get: () => Response.json(setting()), plan: answer });
    const user = userEvent.setup({ delay: null });
    render(<FactoryProjectLibraryFolderRow projectName="auth" projectId="alpha" />);
    await screen.findByText('Folder: Cowork’s data folder');
    await pickFolder(user);
    await user.click(screen.getByRole('button', { name: SAVE }));

    expect(await screen.findByText(line)).toBeVisible();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(sent.map((request) => request.method)).toEqual(['GET']);
    expect(screen.getByRole('button', { name: SAVE })).toBeEnabled();
  });

  it('shows a file that changed while the dialog was open, keeps the pick, and asks the plan again on the next Save folder…', async () => {
    const sent = sidecar({
      get: () => Response.json(setting()), plan: offering(LOG),
      patch: () => refused('library_folder_project_pages_changed', { path: 'log.md' }),
    });
    const user = userEvent.setup({ delay: null });
    render(<FactoryProjectLibraryFolderRow projectName="auth" projectId="alpha" />);
    const dialog = await openDialog(user);
    await user.click(within(dialog).getByRole('button', { name: CONFIRM }));

    expect(await screen.findByText('log.md changed while this dialog was open. Check the files and save again.')).toBeVisible();
    expect(folderLine('~/auth-docs')).toHaveTextContent('Folder: ~/auth-docs');
    await user.click(screen.getByRole('button', { name: SAVE }));
    expect(await screen.findByRole('dialog', { name: DIALOG })).toBeVisible();
    expect(plans).toHaveLength(2);
    expect(sent.filter((request) => request.method === 'PATCH')).toHaveLength(1);
  });

  it('names each file a Save made the project’s page, above the hint, whenever the row reads the setting', async () => {
    sidecar({ get: () => Response.json({ ...SAVED, project_page_files: [{ path: 'README.md', kind: 'readme' }, { path: 'log.md', kind: 'log' }] }) });
    render(<FactoryProjectLibraryFolderRow projectName="auth" projectId="alpha" />);
    const hint = await screen.findByText(HINT);
    const readme = screen.getByText('README.md is this project’s README.');
    const log = screen.getByText('log.md is this project’s Log.');
    expect(readme.compareDocumentPosition(log) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(log.compareDocumentPosition(hint) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(log).toHaveClass('text-xs', 'text-ink-3');
  });

  it('names the file the Save just made the project’s page', async () => {
    const made = { ...SAVED, project_page_files: [{ path: 'log.md', kind: 'log' as const }] };
    sidecar({ get: () => Response.json(setting()), plan: offering(LOG), patch: () => Response.json({ ...made, listed: 1, unlisted_files: 0, unread_folders: 0 }) });
    const user = userEvent.setup({ delay: null });
    render(<FactoryProjectLibraryFolderRow projectName="auth" projectId="alpha" />);
    const dialog = await openDialog(user);
    await user.click(within(dialog).getByRole('button', { name: CONFIRM }));
    expect(await screen.findByText('log.md is this project’s Log.')).toBeVisible();
  });
});

describe("the Factory group's rows", () => {
  it('draws the Library folder row after the memory folder, Worktrees and Extra folders, and Shared context last', async () => {
    sidecar({ get: () => Response.json(setting()) });
    const { container } = render(<KindsRow projectId="alpha" projectName="alpha" onEdit={vi.fn()} />);
    await screen.findByText('Folder: Cowork’s data folder');
    expect((await screen.findByText('/worktrees')).parentElement).toHaveTextContent('Folder: /worktrees (the default)');
    await screen.findByText('No extra folders. Agents get only their worktrees.');
    expect([...container.querySelectorAll('strong')].map((title) => title.textContent))
      .toEqual(['Kinds of work', 'Claude Code memory folder', 'Worktrees', 'Extra folders', 'Library folder', 'Shared context']);
  });

  /* The memory folder and Worktrees rows are groups named by their titles,
     which tell their Change folder… and Try again apart; the Library folder
     row's buttons carry its title in their names. */
  const inRow = (title: string, name: string) =>
    within(screen.getByRole('group', { name: title })).getByRole('button', { name });

  it("names the Library folder row's Change folder… apart from the memory folder and Worktrees rows'", async () => {
    sidecar({ get: () => Response.json(setting()) });
    render(<KindsRow projectId="alpha" projectName="alpha" onEdit={vi.fn()} />);
    await screen.findByText('Folder: Cowork’s data folder');
    await screen.findByText('/worktrees');
    const buttons = screen.getAllByRole('button', { name: /^Change folder…/ });
    expect(buttons).toHaveLength(3);
    expect(buttons[0]).toBe(inRow('Claude Code memory folder', 'Change folder…'));
    expect(buttons[1]).toBe(inRow('Worktrees', 'Change folder…'));
    expect(buttons[2]).toHaveAccessibleName(CHANGE);
  });

  it("names each row's Try again apart when every read fails", async () => {
    vi.mocked(listKindPicks).mockRejectedValueOnce(new Error('offline'));
    vi.mocked(readMemoryFolders).mockRejectedValueOnce(new Error('offline'));
    vi.mocked(readWorktreesFolder).mockRejectedValueOnce(new Error('offline'));
    sidecar({ get: () => Response.json({ detail: 'boom' }, { status: 500 }) });
    render(<KindsRow projectId="alpha" projectName="alpha" onEdit={vi.fn()} />);
    await screen.findByText('Couldn’t load this project’s kinds of work.');
    await screen.findByText('Couldn’t load the memory folder.');
    await screen.findByText('Couldn’t read the worktrees folder.');
    await screen.findByText('Couldn’t load the Library folder.');
    await screen.findByText('Couldn’t load this project’s Shared context setting.');
    const buttons = screen.getAllByRole('button', { name: /^Try again/ });
    expect(buttons).toHaveLength(5);
    expect(buttons[0]).toHaveAccessibleName('Try again');
    expect(buttons[1]).toBe(inRow('Claude Code memory folder', 'Try again'));
    expect(buttons[2]).toBe(inRow('Worktrees', 'Try again'));
    expect(buttons[3]).toHaveAccessibleName(RETRY);
    expect(buttons[4]).toBe(inRow('Shared context', 'Try again'));
  });
});
