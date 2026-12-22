import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ShellUpdateSnapshot } from './shell-update-state';

// The order of a shell install (ENG-3291): the sidecar must be stopped before
// the update is handed to electron-updater, and a restart that would end
// running turns is reported for confirmation instead of performed.

vi.mock('./credential-provisioning', () => ({
  loadBundledServerCredentials: vi.fn().mockResolvedValue({}),
}));
vi.mock('electron', () => ({
  app: { getPath: () => '/tmp/cowork-test-userdata', getVersion: () => '2.260928.1', isPackaged: true, once: vi.fn() },
  ipcMain: { handle: vi.fn() },
  BrowserWindow: class {},
}));
vi.mock('node:fs', async (importActual) => {
  const actual = await importActual<typeof import('node:fs')>();
  return {
    ...actual,
    default: actual,
    readFileSync: vi.fn(() => { throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' }); }),
    writeFileSync: vi.fn(),
    unlinkSync: vi.fn(),
  };
});
vi.mock('./analytics', () => ({ sendEvent: vi.fn() }));
vi.mock('./cowork-home', () => ({ buildKindStrict: () => 'prod' }));
vi.mock('../shared/shell-update-feed', () => ({
  resolveShellUpdateFeed: () => ({ channel: 'prod', url: 'https://feed.test/prod' }),
}));
vi.mock('./update-maintenance', () => ({
  withUpdateMaintenance: (fn: () => unknown) => Promise.resolve().then(fn),
}));

const order = vi.hoisted(() => ({ events: [] as string[] }));
const server = vi.hoisted(() => ({
  stopDelayMs: 5,
  running: true,
  /** A sidecar that died unasked and waits for its restart timer. */
  restartPending: false,
  stopServer: vi.fn(),
  startServer: vi.fn(async () => { order.events.push('start'); server.running = true; return { ok: true, port: 26866 }; }),
  forceReapServer: vi.fn(async () => { order.events.push('reap'); }),
}));
vi.mock('./server-process', () => ({
  SERVER_STOP_CEILING_MS: 8_500,
  withServerMaintenance: (fn: () => unknown) => Promise.resolve().then(fn),
  stopServer: server.stopServer,
  startServer: server.startServer,
  forceReapServer: server.forceReapServer,
  getServerOrigin: () => 'http://127.0.0.1:26866',
  isServerRunning: () => server.running,
  serverRestartPending: () => server.restartPending,
}));

const tasks = vi.hoisted(() => ({ count: vi.fn(async (): Promise<number | null> => 0) }));
vi.mock('./running-tasks', () => ({ countRunningTasks: tasks.count }));

// The install quits desktop main, which ends the shell in each of the user's
// terminal tabs, so it also counts the tabs that run a command.
const terminals = vi.hoisted(() => ({ jobs: vi.fn(async (): Promise<number> => 0) }));
vi.mock('./factory/user-terminal-wiring', () => ({ countUserTerminalJobs: terminals.jobs }));

// What the platform installer does after quitAndInstall() returned normally:
// true = the app began quitting, false = an error event arrived instead.
const launchOutcome = vi.hoisted(() => ({ next: Promise.resolve(true) as Promise<boolean> }));

const controller = vi.hoisted(() => {
  const listeners = new Set<(snapshot: ShellUpdateSnapshot) => void>();
  const state = {
    snapshot: {
      phase: 'ready-to-install',
      mode: 'auto',
      channel: 'prod',
      currentVersion: '2.260928.1',
      targetVersion: '2.261004.1',
    } as ShellUpdateSnapshot,
  };
  // The real transitions that matter here: begin freezes `ready-to-install`
  // into `installing`, a supersede is refused while frozen, launch hands over
  // or re-arms, abort re-arms.
  const launch = vi.fn(() => { order.events.push('quitAndInstall'); });
  return {
    state,
    launch,
    getSnapshot: () => state.snapshot,
    // As the real controller does: the current snapshot at once, then each change.
    subscribe: vi.fn((listener: (snapshot: ShellUpdateSnapshot) => void) => {
      listeners.add(listener);
      listener(state.snapshot);
      return () => { listeners.delete(listener); };
    }),
    publish: (snapshot: ShellUpdateSnapshot) => {
      state.snapshot = snapshot;
      listeners.forEach((listener) => listener(snapshot));
    },
    // A test's launched install still watches its phase; the next test starts clean.
    forgetListeners: () => { listeners.clear(); },
    check: vi.fn(async () => undefined),
    download: vi.fn(async () => undefined),
    beginInstall: vi.fn(() => {
      if (state.snapshot.phase !== 'ready-to-install') return false;
      state.snapshot = { ...state.snapshot, phase: 'installing' };
      order.events.push('begin-install');
      return true;
    }),
    supersede: (targetVersion: string) => {
      if (state.snapshot.phase !== 'ready-to-install') { order.events.push('supersede:refused'); return false; }
      state.snapshot = { ...state.snapshot, phase: 'downloading', targetVersion };
      order.events.push('supersede:accepted');
      return true;
    },
    // Mirrors the real controller: the launch resolves true once the app
    // begins quitting, false when the installer throws, reports an error
    // event, or never quits.
    launchInstall: vi.fn(async () => {
      if (state.snapshot.phase !== 'installing') return false;
      try { launch(); } catch (error) {
        state.snapshot = { ...state.snapshot, phase: 'ready-to-install', errorCode: 'update-request-failed', errorMessage: String(error) };
        order.events.push('abort');
        return false;
      }
      const outcome = await launchOutcome.next;
      if (!outcome) {
        state.snapshot = { ...state.snapshot, phase: 'ready-to-install', errorCode: 'update-request-failed' };
        order.events.push('abort');
      }
      return outcome;
    }),
    abortInstall: vi.fn(() => {
      state.snapshot = { ...state.snapshot, phase: 'ready-to-install', errorCode: 'update-request-failed' };
      order.events.push('abort');
    }),
    quitAndInstall: vi.fn(() => true),
    disable: vi.fn(),
  };
});
vi.mock('./shell-auto-updater', () => ({
  createDefaultElectronUpdaterAdapter: () => ({}),
  createShellAutoUpdater: () => controller,
}));

// The run marker an install removes, and puts back when the install does not go ahead.
const marker = vi.hoisted(() => ({ suspended: 0, resumed: 0 }));
vi.mock('./factory/close-marker', async (importActual) => ({
  ...(await importActual<typeof import('./factory/close-marker')>()),
  suspendCloseMarker: () => {
    marker.suspended += 1;
    return () => { marker.resumed += 1; };
  },
}));

import {
  configureShellAutoUpdate,
  installShellAutoUpdate,
  requestShellInstall,
} from './shell-auto-update-runtime';
import { registerQuitFlush, registerQuitHold } from './quit-flush';

// Stands in for the token store's pending writes. Silent unless a test turns
// it on, so the other order assertions stay as they are.
const flushProbe = { active: false };
registerQuitFlush(async () => {
  if (flushProbe.active) order.events.push('flush');
});
// Stands in for the scheduled token refresh.
registerQuitHold(() => {
  if (flushProbe.active) order.events.push('hold');
  return () => { if (flushProbe.active) order.events.push('resume'); };
});

beforeEach(() => {
  flushProbe.active = false;
  marker.suspended = 0;
  marker.resumed = 0;
  controller.forgetListeners();
  order.events.length = 0;
  controller.launch.mockReset();
  controller.launch.mockImplementation(() => { order.events.push('quitAndInstall'); });
  launchOutcome.next = Promise.resolve(true);
  controller.launchInstall.mockClear();
  controller.beginInstall.mockClear();
  server.running = true;
  server.restartPending = false;
  server.startServer.mockClear();
  tasks.count.mockClear();
  tasks.count.mockResolvedValue(0);
  terminals.jobs.mockClear();
  terminals.jobs.mockResolvedValue(0);
  server.stopServer.mockReset();
  server.stopServer.mockImplementation(() => new Promise<void>((resolve) => {
    order.events.push('stop:begin');
    // A stop cancels a restart that waits for its timer.
    server.restartPending = false;
    setTimeout(() => { order.events.push('stop:done'); server.running = false; resolve(); }, server.stopDelayMs);
  }));
  controller.state.snapshot = { ...controller.state.snapshot, phase: 'ready-to-install' };
  configureShellAutoUpdate({ enabled: true, getWindow: () => null, getMode: () => 'auto' });
});

describe('installShellAutoUpdate', () => {
  it('stops the sidecar and waits for it before handing the update to the installer', async () => {
    // Before the fix the shell exited first: on 6 October the turn's
    // Interrupted row landed 83 ms after launchd reported the shell gone.
    expect(await installShellAutoUpdate()).toBe(true);
    expect(order.events).toEqual(['begin-install', 'stop:begin', 'stop:done', 'quitAndInstall']);
  });

  it('flushes pending writes after the stop and before handing over to the installer', async () => {
    // macOS quits inside quitAndInstall before before-quit can drain, so a
    // rotated refresh token still queued for disk would be lost.
    flushProbe.active = true;
    expect(await installShellAutoUpdate()).toBe(true);
    expect(order.events).toEqual(['begin-install', 'stop:begin', 'stop:done', 'hold', 'flush', 'quitAndInstall']);
  });

  it('releases held writers when the installer does not quit the app', async () => {
    // A refresh held across the flush must run again in the app that stays open.
    flushProbe.active = true;
    launchOutcome.next = Promise.resolve(false);
    expect(await installShellAutoUpdate()).toBe(false);
    expect(order.events).toEqual(['begin-install', 'stop:begin', 'stop:done', 'hold', 'flush', 'quitAndInstall', 'abort', 'resume', 'start']);
  });

  it('does nothing when no update is ready', async () => {
    controller.state.snapshot = { ...controller.state.snapshot, phase: 'downloading' };
    expect(await installShellAutoUpdate()).toBe(false);
    expect(server.stopServer).not.toHaveBeenCalled();
    expect(controller.launchInstall).not.toHaveBeenCalled();
  });

  it('freezes the install before the stop, so a refresh cannot supersede it mid-stop', async () => {
    // Before the fix the phase stayed ready-to-install during the stop. A
    // background refresh that found a newer build moved it to downloading,
    // the install was then refused, and the window stayed open with its
    // backend stopped.
    server.stopServer.mockImplementation(() => new Promise<void>((resolve) => {
      order.events.push('stop:begin');
      controller.supersede('2.261007.1');
      setTimeout(() => { order.events.push('stop:done'); server.running = false; resolve(); }, server.stopDelayMs);
    }));
    expect(await installShellAutoUpdate()).toBe(true);
    expect(order.events).toEqual(['begin-install', 'stop:begin', 'supersede:refused', 'stop:done', 'quitAndInstall']);
    expect(server.startServer).not.toHaveBeenCalled();
  });

  it('restarts the sidecar and re-arms the install when the installer will not launch', async () => {
    controller.launch.mockImplementation(() => { throw new Error('installer launch failed'); });
    expect(await installShellAutoUpdate()).toBe(false);
    expect(order.events).toEqual(['begin-install', 'stop:begin', 'stop:done', 'abort', 'start']);
    expect(controller.state.snapshot).toMatchObject({ phase: 'ready-to-install', errorCode: 'update-request-failed' });
    expect(server.running).toBe(true);
  });

  it('restarts the sidecar when the installer reports an error event instead of quitting', async () => {
    // electron-updater's quitAndInstall() returns normally when install()
    // fails; the failure is an `error` event. Before the fix the runtime took
    // the normal return as success and left the sidecar stopped.
    launchOutcome.next = Promise.resolve(false);
    expect(await installShellAutoUpdate()).toBe(false);
    expect(order.events).toEqual(['begin-install', 'stop:begin', 'stop:done', 'quitAndInstall', 'abort', 'start']);
    expect(controller.state.snapshot.phase).toBe('ready-to-install');
    expect(server.running).toBe(true);
  });

  it('does not restart the sidecar once the app has begun quitting', async () => {
    launchOutcome.next = new Promise(resolve => setTimeout(() => resolve(true), 5));
    expect(await installShellAutoUpdate()).toBe(true);
    expect(server.startServer).not.toHaveBeenCalled();
    expect(controller.state.snapshot.phase).toBe('installing');
    expect(marker.resumed).toBe(0);
  });

  it('undoes the hand-off when the installer fails after the app began quitting', async () => {
    // Squirrel.Mac can fail after before-quit-for-update: the install goes
    // back to ready-to-install, and the app keeps running with no window.
    flushProbe.active = true;
    expect(await installShellAutoUpdate()).toBe(true);
    expect(order.events).toEqual(['begin-install', 'stop:begin', 'stop:done', 'hold', 'flush', 'quitAndInstall']);
    expect(marker).toEqual({ suspended: 1, resumed: 0 });

    controller.publish({ ...controller.state.snapshot, phase: 'ready-to-install', errorCode: 'update-request-failed' });
    await vi.waitFor(() => expect(server.startServer).toHaveBeenCalledTimes(1));
    expect(order.events).toEqual(['begin-install', 'stop:begin', 'stop:done', 'hold', 'flush', 'quitAndInstall', 'resume', 'start']);
    expect(marker).toEqual({ suspended: 1, resumed: 1 });

    // Once only: a later change to the install undoes nothing more.
    controller.publish({ ...controller.state.snapshot, phase: 'downloading' });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(server.startServer).toHaveBeenCalledTimes(1);
    expect(marker.resumed).toBe(1);
  });

  it('restarts the sidecar when the stop itself throws', async () => {
    server.stopServer.mockImplementation(async () => { order.events.push('stop:begin'); server.running = false; throw new Error('stop failed'); });
    expect(await installShellAutoUpdate()).toBe(false);
    expect(controller.abortInstall).toHaveBeenCalledTimes(1);
    expect(order.events).toEqual(['begin-install', 'stop:begin', 'abort', 'start']);
    expect(controller.state.snapshot.phase).toBe('ready-to-install');
  });

  it('does not start a sidecar that was not running before the install', async () => {
    server.running = false;
    controller.launch.mockImplementation(() => { throw new Error('installer launch failed'); });
    expect(await installShellAutoUpdate()).toBe(false);
    expect(server.startServer).not.toHaveBeenCalled();
  });

  it('starts the sidecar again after an aborted install when it was waiting for a restart', async () => {
    // The sidecar died unasked and its restart timer had not fired. The
    // install's stop cancels that restart, so the abort has to start it.
    server.running = false;
    server.restartPending = true;
    controller.launch.mockImplementation(() => { throw new Error('installer launch failed'); });
    expect(await installShellAutoUpdate()).toBe(false);
    expect(order.events).toEqual(['begin-install', 'stop:begin', 'stop:done', 'abort', 'start']);
    expect(server.startServer).toHaveBeenCalledTimes(1);
    expect(server.running).toBe(true);
  });
});

describe('requestShellInstall', () => {
  it('installs at once when no task is running and no terminal tab runs a command', async () => {
    expect(await requestShellInstall()).toBe(true);
    // Tasks are counted again inside maintenance; terminal tabs only up front.
    expect(tasks.count).toHaveBeenCalledTimes(2);
    expect(terminals.jobs).toHaveBeenCalledTimes(1);
    expect(order.events).toEqual(['begin-install', 'stop:begin', 'stop:done', 'quitAndInstall']);
  });

  it.each([1, null])('checks again inside maintenance when the count changes to %s', async (runningTasks) => {
    tasks.count.mockResolvedValueOnce(0).mockResolvedValueOnce(runningTasks);
    expect(await requestShellInstall()).toEqual({ confirm: true, runningTasks });
    expect(controller.beginInstall).not.toHaveBeenCalled();
    expect(server.stopServer).not.toHaveBeenCalled();
  });

  it('asks instead of installing while tasks run', async () => {
    tasks.count.mockResolvedValue(2);
    expect(await requestShellInstall()).toEqual({ confirm: true, runningTasks: 2, terminalJobs: 0 });
    expect(controller.launchInstall).not.toHaveBeenCalled();
    expect(server.stopServer).not.toHaveBeenCalled();
  });

  it('asks when the sidecar cannot say, rather than guessing nothing runs', async () => {
    tasks.count.mockResolvedValue(null);
    expect(await requestShellInstall()).toEqual({ confirm: true, runningTasks: null, terminalJobs: 0 });
    expect(controller.launchInstall).not.toHaveBeenCalled();
  });

  it('asks while a terminal tab runs a command, even with no task running', async () => {
    terminals.jobs.mockResolvedValue(1);
    expect(await requestShellInstall()).toEqual({ confirm: true, runningTasks: 0, terminalJobs: 1 });
    expect(controller.launchInstall).not.toHaveBeenCalled();
    expect(server.stopServer).not.toHaveBeenCalled();
  });

  it('reports both counts when tasks run and terminal tabs run commands', async () => {
    tasks.count.mockResolvedValue(2);
    terminals.jobs.mockResolvedValue(3);
    expect(await requestShellInstall()).toEqual({ confirm: true, runningTasks: 2, terminalJobs: 3 });
    expect(controller.launchInstall).not.toHaveBeenCalled();
  });

  it('reads both counts at once, so the question waits on the slower read alone', async () => {
    let releaseTasks!: (count: number) => void;
    tasks.count.mockImplementation(() => new Promise<number | null>((resolve) => { releaseTasks = resolve; }));
    terminals.jobs.mockResolvedValue(1);
    const request = requestShellInstall();
    await Promise.resolve();
    // The terminal count started while the sidecar read is still out.
    expect(terminals.jobs).toHaveBeenCalledTimes(1);
    releaseTasks(0);
    expect(await request).toEqual({ confirm: true, runningTasks: 0, terminalJobs: 1 });
  });

  it('installs without counting once the person has confirmed', async () => {
    tasks.count.mockResolvedValue(2);
    terminals.jobs.mockResolvedValue(1);
    expect(await requestShellInstall({ force: true })).toBe(true);
    expect(tasks.count).not.toHaveBeenCalled();
    expect(terminals.jobs).not.toHaveBeenCalled();
    expect(order.events).toEqual(['begin-install', 'stop:begin', 'stop:done', 'quitAndInstall']);
  });

  it('counts nothing when no update is ready to install', async () => {
    controller.state.snapshot = { ...controller.state.snapshot, phase: 'downloading' };
    terminals.jobs.mockResolvedValue(1);
    expect(await requestShellInstall()).toBe(false);
    expect(terminals.jobs).not.toHaveBeenCalled();
  });
});
