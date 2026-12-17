import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProjectResource } from '../../code/resourceModels';
import { sharedTranslator } from '../../../lib/i18n';
import { onFactoryProjectPicked, readFactoryProject } from '../factoryProject';
import { FactoryStartBox } from './FactoryStartBox';
import { readFirstStart } from './firstStart';
import { setUpSampleProject } from './sampleProject';
import { createStartWorkItem, readStartPrefill } from './startRequest';
import { expectTurnedOn } from '../../../../../tests/helpers/turnedOff';
import { diagnostic } from '../../../../shared/diagnostics';
import { SHORT_REQUEST_TIMEOUT_MS } from '../../api';

const host = vi.hoisted(() => ({
  supportsHostedClaude: vi.fn(), supportsEngine: vi.fn(), preflight: vi.fn(), projectChecks: vi.fn(), readMemory: vi.fn(), launch: vi.fn(),
  heldSetup: vi.fn(), onOpened: vi.fn(() => () => {}), agents: vi.fn(async () => []), readPermission: vi.fn(),
}));
const cliVersions = vi.hoisted(() => vi.fn());
const platform = vi.hoisted(() => ({ web: false }));
const api = vi.hoisted(() => ({
  cloneResource: vi.fn(), projects: vi.fn(), project: vi.fn(), createProject: vi.fn(),
  fetchDatasources: vi.fn(), fetchFactoryProjectConnections: vi.fn(), updateFactoryProjectConnections: vi.fn(), fetchSavedConnection: vi.fn(),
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
  updateFactoryProjectConnections: api.updateFactoryProjectConnections, fetchSavedConnection: api.fetchSavedConnection }));
vi.mock('../../../../shared/diagnostics', async importActual => ({
  ...await importActual<typeof import('../../../../shared/diagnostics')>(), diagnostic: vi.fn(),
}));
vi.mock('./startRequest', async actual => ({ ...await actual<typeof import('./startRequest')>(), createStartWorkItem: vi.fn(), readStartPrefill: vi.fn() }));
vi.mock('./firstStart', async actual => ({ ...await actual<typeof import('./firstStart')>(), readFirstStart: vi.fn() }));
vi.mock('../asks/useFactoryAsks', () => ({ postFirstStartAnswer: vi.fn() }));
vi.mock('../projectSettings/FactoryProjectSettings', () => ({ useOpenFactoryProjectSettings: () => vi.fn() }));
/* The picker's name and a plain select that switches the project, as a pick in the real menu does. */
vi.mock('../../components/ProjectPicker', () => ({ default: ({ project, projects, onChange }: {
  project: { id: string; name: string } | null; projects: { id: string; name: string }[]; onChange: (next: { id: string; name: string } | null) => void;
}) => <>
  <span data-testid="project">{project?.name ?? 'none'}</span>
  <select aria-label="Switch project" value={project?.id ?? ''} onChange={event => onChange(projects.find(row => row.id === event.target.value) ?? null)}>
    <option value="">none</option>
    {projects.map(row => <option key={row.id} value={row.id}>{row.name}</option>)}
  </select>
</> }));

const t = sharedTranslator('factory');
const general = { id: 'general-id', name: 'general' };
const sample = { id: 'sample-id', name: 'factory-sample' };
const clonedRow: ProjectResource = {
  kind: 'repository', id: 'factory-sample-1a2b3c4d', name: 'factory-sample', commands: [], checkout_strategy: 'clone',
  source_url: 'https://github.com/mindsdb/factory-sample.git', local_path: '/Users/alex/factory-sample', computer_id: 'this-mac', default_branch: 'main',
};
const noAccount = { connections: [], repository_connections: { [clonedRow.id]: null }, linear_team: null };
const props = { storeKey: 'alex', embedded: true, initialProjectId: general.id };
const SMALL_FIX = 'Fix slugify in sample.py so that python3 -m unittest passes.';
const harnessDefault = {
  prefill: { harness: 'claude_code', launch_mode: 'own_login', model: null, effort: null, ultracode: false, mode: 'manual' },
  prefill_source: 'harness_default',
} as const;

beforeEach(() => {
  vi.resetAllMocks();
  platform.web = false;
  sessionStorage.clear();
  /* A project a test picks stays Factory's project (factoryProject). */
  localStorage.clear();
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
  // An account's saved fields name no base URL, so it is on github.com.
  api.fetchSavedConnection.mockResolvedValue({ fields: {} });
  vi.mocked(readStartPrefill).mockResolvedValue(harnessDefault);
  vi.mocked(readFirstStart).mockResolvedValue(null as never);
});

/* The sidecar's project list, with the repository each project holds. */
const holding = (...rows: [project: { id: string }, resource: ProjectResource][]) =>
  api.projects.mockResolvedValue({ items: rows.map(([{ id }, resource]) => ({ id, resources: [resource] })) });
const card = () => screen.findByRole('region', { name: t('trySample.title') });
const noCard = () => expect(screen.queryByRole('region', { name: t('trySample.title') })).toBeNull();
const tryIt = async () => userEvent.click(within(await card()).getByRole('button', { name: t('trySample.button') }));
/* The line under the examples' title that names the project they run in. */
const runsIn = (project: string) => t('trySample.examples.runsIn', { project });
/* The box is on the sample project, as an example's pick leaves it. */
const onTheSample = (name = 'factory-sample') => waitFor(() => expect(screen.getByTestId('project')).toHaveTextContent(name));
const examples = () => screen.findByRole('region', { name: t('trySample.examples.title') });
const noExamples = () => expect(screen.queryByRole('region', { name: t('trySample.examples.title') })).toBeNull();
const pickExample = async (label: string) => userEvent.click(within(await examples()).getByRole('button', { name: label }));
const description = () => screen.getByRole('textbox', { name: /describe the work/i });
/* The kind pill: "Kind of work" with a kind picked, "Kind: Plan decides" with none. */
const kind = () => screen.getByRole('combobox', { name: /^Kind/ });
const modePill = () => screen.getByRole('combobox', { name: t('startBox.mode.menu') });
const switchProject = (id: string) => userEvent.selectOptions(screen.getByRole('combobox', { name: 'Switch project' }), id);
/* The status line that says the sample is being set up. */
const waitLine = () => screen.getByText(t('trySample.preparing')).closest('[role="status"]');
const setUpDone = () => waitFor(() => expect(screen.queryByText(t('trySample.preparing'))).toBeNull());
/* A clone that answers only when the test says so. */
function deferClone() {
  let finish!: (row: ProjectResource) => void;
  api.cloneResource.mockReturnValue(new Promise(done => { finish = done; }));
  return (row: ProjectResource = clonedRow) => finish(row);
}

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
    noExamples();
    answer({ items: [{ id: sample.id, resources: [clonedRow] }] });
    expect(await examples()).toBeVisible();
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

  it('leaves text typed while the clone runs as it is, and shows no Ready card', async () => {
    const finish = deferClone();
    api.createProject.mockResolvedValue({ id: sample.id, name: sample.name, path: '/projects/factory-sample' });
    render(<FactoryStartBox {...props} projects={[general]} />);
    await tryIt();
    await userEvent.type(description(), 'My own work');
    finish();
    // The new project exists, so the examples take the card's place.
    expect(await examples()).toBeVisible();
    noCard();
    expect(api.createProject).toHaveBeenCalledOnce();
    expect(description()).toHaveValue('My own work');
    expect(screen.getByTestId('project')).toHaveTextContent('general');
  });

  it('moves focus into the text once it fills the box', async () => {
    api.cloneResource.mockResolvedValue(clonedRow);
    api.createProject.mockResolvedValue({ id: sample.id, name: sample.name, path: '/projects/factory-sample' });
    render(<FactoryStartBox {...props} projects={[general]} />);
    await tryIt();
    await within(await card()).findByRole('status');
    expect(description()).toHaveFocus();
  });

  it("waits for the window's project list, so it never shows before the list loads", async () => {
    holding([sample, clonedRow]);
    api.cloneResource.mockResolvedValue(clonedRow);
    const view = render(<FactoryStartBox {...props} projects={[]} projectsLoaded={false} />);
    await act(() => new Promise(resolve => setTimeout(resolve, 0)));
    noCard();
    view.rerender(<FactoryStartBox {...props} projects={[general, sample]} projectsLoaded />);
    await pickExample('Fix a small bug');
    await onTheSample();
    noCard();
    expect(api.createProject).not.toHaveBeenCalled();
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
    /* The server leaves `status` null on a healthy account. */
    const work = { engine: 'github', name: 'work', status: null, display_name: 'alex-at-work' };
    const personal = { engine: 'github', name: 'personal', status: null };
    const named = (account: string) => t('trySample.account', { account });
    const added = (connections: unknown[], repository_connections = {}, expected_linear_connection: string | null = null) =>
      expect(api.updateFactoryProjectConnections).toHaveBeenCalledExactlyOnceWith(sample.id,
        { connections, repository_connections, expected_linear_connection }, { signal: expect.any(AbortSignal) });
    const trySample = async () => {
      api.cloneResource.mockResolvedValue(clonedRow);
      api.createProject.mockResolvedValue({ id: sample.id, name: sample.name, path: '/projects/factory-sample' });
      const view = render(<FactoryStartBox {...props} projects={[general]} />);
      await tryIt();
      await within(await card()).findByRole('status');
      holding([sample, clonedRow]);
      view.rerender(<FactoryStartBox {...props} projects={[general, sample]} />);
    };
    const openExisting = async () => {
      holding([sample, clonedRow]);
      api.cloneResource.mockResolvedValue(clonedRow);
      render(<FactoryStartBox {...props} projects={[general, sample]} />);
      await pickExample('Fix a small bug');
      await onTheSample();
    };

    it('is the only one on github.com, given to a new project so its agents reach GitHub with it, and the card names it', async () => {
      api.fetchDatasources.mockResolvedValue({ connections: [work, { engine: 'linear', name: 'issues', status: null }] });
      await trySample();
      added([{ provider: 'github', name: 'work' }]);
      expect(api.fetchSavedConnection).toHaveBeenCalledExactlyOnceWith('github', 'work', { signal: expect.any(AbortSignal) });
      expect(await card()).toHaveTextContent(named('alex-at-work'));
      expect(named('alex-at-work')).toContain('Project settings');
      expect(within(await examples()).queryByText(named('alex-at-work'))).toBeNull();
    });

    it('is added to an existing sample project that has none, beside its Linear account, and named above the examples', async () => {
      const linear = { provider: 'linear', name: 'issues' };
      api.fetchFactoryProjectConnections.mockResolvedValue({ ...noAccount, connections: [linear] });
      api.fetchDatasources.mockResolvedValue({ connections: [personal] });
      await openExisting();
      expect(api.createProject).not.toHaveBeenCalled();
      added([linear, { provider: 'github', name: 'personal' }], {}, 'issues');
      expect(await within(await examples()).findByText(named('personal'))).toBeVisible();
    });

    it('takes the place of an account that is gone from Connect Apps and Data, and frees the repository bound to it', async () => {
      api.fetchFactoryProjectConnections.mockResolvedValue({
        ...noAccount, connections: [{ provider: 'github', name: 'work' }], repository_connections: { [clonedRow.id]: 'work' },
      });
      api.fetchDatasources.mockResolvedValue({ connections: [personal] });
      await openExisting();
      added([{ provider: 'github', name: 'personal' }], { [clonedRow.id]: null });
    });

    it('stays as it is when the project has an account the user still has, even one that needs a reconnect', async () => {
      api.fetchFactoryProjectConnections.mockResolvedValue({ ...noAccount, connections: [{ provider: 'github', name: 'work' }] });
      api.fetchDatasources.mockResolvedValue({ connections: [{ ...work, status: 'needs_reconnect' }, personal] });
      await openExisting();
      expect(api.fetchDatasources).toHaveBeenCalledOnce();
      expect(api.fetchSavedConnection).not.toHaveBeenCalled();
      expect(api.updateFactoryProjectConnections).not.toHaveBeenCalled();
      expect(within(await examples()).queryByText(/^Cowork added/)).toBeNull();
    });

    /* Between the two setups the user changed the project's accounts in
       Project settings, and connected a second account. */
    it.each([
      ['keeps naming it above the examples while the project still holds it', [{ provider: 'github', name: 'work' }], 1],
      ['stops naming it once the project no longer holds it', [], 0],
    ])('%s', async (_, connections, lines) => {
      api.fetchDatasources.mockResolvedValue({ connections: [work] });
      await trySample();
      expect(await card()).toHaveTextContent(named('alex-at-work'));
      api.fetchFactoryProjectConnections.mockResolvedValue({ ...noAccount, connections });
      api.fetchDatasources.mockResolvedValue({ connections: [work, personal] });
      await pickExample(t('trySample.examples.feature'));
      await waitFor(() => expect(description()).toHaveValue(t('trySample.tasks.feature')));
      expect(within(await examples()).queryAllByText(named('alex-at-work'))).toHaveLength(lines);
      expect(api.updateFactoryProjectConnections).toHaveBeenCalledOnce();
    });

    it.each([
      ['there is none', [], {}],
      ['there are two to pick from', [work, personal], {}],
      ['it needs a reconnect', [{ ...work, status: 'needs_reconnect' }], {}],
      ['it is missing', [{ ...work, status: 'missing' }], {}],
      ['someone else provides it', [{ ...work, managed: true, shared: true }], {}],
      ['it is on a GitHub Enterprise Server', [work], { base_url: 'https://github.acme.com/api/v3' }],
      ['its base URL is not https', [work], { base_url: 'http://github.com' }],
    ])('is left for the user to pick when %s', async (_, connections, fields) => {
      api.fetchDatasources.mockResolvedValue({ connections });
      api.fetchSavedConnection.mockResolvedValue({ fields });
      await trySample();
      expect(api.fetchDatasources).toHaveBeenCalledOnce();
      expect(api.updateFactoryProjectConnections).not.toHaveBeenCalled();
      expect(await card()).not.toHaveTextContent(/Cowork added/);
    });

    it('picks the one on github.com when another is on a GitHub Enterprise Server', async () => {
      api.fetchDatasources.mockResolvedValue({ connections: [work, personal] });
      api.fetchSavedConnection.mockImplementation(async (_engine: string, name: string) =>
        ({ fields: name === 'work' ? { base_url: 'https://GitHub.acme.com' } : { url: 'https://github.com/' } }));
      await trySample();
      added([{ provider: 'github', name: 'personal' }]);
    });

    it('stops nothing when it could not be attached, and logs why', async () => {
      const refused = new Error('Reload Project settings');
      api.fetchDatasources.mockResolvedValue({ connections: [work] });
      api.updateFactoryProjectConnections.mockRejectedValue(refused);
      await trySample();
      expect(description()).toHaveValue(t('trySample.task'));
      expect(diagnostic).toHaveBeenCalledWith('renderer.factory', 'WARNING', 'factory_sample_account_not_attached', refused);
      expect(await card()).not.toHaveTextContent(/Cowork added/);
    });

    it('names the account when the save failed after the sidecar kept it, as a fresh read shows', async () => {
      api.fetchDatasources.mockResolvedValue({ connections: [work] });
      api.updateFactoryProjectConnections.mockImplementation(async () => {
        api.fetchFactoryProjectConnections.mockResolvedValue({ ...noAccount, connections: [{ provider: 'github', name: 'work' }] });
        throw new DOMException('The deadline passed', 'AbortError');
      });
      await trySample();
      expect(api.fetchFactoryProjectConnections).toHaveBeenCalledTimes(2);
      expect(await card()).toHaveTextContent(named('alex-at-work'));
      expect(diagnostic).not.toHaveBeenCalled();
    });

    it('gives up on the account when the server holds a read, and fills the box anyway', async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      try {
        api.fetchDatasources.mockImplementation(({ signal }: { signal: AbortSignal }) => new Promise((_, reject) =>
          signal.addEventListener('abort', () => reject(signal.reason), { once: true })));
        api.cloneResource.mockResolvedValue(clonedRow);
        api.createProject.mockResolvedValue({ id: sample.id, name: sample.name, path: '/projects/factory-sample' });
        render(<FactoryStartBox {...props} projects={[general]} />);
        await tryIt();
        await waitFor(() => expect(api.fetchDatasources).toHaveBeenCalledOnce());
        expect(within(await card()).queryByRole('status')).toBeNull();
        await vi.advanceTimersByTimeAsync(SHORT_REQUEST_TIMEOUT_MS);
        expect(await within(await card()).findByRole('status')).toHaveTextContent(t('trySample.ready', { folder: '~/factory-sample' }));
        expect(api.updateFactoryProjectConnections).not.toHaveBeenCalled();
        expect(diagnostic).toHaveBeenCalledWith('renderer.factory', 'WARNING', 'factory_sample_account_not_attached', expect.anything());
      } finally {
        vi.useRealTimers();
      }
    });
  });

  it('stays off the web build, which has no home folder to clone into', () => {
    platform.web = true;
    render(<FactoryStartBox {...props} projects={[general]} />);
    noCard();
    expect(api.projects).not.toHaveBeenCalled();
  });
});

describe('the starter examples on another project', () => {
  it('show under the box, name the sample project, and a pick moves the box there and fills it', async () => {
    holding([sample, clonedRow]);
    api.cloneResource.mockResolvedValue(clonedRow);
    render(<FactoryStartBox {...props} projects={[general, sample]} />);
    const list = await examples();
    expect(within(list).getAllByRole('button')).toHaveLength(5);
    expect(list).toHaveTextContent(runsIn('factory-sample'));
    noCard();
    expect(screen.getByTestId('project')).toHaveTextContent('general');
    await userEvent.type(description(), 'My own work');
    await pickExample('Fix a small bug');
    await onTheSample();
    expect(description()).toHaveValue(SMALL_FIX);
    expect(kind()).toHaveTextContent('Small fix');
    // On the sample project, the line has nothing to name.
    expect(screen.queryByText(runsIn('factory-sample'))).toBeNull();
    // The sidecar clones a removed checkout back, and answers one still there as it is.
    expect(api.cloneResource).toHaveBeenCalledExactlyOnceWith({
      id: expect.stringMatching(/^factory-sample-[0-9a-f]{8}$/), source_url: 'https://github.com/mindsdb/factory-sample', parent_path: '/Users/alex', update_existing: true,
    });
    expect(api.createProject).not.toHaveBeenCalled();
    expect(createStartWorkItem).not.toHaveBeenCalled();
  });

  /* The move to the sample project is no pick of a project, so it brings
     no coordinator and moves no other view of Factory. */
  it('move the box to the sample project without making it Factory’s project', async () => {
    holding([sample, clonedRow]);
    api.cloneResource.mockResolvedValue(clonedRow);
    const heard = vi.fn();
    const stop = onFactoryProjectPicked(props.storeKey, heard);
    render(<FactoryStartBox {...props} projects={[general, sample]} />);
    await pickExample('Fix a small bug');
    await onTheSample();
    expect(heard).not.toHaveBeenCalled();
    expect(readFactoryProject(props.storeKey)).toBeNull();
    stop();
  });

  it('start in the sample project, never in the project the box was on', async () => {
    holding([sample, clonedRow]);
    api.cloneResource.mockResolvedValue(clonedRow);
    vi.mocked(createStartWorkItem).mockReturnValue(new Promise(() => {}));
    render(<FactoryStartBox {...props} projects={[general, sample]} />);
    await pickExample('Fix a small bug');
    await onTheSample();
    const start = screen.getByRole('button', { name: /^Start/ });
    await waitFor(() => expectTurnedOn(start));
    await userEvent.click(start);
    await waitFor(() => expect(createStartWorkItem).toHaveBeenCalledOnce());
    expect(vi.mocked(createStartWorkItem).mock.calls[0][0]).toMatchObject({ text: SMALL_FIX, project_id: sample.id });
  });

  it.each([
    ['C:\\Users\\alex\\factory-sample'],
    ['C:\\Users\\alex\\factory-sample\\'],
  ])('bring back a Windows checkout, %s, in its own folder', async checkout => {
    holding([sample, { ...clonedRow, local_path: checkout }]);
    api.cloneResource.mockResolvedValue(clonedRow);
    render(<FactoryStartBox {...props} projects={[general, sample]} />);
    await pickExample('Fix a small bug');
    await onTheSample();
    expect(api.cloneResource).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ parent_path: 'C:\\Users\\alex' }));
  });

  it('stay on the project the user switched to while the sample comes back, and keep the line naming the sample', async () => {
    const work = { id: 'work-id', name: 'work' };
    holding([sample, clonedRow]);
    const finish = deferClone();
    render(<FactoryStartBox {...props} projects={[general, sample, work]} />);
    await pickExample('Fix a small bug');
    await switchProject(work.id);
    expect(waitLine()).not.toBeNull();
    finish();
    await setUpDone();
    expect(screen.getByTestId('project')).toHaveTextContent('work');
    expect(description()).toHaveValue('');
    expect(await examples()).toHaveTextContent(runsIn('factory-sample'));
  });

  it('move focus into the text once a pick fills the box', async () => {
    holding([sample, clonedRow]);
    api.cloneResource.mockResolvedValue(clonedRow);
    render(<FactoryStartBox {...props} projects={[general, sample]} />);
    await pickExample('Debug a failing test');
    await waitFor(() => expect(kind()).toHaveTextContent('Debug'));
    expect(description()).toHaveFocus();
  });

  it('find the sample by its repository: a renamed project counts and is named, and one that only has the name does not', async () => {
    const renamed = { id: 'renamed-id', name: 'my first agent' };
    holding([sample, { ...clonedRow, source_url: 'https://github.com/alex/factory-sample' }],
      [renamed, { ...clonedRow, source_url: 'git@github.com:mindsdb/factory-sample.git' }]);
    api.cloneResource.mockResolvedValue(clonedRow);
    render(<FactoryStartBox {...props} projects={[general, sample, renamed]} />);
    expect(await examples()).toHaveTextContent(runsIn('my first agent'));
    await pickExample('Add a feature');
    await onTheSample('my first agent');
  });

  it('run in the project named for the sample before another that holds it', async () => {
    const work = { id: 'work-id', name: 'work' };
    holding([work, clonedRow], [sample, clonedRow]);
    api.cloneResource.mockResolvedValue(clonedRow);
    render(<FactoryStartBox {...props} projects={[general, work, sample]} />);
    expect(await examples()).toHaveTextContent(runsIn('factory-sample'));
    await pickExample('Add a feature');
    await onTheSample();
  });

  it('run in the project the line names, when two projects hold the sample', async () => {
    const second = { id: 'second-id', name: 'factory-sample-2' };
    holding([sample, clonedRow], [second, { ...clonedRow, local_path: '/Users/alex/demo/factory-sample' }]);
    api.cloneResource.mockResolvedValue(clonedRow);
    render(<FactoryStartBox {...props} projects={[general, second, sample]} />);
    expect(await examples()).toHaveTextContent(runsIn('factory-sample-2'));
    await pickExample('Add a feature');
    await onTheSample('factory-sample-2');
    expect(api.cloneResource).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ parent_path: '/Users/alex/demo' }));
  });

  it('leave a sample checkout under another folder name as it is', async () => {
    holding([sample, { ...clonedRow, local_path: '/Users/alex/code/my-sample' }]);
    render(<FactoryStartBox {...props} projects={[general, sample]} />);
    await pickExample('Fix a small bug');
    await onTheSample();
    expect(api.cloneResource).not.toHaveBeenCalled();
    expect(api.createProject).not.toHaveBeenCalled();
  });

  it('keep the box on the user\'s project when other files took the sample\'s folder, and say why', async () => {
    holding([sample, clonedRow]);
    api.cloneResource.mockRejectedValue(new Error('/Users/alex/factory-sample already exists. Choose another folder'));
    render(<FactoryStartBox {...props} projects={[general, sample]} />);
    await userEvent.type(description(), 'My own work');
    await pickExample('Fix a small bug');
    const alert = await within(await examples()).findByRole('alert');
    expect(alert).toHaveTextContent(t('trySample.openFailed'));
    expect(alert).toHaveTextContent('/Users/alex/factory-sample already exists. Choose another folder');
    expect(screen.getByTestId('project')).toHaveTextContent('general');
    expect(description()).toHaveValue('My own work');
    expect(within(await examples()).getAllByRole('button')).toHaveLength(5);
  });

  it('give way to Try it when the sample project is deleted', async () => {
    holding([sample, clonedRow]);
    const view = render(<FactoryStartBox {...props} projects={[general, sample]} />);
    await examples();
    holding();
    view.rerender(<FactoryStartBox {...props} projects={[general]} />);
    expect(await card()).toBeVisible();
    noExamples();
  });
});

describe('the starter examples', () => {
  const onSample = { ...props, initialProjectId: sample.id };

  it.each([
    ['Fix a small bug', 'Small fix', 'Fix slugify in sample.py so that python3 -m unittest passes.'],
    ['Add a feature', 'Feature', 'Add a search command to notes.py that lists the notes holding a word, whatever its case.'],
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

  it('lists the five alone once the sample is picked, with no card and no line naming the project', async () => {
    holding([sample, clonedRow]);
    render(<FactoryStartBox {...onSample} projects={[general, sample]} />);
    expect(within(await examples()).getAllByRole('button')).toHaveLength(5);
    noCard();
    expect(screen.queryByText(runsIn('factory-sample'))).toBeNull();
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

  it('keeps the mode the user picked in the Mode pill', async () => {
    holding([sample, clonedRow]);
    api.cloneResource.mockResolvedValue(clonedRow);
    render(<FactoryStartBox {...onSample} projects={[general, sample]} />);
    await userEvent.click(modePill());
    await userEvent.click(screen.getByRole('option', { name: /^Auto/ }));
    expect(modePill()).toHaveTextContent(/^Mode: Auto$/);
    await pickExample('Add a feature');
    await waitFor(() => expect(kind()).toHaveTextContent('Feature'));
    expect(modePill()).toHaveTextContent(/^Mode: Auto$/);
  });

  it('leaves text typed while the sample comes back as it is', async () => {
    holding([sample, clonedRow]);
    const finish = deferClone();
    render(<FactoryStartBox {...onSample} projects={[general, sample]} />);
    await pickExample('Add a feature');
    await userEvent.type(description(), 'My own work');
    finish();
    await setUpDone();
    expect(description()).toHaveValue('My own work');
    expect(kind()).not.toHaveTextContent('Feature');
    expect(screen.getByTestId('project')).toHaveTextContent('factory-sample');
  });

  it('stays on the project the user switched to while the sample comes back, and says the sample is on its way meanwhile', async () => {
    holding([sample, clonedRow]);
    const finish = deferClone();
    render(<FactoryStartBox {...onSample} projects={[general, sample]} />);
    await pickExample('Add a feature');
    await switchProject(general.id);
    expect(await examples()).toHaveTextContent(runsIn('factory-sample'));
    expect(waitLine()).not.toBeNull();
    finish();
    await setUpDone();
    expect(screen.getByTestId('project')).toHaveTextContent('general');
    expect(description()).toHaveValue('');
  });

  it('moves focus into the text once it fills the box', async () => {
    holding([sample, clonedRow]);
    api.cloneResource.mockResolvedValue(clonedRow);
    render(<FactoryStartBox {...onSample} projects={[general, sample]} />);
    await pickExample('Debug a failing test');
    await waitFor(() => expect(kind()).toHaveTextContent('Debug'));
    expect(description()).toHaveFocus();
  });

  it('keeps its status line in the page and changes only its text, under a title that names the list', async () => {
    holding([sample, clonedRow]);
    const finish = deferClone();
    render(<FactoryStartBox {...onSample} projects={[general, sample]} />);
    const list = await examples();
    expect(list).not.toHaveAttribute('aria-label');
    expect(document.getElementById(list.getAttribute('aria-labelledby') ?? '')).toHaveTextContent(t('trySample.examples.title'));
    const line = within(list).getByRole('status');
    expect(line).toBeEmptyDOMElement();
    await pickExample('Add a feature');
    expect(within(await examples()).getByRole('status')).toBe(line);
    expect(line).toHaveTextContent(t('trySample.preparing'));
    finish();
    await waitFor(() => expect(line).toBeEmptyDOMElement());
    expect(within(await examples()).getByRole('status')).toBe(line);
  });
});

describe('setUpSampleProject', () => {
  it("reuses a sample project the window's list lacks, from the same read of the projects", async () => {
    api.projects.mockResolvedValue({ items: [
      { id: general.id, name: general.name, resources: [] },
      { id: sample.id, name: sample.name, resources: [clonedRow] },
    ] });
    api.cloneResource.mockResolvedValue(clonedRow);
    await expect(setUpSampleProject([])).resolves.toMatchObject({ projectId: sample.id });
    expect(api.projects).toHaveBeenCalledOnce();
    expect(api.createProject).not.toHaveBeenCalled();
    expect(api.cloneResource).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ parent_path: '/Users/alex' }));
  });
});

describe('a starter example while its pick sets the sample up', () => {
  const onSample = { ...props, initialProjectId: sample.id };
  const ADD_A_FEATURE = 'Add a search command to notes.py that lists the notes holding a word, whatever its case.';
  const rows = async () => within(await examples()).getAllByRole('button');
  const row = async (label: string) => within(await examples()).getByRole('button', { name: label });
  /* The clone answers only when the test says, as a GitHub update that takes
     seconds does. */
  function heldClone() {
    let answer!: (row: ProjectResource) => void;
    let refuse!: (reason: Error) => void;
    api.cloneResource.mockReturnValue(new Promise<ProjectResource>((resolve, reject) => { answer = resolve; refuse = reject; }));
    return { answer: () => act(async () => answer(clonedRow)), refuse: (reason: Error) => act(async () => refuse(reason)) };
  }

  it('marks the clicked row busy and the others unavailable at once, and frees them when the box fills', async () => {
    holding([sample, clonedRow]);
    const clone = heldClone();
    render(<FactoryStartBox {...onSample} projects={[general, sample]} />);
    await pickExample('Add a feature');
    await waitFor(() => expect(api.cloneResource).toHaveBeenCalledOnce());
    expect(await row('Add a feature')).toHaveAttribute('aria-busy', 'true');
    for (const button of await rows()) expect(button).toHaveAttribute('aria-disabled', 'true');
    expect(within(await examples()).getByRole('status')).toHaveTextContent(t('trySample.preparing'));
    expect(description()).toHaveValue('');
    await clone.answer();
    await waitFor(() => expect(description()).toHaveValue(ADD_A_FEATURE));
    for (const button of await rows()) {
      expect(button).not.toHaveAttribute('aria-busy');
      expect(button).not.toHaveAttribute('aria-disabled');
    }
  });

  it('takes no second pick while the first sets up, and fills the box with the first', async () => {
    holding([sample, clonedRow]);
    const clone = heldClone();
    render(<FactoryStartBox {...onSample} projects={[general, sample]} />);
    await pickExample('Add a feature');
    await waitFor(() => expect(api.cloneResource).toHaveBeenCalledOnce());
    await pickExample('Debug a failing test');
    expect(await row('Debug a failing test')).not.toHaveAttribute('aria-busy');
    await clone.answer();
    await waitFor(() => expect(description()).toHaveValue(ADD_A_FEATURE));
    expect(kind()).toHaveTextContent('Feature');
    expect(api.cloneResource).toHaveBeenCalledOnce();
  });

  it('frees the rows when the setup fails', async () => {
    holding([sample, clonedRow]);
    const clone = heldClone();
    render(<FactoryStartBox {...onSample} projects={[general, sample]} />);
    await pickExample('Add a feature');
    await waitFor(() => expect(api.cloneResource).toHaveBeenCalledOnce());
    await clone.refuse(new Error('Could not resolve host: github.com'));
    expect(await within(await examples()).findByRole('alert')).toHaveTextContent('Could not resolve host: github.com');
    for (const button of await rows()) {
      expect(button).not.toHaveAttribute('aria-busy');
      expect(button).not.toHaveAttribute('aria-disabled');
    }
  });

  it.each([
    ['Enter', '{Enter}', 'Fix a small bug', SMALL_FIX],
    ['Space', ' ', 'Ask a question', 'What does slugify in sample.py do with accented letters, such as the é in Café? Show the line that decides it.'],
  ])('fills the box when %s is pressed on a focused row', async (_key, keys, label, sentence) => {
    holding([sample, clonedRow]);
    api.cloneResource.mockResolvedValue(clonedRow);
    render(<FactoryStartBox {...onSample} projects={[general, sample]} />);
    (await row(label)).focus();
    await userEvent.keyboard(keys);
    await waitFor(() => expect(description()).toHaveValue(sentence));
  });
});
