import { renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { agent } from './inboxFixtures';
import type { InboxAgent } from './inboxModel';
import { PICKS_RESTART_RETRY_MS, usePicksRestarts } from './usePicksRestarts';

const restartForPicks = vi.hoisted(() => vi.fn());
vi.mock('../../../platform/host', async importActual => ({
  ...await importActual<typeof import('../../../platform/host')>(),
  factoryLaunch: { restartForPicks },
}));
vi.mock('../../../../shared/diagnostics', () => ({ diagnostic: vi.fn() }));

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); vi.resetAllMocks(); });

const BUILD = '9e4a6b1c-2d3e-4f50-8a61-7b8c9d0e1f23';
const due = (launchSeq: number, fields: Partial<InboxAgent> = {}) =>
  agent(BUILD, null, { state: 'idle', launch_seq: launchSeq, picks_restart_due: true, runs_on: { model: 'claude-opus-5-5' }, ...fields });
const asked = (launchSeq: number) => [{ sessionId: BUILD, launchSeq, now: false }];
const mount = (agents: InboxAgent[], live = true) =>
  renderHook(({ rows, on }) => usePicksRestarts(rows, on), { initialProps: { rows: agents, on: live } });
const retry = () => vi.advanceTimersByTimeAsync(PICKS_RESTART_RETRY_MS);

describe("the window's restarts for saved picks", () => {
  it('asks once for a launch that is due, across renders, and again for a later launch', async () => {
    restartForPicks.mockResolvedValue({ kind: 'restarted' });
    const view = mount([due(41)]);
    view.rerender({ rows: [due(41)], on: true });
    await retry();
    view.rerender({ rows: [due(41)], on: true });
    await retry();
    expect(restartForPicks.mock.calls).toEqual([asked(41)]);
    view.rerender({ rows: [due(44)], on: true });
    await retry();
    expect(restartForPicks.mock.calls).toEqual([asked(41), asked(44)]);
  });

  it('asks for nothing while the row says no restart is due, names no launch, or the store is not live', async () => {
    const view = mount([due(41, { picks_restart_due: false }), agent('x', null, { launch_seq: null, picks_restart_due: true })]);
    await retry();
    view.rerender({ rows: [due(41)], on: false });
    await retry();
    expect(restartForPicks).not.toHaveBeenCalled();
    restartForPicks.mockResolvedValue({ kind: 'restarted' });
    view.rerender({ rows: [due(41)], on: true });
    expect(restartForPicks.mock.calls).toEqual([asked(41)]);
  });

  it('asks again while main holds the restart, with no change of the row, and stops once the row is no longer due', async () => {
    restartForPicks.mockResolvedValue({ kind: 'held', reason: 'unsent_text' });
    const view = mount([due(41)]);
    await retry();
    await retry();
    expect(restartForPicks).toHaveBeenCalledTimes(3);
    view.rerender({ rows: [due(41, { picks_restart_due: false })], on: true });
    await retry();
    await retry();
    expect(restartForPicks).toHaveBeenCalledTimes(3);
  });

  it('stops asking once unmounted', async () => {
    restartForPicks.mockResolvedValue({ kind: 'held', reason: 'terminal_busy' });
    const view = mount([due(41)]);
    await vi.advanceTimersByTimeAsync(0);
    view.unmount();
    await retry();
    expect(restartForPicks).toHaveBeenCalledOnce();
  });

  it('asks again after an answer that ended nothing, and never after one that ended the process', async () => {
    restartForPicks.mockResolvedValueOnce({ kind: 'not_restarted', reason: 'not_found', ended: false });
    restartForPicks.mockResolvedValueOnce({ kind: 'not_restarted', reason: 'unavailable', ended: true });
    mount([due(41)]);
    await retry();
    await retry();
    await retry();
    expect(restartForPicks).toHaveBeenCalledTimes(2);
  });
});
