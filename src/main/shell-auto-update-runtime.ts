import { diagnostic } from '../shared/diagnostics';
import { app, ipcMain, type BrowserWindow } from 'electron';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { IPC } from '../shared/ipc-channels';
import { sendEvent } from './analytics';
import { resolveShellUpdateFeed } from '../shared/shell-update-feed';
import { compareUpdaterSemVer } from '../shared/version';
import { buildKindStrict } from './cowork-home';
import {
  createDefaultElectronUpdaterAdapter,
  createShellAutoUpdater,
  type ShellAutoUpdater,
} from './shell-auto-updater';
import type {
  ShellInstallSource,
  ShellUpdateChannel,
  ShellUpdateMode,
  ShellUpdateSnapshot,
  ShellUpdateTrigger,
} from './shell-update-state';
import { decideBootShellInstall } from './update-logic';
import { withUpdateMaintenance } from './update-maintenance';
import { SERVER_STOP_CEILING_MS, forceReapServer, isServerRunning, serverRestartPending, startServer, stopServer, withServerMaintenance } from './server-process';
import { countRunningTasks } from './running-tasks';
import { countUserTerminalJobs } from './factory/user-terminal-wiring';
import { holdQuitWriters, runQuitFlushes } from './quit-flush';
import { suspendCloseMarker } from './factory/close-marker';
import type { RestartRequestResult } from '../shared/restart-confirmation';

const CHECK_INTERVAL_MS = 4 * 60 * 60 * 1000;
/** While an update is downloaded and waiting for a restart, re-check more often:
 *  the pending artifact is what the user will actually install, so the fresher
 *  it is, the less chance of a restart landing on an already-superseded build. */
const PENDING_REFRESH_INTERVAL_MS = 30 * 60 * 1000;
const EVIDENCE_FILE = 'shell-update-target.json';
/** How long the boot gate waits on the shell check to tell a stranded update
 *  from a fresh download. Past this, the update is left to the banner. */
const DEFAULT_BOOT_INSTALL_WINDOW_MS = 10_000;
let bootInstallWindowMs = DEFAULT_BOOT_INSTALL_WINDOW_MS;
/** How long every other launch waits to learn whether there is an update. */
const DEFAULT_LAUNCH_CHECK_WINDOW_MS = 5_000;
let launchCheckWindowMs = DEFAULT_LAUNCH_CHECK_WINDOW_MS;
/** A download with no progress for this long stops holding the launch screen. */
const DEFAULT_LAUNCH_STALL_MS = 30_000;
let launchStallMs = DEFAULT_LAUNCH_STALL_MS;

interface DownloadedTargetEvidence {
  targetVersion: string;
  channel: ShellUpdateChannel;
  downloadedAt: string;
  /** Written before a boot auto-install, so a launch still on the old version
   *  knows that attempt failed and does not retry it (ENG-2764). */
  bootInstallAttemptedTarget?: string;
  /** Who asked for the most recent install of this target. Kept apart from
   *  the marker above: the marker stays after a failed boot install to stop a
   *  retry loop, while a later Restart click must still report as `user`. */
  installSource?: ShellInstallSource;
  /** The relaunch verdict for this target has been handed to a renderer once.
   *  Set when a failed install's evidence is rewritten at launch, so later
   *  launches on the old version do not report `relaunched` again. */
  relaunchReported?: boolean;
}

type GetWindow = () => BrowserWindow | null;

let controller: ShellAutoUpdater | null = null;
const snapshotListeners = new Set<(snapshot: ShellUpdateSnapshot) => void>();

/** Called at once with the current snapshot, then on every change. */
export function onShellAutoUpdateSnapshot(listener: (snapshot: ShellUpdateSnapshot) => void): () => void {
  snapshotListeners.add(listener);
  listener(getShellAutoUpdateSnapshot());
  return () => { snapshotListeners.delete(listener); };
}

function publishSnapshot(snapshot: ShellUpdateSnapshot): void {
  snapshotListeners.forEach((listener) => listener(snapshot));
}
// Target of a boot auto-install that already failed. Kept until the target
// changes or installs, and carried into every evidence write for it.
let priorBootInstallTarget: string | null = null;
// The most recent install attempt the evidence records, boot or user. An
// attempted target is never stranded: that install already failed and fell
// back to the banner, where the user decides.
let attemptedInstall: { target: string; source: ShellInstallSource } | null = null;
// Target whose relaunch verdict was already reported; carried into evidence
// writes for it so a later launch on the old version stays quiet.
let reportedTarget: string | null = null;
// Target an earlier launch downloaded but this launch is not running, and not
// yet tried as a boot install. Only then is a boot install possible, so only
// then does the boot gate wait on the shell check.
let strandedTarget: string | null = null;
let currentSnapshot: ShellUpdateSnapshot = {
  phase: 'disabled',
  mode: 'auto',
  channel: 'preview',
  currentVersion: 'unknown',
  disabledReason: 'not-initialized',
};

/** A target whose install already failed, by a boot install or a Restart click. */
function attemptedTarget(): string | null {
  return priorBootInstallTarget ?? attemptedInstall?.target ?? null;
}

function evidencePath(): string {
  return path.join(app.getPath('userData'), EVIDENCE_FILE);
}

function readEvidence(): DownloadedTargetEvidence | null {
  try {
    const parsed = JSON.parse(fs.readFileSync(evidencePath(), 'utf8')) as Partial<DownloadedTargetEvidence>;
    if (
      typeof parsed.targetVersion !== 'string'
      || (parsed.channel !== 'prod' && parsed.channel !== 'stable')
      || typeof parsed.downloadedAt !== 'string'
      || (parsed.bootInstallAttemptedTarget !== undefined
        && typeof parsed.bootInstallAttemptedTarget !== 'string')
      || (parsed.installSource !== undefined
        && parsed.installSource !== 'user' && parsed.installSource !== 'boot')
      || (parsed.relaunchReported !== undefined && typeof parsed.relaunchReported !== 'boolean')
    ) return null;
    return parsed as DownloadedTargetEvidence;
  } catch {
    return null;
  }
}

let lastEvidenceVersion: string | null = null;

/** Write the evidence file, reporting whether it actually landed. */
function persistEvidence(evidence: DownloadedTargetEvidence): boolean {
  try {
    fs.writeFileSync(evidencePath(), `${JSON.stringify(evidence, null, 2)}\n`, 'utf8');
    return true;
  } catch (error) {
    diagnostic("main.shell-auto-update-runtime", "WARNING", "shell_updater_could_not_persist_downloaded_target", '[shell-updater] could not persist downloaded target:', error);
    return false;
  }
}

/** Exported for tests; only `onSnapshot` calls it in production. */
export function writeEvidence(snapshot: ShellUpdateSnapshot): void {
  if (!snapshot.targetVersion) return;
  // An install is starting: record who asked, so the relaunch verdict can
  // credit the right path. The anti-loop marker is carried, not replaced.
  if (snapshot.phase === 'installing') {
    persistEvidence({
      targetVersion: snapshot.targetVersion,
      channel: snapshot.channel,
      downloadedAt: new Date().toISOString(),
      ...(priorBootInstallTarget === snapshot.targetVersion
        ? { bootInstallAttemptedTarget: priorBootInstallTarget }
        : {}),
      installSource: snapshot.installSource ?? 'user',
    });
    attemptedInstall = { target: snapshot.targetVersion, source: snapshot.installSource ?? 'user' };
    reportedTarget = null;
    return;
  }
  if (snapshot.phase !== 'ready-to-install') return;
  // Background refreshes republish the snapshot twice per poll with the same
  // pending target; only a changed target is worth rewriting to disk.
  if (snapshot.targetVersion === lastEvidenceVersion) return;
  const persisted = persistEvidence({
    targetVersion: snapshot.targetVersion,
    channel: snapshot.channel,
    downloadedAt: new Date().toISOString(),
    ...(priorBootInstallTarget === snapshot.targetVersion
      ? { bootInstallAttemptedTarget: priorBootInstallTarget }
      : {}),
    // A re-found download of a target that already failed an install keeps
    // that record, so the next launch does not treat it as stranded or
    // report its relaunch verdict twice.
    ...(attemptedInstall?.target === snapshot.targetVersion ? { installSource: attemptedInstall.source } : {}),
    ...(reportedTarget === snapshot.targetVersion ? { relaunchReported: true } : {}),
  });
  // Only a target actually on disk may be skipped next time.
  if (persisted) lastEvidenceVersion = snapshot.targetVersion;
}

/** Record a boot auto-install before attempting it. False if the record did
 *  not land, in which case the attempt must not be made. */
function markBootInstallAttempt(snapshot: ShellUpdateSnapshot): boolean {
  if (!snapshot.targetVersion) return false;
  if (!persistEvidence({
    targetVersion: snapshot.targetVersion,
    channel: snapshot.channel,
    downloadedAt: new Date().toISOString(),
    bootInstallAttemptedTarget: snapshot.targetVersion,
    installSource: 'boot',
  })) return false;
  priorBootInstallTarget = snapshot.targetVersion;
  lastEvidenceVersion = snapshot.targetVersion;
  return true;
}

function clearEvidence(): void {
  lastEvidenceVersion = null;
  try { fs.unlinkSync(evidencePath()); } catch (error) {
    if ((error as NodeJS.ErrnoException | null)?.code !== 'ENOENT') diagnostic("main.shell-auto-update-runtime", "WARNING", "shell_updater_could_not_clear_target_evidence", '[shell-updater] could not clear target evidence:', error);
  }
}

export function reconcileDownloadedTarget(
  currentVersion: string,
  evidence: DownloadedTargetEvidence | null,
): Pick<ShellUpdateSnapshot, 'phase' | 'targetVersion' | 'recoverable' | 'errorCode' | 'errorMessage' | 'lastInstall'> {
  if (!evidence) return { phase: 'idle' };
  const comparison = compareUpdaterSemVer(currentVersion, evidence.targetVersion);
  const applied = comparison !== null && comparison >= 0;
  // The recorded source wins. The marker alone cannot tell a boot install
  // from a later Restart click, because it stays after a failed boot install
  // to stop a retry loop; without a recorded source it is the best guess.
  const source: ShellInstallSource = evidence.installSource
    ?? (evidence.bootInstallAttemptedTarget === evidence.targetVersion ? 'boot' : 'user');
  // One relaunch verdict per install attempt: a launch that already handed it
  // to a renderer rewrote the evidence with `relaunchReported`.
  const lastInstall = evidence.relaunchReported
    ? undefined
    : { applied, version: currentVersion, expected: evidence.targetVersion, source };
  if (applied) return { phase: 'complete', lastInstall };
  return {
    phase: 'failed',
    lastInstall,
    targetVersion: evidence.targetVersion,
    recoverable: true,
    errorCode: 'install-not-applied',
    errorMessage: `Relaunched on ${currentVersion}; expected ${evidence.targetVersion}`,
  };
}

function liveWindow(getWindow: GetWindow): BrowserWindow | null {
  const win = getWindow();
  return win && !win.isDestroyed() ? win : null;
}

export function configureShellAutoUpdate(options: {
  enabled: boolean;
  getWindow: GetWindow;
  getMode: () => ShellUpdateMode;
  /** Test seams. Production uses the defaults. */
  timings?: { bootInstallWindowMs?: number; installLaunchWindowMs?: number; launchCheckWindowMs?: number; launchStallMs?: number };
}): ShellUpdateSnapshot {
  bootInstallWindowMs = options.timings?.bootInstallWindowMs ?? DEFAULT_BOOT_INSTALL_WINDOW_MS;
  launchCheckWindowMs = options.timings?.launchCheckWindowMs ?? DEFAULT_LAUNCH_CHECK_WINDOW_MS;
  launchStallMs = options.timings?.launchStallMs ?? DEFAULT_LAUNCH_STALL_MS;
  let buildKind: string | null;
  try { buildKind = buildKindStrict(); } catch { buildKind = null; }
  const feed = resolveShellUpdateFeed(buildKind, process.platform);
  const mode = options.getMode();
  const currentVersion = app.getVersion();

  if (!options.enabled || !app.isPackaged || !feed) {
    currentSnapshot = {
      phase: 'disabled',
      mode,
      channel: buildKind === 'prod' || buildKind === 'stable' ? buildKind : 'preview',
      currentVersion,
      disabledReason: !options.enabled
        ? 'rollout-disabled'
        : !app.isPackaged
          ? 'not-packaged'
          : 'unsupported-channel-or-platform',
    };
    publishSnapshot(currentSnapshot);
    return currentSnapshot;
  }

  const evidence = readEvidence();
  // Stable and prod may share an Electron userData directory. Never reconcile
  // durable evidence from another feed as if it belonged to this channel.
  const channelEvidence = evidence?.channel === feed.channel ? evidence : null;
  const reconciled = reconcileDownloadedTarget(currentVersion, channelEvidence);
  priorBootInstallTarget = channelEvidence?.bootInstallAttemptedTarget ?? null;
  attemptedInstall = channelEvidence?.installSource
    ? { target: channelEvidence.targetVersion, source: channelEvidence.installSource }
    : null;
  reportedTarget = null;
  // A target that already failed an install, by a boot install or a Restart
  // click, is not stranded: it fell back to the banner and stays there.
  const attempted = attemptedTarget();
  strandedTarget = reconciled.phase === 'failed' && reconciled.targetVersion !== attempted
    ? reconciled.targetVersion ?? null
    : null;
  // Stranded evidence stays on disk until the boot check has answered, so a
  // crash in between does not lose the record (settleStrandedEvidence).
  // Another channel's record is left alone: deleting it would lose that
  // channel's pending install and its relaunch verdict.
  if (channelEvidence && !strandedTarget) clearEvidence();
  // A failed install must be remembered even through a launch that never
  // reaches ready-to-install (offline, say), so rewrite its record now. The
  // relaunch verdict goes to the renderer this launch, so mark it reported.
  if (channelEvidence && attempted && reconciled.phase === 'failed') {
    reportedTarget = channelEvidence.targetVersion;
    persistEvidence({ ...channelEvidence, relaunchReported: true });
  }

  currentSnapshot = {
    ...reconciled,
    mode,
    channel: feed.channel,
    currentVersion,
  };

  controller = createShellAutoUpdater({
    adapter: createDefaultElectronUpdaterAdapter(mode === 'auto'),
    initialSnapshot: currentSnapshot,
    installLaunchWindowMs: options.timings?.installLaunchWindowMs,
    onSnapshot(snapshot) {
      currentSnapshot = snapshot;
      writeEvidence(snapshot);
      liveWindow(options.getWindow)?.webContents.send(IPC.SHELL_UPDATE_STATUS, snapshot);
      publishSnapshot(snapshot);
    },
    onFailure(report) {
      // Full detail, stack included, to the app log ONLY — never the UI (which
      // shows the classified message) and never the analytics endpoint (no PII).
      const target = report.targetVersion ? ` → ${report.targetVersion}` : '';
      diagnostic("main.shell-auto-update-runtime", "ERROR", "shell_updater_failed_trigger_recoverable_on",
        `[shell-updater] ${report.phase} failed (${report.code}, trigger=${report.trigger ?? 'unknown'}, `
        + `recoverable=${report.recoverable}) on ${feed.channel} ${report.currentVersion}${target}:`,
        report.error,
      );
      // A benign check failure no longer raises a banner, so a persistently
      // broken feed would otherwise be invisible. Emit a structured, PII-free
      // signal (codes and versions only) so ops can spot it without a user
      // report. pending_update separates a real download/install failure from a
      // check that never found an update.
      sendEvent('ANTONAPP_SHELL_UPDATE_FAILED', {
        phase: report.phase,
        code: report.code,
        trigger: report.trigger ?? 'unknown',
        channel: report.channel,
        recoverable: String(report.recoverable),
        pending_update: String(Boolean(report.targetVersion)),
        current_version: report.currentVersion,
        target_version: report.targetVersion ?? 'none',
      });
    },
  });
  diagnostic("main.shell-auto-update-runtime", "INFO", "shell_updater_configured_feed_mode", `[shell-updater] configured ${feed.channel} feed (${feed.url}, mode: ${mode})`);
  publishSnapshot(currentSnapshot);
  return currentSnapshot;
}

export function getShellAutoUpdateSnapshot(): ShellUpdateSnapshot {
  return controller?.getSnapshot() ?? currentSnapshot;
}

export async function checkShellAutoUpdate(trigger: ShellUpdateTrigger): Promise<ShellUpdateSnapshot> {
  await controller?.check(trigger);
  return getShellAutoUpdateSnapshot();
}

export async function downloadShellAutoUpdate(): Promise<ShellUpdateSnapshot> {
  await controller?.download();
  return getShellAutoUpdateSnapshot();
}

/** How long the install waits for the sidecar to exit before reaping it: the
 *  stop's own worst case (prepare-shutdown + SIGTERM + SIGKILL grace), shared
 *  with the quit drain in app.ts, so a slow but clean stop is never reaped
 *  half a second from finishing, while a wedged python still cannot pin the
 *  restart. */
const INSTALL_STOP_CEILING_MS = SERVER_STOP_CEILING_MS;

/** Stop the sidecar, bounded, so the shell never exits with a turn still being
 *  written (ENG-3291). On macOS `quitAndInstall` tears the process down before
 *  `before-quit` can drain, so the stop has to happen here, before the hand-off
 *  to the updater. Runs inside the server lifecycle lock the caller holds; the
 *  lock is re-entrant. */
async function stopServerForInstall(): Promise<void> {
  const stopped = await Promise.race([
    stopServer().then(() => true),
    new Promise<boolean>(resolve => setTimeout(() => resolve(false), INSTALL_STOP_CEILING_MS)),
  ]);
  if (stopped) return;
  diagnostic("main.shell-auto-update-runtime", "WARNING", "shell_updater_sidecar_did_not_stop_before_the_install_ceiling_force_reaping_it", '[shell-updater] sidecar did not stop before the install ceiling; force-reaping it');
  await Promise.race([
    forceReapServer(),
    new Promise<void>(resolve => setTimeout(resolve, 2_000)),
  ]);
}

/** Install the downloaded shell update now. The sidecar is stopped first, so
 *  any running turn is ended by a clean stop rather than by the shell's exit.
 *  Callers that can ask the user first go through `requestShellInstall`.
 *
 *  The install is frozen (`installing`) BEFORE the stop. A background refresh
 *  that finds a newer build during the stop is refused rather than moving the
 *  target under us, which would leave the window open on a stopped sidecar.
 *  If the install then does not proceed, because the stop threw, the
 *  installer threw or reported an error event, or the app did not begin
 *  quitting within the launch window, the sidecar is started again and the
 *  install is re-armed, so the app the user still has open keeps its backend.
 *  The same happens when the installer fails after the app began quitting. */
export async function installShellAutoUpdate(source: ShellInstallSource = 'user'): Promise<boolean> {
  return (await queueShellInstall(source, false)) === true;
}

async function queueShellInstall(source: ShellInstallSource, checkTasks: boolean): Promise<RestartRequestResult> {
  if (!controller) return false;
  return withUpdateMaintenance(() => withServerMaintenance(async () => {
    // Another apply may have held either queue since the first count.
    if (checkTasks) {
      const runningTasks = await countRunningTasks();
      if (runningTasks === null || runningTasks > 0) return { confirm: true, runningTasks };
    }
    const active = controller;
    if (!active?.beginInstall(source)) return false;
    // A sidecar waiting to restart counts: the stop below cancels that restart.
    const wasRunning = isServerRunning() || serverRestartPending();
    let launched = false;
    let resumeWriters: (() => void) | null = null;
    let resumeCloseMarker: (() => void) | null = null;
    try {
      await stopServerForInstall();
      // macOS quits inside quitAndInstall before before-quit can drain, so
      // writes still queued for disk are flushed here. New writes stay held
      // until the app quits or the install is abandoned.
      resumeWriters = holdQuitWriters();
      if (!(await runQuitFlushes())) {
        diagnostic("main.shell-auto-update-runtime", "WARNING", "shell_updater_quit_flush_did_not_finish", '[shell-updater] pending writes did not finish before the install');
      }
      /* An install is a clean quit, and macOS can end this process inside
         quitAndInstall before the drain that removes the run marker. An
         install that does not go ahead puts the marker back. */
      resumeCloseMarker = suspendCloseMarker();
      // Resolves true only once the app has begun quitting. A normal return
      // from electron-updater's quitAndInstall() is not that: the installer
      // can fail and report it as an `error` event, and macOS can fail while
      // Squirrel stages the bundle after the call returns.
      launched = await active.launchInstall();
    } catch (error) {
      active.abortInstall(error);
    }
    const undoHandOff = async () => {
      resumeWriters?.();
      resumeCloseMarker?.();
      if (wasRunning) await restoreServerAfterAbortedInstall();
    };
    if (launched) {
      undoIfInstallFailsAfterQuitBegan(active, () => { void undoHandOff(); });
      return true;
    }
    await undoHandOff();
    return false;
  }));
}

/* Squirrel.Mac can still fail after the app began quitting for the update:
   the install goes back to ready-to-install and the app keeps running. Then
   undo the hand-off, as for an install that never launched. A quit that goes
   ahead ends the process with the install still at installing. */
function undoIfInstallFailsAfterQuitBegan(active: ShellAutoUpdater, undo: () => void): void {
  let unsubscribe: (() => void) | null = null;
  let done = false;
  unsubscribe = active.subscribe((snapshot) => {
    if (done || snapshot.phase === 'installing') return;
    done = true;
    unsubscribe?.();
    undo();
  });
  if (done) unsubscribe();
}

async function restoreServerAfterAbortedInstall(): Promise<void> {
  try {
    const result = await startServer();
    if (!result.ok) diagnostic("main.shell-auto-update-runtime", "ERROR", "shell_updater_sidecar_did_not_restart_after_the_aborted_install", '[shell-updater] sidecar did not restart after the aborted install:', result.reason);
  } catch (error) {
    diagnostic("main.shell-auto-update-runtime", "ERROR", "shell_updater_sidecar_restart_after_the_aborted_install_threw", '[shell-updater] sidecar restart after the aborted install threw:', error);
  }
}

/** The renderer's install request (ENG-3291). Unless forced, a restart that
 *  would end running work is reported back for confirmation instead of
 *  performed: `runningTasks` is the sidecar's count, or null when it did not
 *  answer in time, and the renderer asks either way. The install also quits
 *  desktop main, which ends the shell in each of the user's terminal tabs, so
 *  `terminalJobs` counts the tabs that run a command, and a count above 0
 *  asks even when no task runs. The two reads run at once:
 *  RUNNING_TASKS_TIMEOUT_MS bounds the sidecar's, and forkShellHost's
 *  foreground timeout bounds each tab's answer. */
export async function requestShellInstall(options: { force?: boolean } = {}): Promise<RestartRequestResult> {
  if (!controller) return false;
  if (controller.getSnapshot().phase !== 'ready-to-install') return false;
  if (!options.force) {
    const [runningTasks, terminalJobs] = await Promise.all([countRunningTasks(), countUserTerminalJobs()]);
    if (runningTasks === null || runningTasks > 0 || terminalJobs > 0) {
      return { confirm: true, runningTasks, terminalJobs };
    }
  }
  return queueShellInstall('user', !options.force);
}

export function registerShellAutoUpdateHandlers(): void {
  ipcMain.handle(IPC.SHELL_UPDATE_GET, () => getShellAutoUpdateSnapshot());
  ipcMain.handle(IPC.SHELL_UPDATE_CHECK, () => checkShellAutoUpdate('manual'));
  ipcMain.handle(IPC.SHELL_UPDATE_DOWNLOAD, () => downloadShellAutoUpdate());
  ipcMain.handle(IPC.SHELL_UPDATE_INSTALL, (_event: unknown, options?: { force?: boolean }) => (
    requestShellInstall(options ?? {})
  ));
}

/** Resolve true once `predicate` holds for the controller's snapshot, or
 *  false after `timeoutMs`. */
function waitForSnapshot(
  predicate: (snapshot: ShellUpdateSnapshot) => boolean,
  timeoutMs: number,
): Promise<boolean> {
  return new Promise(resolve => {
    let unsubscribe: (() => void) | null = null;
    let done = false;
    const finish = (met: boolean) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      unsubscribe?.();
      resolve(met);
    };
    const timer = setTimeout(() => finish(false), timeoutMs);
    unsubscribe = controller?.subscribe(snapshot => {
      if (predicate(snapshot)) finish(true);
    }) ?? null;
    if (done) unsubscribe?.();
    if (!controller) finish(true);
  });
}

/** The boot check has answered whether a ready update was already on disk: a
 *  cached replay reaches ready-to-install with no bytes, a fresh download moves
 *  bytes first. */
function bootCheckAnswered(snapshot: ShellUpdateSnapshot): boolean {
  if (snapshot.phase === 'checking') return false;
  if (snapshot.phase === 'downloading') return Boolean(snapshot.bytesTransferred);
  return true;
}

/** Install a ready update before the app is shown: one the launch screen held
 *  for, or one an earlier launch downloaded and never installed (ENG-2764).
 *  Returns whether the install was handed to the updater. */
async function installAtLaunch(launchHeld: boolean): Promise<boolean> {
  const snapshot = getShellAutoUpdateSnapshot();
  if (!decideBootShellInstall({
    phase: snapshot.phase,
    mode: snapshot.mode,
    bytesTransferred: snapshot.bytesTransferred,
    launchHeld,
    targetVersion: snapshot.targetVersion,
    priorAttemptTarget: attemptedTarget(),
  })) return false;
  // A scheduled run can already be going. Leave the update to the banner, whose
  // Restart asks first, and do not count this as an attempt.
  if (await countRunningTasks() !== 0) return false;
  if (!markBootInstallAttempt(snapshot)) return false;

  diagnostic("main.shell-auto-update-runtime", "INFO", "shell_updater_installing_downloaded_by_an_earlier_launch", `[shell-updater] installing ${snapshot.targetVersion} at launch`);
  return installShellAutoUpdate('boot').catch(error => {
    diagnostic("main.shell-auto-update-runtime", "ERROR", "shell_updater_stranded_install_failed", '[shell-updater] launch install failed:', error);
    return false;
  });
}

/** The boot check has answered for a stranded target. A cached replay has
 *  just rewritten the evidence at ready-to-install, so it stays; any other
 *  answer (nothing found, a fresh download, a failure, or no answer in time)
 *  means the old record is stale and goes, so the next launch does not wait. */
function settleStrandedEvidence(): void {
  if (getShellAutoUpdateSnapshot().phase === 'ready-to-install') return;
  clearEvidence();
}

/** The launch screen, as the shell updater sees it. */
export interface LaunchScreen {
  /** Whether the renderer is held on the launch screen. False on sign-in and
   *  setup, where a restart would interrupt the person. */
  isWaiting: () => boolean;
  /** Told when the launch starts and stops waiting on a download. */
  onHold: (holding: boolean) => void;
}

let skipHold: (() => void) | null = null;

/** The person chose to open the app before the download finished. It carries
 *  on in the background and installs on quit. */
export function skipLaunchUpdate(): void {
  skipHold?.();
}

/** Hold the launch screen until the download is ready. Resolves false when the
 *  person skips, the download fails, or it makes no progress for the stall
 *  window. A slow download that keeps moving holds for as long as it needs. */
function holdForDownload(screen: LaunchScreen): Promise<boolean> {
  return new Promise(resolve => {
    let stall: ReturnType<typeof setTimeout> | undefined;
    let unsubscribe = () => {};
    let done = false;
    const settle = (ready: boolean) => {
      if (done) return;
      done = true;
      clearTimeout(stall);
      unsubscribe();
      skipHold = null;
      screen.onHold(false);
      resolve(ready);
    };
    skipHold = () => settle(false);
    screen.onHold(true);
    unsubscribe = controller?.subscribe(({ phase }) => {
      if (done) return;
      if (phase !== 'available' && phase !== 'downloading') return settle(phase === 'ready-to-install');
      clearTimeout(stall);
      stall = setTimeout(() => settle(false), launchStallMs);
    }) ?? unsubscribe;
    if (done) unsubscribe();
  });
}

/** Starts shell update polling. The returned promise settles once the shell is
 *  done with the loading gate. With a launch screen, a download found by the
 *  boot check holds the gate and then installs. An update an earlier launch
 *  left uninstalled is installed either way. `atLaunch: false` only polls.
 *  `otaBootSettled` resolves when the OTA boot apply is over: the install
 *  quits the app, so it must not start while a server or UI apply is
 *  mid-flight. */
export function startShellAutoUpdatePolling(
  rendererReady: Promise<void>,
  otaBootSettled: Promise<void> = Promise.resolve(),
  { atLaunch = true, screen }: { atLaunch?: boolean; screen?: LaunchScreen } = {},
): Promise<void> {
  if (!controller) return Promise.resolve();
  return rendererReady.then(async () => {
    void checkShellAutoUpdate('boot').catch(error => {
      diagnostic("main.shell-auto-update-runtime", "ERROR", "shell_updater_boot_check_failed", '[shell-updater] boot check failed:', error);
    });
    schedulePeriodicChecks();
    if (!atLaunch) return;
    const holds = screen && getShellAutoUpdateSnapshot().mode === 'auto' ? screen : null;
    const stranded = strandedTarget !== null;
    if (!stranded && !holds) return;
    const startedAt = Date.now();
    const answered = await waitForSnapshot(
      holds ? ({ phase }) => phase !== 'checking' : bootCheckAnswered,
      stranded ? bootInstallWindowMs : launchCheckWindowMs,
    );
    let ready = answered;
    const found = getShellAutoUpdateSnapshot();
    if (answered && holds && (found.phase === 'available' || found.phase === 'downloading')) {
      ready = found.targetVersion !== attemptedTarget() && await holdForDownload(holds);
    }
    if (stranded) settleStrandedEvidence();
    if (!ready) return;
    await otaBootSettled;
    // Only an update left by an earlier launch, replayed from disk within
    // seconds, installs without the launch screen being up.
    const replayed = stranded && !getShellAutoUpdateSnapshot().bytesTransferred;
    if (!replayed && !holds?.isWaiting()) return;
    const install = installAtLaunch(holds !== null);
    // A replayed install gets what the check left of one window: an installer
    // that neither quits nor errors must not hold the gate for the whole
    // launch window. After a download the gate waits for the outcome, so the
    // app does not open only to quit.
    if (!replayed) {
      await install;
      return;
    }
    const handoffBudget = Math.max(0, bootInstallWindowMs - (Date.now() - startedAt));
    await Promise.race([
      install,
      new Promise<void>(resolve => setTimeout(resolve, handoffBudget)),
    ]);
  });
}

/** How long between scheduled checks for a given phase. Every 30 minutes while
 *  an install is pending, so the artifact stays fresh, and while a check,
 *  download or install is in flight, so the controller's stall guard (which only runs
 *  from `check()`) releases a stalled one within 30 minutes of its threshold
 *  rather than at the 4-hour tick. Every 4 hours otherwise. */
export function periodicCheckIntervalFor(phase: ShellUpdateSnapshot['phase']): number {
  return phase === 'ready-to-install' || phase === 'checking' || phase === 'downloading' || phase === 'installing'
    ? PENDING_REFRESH_INTERVAL_MS
    : CHECK_INTERVAL_MS;
}

let periodicTimer: ReturnType<typeof setInterval> | null = null;
let periodicChecksStopped = false;

/** Stops the periodic shell update checks for the rest of the run. The quit
 *  drain calls it through updater.ts's stopUpdatePolling, so a quit the user
 *  cancels keeps them running. */
export function stopShellAutoUpdatePolling(): void {
  periodicChecksStopped = true;
  if (periodicTimer) clearInterval(periodicTimer);
  periodicTimer = null;
}

function schedulePeriodicChecks(): void {
  if (periodicChecksStopped) return;
  let lastCheckAt = Date.now();
  // One timer at the shorter cadence, gated on when a check is actually due.
  const timer = setInterval(() => {
    const due = periodicCheckIntervalFor(getShellAutoUpdateSnapshot().phase);
    if (Date.now() - lastCheckAt < due) return;
    lastCheckAt = Date.now();
    void checkShellAutoUpdate('periodic').catch(error => {
      diagnostic("main.shell-auto-update-runtime", "ERROR", "shell_updater_periodic_check_failed", '[shell-updater] periodic check failed:', error);
    });
  }, PENDING_REFRESH_INTERVAL_MS);
  timer.unref?.();
  periodicTimer = timer;
}
