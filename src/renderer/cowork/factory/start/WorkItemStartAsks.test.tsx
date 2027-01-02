import type { HostedAgentInfo, LaunchResult } from '../../../../shared/factory-launch';
import { CHORD_PLATFORMS, runOn } from '../../../../../tests/helpers/chordPlatforms';
import userEvent from '@testing-library/user-event';
import { readFirstStart, readLaunchOpening, type ResolvedStartPrefill } from './firstStart';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { readFileSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { beforeEach, expect, it, vi } from 'vitest';
import {
  FACTORY_START_PREFILL_PATH, START_HARNESSES, WORK_ITEM_MODES, isOneOf, type FactoryLaunchOpening, type FactoryStartPick, type StartHarness, type WorkItemMode,
} from '../../../../shared/factory-contract';
import matrixFile from './answeredCardMatrix.json';
import baseColumn from './answeredCardMatrix.base-34dfd7a4.json';
import codexTabBaseColumn from './answeredCardMatrix.base-0fe98455.json';
import askFirstFile from './askFirstMatrix.json';
import askFirstModesFile from './askFirstMatrix.modes.json';
import { agent, ask, keptAsk, minutesAgo, snapshot } from '../inbox/inboxFixtures';
import { parseInboxSnapshot, terminalPrompts } from '../inbox/inboxModel';
import type { LaunchCheck } from '../../../../shared/factory-launch-checks';
import type { ClaudePermissionReading, CodexPermissionReading } from '../../../../shared/factory-permission';
import type { WorktreeCall, WorktreePreview } from '../../../../shared/factory-worktree';
import { StageStartContext } from '../asks/stageStart';
import type { FactoryAsk } from '../asks/types';
import { PanelLookProvider } from '../workspace/panelVisible';
import { forgetSettingsCauses } from './PermissionLine';
import type { HandoffStart } from './handoffStart';
import type { AnswerAsk } from './ProposalStart';
import { followStarts, forgetStartRecords } from './startRecord';
import { WorkItemStartAsks } from './WorkItemStartAsks';
import { askRow, checksTab, closeDetails, openDetails } from '../asks/askRowsTesting';

const host = vi.hoisted(() => ({
  previewWorktree: vi.fn(async (): Promise<WorktreeCall<WorktreePreview>> => ({ kind: 'ok', value: {
    held_by: null, holder_session_id: null, holder_busy: false, holder_background: false, holder_state_since: null, uncommitted: [], ports: {},
  } })),
  supportsHostedClaude: () => true, supportsEngine: () => true, readMemory: async () => null,
  preflight: vi.fn<(harness?: string) => Promise<readonly LaunchCheck[]>>(async () => []),
  readPermission: vi.fn<(target: { harness: string; workingFolder: string | null; baseRef: string | null }) => Promise<unknown>>(async () => null),
  checkBranch: vi.fn(async () => ({ ok: false, error: 'unavailable' } as const)),
  heldSetup: vi.fn(), launch: vi.fn(), onOpened: vi.fn<(listener: (agent: HostedAgentInfo) => void) => () => void>(() => () => {}),
  agents: async () => [],
}));
vi.mock('../../../platform/host', async actual => ({ ...await actual<typeof import('../../../platform/host')>(), factoryLaunch: host }));
vi.mock('../../code/api', () => ({
  codingApi: { project: async () => ({ resources: [] }), models: async () => ({ items: [] }) },
  projectResources: () => [],
}));
vi.mock('../projectSettings/FactoryProjectSettings', () => ({ useOpenFactoryProjectSettings: () => vi.fn() }));
vi.mock('../agent/agentPage', async actual => ({ ...await actual<typeof import('../agent/agentPage')>(), openFactoryAgentPage: vi.fn() }));
vi.mock('./firstStart', async actual => ({ ...await actual<typeof import('./firstStart')>(), readFirstStart: vi.fn(), readLaunchOpening: vi.fn() }));
/* What a Claude Code Start click with no warnings carries: the project its
   checks ran with. A Codex engine start runs none, so it carries {}. */
/* The project and agent the checks ran with; each test's own agent. */
const shown = { checkContext: { projectId: 'p1', flowAgent: expect.any(String) } };
beforeEach(() => {
  forgetSettingsCauses();
  forgetStartRecords();
  vi.mocked(readLaunchOpening).mockReset().mockResolvedValue(null);
  vi.mocked(readFirstStart).mockReset().mockResolvedValue(null);
  host.heldSetup.mockReset().mockResolvedValue(null);
  host.launch.mockReset();
  host.onOpened.mockClear();
  host.readPermission.mockReset().mockResolvedValue(null);
  host.previewWorktree.mockReset();
  host.preflight.mockReset().mockResolvedValue([]);
});

it("shows the current work item’s open proposals from the active store, a later agent's included, and leaves an answered one to History", async () => {
  const proposal = { flow_agent: 'pr_review', harness: 'claude_code', launch_mode: 'own_login',
    model: 'opus', effort: 'high', ultracode: false, start_line: 'Review the pull request.', proposed_by_session_id: null, proposed_by_name: null } as const;
  function row(id: string, fields: Partial<FactoryAsk> = {}) {
    return ask(id, { kind: 'next_agent', work_item_id: '00000001-0000-4000-8000-000000000001', opened_seq: 42, summary: id, proposal, ...fields });
  }
  const asks = [
    row('Review current item'),
    row('Answer being launched', { state: 'answered', decision: 'start' }),
    row('Start other item', { work_item_id: '00000002-0000-4000-8000-000000000002', proposal: { ...proposal, flow_agent: 'start_work' } }),
    row('Unrelated step', { proposal: { ...proposal, flow_agent: 'build' } }),
    row('Later agent', { proposal: { ...proposal, flow_agent: 'build', proposed_by_session_id: 'coord-1', proposed_by_name: 'coord-alpha' } }),
    row('Different harness', { proposal: { ...proposal, harness: 'codex_tab' } }),
    row('Legacy next agent', { proposal: null }),
  ];
  const page = render(<WorkItemStartAsks workItemMode="manual" asks={asks} answer={vi.fn()} storeKey="store-a" workItemId="00000001-0000-4000-8000-000000000001" />);
  expect(askRow(/Review current item$/)).toBeVisible();
  expect(screen.queryByRole('heading', { name: 'Answer being launched' })).toBeNull();
  expect(screen.queryByRole('group', { name: /Answer being launched/ })).toBeNull();
  expect(screen.getAllByRole('button', { name: /^Start$/ })).toHaveLength(2);
  expect(within(askRow(/Later agent$/)).getByRole('button', { name: /^Start$/ })).toBeDisabled();
  for (const name of ['Start other item', 'Unrelated step', 'Different harness', 'Legacy next agent']) {
    expect(screen.queryByRole('group', { name: new RegExp(name) })).toBeNull();
  }
  const later = await openDetails(/Later agent$/);
  expect(later.getByText('Start turns on once the work item’s current agent hands off to Build.')).toHaveAttribute('role', 'note');
  page.rerender(<WorkItemStartAsks workItemMode="manual" asks={asks} answer={vi.fn()} storeKey="store-a" workItemId="00000002-0000-4000-8000-000000000002" />);
  expect(askRow(/Start other item$/)).toBeVisible();
  expect(screen.queryByRole('group', { name: /Review current item/ })).toBeNull();
  page.rerender(<WorkItemStartAsks workItemMode="manual" asks={[]} answer={vi.fn()} storeKey="store-b" workItemId="00000002-0000-4000-8000-000000000002" />);
  expect(screen.queryByRole('button', { name: /^Start$/ })).toBeNull();
});

/* The work item's page holds both the coordinator's proposal and the
   hand-off to the agent it proposes, so the proposal's Start answers that
   hand-off, and the page refreshes as for any Start. */
it("starts a coordinator's later agent through the open hand-off on the same page", async () => {
  const proposal = { flow_agent: 'answer', harness: 'claude_code', launch_mode: 'own_login', model: null, effort: null,
    ultracode: false, start_line: 'Answer the question.', proposed_by_session_id: null, proposed_by_name: null } as const;
  const asks = [
    ask('Coordinator proposal', { kind: 'next_agent', work_item_id: '00000001-0000-4000-8000-000000000001', project_id: 'p1', opened_seq: 5, summary: 'Coordinator proposal',
      proposal: { ...proposal, start_line: 'Answer it from the notes.', proposed_by_session_id: 'coord-1', proposed_by_name: 'coord-alpha' } }),
    ask('Hand-off', { kind: 'next_agent', work_item_id: '00000001-0000-4000-8000-000000000001', project_id: 'p1', opened_seq: 9, summary: 'Hand-off', proposal,
      handoff: { kind: 'next', flow_agent: 'start_work', report_written: true } }),
  ];
  const answer = vi.fn(async (): Promise<void> => undefined);
  render(<WorkItemStartAsks workItemMode="manual" asks={asks} answer={answer} storeKey="store-a" projectId="p1" workItemId="00000001-0000-4000-8000-000000000001" />);
  const proposed = await openDetails(/Coordinator proposal$/);
  await waitFor(() => expect(proposed.getByRole('button', { name: /^Start$/ })).toBeEnabled());
  await userEvent.click(proposed.getByRole('button', { name: /^Start$/ }));
  await waitFor(() => expect(answer).toHaveBeenCalledExactlyOnceWith('Hand-off', expect.objectContaining({
    opened_seq: 9, start_line: 'Answer it from the notes.', coordinator_proposal: { ask_id: 'Coordinator proposal', opened_seq: 5 },
  }), shown, undefined));
});

/* A routed go that setup holds is the hand-off's: once both asks are
   answered, only the hand-off's recovery shows the setup log and Retry, and
   its Retry launches the hand-off. */
it("keeps a coordinator card's held go on the hand-off's recovery alone", async () => {
  const failure = { code: 'setup_failed', timedOut: false, output: 'setup log' } as const;
  const proposal = { flow_agent: 'answer', harness: 'claude_code', launch_mode: 'own_login', model: null, effort: null,
    ultracode: false, start_line: 'Answer the question.', proposed_by_session_id: null, proposed_by_name: null } as const;
  const rows = (fields: Partial<FactoryAsk> = {}) => [
    ask('Coordinator proposal', { kind: 'next_agent', work_item_id: '00000001-0000-4000-8000-000000000001', project_id: 'p1', opened_seq: 5, summary: 'Coordinator proposal',
      proposal: { ...proposal, start_line: 'Answer it from the notes.', proposed_by_session_id: 'coord-1', proposed_by_name: 'coord-alpha' },
      ...fields }),
    ask('Hand-off', { kind: 'next_agent', work_item_id: '00000001-0000-4000-8000-000000000001', project_id: 'p1', opened_seq: 9, summary: 'Hand-off', proposal,
      handoff: { kind: 'next', flow_agent: 'start_work', report_written: true }, ...fields }),
  ];
  const approved = { ask_id: 'Hand-off', work_item_id: '00000001-0000-4000-8000-000000000001', opened_seq: 9, original_opening: false, work_kind: 'general',
    flow_agent: 'answer', state: 'approved', pick: { model: null, effort: null, ultracode: false }, session_id: null,
    start_line: 'Answer it from the notes.' } as const;
  const answer = vi.fn(async (): Promise<LaunchResult> => {
    vi.mocked(readLaunchOpening).mockResolvedValue(approved);
    host.heldSetup.mockResolvedValue(failure);
    return { ok: false, refusal: failure };
  });
  const props = { answer, storeKey: 'store-a', projectId: 'p1', workItemId: '00000001-0000-4000-8000-000000000001' };
  const page = render(<WorkItemStartAsks workItemMode="manual" asks={rows()} {...props} />);
  const proposed = await openDetails(/Coordinator proposal$/);
  await waitFor(() => expect(proposed.getByRole('button', { name: /^Start$/ })).toBeEnabled());
  await userEvent.click(proposed.getByRole('button', { name: /^Start$/ }));
  await waitFor(() => expect(answer).toHaveBeenCalledOnce());
  page.rerender(<WorkItemStartAsks workItemMode="manual" asks={rows({ state: 'answered', decision: 'start' })} {...props} />);
  /* The hand-off's held go is a row, an error once its setup failed; the
     coordinator's answered card leaves the page for History, with no
     recovery of its own. */
  await waitFor(() => expect(screen.getAllByText('setup log')).toHaveLength(1));
  expect(screen.queryByRole('heading', { name: 'Coordinator proposal' })).toBeNull();
  expect(screen.queryByRole('group', { name: /Coordinator proposal/ })).toBeNull();
  expect(screen.getAllByRole('button', { name: 'Retry' })).toHaveLength(1);
  const handoffCard = await openDetails(/^Error/);
  expect(handoffCard.getByText('setup log')).toBeVisible();
  host.launch.mockImplementation(async () => {
    vi.mocked(readLaunchOpening).mockResolvedValue({ ...approved, state: 'used', session_id: 's1' });
    host.heldSetup.mockResolvedValue(null);
    return { ok: true, agent: { workItemId: '00000001-0000-4000-8000-000000000001', sessionId: 's1' } };
  });
  await userEvent.click(handoffCard.getByRole('button', { name: 'Retry' }));
  expect(host.launch).toHaveBeenCalledExactlyOnceWith('Hand-off', 'retry', expect.objectContaining({ expectedOpenedSeq: 9 }));
  await waitFor(() => expect(screen.queryByText('setup log')).toBeNull());
  expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
});

it('restores setup recovery after folding and after reopening an item whose ask has left the open snapshot', async () => {
  const failure = {code: 'setup_failed', timedOut:false, output:'setup log'} as const;
  const proposal = {flow_agent:'start_work', harness:'claude_code', launch_mode:'own_login', model:'opus', effort:'high', ultracode:false, start_line:'Start the work.', proposed_by_session_id:null, proposed_by_name:null} as const;
  const row = ask('start-1', {kind:'next_agent', work_item_id:'00000001-0000-4000-8000-000000000001', project_id:'p1', opened_seq:8, summary:'Launch', proposal, state:'answered'});
  vi.mocked(readFirstStart).mockResolvedValue({
    ask_id:'start-1', work_item_id:'00000001-0000-4000-8000-000000000001', opened_seq:8, original_opening:false, state:'used', flow_agent:'start_work', work_kind:'small_fix',
    pick:{model:'opus',effort:'high',ultracode:false},session_id:'s1',
  });
  host.heldSetup.mockResolvedValue(failure);
  host.launch.mockResolvedValue({ok:true, agent:{workItemId:'00000001-0000-4000-8000-000000000001',sessionId:'s1'}});
  const onStarted = vi.fn();
  const props = { storeKey:'owner', projectId:'p1', workItemId:'00000001-0000-4000-8000-000000000001', onStarted };
  const page = render(<WorkItemStartAsks workItemMode="manual" asks={[row]} answer={vi.fn()} {...props} />);
  await screen.findByText('setup log');
  await openDetails(/^Error/);
  expect(screen.getByText('setup log')).toBeVisible();
  await closeDetails();
  await openDetails(/^Error/);
  expect(await screen.findByRole('button',{name:'Start anyway'})).toBeVisible();
  page.unmount();
  render(<WorkItemStartAsks workItemMode="manual" asks={[]} answer={vi.fn()} {...props} />);
  await screen.findByText('setup log');
  await openDetails(/^Error/);
  await userEvent.click(await screen.findByRole('button',{name:'Retry'}));
  expect(host.launch).toHaveBeenCalledExactlyOnceWith('start-1','retry',expect.objectContaining({expectedOpenedSeq:8}));
  await waitFor(() => expect(onStarted).toHaveBeenCalledOnce());
});

/* The state sends a work item's repositories only while the page follows
   them, so a saved Start stays off until they come, and never starts with none. */
it("keeps a saved Start off until the store has read the work item's repositories", async () => {
  vi.mocked(readFirstStart).mockResolvedValue({
    ask_id: 'start-1', work_item_id: '00000001-0000-4000-8000-000000000001', opened_seq: 8, original_opening: false, state: 'approved', flow_agent: 'start_work', work_kind: 'small_fix',
    pick: { model: 'opus', effort: 'high', ultracode: false }, session_id: null,
  });
  host.heldSetup.mockResolvedValue(null);
  const props = { storeKey: 'owner', projectId: 'p1', workItemId: '00000001-0000-4000-8000-000000000001' };
  const read: { resource_id: string }[] = [];
  const page = render(<WorkItemStartAsks asks={[]} answer={vi.fn()} {...props} repositories={read} />);
  const card = await openDetails(/Start/);
  const start = () => card.getAllByRole('button', { name: /^Start/ }).at(-1)!;
  await waitFor(() => expect(start()).toBeEnabled());
  page.rerender(<WorkItemStartAsks asks={[]} answer={vi.fn()} {...props} repositories={null} />);
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)); });
  expect(start()).toBeDisabled();
  page.rerender(<WorkItemStartAsks asks={[]} answer={vi.fn()} {...props} repositories={read} />);
  await waitFor(() => expect(start()).toBeEnabled());
});

/* Its go closes the ask before the launch answers, so the page reads a saved
   Start for an agent that the stage row says is starting. */
it('draws no saved Start for the start that the stage row shows, until that one ended', async () => {
  vi.mocked(readLaunchOpening).mockResolvedValue({
    ask_id: 'next', work_item_id: '00000001-0000-4000-8000-000000000001', opened_seq: 8, original_opening: false, state: 'approved', flow_agent: 'build', work_kind: 'feature',
    pick: { model: 'opus', effort: 'high', ultracode: false }, start_line: 'Build it.', session_id: null,
  });
  const start: HandoffStart = { id: 'start:next', agent: 'build', harness: 'claude_code', ask_id: 'next', answers: ['next'], since: minutesAgo(1), asked: true, end: null };
  const page = (stage: HandoffStart | null) => <StageStartContext.Provider value={stage}>
    <WorkItemStartAsks asks={[]} answer={vi.fn()} storeKey="owner" projectId="p1" workItemId="00000001-0000-4000-8000-000000000001" repositories={[]} />
  </StageStartContext.Provider>;
  const view = render(page(start));
  await waitFor(() => expect(readLaunchOpening).toHaveBeenCalled());
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)); });
  expect(screen.queryByRole('button', { name: /^Start/ })).toBeNull();
  view.rerender(page({ ...start, answers: ['another'] }));
  expect(await screen.findByRole('button', { name: /^Start/ })).toBeVisible();
  view.rerender(page(null));
  expect(screen.getByRole('button', { name: /^Start/ })).toBeVisible();
});

it("puts a saved Start whose setup failed first, above the page's open asks", async () => {
  const failure = { code: 'setup_failed', timedOut: false, output: 'setup log' } as const;
  vi.mocked(readFirstStart).mockResolvedValue({
    ask_id: 'start-1', work_item_id: '00000001-0000-4000-8000-000000000001', opened_seq: 8, original_opening: false, state: 'used', flow_agent: 'start_work', work_kind: 'small_fix',
    pick: { model: 'opus', effort: 'high', ultracode: false }, session_id: 's1',
  });
  host.heldSetup.mockResolvedValue(failure);
  const question = (id: string, minutes: number) => ask(id, {
    kind: 'question', session_id: 'build-1', work_item_id: '00000001-0000-4000-8000-000000000001', answerable_in: ['inbox'], summary: id, opened_at: minutesAgo(minutes),
    questions: [{ text: id, options: [], multi_select: false, is_other: true }], page_id: 'pg_plan', line: 9, item_key: id, page_title: 'Release plan',
  });
  render(<WorkItemStartAsks workItemMode="manual" asks={[question('Older question?', 5), question('Newer question?', 1)]} answer={vi.fn()} storeKey="owner" projectId="p1"
    workItemId="00000001-0000-4000-8000-000000000001" />);
  await screen.findByText('setup log');
  const rows = await waitFor(() => {
    const shown = screen.getAllByRole('group').filter(group => group.classList.contains('factory-ask-row'));
    expect(shown).toHaveLength(3);
    return shown;
  });
  expect(rows[0]).toHaveAttribute('data-tone', 'error');
  expect(rows.map(row => row.querySelector('.factory-ask-row__text')!.textContent))
    .toEqual(['Couldn’t start this agent. Try again.', 'Newer question?', 'Older question?']);
});

it('answers an open proposal with the effort currently available in its picker', async () => {
  const proposal = { flow_agent: 'start_work', harness: 'claude_code', launch_mode: 'own_login',
    model: 'claude-haiku-4-5', effort: 'high', ultracode: false, start_line: 'Start the work.', proposed_by_session_id: null,
    proposed_by_name: null } as const;
  const row = ask('ask1', { kind: 'next_agent', work_item_id: '00000001-0000-4000-8000-000000000001', opened_seq: 1, proposal });
  const answer = vi.fn().mockResolvedValue({ ok: true, agent: { workItemId: '00000001-0000-4000-8000-000000000001', sessionId: 's1' } });
  render(<WorkItemStartAsks workItemMode="manual" asks={[row]} answer={answer} storeKey="owner" workItemId="00000001-0000-4000-8000-000000000001" projectId="p1" />);
  await openDetails();
  const start = await screen.findByRole('button', { name: 'Start' });
  await waitFor(() => expect(start).toBeEnabled());
  expect(screen.queryByRole('button', { name: 'Effort' })).toBeNull();
  await userEvent.click(start);
  await waitFor(() => expect(answer).toHaveBeenCalledWith('ask1', expect.objectContaining({
    pick: { model: 'claude-haiku-4-5', effort: null, ultracode: false },
  }), shown, undefined));
});

it.each([['codex_engine', 'Codex · MindsHub'], ['anton', 'Anton']] as const)('starts the proposed agent with %s picked in its harness menu', async (harness, label) => {
  const proposal = { flow_agent: 'pr_review', harness: 'claude_code', launch_mode: 'own_login',
    model: null, effort: null, ultracode: false, start_line: 'Review the pull request.', proposed_by_session_id: null,
    proposed_by_name: null } as const;
  const row = ask('ask1', { kind: 'next_agent', work_item_id: '00000001-0000-4000-8000-000000000001', opened_seq: 1, proposal });
  const agent = { harness, workItemId: '00000001-0000-4000-8000-000000000001', sessionId: 'service-session', flowAgent: 'pr_review' };
  const answer = vi.fn().mockResolvedValue({ ok: true, agent });
  const onStarted = vi.fn();
  render(<WorkItemStartAsks workItemMode="manual" asks={[row]} answer={answer} storeKey="owner" workItemId="00000001-0000-4000-8000-000000000001" projectId="p1" onStarted={onStarted} />);
  await openDetails();
  await userEvent.click(screen.getByRole('button', { name: 'Agents Claude · your sign-in' }));
  const menu = await screen.findByRole('menu', { name: 'Who runs PR review' });
  const claude = within(menu).getByRole('menuitemradio', { name: 'Claude · your sign-in' });
  const codex = within(menu).getByRole('menuitemradio', { name: 'Codex · MindsHub' });
  const ownCodex = within(menu).getByRole('menuitemradio', { name: 'Codex · your sign-in' });
  const anton = within(menu).getByRole('menuitemradio', { name: 'Anton' });
  expect(within(menu).getAllByRole('menuitemradio')).toEqual([claude, within(menu).getByRole('menuitemradio', { name: 'Claude · MindsHub' }), codex, ownCodex, anton]);
  expect(anton).toHaveTextContent('your MindsHub credits, or your provider key');
  expect(claude).toHaveTextContent('your Claude plan');
  await userEvent.click(harness === 'anton' ? anton : codex);
  expect(screen.getByRole('button', { name: 'Agents ' + label })).toBeVisible();
  expect(answer).not.toHaveBeenCalled();
  expect(host.launch).not.toHaveBeenCalled();
  await userEvent.click(screen.getByRole('button', { name: 'Start' }));
  await waitFor(() => expect(onStarted).toHaveBeenCalledExactlyOnceWith('00000001-0000-4000-8000-000000000001', agent));
  expect(answer).toHaveBeenCalledExactlyOnceWith('ask1', {
    decision: 'start', opened_seq: 1, pick: { harness, model: null, effort: null, ultracode: false }, memory_level: null,
  }, {}, undefined);
});

it('offers the concrete Claude catalog and per-model efforts on a MindsHub retry proposal', async () => {
  const proposal = {flow_agent:'start_work',harness:'claude_code',launch_mode:'mindshub',model:null,effort:null,ultracode:false,start_line:'Start the work.',proposed_by_session_id:null, proposed_by_name:null} as const;
  const row = ask('ask1',{kind:'next_agent',work_item_id:'00000001-0000-4000-8000-000000000001',opened_seq:1,proposal});
  render(<WorkItemStartAsks workItemMode="manual" asks={[row]} answer={vi.fn()} storeKey="owner" workItemId="00000001-0000-4000-8000-000000000001" projectId="p1"
    models={[{id:'claude-sonnet-4-5',name:'Sonnet for review'}]}
    modelMeta={{modelEfforts:{'claude-sonnet-4-5':{efforts:['low','high'],default:'high'}}}} />);
  await openDetails();
  await userEvent.click(screen.getByRole('combobox',{name:'Model'}));
  await userEvent.click(await screen.findByRole('option',{name:/Sonnet for review/i}));
  await userEvent.click(screen.getByRole('button',{name:'Effort'}));
  expect(await screen.findByRole('menuitemradio',{name:'High'})).toBeVisible();
  expect(screen.queryByRole('menuitemradio',{name:'Max'})).toBeNull();
});

it('restores setup actions when the work item is reopened before preflight consumes the approval', async () => {
  const failure = { code: 'setup_failed', timedOut: false, output: 'Checkout setup failed' } as const;
  const agent = { workItemId: '00000001-0000-4000-8000-000000000001', sessionId: 'session-1' };
  const approved = {
    ask_id: 'start-1', work_item_id: '00000001-0000-4000-8000-000000000001', opened_seq: 10, original_opening: false,
    state: 'approved', flow_agent: 'start_work', work_kind: 'small_fix',
    pick: { model: 'opus', effort: 'high', ultracode: false }, session_id: null,
    opening: { prefill_source: 'kind_of_work_table', prefill: { harness: 'claude_code', launch_mode: 'own_login',
      model: 'claude-sonnet-5-5', effort: 'medium', ultracode: false, mode: 'manual' } },
  } as const;
  vi.mocked(readFirstStart).mockResolvedValue(approved);
  let finishSetup!: () => void;
  const setup = new Promise<void>(resolve => { finishSetup = resolve; });
  host.launch.mockImplementationOnce(async () => { await setup; return { ok: false, refusal: failure }; })
    .mockResolvedValueOnce({ ok: true, agent });
  // Main's read waits for the launch already running for this ask.
  host.heldSetup.mockImplementation(async () => {
    if (host.launch.mock.calls.length !== 1) return null;
    await setup;
    return failure;
  });
  const onStarted = vi.fn();
  const props = { storeKey: 'owner', projectId: 'p1', workItemId: '00000001-0000-4000-8000-000000000001', onStarted };
  const firstVisit = render(<WorkItemStartAsks workItemMode="manual" asks={[]} answer={vi.fn()} {...props} />);
  await openDetails();
  const start = await screen.findByRole('button', { name: 'Start' });
  expect(screen.getByText('Defaults for this kind of work')).toBeVisible();
  expect(screen.getByRole('combobox', { name: 'Model' })).toHaveTextContent(/opus/i);
  await waitFor(() => expect(start).toBeEnabled());
  await userEvent.click(start);
  await waitFor(() => expect(host.launch).toHaveBeenCalledOnce());
  firstVisit.unmount();

  vi.mocked(readFirstStart).mockClear();
  render(<WorkItemStartAsks workItemMode="manual" asks={[]} answer={vi.fn()} {...props} />);
  await waitFor(() => expect(readFirstStart).toHaveBeenCalledWith('00000001-0000-4000-8000-000000000001', expect.any(AbortSignal)));
  vi.mocked(readFirstStart).mockResolvedValue({ ...approved, state: 'used', session_id: agent.sessionId });
  await act(async () => finishSetup());

  await openDetails(/^Error/);
  expect(await screen.findByText(failure.output)).toBeVisible();
  expect(await screen.findByRole('button', { name: 'Start anyway' })).toBeEnabled();
  expect(screen.getByRole('button', { name: 'Start' })).toBeDisabled();
  expect(host.launch).toHaveBeenCalledOnce();
  expect(onStarted).not.toHaveBeenCalled();
  await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
  expect(host.launch).toHaveBeenLastCalledWith(approved.ask_id, 'retry', expect.objectContaining({ expectedOpenedSeq: approved.opened_seq }));
  expect(onStarted).toHaveBeenCalledExactlyOnceWith('00000001-0000-4000-8000-000000000001', agent);
});

it('delivers a late process confirmation after the proposal disappears during launch', async () => {
  const proposal = {flow_agent:'start_work', harness:'claude_code', launch_mode:'own_login', model:null, effort:null, ultracode:false, start_line:'Start the work.', proposed_by_session_id:null, proposed_by_name:null} as const;
  const row = ask('ask1',{kind:'next_agent',work_item_id:'00000001-0000-4000-8000-000000000001',opened_seq:1,proposal});
  let complete!: (result: LaunchResult) => void;
  const answer = vi.fn(() => new Promise<LaunchResult>(resolve => { complete = resolve; }));
  const onStarted = vi.fn();
  const props = {storeKey:'owner',workItemId:'00000001-0000-4000-8000-000000000001',projectId:'p1',onStarted};
  const page = render(<WorkItemStartAsks workItemMode="manual" asks={[row]} answer={answer} {...props} />);
  const start = screen.getByRole('button',{name:/^Start$/});
  await waitFor(() => expect(start).toBeEnabled());
  await userEvent.click(start);
  page.rerender(<WorkItemStartAsks workItemMode="manual" asks={[]} answer={answer} {...props} />);
  expect(screen.queryByRole('button',{name:/^Start$/})).toBeNull();
  await act(async () => complete({ok:false,refusal:{code:'row_pending',sessionId:'s1'}}));
  await waitFor(() => expect(host.onOpened).toHaveBeenCalled());
  const confirmed = {workItemId:'00000001-0000-4000-8000-000000000001',sessionId:'s1'} as HostedAgentInfo;
  act(() => host.onOpened.mock.lastCall![0](confirmed));
  expect(onStarted).toHaveBeenCalledExactlyOnceWith('00000001-0000-4000-8000-000000000001',confirmed);
});

it.each(CHORD_PLATFORMS)('keeps bare Enter inert and routes $hint on $name on a focused proposal through its ready Start control', async platform => {
  runOn(platform);
  const proposal = { flow_agent: 'start_work', harness: 'claude_code', launch_mode: 'own_login', model: 'opus', effort: 'high', ultracode: false,
    start_line: 'Start the work.', proposed_by_session_id: null, proposed_by_name: null } as const;
  const row = ask('start-12', { kind: 'next_agent', work_item_id: '00000012-0000-4000-8000-000000000012', opened_seq: 42, proposal });
  const answer = vi.fn().mockResolvedValue({ ok: true, agent: { workItemId: '00000012-0000-4000-8000-000000000012', sessionId: 's12' } });
  const onStarted = vi.fn();
  render(<WorkItemStartAsks workItemMode="manual" asks={[row]} answer={answer} storeKey="owner" workItemId="00000012-0000-4000-8000-000000000012" projectId="p1" onStarted={onStarted} />);
  const card = askRow(/^Next agent /);
  card.focus();
  fireEvent.keyDown(card, { key: 'Enter', ...platform.chord });
  expect(answer).not.toHaveBeenCalled();
  await waitFor(() => expect(screen.getByRole('button', { name: 'Start' })).toBeEnabled());
  expect(screen.getByRole('button', { name: 'Start' })).toHaveAttribute('aria-keyshortcuts', platform.aria);
  fireEvent.keyDown(card, { key: 'Enter' });
  fireEvent.keyDown(card, { key: 'Enter', ...platform.otherChord });
  expect(answer).not.toHaveBeenCalled();
  await act(async () => { fireEvent.keyDown(card, { key: 'Enter', ...platform.chord }); });
  expect(answer).toHaveBeenCalledExactlyOnceWith('start-12', { decision: 'start', opened_seq: 42,
    pick: { model: 'opus', effort: 'high', ultracode: false }, memory_level: null }, shown, undefined);
  expect(onStarted).toHaveBeenCalledExactlyOnceWith('00000012-0000-4000-8000-000000000012', { workItemId: '00000012-0000-4000-8000-000000000012', sessionId: 's12' });
});

it("folds a repeated agent's question and its request to end into one card on the work item's page", () => {
  const repeated = { session_id: 's1', work_item_id: '00000001-0000-4000-8000-000000000001', agent_name: 'build-1', repeatedly_asking: true } as const;
  const asks = [
    ask('question-1', { ...repeated, source: 'mcp', kind: 'question', expiry_effect: 'no_answer', opened_at: minutesAgo(3), opened_seq: 5,
      summary: 'Which branch?', questions: [{ text: 'Which branch?', options: [], multi_select: false, is_other: true }] }),
    ask('close-1', { ...repeated, kind: 'session_close', opened_at: minutesAgo(1), opened_seq: 6, summary: 'End Build?',
      answerable_in: ['inbox'] }),
  ];
  const row = agent('s1', '00000001-0000-4000-8000-000000000001', { name: 'build-1' });
  render(<WorkItemStartAsks workItemMode="manual" storeKey="owner" asks={asks} answer={vi.fn()} workItemId="00000001-0000-4000-8000-000000000001" projectId="p1"
    closeRequests={asks.filter(item => item.kind === 'session_close')} agentRow={sessionId => (sessionId === 's1' ? row : undefined)} />);
  expect(screen.getAllByRole('heading', { name: 'Build is asking repeatedly' })).toHaveLength(1);
  expect(screen.queryByRole('heading', { name: 'End Build?' })).toBeNull();
});

it("shows the work item's open cut-off requests on its page, and leaves another item's and a closed one out", () => {
  const ITEM = '00000001-0000-4000-8000-000000000001';
  const on = { session_id: 'build-1', work_item_id: ITEM };
  const asks = [
    keptAsk('kept-plan', { shown: { shows: 'plan', plan: '1. Retry.', plan_truncated: false }, original_kind: 'plan_review',
      actions: ['ask_again', 'dismiss'], answer_max_chars: null }, on),
    keptAsk('kept-question', {}, on),
    keptAsk('kept-pr', { shown: { shows: 'draft_pr', draft_pr: { repo: 'mindsdb/cowork', head: 'feat/retry', base: 'staging', title: 'Retry' } },
      original_kind: 'reaches_people', actions: ['ask_again', 'dismiss'], answer_max_chars: null }, on),
    keptAsk('kept-elsewhere', {}, { ...on, work_item_id: '00000002-0000-4000-8000-000000000002' }),
    keptAsk('kept-closed', {}, { ...on, state: 'withdrawn' }),
  ];
  render(<WorkItemStartAsks workItemMode="manual" storeKey="owner" asks={asks} answer={vi.fn()} workItemId={ITEM} projectId="p1" />);
  expect(screen.getAllByRole('group', { name: /^Cut-off request / }).map(row => row.getAttribute('data-factory-ask')).sort())
    .toEqual(['kept-plan', 'kept-pr', 'kept-question']);
});

it.each(WORK_ITEM_MODES)("lists Build's permission and a hook's sign-off with no hand-off in a %s work item, with no Sign off to send", mode => {
  const ITEM = '00000001-0000-4000-8000-000000000001';
  const on: Partial<FactoryAsk> = { session_id: 'build-1', work_item_id: ITEM, harness: 'claude_code', source: 'hook', answerable_in: ['inbox', 'tab'] };
  const asks = [
    ask('deploy', { ...on, kind: 'permission', summary: 'Run make deploy?', opened_at: minutesAgo(2),
      grant: { type: 'command', command: 'make deploy', arguments: [], paths: [], hosts: [], choices: [], patch: null, program: null, withheld: null } }),
    ask('sign-off', { ...on, kind: 'sign_off', summary: 'Build opened PR #812. Sign it off, or send it back with a note.', opened_at: minutesAgo(1) }),
  ];
  /* The page takes the hosted agent's terminal prompts as the Inbox picks them. */
  const prompts = terminalPrompts(asks, { projectId: 'p1', workItemId: ITEM, epoch: undefined, agent: () => undefined });
  render(<WorkItemStartAsks workItemMode={mode} storeKey="owner" asks={asks} prompts={prompts} answer={vi.fn()} workItemId={ITEM} projectId="p1" />);
  const signOff = askRow(/^Sign-off Build opened PR #812/);
  expect(askRow(/make deploy/)).toBeVisible();
  expect(signOff).toBeVisible();
  expect(within(signOff).queryByRole('button', { name: /^Sign off/ })).toBeNull();
  const tags = document.querySelectorAll('.factory-ask__auto-tag--you');
  expect(tags).toHaveLength(mode === 'auto' ? 2 : 0);
});

it("shows its own page questions on the work item's page, and opens the finding at the item", async () => {
  const pageQuestion = (id: string, fields: Partial<FactoryAsk> = {}) => ask(id, {
    kind: 'question', session_id: 'build-1', work_item_id: '00000001-0000-4000-8000-000000000001', answerable_in: ['inbox'], summary: id,
    questions: [{ text: id, options: [], multi_select: false, is_other: true }], page_id: 'pg_plan', line: 9, item_key: 'q1',
    page_title: 'Release plan', ...fields,
  });
  const onOpenPage = vi.fn();
  render(<WorkItemStartAsks workItemMode="manual" storeKey="owner" answer={vi.fn()} workItemId="00000001-0000-4000-8000-000000000001" projectId="p1" onOpenPage={onOpenPage}
    asks={[pageQuestion('Ship both together?'), pageQuestion('Another item’s question', { work_item_id: '00000002-0000-4000-8000-000000000002' })]} />);
  expect(askRow(/Ship both together\?$/)).toBeVisible();
  expect(screen.queryByRole('group', { name: /Another item’s question/ })).toBeNull();
  const details = await openDetails(/Ship both together\?$/);
  await userEvent.click(details.getByRole('button', { name: 'Open the finding' }));
  expect(onOpenPage).toHaveBeenCalledExactlyOnceWith({ id: 'pg_plan', title: 'Release plan', projectId: 'p1', line: 9 });
});

it('renders one answer form and reads the conflict hunks once when an agent-question banner opens its work item', async () => {
  const row = ask('mcp-question-1', {
    source: 'mcp', kind: 'question', expiry_effect: 'no_answer', harness: 'codex_engine', session_id: 'engine-1',
    work_item_id: '00000001-0000-4000-8000-000000000001', storeEpoch: 2, opened_seq: 17, summary: 'Which side?',
    questions: [{ text: 'Which side?', multi_select: false, is_other: true,
      options: [{ label: 'Keep left', description: null }, { label: 'Keep right', description: null }] }],
    files: ['source.ts'],
  });
  const read = vi.spyOn(await import('../factoryRead'), 'readFactoryRoute').mockResolvedValue({
    kind: 'body', body: { files: [{ repository: 'example', path: 'source.ts', hunks: 'competing lines' }] },
  });
  try {
    const answer = vi.fn().mockResolvedValue(undefined);
    const notification = { kind: 'agent' as const, workItemId: '00000001-0000-4000-8000-000000000001', sessionId: 'engine-1', askId: row.ask_id, storeEpoch: 2, openedSeq: 17 };
    const page = render(<WorkItemStartAsks workItemMode="manual" asks={[row]} answer={answer} storeKey="owner" workItemId="00000001-0000-4000-8000-000000000001" projectId="p1" notification={notification} />);
    await openDetails(/Which side\?$/);
    expect(await screen.findByText('competing lines')).toBeVisible();
    expect(screen.getAllByRole('group', { name: 'Which side?' })).toHaveLength(1);
    expect(read).toHaveBeenCalledExactlyOnceWith('/factory/asks/mcp-question-1/hunks', expect.anything());
    fireEvent.click(screen.getByRole('button', { name: 'Keep left' }));
    expect(answer).toHaveBeenCalledExactlyOnceWith(row.ask_id, { answers: [{ index: 0, values: ['Keep left'], text: null }] });
    page.rerender(<WorkItemStartAsks workItemMode="manual" asks={[{ ...row, opened_seq: 18 }]} answer={answer} storeKey="owner" workItemId="00000001-0000-4000-8000-000000000001" projectId="p1" notification={notification} />);
    expect(screen.queryByRole('group', { name: 'Which side?' })).toBeNull();
  } finally {
    read.mockRestore();
  }
});

it('reveals the clicked question in a repeated group while the first question keeps its place in the answer queue', async () => {
  function question(seq: number, prompt: string, choice: string) {
    return ask('mcp-' + seq, {
      source: 'mcp', kind: 'question', expiry_effect: 'no_answer', harness: 'codex_engine', session_id: 'engine-1',
      work_item_id: '00000001-0000-4000-8000-000000000001', storeEpoch: 2, opened_seq: seq, opened_at: '2026-12-01T10:00:00Z',
      summary: prompt, questions: [{ text: prompt, options: [{ label: choice, description: null }], multi_select: false, is_other: true }],
      repeatedly_asking: true, queue_blocked: seq !== 11,
    });
  }
  const first = question(11, 'First question?', 'Answer first');
  const later = question(12, 'Later question?', 'Answer later');
  const other = question(13, 'Another question?', 'Answer another');
  const props = { asks: [first, later, other], answer: vi.fn(), storeKey: 'owner', workItemId: '00000001-0000-4000-8000-000000000001', projectId: 'p1' };
  const page = render(<WorkItemStartAsks workItemMode="manual" {...props} />);
  expect(askRow(/First question\?$/)).toBeVisible();
  expect(screen.queryByRole('group', { name: /Later question\?/ })).toBeNull();
  page.rerender(<WorkItemStartAsks workItemMode="manual" {...props} notification={{
    kind: 'agent', workItemId: '00000001-0000-4000-8000-000000000001', sessionId: 'engine-1', askId: later.ask_id, storeEpoch: 2, openedSeq: 12,
  }} />);
  expect(askRow(/First question\?$/)).toBeVisible();
  expect(askRow(/Later question\?$/)).toBeVisible();
  expect(screen.queryByRole('group', { name: /Another question\?/ })).toBeNull();
  expect(screen.getByRole('heading', { name: 'Build is asking repeatedly' })).toBeVisible();
  expect(screen.getByRole('button', { name: 'Stop' })).toBeVisible();
  expect((await openDetails(/First question\?$/)).getByRole('button', { name: 'Answer first' })).toBeEnabled();
  await closeDetails();
  expect((await openDetails(/Later question\?$/)).getByRole('button', { name: 'Answer later' })).toBeDisabled();
});

it('keeps a notified Claude permission in one card and excludes a later opening of the same ask', () => {
  const permission = ask('permit', {
    kind: 'permission', session_id: 'claude-1', harness: 'claude_code', work_item_id: null,
    storeEpoch: 2, opened_seq: 24, answerable_in: ['tab'], summary: 'Claude needs permission',
  });
  const props = {
    answer: vi.fn(), storeKey: 'owner', workItemId: '00000001-0000-4000-8000-000000000001', projectId: 'p1',
    notification: { kind: 'agent' as const, workItemId: '00000001-0000-4000-8000-000000000001', sessionId: 'claude-1', askId: 'permit', storeEpoch: 2, openedSeq: 24 },
  };
  const page = render(<WorkItemStartAsks workItemMode="manual" {...props} asks={[permission]} prompts={[permission]} />);
  expect(askRow(/Claude needs permission$/)).toBeVisible();
  expect(screen.getByRole('button', { name: 'Open Terminal' })).toBeVisible();
  const reopened = { ...permission, opened_seq: 25 };
  page.rerender(<WorkItemStartAsks workItemMode="manual" {...props} asks={[reopened]} prompts={[reopened]} />);
  expect(screen.queryByRole('button', { name: 'Open Terminal' })).toBeNull();
});

it("keeps a hand-off its notification opened through a change of repositories, and shows no other later opening of it", () => {
  const next = ask('next', { kind: 'next_agent', session_id: 'plan-1', work_item_id: '00000001-0000-4000-8000-000000000001', storeEpoch: 2, opened_seq: 12,
    summary: 'Plan is done.', handoff: { kind: 'next', flow_agent: 'start_work', report_written: true },
    proposal: { flow_agent: 'answer', harness: 'claude_code', launch_mode: 'own_login', model: null, effort: null, ultracode: false, start_line: 'Answer it.',
      proposed_by_session_id: null, proposed_by_name: null } });
  const page = (row: FactoryAsk) => <WorkItemStartAsks workItemMode="manual" asks={[row]} answer={vi.fn()} storeKey="owner"
    workItemId="00000001-0000-4000-8000-000000000001" projectId="p1"
    notification={{ kind: 'work-item', workItemId: '00000001-0000-4000-8000-000000000001', askId: 'next', storeEpoch: 2, openedSeq: 12 }} />;
  const view = render(page(next));
  const shown = () => document.querySelector('[data-factory-ask="next"]');
  const card = shown();
  expect(card).not.toBeNull();
  view.rerender(page({ ...next, opened_seq: 13, launch_failure_reason: 'repositories_changed' }));
  expect(shown()).toBe(card);
  view.rerender(page({ ...next, opened_seq: 14, launch_failure_reason: 'spawn_failed' }));
  expect(shown()).toBeNull();
});

it("reveals a coordinator's proposal that its notification opened, beside the work item's other proposal", async () => {
  const proposal = { harness: 'claude_code', launch_mode: 'own_login', model: null, effort: null, ultracode: false,
    proposed_by_session_id: 'coord-1', proposed_by_name: 'coord-alpha' } as const;
  const first = ask('propose-start', { kind: 'next_agent', session_id: null, work_item_id: '00000001-0000-4000-8000-000000000001', storeEpoch: 2, opened_seq: 30,
    summary: 'Start work', proposal: { ...proposal, flow_agent: 'start_work', start_line: 'Fix the flaky login test.' } });
  const later = ask('propose-build', { kind: 'next_agent', session_id: null, work_item_id: '00000001-0000-4000-8000-000000000001', storeEpoch: 2, opened_seq: 31,
    summary: 'Build', proposal: { ...proposal, flow_agent: 'build', start_line: 'Build the retry.' } });
  const scrolled: Element[] = [];
  const scroll = vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(function (this: Element) { scrolled.push(this); });
  try {
    render(<WorkItemStartAsks workItemMode="manual" asks={[first, later]} answer={vi.fn()} storeKey="owner" workItemId="00000001-0000-4000-8000-000000000001" projectId="p1"
      notification={{ kind: 'work-item', workItemId: '00000001-0000-4000-8000-000000000001', askId: 'propose-build', storeEpoch: 2, openedSeq: 31 }} />);
    const build = askRow(/ Build$/);
    const startWork = askRow(/ Start work$/);
    /* The revealed proposal leads the asks. */
    expect(build.compareDocumentPosition(startWork) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(scrolled).toHaveLength(1);
    expect(scrolled[0]).toContainElement(build);
    expect(scrolled[0]).not.toContainElement(startWork);
    const details = await openDetails(/ Build$/);
    checksTab();
    expect(details.getByText('Proposed by Coordinator')).toBeVisible();
  } finally {
    scroll.mockRestore();
  }
});

it("shows a request to end that a notification opened once, beside the page's other requests", () => {
  const close = ask('close-1', { kind: 'session_close', session_id: 's1', work_item_id: '00000001-0000-4000-8000-000000000001', agent_name: 'build-1',
    storeEpoch: 2, opened_seq: 6, summary: 'End Build?', answerable_in: ['inbox'] });
  const row = agent('s1', '00000001-0000-4000-8000-000000000001', { name: 'build-1' });
  render(<WorkItemStartAsks workItemMode="manual" storeKey="owner" asks={[close]} answer={vi.fn()} workItemId="00000001-0000-4000-8000-000000000001" projectId="p1"
    closeRequests={[close]} agentRow={sessionId => (sessionId === 's1' ? row : undefined)}
    notification={{ kind: 'agent', workItemId: '00000001-0000-4000-8000-000000000001', sessionId: 's1', askId: 'close-1', storeEpoch: 2, openedSeq: 6 }} />);
  expect(screen.getAllByRole('group', { name: /End Build\?$/ })).toHaveLength(1);
});

it('shows an engine ask on its work item’s page and rereads the first start only after a proposal answer', async () => {
  const grant = { type: 'command', command: 'curl -sI https://example.com', paths: [], hosts: [], arguments: [], patch: null, withheld: null, program: null, choices: [] };
  const engine = ask('engine-1', { source: 'engine', harness: 'codex_engine', work_item_id: '00000001-0000-4000-8000-000000000001', session_id: 's1',
    opened_seq: 5, summary: 'Run curl?', grant });
  const unsourced = ask('unsourced', { harness: 'codex_engine', work_item_id: '00000001-0000-4000-8000-000000000001', session_id: 's1', opened_seq: 6,
    summary: 'No producer named', grant });
  const proposal = { flow_agent: 'start_work', harness: 'claude_code', launch_mode: 'own_login', model: 'opus', effort: 'high', ultracode: false,
    start_line: 'Start the work.', proposed_by_session_id: null, proposed_by_name: null } as const;
  const start = ask('start-1', { kind: 'next_agent', work_item_id: '00000001-0000-4000-8000-000000000001', opened_seq: 7, summary: 'Start the agent', proposal });
  const answer = vi.fn(async () => undefined);
  render(<WorkItemStartAsks workItemMode="manual" asks={[engine, unsourced, start]} answer={answer} storeKey="owner" workItemId="00000001-0000-4000-8000-000000000001" projectId="p1" />);
  await waitFor(() => expect(readFirstStart).toHaveBeenCalledOnce());
  /* The card asks the grant's own question. The unsourced ask carries the same grant, so one heading means it stays hidden. */
  const curl = screen.getAllByRole('group', { name: /Run curl -sI https:\/\/example\.com ?\?$/ });
  expect(curl).toHaveLength(1);
  expect(curl[0]).toBeVisible();
  await userEvent.click(screen.getByRole('button', { name: 'Allow once' }));
  expect(answer).toHaveBeenCalledExactlyOnceWith('engine-1', { decision: 'allow_once' });
  await act(async () => {});
  expect(readFirstStart).toHaveBeenCalledOnce();
  const startButton = screen.getByRole('button', { name: /^Start$/ });
  await waitFor(() => expect(startButton).toBeEnabled());
  await userEvent.click(startButton);
  await waitFor(() => expect(readFirstStart).toHaveBeenCalledTimes(2));
});

it('shows the proposed agent and lets the user copy or edit the line before Start', async () => {
  const line = 'Answer work item 00000012 (general). Read it with work_item_get for 00000012-0000-4000-8000-000000000012.';
  const row = ask('handoff', { kind: 'next_agent', work_item_id: '00000012-0000-4000-8000-000000000012', session_id: 'start-12', opened_seq: 42,
    summary: 'Ready for an answer', handoff: { kind: 'next', flow_agent: 'start_work', report_written: false },
    proposal: { flow_agent: 'answer', harness: 'claude_code', launch_mode: 'own_login', model: null, effort: null, ultracode: false, start_line: line,
      proposed_by_session_id: null, proposed_by_name: null } });
  const answer = vi.fn().mockResolvedValue({ ok: true, agent: { workItemId: '00000012-0000-4000-8000-000000000012', sessionId: 'answer-12' } });
  const user = userEvent.setup();
  const view = render(<WorkItemStartAsks workItemMode="manual" asks={[row]} workItemId="00000012-0000-4000-8000-000000000012" storeKey="owner" projectId="p1" answer={answer} />);
  await openDetails();
  expect(screen.getByRole('heading', { name: 'Start Answer?' })).toBeVisible();
  expect(screen.getByText('No report written')).toBeVisible();
  checksTab();
  const input = screen.getByRole('textbox', { name: 'Start line' });
  expect(input).toHaveValue(line);
  await user.type(input, ' Check the report.');
  await user.click(screen.getByRole('button', { name: 'Copy' }));
  expect(await navigator.clipboard.readText()).toBe(line + ' Check the report.');
  await user.click(screen.getByRole('button', { name: 'Agents Claude · your sign-in' }));
  await user.click(screen.getByRole('menuitemradio', { name: 'Codex · MindsHub' }));
  /* Closing Details keeps the card's edits for the next time it opens. */
  await closeDetails();
  expect(screen.queryByRole('textbox', { name: 'Start line' })).toBeNull();
  await openDetails();
  expect(screen.getByRole('textbox', { name: 'Start line' })).toHaveValue(line + ' Check the report.');
  expect(screen.getByRole('button', { name: 'Agents Codex · MindsHub' })).toBeVisible();
  expect(answer).not.toHaveBeenCalled();
  const start = screen.getByRole('button', { name: 'Start' });
  await waitFor(() => expect(start).toBeEnabled());
  await user.click(start);
  expect(answer).toHaveBeenCalledExactlyOnceWith('handoff', expect.objectContaining({
    decision: 'start', opened_seq: 42, start_line: line + ' Check the report.', pick: expect.objectContaining({ harness: 'codex_engine' }),
  }), {}, undefined);
  view.rerender(<WorkItemStartAsks workItemMode="manual" asks={[{ ...row, opened_seq: 43 }]} workItemId="00000012-0000-4000-8000-000000000012" storeKey="owner" projectId="p1" answer={answer} />);
  await openDetails();
  checksTab();
  expect(screen.getByRole('textbox', { name: 'Start line' })).toHaveValue(line);
  expect(screen.getByRole('button', { name: 'Agents Claude · your sign-in' })).toBeVisible();
});

it.each([
  { session_id: null, setupFailed: false }, { session_id: 'native-claim', setupFailed: false },
  { session_id: 'native-claim', setupFailed: true },
])('restores the approved hand-off with session $session_id and a setup refusal $setupFailed', async ({ session_id, setupFailed }) => {
  const saved = { ask_id: 'gate', opened_seq: 12, original_opening: false, work_kind: 'general', flow_agent: 'answer', state: 'approved',
    work_item_id: '00000012-0000-4000-8000-000000000012', session_id, start_line: 'Read 00000012-0000-4000-8000-000000000012 and answer in two sentences.',
    pick: { model: null, effort: null, ultracode: false } } as const;
  vi.mocked(readLaunchOpening).mockResolvedValue(saved);
  host.launch.mockResolvedValue({ ok: true, agent: { workItemId: '00000012-0000-4000-8000-000000000012', sessionId: 'answer-12' } });
  if (setupFailed) host.heldSetup.mockResolvedValue({ code: 'setup_failed', output: 'Fix the checkout.', timedOut: false });
  const answer = vi.fn();
  render(<WorkItemStartAsks workItemMode="manual" asks={[]} storeKey="owner" workItemId="00000012-0000-4000-8000-000000000012" projectId="p1" answer={answer} />);
  await openDetails();
  expect(await screen.findByRole('textbox', { name: 'Start line' })).toHaveValue(saved.start_line);
  const start = screen.getByRole('button', { name: 'Start' });
  if (session_id && !setupFailed) {
    expect(start).toBeDisabled();
    expect(screen.getByText('Preparing')).toBeVisible();
    vi.mocked(readLaunchOpening).mockResolvedValue({ ...saved, state: 'used' });
    await waitFor(() => expect(screen.queryByRole('textbox', { name: 'Start line' })).toBeNull(), { timeout: 5_000 });
    expect(host.launch).not.toHaveBeenCalled();
    expect(answer).not.toHaveBeenCalled();
    return;
  }
  const action = setupFailed ? screen.getByRole('button', { name: 'Retry' }) : start;
  await waitFor(() => expect(action).toBeEnabled());
  await userEvent.click(action);
  expect(readLaunchOpening).toHaveBeenCalledWith('00000012-0000-4000-8000-000000000012', expect.any(AbortSignal), 'gate');
  expect(host.launch).toHaveBeenCalledExactlyOnceWith('gate', setupFailed ? 'retry' : undefined, expect.objectContaining({ expectedOpenedSeq: 12 }));
  expect(answer).not.toHaveBeenCalled();
});

/* A Claude Code reading as desktop main sends it. */
function claudeReading(fields: Partial<ClaudePermissionReading> = {}): ClaudePermissionReading {
  return { harness: 'claude_code', unreadable: null, autoModeDisabled: false, configDirFromEnv: false, ...fields };
}

/* A hand-off as the sidecar sends it: every open next-agent ask with a work
   item carries the engine setting and the Claude Code folder, whatever its
   proposal's harness, since its card lets the user switch harness. */
function handoffGate(flow_agent: 'answer' | 'build', fields: Partial<FactoryAsk> = {}, harness: StartHarness = 'claude_code'): FactoryAsk {
  return ask(`${flow_agent}-gate`, {
    kind: 'next_agent', work_item_id: '00000012-0000-4000-8000-000000000012', session_id: 'start-12', opened_seq: 42, project_id: 'p1',
    handoff: { kind: 'next', flow_agent: 'start_work', report_written: true },
    permission: flow_agent === 'answer' ? { engine_mode: 'read_only', skips_asks: false } : { engine_mode: 'supervised', skips_asks: false },
    agent_folder: { path: '/work/alpha', base_ref: 'main' },
    proposal: harness !== 'claude_code'
      ? { flow_agent, harness, launch_mode: null, model: null, effort: null, ultracode: false, start_line: `Start ${flow_agent} on work item 00000012.`,
        proposed_by_session_id: null, proposed_by_name: null }
      : { flow_agent, harness, launch_mode: 'own_login', model: null, effort: null, ultracode: false, start_line: `Start ${flow_agent} on work item 00000012.`,
        proposed_by_session_id: null, proposed_by_name: null },
    ...fields,
  });
}

/* The row's whole text, inline code included. */
const permissionRow = (text: string) => (_: string, node: Element | null) => node?.tagName === 'SPAN' && node.textContent === text;
/* A Claude Code agent's line on a Manual work item, and on an Auto one. */
const claudeLine = (agent: string) => `${agent} starts in Claude Code’s default mode, so its permission asks come to the Inbox.`;
const claudeAutoLine = (agent: string) =>
  `${agent} starts in Claude Code’s auto mode, which decides the asks it can. Writes to Linear and GitHub, and pushes, still ask in the Inbox.`;
/* A Codex agent's line on a Manual work item, and on an Auto one: a Codex
   tab's, then the engine's. */
const codexLine = (agent: string) => `${agent} asks before it runs anything outside its sandbox, except what your own Codex rules allow. Its asks come to the Inbox.`;
const codexTabAutoLine = (agent: string) =>
  `${agent} starts as in Manual: it asks before it runs anything outside its sandbox, except what your own Codex rules allow. Its asks come to the Inbox.`;
const engineLine = (agent: string) => `${agent} runs read only until you approve its plan. `
  + 'Then it asks before it runs anything outside its sandbox, and its asks come to the Inbox.';
const engineAutoLine = (agent: string) =>
  `${agent} starts as in Manual: if Codex on MindsHub answered its own asks, it could also approve a push. `
  + 'It runs read only until its plan is approved, and then its asks come to the Inbox.';
/* A Codex tab's line under an administrator's approval_policy of never. */
const managedNeverLine = (agent: string) =>
  `${agent} runs without Codex’s asks, so the Inbox gets none from it. An administrator sets approval_policy = "never".`;
const noAskInInbox = () => expect(screen.queryByRole('button', { name: 'Ask in the Inbox for this agent' })).toBeNull();
function codexReading(fields: Partial<CodexPermissionReading> = {}): CodexPermissionReading {
  return { harness: 'codex_tab', approvalPolicy: 'on-request', sandboxMode: 'workspace-write', defaultPermissions: null,
    unknown: null, adminFile: null, managed: null, configFile: '/Users/dev/.codex/config.toml',
    codexHomeFromEnv: false, ...fields };
}

const fullAccess = { permission: { engine_mode: 'full_access', skips_asks: true } } as const;

async function pickHarness(user: ReturnType<typeof userEvent.setup>, from: string, to: 'Claude · your sign-in' | 'Claude · MindsHub' | 'Codex · MindsHub' | 'Codex · your sign-in') {
  await user.click(screen.getByRole('button', { name: `Agents ${from}` }));
  await user.click(await screen.findByRole('menuitemradio', { name: to }));
}

it('shows the permission line under Before Build starts, read at the ask’s folder and ref, and the engine’s line after a switch to Codex', async () => {
  host.readPermission.mockResolvedValue(claudeReading());
  const user = userEvent.setup();
  render(<WorkItemStartAsks workItemMode="manual" asks={[handoffGate('build')]} workItemId="00000012-0000-4000-8000-000000000012" storeKey="owner" projectId="p1" answer={vi.fn()} />);
  await openDetails();
  checksTab();
  expect(screen.getByText('Before Build starts')).toBeVisible();
  expect(await screen.findByText(permissionRow(claudeLine('Build')))).toBeVisible();
  expect(host.readPermission).toHaveBeenCalledWith({ harness: 'claude_code', workingFolder: '/work/alpha', baseRef: 'main' });
  await pickHarness(user, 'Claude · your sign-in', 'Codex · MindsHub');
  expect(screen.queryByText(claudeLine('Build'))).toBeNull();
  expect(screen.getByText(permissionRow(engineLine('Build')))).toBeVisible();
});

it.each([true, false, undefined] as const)('projects the sidecar’s hosted Auto mark (%s) independently of the engine mode', async mark => {
  const user = userEvent.setup();
  host.readPermission.mockResolvedValue(claudeReading());
  const gate = handoffGate('build', { permission: { engine_mode: 'workspace', skips_asks: true } });
  const raw = { ...gate, ...(mark !== undefined && { claude_mindshub_skips_asks: mark }) };
  const asks = parseInboxSnapshot(snapshot({ open_asks: [raw] })).open_asks;
  render(<WorkItemStartAsks workItemMode="manual" asks={asks} workItemId="00000012-0000-4000-8000-000000000012" storeKey="owner" projectId="p1" answer={vi.fn()} />);
  await openDetails();
  checksTab();
  const note = 'Auto can’t start Claude on MindsHub until Cowork can confirm this project’s settings allow Inbox asks.';
  expect(screen.queryByText(note)).toBeNull();
  await pickHarness(user, 'Claude · your sign-in', 'Claude · MindsHub');
  if (mark === false) expect(screen.queryByText(note)).toBeNull();
  else expect(screen.getByText(note)).toBeVisible();
  await pickHarness(user, 'Claude · MindsHub', 'Claude · your sign-in');
  expect(screen.queryByText(note)).toBeNull();
});

it('reads hosted Claude permissions from the selected project and switches back to the personal file', async () => {
  host.readPermission.mockResolvedValue(claudeReading());
  const user = userEvent.setup();
  render(<WorkItemStartAsks workItemMode="manual" asks={[handoffGate('build')]} workItemId="00000012-0000-4000-8000-000000000012" storeKey="owner" projectId="p1" answer={vi.fn()} />);
  await openDetails();
  checksTab();
  await pickHarness(user, 'Claude · your sign-in', 'Claude · MindsHub');
  await waitFor(() => expect(host.readPermission).toHaveBeenLastCalledWith({
    harness: 'claude_code', projectId: 'p1', launchMode: 'mindshub', workingFolder: '/work/alpha', baseRef: 'main',
  }));
  await pickHarness(user, 'Claude · MindsHub', 'Claude · your sign-in');
  await waitFor(() => expect(host.readPermission).toHaveBeenLastCalledWith({
    harness: 'claude_code', workingFolder: '/work/alpha', baseRef: 'main',
  }));
});

it('keeps a reopened MindsHub hand-off held until the user switches payer in Details', async () => {
  const gate = handoffGate('build', {
    launch_failure_reason: 'mindshub_cost_records_pending',
    proposal: { flow_agent: 'build', harness: 'claude_code', launch_mode: 'mindshub', model: null, effort: null,
      ultracode: false, start_line: 'Start Build.', proposed_by_session_id: null, proposed_by_name: null },
  });
  const answer = vi.fn();
  render(<WorkItemStartAsks workItemMode="manual" asks={[gate]} workItemId={gate.work_item_id!} storeKey="owner" projectId="p1" answer={answer} />);
  const details = await openDetails();
  checksTab();
  expect(details.getByRole('button', { name: 'Agents Claude · MindsHub' })).toBeVisible();
  expect(details.getByRole('button', { name: /^Start$/ })).toBeDisabled();
  expect(await details.findByRole('button', { name: 'Retry' })).toBeVisible();
  await userEvent.click(details.getByRole('button', { name: 'Use your own sign-in' }));
  expect(details.getByRole('button', { name: 'Agents Claude · your sign-in' })).toBeVisible();
  await waitFor(() => expect(details.getByRole('button', { name: /^Start$/ })).toBeEnabled());
  expect(answer).not.toHaveBeenCalled();
});

it('reads Claude Code’s settings where the ask says its agent works, and the user’s own file alone where it names no folder', async () => {
  host.readPermission.mockResolvedValue(claudeReading());
  const line = permissionRow(claudeLine('Answer'));
  const gate = (agent_folder: FactoryAsk['agent_folder']) => handoffGate('answer', { agent_folder });
  const view = render(<WorkItemStartAsks workItemMode="manual" asks={[gate(null)]} workItemId="00000012-0000-4000-8000-000000000012" storeKey="owner" projectId="p1" answer={vi.fn()} />);
  await openDetails();
  checksTab();
  expect(await screen.findByText(line)).toBeVisible();
  expect(host.readPermission).toHaveBeenCalledExactlyOnceWith({ harness: 'claude_code', workingFolder: null, baseRef: null });
  view.rerender(<WorkItemStartAsks workItemMode="manual" asks={[gate({ path: null, base_ref: null })]} workItemId="00000012-0000-4000-8000-000000000012" storeKey="owner" projectId="p1" answer={vi.fn()} />);
  expect(screen.getByText(line)).toBeVisible();
  view.rerender(<WorkItemStartAsks workItemMode="manual" asks={[gate({ path: '/work/notes', base_ref: null })]} workItemId="00000012-0000-4000-8000-000000000012" storeKey="owner" projectId="p1"
    answer={vi.fn()} />);
  await waitFor(() => expect(host.readPermission).toHaveBeenLastCalledWith({ harness: 'claude_code', workingFolder: '/work/notes', baseRef: null }));
  view.rerender(<WorkItemStartAsks workItemMode="manual" asks={[gate({ path: '/work/alpha', base_ref: 'refs/heads/wi-12' })]} workItemId="00000012-0000-4000-8000-000000000012" storeKey="owner"
    projectId="p1" answer={vi.fn()} />);
  await waitFor(() => expect(host.readPermission).toHaveBeenLastCalledWith(
    { harness: 'claude_code', workingFolder: '/work/alpha', baseRef: 'refs/heads/wi-12' }));
});

/* The go starts a Claude Code agent with the --permission-mode its work
   item's Mode sets, which outranks the user's own files, so the card names
   that mode, warns of nothing and sends no ask_first. */
it('names Manual’s default mode, with no warning and no Ask in the Inbox, and sends no ask_first at Start', async () => {
  host.readPermission.mockResolvedValue(claudeReading());
  const answer = vi.fn().mockResolvedValue({ ok: true, agent: { workItemId: '00000012-0000-4000-8000-000000000012', sessionId: 'build-12' } });
  const user = userEvent.setup();
  render(<WorkItemStartAsks workItemMode="manual" asks={[handoffGate('build')]} workItemId="00000012-0000-4000-8000-000000000012" storeKey="owner" projectId="p1" answer={answer} />);
  await openDetails();
  checksTab();
  expect(await screen.findByText(permissionRow(claudeLine('Build')))).toBeVisible();
  expect(document.querySelector('[data-factory-permission] [data-level="warning"]')).toBeNull();
  noAskInInbox();
  const start = screen.getByRole('button', { name: 'Start' });
  await waitFor(() => expect(start).toBeEnabled());
  await user.click(start);
  await waitFor(() => expect(answer).toHaveBeenCalledOnce());
  expect(answer.mock.calls[0][1].pick).toStrictEqual({ model: null, effort: null, ultracode: false });
});

/* Auto starts the agent in auto mode, unless its model runs none or a
   settings file turns auto mode off, when it starts as Manual starts it. */
it.each([
  ['Claude Code’s own model', null, {}, claudeAutoLine],
  ['a model that runs auto mode', 'claude-opus-5-5', {}, claudeAutoLine],
  ['a model that runs none', 'claude-haiku-4-5', {}, claudeLine],
  ['settings that turn auto mode off', 'claude-opus-5-5', { autoModeDisabled: true }, claudeLine],
] as const)('names the mode an Auto work item’s agent starts in on %s', async (_label, model, fields, line) => {
  host.readPermission.mockResolvedValue(claudeReading(fields));
  const gate = handoffGate('build');
  render(<WorkItemStartAsks workItemMode="auto" asks={[{ ...gate, proposal: { ...gate.proposal!, model } } as FactoryAsk]}
    workItemId="00000012-0000-4000-8000-000000000012" storeKey="owner" projectId="p1" answer={vi.fn()} />);
  await openDetails();
  checksTab();
  expect(await screen.findByText(permissionRow(line('Build')))).toBeVisible();
  noAskInInbox();
});

it('names the mode on a Claude Code card once its permission reading answers, and sends no ask_first', async () => {
  let answerRead: (reading: ClaudePermissionReading) => void = () => {};
  host.readPermission.mockImplementation(() => new Promise(resolve => { answerRead = resolve; }));
  const answer = vi.fn().mockResolvedValue({ ok: true, agent: { workItemId: '00000012-0000-4000-8000-000000000012', sessionId: 'answer-12' } });
  const user = userEvent.setup();
  render(<WorkItemStartAsks workItemMode="manual" asks={[handoffGate('answer')]} workItemId="00000012-0000-4000-8000-000000000012" storeKey="owner" projectId="p1" answer={answer} />);
  await openDetails();
  checksTab();
  await waitFor(() => expect(host.readPermission).toHaveBeenCalled());
  /* With no reading yet, the card shows no line and no pick. */
  expect(screen.queryByText(claudeLine('Answer'))).toBeNull();
  noAskInInbox();
  await act(async () => { answerRead(claudeReading()); });
  expect(await screen.findByText(permissionRow(claudeLine('Answer')))).toBeVisible();
  await act(async () => {});
  noAskInInbox();
  const start = screen.getByRole('button', { name: 'Start' });
  await waitFor(() => expect(start).toBeEnabled());
  await user.click(start);
  expect(answer).toHaveBeenCalledExactlyOnceWith('answer-gate', expect.objectContaining({
    decision: 'start', pick: { model: null, effort: null, ultracode: false },
  }), shown, undefined);
});

it('sends the engine mode the card showed after a switch from Claude Code to the engine on Full access', async () => {
  host.readPermission.mockResolvedValue(claudeReading());
  const answer = vi.fn().mockResolvedValue({ ok: true, agent: { workItemId: '00000012-0000-4000-8000-000000000012', sessionId: 'build-12' } });
  const user = userEvent.setup();
  render(<WorkItemStartAsks workItemMode="manual" asks={[handoffGate('build', fullAccess)]} workItemId="00000012-0000-4000-8000-000000000012" storeKey="owner" projectId="p1" answer={answer} />);
  await openDetails();
  checksTab();
  await screen.findByText(permissionRow(claudeLine('Build')));
  noAskInInbox();
  await pickHarness(user, 'Claude · your sign-in', 'Codex · MindsHub');
  expect(screen.getByText(permissionRow(engineLine('Build')))).toBeVisible();
  noAskInInbox();
  const start = screen.getByRole('button', { name: 'Start' });
  await waitFor(() => expect(start).toBeEnabled());
  await user.click(start);
  await waitFor(() => expect(answer).toHaveBeenCalledOnce());
  expect(answer.mock.calls[0][1]).toMatchObject({ decision: 'start',
    pick: { harness: 'codex_engine', model: null, effort: null, ultracode: false, engine_permission_mode: 'full_access' } });
  expect(answer.mock.calls[0][1].pick).not.toHaveProperty('ask_first');
});

/* The go starts a Codex agent ask-first in both Modes, over the user's own
   config.toml and the Code Project's mode, so its card names that, warns of
   nothing, offers no pick and sends no ask_first. */
it.each([
  ['a Codex tab, Manual', 'codex_tab', 'manual', codexLine],
  ['a Codex tab, Auto', 'codex_tab', 'auto', codexTabAutoLine],
  ['the engine, Manual', 'codex_engine', 'manual', engineLine],
  ['the engine, Auto', 'codex_engine', 'auto', engineAutoLine],
] as const)('names how the Mode starts the agent on %s, over settings that skip the asks, and sends no ask_first', async (_label, harness, mode, line) => {
  host.readPermission.mockResolvedValue(codexReading({ approvalPolicy: 'never', sandboxMode: 'danger-full-access' }));
  const answer = vi.fn().mockResolvedValue({ ok: true, agent: { workItemId: '00000012-0000-4000-8000-000000000012', sessionId: 'build-12' } });
  const user = userEvent.setup();
  render(<WorkItemStartAsks workItemMode={mode} asks={[handoffGate('build', fullAccess, harness)]} workItemId="00000012-0000-4000-8000-000000000012" storeKey="owner" projectId="p1"
    answer={answer} />);
  await openDetails();
  checksTab();
  expect(await screen.findByText(permissionRow(line('Build')))).toBeVisible();
  expect(document.querySelectorAll('[data-factory-permission] li')).toHaveLength(1);
  expect(document.querySelector('[data-factory-permission] [data-level="warning"]')).toBeNull();
  noAskInInbox();
  const start = screen.getByRole('button', { name: 'Start' });
  await waitFor(() => expect(start).toBeEnabled());
  await user.click(start);
  await waitFor(() => expect(answer).toHaveBeenCalledOnce());
  expect(answer.mock.calls[0][1].pick).toStrictEqual({ harness, model: null, effort: null, ultracode: false,
    ...(harness === 'codex_engine' && { engine_permission_mode: 'full_access' }) });
});

/* The switch keeps the card mounted. It drops the engine's mode and shows
   Claude Code's line. */
it('sends no engine mode after a switch from the engine to Claude Code, whose line names the mode', async () => {
  host.readPermission.mockResolvedValue(claudeReading());
  const answer = vi.fn().mockResolvedValue({ ok: true, agent: { workItemId: '00000012-0000-4000-8000-000000000012', sessionId: 'build-12' } });
  const user = userEvent.setup();
  render(<WorkItemStartAsks workItemMode="manual" asks={[handoffGate('build', fullAccess, 'codex_engine')]} workItemId="00000012-0000-4000-8000-000000000012" storeKey="owner" projectId="p1"
    answer={answer} />);
  await openDetails();
  checksTab();
  expect(screen.getByText(permissionRow(engineLine('Build')))).toBeVisible();
  await pickHarness(user, 'Codex · MindsHub', 'Claude · your sign-in');
  expect(await screen.findByText(permissionRow(claudeLine('Build')))).toBeVisible();
  expect(host.readPermission).toHaveBeenCalledWith({ harness: 'claude_code', workingFolder: '/work/alpha', baseRef: 'main' });
  expect(screen.queryByText(engineLine('Build'))).toBeNull();
  const start = screen.getByRole('button', { name: 'Start' });
  await waitFor(() => expect(start).toBeEnabled());
  await user.click(start);
  await waitFor(() => expect(answer).toHaveBeenCalledOnce());
  expect(answer.mock.calls[0][1].pick).toStrictEqual({ model: null, effort: null, ultracode: false });
});

it.each([
  ['Codex · your sign-in', 'codex_tab', codexLine],
  ['Codex · MindsHub', 'codex_engine', engineLine],
] as const)('names the Mode’s line after a switch from Claude Code to %s, and sends no ask_first', async (label, harness, line) => {
  host.readPermission.mockImplementation(async target => target.harness === 'codex_tab' ? codexReading() : claudeReading());
  const answer = vi.fn().mockResolvedValue({ ok: true, agent: { workItemId: '00000012-0000-4000-8000-000000000012', sessionId: 'build-12' } });
  const user = userEvent.setup();
  render(<WorkItemStartAsks workItemMode="manual" asks={[handoffGate('build')]} workItemId="00000012-0000-4000-8000-000000000012" storeKey="owner" projectId="p1" answer={answer} />);
  await openDetails();
  checksTab();
  await screen.findByText(permissionRow(claudeLine('Build')));
  await pickHarness(user, 'Claude · your sign-in', label);
  expect(await screen.findByText(permissionRow(line('Build')))).toBeVisible();
  noAskInInbox();
  const start = screen.getByRole('button', { name: 'Start' });
  await waitFor(() => expect(start).toBeEnabled());
  await user.click(start);
  await waitFor(() => expect(answer).toHaveBeenCalledOnce());
  const pick = answer.mock.calls[0][1].pick;
  expect(pick.harness).toBe(harness);
  expect(pick).not.toHaveProperty('ask_first');
});

it("sends a coordinator card's pick through the open hand-off it starts, with no ask_first", async () => {
  host.readPermission.mockResolvedValue(claudeReading());
  const coordinator = handoffGate('answer', { ask_id: 'Coordinator proposal', summary: 'Coordinator proposal', opened_seq: 5, handoff: undefined });
  const asks = [
    { ...coordinator, proposal: { ...coordinator.proposal!, start_line: 'Answer it from the notes.', proposed_by_session_id: 'coord-1',
      proposed_by_name: 'coord-alpha' } } as FactoryAsk,
    handoffGate('answer', { ask_id: 'Hand-off', summary: 'Hand-off', opened_seq: 9 }),
  ];
  const answer = vi.fn(async (): Promise<void> => undefined);
  const user = userEvent.setup();
  render(<WorkItemStartAsks workItemMode="manual" asks={asks} answer={answer} storeKey="store-a" projectId="p1" workItemId="00000012-0000-4000-8000-000000000012" />);
  await openDetails(/Coordinator proposal/);
  checksTab();
  const proposed = within(screen.getByRole('dialog'));
  expect(await proposed.findByText(permissionRow(claudeLine('Answer')))).toBeVisible();
  expect(proposed.getByText('Before Answer starts')).toBeVisible();
  expect(proposed.queryByRole('button', { name: 'Ask in the Inbox for this agent' })).toBeNull();
  await waitFor(() => expect(proposed.getByRole('button', { name: /^Start$/ })).toBeEnabled());
  await user.click(proposed.getByRole('button', { name: /^Start$/ }));
  await waitFor(() => expect(answer).toHaveBeenCalledExactlyOnceWith('Hand-off', expect.objectContaining({
    opened_seq: 9, start_line: 'Answer it from the notes.', coordinator_proposal: { ask_id: 'Coordinator proposal', opened_seq: 5 },
    pick: { model: null, effort: null, ultracode: false },
  }), shown, undefined));
});

/* A writer's card shows its permission line, then the check of the branch's
   folder. A harness switch keeps the folder check, and Start sends the new
   pick with the folder's holder. */
it('shows the permission line and the folder check on one Build card, and sends the new pick with the folder’s holder after a switch', async () => {
  host.readPermission.mockResolvedValue(claudeReading());
  host.previewWorktree.mockResolvedValue({ kind: 'ok', value: { held_by: 'build-7', holder_session_id: 'build-session', holder_busy: false,
    holder_background: false, holder_state_since: null, uncommitted: [], ports: { PORT: 41020 } } });
  const answer = vi.fn().mockResolvedValue({ ok: true, agent: { workItemId: '00000012-0000-4000-8000-000000000012', sessionId: 'build-12' } });
  const user = userEvent.setup();
  render(<WorkItemStartAsks workItemMode="manual" asks={[handoffGate('build', fullAccess)]} workItemId="00000012-0000-4000-8000-000000000012" storeKey="owner" projectId="p1" answer={answer} />);
  await openDetails();
  checksTab();
  const line = await screen.findByText(permissionRow(claudeLine('Build')));
  const holder = await screen.findByText('Start stops build-7 and opens this branch’s folder.');
  expect(screen.getByText('PORT 41020', { selector: 'code' }).closest('p')).toHaveTextContent(/^Ports: PORT 41020, free for this worktree\.$/);
  expect(line.compareDocumentPosition(holder) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  await pickHarness(user, 'Claude · your sign-in', 'Codex · MindsHub');
  expect(screen.getByText(permissionRow(engineLine('Build')))).toBeVisible();
  expect(screen.getByText('Start stops build-7 and opens this branch’s folder.')).toBeVisible();
  const start = screen.getByRole('button', { name: 'Start' });
  await waitFor(() => expect(start).toBeEnabled());
  await user.click(start);
  await waitFor(() => expect(answer).toHaveBeenCalledExactlyOnceWith('build-gate', expect.objectContaining({
    pick: { harness: 'codex_engine', model: null, effort: null, ultracode: false, engine_permission_mode: 'full_access' },
  }), {}, expect.objectContaining({ workItemId: '00000012-0000-4000-8000-000000000012', flowAgent: 'build' }),
  { workItemId: '00000012-0000-4000-8000-000000000012', flowAgent: 'build', expectedHolder: 'build-session' }));
});

/* A routed Start's go is the hand-off's, so its agent starts in the folder
   made for the hand-off's part, and the coordinator's card reads that
   folder's settings rather than the ones its own proposal names. */
it("reads a coordinator card's setting in the folder of the hand-off it starts through", async () => {
  host.readPermission.mockResolvedValue(claudeReading());
  const coordinator = handoffGate('build', { ask_id: 'Coordinator proposal', summary: 'Coordinator proposal', opened_seq: 5, handoff: undefined });
  const handoff = handoffGate('build', { ask_id: 'Hand-off', summary: 'Hand-off', opened_seq: 9,
    agent_folder: { path: '/work/alpha', base_ref: 'refs/heads/wi-12' } });
  const asks = [
    { ...coordinator, proposal: { ...coordinator.proposal!, start_line: 'Build the API part.', proposed_by_session_id: 'coord-1',
      proposed_by_name: 'coord-alpha' } } as FactoryAsk,
    { ...handoff, proposal: { ...handoff.proposal!, part_label: 'api' } } as FactoryAsk,
  ];
  const answer = vi.fn(async (): Promise<void> => undefined);
  const user = userEvent.setup();
  render(<WorkItemStartAsks workItemMode="manual" asks={asks} answer={answer} storeKey="store-a" projectId="p1" workItemId="00000012-0000-4000-8000-000000000012" />);
  await openDetails(/Coordinator proposal/);
  checksTab();
  const proposed = within(screen.getByRole('dialog'));
  expect(await proposed.findByText(permissionRow(claudeLine('Build')))).toBeVisible();
  await waitFor(() => expect(host.previewWorktree).toHaveBeenCalledWith(
    { ask_id: 'Hand-off', opened_seq: 9, work_item_id: '00000012-0000-4000-8000-000000000012', flow_agent: 'build', part_label: 'api' }));
  expect(host.readPermission).toHaveBeenCalledWith({ harness: 'claude_code', workingFolder: '/work/alpha', baseRef: 'refs/heads/wi-12' });
  expect(host.readPermission).not.toHaveBeenCalledWith({ harness: 'claude_code', workingFolder: '/work/alpha', baseRef: 'main' });
  expect(proposed.queryByRole('button', { name: 'Ask in the Inbox for this agent' })).toBeNull();
  await waitFor(() => expect(proposed.getByRole('button', { name: /^Start$/ })).toBeEnabled());
  await user.click(proposed.getByRole('button', { name: /^Start$/ }));
  await waitFor(() => expect(answer).toHaveBeenCalledExactlyOnceWith('Hand-off', expect.objectContaining({
    opened_seq: 9, start_line: 'Build the API part.', coordinator_proposal: { ask_id: 'Coordinator proposal', opened_seq: 5 },
    pick: { model: null, effort: null, ultracode: false },
  }), shown, expect.objectContaining({ workItemId: '00000012-0000-4000-8000-000000000012', flowAgent: 'build' }),
  { workItemId: '00000012-0000-4000-8000-000000000012', flowAgent: 'build', expectedHolder: null, partLabel: 'api' }));
});

it('reads the setting again when the workspace panel shows the card again, and not while it is hidden', async () => {
  host.readPermission.mockResolvedValue(claudeReading());
  const card = (visible: boolean) => <PanelLookProvider value={{ visible, returns: 0 }}>
    <WorkItemStartAsks workItemMode="manual" asks={[handoffGate('answer')]} workItemId="00000012-0000-4000-8000-000000000012" storeKey="owner" projectId="p1" answer={vi.fn()} />
  </PanelLookProvider>;
  const view = render(card(false));
  await openDetails();
  checksTab();
  await waitFor(() => expect(screen.getByRole('button', { name: 'Start' })).toBeVisible());
  expect(host.readPermission).not.toHaveBeenCalled();
  view.rerender(card(true));
  await waitFor(() => expect(host.readPermission).toHaveBeenCalledOnce());
  host.readPermission.mockResolvedValue(claudeReading({ unreadable: { scope: 'user', problem: 'not_json' } }));
  view.rerender(card(false));
  view.rerender(card(true));
  expect(await screen.findByText(unknownUser)).toBeVisible();
  expect(host.readPermission).toHaveBeenCalledTimes(2);
});

it('reads the setting again each time the user comes back to the workspace’s panels, as after a /config in Factory’s Terminal', async () => {
  host.readPermission.mockResolvedValue(claudeReading());
  const card = (returns: number) => <PanelLookProvider value={{ visible: true, returns }}>
    <WorkItemStartAsks workItemMode="manual" asks={[handoffGate('answer')]} workItemId="00000012-0000-4000-8000-000000000012" storeKey="owner" projectId="p1" answer={vi.fn()} />
  </PanelLookProvider>;
  const view = render(card(0));
  await openDetails();
  checksTab();
  expect(await screen.findByText(permissionRow(claudeLine('Answer')))).toBeVisible();
  host.readPermission.mockResolvedValue(claudeReading({ unreadable: { scope: 'user', problem: 'not_json' } }));
  view.rerender(card(0));
  expect(host.readPermission).toHaveBeenCalledOnce();
  view.rerender(card(1));
  expect(await screen.findByText(unknownUser)).toBeVisible();
  expect(host.readPermission).toHaveBeenCalledTimes(2);
});

/* A held go records the ask_first its work item's Mode set, or, from an
   older sidecar, the one the window sent. The card shows no pick either
   way, and its Retry launches the go as recorded. */
it.each([
  ['Claude Code go that recorded ask_first true', 'claude_code', true],
  ['Claude Code go that recorded ask_first false', 'claude_code', false],
  ['Codex tab go that recorded ask_first true', 'codex_tab', true],
  ['Codex tab go that recorded ask_first false', 'codex_tab', false],
  ['engine go that recorded ask_first true', 'codex_engine', true],
  ['engine go that recorded ask_first false', 'codex_engine', false],
] as const)('shows no Ask in the Inbox on a held %s, and its Retry launches the go as recorded', async (_label, harness, askFirst) => {
  host.readPermission.mockResolvedValue(harness === 'codex_tab' ? codexReading() : claudeReading());
  const held = { ask_id: 'answer-gate', opened_seq: 42, original_opening: false, work_kind: 'general', flow_agent: 'answer', state: 'approved',
    work_item_id: '00000012-0000-4000-8000-000000000012', session_id: null, start_line: 'Start answer on work item 00000012.',
    pick: { ...(harness !== 'claude_code' && { harness }), model: null, effort: null, ultracode: false, ask_first: askFirst,
      ...(harness === 'codex_engine' && { engine_permission_mode: 'read_only' as const }) } } as const;
  vi.mocked(readLaunchOpening).mockResolvedValue(held);
  host.heldSetup.mockResolvedValue({ code: 'setup_failed', output: 'Fix the checkout.', timedOut: false });
  host.launch.mockResolvedValue({ ok: true, agent: { workItemId: '00000012-0000-4000-8000-000000000012', sessionId: 'answer-12' } });
  const answer = vi.fn();
  render(<WorkItemStartAsks workItemMode="manual" asks={[handoffGate('answer', { state: 'answered', decision: 'start' }, harness)]} workItemId="00000012-0000-4000-8000-000000000012" storeKey="owner"
    projectId="p1" answer={answer} />);
  await openDetails();
  checksTab();
  const lines = { claude_code: claudeLine('Answer'), codex_tab: codexLine('Answer'), codex_engine: 'Answer changes no code, so it runs read only. '
    + 'Cowork refuses its requests to run anything outside its sandbox, with no ask.' };
  expect(await screen.findByText(permissionRow(lines[harness]))).toBeVisible();
  noAskInInbox();
  const retry = await screen.findByRole('button', { name: 'Retry' });
  await waitFor(() => expect(retry).toBeEnabled());
  await userEvent.click(retry);
  await waitFor(() => expect(host.launch).toHaveBeenCalledExactlyOnceWith('answer-gate', 'retry', expect.objectContaining({ expectedOpenedSeq: 42 })));
  expect(readLaunchOpening).toHaveBeenCalledWith('00000012-0000-4000-8000-000000000012', expect.any(AbortSignal), 'answer-gate');
  expect(screen.queryByText('The launch request changed. Check the picks and click Start to try again.')).toBeNull();
  expect(answer).not.toHaveBeenCalled();
});

it('sends no ask_first once a new proposal for the same ask moves the card from Claude Code to the engine', async () => {
  host.readPermission.mockResolvedValue(claudeReading());
  const answer = vi.fn().mockResolvedValue({ ok: true, agent: { workItemId: '00000012-0000-4000-8000-000000000012', sessionId: 'build-12' } });
  const user = userEvent.setup();
  const props = { workItemId: '00000012-0000-4000-8000-000000000012', storeKey: 'owner', projectId: 'p1', answer };
  const view = render(<WorkItemStartAsks workItemMode="manual" asks={[handoffGate('build', fullAccess)]} {...props} />);
  await openDetails();
  checksTab();
  await screen.findByText(permissionRow(claudeLine('Build')));
  noAskInInbox();
  view.rerender(<WorkItemStartAsks workItemMode="manual" asks={[handoffGate('build', fullAccess, 'codex_engine')]} {...props} />);
  expect(screen.getByRole('button', { name: 'Agents Codex · MindsHub' })).toBeVisible();
  expect(screen.getByText(permissionRow(engineLine('Build')))).toBeVisible();
  noAskInInbox();
  const start = screen.getByRole('button', { name: 'Start' });
  await waitFor(() => expect(start).toBeEnabled());
  await user.click(start);
  await waitFor(() => expect(answer).toHaveBeenCalledOnce());
  const pick = answer.mock.calls[0][1].pick;
  expect(pick).toEqual({ harness: 'codex_engine', model: null, effort: null, ultracode: false, engine_permission_mode: 'full_access' });
  expect(pick).not.toHaveProperty('ask_first');
});

/* A settings file the card reads as unknown stops the launch only after the
   branch, the go and the worktree exist, so Start stays off before any of
   them: a click and the chord send no answer and launch nothing. */
const unknownUser = permissionRow('Permissions: unknown, since ~/.claude/settings.json isn’t valid JSON. Claude Code skips that file, so the agent can’t start until you fix it.');
const configRefusal = "Next agent didn't start: Cowork couldn't read the agent's permission settings.";

async function expectNoStart(card: HTMLElement, answer: ReturnType<typeof vi.fn>) {
  const start = within(card).getByRole('button', { name: /^Start$/ });
  expect(start).toBeDisabled();
  await userEvent.click(start);
  await act(async () => { fireEvent.keyDown(start, { key: 'Enter', ctrlKey: true }); });
  expect(answer).not.toHaveBeenCalled();
  expect(host.launch).not.toHaveBeenCalled();
  expect(within(card).queryByText(/didn't start/)).toBeNull();
}

it.each([
  ['a user settings.json that isn’t JSON', { unreadable: { scope: 'user', problem: 'not_json' } },
    'Permissions: unknown, since ~/.claude/settings.json isn’t valid JSON. Claude Code skips that file, so the agent can’t start until you fix it.'],
  ['a repository settings.json Claude Code’s check rejects', { unreadable: { scope: 'project', problem: 'bad_shape' } },
    'Permissions: unknown, since .claude/settings.json doesn’t hold the settings Claude Code expects. Claude Code skips that file, so the agent can’t start until you fix it.'],
  ['a local settings file Cowork can’t read', { unreadable: { scope: 'local', problem: 'unreadable' } },
    'Permissions: unknown, since Cowork can’t read .claude/settings.local.json. The agent can’t start until you fix it.'],
] as const)('keeps Build’s Start off, as a warning, with %s', async (_label, fields, line) => {
  host.readPermission.mockResolvedValue(claudeReading(fields));
  host.previewWorktree.mockResolvedValue({ kind: 'ok', value: { held_by: null, holder_session_id: null, holder_busy: false,
    holder_background: false, holder_state_since: null, uncommitted: [], ports: {} } });
  const answer = vi.fn();
  render(<WorkItemStartAsks workItemMode="manual" asks={[handoffGate('build')]} workItemId="00000012-0000-4000-8000-000000000012" storeKey="owner" projectId="p1" answer={answer} />);
  await openDetails();
  checksTab();
  const row = await screen.findByText(permissionRow(line));
  expect(row.closest('li')).toHaveAttribute('data-level', 'warning');
  await expectNoStart(screen.getByRole('dialog'), answer);
});

it("keeps a coordinator's routed Start off while the hand-off's folder has a settings file Cowork can't use", async () => {
  host.readPermission.mockResolvedValue(claudeReading({ unreadable: { scope: 'user', problem: 'not_json' } }));
  const coordinator = handoffGate('answer', { ask_id: 'Coordinator proposal', summary: 'Coordinator proposal', opened_seq: 5, handoff: undefined });
  const asks = [
    { ...coordinator, proposal: { ...coordinator.proposal!, start_line: 'Answer it from the notes.', proposed_by_session_id: 'coord-1',
      proposed_by_name: 'coord-alpha' } } as FactoryAsk,
    handoffGate('answer', { ask_id: 'Hand-off', summary: 'Hand-off', opened_seq: 9 }),
  ];
  const answer = vi.fn();
  render(<WorkItemStartAsks workItemMode="manual" asks={asks} answer={answer} storeKey="store-a" projectId="p1" workItemId="00000012-0000-4000-8000-000000000012" />);
  await openDetails(/Coordinator proposal/);
  checksTab();
  const proposed = screen.getByRole('dialog');
  expect(await within(proposed).findByText(unknownUser)).toBeVisible();
  await expectNoStart(proposed, answer);
});

/* The line draws no row for a folder the ask doesn't name, since the go's
   --permission-mode outranks its settings, and Start stays on: the launcher
   reads the folder it makes. */
it('leaves Start on, with the line alone, for an ask that names no folder', async () => {
  host.readPermission.mockResolvedValue(claudeReading());
  const answer = vi.fn().mockResolvedValue({ ok: true, agent: { workItemId: '00000012-0000-4000-8000-000000000012', sessionId: 'answer-12' } });
  render(<WorkItemStartAsks workItemMode="manual" asks={[handoffGate('answer', { agent_folder: null })]} workItemId="00000012-0000-4000-8000-000000000012" storeKey="owner" projectId="p1" answer={answer} />);
  await openDetails();
  checksTab();
  expect((await screen.findByText(permissionRow(claudeLine('Answer')))).closest('li')).not.toHaveAttribute('data-level');
  expect(screen.queryByText(/^Folder settings:/)).toBeNull();
  const start = screen.getByRole('button', { name: 'Start' });
  await waitFor(() => expect(start).toBeEnabled());
  await userEvent.click(start);
  expect(answer).toHaveBeenCalledOnce();
});

/* The ask reopens with config_unreadable. Its note goes once a reading taken
   after the reopen named the file and a later one reads clean. */
it('drops the settings refusal with no click once the file it named reads again, and turns Start on', async () => {
  host.readPermission.mockResolvedValue(claudeReading({ unreadable: { scope: 'user', problem: 'not_json' } }));
  render(<WorkItemStartAsks workItemMode="manual" asks={[handoffGate('answer', { launch_failure_reason: 'config_unreadable' })]} workItemId="00000012-0000-4000-8000-000000000012" storeKey="owner"
    projectId="p1" answer={vi.fn()} />);
  const details = await openDetails();
  checksTab();
  expect(await screen.findByText(unknownUser)).toBeVisible();
  expect(screen.getByText(configRefusal)).toBeVisible();
  let answerRead: (reading: ClaudePermissionReading) => void = () => {};
  host.readPermission.mockImplementation(() => new Promise(resolve => { answerRead = resolve; }));
  act(() => { window.dispatchEvent(new Event('focus')); });
  /* The re-read hasn't answered: the line and the refusal stay. */
  expect(screen.getByText(configRefusal)).toBeVisible();
  expect(details.getByRole('button', { name: 'Start' })).toBeDisabled();
  await act(async () => { answerRead(claudeReading()); });
  await waitFor(() => expect(screen.queryByText(configRefusal)).toBeNull());
  expect(screen.getByText(permissionRow(claudeLine('Answer')))).toBeVisible();
  await waitFor(() => expect(details.getByRole('button', { name: 'Start' })).toBeEnabled());
});

/* The work item's page saw the file; the Inbox's copy, hidden then, reads
   only after the fix, and drops the refusal too. */
it("drops the settings refusal from a copy of the card that reads only after another copy saw the file and the file was fixed", async () => {
  host.readPermission.mockResolvedValue(claudeReading({ unreadable: { scope: 'user', problem: 'not_json' } }));
  const reopened = handoffGate('answer', { launch_failure_reason: 'config_unreadable' });
  const cards = (inboxShown: boolean) => <>
    <PanelLookProvider value={{ visible: true, returns: 0 }}>
      <WorkItemStartAsks workItemMode="manual" asks={[reopened]} workItemId="00000012-0000-4000-8000-000000000012" storeKey="owner" projectId="p1" answer={vi.fn()} />
    </PanelLookProvider>
    <PanelLookProvider value={{ visible: inboxShown, returns: 0 }}>
      <WorkItemStartAsks workItemMode="manual" asks={[reopened]} workItemId="00000012-0000-4000-8000-000000000012" storeKey="inbox" projectId="p1" answer={vi.fn()} />
    </PanelLookProvider>
  </>;
  const view = render(cards(false));
  expect((await screen.findAllByText(unknownUser))[0]).toBeInTheDocument();
  expect(screen.getAllByText(configRefusal)).toHaveLength(2);
  host.readPermission.mockResolvedValue(claudeReading());
  act(() => { window.dispatchEvent(new Event('focus')); });
  await waitFor(() => expect(screen.getAllByText(configRefusal)).toHaveLength(1));
  view.rerender(cards(true));
  await waitFor(() => expect(screen.queryByText(configRefusal)).toBeNull());
});

/* The other copy's reading from before the refusal says nothing about the
   file now, so its line stays until its own reading answers. */
it('keeps the settings refusal on a copy whose reading since the refusal hasn’t answered, though another copy saw the file', async () => {
  host.readPermission.mockResolvedValue(claudeReading());
  const gate = handoffGate('answer');
  const cards = (shown: FactoryAsk) => <>
    <WorkItemStartAsks workItemMode="manual" asks={[shown]} workItemId="00000012-0000-4000-8000-000000000012" storeKey="owner" projectId="p1" answer={vi.fn()} />
    <WorkItemStartAsks workItemMode="manual" asks={[shown]} workItemId="00000012-0000-4000-8000-000000000012" storeKey="inbox" projectId="p1" answer={vi.fn()} />
  </>;
  const view = render(cards(gate));
  await waitFor(() => expect(screen.getAllByText(permissionRow(claudeLine('Answer')))).toHaveLength(2));
  const reads = host.readPermission.mock.calls.length;
  host.readPermission.mockResolvedValueOnce(claudeReading({ unreadable: { scope: 'user', problem: 'not_json' } }))
    .mockImplementationOnce(() => new Promise(() => {}));
  const reopened = { ...gate, launch_failure_reason: 'config_unreadable' } as const;
  view.rerender(cards(reopened));
  expect((await screen.findAllByText(unknownUser))[0]).toBeInTheDocument();
  await act(async () => {});
  /* Draw both copies again, as a new snapshot of the asks does. */
  view.rerender(cards({ ...reopened }));
  expect(host.readPermission).toHaveBeenCalledTimes(reads + 2);
  expect(screen.getAllByText(configRefusal)).toHaveLength(2);
});

/* The card's own launch refused before the ask reopened: its own line goes
   the same way. */
it("drops this card's own settings refusal once the file it named reads again, before the ask reopens", async () => {
  host.readPermission.mockResolvedValue(claudeReading());
  host.previewWorktree.mockResolvedValue({ kind: 'ok', value: { held_by: null, holder_session_id: null, holder_busy: false,
    holder_background: false, holder_state_since: null, uncommitted: [], ports: {} } });
  const answer = vi.fn().mockImplementation(async () => {
    host.readPermission.mockResolvedValue(claudeReading({ unreadable: { scope: 'user', problem: 'not_json' } }));
    return { ok: false, refusal: { code: 'launch_failed', reason: 'config_unreadable' } };
  });
  render(<WorkItemStartAsks workItemMode="manual" asks={[handoffGate('answer')]} workItemId="00000012-0000-4000-8000-000000000012" storeKey="owner" projectId="p1" answer={answer} />);
  await openDetails();
  checksTab();
  const start = await screen.findByRole('button', { name: 'Start' });
  await waitFor(() => expect(start).toBeEnabled());
  await userEvent.click(start);
  expect(await screen.findByText(unknownUser)).toBeVisible();
  /* On the card and on its row. */
  expect(screen.getAllByText("Answer didn't start: Cowork couldn't read the agent's permission settings.")).toHaveLength(2);
  host.readPermission.mockResolvedValue(claudeReading());
  act(() => { window.dispatchEvent(new Event('focus')); });
  await waitFor(() => expect(screen.queryByText(/didn't start/)).toBeNull());
});

it.each([
  ['the first reading after the refusal names no file, as for a worktree .mcp.json that isn’t JSON', 'config_unreadable', configRefusal],
  ['the refusal had another reason', 'worktree_failed', "Next agent didn't start: Cowork couldn't prepare its worktree."],
] as const)('keeps the refusal when %s', async (_label, reason, note) => {
  host.readPermission.mockResolvedValue(claudeReading());
  render(<WorkItemStartAsks workItemMode="manual" asks={[handoffGate('answer', { launch_failure_reason: reason })]} workItemId="00000012-0000-4000-8000-000000000012" storeKey="owner"
    projectId="p1" answer={vi.fn()} />);
  await openDetails();
  checksTab();
  expect(await screen.findByText(permissionRow(claudeLine('Answer')))).toBeVisible();
  act(() => { window.dispatchEvent(new Event('focus')); });
  await waitFor(() => expect(host.readPermission.mock.calls.length).toBeGreaterThanOrEqual(2));
  expect(screen.getByText(note)).toBeVisible();
});

it('keeps the settings refusal while the file still reads as unknown, and while the first reading after it has not answered', async () => {
  host.readPermission.mockImplementation(() => new Promise(() => {}));
  render(<WorkItemStartAsks workItemMode="manual" asks={[handoffGate('answer', { launch_failure_reason: 'config_unreadable' })]} workItemId="00000012-0000-4000-8000-000000000012" storeKey="owner"
    projectId="p1" answer={vi.fn()} />);
  await openDetails();
  checksTab();
  expect(screen.getByText(configRefusal)).toBeVisible();
  host.readPermission.mockResolvedValue(claudeReading({ unreadable: { scope: 'user', problem: 'not_json' } }));
  act(() => { window.dispatchEvent(new Event('focus')); });
  expect(await screen.findByText(unknownUser)).toBeVisible();
  expect(screen.getByText(configRefusal)).toBeVisible();
  const reads = host.readPermission.mock.calls.length;
  act(() => { window.dispatchEvent(new Event('focus')); });
  await waitFor(() => expect(host.readPermission).toHaveBeenCalledTimes(reads + 1));
  await act(async () => {});
  expect(screen.getByText(configRefusal)).toBeVisible();
  expect(screen.getByRole('button', { name: 'Start' })).toBeDisabled();
});

it("asks to start the next agent, leads its picks with who runs on them and offers Not now under the checks", async () => {
  const row = ask('handoff-build', { kind: 'next_agent', work_item_id: '00000012-0000-4000-8000-000000000012', session_id: 'start-12', opened_seq: 51,
    summary: 'Ready to build', handoff: { kind: 'next', flow_agent: 'start_work', report_written: true },
    proposal: { flow_agent: 'build', harness: 'claude_code', launch_mode: 'own_login', model: 'claude-opus-5-5', effort: 'high', ultracode: false,
      start_line: 'Build work item 00000012.', proposed_by_session_id: null, proposed_by_name: null } });
  const answer = vi.fn().mockResolvedValue({ ask_id: 'handoff-build', state: 'answered' });
  const user = userEvent.setup();
  render(<WorkItemStartAsks workItemMode="manual" asks={[row]} workItemId="00000012-0000-4000-8000-000000000012" storeKey="owner" projectId="p1" answer={answer}
    models={[{ id: 'claude-opus-5-5', name: 'Opus 5.5' }]}
    modelMeta={{ modelEfforts: { 'claude-opus-5-5': { efforts: ['low', 'medium', 'high', 'xhigh', 'max'] } } }} />);
  await openDetails();
  checksTab();
  expect(screen.getByRole('heading', { name: 'Start Build?' })).toBeVisible();
  expect(screen.queryByText(/suggests these picks/)).toBeNull();
  const effort = screen.getByRole('button', { name: 'Effort' });
  expect(effort).toHaveTextContent(/^High$/);
  const start = screen.getByRole('button', { name: 'Start' });
  /* The popup's foot holds the picks, led by who runs on them, then Not now and Start. */
  const foot = effort.closest<HTMLElement>('.factory-ask-details__actions')!;
  expect(foot).toContainElement(start);
  expect(foot).toContainElement(screen.getByText('Build runs on'));
  const notNow = within(foot).getByRole('button', { name: 'Not now' });
  expect([...foot.querySelectorAll('button')].slice(-2)).toEqual([notNow, start]);
  expect(start.parentElement).toBe(notNow.parentElement);
  expect(start.parentElement).toHaveClass('factory-ask-details__buttons');
  await user.click(effort);
  await user.click(await screen.findByRole('menuitemradio', { name: 'Medium' }));
  expect(screen.getByRole('button', { name: 'Effort' })).toHaveTextContent(/^Medium$/);
  await waitFor(() => expect(notNow).toBeEnabled());
  await user.click(notNow);
  expect(answer).toHaveBeenCalledExactlyOnceWith('handoff-build', { decision: 'not_now', opened_seq: 51, memory_level: null });
  expect(host.launch).not.toHaveBeenCalled();
});

it.each([null, 'sonnet'])('marks a suggested harness with model %s and no effort until the pick changes', async model => {
  const suggested = { harness: 'claude_code', model, effort: null, ultracode: false } as const;
  const row = ask('handoff-build', { kind: 'next_agent', work_item_id: '00000012-0000-4000-8000-000000000012', session_id: 'start-12', opened_seq: 51,
    summary: 'Ready to build', handoff: { kind: 'next', flow_agent: 'start_work', report_written: true },
    proposal: { ...suggested, flow_agent: 'build', launch_mode: 'own_login',
      start_line: 'Build work item 00000012.', proposed_by_session_id: null, proposed_by_name: null,
      suggestion: { by: 'start_work', pick: suggested } } });
  const user = userEvent.setup();
  render(<WorkItemStartAsks workItemMode="manual" asks={[row]} workItemId="00000012-0000-4000-8000-000000000012" storeKey="owner" projectId="p1" answer={vi.fn()} />);
  await openDetails();
  checksTab();
  const harness = screen.getByRole('button', { name: /^Agents Claude/ });
  expect(harness).toHaveTextContent('Suggested');
  const menu = screen.getByRole('combobox', { name: 'Model' });
  expect(menu).toHaveTextContent(model ? /^Sonnet$/ : /^Model$/);
  expect(screen.getByRole('button', { name: 'Effort' })).toHaveTextContent(/^Effort$/);
  if (model) {
    await user.click(menu);
    await user.click(await screen.findByRole('option', { name: 'Opus' }));
    expect(harness).not.toHaveTextContent('Suggested');
    await user.click(menu);
    await user.click(await screen.findByRole('option', { name: 'Sonnet' }));
    expect(harness).toHaveTextContent('Suggested');
  }
  await user.click(harness);
  await user.click(await screen.findByRole('menuitemradio', { name: 'Codex · your sign-in' }));
  expect(screen.getByRole('button', { name: /^Agents Codex/ })).not.toHaveTextContent('Suggested');
});

it("names the agent that suggested the picks beside the title, and tags the effort pill while it holds the suggestion", async () => {
  const row = ask('handoff-build', { kind: 'next_agent', work_item_id: '00000012-0000-4000-8000-000000000012', session_id: 'start-12', opened_seq: 51,
    summary: 'Ready to build', handoff: { kind: 'next', flow_agent: 'start_work', report_written: true },
    proposal: { flow_agent: 'build', harness: 'claude_code', launch_mode: 'own_login', model: 'claude-opus-5-5', effort: 'high', ultracode: false,
      start_line: 'Build work item 00000012.', proposed_by_session_id: null, proposed_by_name: null,
      suggestion: { by: 'start_work', pick: { harness: 'claude_code', model: 'claude-opus-5-5', effort: 'high', ultracode: false } } } });
  const user = userEvent.setup();
  render(<WorkItemStartAsks workItemMode="manual" asks={[row]} workItemId="00000012-0000-4000-8000-000000000012" storeKey="owner" projectId="p1" answer={vi.fn()}
    models={[{ id: 'claude-opus-5-5', name: 'Opus 5.5' }]}
    modelMeta={{ modelEfforts: { 'claude-opus-5-5': { efforts: ['low', 'medium', 'high', 'xhigh', 'max'] } } }} />);
  await openDetails();
  checksTab();
  const title = screen.getByRole('heading', { name: 'Start Build?' });
  expect(title.parentElement).toHaveTextContent(/^Start Build\?Plan suggests these picks$/);
  expect(screen.getByText('Plan suggests these picks')).toHaveClass('factory-ask__suggester');
  const effort = () => screen.getByRole('button', { name: 'Effort' });
  expect(effort()).toHaveTextContent(/^HighSuggested$/);
  await user.click(effort());
  await user.click(await screen.findByRole('menuitemradio', { name: 'Medium' }));
  expect(effort()).toHaveTextContent(/^Medium$/);
  expect(screen.getByText('Plan suggests these picks')).toBeVisible();
  await user.click(effort());
  await user.click(await screen.findByRole('menuitemradio', { name: 'High' }));
  expect(effort()).toHaveTextContent(/^HighSuggested$/);
});

/* What an answered hand-off card shows: its picks, Start or Retry, one
   answered line, or only its heading and summary. */
type CardView = 'composer' | 'folded' | 'header' | 'gone';
const CARD_STATES = ['open', 'launching', 'held', 'saved', 'claimed', 'claimed_held', 'used'] as const;
const CARD_VIEWS: readonly CardView[] = ['composer', 'folded', 'header', 'gone'];

interface MatrixCell {
  id: string;
  harness: StartHarness;
  state: typeof CARD_STATES[number];
  expected: CardView;
}

function matrixCell(raw: { id: string; harness: string; state: string; expected: string }): MatrixCell {
  if (!START_HARNESSES.includes(raw.harness as StartHarness) || !CARD_STATES.includes(raw.state as MatrixCell['state'])
    || !CARD_VIEWS.includes(raw.expected as CardView)) throw new Error('Bad matrix cell ' + raw.id);
  return raw as MatrixCell;
}

const matrixCells: readonly MatrixCell[] = matrixFile.cells.map(matrixCell);

function cardView(askId: string): CardView {
  const card = document.querySelector<HTMLElement>(`[data-factory-ask="${askId}"]`);
  if (!card) return 'gone';
  if (card.classList.contains('factory-ask--answered-line')) return 'folded';
  return within(card).queryAllByRole('button', { name: /^(Start|Preparing|Retry|Agents )/ }).length > 0 ? 'composer' : 'header';
}

function startedPick(harness: StartHarness): FactoryStartPick {
  return { ...(harness !== 'claude_code' && { harness }), model: null, effort: null, ultracode: false };
}

/* The work item's go record for a hand-off, as the sidecar's launch-opening read returns it. */
function goRecord(flow_agent: 'answer' | 'build', fields: Pick<FactoryLaunchOpening, 'state' | 'session_id' | 'pick'>): FactoryLaunchOpening {
  return { ask_id: `${flow_agent}-gate`, work_item_id: '00000012-0000-4000-8000-000000000012', opened_seq: 42, original_opening: false, work_kind: 'general', flow_agent,
    start_line: `Start ${flow_agent} on work item 00000012.`, ...fields };
}

const setupFailed = { code: 'setup_failed', output: 'Fix the checkout.', timedOut: false } as const;

async function showCell(cell: MatrixCell): Promise<CardView> {
  /* Every cell draws the same ask, and one cell's start never ends. */
  forgetStartRecords();
  vi.mocked(readLaunchOpening).mockReset().mockResolvedValue(null);
  host.heldSetup.mockReset().mockResolvedValue(cell.state === 'held' || cell.state === 'claimed_held' ? setupFailed : null);
  host.readPermission.mockReset().mockImplementation(async target => target.harness === 'codex_tab' ? codexReading() : claudeReading());
  const open = handoffGate('answer', {}, cell.harness);
  const answered: FactoryAsk = { ...open, state: 'answered', decision: 'start' };
  const pick = startedPick(cell.harness);
  const record = cell.state === 'open' ? null
    : cell.state === 'used' ? goRecord('answer', { state: 'used', session_id: 'answer-12', pick })
      : goRecord('answer', { state: 'approved', session_id: cell.state === 'claimed' || cell.state === 'claimed_held' ? 'answer-12' : null, pick });
  const props = { workItemId: '00000012-0000-4000-8000-000000000012', storeKey: 'owner', projectId: 'p1' };
  if (cell.state === 'launching') {
    /* The user's own Start, whose launch hasn't come back when the ask's answer arrives. */
    const answer = vi.fn(() => new Promise<never>(() => undefined));
    const view = render(<WorkItemStartAsks workItemMode="manual" asks={[open]} answer={answer} {...props} />);
    await openDetails();
    const start = screen.getByRole('button', { name: 'Start' });
    await waitFor(() => expect(start).toBeEnabled());
    await userEvent.click(start);
    await waitFor(() => expect(answer).toHaveBeenCalledOnce());
    vi.mocked(readLaunchOpening).mockResolvedValue(record);
    view.rerender(<WorkItemStartAsks workItemMode="manual" asks={[answered]} answer={answer} {...props} />);
  } else {
    vi.mocked(readLaunchOpening).mockResolvedValue(record);
    render(<WorkItemStartAsks workItemMode="manual" asks={[cell.state === 'open' ? open : answered]} answer={vi.fn()} {...props} />);
  }
  await waitFor(() => expect(readLaunchOpening).toHaveBeenCalled());
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)); });
  const view = cardView('answer-gate');
  cleanup();
  return view;
}

/* The both-ways check: the head folds a card only once its go started an
   agent, and every card the base offered Start or Retry on keeps it. With
   ANSWERED_MATRIX_OUT set, the test writes what this build shows instead,
   which is how each base column was captured: Claude Code's and Codex ·
   MindsHub's at the fold's first base, and Codex · your sign-in's at the
   commit the fold merged onto, the first that had that harness. */
it('folds only a started go in the answered-card matrix, and keeps Start wherever the base offered it', async () => {
  const seen: Record<string, CardView> = {};
  for (const cell of matrixCells) seen[cell.id] = await showCell(cell);
  const out = process.env.ANSWERED_MATRIX_OUT;
  if (out) {
    writeFileSync(out, JSON.stringify(seen, null, 2) + '\n');
    return;
  }
  /* Every harness Start offers has its cells, and each cell its one base. */
  expect(new Set(matrixCells.map(cell => cell.harness))).toEqual(new Set(START_HARNESSES));
  const bases: readonly Record<string, string>[] = [baseColumn, codexTabBaseColumn];
  expect(matrixCells.filter(cell => cell.harness !== 'anton' && bases.filter(column => cell.id in column).length !== 1).map(cell => cell.id)).toEqual([]);
  expect(seen).toEqual(Object.fromEntries(matrixCells.map(cell => [cell.id, cell.expected])));
  const base: Record<string, string> = Object.assign({}, ...bases);
  const lostStart = matrixCells.filter(cell => base[cell.id] === 'composer' && seen[cell.id] !== 'composer');
  expect(lostStart.map(cell => cell.state).filter(state => state !== 'claimed' && state !== 'used')).toEqual([]);
}, 60_000);

it.each([
  { harness: 'anton', label: 'Anton' },
  { harness: 'codex_engine', label: 'Codex · MindsHub' },
  { harness: 'codex_tab', label: 'Codex · your sign-in' },
  { harness: 'claude_code', label: 'Claude · your sign-in' },
] as const)('leaves an answered Start Build? off the page once its go started Build on $label, since History holds it', async ({ harness }) => {
  host.readPermission.mockResolvedValue(claudeReading());
  vi.mocked(readLaunchOpening).mockResolvedValue(goRecord('build', { state: 'used', session_id: 'build-12', pick: startedPick(harness) }));
  render(<WorkItemStartAsks workItemMode="manual" asks={[handoffGate('build', { state: 'answered', decision: 'start' })]} workItemId="00000012-0000-4000-8000-000000000012" storeKey="owner"
    projectId="p1" answer={vi.fn()} />);
  await waitFor(() => expect(readLaunchOpening).toHaveBeenCalled());
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)); });
  expect(cardView('build-gate')).toBe('gone');
  expect(screen.queryByRole('region', { name: /needs? you/ })).toBeNull();
});

it.each([
  { go: 'codex_engine', proposal: 'claude_code', agents: 'Codex · MindsHub', line: engineLine('Build'), other: /starts in Claude Code’s/ },
  { go: 'codex_tab', proposal: 'claude_code', agents: 'Codex · your sign-in', line: codexLine('Build'), other: /starts in Claude Code’s/ },
  { go: 'claude_code', proposal: 'codex_tab', agents: 'Claude · your sign-in', line: claudeLine('Build'), other: /outside its sandbox/ },
] as const)("names the permission of $agents, the go it holds, on an answered card whose proposal suggested $proposal",
  async ({ go, proposal, agents, line, other }) => {
    host.readPermission.mockImplementation(async target => target.harness === 'codex_tab' ? codexReading() : claudeReading());
    host.heldSetup.mockResolvedValue(setupFailed);
    vi.mocked(readLaunchOpening).mockResolvedValue(goRecord('build', { state: 'approved', session_id: null, pick: startedPick(go) }));
    render(<WorkItemStartAsks workItemMode="manual" asks={[handoffGate('build', { state: 'answered', decision: 'start' }, proposal)]} workItemId="00000012-0000-4000-8000-000000000012" storeKey="owner"
      projectId="p1" answer={vi.fn()} />);
    await openDetails();
    checksTab();
    expect(await screen.findByRole('button', { name: 'Retry' })).toBeVisible();
    expect(screen.getByRole('button', { name: `Agents ${agents}` })).toBeVisible();
    expect(await screen.findByText(permissionRow(line))).toBeVisible();
    expect(screen.queryByText(other)).toBeNull();
  });

it("reads Codex's settings and checks after a switch to the user's own Codex, and keeps Start off while its CLI is missing", async () => {
  host.readPermission.mockImplementation(async target => target.harness === 'codex_tab' ? codexReading() : claudeReading());
  host.preflight.mockImplementation(async harness => harness === 'codex_tab' ? [{ code: 'codex_missing', level: 'refusal' }] : []);
  const user = userEvent.setup();
  render(<WorkItemStartAsks workItemMode="manual" asks={[handoffGate('build')]} workItemId="00000012-0000-4000-8000-000000000012" storeKey="owner" projectId="p1" answer={vi.fn()} />);
  await openDetails();
  checksTab();
  await screen.findByText(permissionRow(claudeLine('Build')));
  await waitFor(() => expect(screen.getByRole('button', { name: 'Start' })).toBeEnabled());
  await pickHarness(user, 'Claude · your sign-in', 'Codex · your sign-in');
  expect(screen.getByRole('button', { name: 'Agents Codex · your sign-in' })).toBeVisible();
  /* Codex reads only its own config, so its read names no folder. */
  await waitFor(() => expect(host.readPermission).toHaveBeenLastCalledWith({ harness: 'codex_tab', workingFolder: null, baseRef: null }));
  /* Its config check reads the folder the ask names, with the ref the go makes its worktree at. */
  expect(host.preflight).toHaveBeenCalledWith('codex_tab', [{ path: '/work/alpha', baseRef: 'main', includeCopy: true }]);
  expect(await screen.findByText("The Codex CLI isn't installed on this computer")).toBeVisible();
  expect(screen.queryByText(claudeLine('Build'))).toBeNull();
  expect(screen.getByRole('button', { name: 'Start' })).toBeDisabled();
});

/* The answer's launch is pinned in useFactoryAsks.test.tsx. */
it("answers a hand-off's Build on the user's own Codex, sending the Codex tab pick with no ask_first", async () => {
  host.readPermission.mockResolvedValue(codexReading({ approvalPolicy: 'never' }));
  const agent = { workItemId: '00000012-0000-4000-8000-000000000012', sessionId: 'build-12' };
  const answer = vi.fn().mockResolvedValue({ ok: true, agent });
  const user = userEvent.setup();
  const gate = handoffGate('build');
  const codex = { ...gate, proposal: { ...gate.proposal!, harness: 'codex_tab', launch_mode: null, effort: 'ultra' } } as FactoryAsk;
  render(<WorkItemStartAsks workItemMode="manual" asks={[codex]} workItemId="00000012-0000-4000-8000-000000000012" storeKey="owner" projectId="p1" answer={answer} />);
  await openDetails();
  checksTab();
  expect(screen.getByRole('button', { name: 'Agents Codex · your sign-in' })).toBeVisible();
  expect(await screen.findByText(permissionRow(codexLine('Build')))).toBeVisible();
  noAskInInbox();
  expect(host.readPermission).toHaveBeenCalledExactlyOnceWith({ harness: 'codex_tab', workingFolder: null, baseRef: null });
  const start = screen.getByRole('button', { name: 'Start' });
  await waitFor(() => expect(start).toBeEnabled());
  await user.click(start);
  await waitFor(() => expect(answer).toHaveBeenCalledOnce());
  expect(answer.mock.calls[0][1]).toMatchObject({ decision: 'start', start_line: 'Start build on work item 00000012.',
    pick: { harness: 'codex_tab', model: null, effort: 'ultra', ultracode: false } });
  expect(answer.mock.calls[0][1].pick).not.toHaveProperty('ask_first');
});

/* What a card shows of "Ask in the Inbox for this agent" and of its
   permission line: the button's state before any click, whether the line
   that says how the agent's asks reach the Inbox shows after the cell's
   action, how that line says the agent starts, and whether Start's pick
   carries ask_first. */
type AskFirstShown = 'pressed' | 'unpressed' | 'none';
const ASK_FIRST_SHOWN: readonly AskFirstShown[] = ['pressed', 'unpressed', 'none'];

/* How the line says the agent starts: a Claude Code agent in Claude Code's
   default mode or its auto mode, a Codex agent ask-first, in Manual's words
   for a Codex tab ('asks_first') or for an engine writer, which asks once
   its plan is approved ('after_plan'), or in Auto's "starts as in Manual",
   and null where it says none of these,
   as where the card says that an agent's asks reach nobody, or no line. */
type AskFirstStarts = 'default' | 'auto' | 'asks_first' | 'after_plan' | 'as_manual' | null;
const ASK_FIRST_STARTS: readonly AskFirstStarts[] = ['default', 'auto', 'asks_first', 'after_plan', 'as_manual', null];

interface AskFirstView {
  shown: AskFirstShown;
  detail: boolean;
  sent: boolean;
  starts: AskFirstStarts;
}

const ASK_FIRST_FIELDS = ['shown', 'detail', 'sent', 'starts'] as const satisfies readonly (keyof AskFirstView)[];

/* 'card' is a hand-off's Start Build? card, and 'prepared' is Plan's
   card on a work item the coordinator prepares (PreparedStartCard), which
   opens on the harness its kind's row names. */
const ASK_FIRST_SURFACES = ['card', 'prepared'] as const;

interface AskFirstCell {
  id: string;
  surface: typeof ASK_FIRST_SURFACES[number];
  harness: StartHarness;
  setting: string;
  action: 'none' | 'click';
  remembered?: 'off';
  /* The work item's Mode, or null where the page doesn't know it. */
  mode: WorkItemMode | null;
  /* The model the hand-off's proposal or the kind's row names; null names none. */
  model: string | null;
  expected: AskFirstView;
}

/* A cell as a cells file holds it. */
interface RawAskFirstCell {
  readonly id: string;
  readonly surface: string;
  readonly harness: string;
  readonly setting: string;
  readonly action: string;
  readonly remembered?: string;
  readonly mode: string | null;
  readonly model: string | null;
  readonly expected: { readonly shown: string; readonly detail: boolean; readonly sent: boolean; readonly starts: string | null };
}

/* What an older build's settings read also sent for a Claude Code agent:
   the defaultMode the user's own files set, null where none sets one, and
   where it came from. Each Claude Code cell's reading still carries them.
   Neither the base column's build nor this one reads them, so the cells of
   these settings show the same line. */
interface BaseClaudeSetting {
  readonly defaultMode: string | null;
  readonly source: 'builtin' | 'user';
}

/* The rest of that older build's Claude Code reading. */
const BASE_CLAUDE_READING = {
  refusedBypassFallback: false, notApplied: null, sharedSettingsUnread: false, userAllowRules: false, claudeVersion: '2.1.337',
  settingsFile: '/Users/dev/.claude/settings.json',
} as const;

function settingReading(setting: BaseClaudeSetting, fields: Partial<ClaudePermissionReading> = {}): ClaudePermissionReading {
  return { ...BASE_CLAUDE_READING, ...setting, ...claudeReading(fields) };
}

/* The rest of the base's Codex reading, for the copy its card offered, which
   this build's reading leaves out and its card reads none of. */
const BASE_CODEX_READING = { fileKeys: ['approval_policy', 'sandbox_mode'], rulesFile: '/Users/dev/.codex/rules/default.rules' } as const;

function codexSettingReading(fields: Partial<CodexPermissionReading> = {}): CodexPermissionReading {
  return { ...BASE_CODEX_READING, ...codexReading(fields) };
}

/* Each card setting, by harness and setting: what the settings read answers,
   and the ask's own fields. 'auto_off' is a Claude Code settings file that
   sets disableAutoMode and no defaultMode, which the older read named as
   Claude Code's default mode. A Codex tab's 'managed_never' is an
   administrator's file that turns its asks off, which outranks the launch.
   The engine reads no setting: its ask carries the Code Project's mode, Ask
   for approval unless the fields say Full access or Read only. Anton reads none either, and its Build card's ask carries a write
   approval that holds every write, so the card draws no line on it. */
const ASK_FIRST_SETTINGS: Readonly<Record<string, { reading: ClaudePermissionReading | CodexPermissionReading | null; fields?: Partial<FactoryAsk> }>> = {
  'anton/none': { reading: null, fields: { anton_write_approval: { on: true, unchecked: 'all' } } },
  'claude_code/builtin': { reading: settingReading({ defaultMode: null, source: 'builtin' }) },
  'claude_code/default': { reading: settingReading({ defaultMode: 'default', source: 'user' }) },
  'claude_code/acceptEdits': { reading: settingReading({ defaultMode: 'acceptEdits', source: 'user' }) },
  'claude_code/plan': { reading: settingReading({ defaultMode: 'plan', source: 'user' }) },
  'claude_code/auto': { reading: settingReading({ defaultMode: 'auto', source: 'user' }) },
  'claude_code/dontAsk': { reading: settingReading({ defaultMode: 'dontAsk', source: 'user' }) },
  'claude_code/bypassPermissions': { reading: settingReading({ defaultMode: 'bypassPermissions', source: 'user' }) },
  'claude_code/auto_off': { reading: settingReading({ defaultMode: 'default', source: 'builtin' }, { autoModeDisabled: true }) },
  'claude_code/unreadable_none': { reading: null },
  'codex_tab/asks': { reading: codexSettingReading() },
  'codex_tab/skips': { reading: codexSettingReading({ approvalPolicy: 'never' }) },
  'codex_tab/managed_never': { reading: codexSettingReading({
    approvalPolicy: 'never', adminFile: { layer: 'managed', path: '/etc/codex/managed_config.toml' },
    managed: { path: '/etc/codex/managed_config.toml', keys: ['approval_policy'] } }) },
  'codex_engine/supervised': { reading: null },
  'codex_engine/read_only': { reading: null, fields: { permission: { engine_mode: 'read_only', skips_asks: false } } },
  'codex_engine/full_access': { reading: null, fields: fullAccess },
};

/* askFirstMatrix.json's card cells, which name no Mode or model: each
   renders a Manual work item whose proposal names no model, and its line
   names how Manual starts the agent wherever it shows.
   askFirstMatrix.modes.json holds the Mode axis. */
function manualCell(raw: (typeof askFirstFile.cells)[number]): RawAskFirstCell {
  let starts: AskFirstStarts = 'asks_first';
  if (raw.harness === 'claude_code') starts = 'default';
  else if (raw.harness === 'codex_engine') starts = 'after_plan';
  return { ...raw, mode: 'manual', model: null, expected: { ...raw.expected, starts: raw.expected.detail ? starts : null } };
}

function askFirstCell(raw: RawAskFirstCell): AskFirstCell {
  const { expected } = raw;
  if (!isOneOf(ASK_FIRST_SURFACES, raw.surface) || !isOneOf(START_HARNESSES, raw.harness) || !(`${raw.harness}/${raw.setting}` in ASK_FIRST_SETTINGS)
    || (raw.surface === 'prepared' && raw.harness === 'anton') || (raw.action !== 'none' && raw.action !== 'click')
    || (raw.remembered !== undefined && raw.remembered !== 'off') || (raw.mode !== null && !isOneOf(WORK_ITEM_MODES, raw.mode))
    || !isOneOf(ASK_FIRST_SHOWN, expected.shown) || !ASK_FIRST_STARTS.includes(expected.starts as AskFirstStarts)) {
    throw new Error('Bad ask-first cell ' + raw.id);
  }
  return raw as AskFirstCell;
}

const askFirstCells: readonly AskFirstCell[] = [
  ...askFirstFile.cells.filter(cell => cell.surface === 'card').map(manualCell),
  ...askFirstModesFile.cells,
].map(askFirstCell);

const PREPARED_ITEM = '00000013-0000-4000-8000-000000000013';

/* Plan's first start, open with no go, as Create leaves it on a work item of
   no kind, with the setting's own fields. The card takes its harness from the kind's row. */
const preparedStart = (fields: Partial<FactoryAsk> = {}) => ask('start-13', {
  kind: 'next_agent', work_item_id: PREPARED_ITEM, opened_seq: 12, source: 'sidecar', handoff: null, agent_folder: { path: '/work/alpha', base_ref: 'main' },
  proposal: { flow_agent: 'start_work', harness: 'claude_code', launch_mode: 'own_login', model: null, effort: null, ultracode: false,
    start_line: 'Start work on the work item.', proposed_by_session_id: null, proposed_by_name: null },
  ...fields,
});

/* The row for a work item of no kind, as the sidecar's prefill read answers it, on the cell's harness and model. */
function preparedRow({ harness, model }: AskFirstCell): ResolvedStartPrefill {
  return { prefill: { harness, launch_mode: harness === 'claude_code' ? 'own_login' : null, model, effort: 'high', ultracode: false, mode: 'manual' },
    prefill_source: 'kind_of_work_table' };
}

/* What the sidecar answers a cell's page through fetch: the remembered Ask
   in the Inbox that an older build read from the claude-ask-first route,
   where off answers off and a cell with none answers nothing, and on Plan's
   prepared card the kind's row, which names the cell's model. The older
   build kept the answer it read in rememberedAskFirst.ts, which each cell
   drops first, so that every cell reads its own. Neither the base column's
   build nor this one has that module or reads that route, so a remembered
   answer reaches nothing, which both columns show. */
async function answerSidecar(cell: AskFirstCell): Promise<{ restore: () => void }> {
  const remembered = import.meta.glob<{ resetRememberedAskFirstForTests: () => void }>('./rememberedAskFirst.ts');
  for (const load of Object.values(remembered)) (await load()).resetRememberedAskFirstForTests();
  const real = globalThis.fetch;
  const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
  const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (url.endsWith('/factory/claude-ask-first')) return cell.remembered === 'off' ? json({ on: false }) : new Response('', { status: 404 });
    if (cell.surface === 'prepared' && new URL(url).pathname.endsWith(FACTORY_START_PREFILL_PATH)) return json(preparedRow(cell));
    return real(input, init);
  });
  return { restore: () => spy.mockRestore() };
}

/* The page's Mode, where the cell's page knows it. */
function modeProps(cell: AskFirstCell): { workItemMode?: WorkItemMode } {
  return cell.mode === null ? {} : { workItemMode: cell.mode };
}

/* Opens the cell's Build card, on the proposal's model, once its Start is
   on and the settings read has answered, and gives its Start. */
async function openAskFirstCard(cell: AskFirstCell, answer: AnswerAsk): Promise<HTMLElement> {
  const gate = handoffGate('build', ASK_FIRST_SETTINGS[`${cell.harness}/${cell.setting}`].fields, cell.harness);
  const proposed = { ...gate, proposal: { ...gate.proposal!, model: cell.model } };
  render(<WorkItemStartAsks asks={[proposed]} workItemId="00000012-0000-4000-8000-000000000012" storeKey="owner" projectId="p1" {...modeProps(cell)}
    answer={answer} />);
  await openDetails();
  checksTab();
  const start = screen.getByRole('button', { name: 'Start' });
  await waitFor(() => expect(start).toBeEnabled());
  if (cell.harness === 'claude_code' || cell.harness === 'codex_tab') await waitFor(() => expect(host.readPermission).toHaveBeenCalled());
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
  /* Every card shows its permission line, apart from a reading that answers
     nothing, so a cell with no button can't pass on a line that never drew. */
  expect(document.querySelector('[data-factory-permission]') !== null).toBe(cell.harness !== 'anton' && cell.setting !== 'unreadable_none');
  return start;
}

/* Opens Plan's prepared card, on the kind's row, once its Start is on
   and the settings read has answered, and gives its Start. The card draws
   its permission line wherever it knows the Mode, apart from a reading that
   answers nothing. The cell's `detail` is false both where no line draws and
   where the line says that the agent's asks reach nobody, so this checks that
   the line draws, and names an administrator's `never` in the line's words. */
async function openPreparedCard(cell: AskFirstCell, answer: AnswerAsk): Promise<HTMLElement> {
  render(<WorkItemStartAsks asks={[preparedStart(ASK_FIRST_SETTINGS[`${cell.harness}/${cell.setting}`].fields)]} workItemId={PREPARED_ITEM} storeKey="owner" projectId="p1" {...modeProps(cell)} answer={answer}
    workItem={{ id: PREPARED_ITEM, project_id: 'p1', repositories: [], work_kind: null, suggestion: null,
      title: 'Fix the flaky login test', notes_page_id: null, mode: 'manual', item_type: 'work_item', state: 'in_progress' }} />);
  const card = await screen.findByRole('region', { name: 'Plan' });
  const start = await within(card).findByRole('button', { name: /^Start( anyway)?$/ });
  await waitFor(() => expect(start).toBeEnabled());
  if (cell.harness !== 'codex_engine') await waitFor(() => expect(host.readPermission).toHaveBeenCalledWith(expect.objectContaining({ harness: cell.harness })));
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
  const line = card.querySelector('[data-factory-permission]');
  expect(line !== null).toBe(cell.mode !== null && cell.setting !== 'unreadable_none');
  if (cell.setting === 'managed_never') expect(line).toHaveTextContent(managedNeverLine('Plan'));
  return start;
}

/* How each line says its agent starts, by the words it says it in. A Claude
   Code line names "Claude Code's default mode" or "Claude Code's auto mode",
   and an older build's named "<mode> mode, from your Claude Code settings"
   with the pick off. A Codex line gives Manual's words, or Auto's, which come
   first here since a Codex tab's hold Manual's too. An engine writer's
   Manual words hold a Codex tab's, so they come before them. */
const ASK_FIRST_STARTS_WORDS = [
  ['default', /starts in (?:Claude Code’s )?default mode/],
  ['auto', /starts in (?:Claude Code’s )?auto mode/],
  ['as_manual', /starts as in Manual/],
  ['after_plan', /runs read only until you approve its plan/],
  ['asks_first', /asks before it runs anything outside its sandbox/],
] as const satisfies readonly (readonly [AskFirstStarts, RegExp])[];
/* How the agent's asks reach the Inbox: in a Claude Code agent's line, "come
   to the Inbox." where it names default mode, as an older build's did while
   the pick was on, and "still ask in the Inbox." where it names auto mode; in a
   Codex agent's line, either Mode's words; and "for this agent only." under
   the base's Codex tab and engine pick. */
const ASK_FIRST_DETAIL = new RegExp([
  /for this agent only\./, /so its permission asks come to the Inbox\./,
  /Writes to Linear and GitHub, and pushes, still ask in the Inbox\./, /[Ii]ts asks come to the Inbox\./, /starts as in Manual/,
].map(words => words.source).join('|'));

function startsShown(): AskFirstStarts {
  const text = [...document.querySelectorAll('[data-factory-permission]')].map(line => line.textContent).join('\n');
  return ASK_FIRST_STARTS_WORDS.find(([, words]) => words.test(text))?.[0] ?? null;
}

/* Renders the cell's card, reads the button once the settings read has
   answered, clicks it for a 'click' cell where the card shows it, reads the
   line, and presses Start. */
async function showAskFirstCell(cell: AskFirstCell): Promise<AskFirstView> {
  host.readPermission.mockReset().mockResolvedValue(ASK_FIRST_SETTINGS[`${cell.harness}/${cell.setting}`].reading);
  const sidecar = await answerSidecar(cell);
  const workItemId = cell.surface === 'card' ? '00000012-0000-4000-8000-000000000012' : PREPARED_ITEM;
  const answer = vi.fn().mockResolvedValue({ ok: true, agent: { workItemId, sessionId: 'agent-1' } });
  const user = userEvent.setup();
  try {
    const start = cell.surface === 'card' ? await openAskFirstCard(cell, answer) : await openPreparedCard(cell, answer);
    const button = screen.queryByRole('button', { name: 'Ask in the Inbox for this agent' });
    const shown: AskFirstShown = !button ? 'none' : button.getAttribute('aria-pressed') === 'true' ? 'pressed' : 'unpressed';
    if (cell.action === 'click' && button) await user.click(button);
    const detail = screen.queryAllByText(ASK_FIRST_DETAIL).length > 0;
    const starts = startsShown();
    await user.click(start);
    await waitFor(() => expect(answer).toHaveBeenCalledOnce());
    return { shown, detail, sent: answer.mock.calls[0][1].pick.ask_first === true, starts };
  } finally {
    cleanup();
    sidecar.restore();
  }
}

/* A column as an export's run captured it: the commit, the name of the
   folder that held the export, which shows the run read the export the
   column names, and each cell's view. */
interface AskFirstColumn {
  readonly commit: string;
  readonly tree: string;
  readonly cells: Readonly<Record<string, AskFirstView>>;
}

/* The base column, captured in an export of d15788c56: factory-m0 as this
   branch starts from it, where a Codex tab's and the engine's cards offered
   Ask in the Inbox beside a warning, and a Claude Code card already named
   its Mode. */
const ASK_FIRST_BASE_COLUMN = 'askFirstMatrix.base-d15788c56.json';
/* The head column, captured the same way in an export of the pushed commit
   after the last one that changes the rule, and kept beside the base's.
   Null until that capture lands, which skips its check. */
const ASK_FIRST_HEAD_COLUMN: string | null = 'askFirstMatrix.head-b9257de7f.json';

function isAskFirstView(value: unknown): value is AskFirstView {
  if (typeof value !== 'object' || value === null) return false;
  const view: Record<string, unknown> = { ...value };
  return Object.keys(view).length === ASK_FIRST_FIELDS.length && isOneOf(ASK_FIRST_SHOWN, view.shown) && typeof view.detail === 'boolean'
    && typeof view.sent === 'boolean' && ASK_FIRST_STARTS.includes(view.starts as AskFirstStarts);
}

/* The column in `file`, beside this test. The file's name gives the commit
   it was captured at, in an export whose folder is named desk-base-<commit>
   or desk-head-<commit>, and the column must name both. */
function readAskFirstColumn(file: string): AskFirstColumn {
  const named = /^askFirstMatrix\.(base|head)-([0-9a-f]{7,40})\.json$/.exec(file);
  if (!named) throw new Error('Bad ask-first column name ' + file);
  const column: { commit?: unknown; tree?: unknown; cells?: unknown } = JSON.parse(readFileSync(join(__dirname, file), 'utf8'));
  const { commit, tree, cells } = column;
  if (typeof commit !== 'string' || typeof tree !== 'string' || typeof cells !== 'object' || cells === null
    || !Object.values(cells).every(isAskFirstView)) throw new Error('Bad ask-first column ' + file);
  expect([commit, tree]).toEqual([named[2], `desk-${named[1]}-${named[2]}`]);
  return { commit, tree, cells: cells as Record<string, AskFirstView> };
}

/* With ASK_FIRST_MATRIX_OUT set, the test writes what this build shows to
   that path plus .card.json instead, as a column under the commit
   ASK_FIRST_MATRIX_COMMIT names and the name of the folder that holds this
   checkout. That is how each column is captured. */
function writeAskFirstColumn(out: string, cells: Record<string, AskFirstView>) {
  const commit = process.env.ASK_FIRST_MATRIX_COMMIT;
  if (!commit) throw new Error('ASK_FIRST_MATRIX_COMMIT names no commit');
  const tree = basename(resolve(__dirname, '../../../../..'));
  writeFileSync(out + '.card.json', JSON.stringify({ commit, tree, cells }, null, 2) + '\n');
}

/* Why a cell moved from the base column, and the values each reason moves a
   field to. `button_gone`: a Codex tab's and the engine's card shows no Ask
   in the Inbox. `ask_first_from_mode`: their Start sends no ask_first, since
   the go records the one the Mode sets. `mode_line`: where the page knows
   the Mode, their line says how the Mode starts the agent, where the base
   named the user's or the Project's own setting, or, on the prepared card,
   drew a line only to warn. `no_mode_line`: the card draws none of the
   Mode's words, since the page doesn't know the Mode or the agent's asks
   reach nobody. */
type AskFirstMoves = { readonly [F in keyof AskFirstView]?: readonly AskFirstView[F][] };
const ASK_FIRST_REASONS = {
  button_gone: { shown: ['none'] },
  ask_first_from_mode: { sent: [false] },
  mode_line: { detail: [true], starts: ['asks_first', 'after_plan', 'as_manual'] },
  no_mode_line: { detail: [false], starts: [null] },
} as const satisfies Record<string, AskFirstMoves>;
type AskFirstReason = keyof typeof ASK_FIRST_REASONS;

/* The settings under which a Codex agent's asks reach nobody, whatever its Mode. */
const NO_ASK_SETTINGS = ['managed_never', 'read_only'];

function askFirstReasons(cell: AskFirstCell): readonly AskFirstReason[] {
  if (cell.harness !== 'codex_tab' && cell.harness !== 'codex_engine') return [];
  const modeLine = cell.mode !== null && !NO_ASK_SETTINGS.includes(cell.setting);
  return ['button_gone', 'ask_first_from_mode', modeLine ? 'mode_line' : 'no_mode_line'];
}

/* The fields a cell moved on, from the base column to this build. */
function movedFields(base: AskFirstView, seen: AskFirstView): (keyof AskFirstView)[] {
  return ASK_FIRST_FIELDS.filter(field => base[field] !== seen[field]);
}

/* Whether `reason` moves `field` to the value this build shows. */
function explains(reason: AskFirstReason, field: keyof AskFirstView, seen: AskFirstView): boolean {
  const moves: AskFirstMoves = ASK_FIRST_REASONS[reason];
  const values: readonly unknown[] | undefined = moves[field];
  return values?.includes(seen[field]) === true;
}

/* The both-ways check against the base column. No card shows Ask in the
   Inbox or sends ask_first, a Claude Code agent's line names auto mode only
   in Auto, and a Codex agent's line says its asks come to the Inbox only
   where they do. Every Claude Code and Anton cell shows and sends what the
   base did, and each field a Codex cell moved has a reason that moves it to
   the value it shows. */
it('names the Mode on each Claude Code and Codex card with no Ask in the Inbox or ask_first, and moves no Claude Code or Anton cell from the base', async () => {
  const seen: Record<string, AskFirstView> = {};
  for (const cell of askFirstCells) seen[cell.id] = await showAskFirstCell(cell);
  const out = process.env.ASK_FIRST_MATRIX_OUT;
  if (out) {
    writeAskFirstColumn(out, seen);
    return;
  }
  const ids = askFirstCells.map(cell => cell.id);
  expect(new Set(ids).size).toBe(ids.length);
  expect(new Set(askFirstCells.map(cell => cell.harness))).toEqual(new Set(START_HARNESSES));
  expect(seen).toEqual(Object.fromEntries(askFirstCells.map(cell => [cell.id, cell.expected])));
  const base = readAskFirstColumn(ASK_FIRST_BASE_COLUMN).cells;
  expect(Object.keys(base).sort()).toEqual([...ids].sort());
  expect(ids.filter(id => seen[id].shown !== 'none' || seen[id].sent)).toEqual([]);
  expect(askFirstCells.filter(cell => seen[cell.id].starts === 'auto' && (cell.mode !== 'auto' || cell.setting === 'auto_off')).map(cell => cell.id)).toEqual([]);
  expect(askFirstCells.filter(cell => NO_ASK_SETTINGS.includes(cell.setting) && seen[cell.id].detail).map(cell => cell.id)).toEqual([]);
  const unexplained = askFirstCells.flatMap(cell => movedFields(base[cell.id], seen[cell.id])
    .filter(field => !askFirstReasons(cell).some(reason => explains(reason, field, seen[cell.id])))
    .map(field => `${cell.id}: ${field}`));
  expect(unexplained).toEqual([]);
  const others = askFirstCells.filter(cell => cell.harness === 'claude_code' || cell.harness === 'anton');
  expect(Object.fromEntries(others.map(cell => [cell.id, seen[cell.id]]))).toEqual(Object.fromEntries(others.map(cell => [cell.id, base[cell.id]])));
}, 120_000);

/* Create's first card, where a person first picks the agent, says that an
   administrator's file turns the agent's asks off, and names the file. */
it("names an administrator's approval_policy of never on the prepared card, and never says the asks come to the Inbox", async () => {
  const cell = askFirstCells.find(({ id }) => id === 'prepared/codex_tab/managed_never/none/manual');
  if (!cell) throw new Error('The matrix has no prepared cell under a managed never');
  host.readPermission.mockReset().mockResolvedValue(ASK_FIRST_SETTINGS['codex_tab/managed_never'].reading);
  const sidecar = await answerSidecar(cell);
  try {
    await openPreparedCard(cell, vi.fn());
    const texts = [...document.querySelectorAll('[data-factory-permission] .factory-permission__text')].map(node => node.textContent);
    expect(texts).toEqual([
      managedNeverLine('Plan'),
      '/etc/codex/managed_config.toml, which an administrator sets, outranks ~/.codex/config.toml for approval_policy. '
        + 'Its approval_policy also outranks the one Cowork starts the agent with.',
    ]);
    expect(screen.queryByText(/come to the Inbox/)).toBeNull();
  } finally {
    cleanup();
    sidecar.restore();
  }
});

it.skipIf(ASK_FIRST_HEAD_COLUMN === null)('shows in the head column, captured at its commit, what each ask-first cell expects', () => {
  if (ASK_FIRST_HEAD_COLUMN === null) throw new Error('No head column is named');
  expect(readAskFirstColumn(ASK_FIRST_HEAD_COLUMN).cells).toEqual(Object.fromEntries(askFirstCells.map(cell => [cell.id, cell.expected])));
});

/* An answer records its go a moment before the launch takes a session. The
   page's read in that moment finds the go approved with no session, so the
   answered Start stays under "needs you" until the work item's agents
   change and the page reads the go again. */
const STARTED_ITEM = '00000012-0000-4000-8000-000000000012';
const startedProps = { workItemId: STARTED_ITEM, storeKey: 'owner', projectId: 'p1', answer: vi.fn() };

it("takes Auto's answered Start Build? off the rows and the count once Build's launch shows among the work item's agents", async () => {
  host.readPermission.mockResolvedValue(claudeReading());
  const pick = startedPick('claude_code');
  vi.mocked(readLaunchOpening).mockResolvedValue(goRecord('build', { state: 'approved', session_id: null, pick }));
  const gate = handoffGate('build', { state: 'answered', decision: 'start', answered_in: 'auto' });
  const starter = agent('start-12', STARTED_ITEM, { state: 'idle' });
  const page = render(<WorkItemStartAsks asks={[gate]} workItemMode="auto" agents={[starter]} {...startedProps} />);
  await waitFor(() => expect(within(askRow(/Start Build/)).getByText('Answered by Auto')).toBeVisible());
  expect(screen.getByRole('region', { name: '1 needs you' })).toBeVisible();

  vi.mocked(readLaunchOpening).mockResolvedValue(goRecord('build', { state: 'used', session_id: 'build-12', pick }));
  page.rerender(<WorkItemStartAsks asks={[gate]} workItemMode="auto" agents={[starter, agent('build-12', STARTED_ITEM, { state: 'starting' })]} {...startedProps} />);
  await waitFor(() => expect(cardView('build-gate')).toBe('gone'));
  expect(screen.queryByRole('region', { name: /needs? you/ })).toBeNull();
  expect(screen.queryByRole('button', { name: /^Start/ })).toBeNull();
});

it("takes a clicked first Start off the rows once its agent shows among the work item's agents", async () => {
  const approved = {
    ask_id: 'start-1', work_item_id: STARTED_ITEM, opened_seq: 10, original_opening: false,
    state: 'approved', flow_agent: 'start_work', work_kind: 'small_fix',
    pick: { model: null, effort: null, ultracode: false }, session_id: null,
  } as const;
  vi.mocked(readFirstStart).mockResolvedValue(approved);
  const first = ask('start-1', { kind: 'next_agent', work_item_id: STARTED_ITEM, opened_seq: 10, state: 'answered', decision: 'start', answered_in: 'inbox',
    proposal: { flow_agent: 'start_work', harness: 'claude_code', launch_mode: 'own_login', model: null, effort: null, ultracode: false,
      start_line: 'Start the work.', proposed_by_session_id: null, proposed_by_name: null } });
  const page = render(<WorkItemStartAsks asks={[first]} workItemMode="manual" {...startedProps} />);
  expect(await screen.findByRole('region', { name: '1 needs you' })).toBeVisible();

  vi.mocked(readFirstStart).mockResolvedValue({ ...approved, state: 'used', session_id: 'plan-12' });
  page.rerender(<WorkItemStartAsks asks={[first]} workItemMode="manual" agents={[agent('plan-12', STARTED_ITEM, { state: 'starting' })]} {...startedProps} />);
  await waitFor(() => expect(screen.queryByRole('region', { name: /needs? you/ })).toBeNull());
});

/* The answer closes the ask, so its card leaves until the page has read the
   saved go, and the row that comes back never ran the launch. */
it.each([
  ['its ask', (gate: FactoryAsk) => [gate]],
  ['no ask, as after navigation', () => []],
] as const)('says why the sidecar refused the go a click recorded, with its Retry, on a row that holds %s', async (_case, listed) => {
  host.readPermission.mockResolvedValue(claudeReading());
  const gate = handoffGate('build');
  const answered = { ...gate, state: 'answered', decision: 'start', answered_in: 'inbox' } as const;
  let refuse!: (result: LaunchResult) => void;
  const answer = vi.fn<AnswerAsk>(() => new Promise(resolve => { refuse = resolve; }));
  const props = { ...startedProps, repositories: [], answer };
  const page = render(<WorkItemStartAsks asks={[gate]} workItemMode="manual" {...props} />);
  await waitFor(() => expect(within(askRow(/Start Build/)).getByRole('button', { name: /^Start/ })).toBeEnabled());
  fireEvent.click(within(askRow(/Start Build/)).getByRole('button', { name: /^Start/ }));
  await waitFor(() => expect(answer).toHaveBeenCalledOnce());

  page.rerender(<WorkItemStartAsks asks={listed(answered)} workItemMode="manual" {...props} />);
  act(() => followStarts([answered]));
  expect(document.querySelector('.factory-ask-row')).toBeNull();
  await act(async () => refuse({ ok: false, refusal: { code: 'go_refused', go: 'mcp_shim_unavailable' } }));

  vi.mocked(readLaunchOpening).mockResolvedValue(goRecord('build', { state: 'approved', session_id: null, pick: startedPick('claude_code') }));
  page.rerender(<WorkItemStartAsks asks={listed(answered)} workItemMode="manual" {...props} agents={[agent('start-12', STARTED_ITEM, { state: 'idle' })]} />);
  const why = await screen.findAllByText(/Cowork couldn't install its MCP helper\./);
  const row = why.map(words => words.closest<HTMLElement>('.factory-ask-row')).find(Boolean)!;
  expect(row).toHaveAttribute('data-tone', 'error');
  await waitFor(() => expect(within(row).getByRole('button', { name: /^Retry/ })).toBeEnabled());
  expect(within(row).queryByRole('button', { name: /^Start/ })).toBeNull();
});

it("keeps the Start of a go whose launch never ran while the work item's agents stay as they were", async () => {
  host.readPermission.mockResolvedValue(claudeReading());
  vi.mocked(readLaunchOpening).mockResolvedValue(goRecord('build', { state: 'approved', session_id: null, pick: startedPick('claude_code') }));
  const gate = handoffGate('build', { state: 'answered', decision: 'start', answered_in: 'auto' });
  const starter = agent('start-12', STARTED_ITEM, { state: 'idle' });
  const page = render(<WorkItemStartAsks asks={[gate]} workItemMode="auto" agents={[starter]} {...startedProps} />);
  await waitFor(() => expect(within(askRow(/Start Build/)).getByRole('button', { name: /^Start/ })).toBeEnabled());
  const reads = vi.mocked(readLaunchOpening).mock.calls.length;
  /* The same agents in a new array, as each Inbox snapshot gives them. */
  page.rerender(<WorkItemStartAsks asks={[gate]} workItemMode="auto" agents={[{ ...starter }]} {...startedProps} />);
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)); });
  expect(vi.mocked(readLaunchOpening).mock.calls.length).toBe(reads);
  expect(within(askRow(/Start Build/)).getByRole('button', { name: /^Start/ })).toBeEnabled();
  expect(screen.getByRole('region', { name: '1 needs you' })).toBeVisible();
});

it("keeps an Auto work item's command ask live and counted while an agent's launch changes the work item's agents", async () => {
  const command = ask('command-1', { kind: 'permission', session_id: 'build-12', harness: 'claude_code', work_item_id: STARTED_ITEM, summary: 'Run npm test?' });
  const builder = agent('build-12', STARTED_ITEM, { state: 'needs_you' });
  const page = render(<WorkItemStartAsks asks={[command]} prompts={[command]} workItemMode="auto" agents={[builder]} {...startedProps} />);
  const row = askRow(/Run npm test\?/);
  expect(within(row).getByText('Needs you')).toBeVisible();
  expect(screen.getByRole('region', { name: '1 needs you' })).toBeVisible();
  page.rerender(<WorkItemStartAsks asks={[command]} prompts={[command]} workItemMode="auto"
    agents={[builder, agent('review-12', STARTED_ITEM, { state: 'starting' })]} {...startedProps} />);
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)); });
  expect(within(askRow(/Run npm test\?/)).getAllByRole('button').filter(button => !(button as HTMLButtonElement).disabled).length).toBeGreaterThan(0);
  expect(screen.getByRole('region', { name: '1 needs you' })).toBeVisible();
});
