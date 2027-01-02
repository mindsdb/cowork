import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LaunchRefusal } from '../../../../shared/factory-launch';
import { NO_SIGN_OFF_CHECKS, type SignOffStart } from '../asks/signOffStarts';
import type { FactoryAsk } from '../asks/types';
import { agent, ask, minutesAgo, NOW, queuedStart, snapshot, workItem, workItemUuid } from '../inbox/inboxFixtures';
import { buildEntries, waitingAsks } from '../inbox/inboxModel';
import { handoffStarts, needsRepositories, startEndOf, startFailed, type StartEnd } from './handoffStart';
import { beginStart, forgetStartRecords, startRecordOf, type StartOf, type StartRecord, type StartRun } from './startRecord';

const ITEM = workItemUuid(12);
const pick = { launch_mode: 'own_login', model: 'claude-opus-5-5', effort: 'high', ultracode: false } as const;
const START: StartOf = { ask_id: 'next', opened_seq: 12, store_epoch: undefined, work_item_id: ITEM, agent: 'build', pick, own_pick: false };
const signOff = ask('sign-1', { kind: 'sign_off', session_id: 'plan-1', work_item_id: ITEM, handoff: { kind: 'sign_off', flow_agent: 'start_work', report_written: true } });
const next = (fields: Partial<FactoryAsk> = {}) => ask('next', { kind: 'next_agent', session_id: 'plan-1', work_item_id: ITEM, opened_seq: 12,
  handoff: { kind: 'next', flow_agent: 'start_work', report_written: true },
  proposal: { flow_agent: 'build', harness: 'claude_code', ...pick, start_line: '', proposed_by_session_id: null, proposed_by_name: null }, ...fields });
const clicked = (): SignOffStart => ({ ask_id: 'sign-1', project_id: 'p1', work_item_id: ITEM, session_id: 'plan-1', next_agent: 'build', pick: null,
  shown: NO_SIGN_OFF_CHECKS, asked_at: performance.now() });
const recorded = (end?: (run: StartRun) => void): StartRecord => {
  const run = beginStart(START)!;
  end?.(run);
  return startRecordOf(next())!;
};

/* The side bar's entry of the work item, with the start laid over it. */
function entry(asks: FactoryAsk[], records: StartRecord[], signOffs: SignOffStart[] = [], epoch = 1) {
  const plan = agent('plan-1', ITEM, { flow_agent: 'start_work', name: 'Plan', group: 'needs_you', state: 'needs_you', line_code: 'needs_you' });
  return buildEntries(snapshot({ work_items: [workItem(12, { flow_step: 'start_work', agent_step: 'sign_off', session_ids: ['plan-1'], updated_at: minutesAgo(9) })],
    sessions: [plan], open_asks: asks, epoch }), NOW, new Set(), handoffStarts(asks, epoch, records, signOffs))[0];
}

beforeEach(() => { vi.useFakeTimers({ now: NOW }); forgetStartRecords(); });
afterEach(() => vi.useRealTimers());

describe('the start of a work item’s next agent', () => {
  it('reads as in progress from the click on the sign-off, before its answer', () => {
    const row = entry([signOff], [], [clicked()]);
    expect(row).toMatchObject({ standing: 'in_progress', since: new Date(NOW).toISOString(), wait: null, prompt: null,
      start: { agent: 'build', ask_id: null, asked: false, end: null }, progress: { agent: 'build' } });
    expect(row.progress.segments.find(({ agent: name }) => name === 'build')?.state).toBe('working');
    /* The ask is still in the entry, for the page that waits on its answer. */
    expect(row.asks).toEqual([signOff]);
    expect(waitingAsks(row)).toEqual([]);
  });

  it('goes on from the opened ask to its record, and waits on the person for any other ask', () => {
    expect(entry([next()], [], [clicked()])).toMatchObject({ standing: 'in_progress', start: { ask_id: 'next', answers: ['sign-1', 'next'] } });
    expect(entry([next()], [recorded()])).toMatchObject({ standing: 'in_progress', start: { ask_id: 'next', asked: false, end: null } });
    const idle = agent('plan-1', ITEM, { flow_agent: 'start_work', name: 'Plan', group: 'idle', state: 'done' });
    const asks = [next()];
    expect(buildEntries(snapshot({ work_items: [workItem(12, { flow_step: 'start_work', session_ids: ['plan-1'] })], sessions: [idle], open_asks: asks }), NOW, new Set(),
      handoffStarts(asks, 1, [startRecordOf(next())!], []))[0].standing).toBe('in_progress');
    const question = ask('q1', { kind: 'question', session_id: 'plan-1', work_item_id: ITEM });
    const both = entry([next(), question], [startRecordOf(next())!]);
    expect(both.standing).toBe('needs_you');
    expect(waitingAsks(both)).toEqual([question]);
  });

  it('takes only the ask that its own agent opened for the sign-off’s', () => {
    expect(entry([next({ session_id: 'other' })], [], [clicked()]).start).toMatchObject({ ask_id: null, answers: ['sign-1'] });
  });

  it('needs you once it ended without its agent', () => {
    const record = recorded(run => run.held({ by: 'read_failed' }));
    const row = entry([next()], [record]);
    expect(row).toMatchObject({ standing: 'needs_you', start: { agent: 'build', ask_id: 'next', end: { kind: 'held', held: { by: 'read_failed' } } } });
    expect(row.progress.segments.find(({ agent: name }) => name === 'build')?.state).toBe('needs_you');
    expect(waitingAsks(row)).toHaveLength(1);
  });

  it('waits on nobody while the sender tries again', () => {
    const record = recorded(run => run.held({ by: 'gate', hold: 'holder_busy' }, true));
    const row = entry([next()], [record]);
    expect(row.start?.end).toMatchObject({ kind: 'held', again: true });
    expect(startFailed(row.start!.end!)).toBe(false);
    expect(row.progress.segments.find(({ agent: name }) => name === 'build')?.state).toBe('not_started');
  });

  it('goes on while Cowork saves the tab of an agent that started', () => {
    const record = recorded(run => run.ended({ ok: false, refusal: { code: 'row_pending', sessionId: 's1' } }));
    expect(entry([next()], [record])).toMatchObject({ standing: 'in_progress', start: { end: null } });
  });

  it('is none for a Send back’s redo, another store’s record, and a closed work item', () => {
    const redo = next({ handoff: { kind: 'next', flow_agent: 'build', report_written: true, sent_back: 'waits' } });
    expect(entry([redo], [recorded()]).start).toBeUndefined();
    forgetStartRecords();
    expect(entry([{ ...redo, launch_failure_reason: 'spawn_failed' }], []).start).toBeUndefined();
    beginStart({ ...START, store_epoch: 1 });
    const old = startRecordOf(next())!;
    expect(handoffStarts([next()], 2, [old], []).size).toBe(0);
    expect(handoffStarts([next()], 1, [old], []).size).toBe(1);
  });
});

describe('why the last start ended', () => {
  it('is what the record keeps, else what the sidecar opened the ask again for', () => {
    const failed = next({ launch_failure_reason: 'spawn_failed' });
    expect(startEndOf(failed, null)).toEqual({ kind: 'refused', refusal: { code: 'launch_failed', reason: 'spawn_failed' } });
    expect(startEndOf(failed, recorded())).toBeNull();
    expect(startEndOf(next({ launch_failure_reason: 'anton_too_old' }), null)).toEqual({ kind: 'refused', refusal: { code: 'go_refused', go: 'anton_too_old' } });
  });

  it('is no failure while the person has a repository to pick, or changed the list since', () => {
    const refused = (error: 'no_repository' | 'no_repository_selected'): StartEnd => ({ kind: 'refused', refusal: { code: 'branch_refused', refusal: { error } } });
    const unselected: StartEnd[] = [refused('no_repository_selected'), { kind: 'held', held: { by: 'repositories', status: 'unselected' } }];
    expect(unselected.map(needsRepositories)).toEqual([true, true]);
    expect(unselected.map(startFailed)).toEqual([false, false]);
    const unread: StartEnd[] = [refused('no_repository'), { kind: 'held', held: { by: 'repositories', status: 'failed' } }];
    expect(unread.map(needsRepositories)).toEqual([false, false]);
    expect(unread.map(startFailed)).toEqual([true, true]);
    expect([startFailed({ kind: 'held', held: { by: 'reopened' } }), startFailed({ kind: 'held', held: { by: 'removed' } })]).toEqual([false, false]);
  });

  it('is none for a Start that waits in the queue, and a failed click’s where the queue needs the person', () => {
    const failed: LaunchRefusal = { code: 'launch_failed', reason: 'spawn_failed' };
    const record = recorded(run => run.ended({ ok: false, refusal: failed }));
    const waits = next({ launch_failure_reason: 'spawn_failed', queued_start: queuedStart() });
    expect([startEndOf(waits, null), startEndOf(waits, record)]).toEqual([null, null]);
    /* The queue came after the failure the ask names, so the row says what the queue waits on. */
    const stopped = { ...waits, queued_start: queuedStart({ waits_on: 'cut', needs_you: true }) };
    expect(startEndOf(stopped, null)).toBeNull();
    expect(startEndOf(stopped, record)).toEqual({ kind: 'refused', refusal: failed });
  });

  it('is none for the person’s own edit, a first agent’s ask, and a closed ask', () => {
    expect(startEndOf(next({ launch_failure_reason: 'repositories_changed' }), null)).toBeNull();
    expect(startEndOf(next({ launch_failure_reason: 'spawn_failed', handoff: undefined }), null)).toBeNull();
    expect(startEndOf(next({ launch_failure_reason: 'spawn_failed', state: 'answered' }), null)).toBeNull();
  });

  it('is what refused the go of an answered ask, and nothing from before that go', () => {
    const answered = next({ state: 'answered' });
    const record = (refusal: LaunchRefusal, saved_go?: true): StartRecord => ({ ...START, ...(saved_go && { saved_go }), state: { kind: 'refused', refusal } });
    const go: LaunchRefusal = { code: 'go_refused', go: 'mcp_shim_unavailable' };
    const git: LaunchRefusal = { code: 'branch_refused', refusal: { error: 'unavailable' } };
    expect(startEndOf(answered, record(go))).toEqual({ kind: 'refused', refusal: go });
    expect(startEndOf(answered, record(git))).toBeNull();
    expect(startEndOf(answered, record(git, true))).toEqual({ kind: 'refused', refusal: git });
    expect(startEndOf(next({ state: 'withdrawn' }), record(go))).toBeNull();
  });
});
