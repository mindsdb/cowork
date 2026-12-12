import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ShellUpdaterAdapter } from './shell-auto-updater';

/*
 * When the periodic shell update check stops. A quit can be cancelled at the
 * top of before-quit (the quit dialog), so the runtime registers no
 * before-quit listener: the quit drain stops the check through updater.ts's
 * stopUpdatePolling.
 */

const env = vi.hoisted(() => ({ adapter: null as null | ShellUpdaterAdapter }));

vi.mock('electron', () => ({
  app: { getPath: () => '/userdata', getVersion: () => '2.0.0', isPackaged: true, on: vi.fn(), once: vi.fn() },
  ipcMain: { handle: vi.fn() },
  BrowserWindow: class {},
}));
vi.mock('node:fs', () => {
  const enoent = () => Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
  const api = {
    readFileSync: () => { throw enoent(); },
    writeFileSync: () => undefined,
    unlinkSync: () => { throw enoent(); },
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
  isServerRunning: () => false,
  stopServer: async () => undefined,
  forceReapServer: async () => undefined,
  startServer: async () => ({ ok: true }),
}));
vi.mock('./running-tasks', () => ({ countRunningTasks: async () => 0 }));
vi.mock('./factory/user-terminal-wiring', () => ({ countUserTerminalJobs: async () => 0 }));
vi.mock('./shell-auto-updater', async (importActual) => {
  const actual = await importActual<typeof import('./shell-auto-updater')>();
  return { ...actual, createDefaultElectronUpdaterAdapter: () => env.adapter };
});

import { app } from 'electron';

const FOUR_HOURS_MS = 4 * 60 * 60 * 1000;

/* An updater that finds nothing, counting its checks. */
function quietUpdater() {
  let notAvailable: () => void = () => undefined;
  const checkForUpdates = vi.fn(async () => { notAvailable(); });
  const adapter: ShellUpdaterAdapter = {
    onChecking: () => undefined,
    onUpdateAvailable: () => undefined,
    onUpdateNotAvailable: (listener) => { notAvailable = listener; },
    onDownloadProgress: () => undefined,
    onUpdateDownloaded: () => undefined,
    onError: () => undefined,
    onQuitForUpdate: () => undefined,
    checkForUpdates,
    downloadUpdate: async () => undefined,
    quitAndInstall: () => undefined,
  };
  return { adapter, checkForUpdates };
}

async function polling() {
  const updater = quietUpdater();
  env.adapter = updater.adapter;
  vi.resetModules();
  const runtime = await import('./shell-auto-update-runtime');
  runtime.configureShellAutoUpdate({ enabled: true, getWindow: () => null, getMode: () => 'auto' });
  await runtime.startShellAutoUpdatePolling(Promise.resolve());
  await vi.advanceTimersByTimeAsync(0);
  return { runtime, checkForUpdates: updater.checkForUpdates };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
  vi.restoreAllMocks();
});

describe('stopping the periodic shell update check at the quit drain', () => {
  it('registers no before-quit listener, so a cancelled quit keeps the periodic check', async () => {
    const { checkForUpdates } = await polling();
    const checksAtBoot = checkForUpdates.mock.calls.length;

    expect(vi.mocked(app.on).mock.calls.map(([event]) => String(event))).not.toContain('before-quit');
    expect(vi.mocked(app.once).mock.calls.map(([event]) => String(event))).not.toContain('before-quit');
    await vi.advanceTimersByTimeAsync(FOUR_HOURS_MS);
    expect(checkForUpdates.mock.calls.length).toBeGreaterThan(checksAtBoot);
  });

  it('checks no more once the drain stops it', async () => {
    const { runtime, checkForUpdates } = await polling();
    const checksAtBoot = checkForUpdates.mock.calls.length;

    runtime.stopShellAutoUpdatePolling();
    await vi.advanceTimersByTimeAsync(2 * FOUR_HOURS_MS);

    expect(checkForUpdates.mock.calls.length).toBe(checksAtBoot);
  });
});
