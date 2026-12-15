import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LaunchResult } from '../../../../shared/factory-launch';
import type { LaunchCheck } from '../../../../shared/factory-launch-checks';
import type { WorktreeCall, WorktreePreview } from '../../../../shared/factory-worktree';
import { ask } from '../inbox/inboxFixtures';
import { forgetSpawnChecks, useSpawnChecks } from '../start/spawnChecks';
import { useHostedPreflight } from '../start/useHostedPreflight';
import { NO_KEPT_STARTS, type KeptStarts } from './keptStarts';
import { askProjectionKey, type AskProposal, type AutoAnswer, type FactoryAsk } from './types';
import { AUTO_LOCAL_TRIES, AUTO_RETRIES, AUTO_RETRY_MS, autoKey, sendAutoAnswer, useAutoAnswers, type AnswerPath } from './useAutoAnswers';
import { AnswerNotSent, AskAnswerRefused } from './useFactoryAsks';

const host = vi.hoisted(() => ({ previewWorktree: vi.fn(), preflight: vi.fn(), projectChecks: vi.fn() }));
const { previewWorktree } = host;
vi.mock('../../../platform/host', async importActual => ({
  ...await importActual<typeof import('../../../platform/host')>(),
  factoryLaunch: host,
}));
vi.mock('../../../../shared/diagnostics', () => ({ diagnostic: vi.fn() }));

/* The checks the card's Start reads are clear unless a test says otherwise. */
beforeEach(() => {
  host.preflight.mockResolvedValue([]);
  host.projectChecks.mockResolvedValue([]);
});
afterEach(() => { vi.resetAllMocks(); forgetSpawnChecks(); });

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

const preview = (holder: string | null): WorktreeCall<WorktreePreview> => ({
  kind: 'ok', value: { held_by: holder && 'build-12', holder_session_id: holder, holder_busy: false, holder_background: false, holder_state_since: null,
    uncommitted: [], ports: {} },
});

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
    expect(sent(vi.mocked(send.answer))).toEqual([{
      askId: 'next',
      body: {
        decision: 'start', opened_seq: 12, memory_level: null, by_auto: true,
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
        decision: 'start', opened_seq: 12, memory_level: null, by_auto: true,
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
        decision: 'start', opened_seq: 12, memory_level: null, by_auto: true,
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
    [{ decision: 'plan_accepted', restart: { effort: 'max', ultracode: true } }, { kind: 'plan_review' },
      { decision: 'plan_accepted', by_auto: true, restart: { effort: 'max', ultracode: true } }],
    [{ decision: 'answer', option: 'Streaming' }, { kind: 'question' },
      { answers: [{ index: 0, values: ['Streaming'], text: null }], by_auto: true }],
  ] as const)('sends %j as the click sends it, marked by Auto', async (auto, fields, body) => {
    const send = deps();
    await expect(sendAutoAnswer(ask('a', { ...fields, opened_seq: 12, auto }), auto as AutoAnswer, send)).resolves.toBe('sent');
    expect(sent(vi.mocked(send.answer))).toEqual([{ askId: 'a', body, shownChecks: undefined, branch: undefined, worktree: undefined }]);
    expect(previewWorktree).not.toHaveBeenCalled();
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
    expect(outcome).toBe('sent');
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

  const settle = () => act(async () => { await new Promise(resolve => { setTimeout(resolve, 0); }); });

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

  it.each([
    ['the store changed', new AnswerNotSent('Factory store changed')],
    ['the window is reconnecting', new AnswerNotSent('Factory is reconnecting')],
    ['a Start of the ask already runs', new AnswerNotSent('Launch already in progress')],
  ])('tries again at a later live render when %s, and sends once the path takes it', async (_case, cause) => {
    const answer = vi.fn<AnswerPath>().mockRejectedValueOnce(cause).mockResolvedValue(undefined);
    const view = renderHook(({ asks, live }) => useAutoAnswers(asks, answer, live), { initialProps: { asks: [signOff], live: true } });
    await settle();
    expect(answer).toHaveBeenCalledOnce();
    /* No render that isn't live tries. */
    view.rerender({ asks: [{ ...signOff }], live: false });
    await settle();
    expect(answer).toHaveBeenCalledOnce();
    view.rerender({ asks: [{ ...signOff }], live: true });
    await settle();
    expect(answer).toHaveBeenCalledTimes(2);
    view.rerender({ asks: [{ ...signOff }], live: true });
    await settle();
    expect(answer).toHaveBeenCalledTimes(2);
  });

  it('gives up on an opening the window never got to send, after a fixed number of tries, and starts over for a new opening', async () => {
    const answer = vi.fn<AnswerPath>(async () => { throw new AnswerNotSent('Factory is reconnecting'); });
    const view = renderHook(({ asks }) => useAutoAnswers(asks, answer, true), { initialProps: { asks: [signOff] } });
    for (let render = 0; render < AUTO_LOCAL_TRIES + 2; render += 1) {
      await settle();
      view.rerender({ asks: [{ ...signOff }] });
    }
    await settle();
    expect(answer).toHaveBeenCalledTimes(AUTO_LOCAL_TRIES);
    view.rerender({ asks: [{ ...signOff, opened_seq: 5 }] });
    await settle();
    expect(answer).toHaveBeenCalledTimes(AUTO_LOCAL_TRIES + 1);
  });

  it("reads a Start's folder again at a later render after the preview couldn't read it, at most the same number of times", async () => {
    previewWorktree.mockResolvedValue({ kind: 'unreachable' });
    const answer = vi.fn<AnswerPath>(async () => undefined);
    const start = ask('next', { kind: 'next_agent', work_item_id: WORK_ITEM, opened_seq: 12, proposal, auto: { decision: 'start' },
      handoff: { kind: 'next', flow_agent: 'start_work', report_written: true } });
    const view = renderHook(({ asks }) => useAutoAnswers(asks, answer, true), { initialProps: { asks: [start] } });
    for (let render = 0; render < AUTO_LOCAL_TRIES + 2; render += 1) {
      await settle();
      view.rerender({ asks: [{ ...start }] });
    }
    await settle();
    expect(previewWorktree).toHaveBeenCalledTimes(AUTO_LOCAL_TRIES);
    expect(answer).not.toHaveBeenCalled();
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
