/* The stage row of the work item page while the next agent starts, and once
   that start ended without the agent. */
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useMemo } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { BranchPhase, BranchRun } from '../../../../shared/factory-branch';
import type { FlowAgent, WorkKind } from '../../../../shared/factory-contract';
import type { LaunchResult } from '../../../../shared/factory-launch';
import { FactoryAskCards, type FactoryAskCardsProps } from '../asks/FactoryAskCards';
import { forgetSignOffStarts, NO_SIGN_OFF_CHECKS, requestSignOffStart, useSignOffStarts } from '../asks/signOffStarts';
import type { FactoryAsk } from '../asks/types';
import { readBranchRun, useBranchRunServed } from '../start/branchRun';
import { handoffStarts } from '../start/handoffStart';
import { beginFirstStart, beginStart, forgetStartRecords, useStartRecords, type StartRun } from '../start/startRecord';
import type { WorkItemRepository } from '../workItems';
import { agent, ask, NOW, snapshot, workItem, workItemUuid } from './inboxFixtures';
import { buildEntries, type InboxAgent } from './inboxModel';
import { WorkItemStageRow } from './WorkItemStageRow';

vi.mock('../start/branchRun', () => ({ readBranchRun: vi.fn(), useBranchRunServed: vi.fn() }));

const ID = workItemUuid(12);
const PICK = { launch_mode: 'own_login', model: 'claude-opus-5-5', effort: 'high', ultracode: false } as const;
const repository = (name: string, made: string | null = null) => ({ resource_id: name, repo: 'mindsdb/' + name, base_branch: 'staging', branch_created_at: made } as WorkItemRepository);
const THREE = ['server', 'app', 'docs'].map(name => repository(name));
const plan = agent('plan-1', ID, { flow_agent: 'start_work', name: 'Plan', group: 'needs_you', state: 'needs_you', line_code: 'needs_you' });
const signOff = ask('sign-1', { kind: 'sign_off', source: 'sidecar', session_id: 'plan-1', work_item_id: ID, opened_seq: 9, answerable_in: ['inbox'], summary: 'Plan is done.',
  handoff: { kind: 'sign_off', flow_agent: 'start_work', report_written: true,
    then: { next_agent: 'build', goes_on: null, send_back_to: 'start_work', next_pick: { harness: 'claude_code', ...PICK } } } });
const next = ask('next', { kind: 'next_agent', session_id: 'plan-1', work_item_id: ID, opened_seq: 12, summary: 'Plan is done.',
  handoff: { kind: 'next', flow_agent: 'start_work', report_written: true },
  proposal: { flow_agent: 'build', harness: 'claude_code', ...PICK, start_line: 'Build it.', proposed_by_session_id: null, proposed_by_name: null } });

interface PageProps {
  /* Plan, once the person wrote to it again. */
  current?: InboxAgent | null;
  asks: FactoryAsk[];
  repositories?: WorkItemRepository[];
  kind?: WorkKind;
  starting?: FlowAgent | null;
  recoveries?: FactoryAskCardsProps['recoveries'];
}
/* The page's row with its own cards, on the starts this window recorded. */
function Page({ asks, repositories = THREE, kind = 'feature', starting = null, current = plan, recoveries }: PageProps) {
  const records = useStartRecords();
  const signOffs = useSignOffStarts();
  const entry = useMemo(() => {
    const state = snapshot({ work_items: [workItem(12, { flow_step: current?.flow_agent === 'build' ? 'build' : 'start_work', agent_step: !current || current.flow_agent === 'build' ? null : 'sign_off',
      work_kind: kind, session_ids: current ? ['plan-1', current.session_id] : [], repositories })], sessions: current ? [current] : [], open_asks: asks });
    return buildEntries(state, NOW, new Set(), handoffStarts(asks, state.epoch, records, signOffs))[0];
  }, [asks, repositories, kind, current, records, signOffs]);
  return <WorkItemStageRow entry={entry} agent={current ?? undefined} starting={starting} events={[]} live
    answers={<FactoryAskCards layout="rows" asks={asks} recoveries={recoveries} onAnswer={vi.fn()} onOpenTerminal={vi.fn()} />} />;
}
const region = () => within(screen.getByRole('region', { name: 'Stage' }));
const words = () => screen.getByRole('region', { name: 'Stage' }).querySelector('.factory-stage-row__words');
const lines = () => region().queryAllByRole('listitem').map(line => line.textContent);
const run = (phases: BranchPhase[], repositories = THREE): BranchRun => ({ id: 3, ask_id: 'next', running: true,
  repositories: repositories.map(({ resource_id, repo }, index) => ({ resource_id, repo, phase: phases[index] })) });
const click = () => act(() => requestSignOffStart({ ask_id: 'sign-1', project_id: 'p1', work_item_id: ID, session_id: 'plan-1', next_agent: 'build', pick: null, shown: NO_SIGN_OFF_CHECKS }));
function begin(): StartRun {
  let started: StartRun | null = null;
  act(() => { started = beginStart({ ask_id: 'next', opened_seq: 12, store_epoch: undefined, work_item_id: ID, agent: 'build', pick: PICK, own_pick: false }); });
  return started!;
}

beforeEach(() => {
  forgetStartRecords();
  forgetSignOffStarts();
  vi.mocked(readBranchRun).mockReset().mockResolvedValue(null);
  vi.mocked(useBranchRunServed).mockReset().mockReturnValue(true);
});

describe('while the next agent starts', () => {
  it('says so from the click, with no Start button and Not now off, before the sign-off’s answer', async () => {
    render(<Page asks={[signOff]} />);
    expect(region().getByRole('button', { name: /^Start build/i })).toBeVisible();
    click();
    expect(words()).toHaveTextContent('Build·Working·Checking 3 repositories');
    expect(region().queryByRole('button', { name: /^Start build/i })).toBeNull();
    expect(region().getAllByRole('button')).toHaveLength(1);
    await userEvent.click(region().getByRole('button', { name: 'More actions' }));
    const item = await screen.findByRole('menuitem', { name: /Not now/ });
    expect(item).toHaveAttribute('aria-disabled', 'true');
    expect(item).toHaveTextContent('This is off while Build starts.');
  });

  it('draws each repository’s line from the click, before a read finds the run', async () => {
    vi.mocked(readBranchRun).mockReturnValue(new Promise(() => {}));
    render(<Page asks={[signOff]} />);
    click();
    expect(lines()).toEqual(['serverWaiting', 'appWaiting', 'docsWaiting']);
    expect(region().getByRole('progressbar', { name: 'server: Waiting' })).toHaveAttribute('aria-valuenow', '0');
    act(() => { forgetSignOffStarts(); });
    begin();
    expect(lines()).toHaveLength(3);
  });

  it('says from the click which repositories a Retry has a branch in already', () => {
    vi.mocked(readBranchRun).mockReturnValue(new Promise(() => {}));
    render(<Page asks={[next]} repositories={[repository('server', '2026-12-01T10:00:00Z'), ...THREE.slice(1)]} />);
    begin();
    expect(lines()).toEqual(['serverDone', 'appWaiting', 'docsWaiting']);
  });

  it('draws no line that never moves, where the sidecar can’t say how far it got', () => {
    vi.mocked(useBranchRunServed).mockReturnValue(false);
    render(<Page asks={[next]} />);
    begin();
    expect(words()).toHaveTextContent('Build·Working·Checking 3 repositories');
    expect(region().queryByRole('list')).toBeNull();
  });

  it('announces the start once, and none of its steps', async () => {
    vi.mocked(readBranchRun).mockResolvedValue(run(['checking', 'waiting', 'waiting']));
    render(<Page asks={[next]} />);
    const status = region().getAllByRole('status').find(element => element.closest('[hidden]') === null)!;
    expect(status).toHaveTextContent('');
    const started = begin();
    act(() => started.asks());
    expect(status).toHaveTextContent('Build is starting.');
    expect(region().queryByRole('alert')).toBeNull();
    await waitFor(() => expect(lines()).toHaveLength(3));
    expect(region().queryByRole('alert')).toBeNull();
    expect(words()?.closest('[aria-live], [role="status"], [role="alert"]')).toBeNull();
    expect(region().getByRole('list').closest('[aria-live], [role="status"], [role="alert"]')).toBeNull();
  });

  it('draws one line for each repository, with its step and its bar', async () => {
    vi.mocked(readBranchRun).mockResolvedValue(run(['fetching', 'waiting', 'failed']));
    render(<Page asks={[next]} />);
    const started = begin();
    act(() => started.asks());
    await waitFor(() => expect(lines()).toEqual(['serverFetching staging', 'appWaiting', 'docsFailed']));
    expect(words()).toHaveTextContent('Fetching 3 repositories');
    expect(region().getByRole('list', { name: 'Build’s start in each repository' })).toBeVisible();
    expect(region().getByRole('progressbar', { name: 'server: Fetching staging' })).toHaveAttribute('aria-valuenow', '50');
    expect(region().getAllByRole('progressbar')).toHaveLength(2);
  });

  it('draws the project’s only repository for a work item that names none, also once its branch is recorded', async () => {
    const [server] = THREE;
    vi.mocked(readBranchRun).mockResolvedValue(run(['fetching'], [server]));
    const view = render(<Page asks={[next]} repositories={[]} />);
    const started = begin();
    act(() => started.asks());
    await waitFor(() => expect(lines()).toEqual(['serverFetching the base branch']));
    expect(words()).toHaveTextContent('Build·Working·Fetching 1 repository');
    view.rerender(<Page asks={[next]} repositories={[repository('server', '2026-12-01T10:00:00Z')]} />);
    expect(lines()).toHaveLength(1);
  });

  it('counts only the repositories without a branch, and names no step where each has one', () => {
    const { rerender } = render(<Page asks={[next]} repositories={[repository('server', '2026-12-01T10:00:00Z'), ...THREE.slice(1)]} />);
    begin();
    expect(words()).toHaveTextContent('Build·Working·Checking 2 repositories');
    act(() => forgetStartRecords());
    rerender(<Page asks={[next]} repositories={THREE.map(({ resource_id }) => repository(resource_id, '2026-12-01T10:00:00Z'))} />);
    vi.mocked(readBranchRun).mockClear();
    begin();
    expect(words()?.textContent).toBe('Build·Working');
    expect(readBranchRun).not.toHaveBeenCalled();
  });

  it('reads no run and shows no repository for an agent that makes no branch', () => {
    render(<Page asks={[{ ...next, proposal: { ...next.proposal!, flow_agent: 'review' } }]} />);
    act(() => { beginStart({ ask_id: 'next', opened_seq: 12, store_epoch: undefined, work_item_id: ID, agent: 'review', pick: PICK, own_pick: false }); });
    expect(words()?.textContent).toBe('Review·Working');
    expect(region().queryByRole('list')).toBeNull();
    expect(readBranchRun).not.toHaveBeenCalled();
  });

  it('keeps the lines as the work item records the new branches, while the agent still launches', async () => {
    vi.mocked(readBranchRun).mockResolvedValue(run(['done', 'done', 'done']));
    const view = render(<Page asks={[next]} />);
    const started = begin();
    act(() => started.asks());
    await waitFor(() => expect(lines()).toHaveLength(3));
    view.rerender(<Page asks={[next]} repositories={THREE.map(({ resource_id }) => repository(resource_id, '2026-12-01T16:02:00Z'))} />);
    expect(lines()).toEqual(['serverDone', 'appDone', 'docsDone']);
  });

  it('keeps its last line from the launch’s answer until the agent joins', () => {
    const view = render(<Page asks={[next]} />);
    const started = begin();
    view.rerender(<Page asks={[next]} starting="build" />);
    act(() => started.ended({ ok: true } as never));
    view.rerender(<Page asks={[]} starting="build" />);
    expect(words()).toHaveTextContent('Build·Working·Checking 3 repositories');
    view.rerender(<Page asks={[]} />);
    expect(words()).not.toHaveTextContent('Checking');
  });

  it('keeps the ask it answered hidden once the agent joined, until the page drops it, and shows one that is open again', async () => {
    const building = agent('build-1', ID, { flow_agent: 'build', name: 'Build', group: 'working', state: 'working', line_code: 'working' });
    const answered: FactoryAsk = { ...next, state: 'answered', decision: 'start' };
    const saved = { record: { work_item_id: ID, ask_id: 'next', opened_seq: 12, original_opening: false, state: 'approved', work_kind: 'feature', flow_agent: 'build',
      start_line: 'Build it.', pick: PICK, session_id: null }, held: null, refresh: vi.fn() } as NonNullable<FactoryAskCardsProps['recoveries']>[number];
    const view = render(<Page asks={[answered]} recoveries={[saved]} />);
    const row = () => view.container.querySelector('.factory-ask-row');
    expect(row()).toBeVisible();
    const started = begin();
    expect(row()).not.toBeVisible();
    act(() => started.ended({ ok: true } as LaunchResult));
    view.rerender(<Page asks={[answered]} recoveries={[saved]} current={building} />);
    expect(words()).toHaveTextContent('Build·Working');
    expect(row()).not.toBeVisible();
    view.rerender(<Page asks={[next]} current={building} />);
    expect(row()).toBeVisible();
  });

  it('shows the start that waits again once an agent that runs again got none, and hides it as a new one joins', () => {
    const builder = (id: string, state: 'stopped' | 'working') => agent(id, ID, { flow_agent: 'build', name: 'Build', group: state, state, line_code: state });
    const answered: FactoryAsk = { ...next, state: 'answered', decision: 'start' };
    const saved = { record: { work_item_id: ID, ask_id: 'next', opened_seq: 12, original_opening: false, state: 'approved', work_kind: 'feature', flow_agent: 'build',
      start_line: 'Build it.', pick: PICK, session_id: null }, held: null, refresh: vi.fn() } as NonNullable<FactoryAskCardsProps['recoveries']>[number];
    const view = render(<Page asks={[answered]} recoveries={[saved]} current={builder('build-1', 'stopped')} />);
    const row = () => view.container.querySelector('.factory-ask-row');
    const refused = begin();
    expect(row()).not.toBeVisible();
    act(() => { refused.ended({ ok: false, refusal: { code: 'worktree_busy' } } as LaunchResult); });
    expect(row()).toBeVisible();
    act(() => forgetStartRecords());
    const started = begin();
    act(() => started.ended({ ok: true } as LaunchResult));
    view.rerender(<Page asks={[answered]} recoveries={[saved]} current={builder('build-2', 'working')} />);
    expect(row()).not.toBeVisible();
  });

  it('keeps the focus on the row as the button that had it leaves', () => {
    render(<Page asks={[signOff]} />);
    region().getByRole('button', { name: /^Start build/i }).focus();
    click();
    expect(screen.getByRole('region', { name: 'Stage' })).toHaveFocus();
  });

  it('takes no focus as a start begins after the button that had it left', () => {
    const view = render(<Page asks={[signOff]} />);
    region().getByRole('button', { name: /^Start build/i }).focus();
    view.rerender(<Page asks={[]} />);
    view.rerender(<Page asks={[next]} />);
    begin();
    expect(words()).toHaveTextContent('Build·Working');
    expect(document.body).toHaveFocus();
  });

  it('leaves the focus alone where it was elsewhere', () => {
    render(<><input aria-label="Note" /><Page asks={[signOff]} /></>);
    screen.getByRole('textbox', { name: 'Note' }).focus();
    click();
    expect(screen.getByRole('textbox', { name: 'Note' })).toHaveFocus();
  });

  it('takes no focus from a field the person went to after the row’s own button left', () => {
    const draw = (asks: FactoryAsk[]) => <><input aria-label="Note" /><Page asks={asks} /></>;
    const view = render(draw([signOff]));
    region().getByRole('button', { name: /^Start build/i }).focus();
    view.rerender(draw([]));
    screen.getByRole('textbox', { name: 'Note' }).focus();
    view.rerender(draw([next]));
    begin();
    expect(words()).toHaveTextContent('Build·Working');
    expect(screen.getByRole('textbox', { name: 'Note' })).toHaveFocus();
  });
});

/* A Start clicked while the current agent works can queue behind it, so its
   checks name no new stage. */
describe('while the click’s checks run beside an agent in its turn', () => {
  const working = agent('plan-1', ID, { flow_agent: 'start_work', name: 'Plan', group: 'working', state: 'working', line_code: 'working' });

  it('keeps the working agent’s stage until the start asks the sidecar', () => {
    render(<Page asks={[next]} current={working} />);
    const before = words()?.textContent;
    expect(before).toMatch(/^Plan·/);
    const started = begin();
    expect(words()).toHaveTextContent(before!);
    act(() => started.ended());
    expect(words()).toHaveTextContent(before!);
  });

  it('shows the new stage once the start asked, as when it takes no folder', () => {
    render(<Page asks={[next]} current={working} />);
    const started = begin();
    act(() => started.asks());
    expect(words()).toHaveTextContent(/^Build·Working/);
  });
});

describe('while a work item’s first agent makes its branch', () => {
  const first = ask('first', { kind: 'next_agent', work_item_id: ID, opened_seq: 3, summary: 'Fix the PR.', handoff: null,
    proposal: { flow_agent: 'review', work_kind: 'pr_fix', harness: 'claude_code', ...PICK, start_line: 'Fix it.', proposed_by_session_id: null, proposed_by_name: null } });

  it('shows its progress from the click, and leaves the row to its card once it ended', async () => {
    vi.mocked(readBranchRun).mockResolvedValue({ ...run(['fetching'], [THREE[0]]), ask_id: 'first' });
    render(<Page asks={[first]} current={null} kind="pr_fix" repositories={[THREE[0]]} />);
    let started!: StartRun;
    act(() => { started = beginFirstStart({ ask_id: 'first', opened_seq: 3, store_epoch: undefined, work_item_id: ID, agent: 'review', pick: PICK, own_pick: false })!; });
    expect(words()).toHaveTextContent('Review·Working·Checking 1 repository');
    expect(lines()).toEqual(['serverWaiting']);
    act(() => started.asks());
    await waitFor(() => expect(lines()).toEqual(['serverFetching staging']));
    act(() => started.ended({ ok: false, refusal: { code: 'branch_refused', refusal: { error: 'unavailable' } } }));
    expect(region().queryByRole('list', { name: 'Review’s start in each repository' })).toBeNull();
    expect(words()).not.toHaveTextContent('Working');
  });
});

describe('once the start ended without its agent', () => {
  it('reads Waiting, with no alert, while the window’s sender tries again', () => {
    render(<Page asks={[next]} />);
    const started = begin();
    act(() => { started.held({ by: 'gate', hold: 'holder_busy' }, true); });
    expect(words()).toHaveTextContent('Build·Waiting·Another agent is working in this branch’s folder. Build starts when it’s idle.');
    expect(region().queryByRole('alert')).toBeNull();
  });

  it('says why, in an alert, and draws no menu and no repository lines', () => {
    render(<Page asks={[next]} />);
    const started = begin();
    act(() => { started.asks(); started.ended({ ok: false, refusal: { code: 'branch_refused', refusal: { error: 'git_failed', failures: [
      { resource_id: 'server', repo: 'mindsdb/server', git: 'fatal: a' }, { resource_id: 'docs', repo: 'mindsdb/docs', git: 'fatal: b' }] } } }); });
    expect(words()).toHaveTextContent('Build·Needs you·Cowork couldn’t make the branch in 2 repositories.');
    expect(within(words() as HTMLElement).getByRole('alert')).toHaveTextContent('Cowork couldn’t make the branch in 2 repositories.');
    expect(region().queryByRole('list', { name: 'Build’s start in each repository' })).toBeNull();
    expect(region().queryByRole('button', { name: 'More actions' })).toBeNull();
    /* The row under the line keeps Git's words and leaves the reason to the line. */
    expect(region().getAllByText('Cowork couldn’t make the branch in 2 repositories.')).toHaveLength(1);
    expect(region().getAllByRole('group', { name: / failed$/ })).toHaveLength(2);
  });

  const DEAD = { ok: false, refusal: { code: 'branch_refused', refusal: { error: 'git_failed', failures: [{ resource_id: 'server', repo: 'mindsdb/server', git: 'fatal: a' }] } } } as const;

  it('leaves the row to the current agent while that one works or asks, and says why on the ask', () => {
    const working = agent('plan-1', ID, { flow_agent: 'start_work', name: 'Plan', group: 'working', state: 'working' });
    const view = render(<Page asks={[next]} current={working} />);
    const started = begin();
    act(() => { started.asks(); started.ended(DEAD); });
    expect(words()).toHaveTextContent('Plan');
    expect(words()).toHaveTextContent('Working');
    expect(region().getByRole('button', { name: /^Pause/ })).toBeVisible();
    expect(region().getAllByText('Cowork couldn’t make the branch in server.')[0]).toBeVisible();

    const question = ask('q1', { kind: 'question', session_id: 'plan-1', work_item_id: ID, summary: 'Which cookie wins?' });
    view.rerender(<Page asks={[next, question]} />);
    expect(region().getByRole('button', { name: 'Answer' })).toBeVisible();
    view.rerender(<Page asks={[next]} />);
    expect(words()).toHaveTextContent('Build·Needs you');
  });

  it('shows no start that failed, and none of another agent, while an agent launches', () => {
    const view = render(<Page asks={[next]} />);
    const started = begin();
    view.rerender(<Page asks={[next]} starting="review" />);
    act(() => started.ended({ ok: true } as never));
    view.rerender(<Page asks={[]} starting="review" />);
    expect(words()).not.toHaveTextContent('Build');
    view.rerender(<Page asks={[next]} />);
    const again = begin();
    act(() => { again.asks(); again.ended(DEAD); });
    expect(words()).toHaveTextContent('Build·Needs you');
    view.rerender(<Page asks={[]} starting="build" />);
    expect(words()).not.toHaveTextContent('Build·Needs you');
  });

  it('says that the repositories changed as a plain line, since the start didn’t fail', () => {
    render(<Page asks={[next]} />);
    const started = begin();
    act(() => started.held({ by: 'reopened' }));
    const line = region().getByText('This work item’s repositories changed. Click Start to start Build on them.', { selector: '.factory-stage-start__line' });
    expect(line).not.toHaveAttribute('data-failed');
  });
});
