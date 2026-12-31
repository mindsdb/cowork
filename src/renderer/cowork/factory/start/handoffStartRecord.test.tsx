/* What a hand-off's card reads of its agent's start, and writes to it
   (startRecord.ts): on each copy of the card, from its first render, and
   after a reload of the window. */
import { act, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactElement } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { BranchRefusal } from '../../../../shared/factory-branch';
import type { FactoryStartPick } from '../../../../shared/factory-contract';
import type { LaunchResult } from '../../../../shared/factory-launch';
import type { LaunchCheck } from '../../../../shared/factory-launch-checks';
import { FactoryAskCards, type FactoryAskCardsProps } from '../asks/FactoryAskCards';
import { forgetSignOffStarts, NO_SIGN_OFF_CHECKS, requestSignOffStart } from '../asks/signOffStarts';
import type { FactoryAsk } from '../asks/types';
import { AnswerNotSent, StartAnswerRefused, StartGoChanged, StartLineRefused, StartWorktreeUnavailable } from '../asks/useFactoryAsks';
import { sendAutoAnswer, type AnswerPath } from '../asks/useAutoAnswers';
import { ask } from '../inbox/inboxFixtures';
import type { SkillPreview } from '../skills/skillDependencies';
import { readLaunchOpening } from './firstStart';
import { handoffStarts } from './handoffStart';
import { ProposalStart, type AnswerAsk } from './ProposalStart';
import { forgetSpawnChecks } from './spawnChecks';
import { useStartsElsewhere } from './useStartsElsewhere';
import { START_READS_DEADLINE_MS } from './readInTime';
import { MindsHubCostRecordsPending, StartSignInRequired } from './startRequest';
import {
  beginStart, followStarts, forgetStartRecords, startRecordOf, startSends, type HeldBy, type StartOf, type StartRun,
} from './startRecord';

const host = vi.hoisted(() => ({
  previewWorktree: vi.fn(), preflight: vi.fn(), projectChecks: vi.fn(), supportsHostedClaude: vi.fn(), supportsEngine: vi.fn(),
  readPermission: vi.fn(), readMemory: vi.fn(), checkBranch: vi.fn(), heldSetup: vi.fn(), launch: vi.fn(),
  mindshubNotices: undefined as (() => Promise<readonly never[]>) | undefined,
}));
vi.mock('../../../platform/host', async importActual => ({
  ...await importActual<typeof import('../../../platform/host')>(), factoryLaunch: host,
}));
vi.mock('../../../../shared/diagnostics', () => ({ diagnostic: vi.fn() }));
vi.mock('../../code/api', async importActual => ({
  ...await importActual<typeof import('../../code/api')>(),
  codingApi: { project: async () => ({ resources: [{ kind: 'repository', id: 'r1', name: 'app', local_path: '/work/app', default_branch: 'main' }] }),
    models: async () => ({ items: [] }) },
  projectResources: (project: { resources: unknown[] }) => project.resources,
}));

/* The skill preview a card reads, which this sidecar serves only where a
   test sets one. */
const skillRead = vi.hoisted(() => ({ current: null as unknown }));
vi.mock('../skills/skillDependencies', async (importActual) => {
  const actual = await importActual<typeof import('../skills/skillDependencies')>();
  return { ...actual, useSkillPreview: (...args: Parameters<typeof actual.useSkillPreview>) => {
    const read = actual.useSkillPreview(...args);
    return skillRead.current ?? read;
  } };
});
vi.mock('./firstStart', async importActual => ({
  ...await importActual<typeof import('./firstStart')>(), readLaunchOpening: vi.fn(),
}));

const WORK_ITEM = '3f9a1c2e-7b4d-4c1a-9e2f-5a6b7c8d9e0f';
const PROPOSED = { launch_mode: 'mindshub', model: 'claude-sonnet-5-5', effort: 'high', ultracode: false } as const satisfies FactoryStartPick;
const CHOSEN: FactoryStartPick = { launch_mode: 'mindshub', model: 'claude-opus-5-5', effort: 'max', ultracode: false };
const REFUSAL: BranchRefusal = { error: 'git_failed', failures: [{ resource_id: 'r1', repo: 'app', git: 'fatal: unable to access the remote' }] };
const REFUSED: LaunchResult = { ok: false, refusal: { code: 'branch_refused', refusal: REFUSAL } };
const STARTED = { ok: true, agent: { sessionId: 's1', workItemId: WORK_ITEM } } as unknown as LaunchResult;
const START: StartOf = { ask_id: 'next', opened_seq: 12, store_epoch: undefined, work_item_id: WORK_ITEM, agent: 'build', pick: CHOSEN, own_pick: true };

/* Build's hand-off after Plan's sign-off. */
function next(fields: Partial<FactoryAsk> = {}): FactoryAsk {
  return ask('next', {
    kind: 'next_agent', work_item_id: WORK_ITEM, session_id: 'sess-start-work', opened_seq: 12, summary: 'Plan is done.',
    handoff: { kind: 'next', flow_agent: 'start_work', report_written: true },
    proposal: { flow_agent: 'build', work_kind: 'feature', harness: 'claude_code', ...PROPOSED, start_line: 'Build the export.',
      proposed_by_session_id: null, proposed_by_name: null }, ...fields,
  });
}

/* Build proposed as the work item's first agent, which no hand-off opened. */
const firstAgent = () => next({ handoff: undefined, session_id: null, agent_name: null });

type OnAnswer = FactoryAskCardsProps['onAnswer'];
/* MindsHub lists only the Claude models its catalog holds. */
const CLAUDE_MODELS = [{ id: 'claude-opus-5-5', name: 'Claude Opus 5.5' }, { id: 'claude-sonnet-5-5', name: 'Claude Sonnet 5.5' }];
const cards = (row: FactoryAsk, onAnswer: OnAnswer = vi.fn(async () => STARTED), layout?: 'rows'): ReactElement =>
  <FactoryAskCards layout={layout} asks={[row]} onAnswer={onAnswer} onOpenTerminal={vi.fn()} models={CLAUDE_MODELS} />;
/* The Start box an ask's card draws, with what its caller adds. */
const startBox = (row: FactoryAsk, onAnswer: OnAnswer, fields: Partial<Parameters<typeof ProposalStart>[0]> = {}): ReactElement =>
  <ProposalStart ask={row} proposal={row.proposal!} startable projectId="p1" ready onAnswer={onAnswer as AnswerAsk} {...fields} />;
/* One copy of the hand-off's card in its own container. */
function copy(row: FactoryAsk = next(), onAnswer?: OnAnswer, box?: ReactElement) {
  const view = render(box ?? cards(row, onAnswer));
  const card = within(view.container);
  return { ...view, card, start: () => card.getByRole('button', { name: /^(Start|Preparing|Retry)/ }), model: () => card.getByRole('combobox', { name: 'Model' }) };
}
const BRANCH_FREE = { ok: true, check: { name: 'alex/wi-1-export', own: false, refusal: null, startable: true,
  repositories: [{ resource_id: 'r1', repo: 'app', state: 'free', git: null }] } };
/* Long enough for a check that is due at once to go out. */
const pause = () => act(async () => { await new Promise(resolve => { setTimeout(resolve, 20); }); });
const gitFailed = 'Cowork couldn’t make the branch in app';
const begin = (fields: Partial<StartOf> = {}): StartRun => {
  let run: StartRun | null = null;
  act(() => { run = beginStart({ ...START, ...fields }); });
  if (!run) throw new Error('another start of the ask runs');
  return run;
};

beforeEach(() => {
  vi.resetAllMocks();
  skillRead.current = null;
  forgetSpawnChecks();
  forgetSignOffStarts();
  forgetStartRecords();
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
  host.mindshubNotices = async () => [];
});

describe("the pick a hand-off's card shows", () => {
  it("is the sign-off's from the first render, before the sender begins its start", () => {
    requestSignOffStart({ ask_id: 'sign-1', project_id: 'p1', work_item_id: WORK_ITEM, session_id: 'sess-start-work', next_agent: 'build', pick: CHOSEN,
      shown: NO_SIGN_OFF_CHECKS });
    expect(copy().model()).toHaveTextContent('Opus 5.5');
  });

  it('stays the one the person chose while the start runs, after it was refused, and after it was held', () => {
    const run = begin();
    const first = copy();
    expect(first.model()).toHaveTextContent('Opus 5.5');
    act(() => run.ended(REFUSED as LaunchResult));
    expect(first.model()).toHaveTextContent('Opus 5.5');
    expect(copy().model()).toHaveTextContent('Opus 5.5');
    const again = begin();
    act(() => again.held({ by: 'read_failed' }));
    expect(copy().model()).toHaveTextContent('Opus 5.5');
  });

  it("is the running start's on every copy, and the ask's own around a start on the pick it proposes", () => {
    const first = copy();
    expect(first.model()).toHaveTextContent('Sonnet 5.5');
    const proposed = begin({ pick: PROPOSED, own_pick: false });
    expect(first.model()).toHaveTextContent('Sonnet 5.5');
    act(() => proposed.held({ by: 'read_failed' }));
    expect(first.model()).toHaveTextContent('Sonnet 5.5');
    begin();
    expect(first.model()).toHaveTextContent('Opus 5.5');
  });

  it('is kept from the first render of the opening a repository change made, and not after any other reopen', () => {
    const run = begin();
    act(() => run.ended(REFUSED));
    const kept = copy(next({ opened_seq: 13, launch_failure_reason: 'repositories_changed' }));
    expect(kept.model()).toHaveTextContent('Opus 5.5');
    expect(kept.card.queryByText(gitFailed)).toBeNull();
    expect(copy(next({ opened_seq: 13, launch_failure_reason: 'spawn_failed' })).model()).toHaveTextContent('Sonnet 5.5');
  });
});

describe('while a start of the hand-off runs', () => {
  it('turns Start and the picks off on every copy, and on again once it ends', async () => {
    const [first, second] = [copy(), copy()];
    await waitFor(() => { expect(first.start()).toBeEnabled(); expect(second.start()).toBeEnabled(); });
    const run = begin();
    for (const { start, model } of [first, second, copy()]) {
      expect(start()).toHaveAttribute('aria-disabled', 'true');
      expect(model()).toBeDisabled();
    }
    act(() => run.held({ by: 'not_sent' }));
    await waitFor(() => { expect(first.start()).toBeEnabled(); expect(second.start()).toBeEnabled(); });
  });

  /* The one click opens the next agent's ask as its start begins. */
  it("shows the branch it gets on a card that opens then, read only, and checks it once until the start ends", async () => {
    host.checkBranch.mockResolvedValue(BRANCH_FREE);
    const run = begin();
    const { card, start } = copy();
    const name = () => card.getByRole('textbox', { name: 'Branch' });
    await waitFor(() => expect(name()).toHaveValue('alex/wi-1-export'));
    expect(card.getByText('Build gets its own branch and its own copy of the code to work in.')).toBeVisible();
    expect(name()).toHaveAttribute('readonly');
    fireEvent.focus(window);
    fireEvent(window, new Event('anton:projects-changed'));
    await pause();
    expect(host.checkBranch).toHaveBeenCalledOnce();
    /* The start may have made the branch in some repositories. */
    act(() => run.held({ by: 'not_sent' }));
    await waitFor(() => expect(host.checkBranch).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(start()).toBeEnabled());
    expect(name()).not.toHaveAttribute('readonly');
  });

  it('keeps the check a card already holds, and makes no other for a start that read nothing new', async () => {
    host.checkBranch.mockResolvedValue(BRANCH_FREE);
    const { card, start } = copy();
    await waitFor(() => expect(start()).toBeEnabled());
    const run = begin();
    expect(card.getByRole('textbox', { name: 'Branch' })).toHaveValue('alex/wi-1-export');
    act(() => run.held({ by: 'read_failed' }));
    await pause();
    expect(host.checkBranch).toHaveBeenCalledOnce();
  });

  it('sends one Start for two clicks, on the same card and on another copy', async () => {
    let finish!: (result: LaunchResult) => void;
    const onAnswer = vi.fn<OnAnswer>(() => new Promise(resolve => { finish = resolve; }));
    const [first, second] = [copy(next(), onAnswer), copy(next(), onAnswer)];
    await waitFor(() => { expect(first.start()).toBeEnabled(); expect(second.start()).toBeEnabled(); });
    /* Both land in one batch, before either copy draws the first. */
    act(() => { first.start().click(); first.start().click(); second.start().click(); });
    await waitFor(() => expect(onAnswer).toHaveBeenCalledOnce());
    fireEvent.keyDown(second.start(), { key: 'Enter', metaKey: true });
    expect(onAnswer).toHaveBeenCalledOnce();
    await act(async () => finish(STARTED));
    expect(startRecordOf(next())).toBeNull();
  });
});

/* Auto tries an ask again on a timer while the person may be picking on its card. */
describe("Auto's try", () => {
  const PROPOSED_ASK = next({ auto: { decision: 'start' } });

  /* The card on Opus, with its Effort menu open. */
  async function picking() {
    host.checkBranch.mockResolvedValue(BRANCH_FREE);
    const view = copy(PROPOSED_ASK);
    await waitFor(() => expect(view.start()).toBeEnabled());
    await userEvent.click(view.model());
    await userEvent.click(await screen.findByRole('option', { name: /^Opus/ }));
    await waitFor(() => expect(view.start()).toBeEnabled());
    const effort = () => view.card.getByRole('button', { name: 'Effort' });
    await userEvent.click(effort());
    return { ...view, effort };
  }
  const chooseLow = async () => userEvent.click(await screen.findByRole('menuitemradio', { name: /^Low/ }));
  const auto = (answer: AnswerPath) => sendAutoAnswer(PROPOSED_ASK, { decision: 'start' }, { answer, wait: async () => {} });

  it('leaves the card as the person has it while it reads its checks, and checks no branch again', async () => {
    const { start, model, effort } = await picking();
    let finishRead!: () => void;
    host.preflight.mockReturnValueOnce(new Promise(resolve => {
      finishRead = () => resolve([{ code: 'claude_version_unread', level: 'warning', detail: { reason: 'timed_out' } }]);
    }));
    const answer = vi.fn<AnswerPath>(async () => undefined);
    let trying!: Promise<unknown>;
    await act(async () => { trying = auto(answer); });
    expect(start()).toBeEnabled();
    expect(model()).toHaveTextContent('Opus');
    await chooseLow();
    await act(async () => { finishRead(); await trying; });
    await pause();
    expect(answer).not.toHaveBeenCalled();
    expect(startRecordOf(PROPOSED_ASK)?.state).toMatchObject({ kind: 'held', held: { by: 'checks' } });
    expect(model()).toHaveTextContent('Opus');
    expect(effort()).toHaveTextContent('Low');
    expect(host.checkBranch).toHaveBeenCalledOnce();
  });

  it("turns Start off once it asks the sidecar, and still keeps the person's model for a choice in the open menu", async () => {
    const { start, model, effort } = await picking();
    let finish!: (result: LaunchResult) => void;
    const answer = vi.fn<AnswerPath>(() => new Promise(resolve => { finish = resolve; }));
    let trying!: Promise<unknown>;
    await act(async () => { trying = auto(answer); });
    await waitFor(() => expect(answer).toHaveBeenCalledOnce());
    expect(start()).toHaveAttribute('aria-disabled', 'true');
    expect(model()).toHaveTextContent('Opus');
    await chooseLow();
    await act(async () => { finish(REFUSED); await trying; });
    expect(model()).toHaveTextContent('Opus');
    expect(effort()).toHaveTextContent('Low');
    await waitFor(() => expect(start()).toBeEnabled());
  });
});

describe("a card's own Start", () => {
  /* The first refusal sets the card's pick to the one it sent. */
  it("counts the ask's own pick as no choice of the person's, on each click", async () => {
    const { start } = copy(next(), vi.fn<OnAnswer>(async () => REFUSED));
    for (let click = 0; click < 2; click += 1) {
      await waitFor(() => expect(start()).toBeEnabled());
      act(() => { start().click(); });
      expect(startRecordOf(next())).toMatchObject({ own_pick: false, state: { kind: 'running' } });
      await waitFor(() => expect(startRecordOf(next())?.state.kind).toBe('refused'));
    }
  });

  it("names a Start the card held itself, as past the ask's deadline, as not sent", async () => {
    const late = next({ expires_at: '2020-01-01T00:00:00Z' });
    const onAnswer = vi.fn<OnAnswer>(async () => STARTED);
    const { start } = copy(late, onAnswer, startBox(late, onAnswer));
    await waitFor(() => expect(start()).toBeEnabled());
    act(() => { start().click(); });
    await waitFor(() => expect(startRecordOf(late)?.state).toEqual({ kind: 'held', held: { by: 'not_sent' } }));
    expect(onAnswer).not.toHaveBeenCalled();
  });

  it("records the start before it reads anything, names the answer it sends, and keeps the person's pick once refused", async () => {
    const seen: unknown[] = [];
    const onAnswer = vi.fn<OnAnswer>(async (_askId, body) => { seen.push(startSends('next', body), startRecordOf(next())?.state); return REFUSED; });
    const { start, card } = copy(next({ storeEpoch: 4 }), onAnswer);
    await waitFor(() => expect(start()).toBeEnabled());
    await userEvent.click(card.getByRole('button', { name: 'Effort' }));
    await userEvent.click(await screen.findByRole('menuitemradio', { name: /^Max/ }));
    await waitFor(() => expect(start()).toBeEnabled());
    act(() => { start().click(); });
    expect(startRecordOf(next())).toMatchObject({ agent: 'build', store_epoch: 4, work_item_id: WORK_ITEM, own_pick: true, state: { kind: 'running' } });
    await waitFor(() => expect(seen).toEqual([true, { kind: 'running', since: expect.any(Number), stage: 'asked' }]));
    await waitFor(() => expect(startRecordOf(next())?.state).toEqual({ kind: 'refused', refusal: REFUSED.ok ? null : REFUSED.refusal }));
    /* Another copy opens on the pick this one started on. */
    expect(copy().card.getByRole('button', { name: 'Effort' })).toHaveTextContent('Max');
  });

  it("records a row's Start the same way", async () => {
    let finish!: (result: LaunchResult) => void;
    const onAnswer = vi.fn<OnAnswer>(() => new Promise(resolve => { finish = resolve; }));
    render(cards(next(), onAnswer, 'rows'));
    const start = () => screen.getByRole('button', { name: /^(Start|Preparing)/ });
    await waitFor(() => expect(start()).toBeEnabled());
    act(() => { start().click(); });
    expect(startRecordOf(next())).toMatchObject({ own_pick: false, state: { kind: 'running' } });
    await waitFor(() => expect(onAnswer).toHaveBeenCalledOnce());
    await act(async () => finish(REFUSED));
    expect(startRecordOf(next())?.state.kind).toBe('refused');
  });

  it('settles the record after its card unmounted', async () => {
    let finish!: (result: LaunchResult) => void;
    const { start, unmount } = copy(next(), vi.fn<OnAnswer>(() => new Promise(resolve => { finish = resolve; })));
    await waitFor(() => expect(start()).toBeEnabled());
    act(() => { start().click(); });
    await waitFor(() => expect(startRecordOf(next())?.state).toMatchObject({ stage: 'asked' }));
    unmount();
    await act(async () => finish(REFUSED));
    expect(copy().card.getByText(gitFailed)).toBeVisible();
  });

  it.each([
    ['this window sent nothing', new AnswerNotSent('Factory is reconnecting'), { by: 'not_sent' }],
    ['the sidecar refused the answer', new StartAnswerRefused(409, 'ask_closed'), { by: 'answer_refused' }],
    ['the pick needs a sign-in', new StartSignInRequired(), { by: 'answer_refused', why: 'sign_in' }],
    ['MindsHub still records the last cost', new MindsHubCostRecordsPending(), { by: 'answer_refused', why: 'cost_records' }],
    ['what the card showed no longer holds', new StartGoChanged(), { by: 'answer_refused', why: 'go_changed' }],
    ['the agent can’t get its worktree', new StartWorktreeUnavailable(), { by: 'answer_refused', why: 'worktree' }],
    ['Codex would run the start line', new StartLineRefused(), { by: 'answer_refused', why: 'start_line' }],
  ] as const)('names why it got no launch: %s', async (_case, cause, held) => {
    const { start } = copy(next(), vi.fn<OnAnswer>(async () => { throw cause; }));
    await waitFor(() => expect(start()).toBeEnabled());
    act(() => { start().click(); });
    await waitFor(() => expect(startRecordOf(next())?.state).toEqual({ kind: 'held', held }));
  });

  it("names the shell's hold on a MindsHub pick this desktop can't launch", async () => {
    host.mindshubNotices = undefined;
    const onAnswer = vi.fn<OnAnswer>(async () => STARTED);
    const { start } = copy(next(), onAnswer);
    await waitFor(() => expect(start()).toBeEnabled());
    act(() => { start().click(); });
    await waitFor(() => expect(startRecordOf(next())?.state).toEqual({ kind: 'held', held: { by: 'gate', hold: 'shell' } }));
    expect(onAnswer).not.toHaveBeenCalled();
  });

  /* The row lists no warning, so a click on it accepts none. */
  const WARNING: LaunchCheck = { code: 'claude_version_unread', level: 'warning', detail: { reason: 'timed_out' } };
  it("opens Details for a launch warning on a row's Start, and starts from there with the warning the click accepted", async () => {
    host.preflight.mockResolvedValue([WARNING]);
    const onAnswer = vi.fn<OnAnswer>(async () => REFUSED);
    render(cards(next(), onAnswer, 'rows'));
    await waitFor(() => expect(host.preflight).toHaveBeenCalled());
    await pause();
    await userEvent.click(screen.getByRole('button', { name: /^Start/ }));
    const details = within(await screen.findByRole('dialog'));
    expect(onAnswer).not.toHaveBeenCalled();
    expect(startRecordOf(next())).toBeNull();
    const start = await details.findByRole('button', { name: /^Start/ });
    await waitFor(() => expect(start).toBeEnabled());
    await userEvent.click(start);
    await waitFor(() => expect(onAnswer).toHaveBeenCalledOnce());
    expect(onAnswer.mock.calls[0][2]).toMatchObject({ acknowledgedWarnings: [WARNING] });
    await waitFor(() => expect(startRecordOf(next())).toMatchObject({ accepted: [WARNING], state: { kind: 'refused' } }));
  });

  it("starts from the row's Retry with no more clicks while the only warnings are ones the person accepted", async () => {
    host.preflight.mockResolvedValue([WARNING]);
    const run = begin({ accepted: [WARNING] });
    act(() => run.ended(REFUSED));
    const onAnswer = vi.fn<OnAnswer>(async () => STARTED);
    render(cards(next(), onAnswer, 'rows'));
    await waitFor(() => expect(host.preflight).toHaveBeenCalled());
    await pause();
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(onAnswer).toHaveBeenCalledOnce());
  });

  it("opens Details on the row's Retry for a warning that came up after the last click", async () => {
    host.preflight.mockResolvedValue([WARNING]);
    const run = begin({ accepted: [] });
    act(() => run.ended(REFUSED));
    const onAnswer = vi.fn<OnAnswer>(async () => STARTED);
    render(cards(next(), onAnswer, 'rows'));
    await waitFor(() => expect(host.preflight).toHaveBeenCalled());
    await pause();
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
    const details = within(await screen.findByRole('dialog'));
    expect(await details.findByRole('button', { name: 'Start anyway' })).toBeVisible();
    expect(onAnswer).not.toHaveBeenCalled();
  });

  /* A click reads the skill preview again before it sends anything. */
  const SKILLS: SkillPreview = { roots: ['feature'], skills: [], warnings: [], refusal: null };
  const UNSEEN: SkillPreview = { ...SKILLS, warning_revision: 'a'.repeat(64),
    warnings: [{ code: 'skill_step_invalid', name: 'kickoff-ticket', parent: null, reason: 'id' }] };
  it.each<[string, () => Promise<SkillPreview>, HeldBy]>([
    ["the skill preview didn't read", async () => { throw new Error('no answer'); }, { by: 'read_failed' }],
    ["the skill preview warns of something the card didn't show", async () => UNSEEN, { by: 'skills', gate: 'warned' }],
    ['the sidecar refuses a skill', async () => ({ ...SKILLS, refusal: { code: 'skill_missing', name: 'feature', chain: [] } }), { by: 'skills', gate: 'refused' }],
  ])('names what held it after the click: %s', async (_case, readNow, held) => {
    skillRead.current = { supported: true, read: { status: 'ready', value: SKILLS }, reload: vi.fn(), readNow };
    const onAnswer = vi.fn<OnAnswer>(async () => STARTED);
    const { start } = copy(next(), onAnswer);
    await waitFor(() => expect(start()).toBeEnabled());
    act(() => { start().click(); });
    await waitFor(() => expect(startRecordOf(next())?.state).toEqual({ kind: 'held', held }));
    expect(onAnswer).not.toHaveBeenCalled();
  });

  it('names skill warnings that changed after the card showed some', async () => {
    const other: SkillPreview = { ...UNSEEN, warning_revision: 'b'.repeat(64), warnings: [{ code: 'skill_step_invalid', name: 'kickoff-epic', parent: null, reason: 'id' }] };
    skillRead.current = { supported: true, read: { status: 'ready', value: UNSEEN }, reload: vi.fn(), readNow: async () => other };
    const onAnswer = vi.fn<OnAnswer>(async () => STARTED);
    const { start } = copy(next(), onAnswer);
    await waitFor(() => expect(start()).toBeEnabled());
    act(() => { start().click(); });
    await waitFor(() => expect(startRecordOf(next())?.state).toEqual({ kind: 'held', held: { by: 'skills', gate: 'changed' } }));
    expect(onAnswer).not.toHaveBeenCalled();
  });

  /* Its ask keeps no record, so the card itself holds what the click went past. */
  it("reads Retry on a first agent's card past the warning its last click showed", async () => {
    host.preflight.mockResolvedValue([WARNING]);
    const onAnswer = vi.fn<OnAnswer>(async () => REFUSED);
    const { start, card } = copy(firstAgent(), onAnswer, startBox(firstAgent(), onAnswer));
    await waitFor(() => expect(start()).toBeEnabled());
    expect(start()).toHaveTextContent('Start anyway');
    act(() => { start().click(); });
    expect(await card.findByText(gitFailed)).toBeVisible();
    await waitFor(() => expect(start()).toBeEnabled());
    expect(start()).toHaveTextContent('Retry');
  });

  it("records a first agent's Start while it makes its branch, and leaves what it ended on to its card", async () => {
    let recorded: unknown = 'unread';
    const onAnswer = vi.fn<OnAnswer>(async () => { recorded = startRecordOf(next()); return REFUSED; });
    const { start, card } = copy(firstAgent(), onAnswer, startBox(firstAgent(), onAnswer));
    await waitFor(() => expect(start()).toBeEnabled());
    act(() => { start().click(); });
    expect(await card.findByText(gitFailed)).toBeVisible();
    expect(recorded).toMatchObject({ agent: 'build', state: { kind: 'running', stage: 'asked' } });
    expect(startRecordOf(next())).toBeNull();
  });
});

describe('a branch refusal the record holds', () => {
  it("shows on no card of the same ask in the store a restored backup brought", () => {
    act(() => begin({ store_epoch: 1 }).ended(REFUSED));
    expect(copy(next({ storeEpoch: 1 })).card.getByText(gitFailed)).toBeVisible();
    const restored = copy(next({ storeEpoch: 2 }));
    expect(restored.card.queryByText(gitFailed)).toBeNull();
    expect(restored.model()).toHaveTextContent('Sonnet 5.5');
  });

  it('shows on every copy of the card, one that mounts after it included, and leaves once the next start begins', async () => {
    const [first, second] = [copy(), copy()];
    const run = begin();
    act(() => run.ended(REFUSED));
    const third = copy();
    for (const { card } of [first, second, third]) {
      const alert = card.getByText(gitFailed).closest('[role="alert"]');
      expect(alert).toHaveTextContent('fatal: unable to access the remote');
    }
    await waitFor(() => expect(third.start()).toBeEnabled());
    begin();
    for (const { card } of [first, second, third]) expect(card.queryByText(gitFailed)).toBeNull();
  });

  it('leaves the cards once the ask it refused is answered', () => {
    const { card } = copy();
    const run = begin();
    act(() => run.ended(REFUSED));
    act(() => followStarts([next()]));
    expect(card.getByText(gitFailed)).toBeVisible();
    act(() => followStarts([next({ state: 'answered' })]));
    expect(card.queryByText(gitFailed)).toBeNull();
  });
});

/* A coordinator proposed the agent the hand-off waits to start, so its card's
   Start answers the hand-off. */
describe("a coordinator's proposal that starts the hand-off", () => {
  const proposed = next({ ask_id: 'proposed', opened_seq: 30, handoff: undefined,
    proposal: { ...next().proposal!, proposed_by_session_id: 'coord-1', proposed_by_name: 'coord-alpha' } });
  const routed = (onAnswer: OnAnswer) => copy(proposed, onAnswer, startBox(proposed, onAnswer, { startable: false, route: next() }));

  it("is off while the hand-off's start runs, and shows its branch refusal, on its own pick", async () => {
    const { card, start, model } = routed(vi.fn<OnAnswer>());
    await waitFor(() => expect(start()).toBeEnabled());
    const run = begin();
    expect(start()).toHaveAttribute('aria-disabled', 'true');
    expect(model()).toHaveTextContent('Sonnet 5.5');
    act(() => run.ended(REFUSED));
    expect(card.getByText(gitFailed)).toBeVisible();
    expect(model()).toHaveTextContent('Sonnet 5.5');
  });

  it("records its Start on the hand-off, whose own card keeps that pick", async () => {
    const onAnswer = vi.fn<OnAnswer>(async () => REFUSED);
    const { start } = routed(onAnswer);
    await waitFor(() => expect(start()).toBeEnabled());
    act(() => { start().click(); });
    expect(startRecordOf(next())).toMatchObject({ ask_id: 'next', opened_seq: 12, own_pick: true, state: { kind: 'running' } });
    expect(startRecordOf(proposed)).toBeNull();
    await waitFor(() => expect(startRecordOf(next())?.state.kind).toBe('refused'));
    expect(onAnswer.mock.calls[0][0]).toBe('next');
  });

  /* The card says the work item changed, which its Start throws. */
  it("keeps the launch's refusal of a proposal whose work item changed", async () => {
    const refusal = { code: 'go_refused', go: 'go_changed' } as const;
    const { start } = routed(vi.fn<OnAnswer>(async () => ({ ok: false, refusal })));
    await waitFor(() => expect(start()).toBeEnabled());
    act(() => { start().click(); });
    await waitFor(() => expect(startRecordOf(next())?.state).toEqual({ kind: 'refused', refusal }));
  });
});

/* The hand-off's go is recorded and its agent didn't start, so its card
   launches that go again. */
describe("a saved go's Start", () => {
  const record = { work_item_id: WORK_ITEM, ask_id: 'next', opened_seq: 12, original_opening: false, state: 'approved', work_kind: 'feature',
    flow_agent: 'build', start_line: 'Build the export.', pick: PROPOSED, session_id: null } as const;

  it('records the launch while it runs, and shows its branch refusal once, on a card that mounts later too', async () => {
    vi.mocked(readLaunchOpening).mockResolvedValue(record);
    let finish!: (result: LaunchResult) => void;
    host.launch.mockReturnValue(new Promise(resolve => { finish = resolve; }));
    const answered = next({ state: 'answered', decision: 'start' });
    const box = startBox(answered, vi.fn<OnAnswer>(), { recovery: { record, held: null, refresh: vi.fn() } });
    const { card, start } = copy(answered, undefined, box);
    await waitFor(() => expect(start()).toBeEnabled());
    act(() => { start().click(); });
    await waitFor(() => expect(host.launch).toHaveBeenCalledOnce());
    expect(startRecordOf(answered)?.state).toMatchObject({ kind: 'running', stage: 'asked' });
    await act(async () => finish(REFUSED));
    act(() => { followStarts([next()]); followStarts([answered]); });
    expect(startRecordOf(answered)?.state.kind).toBe('refused');
    expect(card.getAllByText(gitFailed)).toHaveLength(1);
    expect(host.heldSetup).not.toHaveBeenCalled();
    const later = copy(answered, undefined, startBox(answered, vi.fn<OnAnswer>(), { recovery: { record, held: null, refresh: vi.fn() } }));
    expect(later.card.getAllByText(gitFailed)).toHaveLength(1);
    await waitFor(() => expect(later.start()).toBeEnabled());
  });

  it("turns Start back on when the go's record never reads", async () => {
    vi.mocked(readLaunchOpening).mockReturnValue(new Promise(() => {}));
    const answered = next({ state: 'answered', decision: 'start' });
    const { start } = copy(answered, undefined, startBox(answered, vi.fn<OnAnswer>(), { recovery: { record, held: null, refresh: vi.fn() } }));
    await waitFor(() => expect(start()).toBeEnabled());
    vi.useFakeTimers();
    try {
      act(() => { start().click(); });
      await act(async () => { await vi.advanceTimersByTimeAsync(START_READS_DEADLINE_MS - 1); });
      expect(start()).toHaveAttribute('aria-disabled', 'true');
      await act(async () => { await vi.advanceTimersByTimeAsync(1); });
      expect(startRecordOf(answered)?.state).toEqual({ kind: 'held', held: { by: 'not_sent' } });
      expect(start()).toBeEnabled();
    } finally {
      vi.useRealTimers();
    }
    expect(host.launch).not.toHaveBeenCalled();
  });
});

describe('after a reload of the window', () => {
  it('takes back the refusal desktop main still holds for the opening the ask shows', async () => {
    host.heldSetup.mockResolvedValue({ code: 'branch_refused', refusal: REFUSAL, openedSeq: 12 });
    const first = copy();
    expect(await first.card.findByText(gitFailed)).toBeVisible();
    expect(host.heldSetup).toHaveBeenCalledExactlyOnceWith('next');
    expect(startRecordOf(next())).toMatchObject({ opened_seq: 12, own_pick: false, state: { kind: 'refused' } });
    expect(copy().card.getByText(gitFailed)).toBeVisible();
  });

  it.each([
    ['an older opening', { openedSeq: 11 }], ['no opening it names', {}],
  ])('shows nothing of a refusal for %s', async (_case, stamp) => {
    host.heldSetup.mockResolvedValue({ code: 'branch_refused', refusal: REFUSAL, ...stamp });
    const { card, start } = copy();
    await waitFor(() => expect(start()).toBeEnabled());
    expect(host.heldSetup).toHaveBeenCalledOnce();
    expect(card.queryByText(gitFailed)).toBeNull();
    expect(startRecordOf(next())).toBeNull();
  });

  it('keeps the pick the person chose for the start, and starts again on it', async () => {
    host.heldSetup.mockResolvedValue({ code: 'branch_refused', refusal: REFUSAL, openedSeq: 12, pick: CHOSEN });
    const onAnswer = vi.fn<OnAnswer>(async () => STARTED);
    const { card, start, model } = copy(next(), onAnswer);
    expect(await card.findByText(gitFailed)).toBeVisible();
    expect(model()).toHaveTextContent('Opus 5.5');
    await waitFor(() => expect(start()).toBeEnabled());
    fireEvent.click(start());
    await waitFor(() => expect(onAnswer).toHaveBeenCalledOnce());
    expect(onAnswer.mock.calls[0][1]).toMatchObject({ pick: { model: 'claude-opus-5-5', effort: 'max' } });
  });

  describe('while desktop main still runs the start', () => {
    const RUNS = { ok: false, refusal: { code: 'launch_running' } } as const satisfies LaunchResult;
    const alreadyStarting = 'Build is already starting.';
    async function startAgain() {
      let end!: (held: unknown) => void;
      host.heldSetup.mockReturnValue(new Promise(resolve => { end = resolve; }));
      const asks = [next()];
      renderHook(() => useStartsElsewhere(asks));
      const first = copy(next(), vi.fn<OnAnswer>(async () => RUNS));
      const second = copy();
      await waitFor(() => expect(first.start()).toBeEnabled());
      fireEvent.click(first.start());
      for (const { card } of [first, second]) expect(await card.findByText(alreadyStarting)).toBeVisible();
      expect(handoffStarts([next()], undefined, [startRecordOf(next())!], []).get(WORK_ITEM)).toMatchObject({ end: null });
      return { first, second, end: (held: unknown) => act(async () => end(held)) };
    }

    it('shows on each copy what Git said once that start failed', async () => {
      const { first, second, end } = await startAgain();
      await end({ code: 'branch_refused', refusal: REFUSAL, openedSeq: 12 });
      for (const { card } of [first, second]) {
        expect(await card.findByText(gitFailed)).toBeVisible();
        expect(card.queryByText(alreadyStarting)).toBeNull();
      }
    });

    it('stops saying that it runs once it ended on anything else', async () => {
      const { first, second, end } = await startAgain();
      await end(null);
      for (const { card } of [first, second]) await waitFor(() => expect(card.queryByText(alreadyStarting)).toBeNull());
      expect(startRecordOf(next())).toBeNull();
    });
  });

  it.each<[string, FactoryAsk]>([
    ['an agent that makes no branch', next({ proposal: { ...next().proposal!, flow_agent: 'answer' } })],
    ["a first agent's open ask", firstAgent()],
  ])('asks desktop main nothing for %s', async (_case, row) => {
    const { start } = copy(row, undefined, startBox(row, vi.fn<OnAnswer>()));
    await waitFor(() => expect(start()).toBeEnabled());
    expect(host.heldSetup).not.toHaveBeenCalled();
  });
});
