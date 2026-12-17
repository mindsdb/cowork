import { renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { diagnostic } from '../../../../shared/diagnostics';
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
/* The picks the row's plan_restart names, which each request carries. */
const PICKS = { effort: 'high', ultracode: false } as const;
const held = (sessionId: string, launchSeq: number | null, fields: Partial<InboxAgent> = {}) =>
  agent(sessionId, null, { plan_restart: PICKS, launch_seq: launchSeq, ...fields });
const asked = (sessionId: string, launchSeq: number) => ({ sessionId, launchSeq, ...PICKS });
const settle = () => new Promise(resolve => { setTimeout(resolve, 0); });

describe("the window's plan restarts", () => {
  it('asks desktop main once per agent and launch across renders, and again for a new launch', async () => {
    restartForPlan.mockResolvedValue({ kind: 'restarted' });
    const view = renderHook(({ agents }) => usePlanRestarts(agents, true), { initialProps: { agents: [held(BUILD, 41), held(DEBUG, 41)] } });
    view.rerender({ agents: [held(BUILD, 41), held(DEBUG, 41)] });
    view.rerender({ agents: [held(BUILD, 41, { state: 'idle' }), held(DEBUG, 41)] });
    await settle();
    expect(restartForPlan.mock.calls).toEqual([[asked(BUILD, 41)], [asked(DEBUG, 41)]]);
    /* The start again carried the go out: the row's picks are gone on the new launch. */
    view.rerender({ agents: [held(BUILD, 44, { plan_restart: null }), held(DEBUG, 41)] });
    await settle();
    expect(restartForPlan).toHaveBeenCalledTimes(2);
    /* A later plan's approval is held on that launch. */
    view.rerender({ agents: [held(BUILD, 44), held(DEBUG, 41)] });
    await settle();
    expect(restartForPlan).toHaveBeenCalledTimes(3);
    expect(restartForPlan).toHaveBeenLastCalledWith(asked(BUILD, 44));
  });

  it("asks for nothing without plan_restart, and nothing for a row that names no launch, and passes the row's picks on", async () => {
    renderHook(() => usePlanRestarts([agent(BUILD, null, { launch_seq: 41 }), held(DEBUG, null)], true));
    await settle();
    expect(restartForPlan).not.toHaveBeenCalled();
    expect(planRestartRequest(agent(BUILD, null, { launch_seq: 41 }))).toBeNull();
    expect(planRestartRequest(held(DEBUG, null))).toBeNull();
    expect(planRestartRequest(held(DEBUG, 7))).toEqual(asked(DEBUG, 7));
    expect(planRestartRequest(held(DEBUG, 7, { plan_restart: { effort: 'xhigh', ultracode: true } })))
      .toEqual({ sessionId: DEBUG, launchSeq: 7, effort: 'xhigh', ultracode: true });
  });

  it('waits until the view of the store is live', async () => {
    restartForPlan.mockResolvedValue({ kind: 'restarted' });
    const agents = [held(BUILD, 41)];
    const view = renderHook(({ live }) => usePlanRestarts(agents, live), { initialProps: { live: false } });
    await settle();
    expect(restartForPlan).not.toHaveBeenCalled();
    view.rerender({ live: true });
    await vi.waitFor(() => expect(restartForPlan).toHaveBeenCalledExactlyOnceWith(asked(BUILD, 41)));
  });

  /* Main ended the launch's process: no later render asks for it again. */
  it.each([
    ['restarted the agent', { kind: 'restarted' }],
    ['ended the process and then its relaunch refused', { kind: 'not_restarted', reason: 'not_resumable', ended: true }],
  ])("doesn't ask again for a launch whose restart %s", async (_name, outcome) => {
    restartForPlan.mockResolvedValue(outcome);
    const view = renderHook(({ agents }) => usePlanRestarts(agents, true), { initialProps: { agents: [held(BUILD, 41)] } });
    await settle();
    view.rerender({ agents: [held(BUILD, 41)] });
    await settle();
    expect(restartForPlan).toHaveBeenCalledOnce();
  });

  /* Main ended nothing, as before the launch's tab was ready, so a later
     render of the agent in another state asks again. */
  it.each([
    ['answered not_found and ended nothing', async () => ({ kind: 'not_restarted', reason: 'not_found', ended: false })],
    ['failed', async () => { throw new Error('no handler'); }],
  ])("asks again once the agent's state changes for a launch whose restart %s", async (_name, answer) => {
    restartForPlan.mockImplementationOnce(answer).mockResolvedValue({ kind: 'restarted' });
    const view = renderHook(({ agents }) => usePlanRestarts(agents, true), { initialProps: { agents: [held(BUILD, 41)] } });
    await settle();
    expect(restartForPlan).toHaveBeenCalledOnce();
    view.rerender({ agents: [held(BUILD, 41, { state: 'idle' })] });
    await settle();
    expect(restartForPlan.mock.calls).toEqual([[asked(BUILD, 41)], [asked(BUILD, 41)]]);
    /* That one restarted the agent: no render asks again, whatever the row says. */
    view.rerender({ agents: [held(BUILD, 41, { state: 'needs_you' })] });
    await settle();
    expect(restartForPlan).toHaveBeenCalledTimes(2);
  });

  /* Every snapshot read brings a new copy of each row, so only a change of
     the agent's state asks main again for a launch whose restart ended
     nothing. */
  it("asks nothing again at a read that brings the same row back, and asks again once the agent's state changes", async () => {
    restartForPlan.mockResolvedValue({ kind: 'not_restarted', reason: 'not_found', ended: false });
    const view = renderHook(({ agents }) => usePlanRestarts(agents, true), { initialProps: { agents: [held(BUILD, 41)] } });
    await settle();
    for (let read = 0; read < 3; read += 1) {
      view.rerender({ agents: [held(BUILD, 41)] });
      await settle();
    }
    expect(restartForPlan).toHaveBeenCalledOnce();
    view.rerender({ agents: [held(BUILD, 41, { state: 'idle' })] });
    await settle();
    expect(restartForPlan).toHaveBeenCalledTimes(2);
    /* The row stops holding the go, then holds it again: that is a change too. */
    view.rerender({ agents: [held(BUILD, 41, { state: 'idle', plan_restart: null })] });
    await settle();
    view.rerender({ agents: [held(BUILD, 41, { state: 'idle' })] });
    await settle();
    expect(restartForPlan).toHaveBeenCalledTimes(3);
  });

  /* Main logs a restart that ended nothing, and a launch's not_found once,
     so the window's asks again at each change of the agent's state log
     nothing more. */
  it.each([
    ['logs nothing in the window for a not_found that ended nothing, which main logs', { kind: 'not_restarted', reason: 'not_found', ended: false }, 0],
    ['logs once in the window for a restart that ended the process and then its relaunch refused',
      { kind: 'not_restarted', reason: 'not_resumable', ended: true }, 1],
  ])('%s', async (_name, outcome, logs) => {
    restartForPlan.mockResolvedValue(outcome);
    const view = renderHook(({ agents }) => usePlanRestarts(agents, true), { initialProps: { agents: [held(BUILD, 41)] } });
    await settle();
    view.rerender({ agents: [held(BUILD, 41, { state: 'idle' })] });
    await settle();
    const warnings = vi.mocked(diagnostic).mock.calls.filter(([, level, event]) => level === 'WARNING' && event === 'factory_plan_restart_not_done');
    expect(warnings).toHaveLength(logs);
  });

  /* Only the agent's state says main may now hold the launch's tab, so a
     read that changes another field of the row asks nothing again. */
  it("asks nothing again when only the row's last signal, mail or watch level changes", async () => {
    restartForPlan.mockResolvedValue({ kind: 'not_restarted', reason: 'not_found', ended: false });
    const view = renderHook(({ agents }) => usePlanRestarts(agents, true), { initialProps: { agents: [held(BUILD, 41)] } });
    await settle();
    for (const fields of [{ last_signal_at: '2026-12-15T15:00:00Z' }, { unread_mail: 2 }, { watch_level: 'partial' }]) {
      view.rerender({ agents: [held(BUILD, 41, fields)] });
      await settle();
    }
    expect(restartForPlan).toHaveBeenCalledOnce();
    view.rerender({ agents: [held(BUILD, 41, { state: 'idle' })] });
    await settle();
    expect(restartForPlan).toHaveBeenCalledTimes(2);
  });

  it('keeps one request in flight for a launch across renders', async () => {
    let finish!: (outcome: unknown) => void;
    restartForPlan.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; })).mockResolvedValue({ kind: 'restarted' });
    const view = renderHook(({ agents }) => usePlanRestarts(agents, true), { initialProps: { agents: [held(BUILD, 41)] } });
    view.rerender({ agents: [held(BUILD, 41)] });
    view.rerender({ agents: [held(BUILD, 41)] });
    await settle();
    expect(restartForPlan).toHaveBeenCalledOnce();
    finish({ kind: 'not_restarted', reason: 'not_found', ended: false });
    await settle();
    view.rerender({ agents: [held(BUILD, 41, { state: 'idle' })] });
    await settle();
    expect(restartForPlan).toHaveBeenCalledTimes(2);
  });
});
