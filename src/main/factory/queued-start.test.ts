import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../shared/diagnostics', () => ({ diagnostic: vi.fn() }));

import type { LaunchOptions, LaunchRefusal, LaunchResult } from '../../shared/factory-launch';
import type { LaunchCheck } from '../../shared/factory-launch-checks';
import type { CancelQueuedStartResult, QueuedStartChange, QueuedStartHold, QueuedStarts, ReadyQueuedStart } from '../../shared/factory-queued-start';
import type { MarkerRead, QueuedGoAnswer, QueuedStartClient } from './launch-client';
import type { QueuedLaunch } from './launcher';
import { createQueuedStarter, holdFor, QUEUED_START_RETRY_MS, queuedLaunchOptions } from './queued-start';

const WORK_ITEM_ID = '00000012-0000-4000-8000-000000000012';
const BUILD_SESSION = '3b2f6a9e-1c44-4d5e-9e8a-000000000009';
const QUEUED_AT = '2026-12-30T15:04:05.123456+00:00';
const STARTED: LaunchResult = { ok: true, agent: { sessionId: '3b2f6a9e-1c44-4d5e-9e8a-000000000001' } } as LaunchResult;
const WARNING: LaunchCheck = { code: 'claude_login', level: 'warning' } as unknown as LaunchCheck;

function row(overrides: Partial<ReadyQueuedStart> = {}): ReadyQueuedStart {
  return {
    ask_id: 'ask_1', queued_at: QUEUED_AT, project_id: 'proj_alpha', work_item_id: WORK_ITEM_ID, work_kind: 'feature' as ReadyQueuedStart['work_kind'],
    flow_agent: 'review', part_label: null,
    answer: { decision: 'start', opened_seq: 7, pick: { model: null, effort: null, ultracode: false }, memory_level: null, start_line: 'Review it.' },
    accepted: { acknowledged_warnings: [], skill_warning_revision: null, codex_checkouts: [], check_context: null },
    branch_name: null, ui_locale: null, expected_holder: BUILD_SESSION,
    ...overrides,
  };
}

const refused = (refusal: LaunchRefusal): LaunchResult => ({ ok: false, refusal });

/* A launch the test ends itself, or one that answers at once. */
type Launch = (askId: string, options: LaunchOptions, queued: QueuedLaunch) => Promise<LaunchResult>;

function setup(listed: QueuedStarts, launch: Launch = async (_askId, _options, queued) => {
  queued.go = 'recorded';
  return STARTED;
}) {
  const state = { listed: listed as QueuedStarts | null, scope: 'account:org' as string | null, marker: 'served' as MarkerRead };
  const client = {
    list: vi.fn<QueuedStartClient['list']>(async () => state.listed),
    answer: vi.fn<QueuedStartClient['answer']>(async (): Promise<QueuedGoAnswer> => ({ kind: 'recorded' })),
    hold: vi.fn<QueuedStartClient['hold']>(async () => 'held'),
    cancel: vi.fn<QueuedStartClient['cancel']>(async (): Promise<CancelQueuedStartResult> => ({ ok: true })),
  };
  const launchQueued = vi.fn<Launch>(launch);
  const runningStarts = vi.fn((): readonly string[] => []);
  const options = vi.fn((listedRow: ReadyQueuedStart): LaunchOptions | null => queuedLaunchOptions(listedRow));
  const pushed: QueuedStartChange[] = [];
  const servesMarker = vi.fn(async () => state.marker);
  const starter = createQueuedStarter({
    client, servesMarker, launcher: { launchQueued, runningStarts }, scope: () => state.scope, options,
    push: (change) => { pushed.push(change); },
  });
  return { state, client, launchQueued, runningStarts, options, pushed, servesMarker, starter };
}

/* Lets every step that waits on no timer run. */
const settled = () => vi.advanceTimersByTimeAsync(0);

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

describe('the queued Starts', () => {
  it('starts every listed ask at once, so one in a long setup delays no other', async () => {
    let finishSetup!: (result: LaunchResult) => void;
    const t = setup({ ready: [row(), row({ ask_id: 'ask_2' })], waiting: 0 }, async (askId, _options, queued) => {
      queued.go = 'recorded';
      return askId === 'ask_1' ? new Promise<LaunchResult>((resolve) => { finishSetup = resolve; }) : STARTED;
    });
    await t.starter.ready();
    await settled();
    expect(t.launchQueued.mock.calls.map(([askId]) => askId)).toEqual(['ask_1', 'ask_2']);
    expect(t.pushed).toEqual([
      { askId: 'ask_1', phase: 'began', refusal: null }, { askId: 'ask_2', phase: 'began', refusal: null },
      { askId: 'ask_2', phase: 'ended', refusal: null },
    ]);
    finishSetup(STARTED);
    await settled();
    expect(t.pushed.at(-1)).toEqual({ askId: 'ask_1', phase: 'ended', refusal: null });
    expect(t.client.hold).not.toHaveBeenCalled();
  });

  it('launches with the click it stored, and sends that click back marked with its queue', async () => {
    const t = setup({ ready: [row()], waiting: 0 }, async (_askId, _options, queued) => {
      await queued.answer();
      queued.go = 'recorded';
      return STARTED;
    });
    await t.starter.ready();
    await settled();
    expect(t.launchQueued).toHaveBeenCalledExactlyOnceWith('ask_1', queuedLaunchOptions(row()), expect.objectContaining({ signal: expect.any(AbortSignal) }));
    expect(t.client.answer).toHaveBeenCalledExactlyOnceWith('ask_1', { ...row().answer, queued_at: QUEUED_AT });
  });

  it.each([
    ['launch_running', { code: 'launch_running' }],
    ['row_pending', { code: 'row_pending', sessionId: BUILD_SESSION }],
    ['worktree_busy, which a route’s queue_waits reads as', { code: 'worktree_busy' }],
    ['go_unanswered', { code: 'go_unanswered' }],
    ['not_main_frame', { code: 'not_main_frame' }],
  ] satisfies [string, LaunchRefusal][])('keeps the queue after %s and tries again within 2 s', async (_name, refusal) => {
    const t = setup({ ready: [row()], waiting: 0 }, async () => refused(refusal));
    await t.starter.ready();
    await settled();
    expect(t.client.hold).not.toHaveBeenCalled();
    expect(t.pushed).toEqual([{ askId: 'ask_1', phase: 'began', refusal: null }, { askId: 'ask_1', phase: 'ended', refusal: null }]);
    await vi.advanceTimersByTimeAsync(QUEUED_START_RETRY_MS - 1);
    expect(t.launchQueued).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(1);
    expect(t.launchQueued).toHaveBeenCalledTimes(2);
  });

  it.each([
    [{ code: 'checks', checks: [WARNING] }, { code: 'checks', go: null, reason: null, checks: [WARNING] }],
    [{ code: 'go_refused', go: 'go_changed' }, { code: 'go_refused', go: 'go_changed', reason: null, checks: [] }],
    [{ code: 'launch_failed', reason: 'branch_missing' }, { code: 'launch_failed', go: null, reason: 'branch_missing', checks: [] }],
    [{ code: 'start_answer_refused', reason: 'ask_changed' }, { code: 'start_answer_refused', go: null, reason: 'ask_changed', checks: [] }],
    [{ code: 'branch_refused', refusal: { error: 'invalid_branch_name' } }, { code: 'branch_refused', go: null, reason: 'invalid_branch_name', checks: [] }],
    /* Its reason is words for the card, which a hold's code can't hold. */
    [{ code: 'mindshub_unavailable', reason: 'Sign in to MindsHub again.' }, { code: 'mindshub_unavailable', go: null, reason: null, checks: [] }],
  ] satisfies [LaunchRefusal, QueuedStartHold][])('posts one hold for %j from before the go, and starts nothing again by itself', async (refusal, hold) => {
    const t = setup({ ready: [row()], waiting: 0 }, async () => refused(refusal));
    await t.starter.ready();
    await settled();
    expect(t.client.hold).toHaveBeenCalledExactlyOnceWith('ask_1', QUEUED_AT, hold);
    expect(t.pushed.at(-1)).toEqual({ askId: 'ask_1', phase: 'ended', refusal: null });
    await vi.advanceTimersByTimeAsync(QUEUED_START_RETRY_MS * 3);
    expect(t.client.list).toHaveBeenCalledOnce();
  });

  it('ignores a hold whose queue is gone, and tries again when the hold got no answer', async () => {
    const t = setup({ ready: [row()], waiting: 0 }, async () => refused({ code: 'checks', checks: [WARNING] }));
    t.client.hold.mockResolvedValueOnce('gone');
    await t.starter.ready();
    await settled();
    expect(t.pushed.at(-1)).toEqual({ askId: 'ask_1', phase: 'ended', refusal: null });
    await vi.advanceTimersByTimeAsync(QUEUED_START_RETRY_MS);
    expect(t.launchQueued).toHaveBeenCalledOnce();
    t.client.hold.mockResolvedValueOnce('failed');
    await t.starter.ready();
    await vi.advanceTimersByTimeAsync(QUEUED_START_RETRY_MS);
    expect(t.launchQueued).toHaveBeenCalledTimes(3);
  });

  it('holds a listed click whose launch options don’t read, and one whose launch threw', async () => {
    const hold = { code: 'launch_failed', go: null, reason: 'spawn_failed', checks: [] };
    const unread = setup({ ready: [row()], waiting: 0 });
    unread.options.mockReturnValue(null);
    await unread.starter.ready();
    await settled();
    expect(unread.launchQueued).not.toHaveBeenCalled();
    expect(unread.client.hold).toHaveBeenCalledExactlyOnceWith('ask_1', QUEUED_AT, hold);
    const threw = setup({ ready: [row()], waiting: 0 }, async () => { throw new Error('no shell'); });
    await threw.starter.ready();
    await settled();
    expect(threw.client.hold).toHaveBeenCalledExactlyOnceWith('ask_1', QUEUED_AT, hold);
  });

  it('hands the window a failure from after the go, and posts no hold for it', async () => {
    const failure: LaunchRefusal = { code: 'launch_failed', reason: 'worktree_failed' };
    const t = setup({ ready: [row()], waiting: 0 }, async (_askId, _options, queued) => {
      queued.go = 'recorded';
      return refused(failure);
    });
    await t.starter.ready();
    await settled();
    expect(t.pushed.at(-1)).toEqual({ askId: 'ask_1', phase: 'ended', refusal: failure });
    expect(t.client.hold).not.toHaveBeenCalled();
  });

  /* The branch route's answer was lost, so the hold's own answer tells. */
  it('hands the window the refusal of a go whose answer was lost, unless the queue still took the hold', async () => {
    const lost: LaunchRefusal = { code: 'branch_refused', refusal: { error: 'unavailable' } };
    for (const [kept, refusal] of [['gone', lost], ['failed', lost], ['held', null]] as const) {
      const t = setup({ ready: [row()], waiting: 0 }, async (_askId, _options, queued) => {
        queued.go = 'sent';
        return refused(lost);
      });
      t.client.hold.mockResolvedValue(kept);
      await t.starter.ready();
      await settled();
      expect(t.pushed.at(-1)).toEqual({ askId: 'ask_1', phase: 'ended', refusal });
    }
  });

  it('starts one agent however often the list is read while its launch runs, as a reload reads it', async () => {
    let finish!: (result: LaunchResult) => void;
    const t = setup({ ready: [row()], waiting: 0 }, () => new Promise((resolve) => { finish = resolve; }));
    await t.starter.ready();
    await t.starter.ready();
    await vi.advanceTimersByTimeAsync(QUEUED_START_RETRY_MS);
    expect(t.launchQueued).toHaveBeenCalledOnce();
    t.state.listed = { ready: [], waiting: 0 };
    finish(STARTED);
    await vi.advanceTimersByTimeAsync(QUEUED_START_RETRY_MS * 2);
    expect(t.launchQueued).toHaveBeenCalledOnce();
    expect(t.pushed.filter(({ phase }) => phase === 'ended')).toHaveLength(1);
  });

  it('leaves an ask the user’s own Start launches now alone, with nothing pushed', async () => {
    const t = setup({ ready: [row()], waiting: 0 });
    t.runningStarts.mockReturnValueOnce(['ask_1']);
    await t.starter.ready();
    expect(t.launchQueued).not.toHaveBeenCalled();
    expect(t.pushed).toEqual([]);
    await vi.advanceTimersByTimeAsync(QUEUED_START_RETRY_MS);
    expect(t.launchQueued).toHaveBeenCalledOnce();
  });

  it('reads the list one at a time, and once more for the calls that came during a read', async () => {
    const t = setup({ ready: [], waiting: 0 });
    let answer!: (list: QueuedStarts) => void;
    t.client.list.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve; }));
    const first = t.starter.ready();
    await settled();
    void t.starter.ready();
    void t.starter.ready();
    await settled();
    expect(t.client.list).toHaveBeenCalledOnce();
    answer({ ready: [], waiting: 0 });
    await first;
    expect(t.client.list).toHaveBeenCalledTimes(2);
  });

  it('reads the list every 2 s while a queued Start waits, through a read that fails, and stops once none does', async () => {
    const t = setup({ ready: [], waiting: 1 });
    await t.starter.ready();
    await vi.advanceTimersByTimeAsync(QUEUED_START_RETRY_MS);
    expect(t.client.list).toHaveBeenCalledTimes(2);
    t.state.listed = null;
    await vi.advanceTimersByTimeAsync(QUEUED_START_RETRY_MS);
    expect(t.client.list).toHaveBeenCalledTimes(3);
    t.state.listed = { ready: [], waiting: 0 };
    await vi.advanceTimersByTimeAsync(QUEUED_START_RETRY_MS);
    expect(t.client.list).toHaveBeenCalledTimes(4);
    await vi.advanceTimersByTimeAsync(QUEUED_START_RETRY_MS * 3);
    expect(t.client.list).toHaveBeenCalledTimes(4);
  });

  it.each(['not_served', 'unread'] as const)('asks for no list while the marker reads %s', async (marker) => {
    const t = setup({ ready: [row()], waiting: 1 });
    t.state.marker = marker;
    await t.starter.ready();
    await vi.advanceTimersByTimeAsync(QUEUED_START_RETRY_MS * 3);
    expect(t.client.list).not.toHaveBeenCalled();
    expect(t.launchQueued).not.toHaveBeenCalled();
  });

  it('stops its reads once a sidecar without the marker answers', async () => {
    const t = setup({ ready: [], waiting: 1 });
    await t.starter.ready();
    t.state.marker = 'not_served';
    await vi.advanceTimersByTimeAsync(QUEUED_START_RETRY_MS);
    expect(t.servesMarker).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(QUEUED_START_RETRY_MS * 3);
    expect(t.servesMarker).toHaveBeenCalledTimes(2);
    expect(t.client.list).toHaveBeenCalledOnce();
  });

  it('asks for nothing with no account signed in', async () => {
    const t = setup({ ready: [row()], waiting: 1 });
    t.state.scope = null;
    await t.starter.ready();
    expect(t.client.list).not.toHaveBeenCalled();
  });

  it('reads nothing between stop and start, and starts nothing from a list read before the stop', async () => {
    const t = setup({ ready: [row()], waiting: 1 });
    let answer!: (list: QueuedStarts) => void;
    t.client.list.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve; }));
    const first = t.starter.ready();
    await settled();
    t.starter.stop();
    answer({ ready: [row()], waiting: 1 });
    await first;
    await t.starter.ready();
    await vi.advanceTimersByTimeAsync(QUEUED_START_RETRY_MS * 3);
    expect(t.servesMarker).toHaveBeenCalledOnce();
    expect(t.client.list).toHaveBeenCalledOnce();
    expect(t.launchQueued).not.toHaveBeenCalled();
    await t.starter.start();
    expect(t.launchQueued).toHaveBeenCalledOnce();
  });

  it('starts nothing from a list another account was signed in for', async () => {
    const t = setup({ ready: [row()], waiting: 1 });
    t.client.list.mockImplementationOnce(async () => {
      t.state.scope = null;
      return { ready: [row()], waiting: 1 };
    });
    await t.starter.ready();
    await vi.advanceTimersByTimeAsync(QUEUED_START_RETRY_MS * 3);
    expect(t.client.list).toHaveBeenCalledOnce();
    expect(t.launchQueued).not.toHaveBeenCalled();
  });

  it('posts no hold and pushes no end once the account changed', async () => {
    let finish!: (result: LaunchResult) => void;
    const t = setup({ ready: [row()], waiting: 0 }, () => new Promise((resolve) => { finish = resolve; }));
    await t.starter.ready();
    t.state.scope = 'other:org';
    finish(refused({ code: 'checks', checks: [WARNING] }));
    await settled();
    expect(t.client.hold).not.toHaveBeenCalled();
    expect(t.pushed).toEqual([{ askId: 'ask_1', phase: 'began', refusal: null }]);
  });
});

describe('Cancel of a queued Start', () => {
  /* A launch that runs until its signal aborts, or until the test ends it. */
  function held(go: QueuedLaunch['go']) {
    let launched!: QueuedLaunch;
    let finish!: (result: LaunchResult) => void;
    const t = setup({ ready: [row()], waiting: 0 }, (_askId, _options, queued) => new Promise((resolve) => {
      queued.go = go;
      launched = queued;
      finish = resolve;
      queued.signal.addEventListener('abort', () => resolve(refused({ code: 'go_unanswered' })));
    }));
    return { ...t, launched: () => launched, finish: (result: LaunchResult) => finish(result) };
  }

  it('ends a launch that sent no go, takes the queue, and starts nothing again', async () => {
    const t = held('before');
    await t.starter.ready();
    t.client.cancel.mockImplementationOnce(async () => {
      expect(t.launched().signal.aborted).toBe(true);
      t.state.listed = { ready: [], waiting: 0 };
      return { ok: true };
    });
    expect(await t.starter.cancel('ask_1', QUEUED_AT)).toEqual({ ok: true });
    expect(t.client.cancel).toHaveBeenCalledExactlyOnceWith('ask_1', QUEUED_AT);
    await vi.advanceTimersByTimeAsync(QUEUED_START_RETRY_MS * 2);
    expect(t.launchQueued).toHaveBeenCalledOnce();
    expect(t.client.hold).not.toHaveBeenCalled();
    expect(t.pushed.at(-1)).toEqual({ askId: 'ask_1', phase: 'ended', refusal: null });
  });

  it('posts no hold for a canceled launch whose checks then refuse it', async () => {
    let finish!: (result: LaunchResult) => void;
    const t = setup({ ready: [row()], waiting: 0 }, () => new Promise((resolve) => { finish = resolve; }));
    await t.starter.ready();
    expect(await t.starter.cancel('ask_1', QUEUED_AT)).toEqual({ ok: true });
    finish(refused({ code: 'checks', checks: [WARNING] }));
    await settled();
    expect(t.client.hold).not.toHaveBeenCalled();
    expect(t.pushed.at(-1)).toEqual({ askId: 'ask_1', phase: 'ended', refusal: null });
  });

  it('lets the sidecar decide while the go is out: the launch ends only once the queue was taken', async () => {
    const taken = held('sent');
    await taken.starter.ready();
    taken.client.cancel.mockImplementationOnce(async () => {
      expect(taken.launched().signal.aborted).toBe(false);
      return { ok: true };
    });
    expect(await taken.starter.cancel('ask_1', QUEUED_AT)).toEqual({ ok: true });
    expect(taken.launched().signal.aborted).toBe(true);
    const began = held('sent');
    await began.starter.ready();
    began.client.cancel.mockResolvedValueOnce({ ok: false, reason: 'began' });
    expect(await began.starter.cancel('ask_1', QUEUED_AT)).toEqual({ ok: false, reason: 'began' });
    expect(began.launched().signal.aborted).toBe(false);
  });

  it('answers began once the go is recorded, and lets the start go on', async () => {
    const t = held('recorded');
    await t.starter.ready();
    expect(await t.starter.cancel('ask_1', QUEUED_AT)).toEqual({ ok: false, reason: 'began' });
    expect(t.client.cancel).not.toHaveBeenCalled();
    expect(t.launched().signal.aborted).toBe(false);
    t.finish(STARTED);
    await settled();
    expect(t.pushed.at(-1)).toEqual({ askId: 'ask_1', phase: 'ended', refusal: null });
  });

  it('cancels a queue no launch runs for, and starts one that stands after a failed Cancel', async () => {
    const t = setup({ ready: [], waiting: 0 });
    expect(await t.starter.cancel('ask_1', QUEUED_AT)).toEqual({ ok: true });
    expect(t.client.list).not.toHaveBeenCalled();
    t.state.listed = { ready: [row()], waiting: 0 };
    t.client.cancel.mockResolvedValueOnce({ ok: false, reason: 'failed' });
    expect(await t.starter.cancel('ask_1', QUEUED_AT)).toEqual({ ok: false, reason: 'failed' });
    await settled();
    expect(t.launchQueued).toHaveBeenCalledOnce();
  });

  it('starts nothing for an ask while its Cancel is out', async () => {
    const t = setup({ ready: [row()], waiting: 0 });
    let answer!: (result: CancelQueuedStartResult) => void;
    t.client.cancel.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve; }));
    const canceled = t.starter.cancel('ask_1', QUEUED_AT);
    await t.starter.ready();
    expect(t.launchQueued).not.toHaveBeenCalled();
    t.state.listed = { ready: [], waiting: 0 };
    answer({ ok: true });
    expect(await canceled).toEqual({ ok: true });
    await vi.advanceTimersByTimeAsync(QUEUED_START_RETRY_MS);
    expect(t.launchQueued).not.toHaveBeenCalled();
  });

  it('leaves a launch of a newer click alone', async () => {
    const t = held('before');
    await t.starter.ready();
    t.client.cancel.mockResolvedValueOnce({ ok: false, reason: 'failed' });
    expect(await t.starter.cancel('ask_1', '2026-12-30T15:00:00+00:00')).toEqual({ ok: false, reason: 'failed' });
    expect(t.launched().signal.aborted).toBe(false);
  });
});

describe('queuedLaunchOptions', () => {
  it('takes the folder from the idle holder the list named, with the part', () => {
    expect(queuedLaunchOptions(row({ part_label: 'A', ui_locale: 'de' }))).toEqual({
      expectedOpenedSeq: 7, uiLocale: 'de',
      worktree: { workItemId: WORK_ITEM_ID, flowAgent: 'review', expectedHolder: BUILD_SESSION, partLabel: 'A' },
    });
    expect(queuedLaunchOptions(row({ expected_holder: null }))).toEqual({ expectedOpenedSeq: 7 });
  });

  it('gives the branch route the stored click, marked with its queue, for an agent whose start makes the branch', () => {
    const answer = { ...row().answer, queued_at: QUEUED_AT };
    expect(queuedLaunchOptions(row({ flow_agent: 'build', branch_name: 'jdoe/fix' }))).toMatchObject({
      branch: { workItemId: WORK_ITEM_ID, flowAgent: 'build', name: 'jdoe/fix' }, branchApproval: answer,
    });
    expect(queuedLaunchOptions(row({ work_kind: 'pr_fix' }))).toMatchObject({
      branch: { workItemId: WORK_ITEM_ID, flowAgent: 'review', workKind: 'pr_fix', name: null }, branchApproval: answer,
    });
    expect(queuedLaunchOptions(row())).not.toHaveProperty('branch');
  });

  it('names the pick’s harness and what the click accepted', () => {
    const pick = row().answer.pick;
    const checkouts = [{ path: '~/repo', baseRef: 'main', includeCopy: true }];
    const context = { projectId: 'proj_alpha', flowAgent: 'review' as const };
    const accepted = { acknowledged_warnings: [WARNING], skill_warning_revision: 'a'.repeat(64), codex_checkouts: checkouts, check_context: context };
    const picked = (harness: typeof pick.harness, launch_mode?: 'mindshub') => queuedLaunchOptions(row({
      accepted, answer: { ...row().answer, pick: { ...pick, harness, ...(launch_mode && { launch_mode }) } },
    }));
    expect(picked('codex_engine')).toMatchObject({ engineWorkItemId: WORK_ITEM_ID, acknowledgedWarnings: [WARNING], checkContext: context });
    expect(picked('anton')).toMatchObject({ antonWorkItemId: WORK_ITEM_ID, skillWarningRevision: 'a'.repeat(64) });
    expect(picked('codex_tab')).toMatchObject({ harness: 'codex_tab', codexCheckouts: checkouts });
    expect(picked(undefined, 'mindshub')).toMatchObject({ hostedProjectId: 'proj_alpha' });
    for (const options of [picked('codex_engine'), picked('anton'), picked(undefined)]) expect(options).not.toHaveProperty('codexCheckouts');
  });
});

it('holdFor keeps a refusal that passes by itself off the queue', () => {
  expect(holdFor({ code: 'worktree_busy' })).toBeNull();
  expect(holdFor({ code: 'sidecar_outdated' })).toEqual({ code: 'sidecar_outdated', go: null, reason: null, checks: [] });
});
