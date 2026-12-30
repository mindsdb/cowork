import { act, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import userEvent, { type UserEvent } from '@testing-library/user-event';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import type { ConnectorConnection, FactoryProjectConnections, FactoryProjectConnectionsPatch } from '../../api';
import type { CodeProject, CodeProjectUpdate, RepositoryResource, SkillLibraryPage, SkillLibrarySource } from '../../code/api';

const { codingApi } = vi.hoisted(() => ({
  codingApi: {
    projects: vi.fn(),
    project: vi.fn(),
    legacyProject: vi.fn(),
    updateProject: vi.fn(),
    engines: vi.fn(async () => [{ id: 'codex', label: 'Codex', adapter_version: '1', available: true }]),
    models: vi.fn(async () => ({ items: ['gpt-5.6-sol'] })),
    computers: vi.fn(async () => ({ items: [] })),
    workspaceModes: vi.fn(async () => ({ supported: ['worktree'], default: 'worktree' })),
    projectResources: vi.fn(async () => ({ items: [] })),
    skillLibrary: vi.fn(async (): Promise<SkillLibraryPage> => ({ sources: [], items: [] })),
    refreshSkillSource: vi.fn(),
    skillDocument: vi.fn(),
    githubRepositories: vi.fn(async () => ({ items: [], next_page: null })),
    resolveLocalResource: vi.fn(),
    cloneResource: vi.fn(),
    stopClone: vi.fn(),
    playbook: vi.fn(),
  },
}));

vi.mock('../work/worktreesFolder', async importOriginal => ({
  ...await importOriginal<typeof import('../work/worktreesFolder')>(), readWorktreesFolder: vi.fn(async () => ({ folder: null, default_folder: '/worktrees' })),
}));
vi.mock('../../code/api', () => ({ codingApi }));
vi.mock('../../../platform/host', () => ({
  getAccessToken: () => Promise.resolve(null),
  onMindsHubCredentialChanged: () => () => {},
  host: {
    get isElectron() { return false; }, getApiOrigin: () => 'http://127.0.0.1:26866', getPlatform: () => 'darwin',
    openExternal: vi.fn(), openPath: vi.fn(), pickCodeFolder: vi.fn(),
  },
  /* Claude Code's own trust, which the trust question reads once settings close. */
  factoryLaunch: { readClaudeTrust: async (folders: string[]) => folders.map(() => ({ kind: 'not_trusted' })) },
}));

import { host } from '../../../platform/host';

vi.mock('../workPicks/api', async importOriginal => ({
  ...await importOriginal<typeof import('../workPicks/api')>(), listKindPicks: vi.fn(),
}));
import { listKindPicks, type KindPickRow } from '../workPicks/api';
vi.mock('../standards/standardsApi', async importOriginal => ({
  ...await importOriginal<typeof import('../standards/standardsApi')>(),
  readMemoryFolders: vi.fn(), setMemoryFolder: vi.fn(), clearMemoryFolder: vi.fn(),
}));
import { saveSharedContext, SharedContextError } from './sharedContext';
import { clearMemoryFolder, readMemoryFolders, setMemoryFolder } from '../standards/standardsApi';
/* The group's Extra folders row reads its own list; this suite reads none. */
vi.mock('./extraFolders', async importOriginal => ({
  ...await importOriginal<typeof import('./extraFolders')>(),
  readExtraFolders: async ({ projectId }: { projectId: string }) => ({ project_id: projectId, folders: [] }),
}));
/* The Shared context row reads its own setting; its tests live beside it. */
vi.mock('./sharedContext', async importOriginal => ({
  ...await importOriginal<typeof import('./sharedContext')>(),
  readSharedContext: vi.fn(async ({ projectId }: { projectId: string }) => ({ project_id: projectId, enabled: false })),
  saveSharedContext: vi.fn(async ({ projectId, enabled }: { projectId: string; enabled: boolean }) => (
    { project_id: projectId, enabled })),
}));
/* The Library folder row reads its own setting; its tests live beside it. */
vi.mock('./libraryFolder', async importOriginal => ({
  ...await importOriginal<typeof import('./libraryFolder')>(),
  readLibraryFolder: vi.fn(async () => ({
    project_id: 'alpha-id', folder: null, saved_at: null, listed_at: null, over_limit_at: null, over_limit: null,
    file_limit: LIBRARY_FOLDER_FILE_LIMIT, entry_limit: LIBRARY_FOLDER_WALK_ENTRY_LIMIT, project_page_files: [], run: null,
  })),
}));
import { LIBRARY_FOLDER_FILE_LIMIT, LIBRARY_FOLDER_WALK_ENTRY_LIMIT } from '../../../../shared/factory-contract';
import { STALE_SETTINGS_CODE } from '../../code/projectSettingsConflict';
import { ProjectSettingsModal } from '../../code/ProjectSettingsModal';
import { resetSkillLibraryCache } from '../../code/useSkillLibrary';
import {
  FactoryProjectSettingsProvider,
  useOpenFactoryProjectSettings,
  useOpenFactorySkill,
  useOpenFactorySkillsLibrary,
  type FactoryProjectSettingsSources,
} from './FactoryProjectSettings';

function repository(name: string, defaultBranch: string | null): RepositoryResource {
  return {
    kind: 'repository',
    id: `${name}-1a2b3c4d`,
    name,
    source_url: `https://github.com/acme/${name}.git`,
    local_path: null,
    computer_id: null,
    default_branch: defaultBranch,
    checkout_strategy: 'clone',
    commands: [],
  };
}

function project(defaultBranch: string | null): CodeProject {
  return {
    schema_version: 2,
    id: 'alpha-id',
    name: 'alpha',
    resources: [repository('api', defaultBranch)],
    folders: [],
    connections: [],
    environment: { variables: {}, port_names: ['PORT'] },
    default_engine_id: 'codex',
    default_model: 'gpt-5.6-sol',
    permission_mode: 'supervised',
    created_at: '2026-11-01T09:00:00Z',
    updated_at: '2026-11-01T09:00:00Z',
  };
}

const sources: FactoryProjectSettingsSources = {
  connections: [],
  defaultEngineId: 'codex',
  defaultModel: 'gpt-5.6-sol',
  models: [],
  modelMeta: {},
  skillScopeKey: 'signed-out',
  onOpenConnectors: vi.fn(),
  onOpenSkills: vi.fn(),
  onOpenProjectKinds: vi.fn(),
};

/* A Factory view as later work builds it: one button and no dialog of its own. */
function StubFactoryView({ repositoryId }: { repositoryId?: string }) {
  const openProjectSettings = useOpenFactoryProjectSettings();
  return <button type="button" onClick={() => openProjectSettings('alpha-id', repositoryId ? { repositoryId } : undefined)}>Project settings</button>;
}

const CONNECTIONS_URL = 'http://127.0.0.1:26866/api/v1/factory/projects/alpha-id/connections';

/* The sidecar's Project connections route, the Projects view's read and write.
   `read` answers each GET; `write` answers each PATCH and records its body.
   `route` records only this route's calls. Any other request, such as Team
   sources' skill layer read, goes to the fetch this replaced, which the
   tests' network guard refuses. */
function connectionsRoute({ read, write }: {
  read: () => Response;
  write?: (patch: FactoryProjectConnectionsPatch) => Response;
}) {
  const writes: FactoryProjectConnectionsPatch[] = [];
  const route = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method !== 'PATCH') return read();
    const patch = JSON.parse(String(init.body)) as FactoryProjectConnectionsPatch;
    writes.push(patch);
    if (!write) throw new Error('no write expected');
    return write(patch);
  });
  const otherRoutes = globalThis.fetch;
  globalThis.fetch = (async (url: RequestInfo | URL, init?: RequestInit) => (String(url) === CONNECTIONS_URL
    ? route(url, init)
    : otherRoutes(url, init))) as typeof fetch;
  return { route, writes };
}

let stored: CodeProject;

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  resetSkillLibraryCache();
  vi.mocked(listKindPicks).mockResolvedValue([]);
  vi.mocked(readMemoryFolders).mockResolvedValue({ default: null, project: null, effective: null });
  stored = project('main');
  codingApi.projects.mockImplementation(async () => ({ items: [stored], unified_projects: true }));
  codingApi.project.mockImplementation(async () => stored);
  codingApi.updateProject.mockImplementation(async (_id: string, values: Partial<CodeProject>) => {
    stored = { ...stored, ...values };
    return stored;
  });
  /* No repository a GitHub account serves, so these dialogs draw no picker. */
  connectionsRoute({ read: () => Response.json({ connections: [], repository_connections: {}, linear_team: null }) });
});

async function openFromFactoryView(user: UserEvent, repositoryId?: string, view: Partial<FactoryProjectSettingsSources> = {}) {
  render(<FactoryProjectSettingsProvider {...sources} {...view}><StubFactoryView repositoryId={repositoryId} /></FactoryProjectSettingsProvider>);
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(codingApi.projects).not.toHaveBeenCalled();
  await user.click(screen.getByRole('button', { name: 'Project settings' }));
  return screen.findByRole('dialog');
}

async function setBranch(user: UserEvent, dialog: HTMLElement, rowName: string, branch: string) {
  await user.click(within(dialog).getByRole('button', { name: new RegExp(`^${rowName}\\b`) }));
  const field = within(dialog).getByRole('textbox', { name: 'Base branch' });
  await user.clear(field);
  await user.type(field, branch);
}

// Each test fills a full Project settings dialog; on a loaded machine that
// outruns Vitest's 5-second default.
describe('FactoryProjectSettingsProvider', { timeout: 20_000 }, () => {
  it("opens one Project settings dialog for the chosen project from a Factory view's button", async () => {
    const user = userEvent.setup({ delay: null });
    const dialog = await openFromFactoryView(user);

    expect(within(dialog).getByRole('textbox', { name: 'Project name' })).toHaveValue('alpha');
    const defaults = within(dialog).getByRole('group', { name: 'Task defaults' });
    expect(within(defaults).getByText('Permissions')).toBeInTheDocument();
    const factory = within(dialog).getByRole('group', { name: 'Factory' });
    expect(within(factory).getByText('Worktrees')).toBeVisible();
    expect(within(factory).getByText('Always on')).toBeVisible();
    expect((await within(factory).findByText('/worktrees')).parentElement).toHaveTextContent('Folder: /worktrees (the default)');
    expect(within(factory).getByText('Each agent that edits code works in its own worktree and branch. Cowork removes them when the work item closes.')).toBeVisible();
    // Worktrees are always on, so the group's one switch is Shared context's.
    expect(within(factory).getAllByRole('switch')).toEqual([within(factory).getByRole('switch', { name: 'Shared context' })]);
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
  });

  it('keeps Save off while a repository row has no default branch, names the row, and saves once it has one', async () => {
    stored = project(null);
    const user = userEvent.setup({ delay: null });
    const dialog = await openFromFactoryView(user);

    expect(within(dialog).getByRole('button', { name: 'Save changes' })).toBeDisabled();
    expect(within(dialog).getByText('Set a base branch for api before you save.')).toBeInTheDocument();

    await setBranch(user, dialog, 'api', 'staging');
    expect(within(dialog).queryByText(/Set a base branch/)).toBeNull();
    await user.click(within(dialog).getByRole('button', { name: 'Save changes' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(codingApi.updateProject).toHaveBeenCalledTimes(1);
    expect(codingApi.updateProject.mock.calls[0][0]).toBe('alpha-id');
    expect(codingApi.updateProject.mock.calls[0][1].resources).toEqual([
      expect.objectContaining({ name: 'api', default_branch: 'staging' }),
    ]);
  });

  it('clones a repository added by URL into the picked folder and saves its row with the path', async () => {
    const user = userEvent.setup({ delay: null });
    vi.mocked(host.pickCodeFolder).mockResolvedValue({ ok: true, path: '/Users/me/Projects' });
    codingApi.cloneResource.mockImplementation(async (body: { id: string; source_url: string; parent_path: string }) => ({
      kind: 'repository', id: body.id, name: 'Hello-World', source_url: body.source_url, local_path: `${body.parent_path}/Hello-World`,
      computer_id: null, default_branch: 'master', checkout_strategy: 'worktree', commands: [],
    }));
    const dialog = await openFromFactoryView(user);

    await user.click(within(dialog).getByRole('button', { name: 'Add repository' }));
    await user.click(within(dialog).getByRole('button', { name: 'Paste repository URL' }));
    await user.type(within(dialog).getByRole('textbox', { name: 'Git repository URL' }), 'https://github.com/octocat/Hello-World.git{Enter}');

    await waitFor(() => expect(codingApi.cloneResource).toHaveBeenCalledOnce());
    expect(codingApi.cloneResource).toHaveBeenCalledWith({
      id: expect.stringMatching(/^hello-world-/), source_url: 'https://github.com/octocat/Hello-World.git', parent_path: '/Users/me/Projects',
    });
    await user.click(await within(dialog).findByRole('button', { name: /^Hello-World\b/ }));
    expect(within(dialog).getByText('/Users/me/Projects/Hello-World')).toBeVisible();
    expect(within(dialog).getByRole('textbox', { name: 'Base branch' })).toHaveAttribute('placeholder', 'Branch, such as main');
    await user.click(within(dialog).getByRole('button', { name: 'Save changes' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(codingApi.updateProject.mock.calls[0][1].resources).toEqual([
      expect.objectContaining({ name: 'api' }),
      expect.objectContaining({ name: 'Hello-World', local_path: '/Users/me/Projects/Hello-World', default_branch: 'master' }),
    ]);
  });

  it("counts the kinds that differ and opens this project's Kinds of work settings", async () => {
    const user = userEvent.setup({ delay: null });
    const personal: KindPickRow = {
      id: 'mine', owner_user_id: 'user-a', project_id: null, work_kind: 'docs', harness: 'claude_code',
      launch_mode: 'own_login', model: null, effort: 'medium', mode: 'manual', ultracode: false,
    };
    vi.mocked(listKindPicks).mockResolvedValue([
      personal, { ...personal, id: 'alpha', project_id: 'alpha-id', effort: 'low' },
    ]);
    const view = (suspended: boolean) => <FactoryProjectSettingsProvider {...sources} suspended={suspended}>
      <StubFactoryView />
    </FactoryProjectSettingsProvider>;
    const { rerender } = render(view(false));
    await user.click(screen.getByRole('button', { name: 'Project settings' }));
    const dialog = await screen.findByRole('dialog');
    expect(await within(dialog).findByText('1 kind differs from your own.')).toBeVisible();
    const name = within(dialog).getByRole('textbox', { name: 'Project name' });
    await user.clear(name);
    await user.type(name, 'unsaved');
    await user.click(within(dialog).getByRole('button', { name: 'Edit for this project' }));
    expect(sources.onOpenProjectKinds).toHaveBeenCalledExactlyOnceWith('alpha-id');
    rerender(view(true));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    vi.mocked(listKindPicks).mockResolvedValue([personal]);
    rerender(view(false));
    const returned = await screen.findByRole('dialog');
    expect(await within(returned).findByText('0 kinds differ from your own.')).toBeVisible();
    expect(within(returned).getByRole('textbox', { name: 'Project name' })).toHaveValue('unsaved');
    expect(codingApi.updateProject).not.toHaveBeenCalled();
  });

  /* Settings closes for a sign-in tab, whose terminal takes a typed code. */
  it('keeps Project settings away while a sign-in tab needs the Terminal, and any opener brings its edits back', async () => {
    const user = userEvent.setup({ delay: null });
    const endSignInWait = vi.fn();
    const beta = { opened: vi.fn(), closed: vi.fn() };
    function BetaButton() {
      const open = useOpenFactoryProjectSettings();
      return <button type="button" onClick={() => { beta.opened(); open('beta-id', { onClose: beta.closed }); }}>Beta settings</button>;
    }
    const view = (suspended: boolean, wait: (() => void) | null = null) => (
      <FactoryProjectSettingsProvider {...sources} suspended={suspended} endSignInWait={wait}><StubFactoryView /><BetaButton /></FactoryProjectSettingsProvider>
    );
    const { rerender } = render(view(false));
    await user.click(screen.getByRole('button', { name: 'Project settings' }));
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveAttribute('data-closes-for-sign-in-tab');
    const name = within(dialog).getByRole('textbox', { name: 'Project name' });
    await user.clear(name);
    await user.type(name, 'unsaved');
    rerender(view(true));
    rerender(view(true, endSignInWait));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    for (const opener of ['Project settings', 'Beta settings']) {
      await user.click(screen.getByRole('button', { name: opener }));
      expect(endSignInWait).toHaveBeenCalledOnce();
      endSignInWait.mockClear();
      rerender(view(false));
      expect(within(await screen.findByRole('dialog')).getByRole('textbox', { name: 'Project name' })).toHaveValue('unsaved');
      rerender(view(true, endSignInWait));
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    }
    expect(beta.opened).toHaveBeenCalledOnce();
    expect(beta.closed).toHaveBeenCalledOnce();
  });

  /* The person changes workspace while the first settings wait, or once their wait has ended out of sight. */
  it.each([
    ['cowork', 'factory', 'while its sign-in tab waits', true],
    ['factory', 'cowork', 'while its sign-in tab waits', true],
    ['cowork', 'factory', 'after its wait ended', false],
    ['factory', 'cowork', 'after its wait ended', false],
  ] as const)('keeps the unsaved edits of %s settings when %s opens another project %s', async (first, second, _when, waits) => {
    const user = userEvent.setup({ delay: null });
    const beta: CodeProject = { ...stored, id: 'beta-id', name: 'beta' };
    codingApi.projects.mockImplementation(async () => ({ items: [stored, beta], unified_projects: true }));
    const closed = { alpha: vi.fn(), beta: vi.fn() };
    function Openers() {
      const open = useOpenFactoryProjectSettings();
      const openSkill = useOpenFactorySkill();
      const openLibrary = useOpenFactorySkillsLibrary();
      return <>
        <button type="button" onClick={() => open('alpha-id', { workspace: first, onClose: closed.alpha })}>Alpha settings</button>
        <button type="button" onClick={() => open('beta-id', { workspace: second, onClose: closed.beta })}>Beta settings</button>
        <button type="button" onClick={() => open('beta-id', { workspace: first })}>Beta settings there</button>
        <button type="button" onClick={() => openSkill('kickoff-ticket', { projectId: 'beta-id', workspace: first })}>Beta skill there</button>
        <button type="button" onClick={openLibrary}>Skills library</button>
      </>;
    }
    const view = (workspace: string, wait: (() => void) | null = null) => (
      <FactoryProjectSettingsProvider {...sources} workspace={workspace} suspended={wait !== null} endSignInWait={wait}><Openers /></FactoryProjectSettingsProvider>
    );
    const press = (name: string) => user.click(screen.getByRole('button', { name }));
    const { rerender } = render(view(first));
    await press('Alpha settings');
    const field = within(await screen.findByRole('dialog')).getByRole('textbox', { name: 'Project name' });
    await user.clear(field);
    await user.type(field, 'unsaved');
    rerender(view(first, vi.fn()));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    rerender(view(second, waits ? vi.fn() : null));
    await press('Beta settings');
    rerender(view(second));
    const other = await screen.findByRole('dialog');
    expect(within(other).getByRole('textbox', { name: 'Project name' })).toHaveValue('beta');
    await user.click(within(other).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(closed.beta).toHaveBeenCalledOnce());
    /* Openers here that lead to the first workspace keep its settings too. */
    await press('Beta settings there');
    await press('Beta skill there');
    await press('Skills library');
    expect(closed.alpha).not.toHaveBeenCalled();

    rerender(view(first));
    const back = await screen.findByRole('dialog');
    expect(within(back).getByRole('textbox', { name: 'Project name' })).toHaveValue('unsaved');
    await user.click(within(back).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(closed.alpha).toHaveBeenCalledOnce());
    expect(closed.beta).toHaveBeenCalledOnce();
  });

  it('closes the previous account’s project and ignores its pending count after an account switch', async () => {
    const user = userEvent.setup({ delay: null });
    let finish!: (rows: KindPickRow[]) => void;
    vi.mocked(listKindPicks).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const view = (scope: string) => <FactoryProjectSettingsProvider {...sources} skillScopeKey={scope}>
      <StubFactoryView />
    </FactoryProjectSettingsProvider>;
    const { rerender } = render(view('account-a'));
    await user.click(screen.getByRole('button', { name: 'Project settings' }));
    expect(await screen.findByText('Loading kinds of work…')).toBeVisible();
    const previousSignal = vi.mocked(listKindPicks).mock.calls[0][1];

    rerender(view('account-b'));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(previousSignal?.aborted).toBe(true);
    await user.click(screen.getByRole('button', { name: 'Project settings' }));
    expect(await screen.findByText('0 kinds differ from your own.')).toBeVisible();
    await act(async () => finish([{
      id: 'old', owner_user_id: 'account-a', project_id: 'alpha-id', work_kind: 'docs', harness: 'claude_code',
      launch_mode: 'own_login', model: null, effort: 'low', mode: 'auto', ultracode: false,
    }]));
    expect(screen.getByText('0 kinds differ from your own.')).toBeVisible();
  });

  it('keeps an unread count distinct from zero and retries it', async () => {
    const user = userEvent.setup({ delay: null });
    vi.mocked(listKindPicks).mockRejectedValueOnce(new Error('offline'));
    const dialog = await openFromFactoryView(user);
    expect(await within(dialog).findByText('Couldn’t load this project’s kinds of work.')).toBeVisible();
    await user.click(within(dialog).getByRole('button', { name: 'Try again' }));
    expect(await within(dialog).findByText('0 kinds differ from your own.')).toBeVisible();
  });

  it("shows the project's Claude Code memory folder, sets its own, and goes back to the default", async () => {
    const user = userEvent.setup({ delay: null });
    vi.mocked(readMemoryFolders).mockResolvedValue({ default: '/memory/default', project: null, effective: '/memory/default' });
    vi.mocked(host.pickCodeFolder).mockResolvedValue({ ok: true, path: '/memory/alpha' });
    vi.mocked(setMemoryFolder).mockResolvedValue({ default: '/memory/default', project: '/memory/alpha', effective: '/memory/alpha' });
    vi.mocked(clearMemoryFolder).mockResolvedValue({ default: '/memory/default', project: null, effective: '/memory/default' });
    const dialog = await openFromFactoryView(user);

    expect(within(dialog).getByText('Claude Code memory folder')).toBeVisible();
    expect(within(dialog).getByText('Claude Code agents in this project load and save auto memory here.')).toBeVisible();
    const line = await within(dialog).findByText((_text, node) => node?.textContent === 'Folder: /memory/default (the default)' && node.tagName === 'P');
    expect(within(line).getByText('/memory/default')).toHaveClass('font-mono');
    expect(readMemoryFolders).toHaveBeenCalledWith('alpha-id', expect.any(AbortSignal));
    expect(within(dialog).queryByRole('button', { name: 'Use the default' })).toBeNull();

    const row = within(dialog).getByRole('group', { name: 'Claude Code memory folder' });
    await user.click(within(row).getByRole('button', { name: 'Change folder…' }));
    expect(host.pickCodeFolder).toHaveBeenCalledWith({ title: 'Choose this project’s memory folder' });
    expect(setMemoryFolder).toHaveBeenCalledWith({ path: '/memory/alpha', project_id: 'alpha-id' });
    expect(await within(dialog).findByText((_text, node) => node?.textContent === 'Folder: /memory/alpha' && node.tagName === 'P')).toBeVisible();

    await user.click(within(dialog).getByRole('button', { name: 'Use the default' }));
    expect(clearMemoryFolder).toHaveBeenCalledWith('alpha-id');
    expect(await within(dialog).findByText((_text, node) => node?.textContent === 'Folder: /memory/default (the default)' && node.tagName === 'P')).toBeVisible();
  });

  it("says each repository keeps its own folder when neither the project nor the user names one", async () => {
    const user = userEvent.setup({ delay: null });
    const dialog = await openFromFactoryView(user);
    expect(await within(dialog).findByText('Folder: each repository’s own (the default)')).toBeVisible();
  });

  it("closes the dialog and opens App's Connectors page from the Connections button", async () => {
    const user = userEvent.setup({ delay: null });
    const dialog = await openFromFactoryView(user);

    await user.click(within(dialog).getByRole('button', { name: 'Open Connectors' }));
    expect(sources.onOpenConnectors).toHaveBeenCalledOnce();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(sources.onOpenSkills).not.toHaveBeenCalled();
  });

  it("shows a project page's settings only in Cowork, keeps their edits across a switch, and tells the page once they close", async () => {
    const user = userEvent.setup({ delay: null });
    const onClose = vi.fn();
    /* Cowork's project page: its Project settings opens Factory's in Cowork. */
    function StubProjectPage() {
      const openProjectSettings = useOpenFactoryProjectSettings();
      return <button type="button" onClick={() => openProjectSettings('alpha-id', { workspace: 'cowork', onClose })}>Project settings</button>;
    }
    const view = (workspace: string) => <FactoryProjectSettingsProvider {...sources} workspace={workspace}>
      <StubProjectPage />
    </FactoryProjectSettingsProvider>;
    const { rerender } = render(view('cowork'));
    await user.click(screen.getByRole('button', { name: 'Project settings' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('group', { name: 'Skills' })).toBeVisible();
    const name = within(dialog).getByRole('textbox', { name: 'Project name' });
    await user.clear(name);
    await user.type(name, 'unsaved');

    rerender(view('factory'));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    rerender(view('cowork'));
    const returned = await screen.findByRole('dialog');
    expect(within(returned).getByRole('textbox', { name: 'Project name' })).toHaveValue('unsaved');
    expect(onClose).not.toHaveBeenCalled();

    await user.click(within(returned).getByRole('button', { name: 'Open Connectors' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("keeps an unsaved Shared context switch across a switch away and saves it with the dialog's Save, after the project", async () => {
    const user = userEvent.setup({ delay: null });
    const order: string[] = [];
    codingApi.updateProject.mockImplementationOnce(async (_id: string, values: Partial<CodeProject>) => {
      order.push('project');
      stored = { ...stored, ...values } as CodeProject;
      return stored;
    });
    vi.mocked(saveSharedContext).mockImplementationOnce(async ({ projectId, enabled }) => {
      order.push('shared context');
      return { project_id: projectId, enabled };
    });
    function StubProjectPage() {
      const openProjectSettings = useOpenFactoryProjectSettings();
      return <button type="button" onClick={() => openProjectSettings('alpha-id', { workspace: 'cowork' })}>Project settings</button>;
    }
    const view = (workspace: string) => <FactoryProjectSettingsProvider {...sources} workspace={workspace}>
      <StubProjectPage />
    </FactoryProjectSettingsProvider>;
    const { rerender } = render(view('cowork'));
    await user.click(screen.getByRole('button', { name: 'Project settings' }));
    const dialog = await screen.findByRole('dialog');
    const shared = await within(dialog).findByRole('switch', { name: 'Shared context' });
    await waitFor(() => expect(shared).not.toHaveAttribute('aria-disabled', 'true'));
    await user.click(shared);

    rerender(view('factory'));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    rerender(view('cowork'));
    const returned = await screen.findByRole('dialog');
    const back = await within(returned).findByRole('switch', { name: 'Shared context' });
    await waitFor(() => expect(back).not.toHaveAttribute('aria-disabled', 'true'));
    expect(back).toBeChecked();
    expect(saveSharedContext).not.toHaveBeenCalled();

    await user.click(within(returned).getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(saveSharedContext).toHaveBeenCalledExactlyOnceWith({ projectId: 'alpha-id', enabled: true });
    expect(order).toEqual(['project', 'shared context']);
  });

  it('stays open with the project saved when Shared context fails to save', async () => {
    const user = userEvent.setup({ delay: null });
    vi.mocked(saveSharedContext).mockRejectedValueOnce(new SharedContextError('failed'));
    const dialog = await openFromFactoryView(user);
    const shared = await within(dialog).findByRole('switch', { name: 'Shared context' });
    await waitFor(() => expect(shared).not.toHaveAttribute('aria-disabled', 'true'));
    await user.click(shared);
    await user.click(within(dialog).getByRole('button', { name: 'Save changes' }));
    const row = within(dialog).getByRole('group', { name: 'Shared context' });
    expect(await within(row).findByRole('alert')).toHaveTextContent('Couldn’t save Shared context. Try again.');
    expect(codingApi.updateProject).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('dialog')).toBe(dialog);
    expect(shared).toBeChecked();
  });

  it('tells a project page once when another opening, or an account change, replaces its settings', async () => {
    const closes = [vi.fn(), vi.fn(), vi.fn()];
    /* The page's buttons sit behind the dialog, so a test clicks them past it. */
    function Openers() {
      const openSettings = useOpenFactoryProjectSettings();
      const openSkill = useOpenFactorySkill();
      return <>
        {closes.map((onClose, index) => (
          <button key={index} type="button" onClick={() => openSettings('alpha-id', { workspace: 'cowork', onClose })}>Settings {index}</button>
        ))}
        <button type="button" onClick={() => openSkill('kickoff-ticket', { projectId: 'beta-id', workspace: 'cowork' })}>Beta skill</button>
      </>;
    }
    const click = (name: string) => fireEvent.click(screen.getByRole('button', { name, hidden: true }));
    const view = (skillScopeKey: string) => <FactoryProjectSettingsProvider {...sources} skillScopeKey={skillScopeKey} workspace="cowork">
      <Openers />
    </FactoryProjectSettingsProvider>;
    const { rerender } = render(view('signed-out'));

    /* A skill of another project closes the settings. */
    click('Settings 0');
    await screen.findByRole('dialog');
    click('Beta skill');
    await waitFor(() => expect(closes[0]).toHaveBeenCalledOnce());

    /* Another opening of the settings replaces them. */
    click('Settings 1');
    click('Settings 2');
    await waitFor(() => expect(closes[1]).toHaveBeenCalledOnce());
    expect(closes[2]).not.toHaveBeenCalled();

    /* An account change closes them. */
    rerender(view('signed-in:someone'));
    await waitFor(() => expect(closes[2]).toHaveBeenCalledOnce());
    expect(closes.map((close) => close.mock.calls.length)).toEqual([1, 1, 1]);
  });

  it("shows a Factory view's settings only in Factory", async () => {
    const user = userEvent.setup({ delay: null });
    const view = (workspace: string) => <FactoryProjectSettingsProvider {...sources} workspace={workspace}>
      <StubFactoryView />
    </FactoryProjectSettingsProvider>;
    const { rerender } = render(view('cowork'));
    await user.click(screen.getByRole('button', { name: 'Project settings' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    rerender(view('factory'));
    expect(await screen.findByRole('dialog')).toBeVisible();
  });

  it('closes Settings and brings Factory forward first when a view inside Settings opens the settings', async () => {
    const onShowFactory = vi.fn();
    function SettingsLink() {
      const openProjectSettings = useOpenFactoryProjectSettings();
      return <>
        <button type="button" onClick={() => openProjectSettings('alpha-id', { section: 'skills' })}>Plain</button>
        <button type="button" onClick={() => openProjectSettings('alpha-id', { section: 'skills', showFactory: true })}>From Settings</button>
      </>;
    }
    const user = userEvent.setup({ delay: null });
    /* Settings covers the window, so the provider is suspended until onShowFactory closes it. */
    const view = (suspended: boolean, workspace: string) => <FactoryProjectSettingsProvider {...sources} suspended={suspended}
      workspace={workspace} onShowFactory={onShowFactory}><SettingsLink /></FactoryProjectSettingsProvider>;
    const { rerender } = render(view(true, 'cowork'));

    await user.click(screen.getByRole('button', { name: 'Plain' }));
    expect(onShowFactory).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: 'From Settings' }));
    expect(onShowFactory).toHaveBeenCalledOnce();
    // App's onShowFactory closes Settings and shows Factory, where the settings then show.
    rerender(view(false, 'factory'));
    expect(await screen.findByRole('dialog')).toBeVisible();
  });

  it("shows Team sources in its Skills group in place of Code mode's skill picker", async () => {
    const user = userEvent.setup({ delay: null });
    const dialog = await openFromFactoryView(user);

    const skills = within(dialog).getByRole('group', { name: 'Skills' });
    expect(within(skills).getByText('Team sources')).toBeVisible();
    expect(await within(skills).findByText('No team sources yet.')).toBeVisible();
    expect(within(skills).getByRole('button', { name: /Add a source/ })).toBeEnabled();
    expect(within(skills).queryByText('Choose skills')).toBeNull();
    expect(within(skills).queryByRole('button', { name: 'Open Skills' })).toBeNull();
  });

  it('scrolls its Skills group into view when a link opens it at Skills, and only then', async () => {
    const scrollIntoView = vi.fn();
    const original = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = scrollIntoView;
    onTestFinished(() => { Element.prototype.scrollIntoView = original; });
    function SkillsLink() {
      const openProjectSettings = useOpenFactoryProjectSettings();
      return <>
        <button type="button" onClick={() => openProjectSettings('alpha-id', { section: 'skills' })}>Apply in Project settings</button>
        <button type="button" onClick={() => openProjectSettings('alpha-id')}>Project settings</button>
      </>;
    }
    const user = userEvent.setup({ delay: null });
    render(<FactoryProjectSettingsProvider {...sources}><SkillsLink /></FactoryProjectSettingsProvider>);

    await user.click(screen.getByRole('button', { name: 'Project settings' }));
    const plain = await screen.findByRole('dialog');
    await within(plain).findByRole('group', { name: 'Skills' });
    expect(scrollIntoView.mock.contexts.some((node) => (node as Element).matches?.('fieldset'))).toBe(false);
    await user.click(within(plain).getAllByRole('button', { name: 'Cancel' }).at(-1)!);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    await user.click(screen.getByRole('button', { name: 'Apply in Project settings' }));
    const dialog = await screen.findByRole('dialog');
    const skills = await within(dialog).findByRole('group', { name: 'Skills' });
    await waitFor(() => expect(scrollIntoView.mock.contexts).toContain(skills));
    expect(scrollIntoView).toHaveBeenCalledWith({ block: 'start' });
  });

  it("opens a Team sources skill in Factory's reader, whose back link brings the project's settings back", async () => {
    const source: SkillLibrarySource = {
      id: 'src_1', name: 'factory-skills', repository: '/Users/me/factory-skills', branch: 'main',
      current_revision: 'a1b2c3d4e5f6', available_revision: 'a1b2c3d4e5f6', update_available: false, last_checked_at: '2026-12-12T09:00:00Z',
      item_count: 1, enabled_project_count: 0, diff: '', error: null,
    };
    codingApi.skillLibrary.mockResolvedValue({ sources: [source], items: [{
      id: 'src_1:kickoff-ticket/SKILL.md', kind: 'skill', name: 'kickoff-ticket', description: '', origin: 'team', source_id: 'src_1',
      source_name: 'factory-skills', path: 'kickoff-ticket/SKILL.md', enabled: true, enabled_project_ids: [],
    }] });
    codingApi.refreshSkillSource.mockResolvedValue(source);
    const user = userEvent.setup({ delay: null });
    const dialog = await openFromFactoryView(user);
    const name = within(dialog).getByRole('textbox', { name: 'Project name' });
    await user.clear(name);
    await user.type(name, 'alpha renamed');

    await user.click(await within(dialog).findByRole('button', { name: 'kickoff-ticket' }));
    const reader = await screen.findByRole('dialog', { name: 'kickoff-ticket' });
    await user.click(within(reader).getByRole('button', { name: 'Project settings' }));
    expect(await screen.findByRole('textbox', { name: 'Project name' })).toHaveValue('alpha renamed');
    expect(screen.queryByRole('dialog', { name: 'kickoff-ticket' })).toBeNull();
  });

  it("opens a Team sources skill in Cowork from a project page's settings, and its back link returns there at the same scroll", async () => {
    const source: SkillLibrarySource = {
      id: 'src_1', name: 'factory-skills', repository: '/Users/me/factory-skills', branch: 'main',
      current_revision: 'a1b2c3d4e5f6', available_revision: 'a1b2c3d4e5f6', update_available: false, last_checked_at: '2026-12-12T09:00:00Z',
      item_count: 1, enabled_project_count: 0, diff: '', error: null,
    };
    codingApi.skillLibrary.mockResolvedValue({ sources: [source], items: [{
      id: 'src_1:kickoff-ticket/SKILL.md', kind: 'skill', name: 'kickoff-ticket', description: '', origin: 'team', source_id: 'src_1',
      source_name: 'factory-skills', path: 'kickoff-ticket/SKILL.md', enabled: true, enabled_project_ids: [],
    }] });
    codingApi.refreshSkillSource.mockResolvedValue(source);
    /* jsdom keeps no scroll position, so each element keeps its own here. */
    const scrolled = new WeakMap<Element, number>();
    const scrollTop = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTop');
    Object.defineProperty(Element.prototype, 'scrollTop', {
      configurable: true, get() { return scrolled.get(this) ?? 0; }, set(value: number) { scrolled.set(this, value); },
    });
    onTestFinished(() => { if (scrollTop) Object.defineProperty(Element.prototype, 'scrollTop', scrollTop); });
    const user = userEvent.setup({ delay: null });
    const onShowFactory = vi.fn();
    function StubProjectPage() {
      const openProjectSettings = useOpenFactoryProjectSettings();
      return <button type="button" onClick={() => openProjectSettings('alpha-id', { workspace: 'cowork' })}>Project settings</button>;
    }
    render(<FactoryProjectSettingsProvider {...sources} workspace="cowork" onShowFactory={onShowFactory}><StubProjectPage /></FactoryProjectSettingsProvider>);
    await user.click(screen.getByRole('button', { name: 'Project settings' }));
    const dialog = await screen.findByRole('dialog');
    /* The body scrolled down to Team sources before the skill opens. */
    const body = within(dialog).getByRole('group', { name: 'Skills' }).closest('[style*="overflow"]') as HTMLElement;
    body.scrollTop = 480;
    fireEvent.scroll(body);

    await user.click(await within(dialog).findByRole('button', { name: 'kickoff-ticket' }));
    const reader = await screen.findByRole('dialog', { name: 'kickoff-ticket' });
    expect(onShowFactory).not.toHaveBeenCalled();
    await user.click(within(reader).getByRole('button', { name: 'Project settings' }));
    const back = await screen.findByRole('dialog');
    const backBody = within(back).getByRole('group', { name: 'Skills' }).closest('[style*="overflow"]') as HTMLElement;
    await waitFor(() => expect(backBody.scrollTop).toBe(480));
    expect(onShowFactory).not.toHaveBeenCalled();
    /* The source was checked for an update once, when the settings opened;
       the return from the reader checks nothing again. */
    await within(back).findByRole('button', { name: 'kickoff-ticket' });
    expect(codingApi.refreshSkillSource).toHaveBeenCalledOnce();

    /* A new opening of the settings checks it again. */
    await user.click(within(back).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await user.click(screen.getByRole('button', { name: 'Project settings' }));
    await within(await screen.findByRole('dialog')).findByRole('button', { name: 'kickoff-ticket' });
    await waitFor(() => expect(codingApi.refreshSkillSource).toHaveBeenCalledTimes(2));
  });

  it.each([false, true])('adds the chosen checkouts, restores focus on first import, and saves the draft (empty: %s)', async (empty) => {
    const revision = 'a'.repeat(64);
    const next = 'b'.repeat(64);
    const branch = repository('client', 'release');
    const { resetFactoryVersionStoreForTests } = await import('../useFactoryVersion');
    resetFactoryVersionStoreForTests();
    onTestFinished(resetFactoryVersionStoreForTests);
    vi.spyOn(host, 'isElectron', 'get').mockReturnValue(true);
    vi.mocked(host.pickCodeFolder).mockResolvedValueOnce({ ok: true, path: '/code', folderGrant: 'grant' });
    stored = { ...stored, resources: empty ? [] : stored.resources, settings_revision: revision, max_project_resources: 64 };
    const otherRoutes = globalThis.fetch;
    const writes: unknown[] = [];
    globalThis.fetch = async (input, init) => {
      const path = new URL(String(input), 'http://localhost').pathname;
      if (path.endsWith('/factory/version')) return Response.json({
        factory_api_markers: ['project-repository-folder-import'], factory_api_version: '0123456789ab',
        branch: 'factory-m0', commit: 'a'.repeat(40),
      });
      if (path.endsWith('/repository-import/preview')) return Response.json({
        rows: [{ name: branch.name, remote: branch.source_url, default_branch: branch.default_branch, status: 'available', revision: 'd'.repeat(64) }],
        preview_revision: 'c'.repeat(64),
      });
      if (path.endsWith('/repository-import/add')) {
        writes.push(JSON.parse(String(init?.body)));
        stored = { ...stored, resources: [...stored.resources, branch], settings_revision: next };
        return Response.json(stored);
      }
      return otherRoutes(input, init);
    };
    const user = userEvent.setup({ delay: null });
    const dialog = await openFromFactoryView(user, undefined, { skillScopeKey: 'person:org' });
    if (!empty) await setBranch(user, dialog, 'api', 'staging');
    await user.click(await within(dialog).findByRole('button', { name: 'Add from a folder…' }));
    const picker = await screen.findByRole('dialog', { name: 'Add from a folder…' });
    await user.click(await within(picker).findByRole('checkbox', { name: /^client\b/ }));
    await user.click(within(picker).getByRole('button', { name: 'Add' }));
    await within(dialog).findByRole('button', { name: /^client\b/ });
    expect(writes).toEqual([{ folder: '/code', names: ['client'], row_revisions: { client: 'd'.repeat(64) }, preview_revision: 'c'.repeat(64), expected_settings_revision: revision }]);
    if (empty) await waitFor(() => expect(within(dialog).getByRole('button', { name: 'Add from a folder…' })).toHaveFocus());
    else expect(stored.resources[0]).toMatchObject({ default_branch: 'main' });
    expect(codingApi.updateProject).not.toHaveBeenCalled();
    await user.click(within(dialog).getByRole('button', { name: 'Save changes' }));
    expect(codingApi.updateProject).toHaveBeenCalledWith(stored.id, expect.objectContaining({
      expected_settings_revision: next, resources: empty ? [branch] : [repository('api', 'staging'), branch],
    }));
  });

  it('reads the project again on Refresh after a stale save, and then saves on the new revision', async () => {
    stored = { ...project('main'), settings_revision: 'r1' };
    codingApi.updateProject.mockImplementation(async (_id: string, { expected_settings_revision: expected, ...values }: CodeProjectUpdate) => {
      if (expected !== stored.settings_revision) throw Object.assign(new Error('Project settings changed. Reload the project and apply your changes again.'), { status: 409, code: STALE_SETTINGS_CODE });
      stored = { ...stored, ...values, settings_revision: 'r3' };
      return stored;
    });
    const user = userEvent.setup({ delay: null });
    const dialog = await openFromFactoryView(user);

    /* Another editor saves while the dialog is open. */
    stored = { ...stored, settings_revision: 'r2' };
    await user.click(within(dialog).getByRole('button', { name: 'Save changes' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Project settings changed');
    expect(within(dialog).getByRole('button', { name: 'Save changes' })).toBeDisabled();

    await user.click(within(dialog).getByRole('button', { name: 'Refresh' }));
    expect(codingApi.project).toHaveBeenCalledWith('alpha-id');
    await waitFor(() => expect(within(dialog).getByRole('button', { name: 'Save changes' })).toBeEnabled());
    await user.click(within(dialog).getByRole('button', { name: 'Save changes' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(codingApi.updateProject.mock.calls.map(([, values]) => values.expected_settings_revision)).toEqual(['r1', 'r2']);
  });

  it('says so when the project is gone, rather than opening an empty form', async () => {
    codingApi.projects.mockResolvedValue({ items: [], unified_projects: true });
    const user = userEvent.setup({ delay: null });
    const dialog = await openFromFactoryView(user);

    expect(within(dialog).getByRole('alert')).toHaveTextContent('This project no longer exists.');
    expect(within(dialog).queryByRole('button', { name: 'Save changes' })).toBeNull();
  });

  it('fails loudly when a view asks outside the provider', () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(() => renderHook(() => useOpenFactoryProjectSettings())).toThrow(/FactoryProjectSettingsProvider/);
    consoleError.mockRestore();
  });
});

/* Two GitHub accounts in Connect Apps and Data, both used by the project. */
const githubAccounts = [
  { engine: 'github', name: 'work-gh', display_name: 'Work', status: 'connected' },
  { engine: 'github', name: 'personal-gh', display_name: 'Personal', status: 'connected' },
];

/* api has no account picked, web uses Work, and the notes folder is no repository. */
function twoAccountProject(): CodeProject {
  return {
    ...project('main'),
    resources: [
      { ...repository('api', 'main'), repository: 'acme/api' },
      { ...repository('web', 'main'), repository: 'acme/web', connector_name: 'work-gh' },
      { kind: 'local_folder', id: 'notes-1a2b3c4d', name: 'notes', path: '/notes', computer_id: 'local', commands: [] },
    ],
    connections: [
      { provider: 'github', name: 'work-gh', label: 'Work' },
      { provider: 'github', name: 'personal-gh', label: 'Personal' },
    ],
  };
}

const savedAccounts: FactoryProjectConnections = {
  connections: [{ provider: 'github', name: 'work-gh' }, { provider: 'github', name: 'personal-gh' }],
  repository_connections: { 'api-1a2b3c4d': null, 'web-1a2b3c4d': 'work-gh' },
  linear_team: null,
};

function savedWith(patch: FactoryProjectConnectionsPatch) {
  return Response.json({ ...savedAccounts, repository_connections: { ...savedAccounts.repository_connections, ...patch.repository_connections } });
}

async function pick(user: UserEvent, dialog: HTMLElement, repository: string, account: string) {
  await user.click(await within(dialog).findByRole('combobox', { name: repository }));
  await user.click(await screen.findByRole('option', { name: account }));
}

/* Lets the dialog take the read's answer before a test checks what it drew. */
async function settle() {
  await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
}

describe("Project settings' GitHub account picker", { timeout: 20_000 }, () => {
  it('refreshes the connection inventory on open and drops the warning after token replacement', async () => {
    stored = twoAccountProject();
    const accounts = [
      ...githubAccounts,
      { engine: 'linear', name: 'personal-gh', display_name: 'Team Linear', status: 'connected' },
    ];
    let current = accounts.map(row => ({ ...row, github_pr_permission_refused: row.name === 'personal-gh' }));
    const list = vi.fn(() => Promise.resolve(Response.json(current)));
    const otherRoutes = globalThis.fetch;
    globalThis.fetch = (url, init) => String(url).endsWith('/connectors/connections/') ? list() : otherRoutes(url, init);
    onTestFinished(() => { globalThis.fetch = otherRoutes; });
    const user = userEvent.setup({ delay: null });
    const dialog = await openFromFactoryView(user, undefined, { connections: accounts });
    const warning = 'Personal couldn’t open a pull request. Check that its GitHub token has Pull requests: write, then update it in Connect Apps and Data.';
    expect(await within(dialog).findByText(warning)).toBeVisible();
    expect(within(dialog).getByRole('checkbox', { name: 'Personal GitHub' })).toHaveAccessibleDescription(warning);
    expect(within(dialog).getAllByText(/couldn’t open a pull request/)).toHaveLength(1);
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    current = current.map(row => ({ ...row, github_pr_permission_refused: false }));
    await user.click(screen.getByRole('button', { name: 'Project settings' }));
    await waitFor(() => expect(list).toHaveBeenCalledTimes(2));
    const reopened = await screen.findByRole('dialog');
    await settle();
    expect(within(reopened).getByRole('checkbox', { name: 'Personal GitHub' })).toBeChecked();
    expect(within(reopened).queryByText(warning)).toBeNull();
  });

  it('preserves a newly checked account when the warning read omits it', async () => {
    const accounts = [...githubAccounts, { engine: 'linear', name: 'team', display_name: 'Team', status: 'connected' }];
    let finishRead!: (response: Response) => void;
    const read = new Promise<Response>(resolve => { finishRead = resolve; });
    const otherRoutes = globalThis.fetch;
    globalThis.fetch = (url, init) => String(url).endsWith('/connectors/connections/') ? read : otherRoutes(url, init);
    onTestFinished(() => { globalThis.fetch = otherRoutes; });
    const user = userEvent.setup({ delay: null });
    const dialog = await openFromFactoryView(user, undefined, { connections: accounts });
    await user.click(within(dialog).getByRole('checkbox', { name: 'Team Linear' }));
    await act(async () => { finishRead(Response.json([{ ...githubAccounts[0], github_pr_permission_refused: true }])); });
    expect(await within(dialog).findByText(/^Work couldn’t open a pull request/)).toBeVisible();
    expect(within(dialog).getByRole('checkbox', { name: 'Team Linear' })).toBeChecked();
    await user.click(within(dialog).getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(codingApi.updateProject).toHaveBeenCalled());
    expect(codingApi.updateProject.mock.calls[0][1].connections).toEqual([{ provider: 'linear', name: 'team', label: 'Team' }]);
  });

  it('keeps a late refused inventory from replacing the summary for the new token', async () => {
    stored = twoAccountProject();
    const latest = githubAccounts.map(row => ({ ...row, github_pr_permission_refused: row.name === 'work-gh' }));
    let finishOld!: (response: Response) => void;
    const list = vi.fn<() => Promise<Response>>()
      .mockImplementationOnce(() => new Promise(resolve => { finishOld = resolve; }))
      .mockResolvedValue(Response.json(latest));
    const otherRoutes = globalThis.fetch;
    globalThis.fetch = (url, init) => String(url).endsWith('/connectors/connections/') ? list() : otherRoutes(url, init);
    onTestFinished(() => { globalThis.fetch = otherRoutes; });
    const user = userEvent.setup({ delay: null });
    const view = (suspended: boolean) => (
      <FactoryProjectSettingsProvider {...sources} connections={githubAccounts} suspended={suspended}>
        <StubFactoryView />
      </FactoryProjectSettingsProvider>
    );
    const { rerender } = render(view(false));
    await user.click(screen.getByRole('button', { name: 'Project settings' }));
    await waitFor(() => expect(list).toHaveBeenCalledTimes(1));
    rerender(view(true));
    rerender(view(false));
    const dialog = await screen.findByRole('dialog');
    expect(await within(dialog).findByText(/^Work couldn’t open a pull request/)).toBeVisible();
    const flagged: ConnectorConnection[] = githubAccounts.map(row => ({ ...row, github_pr_permission_refused: true }));
    await act(async () => { finishOld(Response.json(flagged)); });
    expect(within(dialog).getByText(/^Work couldn’t open a pull request/)).toBeVisible();
    expect(within(dialog).queryByText(/^Personal couldn’t open a pull request/)).toBeNull();
  });

  it("draws the Projects view's picker on its own line under each repository's row, with no account checkboxes", async () => {
    stored = twoAccountProject();
    connectionsRoute({ read: () => Response.json(savedAccounts) });
    const user = userEvent.setup({ delay: null });
    const dialog = await openFromFactoryView(user, undefined, { connections: githubAccounts });

    const api = await within(dialog).findByRole('combobox', { name: 'acme/api' });
    const web = within(dialog).getByRole('combobox', { name: 'acme/web' });
    expect(api).toHaveTextContent('Pick a GitHub connection');
    expect(api.className).toContain('border-warning');
    expect(web).toHaveTextContent('Work');
    expect(web.className).not.toContain('border-warning');
    for (const [picker, row] of [[api, 'api'], [web, 'web']] as const) {
      const rowButton = within(dialog).getByRole('button', { name: new RegExp(`^${row}\\b`) });
      expect(rowButton).toHaveAttribute('aria-expanded', 'false');
      expect(rowButton).not.toContainElement(picker);
      expect(rowButton.closest('.code-project-resource')).toContainElement(picker);
      const line = picker.closest<HTMLElement>('.code-project-resource__line')!;
      expect(within(line).getByText('GitHub').tagName).toBe('LABEL');
      expect(within(line).queryByRole('checkbox')).toBeNull();
    }
    expect(within(dialog).getAllByRole('combobox', { name: /^acme\// })).toHaveLength(2);
    expect(within(dialog).getAllByRole('checkbox', { name: /^Personal/ })).toHaveLength(1);
  });

  it("saves a pick through the Projects view's write after the project saves, then closes", async () => {
    stored = twoAccountProject();
    const { route, writes } = connectionsRoute({ read: () => Response.json(savedAccounts), write: savedWith });
    const user = userEvent.setup({ delay: null });
    const dialog = await openFromFactoryView(user, undefined, { connections: githubAccounts });

    expect(within(dialog).getByRole('checkbox', { name: /^Personal/ })).not.toHaveAttribute('aria-disabled', 'true');
    await pick(user, dialog, 'acme/api', 'Personal');
    const api = within(dialog).getByRole('combobox', { name: 'acme/api' });
    expect(api).toHaveTextContent('Personal');
    expect(api.className).not.toContain('border-warning');
    /* The Connections card keeps a picked account checked. */
    expect(within(dialog).getByRole('checkbox', { name: /^Personal/ })).toHaveAttribute('aria-disabled', 'true');
    expect(writes).toEqual([]);

    await user.click(within(dialog).getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(writes).toEqual([{ repository_connections: { 'api-1a2b3c4d': 'personal-gh' } }]);
    const write = route.mock.calls.findIndex(([, init]) => init?.method === 'PATCH');
    expect(codingApi.updateProject).toHaveBeenCalledOnce();
    expect(codingApi.updateProject.mock.invocationCallOrder[0]).toBeLessThan(route.mock.invocationCallOrder[write]);
    const [apiRow] = codingApi.updateProject.mock.calls[0][1].resources;
    expect(apiRow.connector_name ?? null).toBeNull();
  });

  it('keeps the dialog open with the pick when the write refuses it, and saves it on the revision the first Save stored', async () => {
    stored = { ...twoAccountProject(), settings_revision: 'r1' };
    let revision = 1;
    codingApi.updateProject.mockImplementation(async (_id: string, { expected_settings_revision: expected, ...values }: CodeProjectUpdate) => {
      if (expected !== stored.settings_revision) throw Object.assign(new Error('Project settings changed. Reload the project and apply your changes again.'), { status: 409, code: STALE_SETTINGS_CODE });
      revision += 1;
      stored = { ...stored, ...values, settings_revision: `r${revision}` };
      return stored;
    });
    let refuse = true;
    const { writes } = connectionsRoute({
      read: () => Response.json(savedAccounts),
      write: (patch) => refuse
        ? Response.json({ detail: 'Select a GitHub connection attached to this Project' }, { status: 422 })
        : savedWith(patch),
    });
    const user = userEvent.setup({ delay: null });
    const dialog = await openFromFactoryView(user, undefined, { connections: githubAccounts });
    await pick(user, dialog, 'acme/api', 'Personal');

    await user.click(within(dialog).getByRole('button', { name: 'Save changes' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Select a GitHub connection attached to this Project');
    expect(within(dialog).getByRole('combobox', { name: 'acme/api' })).toHaveTextContent('Personal');

    refuse = false;
    await user.click(within(dialog).getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(codingApi.updateProject.mock.calls.map(([, values]) => values.expected_settings_revision)).toEqual(['r1', 'r2']);
    expect(writes).toEqual([
      { repository_connections: { 'api-1a2b3c4d': 'personal-gh' } },
      { repository_connections: { 'api-1a2b3c4d': 'personal-gh' } },
    ]);
  });

  it("lists the user's usable accounts when the project has none, and a pick checks its account so Save attaches it", async () => {
    stored = { ...twoAccountProject(), connections: [] };
    const none = { ...savedAccounts, connections: [], repository_connections: { 'api-1a2b3c4d': null, 'web-1a2b3c4d': null } };
    const { route, writes } = connectionsRoute({
      read: () => Response.json(none),
      write: (patch) => Response.json({ ...none, repository_connections: { ...none.repository_connections, ...patch.repository_connections } }),
    });
    /* The server leaves `status` null on a healthy account. */
    const accounts = [
      { engine: 'github', name: 'work-gh', display_name: 'Work', status: null },
      { engine: 'github', name: 'personal-gh', display_name: 'Personal', status: null },
      { engine: 'github', name: 'old-gh', display_name: 'Old', status: 'needs_reconnect' },
    ];
    const user = userEvent.setup({ delay: null });
    const dialog = await openFromFactoryView(user, 'api-1a2b3c4d', { connections: accounts });

    const api = await within(dialog).findByRole('combobox', { name: 'acme/api' });
    expect(api).toBeEnabled();
    expect(api).toHaveTextContent('Pick a GitHub connection');
    expect(api.className).toContain('border-warning');
    await waitFor(() => expect(api).toHaveFocus());
    expect(within(dialog).getByRole('checkbox', { name: /^Personal/ })).not.toBeChecked();
    await user.click(api);
    expect((await screen.findAllByRole('option')).map((option) => option.textContent)).toEqual(['Pick a GitHub connection', 'Work', 'Personal']);
    await user.click(screen.getByRole('option', { name: 'Personal' }));
    expect(api).toHaveTextContent('Personal');
    expect(within(dialog).getByRole('checkbox', { name: /^Personal/ })).toBeChecked();
    expect(within(dialog).getByRole('checkbox', { name: /^Work/ })).not.toBeChecked();

    await user.click(within(dialog).getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    const [, values] = codingApi.updateProject.mock.calls[0];
    expect(values.connections).toEqual([expect.objectContaining({ provider: 'github', name: 'personal-gh' })]);
    expect(writes).toEqual([{ repository_connections: { 'api-1a2b3c4d': 'personal-gh' } }]);
    const write = route.mock.calls.findIndex(([, init]) => init?.method === 'PATCH');
    expect(codingApi.updateProject.mock.invocationCallOrder[0]).toBeLessThan(route.mock.invocationCallOrder[write]);
  });

  it('keeps listing the usable accounts after a pick checks one, and a pick that moves on unchecks the account it checked', async () => {
    const base = twoAccountProject();
    stored = { ...base, connections: [], resources: base.resources.map((resource) => resource.kind === 'repository' ? { ...resource, connector_name: null } : resource) };
    const none = { ...savedAccounts, connections: [], repository_connections: { 'api-1a2b3c4d': null, 'web-1a2b3c4d': null } };
    const { writes } = connectionsRoute({
      read: () => Response.json(none),
      write: (patch) => Response.json({ ...none, repository_connections: { ...none.repository_connections, ...patch.repository_connections } }),
    });
    const accounts = [
      { engine: 'github', name: 'work-gh', display_name: 'Work', status: null },
      { engine: 'github', name: 'personal-gh', display_name: 'Personal', status: null },
    ];
    const user = userEvent.setup({ delay: null });
    const dialog = await openFromFactoryView(user, 'api-1a2b3c4d', { connections: accounts });
    const checkbox = (account: string) => within(dialog).getByRole('checkbox', { name: new RegExp(`^${account}`) });
    /* Opens a repository's picker and answers what it lists; the list stays open for the next click. */
    const listed = async (repository: string) => {
      await user.click(await within(dialog).findByRole('combobox', { name: repository }));
      return (await screen.findAllByRole('option')).map((option) => option.textContent);
    };

    await pick(user, dialog, 'acme/api', 'Personal');
    expect(checkbox('Personal')).toBeChecked();
    /* The other repository launches with the one checked account, and may take another. */
    const web = within(dialog).getByRole('combobox', { name: 'acme/web' });
    expect(web).toHaveTextContent('Use Personal');
    expect(web.className).not.toContain('border-warning');
    expect(await listed('acme/web')).toEqual(['Use Personal', 'Work', 'Personal']);
    await user.click(screen.getByRole('option', { name: 'Use Personal' }));

    expect(await listed('acme/api')).toEqual(['Use Personal', 'Work', 'Personal']);
    await user.click(screen.getByRole('option', { name: 'Work' }));
    expect(checkbox('Work')).toBeChecked();
    expect(checkbox('Personal')).not.toBeChecked();

    await pick(user, dialog, 'acme/api', 'Use Work');
    expect(checkbox('Work')).not.toBeChecked();
    const api = within(dialog).getByRole('combobox', { name: 'acme/api' });
    expect(api).toHaveTextContent('Pick a GitHub connection');
    expect(api.className).toContain('border-warning');
    await pick(user, dialog, 'acme/api', 'Work');

    await user.click(within(dialog).getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(codingApi.updateProject.mock.calls[0][1].connections).toEqual([expect.objectContaining({ provider: 'github', name: 'work-gh' })]);
    expect(writes).toEqual([{ repository_connections: { 'api-1a2b3c4d': 'work-gh' } }]);
  });

  it.each([403, 404])('draws no picker and no error when the connections read answers %i, and the dialog still saves', async (status) => {
    stored = twoAccountProject();
    const { route, writes } = connectionsRoute({ read: () => Response.json({ detail: 'not available on shared deployments yet' }, { status }) });
    const user = userEvent.setup({ delay: null });
    const dialog = await openFromFactoryView(user, undefined, { connections: githubAccounts });
    await waitFor(() => expect(route).toHaveBeenCalledOnce());
    await settle();

    expect(within(dialog).queryByRole('combobox', { name: /^acme\// })).toBeNull();
    expect(within(dialog).queryByRole('alert')).toBeNull();
    const name = within(dialog).getByRole('textbox', { name: 'Project name' });
    await user.clear(name);
    await user.type(name, 'beta');
    await user.click(within(dialog).getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(codingApi.updateProject.mock.calls[0][1].name).toBe('beta');
    expect(writes).toEqual([]);
  });

  it('offers Try again when the connections read fails another way, and draws the pickers once it answers', async () => {
    stored = twoAccountProject();
    let fail = true;
    connectionsRoute({ read: () => fail ? Response.json({ detail: 'database is locked' }, { status: 500 }) : Response.json(savedAccounts) });
    const user = userEvent.setup({ delay: null });
    const dialog = await openFromFactoryView(user, undefined, { connections: githubAccounts });

    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Could not load the project’s connections.');
    expect(within(dialog).queryByRole('combobox', { name: /^acme\// })).toBeNull();
    fail = false;
    await user.click(within(dialog).getByRole('button', { name: 'Try again' }));
    expect(await within(dialog).findByRole('combobox', { name: 'acme/api' })).toBeVisible();
    expect(within(dialog).queryByRole('alert')).toBeNull();
  });

  it("scrolls a repository's picker into view when a link opens Project settings for that repository", async () => {
    stored = twoAccountProject();
    connectionsRoute({ read: () => Response.json(savedAccounts) });
    const scrollIntoView = vi.fn();
    const original = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = scrollIntoView;
    onTestFinished(() => { Element.prototype.scrollIntoView = original; });
    const user = userEvent.setup({ delay: null });
    const dialog = await openFromFactoryView(user, 'web-1a2b3c4d', { connections: githubAccounts });

    const web = await within(dialog).findByRole('combobox', { name: 'acme/web' });
    const api = within(dialog).getByRole('combobox', { name: 'acme/api' });
    await waitFor(() => expect(scrollIntoView).toHaveBeenCalledWith({ block: 'nearest' }));
    const scrolled = scrollIntoView.mock.contexts as Element[];
    expect(scrolled.some((node) => node.contains(web))).toBe(true);
    expect(scrolled.some((node) => node.contains(api))).toBe(false);
  });

  it("moves the keyboard focus to that repository's picker, past the dialog's own first focus, so a key opens it", async () => {
    stored = twoAccountProject();
    connectionsRoute({ read: () => Response.json(savedAccounts) });
    const user = userEvent.setup({ delay: null });
    const dialog = await openFromFactoryView(user, 'api-1a2b3c4d', { connections: githubAccounts });

    const api = await within(dialog).findByRole('combobox', { name: 'acme/api' });
    await waitFor(() => expect(api).toHaveFocus());
    /* The dialog's own first focus waits a frame (Base UI's enqueueFocus), and leaves the picker focused. */
    await act(() => new Promise((resolve) => requestAnimationFrame(() => resolve(undefined))));
    expect(api).toHaveFocus();
    await user.keyboard('{ArrowDown}');
    expect(await screen.findByRole('listbox')).toBeVisible();
  });

  it("gives that repository's picker the focus once per opening, so a return from a team skill keeps the scroll and leaves the picker", async () => {
    stored = twoAccountProject();
    connectionsRoute({ read: () => Response.json(savedAccounts) });
    const source: SkillLibrarySource = {
      id: 'src_1', name: 'factory-skills', repository: '/Users/me/factory-skills', branch: 'main',
      current_revision: 'a1b2c3d4e5f6', available_revision: 'a1b2c3d4e5f6', update_available: false, last_checked_at: '2026-12-12T09:00:00Z',
      item_count: 1, enabled_project_count: 0, diff: '', error: null,
    };
    codingApi.skillLibrary.mockResolvedValue({ sources: [source], items: [{
      id: 'src_1:kickoff-ticket/SKILL.md', kind: 'skill', name: 'kickoff-ticket', description: '', origin: 'team', source_id: 'src_1',
      source_name: 'factory-skills', path: 'kickoff-ticket/SKILL.md', enabled: true, enabled_project_ids: [],
    }] });
    codingApi.refreshSkillSource.mockResolvedValue(source);
    /* jsdom keeps no scroll position, so each element keeps its own here. */
    const scrolled = new WeakMap<Element, number>();
    const scrollTop = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTop');
    Object.defineProperty(Element.prototype, 'scrollTop', {
      configurable: true, get() { return scrolled.get(this) ?? 0; }, set(value: number) { scrolled.set(this, value); },
    });
    onTestFinished(() => { if (scrollTop) Object.defineProperty(Element.prototype, 'scrollTop', scrollTop); });
    const user = userEvent.setup({ delay: null });
    const dialog = await openFromFactoryView(user, 'api-1a2b3c4d', { connections: githubAccounts });
    const api = await within(dialog).findByRole('combobox', { name: 'acme/api' });
    await waitFor(() => expect(api).toHaveFocus());
    /* The user scrolls down to Team sources and opens a skill there. */
    const body = within(dialog).getByRole('group', { name: 'Skills' }).closest('[style*="overflow"]') as HTMLElement;
    body.scrollTop = 480;
    fireEvent.scroll(body);
    await user.click(await within(dialog).findByRole('button', { name: 'kickoff-ticket' }));
    const reader = await screen.findByRole('dialog', { name: 'kickoff-ticket' });

    await user.click(within(reader).getByRole('button', { name: 'Project settings' }));
    const back = await screen.findByRole('dialog');
    const backBody = within(back).getByRole('group', { name: 'Skills' }).closest('[style*="overflow"]') as HTMLElement;
    await waitFor(() => expect(backBody.scrollTop).toBe(480));
    await act(() => new Promise((resolve) => requestAnimationFrame(() => resolve(undefined))));
    expect(within(back).getByRole('combobox', { name: 'acme/api' })).not.toHaveFocus();
    expect(backBody.scrollTop).toBe(480);
  });

  it('leaves the focus on the name field when Project settings opens for no repository', async () => {
    stored = twoAccountProject();
    connectionsRoute({ read: () => Response.json(savedAccounts) });
    const user = userEvent.setup({ delay: null });
    const dialog = await openFromFactoryView(user, undefined, { connections: githubAccounts });

    await within(dialog).findByRole('combobox', { name: 'acme/api' });
    await act(() => new Promise((resolve) => requestAnimationFrame(() => resolve(undefined))));
    expect(within(dialog).getByRole('combobox', { name: 'acme/api' })).not.toHaveFocus();
    expect(within(dialog).getByRole('combobox', { name: 'acme/web' })).not.toHaveFocus();
    expect(within(dialog).getByRole('textbox', { name: 'Project name' })).toHaveFocus();
  });
});

/* Settings shown in Factory ask the Project's Claude Code trust question as
   the Projects page's Repositories card does, once they close with a folder
   they didn't list when they opened. */
describe("Project settings' Claude Code trust question", { timeout: 20_000 }, () => {
  const TRUST_TITLE = 'Trust these folders for Claude Code?';
  const API_TARGET = { kind: 'repository', target: 'api-1a2b3c4d', name: 'api', folder: '/code/api', library: false };
  const CLIENT_TARGET = { kind: 'repository', target: 'client-1a2b3c4d', name: 'client', folder: '/code/client', library: false };
  let trustTargets: (typeof API_TARGET)[];
  let trustReads: number;
  /* Set to hold each trust read until it settles. */
  let trustReadHeld: Promise<void> | null;

  /* A desktop window whose sidecar serves the trust route and the folder import. */
  async function desktopWithTrust(answers: { kind: string; target: string; trusted: boolean }[]) {
    const { resetFactoryVersionStoreForTests } = await import('../useFactoryVersion');
    const { resetClaudeTrustDismissalsForTests } = await import('../projects/claudeTrust');
    resetFactoryVersionStoreForTests();
    resetClaudeTrustDismissalsForTests();
    onTestFinished(resetFactoryVersionStoreForTests);
    onTestFinished(resetClaudeTrustDismissalsForTests);
    vi.spyOn(host, 'isElectron', 'get').mockReturnValue(true);
    trustTargets = [API_TARGET];
    trustReads = 0;
    trustReadHeld = null;
    const revision = 'a'.repeat(64);
    const branch = repository('client', 'release');
    stored = { ...stored, settings_revision: revision, max_project_resources: 64 };
    const otherRoutes = globalThis.fetch;
    globalThis.fetch = async (input, init) => {
      const path = new URL(String(input), 'http://localhost').pathname;
      if (path.endsWith('/factory/version')) return Response.json({
        factory_api_markers: ['project-repository-folder-import', 'claude-folder-trust'], factory_api_version: '0123456789ab',
        branch: 'factory-m0', commit: 'a'.repeat(40),
      });
      if (path.endsWith('/projects/alpha-id/claude-trust')) {
        trustReads += 1;
        const targets = trustTargets;
        if (trustReadHeld) await trustReadHeld;
        return Response.json({ project_id: 'alpha-id', targets, answers });
      }
      if (path.endsWith('/repository-import/preview')) return Response.json({
        rows: [{ name: branch.name, remote: branch.source_url, default_branch: branch.default_branch, status: 'available', revision: 'd'.repeat(64) }],
        preview_revision: 'c'.repeat(64),
      });
      if (path.endsWith('/repository-import/add')) {
        stored = { ...stored, resources: [...stored.resources, branch], settings_revision: 'b'.repeat(64) };
        return Response.json(stored);
      }
      return otherRoutes(input, init);
    };
  }

  it('asks once they close with a repository added there, listing every folder with no answer', async () => {
    await desktopWithTrust([]);
    vi.mocked(host.pickCodeFolder).mockResolvedValueOnce({ ok: true, path: '/code', folderGrant: 'grant' });
    const user = userEvent.setup({ delay: null });
    const dialog = await openFromFactoryView(user, undefined, { skillScopeKey: 'person:org' });
    /* The dialog's read of the folders it opened with, and its Extra folders row's. */
    await waitFor(() => expect(trustReads).toBe(2));
    await user.click(await within(dialog).findByRole('button', { name: 'Add from a folder…' }));
    const picker = await screen.findByRole('dialog', { name: 'Add from a folder…' });
    await user.click(await within(picker).findByRole('checkbox', { name: /^client\b/ }));
    await user.click(within(picker).getByRole('button', { name: 'Add' }));
    await within(dialog).findByRole('button', { name: /^client\b/ });
    trustTargets = [API_TARGET, CLIENT_TARGET];
    await user.click(within(dialog).getByRole('button', { name: 'Save changes' }));

    const question = await screen.findByRole('dialog', { name: TRUST_TITLE });
    expect(screen.queryByRole('dialog', { name: 'Project settings' })).toBeNull();
    expect(within(question).getAllByRole('group').map((group) => group.getAttribute('aria-label'))).toEqual(['api', 'client']);
    await user.click(within(question).getByRole('button', { name: 'Not now' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: TRUST_TITLE })).toBeNull());
  });

  it('asks nothing when they close with no folder added, though a folder has no answer', async () => {
    await desktopWithTrust([]);
    const user = userEvent.setup({ delay: null });
    const dialog = await openFromFactoryView(user);
    await waitFor(() => expect(trustReads).toBe(2));
    await user.click(within(dialog).getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(trustReads).toBe(3));
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('waits while the settings open again before it decides, then asks about a folder added before they did', async () => {
    await desktopWithTrust([]);
    const user = userEvent.setup({ delay: null });
    const first = await openFromFactoryView(user);
    await waitFor(() => expect(trustReads).toBe(2));
    /* A folder the Project gained while the settings showed, as from the Extra folders row's own Save. */
    trustTargets = [API_TARGET, CLIENT_TARGET];
    let release!: () => void;
    trustReadHeld = new Promise((resolve) => { release = resolve; });
    await user.click(within(first).getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(trustReads).toBe(3));

    await user.click(screen.getByRole('button', { name: 'Project settings' }));
    const again = await screen.findByRole('dialog', { name: 'Project settings' });
    trustReadHeld = null;
    act(() => release());
    /* The reopened dialog's read of its folders, and its Extra folders row's. */
    await waitFor(() => expect(trustReads).toBe(5));
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
    expect(screen.queryByRole('dialog', { name: TRUST_TITLE })).toBeNull();

    await user.click(within(again).getByRole('button', { name: 'Close' }));
    const question = await screen.findByRole('dialog', { name: TRUST_TITLE });
    expect(within(question).getAllByRole('group').map((group) => group.getAttribute('aria-label'))).toEqual(['api', 'client']);
  });
});

describe('ProjectSettingsModal without requireBaseBranch', () => {
  it('keeps Save on for a repository row with no default branch, as Code mode has it', async () => {
    render(<ProjectSettingsModal open unified busy={false} project={project(null)} connections={[]}
      onClose={vi.fn()} onSave={vi.fn(async () => project(null))} />);

    await waitFor(() => expect(screen.getByRole('button', { name: 'Save changes' })).toBeEnabled());
    expect(screen.queryByText(/Set a base branch/)).toBeNull();
  });
});
