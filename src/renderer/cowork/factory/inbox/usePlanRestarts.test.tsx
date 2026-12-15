import { renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { agent } from './inboxFixtures';
import type { InboxAgent } from './inboxModel';
import { planRestartRequest, usePlanRestarts } from './usePlanRestarts';

const restartForPlan = vi.hoisted(() => vi.fn());
vi.mock('../../../platform/host', async importActual => ({
  ...await importActual<typeof import('../../../platform/host')>(),
  factoryLaunch: { restartForPlan },
}));
vi.mock('../../../../shared/diagnostics', () => ({ diagnostic: vi.fn() }));

afterEach(() => { vi.resetAllMocks(); });

const BUILD = '9e4a6b1c-2d3e-4f50-8a61-7b8c9d0e1f23';
const DEBUG = '1b2c3d4e-5f60-4a71-8b82-9c0d1e2f3a45';
const held = (sessionId: string, launchSeq: number | null, fields: Partial<InboxAgent> = {}) =>
  agent(sessionId, null, { plan_go_held: true, launch_seq: launchSeq, ...fields });
const settle = () => new Promise(resolve => { setTimeout(resolve, 0); });

describe("the window's plan restarts", () => {
  it('asks desktop main once per agent and launch across renders, and again for a new launch', async () => {
    restartForPlan.mockResolvedValue({ kind: 'restarted' });
    const view = renderHook(({ agents }) => usePlanRestarts(agents, true), { initialProps: { agents: [held(BUILD, 41), held(DEBUG, 41)] } });
    view.rerender({ agents: [held(BUILD, 41), held(DEBUG, 41)] });
    view.rerender({ agents: [held(BUILD, 41, { state: 'idle' }), held(DEBUG, 41)] });
    await settle();
    expect(restartForPlan.mock.calls).toEqual([[{ sessionId: BUILD, launchSeq: 41 }], [{ sessionId: DEBUG, launchSeq: 41 }]]);
    /* The start again carried the go out: the row's flag is down on the new launch. */
    view.rerender({ agents: [held(BUILD, 44, { plan_go_held: false }), held(DEBUG, 41)] });
    await settle();
    expect(restartForPlan).toHaveBeenCalledTimes(2);
    /* A later plan's approval is held on that launch. */
    view.rerender({ agents: [held(BUILD, 44), held(DEBUG, 41)] });
    await settle();
    expect(restartForPlan).toHaveBeenCalledTimes(3);
    expect(restartForPlan).toHaveBeenLastCalledWith({ sessionId: BUILD, launchSeq: 44 });
  });

  it('asks for nothing without the flag, and nothing for a row that names no launch', async () => {
    renderHook(() => usePlanRestarts([agent(BUILD, null, { launch_seq: 41 }), held(DEBUG, null)], true));
    await settle();
    expect(restartForPlan).not.toHaveBeenCalled();
    expect(planRestartRequest(agent(BUILD, null, { launch_seq: 41 }))).toBeNull();
    expect(planRestartRequest(held(DEBUG, null))).toBeNull();
    expect(planRestartRequest(held(DEBUG, 7))).toEqual({ sessionId: DEBUG, launchSeq: 7 });
  });

  it('waits until the view of the store is live', async () => {
    restartForPlan.mockResolvedValue({ kind: 'restarted' });
    const agents = [held(BUILD, 41)];
    const view = renderHook(({ live }) => usePlanRestarts(agents, live), { initialProps: { live: false } });
    await settle();
    expect(restartForPlan).not.toHaveBeenCalled();
    view.rerender({ live: true });
    await vi.waitFor(() => expect(restartForPlan).toHaveBeenCalledExactlyOnceWith({ sessionId: BUILD, launchSeq: 41 }));
  });

  it.each([
    ['answered that it started nothing', async () => ({ kind: 'not_restarted', reason: 'not_found' })],
    ['failed', async () => { throw new Error('no handler'); }],
  ])("doesn't ask again for a launch whose restart %s", async (_name, answer) => {
    restartForPlan.mockImplementation(answer);
    const view = renderHook(({ agents }) => usePlanRestarts(agents, true), { initialProps: { agents: [held(BUILD, 41)] } });
    await settle();
    view.rerender({ agents: [held(BUILD, 41)] });
    await settle();
    expect(restartForPlan).toHaveBeenCalledOnce();
  });
});
