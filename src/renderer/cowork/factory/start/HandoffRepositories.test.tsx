/* The Repositories row on a hand-off's Start card: what it shows and saves,
   and what of the card survives the reopen that each save makes. */
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { BranchCheckAnswer } from '../../../../shared/factory-branch';
import type { LaunchResult } from '../../../../shared/factory-launch';
import { FactoryAskCards, type FactoryAskCardsProps } from '../asks/FactoryAskCards';
import { forgetSignOffStarts } from '../asks/signOffStarts';
import type { AskProposal, FactoryAsk, SelectedRepository } from '../asks/types';
import { sendAutoAnswer, senderAnswer, type AnswerPath } from '../asks/useAutoAnswers';
import { AskAnswerRefused } from '../asks/useFactoryAsks';
import { ask, snapshot, workItem } from '../inbox/inboxFixtures';
import { InboxSnapshotProvider } from '../inbox/inboxSnapshot';
import type { InboxWorkItem } from '../inbox/inboxModel';
import { REOPEN_WAIT_MS } from '../inbox/startCardReopen';
import { forgetProjectRepositoriesForTests } from '../inbox/useProjectRepositories';
import { forgetRepositoryRemovals } from '../inbox/workItemRepositories';
import { patchWorkItem, type WorkItemRepository } from '../workItems';
import { showsStartRepositories } from './HandoffRepositories';
import { beginStart, forgetStartRecords, startRecordOf } from './startRecord';

const host = vi.hoisted(() => ({
  previewWorktree: vi.fn(), preflight: vi.fn(), projectChecks: vi.fn(), supportsHostedClaude: vi.fn(), supportsEngine: vi.fn(),
  readPermission: vi.fn(), readMemory: vi.fn(), checkBranch: vi.fn(), heldSetup: vi.fn(), launch: vi.fn(),
  mindshubNotices: undefined as (() => Promise<readonly never[]>) | undefined,
}));
vi.mock('../../../platform/host', async importActual => ({
  ...await importActual<typeof import('../../../platform/host')>(), factoryLaunch: host,
}));
vi.mock('../../../../shared/diagnostics', () => ({ diagnostic: vi.fn() }));
const fetchProject = vi.hoisted(() => vi.fn());
vi.mock('../../code/api', async importActual => ({
  ...await importActual<typeof import('../../code/api')>(),
  codingApi: { project: fetchProject, models: async () => ({ items: [] }) },
  projectResources: (project: { resources: unknown[] }) => project.resources,
}));
vi.mock('../projectSettings/FactoryProjectSettings', () => ({ useOpenFactoryProjectSettings: () => vi.fn() }));
vi.mock('../workItems', async actual => ({ ...await actual<typeof import('../workItems')>(), patchWorkItem: vi.fn() }));
vi.mock('./branchRun', async actual => ({ ...await actual<typeof import('./branchRun')>(), useBranchRunServed: () => true }));

const ITEM = workItem(12);
const NAMES: Record<string, string> = { r1: 'auth', r2: 'cowork', r3: 'docs' };
const resource = (id: string) => ({ kind: 'repository', id, name: NAMES[id], repository: `mindsdb/${NAMES[id]}`, local_path: `/work/${NAMES[id]}`,
  default_branch: 'main', commands: [], checkout_strategy: 'worktree' });
const project = (...ids: string[]) => ({ resources: ids.map(resource) });
const held = (id: string, branched = false): WorkItemRepository => ({ resource_id: id, repo: `mindsdb/${NAMES[id]}`, base_branch: 'main',
  branch_created_at: branched ? '2026-12-01T16:00:00Z' : null, tier_key: null });
const item = (repositories: WorkItemRepository[] | null, fields: Partial<InboxWorkItem> = {}) =>
  ({ ...ITEM, title: 'Export the report', flow_step: 'start_work', repositories, ...fields }) as InboxWorkItem;
const selected = (ids: readonly string[]): SelectedRepository[] => ids.map(id => ({ resource_id: id, base_branch: 'main' })) as SelectedRepository[];

/* The hand-off that Plan's sign-off opened, on the repositories `ids`. */
function next(ids: readonly string[], fields: Partial<FactoryAsk> = {}, proposal: Partial<Pick<AskProposal, 'flow_agent' | 'work_kind' | 'proposed_by_session_id' | 'proposed_by_name' | 'repositories'>> = {}): FactoryAsk {
  return ask('next', {
    kind: 'next_agent', work_item_id: ITEM.id, session_id: 'plan-1', opened_seq: 12, summary: 'Plan is done.',
    handoff: { kind: 'next', flow_agent: 'start_work', report_written: true },
    proposal: { flow_agent: 'build', work_kind: 'feature', harness: 'claude_code', launch_mode: 'own_login', model: 'claude-sonnet-5-5', effort: 'high',
      ultracode: false, start_line: 'Build the export.', proposed_by_session_id: null, proposed_by_name: null, repositories: selected(ids), ...proposal },
    ...fields,
  });
}
/* The two halves of the reopen a save makes, which the window can draw one at a time. */
const closing = (ids: readonly string[], fields: Partial<FactoryAsk> = {}) => next(ids, { state: 'withdrawn', withdrawal_reason: 'repositories_changed', ...fields });
const reopened = (ids: readonly string[], seq = 13, fields: Partial<FactoryAsk> = {}) =>
  next(ids, { opened_seq: seq, launch_failure_reason: 'repositories_changed', ...fields });

const onAnswer = vi.fn<FactoryAskCardsProps['onAnswer']>();
type Lists = Partial<FactoryAskCardsProps>[];
/* The window: one list of cards for each entry of `lists`, on one snapshot. */
const page = (asks: FactoryAsk[], repositories: WorkItemRepository[] | null, lists: Lists = [{}], fields: Partial<InboxWorkItem> = {}) =>
  <InboxSnapshotProvider value={snapshot({ work_items: [item(repositories, fields)] })}>
    {lists.map((list, index) => <section key={index} aria-label={`list ${index}`}>
      <FactoryAskCards asks={asks} onAnswer={onAnswer} onOpenTerminal={vi.fn()} {...list} />
    </section>)}
  </InboxSnapshotProvider>;
const list = (index = 0) => within(screen.getByRole('region', { name: `list ${index}`, hidden: true }));
/* A row's closed Details hold the card out of sight. */
const row = (index = 0) => list(index).findByRole('group', { name: 'Repositories', hidden: true });
const chips = (group: HTMLElement) => within(group).queryAllByRole('listitem').map(chip => chip.textContent);
const start = (index = 0) => list(index).getByRole('button', { name: /^(Start|Preparing)/ });
const add = (group: HTMLElement) => within(group).getByRole('button', { name: 'Add' });
const QUESTION = 'Which repositories does Build need?';
const REASON = 'Select a repository for this work item first. Start stays off until you do.';
const free = (name = 'alex/wi-12-export'): BranchCheckAnswer => ({ ok: true, check: { name, own: false, refusal: null, startable: true,
  repositories: [{ resource_id: 'r1', repo: 'auth', state: 'free', git: null }] } });
const NONE_SELECTED: BranchCheckAnswer = { ok: true, check: { name: 'alex/wi-12-export', own: false, refusal: 'no_repository_selected', startable: false, repositories: [] } };
const patches = () => vi.mocked(patchWorkItem).mock.calls.map(([, patch]) => patch.repositories?.map(repository => repository.resource_id));

beforeEach(() => {
  vi.resetAllMocks();
  forgetSignOffStarts();
  forgetStartRecords();
  forgetProjectRepositoriesForTests();
  forgetRepositoryRemovals();
  fetchProject.mockResolvedValue(project('r1', 'r2', 'r3'));
  vi.mocked(patchWorkItem).mockResolvedValue({} as never);
  host.previewWorktree.mockResolvedValue({ kind: 'ok', value: { held_by: null, holder_session_id: null, holder_busy: false, holder_background: false,
    holder_state_since: null, uncommitted: [], ports: {} } });
  host.preflight.mockResolvedValue([]);
  host.projectChecks.mockResolvedValue([]);
  host.supportsHostedClaude.mockReturnValue(true);
  host.supportsEngine.mockReturnValue(true);
  host.readPermission.mockResolvedValue(null);
  host.readMemory.mockResolvedValue({ level: 'normal', swap: '' });
  host.checkBranch.mockResolvedValue(free());
  host.heldSetup.mockResolvedValue(null);
  host.mindshubNotices = async () => [];
});

describe('the Repositories row on a later agent’s Start card', () => {
  it('shows the work item’s repositories over the branch line, and takes one off with one save', async () => {
    render(page([next(['r1', 'r2'])], [held('r1'), held('r2')]));
    const group = await row();
    await waitFor(() => expect(group).toHaveTextContent('2 of 3'));
    expect(chips(group)).toEqual(['auth', 'cowork']);
    const branch = await list().findByRole('textbox', { name: 'Branch' });
    expect(group.compareDocumentPosition(branch) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    await waitFor(() => expect(start()).toBeEnabled());
    await userEvent.click(within(group).getByRole('button', { name: 'Remove cowork' }));
    await waitFor(() => expect(patches()).toEqual([['r1']]));
    expect(start()).toBeDisabled();
    expect(group).toHaveTextContent('Saving…');
    expect(onAnswer).not.toHaveBeenCalled();
  });

  it.each([
    ['an agent that makes no branch', next(['r1'], {}, { flow_agent: 'answer' }), [held('r1')]],
    ['a work item whose every repository has its branch', next(['r1', 'r2']), [held('r1', true), held('r2', true)]],
  ])('shows no row for %s, and leaves Start on', async (_case, handoff, repositories) => {
    render(page([handoff], repositories));
    await waitFor(() => expect(start()).toBeEnabled());
    expect(list().queryByRole('group', { name: 'Repositories' })).toBeNull();
  });

  it('keeps the chip of a branched repository, and takes off only the ones with none', async () => {
    render(page([next(['r1', 'r2'])], [held('r1', true), held('r2')]));
    const group = await row();
    await waitFor(() => expect(within(group).getAllByRole('button').map(button => button.getAttribute('aria-label'))).toEqual(['Remove cowork']));
    expect(chips(group)).toEqual(['auth', 'cowork']);
  });

  it('shows Fix my PR’s repositories with no button', async () => {
    render(page([next(['r1', 'r2'], {}, { flow_agent: 'review', work_kind: 'pr_fix' })], [held('r1'), held('r2')], [{}], { work_kind: 'pr_fix' }));
    const group = await row();
    await waitFor(() => expect(chips(group)).toEqual(['auth', 'cowork']));
    expect(within(group).queryAllByRole('button')).toEqual([]);
  });

  it('is off on every copy while a start of the hand-off runs', async () => {
    render(page([next(['r1', 'r2'])], [held('r1'), held('r2')], [{}, {}]));
    const groups = [await row(0), await row(1)];
    await waitFor(() => { for (const group of groups) expect(add(group)).toBeEnabled(); });
    act(() => {
      beginStart({ ask_id: 'next', opened_seq: 12, store_epoch: undefined, work_item_id: ITEM.id, agent: 'build', own_pick: false,
        pick: { launch_mode: 'own_login', model: null, effort: null, ultracode: false } });
    });
    for (const group of groups) for (const button of within(group).getAllByRole('button')) expect(button).toBeDisabled();
  });

  /* The window's read of the store leaves the repositories out until a view follows them. */
  it('keeps Start off until the work item’s repositories read', async () => {
    const view = render(page([next(['r1'])], null));
    await waitFor(() => expect(host.checkBranch).toHaveBeenCalled());
    expect(start()).toBeDisabled();
    expect(list().queryByRole('group', { name: 'Repositories' })).toBeNull();
    view.rerender(page([next(['r1'])], [held('r1')]));
    await waitFor(() => expect(start()).toBeEnabled());
  });

  it('is what a view follows the repositories for: a start that makes a branch and a sign-off that starts an agent, while each is open', () => {
    const signOff = (agent: 'build' | 'answer') => ask('sign', { kind: 'sign_off', handoff: { kind: 'sign_off', flow_agent: 'start_work', report_written: true,
      then: { next_agent: agent, goes_on: null, send_back_to: 'start_work', next_pick: null } } });
    expect(showsStartRepositories([next(['r1'])])).toBe(true);
    expect(showsStartRepositories([signOff('build')])).toBe(true);
    expect(showsStartRepositories([signOff('answer')])).toBe(true);
    expect(showsStartRepositories([{ ...signOff('build'), state: 'answered' }, next(['r1'], {}, { flow_agent: 'answer' }), closing(['r1'])])).toBe(false);
  });
});

describe('a work item with no repository', () => {
  /* A folder that another agent works in says nothing yet, since the pick decides the folder. */
  const HELD_FOLDER = /is working in this branch’s folder/;
  it('asks which ones the agent needs, says why Start is off, and draws no branch', async () => {
    host.checkBranch.mockResolvedValue(NONE_SELECTED);
    host.previewWorktree.mockResolvedValue({ kind: 'ok', value: { held_by: 'Review', holder_session_id: 'review-1', holder_busy: true, holder_background: false,
      holder_state_since: null, uncommitted: [], ports: {} } });
    render(page([next([])], [], [{}, {}]));
    for (const index of [0, 1]) {
      const group = await row(index);
      await within(group).findByText(QUESTION);
      expect(within(group).getByRole('note')).toHaveTextContent(REASON);
      expect(add(group)).toHaveAccessibleDescription(`${QUESTION} ${REASON}`);
      expect(group).toHaveTextContent('0 of 3');
      expect(list(index).getByText('Plan is signed off, and Cowork made no branch.')).toBeInTheDocument();
      expect(list(index).queryByRole('textbox', { name: 'Branch' })).toBeNull();
      expect(list(index).queryByRole('alert')).toBeNull();
      expect(list(index).queryByText(HELD_FOLDER)).toBeNull();
      expect(start(index)).toBeDisabled();
    }
  });

  it('asks nothing on Fix my PR, whose repository is its PR’s', async () => {
    host.checkBranch.mockResolvedValue(NONE_SELECTED);
    render(page([next([], {}, { flow_agent: 'review', work_kind: 'pr_fix' })], [], [{}], { work_kind: 'pr_fix' }));
    await waitFor(() => expect(host.checkBranch).toHaveBeenCalled());
    await waitFor(() => expect(start()).toBeDisabled());
    expect(list().queryByRole('group', { name: 'Repositories' })).toBeNull();
  });

  it('says nothing of a sign-off on a Send back’s redo', async () => {
    render(page([next([], { handoff: { kind: 'next', flow_agent: 'review', report_written: true, sent_back: 'waits' } })], []));
    await within(await row()).findByText(QUESTION);
    expect(list().queryByText(/signed off, and Cowork made no branch/)).toBeNull();
  });

  it('saves the whole pick once as the list closes, and keeps the typed branch name through the reopen', async () => {
    host.checkBranch.mockImplementation(async () => (patches().length === 0 ? NONE_SELECTED : free()));
    const view = render(page([next([])], []));
    const group = await row();
    await waitFor(() => expect(add(group)).toBeEnabled());
    await userEvent.click(add(group));
    const open = within(await screen.findByRole('dialog', { name: 'The project’s other repositories' }));
    await userEvent.click(open.getByRole('checkbox', { name: 'auth' }));
    await userEvent.click(open.getByRole('checkbox', { name: 'docs' }));
    expect(chips(group)).toEqual(['auth', 'docs']);
    expect(patchWorkItem).not.toHaveBeenCalled();
    expect(start()).toBeDisabled();
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(patches()).toEqual([['r1', 'r3']]));
    /* The old check's words stay out while the save runs. */
    expect(list().queryByText('Select a repository for this work item first.')).toBeNull();
    const [r1, r3] = [held('r1'), held('r3')];
    view.rerender(page([closing([])], []));
    expect(await row()).toBe(group);
    view.rerender(page([closing([]), reopened(['r1', 'r3'])], [r1, r3]));
    expect(await row()).toBe(group);
    await waitFor(() => expect(start()).toBeEnabled());
    expect(chips(group)).toEqual(['auth', 'docs']);
    const branch = () => list().getByRole('textbox', { name: 'Branch' });
    await waitFor(() => expect(branch()).toHaveValue('alex/wi-12-export'));
    await userEvent.clear(branch());
    await userEvent.type(branch(), 'fix/export');
    await userEvent.click(within(group).getByRole('button', { name: 'Remove docs' }));
    view.rerender(page([closing([]), closing(['r1', 'r3'], { opened_seq: 13 }), reopened(['r1'], 14)], [r1]));
    expect(branch()).toHaveValue('fix/export');
    await waitFor(() => expect(start()).toBeEnabled());
    expect(patches()).toEqual([['r1', 'r3'], ['r1']]);
  });

  it('starts with no question in a project with one repository a branch can go in', async () => {
    fetchProject.mockResolvedValue(project('r1'));
    render(page([next([])], []));
    await waitFor(() => expect(start()).toBeEnabled());
    expect(screen.queryByText(QUESTION)).toBeNull();
  });

  it('starts an agent that makes no branch', async () => {
    render(page([next([], {}, { flow_agent: 'answer' })], []));
    await waitFor(() => expect(start()).toBeEnabled());
    expect(screen.queryByText(/Which repositories/)).toBeNull();
  });

  /* The project gained a repository after the card read it. */
  it('asks where the branch check or the branch route says the work item names none', async () => {
    fetchProject.mockResolvedValue(project('r1'));
    const view = render(page([next([])], []));
    await waitFor(() => expect(start()).toBeEnabled());
    onAnswer.mockResolvedValue({ ok: false, refusal: { code: 'branch_refused', refusal: { error: 'no_repository_selected' } } } as LaunchResult);
    host.checkBranch.mockResolvedValue(NONE_SELECTED);
    act(() => { start().click(); });
    await within(await row()).findByText(QUESTION);
    expect(start()).toBeDisabled();
    view.unmount();

    forgetStartRecords();
    host.checkBranch.mockResolvedValue(NONE_SELECTED);
    render(page([next([])], []));
    await within(await row()).findByText(QUESTION);
    expect(start()).toBeDisabled();
  });
});

describe('a sign-off whose next agent needs a repository first', () => {
  const signOff = ask('sign', { kind: 'sign_off', work_item_id: ITEM.id, session_id: 'plan-1', opened_seq: 11, summary: 'The plan.',
    handoff: { kind: 'sign_off', flow_agent: 'start_work', report_written: true,
      then: { next_agent: 'build', goes_on: null, send_back_to: 'start_work', next_pick: null } } });
  const details = () => screen.queryByRole('dialog', { name: /Start Build/ });
  const answer = vi.fn<AnswerPath>();
  /* The click in list 1, and then the sender's try as the hand-off's ask arrives. */
  async function signOffFirst(handoff: FactoryAsk, layout?: 'rows') {
    onAnswer.mockResolvedValue(undefined);
    const lists: Lists = [{ layout }, { layout }];
    const view = render(page([signOff], [], lists));
    await userEvent.click(list(1).getByRole('button', { name: 'Start build' }));
    view.rerender(page([handoff], [], lists));
    await row(1);
    await act(async () => { await sendAutoAnswer(handoff, senderAnswer(handoff)!, { answer, wait: async () => {} }); });
    return { ...view, lists };
  }

  it('starts nothing, and opens the agent’s card on the question once, in the list the click was in', async () => {
    const handoff = next([]);
    const { rerender, lists } = await signOffFirst(handoff, 'rows');
    expect(answer).not.toHaveBeenCalled();
    expect(startRecordOf(handoff)?.state).toEqual({ kind: 'held', held: { by: 'repositories', status: 'unselected' } });
    const popup = within(await screen.findByRole('dialog', { name: /Start Build/ }));
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
    expect(popup.getByRole('tab', { name: 'Before Build starts' })).toHaveAttribute('aria-selected', 'true');
    expect(popup.getByText(QUESTION)).toBeVisible();
    await waitFor(() => expect(popup.getByRole('button', { name: 'Add' })).toHaveFocus());
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(details()).toBeNull());
    await waitFor(() => expect(screen.getByRole('region', { name: 'list 1' }).querySelector('[data-factory-ask="next"]')).toHaveFocus());
    /* The card leaves the list, as behind a filter, and comes back. */
    rerender(page([], [], lists));
    rerender(page([{ ...handoff }], [], lists));
    await row(1);
    expect(details()).toBeNull();
    for (const index of [0, 1]) expect(list(index).getByText('Start is off')).toBeInTheDocument();
  });

  it('puts the focus on the question of a card that draws in full', async () => {
    await signOffFirst(next([]));
    expect(add(await row(1))).toHaveFocus();
  });

  it('opens the card too where the branch route is the one to say so', async () => {
    fetchProject.mockResolvedValue(project('r1'));
    host.checkBranch.mockResolvedValue(NONE_SELECTED);
    answer.mockResolvedValue({ ok: false, refusal: { code: 'branch_refused', refusal: { error: 'no_repository_selected' } } } as LaunchResult);
    onAnswer.mockResolvedValue(undefined);
    const view = render(page([signOff], [], [{ layout: 'rows' }]));
    await userEvent.click(list(0).getByRole('button', { name: 'Start build' }));
    const handoff = next([]);
    view.rerender(page([handoff], [], [{ layout: 'rows' }]));
    await act(async () => { await sendAutoAnswer(handoff, senderAnswer(handoff)!, { answer, wait: async () => {} }); });
    expect(answer).toHaveBeenCalledOnce();
    expect(within(await screen.findByRole('dialog', { name: /Start Build/ })).getByText(QUESTION)).toBeVisible();
  });

  it('opens nothing for a start that no click asked for', async () => {
    const handoff = next([], { auto: { decision: 'start' } });
    render(page([handoff], [], [{ layout: 'rows' }]));
    await act(async () => { await expect(sendAutoAnswer(handoff, senderAnswer(handoff)!, { answer, wait: async () => {} })).resolves.toBe('waits'); });
    expect(details()).toBeNull();
  });
});

describe('the reopen each save makes', () => {
  it('keeps the open Details, its tab, the picks and a typed branch name, on each copy', async () => {
    const lists: Lists = [{ layout: 'rows' }, {}];
    const view = render(page([next(['r1', 'r2'])], [held('r1'), held('r2')], lists));
    await waitFor(() => expect(start(0)).toBeEnabled());
    await userEvent.click(list(0).getByRole('button', { name: /^Details/ }));
    const popup = await screen.findByRole('dialog', { name: /Start Build/ });
    await userEvent.click(within(popup).getByRole('tab', { name: 'Before Build starts' }));
    await userEvent.click(within(popup).getByRole('button', { name: 'Effort' }));
    await userEvent.click(await screen.findByRole('menuitemradio', { name: /^Max/ }));
    const branch = within(popup).getByRole('textbox', { name: 'Branch' });
    await userEvent.clear(branch);
    await userEvent.type(branch, 'fix/export');
    await userEvent.click(within(popup).getByRole('button', { name: 'Remove cowork' }));
    await waitFor(() => expect(patches()).toEqual([['r1']]));
    const other = await list(1).findByRole('group', { name: 'Repositories', hidden: true });

    view.rerender(page([closing(['r1', 'r2'])], [held('r1'), held('r2')], lists));
    expect(screen.getByRole('dialog', { name: /Start Build/ })).toBe(popup);
    expect(within(popup).getByRole('button', { name: /^Start/ })).toBeDisabled();
    view.rerender(page([closing(['r1', 'r2']), reopened(['r1'])], [held('r1')], lists));
    expect(screen.getByRole('dialog', { name: /Start Build/ })).toBe(popup);
    expect(within(popup).getByRole('tab', { name: 'Before Build starts' })).toHaveAttribute('aria-selected', 'true');
    expect(within(popup).getByRole('button', { name: 'Effort' })).toHaveTextContent('Max');
    expect(within(popup).getByRole('textbox', { name: 'Branch' })).toHaveValue('fix/export');
    await waitFor(() => expect(within(popup).getByRole('button', { name: /^Start/ })).toBeEnabled());
    /* The copy that made no change draws the work item's new list, in one card. */
    expect(await list(1).findByRole('group', { name: 'Repositories', hidden: true })).toBe(other);
    expect(within(other).queryByText('cowork')).toBeNull();
    onAnswer.mockResolvedValue({ ok: true, agent: { sessionId: 's1', workItemId: ITEM.id } } as unknown as LaunchResult);
    await userEvent.click(within(popup).getByRole('button', { name: /^Start/ }));
    await waitFor(() => expect(onAnswer).toHaveBeenCalledOnce());
    expect(onAnswer.mock.calls[0][1]).toMatchObject({ decision: 'start', opened_seq: 13, pick: { effort: 'max' } });
  });

  /* The coordinator put the repository back before this window read the list without it. */
  it('follows the work item again where its reopen never comes', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      render(page([next(['r1', 'r2'])], [held('r1'), held('r2')]));
      const group = await row();
      await waitFor(() => expect(start()).toBeEnabled());
      fireEvent.click(within(group).getByRole('button', { name: 'Remove cowork' }));
      await waitFor(() => expect(patches()).toEqual([['r1']]));
      expect(start()).toBeDisabled();
      await act(async () => { await vi.advanceTimersByTimeAsync(REOPEN_WAIT_MS); });
      expect(chips(group)).toEqual(['auth', 'cowork']);
      expect(start()).toBeEnabled();
    } finally {
      vi.useRealTimers();
    }
  });

  it.each<[string, unknown, boolean]>([
    ['the sidecar refused it, since the ask had reopened', new AskAnswerRefused(409, null, null, 'ask_reopened'), false],
    ['it failed on the network', new TypeError('Failed to fetch'), true],
  ])('offers Start again after a Not now that crossed the change, where %s', async (_case, cause, failed) => {
    const lists: Lists = [{ layout: 'rows' }];
    let refuse!: () => void;
    onAnswer.mockReturnValueOnce(new Promise((_resolve, reject) => { refuse = () => reject(cause); }));
    const view = render(page([next(['r1', 'r2'])], [held('r1'), held('r2')], lists));
    await waitFor(() => expect(start()).toBeEnabled());
    await userEvent.click(list().getByRole('button', { name: /^Details/ }));
    const popup = within(await screen.findByRole('dialog', { name: /Start Build/ }));
    await userEvent.click(popup.getByRole('button', { name: 'Not now' }));
    expect(onAnswer).toHaveBeenLastCalledWith('next', expect.objectContaining({ decision: 'not_now', opened_seq: 12 }));
    await act(async () => refuse());
    expect(screen.queryAllByText('Cowork could not send your answer.').length > 0).toBe(failed);
    view.rerender(page([closing(['r1', 'r2']), reopened(['r1'])], [held('r1')], lists));
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(list().queryByText('Cowork could not send your answer.')).toBeNull();
    await waitFor(() => expect(list().getByRole('button', { name: /^Start/ })).toBeEnabled());
  });

  it('draws a new card for any other reopen', async () => {
    const view = render(page([next(['r1'])], [held('r1')]));
    const group = await row();
    view.rerender(page([next(['r1'], { opened_seq: 13, launch_failure_reason: 'spawn_failed' })], [held('r1')]));
    expect(await row()).not.toBe(group);
  });

  /* The last Start found that a repository has no checkout, and the person took that one off. */
  it('drops what the last Start found about the repositories it was for', async () => {
    const { RepositoryNotCloned } = await import('./startRequest');
    const view = render(page([next(['r1', 'r2'])], [held('r1'), held('r2')]));
    await waitFor(() => expect(start()).toBeEnabled());
    onAnswer.mockRejectedValue(new RepositoryNotCloned(['cowork']));
    await userEvent.click(start());
    expect(await list().findByRole('button', { name: /project settings/i })).toBeInTheDocument();
    view.rerender(page([closing(['r1', 'r2']), reopened(['r1'])], [held('r1')]));
    await waitFor(() => expect(list().queryByRole('button', { name: /project settings/i })).toBeNull());
  });
});

describe('a coordinator’s proposal that starts the hand-off', () => {
  const proposed = next(['r1'], { ask_id: 'proposed', opened_seq: 30, session_id: 'coord-1', handoff: undefined }, {
    proposed_by_session_id: 'coord-1', proposed_by_name: 'coord-alpha', repositories: undefined });

  it('reads and saves that hand-off’s work item, and keeps its card through the reopen', async () => {
    /* The coordinator's chat lists its own asks alone. */
    const lists = (...handoffs: FactoryAsk[]): Lists => [{ handoffs }];
    const view = render(page([proposed], [held('r1'), held('r2')], lists(next(['r1', 'r2']))));
    const group = await row();
    await waitFor(() => expect(start()).toBeEnabled());
    await userEvent.click(within(group).getByRole('button', { name: 'Remove cowork' }));
    await waitFor(() => expect(patches()).toEqual([['r1']]));
    view.rerender(page([proposed], [held('r1'), held('r2')], lists(closing(['r1', 'r2']))));
    expect(await row()).toBe(group);
    expect(start()).toBeDisabled();
    view.rerender(page([proposed], [held('r1')], lists(closing(['r1', 'r2']), reopened(['r1']))));
    expect(await row()).toBe(group);
    await waitFor(() => expect(start()).toBeEnabled());
    onAnswer.mockResolvedValue({ ok: true, agent: { sessionId: 's1', workItemId: ITEM.id } } as unknown as LaunchResult);
    await userEvent.click(start());
    await waitFor(() => expect(onAnswer).toHaveBeenCalledOnce());
    expect(onAnswer.mock.calls[0].slice(0, 2)).toEqual(['next', expect.objectContaining({ opened_seq: 13,
      coordinator_proposal: { ask_id: 'proposed', opened_seq: 30 } })]);
  });
});
