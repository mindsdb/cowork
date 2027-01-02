import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import type { BranchRefusal } from '../../../../shared/factory-branch';
import type { FactoryAsk } from '../asks/types';
import { ask } from '../inbox/inboxFixtures';
import { forgetStartRecords, startRecordOf } from './startRecord';
import { useStartsElsewhere } from './useStartsElsewhere';

const host = vi.hoisted(() => ({ heldSetup: vi.fn(), runningStarts: undefined as (() => Promise<readonly string[]>) | undefined }));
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

it('asks for nothing on a shell that can’t say which starts run', async () => {
  renderHook(() => useStartsElsewhere([next()]));
  await act(async () => {});
  expect(host.heldSetup).not.toHaveBeenCalled();
  expect(startRecordOf(next())).toBeNull();
});
