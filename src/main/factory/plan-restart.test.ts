import { describe, expect, it, vi } from 'vitest';
import { PLAN_GO_LINE, type HeldPlanGo } from '../../shared/factory-contract';
import type { ResumeResult } from '../../shared/factory-launch';
import { createPlanRestart, heldGoText, PLAN_RESTART_WAIT_MS, type OpenAsksWatch, type PlanRestartClock } from './plan-restart';

vi.mock('../../shared/diagnostics', () => ({ diagnostic: vi.fn() }));

const SESSION = '9e4a6b1c-2d3e-4f50-8a61-7b8c9d0e1f23';
const REQUEST = { sessionId: SESSION, askId: 'ask-plan', openedSeq: 7, note: null };
const GO: HeldPlanGo = { permission_mode: 'acceptEdits', line: PLAN_GO_LINE };

/* The notifier's open asks, which the test closes and reopens. */
function openAsks(open: Map<string, number> | null) {
  const listeners = new Set<() => void>();
  const watch: OpenAsksWatch = {
    isOpen: (askId, openedSeq) => (open ? open.get(askId) === openedSeq : null),
    onChange: (listener) => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
  return {
    watch,
    listeners,
    close(askId: string) {
      open?.delete(askId);
      for (const listener of [...listeners]) listener();
    },
    change() {
      for (const listener of [...listeners]) listener();
    },
  };
}

/* A clock whose timers run only when the test says the time passed. */
function manualClock() {
  const timers = new Map<number, { at: number; callback: () => void }>();
  let now = 0;
  let next = 1;
  const clock: PlanRestartClock = {
    setTimeout: (callback, ms) => {
      const id = next++;
      timers.set(id, { at: now + ms, callback });
      return id;
    },
    clearTimeout: (timer) => { timers.delete(timer as number); },
  };
  return {
    clock,
    timers,
    advance(ms: number) {
      now += ms;
      for (const [id, timer] of [...timers]) {
        if (timer.at > now) continue;
        timers.delete(id);
        timer.callback();
      }
    },
  };
}

function setup(open: Map<string, number> | null = new Map([['ask-plan', 7]]), restartResult: ResumeResult = { ok: true }) {
  const asks = openAsks(open);
  const time = manualClock();
  const restart = vi.fn<(sessionId: string) => Promise<ResumeResult>>(async () => restartResult);
  const type = vi.fn<(sessionId: string, launchSeq: number, text: string) => Promise<boolean>>(async () => true);
  const planRestart = createPlanRestart({ asks: () => asks.watch, restart, typeWhenReady: type, clock: time.clock });
  return { asks, time, restart, type, planRestart };
}

const flush = () => new Promise<void>(resolve => { setTimeout(resolve, 0); });

describe('the restart of an agent whose plan approval saved new picks', () => {
  it("doesn't end the agent while the plan's ask is open, and restarts it once the ask closes", async () => {
    const { asks, time, restart, planRestart } = setup();
    const outcome = planRestart.request(REQUEST);
    await flush();
    asks.change();
    time.advance(PLAN_RESTART_WAIT_MS - 1);
    await flush();
    expect(restart).not.toHaveBeenCalled();
    asks.close('ask-plan');
    await expect(outcome).resolves.toEqual({ kind: 'restarted' });
    expect(restart).toHaveBeenCalledExactlyOnceWith(SESSION);
    expect(asks.listeners.size).toBe(0);
    expect(time.timers.size).toBe(0);
  });

  it('restarts at once when the ask already closed', async () => {
    const { restart, planRestart } = setup(new Map());
    await expect(planRestart.request(REQUEST)).resolves.toEqual({ kind: 'restarted' });
    expect(restart).toHaveBeenCalledOnce();
  });

  it('reads the ask reopened under another opening as closed', async () => {
    const { restart, planRestart } = setup(new Map([['ask-plan', 8]]));
    await expect(planRestart.request(REQUEST)).resolves.toEqual({ kind: 'restarted' });
    expect(restart).toHaveBeenCalledOnce();
  });

  it('gives up after the wait while the ask stays open, and leaves the agent as it is', async () => {
    const { asks, time, restart, type, planRestart } = setup();
    const outcome = planRestart.request({ ...REQUEST, note: 'Run the migration first.' });
    await flush();
    time.advance(PLAN_RESTART_WAIT_MS);
    await expect(outcome).resolves.toEqual({ kind: 'still_open' });
    expect(restart).not.toHaveBeenCalled();
    expect(asks.listeners.size).toBe(0);
    /* The dropped note never types on a later start. */
    await planRestart.heldGoStarted({ sessionId: SESSION, launchSeq: 43, go: GO });
    expect(type).toHaveBeenCalledExactlyOnceWith(SESSION, 43, PLAN_GO_LINE);
  });

  it('waits the whole time while main holds no snapshot of the open asks', async () => {
    const { time, restart, planRestart } = setup(null);
    const outcome = planRestart.request(REQUEST);
    await flush();
    time.advance(PLAN_RESTART_WAIT_MS);
    await expect(outcome).resolves.toEqual({ kind: 'still_open' });
    expect(restart).not.toHaveBeenCalled();
  });

  it('answers the relaunch refusal and drops the note', async () => {
    const { type, planRestart } = setup(new Map(), { ok: false, reason: 'running' });
    await expect(planRestart.request({ ...REQUEST, note: 'Keep the old API.' })).resolves.toEqual({ kind: 'not_restarted', reason: 'running' });
    await planRestart.heldGoStarted({ sessionId: SESSION, launchSeq: 43, go: GO });
    expect(type).toHaveBeenCalledExactlyOnceWith(SESSION, 43, PLAN_GO_LINE);
  });
});

describe("a held plan's go after the start again", () => {
  it("types the go's line into the new launch once its hooks are ready, then the approval's note after a blank line", async () => {
    const { type, planRestart } = setup(new Map());
    await planRestart.request({ ...REQUEST, note: 'Run the migration first.' });
    await planRestart.heldGoStarted({ sessionId: SESSION, launchSeq: 43, go: GO });
    expect(type).toHaveBeenCalledExactlyOnceWith(SESSION, 43, `${PLAN_GO_LINE}\n\nRun the migration first.`);
  });

  it('types each launch once, and the line alone on a restore that holds no note', async () => {
    const { type, planRestart } = setup();
    await planRestart.heldGoStarted({ sessionId: SESSION, launchSeq: 43, go: GO });
    await planRestart.heldGoStarted({ sessionId: SESSION, launchSeq: 43, go: GO });
    expect(type).toHaveBeenCalledExactlyOnceWith(SESSION, 43, PLAN_GO_LINE);
  });

  it("doesn't type the line again after a typing that didn't land", async () => {
    const { type, planRestart } = setup();
    type.mockResolvedValueOnce(false);
    await planRestart.heldGoStarted({ sessionId: SESSION, launchSeq: 43, go: GO });
    await planRestart.heldGoStarted({ sessionId: SESSION, launchSeq: 43, go: GO });
    expect(type).toHaveBeenCalledOnce();
    /* The next launch with a held go is another start, which types its own line. */
    await planRestart.heldGoStarted({ sessionId: SESSION, launchSeq: 44, go: GO });
    expect(type).toHaveBeenLastCalledWith(SESSION, 44, PLAN_GO_LINE);
  });

  it('joins the note after a blank line, and leaves the line alone with none', () => {
    expect(heldGoText(GO, null)).toBe(PLAN_GO_LINE);
    expect(heldGoText(GO, '')).toBe(PLAN_GO_LINE);
    expect(heldGoText(GO, 'Split it.')).toBe(`${PLAN_GO_LINE}\n\nSplit it.`);
  });
});
