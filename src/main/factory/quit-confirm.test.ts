import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BrowserWindow, IpcMainInvokeEvent } from 'electron';

import type { QuitAsk, QuitAskAgent, QuitAskAgents } from '../../shared/factory-launch';
import { IPC } from '../../shared/ipc-channels';
import { createQuitConfirm, QUIT_ASK_TIMEOUT_MS, SYSTEM_SHUTDOWN_QUIT_WINDOW_MS, type QuitConfirmDeps } from './quit-confirm';

const AGENTS: QuitAskAgent[] = [
  { flowAgent: 'build', name: 'Build', workItemTitle: 'Add export to CSV', projectLabel: null },
  { flowAgent: 'coordinator', name: 'Coordinator', workItemTitle: null, projectLabel: 'engineering' },
];
const LISTED: QuitAskAgents = { agents: AGENTS, stoppedCount: 0, kept: null };

type Answer = (event: Pick<IpcMainInvokeEvent, 'senderFrame'>, id: unknown, quit?: unknown) => void;

/* A main window, the IPC handlers for the window's shown and answer calls,
   and every dependency, each one a switch a test flips. */
function harness(overrides: Partial<QuitConfirmDeps> = {}) {
  const topFrame = { name: 'top' };
  const sent: QuitAsk[] = [];
  const closed: string[] = [];
  const state = { quitting: false, signalled: false, installing: false, agentsRunning: true, crashed: false, now: 1_000 };
  const window = {
    isDestroyed: () => false,
    webContents: {
      mainFrame: topFrame,
      isCrashed: () => state.crashed,
      send: vi.fn((channel: string, value: unknown) => {
        if (channel === IPC.FACTORY_QUIT_ASK) sent.push(value as QuitAsk);
        if (channel === IPC.FACTORY_QUIT_ASK_CLOSED) closed.push(value as string);
      }),
    },
  } as unknown as BrowserWindow;
  const handlers = new Map<string, Answer>();
  let ids = 0;
  const deps: QuitConfirmDeps = {
    ipc: { handle: vi.fn((channel: string, handler: Answer) => { handlers.set(channel, handler); }) as never },
    window: () => window,
    quitting: () => state.quitting,
    signalled: () => state.signalled,
    installing: () => state.installing,
    agentsRunning: () => state.agentsRunning,
    askAgents: vi.fn(async () => LISTED),
    show: vi.fn(),
    quit: vi.fn(),
    newId: () => `ask-${++ids}`,
    now: () => state.now,
    ...overrides,
  };
  const confirm = createQuitConfirm(deps);
  const event = () => ({ preventDefault: vi.fn() });
  const answer = (id: unknown, quit: unknown, frame: object = topFrame) =>
    handlers.get(IPC.FACTORY_QUIT_ANSWER)?.({ senderFrame: frame } as never, id, quit);
  const shown = (id: unknown, frame: object = topFrame) =>
    handlers.get(IPC.FACTORY_QUIT_ASK_SHOWN)?.({ senderFrame: frame } as never, id);
  return { confirm, deps, state, window, sent, closed, event, answer, shown };
}

/* Lets the ask read its agents and push the question. */
async function settle(): Promise<void> {
  for (let i = 0; i < 5; i += 1) await Promise.resolve();
}

afterEach(() => {
  vi.useRealTimers();
});

describe('createQuitConfirm', () => {
  it('holds the quit, shows the window, and asks with every running agent', async () => {
    const h = harness();
    const quitEvent = h.event();

    expect(h.confirm.intercept(quitEvent)).toBe(true);
    await settle();

    expect(quitEvent.preventDefault).toHaveBeenCalledTimes(1);
    expect(h.deps.show).toHaveBeenCalledTimes(1);
    expect(h.sent).toEqual([{ id: 'ask-1', agents: AGENTS, stoppedCount: 0, kept: null }]);
    expect(h.deps.quit).not.toHaveBeenCalled();
  });

  /* Every running agent is Stopped: the window still asks, and says none comes back. */
  it('asks when only stopped agents run', async () => {
    const h = harness({ askAgents: vi.fn(async () => ({ agents: [], stoppedCount: 2, kept: null })) });
    expect(h.confirm.intercept(h.event())).toBe(true);
    await settle();
    expect(h.sent).toEqual([{ id: 'ask-1', agents: [], stoppedCount: 2, kept: null }]);
    expect(h.deps.quit).not.toHaveBeenCalled();
  });

  it('quits on Quit, and lets that quit through without asking again', async () => {
    const h = harness();
    h.confirm.intercept(h.event());
    await settle();

    h.answer('ask-1', true);
    await settle();

    expect(h.deps.quit).toHaveBeenCalledTimes(1);
    const second = h.event();
    expect(h.confirm.intercept(second)).toBe(false);
    expect(second.preventDefault).not.toHaveBeenCalled();
  });

  it('changes nothing on Cancel, and asks again at the next quit', async () => {
    const h = harness();
    h.confirm.intercept(h.event());
    await settle();

    h.answer('ask-1', false);
    await settle();

    expect(h.deps.quit).not.toHaveBeenCalled();
    expect(h.confirm.intercept(h.event())).toBe(true);
    await settle();
    expect(h.sent.map((ask) => ask.id)).toEqual(['ask-1', 'ask-2']);
  });

  it('quits when the window does not say it drew the dialog within the timeout', async () => {
    vi.useFakeTimers();
    const h = harness();
    h.confirm.intercept(h.event());
    await settle();

    vi.advanceTimersByTime(QUIT_ASK_TIMEOUT_MS - 1);
    await settle();
    expect(h.deps.quit).not.toHaveBeenCalled();

    vi.advanceTimersByTime(1);
    await settle();
    expect(h.deps.quit).toHaveBeenCalledTimes(1);
  });

  it('withdraws the dialog once the ask is over, so one the timeout left drawn closes', async () => {
    vi.useFakeTimers();
    const h = harness();
    h.confirm.intercept(h.event());
    await settle();
    expect(h.closed).toEqual([]);

    vi.advanceTimersByTime(QUIT_ASK_TIMEOUT_MS);
    await settle();
    expect(h.closed).toEqual(['ask-1']);
    expect(h.deps.quit).toHaveBeenCalledTimes(1);
  });

  it('waits for Quit or Cancel, however long the user reads, once the window says it drew the dialog', async () => {
    vi.useFakeTimers();
    const h = harness();
    h.confirm.intercept(h.event());
    await settle();

    h.shown('ask-1');
    vi.advanceTimersByTime(10 * QUIT_ASK_TIMEOUT_MS);
    await settle();
    expect(h.deps.quit).not.toHaveBeenCalled();
    expect(h.closed).toEqual([]);

    h.answer('ask-1', false);
    await settle();
    expect(h.deps.quit).not.toHaveBeenCalled();
    expect(h.closed).toEqual(['ask-1']);
  });

  it('ignores a shown call from another frame, or for another ask, and quits at the timeout', async () => {
    vi.useFakeTimers();
    const h = harness();
    h.confirm.intercept(h.event());
    await settle();

    h.shown('ask-1', { name: 'subframe' });
    h.shown('ask-0');
    vi.advanceTimersByTime(QUIT_ASK_TIMEOUT_MS);
    await settle();
    expect(h.deps.quit).toHaveBeenCalledTimes(1);
  });

  it('quits at once without asking when the window has crashed', async () => {
    const h = harness();
    h.state.crashed = true;

    expect(h.confirm.intercept(h.event())).toBe(true);
    await settle();

    expect(h.sent).toEqual([]);
    expect(h.deps.quit).toHaveBeenCalledTimes(1);
  });

  it('quits at once at the next quit when the window crashed after it drew the dialog', async () => {
    vi.useFakeTimers();
    const h = harness();
    h.confirm.intercept(h.event());
    await settle();
    h.shown('ask-1');
    h.state.crashed = true;

    expect(h.confirm.intercept(h.event())).toBe(true);
    await settle();

    expect(h.deps.quit).toHaveBeenCalledTimes(1);
    expect(h.sent).toHaveLength(1);
    expect(h.closed).toEqual([]);
  });

  it('withdraws an ask the window answered, by its id', async () => {
    const h = harness();
    h.confirm.intercept(h.event());
    await settle();
    h.answer('ask-1', false);
    await settle();
    expect(h.closed).toEqual(['ask-1']);
    h.confirm.intercept(h.event());
    await settle();
    h.answer('ask-2', true);
    await settle();
    expect(h.closed).toEqual(['ask-1', 'ask-2']);
  });

  /* A window that reloaded since it drew the dialog lost it: the same ask
     reaches it again, and waits again for it to say it drew the dialog. */
  it('asks once when a second quit arrives while it asks, showing the window and pushing the same ask again', async () => {
    vi.useFakeTimers();
    const h = harness();
    h.confirm.intercept(h.event());
    await settle();
    h.shown('ask-1');
    expect(h.deps.show).toHaveBeenCalledTimes(1);

    const second = h.event();
    expect(h.confirm.intercept(second)).toBe(true);
    await settle();

    expect(second.preventDefault).toHaveBeenCalledTimes(1);
    expect(h.deps.show).toHaveBeenCalledTimes(2);
    expect(h.sent.map((ask) => ask.id)).toEqual(['ask-1', 'ask-1']);
    expect(h.deps.askAgents).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(QUIT_ASK_TIMEOUT_MS - 1);
    h.shown('ask-1');
    vi.advanceTimersByTime(10 * QUIT_ASK_TIMEOUT_MS);
    await settle();
    expect(h.deps.quit).not.toHaveBeenCalled();
  });

  /* A macOS restart after the dialog showed: the system's quit goes on, and
     the question it never answered does not hold it. */
  it('lets a quit through while it asks once the system is shutting down', async () => {
    const h = harness();
    h.confirm.intercept(h.event());
    await settle();

    h.confirm.systemShuttingDown();
    const system = h.event();
    expect(h.confirm.intercept(system)).toBe(false);
    expect(system.preventDefault).not.toHaveBeenCalled();
    expect(h.sent).toHaveLength(1);
  });

  it.each<[string, (h: ReturnType<typeof harness>) => void]>([
    ['a signal started the quit', (h) => { h.state.signalled = true; }],
    ['the system is restarting, shutting down or logging out', (h) => { h.confirm.systemShuttingDown(); }],
    ['a shell update install quits the app', (h) => { h.state.installing = true; }],
    ['no hosted agent runs', (h) => { h.state.agentsRunning = false; }],
    ['the app is already quitting', (h) => { h.state.quitting = true; }],
  ])('lets the quit through without asking when %s', async (_name, arrange) => {
    const h = harness();
    arrange(h);
    const quitEvent = h.event();

    expect(h.confirm.intercept(quitEvent)).toBe(false);
    await settle();

    expect(quitEvent.preventDefault).not.toHaveBeenCalled();
    expect(h.sent).toEqual([]);
    expect(h.deps.show).not.toHaveBeenCalled();
  });

  /* Another app cancelled a restart or logout, and Cowork kept running. */
  it("asks again at a quit later than the window after the system's shutdown", async () => {
    const h = harness();
    h.confirm.systemShuttingDown();
    h.state.now += SYSTEM_SHUTDOWN_QUIT_WINDOW_MS - 1;
    expect(h.confirm.intercept(h.event())).toBe(false);

    h.state.now += 1;
    expect(h.confirm.intercept(h.event())).toBe(true);
    await settle();
    expect(h.sent).toEqual([{ id: 'ask-1', agents: AGENTS, stoppedCount: 0, kept: null }]);
  });

  it('lets the quit through when there is no main window', () => {
    const h = harness({ window: () => null });
    const quitEvent = h.event();

    expect(h.confirm.intercept(quitEvent)).toBe(false);
    expect(quitEvent.preventDefault).not.toHaveBeenCalled();
  });

  it('ignores an answer from another frame, or for another ask', async () => {
    const h = harness();
    h.confirm.intercept(h.event());
    await settle();

    h.answer('ask-1', true, { name: 'subframe' });
    h.answer('ask-0', true);
    h.answer('ask-1', 'yes');
    await settle();

    expect(h.deps.quit).not.toHaveBeenCalled();
    h.answer('ask-1', true);
    await settle();
    expect(h.deps.quit).toHaveBeenCalledTimes(1);
  });

  it('quits without asking when the agents stopped before the list was read', async () => {
    const h = harness({ askAgents: vi.fn(async () => ({ agents: [], stoppedCount: 0, kept: null })) });

    expect(h.confirm.intercept(h.event())).toBe(true);
    await settle();

    expect(h.sent).toEqual([]);
    expect(h.deps.quit).toHaveBeenCalledTimes(1);
  });

  it('quits without asking when the agent list cannot be read', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const h = harness({ askAgents: vi.fn(async () => { throw new Error('list failed'); }) });

    expect(h.confirm.intercept(h.event())).toBe(true);
    await settle();

    expect(h.sent).toEqual([]);
    expect(h.deps.quit).toHaveBeenCalledTimes(1);
  });
});
