import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/*
 * When the OTA poll stops. A quit can be cancelled at the top of before-quit
 * (the quit dialog), so nothing here listens to before-quit: the quit drain
 * stops the polls through stopUpdatePolling, before it stops the sidecar.
 */

vi.mock('electron', () => ({
  app: { getVersion: () => '2.260928.1', isPackaged: true, on: vi.fn(), once: vi.fn() },
  BrowserWindow: class {},
  ipcMain: { handle: vi.fn() },
}));
vi.mock('./ui-updater', () => ({
  checkForUIUpdate: vi.fn(async () => ({ updateAvailable: false, applied: false })),
  applyUIUpdate: vi.fn(async () => false),
  getRendererPath: vi.fn(() => '/renderer'),
  resolveRendererLoad: vi.fn(),
  hasInternet: vi.fn(async () => true),
  rollbackUI: vi.fn(async () => undefined),
  isServingOta: vi.fn(() => true),
  verifyServedUiCompat: vi.fn(async () => 'verified'),
  fetchManifest: vi.fn(async () => null),
  getCachedVersion: vi.fn(() => null),
  activatedUiVersion: vi.fn(() => null),
  lastUiApplyAttempt: vi.fn(() => null),
}));
vi.mock('./update-journal', async (importActual) => ({
  ...await importActual<typeof import('./update-journal')>(),
  recordUpdatePhase: vi.fn(),
}));
vi.mock('./server-updater', () => ({
  checkForServerUpdate: vi.fn(async () => ({ updateAvailable: false })),
  maybeUpdateServer: vi.fn(),
}));
vi.mock('./server-process', () => ({ isServerRunning: () => true, serverStartIsRefused: async () => false }));
vi.mock('./running-tasks', () => ({ countRunningTasks: vi.fn(async () => 0) }));
vi.mock('./cowork-home', () => ({ buildKindStrict: () => 'prod' }));
vi.mock('./server-source', () => ({ getAppDisplayVersion: () => '2.26.9.28.1' }));
vi.mock('./update-maintenance', () => ({ withUpdateMaintenance: (fn: () => unknown) => fn() }));
vi.mock('./shell-auto-update-runtime', () => ({
  checkShellAutoUpdate: vi.fn(async () => ({ phase: 'idle' })),
  downloadShellAutoUpdate: vi.fn(async () => ({ phase: 'idle' })),
  requestShellInstall: vi.fn(async () => false),
  configureShellAutoUpdate: vi.fn(),
  getShellAutoUpdateSnapshot: vi.fn(() => ({ phase: 'idle', mode: 'auto', channel: 'prod', currentVersion: '2.260928.1' })),
  onShellAutoUpdateSnapshot: vi.fn(),
  registerShellAutoUpdateHandlers: vi.fn(),
  startShellAutoUpdatePolling: vi.fn(() => Promise.resolve()),
  stopShellAutoUpdatePolling: vi.fn(),
}));

import { app } from 'electron';
import { checkForUIUpdate } from './ui-updater';
import { stopShellAutoUpdatePolling } from './shell-auto-update-runtime';

const FOUR_HOURS_MS = 4 * 60 * 60 * 1000;

/* A fresh updater module, so the stop flag of one test does not reach the next. */
async function bootedUpdater(rendererReady: Promise<void> = Promise.resolve()) {
  vi.resetModules();
  const updater = await import('./updater');
  const booted = new Promise<void>((resolve) => {
    updater.initUpdater((() => null) as never, rendererReady, () => 'auto', false, resolve);
  });
  return { updater, booted };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
  vi.restoreAllMocks();
});

describe('stopping the OTA poll at the quit drain', () => {
  it('registers no before-quit listener, so a cancelled quit keeps the periodic check', async () => {
    const { booted } = await bootedUpdater();
    await booted;
    const checksAtBoot = vi.mocked(checkForUIUpdate).mock.calls.length;

    expect(vi.mocked(app.on).mock.calls.map(([event]) => String(event))).not.toContain('before-quit');
    expect(vi.mocked(app.once).mock.calls.map(([event]) => String(event))).not.toContain('before-quit');
    await vi.advanceTimersByTimeAsync(FOUR_HOURS_MS);
    expect(vi.mocked(checkForUIUpdate).mock.calls.length).toBe(checksAtBoot + 1);
  });

  it('stops the periodic check and the shell poll when the drain asks', async () => {
    const { updater, booted } = await bootedUpdater();
    await booted;
    const checksAtBoot = vi.mocked(checkForUIUpdate).mock.calls.length;

    updater.stopUpdatePolling();
    await vi.advanceTimersByTimeAsync(2 * FOUR_HOURS_MS);

    expect(vi.mocked(checkForUIUpdate).mock.calls.length).toBe(checksAtBoot);
    expect(stopShellAutoUpdatePolling).toHaveBeenCalledTimes(1);
  });

  it('starts no periodic check when the quit began during the boot poll', async () => {
    let ready!: () => void;
    const { updater, booted } = await bootedUpdater(new Promise<void>((resolve) => { ready = resolve; }));

    updater.stopUpdatePolling();
    ready();
    await booted;
    const checksAtBoot = vi.mocked(checkForUIUpdate).mock.calls.length;
    await vi.advanceTimersByTimeAsync(2 * FOUR_HOURS_MS);

    expect(vi.mocked(checkForUIUpdate).mock.calls.length).toBe(checksAtBoot);
  });
});
