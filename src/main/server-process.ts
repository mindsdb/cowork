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
import { app } from 'electron';
import {
  accountOwnerToken,
  knownAccountRoots,
  readActiveAccount,
  resolveAccountRoot,
  sidecarEnvForSession,
  orgStoreEnv,
  orgStoreRoot,
  readActiveOrg,
  ACCOUNTS_DIR,
  listOrgSegments,
} from './account-data';
import { accountDataRoot, coworkHome, buildKind, readEnvFile } from './cowork-home';
import { loadBundledServerCredentials } from './credential-provisioning';
import { MINDS_ENV_SLUG } from './minds-urls';
import { analyticsEnv, antonDotenvNames, usageEventsOn } from './analytics-env';
import { authHeader, clearServerCredentials, newServerCredentials, publishServerCredentials } from './server-auth';
import { APP_CHALLENGE_HEADER, clearAppSecret, judgeServer, newAppChallenge, newAppSecret, serverTrust, setServerTrust } from './app-secret';
import { HANDOFF_PROTOCOL, STDIN_FLAG, launchStdinLine, serverSecuritySwitches, type LaunchHandoff } from '../shared/server-launch';
import { withServerLifecycle } from './server-lifecycle';
import { decideStartWait, serverStartRefusal, startFailureMessage } from './update-logic';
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
import { getEnvPath, resolveUv, coworkServerBinCandidates } from './uv-paths';
import {
  SERVER_START_CAP_MS,
  type ServerStartErrorKind,
} from '../shared/server-status';

const DEFAULT_PORT = 26866; // legacy port (ANTON on T9 keypad)

// The three bounded phases of a sidecar stop (see stopServer). Exported as one
// worst-case sum so the callers that race a stop against a ceiling (the quit
// drain in app.ts, the shell install in shell-auto-update-runtime.ts) cannot
// drift below what a slow but clean stop needs.
const PREPARE_SHUTDOWN_TIMEOUT_MS = 1_000;
const SIGTERM_GRACE_MS = 6_000;
const SIGKILL_GRACE_MS = 1_500;
export const SERVER_STOP_CEILING_MS = PREPARE_SHUTDOWN_TIMEOUT_MS + SIGTERM_GRACE_MS + SIGKILL_GRACE_MS;
const SERVER_HOST = '127.0.0.1';
const DEV_OAUTH_ENV_FILE = path.join(os.homedir(), '.cowork-dev', '.env');

// The sidecar binds a loopback port, which is machine-global, not
// per-OS-user. With fast user switching, whichever user launches first owns
// the port and every other user's app would adopt it — driving the first
// user's server and reading/writing their data. Two guards close that:
//   1. A per-OS-user port so two users don't land on the same port.
//   2. An owner token echoed at /health — a running server whose owner
//      matches ours is stopped and replaced; any other is never touched.
// Per-user port band: 26866..(26866+PORT_SPAN-1), clear of common dev ports.
const PORT_SPAN = 2000;

// Per-install owner token. Persisted under ~/.cowork (per-OS-user by
// filesystem perms), passed to the server via COWORK_SERVER_OWNER, and
// echoed back at /health so we can tell our own server from a foreign one.
let _ownerToken: string | null = null;
function serverOwnerSecret(): string {
  if (_ownerToken) return _ownerToken;
  const tokenPath = path.join(coworkHome(), '.server_owner');
  try {
    if (fs.existsSync(tokenPath)) {
      const existing = fs.readFileSync(tokenPath, 'utf-8').trim();
      if (existing) { _ownerToken = existing; return _ownerToken; }
    }
  } catch {
    // fall through and (re)create
  }
  const token = crypto.randomBytes(16).toString('hex');
  try {
    // Owner-only perms (0700 dir / 0600 file): the token decides which
    // servers count as ours. macOS home dirs are commonly
    // traversable, so a readable token would let another OS user pass their
    // server off as ours, or have ours routed around as foreign. chmod after
    // write pins the mode regardless of umask.
    fs.mkdirSync(coworkHome(), { recursive: true, mode: 0o700 });
    fs.writeFileSync(tokenPath, token + '\n', { encoding: 'utf-8', mode: 0o600 });
    fs.chmodSync(tokenPath, 0o600);
  } catch {
    // best-effort persistence; the token stays stable for this process at least
  }
  _ownerToken = token;
  return _ownerToken;
}

// The owner value a spawned server is stamped with and echoed back at /health,
// bound to the account AND the organization whose stores it was started on.
// `orgSegment` is null for the organization that owns the account root, so that
// session's token is exactly what it was before organizations were partitioned
// and an existing sidecar is still recognised as ours across the upgrade.
function serverOwnerToken(accountId?: string | null, orgSegment?: string | null): string {
  const base = accountOwnerToken(serverOwnerSecret(), accountId ?? null);
  if (!orgSegment) return base;
  return crypto.createHmac('sha256', base).update(orgSegment).digest('hex');
}

// Which organization subtree the session's stores sit in, or null when they are
// the account root's own. The path, not the recorded id: a session with no
// record yet and the organization that owns the root are the same stores, and
// stamping them alike is what keeps an un-partitioned install's server ours.
function currentOrgSegment(): string | null {
  const account = accountDataRoot();
  const stores = currentOrgStoreRoot();
  return stores === account ? null : path.basename(stores);
}

/**
 * Whether an owner token at /health is one THIS install could have stamped.
 *
 * Binding the token to the account means our own sidecar left over from a
 * previous account no longer matches the current one — but it is still ours, and
 * the branch for a genuinely foreign owner deliberately never touches it.
 * Left there, that orphan keeps the preferred port while we move to a random
 * one, and the renderer, whose port is a boot-time snapshot, would keep reading
 * the previous account's data from it. So: foreign owners move us off the port,
 * our own stale ones get reaped by the normal start path.
 */
function isOwnerTokenOurs(owner: string): boolean {
  const home = coworkHome();
  const roots: Array<[string | null, string]> = [[null, home]];
  for (const id of knownAccountRoots(home)) roots.push([id, path.join(home, ACCOUNTS_DIR, id)]);
  return roots.some(([id, root]) =>
    owner === serverOwnerToken(id)
    || listOrgSegments(root).some((seg) => owner === serverOwnerToken(id, seg)));
}

// Which account's stores this session uses, or null for the default root. Read
// from disk each time so that during a switch the running server (still on the
// old account) reads as foreign and is never touched. Side-effect free, so the
// probe paths below and the spawn path agree without either writing a claim.
function currentAccountRoot(): string | null {
  const home = coworkHome();
  return resolveAccountRoot(home, readActiveAccount(home));
}

// Which organization's stores this session uses, as an absolute path. Separate
// from the account root because an organization switch keeps the same account:
// comparing account ids alone reads as unchanged across a switch, so the
// sidecar would never be moved off the previous organization's database.
function currentOrgStoreRoot(): string {
  const account = accountDataRoot();
  return orgStoreRoot(account, readActiveOrg(account));
}

// Deterministic per-OS-user, per-build-kind port. Stable across launches for a
// given user+build (so we still find and replace our OWN crash-orphan), distinct between
// users (so one user's app can't land on another's server) AND between builds
// (prod/preview/stable no longer share ~/.cowork, so they mustn't share a port
// either — otherwise a non-prod build would perpetually route around prod's
// server onto a fresh random port and never reap its own orphan). Only
// used in the packaged app: dev/web reach the server through Vite's proxy /
// same-origin, which targets the fixed COWORK_SERVER_PORT||26866.
function preferredServerPort(): number {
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
  // existing prod install still lands on its historical port and replaces the
  // orphan a pre-upgrade build may have left behind.
  const kind = buildKind();
  if (kind !== 'prod') key = `${key}|kind:${kind}`;
  const digest = crypto.createHash('sha256').update(key).digest();
  return DEFAULT_PORT + (digest.readUInt16BE(0) % PORT_SPAN);
}

// Bind :0 to let the OS hand back a free port — used only when our preferred
// per-user port is held by a foreign server (a rare uid-hash collision).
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

// Which organization's stores the RUNNING sidecar was started on, as an
// absolute path. Captured at spawn rather than re-read later, so a record that
// moves during a start cannot make us record a root the process is not on.
let _runningOrgStoreRoot: string | undefined;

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
  return _runningAccountRoot === currentAccountRoot()
    && _runningOrgStoreRoot === currentOrgStoreRoot();
}

/**
 * Bring the running sidecar onto the current session's data root, restarting it
 * if it is serving another account's.
 *
 * The account is recorded at the auth choke point, which happens well before any
 * sign-in reaches `commitMindsSignIn` — and some sign-ins never reach it at all
 * (organization pick still pending, a network failure in org selection). In that
 * window the app is signed in as one account while the sidecar still serves
 * another's database, and any reload routes off THAT server's readiness. So this
 * runs on the readiness path too, which every boot and every reload passes
 * through, not only on the sign-in path.
 *
 * Returns whether the sidecar can be trusted for the current session.
 */
export async function ensureSidecarOnCurrentAccountRoot(): Promise<boolean> {
  if (!isServerRunning() && !isServerStarting()) return false;
  if (isServerStarting()) return false; // a start in flight will use the current root
  if (sidecarIsOnCurrentStores()) return true;
  diagnostic("main.server-process", "INFO", "server_running_on_another_account_data_root_restarting", '[server] running on another account data root — restarting');
  try {
    await stopServer();
    const result = await startServer();
    return result.ok && sidecarIsOnCurrentStores();
  } catch (err) {
    diagnostic("main.server-process", "WARNING", "server_could_not_move_the_sidecar_onto_this_account_root", '[server] could not move the sidecar onto this account root', err);
    return false;
  }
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
// A process found holding our port after a failed start — real evidence for
// the panel, which otherwise can only guess that "something may be on the
// port". Null when the port is free (the normal case).
let lastPortHolderPid: number | null = null;
let lastStartAt: number | null = null;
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

function openLogStream(): void {
  try {
    logStream?.end();
    const logPath = getServerLogPath();
    /* Electron does not guarantee the logs directory exists; create it
       here, at the one point we actually open the stream for writing. */
    fs.mkdirSync(path.dirname(logPath), { recursive: true });
    try {
      fs.renameSync(logPath, `${logPath}.1`);
    } catch {
      /* First launch, or a locked file — rotation is best-effort and must
         never keep the fresh log (or the spawn) from happening. */
    }
    const stream = fs.createWriteStream(logPath, { flags: 'w' });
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

// Kill a child process and its entire process tree. When we spawn with
// detached:true (POSIX) the child leads its own group, so process.kill(-pid)
// reaches grandchildren (e.g. python spawned by uv).
//
// Windows has no process groups to signal, and the thing we spawn is a
// launcher that runs python as a child — so proc.kill() terminates the
// launcher and leaves python importing, unsupervised. It then binds our port
// behind the app's back: the app has no handle on it, its own
// isServerRunning() says nothing is up, and only a fresh app launch recovers
// by reaping it. `taskkill /T` walks the tree, which is the whole point.
//
// /F (force) is used for the graceful phase too, because on Windows there is
// no polite form to try. Not because the sidecar can't answer one — uvicorn
// installs a SIGBREAK handler on win32 — but because nothing can deliver it as
// the child is spawned: `detached` is false on Windows so it never gets
// CREATE_NEW_PROCESS_GROUP, Electron main is a GUI process with no console to
// raise the event from, and the packaged target is a shim that would have to
// re-raise it into python anyway. Attempting it would cost a stall on every
// Stop and change nothing. The pre-existing behaviour here (TerminateProcess
// on the launcher) was never graceful either; this only widens it to the tree.
//
// What that costs, honestly: the DB is fine either way (SQLite runs its default
// rollback journal, and a TerminateProcess is gentler than the power cut it is
// already safe against). What is lost is the work the sidecar does in Python on
// the way down — an in-flight turn is written by a single persist() reached
// only from its own terminal handlers, so a hard kill mid-turn drops it. That
// gap is not specific to Windows and not created here: POSIX runs uvicorn with
// no graceful-shutdown timeout, so it waits unbounded on the open stream and
// takes the SIGKILL below instead. Closing it needs a cancel-then-stop
// handshake over loopback, which is its own change.
function killTree(proc: ChildProcess, signal: NodeJS.Signals): void {
  if (process.platform === 'win32') {
    const pid = proc.pid;
    if (pid) {
      // Numeric PID via execFile — no shell, nothing interpolated.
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
  } else if (proc.pid) {
    try { process.kill(-proc.pid, signal); return; } catch {}
  }
  try { proc.kill(signal); } catch {}
}

/* PIDs listening on a port, or null when the lookup itself failed or timed
   out, so a caller that must know the port is free can tell "nothing there"
   from "could not ask". */
function lookUpPortHolders(port: number): Promise<number[] | null> {
  if (process.platform === 'win32') {
    // lsof isn't available; parse `netstat -ano`.
    //
    // Nothing about the state column can be trusted. The word is localized
    // (ABHÖREN on a German Windows, ESCUCHANDO on a Spanish one), so matching
    // "LISTENING" made the whole orphan reap a silent no-op outside English
    // installs — on exactly the machines this matters for. Worse, some locales
    // render it as TWO words (Italian "IN ASCOLTO", French "À L'ÉCOUTE"), which
    // shifts every later column, so a fixed PID index is wrong there too.
    //
    // Two things that are NOT localized carry the whole match instead: the
    // foreign-address column, where a listening socket is the only TCP row with
    // an all-zero peer, and the PID, which is always the last column.
    return new Promise<number[] | null>((resolve) => {
      execFile('netstat', ['-ano'], { timeout: 4000 }, (err, stdout) => {
        // netstat prints its header even with no connections.
        if (err || !stdout) { resolve(null); return; }
        const pids = new Set<number>();
        for (const line of stdout.split(/\r?\n/)) {
          // columns: proto  local-addr  foreign-addr  state…  pid
          const cols = line.trim().split(/\s+/);
          if (cols.length < 5) continue; // UDP rows have no state column
          if (!/^TCP/i.test(cols[0])) continue;
          if (!cols[1].endsWith(`:${port}`)) continue;
          if (cols[2] !== '0.0.0.0:0' && cols[2] !== '[::]:0') continue;
          const pid = Number(cols[cols.length - 1]);
          if (pid > 0) pids.add(pid);
        }
        resolve([...pids]);
      });
    });
  }
  return new Promise<number[] | null>((resolve) => {
    execFile('lsof', ['-ti', `tcp:${port}`, '-sTCP:LISTEN'], { timeout: 3000 }, (err, stdout, stderr) => {
      if (err) {
        /* lsof exits 1 both when nothing listens and on an error; only an
           error writes to stderr (-t turns warnings off). A timeout, a missing
           lsof or any other exit is a failed lookup. */
        const nothingListens = err.code === 1 && !stdout.trim() && !stderr.trim();
        resolve(nothingListens ? [] : null);
        return;
      }
      const pids = stdout.trim().split('\n').map(Number).filter((pid) => pid > 0);
      resolve([...new Set(pids)]);
    });
  });
}

// PIDs currently listening on a port. Best effort: an empty array means
// "nothing found", including the case where the lookup itself failed.
async function findPortHolders(port: number): Promise<number[]> {
  return (await lookUpPortHolders(port)) ?? [];
}

/* Whether the lookup proves that nothing listens on the port. A failed lookup
   proves nothing. */
async function portProvenFree(port: number): Promise<boolean> {
  const holders = await lookUpPortHolders(port);
  return holders !== null && holders.length === 0;
}

// Find and kill whatever is listening on a port, returning the PIDs it went
// after. Used to reap orphaned servers we have no ChildProcess handle for —
// otherwise they surface as WinError 10048 / EADDRINUSE on every restart,
// because neither the OS nor our own quit always reaps the prior python.
// Best-effort — failures are silently ignored.
async function killProcessOnPort(port: number): Promise<number[]> {
  const pids = await findPortHolders(port);
  if (pids.length === 0) return [];
  if (process.platform === 'win32') {
    await Promise.all(pids.map((pid) => new Promise<void>((resolve) => {
      execFile('taskkill', ['/F', '/T', '/PID', String(pid)], { timeout: 4000 }, () => resolve());
    })));
    return pids;
  }
  const killed: number[] = [];
  for (const pid of pids) {
    try { process.kill(pid, 'SIGTERM'); killed.push(pid); } catch {}
  }
  return killed;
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
  if (process.env.COWORK_SERVER_DIR) {
    return path.resolve(process.env.COWORK_SERVER_DIR);
  }
  return path.join(__dirname, '..', '..', '..', '..', 'cowork-server');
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

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Single-shot /health probe that also reads the `owner` token and runtime
// capabilities. HTTP health alone is not compatibility: an older published
// sidecar can answer this endpoint while returning 404 for every Code Mode
// route. Requiring the capability here prevents declaring an incompatible
// freshly-spawned binary ready. A server must also report the launch hand-off
// protocol (HANDOFF_PROTOCOL): one without it never read this launch's
// bearer token, so every authenticated request to it would be refused.
type HealthProbe = {
  state: 'unreachable' | 'compatible' | 'incompatible';
  owner: string | null;
  clearsPendingCredentials: boolean;
  /** `app_secret_protocol` and `app_secret_proof` as /health sent them. */
  appSecretProtocol?: unknown;
  appSecretProof?: unknown;
  /** `custom_mcp` as /health sent it, beside the proof. */
  customMcp?: unknown;
};

function probeHealthOnce(port: number, timeoutMs: number, challenge?: string): Promise<HealthProbe> {
  return new Promise((resolve) => {
    const req = http.get(
      {
        hostname: SERVER_HOST, port, path: '/api/v1/health/', timeout: timeoutMs,
        ...(challenge ? { headers: { [APP_CHALLENGE_HEADER]: challenge } } : {}),
      },
      (res) => {
        if (res.statusCode !== 200) { res.resume(); resolve({ state: 'unreachable', owner: null, clearsPendingCredentials: false }); return; }
        let body = '';
        res.on('data', (c) => { body += c; });
        res.on('end', () => {
          let owner: string | null = null;
          let supportsCoding = false;
          let clearsPendingCredentials = false;
          let appSecretProtocol: unknown;
          let appSecretProof: unknown;
          let customMcp: unknown;
          try {
            const payload = JSON.parse(body) as { owner?: string; capabilities?: unknown; app_secret_protocol?: unknown; app_secret_proof?: unknown; custom_mcp?: unknown } | null;
            owner = payload?.owner ?? null;
            supportsCoding = Array.isArray(payload?.capabilities) && payload.capabilities.includes('coding');
            clearsPendingCredentials = Array.isArray(payload?.capabilities)
              && payload.capabilities.includes(PENDING_CLEAR_CAPABILITY);
            appSecretProtocol = payload?.app_secret_protocol;
            appSecretProof = payload?.app_secret_proof;
            customMcp = payload?.custom_mcp;
          } catch { /* non-JSON */ }
          const compatible = supportsCoding && appSecretProtocol === HANDOFF_PROTOCOL;
          resolve({ state: compatible ? 'compatible' : 'incompatible', owner, clearsPendingCredentials, appSecretProtocol, appSecretProof, customMcp });
        });
      },
    );
    req.on('error', () => resolve({ state: 'unreachable', owner: null, clearsPendingCredentials: false }));
    req.on('timeout', () => { req.destroy(); resolve({ state: 'unreachable', owner: null, clearsPendingCredentials: false }); });
  });
}

// One-shot read of the server's /health payload. Best-effort — resolves null
// on any failure.
function fetchHealth(timeoutMs = 800): Promise<{ server_version?: string; anton_version?: string } | null> {
  return new Promise((resolve) => {
    const req = http.get(
      { hostname: SERVER_HOST, port: serverPort, path: '/api/v1/health/', timeout: timeoutMs },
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

// True when resolveServerPort() found a healthy server that proved to be
// ours; startServer() re-verifies it and replaces it.
let _adoptPlanned = false;
let _portResolved = false;

// Decide the port (and whether our own server is still running there)
// BEFORE the window is created, so the resolved port can be handed to the
// renderer. A server whose /health owner matches our token is replaced by
// startServer; a foreign server holding our preferred port pushes us to a free
// one. Bounded + best-effort — any failure falls back to the preferred port
// so this can never block boot. Idempotent.
export async function resolveServerPort(): Promise<number> {
  if (_portResolved || serverStarted) return serverPort;
  try {
    // A dev/web/test override pins the port (and matches the Vite proxy).
    const explicit = Number(process.env.COWORK_SERVER_PORT) || Number(process.env.ANTON_SERVER_PORT) || 0;
    if (explicit) { serverPort = explicit; return serverPort; }

    const preferred = app.isPackaged ? preferredServerPort() : DEFAULT_PORT;
    serverPort = preferred;

    const probe = await probeHealthOnce(preferred, 700);
    if (probe.owner && !isOwnerTokenOurs(probe.owner)) {
      // Owned by a DIFFERENT install (another OS user) — never touch
      // it, compatible or not: reaping it would fail with EPERM and the spawn
      // with EADDRINUSE. Move to a free port we can own.
      const free = await findFreePort();
      if (free) serverPort = free;
      diagnostic("main.server-process", "INFO", "server_port_held_by_a_foreign_server_using_instead", `[server] port ${preferred} held by a foreign server; using ${serverPort} instead`);
    } else if (probe.state === 'compatible' && probe.owner) {
      _adoptPlanned = true; // our own orphan — startServer will re-verify + replace
    }
    // else: not healthy, healthy but owner-less (a server from before owner tokens — on a
    // per-user port that's almost certainly our own from before this change),
    // or our own but too old. Keep the preferred port; startServer reaps
    // whatever's there and respawns. A cross-user kill can't succeed (different
    // OS user → EPERM), so the worst case there is a safe bind failure, never
    // using a foreign server.
  } catch (err) {
    diagnostic("main.server-process", "WARNING", "server_resolveserverport_failed_falling_back_to_preferred_port", '[server] resolveServerPort failed; falling back to preferred port', err);
  } finally {
    _portResolved = true;
  }
  return serverPort;
}

const UNTRUSTED_SERVER_ERROR = 'The backend did not prove it was started by this app, so it was stopped.';

export interface StartServerResult {
  ok: boolean;
  reason?: string;
  port?: number;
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
}

/* The database the last spawned sidecar was given, for the restore and the
   cleanup around its start. `exited` turns true once that process's exit is
   seen. `handedOff` is set when its launcher exited before the server
   answered, so that exit says nothing about whether the server is gone. */
interface MigrationStart {
  readonly spawn: MigrationSpawn;
  exited: boolean;
  handedOff: boolean;
}
let _lastMigrationStart: MigrationStart | null = null;

function trackMigrationStart(spawn: MigrationSpawn | null, child: ChildProcess): MigrationStart | null {
  _lastMigrationStart = spawn && { spawn, exited: false, handedOff: false };
  const start = _lastMigrationStart;
  if (start) child.once('exit', () => { start.exited = true; });
  return start;
}

/* Before a spawn, after the port reap: finish a restore an earlier start
   owes, once any Windows tree kill of an earlier server has finished and
   nothing holds the port. */
async function finishRestoreBeforeSpawn(databasePath: string): Promise<MigrationRestoreResult> {
  await treeKills;
  return finishInterruptedRestore(databasePath, () => portProvenFree(serverPort));
}

/* A start whose store holds a restore that could not be finished: no server
   may open that database, so the spawn does not happen. */
function refuseSpawnOverRestore(databaseRestore: MigrationRestoreResult): StartServerResult {
  lastStartError = 'The backend was not started because a restore of its database from the pre-migration backup could not be finished.';
  lastStartErrorKind = null;
  diagnostic("main.server-process", "ERROR", "server_not_started_over_an_unfinished_database_restore");
  return { ok: false, reason: lastStartError, port: serverPort, databaseRestore };
}

/* After a failed start's reap: put back the backup that start took. The
   server counts as gone only when its exit was seen and the port is proven
   free; on Windows the tree kill must also have finished. Otherwise the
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
function settleMigrationBackupAfterStart(start: MigrationStart, launcherExited: boolean, held: boolean): void {
  start.handedOff = launcherExited;
  cleanUpMigrationBackup(start.spawn.databasePath, { kind: 'start-succeeded', held });
}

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

export async function startServer(opts: StartServerOptions = {}): Promise<StartServerResult> {
  const result = await withServerLifecycle(async () => {
    try {
      return await startServerUnlocked(opts);
    } finally {
      // However the start ended, a throw included, the held requests go now.
      releaseRequestsHeldForStart();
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
}

async function startServerUnlocked(opts: StartServerOptions): Promise<StartServerResult> {
  /* Outlasts the start's own cap on the wait for /health, the time before
     the spawn included. */
  const holdLimitMs = (opts.readyTimeoutMs ?? SERVER_START_CAP_MS) + 60_000;
  if (serverStarted) {
    // A server whose launcher handed off and exited has no ChildProcess handle
    // whose exit event can invalidate our state. Re-probe it when the renderer
    // asks us to ensure the backend is running; otherwise a dead one leaves
    // every recovery attempt as a no-op.
    // Whatever answers there now must still prove the secret, since the
    // process we spawned is gone and the port could be someone else's.
    if (!_adoptedExternal) return { ok: true, port: serverPort };
    const challenge = newAppChallenge();
    const probe = await probeHealthOnce(serverPort, 700, challenge);
    if (probe.state === 'compatible' && probe.owner === serverOwnerToken(currentAccountRoot(), currentOrgSegment())
      && judgeServer(probe, challenge) === serverTrust()) {
      return { ok: true, port: serverPort };
    }
    diagnostic("main.server-process", "WARNING", "server_adopted_instance_on_port_is_no_longer_healthy_starting_a_replacement", `[server] adopted instance on port ${serverPort} is no longer healthy; starting a replacement`);
    // The stop clears the port, and the replacement's start follows.
    holdRequestsForStart(holdLimitMs);
    await stopServerUnlocked();
  }
  // If a start is already in progress (e.g. from app boot), reuse it
  // instead of spawning a second python that would clash on the port.
  if (pendingStart) return pendingStart;
  // Before the port lookups and before the reap below clears the port.
  holdRequestsForStart(holdLimitMs);

  // Resolve the port unless a caller pins one. resolveServerPort picks a
  // per-OS-user port and, when a server is already running there, records
  // whether it's ours (ENG-439). Idempotent — a no-op if boot already
  // resolved it before creating the window.
  if (opts.port) {
    serverPort = opts.port;
  } else {
    await resolveServerPort();
  }

  // Our own server still running from an earlier app process (an orphan that
  // was not reaped on quit) is replaced, never adopted. This process can only
  // know the launch values (app secret, bearer token, window proof) of a
  // server it spawned, so it could neither authenticate to one it did not,
  // nor tell it from whatever answers with our owner token (readable on
  // disk). A foreign server was already routed around in resolveServerPort.
  let refusedAdoption: 'credential-clear' | 'not-spawned' | null = null;
  if (_adoptPlanned || opts.port) {
    const probe = await probeHealthOnce(serverPort, 700);
    const ours = probe.state === 'compatible'
      && probe.owner !== null
      && probe.owner === serverOwnerToken(currentAccountRoot(), currentOrgSegment());
    if (ours && hasPendingCredentialClear(currentOrgStoreRoot())) {
      refusedAdoption = 'credential-clear';
      diagnostic("main.server-process", "INFO", "server_not_adopting_the_running_instance_its_store_has_a_pending_credential_clear", '[server] not adopting the running instance: its store has a pending credential clear');
    } else if (ours) {
      refusedAdoption = 'not-spawned';
      diagnostic("main.server-process", "INFO", "server_replacing_a_running_instance_this_process_did_not_spawn", '[server] replacing a running instance this app process did not spawn');
    }
  }

  // Not healthy — but a crashed/hung orphan from a prior session may still
  // be holding the port (the OS doesn't always reap it, especially on
  // Windows). If so, our spawn would fail to bind with WinError 10048 /
  // EADDRINUSE. Reap any non-responsive listener first (no-op if the port is
  // actually free), then give the OS a moment to release the socket.
  const reaped = await killProcessOnPort(serverPort);
  if (reaped.length > 0) {
    diagnostic("main.server-process", "INFO", "server_reaped_an_orphan_holding_port_before_spawn_pid", `[server] reaped an orphan holding port ${serverPort} before spawn (pid ${reaped.join(', ')})`);
    await sleep(500);
  }
  // The reap ignores its own failures, and a spawn that then loses the bind
  // would read the refused sidecar's /health as its own.
  if (refusedAdoption) {
    const holders = await findPortHolders(serverPort);
    if (holders.length > 0) {
      lastStartError = refusedAdoption === 'credential-clear'
        ? `The previous Cowork server on port ${serverPort} could not be stopped, so its saved keys could not be cleared.`
        : `The previous Cowork server on port ${serverPort} could not be stopped.`;
      lastStartErrorKind = refusedAdoption === 'credential-clear' ? 'credential-clear' : null;
      lastPortHolderPid = holders[0];
      diagnostic("main.server-process", "ERROR", "server_pid", `[server] ${lastStartError} (pid ${holders.join(', ')})`);
      return { ok: false, reason: lastStartError, port: serverPort };
    }
  }

  // Hard cap on the wait — not an expected duration. The wait itself tracks
  // the child's liveness, so this only bounds a process that is still alive
  // and still starting. One cap for every build: a dev-only allowance would
  // mean a start that passes locally can still be killed in a packaged build,
  // so the failure would only ever reproduce on a customer's machine.
  const devServerDir = getDevServerDir();
  const isDevSource = Boolean(devServerDir && fs.existsSync(path.join(devServerDir, 'pyproject.toml')));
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
  _adoptedExternal = false;
  _adoptPlanned = false;

  // Determine how to spawn the server:
  //   Dev mode:  `uv run cowork-server` from the sibling source dir
  //   Packaged:  run the installed `cowork-server` binary directly
  const devDir = devServerDir;
  let spawnCmd: string;
  let spawnArgs: string[];
  let spawnCwd: string | undefined;

  if (isDevSource && devDir) {
    // Dev: use uv to run from source so local edits are picked up
    const uvCmd = await resolveUv();
    if (!uvCmd) {
      lastStartError = 'uv not found. Install uv first: https://docs.astral.sh/uv/getting-started/installation/';
      lastStartErrorKind = 'not-installed';
      return { ok: false, reason: lastStartError };
    }
    spawnCmd = uvCmd;
    spawnArgs = ['run', 'cowork-server'];
    spawnCwd = devDir;
  } else {
    // Packaged: use the installed cowork-server binary
    const bin = getCoworkServerBin();
    if (!bin) {
      lastStartError = 'cowork-server not installed. Run the installer to set up the backend.';
      lastStartErrorKind = 'not-installed';
      return { ok: false, reason: lastStartError };
    }
    spawnCmd = bin;
    spawnArgs = [];
    spawnCwd = undefined;
  }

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
    const account = currentAccountRoot();
    const accountDataRootAtSpawn = accountDataRoot();
    _startingAccountDataRoot = accountDataRootAtSpawn;
    const accountEnv = sidecarEnvForSession(dataHome, readActiveAccount(dataHome));
    // Per-organization store paths inside that account root. COWORK_HOME stays
    // put: it carries the .env and the provider config, which no organization
    // switch rewrites, so moving it would leave a switched-to organization
    // unconfigured.
    const orgStoreRootAtSpawn = currentOrgStoreRoot();
    _startingOrgStoreRoot = orgStoreRootAtSpawn;
    const orgSegmentAtSpawn = currentOrgSegment();
    const orgEnv = orgStoreEnv(accountDataRoot(), readActiveOrg(accountDataRoot()));
    const ownerAtSpawn = serverOwnerToken(account, orgSegmentAtSpawn);
    diagnostic("main.server-process", "INFO", "server_build_kind_data_home",
      `[server] build kind "${kind}" → data home ${dataHome}` +
        (accountEnv.COWORK_HOME ? ` → account root ${accountEnv.COWORK_HOME}` : '') +
        (orgEnv.DATABASE_URI ? ` → organization stores ${orgStoreRootAtSpawn}` : ''),
    );
    /* The bearer token reaches the server in the stdin line below and nowhere
       else, so a COWORK_AUTH_TOKEN this app inherited stays out of the
       server's environment, which cell code inherits. */
    const { COWORK_AUTH_TOKEN: _inheritedToken, ...inheritedEnv } = process.env;
    const env = {
      ...inheritedEnv,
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
         system's trust store instead, where a corporate root is installed and
         where nothing can add one without the user's or an admin's consent.
         A Node version without system-store support ignores it. */
      NODE_USE_SYSTEM_CA: '1',
      COWORK_SERVER_PORT: String(serverPort),
      COWORK_LISTEN_PORT: String(serverPort),
      COWORK_SERVER_HOST: SERVER_HOST,
      // The server builds OAuth redirect URIs from server_origin, which
      // otherwise defaults to the fixed :26866. Since ENG-439 the packaged
      // server listens on a per-user derived port, so without this the
      // redirect points at a dead :26866 and "Allow" lands on an unreachable
      // page. Pin the origin to the port we actually spawned on. Google does
      // not validate the port for loopback (127.0.0.1) redirect URIs.
      COWORK_SERVER_ORIGIN: getServerOrigin(),
      // Lets anton's html artifact lint reuse the Chromium
      // we already ship instead of needing its own browser install.
      // `process.execPath` is the binary currently running us — correct in
      // both dev (raw node_modules/electron) and packaged builds (the
      // shipped product binary), with no app.isPackaged branching needed.
      ANTON_HTML_LINT_BROWSER: process.execPath,
      ...(kind !== 'prod' ? { COWORK_HOME: dataHome } : {}),
      // Last, so an account's own root wins over the build-kind home. Empty for
      // the account that owns the default root, which is what leaves prod's
      // legacy ~/.anton/.env fallback in place — that is dropped only when
      // COWORK_HOME is set at all.
      ...accountEnv,
      ...orgEnv,
      // The hand-off itself goes over stdin below: cell code inherits this
      // environment, so only the flag may appear here.
      [STDIN_FLAG]: String(HANDOFF_PROTOCOL),
      /* Auth, tenancy, identity headers and CORS origins. The server ranks
         its environment above every .env file, and code the agent runs can
         write those files, so these go after the inherited and account
         variables and no .env line decides them. The environment the app
         inherits is trusted here, as it already is for PYTHONPATH. */
      ...serverSecuritySwitches({ serverPort, env: inheritedEnv }),
      // Stamp the server we spawn with our owner token so a future
      // launch (ours) can tell this server is ours and replace it, while another
      // OS user's app sees a mismatch and never touches it. Bound to the account
      // this server is started for, so an orphan still holding a previous
      // account's stores reads as foreign.
      COWORK_SERVER_OWNER: ownerAtSpawn,
      /* cowork-server's owner setting has no prefix, so an OWNER variable in
         this app's environment or in the account dotenv wins over the value
         above, and /health would echo it. The start wait accepts only the
         stamped owner, so every start would then wait out the cap. */
      OWNER: ownerAtSpawn,
      // Propagate the client's environment (staging/dev) to the server so its
      // own env-aware MindsHub defaults resolve to the same host the desktop
      // build points at. Only set when the build is baked for a non-prod env
      // and the caller hasn't already pinned ENV explicitly.
      ...(MINDS_ENV_SLUG && !process.env.ENV ? { ENV: MINDS_ENV_SLUG } : {}),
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
    };

    /* A restore an earlier start owes, or one that stopped part-way, is
       finished before a server opens the store. The reap above ran first. */
    const migrationTarget = migrationTargetFromEnv(env, credentialClearState);
    const interrupted = migrationTarget ? await finishRestoreBeforeSpawn(migrationTarget.databasePath) : null;
    if (interrupted?.status === 'failed') return refuseSpawnOverRestore(interrupted);
    const migrationSpawn = migrationTarget ? migrationSpawnOf(migrationTarget) : null;

    // detached: true on POSIX puts the child in its own process group so
    // we can kill the entire tree (uv + grandchild python) with a single
    // process.kill(-pid). Without this, SIGTERM only reaches `uv` and
    // the grandchild python survives, holding the port.
    openLogStream();

    /* The bearer token and the window proof stay local to this start until
       the server proves the app secret, and are published just before the
       start reports ready. */
    const launch = newServerCredentials();
    const handoff: LaunchHandoff = { appSecret: newAppSecret(), ...launch };
    const child = spawn(spawnCmd, spawnArgs, {
      cwd: spawnCwd,
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
      detached: process.platform !== 'win32',
    });
    const migrationStart = trackMigrationStart(migrationSpawn, child);
    // One line, then EOF, so processes the server starts inherit a closed stdin
    // rather than a pipe that could still carry the hand-off.
    child.stdin?.on('error', (err) => {
      diagnostic("main.server-process", "WARNING", "server_app_secret_stdin_write_failed", err);
    });
    child.stdin?.end(launchStdinLine(handoff));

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
    // Whether this attempt's child is done, and why. Local to the attempt so a
    // late event from a previous child can't decide this one's outcome.
    let childExited = false;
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
      serverStarted = false;
      serverProcess = null;
      lastExitCode = code;
      // Attribute the death: if `_stopRequested` is set, this exit
      // was caused by stopServer() (user clicked Stop, or the app is
      // quitting). Otherwise the python died on its own — surface
      // that in the diagnostics so the modal shows the failure
      // panel instead of a calm "you stopped it" message.
      lastStopIntentional = _stopRequested;
      _stopRequested = false;
      // Until a new server proves the secret, whatever takes the port must get
      // no access tokens, and the window's requests must carry no bearer token
      // or window proof. A launcher that hands off exits before trust is set
      // and before the start publishes the credentials, so this changes
      // nothing for it.
      if (wasCurrent && !lastStopIntentional) {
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
    });

    serverProcess = child;

    // Wait on the child's liveness, not on a fixed timer: poll /health for as
    // long as the process is alive and still starting, up to the hard cap. A
    // slow machine gets the time it needs; a sidecar that dies is reported the
    // moment it dies rather than after the full budget.
    const waitStartedAt = Date.now();
    let step = decideStartWait({ healthy: false, spawnError, exited: childExited, elapsedMs: 0, capMs: startCapMs });
    let clearsPendingCredentials = false;
    let lastProbe: HealthProbe | null = null;
    let lastChallenge = '';
    while (step.action === 'poll') {
      await sleep(HEALTH_POLL_INTERVAL_MS);
      lastChallenge = newAppChallenge();
      const probe = await probeHealthOnce(serverPort, HEALTH_PROBE_TIMEOUT_MS, lastChallenge);
      lastProbe = probe;
      clearsPendingCredentials = probe.clearsPendingCredentials;
      /* Only an answer naming the owner this child was stamped with can make
         the start ready. Anything else on the port (no owner, or another one)
         may be some other process that took it while the child was still
         importing; the child then loses the bind and exits, and the start
         fails. A ready start goes on to the secret check below. Only a server
         that passes it gets the bearer token and the window proof, which the
         start publishes to the request listener and authHeader() just before
         the started hook runs. That hook hands over the MindsHub credential
         and the in-app browser's key. */
      const ours = probe.owner === ownerAtSpawn;
      /* A server too old to echo an owner also predates the coding capability.
         Failing the start runs no hook, so such an answer fails at once as too
         old instead of waiting out the cap. */
      const ownerless = probe.owner === null;
      step = decideStartWait({
        healthy: ours && probe.state === 'compatible',
        incompatible: (ours || ownerless) && probe.state === 'incompatible',
        spawnError,
        exited: childExited,
        elapsedMs: Date.now() - waitStartedAt,
        capMs: startCapMs,
      });
    }

    /* The answer that made the start ready must prove the secret, or it gets
       nothing and is stopped. */
    let untrusted = false;
    if (step.action !== 'fail' && lastProbe) {
      const verdict = judgeServer(lastProbe, lastChallenge);
      setServerTrust(verdict, lastProbe);
      untrusted = verdict === 'untrusted';
    }

    if (step.action === 'fail' || untrusted) {
      if (step.action === 'fail') {
        const elapsedMs = Date.now() - waitStartedAt;
        // The one boot death with its own remedy: a sign-out's credential clear
        // that the backend refused to start past.
        const kind = step.kind === 'exited' && recentStderr.includes(PENDING_CLEAR_FAILURE_LOG)
          ? 'credential-clear'
          : step.kind;
        lastStartErrorKind = kind;
        lastStartError = startFailureMessage({
          kind,
          exitCode: childExitCode,
          spawnError,
          elapsedMs,
          // A refused launch hand-off, for one, ends with a line naming the problem.
          refusal: serverStartRefusal(recentStderr),
        });
      } else {
        lastStartErrorKind = null;
        lastStartError = UNTRUSTED_SERVER_ERROR;
      }
      diagnostic("main.server-process", "ERROR", "server_start_failed_on_port", `[server] start failed on port ${serverPort}: ${lastStartError}`);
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
      if (!childExited && !spawnError) {
        killTree(child, 'SIGTERM');
        const exited = new Promise<void>((resolve) => {
          child.once('exit', () => resolve());
        });
        await Promise.race([exited, sleep(2_000)]);
        if (child.exitCode === null && !child.killed) {
          killTree(child, 'SIGKILL');
          await Promise.race([exited, sleep(1_000)]);
        }
      }
      // The untrusted answer may have come from a handed-off server or from
      // another process that took the port, so reap by port as well.
      if (untrusted) await killProcessOnPort(serverPort);
      // Whatever still holds the port after the reap is a real, nameable
      // cause the user can act on — as opposed to the panel's old guess that
      // "a stale process" might be involved.
      const portHolders = await lookUpPortHolders(serverPort);
      lastPortHolderPid = portHolders?.[0] ?? null;
      if (serverProcess === child) serverProcess = null;
      // Whatever holds the port now gets no bearer token or window proof.
      clearServerCredentials();
      /* The server is gone once its exit was seen and the port is proven free.
         An untrusted answer counts too: the kill, the seen exit and the free
         port prove the process that answered is gone. */
      const portFree = portHolders !== null && portHolders.length === 0;
      const ownRestore = await restoreAfterFailedStart(migrationStart, childExited && portFree);
      const databaseRestore = failedStartDatabaseRestore(ownRestore, interrupted);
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
    _runningAccountRoot = account;
    _runningAccountDataRoot = accountDataRootAtSpawn;
    _runningOrgStoreRoot = orgStoreRootAtSpawn;
    noteServerClearsPendingCredentials(clearsPendingCredentials);
    if (migrationStart) settleMigrationBackupAfterStart(migrationStart, childExited, opts.holdMigrationBackup === true);
    // /health answered from a server whose launcher has already exited — the
    // process handed off and there is no child left to supervise. Track it
    // with _adoptedExternal, so isServerRunning() doesn't call a healthy
    // backend dead and stopServer() still reaps it by port.
    if (childExited) _adoptedExternal = true;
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
    return { ok: true, port: serverPort };
  })();

  try {
    return await pendingStart;
  } finally {
    pendingStart = null;
    _startingOrgStoreRoot = undefined;
    _startingAccountDataRoot = undefined;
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

async function stopServerUnlocked(): Promise<void> {
  // Allow the next start to re-resolve the port (re-derive the per-user port
  // and re-check whether anything is running there). ENG-439.
  _portResolved = false;
  clearAppSecret();
  const proc = serverProcess;
  if (!proc) {
    if (_adoptedExternal) await prepareCodingTasksForShutdown();
    clearServerCredentials();
    serverStarted = false;
    lastStopIntentional = true;
    // A handed-off server has no child handle, so kill
    // whatever is listening on the port so the next launch gets a clean
    // slate. Without this, the orphan survives app quit and blocks the
    // port indefinitely.
    if (_adoptedExternal) {
      _adoptedExternal = false;
      await killProcessOnPort(serverPort);
    }
    return;
  }

  // Tell the child's exit handler this death is intentional. Set
  // BEFORE the kill so there's no chance the exit event fires before
  // we've recorded our intent.
  _stopRequested = true;

  // Mark not-running immediately so the renderer's `isServerRunning`
  // check reflects intent. We keep `serverProcess` non-null until we
  // actually verify exit so a racing startServer can't double-spawn.
  // The checkpoint request authenticates, so the bearer token and the window
  // proof are dropped only after it.
  await prepareCodingTasksForShutdown();
  clearServerCredentials();
  serverStarted = false;
  _runningAccountRoot = undefined;
  _runningAccountDataRoot = undefined;
  _runningOrgStoreRoot = undefined;

  const exited = new Promise<void>((resolve) => {
    proc.once('exit', () => resolve());
    // 'close' fires after exit + stdio close; 'exit' is enough for
    // port release on POSIX. If we ever lose 'exit' (very rare), the
    // race-with-timeout below covers us.
  });

  killTree(proc, 'SIGTERM');

  await Promise.race([
    exited,
    new Promise<void>((resolve) => setTimeout(resolve, SIGTERM_GRACE_MS)),
  ]);

  // Still alive? Force-kill. `proc.exitCode === null` means the child
  // hasn't reported an exit code yet → still running.
  if (proc.exitCode === null && !proc.killed) {
    killTree(proc, 'SIGKILL');
    await Promise.race([
      exited,
      new Promise<void>((resolve) => setTimeout(resolve, SIGKILL_GRACE_MS)),
    ]);
  }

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
// exists to prevent. This kills what we have a handle on and whatever holds the
// port, and is only for the path where stopServer() has already timed out.
export async function forceReapServer(): Promise<void> {
  const proc = serverProcess;
  if (proc) {
    _stopRequested = true; // the death is ours; don't report it as a crash
    killTree(proc, 'SIGKILL');
  }
  serverStarted = false;
  await killProcessOnPort(serverPort);
  if (serverProcess === proc) serverProcess = null;
}

// True for a server we spawned whose launcher handed off and exited, leaving
// no child process to manage; serverProcess is then null. The name predates
// the rule that a running server is never adopted.
let _adoptedExternal = false;

// True once /health has confirmed the python is responsive.
// When we spawned the child ourselves, also checks that the process
// handle is still alive — prevents returning true after an unexpected
// crash that nulled serverProcess via the exit handler.
// When the launcher handed off (no child to track), trusts the
// serverStarted flag.
export function isServerRunning(): boolean {
  if (!serverStarted) return false;
  if (_adoptedExternal) return true;
  return serverProcess !== null;
}

// True between spawn() and the first successful /health probe — i.e.
// the python child exists but isn't proven ready yet. The renderer
// uses this to show "starting…" without firing a duplicate start.
export function isServerStarting(): boolean {
  return pendingStart !== null;
}

/**
 * The port of the server this app started, else null. Null during a
 * start too: until the wait reads the owner this child was stamped with at
 * /health, whatever answers the port may be another process, so nothing the
 * sidecar keeps (the in-app browser's address and key) goes there. The started
 * hook sends it once the start succeeds.
 */
export function runningServerPort(): number | null {
  return isServerRunning() ? serverPort : null;
}

/**
 * The store a sidecar is running or starting on, or null when there is none.
 * Read only through the live flags, because the recorded root outlives a stop
 * of a handed-off sidecar.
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
 * the stop saw the exit of a launcher that did not hand off (and, on Windows,
 * its tree kill finished), the restore is only owed, and the rollback's start
 * finishes it before its spawn. Null when the last spawn named no SQLite
 * database.
 */
export async function restoreMigrationBackupAfterStop(): Promise<MigrationRestoreResult | null> {
  return withServerLifecycle(async () => {
    const start = _lastMigrationStart;
    if (!start) return null;
    await treeKills;
    const serverStopped = start.exited && !start.handedOff && !isServerRunning();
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

export interface ServerDiagnostics {
  running: boolean;
  starting: boolean;
  port: number;
  /** Last failure reason from startServer(); null after a successful start. */
  lastError: string | null;
  /** Which kind of failure `lastError` describes, so the renderer can explain
   *  it without parsing the message. Null when there is no failure. */
  lastErrorKind: ServerStartErrorKind | null;
  /** PID found holding the port after the last failed start, or null when the
   *  port was free (the normal case). */
  portHolderPid: number | null;
  /** Last exit code if the process has died. */
  lastExitCode: number | null;
  /** Wall-clock ms of the last start attempt; null until first attempt. */
  lastStartAt: number | null;
  /** Tail of stdout+stderr since this run of the main process. */
  recentLog: string;
  /**
   * Whether the most-recent transition to "not running" was caused by a
   * user/app stopServer() call (true) vs an unexpected exit (false).
   * Null until the first stop happens this session. The renderer uses
   * this to choose between a calm "you stopped the backend" panel and
   * the failure-style "didn't start / crashed" panel.
   */
  lastStopIntentional: boolean | null;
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
    recentLog: recentStderr,
    lastStopIntentional,
  };
}
