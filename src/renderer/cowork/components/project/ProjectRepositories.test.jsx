import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { codingApi } = vi.hoisted(() => ({
  codingApi: {
    project: vi.fn(),
    computers: vi.fn(),
    updateProject: vi.fn(),
    githubRepositories: vi.fn(async () => ({ items: [], next_page: null })),
    resolveLocalResource: vi.fn(),
    cloneResource: vi.fn(),
    stopClone: vi.fn(),
  },
}));

vi.mock('../../factory/work/worktreesFolder', async importOriginal => ({
  ...await importOriginal(), readWorktreesFolder: vi.fn(async () => ({ folder: null, default_folder: '/worktrees' })),
}));
/* The Factory card's Library folder row reads its own setting; its tests live beside it. */
vi.mock('../../factory/projectSettings/libraryFolder', async importOriginal => ({
  ...await importOriginal(),
  readLibraryFolder: vi.fn(async () => ({
    project_id: 'p1', folder: null, saved_at: null, listed_at: null, over_limit_at: null, over_limit: null,
    file_limit: LIBRARY_FOLDER_FILE_LIMIT, entry_limit: LIBRARY_FOLDER_WALK_ENTRY_LIMIT, project_page_files: [], run: null,
  })),
  /* The plan Save folder… asks before its dialog opens: a folder with no file to ask about. */
  planLibraryFolder: vi.fn(async () => ({ project_page_files: [] })),
}));
/* The Factory card's Shared context row reads its own setting; its tests live beside it. */
vi.mock('../../factory/projectSettings/sharedContext', async importOriginal => ({
  ...await importOriginal(),
  readSharedContext: vi.fn(async ({ projectId }) => ({ project_id: projectId, enabled: false })),
  saveSharedContext: vi.fn(async ({ projectId, enabled }) => ({ project_id: projectId, enabled })),
}));
vi.mock('../../code/api', () => ({ codingApi }));
vi.mock('../../factory/workPicks/api', async importOriginal => ({
  ...await importOriginal(), listKindPicks: vi.fn(),
}));
vi.mock('../../factory/factoryVersion', async importOriginal => ({
  ...await importOriginal(),
  fetchFactoryVersion: vi.fn(async () => ({ kind: 'missing' })),
}));
vi.mock('../../../platform/host', () => ({
  getApiOrigin: () => 'http://sidecar.test',
  getAccessToken: () => Promise.resolve(null),
  host: { get isElectron() { return false; }, getApiOrigin: () => 'http://sidecar.test', openExternal: vi.fn(), openPath: vi.fn(), pickCodeFolder: vi.fn() },
  factoryLaunch: { checkExtraFolders: async (folders) => folders.map(() => ({ kind: 'clear' })) },
}));

import ProjectRepositories from './ProjectRepositories';
import { host } from '../../../platform/host';
import {
  FACTORY_PROJECT_EXTRA_FOLDERS_PATH, LIBRARY_FOLDER_FILE_LIMIT, LIBRARY_FOLDER_WALK_ENTRY_LIMIT,
} from '../../../../shared/factory-contract';
import { listKindPicks } from '../../factory/workPicks/api';
import { FACTORY_API_MARKERS, fetchFactoryVersion } from '../../factory/factoryVersion';
import { saveSharedContext } from '../../factory/projectSettings/sharedContext';
import { LibraryFolderError, planLibraryFolder } from '../../factory/projectSettings/libraryFolder';

/* What a sidecar that predates API markers answers: its integer version. */
const olderSidecar = (version) => ({ kind: 'version', version, markers: null, branch: null, commit: null });
import { refreshFactoryVersion, resetFactoryVersionStoreForTests } from '../../factory/useFactoryVersion';

function repository(name, values = {}) {
  return {
    kind: 'repository',
    id: `${name}-1a2b3c4d`,
    name,
    source_url: `https://github.com/acme/${name}.git`,
    local_path: null,
    computer_id: null,
    default_branch: 'main',
    checkout_strategy: 'clone',
    commands: [],
    ...values,
  };
}

const project = { id: 'p1', name: 'alpha' };
const PICKED = '/Users/me/Projects';
let stored;

/* The branch a fresh clone of each repository is on, its default branch. */
const CLONED_BRANCH = { 'Hello-World': 'master' };

/* The sidecar's answer for a clone: the new checkout's row, as its inspect
   gives it, on the branch the fresh checkout is on. */
function cloned(body) {
  const name = body.source_url.replace(/\.git$/, '').split('/').at(-1);
  return {
    kind: 'repository', id: body.id, name, source_url: body.source_url, local_path: `${body.parent_path}/${name}`,
    computer_id: null, default_branch: CLONED_BRANCH[name] ?? 'main', checkout_strategy: 'worktree', commands: [],
  };
}

/* A clone that answers only when the test says so. */
function deferClone() {
  const clone = {};
  codingApi.cloneResource.mockImplementationOnce((body) => new Promise((resolve, reject) => {
    clone.finish = () => resolve(cloned(body));
    clone.fail = reject;
  }));
  return clone;
}

const HELLO_WORLD = 'https://github.com/octocat/Hello-World.git';

beforeEach(() => {
  /* The card reads the shared Factory answer, which outlives a test. */
  resetFactoryVersionStoreForTests();
  vi.mocked(fetchFactoryVersion).mockReset().mockResolvedValue({ kind: 'missing' });
  stored = [];
  codingApi.computers.mockReset().mockResolvedValue({ items: [] });
  codingApi.cloneResource.mockReset().mockImplementation(async (body) => cloned(body));
  codingApi.stopClone.mockReset().mockResolvedValue({ stopped: true });
  codingApi.resolveLocalResource.mockReset();
  vi.mocked(host.pickCodeFolder).mockReset().mockResolvedValue({ ok: true, path: PICKED });
  codingApi.project.mockReset().mockImplementation(async () => ({ id: 'p1', resources: stored }));
  codingApi.updateProject.mockReset().mockImplementation(async (_id, body) => {
    stored = body.resources;
    return { id: 'p1', resources: stored };
  });
});

async function openDialog(user) {
  await user.click(await screen.findByRole('button', { name: 'Project settings' }));
  return screen.findByRole('dialog');
}

async function addUrl(user, dialog, url) {
  await user.click(within(dialog).getByRole('button', { name: /^(Clone a repository|Add repository)/ }));
  // With no GitHub connection to pick from, the picker opens with the URL field already open.
  const paste = within(dialog).getByRole('button', { name: 'Paste repository URL' });
  if (paste.getAttribute('aria-expanded') !== 'true') await user.click(paste);
  await user.type(within(dialog).getByRole('textbox', { name: 'Git repository URL' }), `${url}{Enter}`);
}

async function openRow(user, dialog, rowName) {
  await user.click(within(dialog).getByRole('button', { name: new RegExp(`^${rowName}\\b`) }));
}

async function setBranch(user, dialog, rowName, branch) {
  await openRow(user, dialog, rowName);
  const field = within(dialog).getByRole('textbox', { name: 'Base branch' });
  await user.clear(field);
  await user.type(field, branch);
}

// The open dialog marks the page behind it hidden, so the card is found
// through its own button among hidden elements.
function card() {
  return screen.getByRole('button', { name: 'Project settings', hidden: true }).parentElement;
}

// Each test types into several fields of a full dialog; on a loaded machine
// that outruns Vitest's 5-second default.
describe('ProjectRepositories', { timeout: 20_000 }, () => {
  it('shows the chosen working folder read-only at the top of its own settings dialog', async () => {
    const user = userEvent.setup({ delay: null });
    const chosen = { ...project, path: '/Users/me/Documents/alpha', capabilities: { directoryIsExternal: true } };
    render(<ProjectRepositories project={chosen} connections={[]} />);
    const dialog = await openDialog(user);
    const location = within(dialog).getByRole('textbox', { name: 'Working folder' });
    expect(location).toHaveValue('/Users/me/Documents/alpha');
    expect(location).toHaveAttribute('readonly');
    expect(within(dialog).getByText(/^You can’t change or clear the working folder after you create the project\./)).toBeTruthy();
  });

  it('keeps unsaved branches on the fallback settings dialog after Add from a folder', async () => {
    const revision = 'a'.repeat(64);
    const afterImport = 'b'.repeat(64);
    vi.mocked(host.pickCodeFolder).mockResolvedValue({ ok: true, path: PICKED, folderGrant: 'grant' });
    const existing = repository('api');
    const added = repository('client', { default_branch: 'release' });
    stored = [existing];
    let savedRevision = revision;
    codingApi.project.mockImplementation(async () => ({ id: 'p1', resources: stored, settings_revision: savedRevision }));
    vi.spyOn(host, 'isElectron', 'get').mockReturnValue(true);
    vi.mocked(fetchFactoryVersion).mockResolvedValue({ kind: 'version', version: '123456789012', markers: ['project-repository-folder-import'] });
    const previousFetch = globalThis.fetch;
    globalThis.fetch = async (url, init) => {
      const path = String(url);
      if (path.endsWith('/repository-import/preview')) return Response.json({
        preview_revision: 'c'.repeat(64), rows: [{ name: 'client', remote: added.source_url, status: 'available', revision: 'd'.repeat(64), default_branch: 'release' }],
      });
      if (path.endsWith('/repository-import/add')) {
        expect(JSON.parse(init.body).expected_settings_revision).toBe(revision);
        savedRevision = afterImport;
        stored = [existing, added];
        return Response.json(await codingApi.project());
      }
      return previousFetch(url, init);
    };
    const user = userEvent.setup({ delay: null });
    render(<ProjectRepositories project={project} connections={[]} allowRepositoryImport />);
    const dialog = await openDialog(user);
    await setBranch(user, dialog, 'api', 'staging');
    await user.click(await within(dialog).findByRole('button', { name: 'Add from a folder…' }));
    const picker = await screen.findByRole('dialog', { name: 'Add from a folder…' });
    await user.click(await within(picker).findByRole('checkbox', { name: /^client\b/ }));
    await user.click(within(picker).getByRole('button', { name: 'Add' }));
    await within(dialog).findByRole('button', { name: /^client\b/ });
    expect(codingApi.updateProject).not.toHaveBeenCalled();
    await user.click(within(dialog).getByRole('button', { name: 'Save changes' }));
    expect(codingApi.updateProject).toHaveBeenCalledWith('p1', { expected_settings_revision: afterImport,
      resources: [{ ...existing, default_branch: 'staging' }, added] });
  });

  it('opens Kinds for the Cowork project, keeps its unsaved branch, and refreshes the count on return', async () => {
    const user = userEvent.setup({ delay: null });
    stored = [repository('api')];
    listKindPicks.mockResolvedValueOnce([{ project_id: project.id, work_kind: 'refactor' }]).mockResolvedValueOnce([]);
    const onOpenProjectKinds = vi.fn();
    const pane = suspended => <ProjectRepositories project={project} connections={[]} onOpenProjectKinds={onOpenProjectKinds} suspended={suspended} />;
    const { rerender } = render(pane(false));
    const dialog = await openDialog(user);
    expect(await within(dialog).findByText('1 kind differs from your own.')).toBeVisible();
    expect((await within(dialog).findByText('/worktrees')).parentElement).toHaveTextContent('Folder: /worktrees (the default)');
    expect(await within(dialog).findByText('Folder: Cowork’s data folder')).toBeVisible();
    await setBranch(user, dialog, 'api', 'staging');
    await user.click(within(dialog).getByRole('button', { name: 'Edit for this project' }));
    expect(onOpenProjectKinds).toHaveBeenCalledExactlyOnceWith(project.id);
    rerender(pane(true));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(codingApi.updateProject).not.toHaveBeenCalled();
    rerender(pane(false));
    const returned = await screen.findByRole('dialog');
    expect(await within(returned).findByText('0 kinds differ from your own.')).toBeVisible();
    await user.click(within(returned).getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(stored[0].default_branch).toBe('staging'));
  });

  it('keeps an unsaved branch while a sign-in tab holds the dialog away, and Project settings brings it back', async () => {
    const user = userEvent.setup({ delay: null });
    stored = [repository('api')];
    const endSignInWait = vi.fn();
    const pane = wait => <ProjectRepositories project={project} connections={[]} suspended={wait !== null} endSignInWait={wait} />;
    const { rerender } = render(pane(null));
    const dialog = await openDialog(user);
    expect(dialog).toHaveAttribute('data-closes-for-sign-in-tab');
    await setBranch(user, dialog, 'api', 'staging');
    rerender(pane(endSignInWait));
    expect(screen.queryByRole('dialog')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Project settings' }));
    expect(endSignInWait).toHaveBeenCalledOnce();
    rerender(pane(null));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(stored[0].default_branch).toBe('staging'));
  });

  it.each([{ kind: 'missing' }, olderSidecar('1')])('hides the Connections card without its sidecar API: %j', async (version) => {
    vi.mocked(fetchFactoryVersion).mockResolvedValueOnce(version);
    const { unmount } = render(<ProjectRepositories project={project} connections={[]} />);
    await screen.findByRole('button', { name: 'Project settings' });
    expect(screen.queryByRole('button', { name: 'Connections' })).not.toBeInTheDocument();
    unmount();
  });
  it('retries a failed capability probe and keeps a draft across a card collapse', async () => {
    fetchFactoryVersion.mockResolvedValueOnce({ kind: 'failed' }).mockResolvedValueOnce(olderSidecar('3'));
    const read = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(Response.json({
      connections: [{ provider: 'linear', name: 'engineering' }], repository_connections: {}, linear_team: 'ENG',
    }));
    try {
      const user = userEvent.setup({ delay: null });
      render(<ProjectRepositories project={project} connections={[{ engine: 'linear', name: 'engineering' }]} />);
      await user.click(await screen.findByRole('button', { name: 'Try again' }));
      const team = await screen.findByRole('textbox', { name: 'Linear team key' });
      await user.clear(team);
      await user.type(team, 'OPS');
      const toggle = screen.getByRole('button', { name: 'Connections' });
      await user.click(toggle);
      expect(team).not.toBeVisible();
      await user.click(toggle);
      expect(team).toBeVisible();
      expect(team).toHaveValue('OPS');
      expect(read).toHaveBeenCalledTimes(1);
    } finally {
      read.mockRestore();
    }
  });

  it.each([['2', '3', 409], ['3', '2', 422]])('recovers from a live sidecar change from v%s to v%s', async (from, to, status) => {
    const user = userEvent.setup({ delay: null });
    fetchFactoryVersion.mockResolvedValueOnce(olderSidecar(from)).mockResolvedValueOnce(olderSidecar(to)).mockResolvedValueOnce(olderSidecar(to));
    const settings = { connections: [{ provider: 'linear', name: 'engineering' }], repository_connections: {}, linear_team: 'ENG' };
    const writes = [];
    const http = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, request) => {
      if (request?.method === 'PATCH') {
        writes.push(JSON.parse(request.body));
        if (writes.length === 1) return Response.json({ detail: 'Reload settings' }, { status });
        settings.connections = writes[1].connections;
      }
      return Response.json(settings);
    });
    try {
      render(<ProjectRepositories project={project} connections={[{ engine: 'linear', name: 'engineering' }, { engine: 'github', name: 'work' }]} />);
      const team = await screen.findByRole('textbox', { name: 'Linear team key' });
      const github = screen.getByRole('checkbox', { name: 'work' });
      if (from === '2') await user.click(github);
      else {
        await user.clear(team);
        await user.type(team, 'OPS');
      }
      await user.click(screen.getByRole('button', { name: 'Save changes' }));
      await waitFor(() => expect(team.disabled).toBe(to === '2'));
      expect(team).toHaveValue('ENG');
      expect(screen.getByRole('button', { name: 'Save changes' })).toBeDisabled();
      await user.click(github);
      await user.click(screen.getByRole('button', { name: 'Save changes' }));
      await waitFor(() => expect(writes).toHaveLength(2));
      expect(writes[1]).toEqual({
        connections: [{ provider: 'linear', name: 'engineering' }, { provider: 'github', name: 'work' }],
        ...(to === '3' ? { expected_linear_connection: 'engineering' } : {}),
      });
    } finally {
      http.mockRestore();
    }
  });

  it('refreshes a stale repository draft before a branch edit can replace a newer account', async () => {
    const user = userEvent.setup({ delay: null });
    const row = repository('api', { connector_name: 'personal' });
    let snapshot = { id: project.id, resources: [row], settings_revision: 'old' };
    codingApi.project.mockImplementation(async () => snapshot);
    codingApi.updateProject.mockImplementation(async (_id, body) => {
      if (body.expected_settings_revision !== snapshot.settings_revision) throw Object.assign(new Error('conflict'), { status: 409, code: 'settings_changed' });
      return { ...snapshot, resources: body.resources };
    });
    render(<ProjectRepositories project={project} connections={[]} />);
    const dialog = await openDialog(user);
    await setBranch(user, dialog, 'api', 'staging');
    snapshot = { ...snapshot, resources: [{ ...row, connector_name: 'work' }], settings_revision: 'new' };
    act(() => window.dispatchEvent(new Event('anton:projects-changed')));
    await waitFor(() => expect(codingApi.project).toHaveBeenCalledTimes(2));
    await user.click(within(dialog).getByRole('button', { name: 'Save changes' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Project settings changed');
    expect(codingApi.updateProject.mock.calls[0][1].expected_settings_revision).toBe('old');
    await user.click(within(dialog).getByRole('button', { name: 'Refresh' }));
    const branch = await within(dialog).findByRole('textbox', { name: 'Base branch' });
    expect(branch).toHaveValue('main');
    await user.clear(branch);
    await user.type(branch, 'staging');
    await user.click(within(dialog).getByRole('button', { name: 'Save changes' }));
    expect(codingApi.updateProject.mock.calls[1][1]).toMatchObject({
      resources: [{ connector_name: 'work', default_branch: 'staging' }], expected_settings_revision: 'new',
    });
  });

  it("opens Factory's Project settings in place of its own dialog, and reads the project again once they close", async () => {
    const user = userEvent.setup({ delay: null });
    stored = [repository('api')];
    const onOpenProjectSettings = vi.fn();
    render(<ProjectRepositories project={project} connections={[]} onOpenProjectSettings={onOpenProjectSettings} />);
    await user.click(await screen.findByRole('button', { name: 'Project settings' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(onOpenProjectSettings).toHaveBeenCalledOnce();
    expect(codingApi.project).toHaveBeenCalledOnce();

    stored = [repository('api'), repository('web')];
    const [closed] = onOpenProjectSettings.mock.calls[0];
    act(() => closed());
    expect(await screen.findByText('web')).toBeVisible();
    expect(codingApi.project).toHaveBeenCalledTimes(2);
  });

  it("shows a 409 that isn't a stale revision in the server's words", async () => {
    const user = userEvent.setup({ delay: null });
    const row = repository('api', { connector_name: 'personal' });
    codingApi.project.mockImplementation(async () => ({ id: project.id, resources: [row], settings_revision: 'old' }));
    codingApi.updateProject.mockRejectedValue(Object.assign(new Error('Another project already uses this branch.'), { status: 409 }));
    render(<ProjectRepositories project={project} connections={[]} />);
    const dialog = await openDialog(user);
    await setBranch(user, dialog, 'api', 'staging');
    await user.click(within(dialog).getByRole('button', { name: 'Save changes' }));
    const alert = await within(dialog).findByRole('alert');
    expect(alert).toHaveTextContent('Another project already uses this branch.');
    expect(alert).not.toHaveTextContent('Project settings changed');
    expect(within(dialog).queryByRole('button', { name: 'Refresh' })).toBeNull();
  });

  it('waits for the new account before starting a repository draft for a branch change', async () => {
    const user = userEvent.setup({ delay: null });
    const row = repository('api', { repository: 'acme/api', connector_name: 'personal' });
    stored = [row];
    fetchFactoryVersion.mockResolvedValueOnce(olderSidecar('3'));
    const accounts = [{ provider: 'github', name: 'personal' }, { provider: 'github', name: 'work' }];
    let settings = { connections: accounts, repository_connections: { [row.id]: 'personal' }, linear_team: null };
    let finishRefresh;
    const http = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, request) => {
      if (request?.method === 'PATCH') {
        settings = { ...settings, ...JSON.parse(request.body) };
        stored = [{ ...row, connector_name: settings.repository_connections[row.id] }];
        codingApi.project.mockImplementationOnce(() => new Promise((resolve) => {
          finishRefresh = () => resolve({ id: project.id, resources: stored });
        }));
      }
      return Response.json(settings);
    });
    try {
      render(<ProjectRepositories project={project} connections={accounts.map((item) => ({ engine: item.provider, name: item.name }))} />);
      await user.click(await screen.findByRole('combobox', { name: 'acme/api' }));
      await user.click(screen.getByRole('option', { name: 'work' }));
      await user.click(screen.getByRole('button', { name: 'Save changes' }));
      await waitFor(() => expect(finishRefresh).toBeTypeOf('function'));
      const settingsButton = screen.getByRole('button', { name: 'Project settings' });
      expect(settingsButton).toBeDisabled();
      finishRefresh();
      await waitFor(() => expect(settingsButton).toBeEnabled());
      const dialog = await openDialog(user);
      await setBranch(user, dialog, 'api', 'staging');
      await user.click(within(dialog).getByRole('button', { name: 'Save changes' }));
      await waitFor(() => expect(codingApi.updateProject).toHaveBeenCalledOnce());
      expect(codingApi.updateProject.mock.calls[0][1].resources[0]).toMatchObject({ connector_name: 'work', default_branch: 'staging' });
    } finally {
      http.mockRestore();
    }
  });
  it("reads the Factory version through the app's one shared read, not a second read of its own", async () => {
    vi.mocked(fetchFactoryVersion).mockResolvedValue(olderSidecar('3'));
    /* Settings, or another rail card, has already read it. */
    await refreshFactoryVersion();
    expect(fetchFactoryVersion).toHaveBeenCalledOnce();
    vi.mocked(fetchFactoryVersion).mockClear();
    const read = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(Response.json({
      connections: [], repository_connections: {}, linear_team: null,
    }));
    try {
      render(<ProjectRepositories project={project} connections={[]} />);
      expect(await screen.findByRole('textbox', { name: 'Linear team key' })).toBeVisible();
      expect(fetchFactoryVersion).not.toHaveBeenCalled();
    } finally {
      read.mockRestore();
    }
  });
  it('shows the Connections card when the sidecar serves the settings route', async () => {
    vi.mocked(fetchFactoryVersion).mockResolvedValueOnce(olderSidecar('2'));
    const read = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response(JSON.stringify({
      connections: [], repository_connections: {}, linear_team: null,
    })));
    try {
      render(<ProjectRepositories project={project} connections={[]} />);
      expect(await screen.findByRole('button', { name: 'Connections' })).toBeVisible();
      expect(await screen.findByRole('textbox', { name: 'Linear team key' })).toBeVisible();
    } finally {
      read.mockRestore();
    }
  });
  it('shows the Connections card and writes conditionally for a sidecar that answers API markers', async () => {
    const user = userEvent.setup({ delay: null });
    vi.mocked(fetchFactoryVersion).mockResolvedValueOnce({
      kind: 'version', version: '0123456789ab', markers: [...FACTORY_API_MARKERS], branch: 'factory-m0', commit: null,
    });
    const writes = [];
    const http = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, request) => {
      if (request?.method === 'PATCH') writes.push(JSON.parse(request.body));
      return Response.json({ connections: [{ provider: 'linear', name: 'engineering' }], repository_connections: {}, linear_team: 'ENG' });
    });
    try {
      render(<ProjectRepositories project={project} connections={[{ engine: 'linear', name: 'engineering' }]} />);
      const team = await screen.findByRole('textbox', { name: 'Linear team key' });
      await user.clear(team);
      await user.type(team, 'OPS');
      await user.click(screen.getByRole('button', { name: 'Save changes' }));
      await waitFor(() => expect(writes).toHaveLength(1));
      expect(writes[0]).toMatchObject({ linear_team: 'OPS', expected_linear_connection: 'engineering' });
    } finally {
      http.mockRestore();
    }
  });
  it('keeps Save off while a repository row has no base branch, names the row, and saves once it has one', async () => {
    const user = userEvent.setup({ delay: null });
    // A clone of an empty repository is on no branch.
    codingApi.cloneResource.mockImplementationOnce(async (body) => ({ ...cloned(body), default_branch: null }));
    render(<ProjectRepositories project={project} connections={[]} />);
    const dialog = await openDialog(user);

    await addUrl(user, dialog, 'https://github.com/acme/other.git');

    expect(within(dialog).getByRole('button', { name: 'Save changes' })).toBeDisabled();
    expect(within(dialog).getByText('Set a base branch for other before you save.')).toBeInTheDocument();
    expect(codingApi.updateProject).not.toHaveBeenCalled();

    await setBranch(user, dialog, 'other', 'staging');
    await user.click(within(dialog).getByRole('button', { name: 'Save changes' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(codingApi.updateProject).toHaveBeenCalledTimes(1);
    expect(codingApi.updateProject.mock.calls[0][1].resources).toEqual([
      expect.objectContaining({ name: 'other', default_branch: 'staging' }),
    ]);
    expect(codingApi.updateProject.mock.calls[0][1].resources[0]).not.toHaveProperty('use_connector_for_clone');
    expect(within(card()).getByText('staging')).toBeInTheDocument();
  });

  it('sends the explicitly picked GitHub account with its resource and leaves other Project connections to the server', async () => {
    const user = userEvent.setup({ delay: null });
    const github = { engine: 'github', name: 'work', display_name: 'Work', status: 'connected' };
    codingApi.githubRepositories.mockResolvedValueOnce({ items: [{
      full_name: 'acme/private', clone_url: 'https://github.com/acme/private.git', private: true,
      default_branch: 'main', archived: false, connection_name: 'work',
    }], next_page: null });
    render(<ProjectRepositories project={project} connections={[github]} />);
    const dialog = await openDialog(user);
    await user.click(within(dialog).getByRole('button', { name: /Clone a repository/ }));
    await user.click(await within(dialog).findByRole('button', { name: 'acme/private Private Add' }));
    await user.click(within(dialog).getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(codingApi.cloneResource).toHaveBeenCalledExactlyOnceWith({
      id: expect.stringMatching(/^private-/), source_url: 'https://github.com/acme/private.git', parent_path: PICKED, connector_name: 'work',
    });
    expect(codingApi.updateProject).toHaveBeenCalledWith(project.id, { resources: [
      expect.objectContaining({
        connector_name: 'work', use_connector_for_clone: true, provider: 'github',
        local_path: `${PICKED}/private`, default_branch: 'main',
      }),
    ] });
  });

  it('clones a repository added by URL into the picked folder and saves its row with the path and branch', async () => {
    const user = userEvent.setup({ delay: null });
    const clone = deferClone();
    render(<ProjectRepositories project={project} connections={[]} />);
    const dialog = await openDialog(user);

    await addUrl(user, dialog, HELLO_WORLD);

    expect(await within(dialog).findByText('Cloning Hello-World…')).toBeVisible();
    expect(within(dialog).getByRole('button', { name: 'Save changes' })).toBeDisabled();
    expect(host.pickCodeFolder).toHaveBeenCalledExactlyOnceWith({
      title: 'Choose where to clone Hello-World',
      buttonLabel: 'Clone here',
      message: 'Cowork makes a Hello-World folder inside the folder you choose.',
      parent: true,
    });
    expect(codingApi.cloneResource).toHaveBeenCalledWith({
      id: expect.stringMatching(/^hello-world-/), source_url: HELLO_WORLD, parent_path: PICKED,
    });
    await act(async () => clone.finish());

    expect(within(dialog).queryByText('Cloning Hello-World…')).toBeNull();
    expect(within(dialog).queryByText(/Set a base branch/)).toBeNull();
    await openRow(user, dialog, 'Hello-World');
    expect(within(dialog).getByText(`${PICKED}/Hello-World`)).toBeVisible();
    const branch = within(dialog).getByRole('textbox', { name: 'Base branch' });
    expect(branch).toHaveValue('master');
    expect(branch).toHaveAttribute('placeholder', 'Branch, such as main');
    await user.click(within(dialog).getByRole('button', { name: 'Save changes' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(codingApi.updateProject.mock.calls[0][1].resources).toEqual([
      expect.objectContaining({ name: 'Hello-World', local_path: `${PICKED}/Hello-World`, default_branch: 'master' }),
    ]);
    expect(within(card()).getByText('https://github.com/octocat/Hello-World.git')).toBeInTheDocument();
  });

  it("shows a failed clone's reason and adds no row", async () => {
    const user = userEvent.setup({ delay: null });
    codingApi.cloneResource.mockRejectedValueOnce(new Error('Could not clone Hello-World: fatal: repository not found'));
    render(<ProjectRepositories project={project} connections={[]} />);
    const dialog = await openDialog(user);

    await addUrl(user, dialog, 'https://github.com/octocat/Hello-World.git');

    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Could not clone Hello-World: fatal: repository not found');
    expect(within(dialog).queryByRole('button', { name: /^Hello-World\b/ })).toBeNull();
    expect(within(dialog).getByRole('textbox', { name: 'Git repository URL' })).toBeVisible();
    await user.click(within(dialog).getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(codingApi.updateProject.mock.calls[0][1].resources).toEqual([]);
  });

  it('clones nothing when the folder pick is cancelled', async () => {
    const user = userEvent.setup({ delay: null });
    vi.mocked(host.pickCodeFolder).mockResolvedValueOnce({ ok: false, cancelled: true });
    render(<ProjectRepositories project={project} connections={[]} />);
    const dialog = await openDialog(user);

    await addUrl(user, dialog, 'https://github.com/octocat/Hello-World.git');

    await waitFor(() => expect(host.pickCodeFolder).toHaveBeenCalledTimes(1));
    expect(codingApi.cloneResource).not.toHaveBeenCalled();
    expect(within(dialog).queryByRole('alert')).toBeNull();
    expect(within(dialog).queryByRole('button', { name: /^Hello-World\b/ })).toBeNull();
  });

  it("saves an unsaved Extra folders list with the dialog's Save changes first, and stays open when the list is refused", async () => {
    const user = userEvent.setup({ delay: null });
    listKindPicks.mockResolvedValue([]);
    const route = 'http://sidecar.test' + FACTORY_PROJECT_EXTRA_FOLDERS_PATH.replace('{project_id}', project.id);
    const notes = '/work/factory-notes';
    const prompts = '/work/factory-prompts';
    const puts = [];
    let reply = () => Response.json({ detail: { code: 'folder_missing', folder: prompts } }, { status: 422 });
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      if (String(input) !== route) throw new Error(`Unexpected ${input}`);
      if ((init?.method ?? 'GET') === 'GET') return Response.json({ project_id: project.id, folders: [notes, prompts] });
      puts.push(JSON.parse(String(init.body)));
      return reply();
    });
    try {
      render(<ProjectRepositories project={project} connections={[]} onOpenProjectKinds={vi.fn()} />);
      const dialog = await openDialog(user);
      await user.click(await within(dialog).findByRole('button', { name: /^Remove .*factory-notes$/ }));

      await user.click(within(dialog).getByRole('button', { name: 'Save changes' }));
      expect(await within(within(dialog).getByRole('group', { name: 'Extra folders' })).findByRole('alert')).toBeVisible();
      expect(puts).toEqual([{ folders: [prompts] }]);
      expect(screen.getByRole('dialog')).toBe(dialog);
      expect(codingApi.updateProject).not.toHaveBeenCalled();

      reply = () => Response.json({ project_id: project.id, folders: [prompts] });
      await user.click(within(dialog).getByRole('button', { name: 'Save changes' }));
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      expect(puts).toEqual([{ folders: [prompts] }, { folders: [prompts] }]);
      expect(codingApi.updateProject).toHaveBeenCalledTimes(1);
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("saves a changed Shared context switch with the dialog's Save changes, after the repositories, and clears it on Cancel", async () => {
    const user = userEvent.setup({ delay: null });
    listKindPicks.mockResolvedValue([]);
    vi.mocked(saveSharedContext).mockClear();
    render(<ProjectRepositories project={project} connections={[]} onOpenProjectKinds={vi.fn()} />);
    let dialog = await openDialog(user);
    let shared = await within(dialog).findByRole('switch', { name: 'Shared context' });
    await waitFor(() => expect(shared).not.toHaveAttribute('aria-disabled', 'true'));
    await user.click(shared);
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    dialog = await openDialog(user);
    shared = await within(dialog).findByRole('switch', { name: 'Shared context' });
    await waitFor(() => expect(shared).not.toHaveAttribute('aria-disabled', 'true'));
    expect(shared).not.toBeChecked();
    await user.click(shared);
    await user.click(within(dialog).getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(codingApi.updateProject).toHaveBeenCalledTimes(1);
    expect(saveSharedContext).toHaveBeenCalledExactlyOnceWith({ projectId: project.id, enabled: true });
    expect(codingApi.updateProject.mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(saveSharedContext).mock.invocationCallOrder[0]);
  });

  /* A Library folder's Save can't be undone, so only the row's own Save
     saves a picked folder. */
  it("saves the repositories with the dialog's Save changes but stays open while a picked Library folder is unsaved, and Esc closes only the folder's Save dialog", async () => {
    const user = userEvent.setup({ delay: null });
    listKindPicks.mockResolvedValue([]);
    const extraRoute = 'http://sidecar.test' + FACTORY_PROJECT_EXTRA_FOLDERS_PATH.replace('{project_id}', project.id);
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      if (String(input) !== extraRoute) throw new Error(`Unexpected ${input}`);
      return Response.json({ project_id: project.id, folders: [] });
    });
    codingApi.project.mockImplementation(async () => ({ id: 'p1', resources: stored, settings_revision: 'r1' }));
    let revision = 1;
    codingApi.updateProject.mockImplementation(async (_id, body) => {
      stored = body.resources;
      return { id: 'p1', resources: stored, settings_revision: `r${++revision}` };
    });
    vi.mocked(host.pickCodeFolder).mockResolvedValueOnce({ ok: true, path: '/work/notes' });
    try {
      render(<ProjectRepositories project={project} connections={[]} onOpenProjectKinds={vi.fn()} />);
      const dialog = await openDialog(user);
      await user.click(await within(dialog).findByRole('button', { name: 'Change folder… · Library folder' }));
      expect(await within(dialog).findByText('/work/notes')).toBeVisible();

      await user.click(within(dialog).getByRole('button', { name: 'Save changes' }));
      expect(await within(dialog).findByText('This folder isn’t saved yet. Save it with the button beside it, or close the dialog to drop it.')).toBeVisible();
      expect(screen.getByRole('dialog')).toBe(dialog);
      expect(codingApi.updateProject).toHaveBeenCalledTimes(1);
      expect(codingApi.updateProject.mock.calls[0][1]).toMatchObject({ expected_settings_revision: 'r1' });

      await user.click(within(dialog).getByRole('button', { name: 'Save changes' }));
      await waitFor(() => expect(codingApi.updateProject).toHaveBeenCalledTimes(2));
      expect(codingApi.updateProject.mock.calls[1][1], 'the next Save checks against the revision this one saved')
        .toMatchObject({ expected_settings_revision: 'r2' });
      expect(screen.getByRole('dialog')).toBe(dialog);
      expect(within(dialog).queryByText('Project settings changed', { exact: false })).toBeNull();

      await user.click(within(dialog).getByRole('button', { name: 'Save folder… · Library folder' }));
      expect(await screen.findByRole('dialog', { name: 'Save this Library folder?' })).toBeVisible();
      await user.keyboard('{Escape}');
      await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Save this Library folder?' })).toBeNull());
      expect(screen.getByRole('dialog'), 'Project settings stays open').toBe(dialog);
      expect(within(dialog).getByText('/work/notes')).toBeVisible();
      expect(fetchSpy.mock.calls.map(([, init]) => init?.method ?? 'GET').filter((method) => method !== 'GET')).toEqual([]);
    } finally {
      fetchSpy.mockRestore();
    }
  });

  /* Save changes stays off while the Library folder row shows an overlap
     refusal for its pick, and turns back on with a change that may clear
     it. */
  describe('while the Library folder row shows an overlap refusal', () => {
    const OVERLAP = 'This folder overlaps /work/docs, one of this project’s repositories with no remote, where its agents edit files '
      + 'without asking. Remove it from this project’s repositories in this dialog, or pick a folder outside it.';
    const overlap = {
      error: 'library_folder_project_folder', project_name: 'alpha', folder: '/work/docs', folder_kind: 'repository', this_project: true,
    };
    beforeEach(() => {
      listKindPicks.mockResolvedValue([]);
      stored = [repository('api', { local_path: '/work/api' }), repository('docs', { source_url: null, local_path: '/work/docs' })];
      const extraRoute = 'http://sidecar.test' + FACTORY_PROJECT_EXTRA_FOLDERS_PATH.replace('{project_id}', project.id);
      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
        if (String(input) !== extraRoute) throw new Error(`Unexpected ${input}`);
        return Response.json({ project_id: project.id, folders: [] });
      });
      return () => {
        fetchSpy.mockRestore();
        vi.mocked(planLibraryFolder).mockReset().mockResolvedValue({ project_page_files: [] });
      };
    });

    /* Opens the dialog, picks a folder inside the repository at /work/docs
       and asks to save it, which the plan refuses with `refusal`. */
    async function refuse(user, refusal, line) {
      vi.mocked(planLibraryFolder).mockRejectedValueOnce(new LibraryFolderError({ kind: 'refused', refusal }));
      vi.mocked(host.pickCodeFolder).mockResolvedValueOnce({ ok: true, path: '/work/docs/notes' });
      render(<ProjectRepositories project={project} connections={[]} onOpenProjectKinds={vi.fn()} />);
      const dialog = await openDialog(user);
      await user.click(await within(dialog).findByRole('button', { name: 'Change folder… · Library folder' }));
      expect(within(dialog).getByRole('button', { name: 'Save changes' })).toBeEnabled();
      await user.click(within(dialog).getByRole('button', { name: 'Save folder… · Library folder' }));
      expect(await within(dialog).findByText(line)).toBeVisible();
      return dialog;
    }

    it('turns Save changes off, and back on when another folder is picked', async () => {
      const user = userEvent.setup({ delay: null });
      const dialog = await refuse(user, overlap, OVERLAP);
      await waitFor(() => expect(within(dialog).getByRole('button', { name: 'Save changes' })).toBeDisabled());
      vi.mocked(host.pickCodeFolder).mockResolvedValueOnce({ ok: true, path: '/work/elsewhere' });
      await user.click(within(dialog).getByRole('button', { name: 'Change folder… · Library folder' }));
      expect(await within(dialog).findByText('/work/elsewhere')).toBeVisible();
      await waitFor(() => expect(within(dialog).getByRole('button', { name: 'Save changes' })).toBeEnabled());
    });

    it('turns Save changes back on when the dialog closes, which drops the pick, and opens again', async () => {
      const user = userEvent.setup({ delay: null });
      const dialog = await refuse(user, overlap, OVERLAP);
      await waitFor(() => expect(within(dialog).getByRole('button', { name: 'Save changes' })).toBeDisabled());
      await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      const again = await openDialog(user);
      expect(await within(again).findByRole('button', { name: 'Change folder… · Library folder' })).toBeVisible();
      expect(within(again).queryByText(OVERLAP)).toBeNull();
      await waitFor(() => expect(within(again).getByRole('button', { name: 'Save changes' })).toBeEnabled());
    });

    it("turns Save changes back on when the project's repositories change in the dialog, so the change can be saved", async () => {
      const user = userEvent.setup({ delay: null });
      const dialog = await refuse(user, overlap, OVERLAP);
      await waitFor(() => expect(within(dialog).getByRole('button', { name: 'Save changes' })).toBeDisabled());
      await user.click(within(dialog).getByRole('button', { name: 'Remove docs' }));
      expect(within(dialog).getByRole('button', { name: 'Save changes' })).toBeEnabled();
      expect(within(dialog).getByText(OVERLAP), 'the row keeps its line until the next Save folder…').toBeVisible();
    });

    it('leaves Save changes on for a refusal that is not an overlap', async () => {
      const user = userEvent.setup({ delay: null });
      const dialog = await refuse(user, { error: 'library_folder_unreadable' },
        'Cowork can’t open this folder. Check that Cowork may read it, or pick another folder.');
      /* Lets the row's report reach the dialog, as an overlap's does. */
      await act(async () => {});
      expect(within(dialog).getByRole('button', { name: 'Save changes' })).toBeEnabled();
    });
  });

  it('holds Cancel, Escape and the kinds editor while a clone runs, and lets them go once it lands', async () => {
    const user = userEvent.setup({ delay: null });
    listKindPicks.mockResolvedValueOnce([]);
    const clone = deferClone();
    render(<ProjectRepositories project={project} connections={[]} onOpenProjectKinds={vi.fn()} />);
    const dialog = await openDialog(user);
    const kinds = await within(dialog).findByRole('button', { name: 'Edit for this project' });

    await addUrl(user, dialog, HELLO_WORLD);
    expect(await within(dialog).findByText('Cloning Hello-World…')).toBeVisible();
    expect(within(dialog).getByRole('button', { name: 'Cancel' })).toBeDisabled();
    expect(kinds).toBeDisabled();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.getByRole('dialog')).toBe(dialog);

    await act(async () => clone.finish());
    expect(within(dialog).getByRole('button', { name: 'Cancel' })).toBeEnabled();
    expect(kinds).toBeEnabled();
    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(codingApi.updateProject).not.toHaveBeenCalled();
  });

  it('keeps edits made after the dialog came back when a clone started before it was suspended lands', async () => {
    const user = userEvent.setup({ delay: null });
    stored = [repository('api')];
    const clone = deferClone();
    const pane = (suspended) => <ProjectRepositories project={project} connections={[]} suspended={suspended} />;
    const { rerender } = render(pane(false));
    const dialog = await openDialog(user);
    await addUrl(user, dialog, HELLO_WORLD);
    expect(await within(dialog).findByText('Cloning Hello-World…')).toBeVisible();

    rerender(pane(true));
    expect(screen.queryByRole('dialog')).toBeNull();
    rerender(pane(false));
    const returned = await screen.findByRole('dialog');
    await setBranch(user, returned, 'api', 'staging');
    await act(async () => clone.finish());
    await user.click(within(returned).getByRole('button', { name: 'Save changes' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(codingApi.updateProject.mock.calls[0][1].resources).toEqual([
      expect.objectContaining({ name: 'api', default_branch: 'staging' }),
      expect.objectContaining({ name: 'Hello-World', local_path: `${PICKED}/Hello-World`, default_branch: 'master' }),
    ]);
  });

  it('starts one folder pick and one clone for a double click', async () => {
    const user = userEvent.setup({ delay: null });
    let pick;
    vi.mocked(host.pickCodeFolder).mockImplementationOnce(() => new Promise((resolve) => { pick = resolve; }));
    render(<ProjectRepositories project={project} connections={[]} />);
    const dialog = await openDialog(user);
    await user.click(within(dialog).getByRole('button', { name: /^Clone a repository/ }));
    await user.type(within(dialog).getByRole('textbox', { name: 'Git repository URL' }), HELLO_WORLD);
    const add = within(dialog).getByRole('button', { name: 'Add' });

    // Both clicks land before React renders the first one's held state.
    act(() => { add.click(); add.click(); });
    expect(host.pickCodeFolder).toHaveBeenCalledTimes(1);
    expect(add).toBeDisabled();
    await act(async () => pick({ ok: true, path: PICKED }));

    expect(await within(dialog).findByRole('button', { name: /^Hello-World\b/ })).toBeInTheDocument();
    expect(codingApi.cloneResource).toHaveBeenCalledTimes(1);
    expect(host.pickCodeFolder).toHaveBeenCalledTimes(1);
  });

  it('stops a running clone, says so without an error, and adds no row', async () => {
    const user = userEvent.setup({ delay: null });
    const clone = deferClone();
    codingApi.stopClone.mockImplementationOnce(async () => {
      clone.fail(Object.assign(new Error('Stopped cloning Hello-World.'), { status: 409 }));
      return { stopped: true };
    });
    render(<ProjectRepositories project={project} connections={[]} />);
    const dialog = await openDialog(user);
    await addUrl(user, dialog, HELLO_WORLD);
    expect(await within(dialog).findByText('Cloning Hello-World…')).toBeVisible();

    await user.click(within(dialog).getByRole('button', { name: 'Stop' }));

    expect(codingApi.stopClone).toHaveBeenCalledExactlyOnceWith(codingApi.cloneResource.mock.calls[0][0].id);
    expect(await within(dialog).findByText('Stopped cloning Hello-World.')).toBeVisible();
    expect(within(dialog).queryByRole('alert')).toBeNull();
    expect(within(dialog).queryByText('Cloning Hello-World…')).toBeNull();
    expect(within(dialog).queryByRole('button', { name: 'Stop' })).toBeNull();
    expect(within(dialog).queryByRole('button', { name: /^Hello-World\b/ })).toBeNull();
    expect(within(dialog).getByRole('button', { name: 'Cancel' })).toBeEnabled();
  });

  it("shows a clone's own failure when the stop finds nothing running", async () => {
    const user = userEvent.setup({ delay: null });
    const clone = deferClone();
    codingApi.stopClone.mockResolvedValueOnce({ stopped: false });
    render(<ProjectRepositories project={project} connections={[]} />);
    const dialog = await openDialog(user);
    await addUrl(user, dialog, HELLO_WORLD);
    await user.click(await within(dialog).findByRole('button', { name: 'Stop' }));
    await waitFor(() => expect(within(dialog).getByRole('button', { name: 'Stop' })).toBeEnabled());

    await act(async () => clone.fail(new Error('Could not clone Hello-World: fatal: repository not found')));

    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Could not clone Hello-World: fatal: repository not found');
    expect(within(dialog).queryByText('Stopped cloning Hello-World.')).toBeNull();
  });

  it.each([
    ['keeps the base branch the row has', 'develop', 'develop'],
    ["takes the clone's branch for a row with none", null, 'main'],
  ])('clones a URL that matches a listed row with no checkout into that row, through its account, and %s', async (_case, branch, saved) => {
    const user = userEvent.setup({ delay: null });
    const row = repository('api', {
      default_branch: branch, provider: 'github', repository: 'acme/api', connector_name: 'work', use_connector_for_clone: true,
      commands: [{ id: 'api-setup', phase: 'setup', label: 'Set up', argv: ['npm', 'ci'] }],
    });
    stored = [row];
    codingApi.cloneResource.mockImplementationOnce(async (body) => ({ ...cloned(body), computer_id: 'this-mac' }));
    render(<ProjectRepositories project={project} connections={[]} />);
    const dialog = await openDialog(user);

    await addUrl(user, dialog, 'git@github.com:Acme/api.git');

    await waitFor(() => expect(within(dialog).getByRole('button', { name: 'Save changes' })).toBeEnabled());
    expect(codingApi.cloneResource).toHaveBeenCalledExactlyOnceWith({
      id: expect.stringMatching(/^api-/), source_url: 'git@github.com:Acme/api.git', parent_path: PICKED, connector_name: 'work',
    });
    expect(within(dialog).getAllByRole('button', { name: /^api\b/ })).toHaveLength(1);
    await user.click(within(dialog).getByRole('button', { name: 'Save changes' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(codingApi.updateProject.mock.calls[0][1].resources).toEqual([
      { ...row, local_path: `${PICKED}/api`, computer_id: 'this-mac', default_branch: saved },
    ]);
  });

  it('refuses a URL of a listed repository that already has a checkout, and clones nothing', async () => {
    const user = userEvent.setup({ delay: null });
    stored = [repository('api', { local_path: '/work/api' })];
    render(<ProjectRepositories project={project} connections={[]} />);
    const dialog = await openDialog(user);

    await addUrl(user, dialog, 'ssh://git@github.com:22/acme/api.git');

    expect(await within(dialog).findByText('That repository is already in this project.')).toBeVisible();
    expect(host.pickCodeFolder).not.toHaveBeenCalled();
    expect(codingApi.cloneResource).not.toHaveBeenCalled();
    expect(within(dialog).getAllByRole('button', { name: /^api\b/ })).toHaveLength(1);
  });

  it.each([
    ['Add folder', async (user, dialog) => user.click(within(dialog).getByRole('button', { name: 'Add folder' }))],
    ['a clone', async (user, dialog) => addUrl(user, dialog, HELLO_WORLD)],
  ])('shows why the folder dialog failed to open for %s, and lets the user try again', async (_case, add) => {
    const user = userEvent.setup({ delay: null });
    stored = [repository('api')];
    vi.mocked(host.pickCodeFolder).mockRejectedValueOnce(new Error('ipc channel closed'));
    render(<ProjectRepositories project={project} connections={[]} />);
    const dialog = await openDialog(user);

    await add(user, dialog);

    expect(await within(dialog).findByRole('alert')).toHaveTextContent('ipc channel closed');
    expect(codingApi.cloneResource).not.toHaveBeenCalled();
    expect(codingApi.resolveLocalResource).not.toHaveBeenCalled();
    expect(within(dialog).getByRole('button', { name: 'Add folder' })).toBeEnabled();
    expect(within(dialog).getByRole('button', { name: 'Cancel' })).toBeEnabled();
  });

  it("fills a listed URL row with the checkout of that repository and adds none", async () => {
    const user = userEvent.setup({ delay: null });
    stored = [repository('api')];
    vi.mocked(host.pickCodeFolder).mockResolvedValueOnce({ ok: true, path: '/work/api' });
    codingApi.resolveLocalResource.mockResolvedValueOnce({
      kind: 'repository', id: 'api-9f8e7d6c', name: 'api', source_url: 'git@github.com:Acme/api.git', local_path: '/work/api',
      computer_id: null, default_branch: null, checkout_strategy: 'worktree', commands: [],
    });
    render(<ProjectRepositories project={project} connections={[]} />);
    const dialog = await openDialog(user);

    await user.click(within(dialog).getByRole('button', { name: 'Add folder' }));
    await waitFor(() => expect(codingApi.resolveLocalResource).toHaveBeenCalledTimes(1));
    expect(within(dialog).getAllByRole('button', { name: /^api\b/ })).toHaveLength(1);
    await openRow(user, dialog, 'api');
    expect(within(dialog).getByText('/work/api')).toBeVisible();
    await user.click(within(dialog).getByRole('button', { name: 'Save changes' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(codingApi.updateProject.mock.calls[0][1].resources).toEqual([
      { ...repository('api'), local_path: '/work/api', computer_id: null },
    ]);
  });

  it.each([
    ['the same folder', '/work/api', 'That resource is already in this project.'],
    ['another checkout', '/elsewhere/api', 'That repository is already in this project.'],
  ])('refuses %s of a repository that already has a checkout and adds no row', async (_case, path, message) => {
    const user = userEvent.setup({ delay: null });
    stored = [{ ...repository('api'), local_path: '/work/api' }];
    vi.mocked(host.pickCodeFolder).mockResolvedValueOnce({ ok: true, path });
    codingApi.resolveLocalResource.mockResolvedValueOnce({
      kind: 'repository', id: 'api-9f8e7d6c', name: 'api', source_url: 'git@github.com:Acme/api.git', local_path: path,
      computer_id: null, default_branch: null, checkout_strategy: 'worktree', commands: [],
    });
    render(<ProjectRepositories project={project} connections={[]} />);
    const dialog = await openDialog(user);

    await user.click(within(dialog).getByRole('button', { name: 'Add folder' }));
    expect(await within(dialog).findByText(message)).toBeVisible();
    expect(within(dialog).getAllByRole('button', { name: /^api\b/ })).toHaveLength(1);
  });

  it.each([
    ['online', 'Only Build machine'],
    ['offline', 'Build machine offline'],
    ['unknown', 'Only remote-workstation'],
  ])('identifies the folder’s recorded computer when the inventory is %s', async (status, label) => {
    const user = userEvent.setup({ delay: null });
    stored = [{ kind: 'local_folder', id: 'notes', name: 'Notes', path: '/remote/notes', computer_id: 'remote-workstation', commands: [] }];
    if (status === 'unknown') codingApi.computers.mockRejectedValue(new Error('Inventory unavailable'));
    else codingApi.computers.mockResolvedValue({ items: [{ id: 'remote-workstation', name: 'Build machine', status }] });
    render(<ProjectRepositories project={project} connections={[]} />);
    const dialog = await openDialog(user);
    expect(await within(dialog).findByText(label)).toBeVisible();
    expect(within(dialog).queryByText('Only this computer')).toBeNull();
    expect(within(dialog).getByRole('button', { name: 'Save changes' })).toBeEnabled();
  });

  it.each([64, 65])('allows new resources when the persisted count of %i permits a replacement', async (count) => {
    const user = userEvent.setup({ delay: null });
    stored = Array.from({ length: count }, (_, i) => repository('repo-' + i));
    codingApi.project.mockImplementation(async () => ({ id: 'p1', resources: stored, max_project_resources: 64 }));
    render(<ProjectRepositories project={project} connections={[]} />);
    let dialog = await openDialog(user);
    for (let i = 63; i < count; i++) {
      await user.click(within(dialog).getByRole('button', { name: 'Remove repo-' + i }));
    }
    if (count > 64) {
      expect(within(dialog).getByRole('button', { name: 'Add repository' })).toBeDisabled();
      expect(within(dialog).getByRole('button', { name: 'Add folder' })).toBeDisabled();
      expect(within(dialog).getByText('Save your removals before adding another folder or repository.')).toBeVisible();
      await user.click(within(dialog).getByRole('button', { name: 'Save changes' }));
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      expect(stored).toHaveLength(63);
      dialog = await openDialog(user);
    }
    expect(within(dialog).getByRole('button', { name: 'Add repository' })).toBeEnabled();
    expect(within(dialog).getByRole('button', { name: 'Add folder' })).toBeEnabled();
  });

  it("keeps each row's id and clears only the changed branch’s remote pin", async () => {
    const user = userEvent.setup({ delay: null });
    stored = [repository('api', { default_branch_remote: 'upstream' }), repository('web', { default_branch_remote: 'origin' })];
    render(<ProjectRepositories project={project} connections={[]} />);
    const dialog = await openDialog(user);

    await setBranch(user, dialog, 'api', 'staging');
    await user.click(within(dialog).getByRole('button', { name: 'Save changes' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    const sent = codingApi.updateProject.mock.calls[0][1].resources;
    expect(sent.map((resource) => [resource.id, resource.default_branch, resource.default_branch_remote])).toEqual([
      ['api-1a2b3c4d', 'staging', null],
      ['web-1a2b3c4d', 'main', 'origin'],
    ]);
  });

  it('lets a local folder save with no base branch', async () => {
    const user = userEvent.setup({ delay: null });
    stored = [{ kind: 'local_folder', id: 'notes-1a2b3c4d', name: 'notes', path: '/work/notes', computer_id: 'local', commands: [] }];
    render(<ProjectRepositories project={project} connections={[]} />);
    const dialog = await openDialog(user);

    expect(within(dialog).getByRole('button', { name: 'Save changes' })).toBeEnabled();
    expect(within(dialog).queryByText(/Set a base branch/)).toBeNull();
  });

  it('names the row whose command does not parse, and sends nothing', async () => {
    const user = userEvent.setup({ delay: null });
    stored = [repository('api')];
    render(<ProjectRepositories project={project} connections={[]} />);
    const dialog = await openDialog(user);

    await openRow(user, dialog, 'api');
    await user.type(within(dialog).getByRole('textbox', { name: 'Setup command' }), 'npm "ci');
    await user.click(within(dialog).getByRole('button', { name: 'Save changes' }));

    expect(await within(dialog).findByRole('alert')).toHaveTextContent(/^api: /);
    expect(codingApi.updateProject).not.toHaveBeenCalled();
  });

  it("shows the server's refusal and keeps showing the stored rows on the card", async () => {
    const user = userEvent.setup({ delay: null });
    stored = [repository('api')];
    codingApi.updateProject.mockRejectedValue(new Error('A project holds at most 64 repositories and folders'));
    render(<ProjectRepositories project={project} connections={[]} />);
    const dialog = await openDialog(user);

    await setBranch(user, dialog, 'api', 'staging');
    await user.click(within(dialog).getByRole('button', { name: 'Save changes' }));

    expect(await within(dialog).findByRole('alert')).toHaveTextContent('A project holds at most 64 repositories and folders');
    expect(within(card()).getByText('main')).toBeInTheDocument();
    expect(within(card()).queryByText('staging')).toBeNull();
  });
});
