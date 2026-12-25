import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { codingApi, platform, readClaudeTrust } = vi.hoisted(() => ({
  codingApi: { project: vi.fn(), computers: vi.fn(async () => ({ items: [] })), updateProject: vi.fn() },
  platform: { id: 'darwin' },
  readClaudeTrust: vi.fn(),
}));

vi.mock('../../code/api', () => ({ codingApi }));
vi.mock('../../factory/factoryVersion', async importOriginal => ({
  ...await importOriginal(), fetchFactoryVersion: vi.fn(),
}));
/* The Connections card reads its own route; its tests live beside it. */
vi.mock('../../factory/projects/ProjectConnections', () => ({ ProjectConnections: () => null }));
vi.mock('../../../platform/host', async importOriginal => {
  const actual = await importOriginal();
  return {
    ...actual,
    host: {
      isElectron: true, isWeb: false, homeDir: '/Users/me', getApiOrigin: () => 'http://sidecar.test',
      getPlatform: () => platform.id, pickCodeFolder: vi.fn(), openPath: vi.fn(),
    },
    factoryLaunch: { readClaudeTrust, checkExtraFolders: async folders => folders.map(() => ({ kind: 'clear' })) },
  };
});

import ProjectRepositories from './ProjectRepositories';
import { FactoryProjectExtraFoldersRow } from '../../factory/projectSettings/FactoryProjectExtraFoldersRow';
import { FACTORY_PROJECT_CLAUDE_TRUST_PATH, FACTORY_PROJECT_EXTRA_FOLDERS_PATH } from '../../../../shared/factory-contract';
import { FACTORY_API_BASELINE_MARKER, fetchFactoryVersion } from '../../factory/factoryVersion';
import { resetFactoryVersionStoreForTests } from '../../factory/useFactoryVersion';
import { resetClaudeTrustDismissalsForTests, saveClaudeTrustAnswers } from '../../factory/projects/claudeTrust';

const TRUST_URL = 'http://sidecar.test' + FACTORY_PROJECT_CLAUDE_TRUST_PATH.replace('{project_id}', 'p1');
const FOLDERS_URL = 'http://sidecar.test' + FACTORY_PROJECT_EXTRA_FOLDERS_PATH.replace('{project_id}', 'p1');
const TITLE = 'Trust these folders for Claude Code?';
const project = { id: 'p1', name: 'alpha' };

const repository = (name, localPath) => ({
  kind: 'repository', id: `${name}-1`, name, source_url: `https://github.com/acme/${name}.git`, local_path: localPath,
  computer_id: null, default_branch: 'main', checkout_strategy: 'worktree', commands: [],
});
const target = (resource) => ({ kind: 'repository', target: resource.id, name: resource.name, folder: resource.local_path, library: false });
const NOTES = '/Users/me/notes';
const notesTarget = { kind: 'extra_folder', target: NOTES, name: 'notes', folder: NOTES, library: false };

let resources;
let answers;
let folders;
let sent;
let failTrustReads;

/* The sidecar's trust and extra-folders routes, keeping the answers each PUT saves. */
function sidecar() {
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    const body = init?.body === undefined ? undefined : JSON.parse(String(init.body));
    sent.push({ method, url, body });
    if (url === FOLDERS_URL && method === 'GET') return Response.json({ project_id: 'p1', folders });
    if (url !== TRUST_URL) throw new Error(`Unexpected ${method} ${url}`);
    if (method === 'GET' && failTrustReads) return new Response('down', { status: 503 });
    if (method === 'PUT') {
      const replaced = new Set(body.answers.map((answer) => `${answer.kind}:${answer.target}`));
      answers = [...answers.filter((answer) => !replaced.has(`${answer.kind}:${answer.target}`)), ...body.answers];
    }
    const targets = [...resources.filter((resource) => resource.local_path).map(target), ...folders.map(() => notesTarget)];
    return Response.json({ project_id: 'p1', targets, answers });
  });
}

const trustReads = () => sent.filter((request) => request.url === TRUST_URL && request.method === 'GET').length;
const trustSaves = () => sent.filter((request) => request.url === TRUST_URL && request.method === 'PUT').map((request) => request.body.answers);
const cardItem = (name) => screen.getByText(name, { selector: 'span.font-medium' }).closest('li');
const changeProjects = () => act(() => { window.dispatchEvent(new Event('anton:projects-changed')); });

function showCard(props = {}) {
  const onOpenProjectSettings = vi.fn();
  render(<ProjectRepositories project={project} connections={[]} onOpenProjectSettings={onOpenProjectSettings} {...props} />);
  return { onOpenProjectSettings };
}

beforeEach(() => {
  resetFactoryVersionStoreForTests();
  resetClaudeTrustDismissalsForTests();
  platform.id = 'darwin';
  vi.mocked(fetchFactoryVersion).mockReset().mockResolvedValue({
    kind: 'version', version: '0123456789ab', markers: [FACTORY_API_BASELINE_MARKER, 'claude-folder-trust'], branch: null, commit: null,
  });
  resources = [repository('api', '/Users/me/code/api'), repository('web', '/Users/me/code/web'), repository('remote', null)];
  answers = [];
  folders = [];
  sent = [];
  failTrustReads = false;
  codingApi.project.mockReset().mockImplementation(async () => ({ id: 'p1', resources }));
  readClaudeTrust.mockReset().mockImplementation(async (paths) => paths.map(() => ({ kind: 'not_trusted' })));
  sidecar();
});
afterEach(() => vi.restoreAllMocks());

describe("the Repositories card's Claude Code trust", { timeout: 20_000 }, () => {
  it('asks once on its own while a repository has no answer, and again only for a repository added after Not now', async () => {
    const user = userEvent.setup();
    showCard();
    const dialog = await screen.findByRole('dialog', { name: TITLE });
    expect(readClaudeTrust).toHaveBeenCalledWith(['/Users/me/code/api', '/Users/me/code/web']);
    await user.click(within(dialog).getByRole('button', { name: 'Not now' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: TITLE })).toBeNull());
    expect(trustSaves()).toEqual([]);

    /* A reread with the same folders keeps it closed. */
    const reads = trustReads();
    changeProjects();
    await waitFor(() => expect(trustReads()).toBe(reads + 1));
    expect(screen.queryByRole('dialog', { name: TITLE })).toBeNull();

    resources = [...resources, repository('auth', '/Users/me/code/auth')];
    changeProjects();
    const again = await screen.findByRole('dialog', { name: TITLE });
    expect(within(again).getByRole('group', { name: 'auth' })).toBeVisible();
  });

  it('shows a declined repository as not trusted, and Trust saves a Trust in place of the line', async () => {
    const user = userEvent.setup();
    answers = [{ kind: 'repository', target: 'api-1', trusted: false }, { kind: 'repository', target: 'web-1', trusted: true }];
    showCard();
    await waitFor(() => expect(within(cardItem('api')).getByText('Not trusted for Claude Code')).toBeVisible());
    expect(screen.queryByRole('dialog', { name: TITLE })).toBeNull();
    expect(within(cardItem('web')).queryByRole('button')).toBeNull();
    /* A repository with no folder on this computer gets no line. */
    expect(within(cardItem('remote')).queryByRole('button')).toBeNull();

    const item = cardItem('api');
    await user.click(within(item).getByRole('button', { name: 'Trust api for Claude Code' }));
    expect(trustSaves()).toEqual([[{ kind: 'repository', target: 'api-1', trusted: true }]]);
    await waitFor(() => expect(within(item).queryByText('Not trusted for Claude Code')).toBeNull());
    /* The row keeps its element; only the line inside it went, and focus went to the name above it. */
    expect(cardItem('api')).toBe(item);
    expect(within(item).getByText('api', { selector: 'span.font-medium' })).toHaveFocus();
  });

  it("asks about repositories this computer's Claude Code already trusts, with Trust picked, and one Save records each", async () => {
    const user = userEvent.setup();
    readClaudeTrust.mockImplementation(async (paths) => paths.map(() => ({ kind: 'trusted' })));
    showCard();
    const dialog = await screen.findByRole('dialog', { name: TITLE });
    for (const name of ['api', 'web']) {
      expect(within(within(dialog).getByRole('group', { name })).getByRole('button', { name: 'Trust' })).toHaveAttribute('aria-pressed', 'true');
    }
    await user.click(within(dialog).getByRole('button', { name: 'Save answers' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: TITLE })).toBeNull());
    expect(trustSaves()).toEqual([[
      { kind: 'repository', target: 'api-1', trusted: true }, { kind: 'repository', target: 'web-1', trusted: true },
    ]]);
  });

  it("keeps the lines and an open question's picks when a read again fails", async () => {
    const user = userEvent.setup();
    resources = [...resources, repository('auth', '/Users/me/code/auth')];
    answers = [{ kind: 'repository', target: 'api-1', trusted: true }, { kind: 'repository', target: 'web-1', trusted: false }];
    showCard();
    const dialog = await screen.findByRole('dialog', { name: TITLE });
    expect(within(cardItem('web')).getByText('Not trusted for Claude Code')).toBeVisible();
    await user.click(within(within(dialog).getByRole('group', { name: 'auth' })).getByRole('button', { name: 'Trust' }));

    failTrustReads = true;
    const reads = trustReads();
    changeProjects();
    await waitFor(() => expect(trustReads()).toBe(reads + 1));
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
    expect(within(cardItem('web')).getByText('Not trusted for Claude Code')).toBeVisible();
    expect(screen.getByRole('dialog', { name: TITLE })).toBe(dialog);
    expect(within(within(dialog).getByRole('group', { name: 'auth' })).getByRole('button', { name: 'Trust' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('opens the question for a repository added while the card is collapsed', async () => {
    const user = userEvent.setup();
    answers = [{ kind: 'repository', target: 'api-1', trusted: true }, { kind: 'repository', target: 'web-1', trusted: true }];
    showCard();
    await screen.findByText('api', { selector: 'span.font-medium' });
    await waitFor(() => expect(trustReads()).toBe(1));
    await user.click(screen.getByRole('button', { name: 'Repositories' }));
    // A closed rail card keeps its body mounted, hidden.
    expect(screen.getByText('api', { selector: 'span.font-medium' })).not.toBeVisible();
    resources = [...resources, repository('auth', '/Users/me/code/auth')];
    changeProjects();
    const dialog = await screen.findByRole('dialog', { name: TITLE });
    expect(within(dialog).getByRole('group', { name: 'auth' })).toBeVisible();
  });

  it('starts focus on the lead when the question opens by itself, so a key meant for a field presses nothing', async () => {
    const user = userEvent.setup();
    render(<textarea aria-label="Composer" />);
    const composer = screen.getByRole('textbox', { name: 'Composer' });
    composer.focus();
    showCard();
    const dialog = await screen.findByRole('dialog', { name: TITLE });
    await waitFor(() => expect(within(dialog).getByText(/work in alpha’s repositories and extra folders/)).toHaveFocus());
    await user.keyboard(' ');
    await user.keyboard('{Enter}');
    expect(screen.getByRole('dialog', { name: TITLE })).toBe(dialog);
    expect(trustSaves()).toEqual([]);
  });

  it("offers Answer on a repository still asked each session, which opens the question again", async () => {
    const user = userEvent.setup();
    showCard();
    await user.click(within(await screen.findByRole('dialog', { name: TITLE })).getByRole('button', { name: 'Not now' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: TITLE })).toBeNull());
    expect(within(cardItem('web')).getByText('Claude Code asks each session')).toBeVisible();
    await user.click(within(cardItem('web')).getByRole('button', { name: 'Answer whether Claude Code may work in web' }));
    const dialog = await screen.findByRole('dialog', { name: TITLE });
    await user.click(within(dialog).getByRole('button', { name: 'Trust all' }));
    await user.click(within(dialog).getByRole('button', { name: 'Save answers' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: TITLE })).toBeNull());
    expect(trustSaves()).toEqual([[
      { kind: 'repository', target: 'api-1', trusted: true }, { kind: 'repository', target: 'web-1', trusted: true },
    ]]);
    await waitFor(() => expect(within(cardItem('web')).queryByText('Claude Code asks each session')).toBeNull());
  });

  it("holds the question while Factory's Project settings, opened from the card, is open", async () => {
    const user = userEvent.setup();
    answers = [{ kind: 'repository', target: 'api-1', trusted: true }, { kind: 'repository', target: 'web-1', trusted: true }];
    const { onOpenProjectSettings } = showCard();
    await user.click(await screen.findByRole('button', { name: 'Project settings' }));
    resources = [...resources, repository('auth', '/Users/me/code/auth')];
    changeProjects();
    await waitFor(() => expect(within(cardItem('auth')).getByText('Claude Code asks each session')).toBeVisible());
    expect(screen.queryByRole('dialog', { name: TITLE })).toBeNull();

    const [closed] = onOpenProjectSettings.mock.calls[0];
    act(() => closed());
    expect(await screen.findByRole('dialog', { name: TITLE })).toBeVisible();
  });

  it("refreshes the Extra folders row when the card's question saves a folder's answer", async () => {
    const user = userEvent.setup();
    folders = [NOTES];
    answers = [{ kind: 'repository', target: 'api-1', trusted: true }, { kind: 'repository', target: 'web-1', trusted: true }];
    showCard();
    render(<FactoryProjectExtraFoldersRow projectId="p1" />);
    const row = screen.getByRole('group', { name: 'Extra folders', hidden: true });
    const dialog = await screen.findByRole('dialog', { name: TITLE });
    expect(within(row).queryByText(/Not trusted for Claude Code/)).toBeNull();
    await user.click(within(within(dialog).getByRole('group', { name: '~/notes' })).getByRole('button', { name: 'Don’t trust' }));
    await user.click(within(dialog).getByRole('button', { name: 'Save answers' }));
    await waitFor(() => expect(within(row).getByText('Not trusted for Claude Code. Claude Code agents start without it.')).toBeVisible());
  });

  it("offers Answer on an extra folder still asked each session after Not now, which opens the question again", async () => {
    const user = userEvent.setup();
    folders = [NOTES];
    answers = [{ kind: 'repository', target: 'api-1', trusted: true }, { kind: 'repository', target: 'web-1', trusted: true }];
    showCard();
    render(<FactoryProjectExtraFoldersRow projectId="p1" projectName="alpha" />);
    const first = await screen.findByRole('dialog', { name: TITLE });
    await user.click(within(first).getByRole('button', { name: 'Not now' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: TITLE })).toBeNull());

    const row = screen.getByRole('group', { name: 'Extra folders' });
    expect(within(row).getByText('Claude Code asks each session')).toBeVisible();
    await user.click(within(row).getByRole('button', { name: 'Answer whether Claude Code may work in ~/notes' }));
    const dialog = await screen.findByRole('dialog', { name: TITLE });
    await user.click(within(within(dialog).getByRole('group', { name: '~/notes' })).getByRole('button', { name: 'Trust' }));
    await user.click(within(dialog).getByRole('button', { name: 'Save answers' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: TITLE })).toBeNull());
    expect(trustSaves()).toEqual([[{ kind: 'extra_folder', target: NOTES, trusted: true }]]);
    await waitFor(() => expect(within(row).queryByText('Claude Code asks each session')).toBeNull());
  });

  it("moves focus to a declined extra folder's name once its line's Trust lands", async () => {
    const user = userEvent.setup();
    folders = [NOTES];
    answers = [{ kind: 'extra_folder', target: NOTES, trusted: false }];
    render(<FactoryProjectExtraFoldersRow projectId="p1" />);
    const row = screen.getByRole('group', { name: 'Extra folders' });
    await user.click(await within(row).findByRole('button', { name: 'Trust ~/notes for Claude Code' }));
    expect(trustSaves()).toEqual([[{ kind: 'extra_folder', target: NOTES, trusted: true }]]);
    await waitFor(() => expect(within(row).queryByText(/Not trusted for Claude Code/)).toBeNull());
    expect(within(row).getByText('notes', { selector: 'strong' })).toHaveFocus();
  });

  it("keeps focus on a folder's Remove while its trust line comes and goes", async () => {
    folders = [NOTES];
    answers = [{ kind: 'extra_folder', target: NOTES, trusted: true }];
    render(<FactoryProjectExtraFoldersRow projectId="p1" />);
    const row = screen.getByRole('group', { name: 'Extra folders' });
    const remove = await within(row).findByRole('button', { name: 'Remove ~/notes' });
    await waitFor(() => expect(trustReads()).toBe(1));
    act(() => remove.focus());

    await act(() => saveClaudeTrustAnswers({ projectId: 'p1', answers: [{ kind: 'extra_folder', target: NOTES, trusted: false }] }));
    await waitFor(() => expect(within(row).getByText('Not trusted for Claude Code. Claude Code agents start without it.')).toBeVisible());
    expect(within(row).getByRole('button', { name: 'Remove ~/notes' })).toBe(remove);
    expect(remove).toHaveFocus();

    await act(() => saveClaudeTrustAnswers({ projectId: 'p1', answers: [{ kind: 'extra_folder', target: NOTES, trusted: true }] }));
    await waitFor(() => expect(within(row).queryByText(/Not trusted for Claude Code/)).toBeNull());
    expect(remove).toHaveFocus();
  });

  it.each([
    ['without Factory running the project', { onOpenProjectSettings: undefined }, 'darwin', true],
    ['on Windows, where Cowork records no trust', {}, 'win32', true],
    ['with a sidecar that serves no trust route', {}, 'darwin', false],
  ])('neither asks nor reads %s', async (_case, props, platformId, servesMarker) => {
    platform.id = platformId;
    if (!servesMarker) {
      vi.mocked(fetchFactoryVersion).mockResolvedValue({
        kind: 'version', version: '0123456789ab', markers: [FACTORY_API_BASELINE_MARKER], branch: null, commit: null,
      });
    }
    showCard(props);
    expect(await screen.findByText('api', { selector: 'span.font-medium' })).toBeVisible();
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
    expect(screen.queryByRole('dialog', { name: TITLE })).toBeNull();
    expect(trustReads()).toBe(0);
    expect(readClaudeTrust).not.toHaveBeenCalled();
  });
});
