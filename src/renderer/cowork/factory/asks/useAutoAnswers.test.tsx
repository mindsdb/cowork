import { renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { WorktreeCall, WorktreePreview } from '../../../../shared/factory-worktree';
import { ask } from '../inbox/inboxFixtures';
import type { AskProposal, AutoAnswer, FactoryAsk } from './types';
import { AUTO_RETRIES, AUTO_RETRY_MS, autoKey, sendAutoAnswer, useAutoAnswers, type AnswerPath } from './useAutoAnswers';
import { AskAnswerRefused } from './useFactoryAsks';

const previewWorktree = vi.hoisted(() => vi.fn());
vi.mock('../../../platform/host', async importActual => ({
  ...await importActual<typeof import('../../../platform/host')>(),
  factoryLaunch: { previewWorktree },
}));
vi.mock('../../../../shared/diagnostics', () => ({ diagnostic: vi.fn() }));

afterEach(() => { vi.resetAllMocks(); });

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

function deps(answer: AnswerPath = vi.fn(async () => undefined)) {
  return { answer, wait: vi.fn<(ms: number) => Promise<void>>(async () => {}) };
}

describe("Auto's answers, through the click path", () => {
  it("starts a writer on the proposal's picks, with the branch, folder and checks a click's Start carries", async () => {
    previewWorktree.mockResolvedValue(preview(HOLDER));
    const send = deps();
    await expect(sendAutoAnswer(nextAgent(), { decision: 'start' }, send)).resolves.toBe('sent');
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
    await expect(sendAutoAnswer(ask('a', { kind: 'sign_off', opened_seq: 12 }), { decision: 'sign_off' }, send)).resolves.toBe('refused');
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
});
