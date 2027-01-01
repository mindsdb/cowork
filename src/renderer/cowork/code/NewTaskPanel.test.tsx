import { carryToCode, codeDraftText, __resetModeSwitchDraftForTests } from '../lib/modeSwitchDraft';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ComponentProps } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { WorkItemPage } from './api';

type FolderPickResult = { ok: boolean; path?: string; cancelled?: boolean; reason?: string };

const {
  pickCodeFolder,
  getPathForFile,
  openExternal,
  codingModels,
  projectFolders,
  readSourceContext,
  inspectFolder,
  updateProject,
  searchWorkItems,
  skillLibrary,
} = vi.hoisted(() => ({
  pickCodeFolder: vi.fn<() => Promise<FolderPickResult>>(async () => ({ ok: true, path: 'C:\\Users\\Ian & Team\\plain folder' })),
  getPathForFile: vi.fn(() => 'C:\\Users\\Ian\\design.png'),
  openExternal: vi.fn(async () => {}),
  codingModels: vi.fn(async () => ({ items: ['mindshub_air', 'gpt-5.6-sol', 'fable', 'sonnet', 'gpt-codex'] })),
  projectFolders: vi.fn(),
  readSourceContext: vi.fn(),
  inspectFolder: vi.fn(),
  updateProject: vi.fn(),
  searchWorkItems: vi.fn<() => Promise<WorkItemPage>>(async () => ({ items: [], incomplete: false })),
  skillLibrary: vi.fn(async () => ({ sources: [], items: [] })),
}));

vi.mock('../../platform/host', () => ({
  // Console links read the signed-in account (useConsoleLink).
  getAccessToken: () => Promise.resolve(null),
  host: { pickCodeFolder, getPathForFile, openExternal },
  onMindsHubCredentialChanged: (listener: () => void) => {
    credentialListeners.add(listener);
    return () => credentialListeners.delete(listener);
  },
}));

const credentialListeners = vi.hoisted(() => new Set<() => void>());

vi.mock('../lib/skillsStore', () => ({ useSkills: () => ({ skills: [] }) }));

vi.mock('./api', () => ({
  projectResources: (value: { resources?: unknown[]; folders?: unknown[] }) => value.resources || value.folders || [],
  codingApi: {
    engines: vi.fn(async () => [{ id: 'codex', label: 'Codex', adapter_version: '1', available: true }]),
    models: codingModels,
    projectFolders,
    repositoryStatus: vi.fn(async () => ({ items: [
      { resource_id: 'cowork', local:true, available:true, branch:'staging', branches:['staging','main'], changes:['file.ts'], change_count:1, detail:'' },
      { resource_id: 'server', local:true, available:true, branch:'staging', branches:['staging','main'], changes:[], change_count:0, detail:'' },
    ] })),
    repositoryBranches: vi.fn(async () => ({ items: ['staging', 'main'] })),
    projectResources: vi.fn(async () => ({ items: [
      { resource: { kind: 'repository', id: 'cowork', name: 'cowork', source_url: 'https://github.com/mindsdb/cowork.git', checkout_strategy: 'worktree', commands: [] }, availability: { resource_id: 'cowork', status: 'available', eligible_computer_ids: ['local'], detail: '' } },
      { resource: { kind: 'repository', id: 'server', name: 'cowork-server', source_url: 'https://github.com/mindsdb/cowork-server.git', checkout_strategy: 'worktree', commands: [] }, availability: { resource_id: 'server', status: 'available', eligible_computer_ids: ['local'], detail: '' } },
    ] })),
    projectComputers: vi.fn(async () => ({ items: [{
      schema_version: 1, id: 'local', name: 'This computer', is_local: true, status: 'online', active_run_count: 0,
      last_seen_at: '2026-08-23T09:00:00Z',
      capabilities: { platform: 'windows', architecture: 'x64', runtime_version: '1', protocol_versions: ['1.0'], agent_engines: ['codex'], shells: ['powershell'], has_git: true, has_terminal: true, supports_local_folders: true, max_concurrent_runs: null },
    }] })),
    setupWindowsLocal: vi.fn(),
    setupWindowsSandboxForFolder: vi.fn(),
    initializeGit: vi.fn(),
    workspaceModes: vi.fn(async () => ({ supported: ['worktree'], default: 'worktree' })),
    computers: vi.fn(async () => ({ items: [{
      schema_version: 1, id: 'local', name: 'This computer', is_local: true, status: 'online', active_run_count: 0,
      last_seen_at: '2026-08-23T09:00:00Z',
      capabilities: { platform: 'windows', architecture: 'x64', runtime_version: '1', protocol_versions: ['1.0'], agent_engines: ['codex'], shells: ['powershell'], has_git: true, has_terminal: true, supports_local_folders: true, max_concurrent_runs: null },
    }] })),
    readSourceContext,
    updateProject,
    searchWorkItems,
    inspect: inspectFolder,
    skillLibrary,
  },
}));

import { NewTaskPanel } from './NewTaskPanel';
import { HubUsageContext } from '../lib/hubUsageContext';
import { codingApi } from './api';
import { useCodingCatalog } from './useCodingCatalog';

function CatalogTaskPanel({ source, ...props }: ComponentProps<typeof NewTaskPanel> & { source: string }) {
  const catalog = useCodingCatalog(source === 'shared');
  return <NewTaskPanel {...props} catalog={source === 'shared' ? catalog : undefined} />;
}

const models = [
  { id: 'mindshub_air', name: 'MindsHub Air' },
  { id: 'gpt-5.6-sol', name: 'GPT-5.6 Sol' },
  { id: 'gpt', name: 'GPT 5.6 Sol' },
  { id: 'fable', name: 'Claude Fable 5' },
  { id: 'sonnet', name: 'Claude Sonnet 5' },
  { id: 'gpt-codex', name: 'GPT 5.3 Codex' },
];

const modelMeta = {
  modelProviders: {
    mindshub_air: 'openai',
    'gpt-5.6-sol': 'openai',
    gpt: 'openai',
    fable: 'anthropic',
    sonnet: 'anthropic',
    'gpt-codex': 'openai',
  },
  modelFamilies: {
    mindshub_air: 'mindshub_air',
    'gpt-5.6-sol': 'gpt-5.6-sol',
    gpt: 'gpt',
    fable: 'fable',
    sonnet: 'sonnet',
    'gpt-codex': 'gpt-codex',
  },
  modelEnabled: { mindshub_air: true, 'gpt-5.6-sol': true, gpt: true, fable: false, sonnet: false, 'gpt-codex': false },
  // What the gateway advertised on 2026-09-03; mindshub_air offers no levels.
  modelEfforts: {
    'gpt-5.6-sol': { efforts: ['none', 'low', 'medium', 'high', 'xhigh', 'max'], default: 'medium' },
    gpt: { efforts: ['none', 'low', 'medium', 'high', 'xhigh', 'max'], default: 'medium' },
    fable: { efforts: ['low', 'medium', 'high', 'xhigh', 'max'], default: 'high' },
    sonnet: { efforts: ['low', 'medium', 'high', 'max'], default: 'high' },
    'gpt-codex': { efforts: ['low', 'medium', 'high', 'xhigh'], default: 'medium' },
  },
};

const project = {
  schema_version: 2,
  id: 'project-1',
  name: 'MindsHub',
  folders: [
    { id: 'cowork', name: 'cowork', path: 'C:\\work\\cowork', base_branch: 'staging', commands: [] },
    { id: 'server', name: 'cowork-server', path: 'C:\\work\\cowork-server', base_branch: 'staging', commands: [] },
  ],
  resources: [
    { kind: 'repository' as const, id: 'cowork', name: 'cowork', source_url: 'https://github.com/mindsdb/cowork.git', local_path: 'C:\\work\\cowork', computer_id: null, default_branch: 'staging', checkout_strategy: 'worktree' as const, commands: [] },
    { kind: 'repository' as const, id: 'server', name: 'cowork-server', source_url: 'https://github.com/mindsdb/cowork-server.git', local_path: 'C:\\work\\cowork-server', computer_id: null, default_branch: 'staging', checkout_strategy: 'worktree' as const, commands: [] },
  ],
  connections: [],
  environment: { variables: {}, port_names: ['PORT'] },
  default_engine_id: 'codex',
  default_model: 'gpt-5.6-sol',
  permission_mode: 'supervised' as const,
  created_at: '2026-08-23T09:00:00Z',
  updated_at: '2026-08-23T09:00:00Z',
};

const projectProps = {
  projects: [project],
  selectedProjectId: project.id,
  onProjectChange: vi.fn(),
  onOpenProjectSettings: vi.fn(),
};


describe('NewTaskPanel', () => {
  beforeEach(() => {
    localStorage.removeItem('mindshub-code:last-folder');
    localStorage.removeItem('mindshub-code:workspace-mode');
    vi.mocked(codingApi.initializeGit).mockReset();
    vi.mocked(codingApi.setupWindowsLocal).mockReset();
    vi.mocked(codingApi.setupWindowsSandboxForFolder).mockReset();
    vi.mocked(codingApi.workspaceModes).mockReset().mockResolvedValue({ supported: ['worktree'], default: 'worktree' });
    vi.mocked(codingApi.repositoryBranches).mockReset().mockResolvedValue({ items: ['staging', 'main'] });
    vi.mocked(codingApi.engines).mockResolvedValue([{ id: 'codex', label: 'Codex', adapter_version: '1', available: true }]);
    openExternal.mockClear();
    pickCodeFolder.mockReset();
    pickCodeFolder.mockResolvedValue({ ok: true, path: 'C:\\Users\\Ian & Team\\plain folder' });
    inspectFolder.mockReset();
    inspectFolder.mockImplementation(async (path: string) => ({
      path,
      exists: true,
      is_directory: true,
      is_git: false,
      dirty: false,
    }));
    codingModels.mockReset();
    codingModels.mockResolvedValue({ items: ['mindshub_air', 'gpt-5.6-sol', 'fable', 'sonnet', 'gpt-codex'] });
    projectFolders.mockResolvedValue({
      items: project.folders.map((folder) => ({
        folder,
        inspection: { path: folder.path, exists: true, is_directory: true, is_git: true, dirty: false },
        base_branch_available: true,
      })),
    });
    readSourceContext.mockReset();
    readSourceContext.mockImplementation(async (_id: string | null, body: { provider: 'github' | 'linear' | 'slack'; kind: string; url: string; connection_name?: string | null }) => ({
      ...body,
      title: 'Linked issue',
      external_id: 'mindsdb/cowork#42',
      body: 'Issue context',
    }));
    updateProject.mockReset();
    updateProject.mockImplementation(async (id: string, body: object) => ({ ...project, id, ...body }));
    searchWorkItems.mockReset();
    searchWorkItems.mockResolvedValue({ items: [], incomplete: false });
  });

  it('a submitted prompt is no longer available to carry into Cowork', async () => {
    __resetModeSwitchDraftForTests();
    try {
      const user = userEvent.setup();
      const create = vi.fn(async () => {});
      const { unmount } = render(<NewTaskPanel busy={false} error="" defaultEngineId="codex"
        defaultModel="gpt-5.6-sol" models={models} modelMeta={modelMeta} {...projectProps} onCreate={create} />);
      await user.type(screen.getByRole('textbox', { name: 'Coding task' }), 'Already submitted');
      const start = screen.getByRole('button', { name: /start task/i });
      await waitFor(() => expect(start).toBeEnabled());
      await user.click(start);
      await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
      unmount();
      expect(codeDraftText()).toBe('');
    } finally {
      __resetModeSwitchDraftForTests();
    }
  });

  it.each(['', 'Older Cowork draft'])('a round trip preserves Code edits with initial Cowork draft "%s"', async (initial) => {
    __resetModeSwitchDraftForTests();
    try {
      const user = userEvent.setup();
      let cowork = initial;
      const { unmount } = render(<NewTaskPanel busy={false} error="" defaultEngineId="codex"
        defaultModel="gpt-5.6-sol" models={models} modelMeta={modelMeta} {...projectProps} onCreate={vi.fn()} />);
      const prompt = screen.getByRole('textbox', { name: 'Coding task' });
      // Mirror App.jsx changeWorkspace while the panel stays mounted.
      const roundTrip = () => {
        const carried = codeDraftText();
        if (carried.trim() && !cowork.trim()) cowork = carried;
        act(() => { carryToCode(cowork); });
      };
      act(() => { carryToCode(cowork); });
      await user.type(prompt, ' plus first edit');
      const first = codeDraftText();
      expect(first).toContain('first edit');
      roundTrip();
      expect.soft(prompt).toHaveValue(first);
      await user.type(prompt, ' plus second edit');
      const second = codeDraftText();
      expect(second).toContain('second edit');
      roundTrip();
      expect.soft(prompt).toHaveValue(second);
      unmount();
    } finally {
      __resetModeSwitchDraftForTests();
    }
  });

  it.each([false, true])('recovers from missing Git without losing the draft (project: %s)', async (inProject) => {
    const user = userEvent.setup();
    const missing = { supported: [], default: null, worktree_unavailable_code: 'git_unavailable',
      worktree_unavailable_reason: 'Git is not installed', can_initialize_git: false };
    vi.mocked(codingApi.workspaceModes).mockResolvedValue(missing);
    vi.mocked(codingApi.initializeGit).mockResolvedValue({ supported: ['worktree'], default: 'worktree' });
    const onCreate = vi.fn(async () => {});
    render(<NewTaskPanel busy={false} error="" defaultEngineId="codex" defaultModel="gpt-5.6-sol"
      models={models} modelMeta={modelMeta} {...projectProps} selectedProjectId={inProject ? project.id : null} onCreate={onCreate} />);
    if (!inProject) await user.click(screen.getByRole('button', { name: 'Choose folder' }));
    const prompt = screen.getByRole('textbox', { name: 'Coding task' });
    await user.type(prompt, 'Create a README');
    expect(await screen.findByRole('button', { name: 'Install Git for Windows' })).toBeEnabled();
    expect(screen.getByRole('button', { name: /start task/i })).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Initialize Git' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Install Git for Windows' }));
    expect(openExternal).toHaveBeenCalledWith('https://git-scm.com/downloads/win');
    // A failed check keeps the known prerequisite; it must not use the
    // optimistic compatibility fallback for older servers.
    vi.mocked(codingApi.workspaceModes).mockRejectedValueOnce(new Error('Offline'));
    await user.click(screen.getByRole('button', { name: 'Check again' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not check for Git. Try again.');
    expect(screen.getByRole('button', { name: /start task/i })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Check again' }));
    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
    expect(screen.getByRole('button', { name: /start task/i })).toBeDisabled();
    vi.mocked(codingApi.workspaceModes).mockResolvedValue({ supported: [], default: null,
      worktree_unavailable_code: 'not_a_repository', can_initialize_git: true });
    await user.click(screen.getByRole('button', { name: 'Check again' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Install Git for Windows' })).not.toBeInTheDocument());
    expect(prompt).toHaveValue('Create a README');
    expect(onCreate).not.toHaveBeenCalled();
    expect(codingApi.initializeGit).not.toHaveBeenCalled();
    if (!inProject) await user.click(screen.getByRole('button', { name: 'Initialize Git' }));
    const start = await screen.findByRole('button', { name: inProject ? 'Initialize Git and start task' : /start task/i });
    await waitFor(() => expect(start).toBeEnabled());
    await user.click(start);
    await waitFor(() => expect(onCreate).toHaveBeenCalledTimes(1));
    expect(onCreate).toHaveBeenCalledWith(expect.objectContaining({ prompt: 'Create a README',
      ...(inProject ? { projectId: project.id } : { path: 'C:\\Users\\Ian & Team\\plain folder' }),
    }));
  });

  it('ignores a Git recheck for a folder that is no longer selected', async () => {
    const user = userEvent.setup();
    vi.mocked(codingApi.workspaceModes).mockResolvedValue({ supported: [], default: null,
      worktree_unavailable_code: 'git_unavailable' });
    render(<NewTaskPanel busy={false} error="" defaultEngineId="codex" defaultModel="gpt-5.6-sol"
      models={models} modelMeta={modelMeta} {...projectProps} selectedProjectId={null} onCreate={vi.fn(async () => {})} />);
    await user.click(screen.getByRole('button', { name: 'Choose folder' }));
    await user.type(screen.getByRole('textbox', { name: 'Coding task' }), 'Fix it');
    let complete!: (options: Awaited<ReturnType<typeof codingApi.workspaceModes>>) => void;
    vi.mocked(codingApi.workspaceModes).mockImplementationOnce(() => new Promise(resolve => { complete = resolve; }));
    await user.click(screen.getByRole('button', { name: 'Check again' }));
    expect(screen.getByRole('button', { name: 'Check again' })).toBeDisabled();
    vi.mocked(codingApi.workspaceModes).mockResolvedValue({ supported: ['worktree'], default: 'worktree' });
    pickCodeFolder.mockResolvedValue({ ok: true, path: '/another-repo' });
    await user.click(screen.getByRole('button', { name: /Change folder, currently/ }));
    await waitFor(() => expect(screen.getByRole('button', { name: /start task/i })).toBeEnabled());
    await act(async () => complete({ supported: [], default: null, worktree_unavailable_code: 'git_unavailable' }));
    expect(screen.getByRole('button', { name: /start task/i })).toBeEnabled();
    expect(screen.queryByRole('button', { name: 'Install Git for Windows' })).not.toBeInTheDocument();
  });

  it.each([false, true])('retries Windows setup without Git and starts Local only after consent (project %s)', async (inProject) => {
    const user = userEvent.setup();
    vi.mocked(codingApi.workspaceModes).mockResolvedValue({ supported: [], default: null,
      windows_local_setup: true, worktree_unavailable_code: 'git_unavailable' });
    vi.mocked(codingApi.setupWindowsLocal).mockRejectedValueOnce(new Error('cancelled'))
      .mockResolvedValueOnce({ supported: ['in_place'], default: 'in_place', windows_local_ready: true,
        worktree_unavailable_code: 'git_unavailable' });
    const onCreate = vi.fn(async () => {});
    render(<NewTaskPanel busy={false} error="" defaultEngineId="codex" defaultModel="gpt-5.6-sol"
      models={models} modelMeta={modelMeta} {...projectProps} projects={[{ ...project, resources: project.resources.slice(0, 1), folders: project.folders.slice(0, 1) }]} selectedProjectId={inProject ? project.id : null} onCreate={onCreate} />);
    if (!inProject) await user.click(screen.getByRole('button', { name: 'Choose folder' }));
    const setup = await screen.findByRole('button', { name: 'Set up Local' });
    expect(codingApi.setupWindowsLocal).not.toHaveBeenCalled();
    await user.type(screen.getByRole('textbox', { name: 'Coding task' }), 'Fix it');
    await user.click(setup);
    expect(await screen.findByText(/Windows sandbox setup failed/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /start task/i })).toBeDisabled();
    await user.click(setup);
    expect(await screen.findByText('Local · your folder')).toBeInTheDocument();
    expect(codingApi.setupWindowsLocal).toHaveBeenCalledWith(inProject ? undefined : 'C:\\Users\\Ian & Team\\plain folder', inProject ? project.id : undefined);
    expect(codingApi.initializeGit).not.toHaveBeenCalled();
    expect(onCreate).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: /start task/i }));
    await waitFor(() => expect(onCreate).toHaveBeenCalledWith(expect.objectContaining({ workspaceMode: 'in_place' })));
  });

  it('asks Windows for approval only after a click, and again only after another', async () => {
    const user = userEvent.setup();
    vi.mocked(codingApi.workspaceModes).mockResolvedValue({ supported: [], default: null, worktree_unavailable_code: 'windows_sandbox_setup' });
    vi.mocked(codingApi.setupWindowsSandboxForFolder).mockRejectedValueOnce(new Error('declined'))
      .mockResolvedValueOnce({ supported: ['worktree'], default: 'worktree' });
    render(<NewTaskPanel busy={false} error="" defaultEngineId="codex" defaultModel="gpt-5.6-sol"
      models={models} modelMeta={modelMeta} {...projectProps} selectedProjectId={project.id} onCreate={vi.fn(async () => {})} />);
    await user.type(screen.getByRole('textbox', { name: 'Coding task' }), 'Fix it');
    const setup = await screen.findByRole('button', { name: 'Set up sandbox' });
    expect(screen.getAllByText(/administrator/)[0]).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /start task/i })).toBeDisabled();
    expect(codingApi.setupWindowsSandboxForFolder).not.toHaveBeenCalled();
    await user.click(setup);
    expect(await screen.findByText(/Windows sandbox setup failed/)).toBeInTheDocument();
    expect(codingApi.setupWindowsSandboxForFolder).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole('button', { name: 'Set up sandbox' }));
    await waitFor(() => expect(screen.getByRole('button', { name: /start task/i })).toBeEnabled());
    expect(screen.queryByRole('button', { name: 'Set up sandbox' })).not.toBeInTheDocument();
  });

  it('shows Local for a plain folder, initializes Git on request, and explains the first commit', async () => {
    const user = userEvent.setup();
    vi.mocked(codingApi.workspaceModes).mockResolvedValue({ supported: ['in_place'], default: 'in_place',
      worktree_unavailable_reason: 'Initialize Git to use a Worktree', can_initialize_git: true });
    vi.mocked(codingApi.initializeGit).mockResolvedValue({ supported: ['in_place'], default: 'in_place',
      worktree_unavailable_reason: 'Make a first commit to use a Worktree', worktree_unavailable_code: 'no_commits',
      can_initialize_git: false });
    const onCreate = vi.fn(async () => {});
    render(<NewTaskPanel busy={false} error="" defaultEngineId="codex" defaultModel="gpt-5.6-sol"
      models={models} modelMeta={modelMeta} {...projectProps} selectedProjectId={null} onCreate={onCreate} />);
    await user.click(screen.getByRole('button', { name: 'Choose folder' }));
    await waitFor(() => expect(codingApi.workspaceModes).toHaveBeenCalledWith(null, undefined, 'C:\\Users\\Ian & Team\\plain folder'));
    expect(await screen.findByText('Local · your folder')).toBeInTheDocument();
    expect(screen.queryByRole('combobox', { name: 'Where the task works' })).not.toBeInTheDocument();
    expect(codingApi.initializeGit).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Initialize Git' }));
    expect(codingApi.initializeGit).toHaveBeenCalledWith('C:\\Users\\Ian & Team\\plain folder', undefined);
    // The coded reason is worded by the UI, so it follows the app's language.
    expect(await screen.findByText('This repository has no commits yet. Make a first commit to use a Worktree.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Initialize Git' })).not.toBeInTheDocument();
    await user.type(screen.getByRole('textbox', { name: 'Coding task' }), 'Fix it');
    await user.click(screen.getByRole('button', { name: /start task/i }));
    await waitFor(() => expect(onCreate).toHaveBeenCalledWith(expect.objectContaining({ workspaceMode: 'in_place' })));
  });

  it('blocks Start when no mode is possible and lets a failed Git initialization be retried', async () => {
    const user = userEvent.setup();
    vi.mocked(codingApi.workspaceModes).mockResolvedValue({ supported: [], default: null,
      worktree_unavailable_reason: 'Initialize Git to use a Worktree', can_initialize_git: true });
    vi.mocked(codingApi.initializeGit).mockRejectedValueOnce(new Error('Git is not installed'))
      .mockResolvedValue({ supported: [], default: null, worktree_unavailable_reason: 'Make a first commit to use a Worktree' });
    render(<NewTaskPanel busy={false} error="" defaultEngineId="codex" defaultModel="gpt-5.6-sol"
      models={models} modelMeta={modelMeta} {...projectProps} selectedProjectId={null} onCreate={vi.fn(async () => {})} />);
    await user.click(screen.getByRole('button', { name: 'Choose folder' }));
    await user.type(screen.getByRole('textbox', { name: 'Coding task' }), 'Fix it');
    expect(screen.getByRole('button', { name: /start task/i })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Initialize Git' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Git is not installed');
    await user.click(screen.getByRole('button', { name: 'Initialize Git' }));
    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
    expect(screen.getByRole('button', { name: /start task/i })).toBeDisabled();
  });

  it('does not apply an old Git initialization response to a newly selected folder', async () => {
    const user = userEvent.setup();
    const localOnly = { supported: ['in_place'] as const, default: 'in_place' as const, can_initialize_git: true,
      worktree_unavailable_reason: 'Initialize Git to use a Worktree' };
    vi.mocked(codingApi.workspaceModes).mockImplementation(async (_project, _computer, path) => path === '/another-repo'
      ? { supported: ['worktree', 'in_place'], default: 'worktree' }
      : { ...localOnly, supported: ['in_place'] });
    let complete!: (value: Awaited<ReturnType<typeof codingApi.initializeGit>>) => void;
    vi.mocked(codingApi.initializeGit).mockImplementation(() => new Promise(resolve => { complete = resolve; }));
    render(<NewTaskPanel busy={false} error="" defaultEngineId="codex" defaultModel="gpt-5.6-sol"
      models={models} modelMeta={modelMeta} {...projectProps} selectedProjectId={null} onCreate={vi.fn(async () => {})} />);
    await user.click(screen.getByRole('button', { name: 'Choose folder' }));
    await user.click(await screen.findByRole('button', { name: 'Initialize Git' }));
    pickCodeFolder.mockResolvedValueOnce({ ok: true, path: '/another-repo' });
    await user.click(screen.getByRole('button', { name: /Change folder, currently/ }));
    await waitFor(() => expect(screen.getByRole('combobox', { name: 'Where the task works' })).toHaveTextContent('Worktree'));
    await act(async () => complete({ supported: ['in_place'], default: 'in_place', can_initialize_git: false }));
    expect(screen.getByRole('combobox', { name: 'Where the task works' })).toHaveTextContent('Worktree');
    await user.click(screen.getByRole('button', { name: /Change folder, currently/ }));
    expect(await screen.findByRole('button', { name: 'Initialize Git' })).toBeEnabled();
  });

  it('waits for the folder modes before starting and preserves older-server compatibility', async () => {
    const user = userEvent.setup();
    let rejectModes!: (error: Error) => void;
    vi.mocked(codingApi.workspaceModes).mockImplementation(() => new Promise((_, reject) => { rejectModes = reject; }));
    const onCreate = vi.fn(async () => {});
    render(<NewTaskPanel busy={false} error="" defaultEngineId="codex" defaultModel="gpt-5.6-sol"
      models={models} modelMeta={modelMeta} {...projectProps} onCreate={onCreate} />);
    await user.type(screen.getByRole('textbox', { name: 'Coding task' }), 'Fix it');
    expect(screen.getByRole('button', { name: /start task/i })).toBeDisabled();
    await act(async () => rejectModes(new Error('Not found')));
    await waitFor(() => expect(screen.getByRole('button', { name: /start task/i })).toBeEnabled());
    await user.click(screen.getByRole('button', { name: /start task/i }));
    await waitFor(() => expect(onCreate).toHaveBeenCalled());
    expect(onCreate).toHaveBeenCalledWith(expect.not.objectContaining({ workspaceMode: expect.anything() }));
  });

  it.each([false, true])('initializes a project and submits the same prompt once (retry: %s)', async (retry) => {
    const user = userEvent.setup();
    vi.mocked(codingApi.workspaceModes).mockResolvedValue({ supported: [], default: null,
      worktree_unavailable_reason: 'Initialize Git to use a Worktree', worktree_unavailable_code: 'not_a_repository',
      worktree_unavailable_folder: 'MindsHub-analytics', can_initialize_git: true });
    vi.mocked(codingApi.initializeGit).mockResolvedValue({ supported: ['worktree'], default: 'worktree' });
    if (retry) vi.mocked(codingApi.initializeGit).mockRejectedValueOnce(new Error('Git is busy'));
    const onCreate = vi.fn(async () => {});
    render(<NewTaskPanel busy={false} error="" defaultEngineId="codex" defaultModel="gpt-5.6-sol"
      models={models} modelMeta={modelMeta} {...projectProps} onCreate={onCreate} />);
    const start = await screen.findByRole('button', { name: 'Initialize Git and start task' });
    expect(start).toBeDisabled();
    await user.type(screen.getByRole('textbox', { name: 'Coding task' }), 'Create a README for this project');
    await user.click(start);
    if (retry) {
      expect(await screen.findByText('Git is busy')).toBeInTheDocument();
      expect(onCreate).not.toHaveBeenCalled();
      expect(screen.getByRole('textbox', { name: 'Coding task' })).toHaveValue('Create a README for this project');
      await user.click(start);
    }
    expect(codingApi.initializeGit).toHaveBeenCalledWith(undefined, project.id);
    await waitFor(() => expect(onCreate).toHaveBeenCalledWith(expect.objectContaining({
      projectId: project.id, prompt: 'Create a README for this project',
    })));
    expect(onCreate).toHaveBeenCalledTimes(1);
  });

  it('drops a pending Git start when the user edits the prompt during setup', async () => {
    const user = userEvent.setup();
    vi.mocked(codingApi.workspaceModes).mockResolvedValue({
      supported: [], default: null, worktree_unavailable_code: 'no_commits', can_initialize_git: true,
    });
    let complete!: (value: Awaited<ReturnType<typeof codingApi.initializeGit>>) => void;
    vi.mocked(codingApi.initializeGit).mockImplementation(() => new Promise(resolve => { complete = resolve; }));
    const onCreate = vi.fn(async () => {});
    render(<NewTaskPanel busy={false} error="" defaultEngineId="codex" defaultModel="gpt-5.6-sol"
      models={models} modelMeta={modelMeta} {...projectProps} onCreate={onCreate} />);
    const input = screen.getByRole('textbox', { name: 'Coding task' });
    await user.type(input, 'First prompt');
    await user.click(await screen.findByRole('button', { name: 'Initialize Git and start task' }));
    await user.type(input, ' edited');
    await act(async () => complete({ supported: ['worktree'], default: 'worktree' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Start task' })).toBeEnabled());
    expect(onCreate).not.toHaveBeenCalled();
    expect(input).toHaveValue('First prompt edited');
  });

  it('sends the only usable mode when the project default is unavailable', async () => {
    const user = userEvent.setup();
    vi.mocked(codingApi.workspaceModes).mockResolvedValue({ supported: ['in_place'], default: 'in_place' });
    const localProject = { ...project, default_workspace_mode: 'worktree' as const };
    const onCreate = vi.fn(async () => {});
    render(<NewTaskPanel busy={false} error="" defaultEngineId="codex" defaultModel="gpt-5.6-sol"
      models={models} modelMeta={modelMeta} {...projectProps} projects={[localProject]} onCreate={onCreate} />);
    await user.type(screen.getByRole('textbox', { name: 'Coding task' }), 'Fix it');
    const start = screen.getByRole('button', { name: /start task/i });
    await waitFor(() => expect(start).toBeEnabled());
    await user.click(start);
    await waitFor(() => expect(onCreate).toHaveBeenCalledWith(expect.objectContaining({ workspaceMode: 'in_place' })));
  });

  it('Local ignores a missing isolated base branch', async () => {
    const user = userEvent.setup();
    vi.mocked(codingApi.workspaceModes).mockResolvedValue({ supported: ['worktree', 'in_place'], default: 'in_place' });
    projectFolders.mockResolvedValue({items: project.folders.map(folder => ({folder,
      inspection: {path: folder.path, exists:true, is_directory:true, is_git:true, dirty:false},
      base_branch_available:false,
    }))});
    const localProject = { ...project, default_workspace_mode: 'in_place' as const };
    render(<NewTaskPanel busy={false} error="" defaultEngineId="codex" defaultModel="gpt-5.6-sol"
      models={models} modelMeta={modelMeta} {...projectProps} projects={[localProject]} onCreate={vi.fn(async () => {})} />);
    await user.type(screen.getByRole('textbox', { name: 'Coding task' }), 'Fix it');
    await waitFor(() => expect(screen.getByRole('combobox', {name:'Where the task works'})).toHaveTextContent('Local'));
    const start = screen.getByRole('button', { name: /start task/i });
    await waitFor(() => expect(start).toBeEnabled());
    await user.click(screen.getByRole('combobox', { name: 'Where the task works' }));
    await user.click(screen.getByRole('option', { name: 'Worktree' }));
    await waitFor(() => expect(start).toBeDisabled());
  });
  it('starts a plan explicitly and preserves the selected build permissions', async () => {
    vi.mocked(codingApi.engines).mockResolvedValue([{ id: 'codex', label: 'Codex', adapter_version: '1', available: true, features: { planning: 'supported' } }]);
    const user = userEvent.setup();
    const onCreate = vi.fn(async () => {});
    render(<NewTaskPanel busy={false} error="" defaultEngineId="codex" defaultModel="gpt-5.6-sol" models={models} modelMeta={modelMeta} {...projectProps} onCreate={onCreate} />);
    await user.click(await screen.findByRole('button', { name: 'Add to prompt' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Plan mode' }));
    expect(screen.getByRole('button', { name: 'Turn plan mode off' })).toBeInTheDocument();
    await user.type(screen.getByRole('textbox', { name: 'Coding task' }), 'Plan a timer');
    await user.click(screen.getByRole('button', { name: 'Start planning' }));
    await waitFor(() => expect(onCreate).toHaveBeenCalledWith(expect.objectContaining({ prompt: 'Plan a timer', taskMode: 'plan', permissionMode: 'supervised' })));
  });

  it.each(['local', 'shared'])('offers MindsHub when the %s catalogue has no models, then starts once it is connected', async source => {
    codingModels.mockResolvedValue({ items: [] });
    const user = userEvent.setup();
    const onCreate = vi.fn(async () => {});
    const onConnectMindsHub = vi.fn(async () => {});
    render(<CatalogTaskPanel source={source} busy={false} error="" defaultEngineId="codex" defaultModel="gpt-5.6-sol"
      models={models} modelMeta={modelMeta} {...projectProps} onCreate={onCreate} onConnectMindsHub={onConnectMindsHub} />);
    await user.type(screen.getByRole('textbox', { name: 'Coding task' }), 'Build a calculator');

    expect(await screen.findByText('Code runs on MindsHub. Connect your MindsHub account to start a task.')).toBeInTheDocument();
    expect(screen.getByText('Connect MindsHub to start a task.')).toBeInTheDocument();
    expect(screen.queryByText('No coding models are available.')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /start task/i })).toBeDisabled();

    await user.click(screen.getByRole('button', { name: 'Connect MindsHub' }));
    expect(onConnectMindsHub).toHaveBeenCalledTimes(1);
    codingModels.mockResolvedValue({ items: ['mindshub_air', 'gpt-5.6-sol'] });
    act(() => credentialListeners.forEach((listener) => listener()));

    await waitFor(() => expect(screen.getByRole('button', { name: /start task/i })).toBeEnabled());
    expect(screen.queryByRole('button', { name: 'Connect MindsHub' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /start task/i }));
    expect(onCreate).toHaveBeenCalledWith(expect.objectContaining({ prompt: 'Build a calculator' }));
  });

  it('keeps the plain empty-catalogue message when there is no sign-in to offer', async () => {
    codingModels.mockResolvedValue({ items: [] });
    render(<NewTaskPanel busy={false} error="" defaultEngineId="codex" defaultModel="gpt-5.6-sol" models={models} modelMeta={modelMeta} {...projectProps} onCreate={vi.fn(async () => {})} />);
    expect(await screen.findByText('No coding models are available.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Connect MindsHub' })).not.toBeInTheDocument();
  });

  // ENG-5872: a $0 free-allowance org lists every coding model as "Needs credits".
  it('asks for credits, not a MindsHub connection, when every coding model is locked', async () => {
    codingModels.mockResolvedValue({ items: ['fable', 'sonnet'] });
    const onOpenBilling = vi.fn();
    render(<NewTaskPanel busy={false} error="" defaultEngineId="codex" defaultModel="gpt-5.6-sol" models={models} modelMeta={modelMeta} {...projectProps} onCreate={vi.fn(async () => {})} onConnectMindsHub={vi.fn(async () => {})} onOpenBilling={onOpenBilling} />);
    expect(await screen.findByText('Code needs credits. Add credits to start a task.')).toBeInTheDocument();
    expect(screen.queryByText('Code runs on MindsHub. Connect your MindsHub account to start a task.')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Connect MindsHub' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /start task/i })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Add credits' }));
    expect(onOpenBilling).toHaveBeenCalledWith('addFunds');
  });

  it.each([
    { lipActions: ['addFunds'], link: false },
    { lipActions: ['viewUsage'], link: true },
  ])('puts the usage callout above the composer, and keeps the billing link unless it offers the same step ($lipActions)', async ({ lipActions, link }) => {
    codingModels.mockResolvedValue({ items: ['fable', 'sonnet'] });
    render(<NewTaskPanel busy={false} error="" defaultEngineId="codex" defaultModel="gpt-5.6-sol" models={models} modelMeta={modelMeta} {...projectProps} onCreate={vi.fn(async () => {})} onConnectMindsHub={vi.fn(async () => {})} onOpenBilling={vi.fn()} lip={<div data-testid="usage-callout">Balance empty.</div>} lipActions={lipActions} />);
    expect(await screen.findByText('Code needs credits. Add credits to start a task.')).toBeInTheDocument();
    expect(screen.getByTestId('usage-callout').nextElementSibling).toHaveClass('code-start-composer');
    expect(!!screen.queryByRole('button', { name: 'Add credits' })).toBe(link);
  });

  it('asks for credits, not to choose a model, when the project default is locked and so is every other', async () => {
    codingModels.mockResolvedValue({ items: ['fable', 'sonnet'] });
    const lockedProject = { ...project, default_model: 'fable' };
    render(<NewTaskPanel busy={false} error="" defaultEngineId="codex" defaultModel="gpt-5.6-sol" models={models} modelMeta={modelMeta}
      projects={[lockedProject]} selectedProjectId={lockedProject.id} onProjectChange={vi.fn()} onOpenProjectSettings={vi.fn()}
      onCreate={vi.fn(async () => {})} onConnectMindsHub={vi.fn(async () => {})} />);
    expect(await screen.findByText('Code needs credits. Add credits to start a task.')).toBeInTheDocument();
    expect(screen.queryByText('Add credits or choose an available model.')).not.toBeInTheDocument();
  });

  it.each([
    { balanceUse: false, text: "You've reached your plan limit. Turn on balance use to start a task.", link: 'Turn on balance use', action: 'turnOnBalanceUse' },
    { balanceUse: null, text: 'Code needs credits. Add credits to start a task.', link: 'Add credits', action: 'addFunds' },
  ])('reads balance use $balanceUse from the plan when every coding model is past its window', async ({ balanceUse, text, link, action }) => {
    codingModels.mockResolvedValue({ items: ['fable', 'sonnet'] });
    const windowMeta = { ...modelMeta, modelDisabledReasons: { fable: 'window_allowance_exhausted' as const, sonnet: 'window_allowance_exhausted' as const } };
    const usage = { reachable: true, isBillingOwner: true, plan: { tier: 'plus', status: 'active', useBalanceBeyondPlan: balanceUse, windows: [] } };
    const onOpenBilling = vi.fn();
    render(
      <HubUsageContext.Provider value={{ usage, providerType: 'minds-cloud', refresh: () => {} } as never}>
        <NewTaskPanel busy={false} error="" defaultEngineId="codex" defaultModel="gpt-5.6-sol" models={models} modelMeta={windowMeta} {...projectProps} onCreate={vi.fn(async () => {})} onConnectMindsHub={vi.fn(async () => {})} onOpenBilling={onOpenBilling} />
      </HubUsageContext.Provider>,
    );
    expect(await screen.findByText(text)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Connect MindsHub' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: link }));
    expect(onOpenBilling).toHaveBeenCalledWith(action);
  });

  it.each([
    {
      name: 'a spent window with its pause time',
      reasons: { fable: 'window_allowance_exhausted' as const, sonnet: 'window_allowance_exhausted' as const },
      text: /^You've reached your plan limit\. Paused until .+\. Turn on balance use to start a task\.$/,
    },
    {
      name: 'models outside the plan',
      reasons: { fable: 'model_not_in_tier' as const, sonnet: 'model_not_in_tier' as const },
      text: /^Your plan doesn't include Code's models\. Turn on balance use to start a task\.$/,
    },
  ])('tells a plan owner with balance use off why: $name', async ({ reasons, text }) => {
    codingModels.mockResolvedValue({ items: ['fable', 'sonnet'] });
    const resetsAt = new Date(Date.now() + 26 * 3600_000).toISOString();
    const usage = {
      reachable: true, isBillingOwner: true, walletCanConsume: true,
      plan: { tier: 'plus', status: 'active', useBalanceBeyondPlan: false, windows: [{ window: '5h', percentUsed: 100, resetsAt }] },
    };
    const onOpenBilling = vi.fn();
    render(
      <HubUsageContext.Provider value={{ usage, providerType: 'minds-cloud', refresh: () => {} } as never}>
        <NewTaskPanel busy={false} error="" defaultEngineId="codex" defaultModel="gpt-5.6-sol" models={models} modelMeta={{ ...modelMeta, modelDisabledReasons: reasons }} {...projectProps} onCreate={vi.fn(async () => {})} onOpenBilling={onOpenBilling} />
      </HubUsageContext.Provider>,
    );
    expect(await screen.findByText(text)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Turn on balance use' }));
    expect(onOpenBilling).toHaveBeenCalledWith('turnOnBalanceUse');
  });

  it('shows the credits message without a link where the host offers no billing handler', async () => {
    codingModels.mockResolvedValue({ items: ['fable', 'sonnet'] });
    render(<NewTaskPanel busy={false} error="" defaultEngineId="codex" defaultModel="gpt-5.6-sol" models={models} modelMeta={modelMeta} {...projectProps} onCreate={vi.fn(async () => {})} />);
    expect(await screen.findByText('Code needs credits. Add credits to start a task.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add credits' })).not.toBeInTheDocument();
  });

  it('asks a plan member to get an owner to turn on balance use, with no link', async () => {
    codingModels.mockResolvedValue({ items: ['fable', 'sonnet'] });
    const windowMeta = { ...modelMeta, modelDisabledReasons: { fable: 'window_allowance_exhausted' as const, sonnet: 'window_allowance_exhausted' as const } };
    const resetsAt = new Date(Date.now() + 2 * 3600_000).toISOString();
    const usage = {
      reachable: true, isBillingOwner: false, walletCanConsume: true,
      plan: { tier: 'plus', status: 'active', useBalanceBeyondPlan: false, windows: [{ window: '5h', percentUsed: 100, resetsAt }] },
    };
    render(
      <HubUsageContext.Provider value={{ usage, providerType: 'minds-cloud', refresh: () => {} } as never}>
        <NewTaskPanel busy={false} error="" defaultEngineId="codex" defaultModel="gpt-5.6-sol" models={models} modelMeta={windowMeta} {...projectProps} onCreate={vi.fn(async () => {})} onOpenBilling={vi.fn()} />
      </HubUsageContext.Provider>,
    );
    expect(await screen.findByText(/^You've reached your plan limit\. Paused until .+\. Ask an owner of your organization to turn on balance use\.$/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Turn on balance use' })).not.toBeInTheDocument();
  });

  it('asks a member to get an admin to add funds when every coding model is locked', async () => {
    codingModels.mockResolvedValue({ items: ['fable', 'sonnet'] });
    const usage = { reachable: true, isBillingOwner: false, walletCanConsume: false };
    render(
      <HubUsageContext.Provider value={{ usage, providerType: 'minds-cloud', refresh: () => {} } as never}>
        <NewTaskPanel busy={false} error="" defaultEngineId="codex" defaultModel="gpt-5.6-sol" models={models} modelMeta={modelMeta} {...projectProps} onCreate={vi.fn(async () => {})} onConnectMindsHub={vi.fn(async () => {})} onOpenBilling={vi.fn()} />
      </HubUsageContext.Provider>,
    );
    expect(await screen.findByText('Code needs credits. Ask an admin of your organization to add funds to start a task.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Connect MindsHub' })).not.toBeInTheDocument();
    // A member can't add funds, so the line offers no link.
    expect(screen.queryByRole('button', { name: 'Add credits' })).not.toBeInTheDocument();
  });

  it('shows a catalogue failure as it is, not as a missing MindsHub connection', async () => {
    codingModels.mockRejectedValue(new Error('The model catalogue could not be read.'));
    render(<NewTaskPanel busy={false} error="" defaultEngineId="codex" defaultModel="gpt-5.6-sol" models={models} modelMeta={modelMeta} {...projectProps} onCreate={vi.fn(async () => {})} onConnectMindsHub={vi.fn(async () => {})} />);
    expect(await screen.findByText('The model catalogue could not be read.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Connect MindsHub' })).not.toBeInTheDocument();
  });

  it('offers to connect MindsHub when a task is refused for want of it', async () => {
    const user = userEvent.setup();
    let finish = () => {};
    const onConnectMindsHub = vi.fn(() => new Promise<void>((resolve) => { finish = resolve; }));
    render(<NewTaskPanel busy={false} error="MindsHub is not connected. Sign in or configure a MindsHub API key first." defaultEngineId="codex" defaultModel="gpt-5.6-sol" models={models} modelMeta={modelMeta} {...projectProps} onCreate={vi.fn(async () => {})} onConnectMindsHub={onConnectMindsHub} />);
    expect(screen.getByText('Code runs on MindsHub. Connect your MindsHub account to start a task.')).toBeInTheDocument();
    expect(screen.queryByText(/configure a MindsHub API key/)).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Connect MindsHub' }));

    expect(onConnectMindsHub).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: 'Connecting…' })).toBeDisabled();
    await act(async () => finish());
    expect(screen.getByRole('button', { name: 'Connect MindsHub' })).toBeEnabled();
  });

  it('shows the refusal as is when there is no sign-in to offer', () => {
    render(<NewTaskPanel busy={false} error="MindsHub is not connected. Sign in or configure a MindsHub API key first." defaultEngineId="codex" defaultModel="gpt-5.6-sol" models={models} modelMeta={modelMeta} {...projectProps} onCreate={vi.fn(async () => {})} />);
    expect(screen.getByText('MindsHub is not connected. Sign in or configure a MindsHub API key first.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Connect MindsHub' })).not.toBeInTheDocument();
  });

  it('does not offer MindsHub for an unrelated task failure', () => {
    render(<NewTaskPanel busy={false} error="The folder could not be read." defaultEngineId="codex" defaultModel="gpt-5.6-sol" models={models} modelMeta={modelMeta} {...projectProps} onCreate={vi.fn(async () => {})} onConnectMindsHub={vi.fn(async () => {})} />);
    expect(screen.getByText('The folder could not be read.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Connect MindsHub' })).not.toBeInTheDocument();
  });

  it('does not offer planning on a runtime that has not advertised it', async () => {
    const user = userEvent.setup();
    render(<NewTaskPanel busy={false} error="" defaultEngineId="codex" defaultModel="gpt-5.6-sol" models={models} modelMeta={modelMeta} {...projectProps} onCreate={vi.fn(async () => {})} />);
    await screen.findByRole('combobox', { name: 'Choose model' });
    await user.click(screen.getByRole('button', { name: 'Add to prompt' }));
    expect(screen.queryByRole('menuitem', { name: /Plan mode/ })).not.toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: 'Files and folders' })).toBeInTheDocument();
  });

  it.each(['local', 'shared'])('preserves explicit Plan mode through a %s credential refresh', async source => {
    const engines = [{ id: 'codex', label: 'Codex', adapter_version: '1', available: true, features: { planning: 'supported' as const } }];
    vi.mocked(codingApi.engines).mockResolvedValue(engines);
    const user = userEvent.setup();
    const onCreate = vi.fn(async () => {});
    render(<CatalogTaskPanel source={source} busy={false} error="" defaultEngineId="codex" defaultModel="gpt-5.6-sol"
      models={models} modelMeta={modelMeta} {...projectProps} onCreate={onCreate} />);
    await user.click(screen.getByRole('button', { name: 'Add to prompt' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Plan mode' }));
    const input = screen.getByRole('textbox', { name: 'Coding task' });
    await user.type(input, 'Plan without changing files');
    let resolve!: (value: typeof engines) => void;
    vi.mocked(codingApi.engines).mockReturnValueOnce(new Promise(done => { resolve = done; }));
    act(() => credentialListeners.forEach(listener => listener()));
    expect(screen.getByRole('button', { name: 'Turn plan mode off' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Start planning' })).toBeDisabled();
    fireEvent.keyDown(input, { key: 'Enter', metaKey: true });
    expect(onCreate).not.toHaveBeenCalled();
    expect(input).toHaveValue('Plan without changing files');
    await act(async () => { resolve(engines); });
    await waitFor(() => expect(screen.getByRole('button', { name: 'Start planning' })).toBeEnabled());
    await user.click(screen.getByRole('button', { name: 'Start planning' }));
    expect(onCreate).toHaveBeenCalledWith(expect.objectContaining({ taskMode: 'plan', prompt: 'Plan without changing files' }));
  });

  it('keeps Plan explicit when the refreshed engine no longer supports planning', async () => {
    vi.mocked(codingApi.engines).mockResolvedValueOnce([{ id: 'codex', label: 'Codex', adapter_version: '1', available: true, features: { planning: 'supported' } }]);
    const user = userEvent.setup();
    const onCreate = vi.fn(async () => {});
    render(<NewTaskPanel busy={false} error="" defaultEngineId="codex" defaultModel="gpt-5.6-sol"
      models={models} modelMeta={modelMeta} {...projectProps} onCreate={onCreate} />);
    await user.click(screen.getByRole('button', { name: 'Add to prompt' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Plan mode' }));
    const input = screen.getByRole('textbox', { name: 'Coding task' });
    await user.type(input, 'Keep my instructions');
    act(() => credentialListeners.forEach(listener => listener()));
    await screen.findByText('Plan mode is unavailable here. Turn it off or choose a computer that supports it.');
    expect(screen.getByRole('button', { name: 'Start planning' })).toBeDisabled();
    fireEvent.keyDown(input, { key: 'Enter', metaKey: true });
    expect(onCreate).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Turn plan mode off' }));
    await user.click(screen.getByRole('button', { name: 'Start task' }));
    expect(onCreate).toHaveBeenCalledWith(expect.objectContaining({ prompt: 'Keep my instructions' }));
  });

  it('invokes /plan locally without starting a task and can turn it back off', async () => {
    vi.mocked(codingApi.engines).mockResolvedValue([{ id: 'codex', label: 'Codex', adapter_version: '1', available: true, features: { planning: 'supported' } }]);
    const user = userEvent.setup();
    const onCreate = vi.fn<(input: unknown) => Promise<void>>(async () => {});
    render(<NewTaskPanel busy={false} error="" defaultEngineId="codex" defaultModel="gpt-5.6-sol" models={models} modelMeta={modelMeta} {...projectProps} onCreate={onCreate} />);
    const input = screen.getByRole('textbox', { name: 'Coding task' });
    await user.type(input, '/plan');
    await screen.findByRole('option', { name: /Plan mode/ });
    await user.keyboard('{Enter}');
    expect(input).toHaveValue('');
    expect(onCreate).not.toHaveBeenCalled();
    expect(screen.queryByRole('group', { name: 'Task approach' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Turn plan mode off' }));
    await user.type(input, 'Build a timer');
    await user.click(screen.getByRole('button', { name: 'Start task' }));
    await waitFor(() => expect(onCreate).toHaveBeenCalled());
    expect(onCreate.mock.calls[0][0]).not.toHaveProperty('taskMode');
  });

  it('defaults to GPT-5.6 Sol without exposing secondary folder access in task creation', async () => {
    render(
      <NewTaskPanel
        busy={false}
        error=""
        defaultEngineId="codex"
        defaultModel="gpt-5.6-sol"
        models={models}
        modelMeta={modelMeta}
        {...projectProps}
        onCreate={vi.fn(async () => {})}
      />,
    );

    expect(await screen.findByRole('combobox', { name: 'Choose model' })).toHaveTextContent('GPT-5.6 Sol');
    const agentPicker = screen.getByRole('combobox', { name: 'Coding agent' });
    const permissionPicker = screen.getByRole('combobox', { name: 'Coding permissions' });
    expect(agentPicker).toHaveTextContent('Codex');
    expect(permissionPicker).toHaveTextContent('Ask for approval');
    expect(agentPicker).not.toHaveTextContent('Agent:');
    expect(permissionPicker).not.toHaveTextContent('Coding permissions:');
    expect(screen.queryByRole('button', { name: 'Add folder' })).not.toBeInTheDocument();
    expect(screen.queryByText('Choose an available agent and model.')).not.toBeInTheDocument();
  });

  it('explains why a project default model cannot start a task', async () => {
    const user = userEvent.setup();
    const lockedProject = { ...project, default_model: 'fable' };
    render(
      <NewTaskPanel
        busy={false}
        error=""
        defaultEngineId="codex"
        defaultModel="gpt-5.6-sol"
        models={models}
        modelMeta={modelMeta}
        projects={[lockedProject]}
        selectedProjectId={lockedProject.id}
        onProjectChange={vi.fn()}
        onOpenProjectSettings={vi.fn()}
        onCreate={vi.fn(async () => {})}
      />,
    );

    await user.type(screen.getByRole('textbox', { name: 'Coding task' }), 'Build it');

    expect(await screen.findByText('Add credits or choose an available model.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /start task/i })).toBeDisabled();
  });

  it('asks a member who cannot add funds to get an admin to, or choose an available model', async () => {
    const user = userEvent.setup();
    const lockedProject = { ...project, default_model: 'fable' };
    const usage = { reachable: true, isBillingOwner: false, walletCanConsume: false };
    render(
      <HubUsageContext.Provider value={{ usage, providerType: 'minds-cloud', refresh: () => {} } as never}>
        <NewTaskPanel
          busy={false}
          error=""
          defaultEngineId="codex"
          defaultModel="gpt-5.6-sol"
          models={models}
          modelMeta={modelMeta}
          projects={[lockedProject]}
          selectedProjectId={lockedProject.id}
          onProjectChange={vi.fn()}
          onOpenProjectSettings={vi.fn()}
          onCreate={vi.fn(async () => {})}
        />
      </HubUsageContext.Provider>,
    );

    await user.type(screen.getByRole('textbox', { name: 'Coding task' }), 'Build it');

    expect(await screen.findByText('Ask an admin of your organization to add funds, or choose an available model.')).toBeInTheDocument();
    expect(screen.queryByText('Add credits or choose an available model.')).not.toBeInTheDocument();
  });

  it('says a spent budget stops a project default model, and never mentions credits', async () => {
    const user = userEvent.setup();
    const budgetProject = { ...project, default_model: 'fable' };
    render(
      <NewTaskPanel
        busy={false}
        error=""
        defaultEngineId="codex"
        defaultModel="gpt-5.6-sol"
        models={models}
        modelMeta={{ ...modelMeta, modelDisabledReasons: { fable: 'budget_exceeded' } }}
        projects={[budgetProject]}
        selectedProjectId={budgetProject.id}
        onProjectChange={vi.fn()}
        onOpenProjectSettings={vi.fn()}
        onCreate={vi.fn(async () => {})}
      />,
    );

    await user.type(screen.getByRole('textbox', { name: 'Coding task' }), 'Build it');

    expect(await screen.findByText("A budget covering this model is used up. Choose an available model or ask an administrator to raise it.")).toBeInTheDocument();
    expect(screen.queryByText('Add credits or choose an available model.')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /start task/i })).toBeDisabled();
  });

  it('says an admin restricted a project default model, and never mentions credits', async () => {
    const user = userEvent.setup();
    const restrictedProject = { ...project, default_model: 'fable' };
    render(
      <NewTaskPanel
        busy={false}
        error=""
        defaultEngineId="codex"
        defaultModel="gpt-5.6-sol"
        models={models}
        modelMeta={{ ...modelMeta, modelDisabledReasons: { fable: 'model_restricted' } }}
        projects={[restrictedProject]}
        selectedProjectId={restrictedProject.id}
        onProjectChange={vi.fn()}
        onOpenProjectSettings={vi.fn()}
        onCreate={vi.fn(async () => {})}
      />,
    );

    await user.type(screen.getByRole('textbox', { name: 'Coding task' }), 'Build it');

    expect(await screen.findByText('An admin restricted this model. Choose another model.')).toBeInTheDocument();
    expect(screen.queryByText('Add credits or choose an available model.')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /start task/i })).toBeDisabled();
  });

  it('skips a project default ZDR rules out and starts on an allowed model', async () => {
    const user = userEvent.setup();
    const zdrProject = { ...project, default_model: 'fable' };
    render(
      <NewTaskPanel
        busy={false}
        error=""
        defaultEngineId="codex"
        defaultModel="gpt-5.6-sol"
        models={models}
        modelMeta={{ ...modelMeta, modelDisabledReasons: { fable: 'zdr_restricted' } }}
        projects={[zdrProject]}
        selectedProjectId={zdrProject.id}
        onProjectChange={vi.fn()}
        onOpenProjectSettings={vi.fn()}
        onCreate={vi.fn(async () => {})}
      />,
    );

    await user.type(screen.getByRole('textbox', { name: 'Coding task' }), 'Build it');

    expect(screen.queryByText(
      'Zero data retention is on and this model is not ZDR-compliant. Choose another model.',
    )).not.toBeInTheDocument();
    expect(screen.queryByText('Add credits or choose an available model.')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /start task/i })).toBeEnabled();
  });

  it.each(['local', 'shared'])('preserves the draft, project, attachments, permissions and chosen model during %s catalogue refresh', async (source) => {
    const user = userEvent.setup();
    const onCreate = vi.fn(async () => {});
    const { container } = render(<CatalogTaskPanel source={source}
      busy={false} error="" defaultEngineId="codex" defaultModel="gpt-5.6-sol"
      models={models} modelMeta={modelMeta} {...projectProps} onCreate={onCreate}
    />);
    const prompt = screen.getByRole('textbox', { name: 'Coding task' });
    await user.type(prompt, 'Keep this task brief');
    await waitFor(() => expect(screen.getByRole('button', { name: /start task/i })).toBeEnabled());
    await user.click(screen.getByRole('combobox', { name: 'Choose model' }));
    await user.click(screen.getByRole('option', { name: /MindsHub Air/ }));
    await user.click(screen.getByRole('combobox', { name: 'Coding permissions' }));
    await user.click(screen.getByRole('option', { name: 'Full access' }));
    fireEvent.change(container.querySelector('input[type="file"]')!, {
      target: { files: [new File(['brief'], 'brief.md')] },
    });

    let settle!: (value: { items: string[] }) => void;
    codingModels.mockReturnValueOnce(new Promise((resolve) => { settle = resolve; }));
    act(() => credentialListeners.forEach((listener) => listener()));
    expect(screen.getByRole('button', { name: /start task/i })).toBeDisabled();
    expect(screen.getByRole('textbox', { name: 'Coding task' })).toBe(prompt);
    expect(prompt).toHaveValue('Keep this task brief');
    await act(async () => { settle({ items: ['mindshub_air', 'gpt-5.6-sol'] }); });
    expect(screen.getByRole('combobox', { name: 'Choose model' })).toHaveTextContent('MindsHub Air');
    expect(screen.getByRole('combobox', { name: 'Coding permissions' })).toHaveTextContent('Full access');
    await user.click(screen.getByRole('button', { name: /start task/i }));
    expect(onCreate).toHaveBeenCalledWith(expect.objectContaining({
      projectId: project.id, prompt: 'Keep this task brief', model: 'mindshub_air',
      permissionMode: 'full_access', attachments: [expect.objectContaining({ name: 'brief.md' })],
    }));
  });

  it.each(['local', 'shared'])('disables task submission on sign-out, then recovers the %s catalogue without losing the brief', async (source) => {
    const user = userEvent.setup();
    const onCreate = vi.fn(async () => {});
    render(<CatalogTaskPanel source={source} busy={false} error="" defaultEngineId="codex" defaultModel="gpt-5.6-sol"
      models={models} modelMeta={modelMeta} {...projectProps} onCreate={onCreate} />);
    await user.type(screen.getByRole('textbox', { name: 'Coding task' }), 'Build a calculator');
    await waitFor(() => expect(screen.getByRole('button', { name: /start task/i })).toBeEnabled());
    codingModels.mockRejectedValueOnce(new Error('Sign in to use coding models'));
    act(() => credentialListeners.forEach((listener) => listener()));
    await screen.findByText('Sign in to use coding models');
    expect(screen.getByRole('button', { name: /start task/i })).toBeDisabled();
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'Coding task' }), { key: 'Enter', metaKey: true });
    expect(onCreate).not.toHaveBeenCalled();
    act(() => credentialListeners.forEach((listener) => listener()));
    await waitFor(() => expect(screen.getByRole('button', { name: /start task/i })).toBeEnabled());
    expect(screen.queryByText('Sign in to use coding models')).not.toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Coding task' })).toHaveValue('Build a calculator');
  });

  it('shows the server sign-in mismatch detail when the model catalogue is rejected', async () => {
    const detail = 'Your sign-in does not match this server. Sign in again, or switch back to the environment you signed into.';
    codingModels.mockRejectedValueOnce(Object.assign(new Error(detail), { status: 401 }));
    render(
      <NewTaskPanel
        busy={false}
        error=""
        defaultEngineId="codex"
        defaultModel="gpt-5.6-sol"
        models={models}
        modelMeta={modelMeta}
        {...projectProps}
        onCreate={vi.fn(async () => {})}
      />,
    );

    expect(await screen.findByText(detail)).toBeInTheDocument();
    expect(screen.queryByText(/Coding request failed/)).not.toBeInTheDocument();
  });

  it('opens searchable skill and command discovery from slash on a new task', async () => {
    render(
      <NewTaskPanel
        busy={false}
        error=""
        defaultEngineId="codex"
        defaultModel="gpt-5.6-sol"
        models={models}
        modelMeta={modelMeta}
        {...projectProps}
        onCreate={vi.fn(async () => {})}
      />,
    );

    fireEvent.change(screen.getByRole('textbox', { name: 'Coding task' }), { target: { value: '/' } });
    expect(screen.getByRole('listbox', { name: 'Skills and commands' })).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Search skills and commands' })).toBeInTheDocument();
  });

  it('uses the Code Project model and permission defaults for a new task', async () => {
    const onCreate = vi.fn(async () => {});
    const configuredProject = { ...project, default_model: 'mindshub_air', permission_mode: 'workspace' as const };
    const user = userEvent.setup();
    render(
      <NewTaskPanel
        busy={false}
        error=""
        defaultEngineId="codex"
        defaultModel="sonnet"
        models={models}
        modelMeta={{ ...modelMeta, modelEnabled: { ...modelMeta.modelEnabled, fable: true } }}
        projects={[configuredProject]}
        selectedProjectId={configuredProject.id}
        onProjectChange={vi.fn()}
        onOpenProjectSettings={vi.fn()}
        onCreate={onCreate}
      />,
    );

    expect(await screen.findByRole('combobox', { name: 'Choose model' })).toHaveTextContent('MindsHub Air');
    await user.type(screen.getByRole('textbox', { name: 'Coding task' }), 'Use project defaults');
    await user.click(screen.getByRole('button', { name: /start task/i }));
    await waitFor(() => expect(onCreate).toHaveBeenCalledWith(expect.objectContaining({
      model: 'mindshub_air',
      permissionMode: 'workspace',
    })));
  });

  it('starts a task on the live catalog id when the project default is the legacy GPT 5.6 Sol id', async () => {
    codingModels.mockResolvedValue({ items: ['gpt', 'gpt-codex', 'fable'] });
    const onCreate = vi.fn(async () => {});
    const user = userEvent.setup();
    render(
      <NewTaskPanel
        busy={false}
        error=""
        defaultEngineId="codex"
        defaultModel="fable"
        models={models}
        modelMeta={{ ...modelMeta, modelEnabled: { ...modelMeta.modelEnabled, fable: true } }}
        {...projectProps}
        onCreate={onCreate}
      />,
    );

    expect(await screen.findByRole('combobox', { name: 'Choose model' })).toHaveTextContent('GPT 5.6 Sol');
    await user.type(screen.getByRole('textbox', { name: 'Coding task' }), 'Use the project default');
    await user.click(screen.getByRole('button', { name: /start task/i }));
    await waitFor(() => expect(onCreate).toHaveBeenCalledWith(expect.objectContaining({ model: 'gpt' })));
  });

  it('offers the effort levels the selected model advertises, starting from its default', async () => {
    const onCreate = vi.fn(async () => {});
    const user = userEvent.setup();
    render(
      <NewTaskPanel
        busy={false}
        error=""
        defaultEngineId="codex"
        defaultModel="gpt-5.6-sol"
        models={models}
        modelMeta={modelMeta}
        projects={[project]}
        selectedProjectId={project.id}
        onProjectChange={vi.fn()}
        onOpenProjectSettings={vi.fn()}
        onCreate={onCreate}
      />,
    );

    const effort = await screen.findByRole('combobox', { name: 'Reasoning effort' });
    expect(effort).toHaveTextContent('Medium effort');
    await user.click(effort);
    expect(screen.getAllByRole('option').map((option) => option.textContent)).toEqual([
      'None', 'Low', 'MediumModel default', 'High', 'Xhigh', 'Max',
    ]);
    await user.click(screen.getByRole('option', { name: /^Max/ }));
    expect(effort).toHaveTextContent('Max effort');

    await user.type(screen.getByRole('textbox', { name: 'Coding task' }), 'Think carefully');
    await user.click(screen.getByRole('button', { name: /start task/i }));
    await waitFor(() => expect(onCreate).toHaveBeenCalledWith(expect.objectContaining({ model: 'gpt-5.6-sol', reasoningEffort: 'max' })));
  });

  it('starts from the Code Project default effort when the model offers it', async () => {
    const onCreate = vi.fn(async () => {});
    const user = userEvent.setup();
    render(
      <NewTaskPanel
        busy={false}
        error=""
        defaultEngineId="codex"
        defaultModel="gpt-5.6-sol"
        models={models}
        modelMeta={modelMeta}
        projects={[{ ...project, default_reasoning_effort: 'low' }]}
        selectedProjectId={project.id}
        onProjectChange={vi.fn()}
        onOpenProjectSettings={vi.fn()}
        onCreate={onCreate}
      />,
    );

    const effort = await screen.findByRole('combobox', { name: 'Reasoning effort' });
    expect(effort).toHaveTextContent('Low effort');
    await user.click(effort);
    expect(screen.getByRole('option', { name: /^Low/ })).toHaveTextContent('Project default');
    await user.keyboard('{Escape}');
    await user.type(screen.getByRole('textbox', { name: 'Coding task' }), 'Use the project default');
    await user.click(screen.getByRole('button', { name: /start task/i }));
    await waitFor(() => expect(onCreate).toHaveBeenCalledWith(expect.objectContaining({ reasoningEffort: 'low' })));
  });

  it('shows no effort pill for a model that advertises no levels', async () => {
    render(
      <NewTaskPanel
        busy={false}
        error=""
        defaultEngineId="codex"
        defaultModel="mindshub_air"
        models={models}
        modelMeta={modelMeta}
        projects={[{ ...project, default_model: 'mindshub_air' }]}
        selectedProjectId={project.id}
        onProjectChange={vi.fn()}
        onOpenProjectSettings={vi.fn()}
        onCreate={vi.fn(async () => {})}
      />,
    );

    expect(await screen.findByRole('combobox', { name: 'Choose model' })).toHaveTextContent('MindsHub Air');
    expect(screen.queryByRole('combobox', { name: 'Reasoning effort' })).toBeNull();
  });

  it('drops a chosen level when switching to a model that does not offer it', async () => {
    const onCreate = vi.fn(async () => {});
    const user = userEvent.setup();
    const report = vi.fn();
    const { unmount } = render(
      <NewTaskPanel
        onDraftModelChange={report}
        busy={false}
        error=""
        defaultEngineId="codex"
        defaultModel="gpt-5.6-sol"
        models={models}
        modelMeta={{ ...modelMeta, modelEnabled: { ...modelMeta.modelEnabled, 'gpt-codex': true } }}
        projects={[project]}
        selectedProjectId={project.id}
        onProjectChange={vi.fn()}
        onOpenProjectSettings={vi.fn()}
        onCreate={onCreate}
      />,
    );

    const effort = await screen.findByRole('combobox', { name: 'Reasoning effort' });
    await user.click(effort);
    await user.click(screen.getByRole('option', { name: /^Max/ }));
    expect(effort).toHaveTextContent('Max effort');
    expect(report).toHaveBeenLastCalledWith('gpt-5.6-sol');

    await user.click(screen.getByRole('combobox', { name: 'Choose model' }));
    await user.click(screen.getByRole('option', { name: /GPT 5.3 Codex|gpt-codex/i }));
    expect(effort).toHaveTextContent('Medium effort');
    await user.click(effort);
    expect(screen.getAllByRole('option').map((option) => option.textContent)).toEqual(['Low', 'MediumModel default', 'High', 'Xhigh']);
    expect(report).toHaveBeenLastCalledWith('gpt-codex');
    unmount();
    expect(report).toHaveBeenLastCalledWith(null);
  });

  it('falls back to the best model the coding runtime actually exposes', async () => {
    codingModels.mockResolvedValue({ items: ['haiku', 'gpt', 'gpt-codex', 'fable'] });
    render(
      <NewTaskPanel
        busy={false}
        error=""
        defaultEngineId="codex"
        defaultModel="gpt-5.6-sol"
        models={models}
        modelMeta={modelMeta}
        {...projectProps}
        onCreate={vi.fn(async () => {})}
      />,
    );

    expect(await screen.findByRole('combobox', { name: 'Choose model' })).toHaveTextContent('GPT 5.6 Sol');
    expect(screen.queryByText('GPT-5.6 Sol')).not.toBeInTheDocument();
  });

  it('uses the shared searchable catalog instead of a coding-only model list', async () => {
    const user = userEvent.setup();
    render(
      <NewTaskPanel
        busy={false}
        error=""
        defaultEngineId="codex"
        defaultModel="fable"
        models={models}
        modelMeta={modelMeta}
        {...projectProps}
        onCreate={vi.fn(async () => {})}
      />,
    );

    await user.click(await screen.findByRole('combobox', { name: 'Choose model' }));
    expect(screen.getByRole('combobox', { name: 'Search models' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: /Claude Fable 5/ })).toHaveTextContent('Needs credits');
    expect(screen.getByRole('option', { name: /GPT 5.3 Codex/ })).toBeInTheDocument();
  });

  it('starts against the selected multi-folder Code Project', async () => {
    const onCreate = vi.fn(async () => {});
    const user = userEvent.setup();
    render(
      <NewTaskPanel
        busy={false}
        error=""
        defaultEngineId="codex"
        defaultModel="fable"
        models={models}
        modelMeta={modelMeta}
        {...projectProps}
        onCreate={onCreate}
      />,
    );

    await user.type(screen.getByRole('textbox', { name: 'Coding task' }), 'Add a safe feature');

    const start = screen.getByRole('button', { name: /start task/i });
    expect(start).toBeEnabled();

    await user.click(start);
    await waitFor(() => expect(onCreate).toHaveBeenCalledWith({
      projectId: 'project-1',
      prompt: 'Add a safe feature',
      engineId: 'codex',
      model: 'gpt-5.6-sol',
      permissionMode: 'supervised',
      attachments: [],
      sourceContexts: [],
      resourceIds: undefined,
      computerId: 'local',
    }));
  });

  it('puts No project before existing projects and keeps New project visually separate', async () => {
    const user = userEvent.setup();
    const onProjectChange = vi.fn();
    render(
      <NewTaskPanel
        busy={false}
        error=""
        defaultEngineId="codex"
        defaultModel="gpt-5.6-sol"
        models={models}
        modelMeta={modelMeta}
        projects={[project]}
        selectedProjectId={project.id}
        onProjectChange={onProjectChange}
        onOpenProjectSettings={vi.fn()}
        onCreate={vi.fn(async () => {})}
      />,
    );

    await user.click(screen.getByRole('combobox', { name: 'Code Project' }));
    expect(screen.getByText('Project')).toBeInTheDocument();
    const options = screen.getAllByRole('option');
    expect(options[0]).toHaveTextContent('No project');
    expect(options[1]).toHaveTextContent('MindsHub');
    expect(options.at(-1)).toHaveTextContent('New project');

    await user.click(options[0]);
    expect(onProjectChange).toHaveBeenCalledWith(null);
  });

  it('dismisses the repository drawer before opening another composer picker', async () => {
    const user = userEvent.setup();
    render(
      <NewTaskPanel
        busy={false}
        error=""
        defaultEngineId="codex"
        defaultModel="gpt-5.6-sol"
        models={models}
        modelMeta={modelMeta}
        {...projectProps}
        onCreate={vi.fn(async () => {})}
      />,
    );

    await waitFor(() => expect(screen.getByLabelText('Repositories and folders')).toBeEnabled());
    await user.click(screen.getByLabelText('Repositories and folders'));
    expect(screen.getByRole('dialog', {name:'Repositories & folders'})).toBeVisible();
    await user.keyboard('{Escape}');

    await user.click(screen.getByRole('combobox', { name: 'Code Project' }));

    expect(screen.queryByRole('dialog', {name:'Repositories & folders'})).not.toBeInTheDocument();
    expect(screen.getByText('Project')).toBeVisible();
  });

  it('preserves a task resource subset when refreshed project data has the same resources', async () => {
    const user = userEvent.setup();
    const onCreate = vi.fn(async () => {});
    const view = render(
      <NewTaskPanel
        busy={false}
        error=""
        defaultEngineId="codex"
        defaultModel="gpt-5.6-sol"
        models={models}
        modelMeta={modelMeta}
        {...projectProps}
        onCreate={onCreate}
      />,
    );

    await waitFor(() => expect(screen.getByLabelText('Repositories and folders')).toBeEnabled());
    await user.click(screen.getByLabelText('Repositories and folders'));
    await user.click(screen.getByRole('checkbox', { name: /cowork-server/i }));
    await user.type(screen.getByRole('textbox', {name:/New branch/}), 'feat/desktop-only');
    await user.click(screen.getByRole('radio', {name:/Include my local changes/}));
    await waitFor(() => expect(screen.getByRole('button', {name:'Apply to task'})).toBeEnabled());
    await user.click(screen.getByRole('button', {name:'Apply to task'}));
    expect(screen.getByLabelText('Repositories and folders')).toHaveTextContent('1 resource');

    view.rerender(
      <NewTaskPanel
        busy={false}
        error=""
        defaultEngineId="codex"
        defaultModel="gpt-5.6-sol"
        models={models}
        modelMeta={modelMeta}
        projects={[structuredClone(project)]}
        selectedProjectId={project.id}
        onProjectChange={vi.fn()}
        onOpenProjectSettings={vi.fn()}
        onCreate={onCreate}
      />,
    );

    expect(screen.getByLabelText('Repositories and folders')).toHaveTextContent('1 resource');
    await user.type(screen.getByRole('textbox', { name: 'Coding task' }), 'Change the desktop only');
    await waitFor(() => expect(screen.getByRole('button', { name: /start task/i })).toBeEnabled());
    await user.click(screen.getByRole('button', { name: /start task/i }));

    await waitFor(() => expect(onCreate).toHaveBeenCalledWith(expect.objectContaining({
      projectId: project.id,
      resourceIds: ['cowork'],
      repositorySetup: {branch:'feat/desktop-only',base_branches:{cowork:'staging'},include_local_changes:true},
    })));
  });

  it('lets a project task have either Local or branch choices, not both', async () => {
    const user = userEvent.setup();
    vi.mocked(codingApi.workspaceModes).mockResolvedValue({ supported: ['worktree', 'in_place'], default: 'worktree' });
    const onCreate = vi.fn(async () => {});
    render(
      <NewTaskPanel
        busy={false}
        error=""
        defaultEngineId="codex"
        defaultModel="gpt-5.6-sol"
        models={models}
        modelMeta={modelMeta}
        {...projectProps}
        onCreate={onCreate}
      />,
    );

    await waitFor(() => expect(screen.getByLabelText('Repositories and folders')).toBeEnabled());
    await waitFor(() => expect(screen.getByRole('combobox', { name: 'Where the task works' })).toBeEnabled());
    await user.click(screen.getByRole('combobox', { name: 'Where the task works' }));
    await user.click(await screen.findByRole('option', { name: 'Local' }));
    expect(screen.getByRole('combobox', { name: 'Where the task works' })).toHaveTextContent('Local');
    // A branch needs an isolated worktree, so choosing one switches to Worktree.
    await waitFor(() => expect(screen.getByLabelText('Repositories and folders')).toBeEnabled());
    await user.click(screen.getByLabelText('Repositories and folders'));
    await user.type(screen.getByRole('textbox', {name:/New branch/}), 'feat/branch');
    await waitFor(() => expect(screen.getByRole('button', {name:'Apply to task'})).toBeEnabled());
    await user.click(screen.getByRole('button', {name:'Apply to task'}));
    expect(screen.getByRole('combobox', { name: 'Where the task works' })).toHaveTextContent('Worktree');

    // Choosing Local again drops the branch choice.
    await user.click(screen.getByRole('combobox', { name: 'Where the task works' }));
    await user.click(screen.getByRole('option', { name: 'Local' }));
    await user.type(screen.getByRole('textbox', { name: 'Coding task' }), 'Change it');
    await waitFor(() => expect(screen.getByRole('button', { name: /start task/i })).toBeEnabled());
    await user.click(screen.getByRole('button', { name: /start task/i }));
    await waitFor(() => expect(onCreate).toHaveBeenCalledWith(expect.objectContaining({ workspaceMode: 'in_place' })));
    expect(onCreate).toHaveBeenCalledWith(expect.not.objectContaining({ repositorySetup: expect.anything() }));
  });

  it('starts a project task in the project’s default mode, keeps a choice for this task, and resets it on another project', async () => {
    localStorage.setItem('mindshub-code:workspace-mode', 'worktree');
    const user = userEvent.setup();
    vi.mocked(codingApi.workspaceModes).mockResolvedValue({ supported: ['worktree', 'in_place'], default: 'worktree' });
    const localProject = { ...project, default_workspace_mode: 'in_place' as const };
    const other = { ...project, id: 'project-2', name: 'Other', default_workspace_mode: null };
    const props = {
      busy: false,
      error: '',
      defaultEngineId: 'codex',
      defaultModel: 'gpt-5.6-sol',
      models,
      modelMeta,
      projects: [localProject, other],
      onProjectChange: vi.fn(),
      onOpenProjectSettings: vi.fn(),
      onCreate: vi.fn(async () => {}),
    };
    const picker = () => screen.getByRole('combobox', { name: 'Where the task works' });
    const view = render(<NewTaskPanel {...props} selectedProjectId={localProject.id} />);

    // The project's default beats the remembered Worktree.
    await waitFor(() => expect(picker()).toHaveTextContent('Local'));
    await waitFor(() => expect(picker()).toBeEnabled());
    await user.click(picker());
    await user.click(await screen.findByRole('option', { name: 'Worktree' }));
    expect(picker()).toHaveTextContent('Worktree');

    // Another project with no default uses the remembered choice.
    view.rerender(<NewTaskPanel {...props} selectedProjectId={other.id} />);
    await waitFor(() => expect(picker()).toHaveTextContent('Worktree'));

    // Back on the first project, the choice made there no longer applies.
    view.rerender(<NewTaskPanel {...props} selectedProjectId={localProject.id} />);
    await waitFor(() => expect(picker()).toHaveTextContent('Local'));
  });

  it('offers a direct route to create another Code Project', async () => {
    const user = userEvent.setup();
    const onProjectChange = vi.fn();
    const onOpenProjectSettings = vi.fn();
    render(
      <NewTaskPanel
        busy={false}
        error=""
        defaultEngineId="codex"
        defaultModel="gpt-5.6-sol"
        models={models}
        modelMeta={modelMeta}
        projects={[project]}
        selectedProjectId={project.id}
        onProjectChange={onProjectChange}
        onOpenProjectSettings={onOpenProjectSettings}
        onCreate={vi.fn(async () => {})}
      />,
    );

    await user.click(screen.getByRole('combobox', { name: 'Code Project' }));
    await user.click(screen.getByRole('option', { name: /New project/ }));

    expect(onProjectChange).not.toHaveBeenCalled();
    expect(onOpenProjectSettings).toHaveBeenCalledOnce();
  });

  it('explains an unavailable project folder beside Start before task creation', async () => {
    const onCreate = vi.fn(async () => {});
    const onOpenProjectSettings = vi.fn();
    const user = userEvent.setup();
    projectFolders.mockResolvedValue({
      items: [{
        folder: project.folders[1],
        inspection: { path: project.folders[1].path, exists: false, is_directory: false, is_git: false, dirty: false },
        base_branch_available: true,
      }],
    });
    render(
      <NewTaskPanel
        busy={false}
        error=""
        defaultEngineId="codex"
        defaultModel="fable"
        models={models}
        modelMeta={modelMeta}
        {...projectProps}
        onOpenProjectSettings={onOpenProjectSettings}
        onCreate={onCreate}
      />,
    );

    await user.type(screen.getByRole('textbox', { name: 'Coding task' }), 'Update the service');
    expect(await screen.findByText(/cowork-server is unavailable/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /start task/i })).toBeDisabled();
    expect(onCreate).not.toHaveBeenCalled();
  });

  it.each([
    { chosen: 'staging', available: ['main'], blocked: true },
    { chosen: 'main', available: ['main'], blocked: false },
    { chosen: 'main', available: [], blocked: true },
  ])('validates the applied base branch before enabling Start: $chosen / $available', async ({ chosen, available, blocked }) => {
    projectFolders.mockResolvedValue({ items: [{
      folder: project.folders[0],
      inspection: { path: project.folders[0].path, exists: true, is_directory: true, is_git: true, dirty: false },
      base_branch_available: false,
    }] });
    vi.mocked(codingApi.repositoryBranches).mockResolvedValue({ items: available });
    const user = userEvent.setup();
    const onCreate = vi.fn(async () => {});
    render(<NewTaskPanel busy={false} error="" defaultEngineId="codex" defaultModel="gpt-5.6-sol"
      models={models} modelMeta={modelMeta} {...projectProps} onCreate={onCreate} />);
    await user.type(screen.getByRole('textbox', { name: 'Coding task' }), 'Read this repository');
    expect(await screen.findByText(/cowork cannot find its staging base branch/)).toBeInTheDocument();
    await user.click(screen.getByLabelText('Repositories and folders'));
    if (chosen !== 'staging') {
      await user.click(screen.getByRole('combobox', { name: 'Start cowork from' }));
      await user.click(screen.getByRole('option', { name: chosen }));
    }
    await waitFor(() => expect(screen.getByRole('button', { name: 'Apply to task' })).toBeEnabled());
    await user.click(screen.getByRole('button', { name: 'Apply to task' }));
    const start = screen.getByRole('button', { name: /start task/i });
    if (blocked) {
      expect(await screen.findByText(new RegExp(`cowork cannot find its ${chosen} base branch`))).toBeInTheDocument();
      expect(start).toBeDisabled();
      await user.click(start);
      expect(onCreate).not.toHaveBeenCalled();
    } else {
      await waitFor(() => expect(start).toBeEnabled());
      await user.click(start);
      expect(onCreate).toHaveBeenCalledWith(expect.objectContaining({
        repositorySetup: expect.objectContaining({ base_branches: { cowork: 'main', server: 'staging' } }),
      }));
    }
  });

  it('keeps Start blocked while a new base is being checked, and allows retry after a failed check', async () => {
    let rejectCheck!: (reason: Error) => void;
    vi.mocked(codingApi.repositoryBranches).mockImplementationOnce(() => new Promise((_, reject) => { rejectCheck = reject; }));
    const user = userEvent.setup();
    const onCreate = vi.fn(async () => {});
    render(<NewTaskPanel busy={false} error="" defaultEngineId="codex" defaultModel="gpt-5.6-sol"
      models={models} modelMeta={modelMeta} {...projectProps} onCreate={onCreate} />);
    await user.type(screen.getByRole('textbox', { name: 'Coding task' }), 'Read this repository');
    await user.click(screen.getByLabelText('Repositories and folders'));
    await user.click(screen.getByRole('combobox', { name: 'Start cowork from' }));
    await user.click(screen.getByRole('option', { name: 'main' }));
    await user.click(screen.getByRole('button', { name: 'Apply to task' }));
    await waitFor(() => expect(codingApi.repositoryBranches).toHaveBeenCalledWith(project.id, 'cowork'));
    const start = screen.getByRole('button', { name: /start task/i });
    expect(start).toBeDisabled();
    await act(async () => rejectCheck(new Error('Could not check branches. Try again.')));
    expect(await screen.findByText('Could not check branches. Try again.')).toBeInTheDocument();
    expect(start).toBeDisabled();
    expect(onCreate).not.toHaveBeenCalled();
    await user.click(screen.getByLabelText('Repositories and folders'));
    await user.click(screen.getByRole('button', { name: 'Apply to task' }));
    await waitFor(() => expect(start).toBeEnabled());
    expect(screen.queryByText('Could not check branches. Try again.')).not.toBeInTheDocument();
  });

  it('starts from the composer with Enter', async () => {
    const onCreate = vi.fn(async () => {});
    const user = userEvent.setup();
    render(
      <NewTaskPanel
        busy={false}
        error=""
        defaultEngineId="codex"
        defaultModel="gpt-5.6-sol"
        models={models}
        modelMeta={modelMeta}
        {...projectProps}
        onCreate={onCreate}
      />,
    );

    const input = screen.getByRole('textbox', { name: 'Coding task' });
    await user.type(input, 'Tighten the task composer');
    fireEvent.keyDown(input, { key: 'Enter' });

    await waitFor(() => expect(onCreate).toHaveBeenCalledWith(expect.objectContaining({
      projectId: 'project-1',
      prompt: 'Tighten the task composer',
    })));
  });

  it('lets a project with multiple GitHub connections choose the exact source connection', async () => {
    const user = userEvent.setup();
    const connectedProject = {
      ...project,
      connections: [
        { provider: 'github' as const, name: 'personal', label: 'Personal' },
        { provider: 'github' as const, name: 'work', label: 'Work' },
      ],
    };
    render(
      <NewTaskPanel
        busy={false}
        error=""
        defaultEngineId="codex"
        defaultModel="gpt-5.6-sol"
        models={models}
        modelMeta={modelMeta}
        projects={[connectedProject]}
        selectedProjectId={connectedProject.id}
        onProjectChange={vi.fn()}
        onOpenProjectSettings={vi.fn()}
        onCreate={vi.fn(async () => {})}
      />,
    );

    await user.click(await screen.findByRole('button', { name: 'Add issue or PR' }));
    await user.type(screen.getByRole('textbox', { name: 'Issue or pull-request link' }), 'https://github.com/mindsdb/cowork/issues/42');
    await user.click(screen.getByRole('combobox', { name: 'GitHub account' }));
    await user.click(screen.getByRole('option', { name: 'Work' }));
    await user.click(screen.getByRole('button', { name: 'Add' }));

    await waitFor(() => expect(readSourceContext).toHaveBeenCalledWith(connectedProject.id, expect.objectContaining({
      provider: 'github',
      connection_name: 'work',
    })));
  });

  it('finds assigned work and starts the task from the selected issue', async () => {
    const user = userEvent.setup();
    const connectedProject = {
      ...project,
      connections: [{ provider: 'github' as const, name: 'work', label: 'Work' }],
    };
    searchWorkItems.mockResolvedValue({
      incomplete: false,
      items: [{
        provider: 'github',
        kind: 'issue',
        url: 'https://github.com/mindsdb/cowork/issues/42',
        title: 'Make Code projects first class',
        external_id: 'mindsdb/cowork#42',
        state: 'open',
        scope: 'mindsdb/cowork',
        assignee: 'ian',
        updated_at: '2026-08-25T08:00:00Z',
        connection_name: 'work',
      }],
    });
    render(
      <NewTaskPanel
        busy={false}
        error=""
        defaultEngineId="codex"
        defaultModel="fable"
        models={models}
        modelMeta={modelMeta}
        projects={[connectedProject]}
        selectedProjectId={connectedProject.id}
        onProjectChange={vi.fn()}
        onOpenProjectSettings={vi.fn()}
        onCreate={vi.fn(async () => {})}
      />,
    );

    await user.click(screen.getByRole('button', { name: 'Add issue or PR' }));
    await user.click(await screen.findByRole('option', { name: /Make Code projects first class/ }));

    expect(searchWorkItems).toHaveBeenCalledWith(connectedProject.id, expect.objectContaining({
      provider: 'github',
      query: '',
      connection_name: 'work',
    }));
    await waitFor(() => expect(readSourceContext).toHaveBeenCalledWith(connectedProject.id, expect.objectContaining({
      url: 'https://github.com/mindsdb/cowork/issues/42',
    })));
    expect(await screen.findByText('Linked issue')).toBeInTheDocument();
  });

  it('selects a Linear work item whose canonical URL includes a title slug', async () => {
    const user = userEvent.setup();
    const connectedProject = {
      ...project,
      connections: [{ provider: 'linear' as const, name: 'work', label: 'Work' }],
    };
    searchWorkItems.mockResolvedValue({
      incomplete: false,
      items: [{
        provider: 'linear',
        kind: 'issue',
        url: 'https://linear.app/mindsdb/issue/ENG-289/schedule-task-state-is-not-accurate',
        title: 'Schedule task state is not accurate',
        external_id: 'ENG-289',
        state: 'QA',
        scope: 'Engineering',
        assignee: 'Ian',
        updated_at: '2026-08-27T08:00:00Z',
        connection_name: 'work',
      }],
    });
    render(
      <NewTaskPanel
        busy={false}
        error=""
        defaultEngineId="codex"
        defaultModel="fable"
        models={models}
        modelMeta={modelMeta}
        projects={[connectedProject]}
        selectedProjectId={connectedProject.id}
        onProjectChange={vi.fn()}
        onOpenProjectSettings={vi.fn()}
        onCreate={vi.fn(async () => {})}
      />,
    );

    await user.click(screen.getByRole('button', { name: 'Add issue or PR' }));
    await user.click(await screen.findByRole('option', { name: /Schedule task state is not accurate/ }));

    await waitFor(() => expect(readSourceContext).toHaveBeenCalledWith(connectedProject.id, expect.objectContaining({
      provider: 'linear',
      url: 'https://linear.app/mindsdb/issue/ENG-289/schedule-task-state-is-not-accurate',
      connection_name: 'work',
    })));
    expect(await screen.findByText('Linked issue')).toBeInTheDocument();
  });

  it('uses a connected developer account immediately and assigns it to the selected project', async () => {
    const user = userEvent.setup();
    const onProjectConnectionsChange = vi.fn(async () => {});
    render(
      <NewTaskPanel
        busy={false}
        error=""
        defaultEngineId="codex"
        defaultModel="fable"
        models={models}
        modelMeta={modelMeta}
        projects={[project]}
        selectedProjectId={project.id}
        connections={[{
          engine: 'github',
          name: 'ianu82',
          display_name: 'Ian on GitHub',
          status: 'connected',
        }]}
        onProjectChange={vi.fn()}
        onOpenProjectSettings={vi.fn()}
        onProjectConnectionsChange={onProjectConnectionsChange}
        onCreate={vi.fn(async () => {})}
      />,
    );

    await user.click(await screen.findByRole('button', { name: 'Add issue or PR' }));
    expect(screen.queryByText('Connect GitHub or Linear to start from an issue or pull request.')).not.toBeInTheDocument();
    await waitFor(() => expect(searchWorkItems).toHaveBeenCalledWith(project.id, expect.objectContaining({
      provider: 'github',
      connection_name: 'ianu82',
    })));
    expect(updateProject).not.toHaveBeenCalled();
    await user.type(
      screen.getByRole('textbox', { name: 'Issue or pull-request link' }),
      'https://github.com/mindsdb/cowork/issues/42',
    );
    await user.click(screen.getByRole('button', { name: 'Add' }));

    await waitFor(() => expect(updateProject).toHaveBeenCalledWith(project.id, {
      connections: [{ provider: 'github', name: 'ianu82', label: 'Ian on GitHub' }],
    }));
    expect(onProjectConnectionsChange).toHaveBeenCalledOnce();
    expect(readSourceContext).toHaveBeenCalledWith(project.id, expect.objectContaining({
      provider: 'github',
      connection_name: 'ianu82',
    }));
    expect(await screen.findByText('Linked issue')).toBeInTheDocument();
  });

  it.each([null, 'project-1'])('preserves native text paste and exposes linked work with project %s', async (projectId) => {
    const user = userEvent.setup();
    const connectedProject = {
      ...project,
      connections: [{ provider: 'github' as const, name: 'work', label: 'Work' }],
    };
    render(
      <NewTaskPanel
        busy={false}
        error=""
        defaultEngineId="codex"
        defaultModel="fable"
        models={models}
        modelMeta={modelMeta}
        projects={[connectedProject]}
        selectedProjectId={projectId}
        onProjectChange={vi.fn()}
        onOpenProjectSettings={vi.fn()}
        onCreate={vi.fn(async () => {})}
      />,
    );

    expect(screen.getByRole('button', { name: 'Add issue or PR' })).toBeVisible();
    const input = screen.getByRole('textbox', { name: 'Coding task' });
    for (const text of [
      'https://linear.app/mindsdb/issue/ENG-2382/cannot-paste-linear-urls',
      'https://linear.app/mindsdb/issue/ENG-2382',
      'https://github.com/mindsdb/cowork/issues/42',
      'https://github.com/mindsdb/cowork/pull/42',
      'https://example.com',
      'Plain text\nwith a second line',
    ]) {
      await user.clear(input);
      await user.paste(text);
      expect(input).toHaveValue(text);
    }
    await user.clear(input);
    await user.type(input, 'Fix this: replace me please');
    (input as HTMLTextAreaElement).setSelectionRange(10, 20);
    await user.paste('https://linear.app/mindsdb/issue/ENG-2382');
    expect(input).toHaveValue('Fix this: https://linear.app/mindsdb/issue/ENG-2382 please');
    expect(readSourceContext).not.toHaveBeenCalled();
    expect(updateProject).not.toHaveBeenCalled();
    expect(screen.queryByRole('region', { name: 'Start from existing work' })).not.toBeInTheDocument();
  });

  it('includes explicitly linked work when starting a folder-only task and waits for the read', async () => {
    const user = userEvent.setup();
    const onCreate = vi.fn(async () => {});
    let completeRead!: (context: object) => void;
    readSourceContext.mockImplementation(() => new Promise((resolve) => { completeRead = resolve; }));
    render(<NewTaskPanel busy={false} error="" defaultEngineId="codex" defaultModel="gpt-5.6-sol"
      models={models} modelMeta={modelMeta} {...projectProps} selectedProjectId={null}
      connections={[{ engine: 'linear', name: 'work', status: 'connected' }]} onCreate={onCreate} />);
    await user.click(screen.getByRole('button', { name: 'Choose folder' }));
    await user.type(screen.getByRole('textbox', { name: 'Coding task' }), 'Fix the issue with a regression test');
    await user.click(screen.getByRole('button', { name: 'Add issue or PR' }));
    const url = 'https://linear.app/mindsdb/issue/ENG-2382/cannot-paste-linear-urls';
    await user.type(screen.getByRole('textbox', { name: 'Issue or pull-request link' }), url);
    await user.click(screen.getByRole('button', { name: 'Add' }));
    await waitFor(() => expect(readSourceContext).toHaveBeenCalledWith(null, expect.objectContaining({ url, connection_name: 'work' })));
    expect(screen.getByRole('button', { name: /start task/i })).toBeDisabled();
    const context = { provider: 'linear', kind: 'issue', url, title: 'Fix paste', external_id: 'ENG-2382', body: 'Keep pasted URLs', connection_name: 'work' };
    completeRead(context);
    await waitFor(() => expect(screen.getByRole('button', { name: /start task/i })).toBeEnabled());
    await user.click(screen.getByRole('button', { name: /start task/i }));
    expect(onCreate).toHaveBeenCalledWith(expect.objectContaining({ projectId: null, sourceContexts: [context], prompt: 'Fix the issue with a regression test' }));
    expect(updateProject).not.toHaveBeenCalled();
  });

  it('drops a pending folder issue read when the user changes projects', async () => {
    const user = userEvent.setup();
    let completeRead!: (context: object) => void;
    readSourceContext.mockImplementation(() => new Promise((resolve) => { completeRead = resolve; }));
    const props = {
      busy: false, error: '', defaultEngineId: 'codex', defaultModel: 'gpt-5.6-sol',
      models, modelMeta, ...projectProps,
      connections: [{ engine: 'linear', name: 'work', status: 'connected' }],
      onCreate: vi.fn(async () => {}),
    };
    const { rerender } = render(<NewTaskPanel {...props} selectedProjectId={null} />);
    await user.type(screen.getByRole('textbox', { name: 'Coding task' }), 'Keep this brief');
    await user.click(screen.getByRole('button', { name: 'Add issue or PR' }));
    await user.type(screen.getByRole('textbox', { name: 'Issue or pull-request link' }), 'https://linear.app/mindsdb/issue/ENG-2382');
    await user.click(screen.getByRole('button', { name: 'Add' }));
    await waitFor(() => expect(readSourceContext).toHaveBeenCalledOnce());
    rerender(<NewTaskPanel {...props} />);
    await act(async () => { completeRead({ provider: 'linear', url: 'https://linear.app/mindsdb/issue/ENG-2382', external_id: 'ENG-2382', title: 'Old issue' }); });
    expect(screen.queryByRole('button', { name: 'Remove ENG-2382' })).not.toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Coding task' })).toHaveValue('Keep this brief');
    await waitFor(() => expect(screen.getByRole('button', { name: /start task/i })).toBeEnabled());
  });

  it('replaces an untouched generated issue prompt when linked work changes', async () => {
    const user = userEvent.setup();
    const connectedProject = {
      ...project,
      connections: [
        { provider: 'linear' as const, name: 'linear-work', label: 'Linear' },
        { provider: 'github' as const, name: 'github-work', label: 'GitHub' },
      ],
    };
    readSourceContext.mockImplementation(async (_id: string, body: { provider: 'github' | 'linear'; kind: string; url: string; connection_name?: string | null }) => (
      body.provider === 'linear'
        ? { ...body, title: 'Fix the schedule', external_id: 'ENG-289', body: 'Linear context' }
        : { ...body, title: 'Ship the fix', external_id: 'mindsdb/cowork#84', body: 'Pull-request context' }
    ));
    render(
      <NewTaskPanel
        busy={false}
        error=""
        defaultEngineId="codex"
        defaultModel="gpt-5.6-sol"
        models={models}
        modelMeta={modelMeta}
        projects={[connectedProject]}
        selectedProjectId={connectedProject.id}
        onProjectChange={vi.fn()}
        onOpenProjectSettings={vi.fn()}
        onCreate={vi.fn(async () => {})}
      />,
    );
    const prompt = screen.getByRole('textbox', { name: 'Coding task' });

    await user.click(await screen.findByRole('button', { name: 'Add issue or PR' }));
    await user.type(
      screen.getByRole('textbox', { name: 'Issue or pull-request link' }),
      'https://linear.app/mindsdb/issue/ENG-289/fix-the-schedule',
    );
    await user.click(screen.getByRole('button', { name: 'Add' }));
    await waitFor(() => expect(prompt).toHaveValue('Work on ENG-289: Fix the schedule'));

    await user.click(screen.getByRole('button', { name: 'Remove ENG-289' }));
    expect(prompt).toHaveValue('');
    await user.click(screen.getByRole('button', { name: 'Add issue or PR' }));
    await user.type(
      screen.getByRole('textbox', { name: 'Issue or pull-request link' }),
      'https://github.com/mindsdb/cowork/pull/84',
    );
    await user.click(screen.getByRole('button', { name: 'Add' }));

    await waitFor(() => expect(prompt).toHaveValue('Work on mindsdb/cowork#84: Ship the fix'));
    expect(prompt).not.toHaveValue(expect.stringContaining('ENG-289'));
  });

  it('keeps an untouched generated prompt in sync while linked work is added and removed', async () => {
    const user = userEvent.setup();
    const connectedProject = {
      ...project,
      connections: [
        { provider: 'linear' as const, name: 'linear-work', label: 'Linear' },
        { provider: 'github' as const, name: 'github-work', label: 'GitHub' },
      ],
    };
    readSourceContext.mockImplementation(async (_id: string, body: { provider: 'github' | 'linear'; kind: string; url: string; connection_name?: string | null }) => (
      body.provider === 'linear'
        ? { ...body, title: 'Fix the schedule', external_id: 'ENG-289', body: 'Linear context' }
        : { ...body, title: 'Ship the fix', external_id: 'mindsdb/cowork#84', body: 'Pull-request context' }
    ));
    render(
      <NewTaskPanel
        busy={false}
        error=""
        defaultEngineId="codex"
        defaultModel="gpt-5.6-sol"
        models={models}
        modelMeta={modelMeta}
        projects={[connectedProject]}
        selectedProjectId={connectedProject.id}
        onProjectChange={vi.fn()}
        onOpenProjectSettings={vi.fn()}
        onCreate={vi.fn(async () => {})}
      />,
    );
    const prompt = screen.getByRole('textbox', { name: 'Coding task' });

    await user.click(await screen.findByRole('button', { name: 'Add issue or PR' }));
    await user.type(
      screen.getByRole('textbox', { name: 'Issue or pull-request link' }),
      'https://linear.app/mindsdb/issue/ENG-289/fix-the-schedule',
    );
    await user.click(screen.getByRole('button', { name: 'Add' }));
    await waitFor(() => expect(prompt).toHaveValue('Work on ENG-289: Fix the schedule'));

    await user.click(screen.getByRole('button', { name: 'Add another issue or PR' }));
    await user.type(
      screen.getByRole('textbox', { name: 'Issue or pull-request link' }),
      'https://github.com/mindsdb/cowork/pull/84',
    );
    await user.click(screen.getByRole('button', { name: 'Add' }));
    await waitFor(() => expect(prompt).toHaveValue('Work on the 2 linked work items.'));

    await user.click(screen.getByRole('button', { name: 'Remove ENG-289' }));
    await waitFor(() => expect(prompt).toHaveValue('Work on mindsdb/cowork#84: Ship the fix'));
  });

  it('never overwrites a user-authored prompt when linked work changes', async () => {
    const user = userEvent.setup();
    const connectedProject = {
      ...project,
      connections: [{ provider: 'github' as const, name: 'work', label: 'Work' }],
    };
    render(
      <NewTaskPanel
        busy={false}
        error=""
        defaultEngineId="codex"
        defaultModel="gpt-5.6-sol"
        models={models}
        modelMeta={modelMeta}
        projects={[connectedProject]}
        selectedProjectId={connectedProject.id}
        onProjectChange={vi.fn()}
        onOpenProjectSettings={vi.fn()}
        onCreate={vi.fn(async () => {})}
      />,
    );
    const prompt = screen.getByRole('textbox', { name: 'Coding task' });
    await user.type(prompt, 'Keep this exact implementation brief');
    await user.click(await screen.findByRole('button', { name: 'Add issue or PR' }));
    await user.type(
      screen.getByRole('textbox', { name: 'Issue or pull-request link' }),
      'https://github.com/mindsdb/cowork/issues/42',
    );
    await user.click(screen.getByRole('button', { name: 'Add' }));

    await screen.findByText('Linked issue');
    expect(prompt).toHaveValue('Keep this exact implementation brief');
  });

  it('starts a no-project task from a chosen local folder without Git ceremony', async () => {
    const user = userEvent.setup();
    const onOpenProjectSettings = vi.fn();
    const onCreate = vi.fn(async () => {});
    render(
      <NewTaskPanel
        busy={false}
        error=""
        defaultEngineId="codex"
        defaultModel="fable"
        models={models}
        modelMeta={{ ...modelMeta, modelEnabled: { ...modelMeta.modelEnabled, fable: true } }}
        projects={[project]}
        selectedProjectId={null}
        onProjectChange={vi.fn()}
        onOpenProjectSettings={onOpenProjectSettings}
        onCreate={onCreate}
      />,
    );

    const start = await screen.findByRole('button', { name: /start task/i });
    await waitFor(() => expect(start).toBeDisabled());
    expect(screen.queryByText('Describe what you want changed.')).not.toBeInTheDocument();

    await user.type(screen.getByRole('textbox', { name: 'Coding task' }), 'Build a small app');
    // Start stays reachable without a folder: pressing it asks for one.
    await waitFor(() => expect(start).toBeEnabled());
    expect(screen.getByText('Choose a folder to continue.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Choose folder' }));
    await waitFor(() => expect(start).toBeEnabled());
    expect(screen.getByRole('button', { name: /Change folder, currently plain folder/ })).toHaveTextContent('plain folder');
    expect(screen.queryByText(/Git repository/i)).not.toBeInTheDocument();
    // This computer only isolates tasks, so there is nothing to choose.
    expect(screen.queryByRole('combobox', { name: 'Where the task works' })).not.toBeInTheDocument();

    await user.click(start);
    await waitFor(() => expect(onCreate).toHaveBeenCalledWith({
      projectId: null,
      path: 'C:\\Users\\Ian & Team\\plain folder',
      prompt: 'Build a small app',
      engineId: 'codex',
      model: 'fable',
      permissionMode: 'supervised',
      attachments: [],
      sourceContexts: [],
    }));
    expect(pickCodeFolder).toHaveBeenCalledOnce();
    expect(inspectFolder).toHaveBeenCalledWith('C:\\Users\\Ian & Team\\plain folder');
    expect(onOpenProjectSettings).not.toHaveBeenCalled();
  });

  it('offers Local or Worktree for a folder task when this computer can run it in place, and remembers the choice', async () => {
    const user = userEvent.setup();
    vi.mocked(codingApi.workspaceModes).mockResolvedValue({ supported: ['worktree', 'in_place'], default: 'worktree' });
    const onCreate = vi.fn(async () => {});
    render(
      <NewTaskPanel
        busy={false}
        error=""
        defaultEngineId="codex"
        defaultModel="fable"
        models={models}
        modelMeta={{ ...modelMeta, modelEnabled: { ...modelMeta.modelEnabled, fable: true } }}
        projects={[project]}
        selectedProjectId={null}
        onProjectChange={vi.fn()}
        onOpenProjectSettings={vi.fn()}
        onCreate={onCreate}
      />,
    );

    const picker = await screen.findByRole('combobox', { name: 'Where the task works' });
    expect(picker).toHaveTextContent('Worktree');
    expect(codingApi.workspaceModes).toHaveBeenCalledWith(null, undefined, undefined);
    await user.click(picker);
    await user.click(screen.getByRole('option', { name: 'Local' }));
    expect(localStorage.getItem('mindshub-code:workspace-mode')).toBe('in_place');

    await user.click(screen.getByRole('button', { name: 'Choose folder' }));
    // The chosen folder is checked too: one without Git can only run in place.
    await waitFor(() => expect(codingApi.workspaceModes).toHaveBeenCalledWith(null, undefined, 'C:\\Users\\Ian & Team\\plain folder'));
    await user.type(screen.getByRole('textbox', { name: 'Coding task' }), 'Fix the bug');
    const start = screen.getByRole('button', { name: /start task/i });
    await waitFor(() => expect(start).toBeEnabled());
    await user.click(start);
    await waitFor(() => expect(onCreate).toHaveBeenCalledWith(expect.objectContaining({
      projectId: null,
      workspaceMode: 'in_place',
    })));
  });

  it('does not carry a remembered Local choice to a task that can only be isolated', async () => {
    localStorage.setItem('mindshub-code:workspace-mode', 'in_place');
    const user = userEvent.setup();
    const onCreate = vi.fn(async () => {});
    render(
      <NewTaskPanel
        busy={false}
        error=""
        defaultEngineId="codex"
        defaultModel="fable"
        models={models}
        modelMeta={{ ...modelMeta, modelEnabled: { ...modelMeta.modelEnabled, fable: true } }}
        projects={[project]}
        selectedProjectId={null}
        onProjectChange={vi.fn()}
        onOpenProjectSettings={vi.fn()}
        onCreate={onCreate}
      />,
    );

    await user.click(await screen.findByRole('button', { name: 'Choose folder' }));
    await user.type(screen.getByRole('textbox', { name: 'Coding task' }), 'Fix the bug');
    const start = screen.getByRole('button', { name: /start task/i });
    await waitFor(() => expect(start).toBeEnabled());
    await user.click(start);
    await waitFor(() => expect(onCreate).toHaveBeenCalledWith(expect.not.objectContaining({
      workspaceMode: expect.anything(),
    })));
    expect(screen.queryByRole('combobox', { name: 'Where the task works' })).not.toBeInTheDocument();
  });

  it('keeps readiness feedback outside the stable composer surface', async () => {
    const user = userEvent.setup();
    const { container } = render(
      <NewTaskPanel
        busy={false}
        error=""
        defaultEngineId="codex"
        defaultModel="gpt-5.6-sol"
        models={models}
        modelMeta={modelMeta}
        projects={[project]}
        selectedProjectId={null}
        onProjectChange={vi.fn()}
        onOpenProjectSettings={vi.fn()}
        onCreate={vi.fn(async () => {})}
      />,
    );

    await user.type(screen.getByRole('textbox', { name: 'Coding task' }), 'Keep the layout still');
    const status = await screen.findByRole('status');
    const composer = screen.getByRole('region', { name: 'Create coding task' });
    const statusSlot = container.querySelector('.code-start-status-slot');

    expect(status).toHaveTextContent('Choose a folder to continue.');
    expect(composer).not.toContainElement(status);
    expect(statusSlot).toContainElement(status);
  });

  it('keeps the no-project draft intact when folder selection is cancelled', async () => {
    pickCodeFolder.mockResolvedValue({ ok: false, cancelled: true });
    const user = userEvent.setup();
    render(
      <NewTaskPanel
        busy={false}
        error=""
        defaultEngineId="codex"
        defaultModel="gpt-5.6-sol"
        models={models}
        modelMeta={modelMeta}
        projects={[project]}
        selectedProjectId={null}
        onProjectChange={vi.fn()}
        onOpenProjectSettings={vi.fn()}
        onCreate={vi.fn(async () => {})}
      />,
    );

    await user.type(screen.getByRole('textbox', { name: 'Coding task' }), 'Keep this draft');
    await user.click(screen.getByRole('button', { name: 'Choose folder' }));

    expect(screen.getByRole('textbox', { name: 'Coding task' })).toHaveValue('Keep this draft');
    expect(screen.getByText('Choose a folder to continue.')).toBeInTheDocument();
    expect(inspectFolder).not.toHaveBeenCalled();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('asks for another folder from Start when the chosen folder becomes unavailable', async () => {
    const onCreate = vi.fn(async () => {});
    inspectFolder.mockResolvedValueOnce({
      path: 'C:\\Users\\Ian & Team\\plain folder',
      exists: false,
      is_directory: false,
      is_git: false,
      dirty: false,
    });
    const user = userEvent.setup();
    render(
      <NewTaskPanel
        busy={false}
        error=""
        defaultEngineId="codex"
        defaultModel="gpt-5.6-sol"
        models={models}
        modelMeta={modelMeta}
        projects={[project]}
        selectedProjectId={null}
        onProjectChange={vi.fn()}
        onOpenProjectSettings={vi.fn()}
        onCreate={onCreate}
      />,
    );

    await user.type(screen.getByRole('textbox', { name: 'Coding task' }), 'Use this folder');
    await user.click(screen.getByRole('button', { name: 'Choose folder' }));

    expect(await screen.findByText('That folder is no longer available. Choose another folder.')).toBeInTheDocument();
    expect(onCreate).not.toHaveBeenCalled();
    pickCodeFolder.mockResolvedValueOnce({ ok: true, path: '/Users/ian/app' });
    await user.click(screen.getByRole('button', { name: /start task/i }));

    await waitFor(() => expect(onCreate).toHaveBeenCalledWith(expect.objectContaining({ projectId: null, path: '/Users/ian/app' })));
    expect(pickCodeFolder).toHaveBeenCalledTimes(2);
  });

  describe('a folder the Windows sandbox never reads', () => {
    const path = 'C:\\Users\\Ian\\.config\\app';
    const warning = "Windows keeps the sandbox out of C:\\Users\\Ian\\.config, so Code tasks can't work in a project there.";
    const renderPanel = (onCreate = vi.fn(async () => {})) => {
      render(<NewTaskPanel busy={false} error="" defaultEngineId="codex" defaultModel="gpt-5.6-sol"
        models={models} modelMeta={modelMeta} projects={[project]} selectedProjectId={null}
        onProjectChange={vi.fn()} onOpenProjectSettings={vi.fn()} onCreate={onCreate} />);
      return onCreate;
    };
    beforeEach(() => {
      pickCodeFolder.mockResolvedValue({ ok: true, path });
      inspectFolder.mockResolvedValue({ path, exists: true, is_directory: true, is_git: true, dirty: false, warning });
    });

    it('explains it when the folder is chosen, and leaves refusing the task to the server', async () => {
      const onCreate = renderPanel();
      const user = userEvent.setup();
      await user.click(await screen.findByRole('button', { name: 'Choose folder' }));
      // The attention style wraps; the usual one cuts the advice off at one line.
      expect((await screen.findByText(warning)).closest('[role="status"]')).toHaveClass('is-attention');

      await user.type(screen.getByRole('textbox', { name: 'Coding task' }), 'Build it');
      await user.click(screen.getByRole('button', { name: /start task/i }));
      await waitFor(() => expect(onCreate).toHaveBeenCalledWith(expect.objectContaining({ path })));
    });

    it('waits for another Start when the folder picked from Start has a warning', async () => {
      const user = userEvent.setup();
      const onCreate = renderPanel();
      await user.type(screen.getByRole('textbox', { name: 'Coding task' }), 'Build it');
      await user.click(screen.getByRole('button', { name: /start task/i }));

      expect(await screen.findByText(warning)).toBeInTheDocument();
      expect(onCreate).not.toHaveBeenCalled();
      await user.click(screen.getByRole('button', { name: /start task/i }));
      await waitFor(() => expect(onCreate).toHaveBeenCalledOnce());
      expect(onCreate).toHaveBeenCalledWith(expect.objectContaining({ path, prompt: 'Build it' }));
      expect(pickCodeFolder).toHaveBeenCalledOnce();
    });

    it('drops the message once another folder is chosen', async () => {
      renderPanel();
      const user = userEvent.setup();
      await user.click(await screen.findByRole('button', { name: 'Choose folder' }));
      expect(await screen.findByText(warning)).toBeInTheDocument();
      inspectFolder.mockResolvedValue({ path: 'C:\\work', exists: true, is_directory: true, is_git: true, dirty: false });
      await user.click(screen.getByRole('button', { name: /Change folder/ }));
      await waitFor(() => expect(screen.queryByText(warning)).not.toBeInTheDocument());
    });

    it('says nothing about a folder that only has uncommitted changes', async () => {
      const note = 'The source repository has local changes.';
      inspectFolder.mockResolvedValue({ path, exists: true, is_directory: true, is_git: true, dirty: true, warning: note });
      const onCreate = renderPanel();
      const user = userEvent.setup();
      await user.click(await screen.findByRole('button', { name: 'Choose folder' }));
      await user.type(screen.getByRole('textbox', { name: 'Coding task' }), 'Build it');
      expect(screen.queryByText(note)).not.toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: /start task/i }));
      await waitFor(() => expect(onCreate).toHaveBeenCalledOnce());
    });
  });

  describe('keyboard start and remembered folder', () => {
    const folderPanel = (onCreate = vi.fn(async () => {})) => (
      <NewTaskPanel busy={false} error="" defaultEngineId="codex" defaultModel="gpt-5.6-sol"
        models={models} modelMeta={modelMeta} projects={[project]} selectedProjectId={null}
        onProjectChange={vi.fn()} onOpenProjectSettings={vi.fn()} onCreate={onCreate} />
    );

    it('asks for a folder when Enter is pressed without one, then starts the task', async () => {
      const onCreate = vi.fn(async () => {});
      const user = userEvent.setup();
      render(folderPanel(onCreate));
      const input = screen.getByRole('textbox', { name: 'Coding task' });
      await user.type(input, 'Build a small app');
      fireEvent.keyDown(input, { key: 'Enter' });

      await waitFor(() => expect(onCreate).toHaveBeenCalledWith(expect.objectContaining({
        projectId: null, path: 'C:\\Users\\Ian & Team\\plain folder', prompt: 'Build a small app',
      })));
      expect(pickCodeFolder).toHaveBeenCalledOnce();
      expect(localStorage.getItem('mindshub-code:last-folder')).toBe('C:\\Users\\Ian & Team\\plain folder');
    });

    it('does not start when the folder picker is cancelled from Start', async () => {
      pickCodeFolder.mockResolvedValue({ ok: false, cancelled: true });
      const onCreate = vi.fn(async () => {});
      const user = userEvent.setup();
      render(folderPanel(onCreate));
      await user.type(screen.getByRole('textbox', { name: 'Coding task' }), 'Build a small app');
      await user.click(await screen.findByRole('button', { name: /start task/i }));

      await waitFor(() => expect(pickCodeFolder).toHaveBeenCalledOnce());
      expect(onCreate).not.toHaveBeenCalled();
      expect(screen.getByText('Choose a folder to continue.')).toBeInTheDocument();
    });

    it('keeps Shift+Enter and IME composition in the prompt', async () => {
      const onCreate = vi.fn(async () => {});
      const user = userEvent.setup();
      render(folderPanel(onCreate));
      const input = screen.getByRole('textbox', { name: 'Coding task' });
      await user.type(input, 'First line{Shift>}{Enter}{/Shift}second line');
      expect(input).toHaveValue('First line\nsecond line');
      fireEvent.keyDown(input, { key: 'Enter', isComposing: true });

      expect(pickCodeFolder).not.toHaveBeenCalled();
      expect(onCreate).not.toHaveBeenCalled();
    });

    it('preselects the folder of the last folder-only task', async () => {
      localStorage.setItem('mindshub-code:last-folder', '/Users/ian/app');
      const onCreate = vi.fn(async () => {});
      const user = userEvent.setup();
      render(folderPanel(onCreate));

      expect(await screen.findByRole('button', { name: 'Change folder, currently app' })).toBeInTheDocument();
      const input = screen.getByRole('textbox', { name: 'Coding task' });
      await user.type(input, 'Add a test');
      await waitFor(() => expect(screen.getByRole('button', { name: /start task/i })).toBeEnabled());
      fireEvent.keyDown(input, { key: 'Enter' });

      await waitFor(() => expect(onCreate).toHaveBeenCalledWith(expect.objectContaining({ path: '/Users/ian/app' })));
      expect(pickCodeFolder).not.toHaveBeenCalled();
    });

    it.each([
      { settles: 'before the chosen folder', rememberedFirst: true },
      { settles: 'after the chosen folder', rememberedFirst: false },
    ])('ignores a remembered-folder check that settles $settles', async ({ rememberedFirst }) => {
      localStorage.setItem('mindshub-code:last-folder', '/Users/ian/old');
      const checks = new Map<string, (value: object) => void>();
      inspectFolder.mockImplementation((path: string) => new Promise((resolve) => { checks.set(path, resolve); }));
      pickCodeFolder.mockResolvedValue({ ok: true, path: '/Users/ian/new' });
      const found = (path: string) => ({ path, exists: true, is_directory: true, is_git: false, dirty: false });
      const onCreate = vi.fn(async () => {});
      const user = userEvent.setup();
      render(folderPanel(onCreate));
      await waitFor(() => expect(checks.has('/Users/ian/old')).toBe(true));

      await user.click(await screen.findByRole('button', { name: 'Change folder, currently old' }));
      await waitFor(() => expect(checks.has('/Users/ian/new')).toBe(true));
      const input = screen.getByRole('textbox', { name: 'Coding task' });
      await user.type(input, 'Use the new folder');

      if (rememberedFirst) {
        // The old check must not end the new folder's check early.
        await act(async () => checks.get('/Users/ian/old')!(found('/Users/ian/old')));
        expect(screen.getByRole('button', { name: /start task/i })).toBeDisabled();
        fireEvent.keyDown(input, { key: 'Enter' });
        expect(onCreate).not.toHaveBeenCalled();
        await act(async () => checks.get('/Users/ian/new')!(found('/Users/ian/new')));
      } else {
        await act(async () => checks.get('/Users/ian/new')!(found('/Users/ian/new')));
        await act(async () => checks.get('/Users/ian/old')!(found('/Users/ian/old')));
      }

      expect(localStorage.getItem('mindshub-code:last-folder')).toBe('/Users/ian/new');
      expect(screen.getByRole('button', { name: 'Change folder, currently new' })).toBeInTheDocument();
      await waitFor(() => expect(screen.getByRole('button', { name: /start task/i })).toBeEnabled());
    });

    it('ignores a folder check from a composer that has since closed', async () => {
      localStorage.setItem('mindshub-code:last-folder', '/Users/ian/old');
      const checks: Array<{ path: string; resolve: (value: object) => void }> = [];
      inspectFolder.mockImplementation((path: string) => new Promise((resolve) => { checks.push({ path, resolve }); }));
      pickCodeFolder.mockResolvedValue({ ok: true, path: '/Users/ian/new' });
      const found = (path: string) => ({ path, exists: true, is_directory: true, is_git: false, dirty: false });
      const user = userEvent.setup();
      const first = render(folderPanel());
      await waitFor(() => expect(checks).toHaveLength(1));
      first.unmount();

      render(folderPanel());
      await waitFor(() => expect(checks).toHaveLength(2));
      await user.click(await screen.findByRole('button', { name: 'Change folder, currently old' }));
      await waitFor(() => expect(checks).toHaveLength(3));
      await act(async () => checks[2].resolve(found('/Users/ian/new')));
      await act(async () => checks[0].resolve(found('/Users/ian/old')));

      expect(localStorage.getItem('mindshub-code:last-folder')).toBe('/Users/ian/new');
    });

    it('quietly forgets a remembered folder that no longer exists', async () => {
      localStorage.setItem('mindshub-code:last-folder', '/Users/ian/gone');
      inspectFolder.mockResolvedValueOnce({ path: '/Users/ian/gone', exists: false, is_directory: false, is_git: false, dirty: false });
      render(folderPanel());

      await waitFor(() => expect(inspectFolder).toHaveBeenCalledWith('/Users/ian/gone'));
      expect(await screen.findByRole('button', { name: 'Choose folder' })).toBeInTheDocument();
      expect(screen.queryByText(/no longer available/)).not.toBeInTheDocument();
      expect(localStorage.getItem('mindshub-code:last-folder')).toBeNull();
    });
  });

  it('says why Start is disabled for a project with no repositories or folders', async () => {
    const emptyProject = { ...project, folders: [], resources: [] };
    const user = userEvent.setup();
    render(<NewTaskPanel busy={false} error="" defaultEngineId="codex" defaultModel="gpt-5.6-sol"
      models={models} modelMeta={modelMeta} projects={[emptyProject]} selectedProjectId={emptyProject.id}
      onProjectChange={vi.fn()} onOpenProjectSettings={vi.fn()} onCreate={vi.fn(async () => {})} />);
    await user.type(screen.getByRole('textbox', { name: 'Coding task' }), 'Build it');

    expect(await screen.findByText('Add a repository or folder to this project in Project settings.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /start task/i })).toBeDisabled();
  });

  it('returns focus to the text box when the file dialog is cancelled', () => {
    const { container } = render(
      <NewTaskPanel
        busy={false}
        error=""
        defaultEngineId="codex"
        defaultModel="fable"
        models={models}
        modelMeta={modelMeta}
        {...projectProps}
        onCreate={vi.fn(async () => {})}
      />,
    );
    screen.getByRole('button', { name: 'Add to prompt' }).focus();
    container.querySelector('input[type=file]')!.dispatchEvent(new Event('cancel'));
    expect(screen.getByRole('textbox', { name: 'Coding task' })).toHaveFocus();
  });

  it('accepts files dropped onto the task composer', async () => {
    render(
      <NewTaskPanel
        busy={false}
        error=""
        defaultEngineId="codex"
        defaultModel="fable"
        models={models}
        modelMeta={modelMeta}
        {...projectProps}
        onCreate={vi.fn(async () => {})}
      />,
    );
    const image = new File(['image'], 'design.png', { type: 'image/png' });
    const composer = screen.getByRole('region', { name: 'Create coding task' });
    fireEvent.drop(composer, {
      dataTransfer: { files: [image], types: ['Files'] },
    });
    expect(screen.getByText('design.png')).toBeInTheDocument();
  });
});
