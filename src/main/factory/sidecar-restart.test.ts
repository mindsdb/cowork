import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { restartSidecarForAgents, SIDECAR_RESTART_WINDOW_MS, type SidecarRestartDeps } from './sidecar-restart';

function harness(overrides: Partial<SidecarRestartDeps> = {}) {
  const state = { quitting: false, agentsRunning: true, starting: false, running: false, startOk: true };
  const start = vi.fn(async () => {
    if (state.startOk) state.running = true;
    return { ok: state.startOk };
  });
  const exited = restartSidecarForAgents({
    quitting: () => state.quitting,
    agentsRunning: () => state.agentsRunning,
    starting: () => state.starting,
    running: () => state.running,
    start,
    now: () => Date.now(),
    ...overrides,
  });
  /* The sidecar dies on its own. */
  const die = () => { state.running = false; exited(); };
  return { state, start, die };
}

async function advance(ms: number): Promise<void> {
  await vi.advanceTimersByTimeAsync(ms);
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('restartSidecarForAgents', () => {
  it('starts the sidecar again one second after it dies while agents run', async () => {
    const h = harness();
    h.die();

    await advance(999);
    expect(h.start).not.toHaveBeenCalled();
    await advance(1);
    expect(h.start).toHaveBeenCalledTimes(1);
  });

  it('waits 1, 5 and then 15 seconds, and stops after three restarts in five minutes', async () => {
    const h = harness();

    h.die();
    await advance(1_000);
    h.die();
    await advance(4_999);
    expect(h.start).toHaveBeenCalledTimes(1);
    await advance(1);
    expect(h.start).toHaveBeenCalledTimes(2);
    h.die();
    await advance(14_999);
    expect(h.start).toHaveBeenCalledTimes(2);
    await advance(1);
    expect(h.start).toHaveBeenCalledTimes(3);

    h.die();
    await advance(60_000);
    expect(h.start).toHaveBeenCalledTimes(3);
  });

  it('restarts again once the earliest restart is five minutes old', async () => {
    const h = harness();
    for (const delay of [1_000, 5_000, 15_000]) {
      h.die();
      await advance(delay);
    }
    expect(h.start).toHaveBeenCalledTimes(3);

    await advance(SIDECAR_RESTART_WINDOW_MS);
    h.die();
    await advance(15_000);
    expect(h.start).toHaveBeenCalledTimes(4);
  });

  it('tries again after a start that fails, within the bound', async () => {
    const h = harness();
    h.state.startOk = false;
    h.die();

    await advance(1_000 + 5_000 + 15_000);
    expect(h.start).toHaveBeenCalledTimes(3);
    await advance(60_000);
    expect(h.start).toHaveBeenCalledTimes(3);
  });

  it.each<[string, (state: ReturnType<typeof harness>['state']) => void]>([
    ['no hosted agent runs', (state) => { state.agentsRunning = false; }],
    ['the app is quitting', (state) => { state.quitting = true; }],
    ['a start is already pending', (state) => { state.starting = true; }],
  ])('starts nothing when %s', async (_name, arrange) => {
    const h = harness();
    arrange(h.state);
    h.die();

    await advance(60_000);
    expect(h.start).not.toHaveBeenCalled();
  });

  it('starts nothing when the app began quitting during the delay', async () => {
    const h = harness();
    h.die();
    h.state.quitting = true;

    await advance(60_000);
    expect(h.start).not.toHaveBeenCalled();
  });

  it('starts nothing when something else started the sidecar during the delay', async () => {
    const h = harness();
    h.die();
    h.state.running = true;

    await advance(60_000);
    expect(h.start).not.toHaveBeenCalled();
  });

  it('schedules one start for exits that arrive together', async () => {
    const h = harness();
    h.die();
    h.die();

    await advance(60_000);
    expect(h.start).toHaveBeenCalledTimes(1);
  });
});
