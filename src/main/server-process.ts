import { diagnostic } from '../shared/diagnostics';
// Spawns the cowork-server FastAPI backend and waits for /health to come up.
//
// In dev: `uv run cowork-server` from the sibling cowork-server directory
// so local source edits are picked up immediately.
//
// In production (packaged Electron or web): runs the `cowork-server`
// binary installed via `uv tool install cowork-server`. No bundled source
// directory needed — the installer handles package installation.

import { spawn, execFile, ChildProcess } from 'child_process';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as http from 'http';
import * as net from 'net';
import * as os from 'os';
import * as path from 'path';
import { app, session } from 'electron';
import {
  readActiveAccount,
  resolveAccountRoot,
  sidecarEnvForSession,
  orgStoreEnv,
  orgStoreRoot,
  readActiveOrg,
  readOrgClaim,
  type ActiveAccount,
} from './account-data';
import { accountDataRoot, ensureAccountDataRoot, coworkHome, buildKind, readEnvFile } from './cowork-home';
import { factorySessionAccountId } from './token-store';
import { HOME_PASS_WAIT_LIMIT_MS, untilHomePassFinishes } from './home-pass-gate';
import { type PrivateFolderError, readOwnTextFileSync, refusalOfHome, setHomeRefusedHook, startRefusalOfHome, throwIfFileRefused, toolEnvironmentRefusal } from './private-files';
import { takeConnectorSecrets } from '../shared/connector-credentials';
import { DEFAULT_SERVER_PORT } from '../shared/server-port';
import { loadBundledServerCredentials } from './credential-provisioning';
import { MINDS_API_HOST, MINDS_AUTH_HOST, MINDS_ENV_SLUG } from './minds-urls';
import { analyticsEnv, antonDotenvNames, usageEventsOn } from './analytics-env';
import { authHeader, clearServerCredentials, newServerCredentials, publishServerCredentials } from './server-auth';
import { APP_CHALLENGE_HEADER, clearAppSecret, judgeServer, newAppChallenge, newAppSecret, provenServerPid, setServerTrust } from './app-secret';
import {
  DATA_STORE_REFUSALS,
  HANDOFF_PROTOCOL,
  STDIN_FLAG,
  UPGRADE_UNSTAMPED_STORE_ENV,
  dataStoreRefusalOf,
  launchStdinLine,
  serverSecuritySwitches,
  type DataStoreRefusal,
  type LaunchHandoff,
} from '../shared/server-launch';
import { outsideServerLifecycle, withServerLifecycle } from './server-lifecycle';
import { PACKAGED_HOOK_SWITCH } from '../shared/factory-launch-checks';
import { factoryRunEnabled } from './factory/run-mode';
import { installHookShim, packagedRelayClient } from './factory/hook-shim';
import { installWarmHookShim } from './factory/hook-relay';
import { terminalInputCounter } from './factory/redirects';
import { claudeHookSeen } from './factory/hook-taps';
import { SYSTEM_SHUTDOWN_QUIT_WINDOW_MS } from './factory/quit-confirm';
import { FACTORY_OWNER_USER_ID_VAR, SIDECAR_DROPPED_FACTORY_ENV_NAMES, withoutEnvNames } from './factory-env';
import type { DataStoreStartFreshResult, DataStoreUpgradeResult } from '../shared/data-store-recovery';
import { setAsideDataStore } from './data-store-set-aside';
import {
  endGroup,
  judgeListeners,
  listenerPids,
  portIsHeld,
  processIdentity,
  processStartedAt,
  signalGroup,
  sleep,
  stopProcessTree,
  type ListenerVerdict,
} from './server-os';
import {
  clearServerRecord,
  readServerRecord,
  serverRecordFile,
  stopRecordedServer,
  uncheckedServerLeft,
  writeServerRecord,
  type RecordedServer,
  type ServerCommand,
} from './server-record';
import { decideStartWait, serverStartRefusal, startFailureMessage } from './update-logic';
import { clearFactoryStartState, prepareFactoryStart, settleFailedFactoryStart, settleStartedFactoryStart, UNFINISHED_RESTORE_ERROR } from './factory/restore-guard';
import {
  cleanUpMigrationBackup,
  finishInterruptedRestore,
  migrationSpawnOf,
  migrationTargetFromEnv,
  restoreMigrationBackup,
  type MigrationRestoreResult,
  type MigrationSpawn,
} from './migration-backup';
import {
  credentialClearState,
  hasPendingCredentialClear,
  installedServerClearsPendingCredentials,
  forgetServerClearsPendingCredentials,
  recordServerClearsPendingCredentials,
  settleUnconfirmedClears,
  PENDING_CLEAR_CAPABILITY,
  PENDING_CLEAR_FAILURE_LOG,
} from './pending-credential-clear';
import { processQuarantineBucketEnv, recordsDeleteState } from './pending-records-delete';
import { devServerDir } from './dev-server-dir';
import { htmlLintAppEnv } from './html-lint-app';
import { getEnvPath, resolveUv, coworkServerBinCandidates } from './uv-paths';
import {
  SERVER_START_CAP_MS,
  type ServerCrash,
  type ServerDiagnostics,
  type ServerStartErrorKind,
  type ServerStartOptions,
  type ServerState,
} from '../shared/server-status';

const DEFAULT_PORT = DEFAULT_SERVER_PORT; // legacy port (ANTON on T9 keypad)

// The three bounded phases of a sidecar stop (see stopServer). Exported as one
// worst-case sum so the callers that race a stop against a ceiling (the quit
// drain in app.ts, the shell install in shell-auto-update-runtime.ts) cannot
// drift below what a slow but clean stop needs.
const PREPARE_SHUTDOWN_TIMEOUT_MS = 1_000;
// The sidecar's revoke is bounded at about 3.5s; it runs beside the checkpoint.
const REVOKE_TURN_KEYS_TIMEOUT_MS = 4_000;
const PRE_STOP_TIMEOUT_MS = Math.max(PREPARE_SHUTDOWN_TIMEOUT_MS, REVOKE_TURN_KEYS_TIMEOUT_MS);
const SIGTERM_GRACE_MS = 6_000;
const SIGKILL_GRACE_MS = 1_500;
export const SERVER_STOP_CEILING_MS = PRE_STOP_TIMEOUT_MS + SIGTERM_GRACE_MS + SIGKILL_GRACE_MS;
const SERVER_HOST = '127.0.0.1';
const DEV_OAUTH_ENV_FILE = path.join(os.homedir(), '.cowork-dev', '.env');
/* Inherited variables the sidecar's spawn leaves out: the ones factory-env.ts
   lists, and COWORK_SHARED_HOME, which desktop main sets itself, beside
   COWORK_HOME, for an account on its own root (sidecarEnvForSession). The
   sidecar counts the folder it names as Cowork data, so an inherited one
   stays out of the default account's environment. */
const SIDECAR_DROPPED_INHERITED_ENV_NAMES: ReadonlySet<string> = new Set([
  ...SIDECAR_DROPPED_FACTORY_ENV_NAMES, 'COWORK_SHARED_HOME',
]);

/* The sidecar binds a loopback port, which is machine-global, not
   per-OS-user. A per-OS-user, per-build-kind port keeps two users' apps, and
   two build kinds, off one port. Whatever else holds that port, another user's
   server or a cowork-server started from a terminal included, is never
   touched: main spawns its own server on a free port instead.
   Per-user port band: 26866..(26866+PORT_SPAN-1), clear of common dev ports. */
const PORT_SPAN = 2000;

// A signed-out session can reopen its last account's stores without owning work items.
function factoryOwnerUserId(active: ActiveAccount): string {
  return active.kind === 'signed-in' && active.accountId === factorySessionAccountId() ? active.accountId : '';
}

// Which organization's stores this session uses, as an absolute path. Separate
// from the account root because an organization switch keeps the same account:
// comparing account ids alone reads as unchanged across a switch, so the
// sidecar would never be moved off the previous organization's database.
export function currentOrgStoreRoot(active?: ActiveAccount): string {
  const account = accountDataRoot(active);
  return orgStoreRoot(account, readActiveOrg(account));
}

// Deterministic per-OS-user, per-build-kind port. Stable across launches for a
// given user+build, distinct between users (so one user's app doesn't land on
// another's port) AND between builds (prod/preview/stable don't share
// ~/.cowork, so they mustn't share a port either, or one build would always
// route around the other's server onto a random port). Only
// used in the packaged app: dev/web reach the server through Vite's proxy /
// same-origin, which targets the fixed COWORK_SERVER_PORT||26866.
function preferredServerPort(): number {
  return portForKey(userBuildKey());
}

/* The preview listener's preferred port: deterministic per user and build,
   like preferredServerPort, so a restarted server keeps its previews'
   address and what its fullstack apps stored in the browser. The next port
   when it would collide with the API. */
export function preferredPreviewPort(apiPort: number): number {
  const port = portForKey(`${userBuildKey()}|preview`);
  return port === apiPort ? port + 1 : port;
}

// Names this OS user and build kind, the inputs of the derived ports.
function userBuildKey(): string {
  // uid is stable per macOS/Linux account; Windows has no real uid (-1), so
  // fall back to the home dir, which is per-user there.
  let key: string;
  try {
    const uid = os.userInfo().uid;
    key = uid >= 0 ? `uid:${uid}` : `home:${os.homedir()}`;
  } catch {
    key = `home:${os.homedir()}`;
  }
  // Non-prod builds get their own port band. Prod's key is left untouched so an
  // existing prod install still lands on its historical port.
  const kind = buildKind();
  if (kind !== 'prod') key = `${key}|kind:${kind}`;
  return key;
}

function portForKey(key: string): number {
  const digest = crypto.createHash('sha256').update(key).digest();
  return DEFAULT_PORT + (digest.readUInt16BE(0) % PORT_SPAN);
}

// Bind :0 to let the OS hand back a free port: used only when our preferred
// per-user port is held by a process this app did not start.
function findFreePort(): Promise<number> {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.once('error', () => resolve(0));
    srv.listen(0, SERVER_HOST, () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      srv.close(() => resolve(port));
    });
  });
}

// Which account root the RUNNING sidecar was started on: an account id, or null
// for the default root. `undefined` means we have not started one in
// this process. Compared against the current resolution rather than diffing the
// record, because the record is written at the auth choke point and so already
// names the new account by the time a sign-in asks whether to restart.
let _runningAccountRoot: string | null | undefined;
// Sign-in and sign-out can keep the same root while changing who can edit its work items.
let _runningFactoryOwner: string | undefined;
let _startingFactoryOwner: string | undefined;

// Which organization's stores the RUNNING sidecar was started on, as an
// absolute path. Captured at spawn rather than re-read later, so a record that
// moves during a start cannot make us record a root the process is not on.
let _runningOrgStoreRoot: string | undefined;

// The organization id those stores belong to. Turns bill this organization, not
// the one a later token names: a refresh after a switch on another device
// rewrites the record before the sidecar moves.
let _runningOrgId: string | null = null;

/** The organization the running sidecar's stores belong to, or null if none is recorded. */
export function getRunningSidecarOrgId(): string | null {
  if (_runningOrgId) return _runningOrgId;
  // Started before any org was known (a fresh install opens signed out), then the
  // sign-in claimed the same stores so nothing restarted it. The claim names their
  // owner and, unlike the active-org record, no token refresh rewrites it.
  if (!_runningOrgStoreRoot || !(isServerRunning() || isServerStarting())) return null;
  const claim = readOrgClaim(_runningOrgStoreRoot);
  return claim.kind === 'claimed' ? claim.orgId : null;
}

// The store a spawn in flight is bringing a sidecar up on, so a sign-out during
// the start marks the store that sidecar is about to create and seed.
let _startingOrgStoreRoot: string | undefined;

/* The account data root (an absolute path, as accountDataRoot() gives it) the
   RUNNING sidecar serves, and the one a spawn in flight is bringing one up on.
   Kept beside the store roots for the same reason: the account record can move
   while the sidecar stays where it started. */
let _runningAccountDataRoot: string | undefined;
let _startingAccountDataRoot: string | undefined;

// Whether the last sidecar this process started clears a store's
// pending credential clear at startup, or null before one has answered. Kept
// across a stop, and on disk for a run whose sidecar never comes up.
let _serverClearsPendingCredentials: boolean | null = null;

/** Remember what the sidecar that just came up can do, for this run and, via
 *  a file in the shared home, for a later run whose sidecar never answers, and
 *  settle any markers a sign-out wrote before a sidecar had said. */
function noteServerClearsPendingCredentials(clears: boolean): void {
  _serverClearsPendingCredentials = clears;
  recordServerClearsPendingCredentials(coworkHome(), clears);
  settleUnconfirmedClears(coworkHome(), clears);
}

let serverProcess: ChildProcess | null = null;
let serverPort: number = DEFAULT_PORT;
let serverStarted = false;
// Tracks an in-flight startServer() call so concurrent invocations
// share the same promise instead of spawning duplicate python processes
// (which would race for the same port and the second would fail).
let pendingStart: Promise<StartServerResult> | null = null;

/*
 * The token listener (app.ts, holdWhileServerStarts in
 * server-token-listener.ts) holds the window's requests to the server's
 * address while a start is pending. The hold begins before the start's first
 * port clear and ends when the start publishes the launch's bearer token and
 * window proof, or when the start ends any other way (startServer's finally).
 * So no request reaches whatever takes the port in that time, and one the
 * real server would refuse for want of a token waits for it instead. The
 * limit releases the requests of a start that never ends, such as one still
 * waiting on a keychain prompt, without the values.
 */
let startHold: { readonly released: Promise<void>; readonly release: () => void } | null = null;

function holdRequestsForStart(limitMs: number): void {
  if (startHold) return;
  let resolve!: () => void;
  const released = new Promise<void>((r) => { resolve = r; });
  const limit = setTimeout(releaseRequestsHeldForStart, limitMs);
  limit.unref?.();
  startHold = { released, release: () => { clearTimeout(limit); resolve(); } };
}

function releaseRequestsHeldForStart(): void {
  const hold = startHold;
  startHold = null;
  hold?.release();
}

/** While a start is pending and has not published the launch's credentials, a
 *  promise that resolves once it publishes them or ends without them. Null
 *  otherwise. */
export function untilServerStartSettles(): Promise<void> | null {
  return startHold?.released ?? null;
}

/**
 * Whether the running sidecar is serving the account root this session resolves
 * to. False when nothing is running, so callers pair it with isServerRunning.
 */
export function sidecarIsOnCurrentStores(): boolean {
  const home = coworkHome();
  const active = readActiveAccount(home);
  return _runningAccountRoot === resolveAccountRoot(home, active)
    && _runningOrgStoreRoot === currentOrgStoreRoot(active)
    && _runningFactoryOwner === factoryOwnerUserId(active);
}

export interface FactoryEditScope {
  readonly owner: string;
  readonly orgId: string | null;
  readonly storeRoot: string;
}

/** Snapshot the intended account and organization before a start holds a request. */
export function factoryEditScope(): FactoryEditScope | null {
  const active = readActiveAccount(coworkHome());
  const owner = factoryOwnerUserId(active);
  if (!owner) return null;
  const dataRoot = accountDataRoot(active);
  const orgId = readActiveOrg(dataRoot);
  return { owner, orgId, storeRoot: orgStoreRoot(dataRoot, orgId) };
}

/** The owner and store the running sidecar serves, whatever the account
 *  record names now, or null while none runs. A drain at a store move
 *  reaches the store its items belong to through it. */
export function runningFactoryStore(): Pick<FactoryEditScope, 'owner' | 'storeRoot'> | null {
  if (!isServerRunning() || !_runningFactoryOwner || !_runningOrgStoreRoot) return null;
  return { owner: _runningFactoryOwner, storeRoot: _runningOrgStoreRoot };
}

export function canEditFactoryStore(scope: FactoryEditScope): boolean {
  if (scope.owner !== _runningFactoryOwner || scope.storeRoot !== _runningOrgStoreRoot) return false;
  const current = factoryEditScope();
  return current?.owner === scope.owner && current.orgId === scope.orgId && current.storeRoot === scope.storeRoot;
}

/** An offline boot may hold an opaque refresh token whose account only a
 * successful exchange can identify. Restore the launch binding in that case. */
export async function restoreFactoryOwnerAfterRefresh(): Promise<void> {
  try {
    // The pending spawn may already have read its owner. Wait for that spawn,
    // rather than the post-start credential hook that can itself refresh.
    if (pendingStart) await pendingStart;
    if (_runningFactoryOwner !== '' || !isServerRunning()) return;
    await withServerLifecycle(async () => {
      if (_runningFactoryOwner === '' && isServerRunning() && factoryEditScope()) {
        await ensureSidecarOnCurrentAccountRoot();
      }
    });
  } catch (error) {
    diagnostic("main.server-process", "WARNING", "factory_owner_restore_failed", 'Could not restore the signed-in Factory owner', error);
  }
}

/** Where a move onto the current session's data root left the sidecar.
 *  `movedDataRoot` says the sidecar now serves another account data root than
 *  before, so a window showing the old one must reload. */
export type SidecarPlacement =
  | { readonly kind: 'placed'; readonly movedDataRoot: boolean }
  | { readonly kind: 'not-running' }
  | { readonly kind: 'move-failed'; readonly reason: string };

/**
 * Whether a start in flight is bringing a sidecar up on the account data root
 * and organization stores this session resolves to. False when no start is in
 * flight. The running roots are recorded only once a start is healthy, so
 * sidecarIsOnCurrentStores cannot answer for a start.
 */
export function sidecarIsStartingOnCurrentStores(): boolean {
  const active = readActiveAccount(coworkHome());
  return isServerStarting()
    && _startingAccountDataRoot === accountDataRoot(active)
    && _startingOrgStoreRoot === currentOrgStoreRoot(active)
    && _startingFactoryOwner === factoryOwnerUserId(active);
}

/**
 * Bring the sidecar onto the current session's data root, restarting it if it
 * serves another account's, or another Factory owner's.
 *
 * The account is recorded at the auth choke point, which happens well before any
 * sign-in reaches `commitMindsSignIn` — and some sign-ins never reach it at all
 * (organization pick still pending, a network failure in org selection). In that
 * window the app is signed in as one account while the sidecar still serves
 * another's database, and any reload routes off THAT server's readiness. So this
 * runs on the readiness path too, which every boot and every reload passes
 * through, not only on the sign-in path.
 *
 * A start reads the account, its stores and the Factory owner when it spawns,
 * and holds the lifecycle lock until it settles. A sign-in that lands after the
 * spawn is not in that start, so this waits for the lock and then checks what
 * the start came up on.
 */
export async function placeSidecarOnCurrentAccountRoot(): Promise<SidecarPlacement> {
  if (isServerRunning() && !isServerStarting() && sidecarIsOnCurrentStores()) {
    return { kind: 'placed', movedDataRoot: false };
  }
  return withServerLifecycle(async (): Promise<SidecarPlacement> => {
    if (!isServerRunning()) return { kind: 'not-running' };
    if (sidecarIsOnCurrentStores()) return { kind: 'placed', movedDataRoot: false };
    diagnostic("main.server-process", "INFO", "server_running_on_another_account_data_root_restarting", '[server] running on another account data root — restarting');
    const dataRootBefore = _runningAccountDataRoot;
    try {
      await runServerStoreMoveHook();
      await stopServer();
      const result = await startServer();
      if (result.ok && sidecarIsOnCurrentStores()) {
        return { kind: 'placed', movedDataRoot: _runningAccountDataRoot !== dataRootBefore };
      }
      const reason = result.ok
        ? 'The backend came up on another account\'s data.'
        : (result.reason ?? 'The backend did not start.');
      diagnostic("main.server-process", "WARNING", "server_could_not_move_the_sidecar_onto_this_account_root", '[server] could not move the sidecar onto this account root', reason);
      return { kind: 'move-failed', reason };
    } catch (err) {
      diagnostic("main.server-process", "WARNING", "server_could_not_move_the_sidecar_onto_this_account_root", '[server] could not move the sidecar onto this account root', err);
      return { kind: 'move-failed', reason: err instanceof Error ? err.message : String(err) };
    }
  });
}

/** Whether the sidecar now serves the current session's data root. */
export async function ensureSidecarOnCurrentAccountRoot(): Promise<boolean> {
  return (await placeSidecarOnCurrentAccountRoot()).kind === 'placed';
}

/**
 * Run a complete server-maintenance transaction exclusively with starts and
 * stops. This must be entered before source inspection or a stop/install/start
 * sequence, rather than only around the `uv` subprocess.
 */
export async function withServerMaintenance<T>(fn: () => Promise<T>): Promise<T> {
  return withServerLifecycle(fn);
}

// Diagnostics — captured so the renderer can surface them in a help
// modal when the user wonders why the backend is offline. We keep
// the most recent start failure reason and a rolling tail of stdout/stderr
// (latest ~32 KB) for the current start attempt; the Python crash trace
// usually lives in its last few lines.
const STDERR_BUFFER_BYTES = 32 * 1024;
let recentStderr = '';
let lastStartError: string | null = null;
// Which kind of failure produced `lastStartError`. The renderer picks its
// explanation from this discriminant rather than string-matching the message,
// so the copy and the message can change independently.
let lastStartErrorKind: ServerStartErrorKind | null = null;
/* The data-store refusal the last start failed on, with the SQLite file that
   start gave its server, or null when the last start did not fail that way.
   Recorded together where the start fails, so the file "Back up and start
   fresh" renames is the one the refusal is about. `databasePath` is null when
   the spawn environment named no SQLite file. */
interface DataStoreFailure {
  readonly refusal: DataStoreRefusal;
  readonly databasePath: string | null;
}
let lastDataStoreFailure: DataStoreFailure | null = null;
// A process found holding our port after a failed start — real evidence for
// the panel, which otherwise can only guess that "something may be on the
// port". Null when the port is free (the normal case).
let lastPortHolderPid: number | null = null;
let lastStartAt: number | null = null;
let lastExitAt: number | null = null;
let lastExitCode: number | null = null;
// Whether the most-recent transition to "not running" was caused by
// a user/app-initiated stopServer() call. Distinguishes:
//   true  → user clicked Stop (or app is quitting). Modal shows
//           a calm "You stopped the backend" panel.
//   false → python died on its own (crash, external kill, OOM).
//           Modal shows the failure-style "didn't start / didn't
//           stay up" panel with the log tail.
//   null  → never stopped this session (initial state pre-first-stop).
let lastStopIntentional: boolean | null = null;
// Set true while stopServer() is running so the child's exit event
// can attribute the death correctly. Reset to false in the exit
// handler.
let _stopRequested = false;
// True while stopServerUnlocked is ending a sidecar, for the renderer's state.
let _stopping = false;
// True from the moment a start proves the secret until its started hook, which
// hands over the MindsHub credential, has run. Until then the sidecar answers
// as an unconfigured install, so the renderer still sees a start.
let _handingOver = false;
// Counts the starts that came up, so each start ends only its own hand-over.
let handOverCount = 0;

/* A hand-over still running this long after it began logs
   `server_hand_over_slow` once: until it ends, the window reads the sidecar
   as starting. */
const HAND_OVER_SLOW_MS = 10_000;

function noteSlowHandOver(handOver: number): void {
  const began = performance.now();
  const timer = setTimeout(() => {
    if (_handingOver && handOverCount === handOver) {
      diagnostic("main.server-process", "WARNING", "server_hand_over_slow", { duration_ms: Math.round(performance.now() - began) });
    }
  }, HAND_OVER_SLOW_MS);
  timer.unref?.();
}

let lastCrash: ServerCrash | null = null;

/* The waits before each automatic restart of a sidecar that exited unasked.
   Their number is the budget: after the last one fails, main starts nothing
   until a person starts the sidecar or a stop resets it. */
export const SERVER_RESTART_DELAYS_MS: readonly number[] = [1_000, 2_000, 4_000, 8_000, 16_000, 30_000];
/* A sidecar that stayed healthy this long before it exited gets the whole
   budget again, so one that crashes now and then always comes back. */
export const SERVER_RESTART_BUDGET_RESET_MS = 120_000;
/* How long a macOS or Linux shutdown, restart or sign-out, or the quit before
   an update installs, holds restarts back. Each can fail to follow: another
   app cancels the logout, or the installer fails after the quit began. When
   the quit does go ahead, the app's own quit reaches `endServerSupervision`
   well inside this, which is the span the quit-confirm question also gives the
   system's quit. */
export const SERVER_SUPERVISION_HOLD_MS = SYSTEM_SHUTDOWN_QUIT_WINDOW_MS;

/* The restart supervisor. Only the exit of a sidecar that had proved the secret
   arms it; a start whose child dies reports its own failure. Every stop, reap
   and successful start bumps `epoch`, so a restart scheduled before it does
   nothing, even one already queued behind the lifecycle lock. `stoppedByPerson`
   holds a person's Stop against a window's start until a person starts the
   sidecar, or another start brings it up. `ended` is the app's quit or the end
   of a Windows session, and `heldUntil` the end of a hold that a macOS or
   Linux shutdown or an update's quit starts, on `performance.now()`'s clock,
   which never steps back. */
interface ServerSupervision {
  attempts: number;
  epoch: number;
  timer: ReturnType<typeof setTimeout> | null;
  restarting: boolean;
  gaveUp: boolean;
  ended: boolean;
  heldUntil: number | null;
  stoppedByPerson: boolean;
  healthySince: number | null;
  settled: { readonly promise: Promise<ServerRestartOutcome>; readonly resolve: (outcome: ServerRestartOutcome) => void } | null;
}

/** How a pending restart ended: the sidecar came up, by the restart or by
 *  another start; the budget ran out; or a stop, a reap or a quit ended it. */
export type ServerRestartOutcome = 'started' | 'gave-up' | 'cancelled';

const supervision: ServerSupervision = {
  attempts: 0,
  epoch: 0,
  timer: null,
  restarting: false,
  gaveUp: false,
  ended: false,
  heldUntil: null,
  stoppedByPerson: false,
  healthySince: null,
  settled: null,
};

function holdLeftMs(): number {
  return supervision.heldUntil === null ? 0 : Math.max(0, supervision.heldUntil - performance.now());
}

interface RestartCause {
  readonly exitCode?: number | null;
  readonly exitSignal?: string | null;
  readonly reason?: string;
  /** The exited leader, whose process group may still hold the port. */
  readonly deadPid?: number;
}

function beginRestart(): void {
  supervision.restarting = true;
  if (supervision.settled) return;
  let resolve!: (outcome: ServerRestartOutcome) => void;
  const promise = new Promise<ServerRestartOutcome>((r) => { resolve = r; });
  supervision.settled = { promise, resolve };
}

function endRestart(outcome: ServerRestartOutcome): void {
  supervision.restarting = false;
  const settled = supervision.settled;
  supervision.settled = null;
  settled?.resolve(outcome);
}

/* Drop a pending restart: once a sidecar came up, at a stop or reap, or when
   supervision ends. A stop also gives the next unasked exit the whole budget,
   since the person or the app chose this sidecar's end. */
function cancelServerRestart(why: 'came-up' | 'stopped' | 'ended'): void {
  if (supervision.timer) clearTimeout(supervision.timer);
  supervision.timer = null;
  supervision.epoch += 1;
  endRestart(why === 'came-up' ? 'started' : 'cancelled');
  // A sidecar that came up, or a stop, ends a give-up.
  supervision.gaveUp = false;
  if (why === 'stopped') supervision.attempts = 0;
  if (why === 'came-up') supervision.stoppedByPerson = false;
  notifyServerState();
}

function scheduleServerRestart(cause: RestartCause): void {
  if (supervision.ended) return;
  const attempt = supervision.attempts + 1;
  const fields = {
    ...(cause.exitCode != null ? { exit_code: cause.exitCode } : {}),
    ...(cause.exitSignal ? { exit_signal: cause.exitSignal } : {}),
  };
  if (attempt > SERVER_RESTART_DELAYS_MS.length) {
    supervision.timer = null;
    supervision.gaveUp = true;
    endRestart('gave-up');
    diagnostic("main.server-process", "ERROR", "backend_restart_gave_up", { count: supervision.attempts, ...fields });
    notifyServerState();
    return;
  }
  // During a hold, the restart waits for its end too.
  const delayMs = Math.max(SERVER_RESTART_DELAYS_MS[attempt - 1], holdLeftMs());
  supervision.attempts = attempt;
  supervision.gaveUp = false;
  beginRestart();
  diagnostic("main.server-process", "WARNING", "backend_restart_scheduled", { count: attempt, duration_ms: delayMs, ...fields });
  armServerRestart(supervision.epoch, cause.deadPid, delayMs);
  notifyServerState();
}

function armServerRestart(epoch: number, deadPid: number | undefined, delayMs: number): void {
  const timer = outsideServerLifecycle(() => setTimeout(() => {
    if (supervision.timer === timer) supervision.timer = null;
    void runServerRestart(epoch, deadPid);
  }, delayMs));
  timer.unref?.();
  supervision.timer = timer;
}

/* On Windows the sidecar is not detached, so nothing ends a dead launcher's
   python, which holds the port until it reads its closed stdin, about 3.5 s
   later. The first restart after a crash waits this long at most for the port. */
const WIN32_PORT_RELEASE_MS = 5_000;
const PORT_RELEASE_POLL_MS = 500;

async function untilPortReleased(port: number, epoch: number): Promise<void> {
  const deadline = Date.now() + WIN32_PORT_RELEASE_MS;
  while (epoch === supervision.epoch && Date.now() < deadline) {
    if (!(await portHolder(port)).held) return;
    await new Promise((resolve) => setTimeout(resolve, PORT_RELEASE_POLL_MS));
  }
}

async function runServerRestart(epoch: number, deadPid: number | undefined): Promise<void> {
  if (epoch !== supervision.epoch) return;
  /* The exit handler dropped the server record, so a process the dead sidecar
     left that still holds the port would read as another process's and refuse
     the start: its group on macOS and Linux, its python on Windows. */
  if (deadPid !== undefined) {
    if (process.platform === 'win32') await untilPortReleased(serverPort, epoch);
    else await endGroup(deadPid, SIGKILL_GRACE_MS);
  }
  if (epoch !== supervision.epoch) return;
  /* A hold that began while this restart waited, or while it ended the dead
     group, holds it until the hold ends. The group is gone by then. */
  const heldMs = holdLeftMs();
  if (heldMs > 0) {
    diagnostic("main.server-process", "WARNING", "backend_restart_held", { duration_ms: heldMs });
    armServerRestart(epoch, undefined, heldMs);
    return;
  }
  let result: StartServerResult;
  try {
    result = await startServer({ restartEpoch: epoch });
  } catch (error) {
    result = { ok: false, reason: error instanceof Error ? error.message : String(error) };
  }
  // A stop, a reap or another start took over while this one waited or ran.
  if (epoch !== supervision.epoch) return;
  if (!result.ok) scheduleServerRestart({ reason: result.reason });
}

/** Whether a restart of a sidecar that exited unasked is waiting or running. */
export function serverRestartPending(): boolean {
  return supervision.restarting;
}

/** Whether the supervisor spent its budget and starts nothing more until a
 *  person starts the sidecar. */
export function serverRestartGaveUp(): boolean {
  return supervision.gaveUp;
}

/** While a restart is pending, a promise of how it ends. Null otherwise. */
export function untilServerRestartSettles(): Promise<ServerRestartOutcome> | null {
  return supervision.settled?.promise ?? null;
}

/** A person asked for this start, so neither the supervisor's spent budget nor
 *  their own earlier Stop holds it back. The person has seen the last crash by
 *  then, so its output goes too, and a later failure shows only its own. A stop
 *  keeps it: the stop that ends a crash loop is when the person opens the panel
 *  to read it. */
export function resetServerRestartBudget(): void {
  supervision.attempts = 0;
  supervision.gaveUp = false;
  supervision.stoppedByPerson = false;
  lastCrash = null;
  notifyServerState();
}

/** The app is quitting, or Windows ends the session: no restart from now on.
 *  The quit's drain always ends in the quit, and Electron sends a Windows
 *  'session-end' only once the session really ends. A later start that comes
 *  up arms the supervisor again. */
export function endServerSupervision(): void {
  supervision.ended = true;
  cancelServerRestart('ended');
}

/** macOS or Linux is shutting down, restarting or signing out, or the app
 *  quits to install an update. Each can fail to follow, so restarts wait out
 *  `SERVER_SUPERVISION_HOLD_MS` rather than end: a sidecar that exits unasked
 *  now restarts once the hold ends, unless the app's quit ends supervision
 *  first. A restart already waiting waits for the hold's end as well. */
export function holdServerSupervision(): void {
  supervision.heldUntil = performance.now() + SERVER_SUPERVISION_HOLD_MS;
}

/** A person's Stop, from Settings or the sidebar. Until a person starts the
 *  sidecar again, or another start brings it up, a window's start starts
 *  nothing, so a view that recovers on its own can't undo the Stop. */
export async function stopServerForPerson(): Promise<void> {
  supervision.stoppedByPerson = true;
  await stopServer();
}

/** What a window's start did. `stoppedByPerson` says it started nothing because
 *  a person's Stop holds the sidecar down. */
export interface WindowStartResult extends StartServerResult {
  readonly stoppedByPerson?: true;
}

/** The start a window asks for. A person's Start gives the supervisor its whole
 *  budget again and ends their own Stop. A view that recovers on its own, as
 *  the Code view does before its requests, starts nothing while a person's
 *  Stop holds the sidecar down, and waits for a pending restart rather than
 *  start beside it. It starts nothing once the supervisor gave up, since only
 *  a person restarts a sidecar that keeps dying, nor once a stop or a quit
 *  ended the restart it waited for. Otherwise it calls startServer even when
 *  the sidecar runs: a start that finds it running still runs the started
 *  hook, which hands the sidecar the MindsHub credential and the in-app
 *  browser's key again. */
export async function startServerForWindow(request: ServerStartOptions = {}): Promise<WindowStartResult> {
  if (request.byPerson === true) {
    resetServerRestartBudget();
    return startServer();
  }
  if (supervision.stoppedByPerson) return { ok: false, stoppedByPerson: true };
  const pending = untilServerRestartSettles();
  if (pending && (await pending) === 'cancelled') {
    return supervision.stoppedByPerson ? { ok: false, stoppedByPerson: true } : { ok: false };
  }
  if (supervision.gaveUp) return { ok: false, reason: lastStartError ?? undefined };
  return startServer();
}

export function __resetServerSupervisionForTests(): void {
  if (supervision.timer) clearTimeout(supervision.timer);
  supervision.settled?.resolve('cancelled');
  Object.assign(supervision, {
    attempts: 0, epoch: supervision.epoch + 1, timer: null, restarting: false,
    gaveUp: false, ended: false, heldUntil: null, stoppedByPerson: false, healthySince: null, settled: null,
  });
  lastCrash = null;
  _stopping = false;
  _handingOver = false;
  stateListener = null;
  lastSentState = null;
}

/** The sidecar's state, as `server:get-info` answers and the push sends it. */
export function serverState(): ServerState {
  const stopping = _stopping;
  const restarting = supervision.restarting && !stopping;
  const running = isServerRunning() && !_handingOver && !stopping;
  return {
    running,
    starting: !running && !stopping && !restarting && (isServerStarting() || (_handingOver && isServerRunning())),
    restarting,
    stopping,
  };
}

let stateListener: ((state: ServerState) => void) | null = null;
let lastSentState: ServerState | null = null;

/** Register the one listener main sends every state change to: app.ts sends
 *  it to the windows, so this module needs no window. */
export function setServerStateListener(listener: ((state: ServerState) => void) | null): void {
  stateListener = listener;
  lastSentState = null;
}

function notifyServerState(): void {
  if (!stateListener) return;
  const state = serverState();
  const last = lastSentState;
  if (last && last.running === state.running && last.starting === state.starting
    && last.restarting === state.restarting && last.stopping === state.stopping) return;
  lastSentState = state;
  try {
    stateListener(state);
  } catch (error) {
    diagnostic("main.server-process", "WARNING", "server_state_listener_failed", error);
  }
}

function appendStderr(chunk: string) {
  recentStderr = (recentStderr + chunk).slice(-STDERR_BUFFER_BYTES);
}

/* On-disk log file. The in-memory `recentStderr` tail is only ~32 KB and
   dies with the app; the log file gives the user (and the Help > Reveal
   Logs menu item) the full server output for the current session,
   surviving until the next start. Opened fresh on each spawn so the file
   reflects the live session rather than growing unbounded across runs; the
   previous run is kept as cowork-server.log.1, because users relaunch
   precisely when something went wrong and that log is the evidence. */
let logStream: fs.WriteStream | null = null;

export function getServerLogPath(): string {
  /* Non-prod channels log under their isolated data home so launching one
     build kind never truncates another's log — every kind shares one
     app.getPath('logs') because they share a productName, and the stream opens
     with flags:'w'. prod keeps the historical getPath('logs') location
     (~/Library/Logs/<AppName> on macOS, %APPDATA%/<AppName>/logs on Windows,
     ~/.config/<AppName>/logs on Linux).
     Pure getter — the directory is created lazily in openLogStream(), so
     callers that only need the path (e.g. the Help > Reveal Logs menu item)
     don't trigger a filesystem write on every invocation. */
  if (buildKind() !== 'prod') return path.join(coworkHome(), 'logs', 'cowork-server.log');
  return path.join(app.getPath('logs'), 'cowork-server.log');
}

/* `rotate` is false for the supervisor's restarts: they append, so the log
   of the crash they recover from stays in the file however many follow. */
function openLogStream(rotate: boolean): void {
  try {
    logStream?.end();
    const logPath = getServerLogPath();
    /* Electron does not guarantee the logs directory exists; create it
       here, at the one point we actually open the stream for writing. */
    fs.mkdirSync(path.dirname(logPath), { recursive: true });
    if (rotate) {
      try {
        fs.renameSync(logPath, `${logPath}.1`);
      } catch {
        /* First launch, or a locked file — rotation is best-effort and must
           never keep the fresh log (or the spawn) from happening. */
      }
    }
    const stream = fs.createWriteStream(logPath, { flags: rotate ? 'w' : 'a' });
    /* A failure to open surfaces ASYNCHRONOUSLY as an 'error' event, not as a
       throw from createWriteStream — so the try/catch alone never sees it. With
       no 'error' listener Node re-raises it as an uncaught exception, which
       Electron turns into a fatal "A JavaScript error occurred in the main
       process" dialog and blocks the whole app from starting (ENG-1187: EPERM =
       ERROR_ACCESS_DENIED on the log file — a read-only/ACL condition, a
       delete-pending file from a prior install's still-open handle, or AV
       controlled-folder protection). Logging to disk is best-effort: degrade to
       no disk log, keeping the in-memory recentStderr tail and the running app. */
    stream.on('error', () => { if (logStream === stream) logStream = null; });
    logStream = stream;
  } catch {
    /* Synchronous failures (e.g. mkdir denied) — same best-effort stance. */
    logStream = null;
  }
}

function writeLog(text: string): void {
  logStream?.write(text);
}

/* The Windows tree kills still running. The launcher's exit does not mean its
   python is gone, so a database restore waits for these before it touches the
   store's files. Never rejects. */
let treeKills: Promise<void> = Promise.resolve();

/*
 * Signal a server process this app spawned, with its children.
 *
 * macOS and Linux: the child leads its own process group (spawned detached),
 * which holds python under uv in development and whatever the server starts.
 * SIGTERM goes to the leader alone, beside a SIGCONT to the group so a paused
 * process can act on it: the server's own shutdown then stops its children and
 * marks its tasks interrupted, which a signal to the whole group would race.
 * endChild ends what outlives the leader. SIGKILL goes to the group.
 *
 * Windows has no process groups to signal, and the thing we spawn is a
 * launcher that runs python as a child, so proc.kill() would end the launcher
 * and leave python importing, unsupervised, on our port. `taskkill /T` walks
 * the tree, which is the whole point.
 *
 * /F (force) is used for the graceful phase too, because on Windows there is
 * no polite form to try. Not because the sidecar can't answer one (uvicorn
 * installs a SIGBREAK handler on win32), but because nothing can deliver it as
 * the child is spawned: `detached` is false on Windows so it never gets
 * CREATE_NEW_PROCESS_GROUP, Electron main is a GUI process with no console to
 * raise the event from, and the packaged target is a shim that would have to
 * re-raise it into python anyway. What a forced stop loses is the work the
 * server does on the way down, such as marking a running turn interrupted;
 * the server's next start reconciles it.
 */
function killTree(proc: ChildProcess, signal: 'SIGTERM' | 'SIGKILL'): void {
  const pid = proc.pid;
  if (process.platform === 'win32') {
    if (pid) {
      // Numeric PID via execFile, no shell, nothing interpolated.
      const killed = new Promise<void>((resolve) => {
        execFile('taskkill', ['/F', '/T', '/PID', String(pid)], { timeout: 4000 }, (err) => {
          // taskkill also errors when the tree is already gone; the fallback is
          // a no-op then. Only reached when taskkill itself is unusable.
          if (err) { try { proc.kill(signal); } catch {} }
          resolve();
        });
      });
      treeKills = Promise.all([treeKills, killed]).then(() => undefined);
      return;
    }
  } else if (pid) {
    if (signal === 'SIGKILL') { signalGroup(pid, 'SIGKILL'); return; }
    signalGroup(pid, 'SIGCONT');
    try { process.kill(pid, 'SIGTERM'); return; } catch {}
  }
  try { proc.kill(signal); } catch {}
}

/* Stop a server process this app spawned and wait for it: SIGTERM, then
   SIGKILL once `graceMs` passes, waiting `killGraceMs` more. The pipe closes
   right after the SIGTERM: a server that watches it then waits 1 s for open
   responses, not 5 s, since the window's event streams never end by
   themselves, and it exits 3.5 s after the close whatever its shutdown is
   doing. On macOS and Linux, what is left of its group once it exited gets
   the same two steps within `killGraceMs`, so no member outlives a stop whose
   record is gone. */
async function endChild(proc: ChildProcess, graceMs: number, killGraceMs: number): Promise<void> {
  const running = () => proc.exitCode === null && proc.signalCode === null;
  const exited = new Promise<void>((resolve) => {
    if (!running()) { resolve(); return; }
    proc.once('exit', () => resolve());
  });
  killTree(proc, 'SIGTERM');
  proc.stdin?.destroy();
  await Promise.race([exited, sleep(graceMs)]);
  if (running()) {
    killTree(proc, 'SIGKILL');
    await Promise.race([exited, sleep(killGraceMs)]);
  } else if (process.platform !== 'win32' && proc.pid) {
    await endGroup(proc.pid, killGraceMs);
  }
}

export function getServerPort(): number {
  return serverPort;
}

export function getServerOrigin(): string {
  return `http://${SERVER_HOST}:${serverPort}`;
}

// In dev mode, return the sibling cowork-server source directory so we
// can run `uv run cowork-server` against local source. Returns null when
// packaged (the installed binary is used instead).
function getDevServerDir(): string | null {
  if (app.isPackaged) return null;
  return devServerDir(path.join(__dirname, '..', '..', '..', '..'), process.env, (file) => fs.existsSync(file));
}

function getCoworkServerBin(): string | null {
  // Candidate order — including the prod-only Windows %LOCALAPPDATA% global
  // fallback — lives in uv-paths.coworkServerBinCandidates so it is unit-tested
  // alongside the rest of the per-channel binary isolation.
  for (const candidate of coworkServerBinCandidates()) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
}

// Gap between health polls during a start, and the per-request timeout. The
// gap is short because the win case is "notice the moment it's up"; the
// request timeout is generous because a machine slow enough to need this fix
// is also slow to answer a loopback request. A missed probe just costs one
// more iteration.
const HEALTH_POLL_INTERVAL_MS = 250;
const HEALTH_PROBE_TIMEOUT_MS = 1000;

/* A server that lists this capability at /health moves the launch pipe off
   its stdin and exits when the pipe closes (`stdin_held_open`). An older one
   leaves descriptor 0 on the pipe, where its children would read a stdin that
   never ends, so main closes the pipe once such a server answers.
   cowork-server's cowork/app_secret.py mirrors it as STDIN_WATCH_CAPABILITY. */
const STDIN_WATCH_CAPABILITY = 'stdin-watch';

// Single-shot /health probe that also reads the runtime capabilities. HTTP health alone is not compatibility: an older published
// sidecar can answer this endpoint while returning 404 for every Code Mode
// route. Requiring the capability here prevents declaring an incompatible
// freshly-spawned binary ready. A server must also report the launch hand-off
// protocol (HANDOFF_PROTOCOL): one without it never read this launch's
// bearer token, so every authenticated request to it would be refused.
type HealthProbe = {
  state: 'unreachable' | 'compatible' | 'incompatible';
  clearsPendingCredentials: boolean;
  /** Whether /health listed STDIN_WATCH_CAPABILITY. */
  watchesStdin: boolean;
  readsConnectorSecrets: boolean;
  /** `app_secret_protocol` and `app_secret_proof` as /health sent them. */
  appSecretProtocol?: unknown;
  appSecretProof?: unknown;
  /** `server_pid` and `app_secret_pid_proof` as /health sent them. */
  serverPid?: unknown;
  appSecretPidProof?: unknown;
  /** `custom_mcp` as /health sent it, beside the proof. */
  customMcp?: unknown;
};

const UNREACHABLE: HealthProbe = { state: 'unreachable', clearsPendingCredentials: false, watchesStdin: false, readsConnectorSecrets: false };

/** The /health fields a start reads, as the server sent them. */
interface HealthBody {
  readonly capabilities?: unknown;
  readonly app_secret_protocol?: unknown;
  readonly app_secret_proof?: unknown;
  readonly server_pid?: unknown;
  readonly app_secret_pid_proof?: unknown;
  readonly custom_mcp?: unknown;
}

function parseHealthBody(body: string): HealthBody | null {
  try {
    const parsed: unknown = JSON.parse(body);
    return parsed !== null && typeof parsed === 'object' ? parsed as HealthBody : null;
  } catch {
    return null; // non-JSON
  }
}

/* Every request main makes to the server's port opens its own connection
   (`agent: false`). A pooled one could lead to a process that held the port
   before the server bound it and kept the socket open after it closed its
   listener; that process could relay the challenge to the real server and
   collect whatever main sent next. */
function probeHealthOnce(port: number, timeoutMs: number, challenge?: string): Promise<HealthProbe> {
  return new Promise((resolve) => {
    const req = http.get(
      {
        hostname: SERVER_HOST, port, path: '/api/v1/health/', timeout: timeoutMs, agent: false,
        ...(challenge ? { headers: { [APP_CHALLENGE_HEADER]: challenge } } : {}),
      },
      (res) => {
        if (res.statusCode !== 200) { res.resume(); resolve(UNREACHABLE); return; }
        let body = '';
        res.on('data', (c) => { body += c; });
        res.on('end', () => {
          const payload = parseHealthBody(body);
          const capabilities = Array.isArray(payload?.capabilities) ? payload.capabilities : [];
          const appSecretProtocol = payload?.app_secret_protocol;
          const compatible = capabilities.includes('coding') && appSecretProtocol === HANDOFF_PROTOCOL;
          resolve({
            state: compatible ? 'compatible' : 'incompatible',
            clearsPendingCredentials: capabilities.includes(PENDING_CLEAR_CAPABILITY),
            watchesStdin: capabilities.includes(STDIN_WATCH_CAPABILITY),
            readsConnectorSecrets: capabilities.includes('connector-secrets-stdin'),
            appSecretProtocol,
            appSecretProof: payload?.app_secret_proof,
            serverPid: payload?.server_pid,
            appSecretPidProof: payload?.app_secret_pid_proof,
            customMcp: payload?.custom_mcp,
          });
        });
      },
    );
    req.on('error', () => resolve(UNREACHABLE));
    req.on('timeout', () => { req.destroy(); resolve(UNREACHABLE); });
  });
}

// One-shot read of the server's /health payload. Best-effort — resolves null
// on any failure.
function fetchHealth(timeoutMs = 800): Promise<{ server_version?: string; anton_version?: string } | null> {
  return new Promise((resolve) => {
    const req = http.get(
      { hostname: SERVER_HOST, port: serverPort, path: '/api/v1/health/', timeout: timeoutMs, agent: false },
      (res) => {
        if (res.statusCode !== 200) { res.resume(); resolve(null); return; }
        let body = '';
        res.on('data', (c) => { body += c; });
        res.on('end', () => {
          try { resolve(JSON.parse(body)); }
          catch { resolve(null); }
        });
      },
    );
    req.on('error', () => resolve(null));
    req.on('timeout', () => { req.destroy(); resolve(null); });
  });
}

// Reported CalVers of both hot-updated backend components in a single /health
// read, so the About panel can fold server AND agent into the unified version.
// The renderer's Settings view is the authoritative surface and reads the same
// fields directly.
export function fetchServerVersions(timeoutMs = 800): Promise<{ server: string | null; anton: string | null }> {
  return fetchHealth(timeoutMs).then((h) => ({
    server: h?.server_version ?? null,
    anton: h?.anton_version ?? null,
  }));
}

/* Set once the first start (or boot, before the window) picks the port. The
   window learns the port once, at boot (preload.ts), so every later start in
   this app process keeps it. */
let _portResolved = false;

/* The pid of the server an earlier launch recorded, when it still ran after
   resolveServerPort tried to stop it. A start fails while it runs, since it may
   still hold its store's keys in memory. */
let _recordedSurvivor: number | null = null;

/* A process main did not start holds the port this start must use, and main
   can't move: a development build reaches its server through Vite's proxy on a
   fixed port ('fixed'), and a later start keeps the port the window already
   has ('window'). The start then fails before the spawn and names the holder. */
let _portHolder: { readonly port: number; readonly pid: number | null; readonly why: 'fixed' | 'window' } | null = null;

/** Forget the resolved port, as a new app process starts with none. Tests only. */
export function __resetServerPortForTests(): void {
  _portResolved = false;
  _portHolder = null;
  _recordedSurvivor = null;
  serverPort = DEFAULT_PORT;
}

/* The record of the server this app instance spawns (server-record.ts). */
function recordFile(): string {
  return serverRecordFile(coworkHome(), app.getPath('userData'));
}

type SpawnCommand = { readonly cmd: string; readonly args: string[]; readonly cwd: string | undefined };

/* How this build spawns its server:
     Dev:       `uv run cowork-server` from the sibling source dir, so local
                edits are picked up
     Packaged:  the installed cowork-server binary */
async function serverSpawnCommand(): Promise<SpawnCommand | { readonly error: string }> {
  const devDir = getDevServerDir();
  if (devDir && fs.existsSync(path.join(devDir, 'pyproject.toml'))) {
    const uvCmd = await resolveUv();
    if (!uvCmd) return { error: 'uv not found. Install uv first: https://docs.astral.sh/uv/getting-started/installation/' };
    return { cmd: uvCmd, args: ['run', 'cowork-server'], cwd: devDir };
  }
  const bin = getCoworkServerBin();
  if (!bin) return { error: 'cowork-server not installed. Run the installer to set up the backend.' };
  return { cmd: bin, args: [], cwd: undefined };
}

async function expectedServerCommand(): Promise<ServerCommand | null> {
  const spawnCommand = await serverSpawnCommand();
  return 'error' in spawnCommand ? null : { command: spawnCommand.cmd, args: spawnCommand.args };
}

/* Whether anything holds `port`, at any address: a listener on [::1] or a LAN
   address at the port would otherwise read as free on 127.0.0.1, and the
   listener check would then refuse this app's own server. A lookup that can't
   answer reads as held. */
async function portHolder(port: number): Promise<{ held: boolean; pid: number | null }> {
  const pids = await listenerPids(port);
  if (pids === null) return { held: true, pid: null };
  if (pids.length > 0) return { held: true, pid: pids[0] };
  return { held: await portIsHeld(port, SERVER_HOST), pid: null };
}

/* Decide the port BEFORE the window is created, so the resolved port can be
   handed to the renderer. First stop the server an earlier launch of this
   app instance recorded (server-record.ts), if it is still the one main
   spawned. Then keep the preferred port unless something else holds it, and
   use a free one if it does: main never stops a process it did not start.
   Bounded and best-effort: any failure falls back to the preferred port, so
   this can never block boot. Idempotent. */
export async function resolveServerPort(): Promise<number> {
  if (_portResolved || serverStarted) return serverPort;
  try {
    const expected = await expectedServerCommand();
    /* Read as the record is (readServerRecord), never by a lookup that
       follows a link another account planted at its name. */
    const recorded = readServerRecord(recordFile()) !== null;
    _recordedSurvivor = await stopRecordedServer(recordFile(), expected);

    // A dev/web/test override pins the port (and matches the Vite proxy).
    const explicit = Number(process.env.COWORK_SERVER_PORT) || Number(process.env.ANTON_SERVER_PORT) || 0;
    const preferred = explicit || (app.isPackaged ? preferredServerPort() : DEFAULT_PORT);
    serverPort = preferred;
    if (!explicit && expected && !recorded) await stopServerOfOlderDesktop(preferred, expected);
    const holder = await portHolder(preferred);
    if (holder.held && (explicit || !app.isPackaged)) {
      /* Vite's /api proxy targets this port, fixed when Vite started, so a
         server on another port would leave the window's requests, with the
         bearer token and the window proof, going to the holder. */
      _portHolder = { port: preferred, pid: holder.pid, why: 'fixed' };
    } else if (holder.held) {
      const free = await findFreePort();
      if (free) serverPort = free;
      diagnostic("main.server-process", "INFO", "server_port_held_using_instead", `[server] port ${preferred} is held by a process this app did not start; using ${serverPort} instead`);
    }
  } catch (err) {
    diagnostic("main.server-process", "WARNING", "server_resolveserverport_failed_falling_back_to_preferred_port", '[server] resolveServerPort failed; falling back to preferred port', err);
  } finally {
    _portResolved = true;
  }
  return serverPort;
}

/* A start after the first keeps the window's port. It stops the server an
   earlier launch recorded, as the first start does, and fails while another
   process holds that port rather than moving off it. */
async function checkResolvedPort(): Promise<void> {
  _recordedSurvivor = await stopRecordedServer(recordFile(), await expectedServerCommand());
  const holder = await portHolder(serverPort);
  _portHolder = holder.held ? { port: serverPort, pid: holder.pid, why: 'window' } : null;
}

/*
 * For one release: a desktop from before ENG-4325 that crashed left its server
 * running, with no record and no pipe watch, and that server keeps the
 * MindsHub credential and runs schedules until logout. Such a desktop stamped
 * its server with the owner token in <Cowork home>/.server_owner (owner-only),
 * which the server echoes at /health. Only when the launch found no record and
 * that file exists, main stops the preferred port's listener when /health
 * names that owner and the listener runs this build's server command. The file
 * goes either way, so this runs once. Only the user's own file counts
 * (`readOwnTextFileSync`): one another account wrote, or a link to one, while
 * an older build left the home open, reads as none and stays, as does one at
 * or below another account's FUSE mount, before any lookup there, and one
 * whose owner Cowork could not check.
 */
async function stopServerOfOlderDesktop(port: number, expected: ServerCommand): Promise<void> {
  const ownerFile = path.join(coworkHome(), '.server_owner');
  let text: string | null;
  try {
    text = readOwnTextFileSync(ownerFile);
  } catch (err) {
    diagnostic("main.server-process", "WARNING", "server_older_desktops_owner_unread", err);
    return;
  }
  if (text === null) return;
  try {
    const owner = text.trim();
    const health = owner ? await fetchHealthOn(port) : null;
    if (!health || health.owner !== owner) return;
    for (const pid of (await listenerPids(port)) ?? []) {
      const identity = await processIdentity(pid);
      if (!identity?.commandLine.includes(expected.command)) continue;
      diagnostic("main.server-process", "INFO", "server_stopping_older_desktops_server", `[server] stopping the server an older Cowork left running (pid ${pid})`);
      await stopProcessTree(pid);
    }
  } catch (err) {
    diagnostic("main.server-process", "WARNING", "server_older_desktops_server_stop_failed", err);
  } finally {
    try {
      throwIfFileRefused(ownerFile);
      fs.rmSync(ownerFile, { force: true });
    } catch { /* gone, or refused, where nothing is removed */ }
  }
}

function fetchHealthOn(port: number, timeoutMs = 800): Promise<{ owner?: unknown } | null> {
  return new Promise((resolve) => {
    const req = http.get(
      { hostname: SERVER_HOST, port, path: '/api/v1/health/', timeout: timeoutMs, agent: false },
      (res) => {
        if (res.statusCode !== 200) { res.resume(); resolve(null); return; }
        let body = '';
        res.on('data', (c) => { body += c; });
        res.on('end', () => {
          try { resolve(JSON.parse(body)); } catch { resolve(null); }
        });
      },
    );
    req.on('error', () => resolve(null));
    req.on('timeout', () => { req.destroy(); resolve(null); });
  });
}

/* Why main stopped a server that answered /health compatibly, in words that
   say what main found. */
function untrustedStartMessage(proven: boolean, listeners: ListenerVerdict | null): string {
  if (!proven || listeners === null) return 'The backend did not prove it was started by this app, so Cowork stopped it.';
  if (listeners.verdict === 'unknown') {
    return `Cowork could not check which process listens on port ${serverPort} (${listeners.tool} did not answer), so it stopped its own backend.`;
  }
  if (listeners.verdict === 'foreign' && listeners.pid !== null) {
    return `Another process (pid ${listeners.pid}) also listens on port ${serverPort}, so Cowork stopped its own backend there.`;
  }
  return `Cowork could not confirm that only its own backend listens on port ${serverPort}, so it stopped it.`;
}

/* A lookup that can't answer gets two more tries within the start: a cold
   first launch can be slow to run netstat, lsof or ps. */
async function judgeListenersWithRetry(port: number, server: { rootPid: number; provenPid: number | null }): Promise<ListenerVerdict> {
  let verdict = await judgeListeners(port, server);
  for (let attempt = 1; attempt < 3 && verdict.verdict === 'unknown'; attempt += 1) {
    await sleep(500);
    verdict = await judgeListeners(port, server);
  }
  return verdict;
}

/* Node's fetch keeps its connections in undici's global dispatcher, which
   every copy of undici, Node's own included, keeps under this symbol. */
const UNDICI_GLOBAL_DISPATCHER = Symbol.for('undici.globalDispatcher.1');

/*
 * Drops every connection main and the window keep open for reuse, once the
 * server has proved itself and before its credentials go out. A connection
 * opened before the server bound its port may lead to a process that held the
 * port then; reusing it would hand that process the credentials. Requests in
 * flight finish on the dispatcher they started on; new ones open fresh
 * connections. The window's requests to the server are held at this point
 * (holdRequestsForStart), so none of them fails.
 */
async function dropPooledConnections(): Promise<void> {
  const holder = globalThis as unknown as Record<symbol, { close?: () => Promise<void> } | undefined>;
  const current = holder[UNDICI_GLOBAL_DISPATCHER];
  if (current) {
    try {
      const Dispatcher = current.constructor as new () => { close?: () => Promise<void> };
      holder[UNDICI_GLOBAL_DISPATCHER] = new Dispatcher();
      void current.close?.().catch(() => { /* already closed */ });
    } catch (err) {
      diagnostic("main.server-process", "WARNING", "server_fetch_connections_not_dropped", err);
    }
  }
  try {
    await session.defaultSession.closeAllConnections();
  } catch (err) {
    diagnostic("main.server-process", "WARNING", "server_window_connections_not_dropped", err);
  }
}

export interface StartServerResult {
  ok: boolean;
  reason?: string;
  port?: number;
  /** True when the start refused the home, or its `uv`, before it ran
   *  anything (`recordedHomeRefusal`, `toolEnvironmentRefusal`): no recovery
   *  may then run uv against that environment. */
  refused?: boolean;
  /** What a failed start did with its store's pre-migration backup, or the
   *  owed restore that kept it from spawning. When the failed start had
   *  nothing to put back, an owed restore it finished before its spawn.
   *  Absent when the start named no SQLite database or never reached the
   *  spawn. */
  databaseRestore?: MigrationRestoreResult;
}

export interface StartServerOptions {
  port?: number;
  readyTimeoutMs?: number;
  /** The updater starting a new build: a successful start keeps the store's
   *  pre-migration backup, which the updater deletes once it accepts the build
   *  (acceptMigrationBackup) or puts back once it rejects it
   *  (restoreMigrationBackupAfterStop). */
  holdMigrationBackup?: boolean;
  /** Set only by the restart supervisor: the epoch it scheduled this start
   *  in. A stop or another start since then makes the start do nothing. */
  restartEpoch?: number;
  /** Set UPGRADE_UNSTAMPED_STORE_ENV in this start's spawn environment, so
   *  the server upgrades a store with no migration version in place. Only
   *  upgradeDataStoreAndStart passes it, for the one start a person asked for. */
  upgradeUnstampedStore?: boolean;
}

/* The database the last spawned sidecar was given, for the restore and the
   cleanup around its start. `exited` turns true once that process's exit is
   seen. */
interface MigrationStart {
  readonly spawn: MigrationSpawn;
  exited: boolean;
}
let _lastMigrationStart: MigrationStart | null = null;

function trackMigrationStart(spawn: MigrationSpawn | null, child: ChildProcess): MigrationStart | null {
  _lastMigrationStart = spawn && { spawn, exited: false };
  const start = _lastMigrationStart;
  if (start) child.once('exit', () => { start.exited = true; });
  return start;
}

/* Whether no server of this app is left to hold the store's database, from
   the port's listeners (listenerPids): a lookup that answered found none, and
   no server an earlier launch recorded was left unchecked, since that one may
   listen on another port. A lookup that can't answer proves nothing. */
function noServerLeft(portHolders: number[] | null): boolean {
  return portHolders !== null && portHolders.length === 0 && !uncheckedServerLeft(recordFile());
}

/* Before a spawn, after the stop of a recorded server: finish a restore an
   earlier start owes, once any Windows tree kill of an earlier server has
   finished and no server is left (noServerLeft). */
async function finishRestoreBeforeSpawn(databasePath: string): Promise<MigrationRestoreResult> {
  await treeKills;
  return finishInterruptedRestore(databasePath, async () => noServerLeft(await listenerPids(serverPort)));
}

/* The proof Delete all hands the app's migration restore and the factory's
   restore for each store it marks, under the lifecycle lock
   (markStoresForRecordsDelete in pending-records-delete.ts). The running sidecar holds the port and serves
   the store that answered, which Delete all never marks, so the port's
   listeners prove nothing here. The proof holds once any Windows tree kill of
   an earlier server has finished and no server an earlier launch recorded
   was left unchecked: that one may still hold its store's database, and an
   older server doesn't exit when its pipe closes. */
export async function noOtherServerLeft(): Promise<boolean> {
  await treeKills;
  return !uncheckedServerLeft(recordFile());
}

/* A start whose store holds a restore that could not be finished: no server
   may open that database, so the spawn does not happen. */
function refuseSpawnOverRestore(databaseRestore: MigrationRestoreResult): StartServerResult {
  lastStartError = 'The backend was not started because a restore of its database from the pre-migration backup could not be finished.';
  lastStartErrorKind = null;
  diagnostic("main.server-process", "ERROR", "server_not_started_over_an_unfinished_database_restore");
  return { ok: false, reason: lastStartError, port: serverPort, databaseRestore };
}

/* After a failed start's stop: put back the backup that start took. The
   server counts as gone only when its exit was seen and no server is left
   (noServerLeft); on Windows the tree kill must also have finished. Otherwise the
   restore is only owed, and the next spawn finishes it. */
async function restoreAfterFailedStart(start: MigrationStart | null, serverStopped: boolean): Promise<MigrationRestoreResult | null> {
  if (!start) return null;
  await treeKills;
  return restoreMigrationBackup(start.spawn, 'start-failed', serverStopped, credentialClearState);
}

/* What a failed start reports about its database: its own restore, unless that
   had nothing to do and the start finished an owed restore before its spawn. */
function failedStartDatabaseRestore(
  own: MigrationRestoreResult | null,
  beforeSpawn: MigrationRestoreResult | null,
): MigrationRestoreResult | null {
  if (own && own.status !== 'not-needed') return own;
  return beforeSpawn?.status === 'restored' ? beforeSpawn : own;
}

/* After a successful start: delete the store's backup unless the updater
   holds it. */
function settleMigrationBackupAfterStart(start: MigrationStart, held: boolean): void {
  cleanUpMigrationBackup(start.spawn.databasePath, { kind: 'start-succeeded', held });
}

/* Whether the last start refused the home, or its `uv`, before it ran
 * anything (`StartServerResult.refused`). */
let lastStartRefused = false;

/** Whether the sidecar must not start for the current Cowork home now: the
 *  last start refused it (`StartServerResult.refused`), this process recorded
 *  a refusal for the home (`recordedHomeRefusal`), or the verdict on its `uv`
 *  refuses it (`toolEnvironmentRefusal`, which waits for that verdict, for at
 *  most `HOME_PASS_WAIT_LIMIT_MS`). The updater runs no uv against that
 *  environment while this holds: no server update, no rollback and no update
 *  check (`maybeUpdateServer`, `checkForServerUpdate` in server-updater.ts). */
export async function serverStartIsRefused(): Promise<boolean> {
  await untilHomePassFinishes();
  if (lastStartRefused || recordedHomeRefusal() !== null) return true;
  return (await toolEnvironmentRefusal(coworkHome(), { limitMs: HOME_PASS_WAIT_LIMIT_MS })) !== null;
}

/* Why the sidecar must not run on the current Cowork home, from what this
 * process recorded or the Linux mount table shows, or null: a home at or
 * below the top of another account's FUSE mount, or on Windows a home outside
 * the profile another account owns (`refusalOfHome`), or what the home's
 * one-time pass or Windows walk recorded (`startRefusalOfHome`), the entries
 * another account owns there, the top of each FUSE mount another account
 * made in the home, at or below `uv` included, by the mount table read now,
 * or a Windows `uv` the walk could not remove. */
function recordedHomeRefusal(): PrivateFolderError | null {
  const home = coworkHome();
  return refusalOfHome(home) ?? startRefusalOfHome(home);
}

/* The home's one-time pass can record a refusal of the current home after
 * the sidecar has started: the start stops waiting for a slow pass, and that
 * pass may still be walking the store roots. Each refusal the pass or the
 * Windows walk records reaches this hook (`setHomeRefusedHook` in
 * private-files.ts), which stops a running sidecar when the current home is
 * refused, and leaves the refusal's message as the start error, so the panel
 * says what to do. In the lifecycle queue, so a start in flight finishes
 * first and is then stopped. Never rejects. */
async function stopOnLateHomeRefusal(): Promise<void> {
  try {
    await withServerLifecycle(async () => {
      const refusal = recordedHomeRefusal();
      if (refusal === null || !serverStarted) return;
      diagnostic("main.server-process", "ERROR", "server_stopped_on_a_home_refused_after_it_started", '[server] stopped the sidecar on a home the one-time pass refused after it started', refusal);
      await stopServerUnlocked();
      lastStartError = `${refusal.message}.`;
      lastStartErrorKind = null;
      lastPortHolderPid = null;
      lastStopIntentional = false;
      lastStartRefused = true;
    });
  } catch (err) {
    diagnostic("main.server-process", "WARNING", "server_could_not_stop_on_a_home_refused_after_it_started", '[server] could not stop the sidecar on a home refused after it started', err);
  }
}

setHomeRefusedHook(() => {
  void stopOnLateHomeRefusal();
});

/**
 * Run after every successful start, before `startServer` resolves.
 *
 * The sidecar holds the MindsHub credential in memory and nothing persists it,
 * so a process that comes up holds nothing until something hands it over again.
 * Wiring that to the individual start call sites does not hold: there are the
 * two IPC handlers, the installer, three update paths and their rollbacks, and
 * every one added later. `startServer` is the single funnel all of them go
 * through, so the re-push belongs here.
 *
 * Registered from `index.ts` rather than imported, because `minds-credential`
 * imports this module to find the port and importing it back would be a cycle.
 */
let _startedHook: (() => Promise<unknown>) | null = null;

export function setServerStartedHook(hook: (() => Promise<unknown>) | null): void {
  _startedHook = hook;
}

/* Run before a stop that moves the sidecar onto another account's or
   organization's stores (placeSidecarOnCurrentAccountRoot, and
   commitMindsSignIn in minds-auth.ts): the hosted agents stop as a quit
   stops them and keep their rows, so their store's next start brings them
   back. Registered from app.ts. */
let _storeMoveHook: (() => Promise<void>) | null = null;

export function setServerStoreMoveHook(hook: (() => Promise<void>) | null): void {
  _storeMoveHook = hook;
}

/* Runs the store-move hook. A hook that fails is logged, and the move goes on. */
export async function runServerStoreMoveHook(): Promise<void> {
  try {
    await _storeMoveHook?.();
  } catch (error) {
    diagnostic("main.server-process", "WARNING", "server_store_move_hook_failed", error);
  }
}

export async function startServer(opts: StartServerOptions = {}): Promise<StartServerResult> {
  // The hand-over this call began, when its own spawn came up.
  let handOver: number | null = null;
  try {
    const result = await withServerLifecycle(async () => {
      const before = handOverCount;
      try {
        return await startServerUnlocked(opts);
      } finally {
        if (handOverCount !== before) handOver = handOverCount;
        // However the start ended, a throw included, the held requests go now.
        releaseRequestsHeldForStart();
        notifyServerState();
      }
    });
    /* Awaited, not fired off. Callers read `/health` as soon as this resolves, so
     * a push still in flight at that point reads as an unconfigured install.
     *
     * It runs after the lifecycle scope is released rather than inside it, because
     * the hand-over waits on a loopback request for up to 10 seconds and holding
     * the lifecycle lock for that long would block a concurrent stop or an app
     * quit. That reasoning covers a top-level start only. `withServerLifecycle` is
     * re-entrant, so a start nested inside a `withServerMaintenance` transaction
     * (the update paths and the installer) runs this while the outer scope still
     * holds the lock. It costs little there, because that transaction already
     * holds the lock for far longer than the push takes.
     *
     * A stop that interleaves costs nothing: `pushMindsCredential` checks that the
     * sidecar is up before it sends, and the next start pushes again. */
    if (result.ok && _startedHook) {
      try {
        await _startedHook();
      } catch (error) {
        // A start that worked is still a start. The hook reports its own failures.
        diagnostic("main.server-process", "WARNING", "server_post_start_hook_failed", '[server] post-start hook failed', error);
      }
    }
    return result;
  } finally {
    /* The renderer reads the sidecar as running only once it holds the
       credential. Only the start that began this hand-over ends it: a call that
       spawned nothing, such as a restart a newer start replaced, would
       otherwise report running while that start's hook still runs. */
    if (handOver !== null && handOver === handOverCount) _handingOver = false;
    notifyServerState();
  }
}

async function startServerUnlocked(opts: StartServerOptions): Promise<StartServerResult> {
  // A stop, a reap or another start since the supervisor scheduled this one.
  if (opts.restartEpoch !== undefined && opts.restartEpoch !== supervision.epoch) {
    return { ok: false, reason: 'A newer start or stop replaced this restart.', port: serverPort };
  }
  /* Outlasts the start's own cap on the wait for /health, the time before
     the spawn included. */
  const holdLimitMs = (opts.readyTimeoutMs ?? SERVER_START_CAP_MS) + 60_000;
  if (isServerRunning()) return { ok: true, port: serverPort };
  // If a start is already in progress (e.g. from app boot), reuse it
  // instead of spawning a second python that would clash on the port.
  if (pendingStart) return pendingStart;
  /* Whatever this start does, the refusal of the one before it no longer
     describes the last start. */
  lastDataStoreFailure = null;
  // Before the port lookups and the stop of a recorded server.
  holdRequestsForStart(holdLimitMs);

  /* On the launch whose home holds no pass marker, the sidecar starts only
   * once the home's one-time pass has checked what another account left there
   * (makeHomesPrivateAtBoot), or once the start stops waiting for it. A home
   * that pass refused, for entries another account owns, refuses the start,
   * naming them and what to do. Nor does the sidecar start from the home's
   * `uv` before the pass, or the start itself when the pass is slow, has
   * judged it, or from one another account could write that the pass could
   * not move out of the way, or, on Windows, before the walk has judged it, or
   * one the walk could not remove.
   * The refusal of the home is read again once that verdict is made, since
   * the pass may have recorded it meanwhile; a pass still walking the store
   * roots after both waits can record it only after the sidecar has started,
   * and then stops it (`stopOnLateHomeRefusal`).
   * Only the start is refused: the home's pins, and so settings writes, go
   * on (`startRefusalOfHome`), except in a home at or below the top of
   * another account's FUSE mount, which every pin refuses from boot's first
   * on, by the mount table (`refusalOfHome` in private-files.ts). The start
   * also reads that table itself, so another account's FUSE mount in the
   * home refuses it whether or not the pass reached that mount. */
  await untilHomePassFinishes();
  let homeRefused = recordedHomeRefusal();
  let toolsRefused: PrivateFolderError | null = null;
  if (homeRefused === null) {
    toolsRefused = await toolEnvironmentRefusal(coworkHome(), { limitMs: HOME_PASS_WAIT_LIMIT_MS });
    homeRefused = recordedHomeRefusal();
  }
  lastStartRefused = homeRefused !== null || toolsRefused !== null;
  if (homeRefused !== null) {
    lastStartError = `${homeRefused.message}.`;
    lastStartErrorKind = null;
    lastPortHolderPid = null;
    diagnostic("main.server-process", "ERROR", "server_refused_to_start_on_a_home_its_pass_refused", '[server] refused to start on a home the boot step, its one-time pass or its Windows walk refused', homeRefused);
    return { ok: false, reason: lastStartError, refused: true };
  }
  if (toolsRefused !== null) {
    lastStartError = `${toolsRefused.message}.`;
    lastStartErrorKind = null;
    lastPortHolderPid = null;
    diagnostic("main.server-process", "ERROR", "server_refused_to_start_from_a_tool_environment_its_pass_refused", '[server] refused to start from a tool environment the home pass has not cleared', toolsRefused);
    return { ok: false, reason: lastStartError, refused: true };
  }

  try {
    ensureAccountDataRoot();
  } catch (err) {
    lastStartRefused = true;
    lastStartError = `Cowork could not secure the active account folder. ${err instanceof Error ? err.message : ''} Check its permissions and try again.`;
    lastStartErrorKind = null;
    lastPortHolderPid = null;
    return { ok: false, reason: lastStartError, refused: true };
  }

  /* Resolve the port unless a caller pins one. The first start (or boot, before
     the window) stops the server an earlier launch recorded and picks a
     per-OS-user port, or a free one when something else holds it. A later
     start keeps that port, which the window already has. */
  if (opts.port) {
    serverPort = opts.port;
  } else if (!_portResolved) {
    await resolveServerPort();
  } else {
    await checkResolvedPort();
  }

  /* The server an earlier launch recorded would not stop. It may still hold
     its store's keys, so start nothing beside it; the next start tries the
     stop again. */
  const survivor = _recordedSurvivor;
  if (survivor !== null) {
    const clearing = hasPendingCredentialClear(currentOrgStoreRoot());
    lastStartError = clearing
      ? `The previous Cowork server (pid ${survivor}) could not be stopped, so its saved keys could not be cleared.`
      : `The previous Cowork server (pid ${survivor}) could not be stopped.`;
    lastStartErrorKind = clearing ? 'credential-clear' : null;
    lastPortHolderPid = survivor;
    _recordedSurvivor = null;
    diagnostic("main.server-process", "ERROR", "server_pid", `[server] ${lastStartError}`);
    clearFactoryStartState();
    return { ok: false, reason: lastStartError, port: serverPort };
  }

  /* Another process holds the one port this start may use. Main never stops
     it, and spawns nothing beside it; the next start checks again. */
  const holder = _portHolder;
  if (holder !== null) {
    _portHolder = null;
    const who = holder.pid !== null ? `another process (pid ${holder.pid})` : 'another process';
    lastStartError = holder.why === 'fixed'
      ? `Port ${holder.port} is held by ${who}. A development build reaches its backend through that port, so Cowork started nothing. Stop that process, or set COWORK_SERVER_PORT to a free port for the app and Vite.`
      : `Port ${holder.port} is held by ${who}, and this window reaches the backend on that port. Stop that process, or quit and reopen Cowork to use another port.`;
    lastStartErrorKind = null;
    lastPortHolderPid = holder.pid;
    diagnostic("main.server-process", "ERROR", "server_port_held_start_refused", `[server] ${lastStartError}`);
    clearFactoryStartState();
    return { ok: false, reason: lastStartError, port: serverPort };
  }

  // Hard cap on the wait — not an expected duration. The wait itself tracks
  // the child's liveness, so this only bounds a process that is still alive
  // and still starting. One cap for every build: a dev-only allowance would
  // mean a start that passes locally can still be killed in a packaged build,
  // so the failure would only ever reproduce on a customer's machine.
  const startCapMs = opts.readyTimeoutMs ?? SERVER_START_CAP_MS;

  lastStartAt = Date.now();
  // The repair classifier must only inspect output from this attempt. A prior
  // failed start may contain an import error while this one fails for an
  // unrelated reason (migration, port, or config).
  recentStderr = '';
  lastStartErrorKind = null;
  lastPortHolderPid = null;
  // A new start attempt invalidates the prior stop attribution —
  // whether the previous death was intentional or a crash, the
  // user is now asking for a fresh boot. Reset so the next
  // transition to "not running" reflects this start cycle's reason.
  lastStopIntentional = null;
  _stopRequested = false;

  const spawnCommand = await serverSpawnCommand();
  if ('error' in spawnCommand) {
    lastStartError = spawnCommand.error;
    lastStartErrorKind = 'not-installed';
    clearFactoryStartState();
    return { ok: false, reason: lastStartError };
  }
  const { cmd: spawnCmd, args: spawnArgs, cwd: spawnCwd } = spawnCommand;

  pendingStart = (async (): Promise<StartServerResult> => {
    // Hand the server the same config home the desktop app uses so both sides
    // agree — including the per-build isolation (~/.cowork-<kind>) that keeps a
    // non-prod build off the production SQLite DB (ENG-324). cowork-server
    // derives every path from COWORK_HOME (see cowork.common.paths).
    //
    // Only set it for NON-prod builds. Prod's home is the server's own default
    // (~/.cowork), so leaving COWORK_HOME unset keeps prod byte-for-byte as
    // before this change — crucially, cowork-server drops the legacy
    // ~/.anton/.env fallback whenever COWORK_HOME is present, so setting it for
    // prod would silently stop consulting that file for un-migrated installs.
    const kind = buildKind();
    const dataHome = coworkHome();
    // Per-account store paths, so a second account on this machine never reads
    // the first account's tasks, files, vault or memory. Empty for a signed-out
    // app and for the account that owns the default root, which is what keeps
    // an existing single-account install on exactly the paths it has today.
    const active = readActiveAccount(dataHome);
    const account = resolveAccountRoot(dataHome, active);
    const owner = factoryOwnerUserId(active);
    _startingFactoryOwner = owner;
    const accountDataRootAtSpawn = accountDataRoot(active);
    _startingAccountDataRoot = accountDataRootAtSpawn;
    const installHooks = factoryRunEnabled();
    const hookEntry = app.isPackaged ? PACKAGED_HOOK_SWITCH : undefined;
    if (installHooks) {
      try {
        installHookShim(accountDataRootAtSpawn, process.execPath, hookEntry);
      } catch (error) {
        diagnostic("main.server-process", "WARNING", "factory_hook_install_failed", 'Could not install cowork-hook for this account', error);
      }
    }
    const accountEnv = sidecarEnvForSession(dataHome, active);
    // Per-organization store paths inside that account root. COWORK_HOME stays
    // put: it carries the .env and the provider config, which no organization
    // switch rewrites, so moving it would leave a switched-to organization
    // unconfigured.
    const orgAtSpawn = readActiveOrg(accountDataRootAtSpawn);
    const orgStoreRootAtSpawn = orgStoreRoot(accountDataRootAtSpawn, orgAtSpawn);
    _startingOrgStoreRoot = orgStoreRootAtSpawn;
    const orgEnv = orgStoreEnv(accountDataRootAtSpawn, orgAtSpawn);
    diagnostic("main.server-process", "INFO", "server_build_kind_data_home",
      `[server] build kind "${kind}" → data home ${dataHome}` +
        (accountEnv.COWORK_HOME ? ` → account root ${accountEnv.COWORK_HOME}` : '') +
        (orgEnv.DATABASE_URI ? ` → organization stores ${orgStoreRootAtSpawn}` : ''),
    );
    /* The bearer token reaches the server in the stdin line below and nowhere
       else, so a COWORK_AUTH_TOKEN this app inherited stays out of the
       server's environment, which cell code inherits. cowork-server echoes
       an owner value at /health from COWORK_SERVER_OWNER or OWNER; this app
       stamps none, so inherited ones stay out too, and the empty OWNER below
       outranks an OWNER line in a .env file the server reads. Its /health
       then names no owner. */
    /* An inherited UPGRADE_UNSTAMPED_STORE_ENV stays out as well: the server
       upgrades a store in place only on the start a person asked for
       (opts.upgradeUnstampedStore, below). */
    const {
      COWORK_AUTH_TOKEN: _inheritedToken,
      COWORK_SERVER_OWNER: _inheritedServerOwner,
      OWNER: _inheritedOwner,
      [UPGRADE_UNSTAMPED_STORE_ENV]: _inheritedStoreUpgrade,
      ...inheritedEnv
    } = process.env;
    const env = {
      /* The rest of this app's environment passes through, including any
         HTTPS_PROXY that whoever started the app set, which the Python server
         sends its outbound HTTPS through, provider requests included. The
         server trusts the operating system's root store (truststore, at
         cowork-server's start), so on a network that inspects TLS, the root
         IT installs there works. A packaged build has already deleted the CA
         names (SSL_CERT_FILE, SSL_CERT_DIR, REQUESTS_CA_BUNDLE and
         CURL_CA_BUNDLE) from this environment (SCRUBBED_LAUNCH_ENV in
         launch-guard.ts), because agent code can set them for the app's next
         launch. An unpackaged run passes them on, and the server honors them
         as well as the store. NODE_USE_SYSTEM_CA below reaches only the Node
         programs the server starts, not the server. */
      ...withoutEnvNames(inheritedEnv, SIDECAR_DROPPED_INHERITED_ENV_NAMES),
      ...(await loadBundledServerCredentials()),
      // An unpackaged checkout may use the developer-owned GitHub and Linear
      // OAuth clients in ~/.cowork-dev/.env. Pass only its fixed location to
      // the sidecar: cowork-server owns dotenv parsing and admits only the
      // OAuthSettings fields, so client secrets never traverse Electron's
      // child-process environment or logs.
      ...(!app.isPackaged ? { COWORK_DEV_OAUTH_ENV_FILE: DEV_OAUTH_ENV_FILE } : {}),
      PATH: getEnvPath(),
      PYTHONUNBUFFERED: '1',
      // Both port names: COWORK_SERVER_PORT for every shipped server and
      // COWORK_LISTEN_PORT (the server's newer primary alias) so a future
      // alias cleanup server-side can never strand this app again.
      // Force Python UTF-8 mode so cowork-server (and the anton scratchpad it
      // spawns) never fall back to the host code page — e.g. GBK/cp936 on
      // Chinese Windows, which crashes on non-ASCII file reads / output
      // (ENG-824). UTF-8 mode already makes open()/filesystem/stdio UTF-8 with
      // the lenient surrogateescape handler; we deliberately do NOT set
      // PYTHONIOENCODING (a bare value downgrades stdio to strict). Respect an
      // explicit operator override if one is already set.
      PYTHONUTF8: process.env.PYTHONUTF8 || '1',
      /* A release build's nodeOptions fuse makes Electron remove
         NODE_EXTRA_CA_CERTS from this process's environment before any app
         code runs, so Node programs the server starts (npx-based tools) can't
         take a corporate root from it. This sends them to the operating
         system's trust store instead, where IT installs a corporate root. On
         macOS and Windows, nothing can add a root to that store without the
         user's or an admin's consent. On Linux, SSL_CERT_FILE and SSL_CERT_DIR
         in this environment replace the paths Node reads the store from (see
         system-trust.ts). The Python server itself ignores this variable, and
         a Node version without system-store support ignores it too. */
      NODE_USE_SYSTEM_CA: '1',
      COWORK_SERVER_PORT: String(serverPort),
      COWORK_LISTEN_PORT: String(serverPort),
      // An unpackaged run lets the server pick its preview listener's port.
      COWORK_PREVIEW_PORT: String(app.isPackaged ? preferredPreviewPort(serverPort) : 0),
      COWORK_SERVER_HOST: SERVER_HOST,
      /* No owner value: an empty OWNER outranks an OWNER line in a .env file
         the server reads, so /health names none. COWORK_REQUIRE_AUTH, which
         a launch with no owner would otherwise turn off, comes from
         serverSecuritySwitches below. */
      OWNER: '',
      // The server builds OAuth redirect URIs from server_origin, which
      // otherwise defaults to the fixed :26866. Since ENG-439 the packaged
      // server listens on a per-user derived port, so without this the
      // redirect points at a dead :26866 and "Allow" lands on an unreachable
      // page. Pin the origin to the port we actually spawned on. Google does
      // not validate the port for loopback (127.0.0.1) redirect URIs.
      COWORK_SERVER_ORIGIN: getServerOrigin(),
      // The desktop owns its per-project folders. Managed servers retain the
      // permissions selected by the operator for their mounted workspaces.
      COWORK_PRIVATE_PROJECT_DIRS: 'true',
      // Lets anton's html artifact lint reuse the Chromium
      // we already ship instead of needing its own browser install.
      // `process.execPath` is the binary currently running us — correct in
      // both dev (raw node_modules/electron) and packaged builds (the
      // shipped product binary). Only the first needs the app it loads named.
      ANTON_HTML_LINT_BROWSER: process.execPath,
      ...htmlLintAppEnv(app.isPackaged, __dirname),
      // The agent's code runs under macOS Seatbelt or a Windows AppContainer,
      // kept from Cowork's data, the OS credential store and the server's
      // environment, in every build. Launching the app with
      // COWORK_DESKTOP_SANDBOX=off is the support switch.
      ...((process.platform === 'darwin' || process.platform === 'win32') && process.env.COWORK_DESKTOP_SANDBOX !== 'off'
        ? { COWORK_DESKTOP_SANDBOX: 'on' }
        : {}),
      ...(kind !== 'prod' ? { COWORK_HOME: dataHome } : {}),
      // Last, so an account's own root wins over the build-kind home. Empty for
      // the account that owns the default root, which is what leaves prod's
      // legacy ~/.anton/.env fallback in place — that is dropped only when
      // COWORK_HOME is set at all.
      ...accountEnv,
      ...orgEnv,
      [FACTORY_OWNER_USER_ID_VAR]: owner,
      ...processQuarantineBucketEnv(dataHome),
      // The hand-off itself goes over stdin below: cell code inherits this
      // environment, so only the flag may appear here.
      [STDIN_FLAG]: String(HANDOFF_PROTOCOL),
      /* Auth, tenancy, identity headers and CORS origins. The server ranks
         its environment above every .env file, and code the agent runs can
         write those files, so these go after the inherited and account
         variables and no .env line decides them. Packaged builds have already removed
         inherited Python module search paths in launch-guard.ts. */
      ...serverSecuritySwitches({ serverPort, env: inheritedEnv }),
      /* Propagate the client's environment (staging/dev) to the server so its
         own env-aware MindsHub defaults resolve to the same host the desktop
         build points at. Only set when the build is baked for a non-prod env
         and the caller hasn't already pinned ENV explicitly. Only an
         unpackaged run can pin it: a packaged build deletes an inherited ENV
         at start (SCRUBBED_LAUNCH_ENV in launch-guard.ts). */
      ...(MINDS_ENV_SLUG && !process.env.ENV ? { ENV: MINDS_ENV_SLUG } : {}),
      // The auth this build signs in against. A PR environment shares ENV=dev with dev itself,
      // so without it the sidecar would mint and revoke turn keys at dev's auth.
      ...(MINDS_AUTH_HOST ? { COWORK_MINDS_AUTH_ORIGIN: MINDS_AUTH_HOST } : {}),
      // SLACK_CONNECTOR_ENABLED (Slack's In-Browser Connect through its MCP
      // server) is left to cowork-server's default for every build: Slack's
      // MCP refuses our app while it is distributed outside the Marketplace,
      // so In-Browser Connect signs in for Slack's REST API. A local dev run
      // can still set it in cowork-server's .env.
      // A staging, preview or dev build's turns are ours, not users'.
      // The person's switch for the agent's usage events (Settings), read from
      // the account's dotenv at each start.
      ...analyticsEnv(kind, process.env, antonDotenvNames(spawnCwd ?? process.cwd()), {
        usageEvents: usageEventsOn(readEnvFile()),
      }),
      ...(opts.upgradeUnstampedStore ? { [UPGRADE_UNSTAMPED_STORE_ENV]: 'true' } : {}),
    };

    /* A restore an earlier start owes, or one that stopped part-way, is
       finished before a server opens the store, after the stop of a recorded
       server above. */
    const migrationTarget = migrationTargetFromEnv(env, credentialClearState, recordsDeleteState);
    const interrupted = migrationTarget ? await finishRestoreBeforeSpawn(migrationTarget.databasePath) : null;
    if (interrupted?.status === 'failed') return refuseSpawnOverRestore(interrupted);
    const migrationSpawn = migrationTarget ? migrationSpawnOf(migrationTarget) : null;

    // detached: true on POSIX puts the child in its own process group so
    // we can kill the entire tree (uv + grandchild python) with a single
    // process.kill(-pid). Without this, SIGTERM only reaches `uv` and
    // the grandchild python survives, holding the port.
    openLogStream(opts.restartEpoch === undefined);

    /* The bearer token and the window proof stay local to this start until
       the server proves the app secret, and are published just before the
       start reports ready. */
    const launch = newServerCredentials();
    const secrets = process.platform === 'darwin' || process.platform === 'linux' ? takeConnectorSecrets(env) : {};
    const sendsConnectorSecrets = Object.keys(secrets).length > 0;
    const handoff: LaunchHandoff = {
      appSecret: newAppSecret(), ...launch, mindsApiOrigin: MINDS_API_HOST,
      ...(sendsConnectorSecrets && { connectorSecrets: secrets }),
    };
    const factoryStart = await prepareFactoryStart(env);
    if (factoryStart.unfinishedRestore) { lastStartError = UNFINISHED_RESTORE_ERROR; lastStartErrorKind = null; clearFactoryStartState(); return { ok: false, reason: lastStartError, port: serverPort }; }
    const child = spawn(spawnCmd, spawnArgs, {
      cwd: spawnCwd,
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
      detached: process.platform !== 'win32',
    });
    const migrationStart = trackMigrationStart(migrationSpawn, child);
    /* One line, and the pipe stays open until main stops this server or
       exits. The server moves the pipe off its stdin before it starts any
       process, and exits when the pipe closes (`stdin_held_open`), so a server
       outlives a crashed or force-quit app by seconds at most. */
    child.stdin?.on('error', (err) => {
      diagnostic("main.server-process", "WARNING", "server_app_secret_stdin_write_failed", err);
    });
    child.stdin?.write(launchStdinLine(handoff));
    /* The next launch stops this process if it is still running then, and
       only this one (server-record.ts). Written before the wait for /health,
       so a crash during the start still leaves it. The start time follows
       once the lookup answers; on Windows that runs PowerShell, which the
       start never waits on. */
    const record = recordFile();
    let childExited = false;
    if (child.pid) {
      const spawned: RecordedServer = { pid: child.pid, command: spawnCmd, args: spawnArgs, port: serverPort, startedAt: null };
      writeServerRecord(record, spawned);
      void processStartedAt(child.pid).then((startedAt) => {
        // Only while the record is still this child's: a later spawn's stays.
        if (startedAt && !childExited && readServerRecord(record)?.pid === spawned.pid) {
          writeServerRecord(record, { ...spawned, startedAt });
        }
      });
    }

    child.stdout.on('data', (d) => {
      const text = d.toString();
      // Server logs go to stdout via uvicorn — the python crash trace
      // we want to surface lives on stderr, but errors propagated
      // through logging.error often land on stdout too. Buffer both
      // so the help modal has the complete picture.
      appendStderr(text);
      writeLog(text);
      process.stdout.write(text);
    });
    child.stderr.on('data', (d) => {
      const text = d.toString();
      appendStderr(text);
      writeLog(text);
      process.stderr.write(text);
    });
    // Whether this attempt's child is done (childExited, above), and why. Local
    // to the attempt so a late event from a previous child can't decide this
    // one's outcome.
    let childExitCode: number | null = null;
    let spawnError: string | null = null;

    // A spawn that never happens (EPERM from antivirus, ENOENT on a broken uv
    // shim) emits 'error' and nothing else — no stdout, no stderr, no exit.
    // Without this listener that whole class of failure was invisible and got
    // reported as a health timeout with an empty log, which sent users looking
    // for a slow backend when the program had not run at all. Node also throws
    // an unhandled 'error' when nothing is listening.
    child.on('error', (err) => {
      spawnError = err instanceof Error ? err.message : String(err);
      // Put it where the diagnostics tail and the on-disk log will show it, so
      // "no log captured" stops being the only evidence of a launch failure.
      appendStderr(`spawn failed: ${spawnError}\n`);
      writeLog(JSON.stringify({ logged_at: new Date().toISOString(), logger: "main.server-process", log_level: "ERROR", event: "backend_spawn_failed", message: "Backend process could not start", error_type: err instanceof Error ? err.name : "Error" }) + "\n");
      diagnostic("main.server-process", "ERROR", "cowork_server_spawn_failed", err);
    });
    child.on('exit', (code, signal) => {
      const wasCurrent = serverProcess === child;
      childExited = true;
      childExitCode = code;
      child.stdin?.destroy();
      if (child.pid) clearServerRecord(record, child.pid);
      // A late exit of an earlier child, one a failed start or a forced reap
      // already let go of, says nothing about the server running now.
      if (!wasCurrent) return;
      // Whether this was a healthy sidecar, rather than a start's child.
      const wasStarted = serverStarted;
      _runningOrgId = null;
      serverStarted = false;
      serverProcess = null;
      lastExitCode = code;
      lastExitAt = Date.now();
      // Attribute the death: if `_stopRequested` is set, this exit
      // was caused by stopServer() (user clicked Stop, or the app is
      // quitting). Otherwise the python died on its own — surface
      // that in the diagnostics so the modal shows the failure
      // panel instead of a calm "you stopped it" message.
      lastStopIntentional = _stopRequested;
      _stopRequested = false;
      // Until a new server proves the secret, whatever takes the port must get
      // no access tokens, and the window's requests must carry no bearer token
      // or window proof.
      if (!lastStopIntentional) {
        setServerTrust('none');
        clearServerCredentials();
      }
      if (!lastStopIntentional && code !== 0) {
        // A signal death has no numeric exit code. Keep its terminal evidence
        // even when the backend could not write a diagnostic before it died.
        const exitSignal = signal && Object.hasOwn(os.constants.signals, signal) ? signal : undefined;
        const fields = {
          ...(code !== null ? { exit_code: code } : {}),
          ...(exitSignal ? { exit_signal: exitSignal } : {}),
        };
        writeLog(JSON.stringify({ logged_at: new Date().toISOString(), logger: "main.server-process", log_level: "ERROR", event: "backend_exited", message: "Backend process exited", ...fields }) + "\n");
        diagnostic("main.server-process", "ERROR", "backend_exited", fields);
      }
      logStream?.end();
      logStream = null;
      if (wasStarted && !lastStopIntentional) {
        const exitSignal = signal ?? null;
        lastCrash = { at: Date.now(), exitCode: code, exitSignal, log: recentStderr };
        const healthySince = supervision.healthySince;
        if (healthySince !== null && Date.now() - healthySince >= SERVER_RESTART_BUDGET_RESET_MS) {
          supervision.attempts = 0;
        }
        scheduleServerRestart({ exitCode: code, exitSignal, deadPid: child.pid });
      }
      notifyServerState();
    });

    serverProcess = child;
    // Also set after /health. No hand-over reads it before then: pushMindsCredentialNow
    // returns early until isServerRunning(), which needs that /health answer.
    _runningOrgId = orgAtSpawn;

    // Wait on the child's liveness, not on a fixed timer: poll /health for as
    // long as the process is alive and still starting, up to the hard cap. A
    // slow machine gets the time it needs; a sidecar that dies is reported the
    // moment it dies rather than after the full budget.
    const waitStartedAt = Date.now();
    let step = decideStartWait({ healthy: false, spawnError, exited: childExited, elapsedMs: 0, capMs: startCapMs });
    let clearsPendingCredentials = false;
    let lastProbe: HealthProbe | null = null;
    let lastChallenge = '';
    let stdinEnded = false;
    while (step.action === 'poll') {
      await sleep(HEALTH_POLL_INTERVAL_MS);
      lastChallenge = newAppChallenge();
      const probe = await probeHealthOnce(serverPort, HEALTH_PROBE_TIMEOUT_MS, lastChallenge);
      lastProbe = probe;
      clearsPendingCredentials = probe.clearsPendingCredentials;
      /* A server without the stdin watch keeps the pipe on its stdin, so its
         children would inherit a stdin that never ends; such a server gets
         the end of the pipe, as before the watch existed. */
      if (probe.state !== 'unreachable' && !probe.watchesStdin && !stdinEnded) {
        stdinEnded = true;
        child.stdin?.end();
      }
      /* A compatible answer makes the start ready, and the checks below decide
         whether it is this child's. Only a server that passes them gets the
         bearer token and the window proof, which the start publishes to the
         request listener and authHeader() just before the started hook runs.
         That hook hands over the MindsHub credential and the in-app browser's
         key. */
      const missingConnectorHandoff = probe.state === 'compatible' && sendsConnectorSecrets && !probe.readsConnectorSecrets;
      step = decideStartWait({
        healthy: probe.state === 'compatible' && !missingConnectorHandoff,
        incompatible: probe.state === 'incompatible' || missingConnectorHandoff,
        spawnError,
        exited: childExited,
        elapsedMs: Date.now() - waitStartedAt,
        capMs: startCapMs,
      });
    }

    /* The answer that made the start ready must prove this launch's secret,
       and the server main spawned must be the only process listening on the
       port. A server that binds its pid into the proof (`server_pid`) is
       checked against that pid alone; an older one, against the process tree
       this start spawned. Anything else gets nothing, and the child is
       stopped. */
    let untrustedReason: string | null = null;
    if (step.action !== 'fail' && lastProbe) {
      const proven = judgeServer(lastProbe, lastChallenge) === 'protected';
      const listeners = proven && child.pid !== undefined
        ? await judgeListenersWithRetry(serverPort, { rootPid: child.pid, provenPid: provenServerPid(lastProbe, lastChallenge) })
        : null;
      const verdict = listeners?.verdict === 'ours' ? 'protected' : 'untrusted';
      if (proven && verdict === 'untrusted') {
        diagnostic("main.server-process", "WARNING", "server_listener_not_spawned_by_this_start", `[server] the listeners on port ${serverPort} are not only this start's server: ${JSON.stringify(listeners)}`);
      }
      if (verdict === 'protected') await dropPooledConnections();
      setServerTrust(verdict, lastProbe);
      untrustedReason = verdict === 'untrusted' ? untrustedStartMessage(proven, listeners) : null;
    }
    /* The process main spawned is the server, so a start whose child has
       exited failed, even if something still answers the port. Checked after
       the lookups above, which the child can outlive by only a moment. */
    if (step.action === 'ready' && childExited) {
      step = { action: 'fail', kind: 'exited' };
      untrustedReason = null;
      setServerTrust('none');
    }

    if (step.action === 'fail' || untrustedReason !== null) {
      if (step.action === 'fail') {
        const elapsedMs = Date.now() - waitStartedAt;
        // A refused launch hand-off, for one, ends with a line naming the problem.
        const refusal = serverStartRefusal(recentStderr);
        const dataStoreRefusal = step.kind === 'exited' ? dataStoreRefusalOf(refusal) : null;
        /* The boot deaths with their own remedy: a sign-out's credential clear
           that the backend refused to start past, and a local data store the
           backend would not open. */
        let kind = step.kind;
        if (step.kind === 'exited' && recentStderr.includes(PENDING_CLEAR_FAILURE_LOG)) kind = 'credential-clear';
        else if (dataStoreRefusal) kind = 'data-store';
        lastStartErrorKind = kind;
        lastDataStoreFailure = kind === 'data-store' && dataStoreRefusal
          ? { refusal: dataStoreRefusal, databasePath: migrationTarget?.databasePath ?? null }
          : null;
        lastStartError = startFailureMessage({
          kind,
          exitCode: childExitCode,
          spawnError,
          elapsedMs,
          refusal,
        });
      } else {
        lastStartErrorKind = null;
        lastStartError = untrustedReason ?? untrustedStartMessage(false, null);
      }
      // Reap the spawned child instead of leaving it as a zombie
      // pinning the port. If we don't, every failed restart leaks a
      // python that still owns the port, so subsequent restart attempts
      // bind-collide and fail the same way — making the "stop +
      // start" cycle look broken from the user's side. SIGTERM with
      // a SIGKILL fallback so a hung uvicorn boot can't outlive us.
      //
      // Skipped when the spawn itself failed: there is no process to reap, and
      // Node never emits 'exit' for one that never existed, so the wait below
      // would spend its full 2s on an event that cannot arrive — on the one
      // failure path whose entire point is that it reports immediately.
      // endChild also closes the pipe, which ends this child through its own
      // watch too.
      if (!childExited && !spawnError) await endChild(child, 2_000, 1_000);
      child.stdin?.destroy();
      // Whatever still holds the port is a real, nameable cause the user can
      // act on. Main never stops it: it may be another user's or a
      // cowork-server started from a terminal.
      const portHolders = await listenerPids(serverPort);
      lastPortHolderPid = portHolders?.[0] ?? null;
      /* An answer without the protocol from a process other than this start's
         server is that process speaking, not an old server of this app's. */
      if (lastStartErrorKind === 'incompatible' && lastPortHolderPid !== null) {
        lastStartErrorKind = null;
        lastStartError = `Another process (pid ${lastPortHolderPid}) answers on port ${serverPort}, so Cowork stopped its own backend.`;
      }
      diagnostic("main.server-process", "ERROR", "server_start_failed_on_port", `[server] start failed on port ${serverPort}: ${lastStartError}`);
      if (serverProcess === child) {
        serverProcess = null;
        _runningOrgId = null;
      }
      // Whatever holds the port now gets no bearer token or window proof.
      clearServerCredentials();
      /* The server is gone once its exit was seen and no server is left. A
         process that answered in its place and still listens keeps the
         restore owed. */
      const ownRestore = await restoreAfterFailedStart(migrationStart, childExited && noServerLeft(portHolders));
      const databaseRestore = failedStartDatabaseRestore(ownRestore, interrupted);
      /* The factory backup goes back last: the sidecar takes it before either
         lineage migrates, so it is older than the pre-migration copy. */
      await settleFailedFactoryStart(factoryStart, { output: recentStderr, exitMessage: lastStartError, sidecarExited: childExited });
      return {
        ok: false,
        reason: lastStartError,
        port: serverPort,
        ...(databaseRestore ? { databaseRestore } : {}),
      };
    }
    /* The server proved the secret. From here the request listener and
       authHeader() send this launch's values, before the started hook runs,
       and the requests held during the start go out with them. */
    publishServerCredentials(launch);
    releaseRequestsHeldForStart();
    serverStarted = true;
    handOverCount += 1;
    _handingOver = true;
    noteSlowHandOver(handOverCount);
    supervision.healthySince = Date.now();
    supervision.ended = false;
    supervision.heldUntil = null;
    // The sidecar is up, so a restart still pending has nothing to do.
    cancelServerRestart('came-up');
    _runningAccountRoot = account;
    _runningFactoryOwner = owner;
    _runningAccountDataRoot = accountDataRootAtSpawn;
    _runningOrgStoreRoot = orgStoreRootAtSpawn;
    _runningOrgId = orgAtSpawn;
    noteServerClearsPendingCredentials(clearsPendingCredentials);
    if (migrationStart) settleMigrationBackupAfterStart(migrationStart, opts.holdMigrationBackup === true);
    // How long the start actually took. Only failures used to say anything,
    // which meant a slow-but-successful boot — the case this budget exists for
    // — left no trace at all, and a support log could not distinguish "came up
    // in 2s" from "came up in 80s and nearly missed the cap".
    diagnostic("main.server-process", "INFO", "server_healthy_on_port_after_ms", `[server] healthy on port ${serverPort} after ${Date.now() - waitStartedAt}ms`);
    // Successful start — clear the previous failure note but keep
    // the rolling stderr in case downstream code wants to inspect.
    lastStartError = null;
    lastStartErrorKind = null;
    lastPortHolderPid = null;
    await settleStartedFactoryStart(factoryStart);
    if (installHooks) {
      try {
        /* The relay tells the counter of each dialog the writer's hooks
           open and close, which a tray send reads (redirects.ts), and the
           hook listeners of each hook, such as the restore watch's prompt
           hooks (hook-taps.ts). */
        const relay = await installWarmHookShim(
          accountDataRootAtSpawn,
          (sessionId, hook, end) => {
            claudeHookSeen(sessionId, hook);
            /* A PreToolUse's answer waits for Cowork's Enter on its way to
               the pty, and a PermissionRequest's end may close its call's
               ask (redirects.ts, hook-relay.ts). */
            return terminalInputCounter().claudeHook(sessionId, hook, end);
          },
          app.isPackaged ? packagedRelayClient(process.execPath) : undefined,
          hookEntry,
        );
        if (relay) {
          // The sidecar can exit during the socket bind. A later account or
          // sidecar start owns a separate relay and cleans up only its own.
          if (serverProcess !== child || childExited) await relay.stop();
          else child.once('exit', () => { void relay.stop(); });
        }
      } catch (error) {
        diagnostic("main.server-process", "WARNING", "factory_hook_relay_unavailable", 'Using the standalone hook without the desktop relay', error);
      }
    }
    return { ok: true, port: serverPort };
  })();

  notifyServerState();
  try {
    return await pendingStart;
  } finally {
    pendingStart = null;
    _startingOrgStoreRoot = undefined;
    _startingAccountDataRoot = undefined;
    _startingFactoryOwner = undefined;
  }
}

// Stop the python child and wait for it to actually exit before
// returning. Earlier the function fired SIGTERM and immediately nulled
// `serverProcess`, which let a subsequent `startServer()` race ahead
// and spawn a new python on a port the dying child still owned —
// surfacing as a 15s /health timeout instead of an obvious failure.
//
// Three phases:
//   1. SIGTERM, wait up to 6s for graceful shutdown. Sized to outlast the
//      sidecar's own shutdown work rather than picked round: its channel
//      drain alone budgets 3s, so the previous 3s here could never let the
//      rest of its teardown finish. The wait ends the moment the child exits,
//      so a healthy stop still returns in milliseconds and only a genuinely
//      slow shutdown spends the extra time.
//   2. SIGKILL, wait up to 1.5s for hard kill.
//   3. Clear the slot regardless — if the OS truly orphaned the child,
//      we'd rather lose track of it than block app quit forever.
export async function stopServer(): Promise<void> {
  // At once, before the wait for the lock: a restart queued behind it then does nothing.
  cancelServerRestart('stopped');
  return withServerLifecycle(stopServerUnlocked);
}

async function prepareCodingTasksForShutdown(): Promise<void> {
  if (!serverStarted) return;
  try {
    const response = await fetch(`${getServerOrigin()}/api/v1/coding/runtime/prepare-shutdown`, {
      method: 'POST',
      headers: authHeader(),
      signal: AbortSignal.timeout(PREPARE_SHUTDOWN_TIMEOUT_MS),
    });
    if (!response.ok) {
      diagnostic("main.server-process", "WARNING", "coding_shutdown_checkpoint_returned_http", { status: response.status });
    }
  } catch (error) {
    // The sidecar may already be unhealthy. Continue with the bounded process
    // teardown; its startup reconciliation remains the crash-safety fallback.
    diagnostic("main.server-process", "WARNING", "coding_could_not_checkpoint_active_tasks_before_shutdown", '[coding] could not checkpoint active tasks before shutdown', error);
  }
}

// Windows ends the tree with taskkill /F, so Python never reaches its own revoke; ask for it first.
async function revokeTurnKeysBeforeStop(): Promise<void> {
  if (!serverStarted) return;
  try {
    const response = await fetch(`${getServerOrigin()}/api/v1/runtime-credential/minds/prepare-shutdown`, {
      method: 'POST',
      headers: authHeader(),
      signal: AbortSignal.timeout(REVOKE_TURN_KEYS_TIMEOUT_MS),
    });
    // 404: a server from before this route, which revokes in its own shutdown.
    if (!response.ok && response.status !== 404) {
      diagnostic("main.server-process", "WARNING", "turn_key_revoke_before_stop_returned_http", { status: response.status });
    }
  } catch (error) {
    diagnostic("main.server-process", "WARNING", "turn_key_revoke_before_stop_failed", '[server] could not revoke turn keys before stopping', error);
  }
}

// Both authenticate, so they run before the credentials are dropped.
async function prepareServerForStop(): Promise<void> {
  await Promise.all([prepareCodingTasksForShutdown(), revokeTurnKeysBeforeStop()]);
}

async function stopServerUnlocked(): Promise<void> {
  /* Again under the lock: a sidecar that crashed while this stop waited for
     the lock armed a restart after the first cancel. */
  cancelServerRestart('stopped');
  /* The next start keeps this port, which the window already has, and checks
     whether anything else took it meanwhile (checkResolvedPort). */
  clearAppSecret();
  const proc = serverProcess;
  if (!proc) {
    clearServerCredentials();
    serverStarted = false;
    _handingOver = false;
    _runningOrgId = null;
    lastStopIntentional = true;
    notifyServerState();
    return;
  }
  _stopping = true;
  notifyServerState();
  try {
    await stopRunningServer(proc);
  } finally {
    _stopping = false;
    notifyServerState();
  }
}

async function stopRunningServer(proc: ChildProcess): Promise<void> {
  // Tell the child's exit handler this death is intentional. Set
  // BEFORE the kill so there's no chance the exit event fires before
  // we've recorded our intent.
  _stopRequested = true;

  // Mark not-running immediately so the renderer's `isServerRunning`
  // check reflects intent. We keep `serverProcess` non-null until we
  // actually verify exit so a racing startServer can't double-spawn.
  // The checkpoint request authenticates, so the bearer token and the window
  // proof are dropped only after it.
  await prepareServerForStop();
  clearServerCredentials();
  serverStarted = false;
  _handingOver = false;
  _runningAccountRoot = undefined;
  _runningFactoryOwner = undefined;
  _runningAccountDataRoot = undefined;
  _runningOrgStoreRoot = undefined;
  _runningOrgId = null;

  await endChild(proc, SIGTERM_GRACE_MS, SIGKILL_GRACE_MS);

  // Clear the slot only if it still points at the same child — a
  // concurrent startServer() may have replaced it (shouldn't happen
  // with the renderer's serial restart flow but safe-guards against
  // future callers that don't await stopServer).
  if (serverProcess === proc) {
    serverProcess = null;
  }
}

// Last-resort reap that does NOT take the lifecycle lock.
//
// stopServer() queues behind whatever holds that lock, and a start holds it for
// as long as the sidecar is still coming up. On quit that means the polite stop
// can lose its race and the app exits with a python still importing, which then
// binds the port with nobody supervising it — the exact orphan the quit drain
// exists to prevent. This kills the process tree we have a handle on and closes
// its pipe, and is only for the path where stopServer() has already timed out.
// Whatever else holds the port is not ours and stays.
export async function forceReapServer(): Promise<void> {
  cancelServerRestart('stopped');
  const proc = serverProcess;
  if (proc) {
    _stopRequested = true; // the death is ours; don't report it as a crash
    killTree(proc, 'SIGKILL');
    proc.stdin?.destroy();
  }
  serverStarted = false;
  _handingOver = false;
  _runningOrgId = null;
  if (serverProcess === proc) serverProcess = null;
  notifyServerState();
}

// True once /health has confirmed the python is responsive and the child
// main spawned is still alive: an unexpected crash nulls serverProcess via the
// exit handler.
export function isServerRunning(): boolean {
  return serverStarted && serverProcess !== null;
}

// True between spawn() and the first successful /health probe — i.e.
// the python child exists but isn't proven ready yet. The renderer
// uses this to show "starting…" without firing a duplicate start.
export function isServerStarting(): boolean {
  return pendingStart !== null;
}

/**
 * The port of the server this app started, else null. Null during a
 * start too: until the start proves this launch's secret and checks who
 * listens, whatever answers the port may be another process, so nothing the
 * sidecar keeps (the in-app browser's address and key) goes there. The started
 * hook sends it once the start succeeds.
 */
export function runningServerPort(): number | null {
  return isServerRunning() ? serverPort : null;
}

/**
 * The store a sidecar is running or starting on, or null when there is none.
 * Read only through the live flags, because the recorded root outlives a stop.
 */
export function activeStoreRoot(): string | null {
  if (isServerRunning()) return _runningOrgStoreRoot ?? null;
  if (isServerStarting()) return _startingOrgStoreRoot ?? null;
  return null;
}

/**
 * The account data root a sidecar is running or starting on, as an absolute
 * path in the form accountDataRoot() gives, or null when there is none. Read
 * through the live flags, like activeStoreRoot.
 */
export function activeAccountDataRoot(): string | null {
  if (isServerRunning()) return _runningAccountDataRoot ?? null;
  if (isServerStarting()) return _startingAccountDataRoot ?? null;
  return null;
}

/**
 * Put back the pre-migration backup of the build the updater stopped after it
 * rejected that build. Call after stopServer(), inside the update's
 * maintenance window. Restores only a backup that build's start wrote. Unless
 * the stop saw that server's exit (and, on Windows, its tree kill finished),
 * the restore is only owed, and the rollback's start
 * finishes it before its spawn. Null when the last spawn named no SQLite
 * database.
 */
export async function restoreMigrationBackupAfterStop(): Promise<MigrationRestoreResult | null> {
  return withServerLifecycle(async () => {
    const start = _lastMigrationStart;
    if (!start) return null;
    await treeKills;
    const serverStopped = start.exited && !isServerRunning();
    return restoreMigrationBackup(start.spawn, 'update-rejected', serverStopped, credentialClearState);
  });
}

/**
 * Delete the pre-migration backup of the build the updater started, once the
 * updater accepts that build: after its health check and its auth probe pass.
 */
export async function acceptMigrationBackup(): Promise<void> {
  return withServerLifecycle(async () => {
    const start = _lastMigrationStart;
    if (start) cleanUpMigrationBackup(start.spawn.databasePath, { kind: 'update-accepted' });
  });
}

/**
 * Drop what this run and the last one learned about pending-store clears,
 * for a reinstall about to replace the server they came from. Call inside the
 * maintenance window, before the install runs; the next answer records anew.
 * Side effects: resets the in-memory answer and removes the record files.
 */
export function forgetServerCapability(): void {
  _serverClearsPendingCredentials = null;
  forgetServerClearsPendingCredentials(coworkHome());
}

/** Whether the installed sidecar consumes a store's pending credential clear at
 *  startup: what this run saw, else what the last run recorded, else null when
 *  no sidecar has ever answered. */
export function serverClearsPendingCredentials(): boolean | null {
  return _serverClearsPendingCredentials ?? installedServerClearsPendingCredentials(coworkHome());
}

/**
 * "Back up and start fresh": set the store's files aside under a new name
 * (data-store-set-aside.ts) and start a server, which makes a new store.
 *
 * Main decides from its own record whether this may run: only when the last
 * start failed on a data-store refusal, and no server is running or starting.
 * The file it renames is the one that start gave its server. The check and
 * the renames run in one lifecycle scope, so no start or stop runs between
 * them. The start runs after the scope, like any other top-level start.
 */
export async function startFreshDataStore(): Promise<DataStoreStartFreshResult> {
  const setAside = await withServerLifecycle(async (): Promise<DataStoreStartFreshResult> => {
    if (isServerRunning() || isServerStarting()) return { ok: false, reason: 'server-active' };
    const failure = lastDataStoreFailure;
    if (!failure) return { ok: false, reason: 'not-a-data-store-failure' };
    if (!failure.databasePath) return { ok: false, reason: 'no-store-file' };
    // The failed server's tree kill on Windows may still hold the files.
    await treeKills;
    const result = await setAsideDataStore(failure.databasePath, new Date());
    /* The store is gone from its name, so the refusal no longer describes
       it; a second request finds nothing to set aside. */
    if (result.ok) lastDataStoreFailure = null;
    return result;
  });
  if (!setAside.ok) return setAside;
  const started = await startServer();
  if (started.ok) return setAside;
  return {
    ok: false,
    reason: 'start-failed',
    setAside: setAside.setAside,
    ...(started.reason ? { detail: started.reason } : {}),
  };
}

/**
 * "Upgrade this data": start a server once with UPGRADE_UNSTAMPED_STORE_ENV
 * set, so it upgrades the store in place. Runs only when the last start
 * failed on DATA_STORE_REFUSALS.UNSTAMPED and no server is running or
 * starting, both read from main's own record inside one lifecycle scope with
 * the start, so that start is this request's own and carries the variable. A
 * failed upgrade is a failed start: it restores the pre-migration backup like
 * any other (restoreAfterFailedStart).
 */
export async function upgradeDataStoreAndStart(): Promise<DataStoreUpgradeResult> {
  return withServerLifecycle(async (): Promise<DataStoreUpgradeResult> => {
    if (isServerRunning() || isServerStarting()) {
      return { running: false, port: serverPort, error: 'The backend is already running or starting, so no upgrade was started.' };
    }
    if (lastDataStoreFailure?.refusal !== DATA_STORE_REFUSALS.UNSTAMPED) {
      return { running: false, port: serverPort, error: 'The last start did not stop on data without a version record, so there is nothing to upgrade.' };
    }
    const result = await startServer({ upgradeUnstampedStore: true });
    return { running: result.ok, port: result.port ?? serverPort, ...(result.reason ? { error: result.reason } : {}) };
  });
}


export function getServerDiagnostics(): ServerDiagnostics {
  return {
    running: isServerRunning(),
    starting: isServerStarting(),
    port: serverPort,
    lastError: lastStartError,
    lastErrorKind: lastStartErrorKind,
    portHolderPid: lastPortHolderPid,
    lastExitCode,
    lastStartAt,
    lastExitAt,
    recentLog: recentStderr,
    lastStopIntentional,
    lastCrash,
    dataStoreRefusal: lastDataStoreFailure?.refusal ?? null,
    dataStorePath: lastDataStoreFailure?.databasePath ?? null,
  };
}
