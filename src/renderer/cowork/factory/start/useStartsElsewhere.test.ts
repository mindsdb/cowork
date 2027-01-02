import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { BranchRefusal } from '../../../../shared/factory-branch';
import type { QueuedStartChange } from '../../../../shared/factory-queued-start';
import type { FactoryAsk } from '../asks/types';
import { ask, queuedStart } from '../inbox/inboxFixtures';
import { beginStart, forgetStartRecords, startRecordOf } from './startRecord';
import { useStartsElsewhere } from './useStartsElsewhere';

const host = vi.hoisted(() => ({ heldSetup: vi.fn(), runningStarts: undefined as (() => Promise<readonly string[]>) | undefined,
  onQueuedStart: undefined as ((callback: (change: QueuedStartChange) => void) => () => void) | undefined }));
vi.mock('../../../platform/host', async importActual => ({ ...await importActual<typeof import('../../../platform/host')>(), factoryLaunch: host }));

const REFUSAL: BranchRefusal = { error: 'git_failed', failures: [{ resource_id: 'r1', repo: 'app', git: 'fatal: unable to access the remote' }] };
const next = (fields: Partial<FactoryAsk> = {}): FactoryAsk => ask('next', { kind: 'next_agent', work_item_id: 'w1', opened_seq: 12,
  handoff: { kind: 'next', flow_agent: 'start_work', report_written: true },
  proposal: { flow_agent: 'build', work_kind: 'feature', harness: 'claude_code', launch_mode: null, model: null, effort: null, ultracode: false,
    start_line: 'Build it.', proposed_by_session_id: null, proposed_by_name: null }, ...fields });
const RUNS = { kind: 'refused', refusal: { code: 'launch_running' }, since: expect.any(Number) };

/* Desktop main runs a start of 'next', which ends as the test says. */
function reload(first: FactoryAsk[]) {
  let end!: (held: unknown) => void;
  host.runningStarts = vi.fn(async () => ['next']);
  host.heldSetup.mockReturnValue(new Promise(resolve => { end = resolve; }));
  const view = renderHook(({ asks }) => useStartsElsewhere(asks), { initialProps: { asks: first } });
  return { ...view, end: (held: unknown) => act(async () => end(held)) };
}

beforeEach(() => {
  forgetStartRecords();
  host.heldSetup.mockReset().mockResolvedValue(null);
  host.runningStarts = undefined;
  host.onQueuedStart = undefined;
});

it('shows a start that runs in desktop main, once the window lists its ask, until it ends', async () => {
  const view = reload([]);
  await waitFor(() => expect(host.runningStarts).toHaveBeenCalledOnce());
  expect(startRecordOf(next())).toBeNull();
  view.rerender({ asks: [next()] });
  await waitFor(() => expect(startRecordOf(next())?.state).toEqual(RUNS));
  expect(host.heldSetup).toHaveBeenCalledExactlyOnceWith('next');
  await view.end(null);
  await waitFor(() => expect(startRecordOf(next())).toBeNull());
  view.rerender({ asks: [next()] });
  expect(startRecordOf(next())).toBeNull();
  expect(host.runningStarts).toHaveBeenCalledOnce();
});

it('shows one whose go closed the ask already', async () => {
  reload([next({ state: 'answered', decision: 'start' })]);
  await waitFor(() => expect(startRecordOf(next())?.state).toEqual(RUNS));
});

it('shows what Git said once that start failed', async () => {
  const view = reload([next()]);
  await waitFor(() => expect(startRecordOf(next())?.state).toEqual(RUNS));
  await view.end({ code: 'branch_refused', refusal: REFUSAL, openedSeq: 12 });
  await waitFor(() => expect(startRecordOf(next())?.state).toEqual({ kind: 'refused', refusal: { code: 'branch_refused', refusal: REFUSAL } }));
});

describe('a queued Start that desktop main runs', () => {
  const REFUSED = { code: 'setup_failed', output: 'npm ci failed', timedOut: false } as const;
  const queued = next({ queued_start: queuedStart({ waits_on: 'ready', holder: null }) });
  /* The window's list, and what desktop main pushes to it. */
  function follow(asks: FactoryAsk[]) {
    let push!: (change: QueuedStartChange) => void;
    const stop = vi.fn();
    host.onQueuedStart = callback => { push = callback; return stop; };
    const view = renderHook(props => useStartsElsewhere(props.asks), { initialProps: { asks } });
    return { ...view, stop, push: (change: QueuedStartChange) => act(async () => push(change)) };
  }

  it('shows as running from its begin to its end, and asks desktop main for no held setup meanwhile', async () => {
    const view = follow([queued]);
    await view.push({ askId: 'next', phase: 'began', refusal: null });
    expect(startRecordOf(queued)?.state).toEqual(RUNS);
    expect(host.heldSetup).not.toHaveBeenCalled();
    /* The go closes the ask while the start goes on. */
    const answered = next({ state: 'answered', decision: 'start' });
    view.rerender({ asks: [answered] });
    expect(startRecordOf(answered)?.state).toEqual(RUNS);
    await view.push({ askId: 'next', phase: 'ended', refusal: null });
    expect(startRecordOf(answered)).toBeNull();
    view.unmount();
    expect(view.stop).toHaveBeenCalledOnce();
  });

  it('shows why it started no agent once its go was recorded, as a click of the window does', async () => {
    const view = follow([queued]);
    await view.push({ askId: 'next', phase: 'began', refusal: null });
    await view.push({ askId: 'next', phase: 'ended', refusal: REFUSED });
    expect(startRecordOf(next())?.state).toEqual({ kind: 'refused', refusal: REFUSED });
  });

  it('keeps the pick of the click it queued once the go ended the queue and no agent started', async () => {
    const pick = { harness: 'claude_code', model: 'claude-haiku-5-5', effort: 'low', ultracode: false } as const;
    const clicked = next({ queued_start: queuedStart({ waits_on: 'ready', holder: null, click: { pick, start_line: null, warnings: [] } }) });
    const view = follow([clicked]);
    await view.push({ askId: 'next', phase: 'began', refusal: null });
    /* The start failed after its go, so the sidecar opened the ask again with no queue. */
    const reopened = next({ opened_seq: 20 });
    view.rerender({ asks: [reopened] });
    await view.push({ askId: 'next', phase: 'ended', refusal: REFUSED });
    expect(startRecordOf(reopened)).toMatchObject({ pick, own_pick: true, state: { kind: 'refused', refusal: REFUSED } });
  });

  it('keeps a start that this window runs on the same ask, whatever desktop main pushes', async () => {
    const view = follow([queued]);
    let run!: ReturnType<typeof beginStart>;
    act(() => { run = beginStart({ ask_id: 'next', opened_seq: 12, store_epoch: undefined, work_item_id: 'w1', agent: 'build', pick: { model: null, effort: null, ultracode: false }, own_pick: false }); });
    await view.push({ askId: 'next', phase: 'began', refusal: null });
    expect(startRecordOf(queued)?.state.kind).toBe('running');
    act(() => run?.ended());
  });
});

it('asks for nothing on a shell that can’t say which starts run', async () => {
  renderHook(() => useStartsElsewhere([next()]));
  await act(async () => {});
  expect(host.heldSetup).not.toHaveBeenCalled();
  expect(startRecordOf(next())).toBeNull();
});
