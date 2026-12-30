import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BranchFailure } from '../../../../shared/factory-branch';
import type { FactoryStartPick } from '../../../../shared/factory-contract';
import type { HeldBranch, LaunchRefusal, LaunchResult } from '../../../../shared/factory-launch';
import type { LaunchCheck } from '../../../../shared/factory-launch-checks';
import type { FactoryAsk } from '../asks/types';
import { ask } from '../inbox/inboxFixtures';
import { readInTime, START_READS_DEADLINE_MS } from './readInTime';
import {
  beginFirstStart, beginStart, beginUnattendedStart, endStart, followStarts, forgetStartElsewhere, forgetStartRecords, holdUnattendedStart, keepStartElsewhere, keptStartPick,
  restoreRefusedStart, startRecordOf, startRuns, startSends, startWaitsOnPerson, useKeptStartPick, useStartRecord, type StartOf, type StartRun,
} from './startRecord';

const WORK_ITEM = '3f9a1c2e-7b4d-4c1a-9e2f-5a6b7c8d9e0f';
const PICK: FactoryStartPick = { model: 'claude-opus-5-5', effort: 'max', ultracode: false };
const START: StartOf = { ask_id: 'next', opened_seq: 12, store_epoch: undefined, work_item_id: WORK_ITEM, agent: 'build', pick: PICK, own_pick: true };
const REFUSAL: LaunchRefusal = { code: 'branch_refused', refusal: { error: 'no_repository' } };
const HELD: HeldBranch = { code: 'branch_refused', refusal: { error: 'no_repository' }, openedSeq: 12 };
const STARTED = { ok: true, agent: { sessionId: 's1' } } as unknown as LaunchResult;

/* The hand-off as the window's asks hold it. */
function next(fields: Partial<FactoryAsk> = {}): FactoryAsk {
  return ask('next', {
    kind: 'next_agent', work_item_id: WORK_ITEM, opened_seq: 12, handoff: { kind: 'next', flow_agent: 'start_work', report_written: true },
    proposal: { flow_agent: 'build', work_kind: 'feature', harness: 'claude_code', launch_mode: null, model: 'claude-sonnet-5-5', effort: 'high',
      ultracode: true, start_line: 'Build the export.', proposed_by_session_id: null, proposed_by_name: null }, ...fields,
  });
}
/* The same ask once an edit of the work item closed its first opening, and
   once the sidecar opened it again. */
const closedForEdit = next({ state: 'withdrawn', withdrawal_reason: 'repositories_changed' });
const reopened = (reason: FactoryAsk['launch_failure_reason'] = 'repositories_changed', fields: Partial<FactoryAsk> = {}) =>
  next({ opened_seq: 13, launch_failure_reason: reason, ...fields });

function begin(fields: Partial<StartOf> = {}): StartRun {
  const run = beginStart({ ...START, ...fields });
  if (!run) throw new Error('another start of the ask runs');
  return run;
}
const stateOf = (opening: FactoryAsk = next()) => startRecordOf(opening)?.state ?? null;

afterEach(() => { forgetStartRecords(); vi.useRealTimers(); });

describe('a start as it runs', () => {
  it('says since when it runs and whether it still reads its checks, and names the one answer it sends', () => {
    vi.useFakeTimers({ now: 5_000 });
    const run = begin();
    expect(startRecordOf(next())).toEqual({ ...START, state: { kind: 'running', since: 5_000, stage: 'checking' } });
    const body = { decision: 'start' };
    expect(startSends('next', body)).toBe(false);
    vi.setSystemTime(9_000);
    run.asks(body);
    expect(stateOf()).toEqual({ kind: 'running', since: 5_000, stage: 'asked' });
    expect(startSends('next', body)).toBe(true);
    /* Another card's own copy of the same words is another answer. */
    expect(startSends('next', { ...body })).toBe(false);
    run.ended(STARTED);
    expect(startSends('next', body)).toBe(false);
  });

  it('runs alone: no other start of the ask begins until it ends, and another ask starts beside it', () => {
    const run = begin();
    expect(beginStart(START)).toBeNull();
    expect(startRuns('next')).toBe(true);
    begin({ ask_id: 'other' });
    run.held({ by: 'read_failed' });
    expect(startRuns('next')).toBe(false);
    expect(startRuns('other')).toBe(true);
    begin();
  });

  it('counts its first end alone, and changes nothing once the next start took its place', () => {
    const first = begin();
    first.ended({ ok: false, refusal: REFUSAL });
    first.held({ by: 'not_sent' });
    expect(stateOf()).toEqual({ kind: 'refused', refusal: REFUSAL });
    const second = begin({ own_pick: false });
    first.asks({});
    first.held({ by: 'not_sent' });
    first.ended(STARTED);
    expect(stateOf()).toMatchObject({ kind: 'running', stage: 'checking' });
    second.held({ by: 'gate', hold: 'holder_busy' });
    expect(stateOf()).toEqual({ kind: 'held', held: { by: 'gate', hold: 'holder_busy' } });
  });

  it("names no sidecar's refusal of an answer that never went out", () => {
    begin().held({ by: 'answer_refused' });
    expect(stateOf()).toEqual({ kind: 'held', held: { by: 'not_sent' } });
    const run = begin();
    run.asks({});
    run.held({ by: 'answer_refused' });
    expect(stateOf()).toEqual({ kind: 'held', held: { by: 'answer_refused' } });
  });

  it('ends on the result its answer path threw, for the answer it sends alone', () => {
    const run = begin();
    const body = {};
    run.asks(body);
    endStart('next', {}, { ok: false, refusal: REFUSAL });
    expect(stateOf()?.kind).toBe('running');
    endStart('next', body, { ok: false, refusal: REFUSAL });
    run.held({ by: 'answer_refused' });
    expect(stateOf()).toEqual({ kind: 'refused', refusal: REFUSAL });
    endStart('other', body, STARTED);
  });

  it('shows on every copy of the card, one that mounts later included', () => {
    const first = renderHook(() => useStartRecord(next()));
    const other = renderHook(() => useStartRecord(next({ ask_id: 'other' })));
    expect(first.result.current).toBeNull();
    let run!: StartRun;
    act(() => { run = begin(); });
    expect(first.result.current?.state.kind).toBe('running');
    act(() => { run.ended({ ok: false, refusal: REFUSAL }); });
    const second = renderHook(() => useStartRecord(next()));
    expect(second.result.current).toBe(first.result.current);
    expect(second.result.current?.state).toEqual({ kind: 'refused', refusal: REFUSAL });
    expect(other.result.current).toBeNull();
    expect(renderHook(() => useStartRecord(null)).result.current).toBeNull();
  });
});

/* Auto's try, and a redo's later one, on the pick the ask proposes. */
describe('a try nobody clicked for', () => {
  const TRY: StartOf = { ...START, own_pick: false };
  const HELD = { kind: 'held', held: { by: 'read_failed' } } as const;

  it('begins as any start does, and keeps why it held, in place of what an earlier try held on', () => {
    holdUnattendedStart(TRY, { by: 'gate', hold: 'holder_busy' }, true);
    expect(stateOf()).toEqual({ kind: 'held', held: { by: 'gate', hold: 'holder_busy' }, again: true });
    holdUnattendedStart(TRY, { by: 'read_failed' }, false);
    expect(startRecordOf(next())).toEqual({ ...TRY, state: HELD });
    beginUnattendedStart(TRY)!.ended({ ok: false, refusal: REFUSAL });
    expect(stateOf()).toEqual({ kind: 'refused', refusal: REFUSAL });
    beginUnattendedStart(TRY)!.ended(STARTED);
    expect(stateOf()).toBeNull();
  });

  it.each<[string, () => void]>([
    ['a start of the person’s runs, on the pick the ask proposes too', () => { begin({ own_pick: false }); }],
    ['the person’s start ended on a pick of their own', () => { begin().held({ by: 'not_sent' }); }],
    ['a start of a newer opening ended', () => { begin({ opened_seq: 13, own_pick: false }).ended({ ok: false, refusal: REFUSAL }); }],
  ])('gives way once %s', (_case, during) => {
    during();
    const kept = startRecordOf(next()) ?? startRecordOf(next({ opened_seq: 13 }));
    expect(kept).not.toBeNull();
    expect(beginUnattendedStart(TRY)).toBeNull();
    holdUnattendedStart(TRY, { by: 'read_failed' }, true);
    expect(startRecordOf(next()) ?? startRecordOf(next({ opened_seq: 13 }))).toBe(kept);
  });

  it('leaves the refusal the cards show, when it holds, until a start of the ask begins', () => {
    begin({ own_pick: false }).ended({ ok: false, refusal: REFUSAL });
    holdUnattendedStart(TRY, { by: 'read_failed' }, true);
    expect(stateOf()).toEqual({ kind: 'refused', refusal: REFUSAL });
    expect(beginUnattendedStart(TRY)).not.toBeNull();
    expect(stateOf()?.kind).toBe('running');
  });
});

describe('the launch warnings a click went past', () => {
  const SHOWN: LaunchCheck = { code: 'claude_version_unread', level: 'warning', detail: { reason: 'timed_out' } };
  const NEW: LaunchCheck = { code: 'claude_version_unread', level: 'warning', detail: { reason: 'failed' } };

  it('stay with the ask through a try nobody clicked for, until the next click names its own', () => {
    begin({ accepted: [SHOWN] }).ended({ ok: false, refusal: REFUSAL });
    expect(startRecordOf(next())?.accepted).toEqual([SHOWN]);
    forgetStartRecords();
    begin({ accepted: [SHOWN], own_pick: false }).held({ by: 'read_failed' });
    beginUnattendedStart({ ...START, own_pick: false })!.held({ by: 'read_failed' });
    expect(startRecordOf(next())?.accepted).toEqual([SHOWN]);
    begin({ accepted: [] }).held({ by: 'read_failed' });
    expect(startRecordOf(next())?.accepted).toEqual([]);
  });

  it('come after a new one in the refusal, whose first check a row names', () => {
    begin({ accepted: [SHOWN] }).ended({ ok: false, refusal: { code: 'checks', checks: [SHOWN, NEW] } });
    expect(stateOf()).toEqual({ kind: 'refused', refusal: { code: 'checks', checks: [NEW, SHOWN] } });
  });
});

describe('whether an ended start waits on the person', () => {
  const waits = (end: (run: StartRun) => void) => { const run = begin(); end(run); return startWaitsOnPerson(startRecordOf(next())!); };

  it.each<[string, boolean, (run: StartRun) => void]>([
    ['runs', false, () => {}],
    ['was refused', true, run => run.ended({ ok: false, refusal: REFUSAL })],
    ['goes on in desktop main', false, run => run.ended({ ok: false, refusal: { code: 'launch_running' } })],
    ['held', true, run => run.held({ by: 'read_failed' })],
    ['held, and the sender tries again', false, run => run.held({ by: 'read_failed' }, true)],
  ])('one that %s: %s', (_case, person, end) => {
    expect(waits(end)).toBe(person);
  });

  it('keeps since when a start that goes on has run', () => {
    vi.useFakeTimers({ now: 5_000 });
    const run = begin();
    vi.setSystemTime(65_000);
    run.ended({ ok: false, refusal: { code: 'launch_running' } });
    expect(stateOf()).toEqual({ kind: 'refused', refusal: { code: 'launch_running' }, since: 5_000 });
  });
});

describe("a first agent's start", () => {
  it('has a record while it runs, and leaves none however it ends', () => {
    for (const end of [(run: StartRun) => run.ended({ ok: false, refusal: REFUSAL }), (run: StartRun) => run.held({ by: 'not_sent' }), (run: StartRun) => run.ended(STARTED)]) {
      const run = beginFirstStart(START)!;
      expect(run.keepsEnd).toBe(false);
      expect(beginFirstStart(START)).toBeNull();
      run.asks({});
      expect(stateOf()).toMatchObject({ kind: 'running', stage: 'asked' });
      end(run);
      expect(startRecordOf(next())).toBeNull();
    }
  });
});

describe('the reads before a start asks the sidecar', () => {
  it('answer or fail as they do, and fail once they take too long', async () => {
    vi.useFakeTimers();
    await expect(readInTime(Promise.resolve('read'))).resolves.toBe('read');
    await expect(readInTime(Promise.reject(new Error('no answer')))).rejects.toThrow('no answer');
    expect(vi.getTimerCount()).toBe(0);
    const settled = vi.fn();
    readInTime(new Promise(() => {})).then(settled, settled);
    await vi.advanceTimersByTimeAsync(START_READS_DEADLINE_MS - 1);
    expect(settled).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(settled).toHaveBeenCalledExactlyOnceWith(expect.any(Error));
  });
});

/* A restored backup can hold the same ask at the same opening. */
describe('once a backup replaced the store', () => {
  const restored = next({ storeEpoch: 2 });

  it.each<[string, (run: StartRun) => void]>([
    ['refused', run => run.ended({ ok: false, refusal: REFUSAL })], ['held', run => run.held({ by: 'not_sent' })], ['running', () => {}],
  ])("shows the restored ask nothing of a %s start, and no pick of the person's", (_case, end) => {
    const run = begin({ store_epoch: 1 });
    end(run);
    followStarts([next({ storeEpoch: 1 })]);
    expect(keptStartPick(next({ storeEpoch: 1 }))).toBe(PICK);
    /* From the first render, before the asks move the records. */
    expect(startRecordOf(restored)).toBeNull();
    expect(keptStartPick(restored)).toBeNull();
    followStarts([restored]);
    expect(startRuns('next')).toBe(false);
    const again = begin({ store_epoch: 2 });
    run.held({ by: 'read_failed' });
    expect(stateOf(restored)?.kind).toBe('running');
    again.held({ by: 'not_sent' });
  });

  it('keeps a start whose ask or record names no store', () => {
    begin({ store_epoch: 1 }).held({ by: 'not_sent' });
    followStarts([next()]);
    expect(keptStartPick(next())).toBe(PICK);
    begin().held({ by: 'not_sent' });
    followStarts([restored]);
    expect(keptStartPick(restored)).toBe(PICK);
  });
});

describe('when a record leaves', () => {
  it.each<[string, LaunchResult | void]>([['the agent started', STARTED], ['the answer needed no launch', undefined]])('leaves once %s', (_case, result) => {
    begin().ended(result);
    expect(stateOf()).toBeNull();
    expect(keptStartPick(next())).toBeNull();
  });

  /* A start desktop main gave up on can still succeed in the sidecar. */
  it.each([
    ['refused', (run: StartRun) => run.ended({ ok: false, refusal: REFUSAL })],
    ['held', (run: StartRun) => run.held({ by: 'not_sent' })],
  ] as const)('leaves a %s start once its ask is answered, or the asks no longer list it', (_case, end) => {
    for (const later of [[next({ state: 'answered' })], []]) {
      end(begin());
      followStarts([next()]);
      expect(stateOf()).not.toBeNull();
      followStarts(later);
      expect(stateOf()).toBeNull();
    }
  });

  it('stays while the asks have not listed its ask yet', () => {
    begin().held({ by: 'not_sent' });
    followStarts([]);
    expect(stateOf()).not.toBeNull();
  });

  it('keeps a start that runs while its ask is answered, and no refusal from before the go it ends on after', () => {
    const answers = [REFUSAL, { code: 'checks', checks: [] }, { code: 'start_answer_refused', reason: 'ask_changed' }, { code: 'launch_running' }] as const;
    for (const refusal of answers) {
      const run = begin();
      followStarts([next({ state: 'answered' })]);
      expect(stateOf()?.kind).toBe('running');
      run.ended({ ok: false, refusal });
      expect(stateOf()).toBeNull();
    }
  });

  it.each(['work_kind_changed', 'spawn_failed', null] as const)('leaves for a newer opening with the reason %s, with the pick', (reason) => {
    begin().ended({ ok: false, refusal: REFUSAL });
    expect(keptStartPick(reopened(reason))).toBeNull();
    followStarts([next({ state: 'withdrawn' }), reopened(reason)]);
    expect(startRecordOf(reopened(reason))).toBeNull();
    expect(stateOf()).toBeNull();
  });

  it('never shows an ended start on another opening of its ask', () => {
    begin().ended({ ok: false, refusal: REFUSAL });
    expect(startRecordOf(next({ opened_seq: 13 }))).toBeNull();
    expect(startRecordOf(next({ opened_seq: 11 }))).toBeNull();
  });
});

/* The sidecar records the go, which answers the ask, before the launch asks it. */
describe('a launch that refused the go its own start recorded', () => {
  const GO: LaunchRefusal = { code: 'go_refused', go: 'mcp_shim_unavailable' };
  const answered = next({ state: 'answered' });

  it.each([
    ['before', (run: StartRun) => { followStarts([answered]); run.ended({ ok: false, refusal: GO }); }],
    ['after', (run: StartRun) => { run.ended({ ok: false, refusal: GO }); followStarts([answered]); }],
  ] as const)('stays with the answered ask, whose answer the window heard %s the refusal', (_order, end) => {
    end(begin());
    expect(stateOf(answered)).toEqual({ kind: 'refused', refusal: GO });
    followStarts([]);
    followStarts([answered]);
    expect(stateOf(answered)).toEqual({ kind: 'refused', refusal: GO });
  });

  it('stays for whatever refused a saved go, which has its ask answered from the start', () => {
    const run = begin({ saved_go: true });
    followStarts([answered]);
    run.ended({ ok: false, refusal: REFUSAL });
    followStarts([answered]);
    expect(stateOf(answered)).toEqual({ kind: 'refused', refusal: REFUSAL });
  });

  it('leaves for the next start, a newer opening, an ask that was taken back and another store', () => {
    const refused = (later: () => void) => {
      begin().ended({ ok: false, refusal: GO });
      followStarts([answered]);
      later();
      return stateOf(answered);
    };
    expect(refused(() => begin({ saved_go: true }).ended(STARTED))).toBeNull();
    expect(refused(() => followStarts([answered, reopened('spawn_failed')]))).toBeNull();
    expect(refused(() => followStarts([next({ state: 'withdrawn' })]))).toBeNull();
    begin({ store_epoch: 1 }).ended({ ok: false, refusal: GO });
    followStarts([next({ state: 'answered', storeEpoch: 2 })]);
    expect(stateOf(answered)).toBeNull();
  });

  it("stays for a first agent's too, whose card leaves with its ask", () => {
    const run = beginFirstStart(START)!;
    followStarts([answered]);
    run.ended({ ok: false, refusal: GO });
    expect(stateOf(answered)).toEqual({ kind: 'refused', refusal: GO });
  });
});

describe("the person's pick when the work item's repositories change", () => {
  it('shows from the first render of the new opening, and moves to it from the asks', () => {
    begin().ended({ ok: false, refusal: REFUSAL });
    const card = renderHook(() => useKeptStartPick(reopened()));
    expect(card.result.current).toBe(PICK);
    act(() => followStarts([closedForEdit]));
    expect(stateOf()).not.toBeNull();
    act(() => followStarts([closedForEdit, reopened()]));
    expect(card.result.current).toBe(PICK);
    expect(startRecordOf(reopened())).toEqual({ ...START, opened_seq: 13, state: { kind: 'held', held: { by: 'reopened' } } });
    expect(stateOf()).toBeNull();
    expect(renderHook(() => useKeptStartPick(null)).result.current).toBeNull();
  });

  it('moves on again with each later change', () => {
    begin().held({ by: 'read_failed' });
    followStarts([reopened()]);
    followStarts([reopened('repositories_changed', { opened_seq: 14 })]);
    expect(keptStartPick(next({ opened_seq: 14 }))).toBe(PICK);
  });

  it.each<[string, Partial<StartOf>, Partial<FactoryAsk>]>([
    ['the person chose no pick', { own_pick: false }, {}],
    ['the new opening proposes another agent', { agent: 'debug' }, {}],
  ])('leaves the record where %s', (_case, start, fields) => {
    begin(start).ended({ ok: false, refusal: REFUSAL });
    expect(keptStartPick(reopened('repositories_changed', fields))).toBeNull();
    followStarts([reopened('repositories_changed', fields)]);
    expect(startRecordOf(reopened())).toBeNull();
  });

  it('keeps a start that runs on every opening, and moves its pick once it ends', () => {
    const run = begin();
    followStarts([closedForEdit]);
    followStarts([closedForEdit, reopened()]);
    expect(stateOf(reopened())?.kind).toBe('running');
    expect(beginStart({ ...START, opened_seq: 13 })).toBeNull();
    run.ended({ ok: false, refusal: { code: 'start_answer_refused', reason: 'ask_changed' } });
    expect(stateOf(reopened())).toEqual({ kind: 'held', held: { by: 'reopened' } });
    expect(keptStartPick(reopened())).toBe(PICK);
  });

  it('says why a start on the pick the ask proposed started nothing, and keeps no pick of it', () => {
    const run = begin({ own_pick: false });
    followStarts([reopened()]);
    /* The new opening's card still shows that a start runs. */
    expect(stateOf(reopened())?.kind).toBe('running');
    run.ended({ ok: false, refusal: REFUSAL });
    expect(stateOf(reopened())).toEqual({ kind: 'held', held: { by: 'reopened' } });
    expect(keptStartPick(reopened())).toBeNull();
    expect(stateOf()).toBeNull();
    /* The next change of the repositories leaves it as true as it was. */
    const again = reopened('repositories_changed', { opened_seq: 14 });
    followStarts([again]);
    expect(stateOf(again)).toEqual({ kind: 'held', held: { by: 'reopened' } });
  });

  it.each([
    ['Auto starts', { auto: { decision: 'start' } }],
    ['a Send back starts again', { handoff: { kind: 'next', flow_agent: 'review', report_written: true, sent_back: 'starts' } }],
  ] as const)('leaves nothing on a new opening that %s with no click', (_whose, fields) => {
    const ask = reopened('repositories_changed', fields as unknown as Partial<FactoryAsk>);
    const run = begin({ own_pick: false });
    followStarts([ask]);
    run.ended({ ok: false, refusal: REFUSAL });
    expect(startRecordOf(ask)).toBeNull();
  });
});

describe('Git’s failures when the work item’s repositories change', () => {
  const failure = (name: string): BranchFailure => ({ resource_id: name, repo: 'mindsdb/' + name, git: 'fatal: ' + name });
  const refusal = (first: BranchFailure, ...rest: BranchFailure[]): LaunchRefusal =>
    ({ code: 'branch_refused', refusal: { error: 'git_failed', failures: [first, ...rest] } });
  const on = (seq: number, ...names: string[]): FactoryAsk => {
    const ask = reopened('repositories_changed', { opened_seq: seq });
    return { ...ask, proposal: { ...ask.proposal!, repositories: names.map(name => ({ resource_id: name, repo: 'mindsdb/' + name, base_branch: 'main' })) } };
  };

  it.each([['the person chose', true], ['the ask proposed', false]])('stay for each repository the work item still holds, on the pick %s', (_whose, own_pick) => {
    begin({ own_pick }).ended({ ok: false, refusal: refusal(failure('server'), failure('docs')) });
    const first = on(13, 'app', 'docs');
    followStarts([closedForEdit, first]);
    expect(stateOf(first)).toEqual({ kind: 'refused', refusal: refusal(failure('docs')) });
    expect(keptStartPick(first)).toBe(own_pick ? PICK : null);
    const second = on(14, 'app');
    followStarts([second]);
    expect(stateOf(second)).toEqual({ kind: 'held', held: { by: 'removed' } });
    /* A later change of the list leaves the start one to try again. */
    const third = on(15, 'app', 'web');
    followStarts([third]);
    expect(stateOf(third)).toEqual({ kind: 'held', held: { by: 'removed' } });
  });

  it('leave with any other newer opening', () => {
    begin({ own_pick: false }).ended({ ok: false, refusal: refusal(failure('server')) });
    followStarts([{ ...on(13, 'server'), launch_failure_reason: 'work_kind_changed' }]);
    expect(stateOf(on(13, 'server'))).toBeNull();
  });
});

describe('a refusal desktop main still held after a reload', () => {
  it('comes back for its opening, and replaces no record the ask has', () => {
    restoreRefusedStart(next(), HELD);
    expect(stateOf()).toEqual({ kind: 'refused', refusal: REFUSAL });
    expect(keptStartPick(next())).toBeNull();
    const run = begin();
    restoreRefusedStart(next(), HELD);
    expect(stateOf()?.kind).toBe('running');
    run.held({ by: 'not_sent' });
    restoreRefusedStart(next(), HELD);
    expect(stateOf()).toEqual({ kind: 'held', held: { by: 'not_sent' } });
  });

  it('comes back on the pick its start had, in place of the answer that the start already ran', () => {
    begin({ own_pick: false }).ended({ ok: false, refusal: { code: 'launch_running' } });
    restoreRefusedStart(next(), { ...HELD, pick: { ...PICK, ask_first: true } });
    expect(stateOf()).toEqual({ kind: 'refused', refusal: REFUSAL });
    expect(keptStartPick(next())).toEqual(PICK);
  });

  it('follows the ask to its next opening after a change of the repositories, as a refusal the window kept does', () => {
    const failed = (id: string) => ({ resource_id: id, repo: 'mindsdb/' + id, git: 'fatal' });
    const held: HeldBranch = { ...HELD, refusal: { error: 'git_failed', failures: [failed('r1'), failed('r2')] } };
    const left = reopened('repositories_changed', { proposal: { ...next().proposal!, repositories: [{ resource_id: 'r2', base_branch: 'main' }] } as FactoryAsk['proposal'] });
    restoreRefusedStart({ ...left, launch_failure_reason: 'spawn_failed' }, held);
    expect(startRecordOf(left)).toBeNull();
    restoreRefusedStart(left, held);
    expect(stateOf(left)).toEqual({ kind: 'refused', refusal: { code: 'branch_refused', refusal: { error: 'git_failed', failures: [failed('r2')] } } });
  });

  it('is forgotten only while it says that the start already ran', () => {
    begin().ended({ ok: false, refusal: { code: 'launch_running' } });
    forgetStartElsewhere('next');
    expect(stateOf()).toBeNull();
    begin().ended({ ok: false, refusal: REFUSAL });
    forgetStartElsewhere('next');
    expect(stateOf()?.kind).toBe('refused');
  });
});

describe('a start desktop main runs for a window that reloaded', () => {
  const RUNS = { kind: 'refused', refusal: { code: 'launch_running' }, since: expect.any(Number) };

  it('reads as running on the hand-off, and takes the place of no record the ask has', () => {
    keepStartElsewhere(next());
    expect(stateOf()).toEqual(RUNS);
    expect(keptStartPick(next())).toBeNull();
    forgetStartRecords();
    begin().held({ by: 'read_failed' });
    keepStartElsewhere(next());
    expect(stateOf()).toEqual({ kind: 'held', held: { by: 'read_failed' } });
  });

  it('is kept for no ask that is no hand-off', () => {
    keepStartElsewhere(next({ handoff: null }));
    expect(startRecordOf(next())).toBeNull();
  });

  it('goes on after its go closed the ask, until it is forgotten', () => {
    keepStartElsewhere(next());
    followStarts([next({ state: 'answered', decision: 'start' })]);
    expect(stateOf()).toEqual(RUNS);
    followStarts([]);
    expect(stateOf()).toEqual(RUNS);
    forgetStartElsewhere('next');
    expect(stateOf()).toBeNull();
  });
});
