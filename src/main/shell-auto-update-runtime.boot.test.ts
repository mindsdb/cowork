import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ShellUpdaterAdapter } from './shell-auto-updater';

// Drives the boot install (ENG-2764) through the real controller with a fake
// electron-updater and an in-memory evidence file. Each launch re-imports the
// runtime so its module state starts fresh, as it does in a new process.

const env = vi.hoisted(() => ({
  files: new Map<string, string>(),
  failWrites: false,
  version: '2.0.0',
  adapter: null as null | ShellUpdaterAdapter,
  // The sidecar as the boot install sees it: whether one runs, and how many
  // times the runtime started it again after an install did not proceed.
  serverRunning: false,
  serverStarts: 0,
  runningTasks: 0,
}));

vi.mock('electron', () => ({
  app: {
    getPath: () => '/userdata',
    getVersion: () => env.version,
    isPackaged: true,
    once: vi.fn(),
  },
  ipcMain: { handle: vi.fn() },
  BrowserWindow: class {},
}));

vi.mock('node:fs', () => {
  const enoent = () => Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
  const api = {
    readFileSync: (p: string) => {
      if (!env.files.has(p)) throw enoent();
      return env.files.get(p);
    },
    writeFileSync: (p: string, data: string) => {
      if (env.failWrites) throw new Error('EACCES');
      env.files.set(p, data);
    },
    unlinkSync: (p: string) => {
      if (!env.files.delete(p)) throw enoent();
    },
  };
  return { ...api, default: api };
});

vi.mock('./cowork-home', () => ({ buildKindStrict: () => 'prod' }));
vi.mock('../shared/shell-update-feed', () => ({
  resolveShellUpdateFeed: () => ({ channel: 'prod', url: 'https://feed.test' }),
}));
vi.mock('./analytics', () => ({ sendEvent: vi.fn() }));
vi.mock('./update-maintenance', () => ({ withUpdateMaintenance: (fn: () => unknown) => fn() }));
vi.mock('./server-process', () => ({
  SERVER_STOP_CEILING_MS: 8_500,
  withServerMaintenance: (fn: () => unknown) => fn(),
  // The boot install stops the sidecar before the hand-off and restores it if
  // the install does not proceed (ENG-3291). No sidecar runs here unless a
  // case says so.
  isServerRunning: () => env.serverRunning,
  // No sidecar here dies unasked, so none waits for a restart.
  serverRestartPending: () => false,
  stopServer: async () => { env.serverRunning = false; },
  forceReapServer: async () => undefined,
  startServer: async () => { env.serverRunning = true; env.serverStarts += 1; return { ok: true }; },
}));
vi.mock('./running-tasks', () => ({ countRunningTasks: async () => env.runningTasks }));
// The boot install counts no terminal tab, since none runs at launch. The
// mock keeps the real terminal wiring, and the Factory launch graph it loads,
// out of the import.
vi.mock('./factory/user-terminal-wiring', () => ({ countUserTerminalJobs: async () => 0 }));
vi.mock('./shell-auto-updater', async (importActual) => {
  const actual = await importActual<typeof import('./shell-auto-updater')>();
  return { ...actual, createDefaultElectronUpdaterAdapter: () => env.adapter };
});

const TARGET = '2.1.0';
const tick = (ms = 0) => new Promise(resolve => setTimeout(resolve, ms));

/** A fake updater that finds TARGET. `cached` replays it from disk with no
 *  progress, after a short validation delay, as electron-updater does. */
function fakeUpdater({ cached, hangCheck = false, gate, installQuits = false, installHangs = false }: {
  cached: boolean; hangCheck?: boolean; gate?: Promise<void>; installQuits?: boolean; installHangs?: boolean;
}) {
  const on: Record<string, (...args: any[]) => void> = {};
  const quitAndInstall = vi.fn(() => {
    // By default simulate an install that leaves the app running on the old
    // version (an installer error event); `installQuits` simulates the app
    // beginning to quit for the update; `installHangs` an installer that
    // neither quits nor errors.
    if (installHangs) return;
    setTimeout(() => (installQuits ? on.quit?.() : on.error?.(new Error('install did not quit'))), 0);
  });
  const adapter: ShellUpdaterAdapter = {
    onChecking: l => { on.checking = l; },
    onUpdateAvailable: l => { on.available = l; },
    onUpdateNotAvailable: l => { on.notAvailable = l; },
    onDownloadProgress: l => { on.progress = l; },
    onUpdateDownloaded: l => { on.downloaded = l; },
    onError: l => { on.error = l; },
    onQuitForUpdate: l => { on.quit = l; },
    checkForUpdates: () => (hangCheck
      ? new Promise<void>(() => undefined)
      : (gate ?? Promise.resolve()).then(() => on.available(TARGET))),
    downloadUpdate: async () => {
      if (!cached) {
        on.progress({ transferred: 1, total: 100, percent: 1, bytesPerSecond: 1 });
        return;
      }
      await tick(20);
      on.downloaded(TARGET);
    },
    quitAndInstall,
  };
  return { adapter, quitAndInstall };
}

/** The evidence an earlier launch leaves when it downloads TARGET and quits
 *  without installing it. */
function strandTarget() {
  env.files.set('/userdata/shell-update-target.json', JSON.stringify({
    targetVersion: TARGET, channel: 'prod', downloadedAt: new Date().toISOString(),
  }));
}

async function launch({ cached, hangCheck, gate, otaBootSettled }: {
  cached: boolean; hangCheck?: boolean; gate?: Promise<void>; otaBootSettled?: Promise<void>;
}) {
  const updater = fakeUpdater({ cached, hangCheck, gate });
  env.adapter = updater.adapter;
  vi.resetModules();
  const runtime = await import('./shell-auto-update-runtime');
  const snapshot = runtime.configureShellAutoUpdate({ enabled: true, getWindow: () => null, getMode: () => 'auto' });
  await runtime.startShellAutoUpdatePolling(Promise.resolve(), otaBootSettled);
  return { ...updater, runtime, snapshot };
}

const evidenceOnDisk = () => JSON.parse(env.files.get('/userdata/shell-update-target.json') ?? 'null');

describe('boot install of a stranded shell update (ENG-2764)', () => {
  beforeEach(() => {
    env.files.clear();
    env.failWrites = false;
    env.serverRunning = false;
    env.serverStarts = 0;
    env.runningTasks = 0;
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  it('waits for a cached download to finish validating, then installs it', async () => {
    strandTarget();
    const { quitAndInstall } = await launch({ cached: true });
    expect(quitAndInstall).toHaveBeenCalledTimes(1);
  });

  it('releases the gate within its budget when the installer neither quits nor errors, and restores the sidecar later', async () => {
    strandTarget();
    env.serverRunning = true;
    const updater = fakeUpdater({ cached: true, installHangs: true });
    env.adapter = updater.adapter;
    vi.resetModules();
    const runtime = await import('./shell-auto-update-runtime');
    runtime.configureShellAutoUpdate({
      enabled: true, getWindow: () => null, getMode: () => 'auto',
      timings: { bootInstallWindowMs: 150, installLaunchWindowMs: 400 },
    });
    const startedAt = Date.now();
    await runtime.startShellAutoUpdatePolling(Promise.resolve());
    // The gate let go inside the boot window, with the install still deciding.
    expect(Date.now() - startedAt).toBeLessThan(400);
    expect(updater.quitAndInstall).toHaveBeenCalledTimes(1);
    expect(runtime.getShellAutoUpdateSnapshot().phase).toBe('installing');
    expect(env.serverRunning).toBe(false);
    // The launch window then decides it in the background: re-armed, sidecar back.
    await tick(450);
    expect(runtime.getShellAutoUpdateSnapshot()).toMatchObject({ phase: 'ready-to-install', errorCode: 'update-request-failed' });
    expect(env.serverStarts).toBe(1);
    expect(env.serverRunning).toBe(true);
  });

  it('installs only after the OTA boot apply has settled', async () => {
    strandTarget();
    let otaDone!: () => void;
    const otaBootSettled = new Promise<void>(resolve => { otaDone = resolve; });
    const updater = fakeUpdater({ cached: true });
    env.adapter = updater.adapter;
    vi.resetModules();
    const runtime = await import('./shell-auto-update-runtime');
    runtime.configureShellAutoUpdate({ enabled: true, getWindow: () => null, getMode: () => 'auto' });
    const settled = runtime.startShellAutoUpdatePolling(Promise.resolve(), otaBootSettled);
    await tick(40); // the cached replay has answered ready-to-install by now
    expect(runtime.getShellAutoUpdateSnapshot().phase).toBe('ready-to-install');
    expect(updater.quitAndInstall).not.toHaveBeenCalled();
    otaDone();
    await settled;
    expect(updater.quitAndInstall).toHaveBeenCalledTimes(1);
  });

  it('leaves a failed Restart click to the banner instead of retrying it as a boot install', async () => {
    env.files.set('/userdata/shell-update-target.json', JSON.stringify({
      targetVersion: TARGET, channel: 'prod', downloadedAt: new Date().toISOString(), installSource: 'user',
    }));
    const first = await launch({ cached: true });
    expect(first.quitAndInstall).not.toHaveBeenCalled();
    expect(first.snapshot.lastInstall).toMatchObject({ applied: false, source: 'user' });
    // The re-found download keeps the record, so the launch after that does not install either.
    await tick(30);
    expect(evidenceOnDisk()).toMatchObject({ targetVersion: TARGET, installSource: 'user' });
    expect((await launch({ cached: true })).quitAndInstall).not.toHaveBeenCalled();
  });

  it('reports the relaunch verdict of a failed boot install once, not on every launch', async () => {
    strandTarget();
    await launch({ cached: true }); // boot install attempted, app stays on the old version
    const second = await launch({ cached: true });
    expect(second.snapshot.lastInstall).toMatchObject({ applied: false, source: 'boot' });
    await tick(30); // the cached replay rewrote the evidence at ready-to-install
    const third = await launch({ cached: true });
    expect(third.snapshot.phase).toBe('failed');
    expect(third.snapshot.lastInstall).toBeUndefined();
  });

  it('keeps stranded evidence on disk until the boot check answers', async () => {
    strandTarget();
    let open!: () => void;
    const gate = new Promise<void>(resolve => { open = resolve; });
    const updater = fakeUpdater({ cached: false, gate });
    env.adapter = updater.adapter;
    vi.resetModules();
    const runtime = await import('./shell-auto-update-runtime');
    runtime.configureShellAutoUpdate({ enabled: true, getWindow: () => null, getMode: () => 'auto' });
    const settled = runtime.startShellAutoUpdatePolling(Promise.resolve());
    await tick(10);
    expect(evidenceOnDisk()).toMatchObject({ targetVersion: TARGET }); // a crash here loses nothing
    open();
    await settled; // a fresh download answered, so the stale record is gone
    expect(evidenceOnDisk()).toBeNull();
    expect(updater.quitAndInstall).not.toHaveBeenCalled();
  });

  it('releases the gate at the first progress event and leaves a fresh download alone', async () => {
    strandTarget();
    const { quitAndInstall } = await launch({ cached: false });
    expect(quitAndInstall).not.toHaveBeenCalled();
  });

  it('does not retry a failed install on any later launch', async () => {
    strandTarget();
    expect((await launch({ cached: true })).quitAndInstall).toHaveBeenCalledTimes(1);
    expect((await launch({ cached: true })).quitAndInstall).not.toHaveBeenCalled();
    expect((await launch({ cached: true })).quitAndInstall).not.toHaveBeenCalled();
  });

  it('credits a Restart click after a failed boot install to the user, not the boot path', async () => {
    strandTarget();
    await launch({ cached: true }); // boot install attempted, app stays on the old version

    // Next launch: the marker blocks another boot install, the user clicks
    // Restart and this time the installer quits the app.
    const updater = fakeUpdater({ cached: true, installQuits: true });
    env.adapter = updater.adapter;
    vi.resetModules();
    const runtime = await import('./shell-auto-update-runtime');
    runtime.configureShellAutoUpdate({ enabled: true, getWindow: () => null, getMode: () => 'auto' });
    await runtime.startShellAutoUpdatePolling(Promise.resolve());
    await tick(30);
    expect(updater.quitAndInstall).not.toHaveBeenCalled();
    expect(await runtime.installShellAutoUpdate()).toBe(true);
    const evidence = JSON.parse(env.files.get('/userdata/shell-update-target.json') ?? '{}');
    expect(evidence).toMatchObject({ targetVersion: TARGET, bootInstallAttemptedTarget: TARGET, installSource: 'user' });

    // The relaunch on the new version reports the user's install, with the marker still present.
    env.version = TARGET;
    try {
      vi.resetModules();
      const relaunched = await import('./shell-auto-update-runtime');
      const snapshot = relaunched.configureShellAutoUpdate({ enabled: true, getWindow: () => null, getMode: () => 'auto' });
      expect(snapshot.lastInstall).toMatchObject({ applied: true, expected: TARGET, source: 'user' });
    } finally {
      env.version = '2.0.0';
    }
  });

  it('keeps the marker through a launch that never reaches ready-to-install', async () => {
    strandTarget();
    await launch({ cached: true });
    await launch({ cached: false });
    expect((await launch({ cached: true })).quitAndInstall).not.toHaveBeenCalled();
  });

  it('skips the install when the attempt cannot be recorded', async () => {
    strandTarget();
    env.failWrites = true;
    expect((await launch({ cached: true })).quitAndInstall).not.toHaveBeenCalled();
  });

  // A check that never answers would hold the gate for the full window if the
  // boot path waited on it; these resolve only because it does not.
  it('does not hold the gate when no earlier launch left a download', async () => {
    const { quitAndInstall } = await launch({ cached: true, hangCheck: true });
    expect(quitAndInstall).not.toHaveBeenCalled();
  });

  // Stable and prod can share a userData folder. Deleting the other channel's
  // record lost its pending boot install and its relaunch verdict.
  it('leaves another channel\'s record on disk', async () => {
    const stable = { targetVersion: TARGET, channel: 'stable', downloadedAt: new Date().toISOString() };
    env.files.set('/userdata/shell-update-target.json', JSON.stringify(stable));
    const { quitAndInstall } = await launch({ cached: true, hangCheck: true });
    expect(quitAndInstall).not.toHaveBeenCalled();
    expect(evidenceOnDisk()).toEqual(stable);
  });

  it('does not hold the gate once the downloaded target is running', async () => {
    env.files.set('/userdata/shell-update-target.json', JSON.stringify({
      targetVersion: env.version, channel: 'prod', downloadedAt: new Date().toISOString(),
    }));
    const { quitAndInstall } = await launch({ cached: true, hangCheck: true });
    expect(quitAndInstall).not.toHaveBeenCalled();
  });
});

describe('a download found at launch', () => {
  beforeEach(() => {
    env.files.clear();
    env.failWrites = false;
    env.serverRunning = false;
    env.serverStarts = 0;
    env.runningTasks = 0;
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  /** A launch whose update downloads until `finish()`. */
  async function downloading({ waiting = true, atLaunch = true, hangCheck = false, launchStallMs = 5_000 } = {}) {
    const updater = fakeUpdater({ cached: false, hangCheck });
    let finish!: () => void;
    updater.adapter.onUpdateDownloaded = l => { finish = () => l(TARGET); };
    env.adapter = updater.adapter;
    vi.resetModules();
    const runtime = await import('./shell-auto-update-runtime');
    runtime.configureShellAutoUpdate({
      enabled: true, getWindow: () => null, getMode: () => 'auto', timings: { launchCheckWindowMs: 50, launchStallMs },
    });
    const holds: boolean[] = [];
    let released = false;
    const gate = runtime.startShellAutoUpdatePolling(Promise.resolve(), undefined, {
      atLaunch, screen: { isWaiting: () => waiting, onHold: holding => holds.push(holding) },
    }).then(() => { released = true; });
    await tick(10);
    return { ...updater, runtime, gate, holds, finish, isReleased: () => released };
  }

  it('holds the gate through the download, then installs without a click', async () => {
    const run = await downloading();
    expect(run.holds).toEqual([true]);
    expect(run.isReleased()).toBe(false);
    run.finish();
    await run.gate;
    expect(run.quitAndInstall).toHaveBeenCalledTimes(1);
    expect(run.holds).toEqual([true, false]);
  });

  it('opens the app on skip, and leaves the finished download to the banner', async () => {
    const run = await downloading();
    run.runtime.skipLaunchUpdate();
    await run.gate;
    run.finish();
    await tick(10);
    expect(run.runtime.getShellAutoUpdateSnapshot().phase).toBe('ready-to-install');
    expect(run.quitAndInstall).not.toHaveBeenCalled();
  });

  it('opens the app when the download stops making progress', async () => {
    const run = await downloading({ launchStallMs: 40 });
    await run.gate;
    expect(run.holds).toEqual([true, false]);
    expect(run.quitAndInstall).not.toHaveBeenCalled();
  });

  it('opens the app when the check does not answer', async () => {
    const run = await downloading({ hangCheck: true });
    await run.gate;
    expect(run.holds).toEqual([]);
  });

  it('does not restart under someone who is signing in', async () => {
    const run = await downloading({ waiting: false });
    run.finish();
    await run.gate;
    expect(run.quitAndInstall).not.toHaveBeenCalled();
  });

  it('does not restart over a running task, and may still install at the next launch', async () => {
    env.runningTasks = 1;
    const run = await downloading();
    run.finish();
    await run.gate;
    expect(run.quitAndInstall).not.toHaveBeenCalled();
    expect(evidenceOnDisk().bootInstallAttemptedTarget).toBeUndefined();
  });

  it('does not hold again for a target whose install already failed', async () => {
    const first = await downloading();
    first.finish();
    await first.gate;
    const second = await downloading();
    await second.gate;
    expect(second.holds).toEqual([]);
    expect(second.quitAndInstall).not.toHaveBeenCalled();
  });

  it('only polls after setup, even with an update an earlier launch left', async () => {
    strandTarget();
    const run = await downloading({ atLaunch: false });
    await run.gate;
    run.finish();
    await tick(10);
    expect(run.holds).toEqual([]);
    expect(run.quitAndInstall).not.toHaveBeenCalled();
  });
});
