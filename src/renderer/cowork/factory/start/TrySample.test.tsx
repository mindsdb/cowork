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
  cloneResource: vi.fn(), projects: vi.fn(), project: vi.fn(), createProject: vi.fn(),
  fetchDatasources: vi.fn(), fetchFactoryProjectConnections: vi.fn(), updateFactoryProjectConnections: vi.fn(),
}));
// The card shows only on the desktop, whose sidecar clones into the home folder.
vi.mock('../../../platform/host', async importOriginal => {
  const actual = await importOriginal<typeof import('../../../platform/host')>();
  return { ...actual, get isWeb() { return platform.web; }, host: { ...actual.host, factoryHealth: { cliVersions } }, factoryLaunch: host };
});
vi.mock('../../code/api', () => ({
  codingApi: { cloneResource: api.cloneResource, projects: api.projects, project: api.project, models: vi.fn(async () => ({ items: [] })) },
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
  api.projects.mockResolvedValue({ items: [] });
  api.fetchFactoryProjectConnections.mockResolvedValue(noAccount);
  api.fetchDatasources.mockResolvedValue({ connections: [] });
  vi.mocked(readStartPrefill).mockResolvedValue(harnessDefault);
  vi.mocked(readFirstStart).mockResolvedValue(null as never);
});

/* The sidecar's project list, with the repository each project holds. */
const holding = (...rows: [project: { id: string }, resource: ProjectResource][]) =>
  api.projects.mockResolvedValue({ items: rows.map(([{ id }, resource]) => ({ id, resources: [resource] })) });
const card = () => screen.findByRole('region', { name: t('trySample.title') });
const noCard = () => expect(screen.queryByRole('region', { name: t('trySample.title') })).toBeNull();
const tryIt = async () => userEvent.click(within(await card()).getByRole('button', { name: t('trySample.button') }));
const openSample = () => screen.findByRole('button', { name: t('trySample.open') });
const examples = () => screen.findByRole('region', { name: t('trySample.examples.title') });
const noExamples = () => expect(screen.queryByRole('region', { name: t('trySample.examples.title') })).toBeNull();
const pickExample = async (label: string) => userEvent.click(within(await examples()).getByRole('button', { name: label }));
const description = () => screen.getByRole('textbox', { name: /describe the work/i });
/* The kind pill: "Kind of work" with a kind picked, "Kind: Plan decides" with none. */
const kind = () => screen.getByRole('combobox', { name: /^Kind/ });

describe('Try it', () => {
  it('names the folder before anything is written', async () => {
    render(<FactoryStartBox {...props} projects={[general]} />);
    expect(await card()).toHaveTextContent(t('trySample.body', { folder: '~/factory-sample' }));
    expect(within(await card()).getByText('~/factory-sample').tagName).toBe('CODE');
    noExamples();
    expect(api.cloneResource).not.toHaveBeenCalled();
  });

  it('waits for the first read of the projects, so it never flashes before the sample project shows', async () => {
    let answer!: (page: { items: unknown[] }) => void;
    api.projects.mockReturnValue(new Promise(done => { answer = done; }));
    render(<FactoryStartBox {...props} projects={[general, sample]} />);
    noCard();
    expect(screen.queryByRole('button', { name: t('trySample.open') })).toBeNull();
    answer({ items: [{ id: sample.id, resources: [clonedRow] }] });
    expect(await openSample()).toBeVisible();
    noCard();
  });

  it('clones the sample into the home folder, makes its project, and fills the box with a small fix; Start stays the user\'s click', async () => {
    api.cloneResource.mockResolvedValue(clonedRow);
    api.createProject.mockResolvedValue({ id: sample.id, name: sample.name, path: '/projects/factory-sample' });
    const view = render(<FactoryStartBox {...props} projects={[general]} />);
    await tryIt();
    expect(await within(await card()).findByRole('status')).toHaveTextContent(t('trySample.ready', { folder: '~/factory-sample' }));
    expect(api.cloneResource).toHaveBeenCalledExactlyOnceWith({
      id: expect.stringMatching(/^factory-sample-[0-9a-f]{8}$/), source_url: 'https://github.com/mindsdb/factory-sample', parent_path: '~', update_existing: true,
    });
    expect(api.createProject).toHaveBeenCalledExactlyOnceWith('factory-sample', undefined, [clonedRow]);
    // The window's project list answers the new project after the create.
    holding([sample, clonedRow]);
    view.rerender(<FactoryStartBox {...props} projects={[general, sample]} />);
    expect(description()).toHaveValue(t('trySample.task'));
    expect(kind()).toHaveTextContent('Small fix');
    expect(screen.getByTestId('project')).toHaveTextContent('factory-sample');
    // The Ready card offers no second try, and the examples follow it.
    expect(within(await card()).queryByRole('button')).toBeNull();
    expect(await examples()).toBeVisible();
    await waitFor(() => expectTurnedOn(screen.getByRole('button', { name: /^Start/ })));
    expect(createStartWorkItem).not.toHaveBeenCalled();
    expect(host.launch).not.toHaveBeenCalled();
  });

  it('makes no project when the clone fails, says why, and leaves the box as it was', async () => {
    api.cloneResource.mockRejectedValue(new Error('/Users/alex/factory-sample already exists. Choose another folder'));
    render(<FactoryStartBox {...props} projects={[general]} />);
    await userEvent.type(description(), 'My own work');
    await tryIt();
    const alert = await within(await card()).findByRole('alert');
    expect(alert).toHaveTextContent(t('trySample.failed'));
    expect(alert).toHaveTextContent('/Users/alex/factory-sample already exists. Choose another folder');
    expect(api.createProject).not.toHaveBeenCalled();
    expect(description()).toHaveValue('My own work');
    expect(screen.getByTestId('project')).toHaveTextContent('general');
    expect(within(await card()).getByRole('button', { name: t('trySample.retry') })).toBeEnabled();
  });

  it('shows when the projects can\'t be read, and its click reads them again and says why it failed', async () => {
    api.projects.mockRejectedValue(new Error('The sidecar is restarting'));
    render(<FactoryStartBox {...props} projects={[general, sample]} />);
    await tryIt();
    expect(await within(await card()).findByRole('alert')).toHaveTextContent('The sidecar is restarting');
    expect(api.cloneResource).not.toHaveBeenCalled();
    expect(api.createProject).not.toHaveBeenCalled();
  });

  it('turns its button off while the clone runs', async () => {
    let finish!: (row: ProjectResource) => void;
    api.cloneResource.mockReturnValue(new Promise(done => { finish = done; }));
    api.createProject.mockResolvedValue({ id: sample.id, name: sample.name, path: '/projects/factory-sample' });
    render(<FactoryStartBox {...props} projects={[general]} />);
    await tryIt();
    expect(within(await card()).getByRole('button', { name: t('trySample.cloningButton') })).toBeDisabled();
    expect(await card()).toHaveTextContent(t('trySample.cloning', { folder: '~/factory-sample' }));
    finish(clonedRow);
    await within(await card()).findByRole('status');
  });

  it('shows on the Start tab too, and not in a box that is not embedded in a page', async () => {
    const view = render(<FactoryStartBox {...props} standalone projects={[general]} />);
    expect(await card()).toBeVisible();
    view.unmount();
    api.projects.mockClear();
    render(<FactoryStartBox {...props} embedded={false} projects={[general]} />);
    noCard();
    expect(api.projects).not.toHaveBeenCalled();
  });

  it('leaves a start under way alone when the clone finishes late, and hides while it runs', async () => {
    let finish!: (row: ProjectResource) => void;
    api.cloneResource.mockReturnValue(new Promise(done => { finish = done; }));
    api.createProject.mockResolvedValue({ id: sample.id, name: sample.name, path: '/projects/factory-sample' });
    vi.mocked(createStartWorkItem).mockReturnValue(new Promise(() => {}));
    render(<FactoryStartBox {...props} projects={[general]} />);
    await tryIt();
    await userEvent.type(description(), 'My own work');
    await userEvent.click(kind());
    await userEvent.click(screen.getByRole('option', { name: /^Docs/i }));
    const start = screen.getByRole('button', { name: /^Start/ });
    await waitFor(() => expectTurnedOn(start));
    await userEvent.click(start);
    await waitFor(() => expect(createStartWorkItem).toHaveBeenCalledOnce());
    noCard();
    finish(clonedRow);
    await waitFor(() => expect(api.createProject).toHaveBeenCalledOnce());
    expect(description()).toHaveValue('My own work');
    expect(kind()).toHaveTextContent('Docs');
    expect(screen.getByTestId('project')).toHaveTextContent('general');
  });

  describe("the sample project's GitHub account", () => {
    const work = { engine: 'github', name: 'work', status: 'connected' };
    const trySample = async () => {
      api.cloneResource.mockResolvedValue(clonedRow);
      api.createProject.mockResolvedValue({ id: sample.id, name: sample.name, path: '/projects/factory-sample' });
      render(<FactoryStartBox {...props} projects={[general]} />);
      await tryIt();
      await within(await card()).findByRole('status');
    };
    const openExisting = async () => {
      holding([sample, clonedRow]);
      api.cloneResource.mockResolvedValue(clonedRow);
      render(<FactoryStartBox {...props} projects={[general, sample]} />);
      await userEvent.click(await openSample());
      await examples();
    };

    it('is the only GitHub account, on a new project, so a Build there can push', async () => {
      api.fetchDatasources.mockResolvedValue({ connections: [work, { engine: 'linear', name: 'issues', status: 'connected' }] });
      await trySample();
      expect(api.updateFactoryProjectConnections).toHaveBeenCalledExactlyOnceWith(sample.id, {
        connections: [{ provider: 'github', name: 'work' }], expected_linear_connection: null,
      });
    });

    it('is added to an existing sample project that has none, beside its Linear account', async () => {
      const linear = { provider: 'linear', name: 'issues' };
      api.fetchFactoryProjectConnections.mockResolvedValue({ ...noAccount, connections: [linear] });
      api.fetchDatasources.mockResolvedValue({ connections: [work] });
      await openExisting();
      expect(api.createProject).not.toHaveBeenCalled();
      expect(api.updateFactoryProjectConnections).toHaveBeenCalledExactlyOnceWith(sample.id, {
        connections: [linear, { provider: 'github', name: 'work' }], expected_linear_connection: 'issues',
      });
    });

    it('stays as it is when the project has one, with no read of the accounts', async () => {
      api.fetchFactoryProjectConnections.mockResolvedValue({ ...noAccount, connections: [{ provider: 'github', name: 'personal' }] });
      await openExisting();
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
      await trySample();
      expect(api.updateFactoryProjectConnections).not.toHaveBeenCalled();
    });

    it('stops nothing when it could not be attached', async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      api.fetchDatasources.mockResolvedValue({ connections: [work] });
      api.updateFactoryProjectConnections.mockRejectedValue(new Error('Reload Project settings'));
      await trySample();
      expect(description()).toHaveValue(t('trySample.task'));
      expect(warn).toHaveBeenCalledOnce();
      warn.mockRestore();
    });
  });

  it('stays off the web build, which has no home folder to clone into', () => {
    platform.web = true;
    render(<FactoryStartBox {...props} projects={[general]} />);
    noCard();
    expect(api.projects).not.toHaveBeenCalled();
  });
});

describe('Open the sample project', () => {
  it('takes the place of Try it on another project, picks the sample, and keeps the text the user wrote', async () => {
    holding([sample, clonedRow]);
    api.cloneResource.mockResolvedValue(clonedRow);
    render(<FactoryStartBox {...props} projects={[general, sample]} />);
    const open = await openSample();
    noCard();
    noExamples();
    await userEvent.type(description(), 'My own work');
    await userEvent.click(open);
    expect(await examples()).toBeVisible();
    expect(screen.getByTestId('project')).toHaveTextContent('factory-sample');
    expect(description()).toHaveValue('My own work');
    // The sidecar clones a removed checkout back, and answers one still there as it is.
    expect(api.cloneResource).toHaveBeenCalledExactlyOnceWith({
      id: expect.stringMatching(/^factory-sample-[0-9a-f]{8}$/), source_url: 'https://github.com/mindsdb/factory-sample', parent_path: '/Users/alex', update_existing: true,
    });
    expect(api.createProject).not.toHaveBeenCalled();
    expect(createStartWorkItem).not.toHaveBeenCalled();
  });

  it('finds the sample by its repository: a renamed project counts, and one that only has the name does not', async () => {
    const renamed = { id: 'renamed-id', name: 'my first agent' };
    holding([sample, { ...clonedRow, source_url: 'https://github.com/alex/factory-sample' }],
      [renamed, { ...clonedRow, source_url: 'git@github.com:mindsdb/factory-sample.git' }]);
    api.cloneResource.mockResolvedValue(clonedRow);
    render(<FactoryStartBox {...props} projects={[general, sample, renamed]} />);
    await userEvent.click(await openSample());
    await examples();
    expect(screen.getByTestId('project')).toHaveTextContent('my first agent');
  });

  it('opens the project named for the sample before another that holds it', async () => {
    const work = { id: 'work-id', name: 'work' };
    holding([work, clonedRow], [sample, clonedRow]);
    api.cloneResource.mockResolvedValue(clonedRow);
    render(<FactoryStartBox {...props} projects={[general, work, sample]} />);
    await userEvent.click(await openSample());
    await examples();
    expect(screen.getByTestId('project')).toHaveTextContent('factory-sample');
  });

  it('leaves a sample checkout under another folder name as it is', async () => {
    holding([sample, { ...clonedRow, local_path: '/Users/alex/code/my-sample' }]);
    render(<FactoryStartBox {...props} projects={[general, sample]} />);
    await userEvent.click(await openSample());
    await examples();
    expect(api.cloneResource).not.toHaveBeenCalled();
    expect(api.createProject).not.toHaveBeenCalled();
  });

  it('stays on the user\'s project when other files took the sample\'s folder, and says why', async () => {
    holding([sample, clonedRow]);
    api.cloneResource.mockRejectedValue(new Error('/Users/alex/factory-sample already exists. Choose another folder'));
    render(<FactoryStartBox {...props} projects={[general, sample]} />);
    await userEvent.click(await openSample());
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(t('trySample.openFailed'));
    expect(alert).toHaveTextContent('/Users/alex/factory-sample already exists. Choose another folder');
    expect(screen.getByTestId('project')).toHaveTextContent('general');
    expect(await openSample()).toBeEnabled();
  });

  it('gives way to Try it when the sample project is deleted', async () => {
    holding([sample, clonedRow]);
    const view = render(<FactoryStartBox {...props} projects={[general, sample]} />);
    await openSample();
    holding();
    view.rerender(<FactoryStartBox {...props} projects={[general]} />);
    expect(await card()).toBeVisible();
    expect(screen.queryByRole('button', { name: t('trySample.open') })).toBeNull();
  });
});

describe('the starter examples', () => {
  const onSample = { ...props, initialProjectId: sample.id };

  it.each([
    ['Fix a small bug', 'Small fix', 'Fix slugify in sample.py so that python3 -m unittest passes.'],
    ['Add a feature', 'Feature', 'Add a search command to notes.py that lists the notes holding a word, in upper or lower case.'],
    ['Ask a question', 'General', 'What does slugify in sample.py do with accented letters, such as the é in Café? Show the line that decides it.'],
    ['Review a pull request', 'PR review', 'Review https://github.com/mindsdb/factory-sample/pull/3, which adds a delete command to notes.py.'],
    ['Debug a failing test', 'Debug', 'python3 -m unittest discover reading_time fails. Find the cause and fix it.'],
  ])('%s fills the box with its kind and its sentence, and starts nothing', async (label, kindLabel, sentence) => {
    holding([sample, clonedRow]);
    api.cloneResource.mockResolvedValue(clonedRow);
    render(<FactoryStartBox {...onSample} projects={[general, sample]} />);
    await pickExample(label);
    await waitFor(() => expect(description()).toHaveValue(sentence));
    expect(kind()).toHaveTextContent(kindLabel);
    expect(screen.getByTestId('project')).toHaveTextContent('factory-sample');
    expect(createStartWorkItem).not.toHaveBeenCalled();
    expect(host.launch).not.toHaveBeenCalled();
  });

  it('lists the five alone once the sample is picked, with no card and no button to open it', async () => {
    holding([sample, clonedRow]);
    render(<FactoryStartBox {...onSample} projects={[general, sample]} />);
    expect(within(await examples()).getAllByRole('button')).toHaveLength(5);
    noCard();
    expect(screen.queryByRole('button', { name: t('trySample.open') })).toBeNull();
  });

  it('clones back the picked project\'s own checkout, when two projects hold the sample', async () => {
    const second = { id: 'second-id', name: 'factory-sample-2' };
    holding([sample, clonedRow], [second, { ...clonedRow, local_path: '/Users/alex/demo/factory-sample' }]);
    api.cloneResource.mockResolvedValue(clonedRow);
    render(<FactoryStartBox {...props} initialProjectId={second.id} projects={[general, sample, second]} />);
    await pickExample('Add a feature');
    await waitFor(() => expect(kind()).toHaveTextContent('Feature'));
    expect(api.cloneResource).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ parent_path: '/Users/alex/demo' }));
    expect(screen.getByTestId('project')).toHaveTextContent('factory-sample-2');
  });

  it('keeps the box as it was when the folder can\'t come back, and says why', async () => {
    holding([sample, clonedRow]);
    api.cloneResource.mockRejectedValue(new Error('Could not resolve host: github.com'));
    render(<FactoryStartBox {...onSample} projects={[general, sample]} />);
    await userEvent.type(description(), 'My own work');
    await pickExample('Add a feature');
    expect(await within(await examples()).findByRole('alert')).toHaveTextContent('Could not resolve host: github.com');
    expect(description()).toHaveValue('My own work');
  });
});
