import { beforeEach, describe, expect, it, vi } from 'vitest';

// The UI_UPDATE_APPLY handler (ENG-3291): a restart that includes a server
// update ends every running turn, so it asks before it acts. The question
// must open within seconds, so the handler decides from the last poll's
// server check before it goes to the network, and a forced apply that follows
// the dialog reuses that check instead of running it again.

vi.mock('electron', () => ({
  app: { getVersion: () => '2.260928.1', isPackaged: true },
  BrowserWindow: class {},
  ipcMain: { handle: vi.fn() },
}));
vi.mock('./ui-updater', () => ({
  checkForUIUpdate: vi.fn(async () => ({ updateAvailable: false, applied: false })),
  applyUIUpdate: vi.fn(async () => false),
  getRendererPath: vi.fn(() => '/renderer'),
  hasInternet: vi.fn(async () => true),
  rollbackUI: vi.fn(async () => undefined),
  isServingOta: vi.fn(() => false),
  verifyServedUiCompat: vi.fn(async () => 'verified'),
  fetchManifest: vi.fn(async () => null),
  getCachedVersion: vi.fn(() => null),
  activatedUiVersion: vi.fn(() => null),
  lastUiApplyAttempt: vi.fn(() => null),
}));
// The journal main writes for the renderer to report (update-journal.ts).
const journal = vi.hoisted(() => ({ record: vi.fn() }));
vi.mock('./update-journal', async (importActual) => ({
  ...await importActual<typeof import('./update-journal')>(),
  recordUpdatePhase: journal.record,
}));
type ServerCheck = { updateAvailable: boolean; latestVersion?: string; repair?: boolean };
const serverUpdater = vi.hoisted(() => ({
  check: vi.fn(async (): Promise<ServerCheck> => ({ updateAvailable: true, latestVersion: '0.26.10.7.1' })),
  apply: vi.fn<typeof import('./server-updater').maybeUpdateServer>(async () => ({ updated: true, previousVersion: '0.26.10.5.2', newVersion: '0.26.10.7.1' })),
}));
vi.mock('./server-updater', () => ({
  checkForServerUpdate: serverUpdater.check,
  maybeUpdateServer: serverUpdater.apply,
}));
const sidecar = vi.hoisted(() => ({ running: true }));
vi.mock('./server-process', () => ({ isServerRunning: () => sidecar.running, serverStartIsRefused: async () => false }));
const tasks = vi.hoisted(() => ({ count: vi.fn(async (): Promise<number | null> => 0) }));
vi.mock('./running-tasks', () => ({ countRunningTasks: tasks.count }));
// A server restart and a window reload leave desktop main, and the shells in
// the user's terminal tabs, running, so this apply must never count them.
const terminals = vi.hoisted(() => ({ jobs: vi.fn(async (): Promise<number> => 2) }));
vi.mock('./factory/user-terminal-wiring', () => ({ countUserTerminalJobs: terminals.jobs }));
vi.mock('./cowork-home', () => ({ buildKindStrict: () => 'prod' }));
vi.mock('./server-source', () => ({ getAppDisplayVersion: () => '2.26.9.28.1' }));
vi.mock('./update-maintenance', () => ({ withUpdateMaintenance: (fn: () => unknown) => fn() }));
vi.mock('./shell-auto-update-runtime', () => ({
  checkShellAutoUpdate: vi.fn(async () => ({ phase: 'idle' })),
  configureShellAutoUpdate: vi.fn(),
  getShellAutoUpdateSnapshot: vi.fn(() => ({ phase: 'idle', mode: 'auto', channel: 'prod', currentVersion: '2.260928.1' })),
  registerShellAutoUpdateHandlers: vi.fn(),
  startShellAutoUpdatePolling: vi.fn(() => Promise.resolve()),
}));

import { checkForUpdates, handleApplyRequest, updateCoordinator } from './updater';
import { deriveUpdateBanner } from '../shared/update-banner';

const apply = (options?: { force?: boolean }) => handleApplyRequest(() => null, options);

beforeEach(() => {
  serverUpdater.check.mockClear();
  serverUpdater.apply.mockClear();
  journal.record.mockClear();
  tasks.count.mockClear();
  tasks.count.mockResolvedValue(0);
  terminals.jobs.mockClear();
  sidecar.running = true;
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

describe('UI_UPDATE_APPLY (ENG-3291)', () => {
  it('asks from the last check before any remote call while tasks run', async () => {
    // The poll that offered the Restart already found the server update.
    await checkForUpdates();
    serverUpdater.check.mockClear();
    tasks.count.mockResolvedValue(2);

    expect(await apply({})).toEqual({ confirm: true, runningTasks: 2 });
    expect(tasks.count).toHaveBeenCalledTimes(1);
    expect(serverUpdater.check).not.toHaveBeenCalled();
    expect(serverUpdater.apply).not.toHaveBeenCalled();
  });

  it('after Restart anyway, reuses the check that preceded the dialog and applies once', async () => {
    await checkForUpdates();
    serverUpdater.check.mockClear();

    expect(await apply({ force: true })).toBe(true);
    expect(serverUpdater.check).not.toHaveBeenCalled();
    expect(tasks.count).not.toHaveBeenCalled();
    expect(serverUpdater.apply).toHaveBeenCalledTimes(1);
    // The outcome is journaled as a manual apply, with the versions it moved
    // between, so the next renderer can report it as update_phase.
    expect(journal.record).toHaveBeenCalledTimes(1);
    expect(journal.record).toHaveBeenCalledWith(expect.objectContaining({
      channel: 'server', phase: 'applied', trigger: 'manual', from: '0.26.10.5.2', to: '0.26.10.7.1',
    }));
  });

  it.each([1, null])('asks again when the final task count changes to %s', async (runningTasks) => {
    await checkForUpdates();
    tasks.count.mockResolvedValueOnce(0).mockResolvedValueOnce(runningTasks);
    serverUpdater.apply.mockImplementationOnce(async (beforeStop) => {
      const confirmation = await beforeStop?.();
      return { updated: false, confirmation: confirmation ?? undefined };
    });

    expect(await apply({})).toEqual({ confirm: true, runningTasks });
    expect(tasks.count).toHaveBeenCalledTimes(2);
    expect(journal.record).not.toHaveBeenCalled();
    expect(updateCoordinator.getState().applying).toBeNull();
  });

  it('with no task running, re-checks the server once and applies', async () => {
    await checkForUpdates();
    serverUpdater.check.mockClear();

    expect(await apply({})).toBe(true);
    expect(tasks.count).toHaveBeenCalledTimes(1);
    expect(serverUpdater.check).toHaveBeenCalledTimes(1);
    expect(serverUpdater.apply).toHaveBeenCalledTimes(1);
  });

  it('applies without asking about terminal tabs that run a command, whose shells it keeps', async () => {
    await checkForUpdates();

    expect(await apply({})).toBe(true);
    expect(terminals.jobs).not.toHaveBeenCalled();
    expect(serverUpdater.apply).toHaveBeenCalledTimes(1);

    tasks.count.mockResolvedValue(1);
    expect(await apply({})).toEqual({ confirm: true, runningTasks: 1 });
    expect(terminals.jobs).not.toHaveBeenCalled();
  });

  it('still asks when the re-check finds a server update the last poll did not know about', async () => {
    // The last poll found nothing, so the fast path cannot answer; the remote
    // check runs first, finds the update, and the handler asks then.
    serverUpdater.check.mockResolvedValueOnce({ updateAvailable: false });
    await checkForUpdates();
    serverUpdater.check.mockClear();
    tasks.count.mockResolvedValue(1);
    expect(await apply({})).toEqual({ confirm: true, runningTasks: 1 });
    expect(serverUpdater.check).toHaveBeenCalledTimes(1);
    expect(tasks.count).toHaveBeenCalledTimes(1);
    expect(serverUpdater.apply).not.toHaveBeenCalled();
  });

  it('journals one UI attempt per offer, so a later server-only restart is not a failed UI update', async () => {
    // The last check offered a UI; the apply lands nothing (a failed download).
    const { checkForUIUpdate, lastUiApplyAttempt } = await import('./ui-updater');
    vi.mocked(checkForUIUpdate).mockResolvedValueOnce({ updateAvailable: true, applied: false, newVersion: '2.26.10.7.1' });
    vi.mocked(lastUiApplyAttempt).mockReturnValueOnce('2.26.10.7.1');
    await checkForUpdates();
    expect(await apply({ force: true })).toBe(true);
    // The failed row names the version the apply tried, so a rollout query
    // on `to` counts it.
    expect(journal.record).toHaveBeenCalledWith(expect.objectContaining({ channel: 'ui', phase: 'failed', errorCode: 'not-applied', to: '2.26.10.7.1' }));
    journal.record.mockClear();
    // A second apply in the same session: the server again, but the UI offer
    // was consumed by the first attempt.
    expect(await apply({ force: true })).toBe(true);
    expect(journal.record).toHaveBeenCalledTimes(1);
    expect(journal.record).toHaveBeenCalledWith(expect.objectContaining({ channel: 'server' }));
  });

  it('journals an applied UI update as moving to the activated version, before any load has served it', async () => {
    // The window has not loaded the new slot yet, so getCachedVersion still
    // names what it runs (here the bundled renderer, null). The record's `to`
    // is the slot the apply activated.
    const { applyUIUpdate, activatedUiVersion, getCachedVersion } = await import('./ui-updater');
    serverUpdater.check.mockResolvedValueOnce({ updateAvailable: false });
    await checkForUpdates();
    vi.mocked(applyUIUpdate).mockResolvedValueOnce(true);
    vi.mocked(activatedUiVersion).mockReturnValueOnce('2.26.10.7.1');
    vi.mocked(getCachedVersion).mockReturnValue(null);

    expect(await handleApplyRequest(() => null, { force: true })).toBe(true);

    expect(serverUpdater.apply).not.toHaveBeenCalled();
    expect(journal.record).toHaveBeenCalledTimes(1);
    expect(journal.record).toHaveBeenCalledWith({
      channel: 'ui',
      phase: 'applied',
      trigger: 'manual',
      errorCode: 'unverified-no-window',
      from: '2.26.9.28.1',
      to: '2.26.10.7.1',
      durationMs: expect.any(Number),
    });
  });

  it('credits a failed download to the version the apply attempted, not the one the check offered', async () => {
    // The check offered X; a release published Y before the click, and the
    // apply re-read the manifest and failed on Y.
    const { checkForUIUpdate, lastUiApplyAttempt } = await import('./ui-updater');
    vi.mocked(checkForUIUpdate).mockResolvedValueOnce({ updateAvailable: true, applied: false, newVersion: '2.26.10.7.1' });
    vi.mocked(lastUiApplyAttempt).mockReturnValueOnce('2.26.10.8.1');
    await checkForUpdates();
    await apply({ force: true });
    const ui = journal.record.mock.calls.map(([r]) => r).filter((r: { channel: string }) => r.channel === 'ui');
    expect(ui).toEqual([expect.objectContaining({ phase: 'failed', errorCode: 'not-applied', to: '2.26.10.8.1' })]);
  });

  it('journals an offer the apply never downloaded as skipped, naming the offered version', async () => {
    // The manifest moved back, or the offer was quarantined or held for compat.
    const { checkForUIUpdate, lastUiApplyAttempt } = await import('./ui-updater');
    vi.mocked(checkForUIUpdate).mockResolvedValueOnce({ updateAvailable: true, applied: false, newVersion: '2.26.10.7.1' });
    vi.mocked(lastUiApplyAttempt).mockReturnValueOnce(null);
    await checkForUpdates();
    await apply({ force: true });
    const ui = journal.record.mock.calls.map(([r]) => r).filter((r: { channel: string }) => r.channel === 'ui');
    expect(ui).toEqual([expect.objectContaining({ phase: 'skipped', errorCode: 'not-attempted', to: '2.26.10.7.1' })]);
  });

  it('journals a failed download even when the check had offered nothing', async () => {
    // A release published after the check: the apply found and failed on it.
    const { lastUiApplyAttempt } = await import('./ui-updater');
    vi.mocked(lastUiApplyAttempt).mockReturnValueOnce('2.26.10.8.1');
    await checkForUpdates();
    await apply({ force: true });
    expect(journal.record).toHaveBeenCalledWith(expect.objectContaining({ channel: 'ui', phase: 'failed', to: '2.26.10.8.1' }));
  });

  it('a UI deferred behind a failed server update is journaled as skipped, naming the offered version', async () => {
    const { checkForUIUpdate } = await import('./ui-updater');
    vi.mocked(checkForUIUpdate).mockResolvedValueOnce({ updateAvailable: true, applied: false, newVersion: '2.26.10.7.1' });
    serverUpdater.apply.mockResolvedValueOnce({ updated: false, error: 'uv tool install failed' } as never);
    await checkForUpdates();
    expect(await apply({ force: true })).toBe(false);
    expect(journal.record).toHaveBeenCalledWith(expect.objectContaining({ channel: 'ui', phase: 'skipped', errorCode: 'server-update-failed', to: '2.26.10.7.1' }));
    expect(journal.record).toHaveBeenCalledWith(expect.objectContaining({ channel: 'server', phase: 'failed', errorCode: 'install' }));
  });

  it('keeps a UI offer retryable if Restart cannot fetch the manifest', async () => {
    const { checkForUIUpdate, applyUIUpdate } = await import('./ui-updater');
    const version = '2.26.10.7.1';
    serverUpdater.check.mockResolvedValueOnce({ updateAvailable: false });
    vi.mocked(checkForUIUpdate).mockResolvedValueOnce({ updateAvailable: true, newVersion: version, applied: false });
    await checkForUpdates();
    vi.mocked(applyUIUpdate).mockResolvedValueOnce(null);
    expect(await apply({ force: true })).toBe(false);
    expect(updateCoordinator.getInput().otaOffer?.ui).toEqual({ version });
    expect(deriveUpdateBanner(updateCoordinator.getState())).toMatchObject({ kind: 'ota-error', action: 'reload' });
    expect(journal.record).toHaveBeenCalledWith(expect.objectContaining({ phase: 'failed', errorCode: 'manifest-unreachable', to: version }));

    // A later successful fetch that finds no eligible release clears the offer.
    serverUpdater.check.mockResolvedValueOnce({ updateAvailable: false });
    expect(await apply()).toBe('stale');
    expect(deriveUpdateBanner(updateCoordinator.getState())).toBeNull();
  });

  it('shows Try again after a server-only reinstall fails and clears it after a successful retry', async () => {
    const version = '0.26.10.7.1';
    await checkForUpdates();
    serverUpdater.apply.mockResolvedValueOnce({ updated: false, newVersion: version, error: 'install failed' } as never);
    expect(await apply({ force: true })).toBe(false);
    expect(updateCoordinator.getState().server).toMatchObject({ status: 'failed', version });
    expect(deriveUpdateBanner(updateCoordinator.getState())).toMatchObject({ kind: 'ota-error', action: 'reload', actionLabel: 'Try again' });
    expect(await apply({ force: true })).toBe(true);
    expect(updateCoordinator.getState().server.status).toBe('idle');
    expect(deriveUpdateBanner(updateCoordinator.getState())).toBeNull();
  });

  it('preserves a critical rollback failure and its recovery instructions', async () => {
    const version = '0.26.10.7.1';
    const error = 'Rollback failed. Restart the app to recover.';
    await checkForUpdates();
    serverUpdater.apply.mockImplementationOnce(async () => {
      updateCoordinator.feed({ server: { phase: 'error', critical: true, error } });
      return { updated: false, newVersion: version, error, previousVersion: '0.26.10.5.2' };
    });
    expect(await apply({ force: true })).toBe(false);
    expect(deriveUpdateBanner(updateCoordinator.getState())).toMatchObject({
      kind: 'ota-error',
      hint: 'The server couldn’t start after the update. Restart the app to recover.',
      action: null,
      disabled: true,
    });
    updateCoordinator.feed({ server: null });
  });

  it('announces the restart before the remote re-check, so the click shows at once', async () => {
    serverUpdater.check.mockResolvedValue({ updateAvailable: false });
    await checkForUpdates();
    updateCoordinator.feed({ otaOffer: { ui: { version: '2.26.10.7.1' }, server: null } });
    let phaseAtCheck: string | undefined;
    serverUpdater.check.mockImplementation(async () => {
      phaseAtCheck = updateCoordinator.getInput().otaApply?.phase;
      return { updateAvailable: false };
    });
    await apply({});
    expect(phaseAtCheck).toBe('downloading');
    updateCoordinator.feed({ otaOffer: null, otaApply: null });
  });

  it('a manual apply with a server update keeps the announced version on its progress', async () => {
    serverUpdater.check.mockResolvedValue({ updateAvailable: true, latestVersion: '0.26.10.7.1' });
    await checkForUpdates();
    updateCoordinator.feed({ otaOffer: { ui: { version: '2.26.10.7.1' }, server: { version: '0.26.10.7.1' } } });
    let seen: unknown;
    serverUpdater.apply.mockImplementationOnce(async () => {
      seen = updateCoordinator.getInput().otaApply;
      return { updated: false, previousVersion: '0.26.10.5.2', newVersion: '0.26.10.5.2' };
    });
    await apply({ force: true });
    expect(seen).toEqual({ phase: 'downloading', version: '2.26.10.7.1' });
    updateCoordinator.feed({ otaOffer: null, otaApply: null });
  });

  it('never asks for a UI-only apply', async () => {
    serverUpdater.check.mockResolvedValue({ updateAvailable: false });
    await checkForUpdates();
    tasks.count.mockResolvedValue(3);
    await apply({});
    expect(tasks.count).not.toHaveBeenCalled();
    expect(terminals.jobs).not.toHaveBeenCalled();
    expect(serverUpdater.apply).not.toHaveBeenCalled();
    // The last check offered no UI either, so a UI apply that lands nothing
    // is a server-only restart, not a failed UI update.
    expect(journal.record).not.toHaveBeenCalled();
    serverUpdater.check.mockResolvedValue({ updateAvailable: true, latestVersion: '0.26.10.7.1' });
  });
});
