import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProjectResource } from '../../code/resourceModels';
import { sharedTranslator } from '../../../lib/i18n';
import { FactoryStartBox } from './FactoryStartBox';
import { readFirstStart } from './firstStart';
import { createStartWorkItem, readStartPrefill } from './startRequest';
import { expectTurnedOn } from '../../../../../tests/helpers/turnedOff';

const host = vi.hoisted(() => ({
  supportsHostedClaude: vi.fn(), supportsEngine: vi.fn(), preflight: vi.fn(), projectChecks: vi.fn(), readMemory: vi.fn(), launch: vi.fn(),
  heldSetup: vi.fn(), onOpened: vi.fn(() => () => {}), agents: vi.fn(async () => []), readPermission: vi.fn(),
}));
const cliVersions = vi.hoisted(() => vi.fn());
const platform = vi.hoisted(() => ({ web: false }));
const api = vi.hoisted(() => ({
  cloneResource: vi.fn(), projectResources: vi.fn(), project: vi.fn(), createProject: vi.fn(),
  fetchDatasources: vi.fn(), fetchFactoryProjectConnections: vi.fn(), updateFactoryProjectConnections: vi.fn(),
}));
// The card shows only on the desktop, whose sidecar clones into the home folder.
vi.mock('../../../platform/host', async importOriginal => {
  const actual = await importOriginal<typeof import('../../../platform/host')>();
  return { ...actual, get isWeb() { return platform.web; }, host: { ...actual.host, factoryHealth: { cliVersions } }, factoryLaunch: host };
});
vi.mock('../../code/api', () => ({
  codingApi: { cloneResource: api.cloneResource, projectResources: api.projectResources, project: api.project, models: vi.fn(async () => ({ items: [] })) },
  projectResources: (project: { resources: unknown[] }) => project.resources,
}));
vi.mock('../../api', async importOriginal => ({ ...await importOriginal<typeof import('../../api')>(), createProject: api.createProject,
  fetchDatasources: api.fetchDatasources, fetchFactoryProjectConnections: api.fetchFactoryProjectConnections,
  updateFactoryProjectConnections: api.updateFactoryProjectConnections }));
vi.mock('./startRequest', async actual => ({ ...await actual<typeof import('./startRequest')>(), createStartWorkItem: vi.fn(), readStartPrefill: vi.fn() }));
vi.mock('./firstStart', async actual => ({ ...await actual<typeof import('./firstStart')>(), readFirstStart: vi.fn() }));
vi.mock('../asks/useFactoryAsks', () => ({ postFirstStartAnswer: vi.fn() }));
vi.mock('../projectSettings/FactoryProjectSettings', () => ({ useOpenFactoryProjectSettings: () => vi.fn() }));
vi.mock('../../components/ProjectPicker', () => ({ default: ({ project }: { project: { name: string } | null }) =>
  <span data-testid="project">{project?.name ?? 'none'}</span> }));

const t = sharedTranslator('factory');
const general = { id: 'general-id', name: 'general' };
const sample = { id: 'sample-id', name: 'factory-sample' };
const clonedRow: ProjectResource = {
  kind: 'repository', id: 'factory-sample-1a2b3c4d', name: 'factory-sample', commands: [], checkout_strategy: 'clone',
  source_url: 'https://github.com/mindsdb/factory-sample.git', local_path: '/Users/alex/factory-sample', computer_id: 'this-mac', default_branch: 'main',
};
const noAccount = { connections: [], repository_connections: { [clonedRow.id]: null }, linear_team: null };
const props = { storeKey: 'alex', embedded: true, initialProjectId: general.id };
const harnessDefault = {
  prefill: { harness: 'claude_code', launch_mode: 'own_login', model: null, effort: null, ultracode: false, mode: 'manual' },
  prefill_source: 'harness_default',
} as const;

beforeEach(() => {
  vi.resetAllMocks();
  platform.web = false;
  sessionStorage.clear();
  host.supportsEngine.mockReturnValue(false);
  host.supportsHostedClaude.mockReturnValue(true);
  host.preflight.mockResolvedValue([]);
  host.projectChecks.mockResolvedValue([]);
  host.readMemory.mockResolvedValue({ level: 'ok' });
  cliVersions.mockResolvedValue({ claude: { kind: 'version', version: '2.1.322' }, codex: { kind: 'not_installed' } });
  host.heldSetup.mockResolvedValue(null);
  api.project.mockResolvedValue({ resources: [clonedRow] });
  api.projectResources.mockResolvedValue({ items: [] });
  api.fetchFactoryProjectConnections.mockResolvedValue(noAccount);
  api.fetchDatasources.mockResolvedValue({ connections: [] });
  vi.mocked(readStartPrefill).mockResolvedValue(harnessDefault);
  vi.mocked(readFirstStart).mockResolvedValue(null as never);
});

const card = () => screen.getByRole('region', { name: t('trySample.title') });
const description = () => screen.getByRole('textbox', { name: /describe the work/i });
/* The kind pill: "Kind of work" with a kind picked, "Kind: Plan decides" with none. */
const kind = () => screen.getByRole('combobox', { name: /^Kind/ });

describe('Try it', () => {
  it('names the folder before anything is written', () => {
    render(<FactoryStartBox {...props} projects={[general]} />);
    expect(card()).toHaveTextContent(t('trySample.body', { folder: '~/factory-sample' }));
    expect(within(card()).getByText('~/factory-sample').tagName).toBe('CODE');
    expect(api.cloneResource).not.toHaveBeenCalled();
  });

  it('clones the sample into the home folder, makes its project, and fills the box with a small fix; Start stays the user\'s click', async () => {
    api.cloneResource.mockResolvedValue(clonedRow);
    api.createProject.mockResolvedValue({ id: sample.id, name: sample.name, path: '/projects/factory-sample' });
    const view = render(<FactoryStartBox {...props} projects={[general]} />);
    await userEvent.click(within(card()).getByRole('button', { name: t('trySample.button') }));
    expect(await within(card()).findByRole('status')).toHaveTextContent(t('trySample.ready', { folder: '~/factory-sample' }));
    expect(api.cloneResource).toHaveBeenCalledExactlyOnceWith({
      id: expect.stringMatching(/^factory-sample-[0-9a-f]{8}$/), source_url: 'https://github.com/mindsdb/factory-sample', parent_path: '~',
    });
    expect(api.createProject).toHaveBeenCalledExactlyOnceWith('factory-sample', undefined, [clonedRow]);
    // The window's project list answers the new project after the create.
    view.rerender(<FactoryStartBox {...props} projects={[general, sample]} />);
    expect(description()).toHaveValue(t('trySample.task'));
    expect(t('trySample.task')).toBe('Fix slugify in sample.py so that python3 -m unittest passes.');
    expect(kind()).toHaveTextContent('Small fix');
    expect(screen.getByTestId('project')).toHaveTextContent('factory-sample');
    await waitFor(() => expectTurnedOn(screen.getByRole('button', { name: /^Start/ })));
    expect(createStartWorkItem).not.toHaveBeenCalled();
    expect(host.launch).not.toHaveBeenCalled();
  });

  it('reuses the project that holds the sample, by its repository, and puts a removed checkout back in place', async () => {
    const second = { id: 'second-id', name: 'factory-sample-2' };
    api.projectResources.mockImplementation(async (id: string) => ({ items: [{
      resource: id === second.id ? { ...clonedRow, source_url: 'git@github.com:mindsdb/factory-sample.git' }
        : { ...clonedRow, source_url: 'https://github.com/alex/factory-sample' },
      availability: { resource_id: clonedRow.id, status: 'available', eligible_computer_ids: [] },
    }] }));
    // The sidecar clones a removed checkout back, and answers one still there as it is.
    api.cloneResource.mockResolvedValue(clonedRow);
    // `factory-sample` holds another repository, so it is not the sample.
    render(<FactoryStartBox {...props} projects={[general, sample, second]} />);
    await userEvent.click(within(card()).getByRole('button', { name: t('trySample.button') }));
    await within(card()).findByRole('status');
    expect(api.projectResources.mock.calls.map(([id]) => id)).toEqual([sample.id, second.id]);
    expect(api.cloneResource).toHaveBeenCalledExactlyOnceWith({
      id: expect.stringMatching(/^factory-sample-[0-9a-f]{8}$/), source_url: 'https://github.com/mindsdb/factory-sample', parent_path: '/Users/alex',
    });
    expect(api.createProject).not.toHaveBeenCalled();
    expect(screen.getByTestId('project')).toHaveTextContent('factory-sample-2');
    expect(description()).toHaveValue(t('trySample.task'));
  });

  it('leaves a sample checkout under another folder name as it is', async () => {
    api.projectResources.mockResolvedValue({ items: [{
      resource: { ...clonedRow, local_path: '/Users/alex/code/my-sample' },
      availability: { resource_id: clonedRow.id, status: 'available', eligible_computer_ids: [] },
    }] });
    render(<FactoryStartBox {...props} projects={[general, sample]} />);
    await userEvent.click(within(card()).getByRole('button', { name: t('trySample.button') }));
    await within(card()).findByRole('status');
    expect(api.cloneResource).not.toHaveBeenCalled();
    expect(api.createProject).not.toHaveBeenCalled();
    expect(screen.getByTestId('project')).toHaveTextContent('factory-sample');
  });

  it('keeps the sample project when its folder is taken by other files, and says why', async () => {
    api.projectResources.mockResolvedValue({ items: [{
      resource: clonedRow, availability: { resource_id: clonedRow.id, status: 'available', eligible_computer_ids: [] },
    }] });
    api.cloneResource.mockRejectedValue(new Error('/Users/alex/factory-sample already exists. Choose another folder'));
    render(<FactoryStartBox {...props} projects={[general, sample]} />);
    await userEvent.click(within(card()).getByRole('button', { name: t('trySample.button') }));
    expect(await within(card()).findByRole('alert')).toHaveTextContent('/Users/alex/factory-sample already exists. Choose another folder');
    expect(api.createProject).not.toHaveBeenCalled();
    expect(screen.getByTestId('project')).toHaveTextContent('general');
  });

  it('makes no project when the clone fails, says why, and leaves the box as it was', async () => {
    api.cloneResource.mockRejectedValue(new Error('/Users/alex/factory-sample already exists. Choose another folder'));
    render(<FactoryStartBox {...props} projects={[general]} />);
    await userEvent.type(description(), 'My own work');
    await userEvent.click(within(card()).getByRole('button', { name: t('trySample.button') }));
    const alert = await within(card()).findByRole('alert');
    expect(alert).toHaveTextContent(t('trySample.failed'));
    expect(alert).toHaveTextContent('/Users/alex/factory-sample already exists. Choose another folder');
    expect(api.createProject).not.toHaveBeenCalled();
    expect(description()).toHaveValue('My own work');
    expect(screen.getByTestId('project')).toHaveTextContent('general');
    expect(within(card()).getByRole('button', { name: t('trySample.retry') })).toBeEnabled();
  });

  it('turns its button off while the clone runs', async () => {
    let finish!: (row: ProjectResource) => void;
    api.cloneResource.mockReturnValue(new Promise(done => { finish = done; }));
    api.createProject.mockResolvedValue({ id: sample.id, name: sample.name, path: '/projects/factory-sample' });
    render(<FactoryStartBox {...props} projects={[general]} />);
    await userEvent.click(within(card()).getByRole('button', { name: t('trySample.button') }));
    expect(within(card()).getByRole('button', { name: t('trySample.cloningButton') })).toBeDisabled();
    expect(card()).toHaveTextContent(t('trySample.cloning', { folder: '~/factory-sample' }));
    finish(clonedRow);
    await within(card()).findByRole('status');
  });

  it('shows on the Start tab too, and not in a box that is not embedded in a page', () => {
    const view = render(<FactoryStartBox {...props} standalone projects={[general]} />);
    expect(card()).toBeVisible();
    view.unmount();
    render(<FactoryStartBox {...props} embedded={false} projects={[general]} />);
    expect(screen.queryByRole('region', { name: t('trySample.title') })).toBeNull();
  });

  it('leaves a start under way alone when the clone finishes late, and hides while it runs', async () => {
    let finish!: (row: ProjectResource) => void;
    api.cloneResource.mockReturnValue(new Promise(done => { finish = done; }));
    api.createProject.mockResolvedValue({ id: sample.id, name: sample.name, path: '/projects/factory-sample' });
    vi.mocked(createStartWorkItem).mockReturnValue(new Promise(() => {}));
    render(<FactoryStartBox {...props} projects={[general]} />);
    await userEvent.click(within(card()).getByRole('button', { name: t('trySample.button') }));
    await userEvent.type(description(), 'My own work');
    await userEvent.click(kind());
    await userEvent.click(screen.getByRole('option', { name: /^Docs/i }));
    const start = screen.getByRole('button', { name: /^Start/ });
    await waitFor(() => expectTurnedOn(start));
    await userEvent.click(start);
    await waitFor(() => expect(createStartWorkItem).toHaveBeenCalledOnce());
    expect(screen.queryByRole('region', { name: t('trySample.title') })).toBeNull();
    finish(clonedRow);
    await waitFor(() => expect(api.createProject).toHaveBeenCalledOnce());
    expect(description()).toHaveValue('My own work');
    expect(kind()).toHaveTextContent('Docs');
    expect(screen.getByTestId('project')).toHaveTextContent('general');
  });

  describe("the sample project's GitHub account", () => {
    const work = { engine: 'github', name: 'work', status: 'connected' };
    const tryIt = async (projects = [general]) => {
      api.cloneResource.mockResolvedValue(clonedRow);
      api.createProject.mockResolvedValue({ id: sample.id, name: sample.name, path: '/projects/factory-sample' });
      render(<FactoryStartBox {...props} projects={projects} />);
      await userEvent.click(within(card()).getByRole('button', { name: t('trySample.button') }));
      await within(card()).findByRole('status');
    };
    const holdsSample = () => api.projectResources.mockResolvedValue({ items: [{
      resource: clonedRow, availability: { resource_id: clonedRow.id, status: 'available', eligible_computer_ids: [] },
    }] });

    it('is the only GitHub account, on a new project, so a Build there can push', async () => {
      api.fetchDatasources.mockResolvedValue({ connections: [work, { engine: 'linear', name: 'issues', status: 'connected' }] });
      await tryIt();
      expect(api.updateFactoryProjectConnections).toHaveBeenCalledExactlyOnceWith(sample.id, {
        connections: [{ provider: 'github', name: 'work' }], expected_linear_connection: null,
      });
    });

    it('is added to an existing sample project that has none, beside its Linear account', async () => {
      holdsSample();
      const linear = { provider: 'linear', name: 'issues' };
      api.fetchFactoryProjectConnections.mockResolvedValue({ ...noAccount, connections: [linear] });
      api.fetchDatasources.mockResolvedValue({ connections: [work] });
      await tryIt([general, sample]);
      expect(api.createProject).not.toHaveBeenCalled();
      expect(api.updateFactoryProjectConnections).toHaveBeenCalledExactlyOnceWith(sample.id, {
        connections: [linear, { provider: 'github', name: 'work' }], expected_linear_connection: 'issues',
      });
    });

    it('stays as it is when the project has one, with no read of the accounts', async () => {
      holdsSample();
      api.fetchFactoryProjectConnections.mockResolvedValue({ ...noAccount, connections: [{ provider: 'github', name: 'personal' }] });
      await tryIt([general, sample]);
      expect(api.fetchDatasources).not.toHaveBeenCalled();
      expect(api.updateFactoryProjectConnections).not.toHaveBeenCalled();
    });

    it.each([
      ['there is none', []],
      ['there are two to pick from', [work, { ...work, name: 'personal' }]],
      ['it needs a reconnect', [{ ...work, status: 'needs_reconnect' }]],
      ['it is missing', [{ ...work, status: 'missing' }]],
      ['someone else provides it', [{ ...work, managed: true, shared: true }]],
    ])('is left for the user to pick when %s', async (_, connections) => {
      api.fetchDatasources.mockResolvedValue({ connections });
      await tryIt();
      expect(api.updateFactoryProjectConnections).not.toHaveBeenCalled();
    });

    it('stops nothing when it could not be attached', async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      api.fetchDatasources.mockResolvedValue({ connections: [work] });
      api.updateFactoryProjectConnections.mockRejectedValue(new Error('Reload Project settings'));
      await tryIt();
      expect(description()).toHaveValue(t('trySample.task'));
      expect(warn).toHaveBeenCalledOnce();
      warn.mockRestore();
    });
  });

  it('stays off the web build, which has no home folder to clone into', () => {
    platform.web = true;
    render(<FactoryStartBox {...props} projects={[general]} />);
    expect(screen.queryByRole('region', { name: t('trySample.title') })).toBeNull();
  });
});
