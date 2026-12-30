/* One click on a sign-off's button, followed to the next agent's start, in one
   window: the work item page's stage row, the coordinator's Chat, whose
   proposal of that agent starts through the same hand-off, and the window's
   sender (useAutoAnswers). A small store stands in for the sidecar. It leaves
   the work item's repositories out of its state until a view follows them. */
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useCallback, useMemo, useState } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { BranchCheckAnswer, BranchFailure, BranchPhase, BranchRun } from '../../../../shared/factory-branch';
import type { LaunchResult } from '../../../../shared/factory-launch';
import type { LaunchCheck } from '../../../../shared/factory-launch-checks';
import { useSessionEvents } from '../agent/useSessionEvents';
import { FactoryAskCards, type FactoryAskCardsProps } from '../asks/FactoryAskCards';
import { forgetSignOffStarts, useSignOffStarts } from '../asks/signOffStarts';
import type { FactoryAsk } from '../asks/types';
import { useAutoAnswers } from '../asks/useAutoAnswers';
import { useFactoryAsks } from '../asks/useFactoryAsks';
import { WorkItemFrameCounter } from '../asks/workItemChanges';
import { agent, ask, NOW, snapshot, workItem, workItemUuid } from '../inbox/inboxFixtures';
import { buildEntries } from '../inbox/inboxModel';
import { InboxSnapshotProvider } from '../inbox/inboxSnapshot';
import { forgetProjectRepositoriesForTests } from '../inbox/useProjectRepositories';
import { forgetRepositoryRemovals } from '../inbox/workItemRepositories';
import { WorkItemStageRow } from '../inbox/WorkItemStageRow';
import { readBranchRun } from '../start/branchRun';
import { handoffStarts } from '../start/handoffStart';
import { forgetStartRecords, useStartRecords } from '../start/startRecord';
import { patchWorkItem, type WorkItemRepository } from '../workItems';
import { CoordinatorPanel } from './CoordinatorPanel';
import { readCoordinator } from './coordinatorApi';

const host = vi.hoisted(() => ({
  supportsHostedClaude: () => true, supportsEngine: () => true, preflight: vi.fn(), projectChecks: async () => [],
  readMemory: async () => ({ level: 'normal', swap: '' }), readPermission: async () => null, heldSetup: async () => null, mindshubNotices: async () => [],
  previewWorktree: async () => ({ kind: 'ok', value: { held_by: null, holder_session_id: null, holder_busy: false, holder_background: false,
    holder_state_since: null, uncommitted: [], ports: {} } }), checkBranch: vi.fn(),
}));
vi.mock('../../../platform/host', async importActual => ({
  ...await importActual<typeof import('../../../platform/host')>(), factoryLaunch: host,
}));
vi.mock('../../code/api', async importActual => ({
  ...await importActual<typeof import('../../code/api')>(),
  codingApi: { project: async () => ({ resources: ['server', 'app', 'docs'].map(name => ({ kind: 'repository', id: name, name, repository: 'mindsdb/' + name,
    provider: 'github', source_url: `https://github.com/mindsdb/${name}.git`, local_path: '/work/' + name, default_branch: 'main' })) }), models: async () => ({ items: [] }) },
  projectResources: (project: { resources: unknown[] }) => project.resources,
}));
vi.mock('../projectSettings/FactoryProjectSettings', async importActual => ({
  ...await importActual<typeof import('../projectSettings/FactoryProjectSettings')>(), useOpenFactoryProjectSettings: () => vi.fn(), useOpenFactorySkillsLibrary: () => vi.fn(),
}));
vi.mock('../workItems', async importActual => ({ ...await importActual<typeof import('../workItems')>(), patchWorkItem: vi.fn() }));
vi.mock('../start/branchRun', () => ({ readBranchRun: vi.fn(), useBranchRunServed: () => true }));
vi.mock('../skills/skillDependencies', async importActual => ({
  ...await importActual<typeof import('../skills/skillDependencies')>(), skillDependenciesServed: async () => false,
}));
vi.mock('../useFactoryVersion', async importActual => ({
  ...await importActual<typeof import('../useFactoryVersion')>(),
  useFactoryVersion: () => ({ result: { kind: 'version', version: '0123456789ab', markers: ['factory-api-110', 'sign-off-next-start'], branch: null, commit: null }, refresh: async () => {} }),
}));
vi.mock('./coordinatorApi', async importActual => ({ ...await importActual<typeof import('./coordinatorApi')>(), readCoordinator: vi.fn() }));
vi.mock('../inbox/useFactoryInbox', () => ({ useFactoryInbox: vi.fn() }));
vi.mock('../asks/useFactoryAsks', async importActual => ({ ...await importActual<typeof import('../asks/useFactoryAsks')>(), useFactoryAsks: vi.fn() }));
vi.mock('../followFactoryEvents', () => ({ followFactoryEvents: () => () => {} }));
vi.mock('../agent/useSessionEvents', () => ({ useSessionEvents: vi.fn() }));
vi.mock('../queue/sendRecords', () => ({ listSendRecords: async () => [] }));

const ID = workItemUuid(12);
const PICK = { harness: 'claude_code', launch_mode: 'own_login', model: 'claude-opus-5-5', effort: 'high', ultracode: false } as const;
const repository = (name: string) => ({ resource_id: name, repo: 'mindsdb/' + name, base_branch: 'main', branch_created_at: null, tier_key: null } as WorkItemRepository);
const THREE = ['server', 'app', 'docs'].map(repository);
const plan = agent('plan-1', ID, { flow_agent: 'start_work', name: 'Plan', group: 'needs_you', state: 'needs_you', line_code: 'needs_you' });
const coordinator = agent('coord-1', null, { flow_agent: 'coordinator' });
const signOff = ask('sign-1', { kind: 'sign_off', source: 'sidecar', session_id: 'plan-1', work_item_id: ID, opened_seq: 9, storeEpoch: 1, answerable_in: ['inbox'],
  summary: 'Plan is done.', handoff: { kind: 'sign_off', flow_agent: 'start_work', report_written: true,
    then: { next_agent: 'build', goes_on: null, send_back_to: 'start_work', next_pick: PICK } } });
const proposed = ask('proposed', { kind: 'next_agent', session_id: 'coord-1', work_item_id: ID, opened_seq: 5, storeEpoch: 1,
  proposal: { flow_agent: 'build', ...PICK, start_line: 'Build it.', proposed_by_session_id: 'coord-1', proposed_by_name: 'alpha coordinator' } });
const opened = (seq: number, repositories: readonly WorkItemRepository[], fields: Partial<FactoryAsk> = {}): FactoryAsk => ask('next', { kind: 'next_agent',
  session_id: 'plan-1', work_item_id: ID, opened_seq: seq, storeEpoch: 1, summary: 'Plan is done.', handoff: { kind: 'next', flow_agent: 'start_work', report_written: true },
  proposal: { flow_agent: 'build', ...PICK, start_line: 'Build it.', repositories, proposed_by_session_id: null, proposed_by_name: null }, ...fields });

const WARNING: LaunchCheck = { code: 'claude_version_unread', level: 'warning', detail: { reason: 'timed_out' } };
const dead = (name: string, git: string): BranchFailure => ({ resource_id: name, repo: 'mindsdb/' + name, git });
const DEAD_DOCS = dead('docs', 'ERROR: Repository not found.');
const DEAD_SERVER = dead('server', 'The remote did not answer in time');
const gitFailed = (first: BranchFailure, ...rest: BranchFailure[]): LaunchResult =>
  ({ ok: false, refusal: { code: 'branch_refused', refusal: { error: 'git_failed', failures: [first, ...rest] } } });
const STARTED = { ok: true, agent: { sessionId: 'build-1', workItemId: ID } } as unknown as LaunchResult;

/* Desktop main's answer to the start that runs, and every answer the window sent. */
let endLaunch: (result: LaunchResult) => Promise<void>;
let phases: BranchPhase[] | null;
/* The changes of the store that the window hasn't read yet, for a test that
   holds its reads back, or null while each save shows at once. */
let unreadSaves: (() => void)[] | null;
const readStore = () => act(async () => unreadSaves?.splice(0).forEach(read => read()));
const sent = vi.fn();
const starts = () => sent.mock.calls.filter(([askId]) => askId === 'next');

function Window({ repositories: first, auto }: { repositories: WorkItemRepository[]; auto: boolean }) {
  const [repositories, setRepositories] = useState(first);
  const [openAsks, setOpenAsks] = useState<FactoryAsk[]>([signOff, proposed]);
  const [followed, setFollowed] = useState(false);
  const answer = useCallback<FactoryAskCardsProps['onAnswer']>(async (askId, body) => {
    sent(askId, body);
    if (askId === 'sign-1') {
      setOpenAsks([opened(12, repositories, auto ? { auto: { decision: 'start' } } : {}), proposed]);
      return;
    }
    return new Promise<LaunchResult>(resolve => {
      endLaunch = async result => {
        await act(async () => {
          if (result.ok) setOpenAsks([]);
          resolve(result);
        });
      };
    });
  }, [repositories, auto]);
  vi.mocked(patchWorkItem).mockImplementation(async (_id, { repositories: saved = [] }) => {
    const kept = saved.map(({ resource_id }) => repository(resource_id));
    const read = () => {
      setRepositories(kept);
      setOpenAsks(asks => asks.map(row => (row.ask_id === 'next'
        ? opened(row.opened_seq! + 1, kept, { launch_failure_reason: 'repositories_changed', ...(auto && { auto: { decision: 'start' } }) }) : row)));
    };
    if (unreadSaves) unreadSaves.push(read);
    else read();
    return {} as never;
  });
  const followPart = useCallback((part: string) => {
    if (part === 'repositories') setFollowed(true);
    return () => {};
  }, []);
  const state = useMemo(() => snapshot({ epoch: 1, open_asks: openAsks, sessions: [plan, coordinator], work_items: [
    workItem(12, { flow_step: 'start_work', agent_step: 'sign_off', session_ids: ['plan-1'], repositories: followed ? repositories : null })] }), [openAsks, repositories, followed]);
  vi.mocked(useFactoryAsks).mockReturnValue({ asks: openAsks, error: false, loading: false, answer, undoRuleSave: vi.fn(), snapshot: state, syncedAt: null, fileRead: 0,
    libraryWrites: { workItems: new Map(), pages: new Map() }, streamOpens: 0, retry: vi.fn(), followUsage: () => () => {}, followPart, live: true, epoch: 1,
    workItemChanges: new WorkItemFrameCounter(), subscribeStoreMoved: () => () => {} } as unknown as ReturnType<typeof useFactoryAsks>);
  useAutoAnswers(openAsks, answer, true);
  const records = useStartRecords();
  const signOffs = useSignOffStarts();
  const entry = useMemo(() => buildEntries(state, NOW, new Set(), handoffStarts(openAsks, 1, records, signOffs))[0], [state, openAsks, records, signOffs]);
  return <InboxSnapshotProvider value={state}>
    <WorkItemStageRow entry={entry} agent={plan} starting={null} events={[]} live
      answers={<FactoryAskCards layout="rows" asks={openAsks.filter(row => row.session_id === 'plan-1')} onAnswer={answer} onOpenTerminal={vi.fn()} />} />
    <CoordinatorPanel storeKey="user1/p1" projectId="p1" projectName="alpha" serverOnline />
  </InboxSnapshotProvider>;
}

const page = () => within(screen.getByRole('region', { name: 'Stage' }));
const chat = () => within(document.querySelector<HTMLElement>('[data-factory-ask="proposed"]')!);
const words = () => screen.getByRole('region', { name: 'Stage' }).querySelector('.factory-stage-row__words')?.textContent;
/* Each copy's failed repositories. A row holds its closed Details, which draw them again. */
const failed = (copy: ReturnType<typeof page>) => copy.queryAllByRole('group', { name: / failed$/ }).map(group => group.getAttribute('aria-label'));
const remove = (copy: ReturnType<typeof page>, name: string) => copy.getByRole('button', { name: `Remove ${name} from this work item` });
const free: BranchCheckAnswer = { ok: true, check: { name: 'fix/login', own: false, refusal: null, startable: true, repositories: [] } };

const savedLists = () => vi.mocked(patchWorkItem).mock.calls.map(([, patch]) => patch.repositories?.map(row => row.resource_id));

async function open(repositories: WorkItemRepository[], button: RegExp, auto = false) {
  render(<Window repositories={repositories} auto={auto} />);
  await waitFor(() => expect(document.querySelector('[data-factory-ask="proposed"]')).not.toBeNull());
  const start = await page().findByRole('button', { name: button });
  await waitFor(() => expect(start).toBeEnabled());
  return start;
}

beforeEach(() => {
  forgetStartRecords();
  forgetSignOffStarts();
  forgetProjectRepositoriesForTests();
  forgetRepositoryRemovals();
  sent.mockClear();
  phases = null;
  unreadSaves = null;
  host.preflight.mockReset().mockResolvedValue([]);
  host.checkBranch.mockReset().mockResolvedValue(free);
  vi.mocked(patchWorkItem).mockReset();
  vi.mocked(readBranchRun).mockReset().mockImplementation(async () => phases && ({ id: starts().length, ask_id: 'next', running: true,
    repositories: phases.map((phase, index) => ({ resource_id: THREE[index].resource_id, repo: THREE[index].repo, phase })) } satisfies BranchRun));
  vi.mocked(useSessionEvents).mockReturnValue({ events: [], loaded: true, error: false, unavailable: false, syncedAt: null, retry: vi.fn() } as never);
  vi.mocked(readCoordinator).mockResolvedValue({ project_id: 'p1', name: 'alpha coordinator', replies: [], started: [],
    coordinator: { session_id: 'coord-1', name: 'alpha coordinator', state: 'working', launched_at: '2026-12-04T11:00:00Z', launch_seq: 2, harness: 'claude_code', left_stopped: false } });
});

describe('one click on Start build, on a work item with several repositories', () => {
  it('names the one dead remote on the row, and starts the agent after Remove and Retry', async () => {
    await userEvent.click(await open(THREE, /^Start build/));
    await waitFor(() => expect(starts()).toHaveLength(1));
    await endLaunch(gitFailed(DEAD_DOCS));
    expect(failed(page())).toEqual(['docs failed']);
    expect(page().getByRole('group', { name: 'docs failed' })).toHaveTextContent('ERROR: Repository not found.');

    await userEvent.click(remove(page(), 'docs'));
    expect(patchWorkItem).toHaveBeenCalledExactlyOnceWith(ID, { repositories: [{ resource_id: 'server', base_branch: 'main' }, { resource_id: 'app', base_branch: 'main' }] });
    await waitFor(() => expect(failed(page())).toEqual([]));
    expect(starts()).toHaveLength(1);
    const retry = await page().findByRole('button', { name: /^Retry/ });
    await waitFor(() => expect(retry).toBeEnabled());
    await userEvent.click(retry);
    await waitFor(() => expect(starts()).toHaveLength(2));
    expect(starts()[1][1]).toMatchObject({ decision: 'start', opened_seq: 13 });
    await endLaunch(STARTED);
    expect(page().queryByText('Build didn’t start')).toBeNull();
  });

  it('shows the same start on the page and in the coordinator’s Chat, from a warning at the sign-off to the agent’s launch', async () => {
    host.preflight.mockResolvedValue([WARNING]);
    phases = ['fetching', 'waiting', 'failed'];
    const anyway = await open(THREE, /^Start anyway/);
    expect(chat().getByText(/^Start turns on once/)).toBeVisible();
    await userEvent.click(anyway);
    expect(words()).toBe('Build·Working·Checking 3 repositories');
    await waitFor(() => expect(starts()).toHaveLength(1));
    await waitFor(() => expect(words()).toBe('Build·Working·Fetching 3 repositories'));
    expect(page().getAllByRole('listitem').map(line => line.textContent)).toEqual(['serverFetching main', 'appWaiting', 'docsFailed']);
    expect(chat().getByRole('button', { name: /^Preparing/ })).toHaveAttribute('aria-disabled', 'true');

    await endLaunch(gitFailed(DEAD_SERVER, DEAD_DOCS));
    expect(words()).toContain('Cowork couldn’t make the branch in 2 repositories.');
    for (const copy of [page(), chat()]) await waitFor(() => expect(failed(copy)).toEqual(['server failed', 'docs failed']));

    /* The other failed repository stays on both, with its own Remove. */
    await userEvent.click(remove(chat(), 'server'));
    for (const copy of [page(), chat()]) await waitFor(() => expect(failed(copy)).toEqual(['docs failed']));
    expect(words()).toContain('Cowork couldn’t make the branch in docs.');
    await userEvent.click(remove(page(), 'docs'));
    for (const copy of [page(), chat()]) await waitFor(() => expect(failed(copy)).toEqual([]));
    await waitFor(() => expect(page().getByRole('button', { name: /^Retry/ })).toBeEnabled());
    /* The Chat's card never showed its own reader the warning. */
    const again = chat().getByRole('button', { name: /^Start anyway/ });
    await waitFor(() => expect(again).toBeEnabled());
    expect(savedLists()).toEqual([['app', 'docs'], ['app']]);
    expect(starts()).toHaveLength(1);

    await userEvent.click(again);
    await waitFor(() => expect(starts()).toHaveLength(2));
    expect(words()).toContain('Build·Working');
    expect(starts()[1][1]).toMatchObject({ decision: 'start', opened_seq: 14, coordinator_proposal: { ask_id: 'proposed' } });
    await endLaunch(STARTED);
    expect(screen.queryByText('Build didn’t start')).toBeNull();
  });
});

describe('Remove before the window reads the saved list', () => {
  async function failTwice(auto = false) {
    unreadSaves = [];
    await userEvent.click(await open(THREE, /^Start build/, auto));
    await waitFor(() => expect(starts()).toHaveLength(1));
    await endLaunch(gitFailed(DEAD_SERVER, DEAD_DOCS));
    for (const copy of [page(), chat()]) await waitFor(() => expect(failed(copy)).toEqual(['server failed', 'docs failed']));
  }

  it.each([['the same copy', page], ['the other copy', chat]])('takes off both repositories, where the second click is on %s', async (_where, second) => {
    await failTwice();
    await userEvent.click(remove(page(), 'server'));
    await userEvent.click(remove(second(), 'docs'));
    await waitFor(() => expect(savedLists()).toEqual([['app', 'docs'], ['app']]));
    await readStore();
    for (const copy of [page(), chat()]) await waitFor(() => expect(failed(copy)).toEqual([]));
    expect(words()).toContain('This work item’s repositories changed.');
    expect(starts()).toHaveLength(1);
  });

  it('keeps the start off on every copy until the window reads the list', async () => {
    await failTwice();
    await waitFor(() => expect(page().getByRole('button', { name: /^Retry/ })).toBeEnabled());
    await waitFor(() => expect(chat().getByRole('button', { name: /^Retry/ })).toBeEnabled());
    await userEvent.click(remove(page(), 'docs'));
    await waitFor(() => expect(savedLists()).toHaveLength(1));
    for (const copy of [page(), chat()]) {
      for (const button of copy.queryAllByRole('button', { name: /^Retry/ })) expect(button).toBeDisabled();
    }
    await readStore();
    for (const copy of [page(), chat()]) await waitFor(() => expect(copy.getByRole('button', { name: /^Retry/ })).toBeEnabled());
    await userEvent.click(page().getByRole('button', { name: /^Retry/ }));
    await waitFor(() => expect(starts()).toHaveLength(2));
    expect(starts()[1][1]).toMatchObject({ opened_seq: 13 });
  });

  it('starts nothing in an Auto work item either, and leaves the other Remove', async () => {
    await failTwice(true);
    await userEvent.click(remove(page(), 'server'));
    await readStore();
    for (const copy of [page(), chat()]) await waitFor(() => expect(failed(copy)).toEqual(['docs failed']));
    await userEvent.click(remove(page(), 'docs'));
    await readStore();
    for (const copy of [page(), chat()]) await waitFor(() => expect(failed(copy)).toEqual([]));
    expect(starts()).toHaveLength(1);
    const retry = await page().findByRole('button', { name: /^Retry/ });
    await waitFor(() => expect(retry).toBeEnabled());
    await userEvent.click(retry);
    await waitFor(() => expect(starts()).toHaveLength(2));
  });
});

describe('one click on Start build, on a work item that names no repository', () => {
  it('asks once which ones Build needs, and starts Build on the first pick', async () => {
    host.checkBranch.mockResolvedValue({ ok: true, check: { name: 'fix/login', own: false, refusal: 'no_repository_selected', startable: false, repositories: [] } });
    await userEvent.click(await open([], /^Start build/));
    const card = within(await screen.findByRole('dialog', { name: /^Start Build/ }));
    expect(starts()).toHaveLength(0);
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
    expect(card.getByText('Which repositories does Build need?')).toBeVisible();
    /* It waits for a pick, as a card that was never started does. */
    expect(words()).not.toContain('Cowork couldn’t');
    expect(page().queryByText('Build didn’t start')).toBeNull();
    expect(card.getByRole('button', { name: /^Start/ })).toBeDisabled();
    expect(chat().getByRole('button', { name: /^Start/, hidden: true })).toBeDisabled();

    host.checkBranch.mockResolvedValue(free);
    await userEvent.click(card.getByRole('button', { name: 'Add' }));
    await userEvent.click(await screen.findByRole('checkbox', { name: 'docs' }));
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(patchWorkItem).toHaveBeenCalledExactlyOnceWith(ID, { repositories: [{ resource_id: 'docs', base_branch: null }] }));
    const start = await card.findByRole('button', { name: /^Start/ });
    await waitFor(() => expect(start).toBeEnabled());
    await waitFor(() => expect(chat().getByRole('button', { name: /^Start/, hidden: true })).toBeEnabled());
    await userEvent.click(start);
    await waitFor(() => expect(starts()).toHaveLength(1));
    expect(starts()[0][1]).toMatchObject({ decision: 'start', opened_seq: 13 });
    expect(words()).toContain('Build·Working');
    await endLaunch(STARTED);
    expect(screen.queryByText('Build didn’t start')).toBeNull();
  });
});
