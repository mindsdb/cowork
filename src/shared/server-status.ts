// Sidecar start budget + the copy that explains a failed start.
//
// Shared because the two sides have to agree: the main process owns the
// budget and classifies the failure, the renderer renders it. Keeping the
// caps and the copy here means a renderer can never describe a state the
// main process no longer produces, and the "how long do we wait" number has
// exactly one definition.
//
// Pure — no fs, no electron, no network. Tested directly.

import { STOCK_PRODUCT_NAME } from './product-name';
import { DEFAULT_SERVER_PORT } from './server-port';
import { DATA_STORE_REFUSALS, dataStoreRefusalOf, type DataStoreRefusal } from './server-launch';
import { sourceTranslator, type Translate } from './i18n/translate';
import appSource from './i18n/locales/en/app.json';

/* The copy lives in the `app` catalog under `serverStatus`. The renderer
   passes its `app` translator; without one the copy is English. */
const english: Translate = sourceTranslator(appSource);
const product = { product: STOCK_PRODUCT_NAME };

/** Why a start attempt failed, as classified by the main process.
 *
 *  - `spawn-error`  — the OS refused to launch the program (EPERM from an AV
 *                     product, ENOENT for a broken shim). Nothing ever ran, so
 *                     there is no output to show.
 *  - `exited`       — the process ran and then died during boot. Its exit code
 *                     and whatever it printed are the evidence.
 *  - `timeout`      — the process was still alive, and still silent, when the
 *                     hard cap expired. Usually a very slow first import.
 *  - `incompatible` — a healthy backend answered, but it does not expose the
 *                     Code capability required by this desktop build.
 *  - `not-installed`— the backend (or uv) isn't on disk at all.
 *  - `credential-clear` — a sign-out left API keys for the backend to remove at
 *                     startup, and it could not, so it stopped rather than
 *                     serve them. Also used when the previous backend for that
 *                     store could not be stopped to make way for one that would.
 *  - `data-store`:    the backend exited because it would not open its local
 *                     data store, and its refusal line carries one of
 *                     DATA_STORE_REFUSALS (shared/server-launch.ts).
 */
export type ServerStartErrorKind =
  | 'spawn-error' | 'exited' | 'timeout' | 'incompatible' | 'not-installed' | 'credential-clear' | 'data-store';

/** What server diagnostics say about the last start, as far as its kind goes. */
export interface StartFailureFacts {
  lastErrorKind: ServerStartErrorKind | null;
  lastError: string | null;
  /** The data-store code main read. Absent from a shell that predates it. */
  dataStoreRefusal?: DataStoreRefusal | null;
}

export interface StartFailureKind {
  kind: ServerStartErrorKind | null;
  /** The data-store code, set exactly when `kind` is `data-store`. */
  dataStoreRefusal: DataStoreRefusal | null;
}

/** The kind of the last start's failure, with its data-store code.
 *
 *  The window's code updates without the shell, so it can run on a main
 *  process that reports a data-store refusal as a plain `exited` with the
 *  refusal line in `lastError`. That start is classified here, from the same
 *  line and with the parser main uses (dataStoreRefusalOf). A `data-store`
 *  kind whose code cannot be read is `exited`: no screen can explain it. */
export function classifyStartFailure(facts: StartFailureFacts): StartFailureKind {
  if (facts.lastErrorKind !== 'exited' && facts.lastErrorKind !== 'data-store') {
    return { kind: facts.lastErrorKind, dataStoreRefusal: null };
  }
  const dataStoreRefusal = facts.dataStoreRefusal ?? dataStoreRefusalOf(facts.lastError);
  return dataStoreRefusal ? { kind: 'data-store', dataStoreRefusal } : { kind: 'exited', dataStoreRefusal: null };
}

/** Whether the last start attempt failed and no server has come up since:
 *  main keeps `lastError` from a failed start until a start succeeds. A
 *  server that started and then died leaves it null, so that is not this. */
export function lastStartFailed(diagnostics: { running: boolean; starting: boolean; lastError: string | null }): boolean {
  return !diagnostics.running && !diagnostics.starting && Boolean(diagnostics.lastError);
}

/** The sidecar's lifecycle as main sees it. Main sends it on every change, and
 *  `server:get-info` answers with it, so the renderer never keeps a state the
 *  sidecar has left.
 *
 *  - `running`    — the sidecar proved this launch's secret and holds its
 *                   credential, so its answers are this account's.
 *  - `starting`   — a start is under way, the credential hand-over included.
 *  - `restarting` — the sidecar exited unasked, and main starts it again
 *                   after a wait.
 *  - `stopping`   — a stop is under way. */
export interface ServerState {
  readonly running: boolean;
  readonly starting: boolean;
  readonly restarting: boolean;
  readonly stopping: boolean;
}

/** The last sidecar that exited unasked after it was healthy: when, how, and
 *  the output it printed. Each start clears the rolling log tail, so this keeps
 *  the crash's own evidence through the restarts that follow it. */
export interface ServerCrash {
  readonly at: number;
  readonly exitCode: number | null;
  readonly exitSignal: string | null;
  readonly log: string;
}

/** What a window's `server:start` asks for. */
export interface ServerStartOptions {
  /** A person asked for this start, so main gives its restart supervisor the
   *  whole budget again and ends the person's own Stop. Without it, main starts
   *  nothing while a person's Stop holds the sidecar down, waits for a pending
   *  restart, and starts nothing once the supervisor gave up, or once a stop
   *  ended the restart it waited for. */
  byPerson?: boolean;
}

/** What `server:start` and `server:stop` answer. */
export interface ServerControlResult {
  running: boolean;
  port?: number | null;
  error?: string;
  /** The start did nothing because a person stopped the sidecar, and only a
   *  person's Start brings it back. */
  stoppedByPerson?: boolean;
}

/** The sidecar's last start and exit, which Settings and the offline help explain. */
export interface ServerDiagnostics {
  running: boolean;
  starting: boolean;
  /** Null on the web, where the page's own origin serves the API. */
  port: number | null;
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
  /** Wall-clock ms the process last exited; with lastStartAt, how long it ran.
   *  Absent from shells older than the field. */
  lastExitAt?: number | null;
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
  /** The last sidecar that exited unasked after it was healthy, with the
   *  output it printed before it died. The automatic restarts clear
   *  `recentLog`, so this keeps the crash's own evidence. */
  lastCrash: ServerCrash | null;
  /** Why the backend would not open its local data store, when
   *  `lastErrorKind` is `data-store`; null otherwise. */
  dataStoreRefusal: DataStoreRefusal | null;
  /** The SQLite file that refusal is about, as an absolute path, or null. */
  dataStorePath: string | null;
}

/** Hard cap on a start, in ms. One number for every build and every platform.
 *
 *  Not a "normal boot takes this long" figure — a warm packaged boot is under
 *  2s. It's the ceiling on a pathological one: a fresh install makes Windows
 *  Defender scan a brand-new uv venv's DLLs and .pyd files the first time they
 *  execute, which can push the pre-uvicorn import phase past half a minute; a
 *  dev source tree may additionally build a whole .venv on a cold cache. The
 *  wait is progress-aware, so this cap is only ever reached by a process that
 *  is genuinely still alive and still starting; a dead one is detected the
 *  moment it exits, and a healthy one the moment it answers.
 *
 *  Deliberately NOT split by build kind. A dev-only allowance means a start
 *  that passes locally can still be killed in a packaged build, so the failure
 *  only ever reproduces on a customer's machine. The cap is sized for the
 *  slowest case any build can hit, and every build gets the same one. */
export const SERVER_START_CAP_MS = 180_000;

/** What the "Exit code" tile should read.
 *
 *  The tile used to say "never started" for every failure, which was actively
 *  misleading in the two cases that matter most: a process that was still
 *  starting when we gave up on it had very much started, and so had one the
 *  user deliberately stopped.
 *
 *  `stopIntentional` is the stop attribution from the main process: true when
 *  the backend went down because someone asked it to, false when it died on
 *  its own, null before it has ever gone down. */
export function exitCodeLabel(input: {
  kind: ServerStartErrorKind | null;
  exitCode: number | null;
  stopIntentional?: boolean | null;
}, t: Translate = english): string {
  // A timed-out start is reaped by us, so any exit code on it is our own
  // taskkill/SIGKILL rather than anything the backend chose. Reporting that
  // number as "the exit code" would be the same lie in a new costume.
  if (input.kind === 'timeout') return t('serverStatus.exitCode.stillStarting');
  // An incompatible backend booted and answered /health normally; the only
  // exit code it can carry is from our own reap of it.
  if (input.kind === 'incompatible') return t('serverStatus.exitCode.notApplicable');
  if (typeof input.exitCode === 'number') return String(input.exitCode);
  if (input.stopIntentional === true) return t('serverStatus.exitCode.stopped');
  if (input.stopIntentional === false) return t('serverStatus.exitCode.unknown');
  switch (input.kind) {
    case 'exited': return t('serverStatus.exitCode.unknown');
    case 'spawn-error':
    case 'not-installed': return t('serverStatus.exitCode.neverStarted');
    default: return t('serverStatus.exitCode.neverStarted');
  }
}

export interface BackendFailureCopy {
  /** One line naming the phase the start died in. */
  headline: string;
  /** What the user can actually do, most useful first. */
  hints: string[];
}

/** The offline panel's explanation, chosen from the failure kind rather than
 *  from string-matching the error message.
 *
 *  The rule this exists to enforce: never ask for a log in the one state where
 *  no log can exist. A start that dies before the process prints anything
 *  leaves the tail empty AND truncates the on-disk log on the next attempt, so
 *  "copy the log and share it" sent users hunting for something that was never
 *  written. */
export function backendFailureCopy(input: {
  kind: ServerStartErrorKind | null;
  hasLog: boolean;
  port: number | null;
  portHolderPid: number | null;
  /** The code of a `data-store` failure (classifyStartFailure). */
  dataStoreRefusal?: DataStoreRefusal | null;
}, t: Translate = english): BackendFailureCopy {
  const port = input.port ?? DEFAULT_SERVER_PORT;
  const hints: string[] = [];

  let headline: string;
  switch (input.kind) {
    case 'timeout':
      headline = t('serverStatus.timeout.headline');
      hints.push(
        t('serverStatus.timeout.firstLaunch'),
        t('serverStatus.timeout.reopen'),
      );
      break;
    case 'exited':
      headline = t('serverStatus.exited.headline');
      break;
    case 'spawn-error':
      headline = t('serverStatus.spawnError.headline');
      hints.push(
        t('serverStatus.spawnError.antivirus', product),
        t('serverStatus.spawnError.reinstall'),
      );
      break;
    case 'not-installed':
      headline = t('serverStatus.notInstalled.headline');
      hints.push(t('serverStatus.notInstalled.rerun'));
      break;
    case 'credential-clear':
      headline = t('serverStatus.credentialClear.headline');
      hints.push(
        t('serverStatus.credentialClear.reopen', product),
        t('serverStatus.credentialClear.filesHeld'),
      );
      break;
    case 'incompatible':
      headline = t('serverStatus.incompatible.headline', product);
      hints.push(
        t('serverStatus.incompatible.reopen', product),
        t('serverStatus.incompatible.rerun'),
      );
      break;
    case 'data-store':
      headline = t('serverStatus.dataStore.headline');
      if (input.dataStoreRefusal) hints.push(dataStoreReason(input.dataStoreRefusal, t));
      break;
    default:
      headline = t('serverStatus.notRunning.headline');
      hints.push(t('serverStatus.notRunning.startBelow'));
      break;
  }

  if (input.portHolderPid !== null) {
    hints.push(
      t('serverStatus.portHeld', { pid: String(input.portHolderPid), port: String(port) }),
    );
  }

  hints.push(input.hasLog ? t('serverStatus.copyLog') : noLogHint(input.kind, t));

  return { headline, hints };
}

/** One sentence saying why the backend would not open its local data store. */
export function dataStoreReason(refusal: DataStoreRefusal, t: Translate = english): string {
  switch (refusal) {
    case DATA_STORE_REFUSALS.UNSTAMPED:
      return t('serverStatus.dataStore.unstamped');
    case DATA_STORE_REFUSALS.NEWER:
      return t('serverStatus.dataStore.newer');
    case DATA_STORE_REFUSALS.MIGRATION_FAILED:
      return t('serverStatus.dataStore.migrationFailed');
  }
}

/** Why the log is empty, phrased so it agrees with the headline above it.
 *
 *  A single "it died before printing anything" sentence contradicted three of
 *  the four kinds: a timed-out backend is alive and still importing, and
 *  nothing ran at all in the not-installed and spawn-error cases. */
function noLogHint(kind: ServerStartErrorKind | null, t: Translate): string {
  switch (kind) {
    case 'timeout':
      return t('serverStatus.noLog.timeout');
    case 'exited':
      return t('serverStatus.noLog.exited');
    case 'spawn-error':
      return t('serverStatus.noLog.spawnError');
    case 'not-installed':
      return t('serverStatus.noLog.notInstalled');
    case 'incompatible':
      return t('serverStatus.noLog.incompatible');
    case 'credential-clear':
      return t('serverStatus.noLog.credentialClear');
    default:
      return t('serverStatus.noLog.default');
  }
}
