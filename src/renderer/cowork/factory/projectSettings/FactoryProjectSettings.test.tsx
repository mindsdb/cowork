import { act, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import userEvent, { type UserEvent } from '@testing-library/user-event';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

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
import { STALE_SETTINGS_CODE } from '../../code/projectSettingsConflict';
import { ProjectSettingsModal } from '../../code/ProjectSettingsModal';
import { resetSkillLibraryCache } from '../../code/useSkillLibrary';
import {
  FactoryProjectSettingsProvider,
  useOpenFactoryProjectSettings,
  useOpenFactorySkill,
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
function StubFactoryView() {
  const openProjectSettings = useOpenFactoryProjectSettings();
  return <button type="button" onClick={() => openProjectSettings('alpha-id')}>Project settings</button>;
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
});

async function openFromFactoryView(user: UserEvent) {
  render(<FactoryProjectSettingsProvider {...sources}><StubFactoryView /></FactoryProjectSettingsProvider>);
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

describe('ProjectSettingsModal without requireBaseBranch', () => {
  it('keeps Save on for a repository row with no default branch, as Code mode has it', async () => {
    render(<ProjectSettingsModal open unified busy={false} project={project(null)} connections={[]}
      onClose={vi.fn()} onSave={vi.fn(async () => project(null))} />);

    await waitFor(() => expect(screen.getByRole('button', { name: 'Save changes' })).toBeEnabled());
    expect(screen.queryByText(/Set a base branch/)).toBeNull();
  });
});
