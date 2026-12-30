/* What the rows and cards of a hand-off's ask show once its agent's start
   ended without the agent: why, the repositories Git failed in, and the one
   button that goes on from there. */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { BranchFailures } from '../../../../shared/factory-branch';
import type { FactoryStartPick, WorkItemMode } from '../../../../shared/factory-contract';
import type { LaunchRefusal, LaunchResult } from '../../../../shared/factory-launch';
import type { LaunchCheck } from '../../../../shared/factory-launch-checks';
import { ask, snapshot, workItem, workItemUuid } from '../inbox/inboxFixtures';
import { InboxSnapshotProvider } from '../inbox/inboxSnapshot';
import { forgetRepositoryRemovals, saveRepositories } from '../inbox/workItemRepositories';
import type { HandoffStart } from '../start/handoffStart';
import { forgetSpawnChecks } from '../start/spawnChecks';
import { beginStart, forgetStartRecords, startRecordOf, type HeldBy, type StartRun } from '../start/startRecord';
import { patchWorkItem, WorkItemRequestError, type WorkItemRepository } from '../workItems';
import { openDetails } from './askRowsTesting';
import { FactoryAskCards, type FactoryAskCardsProps } from './FactoryAskCards';
import { StageStartContext } from './stageStart';
import type { FactoryAsk } from './types';

const host = vi.hoisted(() => ({
  previewWorktree: vi.fn(), preflight: vi.fn(), projectChecks: vi.fn(), supportsHostedClaude: vi.fn(), supportsEngine: vi.fn(),
  readPermission: vi.fn(), readMemory: vi.fn(), checkBranch: vi.fn(), heldSetup: vi.fn(), launch: vi.fn(), mindshubNotices: vi.fn(),
}));
vi.mock('../../../platform/host', async importActual => ({
  ...await importActual<typeof import('../../../platform/host')>(), factoryLaunch: host,
}));
vi.mock('../../code/api', async importActual => ({
  ...await importActual<typeof import('../../code/api')>(),
  codingApi: { project: async () => ({ resources: [{ kind: 'repository', id: 'server', name: 'server', local_path: '/work/server', default_branch: 'main' }] }),
    models: async () => ({ items: [] }) },
  projectResources: (project: { resources: unknown[] }) => project.resources,
}));
vi.mock('../projectSettings/FactoryProjectSettings', async importActual => ({
  ...await importActual<typeof import('../projectSettings/FactoryProjectSettings')>(), useOpenFactoryProjectSettings: () => vi.fn(),
}));
vi.mock('../start/firstStart', async importActual => ({
  ...await importActual<typeof import('../start/firstStart')>(), readLaunchOpening: vi.fn(async () => null), readFirstStart: vi.fn(async () => null),
}));
vi.mock('../workItems', async importActual => ({
  ...await importActual<typeof import('../workItems')>(), patchWorkItem: vi.fn(),
}));

const WORK_ITEM = workItemUuid(12);
const PROPOSED = { launch_mode: 'mindshub', model: 'claude-sonnet-5-5', effort: 'high', ultracode: false } as const satisfies FactoryStartPick;
const CHOSEN: FactoryStartPick = { ...PROPOSED, model: 'claude-opus-5-5' };
const repository = (name: string): WorkItemRepository => ({ resource_id: name, repo: 'mindsdb/' + name, base_branch: 'main', branch_created_at: null, tier_key: null } as WorkItemRepository);
const REPOSITORIES = ['server', 'app', 'docs'].map(repository);
const FAILURES: BranchFailures = [
  { resource_id: 'server', repo: 'mindsdb/server', git: 'The remote did not answer in time' },
  { resource_id: 'docs', repo: 'mindsdb/docs', git: 'ERROR: Repository not found.' },
];
const gitFailed = (failures = FAILURES): LaunchRefusal => ({ code: 'branch_refused', refusal: { error: 'git_failed', failures } });
const LINE = 'Cowork couldn’t make the branch in 2 repositories.';
/* The card names no button here, since its own reads Start, Retry or Start anyway. */
const ON_THE_CARD = 'This work item’s repositories changed. Build hasn’t started on them yet.';

function next(fields: Partial<FactoryAsk> = {}): FactoryAsk {
  return ask('next', {
    kind: 'next_agent', work_item_id: WORK_ITEM, session_id: 'plan-1', opened_seq: 12, summary: 'Plan is done.',
    handoff: { kind: 'next', flow_agent: 'start_work', report_written: true },
    proposal: { flow_agent: 'build', work_kind: 'feature', harness: 'claude_code', ...PROPOSED, start_line: 'Build the export.',
      proposed_by_session_id: null, proposed_by_name: null }, ...fields,
  });
}

/* The warning the person's last click went past. */
const SEEN: LaunchCheck = { code: 'effort_env_exported', level: 'warning' } as LaunchCheck;
function begin(own = false, accepted?: LaunchCheck[]): StartRun {
  let run: StartRun | null = null;
  act(() => {
    run = beginStart({ ask_id: 'next', opened_seq: 12, store_epoch: undefined, work_item_id: WORK_ITEM, agent: 'build', pick: own ? CHOSEN : PROPOSED, own_pick: own, accepted });
  });
  return run!;
}
const refuse = (refusal: LaunchRefusal, own = false, accepted?: LaunchCheck[]) => { const run = begin(own, accepted); act(() => { run.asks(); run.ended({ ok: false, refusal }); }); };
const hold = (held: HeldBy, own = false, again = false) => { const run = begin(own); act(() => { run.asks(); run.held(held, again); }); };

interface Shown {
  row?: FactoryAsk;
  onAnswer?: FactoryAskCardsProps['onAnswer'];
  repositories?: WorkItemRepository[];
  kind?: 'feature' | 'pr_fix';
  mode?: WorkItemMode;
  /* The whole card, as the Inbox draws it. */
  card?: boolean;
  stage?: HandoffStart | null;
  announce?: boolean;
}
/* One copy of the ask, as a page draws it. */
function copy({ row = next(), onAnswer = vi.fn(async () => undefined), repositories = REPOSITORIES, kind = 'feature', mode, card = false, stage = null, announce = true }: Shown = {}) {
  const view = render(<InboxSnapshotProvider value={snapshot({ work_items: [workItem(12, { repositories, work_kind: kind })] })}>
    <StageStartContext.Provider value={stage}>
      <FactoryAskCards layout={card ? undefined : 'rows'} asks={[row]} onAnswer={onAnswer} onOpenTerminal={vi.fn()} workItemMode={() => mode} announce={announce} />
    </StageStartContext.Provider>
  </InboxSnapshotProvider>);
  return within(view.container);
}
/* What the row itself says of the end. Its Details, mounted under it, says it too. */
const why = (scope: ReturnType<typeof copy>) => scope.getByText((_text, element) => element?.className === 'factory-ask-row__why');
const blocks = (scope: ReturnType<typeof copy>) => scope.queryAllByRole('group', { name: / failed$/ }).map(group => group.querySelector('pre')!.textContent);

beforeEach(() => {
  vi.resetAllMocks();
  forgetSpawnChecks();
  forgetStartRecords();
  forgetRepositoryRemovals();
  host.previewWorktree.mockResolvedValue({ kind: 'ok', value: { held_by: null, holder_session_id: null, holder_busy: false, holder_background: false,
    holder_state_since: null, uncommitted: [], ports: {} } });
  host.preflight.mockResolvedValue([]);
  host.projectChecks.mockResolvedValue([]);
  host.supportsHostedClaude.mockReturnValue(true);
  host.supportsEngine.mockReturnValue(true);
  host.readPermission.mockResolvedValue(null);
  host.readMemory.mockResolvedValue({ level: 'normal', swap: '' });
  host.checkBranch.mockResolvedValue({ ok: false, error: 'unavailable' });
  host.heldSetup.mockResolvedValue(null);
  host.mindshubNotices.mockResolvedValue([]);
});

describe('a start that Git failed', () => {
  it('shows every failed repository with its words on each copy of the row, and on the card', async () => {
    const row = copy();
    const other = copy();
    refuse(gitFailed());
    for (const scope of [row, other]) {
      expect(scope.getByText('Build didn’t start')).toBeVisible();
      expect(scope.getByText(LINE)).toHaveAttribute('role', 'alert');
      expect(blocks(scope)).toEqual(FAILURES.map(({ git }) => git));
    }
    cleanup();
    /* A copy that opens later reads the same. */
    expect(blocks(copy())).toHaveLength(2);
    const card = await openDetails();
    expect(card.getByText('Cowork couldn’t make the branch in 2 repositories')).toBeVisible();
    expect(card.getByText('Build didn’t start. Fix what Git says, or remove the repositories that failed, then click Retry.')).toBeVisible();
    expect(blocks(card)).toHaveLength(2);
    await waitFor(() => expect(card.getByRole('button', { name: 'Retry' })).toBeEnabled());
  });

  it("runs the start again on the pick it kept, with the row's Retry", async () => {
    refuse(gitFailed(), true);
    const onAnswer = vi.fn(async (): Promise<LaunchResult> => ({ ok: false, refusal: gitFailed() }));
    const row = copy({ onAnswer });
    const retry = await row.findByRole('button', { name: /^Retry/ });
    await waitFor(() => expect(retry).toBeEnabled());
    act(() => retry.click());
    await waitFor(() => expect(onAnswer).toHaveBeenCalledOnce());
    expect(onAnswer.mock.calls[0]).toEqual(expect.arrayContaining(['next', expect.objectContaining({ decision: 'start', pick: expect.objectContaining(CHOSEN) })]));
  });

  it('leaves the reason to the stage row where that row says it, and keeps the repositories', () => {
    refuse(gitFailed());
    const end = { kind: 'refused', refusal: gitFailed() } as const;
    const stage: HandoffStart = { id: 'end', agent: 'build', harness: 'claude_code', ask_id: 'next', answers: ['next'], since: '', asked: true, end };
    const row = copy({ stage });
    expect(row.queryByText(LINE)).toBeNull();
    expect(blocks(row)).toHaveLength(2);
    expect(copy({ stage: { ...stage, ask_id: 'other' } }).getByText(LINE)).toBeVisible();
  });
});

it('stays on a card that opened before the work item’s repositories read, until that list changes', () => {
  refuse(gitFailed());
  const page = (repositories: WorkItemRepository[] | null) => <InboxSnapshotProvider value={snapshot({ work_items: [workItem(12, { repositories })] })}>
    <FactoryAskCards asks={[next()]} onAnswer={vi.fn()} onOpenTerminal={vi.fn()} />
  </InboxSnapshotProvider>;
  const view = render(page(null));
  const shown = () => screen.queryAllByRole('group', { name: / failed$/ });
  expect(shown()).toHaveLength(2);
  view.rerender(page(REPOSITORIES));
  expect(shown()).toHaveLength(2);
  view.rerender(page(null));
  expect(shown()).toHaveLength(2);
  view.rerender(page(REPOSITORIES.slice(0, 1)));
  expect(shown()).toHaveLength(0);
});

describe('Remove from this work item', () => {
  const remove = (scope: ReturnType<typeof copy>, name: string) => scope.queryByRole('button', { name: `Remove ${name} from this work item` });

  it('saves the list without the repository, and starts nothing', async () => {
    vi.mocked(patchWorkItem).mockResolvedValue({} as never);
    refuse(gitFailed());
    const onAnswer = vi.fn(async () => undefined);
    fireEvent.click(remove(copy({ onAnswer }), 'server')!);
    await waitFor(() => expect(patchWorkItem).toHaveBeenCalledExactlyOnceWith(WORK_ITEM, {
      repositories: [{ resource_id: 'app', base_branch: 'main' }, { resource_id: 'docs', base_branch: 'main' }] }));
    expect(onAnswer).not.toHaveBeenCalled();
    expect(startRecordOf(next())?.state.kind).toBe('refused');
  });

  it('waits for the list the card still saves, and says which wait it is', async () => {
    let finish!: () => void;
    vi.mocked(patchWorkItem).mockReturnValueOnce(new Promise(resolve => { finish = () => resolve({} as never); }));
    refuse(gitFailed());
    const row = copy();
    expect(remove(row, 'server')).toBeEnabled();
    act(() => { void saveRepositories(WORK_ITEM, [{ resource_id: 'server', base_branch: 'main' }, { resource_id: 'docs', base_branch: 'main' }]); });
    expect(remove(row, 'server')).toBeDisabled();
    expect(remove(row, 'server')).toHaveAttribute('title', 'Saving…');
    await act(async () => finish());
    /* The window hasn't read the saved list yet. */
    expect(remove(row, 'server')).toBeDisabled();
  });

  it.each([['row', false], ['card', true]])('hands its focus to the %s that showed it, as its repository leaves', async (_name, card) => {
    vi.mocked(patchWorkItem).mockResolvedValue({} as never);
    refuse(gitFailed([FAILURES[0]]));
    const shown = copy({ card });
    const button = remove(shown, 'server')!;
    button.focus();
    fireEvent.click(button);
    await waitFor(() => expect(patchWorkItem).toHaveBeenCalledOnce());
    expect(button).toHaveFocus();
    act(() => { forgetStartRecords(); });
    expect(button).not.toBeInTheDocument();
    expect(document.activeElement).toHaveAttribute('data-factory-ask', 'next');
  });

  it('is there for no last repository, and on no Fix my PR', () => {
    refuse(gitFailed([FAILURES[0]]));
    expect(remove(copy(), 'server')).toBeVisible();
    expect(remove(copy({ repositories: [REPOSITORIES[0]] }), 'server')).toBeNull();
    const fix = next();
    expect(remove(copy({ kind: 'pr_fix', row: { ...fix, proposal: { ...fix.proposal!, flow_agent: 'review', work_kind: 'pr_fix' } } }), 'server')).toBeNull();
  });

  it("leaves with the failure as another start runs, on the card whose own Start failed too", async () => {
    const own = copy({ card: true, onAnswer: vi.fn(async (): Promise<LaunchResult> => ({ ok: false, refusal: gitFailed() })) });
    const other = copy({ card: true });
    const start = await own.findByRole('button', { name: /^Start/ });
    await waitFor(() => expect(start).toBeEnabled());
    fireEvent.click(start);
    for (const card of [own, other]) await waitFor(() => expect(remove(card, 'server')).toBeEnabled());
    begin();
    expect(remove(other, 'server')).toBeNull();
    expect(remove(own, 'server')).toBeNull();
  });

  it("drops what a card's own Start ended on as another start of the ask begins", async () => {
    const own = copy({ card: true, onAnswer: vi.fn(async (): Promise<LaunchResult> => ({ ok: false, refusal: { code: 'launch_failed', reason: 'config_unreadable' } })) });
    const other = copy({ card: true });
    const start = await own.findByRole('button', { name: /^Start/ });
    await waitFor(() => expect(start).toBeEnabled());
    fireEvent.click(start);
    await waitFor(() => expect(own.getByRole('alert')).toHaveTextContent('permission settings'));
    const run = begin();
    for (const card of [own, other]) expect(card.queryByRole('alert')).toBeNull();
    act(() => { run.asks(); run.ended({ ok: false, refusal: { code: 'worktree_busy' } } as LaunchResult); });
    for (const card of [own, other]) await waitFor(() => expect(card.getByRole('alert')).toHaveTextContent('Another agent is working in this branch’s folder'));
  });

  it.each([
    [new WorkItemRequestError(409, 'repositories_fixed', null, '409'), /can’t change|already/i],
    [new TypeError('Failed to fetch'), /couldn’t|try again/i],
  ])('says why the list stayed as it was', async (cause, words) => {
    vi.mocked(patchWorkItem).mockRejectedValue(cause);
    refuse(gitFailed());
    const row = copy();
    fireEvent.click(remove(row, 'server')!);
    await waitFor(() => expect(row.getAllByRole('alert').at(-1)).toHaveTextContent(words));
    expect(remove(row, 'server')).toBeEnabled();
  });
});

describe('a start whose failed repositories are all off the work item', () => {
  it('reads as no failure on the row and the card, and tries again with Retry', async () => {
    hold({ by: 'removed' });
    const onAnswer = vi.fn(async (): Promise<LaunchResult> => ({ ok: false, refusal: gitFailed() }));
    const row = copy({ onAnswer });
    expect(row.queryByText('Build didn’t start')).toBeNull();
    expect(why(row)).toHaveTextContent('This work item’s repositories changed. Click Retry to start Build on them.');
    expect(why(row)).not.toHaveAttribute('data-failed');
    const card = copy({ card: true });
    await waitFor(() => expect(card.getByRole('button', { name: /^Retry/ })).toBeEnabled());
    expect(card.getAllByRole('note').map(note => note.textContent)).toContain(ON_THE_CARD);
    const retry = await row.findByRole('button', { name: /^Retry/ });
    await waitFor(() => expect(retry).toBeEnabled());
    act(() => retry.click());
    await waitFor(() => expect(onAnswer).toHaveBeenCalledOnce());
  });

  it('keeps Start off on the card while the removal saves', async () => {
    vi.mocked(patchWorkItem).mockReturnValue(new Promise(() => {}));
    refuse(gitFailed());
    const row = copy();
    const card = copy({ card: true });
    for (const shown of [row, card]) await waitFor(() => expect(shown.getByRole('button', { name: /^Retry/ })).toBeEnabled());
    fireEvent.click(row.getByRole('button', { name: 'Remove server from this work item' }));
    for (const shown of [row, card]) {
      await waitFor(() => { for (const retry of shown.queryAllByRole('button', { name: /^Retry/, hidden: true })) expect(retry).not.toBeEnabled(); });
    }
    /* The chips save the whole list too. */
    await waitFor(() => expect(card.getByRole('button', { name: /^Add/ })).toBeDisabled());
  });
});

describe('a start that needs a repository first', () => {
  it.each<[string, () => void]>([
    ['the window’s sender', () => hold({ by: 'repositories', status: 'unselected' })],
    ['the branch route', () => refuse({ code: 'branch_refused', refusal: { error: 'no_repository_selected' } })],
  ])('asks for one in the same words, as a start that never ran, where %s found it', (_whose, end) => {
    end();
    const row = copy({ repositories: [] });
    expect(row.queryByText('Build didn’t start')).toBeNull();
    expect(why(row)).toHaveTextContent('Select a repository for this work item first.');
    expect(why(row)).not.toHaveAttribute('data-failed');
    expect(row.queryByRole('button', { name: /^Retry/ })).toBeNull();
  });
});

describe('any other end', () => {
  it('says why under the row with a Retry', async () => {
    hold({ by: 'read_failed' });
    const row = copy();
    expect(why(row)).toHaveTextContent('Cowork couldn’t read what Build needs to start. Try again.');
    await waitFor(() => expect(row.getByRole('button', { name: /^Retry/ })).toBeEnabled());
  });

  it('keeps its Retry past a warning after Git failed the start, as the words over it say', async () => {
    host.preflight.mockResolvedValue([SEEN]);
    const card = copy({ card: true });
    expect(await card.findByRole('button', { name: /^Start anyway/ })).toBeEnabled();
    refuse(gitFailed(), false, [SEEN]);
    expect(card.getByText(/then click Retry/)).toBeVisible();
    await waitFor(() => expect(card.getByRole('button', { name: /^Retry/ })).toBeEnabled());
    expect(card.queryByRole('button', { name: /^Start anyway/ })).toBeNull();
  });

  it('reads Retry past a warning on the row and the card once the branch step gave no answer', async () => {
    host.preflight.mockResolvedValue([SEEN]);
    const copies = [copy(), copy({ card: true })];
    refuse({ code: 'branch_refused', refusal: { error: 'unavailable' } }, false, [SEEN]);
    for (const shown of copies) {
      expect(shown.getAllByText(/Click Retry to try again/)[0]).toBeVisible();
      await waitFor(() => expect(shown.getAllByRole('button', { name: /^Retry/ })[0]).toBeEnabled());
      expect(shown.queryByRole('button', { name: /^Start anyway/ })).toBeNull();
    }
  });

  it('reads Start anyway on the card, and opens it from the row, for a warning the person has not gone past', async () => {
    host.preflight.mockResolvedValue([SEEN]);
    const [row, card] = [copy(), copy({ card: true })];
    refuse(gitFailed());
    await waitFor(() => expect(card.getByRole('button', { name: /^Start anyway/ })).toBeEnabled());
    fireEvent.click(row.getByRole('button', { name: 'Retry' }));
    expect(within(await screen.findByRole('dialog')).getByRole('button', { name: /^Start anyway/ })).toBeVisible();
    expect(startRecordOf(next())?.state.kind).toBe('refused');
  });

  it('is announced only by the copies that announce their asks', () => {
    hold({ by: 'read_failed' });
    expect(why(copy())).toHaveAttribute('role', 'alert');
    expect(why(copy({ announce: false }))).not.toHaveAttribute('role');
  });

  it('is no error and no alert while the sender tries again', () => {
    hold({ by: 'gate', hold: 'holder_busy' }, false, true);
    const row = copy();
    expect(row.queryByText('Build didn’t start')).toBeNull();
    expect(row.queryByRole('alert')).toBeNull();
    expect(row.getByText('Another agent is working in this branch’s folder. Build starts when it’s idle.')).toBeVisible();
  });

  it('reads Retry on a redo whose start failed, as its words do', async () => {
    refuse(gitFailed());
    const row = copy({ row: next({ handoff: { kind: 'next', flow_agent: 'build', report_written: true, sent_back: 'starts' } }) });
    await waitFor(() => expect(row.getByRole('button', { name: 'Retry' })).toBeEnabled());
    expect(row.queryByRole('button', { name: /^Start Build again/ })).toBeNull();
  });

  it('waits for a click on Start, as a plain ask, once the repositories changed', async () => {
    hold({ by: 'reopened' }, true);
    const row = copy();
    expect(row.queryByText('Build didn’t start')).toBeNull();
    expect(why(row)).toHaveTextContent('This work item’s repositories changed. Click Start to start Build on them.');
    await waitFor(() => expect(row.getByRole('button', { name: /^Start/ })).toBeEnabled());
    expect(row.queryByRole('button', { name: /^Retry/ })).toBeNull();
  });

  it('offers only Details where the person has something to review first', () => {
    hold({ by: 'skills', gate: 'warned' });
    const row = copy();
    expect(row.getByText('A skill that Build uses has a warning. Open Details to review it.')).toBeVisible();
    expect(row.queryByRole('button', { name: /^(Start|Retry)/ })).toBeNull();
    expect(row.getByRole('button', { name: /^Details/ })).toBeVisible();
  });

  it('reads Start, and not Retry, where the words ask for a click on Start', async () => {
    refuse({ code: 'start_answer_refused' } as LaunchRefusal);
    const row = copy();
    expect(row.getAllByText('Build didn’t start')[0]).toBeVisible();
    await waitFor(() => expect(row.getByRole('button', { name: /^Start/ })).toBeEnabled());
    expect(row.queryByRole('button', { name: /^Retry/ })).toBeNull();
  });

  it('opens Details from Retry where a check there did not read, which reads it again', async () => {
    host.preflight.mockRejectedValue(new Error('no answer'));
    hold({ by: 'read_failed' });
    const row = copy();
    await waitFor(() => expect(row.getByRole('button', { name: 'Retry' })).toBeEnabled());
    expect(host.preflight).toHaveBeenCalledOnce();
    fireEvent.click(row.getByRole('button', { name: 'Retry' }));
    const dialog = within(await screen.findByRole('dialog'));
    expect(dialog.getByRole('tab', { name: /^Before Build starts/ })).toHaveAttribute('aria-selected', 'true');
    host.preflight.mockResolvedValue([]);
    fireEvent.click(within(await dialog.findByText(/Waiting for Cowork/)).getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(host.preflight).toHaveBeenCalledTimes(2));
  });

  it('opens Details from Retry where the refusal there has the Retry of its own', async () => {
    refuse({ code: 'mindshub_unavailable', reason: 'MindsHub didn’t answer.' } as LaunchRefusal);
    const row = copy();
    expect(why(row)).toHaveTextContent('MindsHub didn’t answer.');
    fireEvent.click(await row.findByRole('button', { name: 'Retry' }));
    expect(await screen.findByRole('dialog')).toBeVisible();
  });

  it('has no Retry while a check refuses the next start, and says that starts are off', async () => {
    host.preflight.mockResolvedValue([{ id: 'claude_missing', level: 'refusal', params: {} }]);
    hold({ by: 'read_failed' });
    const row = copy();
    expect(await row.findByText('Start is off')).toBeVisible();
    expect(row.getByText('Build didn’t start')).toBeVisible();
    expect(row.queryByRole('button', { name: /^(Start|Retry)/ })).toBeNull();
  });

  it('has no Retry of its own where a second refusal holds Start too', async () => {
    host.preflight.mockResolvedValue([{ code: 'cli_missing', level: 'refusal' }]);
    refuse({ code: 'mindshub_unavailable', reason: 'MindsHub didn’t answer.' } as LaunchRefusal);
    const row = copy();
    expect(await row.findByText('Start is off')).toBeVisible();
    await waitFor(() => expect(row.queryByRole('button', { name: /^(Start|Retry)/ })).toBeNull());
  });

  it('drops a settings file that stopped the agent once the file reads again', async () => {
    const reading = (unreadable: unknown) => ({ harness: 'claude_code', unreadable, autoModeDisabled: false, configDirFromEnv: false });
    host.readPermission.mockResolvedValue(reading({ scope: 'user', problem: 'not_json' }));
    const row = copy({ row: next({ launch_failure_reason: 'config_unreadable' }) });
    expect(why(row)).toBeVisible();
    await waitFor(() => expect(host.readPermission).toHaveBeenCalled());
    await act(async () => {});
    host.readPermission.mockResolvedValue(reading(null));
    act(() => { window.dispatchEvent(new Event('focus')); });
    await waitFor(() => expect(row.queryByText('Build didn’t start')).toBeNull());
  });

  it('names the agent that didn’t start as the one that needs the person', () => {
    hold({ by: 'read_failed' });
    const row = copy({ row: next({ agent_name: 'Plan' }) });
    expect(row.getAllByRole('status').map(status => status.textContent)).toContain('Build needs you');
  });

  it.each<[string, HeldBy]>([['the start’s own failure', { by: 'read_failed' }], ['a change of the repositories since', { by: 'reopened' }]])(
    'names that agent from the end on, on a copy that said the last agent needs the person: %s', (_case, held) => {
      const row = copy({ row: next({ agent_name: 'Plan' }) });
      const said = () => row.getAllByRole('status').map(status => status.textContent);
      expect(said()).toContain('Plan needs you');
      hold(held);
      expect(said()).toContain('Build needs you');
      expect(said()).not.toContain('Plan needs you');
    });

  it('leaves an own sign-in that changed to the line that says why Auto waits', () => {
    const held = next();
    const row = copy({ mode: 'auto', row: { ...held, launch_failure_reason: 'own_login_changed', auto_start_hold: 'kind_own_login' } });
    expect(row.queryByText('Build didn’t start')).toBeNull();
  });

  it('keeps the words of a Send back’s redo, and says why under them unless its folder card does', () => {
    const redo = (reason: string) => next({ handoff: { kind: 'next', flow_agent: 'build', report_written: true, sent_back: 'waits' }, launch_failure_reason: reason } as Partial<FactoryAsk>);
    const row = copy({ row: redo('spawn_failed') });
    expect(row.queryByText('Build didn’t start')).toBeNull();
    expect(why(row)).toBeVisible();
    const folder = copy({ row: redo('extra_folder_unavailable') });
    expect(folder.queryByText((_text, element) => element?.className === 'factory-ask-row__why')).toBeNull();
  });

  it('names a launch that failed after its go, once the window forgot the start', () => {
    const row = copy({ row: next({ opened_seq: 13, launch_failure_reason: 'spawn_failed' }) });
    expect(row.getByText('Build didn’t start')).toBeVisible();
    expect(row.getByText(/^Build didn't start: /)).toBeVisible();
  });
});

describe('the start line', () => {
  it('is read only on every copy of the card while a start runs, and takes edits again after it', async () => {
    const cards = [copy({ card: true }), copy({ card: true })];
    const line = (card: ReturnType<typeof copy>) => card.getByRole('textbox', { name: 'Start line' });
    cards.forEach(card => expect(line(card)).not.toHaveAttribute('readonly'));
    const run = begin();
    cards.forEach(card => {
      expect(line(card)).toHaveAttribute('readonly');
      expect(card.getByRole('button', { name: /^Preparing/ })).toHaveAttribute('aria-disabled', 'true');
    });
    act(() => run.held({ by: 'not_sent' }));
    cards.forEach(card => {
      expect(line(card)).not.toHaveAttribute('readonly');
      expect(card.getByText('Couldn’t start this agent. Try again.')).toBeVisible();
    });
  });
});

describe('a card that did not start the agent itself', () => {
  it('shows the refusal the start ended on', () => {
    refuse({ code: 'worktree_busy' } as LaunchRefusal);
    expect(copy({ card: true }).getByRole('alert')).toHaveTextContent(/\S/);
    expect(copy({ card: true }).getByText('Build didn’t start')).toBeVisible();
  });

  it('drops MindsHub’s refusal once the person picks their own sign-in', async () => {
    refuse({ code: 'mindshub_unavailable', reason: 'MindsHub didn’t answer.' } as LaunchRefusal);
    const card = copy({ card: true });
    expect(card.getByText('Claude · MindsHub couldn’t start')).toBeVisible();
    fireEvent.click(card.getByRole('button', { name: /^Agents/ }));
    fireEvent.click(await screen.findByRole('menuitemradio', { name: 'Claude · your sign-in' }));
    await waitFor(() => expect(card.queryByText('Claude · MindsHub couldn’t start')).toBeNull());
  });

  it('says that the repositories changed since', () => {
    hold({ by: 'reopened' });
    expect(copy({ card: true }).getByText(ON_THE_CARD)).toBeVisible();
  });

  it.each<[string, () => void, RegExp]>([
    ['the window couldn’t read a check', () => hold({ by: 'read_failed' }), /^Retry/],
    ['the window sent nothing', () => hold({ by: 'not_sent' }), /^Retry/],
    ['the folder’s holder was busy', () => hold({ by: 'gate', hold: 'holder_busy' }), /^Retry/],
    ['the branch route gave no answer', () => refuse({ code: 'branch_refused', refusal: { error: 'unavailable' } }), /^Retry/],
    ['the repositories changed', () => hold({ by: 'reopened' }), /^Start/],
    ['the ask changed', () => refuse({ code: 'start_answer_refused', reason: 'ask_changed' }), /^Start/],
  ])('names its button as the row does where %s', async (_case, end, name) => {
    end();
    const [row, card] = [copy(), copy({ card: true })];
    await waitFor(() => expect(row.getByRole('button', { name })).toBeEnabled());
    await waitFor(() => expect(card.getByRole('button', { name })).toBeEnabled());
  });

  it('keeps the focus on the button in Details through its start, and says the start once there', async () => {
    refuse(gitFailed());
    copy({ onAnswer: vi.fn(() => new Promise<never>(() => {})) });
    const details = await openDetails();
    const retry = await details.findByRole('button', { name: /^Retry/ });
    await waitFor(() => expect(retry).toBeEnabled());
    retry.focus();
    fireEvent.click(retry);
    await waitFor(() => expect(retry).toHaveTextContent('Preparing'));
    expect(retry).toHaveAttribute('aria-disabled', 'true');
    expect(retry).toHaveFocus();
    expect(details.getAllByRole('status').filter(status => status.textContent === 'Build is starting.')).toHaveLength(1);
  });
});

describe('the Auto tag', () => {
  const auto = next({ auto: { decision: 'start' } });

  it("doesn't say Auto answers while the record keeps a pick the person chose, nor once Auto makes no other try", () => {
    const row = copy({ row: auto, mode: 'auto' });
    expect(row.getByText('Auto answers this')).toBeVisible();
    refuse(gitFailed(), true);
    expect(row.queryByText('Auto answers this')).toBeNull();
    expect(row.getAllByText('Needs you').length).toBeGreaterThan(0);
    begin(true);
    expect(row.queryByText('Needs you')).toBeNull();
    expect(row.queryByText('Auto answers this')).toBeNull();
    act(() => { forgetStartRecords(); });
    refuse({ code: 'branch_refused', refusal: { error: 'unavailable' } });
    expect(row.queryByText('Auto answers this')).toBeNull();
    act(() => { forgetStartRecords(); });
    hold({ by: 'gate', hold: 'holder_busy' }, false, true);
    expect(row.getByText('Auto answers this')).toBeVisible();
    /* Git's failures wait for the person, who can take a repository off. */
    refuse(gitFailed());
    expect(row.queryByText('Auto answers this')).toBeNull();
  });
});

it('hides the row of an ask that the running start on the stage row answers, and shows it again as the start ends', () => {
  const stage: HandoffStart = { id: 's', agent: 'build', harness: 'claude_code', ask_id: 'next', answers: ['sign-1', 'next'], since: '', asked: true, end: null };
  const draw = (value: HandoffStart | null) => <StageStartContext.Provider value={value}>
    <FactoryAskCards layout="rows" asks={[next()]} onAnswer={vi.fn()} onOpenTerminal={vi.fn()} />
  </StageStartContext.Provider>;
  const view = render(draw(stage));
  const hidden = view.container.querySelector('[data-factory-ask-id="next"], .factory-ask-row');
  expect(hidden?.closest('[hidden]')).not.toBeNull();
  expect(screen.queryByRole('region', { name: /need/ })).toBeNull();
  view.rerender(draw(null));
  expect(hidden?.isConnected).toBe(true);
  expect(hidden?.closest('[hidden]')).toBeNull();
});

it('keeps the other asks in the list, without the one the start answers', () => {
  const stage: HandoffStart = { id: 's', agent: 'build', harness: 'claude_code', ask_id: 'next', answers: ['next'], since: '', asked: true, end: null };
  render(<StageStartContext.Provider value={stage}>
    <FactoryAskCards layout="rows" asks={[next(), ask('q1', { kind: 'question', work_item_id: WORK_ITEM, summary: 'Which cookie wins?' })]} onAnswer={vi.fn()} onOpenTerminal={vi.fn()} />
  </StageStartContext.Provider>);
  const list = within(screen.getByRole('region', { name: '1 needs you' }));
  expect(list.getAllByText('Which cookie wins?')[0]).toBeVisible();
  for (const words of list.getAllByText('Plan is done.')) expect(words).not.toBeVisible();
});
