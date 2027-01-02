import { EventEmitter } from 'events';
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import { installQuitSignalHandlers, keepAppThroughSessionEnd, QUIT_SIGNALS, quitSignalled, resetQuitSignalsForTests, SESSION_END_WAIT_MS } from './quit-signals';

function fakeProcess() {
  const emitter = new EventEmitter();
  return emitter as EventEmitter & Pick<NodeJS.Process, 'on'>;
}

function fakeApp() {
  let ready!: () => void;
  const whenReadyPromise = new Promise<void>((resolve) => { ready = resolve; });
  return { whenReady: () => whenReadyPromise, quit: vi.fn(), ready };
}

describe('installQuitSignalHandlers', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    resetQuitSignalsForTests();
  });

  it.each(QUIT_SIGNALS)('quits on %s and logs which signal', async (signal) => {
    const proc = fakeProcess();
    const app = fakeApp();
    vi.stubEnv('LOG_LEVEL', 'INFO');
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const installed = installQuitSignalHandlers(app, proc);
    app.ready();
    await installed;

    proc.emit(signal);

    expect(app.quit).toHaveBeenCalledTimes(1);
    const entry = JSON.parse(String(log.mock.calls.at(-1)?.[0]));
    expect(entry).toMatchObject({ logger: 'main.quit-signals', event: 'quit_signal_received', exit_signal: signal });
  });

  // Regression: one Ctrl-C under `npm run dev` arrives as several SIGINTs. Each
  // extra quit() would let the app exit before the sidecar drain finished.
  it('quits only once when signals repeat', async () => {
    const proc = fakeProcess();
    const app = fakeApp();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const installed = installQuitSignalHandlers(app, proc);
    app.ready();
    await installed;

    proc.emit('SIGINT');
    proc.emit('SIGINT');
    proc.emit('SIGTERM');

    expect(app.quit).toHaveBeenCalledTimes(1);
  });

  // Electron's native signal handlers, installed during startup, replace any
  // registered before them. Ours must wait for ready so they are installed last.
  it('registers no handler until the app is ready', async () => {
    const proc = fakeProcess();
    const app = fakeApp();
    const installed = installQuitSignalHandlers(app, proc);
    await Promise.resolve();

    for (const signal of QUIT_SIGNALS) expect(proc.listenerCount(signal)).toBe(0);

    app.ready();
    await installed;
    for (const signal of QUIT_SIGNALS) expect(proc.listenerCount(signal)).toBe(1);
  });

  /* The quit dialog in before-quit lets a signal's quit go ahead without
     asking, because a signal does not come from the window. */
  it('reports a signal quit, and only once a signal arrived', async () => {
    const proc = fakeProcess();
    const app = fakeApp();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const installed = installQuitSignalHandlers(app, proc);
    app.ready();
    await installed;

    expect(quitSignalled()).toBe(false);
    proc.emit('SIGTERM');
    expect(quitSignalled()).toBe(true);
  });
});

describe('keepAppThroughSessionEnd', () => {
  const LIMIT_OFF = 'disable-gpu-process-crash-limit';
  function guarded(platform: NodeJS.Platform, launchedWith: string[] = []) {
    const emitter = new EventEmitter();
    const switches = new Set<string>(launchedWith);
    keepAppThroughSessionEnd({
      on: (event, listener) => emitter.on(event, listener),
      commandLine: { hasSwitch: (name) => switches.has(name), appendSwitch: (name) => { switches.add(name); }, removeSwitch: (name) => { switches.delete(name); } },
    }, platform);
    return { switches, gone: (type: string, reason: string) => emitter.emit('child-process-gone', {}, { type, reason }) };
  }

  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); resetQuitSignalsForTests(); });

  it('keeps the app running through a logout whose signal comes after the graphics process fails', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const proc = fakeProcess();
    const app = fakeApp();
    const installed = installQuitSignalHandlers(app, proc);
    app.ready();
    await installed;
    const { switches, gone } = guarded('linux');

    gone('GPU', 'launch-failed');
    expect([...switches]).toEqual([LIMIT_OFF]);
    proc.emit('SIGTERM');
    vi.advanceTimersByTime(SESSION_END_WAIT_MS);

    expect([...switches]).toEqual([LIMIT_OFF]);
  });

  it('puts the limit back when no signal follows, and turns it off again at the next failure', () => {
    const { switches, gone } = guarded('linux');
    gone('GPU', 'launch-failed');
    vi.advanceTimersByTime(SESSION_END_WAIT_MS);
    expect(switches.size).toBe(0);
    gone('GPU', 'launch-failed');
    expect([...switches]).toEqual([LIMIT_OFF]);
  });

  it('keeps the switch of someone who started the app with it', () => {
    const { switches, gone } = guarded('linux', [LIMIT_OFF]);
    gone('GPU', 'launch-failed');
    vi.advanceTimersByTime(SESSION_END_WAIT_MS);
    expect([...switches]).toEqual([LIMIT_OFF]);
  });

  it.each([['linux', 'GPU', 'crashed'], ['linux', 'Utility', 'launch-failed'], ['darwin', 'GPU', 'launch-failed'], ['win32', 'GPU', 'launch-failed']] as const)(
    'leaves the limit on for %s when %s reads %s', (platform, type, reason) => {
      const { switches, gone } = guarded(platform);
      gone(type, reason);
      expect(switches.size).toBe(0);
    });
});
