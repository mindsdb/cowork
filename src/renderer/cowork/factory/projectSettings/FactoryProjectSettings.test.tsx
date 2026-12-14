import { act, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import userEvent, { type UserEvent } from '@testing-library/user-event';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import type { FactoryProjectConnections, FactoryProjectConnectionsPatch } from '../../api';
import type { CodeProject, CodeProjectUpdate, RepositoryResource } from '../../code/api';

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
    skillLibrary: vi.fn(async () => ({ sources: [], items: [] })),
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
  host: { getApiOrigin: () => 'http://127.0.0.1:26866', openExternal: vi.fn(), openPath: vi.fn(), pickCodeFolder: vi.fn() },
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
import { clearMemoryFolder, readMemoryFolders, setMemoryFolder } from '../standards/standardsApi';
/* The group's Extra folders row reads its own list; this suite reads none. */
vi.mock('./extraFolders', async importOriginal => ({
  ...await importOriginal<typeof import('./extraFolders')>(),
  readExtraFolders: async ({ projectId }: { projectId: string }) => ({ project_id: projectId, folders: [] }),
}));
import { ProjectSettingsModal } from '../../code/ProjectSettingsModal';
import { resetSkillLibraryCache } from '../../code/useSkillLibrary';
import {
  FactoryProjectSettingsProvider,
  useOpenFactoryProjectSettings,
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
   `read` answers each GET; `write` answers each PATCH and records its body. */
function connectionsRoute({ read, write }: {
  read: () => Response;
  write?: (patch: FactoryProjectConnectionsPatch) => Response;
}) {
  const writes: FactoryProjectConnectionsPatch[] = [];
  const route = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
    expect(String(url)).toBe(CONNECTIONS_URL);
    if (init?.method !== 'PATCH') return read();
    const patch = JSON.parse(String(init.body)) as FactoryProjectConnectionsPatch;
    writes.push(patch);
    if (!write) throw new Error('no write expected');
    return write(patch);
  });
  globalThis.fetch = route as unknown as typeof fetch;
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
    expect(within(factory).queryByRole('switch')).toBeNull();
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

  it("closes the dialog and opens App's Skills page from the Skills button", async () => {
    const user = userEvent.setup({ delay: null });
    const dialog = await openFromFactoryView(user);

    await user.click(await within(dialog).findByText('Choose skills'));
    await user.click(within(dialog).getByRole('button', { name: 'Open Skills' }));
    expect(sources.onOpenSkills).toHaveBeenCalledOnce();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(sources.onOpenConnectors).not.toHaveBeenCalled();
  });

  it('reads the project again on Refresh after a stale save, and then saves on the new revision', async () => {
    stored = { ...project('main'), settings_revision: 'r1' };
    codingApi.updateProject.mockImplementation(async (_id: string, { expected_settings_revision: expected, ...values }: CodeProjectUpdate) => {
      if (expected !== stored.settings_revision) throw Object.assign(new Error('stale'), { status: 409 });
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
      if (expected !== stored.settings_revision) throw Object.assign(new Error('stale'), { status: 409 });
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

describe('ProjectSettingsModal without requireBaseBranch', () => {
  it('keeps Save on for a repository row with no default branch, as Code mode has it', async () => {
    render(<ProjectSettingsModal open unified busy={false} project={project(null)} connections={[]}
      onClose={vi.fn()} onSave={vi.fn(async () => project(null))} />);

    await waitFor(() => expect(screen.getByRole('button', { name: 'Save changes' })).toBeEnabled());
    expect(screen.queryByText(/Set a base branch/)).toBeNull();
  });
});
