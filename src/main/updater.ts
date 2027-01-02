import { diagnostic } from '../shared/diagnostics';
// Unified update orchestrator for the Electron desktop app.
// Coordinates UI bundle (OTA) and server (cowork-server) updates.
// Both auto-apply at boot (ENG-858) — the auto/manual mode is now an
// env-only escape hatch (UI_UPDATE_MODE in the Cowork home's .env), not a user
// setting. Applied together — server first, then UI, then window reload.
// Holds the update coordinator and pushes its state on UPDATE_STATE; the legacy
// status channels keep emitting for older renderers.

import { app, BrowserWindow, ipcMain } from 'electron';
import { IPC } from '../shared/ipc-channels';
import { checkForUIUpdate, applyUIUpdate, getRendererPath, resolveBundledRendererLoad, resolveRendererLoad, hasInternet, rollbackUI, isServingOta, verifyServedUiCompat, fetchManifest, getCachedVersion, activatedUiVersion, lastUiApplyAttempt } from './ui-updater';
import type { UpdateCheckResult } from './ui-updater';
import { checkForServerUpdate, maybeUpdateServer, type BeforeServerStop, type ServerUpdateCheckResult } from './server-updater';
import { isServerRunning, serverStartIsRefused } from './server-process';
import { countRunningTasks } from './running-tasks';
import { decideUpdateApply, summarizeUpdateCheck, shellUpdateIsNewer, shellDownloadUrl, shellAutoUpdateIsActive, shellManualNoticeIsFallback, shellUpdaterNeverStarted } from './update-logic';
import type { UpdateCheckSummary } from '../shared/update-types';
import type { RestartConfirmation, RestartRequestResult } from '../shared/restart-confirmation';
import {
  applyInFlight as applyStatusInFlight,
  applyProgressSettles,
  applyRunResult,
  createUpdateCoordinator,
  dispatchApplyStep,
  legacyOfferStatus,
  manualNoticeAfterCheck,
  offerAfterApply,
  offerAfterCheck,
  otaOfferVersion,
  pollOfferCheck,
  resolveApplyAction,
  settledApplyInput,
  type OtaApply,
  type ApplyRunResult,
  type OtaApplyOutcome,
  type OtaCheck,
  type OtaStatus,
  type ServerStatus,
  type UpdateAction,
} from '../shared/update-coordinator';
import { buildKindStrict } from './cowork-home';
import { getAppDisplayVersion } from './server-source';
import {
  checkShellAutoUpdate,
  configureShellAutoUpdate,
  downloadShellAutoUpdate,
  getShellAutoUpdateSnapshot,
  onShellAutoUpdateSnapshot,
  registerShellAutoUpdateHandlers,
  requestShellInstall,
  startShellAutoUpdatePolling,
  stopShellAutoUpdatePolling,
} from './shell-auto-update-runtime';
import type { ShellUpdateSnapshot } from './shell-update-state';
import { macosBlocksShellOffers } from '../shared/shell-support';
import { withUpdateMaintenance } from './update-maintenance';
import { recordUpdatePhase, serverOutcomeRecord, uiOutcomeRecord, type UiReloadOutcome, type UpdateJournalTrigger } from './update-journal';

const UPDATE_POLL_MS = 4 * 60 * 60 * 1000; // 4 hours
// How long a freshly-activated UI bundle has to finish loading before we treat
// it as broken and roll back. Generous — a cold renderer + slow disk is fine.
const UI_RELOAD_HEALTH_MS = 15000;

type GetWindow = () => BrowserWindow | null;

export const updateCoordinator = createUpdateCoordinator();

// Lets a manual check, which has no window of its own, push like the poll.
let windowRef: GetWindow = () => null;

// Cached so the renderer can recover the notice after an OTA reload.
let lastShellStatus: ShellUpdateStatus = { available: false };

// The UI bundle the last check offered, or null. A manual apply always asks
// for the UI, so this is how its journal entry knows whether a UI apply that
// landed nothing was a failure or just a server-only update, and which
// version the failed or skipped attempt was for.
let lastUiOffer: string | null = null;

function rememberUiOffer(result: UpdateCheckResult): void {
  lastUiOffer = result.updateAvailable ? result.newVersion ?? '' : null;
}

// The most recent server check, from any poll, manual check or apply. The apply
// handler reads it to decide whether a restart will stop the sidecar BEFORE it
// goes to the network (ENG-3291): the confirmation dialog must open within
// seconds, and the remote check can take ten. A forced apply that follows the
// dialog reuses a check this fresh instead of running it again.
let lastServerCheck: { result: ServerUpdateCheckResult; at: number } | null = null;
/** How long an apply may reuse the server check that preceded its dialog. */
export const APPLY_SERVER_CHECK_REUSE_MS = 60_000;

async function checkServer(): Promise<ServerUpdateCheckResult> {
  const result = await checkForServerUpdate();
  lastServerCheck = { result, at: Date.now() };
  return result;
}

function serverUpdatePending(result: ServerUpdateCheckResult | undefined): boolean {
  return !!result && result.updateAvailable && !result.repair;
}

// `ok` says whether the server is in a good state to proceed with a UI update:
// true if it was updated cleanly or was already current, false if an update was
// attempted and failed (in which case it has rolled back to the old server).
async function applyServerUpdate(trigger: UpdateJournalTrigger, beforeStop?: BeforeServerStop): Promise<{ ok: boolean; confirmation?: RestartConfirmation; landed?: { version?: string } }> {
  const startedAt = Date.now();
  const result = await maybeUpdateServer(beforeStop);
  if (result.confirmation) return { ok: false, confirmation: result.confirmation };
  const record = serverOutcomeRecord(result, trigger, Date.now() - startedAt);
  if (record) recordUpdatePhase(record);
  if (result.updated) {
    diagnostic("main.updater", "INFO", "updater_server_updated", `[updater] server updated: ${result.previousVersion} → ${result.newVersion}`);
    return { ok: true, landed: { version: result.newVersion } };
  }
  if (result.error) {
    diagnostic("main.updater", "ERROR", "updater_server_update_failed", `[updater] server update failed: ${result.error}`);
    const prior = updateCoordinator.getInput().server;
    updateCoordinator.feed({
      server: {
        ...(prior?.phase === 'error' ? prior : { phase: 'error', error: 'apply-failed' }),
        to: result.newVersion ?? updateCoordinator.getInput().otaOffer?.server?.version,
      },
    });
    return { ok: false };
  }
  return { ok: true }; // already current
}

// Resolve a live window at the moment of use. The window can be closed
// and later recreated (on macOS, closing keeps the app alive and dock
// re-activate reassigns mainWindow), so we must never hold a captured
// reference across awaits or across the long-lived poll interval — a
// stale/destroyed handle throws "Object has been destroyed" on send/reload.
function liveWindow(getWindow: GetWindow): BrowserWindow | null {
  const win = getWindow();
  return win && !win.isDestroyed() ? win : null;
}

function sendApply(getWindow: GetWindow, apply: OtaApply) {
  updateCoordinator.feed({ otaApply: apply });
  liveWindow(getWindow)?.webContents.send(IPC.UI_UPDATE_STATUS, apply);
}

/** The legacy channel has one slot for offer and progress, so it hears of an
 *  offer only while nothing is being applied. */
function recordCheck(getWindow: GetWindow, check: OtaCheck): void {
  const otaOffer = offerAfterCheck(updateCoordinator.getInput().otaOffer, check);
  updateCoordinator.feed({ otaOffer });
  if (!applyBusy()) liveWindow(getWindow)?.webContents.send(IPC.UI_UPDATE_STATUS, legacyOfferStatus(otaOffer));
}

// Only busy phases are mirrored: an error must never leave the UI in a spinner.
export function serverPhaseToUiStatus(payload: Record<string, unknown>): OtaApply | null {
  const phase = typeof payload.phase === 'string' ? payload.phase : '';
  const version = typeof payload.to === 'string' ? payload.to : undefined;
  if (phase === 'downloading') return { phase: 'downloading', ...(version ? { version } : {}) };
  if (phase === 'restarting') return { phase: 'reloading' };
  return null;
}

// `queued` counts Restart requests that announced progress but have not taken
// the lock yet; they own that progress. Decisions live in applyProgressSettles.
const applyRun = { running: false, queued: 0, navigation: null as { cancel: () => void } | null };

function applyBusy(): boolean {
  return applyRun.running || applyRun.queued > 0 || applyRun.navigation !== null;
}

interface ApplyRequestTicket { entered: boolean; beforeStop?: BeforeServerStop }

function leaveQueue(ticket: ApplyRequestTicket): void {
  if (ticket.entered) return;
  ticket.entered = true;
  applyRun.queued -= 1;
}

function settleApplyProgress(at: 'navigation' | 'apply-end' | 'request-end'): void {
  const settles = applyProgressSettles(
    { running: applyRun.running, queued: applyRun.queued, navigationPending: applyRun.navigation !== null },
    at,
  );
  if (settles) updateCoordinator.feed(settledApplyInput(updateCoordinator.getInput()));
}

/** Every phase feeds the coordinator's server layer. Busy phases are also
 *  mirrored onto the apply, so `applying` reaches `reloading` during a server
 *  reinstall; outside an apply nothing is mirrored, so the coordinator cannot
 *  be left stuck in `applying`. */
export function feedServerUpdateStatus(payload: Record<string, unknown>): void {
  const phase = payload.phase;
  if (phase !== 'downloading' && phase !== 'restarting' && phase !== 'error' && phase !== 'idle') return;
  const status: ServerStatus = {
    phase,
    ...(typeof payload.to === 'string' ? { to: payload.to } : {}),
    ...(typeof payload.error === 'string' ? { error: payload.error } : {}),
    ...(payload.critical === true ? { critical: true } : {}),
  };
  updateCoordinator.feed({ server: status });
  const mirrored = serverPhaseToUiStatus(payload);
  if (!mirrored) return;
  if (applyRun.running) sendApply(windowRef, mirrored);
  else liveWindow(windowRef)?.webContents.send(IPC.UI_UPDATE_STATUS, mirrored);
}

function contentsAlive(win: BrowserWindow): boolean {
  try {
    return !win.isDestroyed() && !win.webContents.isDestroyed();
  } catch {
    return false;
  }
}

/** Settles on the next main-frame commit, failure or health timeout, so the
 *  old page keeps its overlay until the new document replaces it. */
function settleWhenNavigated(win: BrowserWindow): void {
  applyRun.navigation?.cancel();
  let timer: ReturnType<typeof setTimeout> | null = null;
  const cleanup = () => {
    if (applyRun.navigation === entry) applyRun.navigation = null;
    if (timer) clearTimeout(timer);
    // The window can close before the navigation commits (macOS keeps main
    // alive); the health timer then fires against a destroyed webContents.
    if (!contentsAlive(win)) return;
    win.webContents.removeListener('did-navigate', done);
    win.webContents.removeListener('did-fail-load', onFail);
  };
  const done = () => {
    if (applyRun.navigation !== entry) return;
    cleanup();
    settleApplyProgress('navigation');
  };
  const onFail = (_e: unknown, errorCode: number, _desc: string, _url: string, isMainFrame: boolean) => {
    if (!isMainFrame || errorCode === -3) return;
    done();
  };
  const entry = { cancel: cleanup };
  applyRun.navigation = entry;
  timer = setTimeout(done, UI_RELOAD_HEALTH_MS);
  timer.unref?.();
  win.webContents.on('did-navigate', done);
  win.webContents.on('did-fail-load', onFail);
}

function reload(getWindow: GetWindow) {
  const win = liveWindow(getWindow);
  if (!win) return;
  sendApply(getWindow, { phase: 'reloading' });
  settleWhenNavigated(win);
  win.loadFile(getRendererPath());
}

// Load `filePath` and resolve true only if the main frame finishes loading
// within the timeout. A main-frame `did-fail-load` (missing/corrupt bundle
// assets) or a timeout resolves false — the caller rolls back on false. This
// is the post-swap health gate (R4) for a hot-updated UI bundle.
function loadAndVerify(win: BrowserWindow, filePath: string): Promise<boolean> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (contentsAlive(win)) {
        win.webContents.removeListener('did-finish-load', onOk);
        win.webContents.removeListener('did-fail-load', onFail);
      }
      resolve(ok);
    };
    const onOk = () => finish(true);
    const onFail = (
      _e: unknown,
      errorCode: number,
      _desc: string,
      _url: string,
      isMainFrame: boolean,
    ) => {
      // Only the main frame matters; ERR_ABORTED (-3) is a benign superseded
      // load, not a failure.
      if (!isMainFrame || errorCode === -3) return;
      finish(false);
    };
    const timer = setTimeout(() => finish(false), UI_RELOAD_HEALTH_MS);
    win.webContents.on('did-finish-load', onOk);
    win.webContents.on('did-fail-load', onFail);
    win.loadFile(filePath);
  });
}

// Reload into a freshly-activated UI bundle and verify it loads. If it doesn't,
// roll the bundle back and reload whatever we fall back to (previous cache or
// the app-bundled renderer) — a bad hot-update must never brick the window.
// Returns what happened, for the journal.
async function reloadWithUiHealthCheck(getWindow: GetWindow, target: string | null): Promise<UiReloadOutcome> {
  const win = liveWindow(getWindow);
  // The bundle is already activated and serves at the next boot; there is just
  // nothing to load it into now.
  if (!win) return 'unverified';
  const version = target ?? undefined;
  sendApply(getWindow, { phase: 'reloading', version });
  settleWhenNavigated(win);
  const renderer = resolveRendererLoad();
  if (await loadAndVerify(win, renderer.path)) {
    // A healthy bundled page can be the fallback for a refused slot. Credit
    // the update only while the window still serves the verified target.
    if (renderer.kind === 'ota' && renderer.version === target && getCachedVersion() === target) return 'applied';
    sendApply(getWindow, { phase: 'error', version });
    return 'renderer-refused';
  }

  diagnostic("main.updater", "ERROR", "updater_new_ui_bundle_failed_to_load_rolling_back", '[updater] new UI bundle failed to load — rolling back');
  // Don't let an exhausted-retry rollback error skip the fallback reload below —
  // the user would be stranded on a broken renderer with no status (Medium 4).
  let outcome: UiReloadOutcome = 'rolled-back';
  try {
    await rollbackUI();
  } catch (err) {
    outcome = 'rollback-failed';
    diagnostic("main.updater", "ERROR", "updater_ui_rollback_failed_falling_back_anyway", '[updater] UI rollback failed — falling back anyway', err);
  }
  const win2 = liveWindow(getWindow);
  if (!win2) return outcome;
  sendApply(getWindow, { phase: 'rolled-back', version });
  settleWhenNavigated(win2);
  // A failed removal may have left the broken slot in place, even if
  // writing its rejection marker also failed. Bypass the cache entirely.
  const fallback = outcome === 'rollback-failed' ? resolveBundledRendererLoad().path : getRendererPath();
  await loadAndVerify(win2, fallback);
  return outcome;
}

/** The UI version in service right now: the OTA slot, else the bundled
 *  renderer. */
function servedUiVersion(): string {
  return getCachedVersion() ?? getAppDisplayVersion();
}

/** Swap in the staged bundle through the health-checked reload and journal
 *  the outcome against the version it replaced. */
async function activateUiAndJournal(
  getWindow: GetWindow,
  from: string,
  to: string | null,
  trigger: UpdateJournalTrigger,
  startedAt: number,
): Promise<UiReloadOutcome> {
  const outcome = await reloadWithUiHealthCheck(getWindow, to);
  recordUpdatePhase(uiOutcomeRecord(outcome, { from, to }, trigger, Date.now() - startedAt));
  return outcome;
}

// Apply server (if requested) then UI, and reload if either landed. Shared by
// the manual IPC apply and the boot/periodic poll. Args are "apply this",
// already resolved against update mode + server health by the caller.
async function applyUpdatesUnlocked(
  getWindow: GetWindow,
  applyServer: boolean,
  applyUi: boolean,
  trigger: UpdateJournalTrigger,
  beforeStop?: BeforeServerStop,
): Promise<ApplyRunResult | RestartConfirmation> {
  const offeredUi = updateCoordinator.getInput().otaOffer?.ui;
  // Surface progress before the multi-second, server-down reinstall so the UI
  // shows "Updating…" instead of a bare config-not-ready state (ENG-749).
  if (applyServer) {
    const input = updateCoordinator.getInput();
    const version = input.otaApply?.version ?? otaOfferVersion(input.otaOffer);
    sendApply(getWindow, { phase: 'downloading', ...(version ? { version } : {}) });
  }
  const serverResult = applyServer ? await applyServerUpdate(trigger, beforeStop) : { ok: true };
  if (serverResult.confirmation) return serverResult.confirmation;
  const serverOk = serverResult.ok;
  const outcome: OtaApplyOutcome = {};
  if (serverResult.landed) outcome.server = { landed: true, version: serverResult.landed.version };
  // Never activate a UI bundle on top of a server update that failed (and thus
  // rolled back to the old server) — the tandem coupling only holds when the
  // server is current. Defer the UI to the next pass.
  const uiFrom = servedUiVersion();
  if (applyUi && !serverOk) {
    diagnostic("main.updater", "WARNING", "updater_server_update_failed_deferring_ui_update_this_pass", '[updater] server update failed — deferring UI update this pass');
    if (lastUiOffer !== null) recordUpdatePhase({ channel: 'ui', phase: 'skipped', trigger, errorCode: 'server-update-failed', from: uiFrom, to: lastUiOffer || null });
  }
  const uiStartedAt = Date.now();
  const uiApplied = applyUi && serverOk ? await applyUIUpdate() : false;
  if (applyUi && serverOk && !uiApplied) {
    // Credit the version the apply actually tried: it re-reads the manifest.
    // An offer it never downloaded (withdrawn, quarantined, held for compat)
    // was stale, so the next Restart does not repeat the same no-op.
    const attempted = lastUiApplyAttempt();
    const durationMs = Date.now() - uiStartedAt;
    if (attempted) {
      recordUpdatePhase({ channel: 'ui', phase: 'failed', trigger, errorCode: 'not-applied', from: uiFrom, to: attempted, durationMs });
      sendApply(getWindow, { phase: 'error', version: attempted });
      outcome.ui = { result: 'failed', version: attempted };
    } else if (uiApplied === null && offeredUi) {
      recordUpdatePhase({ channel: 'ui', phase: 'failed', trigger, errorCode: 'manifest-unreachable', from: uiFrom, to: offeredUi.version ?? null, durationMs });
      sendApply(getWindow, { phase: 'error', version: offeredUi.version });
      outcome.ui = { result: 'failed', version: offeredUi.version };
    } else {
      if (lastUiOffer !== null) {
        recordUpdatePhase({ channel: 'ui', phase: 'skipped', trigger, errorCode: 'not-attempted', from: uiFrom, to: lastUiOffer || null, durationMs });
      }
      outcome.ui = { result: 'nothing', version: offeredUi?.version };
    }
  }
  // One offer, one attempt, one entry: the next check decides again whether
  // a UI is pending, so a later apply in the same session (a server-only
  // restart, say) is not journaled as a failed UI update.
  if (applyUi && serverOk) lastUiOffer = null;
  if (uiApplied) {
    // A UI bundle was swapped — verify it loads and roll back if not (R4).
    const to = lastUiApplyAttempt() ?? activatedUiVersion();
    const reloaded = await activateUiAndJournal(getWindow, uiFrom, to, trigger, uiStartedAt);
    const result = {
      applied: 'landed',
      unverified: 'landed',
      'renderer-refused': 'failed',
      'rolled-back': 'rolled-back',
      'rollback-failed': 'rolled-back',
    } as const;
    outcome.ui = { result: result[reloaded], version: to ?? undefined };
  } else if (applyServer && serverOk) {
    // Server-only update: reload the same (unchanged) renderer, no rollback.
    reload(getWindow);
  }
  updateCoordinator.feed({
    otaOffer: offerAfterApply(updateCoordinator.getInput().otaOffer, outcome),
    ...(applyServer && serverOk ? { server: null } : {}),
  });
  return applyRunResult({ serverTried: applyServer, serverOk, ui: outcome.ui });
}

function applyUpdates(
  getWindow: GetWindow,
  applyServer: boolean,
  applyUi: boolean,
  trigger: UpdateJournalTrigger,
  ticket?: ApplyRequestTicket,
): Promise<ApplyRunResult | RestartConfirmation> {
  return withUpdateMaintenance(async () => {
    applyRun.navigation?.cancel();
    if (ticket && !ticket.entered) {
      leaveQueue(ticket);
      // The apply it waited behind may have pushed over its progress.
      if (!applyStatusInFlight(updateCoordinator.getInput().otaApply)) {
        const version = otaOfferVersion(updateCoordinator.getInput().otaOffer);
        sendApply(getWindow, { phase: 'downloading', ...(version ? { version } : {}) });
      }
    }
    applyRun.running = true;
    try {
      return await applyUpdatesUnlocked(getWindow, applyServer, applyUi, trigger, ticket?.beforeStop);
    } finally {
      applyRun.running = false;
      // Not only after a reload: an apply with no window would otherwise hold
      // the overlay up.
      settleApplyProgress('apply-end');
    }
  });
}

// Detection only. Each channel reports its own errors so a confirmed update can
// still win when another channel is inconclusive.
export async function checkForUpdates(): Promise<UpdateCheckSummary> {
  const [ui, server, shell, shellAuto] = await Promise.all([
    checkForUIUpdate().then((result) => { rememberUiOffer(result); return result; }),
    checkServer(),
    checkForShellUpdate().catch((): ShellUpdateStatus => ({ available: false, error: true })),
    // The stateful shell updater owns background download/install. This call
    // coalesces the user's manual trigger with any boot/periodic check already
    // in flight; its snapshot is folded into the summary below so a manual
    // check can't report "up to date" while it is downloading or ready.
    checkShellAutoUpdate('manual').catch(() => undefined),
  ]);
  // On stable the legacy prod-only checkForShellUpdate() always reports nothing,
  // so the auto-updater is the only signal that a shell update is in flight.
  const shellAutoActive = !!shellAuto && shellAutoUpdateIsActive(shellAuto.phase);
  // A packaged stable or prod build whose shell updater never started has no
  // answer about the shell, and the legacy check above only covers prod: say
  // the check failed rather than "up to date".
  let buildKind: string | null;
  try { buildKind = buildKindStrict(); } catch { buildKind = null; }
  const shellUnanswered = !shell.available && shellUpdaterNeverStarted(
    app.isPackaged, buildKind, (shellAuto ?? getShellAutoUpdateSnapshot()).disabledReason,
  );
  // A pending stream repair is boot-only; the manual check must not offer it.
  const surfaceServer = server.updateAvailable && !server.repair;
  const summary = summarizeUpdateCheck({
    ui: { updateAvailable: ui.updateAvailable, newVersion: ui.newVersion, error: ui.error },
    server: { updateAvailable: surfaceServer, latestVersion: server.latestVersion, error: server.error, component: server.component },
    shell: shell.available
      ? { updateAvailable: true, version: shell.latestVersion, downloadUrl: shell.downloadUrl ?? undefined }
      : shellAutoActive
        ? { updateAvailable: true, version: shellAuto?.targetVersion }
        : { updateAvailable: false, error: shellUnanswered },
  });
  recordCheck(windowRef, {
    ui: { updateAvailable: ui.updateAvailable, newVersion: ui.newVersion, error: ui.error },
    server: { updateAvailable: surfaceServer, latestVersion: server.latestVersion, component: server.component, error: server.error },
  });
  // A healthy auto-updater whose feed lags latest.json must not raise a
  // Download banner for an update it will install itself.
  const autoSnap = shellAuto ?? getShellAutoUpdateSnapshot();
  rememberShellManual(shell, shellManualNoticeIsFallback(autoSnap.phase, autoSnap.recoverable));
  return summary;
}

function rememberShellManual(shell: ShellUpdateStatus, isFallback: boolean): void {
  // The coordinator reaches the renderer without passing its macOS filter, so
  // drop the installer notice here on a macOS the newest shell cannot run on.
  const notice = macosBlocksShellOffers(process.platform, process.getSystemVersion?.())
    ? null
    : manualNoticeAfterCheck(updateCoordinator.getInput().shellManual, shell, isFallback);
  lastShellStatus = notice
    ? { available: true, currentVersion: notice.currentVersion, latestVersion: notice.version, downloadUrl: notice.downloadUrl }
    : { available: false };
  updateCoordinator.feed({ shellManual: notice });
  if (notice) {
    liveWindow(windowRef)?.webContents.send(IPC.UI_UPDATE_STATUS, {
      phase: 'shell-available',
      version: notice.version,
      currentVersion: notice.currentVersion,
      downloadUrl: notice.downloadUrl ?? undefined,
    } satisfies OtaStatus);
  }
}

let statePushWired = false;

// Register unconditionally; each updater self-gates for unsupported builds.
export function registerUpdateHandlers(getWindow: GetWindow) {
  windowRef = getWindow;

  ipcMain.handle(IPC.UI_UPDATE_CHECK, () => checkForUpdates());
  ipcMain.handle(IPC.UI_SHELL_UPDATE_GET, () => lastShellStatus);
  // The legacy channel predates `'stale'`.
  ipcMain.handle(IPC.UI_UPDATE_APPLY, async (_event: unknown, options?: { force?: boolean }) => {
    const result = await handleApplyRequest(getWindow, options);
    return result === 'stale' ? false : result;
  });
  ipcMain.handle(IPC.UPDATE_STATE_GET, () => updateCoordinator.getState());
  ipcMain.handle(IPC.UPDATE_APPLY, (_event: unknown, options?: { force?: boolean; action?: UpdateAction }) => (
    handleUnifiedApply(getWindow, options)
  ));
  if (!statePushWired) {
    statePushWired = true;
    updateCoordinator.subscribe((state) => {
      liveWindow(getWindow)?.webContents.send(IPC.UPDATE_STATE, state);
    });
  }
  registerShellAutoUpdateHandlers();
}

async function confirmRunningTasks(): Promise<RestartConfirmation | null> {
  const runningTasks = await countRunningTasks();
  return runningTasks === 0 ? null : { confirm: true, runningTasks };
}

/** The renderer's apply request (ENG-3291). Exported for its test; the
 *  UI_UPDATE_APPLY handler is a one-line delegate. */
export async function handleApplyRequest(
  getWindow: GetWindow,
  options?: { force?: boolean },
): Promise<RestartRequestResult> {
  // A server update stops the sidecar, which ends every running turn. Unless
  // the renderer has already asked, report the count back and let it ask
  // (ENG-3291). A UI-only apply reloads the window and leaves turns running.
  // Neither the sidecar restart nor the reload ends desktop main, so the
  // shells in the user's terminal tabs keep running and their commands are
  // not counted here; requestShellInstall, which quits the app, counts them.
  // The last check already says whether a server update is pending (it is
  // what put the Restart in front of the user), so ask BEFORE the remote
  // re-check below: that check can take ten seconds, and the dialog must
  // open within three.
  const asked = !options?.force;
  let counted = false;
  if (asked && isServerRunning() && serverUpdatePending(lastServerCheck?.result)) {
    const confirmation = await confirmRunningTasks();
    if (confirmation) return confirmation;
    counted = true;
  }
  // Announce progress before the re-check, which can take ten seconds. The
  // request is queued from here, so no other apply's settle can clear it.
  const version = otaOfferVersion(updateCoordinator.getInput().otaOffer);
  sendApply(getWindow, { phase: 'downloading', ...(version ? { version } : {}) });
  applyRun.queued += 1;
  // The early count keeps the prompt responsive. Only explicit consent
  // survives queueing and the installer's own remote version lookup.
  const ticket: ApplyRequestTicket = { entered: false, beforeStop: asked ? confirmRunningTasks : undefined };
  try {
    return await runApplyRequest(getWindow, options, { asked, counted, version, ticket });
  } finally {
    leaveQueue(ticket);
    settleApplyProgress('request-end');
  }
}

async function runApplyRequest(
  getWindow: GetWindow,
  options: { force?: boolean } | undefined,
  ctx: { asked: boolean; counted: boolean; version: string | undefined; ticket: ApplyRequestTicket },
): Promise<RestartRequestResult> {
  const { asked, counted, version, ticket } = ctx;
  // A manual apply re-checks the server so it can't drift from the UI,
  // unless a check fresh enough preceded this call (the one the dialog
  // interrupted). A pending stream repair is excluded: it applies at boot,
  // and a user restarting for a UI update must not trigger a server
  // downgrade.
  const reusable = lastServerCheck && Date.now() - lastServerCheck.at <= APPLY_SERVER_CHECK_REUSE_MS
    ? lastServerCheck.result
    : null;
  const server = options?.force && reusable ? reusable : await checkServer();
  const applyServer = serverUpdatePending(server);
  recordCheck(getWindow, {
    server: { updateAvailable: applyServer, latestVersion: server.latestVersion, component: server.component, error: server.error },
  });
  // A server update the re-check found was never offered, so it still asks.
  if (applyServer && asked && !counted && isServerRunning()) {
    const confirmation = await confirmRunningTasks();
    if (confirmation) return confirmation;
  }
  try {
    const result = await applyUpdates(getWindow, applyServer, true, 'manual', ticket);
    if (typeof result === 'object') return result;
    return result === 'applied' ? true : result === 'stale' ? 'stale' : false;
  } catch (error) {
    // Name the failure so the banner offers Try again instead of going silent.
    diagnostic("main.updater", "ERROR", "updater_manual_apply_failed", '[updater] manual apply failed:', error);
    sendApply(getWindow, { phase: 'error', ...(version ? { version } : {}) });
    return false;
  }
}

export async function handleUnifiedApply(
  getWindow: GetWindow,
  options?: { force?: boolean; action?: UpdateAction },
): Promise<RestartRequestResult> {
  const step = resolveApplyAction(updateCoordinator.getState(), options?.action);
  const force = options?.force ? { force: true } : {};
  return dispatchApplyStep<RestartRequestResult>(step, {
    relaunch: () => requestShellInstall(force),
    reload: () => handleApplyRequest(getWindow, force),
    retry: () => checkShellAutoUpdate('retry'),
    download: () => downloadShellAutoUpdate(),
  });
}

// After the boot poll (server now current), re-verify a constrained OTA cache
// that booted bundled. If it's now compatible, swap it in through the
// health-checked reload (loadAndVerify + rollback-on-failure), so this
// post-verification load is protected the same way an apply-time reload is. If
// still incompatible/unverifiable it stays deferred (bundled) — never rolled
// back here; only a real renderer-load failure quarantines a bundle.
async function settleConstrainedCache(getWindow: GetWindow): Promise<void> {
  if (isServingOta()) return; // already serving an OTA bundle (unconstrained / verified)
  const from = servedUiVersion();
  const startedAt = Date.now();
  const outcome = await verifyServedUiCompat();
  if (outcome === 'verified' && isServingOta()) {
    diagnostic("main.updater", "INFO", "updater_constrained_ota_cache_verified_against_server_activating_with_health_check", '[updater] constrained OTA cache verified against server — activating with health check');
    await activateUiAndJournal(getWindow, from, activatedUiVersion(), 'boot', startedAt);
  }
}

export interface ShellUpdateStatus {
  available: boolean;
  currentVersion?: string; // installed shell (Electron app) CalVer
  latestVersion?: string;  // newest published shell CalVer
  downloadUrl?: string | null; // platform/channel installer URL, null if none
  /** The manifest was unreachable: no answer either way. */
  error?: boolean;
}

// Detection only and prod-only: non-prod builds must never receive a prod
// installer URL. Missing manifests or malformed versions fail closed.
export async function checkForShellUpdate(): Promise<ShellUpdateStatus> {
  let kind: string | null;
  try { kind = buildKindStrict(); } catch { kind = null; }
  if (kind !== 'prod') return { available: false };

  const manifest = await fetchManifest();
  // fetchManifest() turns network errors into null: no answer, not "no update".
  if (!manifest) return { available: false, error: true };
  const latestVersion = manifest.shellVersion;
  if (!latestVersion) return { available: false };

  const currentVersion = getAppDisplayVersion();
  if (!shellUpdateIsNewer(latestVersion, currentVersion)) return { available: false };

  return { available: true, currentVersion, latestVersion, downloadUrl: shellDownloadUrl(process.platform, kind, process.arch) };
}

export interface UpdatePollDeps {
  hasInternet(): Promise<boolean>;
  checkUi(): Promise<UpdateCheckResult>;
  checkServer(): Promise<ServerUpdateCheckResult>;
  checkShellManual(): Promise<ShellUpdateStatus>;
  getShellSnapshot(): Pick<ShellUpdateSnapshot, 'phase' | 'recoverable'>;
  isServerRunning(): boolean;
  /** Whether the sidecar's start refuses the home or its `uv`
   *  (`serverStartIsRefused`), so no server update applies. */
  startRefused(): Promise<boolean>;
  getMode(): 'auto' | 'manual';
  applyUpdates(applyServer: boolean, applyUi: boolean, trigger: UpdateJournalTrigger): Promise<boolean>;
  recordCheck(check: OtaCheck): void;
  onShellManual(status: ShellUpdateStatus): void;
}

/** Boot polls auto-apply; periodic polls only offer (`decideUpdateApply`). */
export async function runUpdatePoll(deps: UpdatePollDeps, autoApply: boolean): Promise<void> {
  // hasInternet() probes the OTA manifest host (GitHub Pages). The server
  // update lives on different hosts (git remote / PyPI) with its own
  // fail-safe checks, so a down manifest host must only skip the UI check —
  // never suppress a server update (which may be the fix a user needs).
  const manifestReachable = await deps.hasInternet();
  if (!manifestReachable) diagnostic("main.updater", "INFO", "updater_manifest_host_unreachable_checking_server_only", '[updater] manifest host unreachable — checking server only');

  const uiSkipped: UpdateCheckResult = { updateAvailable: false, applied: false };
  const [ui, server] = await Promise.all([
    manifestReachable ? deps.checkUi() : Promise.resolve(uiSkipped),
    deps.checkServer(),
  ]);
  rememberUiOffer(ui);

  // Shell notices are independent of OTA and never auto-applied. Poll the
  // ENG-849 manifest only when it's the fallback path — auto-update disabled
  // or terminally failed. When ENG-850 auto-update is enabled and healthy it
  // owns the shell update and its own poll+banner cover it, so this would be
  // a second redundant boot+4h check on prod (ENG-1739).
  const autoSnap = deps.getShellSnapshot();
  if (manifestReachable && shellManualNoticeIsFallback(autoSnap.phase, autoSnap.recoverable)) {
    const shell = await deps.checkShellManual().catch((): ShellUpdateStatus => ({ available: false, error: true }));
    deps.onShellManual(shell);
    if (shell.available) diagnostic("main.updater", "INFO", "updater_shell_update_available", `[updater] shell update available: ${shell.currentVersion} → ${shell.latestVersion}`);
  }

  // The stream repair is boot-only: a downgrade pill mid-session reads as
  // the app being confused, so a pending repair is never surfaced.
  const surfaceServer = server.updateAvailable && !server.repair;
  const report = (applyServer: boolean, applyUi: boolean) => deps.recordCheck(pollOfferCheck({
    ui: manifestReachable ? ui : null,
    server,
    surfaceServer,
    applyServer,
    applyUi,
  }));

  if (!ui.updateAvailable && !server.updateAvailable) {
    diagnostic("main.updater", "INFO", "updater_everything_up_to_date", '[updater] everything up to date');
    // A withdrawn release clears its offer.
    report(false, false);
    return;
  }

  if (ui.updateAvailable) diagnostic("main.updater", "INFO", "updater_ui_update_available", `[updater] UI update available: ${ui.newVersion}`);
  if (server.updateAvailable) diagnostic("main.updater", "INFO", "updater_server_update", `[updater] server update (${server.component ?? 'cowork-server'}): ${server.currentVersion} → ${server.latestVersion}`);

  // A UI held back only for server-compat is still a candidate when a server
  // update is also pending: the server-first apply brings the server current,
  // and applyUIUpdate re-checks compat against it in the same pass — so a
  // coordinated release doesn't strand the UI until the next restart.
  const uiCandidate = ui.updateAvailable || (!!ui.skippedReason && server.updateAvailable);
  if (ui.skippedReason && server.updateAvailable) {
    diagnostic("main.updater", "INFO", "updater_ui_deferred_for_compat_will_retry_after_the_server_update", `[updater] UI deferred for compat (${ui.skippedReason}); will retry after the server update`);
  }

  // A down server turns an "available" server update into a recovery action:
  // apply it regardless of mode (a newer build may be what fixes the boot),
  // unless the sidecar's start refused the home or its uv: then the server is
  // down by that refusal, and an update would run uv against that environment.
  const { applyServer, applyUi } = decideUpdateApply({
    serverUpdateAvailable: server.updateAvailable,
    uiUpdateAvailable: uiCandidate,
    serverDown: !deps.isServerRunning(),
    isBootCheck: autoApply,
    mode: deps.getMode(),
    repairOnly: !!server.repair,
    startRefused: server.updateAvailable && (await deps.startRefused()),
  });

  report(applyServer, applyUi);
  if (applyServer || applyUi) {
    if (applyServer && !deps.isServerRunning()) diagnostic("main.updater", "INFO", "updater_server_is_down_applying_server_update_to_recover", '[updater] server is down — applying server update to recover');
    await deps.applyUpdates(applyServer, applyUi, autoApply ? 'boot' : 'periodic');
    return;
  }
  if (!ui.updateAvailable && !surfaceServer) {
    diagnostic("main.updater", "INFO", "updater_stream_repair_pending_applies_at_the_next_boot_not_surfaced_mid_session", '[updater] stream repair pending — applies at the next boot, not surfaced mid-session');
  }
}

let otaPollTimer: ReturnType<typeof setInterval> | null = null;
let updatePollingStopped = false;

/* The quit drain's step. A quit that goes ahead stops the OTA and shell update
   polls before the drain stops the sidecar: a periodic check that found the
   sidecar down would otherwise apply a server update in the middle of the
   quit. A quit the user cancels never reaches the drain, so its polls keep
   running. */
export function stopUpdatePolling(): void {
  updatePollingStopped = true;
  if (otaPollTimer) clearInterval(otaPollTimer);
  otaPollTimer = null;
  stopShellAutoUpdatePolling();
}

// Start update polling: a boot check (may auto-apply in auto mode) plus a
// periodic re-check every 4h (banner only, never auto-applies). Gated by the
// caller to packaged, non-DEV builds. `atLaunch: false` is a start after setup,
// with the person already in the app: it offers updates and applies none.
export function initUpdater(
  getWindow: GetWindow,
  rendererReady: Promise<void>,
  getMode: () => 'auto' | 'manual',
  shellAutoUpdateEnabled = false,
  // Called once the boot poll settles; the renderer's loading gate awaits it so
  // it never routes into the app mid-update (ENG-749). Idempotent.
  onBootPollComplete: () => void = () => {},
  { atLaunch = true, launchWaiting = () => false }: { atLaunch?: boolean; launchWaiting?: () => boolean } = {},
) {
  windowRef = getWindow;
  configureShellAutoUpdate({
    enabled: shellAutoUpdateEnabled,
    getWindow,
    getMode,
  });
  onShellAutoUpdateSnapshot((snapshot) => updateCoordinator.feed({ shell: snapshot }));
  // The loading gate also waits on the shell boot check, so a shell update
  // installs before the app is shown. That install quits the app,
  // so it waits for the OTA boot apply below to settle first: a shell swap
  // landing on a half-written server reinstall is worse than a later install.
  let otaBootDone!: () => void;
  const otaBootSettled = new Promise<void>(resolve => { otaBootDone = resolve; });
  const shellBootSettled = startShellAutoUpdatePolling(rendererReady, otaBootSettled, {
    atLaunch,
    screen: { isWaiting: launchWaiting, onHold: (launchHold) => updateCoordinator.feed({ launchHold }) },
  });

  const deps: UpdatePollDeps = {
    hasInternet,
    checkUi: checkForUIUpdate,
    checkServer,
    checkShellManual: checkForShellUpdate,
    getShellSnapshot: getShellAutoUpdateSnapshot,
    isServerRunning,
    startRefused: serverStartIsRefused,
    getMode,
    applyUpdates: async (applyServer, applyUi, trigger) => (await applyUpdates(getWindow, applyServer, applyUi, trigger)) === 'applied',
    recordCheck: (check) => recordCheck(getWindow, check),
    onShellManual: (status) => rememberShellManual(status, true),
  };
  const poll = (autoApply: boolean) => runUpdatePoll(deps, autoApply);

  rendererReady.then(async () => {
    try {
      diagnostic("main.updater", "INFO", "updater_boot_check_mode", `[updater] boot check (mode: ${getMode()})...`);
      await poll(atLaunch).catch(err => diagnostic("main.updater", "ERROR", "updater_boot_check_failed", '[updater] boot check failed:', err));

      // The boot poll has now brought the server current (server-first). Re-verify
      // a constrained OTA cache that booted bundled (fail-closed) and, if it's now
      // compatible, swap it in through the health-checked reload so a corrupt or
      // hanging bundle still self-heals.
      if (atLaunch) await settleConstrainedCache(getWindow).catch(err => diagnostic("main.updater", "ERROR", "updater_compat_settle_failed", '[updater] compat settle failed:', err));
    } finally {
      otaBootDone();
      await shellBootSettled.catch(err => diagnostic("main.updater", "ERROR", "updater_shell_boot_check_failed", '[updater] shell boot check failed:', err));
      onBootPollComplete(); // release the loading gate, whatever the poll did
    }

    // A quit that began during the boot poll has already stopped polling.
    if (updatePollingStopped) return;
    const timer = setInterval(() => {
      diagnostic("main.updater", "INFO", "updater_periodic_check_mode", `[updater] periodic check (mode: ${getMode()})...`);
      poll(false).catch(err => diagnostic("main.updater", "ERROR", "updater_periodic_check_failed", '[updater] periodic check failed:', err));
    }, UPDATE_POLL_MS);

    // Don't let the interval keep the process alive. The quit drain stops it
    // (stopUpdatePolling).
    timer.unref?.();
    otaPollTimer = timer;
  });
}
