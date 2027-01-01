import { act, render, renderHook, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AUTO_DECLINED, type FactorySkillPreview, type FactoryStartPick } from '../../../../shared/factory-contract';
import { diagnostic } from '../../../../shared/diagnostics';
import type { FactoryMemoryReading, LaunchRefusal, LaunchResult } from '../../../../shared/factory-launch';
import type { LaunchCheck } from '../../../../shared/factory-launch-checks';
import type { ClaudePermissionReading } from '../../../../shared/factory-permission';
import { QUEUED_START_MARKER, type CancelQueuedStartResult } from '../../../../shared/factory-queued-start';
import type { WorktreeCall, WorktreePreview } from '../../../../shared/factory-worktree';
import { ask, queuedStart } from '../inbox/inboxFixtures';
import { forgetSpawnChecks, useSpawnChecks } from '../start/spawnChecks';
import { RepositoryNotCloned } from '../start/startRequest';
import { START_READS_DEADLINE_MS } from '../start/readInTime';
import { beginStart, forgetStartRecords, keepStartElsewhere, keptStartPick, startRecordOf, startSends, type HeldBy, type StartRun } from '../start/startRecord';
import { useHostedPreflight } from '../start/useHostedPreflight';
import { FactoryAskCards, type FactoryAskCardsProps } from './FactoryAskCards';
import { NO_KEPT_STARTS, type KeptStarts } from './keptStarts';
import {
  dropSignOffStart, forgetSignOffStarts, NO_SIGN_OFF_CHECKS, requestSignOffStart, SIGN_OFF_START_MAX_AGE_MS, signOffStartFor, type SignOffChecks,
  type SignOffStartRequest,
} from './signOffStarts';
import { askProjectionKey, parseAutoAnswer, type AskProposal, type AutoAnswer, type FactoryAsk, type NextStagePick } from './types';
import { AUTO_LOCAL_RETRY_MS, AUTO_RETRIES, AUTO_RETRY_MS, autoKey, sendAutoAnswer, senderAnswer, useAutoAnswers, type AnswerPath } from './useAutoAnswers';
import { AnswerNotSent, AskAnswerRefused, StartAnswerRefused, StartGoChanged } from './useFactoryAsks';

const host = vi.hoisted(() => ({
  previewWorktree: vi.fn(), preflight: vi.fn(), projectChecks: vi.fn(), supportsHostedClaude: vi.fn(), supportsEngine: vi.fn(),
  readPermission: vi.fn(), readMemory: vi.fn(),
  /* The branch line a card's Start reads, which this shell can't check. */
  checkBranch: vi.fn(async () => ({ ok: false, error: 'unavailable' })),
  /* The branch refusal desktop main holds for an open hand-off. */
  heldSetup: vi.fn(async (): Promise<unknown> => null),
  /* Absent on an older shell, which has no MindsHub launch. */
  mindshubNotices: undefined as (() => Promise<readonly never[]>) | undefined,
  /* Absent on an older shell, which starts no queued ask. */
  cancelQueuedStart: undefined as (() => Promise<CancelQueuedStartResult>) | undefined,
}));
const { heldSetup, previewWorktree } = host;
vi.mock('../../../platform/host', async importActual => ({
  ...await importActual<typeof import('../../../platform/host')>(),
  factoryLaunch: host,
}));
/* The sidecar's markers, and the PUT that queues a Start behind a busy folder. */
const queue = vi.hoisted(() => ({ version: vi.fn(), put: vi.fn() }));
vi.mock('../useFactoryVersion', async importActual => ({
  ...await importActual<typeof import('../useFactoryVersion')>(), readFactoryVersion: queue.version,
}));
vi.mock('./useFactoryAsks', async importActual => ({ ...await importActual<typeof import('./useFactoryAsks')>(), putQueuedStart: queue.put }));
vi.mock('../../../../shared/diagnostics', () => ({ diagnostic: vi.fn() }));
/* The Project the card's repository check reads (HostedStartComposer). */
const fetchProject = vi.hoisted(() => vi.fn());
vi.mock('../../code/api', async importActual => ({
  ...await importActual<typeof import('../../code/api')>(),
  codingApi: { project: fetchProject },
  projectResources: (project: { resources: unknown[] }) => project.resources,
}));

/* Whether the sidecar serves skill dependencies, and the skill preview the
   card's Start reads where it does (skillDependencies). */
const skills = vi.hoisted(() => ({ served: vi.fn(), preview: vi.fn() }));
vi.mock('../skills/skillDependencies', async importActual => ({
  ...await importActual<typeof import('../skills/skillDependencies')>(),
  skillDependenciesServed: skills.served,
  readSkillPreview: skills.preview,
}));

/* A Project whose one repository has a checkout here, and one whose
   repository needs a clone. */
const CLONED = { resources: [{ kind: 'repository', id: 'r1', name: 'app', local_path: '/work/app', default_branch: 'main' }] };
const NOT_CLONED = { resources: [{ kind: 'repository', id: 'r1', name: 'app', local_path: null, default_branch: 'main' }] };

/* A skill preview with nothing to hold a Start. */
const CLEAR_SKILLS: FactorySkillPreview = { roots: ['feature'], skills: [], warnings: [], refusal: null };
/* One whose Build skill declares steps the sidecar can't read, so Build would run past that skill's own stops. */
const UNREADABLE_STEPS: FactorySkillPreview = { ...CLEAR_SKILLS, warning_revision: 'a'.repeat(64),
  warnings: [{ code: 'skill_step_invalid', name: 'kickoff-ticket', parent: null, reason: 'id' }] };

/* The repositories and the checks the card's Start reads are ready and clear,
   the sidecar serves no skill dependencies, this desktop launches every
   harness on MindsHub, the user's own settings hold nothing and memory reads
   normal, unless a test says otherwise. */
beforeEach(() => {
  fetchProject.mockResolvedValue(CLONED);
  host.preflight.mockResolvedValue([]);
  host.projectChecks.mockResolvedValue([]);
  host.supportsHostedClaude.mockReturnValue(true);
  host.supportsEngine.mockReturnValue(true);
  host.mindshubNotices = async () => [];
  host.cancelQueuedStart = undefined;
  queue.version.mockResolvedValue(null);
  host.readPermission.mockResolvedValue(null);
  host.readMemory.mockResolvedValue({ level: 'normal', swap: '0.00M' });
  skills.served.mockResolvedValue(false);
  skills.preview.mockResolvedValue(CLEAR_SKILLS);
});
afterEach(() => { vi.resetAllMocks(); forgetSpawnChecks(); forgetSignOffStarts(); forgetStartRecords(); vi.useRealTimers(); });

const WORK_ITEM = '3f9a1c2e-7b4d-4c1a-9e2f-5a6b7c8d9e0f';
const HOLDER = '9e4a6b1c-2d3e-4f50-8a61-7b8c9d0e1f23';

const proposal: AskProposal = {
  flow_agent: 'build', work_kind: 'feature', harness: 'claude_code', launch_mode: 'mindshub', model: 'claude-sonnet-5-5', effort: 'high',
  ultracode: true, start_line: 'Build the export.', proposed_by_session_id: null, proposed_by_name: null,
};

function nextAgent(fields: Partial<FactoryAsk> = {}): FactoryAsk {
  return ask('next', {
    kind: 'next_agent', work_item_id: WORK_ITEM, opened_seq: 12, proposal, auto: { decision: 'start' },
    handoff: { kind: 'next', flow_agent: 'start_work', report_written: true }, ...fields,
  });
}

/* The folder's preview, with `holder` mid-turn when `busy`. */
const preview = (holder: string | null, busy = false): WorktreeCall<WorktreePreview> => ({
  kind: 'ok', value: { held_by: holder && 'build-12', holder_session_id: holder, holder_busy: busy, holder_background: false, holder_state_since: null,
    uncommitted: [], ports: {} },
});

/* The user's own Claude Code settings, with the user file reading as unknown. */
const UNKNOWN_SETTINGS: ClaudePermissionReading = {
  harness: 'claude_code', unreadable: { scope: 'user', problem: 'not_json' }, autoModeDisabled: false, configDirFromEnv: false,
};

const sent = (answer: ReturnType<typeof vi.fn>) => answer.mock.calls.map(([askId, body, shownChecks, branch, worktree]) =>
  ({ askId, body, shownChecks, branch, worktree }));

/* The Starts a send keeps, as the hook's state holds them. */
function keeper() {
  let kept: KeptStarts = NO_KEPT_STARTS;
  return { keep: (change: (current: KeptStarts) => KeptStarts) => { kept = change(kept); }, kept: () => kept };
}

function deps(answer: AnswerPath = vi.fn(async () => undefined), keep?: ReturnType<typeof keeper>['keep']) {
  return { answer, wait: vi.fn<(ms: number) => Promise<void>>(async () => {}), ...(keep && { keep }) };
}

/* Lets the hook's promises, renders and effects run. */
const settle = () => act(async () => { await new Promise(resolve => { setTimeout(resolve, 0); }); });

/* Under fake timers: lets the hook's promises, renders and effects run,
   with `ms` passing first. */
const pass = async (ms = 0) => {
  await act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  await act(async () => { await vi.advanceTimersByTimeAsync(0); });
};

const WARNING: LaunchCheck = { code: 'claude_version_unread', level: 'warning', detail: { reason: 'timed_out' } };
/* A check of the project and agent's own (PROJECT_CHECK_CODES). */
const OWN_WARNING: LaunchCheck = { code: 'sideload_no_worktree', level: 'warning' };
const REFUSAL: LaunchCheck = { code: 'cli_missing', level: 'refusal' };
const WAIT: LaunchCheck = { code: 'sidecar_waiting', level: 'wait' };
const CONTEXT = { projectId: 'p1', flowAgent: 'build' } as const;

describe("Auto's answers, through the click path", () => {
  it("starts a writer on the proposal's picks, with the branch, folder and checks a click's Start carries", async () => {
    previewWorktree.mockResolvedValue(preview(HOLDER));
    const send = deps();
    await expect(sendAutoAnswer(nextAgent(), { decision: 'start' }, send)).resolves.toBe('sent');
    /* The checks the card's Start reads: Claude Code's, then the project and agent's. */
    expect(host.preflight.mock.calls).toEqual([[]]);
    expect(host.projectChecks.mock.calls).toEqual([[CONTEXT]]);
    expect(previewWorktree).toHaveBeenCalledExactlyOnceWith({ ask_id: 'next', opened_seq: 12, work_item_id: WORK_ITEM, flow_agent: 'build' });
    /* The settings the card's permission line reads for a Claude · MindsHub Start. */
    expect(host.readPermission).toHaveBeenCalledExactlyOnceWith(
      { harness: 'claude_code', workingFolder: null, baseRef: null, launchMode: 'mindshub', projectId: 'p1' });
    expect(sent(vi.mocked(send.answer))).toEqual([{
      askId: 'next',
      body: {
        decision: 'start', opened_seq: 12, memory_level: 'normal', by_auto: true,
        pick: { model: 'claude-sonnet-5-5', effort: 'high', ultracode: true, launch_mode: 'mindshub' },
      },
      shownChecks: { checkContext: { projectId: 'p1', flowAgent: 'build' }, hostedProjectId: 'p1' },
      branch: { workItemId: WORK_ITEM, flowAgent: 'build', workKind: 'feature', name: null },
      worktree: { workItemId: WORK_ITEM, flowAgent: 'build', expectedHolder: HOLDER },
    }]);
  });

  it("starts an engine agent with the Code Project's mode the card shows, and no Claude Code checks", async () => {
    const engine = nextAgent({
      proposal: { ...proposal, flow_agent: 'review', work_kind: 'pr_review', harness: 'codex_engine', launch_mode: null, model: 'gpt-6-astra', effort: 'medium', ultracode: false },
      permission: { engine_mode: 'workspace', skips_asks: false },
    });
    previewWorktree.mockResolvedValue(preview(null));
    const send = deps();
    await sendAutoAnswer(engine, { decision: 'start' }, send);
    expect(sent(vi.mocked(send.answer))).toEqual([{
      askId: 'next',
      body: {
        decision: 'start', opened_seq: 12, memory_level: 'normal', by_auto: true,
        pick: { harness: 'codex_engine', model: 'gpt-6-astra', effort: 'medium', ultracode: false, engine_permission_mode: 'workspace' },
      },
      shownChecks: {}, branch: undefined, worktree: undefined,
    }]);
    expect(host.preflight).not.toHaveBeenCalled();
    expect(host.projectChecks).not.toHaveBeenCalled();
  });

  it("starts an Anton agent on the proposal's Anton pick, and reads no Claude Code checks, as the card's Start reads none", async () => {
    const anton = nextAgent({
      proposal: { ...proposal, flow_agent: 'answer', work_kind: 'general', harness: 'anton', launch_mode: null, model: 'claude-sonnet-5-5', effort: 'medium', ultracode: false },
    });
    const send = deps();
    await expect(sendAutoAnswer(anton, { decision: 'start' }, send)).resolves.toBe('sent');
    expect(sent(vi.mocked(send.answer))).toEqual([{
      askId: 'next',
      body: {
        decision: 'start', opened_seq: 12, memory_level: 'normal', by_auto: true,
        pick: { harness: 'anton', model: 'claude-sonnet-5-5', effort: 'medium', ultracode: false },
      },
      shownChecks: {}, branch: undefined, worktree: undefined,
    }]);
    expect(host.preflight).not.toHaveBeenCalled();
    expect(host.projectChecks).not.toHaveBeenCalled();
  });

  it("reads a Codex tab's checks for the folder the ask names, and sends that checkout with the Start", async () => {
    const tab = nextAgent({
      proposal: { ...proposal, flow_agent: 'review', work_kind: 'pr_review', harness: 'codex_tab', launch_mode: null, model: 'gpt-6-astra', effort: 'medium', ultracode: false },
      agent_folder: { path: '/work/alpha', base_ref: 'main' },
    });
    const checkouts = [{ path: '/work/alpha', baseRef: 'main', includeCopy: true }];
    previewWorktree.mockResolvedValue(preview(null));
    const send = deps();
    await expect(sendAutoAnswer(tab, { decision: 'start' }, send)).resolves.toBe('sent');
    expect(host.preflight.mock.calls).toEqual([['codex_tab', checkouts]]);
    expect(host.projectChecks).not.toHaveBeenCalled();
    /* No Codex reading keeps a card's Start off. */
    expect(host.readPermission).not.toHaveBeenCalled();
    expect(vi.mocked(send.answer).mock.calls[0][5]).toEqual(checkouts);
  });

  it.each([
    ['a warning the user starts past', [WARNING], []],
    ['a check that refuses', [REFUSAL], []],
    ['a check that waits', [WAIT], []],
    ["a warning of the project and agent's own", [], [OWN_WARNING]],
  ] as const)("sends no Start while the card's checks hold %s, and reads no folder", async (_case, all, own) => {
    host.preflight.mockResolvedValue(all);
    host.projectChecks.mockResolvedValue(own);
    const send = deps();
    await expect(sendAutoAnswer(nextAgent(), { decision: 'start' }, send)).resolves.toBe('unsendable');
    expect(send.answer).not.toHaveBeenCalled();
    expect(previewWorktree).not.toHaveBeenCalled();
  });

  /* The card's Start stays off until the user clones the repository
     (CloneRepositoryNotice), so Auto's waits on the user's own Start. A
     Project read that failed is this window's own, which a later try may
     read. */
  it.each([
    ['ready', async () => CLONED, 'sent'],
    ['in need of a clone', async () => NOT_CLONED, 'waits'],
    ["a Project that can't be read", async () => { throw new Error('Project read failed'); }, 'unsendable'],
  ] as const)("reads the repositories the card's Start reads, and sends a Start only while they are ready: %s", async (_case, read, outcome) => {
    fetchProject.mockImplementation(read);
    previewWorktree.mockResolvedValue(preview(null));
    const send = deps();
    await expect(sendAutoAnswer(nextAgent(), { decision: 'start' }, send)).resolves.toBe(outcome);
    expect(fetchProject).toHaveBeenCalledExactlyOnceWith('p1');
    expect(send.answer).toHaveBeenCalledTimes(outcome === 'sent' ? 1 : 0);
    expect(host.preflight).toHaveBeenCalledTimes(outcome === 'sent' ? 1 : 0);
  });

  it("reads only the repositories the opening selected, and none for an opening that selected none", async () => {
    fetchProject.mockResolvedValue({ resources: [...CLONED.resources, { ...NOT_CLONED.resources[0], id: 'r2' }] });
    previewWorktree.mockResolvedValue(preview(null));
    const selected = (repositories: { resource_id: string; base_branch: string | null }[]) => nextAgent({ proposal: { ...proposal, repositories } });
    await expect(sendAutoAnswer(selected([{ resource_id: 'r1', base_branch: null }]), { decision: 'start' }, deps())).resolves.toBe('sent');
    await expect(sendAutoAnswer(selected([{ resource_id: 'r2', base_branch: null }]), { decision: 'start' }, deps())).resolves.toBe('waits');
    fetchProject.mockClear();
    await expect(sendAutoAnswer(nextAgent({ proposal: { ...proposal, flow_agent: 'start_work', repositories: [] } }), { decision: 'start' }, deps())).resolves.toBe('sent');
    expect(fetchProject).not.toHaveBeenCalled();
  });

  /* The branch route takes a project's only repository by itself, and refuses to choose among several. */
  it('leaves a start that needs a branch to the user while the work item names none of several repositories', async () => {
    const remote = (id: string) => ({ ...CLONED.resources[0], id, repository: `mindsdb/${id}` });
    const none = (flowAgent: 'build' | 'answer' = 'build') => nextAgent({ proposal: { ...proposal, flow_agent: flowAgent, repositories: [] } });
    previewWorktree.mockResolvedValue(preview(null));
    fetchProject.mockResolvedValue({ resources: [remote('r1'), remote('r2')] });
    const send = deps();
    await expect(sendAutoAnswer(none(), { decision: 'start' }, send)).resolves.toBe('waits');
    expect(send.answer).not.toHaveBeenCalled();
    expect(startRecordOf(none())?.state).toEqual({ kind: 'held', held: { by: 'repositories', status: 'unselected' } });
    await expect(sendAutoAnswer(none('answer'), { decision: 'start' }, send)).resolves.toBe('sent');
    /* A folder with no remote takes no branch. */
    fetchProject.mockResolvedValue({ resources: [remote('r1'), CLONED.resources[0]] });
    await expect(sendAutoAnswer(none(), { decision: 'start' }, send)).resolves.toBe('sent');
    /* The branch route answers for a project that didn't read. */
    fetchProject.mockRejectedValue(new Error('offline'));
    await expect(sendAutoAnswer(none(), { decision: 'start' }, send)).resolves.toBe('sent');
  });

  it("sends no Start whose checks can't be read", async () => {
    host.preflight.mockRejectedValue(new Error('no handler'));
    const send = deps();
    await expect(sendAutoAnswer(nextAgent(), { decision: 'start' }, send)).resolves.toBe('unsendable');
    expect(send.answer).not.toHaveBeenCalled();
  });

  it.each([
    [{ decision: 'sign_off' }, { kind: 'sign_off' }, { decision: 'sign_off', opened_seq: 12, by_auto: true }],
    [{ decision: 'approve_review_edits' }, { kind: 'plan_review' }, { decision: 'approve_review_edits', opened_seq: 12, by_auto: true }],
    [{ decision: 'plan_accepted' }, { kind: 'plan_review' }, { decision: 'plan_accepted', by_auto: true }],
    [{ decision: 'answer', option: 'Streaming' }, { kind: 'question' },
      { answers: [{ index: 0, values: ['Streaming'], text: null }], by_auto: true }],
  ] as const)('sends %j as the click sends it, marked by Auto', async (auto, fields, body) => {
    const send = deps();
    await expect(sendAutoAnswer(ask('a', { ...fields, opened_seq: 12, auto }), auto as AutoAnswer, send)).resolves.toBe('sent');
    expect(sent(vi.mocked(send.answer))).toEqual([{ askId: 'a', body, shownChecks: undefined, branch: undefined, worktree: undefined }]);
    expect(previewWorktree).not.toHaveBeenCalled();
  });

  /* Auto approves a plan as shown: a restart an older sidecar still names
     beside its approval never reaches the body, so the agent goes on in the
     same process. */
  it("approves a writer's plan as shown, with no restart, whatever the ask's auto names beside it", async () => {
    const send = deps();
    const auto = parseAutoAnswer({ decision: 'plan_accepted', restart: { effort: 'max', ultracode: true } });
    expect(auto).toEqual({ decision: 'plan_accepted' });
    await expect(sendAutoAnswer(ask('a', { kind: 'plan_review', opened_seq: 12, auto }), auto!, send)).resolves.toBe('sent');
    expect(sent(vi.mocked(send.answer))).toEqual([
      { askId: 'a', body: { decision: 'plan_accepted', by_auto: true }, shownChecks: undefined, branch: undefined, worktree: undefined },
    ]);
  });

  it.each([
    ['409 auto_declined', new AskAnswerRefused(409, null, null, 'auto_declined')],
    ['another 4xx', new AskAnswerRefused(422, 'invalid', null, null)],
    ['a Start the sidecar refused', new Error('409')],
  ])('takes %s as final, and sends nothing again', async (_case, refusal) => {
    const answer = vi.fn(async () => { throw refusal; });
    const send = deps(answer);
    await expect(sendAutoAnswer(ask('a', { kind: 'sign_off', opened_seq: 12 }), { decision: 'sign_off' }, send)).resolves.toBe('refused');
    expect(answer).toHaveBeenCalledOnce();
    expect(send.wait).not.toHaveBeenCalled();
  });

  it('sends again after a network failure, at most twice', async () => {
    const answer = vi.fn(async () => { throw new TypeError('Failed to fetch'); });
    const send = deps(answer);
    /* No sidecar answered, so the opening is not done. */
    await expect(sendAutoAnswer(ask('a', { kind: 'sign_off', opened_seq: 12 }), { decision: 'sign_off' }, send)).resolves.toBe('not_sent');
    expect(answer).toHaveBeenCalledTimes(1 + AUTO_RETRIES);
    expect(send.wait.mock.calls).toEqual([[AUTO_RETRY_MS], [AUTO_RETRY_MS]]);

    const recovers = vi.fn<AnswerPath>().mockRejectedValueOnce(new TypeError('Failed to fetch')).mockResolvedValueOnce(undefined);
    await expect(sendAutoAnswer(ask('b', { kind: 'sign_off', opened_seq: 12 }), { decision: 'sign_off' }, deps(recovers))).resolves.toBe('sent');
    expect(recovers).toHaveBeenCalledTimes(2);
  });

  it("sends no Start whose writer's folder the preview can't read", async () => {
    previewWorktree.mockResolvedValue({ kind: 'unreachable' });
    const send = deps();
    await expect(sendAutoAnswer(nextAgent(), { decision: 'start' }, send)).resolves.toBe('unsendable');
    expect(send.answer).not.toHaveBeenCalled();
  });

  it.each([
    ['the store changed', new AnswerNotSent('Factory store changed')],
    ['the window is reconnecting', new AnswerNotSent('Factory is reconnecting')],
    ["a Start of the ask already runs", new AnswerNotSent('Launch already in progress')],
    ['the store changed under the request', new DOMException('Aborted', 'AbortError')],
  ])('takes an answer the click path did not send, because %s, as not sent, with no wait and nothing kept', async (_case, cause) => {
    previewWorktree.mockResolvedValue(preview(null));
    const answer = vi.fn(async () => { throw cause; });
    const starts = keeper();
    const send = deps(answer, starts.keep);
    await expect(sendAutoAnswer(nextAgent(), { decision: 'start' }, send)).resolves.toBe('not_sent');
    expect(answer).toHaveBeenCalledOnce();
    expect(send.wait).not.toHaveBeenCalled();
    expect(starts.kept().size).toBe(0);
  });

  it.each([
    ['a reading', async (): Promise<FactoryMemoryReading | null> => ({ level: 'warning', swap: '512.00M' }), 'warning'],
    ['no reading', async (): Promise<FactoryMemoryReading | null> => null, null],
    ['a read that fails', async (): Promise<FactoryMemoryReading | null> => { throw new Error('no handler'); }, null],
  ] as const)("sends the memory level the card's Start sends, from %s, and starts all the same", async (_case, read, level) => {
    host.readMemory.mockImplementation(read);
    previewWorktree.mockResolvedValue(preview(null));
    const send = deps();
    await expect(sendAutoAnswer(nextAgent(), { decision: 'start' }, send)).resolves.toBe('sent');
    expect(sent(vi.mocked(send.answer))[0].body).toMatchObject({ decision: 'start', memory_level: level, by_auto: true });
  });
});

/* The gate that keeps the card's Start off (startHold) holds Auto's too, so
   Auto records no go that its launch would refuse. */
describe("Auto's Start while the card's Start stays off", () => {
  const engineAgent = () => nextAgent({
    proposal: { ...proposal, flow_agent: 'review', work_kind: 'pr_review', harness: 'codex_engine', launch_mode: null, model: 'gpt-6-astra', effort: 'medium', ultracode: false },
    permission: { engine_mode: 'workspace', skips_asks: false },
  });
  const antonAgent = () => nextAgent({
    proposal: { ...proposal, flow_agent: 'answer', work_kind: 'general', harness: 'anton', launch_mode: null, model: 'claude-sonnet-5-5', effort: 'medium', ultracode: false },
  });

  it("sends no Start while the agent that holds the writer's folder is busy, and sends it once the holder is free", async () => {
    previewWorktree.mockResolvedValue(preview(HOLDER, true));
    const send = deps();
    await expect(sendAutoAnswer(nextAgent(), { decision: 'start' }, send)).resolves.toBe('busy');
    expect(send.answer).not.toHaveBeenCalled();
    previewWorktree.mockResolvedValue(preview(HOLDER));
    await expect(sendAutoAnswer(nextAgent(), { decision: 'start' }, send)).resolves.toBe('sent');
    expect(sent(vi.mocked(send.answer))).toMatchObject([{ worktree: { workItemId: WORK_ITEM, flowAgent: 'build', expectedHolder: HOLDER } }]);
  });

  it("reads the user's own Claude Code settings for the folder the ask names, and sends no Start while one reads as unknown", async () => {
    host.readPermission.mockResolvedValue(UNKNOWN_SETTINGS);
    previewWorktree.mockResolvedValue(preview(null));
    const row = nextAgent({ agent_folder: { path: '/work/app', base_ref: 'main' } });
    const send = deps();
    await expect(sendAutoAnswer(row, { decision: 'start' }, send)).resolves.toBe('unsendable');
    expect(host.readPermission).toHaveBeenCalledExactlyOnceWith(
      { harness: 'claude_code', workingFolder: '/work/app', baseRef: 'main', launchMode: 'mindshub', projectId: 'p1' });
    expect(send.answer).not.toHaveBeenCalled();
    /* The file reads again. */
    host.readPermission.mockResolvedValue({ ...UNKNOWN_SETTINGS, unreadable: null });
    await expect(sendAutoAnswer(row, { decision: 'start' }, send)).resolves.toBe('sent');
    expect(send.answer).toHaveBeenCalledOnce();
  });

  it("sends no Start whose settings can't be read", async () => {
    host.readPermission.mockRejectedValue(new Error('no handler'));
    previewWorktree.mockResolvedValue(preview(null));
    const send = deps();
    await expect(sendAutoAnswer(nextAgent(), { decision: 'start' }, send)).resolves.toBe('unsendable');
    expect(send.answer).not.toHaveBeenCalled();
  });

  it.each<[string, () => FactoryAsk, () => void]>([
    ['a Claude Code Start where hosted agents don’t run', () => nextAgent(), () => { host.supportsHostedClaude.mockReturnValue(false); }],
    ['an engine Start on a shell without the engine', engineAgent, () => { host.supportsEngine.mockReturnValue(false); }],
    ['an Anton Start on a shell without the engine', antonAgent, () => { host.supportsEngine.mockReturnValue(false); }],
    ['a Claude · MindsHub Start on a shell with no MindsHub launch', () => nextAgent(), () => { host.mindshubNotices = undefined; }],
  ])('sends no %s, and leaves it to the user, since the shell stays as it is', async (_case, row, shell) => {
    shell();
    previewWorktree.mockResolvedValue(preview(null));
    const send = deps();
    await expect(sendAutoAnswer(row(), { decision: 'start' }, send)).resolves.toBe('waits');
    expect(send.answer).not.toHaveBeenCalled();
  });
});

describe("Auto's Start on a sidecar that serves skill dependencies, as the card's Start reads them", () => {
  beforeEach(() => { skills.served.mockResolvedValue(true); });

  /* The card's checks read the harness, the checkouts and the launch mode
     of the start (startCheckContext), and its Start reads the skill preview. */
  const SKILL_CONTEXT = {
    projectId: 'p1', flowAgent: 'build', harness: 'claude_code', checkouts: [{ path: '/work/app', baseRef: null, includeCopy: false }],
    hasSkillRepository: false, launchMode: 'mindshub', skillDependencies: true,
  } as const;

  it("reads the skill preview and runs the project checks with the card's skill context", async () => {
    previewWorktree.mockResolvedValue(preview(null));
    const send = deps();
    await expect(sendAutoAnswer(nextAgent(), { decision: 'start' }, send)).resolves.toBe('sent');
    expect(skills.preview).toHaveBeenCalledExactlyOnceWith('p1', 'feature', 'build', 'claude_code');
    expect(host.projectChecks.mock.calls).toEqual([[SKILL_CONTEXT]]);
    expect(sent(vi.mocked(send.answer))[0].shownChecks).toEqual({ checkContext: SKILL_CONTEXT, hostedProjectId: 'p1' });
  });

  it("runs a Codex tab's project checks too, with its harness and a selected repository's remote identity", async () => {
    fetchProject.mockResolvedValue({ resources: [{ ...CLONED.resources[0], repository: 'acme/app' }] });
    const tab = nextAgent({
      proposal: { ...proposal, flow_agent: 'review', work_kind: 'pr_review', harness: 'codex_tab', launch_mode: null, model: 'gpt-6-astra', effort: 'medium', ultracode: false },
    });
    previewWorktree.mockResolvedValue(preview(null));
    await expect(sendAutoAnswer(tab, { decision: 'start' }, deps())).resolves.toBe('sent');
    expect(skills.preview).toHaveBeenCalledExactlyOnceWith('p1', 'pr_review', 'review', 'codex_tab');
    expect(host.projectChecks.mock.calls).toEqual([[{ projectId: 'p1', flowAgent: 'review', harness: 'codex_tab',
      checkouts: [{ path: '/work/app', baseRef: 'main', includeCopy: true }], hasSkillRepository: true, skillDependencies: true }]]);
  });

  it.each([
    ['a missing skill', { ...CLEAR_SKILLS, refusal: { code: 'skill_missing', name: 'helper', chain: ['feature', 'helper'] } }],
    ['a skill that requires itself', { ...CLEAR_SKILLS, refusal: { code: 'skill_cycle', name: 'feature', chain: ['feature', 'helper', 'feature'] } }],
    ['a warning the user starts past', { ...CLEAR_SKILLS, warnings: [{ code: 'skill_depth', name: 'helper', parent: 'feature' }] }],
    ["a step declaration that can't be read", UNREADABLE_STEPS],
    ['a stop on an id Factory keeps', { ...CLEAR_SKILLS, warnings: [{ code: 'skill_stop_reserved', name: 'kickoff-ticket', parent: 'plan' }] }],
    ['a revision that no warning this build knows explains', { ...CLEAR_SKILLS, warning_revision: 'b'.repeat(64) }],
  ] as const)('sends no Start while the skill preview holds %s, on every harness', async (_case, held) => {
    skills.preview.mockResolvedValue(held);
    const anton = nextAgent({
      proposal: { ...proposal, flow_agent: 'answer', work_kind: 'general', harness: 'anton', launch_mode: null, model: 'claude-sonnet-5-5', effort: 'medium', ultracode: false },
    });
    for (const row of [nextAgent(), anton]) {
      const send = deps();
      await expect(sendAutoAnswer(row, { decision: 'start' }, send)).resolves.toBe('unsendable');
      expect(send.answer).not.toHaveBeenCalled();
    }
    expect(skills.preview.mock.calls.map(([, , , harness]) => harness)).toEqual(['claude_code', 'anton']);
    expect(previewWorktree).not.toHaveBeenCalled();
  });

  it("starts nothing from Auto's timer while a step declaration can't be read, and starts once the skill is fixed", async () => {
    vi.useFakeTimers();
    skills.preview.mockResolvedValue(UNREADABLE_STEPS);
    previewWorktree.mockResolvedValue(preview(null));
    const answer = vi.fn<AnswerPath>(async () => undefined);
    renderHook(() => useAutoAnswers([nextAgent()], answer, true));
    await pass();
    await pass(AUTO_LOCAL_RETRY_MS[0]);
    expect(skills.preview).toHaveBeenCalledTimes(2);
    expect(answer).not.toHaveBeenCalled();
    skills.preview.mockResolvedValue(CLEAR_SKILLS);
    await pass(AUTO_LOCAL_RETRY_MS[1]);
    expect(answer).toHaveBeenCalledOnce();
  });

  it.each([
    ['a disabled skill', { code: 'skill_disabled', name: 'helper', parent: null }],
    ['a work step on an id Factory keeps', { code: 'skill_step_reserved', name: 'kickoff-ticket', parent: 'code' }],
    ['steps no agent reads', { code: 'skill_steps_unused', name: 'feature', parent: null }],
  ] as const)('starts past %s, which the card shows but starts past too', async (_case, warning) => {
    skills.preview.mockResolvedValue({ ...CLEAR_SKILLS, warnings: [warning] });
    previewWorktree.mockResolvedValue(preview(null));
    await expect(sendAutoAnswer(nextAgent(), { decision: 'start' }, deps())).resolves.toBe('sent');
  });

  it("sends no Start whose skill preview can't be read", async () => {
    skills.preview.mockRejectedValue(new Error('404'));
    const send = deps();
    await expect(sendAutoAnswer(nextAgent(), { decision: 'start' }, send)).resolves.toBe('unsendable');
    expect(send.answer).not.toHaveBeenCalled();
  });
});

describe("what Auto does with its Start's launch, as the card's own Start does", () => {
  const started: LaunchResult = { ok: true, agent: { sessionId: 's1', name: 'build-1', workItemId: WORK_ITEM, flowAgent: 'build', cliVersion: '2.1.340',
    model: null, effort: null, ultracode: false, permissionMode: 'default', cwd: '/work', commit: null, running: true, exitCode: null } };
  const setupFailed: LaunchResult = { ok: false, refusal: { code: 'setup_failed', output: 'npm ci failed', timedOut: false } };
  const busy: LaunchResult = { ok: false, refusal: { code: 'worktree_busy' } };

  async function start(result: LaunchResult | Error, starts = keeper()) {
    previewWorktree.mockResolvedValue(preview(null));
    const answer = vi.fn<AnswerPath>(async () => {
      if (result instanceof Error) throw result;
      return result;
    });
    const row = nextAgent();
    const outcome = await sendAutoAnswer(row, { decision: 'start' }, deps(answer, starts.keep));
    return { outcome, row, kept: starts.kept().get(askProjectionKey(row)) };
  }

  it.each([['a failed setup', setupFailed], ['a busy folder', busy]])("keeps a Start whose launch ended on %s, with the launch's refusal", async (_case, result) => {
    const { outcome, row, kept } = await start(result);
    expect(outcome).toBe('launch_refused');
    expect(kept).toEqual({ ask: row, refusal: result.ok ? undefined : result.refusal });
  });

  it('keeps no Start whose agent started, and drops the one an earlier try kept', async () => {
    const starts = keeper();
    expect((await start(new Error('launch IPC failed'), starts)).kept).toMatchObject({ failed: true });
    const { outcome, kept } = await start(started, starts);
    expect(outcome).toBe('sent');
    expect(kept).toBeUndefined();
    expect(starts.kept().size).toBe(0);
  });

  it.each([
    ['threw after the sidecar answered', new Error('launch IPC failed'), 'refused'],
    ['lost its last response on the network', new TypeError('Failed to fetch'), 'not_sent'],
  ] as const)('keeps a Start that %s as failed, since its go may be recorded', async (_case, cause, expected) => {
    const { outcome, row, kept } = await start(cause);
    expect(outcome).toBe(expected);
    expect(kept).toEqual({ ask: row, failed: true });
  });

  /* The sidecar recorded no go of Auto's Start, so the ask waits on the
     user's own Start, as in Manual, and no saved go's card shows for it. */
  it.each([
    ['refused its answer with 409 auto_declined', new StartAnswerRefused(409, AUTO_DECLINED)],
    ["refused its answer with 409 ask_closed, as after the user's own Start", new StartAnswerRefused(409, 'ask_closed')],
    ['refused with 409 go_changed, as a go that no longer held', new StartGoChanged()],
  ] as const)('keeps nothing for a Start whose answer the sidecar %s, and sends it no more', async (_case, cause) => {
    const starts = keeper();
    const { outcome, kept } = await start(cause, starts);
    expect(outcome).toBe('refused');
    expect(kept).toBeUndefined();
    expect(starts.kept().size).toBe(0);
  });

  it.each(['auto_declined', 'ask_changed'] as const)("keeps nothing for a Start whose answer the branch route refused with %s", async (reason) => {
    const starts = keeper();
    const { outcome, kept } = await start({ ok: false, refusal: { code: 'start_answer_refused', reason } }, starts);
    expect(outcome).toBe('refused');
    expect(kept).toBeUndefined();
    expect(starts.kept().size).toBe(0);
  });

  it("shows the checks a Codex tab's spawn refused on the ask's cards", async () => {
    const view = renderHook(() => useSpawnChecks('next'));
    const refusal = { code: 'spawn_checks', checks: [{ code: 'cli_missing', level: 'refusal' }] } as const;
    await act(async () => { await start({ ok: false, refusal }); });
    expect(view.result.current).toEqual(refusal);
    await act(async () => { await start(started); });
    expect(view.result.current).toBeNull();
  });

  it('shows the checks a launch refused on to the cards that read them', async () => {
    const view = renderHook(() => useHostedPreflight(true, 'claude_code', [], CONTEXT));
    await vi.waitFor(() => expect(view.result.current).toEqual([]));
    await act(async () => { await start({ ok: false, refusal: { code: 'checks', checks: [WARNING, OWN_WARNING] } }); });
    expect(view.result.current).toEqual([WARNING, OWN_WARNING]);
  });
});

/* A Send back opens its agent's redo marked `starts` (handoff.sent_back),
   with no `auto`: the person's Send back is the go, so the sender starts it
   as a card's Start would, marked `by_send_back`. */
describe("a Send back's redo, through the same sender", () => {
  const redo = (sentBack: 'starts' | 'waits' | null, fields: Partial<FactoryAsk> = {}) => nextAgent({
    auto: undefined, handoff: { kind: 'next', flow_agent: 'start_work', report_written: true, redo_of: 'sign-1', sent_back: sentBack }, ...fields,
  });
  const MINDSHUB_PICK = { model: 'claude-sonnet-5-5', effort: 'high', ultracode: true, launch_mode: 'mindshub' };

  it("starts it on the picks it opened on, with no ask_first, since the work item's Mode sets a Claude Code agent's permission mode", async () => {
    previewWorktree.mockResolvedValue(preview(null));
    const answer = vi.fn<AnswerPath>(async () => undefined);
    renderHook(() => useAutoAnswers([redo('starts')], answer, true));
    await vi.waitFor(() => expect(answer).toHaveBeenCalledOnce());
    expect(answer.mock.calls[0][1]).toEqual({ decision: 'start', opened_seq: 12, memory_level: 'normal', by_send_back: true, pick: MINDSHUB_PICK });
  });

  it("asks nothing in the Inbox on a harness whose card doesn't by default", async () => {
    const engine = redo('starts', { proposal: { ...proposal, flow_agent: 'review', work_kind: 'pr_review', harness: 'codex_engine', launch_mode: null,
      model: 'gpt-6-astra', effort: 'medium', ultracode: false }, permission: { engine_mode: 'workspace', skips_asks: false } });
    previewWorktree.mockResolvedValue(preview(null));
    const answer = vi.fn<AnswerPath>(async () => undefined);
    renderHook(() => useAutoAnswers([engine], answer, true));
    await vi.waitFor(() => expect(answer).toHaveBeenCalledOnce());
    const body = answer.mock.calls[0][1] as { pick: object; by_send_back?: true; by_auto?: true };
    expect(body.by_send_back).toBe(true);
    expect(body.by_auto).toBeUndefined();
    expect(body.pick).not.toHaveProperty('ask_first');
  });

  it("sends a redo's Start only while the sidecar marks it `starts` and it is open, and Auto's own answer where the ask has one", () => {
    expect(senderAnswer(redo('starts'))).toEqual({ decision: 'send_back_start' });
    expect([senderAnswer(redo('waits')), senderAnswer(redo(null)), senderAnswer({ ...redo('starts'), state: 'answered' })]).toEqual([null, null, null]);
    expect(senderAnswer(nextAgent())).toEqual({ decision: 'start' });
    expect(senderAnswer(ask('design', { kind: 'skill_stop', auto: { decision: 'sign_off' } }))).toBeNull();
  });

  it("leaves the redo to the person while its skill's step declaration can't be read", async () => {
    skills.served.mockResolvedValue(true);
    skills.preview.mockResolvedValue(UNREADABLE_STEPS);
    previewWorktree.mockResolvedValue(preview(null));
    const send = deps();
    await expect(sendAutoAnswer(redo('starts'), { decision: 'send_back_start' }, send)).resolves.toBe('unsendable');
    expect(send.answer).not.toHaveBeenCalled();
  });

  it('leaves the redo to the user once the sidecar refuses its go, and keeps nothing', async () => {
    previewWorktree.mockResolvedValue(preview(null));
    const store = keeper();
    const answer = vi.fn<AnswerPath>(async () => { throw new StartGoChanged(); });
    await expect(sendAutoAnswer(redo('starts'), { decision: 'send_back_start' }, deps(answer, store.keep))).resolves.toBe('refused');
    expect(answer).toHaveBeenCalledOnce();
    expect(store.kept()).toBe(NO_KEPT_STARTS);
  });
});

describe("the window's Auto sender", () => {
  const signOff = ask('s', { kind: 'sign_off', opened_seq: 4, auto: { decision: 'sign_off' } });

  it('sends once per ask and opening across renders, and again for a new opening', async () => {
    const answer = vi.fn<AnswerPath>(async () => undefined);
    const view = renderHook(({ asks }) => useAutoAnswers(asks, answer, true), { initialProps: { asks: [signOff] } });
    view.rerender({ asks: [signOff] });
    view.rerender({ asks: [{ ...signOff }] });
    await vi.waitFor(() => expect(answer).toHaveBeenCalledOnce());
    view.rerender({ asks: [{ ...signOff, opened_seq: 5 }] });
    await vi.waitFor(() => expect(answer).toHaveBeenCalledTimes(2));
    expect(answer.mock.calls.map(([, body]) => body)).toEqual([
      { decision: 'sign_off', opened_seq: 4, by_auto: true }, { decision: 'sign_off', opened_seq: 5, by_auto: true },
    ]);
    expect(autoKey(signOff)).not.toBe(autoKey({ ...signOff, opened_seq: 5 }));
  });

  it('sends nothing for an ask without auto, nor for one that is no longer open', async () => {
    const answer = vi.fn<AnswerPath>(async () => undefined);
    renderHook(() => useAutoAnswers([ask('p', { kind: 'sign_off', opened_seq: 4 }), { ...signOff, state: 'answered' }], answer, true));
    await new Promise(resolve => { setTimeout(resolve, 0); });
    expect(answer).not.toHaveBeenCalled();
  });

  it('waits until the view of the store is live', async () => {
    const answer = vi.fn<AnswerPath>(async () => undefined);
    const view = renderHook(({ live }) => useAutoAnswers([signOff], answer, live), { initialProps: { live: false } });
    await new Promise(resolve => { setTimeout(resolve, 0); });
    expect(answer).not.toHaveBeenCalled();
    view.rerender({ live: true });
    await vi.waitFor(() => expect(answer).toHaveBeenCalledOnce());
  });

  it.each([
    ['409 auto_declined', new AskAnswerRefused(409, null, null, 'auto_declined')],
    ['a Start the sidecar refused', new Error('409')],
  ])('sends nothing again once the sidecar answered with %s', async (_case, refusal) => {
    const answer = vi.fn<AnswerPath>(async () => { throw refusal; });
    const view = renderHook(({ asks }) => useAutoAnswers(asks, answer, true), { initialProps: { asks: [signOff] } });
    await settle();
    view.rerender({ asks: [{ ...signOff }] });
    await settle();
    view.rerender({ asks: [{ ...signOff }] });
    await settle();
    expect(answer).toHaveBeenCalledOnce();
  });

  const rerenders = async (view: { rerender: (props: { asks: FactoryAsk[] }) => void }, row: FactoryAsk) => {
    for (let render = 0; render < 5; render += 1) {
      view.rerender({ asks: [{ ...row }] });
      await pass();
    }
  };

  it.each([
    ['the store changed', new AnswerNotSent('Factory store changed')],
    ['the window is reconnecting', new AnswerNotSent('Factory is reconnecting')],
    ['a Start of the ask already runs', new AnswerNotSent('Launch already in progress')],
  ])('tries again on its timer when %s, with no render, and sends once the path takes it', async (_case, cause) => {
    vi.useFakeTimers();
    const answer = vi.fn<AnswerPath>().mockRejectedValueOnce(cause).mockResolvedValue(undefined);
    const view = renderHook(({ asks }) => useAutoAnswers(asks, answer, true), { initialProps: { asks: [signOff] } });
    await pass();
    expect(answer).toHaveBeenCalledOnce();
    /* Renders before the timer send nothing. */
    await rerenders(view, signOff);
    await pass(AUTO_LOCAL_RETRY_MS[0] - 1);
    expect(answer).toHaveBeenCalledOnce();
    /* The timer sends with no render from outside. */
    await pass(1);
    expect(answer).toHaveBeenCalledTimes(2);
    /* The path took it, so neither a timer nor a render sends again. */
    await pass(AUTO_LOCAL_RETRY_MS[1] + AUTO_LOCAL_RETRY_MS[2]);
    await rerenders(view, signOff);
    expect(answer).toHaveBeenCalledTimes(2);
  });

  it('holds a try whose timer fired while the view was not live until the view is live again', async () => {
    vi.useFakeTimers();
    const answer = vi.fn<AnswerPath>().mockRejectedValueOnce(new AnswerNotSent('Factory is reconnecting')).mockResolvedValue(undefined);
    const view = renderHook(({ live }) => useAutoAnswers([signOff], answer, live), { initialProps: { live: true } });
    await pass();
    view.rerender({ live: false });
    await pass(AUTO_LOCAL_RETRY_MS[0]);
    expect(answer).toHaveBeenCalledOnce();
    view.rerender({ live: true });
    await pass();
    expect(answer).toHaveBeenCalledTimes(2);
  });

  it('tries an opening it never got to send three times again, at about 5, 15 and 45 seconds, then leaves it to the user, and starts over for a new opening', async () => {
    vi.useFakeTimers();
    expect(AUTO_LOCAL_RETRY_MS).toEqual([5_000, 15_000, 45_000]);
    const answer = vi.fn<AnswerPath>(async () => { throw new AnswerNotSent('Factory is reconnecting'); });
    const view = renderHook(({ asks }) => useAutoAnswers(asks, answer, true), { initialProps: { asks: [signOff] } });
    await pass();
    expect(answer).toHaveBeenCalledOnce();
    for (const [index, delay] of AUTO_LOCAL_RETRY_MS.entries()) {
      await rerenders(view, signOff);
      await pass(delay - 1);
      expect(answer).toHaveBeenCalledTimes(1 + index);
      await pass(1);
      expect(answer).toHaveBeenCalledTimes(2 + index);
    }
    /* The cap holds, across time and renders. */
    await pass(10 * 60_000);
    await rerenders(view, signOff);
    expect(answer).toHaveBeenCalledTimes(1 + AUTO_LOCAL_RETRY_MS.length);
    /* A newer opening of the ask has its own tries. */
    view.rerender({ asks: [{ ...signOff, opened_seq: 5 }] });
    await pass();
    expect(answer).toHaveBeenCalledTimes(2 + AUTO_LOCAL_RETRY_MS.length);
    await pass(AUTO_LOCAL_RETRY_MS[0]);
    expect(answer).toHaveBeenCalledTimes(3 + AUTO_LOCAL_RETRY_MS.length);
    expect(answer.mock.calls.at(-1)?.[1]).toEqual({ decision: 'sign_off', opened_seq: 5, by_auto: true });
  });

  it("reads a Start's folder again on its timer after the preview couldn't read it, at most the same number of times", async () => {
    vi.useFakeTimers();
    previewWorktree.mockResolvedValue({ kind: 'unreachable' });
    const answer = vi.fn<AnswerPath>(async () => undefined);
    const start = nextAgent();
    const view = renderHook(({ asks }) => useAutoAnswers(asks, answer, true), { initialProps: { asks: [start] } });
    await pass();
    expect(previewWorktree).toHaveBeenCalledOnce();
    await rerenders(view, start);
    expect(previewWorktree).toHaveBeenCalledOnce();
    for (const delay of AUTO_LOCAL_RETRY_MS) await pass(delay);
    await pass(10 * 60_000);
    await rerenders(view, start);
    expect(previewWorktree).toHaveBeenCalledTimes(1 + AUTO_LOCAL_RETRY_MS.length);
    expect(answer).not.toHaveBeenCalled();
  });

  it("waits on its timer while the agent that holds a Start's folder is busy, and sends the Start once the holder is free", async () => {
    vi.useFakeTimers();
    previewWorktree.mockResolvedValueOnce(preview(HOLDER, true)).mockResolvedValue(preview(HOLDER));
    const answer = vi.fn<AnswerPath>(async () => undefined);
    const start = nextAgent();
    const view = renderHook(({ asks }) => useAutoAnswers(asks, answer, true), { initialProps: { asks: [start] } });
    await pass();
    expect(previewWorktree).toHaveBeenCalledOnce();
    await rerenders(view, start);
    expect(answer).not.toHaveBeenCalled();
    await pass(AUTO_LOCAL_RETRY_MS[0]);
    expect(previewWorktree).toHaveBeenCalledTimes(2);
    expect(answer).toHaveBeenCalledOnce();
    expect(answer.mock.calls[0][4]).toEqual({ workItemId: WORK_ITEM, flowAgent: 'build', expectedHolder: HOLDER });
  });

  it("goes on trying at the last wait while the agent that holds a Start's folder stays busy, and sends the Start once it frees the folder", async () => {
    vi.useFakeTimers();
    previewWorktree.mockResolvedValue(preview(HOLDER, true));
    const answer = vi.fn<AnswerPath>(async () => undefined);
    renderHook(() => useAutoAnswers([nextAgent()], answer, true));
    await pass();
    for (const delay of AUTO_LOCAL_RETRY_MS) await pass(delay);
    /* Two more tries past the last wait find the holder still busy. */
    const last = AUTO_LOCAL_RETRY_MS[AUTO_LOCAL_RETRY_MS.length - 1];
    await pass(last);
    await pass(last);
    expect(previewWorktree).toHaveBeenCalledTimes(3 + AUTO_LOCAL_RETRY_MS.length);
    expect(answer).not.toHaveBeenCalled();
    previewWorktree.mockResolvedValue(preview(HOLDER));
    await pass(last);
    expect(answer).toHaveBeenCalledOnce();
    expect(answer.mock.calls[0][4]).toEqual({ workItemId: WORK_ITEM, flowAgent: 'build', expectedHolder: HOLDER });
  });

  it('forgets an opening that leaves the asks, with the timer of its next try, so its return tries it anew', async () => {
    vi.useFakeTimers();
    const answer = vi.fn<AnswerPath>().mockRejectedValueOnce(new AnswerNotSent('Factory is reconnecting')).mockResolvedValue(undefined);
    const view = renderHook(({ asks }) => useAutoAnswers(asks, answer, true), { initialProps: { asks: [signOff] } });
    await pass();
    expect(answer).toHaveBeenCalledOnce();
    /* The opening leaves before its next try is due, and comes back. */
    view.rerender({ asks: [] });
    await pass(AUTO_LOCAL_RETRY_MS[0] - 1);
    view.rerender({ asks: [signOff] });
    await pass();
    expect(answer).toHaveBeenCalledTimes(2);
    /* The timer of the try that left sends nothing more. */
    await pass(AUTO_LOCAL_RETRY_MS[0]);
    expect(answer).toHaveBeenCalledTimes(2);
  });

  it('keeps an opening whose try is out when it leaves the asks, so its return sends nothing more', async () => {
    let finish!: () => void;
    const answer = vi.fn<AnswerPath>(() => new Promise<void>(resolve => { finish = resolve; }));
    const view = renderHook(({ asks }) => useAutoAnswers(asks, answer, true), { initialProps: { asks: [signOff] } });
    await settle();
    view.rerender({ asks: [] });
    await settle();
    view.rerender({ asks: [signOff] });
    await settle();
    expect(answer).toHaveBeenCalledOnce();
    finish();
    await settle();
    expect(answer).toHaveBeenCalledOnce();
  });

  /* Only the user's clone readies a repository, which the card's Start waits
     on, so Auto spends no try on it and its timer reads nothing. A Project
     read that failed may answer later, so the timer reads it again, within
     the same tries as any other Start this window couldn't make. */
  it.each([
    ['needs a clone, and waits on the user with no try again', async () => NOT_CLONED, 1],
    ["can't be read, and reads it again on its timer, at most the same number of times",
      async () => { throw new Error('Project read failed'); }, 1 + AUTO_LOCAL_RETRY_MS.length],
  ] as const)('leaves a Start whose Project %s', async (_case, read, reads) => {
    vi.useFakeTimers();
    fetchProject.mockImplementation(read);
    const answer = vi.fn<AnswerPath>(async () => undefined);
    const start = nextAgent();
    const view = renderHook(({ asks }) => useAutoAnswers(asks, answer, true), { initialProps: { asks: [start] } });
    await pass();
    expect(fetchProject).toHaveBeenCalledOnce();
    /* No render reads it again. */
    await rerenders(view, start);
    expect(fetchProject).toHaveBeenCalledOnce();
    for (const delay of AUTO_LOCAL_RETRY_MS) await pass(delay);
    await pass(10 * 60_000);
    await rerenders(view, start);
    expect(fetchProject).toHaveBeenCalledTimes(reads);
    expect(previewWorktree).not.toHaveBeenCalled();
    expect(answer).not.toHaveBeenCalled();
    expect(view.result.current.kept.size).toBe(0);
  });

  it('sends the Start once a later read of its Project answers', async () => {
    vi.useFakeTimers();
    fetchProject.mockRejectedValueOnce(new Error('Project read failed'));
    previewWorktree.mockResolvedValue(preview(null));
    const answer = vi.fn<AnswerPath>(async () => undefined);
    renderHook(() => useAutoAnswers([nextAgent()], answer, true));
    await pass();
    expect(answer).not.toHaveBeenCalled();
    await pass(AUTO_LOCAL_RETRY_MS[0]);
    expect(fetchProject).toHaveBeenCalledTimes(2);
    expect(answer).toHaveBeenCalledOnce();
  });

  it('sends one try at a time for an opening', async () => {
    let finish!: () => void;
    const answer = vi.fn<AnswerPath>(() => new Promise<void>(resolve => { finish = resolve; }));
    const view = renderHook(({ asks }) => useAutoAnswers(asks, answer, true), { initialProps: { asks: [signOff] } });
    await settle();
    view.rerender({ asks: [{ ...signOff }] });
    await settle();
    expect(answer).toHaveBeenCalledOnce();
    finish();
    await settle();
  });

  it("keeps a Start whose launch started no agent for the Inbox's list, until its Retry starts the agent or a newer opening arrives", async () => {
    previewWorktree.mockResolvedValue(preview(null));
    const refusal = { code: 'setup_failed', output: 'npm ci failed', timedOut: false } as const;
    const answer = vi.fn<AnswerPath>(async () => ({ ok: false, refusal }));
    const start = ask('next', { kind: 'next_agent', work_item_id: WORK_ITEM, opened_seq: 12, proposal, auto: { decision: 'start' },
      handoff: { kind: 'next', flow_agent: 'start_work', report_written: true } });
    const view = renderHook(({ asks }) => useAutoAnswers(asks, answer, true), { initialProps: { asks: [start] } });
    await vi.waitFor(() => expect([...view.result.current.kept.values()]).toEqual([{ ask: start, refusal }]));
    /* The ask closed: its kept Start stays. */
    view.rerender({ asks: [] });
    expect(view.result.current.kept.size).toBe(1);
    const busy = { code: 'worktree_busy' } as const;
    act(() => view.result.current.answered(start, { ok: false, refusal: busy }));
    expect([...view.result.current.kept.values()]).toEqual([{ ask: start, refusal: busy }]);
    /* The sidecar reopened the ask. */
    view.rerender({ asks: [{ ...start, opened_seq: 13, auto: undefined }] });
    expect(view.result.current.kept.size).toBe(0);
  });

  it("drops a kept Start once its go's agent started", async () => {
    previewWorktree.mockResolvedValue(preview(null));
    const answer = vi.fn<AnswerPath>(async () => ({ ok: false, refusal: { code: 'worktree_busy' } }));
    const start = ask('next', { kind: 'next_agent', work_item_id: WORK_ITEM, opened_seq: 12, proposal, auto: { decision: 'start' },
      handoff: { kind: 'next', flow_agent: 'start_work', report_written: true } });
    const view = renderHook(() => useAutoAnswers([start], answer, true));
    await vi.waitFor(() => expect(view.result.current.kept.size).toBe(1));
    act(() => view.result.current.started(start));
    expect(view.result.current.kept.size).toBe(0);
  });
});

/* A sign-off's button named for the next stage, such as "Start build",
   records the start it asks for (signOffStarts.ts) and sends Sign off, and
   the sidecar opens the next agent's ask for the same subject. The click is
   the person's go, so the sender starts that ask once, as a card's Start
   would, with no `by_auto` and no `by_send_back`. */
describe("a sign-off's click that starts the next agent, through the same sender", () => {
  const SUBJECT = 'sess-start-work';
  /* The pick the person chose in Build's picks pill. */
  const CHOSEN: FactoryStartPick = { model: 'claude-opus-5-5', effort: 'max', ultracode: false, launch_mode: 'mindshub' };
  const PROPOSED = { model: 'claude-sonnet-5-5', effort: 'high', ultracode: true, launch_mode: 'mindshub' };
  const request = (pick: FactoryStartPick | null = CHOSEN, shown: SignOffChecks = NO_SIGN_OFF_CHECKS) => requestSignOffStart({
    ask_id: 'sign-1', project_id: 'p1', work_item_id: WORK_ITEM, session_id: SUBJECT, next_agent: 'build', pick, shown,
  });
  /* The next-agent ask that Sign off opened: no Auto answer, on the
     signed-off agent's session (open_next_in_transaction's `_open`). */
  const opened = (fields: Partial<FactoryAsk> = {}) => nextAgent({ auto: undefined, session_id: SUBJECT, ...fields });
  const SIGN_OFF_START = { decision: 'sign_off_start', signOffAskId: 'sign-1', pick: CHOSEN, shown: NO_SIGN_OFF_CHECKS } as const;

  function sender(asks: FactoryAsk[], answer: AnswerPath = vi.fn<AnswerPath>(async () => undefined)) {
    const view = renderHook(({ rows }) => useAutoAnswers(rows, answer, true), { initialProps: { rows: asks } });
    return { view, answer: vi.mocked(answer) };
  }

  it("starts the opened ask once, on the pick the click chose, as the person's own go, with no ask_first", async () => {
    previewWorktree.mockResolvedValue(preview(null));
    request();
    const { view, answer } = sender([opened()]);
    await vi.waitFor(() => expect(answer).toHaveBeenCalledOnce());
    expect(answer.mock.calls[0][0]).toBe('next');
    expect(answer.mock.calls[0][1]).toStrictEqual({ decision: 'start', opened_seq: 12, memory_level: 'normal', pick: CHOSEN });
    /* Renders send nothing more, and the click's start is spent. */
    view.rerender({ rows: [opened()] });
    await settle();
    expect(answer).toHaveBeenCalledOnce();
    expect(signOffStartFor(opened())).toBeNull();
  });

  /* The work item's Mode sets the agent's permission at the go, so the pick
     never asks first, whatever an older pick held. */
  it('drops ask_first from the pick', async () => {
    previewWorktree.mockResolvedValue(preview(null));
    request({ ...CHOSEN, ask_first: true });
    const { answer } = sender([opened()]);
    await vi.waitFor(() => expect(answer).toHaveBeenCalledOnce());
    expect(answer.mock.calls[0][1]).toStrictEqual({ decision: 'start', opened_seq: 12, memory_level: 'normal', pick: CHOSEN });
  });

  it("starts on the opened ask's own pick when the click chose none", async () => {
    previewWorktree.mockResolvedValue(preview(null));
    request(null);
    const { answer } = sender([opened()]);
    await vi.waitFor(() => expect(answer).toHaveBeenCalledOnce());
    expect(answer.mock.calls[0][1]).toStrictEqual({ decision: 'start', opened_seq: 12, memory_level: 'normal', pick: PROPOSED });
  });

  it("reads the checks and holds of the pick the click chose, sends no ask_first, and takes the engine's mode from the ask, never from the pill", async () => {
    previewWorktree.mockResolvedValue(preview(null));
    request({ harness: 'codex_engine', model: 'gpt-6-astra', effort: 'medium', ultracode: false, ask_first: true, engine_permission_mode: 'full_access' });
    const { answer } = sender([opened({ permission: { engine_mode: 'workspace', skips_asks: false } })]);
    await vi.waitFor(() => expect(answer).toHaveBeenCalledOnce());
    expect(answer.mock.calls[0][1]).toStrictEqual({
      decision: 'start', opened_seq: 12, memory_level: 'normal',
      pick: { harness: 'codex_engine', model: 'gpt-6-astra', effort: 'medium', ultracode: false, engine_permission_mode: 'workspace' },
    });
    /* An engine Start reads no Claude Code checks or settings. */
    expect(host.preflight).not.toHaveBeenCalled();
    expect(host.readPermission).not.toHaveBeenCalled();
  });

  /* Auto would start the ask on the proposal's own pick, but the button the
     person clicked named the pill's. */
  it("sends the click's Start on the pill's pick before Auto's own, as the person's go, and spends the click's start", async () => {
    previewWorktree.mockResolvedValue(preview(null));
    request();
    expect(senderAnswer(opened({ auto: { decision: 'start' } }))).toEqual(SIGN_OFF_START);
    const { view, answer } = sender([opened({ auto: { decision: 'start' } })]);
    await vi.waitFor(() => expect(answer).toHaveBeenCalledOnce());
    expect(answer.mock.calls[0][1]).toStrictEqual({ decision: 'start', opened_seq: 12, memory_level: 'normal', pick: CHOSEN });
    view.rerender({ rows: [opened({ auto: { decision: 'start' } })] });
    await settle();
    expect(answer).toHaveBeenCalledOnce();
    expect(signOffStartFor(opened())).toBeNull();
  });

  it("names the click's start as the sender's answer only for the ask its Sign off opened", () => {
    expect(senderAnswer(opened())).toBeNull();
    request();
    expect(senderAnswer(opened({ work_item_id: HOLDER }))).toBeNull();
    expect(senderAnswer(opened())).toEqual(SIGN_OFF_START);
  });

  it("waits through other subjects' asks, and starts only its own once it arrives", async () => {
    previewWorktree.mockResolvedValue(preview(null));
    request();
    const others = [opened({ ask_id: 'other-item', work_item_id: HOLDER }), opened({ ask_id: 'other-session', session_id: 'sess-other' })];
    const { view, answer } = sender(others);
    await settle();
    expect(answer).not.toHaveBeenCalled();
    view.rerender({ rows: [...others, opened()] });
    await vi.waitFor(() => expect(answer).toHaveBeenCalledOnce());
    expect(answer.mock.calls.map(([askId]) => askId)).toEqual(['next']);
  });

  it.each([
    ['proposes another agent than the button named', () => opened({ proposal: { ...proposal, flow_agent: 'debug' } })],
    ["is a Send back's redo that waits on the person", () => opened({ handoff: { kind: 'next', flow_agent: 'start_work', report_written: true, redo_of: 'sign-1', sent_back: 'waits' } })],
  ])('starts nothing when its own hand-off opens an ask that %s, and no later reopen starts by the click', async (_case, row) => {
    previewWorktree.mockResolvedValue(preview(null));
    request();
    const { view, answer } = sender([row()]);
    await settle();
    view.rerender({ rows: [opened({ opened_seq: 13 })] });
    await settle();
    expect(answer).not.toHaveBeenCalled();
  });

  it('starts nothing for an ask that arrives after the bound, and forgets the click', async () => {
    vi.useFakeTimers();
    previewWorktree.mockResolvedValue(preview(null));
    request();
    await pass(SIGN_OFF_START_MAX_AGE_MS + 1);
    const { view, answer } = sender([opened()]);
    await pass();
    expect(answer).not.toHaveBeenCalled();
    view.rerender({ rows: [opened({ opened_seq: 13 })] });
    await pass();
    expect(answer).not.toHaveBeenCalled();
  });

  it('starts nothing once the button dropped the click, as after a Sign off that failed', async () => {
    request();
    dropSignOffStart('sign-1');
    const { answer } = sender([opened()]);
    await settle();
    expect(answer).not.toHaveBeenCalled();
  });

  it("starts nothing again for a reopened ask, once the click's start went", async () => {
    previewWorktree.mockResolvedValue(preview(null));
    request();
    const { view, answer } = sender([opened()]);
    await vi.waitFor(() => expect(answer).toHaveBeenCalledOnce());
    await settle();
    /* The sidecar reopened the ask after a launch that started no agent. */
    view.rerender({ rows: [opened({ opened_seq: 13 })] });
    await settle();
    expect(answer).toHaveBeenCalledOnce();
  });

  /* Auto's Start tries these again on its timer; the click's gets one try,
     and the card waits on the person's own Start. */
  it.each<[string, () => void]>([
    ['a warning the person starts past', () => { host.preflight.mockResolvedValue([WARNING]); }],
    ['a repository that needs a clone', () => { fetchProject.mockResolvedValue(NOT_CLONED); }],
    ["a busy agent that holds the writer's folder", () => { previewWorktree.mockResolvedValue(preview(HOLDER, true)); }],
    ['settings that read as unknown', () => { host.readPermission.mockResolvedValue(UNKNOWN_SETTINGS); }],
    ["a step declaration that can't be read", () => { skills.served.mockResolvedValue(true); skills.preview.mockResolvedValue(UNREADABLE_STEPS); }],
  ])("starts nothing while the card's Start holds on %s, and nothing once it clears", async (_case, hold) => {
    vi.useFakeTimers();
    previewWorktree.mockResolvedValue(preview(HOLDER));
    hold();
    request();
    const { view, answer } = sender([opened()]);
    await pass();
    expect(answer).not.toHaveBeenCalled();
    host.preflight.mockResolvedValue([]);
    fetchProject.mockResolvedValue(CLONED);
    previewWorktree.mockResolvedValue(preview(HOLDER));
    host.readPermission.mockResolvedValue(null);
    skills.preview.mockResolvedValue(CLEAR_SKILLS);
    for (const delay of AUTO_LOCAL_RETRY_MS) await pass(delay);
    view.rerender({ rows: [opened()] });
    await pass();
    expect(answer).not.toHaveBeenCalled();
    expect(signOffStartFor(opened())).toBeNull();
    /* The card's own Start opens on the pill's pick. */
    expect(keptStartPick(opened())).toEqual(CHOSEN);
  });

  /* Auto's Start would try again on its timer, on the proposal's own pick. */
  it("leaves an Auto ask whose click's Start a check held to the person, so Auto starts nothing on a pick they didn't choose", async () => {
    vi.useFakeTimers();
    previewWorktree.mockResolvedValue(preview(null));
    host.preflight.mockResolvedValue([WARNING]);
    request();
    const auto = () => opened({ auto: { decision: 'start' } });
    const { view, answer } = sender([auto()]);
    await pass();
    expect(answer).not.toHaveBeenCalled();
    expect(keptStartPick(auto())).toEqual(CHOSEN);
    expect(senderAnswer(auto())).toBeNull();
    host.preflight.mockResolvedValue([]);
    for (const delay of AUTO_LOCAL_RETRY_MS) await pass(delay);
    view.rerender({ rows: [auto()] });
    await pass();
    expect(answer).not.toHaveBeenCalled();
    /* A later opening is Auto's again. */
    expect(senderAnswer(auto())).toBeNull();
    expect(senderAnswer(opened({ auto: { decision: 'start' }, opened_seq: 13 }))).toEqual({ decision: 'start' });
  });

  it("keeps no pick for the ask's Start card once the click's Start went", async () => {
    previewWorktree.mockResolvedValue(preview(null));
    request();
    await expect(sendAutoAnswer(opened(), SIGN_OFF_START, deps())).resolves.toBe('sent');
    expect(startRecordOf(opened())).toBeNull();
    expect(keptStartPick(opened())).toBeNull();
  });

  it('sends again after a network failure, within its one try', async () => {
    previewWorktree.mockResolvedValue(preview(null));
    request();
    const recovers = vi.fn<AnswerPath>().mockRejectedValueOnce(new TypeError('Failed to fetch')).mockResolvedValueOnce(undefined);
    const send = deps(recovers);
    await expect(sendAutoAnswer(opened(), SIGN_OFF_START, send)).resolves.toBe('sent');
    expect(recovers).toHaveBeenCalledTimes(2);
    expect(send.wait.mock.calls).toEqual([[AUTO_RETRY_MS]]);
    expect(signOffStartFor(opened())).toBeNull();
  });

  it("keeps a Start whose launch started no agent for the Inbox's list, as a card's Start does", async () => {
    previewWorktree.mockResolvedValue(preview(null));
    request();
    const refusal = { code: 'setup_failed', output: 'npm ci failed', timedOut: false } as const;
    const starts = keeper();
    const row = opened();
    await expect(sendAutoAnswer(row, SIGN_OFF_START, deps(vi.fn<AnswerPath>(async () => ({ ok: false, refusal })), starts.keep))).resolves.toBe('launch_refused');
    expect(starts.kept().get(askProjectionKey(row))).toEqual({ ask: row, refusal });
  });

  it("leaves the ask to the person once the sidecar refuses the Start, as after their own Start answered first, and keeps nothing", async () => {
    previewWorktree.mockResolvedValue(preview(null));
    request();
    const starts = keeper();
    const answer = vi.fn<AnswerPath>(async () => { throw new StartAnswerRefused(409, 'ask_closed'); });
    await expect(sendAutoAnswer(opened(), SIGN_OFF_START, deps(answer, starts.keep))).resolves.toBe('refused');
    expect(answer).toHaveBeenCalledOnce();
    expect(starts.kept()).toBe(NO_KEPT_STARTS);
    expect(signOffStartFor(opened())).toBeNull();
  });
});

/* What every copy of a hand-off's card reads of the start this window's
   sender makes (startRecord.ts). */
describe("the start record, as the sender's Starts write it", () => {
  const SUBJECT = 'sess-start-work';
  const CHOSEN: FactoryStartPick = { model: 'claude-opus-5-5', effort: 'max', ultracode: false };
  const request = (shown: SignOffChecks = NO_SIGN_OFF_CHECKS, fields: Partial<SignOffStartRequest> = {}) => requestSignOffStart({
    ask_id: 'sign-1', project_id: 'p1', work_item_id: WORK_ITEM, session_id: SUBJECT, next_agent: 'build', pick: CHOSEN, shown, ...fields,
  });
  const opened = (fields: Partial<FactoryAsk> = {}) => nextAgent({ auto: undefined, session_id: SUBJECT, ...fields });
  const AUTO = { auto: { decision: 'start' } } as const;
  const REDO = { handoff: { kind: 'next', flow_agent: 'start_work', report_written: true, redo_of: 'sign-1', sent_back: 'starts' } } as const;
  const BRANCH_REFUSED: LaunchRefusal = { code: 'branch_refused', refusal: { error: 'git_failed',
    failures: [{ resource_id: 'r1', repo: 'app', git: 'fatal: unable to access the remote' }] } };
  const stateOf = (row: FactoryAsk) => startRecordOf(row)?.state;
  const window = (rows: FactoryAsk[], answer: AnswerPath = vi.fn<AnswerPath>(async () => undefined)) => ({
    view: renderHook(props => useAutoAnswers(props.rows, answer, true), { initialProps: { rows } }), answer: vi.mocked(answer),
  });

  beforeEach(() => { previewWorktree.mockResolvedValue(preview(null)); });

  it.each<[string, Partial<FactoryAsk>, boolean]>([
    ["a sign-off's click", {}, true], ["a Send back's redo", REDO, false],
  ])('begins %s before it reads anything, says when it asked the sidecar, and leaves once the agent started', async (_case, fields, clicked) => {
    let finishRead!: () => void;
    fetchProject.mockReturnValue(new Promise(resolve => { finishRead = () => resolve(CLONED); }));
    let finishLaunch!: () => void;
    const answer = vi.fn<AnswerPath>(() => new Promise<void>(resolve => { finishLaunch = resolve; }));
    if (clicked) request();
    const row = opened({ ...fields, storeEpoch: 4 });
    window([row], answer);
    expect(startRecordOf(row)).toEqual({ ask_id: 'next', opened_seq: 12, store_epoch: 4, work_item_id: WORK_ITEM, agent: 'build', own_pick: clicked,
      pick: clicked ? CHOSEN : { model: 'claude-sonnet-5-5', effort: 'high', ultracode: true, launch_mode: 'mindshub' },
      ...(clicked && { accepted: [] }), state: { kind: 'running', since: expect.any(Number), stage: 'checking' } });
    expect(answer).not.toHaveBeenCalled();
    finishRead();
    await vi.waitFor(() => expect(answer).toHaveBeenCalledOnce());
    expect(stateOf(row)).toMatchObject({ kind: 'running', stage: 'asked' });
    expect(startSends('next', answer.mock.calls[0][1])).toBe(true);
    finishLaunch();
    await vi.waitFor(() => expect(startRecordOf(row)).toBeNull());
  });

  it("begins Auto's Start only as it asks the sidecar, so the card stays the person's while it reads", async () => {
    let finishRead!: () => void;
    fetchProject.mockReturnValue(new Promise(resolve => { finishRead = () => resolve(CLONED); }));
    let finishLaunch!: () => void;
    const answer = vi.fn<AnswerPath>(() => new Promise<void>(resolve => { finishLaunch = resolve; }));
    const row = opened(AUTO);
    window([row], answer);
    await settle();
    expect(startRecordOf(row)).toBeNull();
    finishRead();
    await vi.waitFor(() => expect(answer).toHaveBeenCalledOnce());
    expect(startRecordOf(row)).toMatchObject({ own_pick: false, state: { kind: 'running', stage: 'asked' } });
    expect(startSends('next', answer.mock.calls[0][1])).toBe(true);
    finishLaunch();
    await vi.waitFor(() => expect(startRecordOf(row)).toBeNull());
  });

  it("begins a redo's later try only as it asks the sidecar, like Auto's", async () => {
    vi.useFakeTimers();
    host.preflight.mockResolvedValueOnce([WARNING]);
    const { answer } = window([opened(REDO)]);
    await pass();
    expect(stateOf(opened())).toEqual({ kind: 'held', held: { by: 'checks', checks: [WARNING] }, again: true });
    let finishRead!: () => void;
    host.preflight.mockReturnValueOnce(new Promise(resolve => { finishRead = () => resolve([]); }));
    await pass(AUTO_LOCAL_RETRY_MS[0]);
    expect(host.preflight).toHaveBeenCalledTimes(2);
    expect(stateOf(opened())?.kind).toBe('held');
    await act(async () => { finishRead(); });
    await pass();
    expect(answer).toHaveBeenCalledOnce();
    expect(startRecordOf(opened())).toBeNull();
  });

  /* The card's Start is on while Auto reads, so a click can come first. */
  it.each<[string, FactoryStartPick, boolean, (run: StartRun) => void, string]>([
    ['runs', CHOSEN, true, () => {}, 'running'],
    ['ended on a pick of their own', CHOSEN, true, run => run.ended({ ok: false, refusal: BRANCH_REFUSED }), 'refused'],
  ])("sends nothing of Auto's once the person's own Start %s", async (_case, pick, own_pick, end, kind) => {
    let finishRead!: () => void;
    host.readMemory.mockReturnValue(new Promise(resolve => { finishRead = () => resolve(null); }));
    const answer = vi.fn<AnswerPath>(async () => undefined);
    const sending = sendAutoAnswer(opened(AUTO), { decision: 'start' }, deps(answer));
    await vi.waitFor(() => expect(host.readMemory).toHaveBeenCalledOnce());
    end(beginStart({ ask_id: 'next', opened_seq: 12, store_epoch: undefined, work_item_id: WORK_ITEM, agent: 'build', pick, own_pick })!);
    finishRead();
    await expect(sending).resolves.toBe('not_sent');
    expect(answer).not.toHaveBeenCalled();
    expect(startRecordOf(opened())).toMatchObject({ pick, state: { kind } });
  });

  /* A sidecar that holds the socket open answers no read and fails none. */
  it("holds a start one of whose reads never answers, so the person's Start comes back, and sends nothing if it answers late", async () => {
    vi.useFakeTimers();
    let answerLate!: () => void;
    fetchProject.mockReturnValueOnce(new Promise(resolve => { answerLate = () => resolve(CLONED); }));
    request();
    const { answer } = window([opened()]);
    await pass(START_READS_DEADLINE_MS - 1);
    expect(stateOf(opened())?.kind).toBe('running');
    await pass(1);
    expect(stateOf(opened())).toEqual({ kind: 'held', held: { by: 'read_failed' } });
    await act(async () => { answerLate(); });
    await pass();
    expect(answer).not.toHaveBeenCalled();
    expect(keptStartPick(opened())).toEqual(CHOSEN);
  });

  it("tries Auto's Start again after a read that never answered", async () => {
    vi.useFakeTimers();
    fetchProject.mockReturnValueOnce(new Promise(() => {}));
    const { answer } = window([opened(AUTO)]);
    await pass(START_READS_DEADLINE_MS);
    expect(answer).not.toHaveBeenCalled();
    await pass(AUTO_LOCAL_RETRY_MS[0]);
    expect(answer).toHaveBeenCalledOnce();
  });

  it('keeps no record of an answer that starts no agent, nor of an ask that is no hand-off', async () => {
    const seen: unknown[] = [];
    const answer = vi.fn<AnswerPath>(async () => { seen.push(startRecordOf({ ask_id: 'a', opened_seq: 12 })); });
    await sendAutoAnswer(ask('a', { kind: 'sign_off', opened_seq: 12, handoff: { kind: 'sign_off', flow_agent: 'build', report_written: true } }),
      { decision: 'sign_off' }, deps(answer));
    await sendAutoAnswer(nextAgent({ ask_id: 'a', handoff: undefined }), { decision: 'start' }, deps(answer));
    expect(seen).toEqual([null, null]);
  });

  /* Each reason startCall tells apart, as the record names it. */
  it.each<[string, () => void, HeldBy]>([
    ['a repository that needs a clone', () => { fetchProject.mockResolvedValue(NOT_CLONED); }, { by: 'repositories', status: 'remote' }],
    ["a Project that didn't read", () => { fetchProject.mockRejectedValue(new Error('no answer')); }, { by: 'repositories', status: 'failed' }],
    ['a check that warns', () => { host.preflight.mockResolvedValue([WARNING]); }, { by: 'checks', checks: [WARNING] }],
    ['a check that refuses', () => { host.preflight.mockResolvedValue([REFUSAL]); }, { by: 'checks', checks: [REFUSAL] }],
    ['a check that waits', () => { host.preflight.mockResolvedValue([WAIT]); }, { by: 'checks', checks: [WAIT] }],
    ['a skill that warns', () => { skills.served.mockResolvedValue(true); skills.preview.mockResolvedValue(UNREADABLE_STEPS); }, { by: 'skills', gate: 'warned' }],
    ['a skill the sidecar refuses', () => {
      skills.served.mockResolvedValue(true);
      skills.preview.mockResolvedValue({ ...CLEAR_SKILLS, refusal: { code: 'skill_missing', name: 'feature', chain: [] } });
    }, { by: 'skills', gate: 'refused' }],
    ['a check and a skill', () => {
      host.preflight.mockResolvedValue([WARNING]);
      skills.served.mockResolvedValue(true);
      skills.preview.mockResolvedValue(UNREADABLE_STEPS);
    }, { by: 'checks', checks: [WARNING] }],
    ["a harness this desktop can't launch", () => { host.supportsHostedClaude.mockReturnValue(false); }, { by: 'gate', hold: 'shell' }],
    ["a folder that didn't read", () => { previewWorktree.mockResolvedValue({ kind: 'unreachable' }); }, { by: 'gate', hold: 'folder_unread' }],
    ['a busy holder, where no Start queues', () => { previewWorktree.mockResolvedValue(preview(HOLDER, true)); }, { by: 'gate', hold: 'holder_busy' }],
    ['settings that read as unknown', () => { host.readPermission.mockResolvedValue(UNKNOWN_SETTINGS); }, { by: 'gate', hold: 'settings_unknown' }],
    ['a read that failed', () => { host.preflight.mockRejectedValue(new Error('no answer')); }, { by: 'read_failed' }],
  ])("names what held a sign-off's start: %s", async (_case, hold, held) => {
    hold();
    request();
    const { view, answer } = window([opened()]);
    await vi.waitFor(() => expect(stateOf(opened())).toEqual({ kind: 'held', held }));
    expect(answer).not.toHaveBeenCalled();
    expect(keptStartPick(opened())).toEqual(CHOSEN);
    view.unmount();
  });

  it.each<[string, Error, HeldBy]>([
    ['this window sent nothing', new AnswerNotSent('Factory is reconnecting'), { by: 'not_sent' }],
    ['the request ended with the store', new DOMException('gone', 'AbortError'), { by: 'not_sent' }],
    ['no request reached the sidecar', new TypeError('Failed to fetch'), { by: 'not_sent' }],
    ['the sidecar refused the answer', new StartAnswerRefused(409, 'ask_closed'), { by: 'answer_refused' }],
    ['a repository has no checkout here', new RepositoryNotCloned(['app']), { by: 'repositories', status: 'remote' }],
  ])('names why a start it sent got no launch: %s', async (_case, cause, held) => {
    request();
    await sendAutoAnswer(opened(), senderAnswer(opened())!, deps(vi.fn<AnswerPath>(async () => { throw cause; })));
    expect(stateOf(opened())).toEqual({ kind: 'held', held });
    expect(keptStartPick(opened())).toEqual(CHOSEN);
  });

  /* A click gets one try, and only Auto's own Start and a redo's follow it.
     No Start queues here, so each one holds on the busy folder. */
  it.each<[string, Partial<FactoryAsk>, boolean, boolean]>([
    ["Auto's Start", AUTO, false, true], ["a Send back's redo", REDO, false, true],
    ["a sign-off's click in Manual", {}, true, false], ["a sign-off's click on a pick of the person's, in Auto", AUTO, true, false],
  ])('says that the sender tries again, where it does: %s', async (_case, fields, clicked, again) => {
    vi.useFakeTimers();
    previewWorktree.mockResolvedValue(preview(HOLDER, true));
    if (clicked) request();
    const { answer } = window([opened(fields)]);
    await pass();
    expect(stateOf(opened())).toEqual({ kind: 'held', held: { by: 'gate', hold: 'holder_busy' }, ...(again && { again }) });
    previewWorktree.mockResolvedValue(preview(null));
    for (const delay of AUTO_LOCAL_RETRY_MS) await pass(delay);
    expect(answer).toHaveBeenCalledTimes(again ? 1 : 0);
  });

  describe('behind a busy folder, where the sidecar keeps a queued Start', () => {
    beforeEach(() => {
      host.cancelQueuedStart = async () => ({ ok: true });
      queue.version.mockResolvedValue({ kind: 'version', version: 'a', markers: [QUEUED_START_MARKER], branch: null, commit: null });
      queue.put.mockResolvedValue(undefined);
      previewWorktree.mockResolvedValue(preview(HOLDER, true));
    });

    it("queues a sign-off's Start once, with its pick and the checks it read, and launches nothing", async () => {
      request();
      const { answer } = window([opened()]);
      await vi.waitFor(() => expect(queue.put).toHaveBeenCalledOnce());
      expect(queue.put).toHaveBeenCalledWith('next', expect.objectContaining({
        answer: expect.objectContaining({ decision: 'start', opened_seq: 12, pick: expect.objectContaining(CHOSEN) }),
        holder_session_id: HOLDER,
        accepted: { acknowledged_warnings: [], skill_warning_revision: null, codex_checkouts: [], check_context: { projectId: 'p1', flowAgent: 'build' } },
        branch_name: null,
      }));
      expect(queue.put.mock.calls[0][1].answer).not.toHaveProperty('by_auto');
      await vi.waitFor(() => expect(startRecordOf(opened())).toBeNull());
      expect(signOffStartFor(opened())).toBeNull();
      expect(answer).not.toHaveBeenCalled();
    });

    it("says why on the card when the sidecar refuses the queue", async () => {
      queue.put.mockRejectedValue(new StartAnswerRefused(409, 'ask_closed'));
      request();
      window([opened()]);
      await vi.waitFor(() => expect(stateOf(opened())).toEqual({ kind: 'held', held: { by: 'answer_refused' } }));
    });

    it.each<[string, Partial<FactoryAsk>]>([["Auto's Start", AUTO], ["a Send back's redo", REDO]])('queues no start of its own: %s tries again', async (_case, fields) => {
      vi.useFakeTimers();
      const { answer } = window([opened(fields)]);
      await pass();
      expect(stateOf(opened())).toEqual({ kind: 'held', held: { by: 'gate', hold: 'holder_busy' }, again: true });
      previewWorktree.mockResolvedValue(preview(null));
      await pass(AUTO_LOCAL_RETRY_MS[0]);
      expect(answer).toHaveBeenCalledOnce();
      expect(queue.put).not.toHaveBeenCalled();
    });

    it('queues behind no Codex tab, which only End agent frees', async () => {
      const held = preview(HOLDER, true);
      previewWorktree.mockResolvedValue(held.kind === 'ok' ? { ...held, value: { ...held.value, holder_reason: 'holder_codex_terminal' } } : held);
      request();
      window([opened()]);
      await vi.waitFor(() => expect(stateOf(opened())).toEqual({ kind: 'held', held: { by: 'gate', hold: 'holder_busy' } }));
      expect(queue.put).not.toHaveBeenCalled();
    });
  });

  it('sends nothing for an ask that holds a queued Start, whether it waits by itself or needs the person', async () => {
    request();
    for (const fields of [{}, { waits_on: 'cut', needs_you: true }] as const) {
      const row = opened({ ...AUTO, queued_start: queuedStart(fields) });
      expect(senderAnswer(row)).toBeNull();
      const { answer, view } = window([row]);
      await settle();
      expect(answer).not.toHaveBeenCalled();
      view.unmount();
    }
    expect(senderAnswer(opened(AUTO))).not.toBeNull();
  });

  it("waits on the person once the last of Auto's tries held", async () => {
    vi.useFakeTimers();
    host.preflight.mockRejectedValue(new Error('no answer'));
    window([opened(AUTO)]);
    await pass();
    expect(stateOf(opened())).toMatchObject({ again: true });
    for (const delay of AUTO_LOCAL_RETRY_MS) await pass(delay);
    expect(stateOf(opened())).toEqual({ kind: 'held', held: { by: 'read_failed' } });
  });

  it("leaves nothing on the card once the sidecar declines Auto's own Start", async () => {
    const declined: AnswerPath = async () => ({ ok: false, refusal: { code: 'start_answer_refused', reason: 'auto_declined' } } as LaunchResult);
    await sendAutoAnswer(opened(AUTO), { decision: 'start' }, deps(vi.fn(declined)));
    expect(startRecordOf(opened())).toBeNull();
    await sendAutoAnswer(opened(AUTO), { decision: 'start' }, deps(vi.fn<AnswerPath>(async () => { throw new StartAnswerRefused(409, 'auto_declined'); })));
    expect(startRecordOf(opened())).toBeNull();
  });

  it('stays running between the sends of one try', async () => {
    request();
    const states: unknown[] = [];
    const answer = vi.fn<AnswerPath>().mockRejectedValueOnce(new TypeError('Failed to fetch')).mockResolvedValueOnce(undefined);
    await sendAutoAnswer(opened(), senderAnswer(opened())!, { answer, wait: async () => { states.push(stateOf(opened())?.kind); } });
    expect(states).toEqual(['running']);
    expect(startRecordOf(opened())).toBeNull();
  });

  /* The branch route's refusal leaves the ask open, so the ask isn't sent:
     the record holds the refusal and the person's pick. */
  const HARNESSES: [string, Pick<FactoryStartPick, 'harness'>][] = [
    ['Claude Code', {}], ['a Codex tab', { harness: 'codex_tab' }], ['the Codex engine', { harness: 'codex_engine' }], ['Anton', { harness: 'anton' }],
  ];
  const AGENTS = [['build', 'feature'], ['debug', 'debug'], ['review', 'pr_fix']] as const;
  it.each(HARNESSES.flatMap(([name, harness]) => AGENTS.map(([agent, kind]) => [agent, name, harness, kind] as const)))(
    "keeps %s's branch refusal on %s, with the pick, and tries no more", async (agent, _name, harness, kind) => {
      vi.useFakeTimers();
      const row = opened({ ...AUTO, proposal: { ...proposal, flow_agent: agent, work_kind: kind }, permission: { engine_mode: 'workspace', skips_asks: false } });
      const pick = { model: null, effort: null, ultracode: false, ...harness };
      request(NO_SIGN_OFF_CHECKS, { next_agent: agent, pick });
      const { view, answer } = window([row], vi.fn<AnswerPath>(async () => ({ ok: false, refusal: BRANCH_REFUSED })));
      await pass();
      expect(answer).toHaveBeenCalledOnce();
      expect(answer.mock.calls[0][3]).toEqual({ workItemId: WORK_ITEM, flowAgent: agent, workKind: kind, name: null });
      expect(startRecordOf(row)).toMatchObject({ agent, pick, state: { kind: 'refused', refusal: BRANCH_REFUSED } });
      for (const delay of AUTO_LOCAL_RETRY_MS) await pass(delay);
      view.rerender({ rows: [{ ...row }] });
      await pass();
      expect(answer).toHaveBeenCalledOnce();
      expect(vi.mocked(diagnostic).mock.calls.filter(([, , event]) => event === 'factory_auto_start_refused'))
        .toEqual([[expect.any(String), 'INFO', 'factory_auto_start_refused', { refusal_code: 'branch_refused' }]]);
    });

  it("tries Auto's own Start once after a branch refusal, and again for a newer opening", async () => {
    vi.useFakeTimers();
    const { view, answer } = window([opened(AUTO)], vi.fn<AnswerPath>(async () => ({ ok: false, refusal: BRANCH_REFUSED })));
    await pass();
    for (const delay of [...AUTO_LOCAL_RETRY_MS, 10 * 60_000]) await pass(delay);
    expect(answer).toHaveBeenCalledOnce();
    expect(stateOf(opened())).toEqual({ kind: 'refused', refusal: BRANCH_REFUSED });
    const again = opened({ ...AUTO, opened_seq: 13, launch_failure_reason: 'repositories_changed' });
    view.rerender({ rows: [again] });
    await pass();
    expect(answer).toHaveBeenCalledTimes(2);
    expect(answer.mock.calls[1][1]).toMatchObject({ opened_seq: 13, by_auto: true });
  });

  it("clears a refused start once the ask is answered, as when the sidecar finished a start desktop main gave up on", async () => {
    request();
    const { view } = window([opened()], vi.fn<AnswerPath>(async () => ({ ok: false, refusal: BRANCH_REFUSED })));
    await vi.waitFor(() => expect(stateOf(opened())?.kind).toBe('refused'));
    view.rerender({ rows: [opened({ state: 'answered' })] });
    expect(startRecordOf(opened())).toBeNull();
  });

  it('follows no asks while the window reads them again', async () => {
    request();
    const answer = vi.fn<AnswerPath>(async () => ({ ok: false, refusal: BRANCH_REFUSED }));
    const view = renderHook(({ rows, live }) => useAutoAnswers(rows, answer, live), { initialProps: { rows: [opened()], live: true } });
    await vi.waitFor(() => expect(stateOf(opened())?.kind).toBe('refused'));
    view.rerender({ rows: [opened()], live: true });
    view.rerender({ rows: [], live: false });
    expect(stateOf(opened())?.kind).toBe('refused');
    view.rerender({ rows: [], live: true });
    expect(startRecordOf(opened())).toBeNull();
  });

  it.each<[string, Partial<FactoryAsk>]>([
    ["Auto's Start", AUTO], ["a Send back's redo", REDO],
  ])("leaves %s to the person where desktop main still holds why the last one made no branch, on that start's pick", async (_case, fields) => {
    vi.useFakeTimers();
    const row = opened({ ...fields, storeEpoch: 4 });
    heldSetup.mockResolvedValueOnce({ code: 'branch_refused', refusal: BRANCH_REFUSED.refusal, openedSeq: 12, pick: CHOSEN });
    const { answer } = window([row]);
    for (const delay of [0, ...AUTO_LOCAL_RETRY_MS]) await pass(delay);
    expect(answer).not.toHaveBeenCalled();
    expect(startRecordOf(row)).toMatchObject({ pick: CHOSEN, own_pick: true, state: { kind: 'refused', refusal: BRANCH_REFUSED } });
  });

  it("waits for a start that desktop main runs on after a reload, and leaves its refusal to the person", async () => {
    vi.useFakeTimers();
    const row = opened(AUTO);
    keepStartElsewhere(row);
    let end!: (held: unknown) => void;
    heldSetup.mockReturnValueOnce(new Promise(resolve => { end = resolve; }));
    const { answer } = window([row]);
    await pass();
    expect(answer).not.toHaveBeenCalled();
    end({ code: 'branch_refused', refusal: BRANCH_REFUSED.refusal, openedSeq: 12, pick: CHOSEN });
    for (const delay of [0, ...AUTO_LOCAL_RETRY_MS]) await pass(delay);
    expect(answer).not.toHaveBeenCalled();
    expect(stateOf(row)).toEqual({ kind: 'refused', refusal: BRANCH_REFUSED });
  });

  it("goes on with Auto's Start where desktop main holds a refusal of an older opening alone", async () => {
    vi.useFakeTimers();
    heldSetup.mockResolvedValueOnce({ code: 'branch_refused', refusal: BRANCH_REFUSED.refusal, openedSeq: 11, pick: CHOSEN });
    const { answer } = window([opened(AUTO)]);
    await pass();
    expect(answer).toHaveBeenCalledOnce();
  });

  /* Remove saves the list without the repository and starts nothing. */
  it('starts nothing on the opening after a repository that Git failed in left the work item', async () => {
    vi.useFakeTimers();
    const { view, answer } = window([opened(AUTO)], vi.fn<AnswerPath>(async () => ({ ok: false, refusal: BRANCH_REFUSED })));
    await pass();
    const again = opened({ ...AUTO, opened_seq: 13, launch_failure_reason: 'repositories_changed',
      proposal: { ...opened().proposal!, repositories: [{ resource_id: 'r2', base_branch: 'main' }] } as FactoryAsk['proposal'] });
    view.rerender({ rows: [again] });
    for (const delay of [0, ...AUTO_LOCAL_RETRY_MS]) await pass(delay);
    expect(stateOf(again)).toEqual({ kind: 'held', held: { by: 'removed' } });
    expect(answer).toHaveBeenCalledOnce();
  });

  /* The person took out the repository that refused the branch, so the sidecar
     closed the ask and opened it again on the proposal's own pick. */
  it.each([
    ['a personal pin', CHOSEN, CHOSEN],
    ['a MindsHub family', { ...CHOSEN, launch_mode: 'mindshub', model_alias: 'opus' }, { ...CHOSEN, launch_mode: 'mindshub' }],
  ] as const)('keeps %s across a repositories reopen, and Auto starts nothing on the proposal’s pick', async (_kind, pick, sent) => {
    vi.useFakeTimers();
    request(NO_SIGN_OFF_CHECKS, { pick });
    const { view, answer } = window([opened(AUTO)], vi.fn<AnswerPath>(async () => ({ ok: false, refusal: BRANCH_REFUSED })));
    await pass();
    expect(answer.mock.calls[0][1]).toStrictEqual({ decision: 'start', opened_seq: 12, memory_level: 'normal', pick: sent });
    expect(stateOf(opened())).toEqual({ kind: 'refused', refusal: BRANCH_REFUSED });
    const closed = opened({ ...AUTO, state: 'withdrawn', withdrawal_reason: 'repositories_changed' });
    view.rerender({ rows: [closed] });
    await pass();
    const again = opened({ ...AUTO, opened_seq: 13, launch_failure_reason: 'repositories_changed' });
    expect(senderAnswer(again)).toBeNull();
    view.rerender({ rows: [closed, again] });
    for (const delay of [0, ...AUTO_LOCAL_RETRY_MS]) await pass(delay);
    expect(startRecordOf(again)).toMatchObject({ opened_seq: 13, pick, state: { kind: 'held', held: { by: 'reopened' } } });
    expect(answer).toHaveBeenCalledOnce();
  });

  /* The pill names the ask's own pick until the person changes it. */
  it("lets Auto start the ask it opens again as, when the person left the pill on the ask's own pick", async () => {
    vi.useFakeTimers();
    request(NO_SIGN_OFF_CHECKS, { pick: { model: 'claude-sonnet-5-5', effort: 'high', ultracode: true, launch_mode: 'mindshub' } });
    const { view, answer } = window([opened(AUTO)], vi.fn<AnswerPath>(async () => ({ ok: false, refusal: BRANCH_REFUSED })));
    await pass();
    expect(answer).toHaveBeenCalledOnce();
    expect(startRecordOf(opened())).toMatchObject({ own_pick: false, state: { kind: 'refused', refusal: BRANCH_REFUSED } });
    const again = opened({ ...AUTO, opened_seq: 13, launch_failure_reason: 'repositories_changed' });
    view.rerender({ rows: [again] });
    await pass();
    expect(answer).toHaveBeenCalledTimes(2);
    expect(answer.mock.calls[1][1]).toMatchObject({ opened_seq: 13, by_auto: true });
  });

  it("starts no second try, and keeps the pick, when the ask opens again during a sign-off's one try", async () => {
    vi.useFakeTimers();
    let finish!: (result: LaunchResult) => void;
    request();
    const { view, answer } = window([opened(AUTO)], vi.fn<AnswerPath>(() => new Promise(resolve => { finish = resolve; })));
    await pass();
    expect(answer).toHaveBeenCalledOnce();
    const again = opened({ ...AUTO, opened_seq: 13, launch_failure_reason: 'repositories_changed' });
    view.rerender({ rows: [again] });
    for (const delay of [0, ...AUTO_LOCAL_RETRY_MS]) await pass(delay);
    expect(signOffStartFor(again)).toBeNull();
    expect(stateOf(again)?.kind).toBe('running');
    await act(async () => { finish({ ok: false, refusal: { code: 'start_answer_refused', reason: 'ask_changed' } }); });
    for (const delay of [0, ...AUTO_LOCAL_RETRY_MS]) await pass(delay);
    expect(answer).toHaveBeenCalledOnce();
    expect(keptStartPick(again)).toEqual(CHOSEN);
  });

  it("sends nothing, and spends the click, while another start of the ask runs", async () => {
    const card = beginStart({ ask_id: 'next', opened_seq: 12, store_epoch: undefined, work_item_id: WORK_ITEM, agent: 'build', pick: CHOSEN, own_pick: true })!;
    request();
    const answer = vi.fn<AnswerPath>(async () => undefined);
    await expect(sendAutoAnswer(opened(), senderAnswer(opened())!, deps(answer))).resolves.toBe('not_sent');
    await expect(sendAutoAnswer(opened(AUTO), { decision: 'start' }, deps(answer))).resolves.toBe('not_sent');
    expect(answer).not.toHaveBeenCalled();
    expect(fetchProject).not.toHaveBeenCalled();
    expect(signOffStartFor(opened())).toBeNull();
    expect(stateOf(opened())?.kind).toBe('running');
    card.held({ by: 'not_sent' });
  });

  /* The warnings the sign-off's card showed are the person's to start past. */
  describe('past the checks the sign-off showed', () => {
    const OTHER: LaunchCheck = { code: 'claude_version_unread', level: 'warning', detail: { reason: 'failed' } } as LaunchCheck;

    it('acknowledges a warning it showed, as Start anyway does', async () => {
      host.preflight.mockResolvedValue([WARNING]);
      host.projectChecks.mockResolvedValue([OWN_WARNING]);
      request({ checks: [OWN_WARNING, WARNING], skills: null });
      const { answer } = window([opened()]);
      await vi.waitFor(() => expect(answer).toHaveBeenCalledOnce());
      expect(answer.mock.calls[0][2]).toEqual({ checkContext: CONTEXT, acknowledgedWarnings: [WARNING, OWN_WARNING] });
    });

    it.each<[string, LaunchCheck[], LaunchCheck[]]>([
      ['a warning it did not show', [WARNING, OWN_WARNING], [OWN_WARNING]],
      ['a warning whose detail changed', [OTHER], [OTHER]],
      ['a refusal, also one it showed', [WARNING, REFUSAL], [REFUSAL]],
      ['a wait', [WARNING, WAIT], [WAIT]],
    ])('holds on %s', async (_case, checks, waiting) => {
      host.preflight.mockResolvedValue(checks);
      request({ checks: [WARNING, REFUSAL], skills: null });
      const { view, answer } = window([opened()]);
      await vi.waitFor(() => expect(stateOf(opened())).toEqual({ kind: 'held', held: { by: 'checks', checks: waiting } }));
      expect(answer).not.toHaveBeenCalled();
      view.unmount();
    });

    it("shows the check it held on at once on a card that read its checks before", async () => {
      const card = renderHook(() => useHostedPreflight(true, 'claude_code', [], CONTEXT));
      await vi.waitFor(() => expect(card.result.current).toEqual([]));
      host.preflight.mockResolvedValue([WARNING]);
      host.projectChecks.mockResolvedValue([OWN_WARNING]);
      request({ checks: [], skills: null });
      await act(() => sendAutoAnswer(opened(), senderAnswer(opened())!, deps()));
      expect(card.result.current).toEqual([WARNING, OWN_WARNING]);
    });

    it('acknowledges the skill warnings it showed, and holds on any other', async () => {
      skills.served.mockResolvedValue(true);
      skills.preview.mockResolvedValue(UNREADABLE_STEPS);
      request({ checks: [], skills: UNREADABLE_STEPS });
      const { answer } = window([opened()]);
      await vi.waitFor(() => expect(answer).toHaveBeenCalledOnce());
      expect(answer.mock.calls[0][2]).toMatchObject({ skillWarningRevision: UNREADABLE_STEPS.warning_revision });
      const other = opened({ ask_id: 'other' });
      request({ checks: [], skills: CLEAR_SKILLS });
      await sendAutoAnswer(other, senderAnswer(other)!, deps());
      expect(stateOf(other)).toEqual({ kind: 'held', held: { by: 'skills', gate: 'warned' } });
      const changed = opened({ ask_id: 'changed' });
      skills.preview.mockResolvedValue({ ...UNREADABLE_STEPS, warnings: UNREADABLE_STEPS.warnings.map(warning => ({ ...warning, name: 'other' })) });
      request({ checks: [], skills: UNREADABLE_STEPS });
      await sendAutoAnswer(changed, senderAnswer(changed)!, deps());
      expect(stateOf(changed)).toEqual({ kind: 'held', held: { by: 'skills', gate: 'changed' } });
    });

    it('holds on a skill the sidecar refuses, whatever it showed', async () => {
      const refused: FactorySkillPreview = { ...UNREADABLE_STEPS, refusal: { code: 'skill_missing', name: 'feature', chain: [] } };
      skills.served.mockResolvedValue(true);
      skills.preview.mockResolvedValue(refused);
      request({ checks: [], skills: refused });
      await sendAutoAnswer(opened(), senderAnswer(opened())!, deps());
      expect(stateOf(opened())).toEqual({ kind: 'held', held: { by: 'skills', gate: 'refused' } });
    });

    it("holds Auto's Start and a Send back's redo on every warning, as before", async () => {
      host.preflight.mockResolvedValue([WARNING]);
      const answer = vi.fn<AnswerPath>(async () => undefined);
      await expect(sendAutoAnswer(opened(AUTO), { decision: 'start' }, deps(answer))).resolves.toBe('unsendable');
      await expect(sendAutoAnswer(opened(REDO), { decision: 'send_back_start' }, deps(answer))).resolves.toBe('unsendable');
      expect(answer).not.toHaveBeenCalled();
    });
  });
});

/* The Done-when items of the one-click hand-off, from the person's click on
   Plan's or Build's sign-off through the window's sender, as one window runs
   them: the sign-off's card, the asks the sidecar opens after each answer,
   and the sender beside them. */
describe('the hand-off from the click through the sender', () => {
  const SUBJECT = 'sess-start-work';
  /* The pick Build's picks pill shows, which differs from the proposal's. */
  const PILL: NextStagePick = { harness: 'claude_code', launch_mode: 'mindshub', model: 'claude-opus-5-5', effort: 'max', ultracode: false };
  const planSignOff = ask('sign-1', {
    kind: 'sign_off', session_id: SUBJECT, work_item_id: WORK_ITEM, opened_seq: 11, agent_name: 'Start work', summary: 'Draft for the export.',
    handoff: { kind: 'sign_off', flow_agent: 'start_work', report_written: true,
      then: { next_agent: 'build', goes_on: null, send_back_to: 'start_work', next_pick: PILL } },
  });
  const buildSignOff = ask('sign-2', {
    kind: 'sign_off', session_id: 'sess-build', work_item_id: WORK_ITEM, opened_seq: 21, agent_name: 'Build', summary: 'Built the export.',
    handoff: { kind: 'sign_off', flow_agent: 'build', report_written: true,
      then: { next_agent: 'review', goes_on: null, send_back_to: 'build', next_pick: { ...PILL, model: 'claude-sonnet-5-5' } } },
  });
  /* Build's ask that Plan's Sign off opens, in Manual or Auto. */
  const opened = (auto?: AutoAnswer) => nextAgent({ auto, session_id: SUBJECT });
  /* Review's ask on Build's subject, as if one opened after Build's answer. */
  const review = nextAgent({ ask_id: 'review-next', auto: undefined, session_id: 'sess-build', opened_seq: 22,
    proposal: { ...proposal, flow_agent: 'review' }, handoff: { kind: 'next', flow_agent: 'build', report_written: true } });

  /* One window: the cards of `first`, then of what each answer opens
     (`after`), and the sender. Answers to the asks `after` opened, the
     sender's Starts and the cards', go through `start`. */
  function Window({ first, after, start, models }: {
    first: FactoryAsk; after: (body: unknown) => FactoryAsk[]; start: AnswerPath; models?: FactoryAskCardsProps['models'];
  }) {
    const [asks, setAsks] = useState<FactoryAsk[]>([first]);
    useAutoAnswers(asks, start, true);
    const onAnswer: FactoryAskCardsProps['onAnswer'] = async (askId, body, checks, branch, worktree, checkouts) => {
      if (askId !== first.ask_id) return 'more_time' in body ? undefined : start(askId, body, checks, branch, worktree, checkouts);
      setAsks(after(body));
    };
    return <FactoryAskCards asks={asks} onAnswer={onAnswer} onOpenTerminal={vi.fn()} models={models} />;
  }

  beforeEach(() => {
    previewWorktree.mockResolvedValue(preview(null));
  });

  /* Done-when 1: one click on Start build signs Plan off, and Build starts
     on the pill's picks, in Manual and in Auto. */
  it.each([['Manual', undefined], ['Auto', { decision: 'start' } as const]])(
    "signs Plan off and starts Build on the pill's picks from one click on Start build, in %s", async (_mode, auto) => {
      const start = vi.fn<AnswerPath>(async () => undefined);
      const after = vi.fn((body: unknown) => (body && typeof body === 'object' && 'decision' in body && body.decision === 'sign_off' ? [opened(auto)] : []));
      render(<Window first={planSignOff} after={after} start={start} />);
      await userEvent.click(screen.getByRole('button', { name: 'Start build' }));
      expect(after).toHaveBeenCalledExactlyOnceWith({ decision: 'sign_off', opened_seq: 11 });
      await vi.waitFor(() => expect(start).toHaveBeenCalledOnce());
      expect(start.mock.calls[0][0]).toBe('next');
      expect(start.mock.calls[0][1]).toStrictEqual({ decision: 'start', opened_seq: 12, memory_level: 'normal',
        pick: { harness: 'claude_code', launch_mode: 'mindshub', model: 'claude-opus-5-5', effort: 'max', ultracode: false } });
      await settle();
      expect(start).toHaveBeenCalledOnce();
    });

  const opus = { id: 'claude-opus-5-7', name: 'Claude Opus 5.7' };
  const sonnet = { id: 'claude-sonnet-5-5', name: 'Claude Sonnet 5.5' };
  const suggested: FactoryAsk = {
    ...planSignOff, handoff: {
      ...planSignOff.handoff!,
      suggested: { harness: null, model: sonnet.id, effort: 'max', ultracode: null },
      then: { ...planSignOff.handoff!.then!, next_pick: { ...PILL, model: sonnet.id, model_alias: 'sonnet' } },
    },
  };
  const refreshed = (unavailable: boolean, auto?: AutoAnswer) => nextAgent({
    auto, session_id: SUBJECT, proposal: { ...proposal, model: opus.id, ultracode: false, unavailable_suggested_model: unavailable },
  });

  it.each([
    ['family', 'sonnet', 'Sonnet 5.6', 'sonnet'],
    ['pin', null, 'Sonnet 5.5', sonnet.id],
  ] as const)('keeps a MindsHub %s through an effort edit, catalog refresh and switch to personal', async (_kind, alias, refreshedName, expected) => {
    const next = { ...PILL, model: sonnet.id, model_alias: alias };
    const first: FactoryAsk = { ...planSignOff, handoff: { ...planSignOff.handoff!, then: { ...planSignOff.handoff!.then!, next_pick: next } } };
    const start = vi.fn<AnswerPath>(async () => undefined);
    const cards = (models: FactoryAskCardsProps['models']) => <Window first={first} after={() => [opened()]} start={start} models={models} />;
    const view = render(cards([]));
    const pill = screen.getByRole('button', { name: /^Build’s picks/ });
    expect(pill).toHaveTextContent('Sonnet 5.5');
    view.rerender(cards([opus, sonnet]));
    await userEvent.click(pill);
    const panel = within(await screen.findByRole('dialog', { name: 'Build’s picks' }));
    await userEvent.click(panel.getByRole('button', { name: 'Effort' }));
    await userEvent.click(await screen.findByRole('menuitemradio', { name: 'Low' }));
    view.rerender(cards([opus, { id: 'claude-sonnet-5-6', name: 'Claude Sonnet 5.6' }]));
    expect(pill).toHaveTextContent(refreshedName + ' · Low');
    await userEvent.click(panel.getByRole('radio', { name: 'Claude · your sign-in' }));
    await userEvent.keyboard('{Escape}');
    await userEvent.click(screen.getByRole('button', { name: 'Start build' }));
    await vi.waitFor(() => expect(start).toHaveBeenCalledOnce());
    expect(start.mock.calls[0][1]).toStrictEqual({ decision: 'start', opened_seq: 12, memory_level: 'normal',
      pick: { model: expected, effort: 'low', ultracode: false } });
  });

  it.each([['Manual', undefined], ['Auto', { decision: 'start' } as const]] as const)(
    'keeps Sign off and waits on the refreshed Build card when Sonnet disappeared in %s', async (_mode, auto) => {
      const start = vi.fn<AnswerPath>(async () => undefined);
      const next = refreshed(true, auto);
      const after = vi.fn(() => [next]);
      /* The window still has Sonnet. The sidecar dropped it on Sign off. */
      render(<Window first={suggested} after={after} start={start} models={[opus, sonnet]} />);
      await userEvent.click(screen.getByRole('button', { name: 'Start build' }));
      expect(after).toHaveBeenCalledExactlyOnceWith({ decision: 'sign_off', opened_seq: 11 });
      const button = await screen.findByRole('button', { name: 'Start' });
      await vi.waitFor(() => expect(button).toBeEnabled());
      expect(screen.getByRole('combobox', { name: 'Model' })).toHaveTextContent('Opus 5.7');
      expect(screen.getByRole('button', { name: 'Effort' })).toHaveTextContent('High');
      expect(start).not.toHaveBeenCalled();
      expect(signOffStartFor(next)).toBeNull();
      expect(senderAnswer(next)).toBeNull();
      await userEvent.click(button);
      await vi.waitFor(() => expect(start).toHaveBeenCalledOnce());
      expect(start.mock.calls[0][1]).toMatchObject({ decision: 'start', pick: { model: opus.id, effort: 'high' } });
    });

  it('keeps the preview on a settings change that turned off suggestions', async () => {
    const start = vi.fn<AnswerPath>(async () => undefined);
    render(<Window first={suggested} after={() => [refreshed(false)]} start={start} models={[opus, sonnet]} />);
    await userEvent.click(screen.getByRole('button', { name: 'Start build' }));
    await vi.waitFor(() => expect(start).toHaveBeenCalledOnce());
    expect(start.mock.calls[0][1]).toStrictEqual({ decision: 'start', opened_seq: 12, memory_level: 'normal',
      pick: { ...PILL, model: sonnet.id } });
  });

  it('keeps the family editable on the Start card after a launch check held the click', async () => {
    host.preflight.mockResolvedValue([WARNING]);
    const start = vi.fn<AnswerPath>(async () => undefined);
    const next = refreshed(false);
    render(<Window first={suggested} after={() => [next]} start={start} models={[]} />);
    await userEvent.click(screen.getByRole('button', { name: 'Start build' }));
    await vi.waitFor(() => expect(keptStartPick(next)).toMatchObject({ model: sonnet.id, model_alias: 'sonnet' }));
    expect(screen.getByRole('combobox', { name: 'Model' })).toHaveTextContent('Sonnet 5.5');
    expect(start).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: /^Agents Claude/ }));
    await userEvent.click(await screen.findByRole('menuitemradio', { name: 'Claude · your sign-in' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Start anyway' }));
    await vi.waitFor(() => expect(start).toHaveBeenCalledOnce());
    expect(start.mock.calls[0][1]).toMatchObject({ decision: 'start', pick: { model: 'sonnet', effort: 'max' } });
  });

  it.each(['model', 'effort'])('recognizes an edit to the %s when Sonnet disappears after Sign off', async edit => {
    const start = vi.fn<AnswerPath>(async () => undefined);
    const fable = { id: 'claude-fable-5-2', name: 'Claude Fable 5.2' };
    const next = refreshed(true, { decision: 'start' });
    render(<Window first={suggested} after={() => [next]} start={start} models={[opus, sonnet, fable]} />);
    await userEvent.click(screen.getByRole('button', { name: /^Build’s picks/ }));
    const panel = within(await screen.findByRole('dialog', { name: 'Build’s picks' }));
    if (edit === 'model') {
      await userEvent.click(panel.getByRole('combobox', { name: 'Model' }));
      await userEvent.click(await screen.findByRole('option', { name: 'Fable 5.2' }));
    } else {
      await userEvent.click(panel.getByRole('button', { name: 'Effort' }));
      await userEvent.click(await screen.findByRole('menuitemradio', { name: 'Low' }));
    }
    await userEvent.keyboard('{Escape}');
    await userEvent.click(screen.getByRole('button', { name: 'Start build' }));
    await vi.waitFor(() => expect(signOffStartFor(next)).toBeNull());
    if (edit === 'model') {
      expect(start).toHaveBeenCalledOnce();
      expect(start.mock.calls[0][1]).toMatchObject({ decision: 'start', pick: { model: fable.id, effort: 'max' } });
    } else {
      expect(start).not.toHaveBeenCalled();
      expect(screen.getByRole('combobox', { name: 'Model' })).toHaveTextContent('Opus 5.7');
    }
  });

  /* Done-when 3: Send back to Build sends Build back with the note, and nothing
     starts Review, even should Review's ask open. */
  it('sends Build back with Send back to Build, records no start, and starts no Review', async () => {
    const request = vi.spyOn(await import('./signOffStarts'), 'requestSignOffStart');
    const start = vi.fn<AnswerPath>(async () => undefined);
    const after = vi.fn(() => [review]);
    render(<Window first={buildSignOff} after={after} start={start} />);
    await userEvent.click(screen.getByRole('button', { name: 'Send back to Build' }));
    await userEvent.type(screen.getByRole('textbox', { name: 'Note for Build’s new run' }), 'Cover the empty export.');
    await userEvent.click(screen.getByRole('button', { name: 'Run Build again' }));
    expect(after).toHaveBeenCalledExactlyOnceWith({ decision: 'send_back', opened_seq: 21, note: 'Cover the empty export.' });
    expect(request).not.toHaveBeenCalled();
    await settle();
    await settle();
    expect(start).not.toHaveBeenCalled();
    request.mockRestore();
  });

  it("shows the branch refusal of the click's start on Build's Start card, on the pill's pick, with Retry on", async () => {
    const start = vi.fn<AnswerPath>(async () => ({ ok: false, refusal: { code: 'branch_refused', refusal: { error: 'git_failed',
      failures: [{ resource_id: 'r1', repo: 'app', git: 'fatal: unable to access the remote' }] } } }));
    render(<Window first={planSignOff} after={() => [opened({ decision: 'start' })]} start={start} />);
    await userEvent.click(screen.getByRole('button', { name: 'Start build' }));
    const refused = await screen.findByText('Cowork couldn’t make the branch in app');
    expect(refused.closest('[role="alert"]')).toHaveTextContent('fatal: unable to access the remote');
    expect(screen.getByRole('combobox', { name: 'Model' })).toHaveTextContent('Opus 5.5');
    await vi.waitFor(() => expect(screen.getByRole('button', { name: 'Retry' })).toBeEnabled());
    expect(start).toHaveBeenCalledOnce();
  });

  /* Done-when 4: a check holds the click's start, so Build's Start card
     opens on the pill's pick and shows the hold for it. */
  it("opens Build's Start card on the pill's pick, with the warning that held its start", async () => {
    host.preflight.mockResolvedValue([WARNING]);
    const start = vi.fn<AnswerPath>(async () => undefined);
    render(<Window first={planSignOff} after={() => [opened()]} start={start} />);
    await userEvent.click(screen.getByRole('button', { name: 'Start build' }));
    const anyway = await screen.findByRole('button', { name: 'Start anyway' });
    expect(start).not.toHaveBeenCalled();
    const card = anyway.closest('article') ?? document.body;
    expect(within(card as HTMLElement).getByRole('combobox', { name: 'Model' })).toHaveTextContent('Opus 5.5');
    expect(within(card as HTMLElement).getByRole('button', { name: 'Effort' })).toHaveTextContent('Max');
    await userEvent.click(anyway);
    await vi.waitFor(() => expect(start).toHaveBeenCalledOnce());
    expect(start.mock.calls[0][1]).toEqual(expect.objectContaining({ decision: 'start', opened_seq: 12,
      pick: expect.objectContaining({ launch_mode: 'mindshub', model: 'claude-opus-5-5', effort: 'max', ultracode: false }) }));
  });
});
