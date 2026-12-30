import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useCodingCatalog } from './useCodingCatalog';

import type { CodeProject, PlaybookStatus, SkillLibraryItem } from './api';

const { engines, models, pickCodeFolder, checkLibraryFolder, playbook, skillLibrary, githubRepositories } = vi.hoisted(() => ({
  githubRepositories: vi.fn(async () => ({ items: [{ full_name: 'acme/private', clone_url: 'https://github.com/acme/private.git', private: true, default_branch: 'develop', archived: false, connection_name: 'work' }], next_page: null })),
  engines: vi.fn(async () => [{ id: 'codex', label: 'Codex', adapter_version: '1', available: true }]),
  models: vi.fn(async () => ({ items: ['gpt-5.6-sol', 'fable'] })),
  pickCodeFolder: vi.fn(async () => ({ ok: true, path: '/work/new-project' })),
  checkLibraryFolder: vi.fn(async () => null),
  playbook: vi.fn<(id: string) => Promise<PlaybookStatus>>(),
  skillLibrary: vi.fn<() => Promise<{ sources: never[]; items: SkillLibraryItem[] }>>(async () => ({
    sources: [],
    items: [{
      id: 'quality-skill', kind: 'skill', name: 'Thermo-Nuclear Code Quality Review',
      description: 'Run an exacting engineering quality review.', origin: 'team',
      source_id: 'engineering', source_name: 'Engineering standards', path: 'skills/quality/SKILL.md',
      enabled: true, enabled_project_ids: [],
    }],
  })),
}));

const credentialListeners = vi.hoisted(() => new Set<() => void>());
vi.mock('../../platform/host', () => ({
  // Console links read the signed-in account (useConsoleLink).
  getAccessToken: () => Promise.resolve(null),
  onMindsHubCredentialChanged: (listener: () => void) => {
    credentialListeners.add(listener);
    return () => credentialListeners.delete(listener);
  },
  host: {
    getApiOrigin: () => 'http://localhost',
    openExternal: vi.fn(),
    openPath: vi.fn(),
    pickCodeFolder,
  },
  /* Desktop main's checks of picked extra folders and of a picked Library
     folder before its Save. */
  factoryLaunch: {
    checkExtraFolders: async (folders: readonly string[]) => folders.map(() => ({ kind: 'clear' })),
    checkLibraryFolder,
  },
}));

vi.mock('./api', () => ({
  codingApi: {
    githubRepositories,
    engines,
    models,
    playbook,
    skillLibrary,
    computers: vi.fn(async () => ({ items: [] })),
    workspaceModes: vi.fn(async () => ({ supported: ['worktree'], default: 'worktree' })),
    projectResources: vi.fn(async () => ({ items: [] })),
    resolveLocalResource: vi.fn(async (folder) => ({
      kind: 'local_folder', id: folder.id, name: folder.name, path: folder.path,
      computer_id: 'local', commands: folder.commands,
    })),
    cloneResource: vi.fn(),
    refreshSkillSource: vi.fn(),
    applySkillSource: vi.fn(),
    setProjectSkillSource: vi.fn(),
  },
}));

/* Factory's Team sources read each skill's layer; Code mode reads none. */
vi.mock('../factory/skills/useSkillLayers', () => ({ useSkillLayers: vi.fn(() => ({ load: { status: 'unavailable' }, reload: vi.fn() })) }));

vi.mock('../factory/workPicks/api', async (original) => ({
  ...await original<typeof import('../factory/workPicks/api')>(), listKindPicks: vi.fn(async () => []),
}));

import {
  FACTORY_PROJECT_EXTRA_FOLDERS_PATH, FACTORY_PROJECT_LIBRARY_FOLDER_PATH, FACTORY_PROJECT_LIBRARY_FOLDER_PLAN_PATH, FACTORY_STANDARDS_PATH,
  type ProjectLibraryFolder,
} from '../../../shared/factory-contract';
import { useSkillLayers } from '../factory/skills/useSkillLayers';
import { unsavedLibraryFolder } from '../factory/projectSettings/libraryFolderTesting';
import { codingApi, type SkillLibrarySource } from './api';
import { STALE_SETTINGS_CODE } from './projectSettingsConflict';
import { ProjectSettingsModal } from './ProjectSettingsModal';
import { resetSkillLibraryCache } from './useSkillLibrary';

const project: CodeProject = {
  schema_version: 2,
  id: 'project-1',
  name: 'MindsHub',
  folders: [{ id: 'cowork', name: 'cowork', path: '/work/cowork', base_branch: 'staging', commands: [] }],
  resources: [{ kind: 'repository', id: 'cowork', name: 'cowork', source_url: 'https://github.com/mindsdb/cowork.git', local_path: '/work/cowork', computer_id: null, default_branch: 'staging', checkout_strategy: 'worktree', commands: [] }],
  connections: [],
  environment: { variables: {}, port_names: ['PORT'] },
  default_engine_id: 'codex',
  default_model: 'gpt-5.6-sol',
  permission_mode: 'supervised',
  created_at: '2026-08-23T09:00:00Z',
  updated_at: '2026-08-23T09:00:00Z',
};

/* The team source the default skill library's item comes from, with an update fetched. */
const ENGINEERING: SkillLibrarySource = {
  id: 'engineering', name: 'Engineering standards', repository: 'https://github.com/acme/engineering-standards', branch: 'main',
  current_revision: 'a36aac54d1e2f3a4', available_revision: 'e84c7cd3a1b2c3d4', update_available: true,
  last_checked_at: '2026-12-12T09:00:00Z', item_count: 1, enabled_project_count: 0, diff: ' skills/quality/SKILL.md | 1 +', error: null,
};
const QUALITY: SkillLibraryItem = {
  id: 'quality-skill', kind: 'skill', name: 'Thermo-Nuclear Code Quality Review',
  description: 'Run an exacting engineering quality review.', origin: 'team',
  source_id: 'engineering', source_name: 'Engineering standards', path: 'skills/quality/SKILL.md',
  enabled: true, enabled_project_ids: [],
};

describe('ProjectSettingsModal', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    credentialListeners.clear();
    vi.mocked(codingApi.workspaceModes).mockResolvedValue({ supported: ['worktree'], default: 'worktree' });
    resetSkillLibraryCache();
  });

  it('returns focus to the repository trigger when Escape closes the picker', async () => {
    const user = userEvent.setup();
    render(<ProjectSettingsModal open project={null} busy={false} connections={[]}
      onClose={vi.fn()} onSave={vi.fn()} />);
    const trigger = screen.getByRole('button', { name: /^Clone a repository/ });
    await user.click(trigger);
    await user.click(screen.getByRole('button', { name: 'Paste repository URL' }));
    await user.click(screen.getByRole('textbox', { name: 'Git repository URL' }));
    await user.keyboard('{Escape}');
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    expect(trigger).toHaveFocus();
  });

  it('saves a picked repository and its required connection together, with the default branch', async () => {
    const user = userEvent.setup();
    const onSave = vi.fn(async (values) => ({ ...project, ...values } as CodeProject));
    render(<ProjectSettingsModal open project={null} busy={false} connections={[{ engine: 'github', name: 'work', display_name: 'Work', status: 'connected' }]}
      onClose={vi.fn()} onSave={onSave} />);
    await user.click(screen.getByRole('button', { name: /^(Clone a repository|Add repository)/ }));
    await user.click(await screen.findByRole('button', { name: 'acme/private Private Add' }));
    expect(screen.getByRole('textbox', { name: 'Project name' })).toHaveValue('private');
    // Creating shows no Connectors section, yet the picked account is still saved with the project.
    expect(screen.queryByRole('checkbox', { name: /Work/ })).toBeNull();
    await user.click(screen.getByRole('button', { name: /^(Create project|Save changes)$/ }));
    await waitFor(() => expect(onSave).toHaveBeenCalledWith(expect.objectContaining({
      name: 'private', resources: [expect.objectContaining({ source_url: 'https://github.com/acme/private.git', connector_name: 'work', use_connector_for_clone: true, provider: 'github', repository: 'acme/private', default_branch: 'develop' })],
      connections: [{ provider: 'github', name: 'work', label: 'Work' }],
    })));
  });

  it('shows the saved project’s working folder read-only under its name, and none while creating', async () => {
    const previousFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(async (url: RequestInfo | URL) => (String(url).endsWith('/projects/')
      ? Response.json([{ id: 'project-1', name: 'MindsHub', path: '/Users/me/Documents/mindshub', capabilities: { directoryIsExternal: true } }])
      : previousFetch(url))) as typeof fetch;
    try {
      const view = render(<ProjectSettingsModal open unified busy={false} project={project} connections={[]} onClose={vi.fn()} onSave={vi.fn()} />);
      const location = await screen.findByRole('textbox', { name: 'Working folder' });
      expect(location).toHaveValue('/Users/me/Documents/mindshub');
      expect(location).toHaveAttribute('readonly');
      const name = screen.getByRole('textbox', { name: 'Project name' });
      expect(name.compareDocumentPosition(location) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      view.unmount();

      render(<ProjectSettingsModal open busy={false} project={null} connections={[]} onClose={vi.fn()} onSave={vi.fn()} />);
      expect(screen.queryByRole('textbox', { name: 'Working folder' })).toBeNull();
    } finally {
      globalThis.fetch = previousFetch;
    }
  });

  it('saves an empty resource list on the unified store', async () => {
    const onSave = vi.fn(async () => project);
    render(<ProjectSettingsModal open unified busy={false} project={{ ...project, resources: [], folders: [] }}
      connections={[]} onClose={vi.fn()} onSave={onSave} />);
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ resources: [] })));
  });

  it('uses the revision that opened the draft and reloads the newer account before saving a branch', async () => {
    const user = userEvent.setup({ delay: null });
    const snapshot = (account: string, revision: string) => ({
      ...project, settings_revision: revision,
      resources: [{ ...project.resources[0], connector_name: account }],
      connections: [{ provider: 'github' as const, name: account, label: account }],
    });
    const old = snapshot('personal', 'old');
    const latest = snapshot('work', 'new');
    const onSave = vi.fn(async (values) => {
      if (values.expected_settings_revision !== latest.settings_revision) throw Object.assign(new Error('Project settings changed. Reload the project and apply your changes again.'), { status: 409, code: STALE_SETTINGS_CODE });
      return latest;
    });
    const props = { open: true, unified: true, busy: false, connections: [], onClose: vi.fn(), onSave, onReload: vi.fn(async () => {}) };
    const view = render(<ProjectSettingsModal {...props} project={old} />);
    await user.click(screen.getByRole('button', { name: /^cowork\b/ }));
    const branch = screen.getByRole('textbox', { name: 'Base branch' });
    await user.clear(branch);
    await user.type(branch, 'release');
    view.rerender(<ProjectSettingsModal {...props} project={latest} />);
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Project settings changed');
    expect(onSave.mock.calls[0][0]).toMatchObject({ expected_settings_revision: 'old', resources: [{ connector_name: 'personal' }] });
    expect(screen.getByRole('button', { name: 'Save changes' })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Refresh' }));
    expect(props.onReload).toHaveBeenCalledOnce();
    await waitFor(() => expect(branch).toHaveValue('staging'));
    await user.clear(branch);
    await user.type(branch, 'release');
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(onSave.mock.calls[1][0]).toMatchObject({
      expected_settings_revision: 'new', connections: [{ name: 'work' }], resources: [{ default_branch: 'release', connector_name: 'work' }],
    });
  });

  it.each([[undefined, false], [64, true]] as const)('uses the connected sidecar capacity for manual adds (%s)', (limit, canAdd) => {
    const resources = Array.from({ length: 24 }, (_, i) => ({ ...project.resources[0], id: String(i) }));
    render(<ProjectSettingsModal open unified busy={false} project={{ ...project, resources, max_project_resources: limit }}
      connections={[]} onClose={vi.fn()} onSave={vi.fn()} />);
    expect(Boolean(screen.queryByRole('button', { name: 'Add folder' }))).toBe(canAdd);
    expect(Boolean(screen.queryByRole('button', { name: 'Add repository' }))).toBe(canAdd);
  });

  it('keeps additions disabled in Code settings until imported overflow removals are saved', async () => {
    const resources = Array.from({ length: 65 }, (_, i) => ({
      ...project.resources[0], id: 'repo-' + i, name: 'Repo ' + i,
    }));
    const onSave = vi.fn(async () => project);
    render(<ProjectSettingsModal open unified busy={false} project={{ ...project, resources, max_project_resources: 64 }}
      connections={[]} onClose={vi.fn()} onSave={onSave} />);
    const user = userEvent.setup({ delay: null });
    await user.click(screen.getByRole('button', { name: 'Remove Repo 63' }));
    await user.click(screen.getByRole('button', { name: 'Remove Repo 64' }));
    expect(screen.getByRole('button', { name: 'Add repository' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Add folder' })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ resources: resources.slice(0, 63) })));
  });

  it.each([undefined, false, true])('preserves saved clone authentication (%s) without inferring it from the connection', async (useConnector) => {
    const user = userEvent.setup();
    const onSave = vi.fn(async (values) => ({ ...project, ...values } as CodeProject));
    const savedProject = {
      ...project,
      resources: project.resources.map((resource) => ({ ...resource, connector_name: 'work', use_connector_for_clone: useConnector })),
      connections: [{ provider: 'github' as const, name: 'work', label: 'Work' }],
    };
    render(<ProjectSettingsModal open project={savedProject} busy={false}
      connections={[{ engine: 'github', name: 'work', display_name: 'Work', status: 'connected' }]}
      onClose={vi.fn()} onSave={onSave} />);
    await user.click(screen.getByRole('button', { name: /^(Create project|Save changes)$/ }));
    await waitFor(() => expect(onSave).toHaveBeenCalled());
    expect(onSave.mock.calls[0][0].resources[0].use_connector_for_clone).toBe(useConnector);
    expect(onSave.mock.calls[0][0].resources[0].connector_name).toBe('work');
  });

  it('does not bind a pasted public GitHub URL to a connected account', async () => {
    const user = userEvent.setup();
    const onSave = vi.fn(async (values) => ({ ...project, ...values } as CodeProject));
    render(<ProjectSettingsModal open project={null} busy={false}
      connections={[{ engine: 'github', name: 'work', display_name: 'Work', status: 'connected' }]}
      onClose={vi.fn()} onSave={onSave} />);
    await user.click(screen.getByRole('button', { name: /^(Clone a repository|Add repository)/ }));
    await user.click(screen.getByRole('button', { name: 'Paste repository URL' }));
    await user.type(screen.getByRole('textbox', { name: 'Git repository URL' }), 'https://github.com/acme/public.git{Enter}');
    await user.click(screen.getByRole('button', { name: /^(Create project|Save changes)$/ }));
    await waitFor(() => expect(onSave).toHaveBeenCalled());
    expect(onSave.mock.calls[0][0].resources[0].use_connector_for_clone).toBeUndefined();
    expect(onSave.mock.calls[0][0].resources[0].connector_name).toBeUndefined();
  });

  it('keeps non-GitHub URL entry working and prevents URL-variant duplicates', async () => {
    const user = userEvent.setup();
    const onSave = vi.fn(async (values) => ({ ...project, ...values } as CodeProject));
    render(<ProjectSettingsModal open project={project} busy={false} connections={[]} onClose={vi.fn()} onSave={onSave} />);
    await user.click(screen.getByRole('button', { name: /^(Clone a repository|Add repository)/ }));
    await user.click(screen.getByRole('button', { name: 'Paste repository URL' }));
    const input = screen.getByRole('textbox', { name: 'Git repository URL' });
    await user.type(input, 'https://github.com/mindsdb/cowork/{Enter}');
    expect(screen.getByText('That repository is already in this project.')).toBeInTheDocument();
    await user.clear(input);
    await user.type(input, 'https://gitlab.com/acme/api.git{Enter}');
    await user.click(screen.getByRole('button', { name: /^(Create project|Save changes)$/ }));
    await waitFor(() => expect(onSave).toHaveBeenCalledWith(expect.objectContaining({
      name: 'MindsHub', resources: [project.resources[0], expect.objectContaining({ source_url: 'https://gitlab.com/acme/api.git', local_path: null, checkout_strategy: 'clone' })], connections: [],
    })));
    // Code mode clones a URL row later, on whichever computer runs it.
    expect(codingApi.cloneResource).not.toHaveBeenCalled();
    expect(pickCodeFolder).not.toHaveBeenCalled();
  });

  it('can restore a missing project connection used by an existing repository', async () => {
    const user = userEvent.setup();
    render(<ProjectSettingsModal open busy={false}
      project={{ ...project, resources: project.resources.map((resource) => ({ ...resource, connector_name: 'work' })) }}
      connections={[{ engine: 'github', name: 'work', display_name: 'Work', status: 'connected' }]}
      onClose={vi.fn()} onSave={vi.fn()} />);
    const checkbox = screen.getByRole('checkbox', { name: /Work/ });
    expect(checkbox).not.toBeChecked();
    expect(checkbox).toBeEnabled();
    await user.click(checkbox);
    expect(checkbox).toBeChecked();
    expect(checkbox).toHaveAttribute('aria-disabled', 'true');
  });

  it.each(['local', 'shared'])('refreshes an open project’s %s catalogue without resetting its draft', async (source) => {
    const user = userEvent.setup();
    const onSave = vi.fn(async (values) => ({ ...project, ...values } as CodeProject));
    function Editor() {
      const catalog = useCodingCatalog(source === 'shared');
      return <ProjectSettingsModal open project={project} connections={[]} busy={false}
        catalog={source === 'shared' ? catalog : undefined} onClose={vi.fn()} onSave={onSave} />;
    }
    render(<Editor />);
    await user.click(screen.getByRole('combobox', { name: 'Default coding model' }));
    expect(screen.getByRole('option', { name: /fable/ })).toBeInTheDocument();
    await user.keyboard('{Escape}');
    await user.clear(screen.getByRole('textbox', { name: 'Project name' }));
    await user.type(screen.getByRole('textbox', { name: 'Project name' }), 'Keep my project draft');

    models.mockResolvedValueOnce({ items: ['gpt-5.6-sol', 'new-account-model'] });
    act(() => credentialListeners.forEach((listener) => listener()));
    await waitFor(() => expect(models).toHaveBeenCalledTimes(2));
    await user.click(screen.getByRole('combobox', { name: 'Default coding model' }));
    expect(screen.getByRole('option', { name: /new-account-model/ })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: /fable/ })).not.toBeInTheDocument();
    await user.click(screen.getByRole('option', { name: /new-account-model/ }));
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(onSave).toHaveBeenCalledWith(expect.objectContaining({
      name: 'Keep my project draft', default_model: 'new-account-model', resources: project.resources,
    })));
  });

  it('asks only for a name and code while creating a project', () => {
    render(<ProjectSettingsModal open project={null} connections={[]} busy={false} onClose={vi.fn()} onSave={vi.fn()} onOpenConnectors={vi.fn()} />);

    expect(screen.getByRole('dialog', { name: 'New code project' })).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Project name' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Choose a folder/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Open Connectors' })).toBeNull();
    expect(screen.queryByText(/^(Skills|Task defaults|Environment)$/)).toBeNull();
  });

  it('offers Connectors in Project settings and keeps skills in their own group', async () => {
    const user = userEvent.setup();
    const onOpenConnectors = vi.fn();
    render(
      <ProjectSettingsModal
        open
        project={project}
        connections={[]}
        busy={false}
        onClose={vi.fn()}
        onSave={vi.fn()}
        onOpenConnectors={onOpenConnectors}
      />,
    );

    expect(screen.getByRole('dialog', { name: 'Project settings' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Open Connectors' }));
    expect(onOpenConnectors).toHaveBeenCalledOnce();
    expect(await screen.findByText('1 available')).toBeInTheDocument();
    expect(screen.getByText('Choose skills')).toBeInTheDocument();
  });

  it('enables Create project once a folder names the project', async () => {
    const user = userEvent.setup();
    render(<ProjectSettingsModal open project={null} connections={[]} busy={false} onClose={vi.fn()} onSave={vi.fn()} />);

    expect(screen.getByRole('button', { name: 'Create project' })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: /^Choose a folder/ }));
    // The first folder names the project, so nothing is missing any more.
    expect(await screen.findByText('new-project')).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Project name' })).toHaveValue('new-project');
    expect(screen.getByRole('button', { name: 'Create project' })).toBeEnabled();
    expect(screen.queryByRole('button', { name: 'Add repository' })).toBeNull();
  });

  it('turns an empty project skill picker into a path to the Skills library', async () => {
    const user = userEvent.setup();
    const onOpenSkills = vi.fn();
    skillLibrary.mockResolvedValueOnce({ sources: [], items: [] });
    render(
      <ProjectSettingsModal
        open
        project={project}
        connections={[]}
        busy={false}
        onClose={vi.fn()}
        onSave={vi.fn()}
        onOpenSkills={onOpenSkills}
      />,
    );

    await user.click(await screen.findByText('Choose skills'));
    await user.click(screen.getByRole('button', { name: 'Open Skills' }));
    expect(onOpenSkills).toHaveBeenCalledOnce();
  });

  it('shows MindsHub-maintained skills as included in Project settings', async () => {
    const user = userEvent.setup();
    skillLibrary.mockResolvedValueOnce({
      sources: [],
      items: [{
        id: 'thermo-nuclear-code-quality-review', kind: 'skill',
        name: 'Thermo-Nuclear Code Quality Review',
        description: 'Run an exacting engineering quality review.', origin: 'built_in',
        source_id: null, source_name: 'MindsHub', path: 'thermo-nuclear-code-quality-review/SKILL.md',
        enabled: true, enabled_project_ids: [],
      }],
    });
    render(
      <ProjectSettingsModal
        open
        project={project}
        connections={[]}
        busy={false}
        onClose={vi.fn()}
        onSave={vi.fn()}
      />,
    );

    await user.click(await screen.findByText('1 skill included'));
    expect(screen.getByText('Thermo-Nuclear Code Quality Review')).toBeInTheDocument();
    expect(screen.getByText('MindsHub maintained')).toBeInTheDocument();
    expect(screen.getByText('Included')).toBeInTheDocument();
    expect(screen.queryByText('0 available')).not.toBeInTheDocument();
  });

  it('summarises and exposes an existing project skill selection', async () => {
    const user = userEvent.setup();
    render(
      <ProjectSettingsModal
        open
        project={{
          ...project,
          skill_sources: [
            { source_id: 'engineering', enabled_paths: ['skills/quality/SKILL.md', 'AGENTS.md'] },
          ],
        }}
        connections={[]}
        busy={false}
        onClose={vi.fn()}
        onSave={vi.fn()}
      />,
    );

    await user.click(screen.getByText('2 skills added', { selector: 'strong' }));
    expect(screen.getByRole('checkbox', { name: /Thermo-Nuclear Code Quality Review/ })).toBeChecked();
  });

  it('assigns team skills to an existing project', async () => {
    const user = userEvent.setup();
    const onSave = vi.fn(async (values) => ({ ...project, ...values } as CodeProject));
    render(
      <ProjectSettingsModal
        open
        project={project}
        connections={[]}
        busy={false}
        onClose={vi.fn()}
        onSave={onSave}
      />,
    );

    await user.click(await screen.findByText('Choose skills'));
    await user.click(screen.getByRole('checkbox', { name: /Thermo-Nuclear Code Quality Review/ }));
    await user.click(screen.getByRole('button', { name: 'Save changes' }));

    await waitFor(() => expect(onSave).toHaveBeenCalledWith(expect.objectContaining({
      skill_sources: [{ source_id: 'engineering', enabled_paths: ['skills/quality/SKILL.md'] }],
    })));
  });

  it('removes a team skill from an existing project', async () => {
    const user = userEvent.setup();
    const onSave = vi.fn(async (values) => ({ ...project, ...values } as CodeProject));
    render(
      <ProjectSettingsModal
        open
        project={{
          ...project,
          skill_sources: [{ source_id: 'engineering', enabled_paths: ['skills/quality/SKILL.md'] }],
        }}
        connections={[]}
        busy={false}
        onClose={vi.fn()}
        onSave={onSave}
      />,
    );

    await user.click(screen.getByText('1 skill added', { selector: 'strong' }));
    await user.click(screen.getByRole('checkbox', { name: /Thermo-Nuclear Code Quality Review/ }));
    await user.click(screen.getByRole('button', { name: 'Save changes' }));

    await waitFor(() => expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ skill_sources: [] })));
  });

  it('keeps the project editor open when saving its complete configuration fails', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    const onSave = vi.fn(async () => { throw new Error('Could not assign this skill.'); });
    render(
      <ProjectSettingsModal
        open
        project={project}
        connections={[]}
        busy={false}
        onClose={onClose}
        onSave={onSave}
      />,
    );

    await user.click(await screen.findByText('Choose skills'));
    await user.click(screen.getByRole('checkbox', { name: /Thermo-Nuclear Code Quality Review/ }));
    await user.click(screen.getByRole('button', { name: 'Save changes' }));

    expect(await screen.findByText('Could not assign this skill.')).toBeInTheDocument();
    expect(screen.getByRole('dialog', { name: 'Project settings' })).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("shows a 409 that isn't a stale revision in the server's words, and keeps Save on", async () => {
    const user = userEvent.setup();
    const reason = "MindsHub already includes a team skill named 'review' from Engineering standards";
    const onSave = vi.fn(async () => { throw Object.assign(new Error(reason), { status: 409 }); });
    const changed = vi.fn();
    window.addEventListener('anton:projects-changed', changed);
    try {
      render(<ProjectSettingsModal open unified project={{ ...project, settings_revision: 'r1' }} connections={[]} busy={false}
        onClose={vi.fn()} onSave={onSave} onReload={vi.fn(async () => {})} />);
      await user.click(screen.getByRole('button', { name: 'Save changes' }));

      expect(await screen.findByRole('alert')).toHaveTextContent(reason);
      expect(screen.queryByText(/Project settings changed/)).toBeNull();
      expect(screen.getByRole('button', { name: 'Save changes' })).toBeEnabled();
      expect(screen.queryByRole('button', { name: 'Refresh' })).toBeNull();
      expect(changed).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener('anton:projects-changed', changed);
    }
  });

  it("shows Code mode's Project settings no Team sources, even beside the Factory rows, and keeps its skill picker", async () => {
    const user = userEvent.setup();
    vi.mocked(codingApi.skillLibrary).mockResolvedValueOnce({ sources: [ENGINEERING], items: [QUALITY] });
    /* The Factory rows' own reads fail here, which leaves them on screen. */
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('offline'));
    try {
      render(<ProjectSettingsModal open unified connections={[]} busy={false} onClose={vi.fn()} onSave={vi.fn()} onOpenProjectKinds={vi.fn()}
        project={{ ...project, skill_sources: [{ source_id: 'engineering', enabled_paths: [QUALITY.path] }] }} />);

      const skills = screen.getByRole('group', { name: 'Skills' });
      await user.click(within(skills).getByText('1 skill added', { selector: 'strong' }));
      expect(within(skills).getByRole('checkbox', { name: /Thermo-Nuclear Code Quality Review/ })).toBeChecked();
      expect(screen.getByRole('group', { name: 'Factory' })).toBeVisible();
      expect(screen.queryByText('Team sources')).toBeNull();
      expect(screen.queryByText('Update available')).toBeNull();
      expect(screen.queryByText(/Updates every project/)).toBeNull();
      for (const name of ['Show changes', 'Apply', /Add a source/]) expect(screen.queryByRole('button', { name })).toBeNull();
      expect(screen.queryByRole('switch', { name: /Thermo-Nuclear Code Quality Review/ })).toBeNull();
      expect(codingApi.refreshSkillSource).not.toHaveBeenCalled();
      expect(useSkillLayers).not.toHaveBeenCalled();
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("shows Factory's Team sources in place of Code's skill picker, and saves their switches with Save changes", async () => {
    const user = userEvent.setup();
    vi.mocked(codingApi.skillLibrary).mockResolvedValue({ sources: [ENGINEERING], items: [QUALITY] });
    vi.mocked(codingApi.refreshSkillSource).mockResolvedValue(ENGINEERING);
    const onSave = vi.fn(async (values) => ({ ...project, ...values } as CodeProject));
    try {
      render(<ProjectSettingsModal open unified project={project} connections={[]} busy={false} onClose={vi.fn()} onSave={onSave} teamSources={{}} />);

      const skills = screen.getByRole('group', { name: 'Skills' });
      expect(within(skills).getByText('Team sources')).toBeVisible();
      expect(within(skills).queryByText('Choose skills')).toBeNull();
      const quality = await within(skills).findByRole('switch', { name: 'Thermo-Nuclear Code Quality Review in MindsHub' });
      await waitFor(() => expect(codingApi.refreshSkillSource).toHaveBeenCalledExactlyOnceWith('engineering'));
      expect(within(skills).getByText('Updates every project that uses Engineering standards')).toBeVisible();

      await user.click(quality);
      expect(quality).toBeChecked();
      expect(onSave).not.toHaveBeenCalled();
      expect(codingApi.setProjectSkillSource).not.toHaveBeenCalled();
      await user.click(screen.getByRole('button', { name: 'Save changes' }));
      await waitFor(() => expect(onSave).toHaveBeenCalledWith(expect.objectContaining({
        skill_sources: [{ source_id: 'engineering', enabled_paths: ['skills/quality/SKILL.md'] }],
      })));
    } finally {
      vi.mocked(codingApi.skillLibrary).mockReset();
      vi.mocked(codingApi.refreshSkillSource).mockReset();
    }
  });

  it("saves a team standard's switch while the read of the user's own standards is still on its way", async () => {
    const user = userEvent.setup();
    const coding: SkillLibraryItem = {
      ...QUALITY, id: 'coding-standards', kind: 'standard', standard: 'coding', name: 'coding-standards.md', description: '',
      path: 'standards/coding-standards.md',
    };
    vi.mocked(codingApi.skillLibrary).mockResolvedValue({ sources: [ENGINEERING], items: [coding] });
    vi.mocked(codingApi.refreshSkillSource).mockResolvedValue(ENGINEERING);
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      if (String(input).endsWith(FACTORY_STANDARDS_PATH)) return new Promise<Response>(() => {});
      throw new Error(`Unexpected ${String(input)}`);
    });
    const onSave = vi.fn(async (values) => ({ ...project, ...values } as CodeProject));
    try {
      render(<ProjectSettingsModal open unified project={project} connections={[]} busy={false} onClose={vi.fn()} onSave={onSave} teamSources={{}} />);
      await user.click(await screen.findByRole('switch', { name: 'coding-standards.md in MindsHub' }));
      await waitFor(() => expect(fetchSpy.mock.calls.some(([input]) => String(input).endsWith(FACTORY_STANDARDS_PATH))).toBe(true));
      await user.click(screen.getByRole('button', { name: 'Save changes' }));
      await waitFor(() => expect(onSave).toHaveBeenCalledWith(expect.objectContaining({
        skill_sources: [{ source_id: 'engineering', enabled_paths: ['standards/coding-standards.md'] }],
      })));
    } finally {
      fetchSpy.mockRestore();
      vi.mocked(codingApi.skillLibrary).mockReset();
      vi.mocked(codingApi.refreshSkillSource).mockReset();
    }
  });

  it('scrolls to the message each time a save is refused, and not to an error from opening', async () => {
    const user = userEvent.setup();
    const refusal = 'atlas can’t use AGENTS.md from factory-skills: it is 97,657 bytes, and agents load at most 96,000.';
    const scrolled: { text: string | null; options: unknown }[] = [];
    const original = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = function scrollIntoView(options) { scrolled.push({ text: this.textContent, options }); };
    playbook.mockRejectedValueOnce(new Error('offline'));
    try {
      const withPlaybook = { ...project, playbook: { repository: 'git@github.com:mindsdb/atlas.git', branch: 'main' } };
      render(<ProjectSettingsModal open project={withPlaybook} connections={[]} busy={false} onClose={vi.fn()}
        onSave={vi.fn().mockRejectedValue(Object.assign(new Error(refusal), { status: 409 }))} />);
      expect(await screen.findByText('offline')).toBeInTheDocument();
      expect(scrolled).toEqual([]);
      const save = screen.getByRole('button', { name: 'Save changes' });
      for (const refusals of [1, 2]) {
        await user.click(save);
        await waitFor(() => expect(scrolled).toHaveLength(refusals));
        expect(screen.getByText(refusal)).toBeVisible();
        expect(scrolled.at(-1)).toEqual({ text: expect.stringContaining(refusal), options: { block: 'end' } });
        await waitFor(() => expect(save).toBeEnabled());
      }
    } finally {
      Element.prototype.scrollIntoView = original;
    }
  });

  it("saves an unsaved Extra folders list with Save changes first, and stays open when the list is refused", async () => {
    const user = userEvent.setup();
    const route = FACTORY_PROJECT_EXTRA_FOLDERS_PATH.replace('{project_id}', project.id);
    const notes = '/work/factory-notes';
    const prompts = '/work/factory-prompts';
    const puts: unknown[] = [];
    let reply = () => Response.json({ detail: { code: 'folder_missing', folder: prompts } }, { status: 422 });
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      if (!String(input).endsWith(route)) throw new Error(`Unexpected ${String(input)}`);
      if ((init?.method ?? 'GET') === 'GET') return Response.json({ project_id: project.id, folders: [notes, prompts] });
      puts.push(JSON.parse(String(init?.body)));
      return reply();
    });
    const onClose = vi.fn();
    const onSave = vi.fn(async () => project);
    try {
      render(<ProjectSettingsModal open project={project} connections={[]} busy={false} onClose={onClose} onSave={onSave} onOpenProjectKinds={vi.fn()} />);
      await user.click(await screen.findByRole('button', { name: /^Remove .*factory-notes$/ }));

      await user.click(screen.getByRole('button', { name: 'Save changes' }));
      expect(await within(screen.getByRole('group', { name: 'Extra folders' })).findByRole('alert')).toBeVisible();
      expect(puts).toEqual([{ folders: [prompts] }]);
      expect(onSave).not.toHaveBeenCalled();
      expect(onClose).not.toHaveBeenCalled();

      reply = () => Response.json({ project_id: project.id, folders: [prompts] });
      await user.click(screen.getByRole('button', { name: 'Save changes' }));
      await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
      expect(puts).toEqual([{ folders: [prompts] }, { folders: [prompts] }]);
      expect(onSave).toHaveBeenCalledTimes(1);
    } finally {
      fetchSpy.mockRestore();
    }
  });

  /* A Library folder's Save can't be undone, so only the row's own Save
     saves a picked folder. */
  it('saves the rest with Save changes but stays open while a picked Library folder is unsaved, and asks for its own Save', async () => {
    const user = userEvent.setup();
    const libraryRoute = FACTORY_PROJECT_LIBRARY_FOLDER_PATH.replace('{project_id}', project.id);
    const extraRoute = FACTORY_PROJECT_EXTRA_FOLDERS_PATH.replace('{project_id}', project.id);
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      if ((init?.method ?? 'GET') !== 'GET') throw new Error(`Unexpected ${init?.method} ${url}`);
      if (url.endsWith(libraryRoute)) {
        return Response.json(unsavedLibraryFolder(project.id));
      }
      if (url.endsWith(extraRoute)) return Response.json({ project_id: project.id, folders: [] });
      throw new Error(`Unexpected ${url}`);
    });
    pickCodeFolder.mockResolvedValueOnce({ ok: true, path: '/work/notes' });
    const onClose = vi.fn();
    let revision = 1;
    const onSave = vi.fn<(values: unknown) => Promise<CodeProject>>(async () => ({ ...project, settings_revision: `r${++revision}` }));
    try {
      render(<ProjectSettingsModal open project={{ ...project, settings_revision: 'r1' }} connections={[]} busy={false}
        onClose={onClose} onSave={onSave} onOpenProjectKinds={vi.fn()} />);
      await user.click(await screen.findByRole('button', { name: 'Change folder… · Library folder' }));
      expect(await screen.findByText('/work/notes')).toBeVisible();

      await user.click(screen.getByRole('button', { name: 'Save changes' }));
      expect(await screen.findByText('This folder isn’t saved yet. Save it with the button beside it, or close the dialog to drop it.')).toBeVisible();
      expect(onSave).toHaveBeenCalledTimes(1);
      expect(onSave.mock.calls[0][0]).toMatchObject({ expected_settings_revision: 'r1' });
      expect(onClose).not.toHaveBeenCalled();
      expect(screen.getByRole('button', { name: 'Save folder… · Library folder' })).toBeEnabled();
      expect(screen.queryByRole('dialog', { name: 'Save this Library folder?' }), 'Save changes never asks to save the folder').toBeNull();
      expect(fetchSpy.mock.calls.map(([, init]) => init?.method ?? 'GET').filter((method) => method !== 'GET')).toEqual([]);

      await user.click(screen.getByRole('button', { name: 'Save changes' }));
      await waitFor(() => expect(onSave).toHaveBeenCalledTimes(2));
      expect(onSave.mock.calls[1][0], "the next Save checks against the revision this one saved").toMatchObject({ expected_settings_revision: 'r2' });
      expect(onClose).not.toHaveBeenCalled();
      await user.click(screen.getByRole('button', { name: 'Cancel' }));
      expect(onClose).toHaveBeenCalledTimes(1);
    } finally {
      fetchSpy.mockRestore();
    }
  });

  /* The Library folder's Save dialog opens over Project settings. */
  const dismissals: [string, (user: ReturnType<typeof userEvent.setup>, dialog: HTMLElement) => Promise<void>][] = [
    ['Cancel', (user, dialog) => user.click(within(dialog).getByRole('button', { name: 'Cancel' }))],
    ['Esc', (user) => user.keyboard('{Escape}')],
    ['the X', (user, dialog) => user.click(within(dialog).getByRole('button', { name: 'Close' }))],
    /* The Save dialog's viewport covers the window around it, Project settings
       included, so a click outside the Save dialog lands on that viewport. */
    ['a click outside', (user, dialog) => user.click(dialog.parentElement!)],
  ];

  it.each(dismissals)('closes only the Library folder’s Save dialog on %s, with nothing sent and the other edits kept', async (_way, dismiss) => {
    const user = userEvent.setup();
    const libraryRoute = FACTORY_PROJECT_LIBRARY_FOLDER_PATH.replace('{project_id}', project.id);
    const extraRoute = FACTORY_PROJECT_EXTRA_FOLDERS_PATH.replace('{project_id}', project.id);
    const planRoute = FACTORY_PROJECT_LIBRARY_FOLDER_PLAN_PATH.replace('{project_id}', project.id);
    const unsaved = unsavedLibraryFolder(project.id);
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      if (url.endsWith(libraryRoute) && method === 'GET') return Response.json(unsaved);
      if (url.endsWith(libraryRoute) && method === 'PATCH') {
        return Response.json({ ...unsaved, folder: '/work/notes', saved_at: '2026-12-17T05:00:00Z', run: {
          id: 1, kind: 'save', phase: 'listed', found: 0, total: 0, done: 0, listed: 0, unlisted_files: 0, unread_folders: 0,
          skipped_files: [], failed_in: null, reason: null,
        } });
      }
      if (url.endsWith(extraRoute) && method === 'GET') return Response.json({ project_id: project.id, folders: [] });
      if (url.endsWith(planRoute) && method === 'POST') return Response.json({ project_page_files: [] });
      throw new Error(`Unexpected ${method} ${url}`);
    });
    /* The requests that read or write a setting. The plan Save folder… asks
       before its dialog opens reads the folder and writes nothing. */
    const methods = () => fetchSpy.mock.calls.filter(([input]) => !String(input).endsWith(planRoute))
      .map(([, init]) => init?.method ?? 'GET');
    pickCodeFolder.mockResolvedValueOnce({ ok: true, path: '/work/notes' });
    const onClose = vi.fn();
    try {
      render(<ProjectSettingsModal open project={project} connections={[]} busy={false}
        onClose={onClose} onSave={vi.fn()} onOpenProjectKinds={vi.fn()} />);
      const name = screen.getByRole('textbox', { name: 'Project name' });
      await user.clear(name);
      await user.type(name, 'Renamed');
      await user.click(await screen.findByRole('button', { name: 'Change folder… · Library folder' }));
      expect(await screen.findByText('/work/notes')).toBeVisible();

      await user.click(screen.getByRole('button', { name: 'Save folder… · Library folder' }));
      await dismiss(user, screen.getByRole('dialog', { name: 'Save this Library folder?' }));
      await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Save this Library folder?' })).toBeNull());
      expect(screen.getByRole('dialog', { name: 'Project settings' })).toBeVisible();
      expect(onClose).not.toHaveBeenCalled();
      expect(screen.getByRole('textbox', { name: 'Project name' })).toHaveValue('Renamed');
      expect(screen.getByText('/work/notes')).toBeVisible();
      expect(methods().filter((method) => method !== 'GET'), 'nothing is saved').toEqual([]);

      await user.click(screen.getByRole('button', { name: 'Save folder… · Library folder' }));
      await user.click(within(screen.getByRole('dialog', { name: 'Save this Library folder?' })).getByRole('button', { name: 'Save folder' }));
      expect(await screen.findByRole('button', { name: 'Look for new files' })).toBeVisible();
      expect(methods().filter((method) => method !== 'GET')).toEqual(['PATCH']);
      expect(checkLibraryFolder).toHaveBeenCalledExactlyOnceWith('/work/notes');
      expect(screen.getByRole('textbox', { name: 'Project name' }), 'the folder’s Save leaves the other edits unsaved').toHaveValue('Renamed');
      expect(onClose).not.toHaveBeenCalled();
    } finally {
      fetchSpy.mockRestore();
    }
  });

  /* The Save answers once the folder is saved, and the sidecar lists it in a
     run of its own, which the folder's GET reports. Closing Project settings
     mid-Save drops nothing, and opening it again shows that run. */
  it('shows the Library folder Save’s progress again, and reads it again, when Project settings closes mid-Save and opens again', async () => {
    const user = userEvent.setup();
    const libraryRoute = FACTORY_PROJECT_LIBRARY_FOLDER_PATH.replace('{project_id}', project.id);
    const extraRoute = FACTORY_PROJECT_EXTRA_FOLDERS_PATH.replace('{project_id}', project.id);
    const planRoute = FACTORY_PROJECT_LIBRARY_FOLDER_PLAN_PATH.replace('{project_id}', project.id);
    const unsaved = unsavedLibraryFolder(project.id);
    const run = (done: number): ProjectLibraryFolder['run'] => (done === 0
      ? { id: 5, kind: 'save', phase: 'finding', found: 1_200, total: null, done: 0, listed: 0, unlisted_files: 0, unread_folders: 0, skipped_files: [], failed_in: null, reason: null }
      : { id: 5, kind: 'save', phase: 'listing', found: 3_200, total: 3_200, done, listed: done, unlisted_files: 0, unread_folders: 0, skipped_files: [], failed_in: null, reason: null });
    let library = unsaved;
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      if (url.endsWith(libraryRoute) && method === 'GET') return Response.json(library);
      /* The Save's answer waits while its walk finds files. */
      if (url.endsWith(libraryRoute) && method === 'PATCH') return new Promise<Response>(() => {});
      if (url.endsWith(extraRoute) && method === 'GET') return Response.json({ project_id: project.id, folders: [] });
      if (url.endsWith(planRoute) && method === 'POST') return Response.json({ project_page_files: [] });
      throw new Error(`Unexpected ${method} ${url}`);
    });
    const reads = () => fetchSpy.mock.calls.filter(([input, init]) => String(input).endsWith(libraryRoute) && (init?.method ?? 'GET') === 'GET').length;
    const dialog = (open: boolean) => <ProjectSettingsModal open={open} project={project} connections={[]} busy={false}
      onClose={vi.fn()} onSave={vi.fn()} onOpenProjectKinds={vi.fn()} />;
    pickCodeFolder.mockResolvedValueOnce({ ok: true, path: '/work/notes' });
    try {
      const view = render(dialog(true));
      await user.click(await screen.findByRole('button', { name: 'Change folder… · Library folder' }));
      await user.click(screen.getByRole('button', { name: 'Save folder… · Library folder' }));
      library = { ...unsaved, run: run(0) };
      await user.click(within(screen.getByRole('dialog', { name: 'Save this Library folder?' })).getByRole('button', { name: 'Save folder' }));
      expect(await screen.findByText('Finding files: 1,200 so far', {}, { timeout: 1_000 })).toBeVisible();

      view.rerender(dialog(false));
      const closed = reads();
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 1_100)); });
      expect(reads(), 'closed Project settings reads nothing').toBe(closed);

      library = { ...unsaved, folder: '/work/notes', saved_at: '2026-12-17T05:00:00Z', run: run(1_200) };
      view.rerender(dialog(true));
      expect(await screen.findByText('Listing 1,200 of 3,200 files')).toBeVisible();
      expect(screen.getByRole('button', { name: 'Look for new files' })).toHaveAttribute('aria-disabled', 'true');
      library = { ...library, run: run(2_000) };
      expect(await screen.findByText('Listing 2,000 of 3,200 files', {}, { timeout: 1_500 }), 'the row reads the run again').toBeVisible();
    } finally {
      fetchSpy.mockRestore();
    }
  });

  /* Save changes stays off while the Library folder row shows an overlap
     refusal for its pick, and turns back on with a change that may clear
     it. */
  describe('while the Library folder row shows an overlap refusal', () => {
    const OVERLAP = 'This folder overlaps /work/notes, a folder this project lists, where its agents edit files without asking. '
      + 'Remove it from this project’s folders in this dialog, or pick a folder outside it.';
    const withNotes: CodeProject = {
      ...project,
      resources: [...project.resources!, { kind: 'local_folder', id: 'notes', name: 'notes', path: '/work/notes', computer_id: 'local', commands: [] }],
    };
    const overlap = () => Response.json({ detail: {
      error: 'library_folder_project_folder', project_name: 'MindsHub', folder: '/work/notes', folder_kind: 'listed', this_project: true,
    } }, { status: 409 });
    let planAnswer: () => Response;
    beforeEach(() => {
      planAnswer = overlap;
      const libraryRoute = FACTORY_PROJECT_LIBRARY_FOLDER_PATH.replace('{project_id}', project.id);
      const extraRoute = FACTORY_PROJECT_EXTRA_FOLDERS_PATH.replace('{project_id}', project.id);
      const planRoute = FACTORY_PROJECT_LIBRARY_FOLDER_PLAN_PATH.replace('{project_id}', project.id);
      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
        const url = String(input);
        const method = init?.method ?? 'GET';
        if (url.endsWith(libraryRoute) && method === 'GET') return Response.json(unsavedLibraryFolder(project.id));
        if (url.endsWith(extraRoute) && method === 'GET') return Response.json({ project_id: project.id, folders: [] });
        if (url.endsWith(planRoute) && method === 'POST') return planAnswer();
        throw new Error(`Unexpected ${method} ${url}`);
      });
      return () => fetchSpy.mockRestore();
    });

    const saveChanges = () => screen.getByRole('button', { name: 'Save changes' });
    const dialog = (open: boolean) => <ProjectSettingsModal open={open} project={withNotes} connections={[]} busy={false}
      onClose={vi.fn()} onSave={vi.fn()} onOpenProjectKinds={vi.fn()} />;

    /* Picks a folder inside the listed /work/notes and asks to save it, which the plan refuses. */
    async function refuse(user: ReturnType<typeof userEvent.setup>, line: string) {
      pickCodeFolder.mockResolvedValueOnce({ ok: true, path: '/work/notes/docs' });
      await user.click(await screen.findByRole('button', { name: 'Change folder… · Library folder' }));
      expect(saveChanges()).toBeEnabled();
      await user.click(screen.getByRole('button', { name: 'Save folder… · Library folder' }));
      expect(await screen.findByText(line)).toBeVisible();
    }

    it('turns Save changes off, and back on when another folder is picked', async () => {
      const user = userEvent.setup();
      render(dialog(true));
      await refuse(user, OVERLAP);
      await waitFor(() => expect(saveChanges()).toBeDisabled());
      pickCodeFolder.mockResolvedValueOnce({ ok: true, path: '/work/elsewhere' });
      await user.click(screen.getByRole('button', { name: 'Change folder… · Library folder' }));
      expect(await screen.findByText('/work/elsewhere')).toBeVisible();
      await waitFor(() => expect(saveChanges()).toBeEnabled());
    });

    it('turns Save changes back on when the dialog closes, which drops the pick, and opens again', async () => {
      const user = userEvent.setup();
      const view = render(dialog(true));
      await refuse(user, OVERLAP);
      await waitFor(() => expect(saveChanges()).toBeDisabled());
      view.rerender(dialog(false));
      view.rerender(dialog(true));
      expect(await screen.findByRole('button', { name: 'Change folder… · Library folder' })).toBeVisible();
      expect(screen.queryByText(OVERLAP)).toBeNull();
      await waitFor(() => expect(saveChanges()).toBeEnabled());
    });

    it("turns Save changes back on when the project's folders change in the dialog, so the change can be saved", async () => {
      const user = userEvent.setup();
      render(dialog(true));
      await refuse(user, OVERLAP);
      await waitFor(() => expect(saveChanges()).toBeDisabled());
      await user.click(screen.getByRole('button', { name: 'Remove notes' }));
      expect(saveChanges()).toBeEnabled();
      expect(screen.getByText(OVERLAP), 'the row keeps its line until the next Save folder…').toBeVisible();
    });

    it('leaves Save changes on for a refusal that is not an overlap', async () => {
      const user = userEvent.setup();
      planAnswer = () => Response.json({ detail: { error: 'library_folder_unreadable' } }, { status: 409 });
      render(dialog(true));
      await refuse(user, 'Cowork can’t open this folder. Check that Cowork may read it, or pick another folder.');
      /* Lets the row's report reach the dialog, as an overlap's does. */
      await act(async () => {});
      expect(saveChanges()).toBeEnabled();
    });
  });

  it('uses the first-class Connectors section and routes account management to Connectors', async () => {
    const user = userEvent.setup();
    const onOpenConnectors = vi.fn();
    render(
      <ProjectSettingsModal
        open
        project={project}
        connections={[
          { engine: 'github', name: 'work', display_name: 'MindsDB GitHub', status: 'connected' },
          { engine: 'slack', name: 'ignored', display_name: 'Slack', status: 'connected' },
        ]}
        busy={false}
        onClose={vi.fn()}
        onSave={vi.fn()}
        onOpenConnectors={onOpenConnectors}
      />,
    );

    expect(screen.getByText('Connectors')).toBeInTheDocument();
    expect(screen.getByText('MindsDB GitHub')).toBeInTheDocument();
    expect(screen.queryByText('Slack')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Manage connectors' }));
    expect(onOpenConnectors).toHaveBeenCalledOnce();
  });

  it('persists project task defaults through the shared model picker', async () => {
    const user = userEvent.setup();
    const onSave = vi.fn(async (values) => ({ ...project, ...values } as CodeProject));
    render(
      <ProjectSettingsModal
        open
        project={project}
        connections={[]}
        busy={false}
        models={[
          { id: 'gpt-5.6-sol', name: 'GPT-5.6 Sol' },
          { id: 'fable', name: 'Claude Fable 5' },
        ]}
        modelMeta={{ modelProviders: { 'gpt-5.6-sol': 'openai', fable: 'anthropic' } }}
        onClose={vi.fn()}
        onSave={onSave}
      />,
    );

    await user.click(await screen.findByRole('combobox', { name: 'Default coding model' }));
    await user.click(screen.getByRole('option', { name: 'Claude Fable 5' }));
    await user.click(screen.getByRole('combobox', { name: 'Default coding permissions' }));
    await user.click(screen.getByRole('option', { name: 'Approve for me' }));
    await user.click(screen.getByRole('button', { name: 'Save changes' }));

    await waitFor(() => expect(onSave).toHaveBeenCalledWith(expect.objectContaining({
      default_engine_id: 'codex',
      default_model: 'fable',
      permission_mode: 'workspace',
    })));
  });

  it('saves where the project’s tasks work when this computer offers a choice', async () => {
    vi.mocked(codingApi.workspaceModes).mockResolvedValue({ supported: ['worktree', 'in_place'], default: 'worktree' });
    const user = userEvent.setup();
    const onSave = vi.fn(async (values) => ({ ...project, ...values } as CodeProject));
    render(
      <ProjectSettingsModal
        open
        project={project}
        connections={[]}
        busy={false}
        models={[{ id: 'gpt-5.6-sol', name: 'GPT-5.6 Sol' }]}
        modelMeta={{ modelProviders: { 'gpt-5.6-sol': 'openai' } }}
        onClose={vi.fn()}
        onSave={onSave}
      />,
    );

    const picker = await screen.findByRole('combobox', { name: 'Default task workspace' });
    expect(picker).toHaveTextContent('Default');
    expect(codingApi.workspaceModes).toHaveBeenCalledWith('project-1');
    await user.click(picker);
    await user.click(screen.getByRole('option', { name: 'Local' }));
    await user.click(screen.getByRole('button', { name: 'Save changes' }));

    await waitFor(() => expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ default_workspace_mode: 'in_place' })));
  });

  it('hides the workspace default where tasks can only be isolated', async () => {
    const onSave = vi.fn(async (values) => ({ ...project, ...values } as CodeProject));
    render(
      <ProjectSettingsModal
        open
        project={{ ...project, default_workspace_mode: 'worktree' }}
        connections={[]}
        busy={false}
        models={[{ id: 'gpt-5.6-sol', name: 'GPT-5.6 Sol' }]}
        modelMeta={{ modelProviders: { 'gpt-5.6-sol': 'openai' } }}
        onClose={vi.fn()}
        onSave={onSave}
      />,
    );

    await screen.findByRole('combobox', { name: 'Default coding permissions' });
    await waitFor(() => expect(codingApi.workspaceModes).toHaveBeenCalled());
    expect(screen.queryByRole('combobox', { name: 'Default task workspace' })).not.toBeInTheDocument();
    // A saved default is kept as it was.
    await userEvent.setup().click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ default_workspace_mode: 'worktree' })));
  });

  it('fills its form when it was hidden before it first showed, and hides again with the edits', async () => {
    const user = userEvent.setup();
    const props = { project, connections: [], busy: false, onClose: vi.fn(), onSave: vi.fn() };
    const { rerender } = render(<ProjectSettingsModal {...props} open={false} suspended />);
    rerender(<ProjectSettingsModal {...props} open />);
    const name = screen.getByRole('textbox', { name: 'Project name' });
    expect(name).toHaveValue(project.name);
    await user.type(name, ' draft');
    rerender(<ProjectSettingsModal {...props} open={false} suspended />);
    rerender(<ProjectSettingsModal {...props} open={false} suspended busy />);
    rerender(<ProjectSettingsModal {...props} open />);
    expect(screen.getByRole('textbox', { name: 'Project name' })).toHaveValue(`${project.name} draft`);
  });

  it('preserves unsaved settings while the user connects a developer account', async () => {
    const user = userEvent.setup();
    const props = {
      project: { ...project, settings_revision: 'original' },
      connections: [],
      busy: false,
      onClose: vi.fn(),
      onSave: vi.fn(),
    };
    const { rerender } = render(<ProjectSettingsModal {...props} open suspended={false} />);
    const name = screen.getByRole('textbox', { name: 'Project name' });
    await user.clear(name);
    await user.type(name, 'Unsaved project name');

    rerender(<ProjectSettingsModal {...props} open={false} suspended />);
    const connected = { ...project, settings_revision: 'after-connect', connections: [{ provider: 'github' as const, name: 'work', label: 'Work' }] };
    rerender(<ProjectSettingsModal {...props} project={connected} open suspended={false}
      connectorWrite={{ projectId: project.id, from: 'original', to: 'after-connect' }} />);

    expect(screen.getByRole('textbox', { name: 'Project name' })).toHaveValue('Unsaved project name');
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(props.onSave).toHaveBeenCalledWith(expect.objectContaining({
      expected_settings_revision: 'after-connect', connections: [{ provider: 'github', name: 'work', label: 'Work' }],
    }));
  });

  it('keeps a cleared connection cleared when the project refreshes', async () => {
    const user = userEvent.setup();
    const saved = { ...project, connections: [{ provider: 'github' as const, name: 'work', label: 'Work' }] };
    const props = {
      open: true,
      connections: [{ engine: 'github', name: 'work', display_name: 'Work', status: 'connected' as const }],
      busy: false,
      onClose: vi.fn(),
      onSave: vi.fn(),
      onOpenConnectors: vi.fn(),
    };
    const { rerender } = render(<ProjectSettingsModal {...props} project={saved} />);
    const checkbox = screen.getByRole('checkbox', { name: /Work/ });
    expect(checkbox).toBeChecked();
    await user.click(checkbox);
    expect(checkbox).not.toBeChecked();

    rerender(<ProjectSettingsModal {...props} project={{ ...saved, connections: [...saved.connections] }} />);
    expect(screen.getByRole('checkbox', { name: /Work/ })).not.toBeChecked();
  });

  it('resolves the legacy default id to the live GPT 5.6 Sol catalog model', async () => {
    models.mockResolvedValueOnce({ items: ['gpt', 'gpt-codex'] });
    render(
      <ProjectSettingsModal
        open
        project={project}
        connections={[]}
        busy={false}
        defaultModel="gpt-5.6-sol"
        models={[
          { id: 'gpt', name: 'GPT 5.6 Sol' },
          { id: 'gpt-codex', name: 'GPT 5.3 Codex' },
        ]}
        modelMeta={{ modelProviders: { gpt: 'openai', 'gpt-codex': 'openai' } }}
        onClose={vi.fn()}
        onSave={vi.fn()}
      />,
    );

    await waitFor(() => expect(screen.getByRole('combobox', { name: 'Default coding agent' })).toHaveTextContent('Codex'));
    expect(await screen.findByRole('combobox', { name: 'Default coding model' })).toHaveTextContent('GPT 5.6 Sol');
  });

  it('stores the live catalog id for a project saved with the legacy GPT 5.6 Sol id', async () => {
    const user = userEvent.setup();
    const onSave = vi.fn(async (values) => ({ ...project, ...values } as CodeProject));
    const modelIds = ['gpt', 'gpt-codex'];
    const props = {
      project,
      connections: [],
      busy: false,
      defaultModel: 'gpt-5.6-sol',
      models: [
        { id: 'gpt', name: 'GPT 5.6 Sol' },
        { id: 'gpt-codex', name: 'GPT 5.3 Codex' },
      ],
      modelMeta: { modelProviders: { gpt: 'openai', 'gpt-codex': 'openai' } },
      catalog: {
        revision: 0,
        engines: [{ id: 'codex', label: 'Codex', adapter_version: '1', available: true }],
        enginesLoading: false,
        error: '',
        modelError: () => '',
        modelIds: () => modelIds,
        modelsLoading: () => false,
        loadModels: async () => {},
      },
      onClose: vi.fn(),
      onSave,
    };
    const { rerender } = render(<ProjectSettingsModal {...props} open={false} />);

    rerender(<ProjectSettingsModal {...props} open />);

    expect(screen.getByRole('combobox', { name: 'Default coding model' })).toHaveTextContent('GPT 5.6 Sol');
    await user.click(screen.getByRole('button', { name: 'Save changes' }));

    await waitFor(() => expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ default_model: 'gpt' })));
  });

  it('ignores a playbook status that arrives after the editor moved to another project', async () => {
    const late = new Promise<PlaybookStatus>((resolve) => {
      setTimeout(() => resolve({ configured: true, update_available: true, current_revision: 'aaaaaaaa1111', items: [], diff: 'stale' }), 0);
    });
    playbook
      .mockReturnValueOnce(late)
      .mockResolvedValue({ configured: true, update_available: false, current_revision: 'bbbbbbbb2222', items: [], diff: '' });
    const withPlaybook = (id: string): CodeProject => ({
      ...project, id, name: id, playbook: { repository: `git@github.com:mindsdb/${id}.git`, branch: 'main' },
    });
    const props = { connections: [], busy: false, onClose: vi.fn(), onSave: vi.fn() };
    const view = render(<ProjectSettingsModal {...props} open project={withPlaybook('project-a')} />);

    view.rerender(<ProjectSettingsModal {...props} open project={withPlaybook('project-b')} />);
    await userEvent.setup().click(screen.getByRole('button', { name: 'Details' }));
    expect(await screen.findByText('bbbbbbbb')).toBeInTheDocument();
    await act(async () => { await late; });

    expect(screen.getByText('bbbbbbbb')).toBeInTheDocument();
    expect(screen.queryByText('Update available')).toBeNull();
  });

  it('saves a default reasoning effort for the project', async () => {
    const onSave = vi.fn(async () => project);
    const user = userEvent.setup();
    render(
      <ProjectSettingsModal
        open
        project={project}
        connections={[]}
        busy={false}
        models={[{ id: 'gpt-5.6-sol', name: 'GPT 5.6 Sol' }]}
        modelMeta={{
          modelProviders: { 'gpt-5.6-sol': 'openai' },
          modelEfforts: { 'gpt-5.6-sol': { efforts: ['none', 'low', 'medium', 'high', 'xhigh', 'max'], default: 'medium' } },
        }}
        onClose={vi.fn()}
        onSave={onSave}
      />,
    );

    const effort = await screen.findByRole('combobox', { name: 'Default reasoning effort' });
    expect(effort).toHaveTextContent('Model default');
    await user.click(effort);
    expect(screen.getAllByRole('option').map((option) => option.textContent)).toEqual([
      'Model defaultMedium', 'None', 'Low', 'Medium', 'High', 'Xhigh', 'Max',
    ]);
    await user.click(screen.getByRole('option', { name: /^Low/ }));
    await user.click(screen.getByRole('button', { name: 'Save changes' }));

    await waitFor(() => expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ default_reasoning_effort: 'low' })));
  });

  it('offers no reasoning default for a model that advertises no levels', async () => {
    render(
      <ProjectSettingsModal
        open
        project={project}
        connections={[]}
        busy={false}
        models={[{ id: 'gpt-5.6-sol', name: 'GPT 5.6 Sol' }]}
        modelMeta={{ modelProviders: { 'gpt-5.6-sol': 'openai' }, modelEfforts: {} }}
        onClose={vi.fn()}
        onSave={vi.fn(async () => project)}
      />,
    );

    expect(await screen.findByRole('combobox', { name: 'Default coding model' })).toBeInTheDocument();
    expect(screen.queryByRole('combobox', { name: 'Default reasoning effort' })).toBeNull();
  });
});
