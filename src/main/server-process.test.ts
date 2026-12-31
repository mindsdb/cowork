// Orchestration tests for the sidecar start path. The budget decision itself
// is tested directly in update-logic.test.ts; what's covered here is the wiring
// the decision depends on — that a spawn failure and an early exit actually
// reach the diagnostics, that a timed-out start reaps the whole process tree on
// Windows, and that the port-holder lookup survives a non-English Windows.
//
// server-process pulls in electron; fs/child_process/http are mocked so nothing
// spawns a real process or touches the network. process.kill is stubbed for the
// same reason: killTree's POSIX branch signals a process GROUP, and the fake
// child's pid is not ours to signal.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { AsyncResource } from 'async_hooks';
import { EventEmitter } from 'events';
import * as cp from 'child_process';
import * as fs from 'fs';
import * as http from 'http';
import * as net from 'net';
import * as os from 'os';
import * as path from 'path';
import type { BeforeSendResponse } from 'electron';
import type { HookRunEnd } from './factory/cowork-hook';
import type { TerminalWriteReceipt } from './factory/terminal-typing';
import { installHookShim, packagedRelayClient } from './factory/hook-shim';
import { PACKAGED_HOOK_SWITCH } from '../shared/factory-launch-checks';
import { installWarmHookShim } from './factory/hook-relay';
import { listenToClaudeHooks } from './factory/hook-taps';
import { terminalInputCounter } from './factory/redirects';
import * as accountData from './account-data';
import { factorySessionAccountId } from './token-store';

vi.mock('./token-store', () => ({ factorySessionAccountId: vi.fn(() => null) }));
vi.mock('./factory/hook-shim', async (original) => ({
  ...await original<typeof import('./factory/hook-shim')>(), installHookShim: vi.fn(),
}));
vi.mock('./factory/hook-relay', () => ({ installWarmHookShim: vi.fn() }));

/** The window session's connection drop (B5), called before credentials go out. */
const electronState = vi.hoisted(() => ({ closeAllConnections: vi.fn(async () => {}) }));
vi.mock('electron', () => ({
  app: { isPackaged: true, getPath: () => '/tmp/cowork-test-logs' },
  session: { defaultSession: { closeAllConnections: electronState.closeAllConnections } },
}));
/** The account's dotenv. Empty for every test but the account-root one, which
 *  needs the value to CHANGE to see whether the cached token was re-read, and
 *  the usage-events ones, which set `accountVars`. */
const envState = vi.hoisted(() => ({
  authToken: null as string | null,
  kind: 'prod',
  accountVars: {} as Record<string, string>,
}));
vi.mock('./cowork-home', () => ({
  coworkHome: () => '/tmp/cowork-test-home',
  // The organization store root resolves through this. A mock without it fails
  // every test in this file, not only the organization ones.
  accountDataRoot: () => accountState.dataRoot,
  ensureAccountDataRoot: () => {
    if (accountState.failure) throw accountState.failure;
    return accountState.dataRoot;
  },
  buildKind: () => envState.kind,
  readEnvFile: () => ({
    ...(envState.authToken ? { COWORK_AUTH_TOKEN: envState.authToken } : {}),
    ...envState.accountVars,
  }),
}));
/** Only the root and organization resolution is faked; the rest of
 *  account-data stays real. */
const accountState = vi.hoisted(() => ({
  failure: null as Error | null,
  root: null as string | null,
  /** Where the organization store resolution runs. A real directory, so
   *  orgStoreRoot/orgStoreEnv stay REAL and the spawn env is what ships. */
  dataRoot: '/tmp/cowork-test-home',
  /** Which organization's stores this session resolves to, and what the
   *  overrides for them are. Driven like `root`, because `fs` is automocked
   *  here so a real claim file cannot be written. The CONTENT of the overrides
   *  is covered against a real filesystem in account-data.test.ts; what these
   *  cover is the restart decision and that the overrides reach the spawn. */
  orgStoreRoot: null as string | null,
  orgEnv: {} as Record<string, string>,
  /** Which organization has claimed the account root's stores, if any. */
  orgClaim: null as string | null,
}));
vi.mock('./account-data', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./account-data')>()),
  resolveAccountRoot: () => accountState.root,
  readActiveOrg: () => (accountState.orgStoreRoot ? 'org-b' : null),
  orgStoreRoot: (accountRoot: string) => accountState.orgStoreRoot ?? accountRoot,
  orgStoreEnv: () => accountState.orgEnv,
  readOrgClaim: () => (accountState.orgClaim
    ? { kind: 'claimed', orgId: accountState.orgClaim }
    : { kind: 'unclaimed' }),
}));
/** The build's environment slug; a test flips it for a staging build. */
const mindsUrls = vi.hoisted(() => ({ envSlug: '', authHost: 'https://auth-pr-example-1.dev.mindshub.ai' }));
vi.mock('./minds-urls', () => ({
  MINDS_API_HOST: 'https://gateway.example.test:8443',
  get MINDS_AUTH_HOST() {
    return mindsUrls.authHost;
  },
  get MINDS_ENV_SLUG() {
    return mindsUrls.envSlug;
  },
}));
/** What resolveUv reports; the dev-mode tests flip it per scenario. */
const uvState = vi.hoisted(() => ({ resolveUv: '/usr/bin/uv' as string | null }));
vi.mock('./uv-paths', () => ({
  getEnvPath: () => '/usr/bin',
  resolveUv: async () => uvState.resolveUv,
  coworkServerBinCandidates: () => ['/fake/bin/cowork-server'],
}));
// credential-provisioning pulls in keychain-service, which imports the
// native `keytar` module at load time (see token-refresh.test.ts) — not
// needed here, since these tests cover server-start orchestration, not
// credential provisioning (that's credential-provisioning.test.ts).
vi.mock('./credential-provisioning', () => ({
  loadBundledServerCredentials: vi.fn().mockResolvedValue({}),
}));
/* The factory start guard works on real files, and fs is automocked here, so
   the guard is mocked as a whole. These tests pin only what the start hands it
   and when; restore-guard.test.ts runs it on real files. */
const FACTORY_START = vi.hoisted(() => ({
  databasePath: '/tmp/cowork-test-home/cowork.db',
  startedAtMs: 0,
  pendingCredentialClear: false,
  pendingRecordsDelete: { kind: 'none' as const },
  unfinishedRestore: false,
}));
vi.mock('./factory/restore-guard', () => ({
  UNFINISHED_RESTORE_ERROR: 'a cut-off restore could not be finished',
  prepareFactoryStart: vi.fn(async () => FACTORY_START),
  settleFailedFactoryStart: vi.fn(async () => {}),
  settleStartedFactoryStart: vi.fn(async () => {}),
  clearFactoryStartState: vi.fn(),
}));
/** What the operating system answers about processes and ports. The
 *  lookups run for real in server-os.test.ts and against real processes in
 *  server-process.real-listeners.test.ts; here each test sets the answer. */
const osState = vi.hoisted(() => ({
  /** Whether something else holds the preferred port at resolve time. */
  portHeld: false,
  /** Whether the spawned server is the only listener on the port. */
  listenersOurs: true,
  /** The listener verdict to answer instead, when a test needs another. */
  listenerVerdict: null as import('./server-os').ListenerVerdict | null,
  /** The command line a recorded pid runs, or null when it can't be read. */
  commandLine: null as string | null,
  /** When a pid started, as the OS reports it, or null when it can't be read. */
  startedAt: null as string | null,
  /** Whether a recorded pid is still alive. */
  alive: false,
  /** Whether stopping a recorded process tree ends it. */
  stopWorks: true,
}));
vi.mock('./server-os', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./server-os')>()),
  portIsHeld: vi.fn(async () => osState.portHeld),
  judgeListeners: vi.fn(async () => osState.listenerVerdict
    ?? (osState.listenersOurs ? { verdict: 'ours' } : { verdict: 'foreign', pid: 999 })),
  processIdentity: vi.fn(async () => osState.commandLine === null
    ? null
    : { commandLine: osState.commandLine, startedAt: osState.startedAt }),
  processStartedAt: vi.fn(async () => osState.startedAt),
  isAlive: vi.fn(() => osState.alive),
  stopProcessTree: vi.fn(async () => osState.stopWorks),
}));
/* The restore and cleanup of a store's pre-migration backup. Their file work
   runs against a real directory in migration-backup.test.ts; these tests cover
   when a start calls them, with which database, and what it does with the
   answer. Reading the database from the spawn environment stays real. */
vi.mock('./migration-backup', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./migration-backup')>()),
  finishInterruptedRestore: vi.fn(async () => ({ status: 'not-needed', reason: 'no-restore-intent' })),
  restoreMigrationBackup: vi.fn(async () => ({ status: 'restored' })),
  cleanUpMigrationBackup: vi.fn(() => ({ status: 'discarded' })),
}));
/* The renames of "Back up and start fresh". They run against a real directory
   in data-store-set-aside.test.ts; these tests cover when main allows them,
   on which database, and what it starts afterwards. */
vi.mock('./data-store-set-aside', () => ({
  setAsideDataStore: vi.fn(async () => ({ ok: true, setAside: 'cowork.db.set-aside-20261217T101509Z' })),
}));
vi.mock('fs');
/* The server's records and the owner file an older desktop left are read
 * through the owner check (private-files.test.ts covers it on a real
 * filesystem). On this fake fs the test home is the user's, so the check
 * reads what the fake fs holds: a file existsSync names, and each record
 * (`.server_process.*`), which the fake fs keeps in `recordText` and the
 * tests' own readFileSync fakes. */
/* On Windows, a home outside the profile another account owns, by home, as
 * the boot step records it (recordRefusedHome); the fake fs has no real paths
 * to key it by. */
const homeRefusals = vi.hoisted(() => new Map<string, Error>());
/* What the home's one-time pass, or its Windows walk, recorded against the
 * sidecar's start, by home (startRefusalOfHome), such as entries another
 * account owns there. */
const startRefusals = vi.hoisted(() => new Map<string, Error>());
/* What server-process registers to hear of a refusal recorded after the start
 * (setHomeRefusedHook): the first registration, which is the module these
 * tests import. A fresh module a test imports after vi.resetModules
 * registers its own, which must not take its place. */
const lateRefusal = vi.hoisted(() => ({ hook: null as (() => void) | null }));
/* The verdict on each home's uv the start waits for (toolEnvironmentRefusal),
 * by home; private-files.test.ts covers it on a real filesystem. */
const toolRefusals = vi.hoisted(() => new Map<string, Promise<Error | null>>());
/* Files the owner check reads as another account's (readOwnTextFileSync),
 * which reads them as none. No file is refused (refusalOfFileAt,
 * throwIfFileRefused): on Linux the real check reads the mount table, which
 * this fake fs doesn't hold, and would refuse every record and backup name
 * as `mount-table-unread`; private-files.test.ts covers those checks. */
const othersFiles = vi.hoisted(() => new Set<string>());
vi.mock('./private-files', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./private-files')>();
  const fakeFs = await import('fs');
  return {
    ...actual,
    readOwnTextFileSync: (file: string) => {
      if (othersFiles.has(file)) return null;
      if (!fakeFs.existsSync(file) && !/[\\/]\.server_process\.[^\\/]*$/.test(file)) return null;
      try {
        return String(fakeFs.readFileSync(file, 'utf-8'));
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
        throw err;
      }
    },
    writePrivateFileSync: (file: string, content: string) => fakeFs.writeFileSync(file, content),
    refusalOfFileAt: () => null,
    throwIfFileRefused: () => {},
    refusalOfHome: (home: string) => homeRefusals.get(home) ?? null,
    startRefusalOfHome: (home: string) => startRefusals.get(home) ?? null,
    setHomeRefusedHook: (hook: (() => void) | null) => {
      lateRefusal.hook ??= hook;
    },
    toolEnvironmentRefusal: (home: string) => toolRefusals.get(home) ?? Promise.resolve(null),
  };
});
vi.mock('child_process');
vi.mock('http');
vi.mock('net');

import { app } from 'electron';
import { prepareLaunchEnvironment } from './launch-guard';
import {
  __resetServerPortForTests,
  startServer,
  getServerDiagnostics,
  isServerRunning,
  resolveServerPort,
  stopServer,
  setServerStartedHook,
  setServerStoreMoveHook,
  ensureSidecarOnCurrentAccountRoot,
  sidecarIsOnCurrentStores,
  sidecarIsStartingOnCurrentStores,
  getRunningSidecarOrgId,
  serverClearsPendingCredentials,
  forgetServerCapability,
  activeStoreRoot,
  activeAccountDataRoot,
  isServerStarting,
  runningServerPort,
  serverStartIsRefused,
  SERVER_STOP_CEILING_MS,
  forceReapServer,
  preferredPreviewPort,
  untilServerStartSettles,
  factoryEditScope, canEditFactoryStore, restoreFactoryOwnerAfterRefresh,
  acceptMigrationBackup,
  restoreMigrationBackupAfterStop,
  placeSidecarOnCurrentAccountRoot,
  withServerMaintenance,
  getServerLogPath,
  serverState,
  setServerStateListener,
  serverRestartPending,
  serverRestartGaveUp,
  untilServerRestartSettles,
  resetServerRestartBudget,
  startServerForWindow,
  stopServerForPerson,
  endServerSupervision,
  holdServerSupervision,
  __resetServerSupervisionForTests,
  SERVER_RESTART_DELAYS_MS,
  SERVER_RESTART_BUDGET_RESET_MS,
  SERVER_SUPERVISION_HOLD_MS,
  noOtherServerLeft,
  startFreshDataStore,
  upgradeDataStoreAndStart,
} from './server-process';
import { withServerLifecycle } from './server-lifecycle';
import type { ServerState } from '../shared/server-status';
import { setAsideDataStore } from './data-store-set-aside';
import { cleanUpMigrationBackup, finishInterruptedRestore, restoreMigrationBackup } from './migration-backup';
import { PENDING_CLEAR_FAILURE_LOG, credentialClearState } from './pending-credential-clear';
import { NON_PROD_POSTHOG_KEY } from './analytics-env';
import { clearFactoryStartState, prepareFactoryStart, settleFailedFactoryStart, settleStartedFactoryStart } from './factory/restore-guard';
import { FACTORY_NEWER_REFUSAL, PROCESS_QUARANTINE_BUCKET_ENV } from '../shared/factory-contract';
import { authHeader, getServerAuthToken, getWindowProof } from './server-auth';
import { holdWhileServerStarts, serverTokenListener } from './server-token-listener';
import { setDiagnosticSink } from '../shared/diagnostics';
import { APP_SECRET_HEADER, appSecretHeader, isAppSecretProtected, isCustomMcpAvailable, serverMayReceiveTokens } from './app-secret';
import { DATA_STORE_REFUSALS, HANDOFF_PROTOCOL, SERVER_REFUSAL_PREFIX, UPGRADE_UNSTAMPED_STORE_ENV, WINDOW_PROOF_HEADER, type DataStoreRefusal } from '../shared/server-launch';
import { holdForHomePass } from './home-pass-gate';
import { PrivateFolderError } from './private-files';
import * as serverOs from './server-os';
import { serverRecordFile } from './server-record';
import * as crypto from 'crypto';

const PORT = 27903;
/** What the OS hands back when resolveServerPort asks for a free port. Outside
 *  the per-user band so a test can tell a relocation from the preferred port. */
const FREE_PORT = 41999;
/** Where main records the server it spawned, under the test home, keyed on
 *  the userData folder the electron mock reports. */
const RECORD_FILE = serverRecordFile('/tmp/cowork-test-home', '/tmp/cowork-test-logs');
/** A record of the server an earlier launch spawned. */
function recordOf(pid: number, startedAt: string | null = null): string {
  return JSON.stringify({ pid, command: '/fake/bin/cowork-server', args: [], port: PORT, startedAt });
}
/** The record file's text, or null when there is none. */
let recordText: string | null = null;

/** The fake children spawned in the current test, so the default
 *  process.kill stub can end the one a stop signals. */
let fakeChildren: Array<ReturnType<typeof makeChild>> = [];

/** A stand-in for the spawned sidecar. Nothing is emitted until a test says
 *  so, so each test drives its own failure mode, except that the default
 *  process.kill stub ends it when a stop signals its process group, as the
 *  real sidecar exits on SIGTERM. */
function makeChild(): EventEmitter & { pid: number; stdin: FakeStdin; stdout: EventEmitter; stderr: EventEmitter; exitCode: number | null; signalCode: string | null; killed: boolean; kill: (s?: unknown) => boolean } {
  const child = new EventEmitter() as ReturnType<typeof makeChild>;
  fakeChildren.push(child);
  child.pid = 4242;
  child.stdin = makeStdin();
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.exitCode = null;
  child.signalCode = null;
  child.killed = false;
  child.kill = () => { child.killed = true; return true; };
  return child;
}

/** The child's stdin: what was written, and whether it was closed. */
type FakeStdin = EventEmitter & { written: string; ended: boolean; write: (chunk: string) => boolean; end: (chunk?: string) => void; destroy: () => void };
function makeStdin(): FakeStdin {
  const stdin = new EventEmitter() as FakeStdin;
  stdin.written = '';
  stdin.ended = false;
  stdin.write = (chunk) => { stdin.written += chunk; return true; };
  stdin.end = (chunk) => { if (chunk) stdin.written += chunk; stdin.ended = true; };
  stdin.destroy = () => { stdin.ended = true; };
  return stdin;
}

/** The hand-off a spawned child read on stdin: the last line written, since a
 *  test that hands the same fake child to two spawns sees both lines. */
interface WrittenHandoff {
  app_secret: string;
  auth_token: string;
  window_proof: string;
  stdin_held_open: boolean;
  minds_api_origin: string;
}
function handoffOf(child: { stdin: { written: string } }): WrittenHandoff {
  return JSON.parse(child.stdin.written.trimEnd().split('\n').at(-1) ?? '') as WrittenHandoff;
}

/** A stand-in for the on-disk log WriteStream. An EventEmitter so the code
 *  under test can attach the 'error' listener that ENG-1187 turns on. */
function makeLogStream(): EventEmitter & { write: () => boolean; end: () => void } {
  const s = new EventEmitter() as ReturnType<typeof makeLogStream>;
  s.write = () => true;
  s.end = () => {};
  return s;
}

/** Whether /health answers at all; false makes every probe fail. */
let healthUp = false;
/** Capabilities advertised by /health. A healthy server without the coding
 *  routes is not compatible with Code Mode. */
let healthCapabilities: string[] = ['coding'];
/** Extra /health fields. The default is what a server this build pairs with
 *  reports: the launch hand-off protocol. */
const PAIRED_HEALTH: Record<string, unknown> = { app_secret_protocol: HANDOFF_PROTOCOL };
let healthExtra: Record<string, unknown> = PAIRED_HEALTH;
/** What /health sends as `app_secret_proof` for a challenge: the HMAC under
 *  the secret the latest spawn was handed, a wrong value, or nothing. */
let healthProof: 'valid' | 'wrong' | 'none' = 'valid';
/** Every challenge a /health probe sent. */
let challengesSeen: string[] = [];
/** The pid /health binds into `app_secret_pid_proof`, or null to send
 *  neither field, as a server before the pid proof. */
let healthPid: number | null = null;
let healthPidProof: 'valid' | 'wrong' = 'valid';

function spawnedSecret(): string {
  const child = vi.mocked(cp.spawn).mock.results.at(-1)?.value as { stdin?: { written: string } } | undefined;
  return child?.stdin?.written ? handoffOf({ stdin: child.stdin }).app_secret : 'none';
}

function pidProofFields(challenge: string): Record<string, unknown> {
  if (healthPid === null) return {};
  const proof = healthPidProof === 'wrong'
    ? 'cd'.repeat(32)
    : crypto.createHmac('sha256', spawnedSecret()).update(`${challenge}:${healthPid}`).digest('hex');
  return { server_pid: healthPid, app_secret_pid_proof: proof };
}

function proofFor(challenge: string): string | undefined {
  if (healthProof === 'none') return undefined;
  if (healthProof === 'wrong') return 'ab'.repeat(32);
  const child = vi.mocked(cp.spawn).mock.results.at(-1)?.value as { stdin?: { written: string } } | undefined;
  const secret = child?.stdin?.written ? handoffOf({ stdin: child.stdin }).app_secret : 'none';
  return crypto.createHmac('sha256', secret).update(challenge).digest('hex');
}

/** Records every execFile call and lets a test decide what each one returns. */
let execCalls: Array<{ cmd: string; args: string[] }> = [];
let execHandler: (cmd: string, args: string[]) => { err: Error | null; stdout: string; stderr?: string };

/** What execFile hands back when lsof finds nothing listening: exit status 1,
 *  with nothing on stdout or stderr. */
const nothingListens = (): Error => Object.assign(new Error('Command failed: lsof'), { code: 1 });

const originalPlatform = process.platform;
function setPlatform(value: string): void {
  Object.defineProperty(process, 'platform', { value, configurable: true });
}

/** Signals killTree's POSIX branch sent, as [pid, signal]. A negative pid is a
 *  process-group kill, which is the behaviour these tests care about. */
let signals: Array<[number, string]> = [];

beforeEach(() => {
  __resetServerPortForTests();
  envState.authToken = null;
  envState.accountVars = {};
  accountState.root = null;
  accountState.dataRoot = '/tmp/cowork-test-home';
  accountState.orgStoreRoot = null;
  accountState.orgEnv = {};
  accountState.orgClaim = null;
  osState.portHeld = false;
  osState.listenersOurs = true;
  osState.listenerVerdict = null;
  osState.commandLine = null;
  osState.startedAt = null;
  osState.alive = false;
  osState.stopWorks = true;
  recordText = null;
  execCalls = [];
  // lsof exits 1 when nothing listens on the port.
  execHandler = (cmd) => (cmd === 'lsof'
    ? { err: nothingListens(), stdout: '' }
    : { err: new Error('nothing found'), stdout: '' });
  uvState.resolveUv = '/usr/bin/uv';
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, status: 200 }));

  // process.kill is the real global — killTree calls it directly, so without
  // this stub the POSIX branch would SIGTERM and then SIGKILL whatever process
  // group happens to own the fake child's pid on the machine running the
  // tests. Reporting success (rather than throwing) also keeps the code on the
  // group-kill path instead of falling through to child.kill().
  signals = [];
  fakeChildren = [];
  vi.spyOn(process, 'kill').mockImplementation(((pid: number, signal?: string | number) => {
    // A probe for a live process or group: only a fake child that has not
    // exited is there.
    if (signal === 0) {
      if (fakeChildren.some((child) => child.pid === Math.abs(pid) && child.exitCode === null)) return true;
      throw Object.assign(new Error('ESRCH'), { code: 'ESRCH' });
    }
    signals.push([pid, String(signal)]);
    if (signal === 'SIGTERM' || signal === 'SIGKILL') {
      // Only a child a spawn returned: every fake shares one pid, and a test
      // may make the next one before it stops the current one.
      const spawned = new Set(vi.mocked(cp.spawn).mock.results.map((r) => r.value as unknown));
      for (const child of fakeChildren) {
        if (!spawned.has(child) || Math.abs(pid) !== child.pid || child.exitCode !== null) continue;
        child.exitCode = 0;
        setTimeout(() => child.emit('exit', null, signal), 0);
      }
    }
    return true;
  }) as never);

  /* The packaged binary exists; no dev source tree does. The record of the
   * spawned server lives in `recordText`, so a test can leave one behind. */
  vi.mocked(fs.existsSync).mockImplementation((p) => String(p) === '/fake/bin/cowork-server');
  vi.mocked(fs.readFileSync).mockImplementation(((p: unknown) => {
    if (String(p) !== RECORD_FILE) return '' as never;
    if (recordText === null) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
    return recordText as never;
  }) as never);
  vi.mocked(fs.mkdirSync).mockReturnValue(undefined as never);
  vi.mocked(fs.writeFileSync).mockImplementation(((p: unknown, data: unknown) => {
    if (String(p) === RECORD_FILE) recordText = String(data);
  }) as never);
  vi.mocked(fs.rmSync).mockImplementation(((p: unknown) => {
    if (String(p) === RECORD_FILE) recordText = null;
  }) as never);
  vi.mocked(fs.chmodSync).mockReturnValue(undefined);
  vi.mocked(fs.createWriteStream).mockImplementation((() => {
    return makeLogStream() as never;
  }) as never);

  vi.mocked(net.createServer).mockImplementation((() => {
    const srv = {
      once: () => srv,
      listen: (_port: number, _host: string, cb: () => void) => { cb(); return srv; },
      address: () => ({ port: FREE_PORT }),
      close: (cb: () => void) => { cb(); return srv; },
    };
    return srv as never;
  }) as never);

  vi.mocked(cp.execFile).mockImplementation(((cmd: string, args: string[], _opts: unknown, cb: unknown) => {
    execCalls.push({ cmd, args });
    const { err, stdout, stderr = '' } = execHandler(cmd, args);
    if (typeof cb === 'function') setTimeout(() => (cb as (e: Error | null, o: string, s: string) => void)(err, stdout, stderr), 0);
    return {} as never;
  }) as never);

  // Health probes fail by default: most of these tests are about failed
  // starts. A test opts into a healthy backend by flipping `healthUp`.
  healthUp = false;
  healthCapabilities = ['coding', 'stdin-watch'];
  healthExtra = PAIRED_HEALTH;
  healthProof = 'valid';
  challengesSeen = [];
  healthPid = null;
  healthPidProof = 'valid';
  vi.mocked(http.get).mockImplementation(((opts: { headers?: Record<string, string> }, cb: unknown) => {
    const up = healthUp;
    const challenge = opts?.headers?.['X-Cowork-App-Challenge'];
    if (challenge) challengesSeen.push(challenge);
    const proof = challenge && healthExtra.app_secret_protocol === HANDOFF_PROTOCOL ? proofFor(challenge) : undefined;
    const extra = { ...healthExtra, ...(proof && challenge ? { app_secret_proof: proof, ...pidProofFields(challenge) } : {}) };
    if (up && typeof cb === 'function') {
      const res = new EventEmitter() as EventEmitter & { statusCode: number; resume: () => void };
      res.statusCode = 200;
      res.resume = () => {};
      setTimeout(() => {
        (cb as (r: unknown) => void)(res);
        res.emit('data', JSON.stringify({ capabilities: healthCapabilities, ...extra }));
        res.emit('end');
      }, 0);
    }
    const req = {
      on: (event: string, handler: () => void) => {
        if (event === 'error' && !up) setTimeout(handler, 0);
        return req;
      },
      destroy: () => {},
    };
    return req as never;
  }) as never);
});

afterEach(() => {
  // A healthy sidecar a test leaves dead arms a restart, which would otherwise
  // spawn inside a later test.
  __resetServerSupervisionForTests();
  setPlatform(originalPlatform);
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('startServer failure diagnostics', () => {
  it.each(['SIGKILL', 'SIGSEGV'])('persists an unexpected %s after the backend is ready', async (signal) => {
    let persisted = '';
    const stream = makeLogStream();
    stream.write = ((chunk: string) => { persisted += chunk; return true; }) as never;
    vi.mocked(fs.createWriteStream).mockReturnValue(stream as never);
    const child = makeChild();
    vi.mocked(cp.spawn).mockImplementation((() => {
      setTimeout(() => { healthUp = true; }, 0);
      return child as never;
    }) as never);
    const output = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      expect((await startServer({ port: PORT, readyTimeoutMs: 5_000 })).ok).toBe(true);
      child.emit('exit', null, signal);
      const events = persisted.trim().split('\n').map((line) => JSON.parse(line));
      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({ event: 'backend_exited', log_level: 'ERROR', exit_signal: signal });
      expect(JSON.parse(String(output.mock.calls[0][0]))).toMatchObject({ exit_signal: signal });
      expect(getServerDiagnostics().lastStopIntentional).toBe(false);
      expect(isServerRunning()).toBe(false);
    } finally {
      output.mockRestore();
      await stopServer();
    }
  });

  it('keeps an intentional signal shutdown out of failure diagnostics', async () => {
    let persisted = '';
    const stream = makeLogStream();
    stream.write = ((chunk: string) => { persisted += chunk; return true; }) as never;
    vi.mocked(fs.createWriteStream).mockReturnValue(stream as never);
    const child = makeChild();
    vi.mocked(cp.spawn).mockImplementation((() => {
      setTimeout(() => { healthUp = true; }, 0);
      return child as never;
    }) as never);
    vi.mocked(process.kill).mockImplementation((() => {
      child.killed = true;
      setTimeout(() => child.emit('exit', null, 'SIGTERM'), 0);
      return true;
    }) as never);
    const output = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      expect((await startServer({ port: PORT, readyTimeoutMs: 5_000 })).ok).toBe(true);
      await stopServer();
      expect(persisted).toBe('');
      expect(output).not.toHaveBeenCalled();
      expect(getServerDiagnostics().lastStopIntentional).toBe(true);
    } finally {
      output.mockRestore();
    }
  });

  it('reports a spawn error instead of a health timeout, and keeps it in the log tail', async () => {
    // Regression: the spawn had no 'error' listener, so an AV-blocked or
    // missing executable was reported as "no /health within 15000ms" with an
    // empty log — the user was told to wait for something that never ran.
    const child = makeChild();
    vi.mocked(cp.spawn).mockImplementation((() => {
      setTimeout(() => child.emit('error', new Error('spawn EPERM')), 0);
      return child as never;
    }) as never);

    const result = await startServer({ port: PORT, readyTimeoutMs: 5_000 });

    expect(result.ok).toBe(false);
    const diag = getServerDiagnostics();
    expect(diag.lastError).toBe('The backend could not be launched: spawn EPERM.');
    expect(diag.lastErrorKind).toBe('spawn-error');
    expect(diag.recentLog).toContain('spawn EPERM');
  });

  it('survives an EPERM on the log file instead of crashing the main process', async () => {
    // Regression (ENG-1187): createWriteStream reports an open failure via an
    // async 'error' event, not a throw — so the try/catch around it never saw
    // it. With no 'error' listener Node re-raised it as an uncaught exception,
    // which Electron turned into a fatal "A JavaScript error occurred in the
    // main process" dialog that blocked startup on Windows. Disk logging is
    // best-effort: the open failure must be swallowed and the app must start.
    vi.mocked(fs.createWriteStream).mockImplementation((() => {
      const s = makeLogStream();
      // Fire the failure the moment the caller has had a chance to listen —
      // if nothing listened this emit would throw synchronously and fail the
      // test, which is exactly the crash this guards against.
      setTimeout(() => s.emit('error', new Error('EPERM: operation not permitted, open')), 0);
      return s as never;
    }) as never);

    const child = makeChild();
    vi.mocked(cp.spawn).mockImplementation((() => {
      // Health is the authority; the launcher exiting lets stopServer() below
      // resolve without a real reap (see the healthy-backend test).
      setTimeout(() => { healthUp = true; }, 0);
      return child as never;
    }) as never);

    const result = await startServer({ port: PORT, readyTimeoutMs: 60_000 });

    expect(result.ok).toBe(true);
    expect(isServerRunning()).toBe(true);
    await stopServer(); // leave the module's state clean for the next test
  });

  it('keeps the previous run\'s log as cowork-server.log.1 across a relaunch', async () => {
    const files = new Map<string, string>();
    vi.mocked(fs.createWriteStream).mockImplementation(((p: string) => {
      files.set(String(p), '');
      const s = makeLogStream();
      s.write = ((chunk: string) => { files.set(String(p), files.get(String(p)) + chunk); return true; }) as never;
      return s as never;
    }) as never);
    vi.mocked(fs.renameSync).mockImplementation(((from: string, to: string) => {
      if (!files.has(String(from))) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
      files.set(String(to), files.get(String(from))!);
      files.delete(String(from));
    }) as never);
    const spawnRun = (line: string) => {
      const child = makeChild();
      vi.mocked(cp.spawn).mockImplementation((() => {
        setTimeout(() => {
          child.stderr.emit('data', Buffer.from(line));
          healthUp = true;
        }, 0);
        return child as never;
      }) as never);
    };
    const logPath = path.join('/tmp/cowork-test-logs', 'cowork-server.log');

    spawnRun('first run: inference 404\n');
    expect((await startServer({ port: PORT, readyTimeoutMs: 60_000 })).ok).toBe(true);
    await stopServer();
    healthUp = false;
    spawnRun('second run: booted\n');
    expect((await startServer({ port: PORT, readyTimeoutMs: 60_000 })).ok).toBe(true);

    expect(files.get(`${logPath}.1`)).toContain('first run: inference 404');
    expect(files.get(logPath)).toContain('second run: booted');
    expect(files.get(logPath)).not.toContain('first run');
    await stopServer();
  });

  it('still spawns when the previous log cannot be rotated', async () => {
    vi.mocked(fs.renameSync).mockImplementation((() => {
      throw Object.assign(new Error('EPERM: operation not permitted, rename'), { code: 'EPERM' });
    }) as never);
    const child = makeChild();
    vi.mocked(cp.spawn).mockImplementation((() => {
      setTimeout(() => { healthUp = true; }, 0);
      return child as never;
    }) as never);

    const result = await startServer({ port: PORT, readyTimeoutMs: 60_000 });

    expect(result.ok).toBe(true);
    expect(vi.mocked(fs.createWriteStream)).toHaveBeenCalledWith(expect.stringContaining('cowork-server.log'), { flags: 'w' });
    await stopServer();
  });

  it('fails as soon as the child dies rather than waiting out the budget', async () => {
    const child = makeChild();
    vi.mocked(cp.spawn).mockImplementation((() => {
      setTimeout(() => { child.exitCode = 1; child.emit('exit', 1); }, 0);
      return child as never;
    }) as never);

    const startedAt = Date.now();
    const result = await startServer({ port: PORT, readyTimeoutMs: 60_000 });

    expect(result.ok).toBe(false);
    expect(Date.now() - startedAt).toBeLessThan(5_000);
    const diag = getServerDiagnostics();
    expect(diag.lastErrorKind).toBe('exited');
    expect(diag.lastError).toContain('code 1');
  });

  it('fails a start whose spawned process exits after a healthy answer, and closes its pipe', async () => {
    // The process main spawned is the server. Whatever still answers the port
    // after it exited is not this start's, so nothing is published to it.
    const child = makeChild();
    vi.mocked(cp.spawn).mockImplementation((() => {
      setTimeout(() => {
        healthUp = true;
        child.exitCode = 0;
        child.emit('exit', 0);
      }, 0);
      return child as never;
    }) as never);

    const result = await startServer({ port: PORT, readyTimeoutMs: 60_000 });

    expect(result.ok).toBe(false);
    expect(getServerDiagnostics().lastErrorKind).toBe('exited');
    expect(isServerRunning()).toBe(false);
    expect(getServerAuthToken()).toBeNull();
    expect(child.stdin.ended).toBe(true);
  });

  it('reports a freshly spawned incompatible backend immediately', async () => {
    healthUp = true;
    healthCapabilities = [];
    const child = makeChild();
    vi.mocked(cp.spawn).mockImplementation((() => child as never) as never);

    const startedAt = Date.now();
    const result = await startServer({ port: PORT, readyTimeoutMs: 60_000 });

    expect(result.ok).toBe(false);
    // Includes the bounded child reaping window, but never the 60 s startup
    // cap that an incompatible health response used to consume.
    expect(Date.now() - startedAt).toBeLessThan(5_000);
    expect(getServerDiagnostics().lastErrorKind).toBe('incompatible');
    expect(getServerDiagnostics().lastError).toContain('too old');
  });

  it('checkpoints active coding tasks before terminating the sidecar tree', async () => {
    const child = makeChild();
    vi.mocked(cp.spawn).mockImplementation((() => {
      setTimeout(() => { healthUp = true; }, 0);
      return child as never;
    }) as never);
    vi.mocked(process.kill).mockImplementation(((pid: number, signal?: string) => {
      signals.push([pid, String(signal)]);
      child.exitCode = 0;
      setTimeout(() => child.emit('exit', 0), 0);
      return true;
    }) as never);

    expect((await startServer({ port: PORT, readyTimeoutMs: 5_000 })).ok).toBe(true);
    await stopServer();

    const checkpoint = vi.mocked(fetch);
    expect(checkpoint).toHaveBeenCalledWith(
      `http://127.0.0.1:${PORT}/api/v1/coding/runtime/prepare-shutdown`,
      expect.objectContaining({ method: 'POST' }),
    );
    expect(checkpoint.mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(process.kill).mock.invocationCallOrder[0],
    );
  });

  it('stops only the process tree it spawned, never whatever holds the port', async () => {
    const child = makeChild();
    vi.mocked(cp.spawn).mockImplementation((() => {
      setTimeout(() => { healthUp = true; }, 0);
      return child as never;
    }) as never);
    expect((await startServer({ port: PORT, readyTimeoutMs: 5_000 })).ok).toBe(true);
    execCalls = [];
    let pipeClosedBeforeExit: boolean | null = null;
    child.once('exit', () => { pipeClosedBeforeExit = child.stdin.ended; });

    await stopServer();

    // The server alone gets SIGTERM, beside a SIGCONT to its group, so its own
    // shutdown ends its children; its group had nothing left after it.
    expect(signals).toEqual([[-4242, 'SIGCONT'], [4242, 'SIGTERM']]);
    // The pipe closes with the SIGTERM, so the server drains for 1 s and
    // exits within 3.5 s of it, not after uvicorn's 5 s drain.
    expect(pipeClosedBeforeExit).toBe(true);
    expect(execCalls.filter((c) => c.cmd === 'lsof' || c.cmd === 'taskkill' || c.cmd === 'netstat')).toEqual([]);
    expect(child.stdin.ended).toBe(true);
  });

  it('has the sidecar revoke its turn keys before a Windows quit kills the tree', async () => {
    // taskkill /F ends python with no shutdown, so its own revoke never runs.
    setPlatform('win32');
    const child = makeChild();
    vi.mocked(cp.spawn).mockImplementation((() => {
      setTimeout(() => { healthUp = true; }, 0);
      return child as never;
    }) as never);
    execHandler = (cmd) => {
      if (cmd === 'taskkill') {
        setTimeout(() => { child.exitCode = 0; child.emit('exit', 0); }, 0);
        return { err: null, stdout: '' };
      }
      return { err: new Error('nothing found'), stdout: '' };
    };
    expect((await startServer({ port: PORT, readyTimeoutMs: 5_000 })).ok).toBe(true);
    vi.mocked(fetch).mockClear();
    vi.mocked(cp.execFile).mockClear();
    execCalls = [];

    await stopServer();

    const calls = vi.mocked(fetch).mock.calls;
    const revoke = calls.findIndex(([url]) => url === `http://127.0.0.1:${PORT}/api/v1/runtime-credential/minds/prepare-shutdown`);
    expect(revoke).toBeGreaterThanOrEqual(0);
    expect((calls[revoke][1] as RequestInit).headers).toHaveProperty('Authorization');
    const taskkill = execCalls.findIndex((c) => c.cmd === 'taskkill');
    expect(taskkill).toBeGreaterThanOrEqual(0);
    expect(vi.mocked(fetch).mock.invocationCallOrder[revoke]).toBeLessThan(
      vi.mocked(cp.execFile).mock.invocationCallOrder[taskkill],
    );
  });

  it('stops the sidecar even when it cannot revoke its turn keys first', async () => {
    const child = makeChild();
    vi.mocked(cp.spawn).mockImplementation((() => {
      setTimeout(() => { healthUp = true; }, 0);
      return child as never;
    }) as never);
    vi.mocked(process.kill).mockImplementation(((pid: number, signal?: string) => {
      signals.push([pid, String(signal)]);
      child.exitCode = 0;
      setTimeout(() => child.emit('exit', 0), 0);
      return true;
    }) as never);
    expect((await startServer({ port: PORT, readyTimeoutMs: 5_000 })).ok).toBe(true);
    vi.mocked(fetch).mockImplementation((async (url: string) => {
      if (url === `http://127.0.0.1:${PORT}/api/v1/runtime-credential/minds/prepare-shutdown`) throw new Error('connection refused');
      return { ok: true, status: 200 };
    }) as never);

    await stopServer();

    expect(signals.length).toBeGreaterThan(0);
    expect(isServerRunning()).toBe(false);
  });

  it('says the backend was still starting when the cap runs out on a live child', async () => {
    const child = makeChild();
    vi.mocked(cp.spawn).mockImplementation((() => child as never) as never);

    // Cap of 0 expires on the first check, with the child alive and silent.
    const result = await startServer({ port: PORT, readyTimeoutMs: 0 });

    expect(result.ok).toBe(false);
    const diag = getServerDiagnostics();
    expect(diag.lastErrorKind).toBe('timeout');
    expect(diag.lastError).toContain('still starting');
    // The leader gets SIGTERM alone, and its group what outlives it: the
    // packaged binary can have a python of its own, and stopping only the
    // leader is what left an orphan holding the port.
    expect(signals.slice(0, 2)).toEqual([[-4242, 'SIGCONT'], [4242, 'SIGTERM']]);
  });

  it('does not spend the reap timeout on an exit event that can never arrive', async () => {
    // A spawn that never happened emits 'error' and nothing else — Node does
    // not emit 'exit' for a process that never existed. Waiting on one cost
    // this path 2s, on the one failure whose point is that it reports at once.
    const child = makeChild();
    vi.mocked(cp.spawn).mockImplementation((() => {
      setTimeout(() => child.emit('error', new Error('spawn ENOENT')), 0);
      return child as never;
    }) as never);

    const startedAt = Date.now();
    await startServer({ port: PORT, readyTimeoutMs: 5_000 });

    expect(Date.now() - startedAt).toBeLessThan(1_500);
    expect(signals).toEqual([]); // nothing to reap
  });
});

describe('Windows reap', () => {
  it('kills the whole tree with taskkill so no python survives a failed start', async () => {
    // proc.kill() reaches the launcher only; the python grandchild kept
    // importing and later bound the port behind the app's back.
    setPlatform('win32');
    const child = makeChild();
    vi.mocked(cp.spawn).mockImplementation((() => child as never) as never);
    execHandler = (cmd) => {
      if (cmd === 'taskkill') {
        setTimeout(() => { child.exitCode = 0; child.emit('exit', 0); }, 0);
        return { err: null, stdout: '' };
      }
      return { err: new Error('nothing found'), stdout: '' };
    };

    await startServer({ port: PORT, readyTimeoutMs: 0 });

    const taskkill = execCalls.find((c) => c.cmd === 'taskkill');
    expect(taskkill).toBeDefined();
    expect(taskkill?.args).toEqual(['/F', '/T', '/PID', '4242']);
    expect(child.killed).toBe(false); // the tree kill replaces it, not supplements it
  });

  // Matching the literal "LISTENING" made the reap a silent no-op outside
  // English installs.
  //
  // These cases are not an attempt to enumerate the locales Windows ships —
  // that list is unknowable from here and would rot. The parser never reads the
  // state column at all; it anchors on four things no locale translates: the
  // literal TCP protocol name, the local address ending in our port, the
  // all-zero foreign address, and the PID being the LAST column. So the only
  // things that can break it are the two axes below, and a new language is
  // covered the moment its state word matches one of these shapes:
  //
  //   - token count, because it shifts every column after it (this is what
  //     defeated a fixed `cols[4]` read even after the word stopped mattering)
  //   - script, because the row still has to survive splitting and comparison
  //
  // Real strings are used where known; the three-token row is synthetic, since
  // the point is that an unknown-length state cannot break the parse.
  const STATE_WORDS = [
    { shape: 'one ASCII word', state: 'LISTENING' },
    { shape: 'one accented word', state: 'ABHÖREN' },
    { shape: 'one Spanish word', state: 'ESCUCHANDO' },
    { shape: 'one Cyrillic word', state: 'ПРОСЛУШИВАНИЕ' },
    { shape: 'one CJK word', state: '接続待ち' },
    { shape: 'two words', state: 'IN ASCOLTO' },
    { shape: 'two words with an apostrophe', state: "À L'ÉCOUTE" },
    { shape: 'three words', state: 'EN ATTENTE DE' },
  ];

  it.each(STATE_WORDS)('names the port holder when the state column is $shape', async ({ state }) => {
    setPlatform('win32');
    const child = makeChild();
    vi.mocked(cp.spawn).mockImplementation((() => child as never) as never);
    const netstat = [
      '',
      '  Proto  Local Address          Foreign Address        State            PID',
      `  TCP    127.0.0.1:${PORT}      0.0.0.0:0              ${state}          9911`,
      `  TCP    [::]:${PORT}           [::]:0                 ${state}          9911`,
      // Same local port, but a real peer: a connection to the server, not the
      // server. Never named as the holder.
      `  TCP    127.0.0.1:${PORT}      127.0.0.1:443          ${state}          777`,
      // UDP rows have no state column at all.
      `  UDP    127.0.0.1:${PORT}      *:*                                     123`,
    ].join('\r\n');
    execHandler = (cmd) => {
      if (cmd === 'netstat') return { err: null, stdout: netstat };
      if (cmd === 'taskkill') {
        setTimeout(() => { child.exitCode = 0; child.emit('exit', 0); }, 0);
        return { err: null, stdout: '' };
      }
      return { err: new Error('nothing found'), stdout: '' };
    };

    await startServer({ port: PORT, readyTimeoutMs: 0 });

    // Named as the port holder after the failure, and never stopped: only
    // the child's own tree is.
    const killed = execCalls.filter((c) => c.cmd === 'taskkill').flatMap((c) => c.args);
    expect(killed).toEqual(['/F', '/T', '/PID', '4242']);
    expect(getServerDiagnostics().portHolderPid).toBe(9911);
  });
});

describe('dev-mode uv resolution', () => {
  // The dev branch (`uv run cowork-server` from the sibling source tree) must
  // resolve uv the same way the installer does — a developer whose uv came
  // from winget/scoop/pip is on PATH only, outside every probed dir.
  afterEach(() => {
    (app as { isPackaged: boolean }).isPackaged = true;
    delete process.env.COWORK_SERVER_DIR;
  });

  function enterDevMode() {
    (app as { isPackaged: boolean }).isPackaged = false;
    process.env.COWORK_SERVER_DIR = '/dev/cowork-server';
    vi.mocked(fs.existsSync).mockImplementation((p) => String(p).endsWith('pyproject.toml'));
  }

  it.each([
    ['dev', 'darwin'], ['preview', 'darwin'], ['dev', 'linux'], ['preview', 'linux'],
  ] as const)('installs the account hook and starts and stops the %s relay with its sidecar on %s', async (kind, platform) => {
    if (kind === 'dev') {
      enterDevMode();
    } else {
      vi.stubEnv('COWORK_SERVER_CHANNEL', 'git');
      vi.stubEnv('COWORK_SERVER_REF', 'factory-m0');
    }
    setPlatform(platform);
    envState.kind = kind;
    const entry = kind === 'preview' ? PACKAGED_HOOK_SWITCH : undefined;
    const client = kind === 'preview' ? packagedRelayClient(process.execPath) : undefined;
    accountState.dataRoot = '/tmp/cowork-test-home/accounts/second';
    const child = makeChild();
    const stop = vi.fn(async () => {});
    vi.mocked(installWarmHookShim).mockResolvedValueOnce({ socketPath: '/tmp/fixture-relay', stop });
    vi.mocked(cp.spawn).mockImplementation((() => {
      setTimeout(() => { healthUp = true; }, 0);
      return child as never;
    }) as never);
    try {
      expect((await startServer({ port: PORT, readyTimeoutMs: 5_000 })).ok).toBe(true);
      expect(installHookShim).toHaveBeenCalledWith(accountState.dataRoot, process.execPath, entry);
      expect(installWarmHookShim).toHaveBeenCalledWith(accountState.dataRoot, expect.any(Function), client, entry);
      expect(installWarmHookShim).toHaveBeenCalledTimes(1);
      /* The relay's tap tells the shared counter of a dialog a hook opened. */
      const tap = vi.mocked(installWarmHookShim).mock.calls[0][1]!;
      const mark = terminalInputCounter().inputMark();
      /* And every hook listener, as the launcher's restore watch. */
      const listener = vi.fn();
      const unlisten = listenToClaudeHooks(listener);
      const hook = {
        event: 'PermissionRequest', notificationType: null, source: null, reason: null, via: null, toolName: 'Bash', toolUseId: null,
        toolCall: null, agentId: null, startedAt: 0, promptHead: null, permissionMode: null, peerPrompt: false,
      };
      /* The end of a hook's run that has not ended. */
      const running = new Promise<HookRunEnd>(() => undefined);
      expect(tap('relay-session', hook, running)).toBeNull();
      unlisten();
      expect(terminalInputCounter().keysSince('relay-session', mark)).toBe(true);
      expect(listener).toHaveBeenCalledExactlyOnceWith('relay-session', hook);
      /* A PreToolUse marks the tool pending, and the relay answers it once
         Cowork's Enter on its way to the pty has its receipt. */
      let land: (receipt: TerminalWriteReceipt) => void = () => undefined;
      terminalInputCounter().coworkEnterSent('relay-session', new Promise<TerminalWriteReceipt>((resolve) => { land = resolve; }));
      const wait = tap('relay-session', { ...hook, event: 'PreToolUse', toolName: null, toolUseId: 'toolu_1' }, running);
      expect(wait).toBeInstanceOf(Promise);
      expect(terminalInputCounter().toolPending('relay-session')).toBe(true);
      land({ writtenAt: new Date().toISOString() });
      await wait;
      /* A call's mark clears once its ask closes, from the end of the hook's
         run that the relay hands over. */
      tap('relay-session', { ...hook, event: 'PostToolUse', toolName: null, toolUseId: 'toolu_1' }, running);
      tap('relay-session', { ...hook, event: 'PreToolUse', toolUseId: 'toolu_2', toolCall: 'call-2' }, running);
      tap('relay-session', { ...hook, toolCall: 'call-2' }, Promise.resolve<HookRunEnd>('cancelled'));
      expect(terminalInputCounter().toolPending('relay-session')).toBe(true);
      await vi.waitFor(() => expect(terminalInputCounter().toolPending('relay-session')).toBe(false));
      terminalInputCounter().forget('relay-session');
      child.emit('exit', 0, null);
      expect(stop).toHaveBeenCalledOnce();
    } finally {
      if (isServerRunning()) child.emit('exit', 0, null);
      vi.unstubAllEnvs();
      envState.kind = 'prod';
    }
  });

  it('keeps the installed cold hook command when the optional relay cannot bind, and logs why', async () => {
    enterDevMode();
    setPlatform('darwin');
    envState.kind = 'dev';
    const child = makeChild();
    vi.mocked(installWarmHookShim).mockRejectedValueOnce(new Error('socket unavailable'));
    vi.mocked(cp.spawn).mockImplementation((() => {
      setTimeout(() => { healthUp = true; }, 0);
      return child as never;
    }) as never);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      expect((await startServer({ port: PORT, readyTimeoutMs: 5_000 })).ok).toBe(true);
      expect(installHookShim).toHaveBeenCalledWith(accountState.dataRoot, process.execPath, undefined);
      expect(installWarmHookShim).toHaveBeenCalledWith(accountState.dataRoot, expect.any(Function), undefined, undefined);
      /* A relay that can't start leaves the hooks without the tap, which the
         warning names. */
      const logged = warn.mock.calls.flatMap(([line]) => {
        try {
          return [JSON.parse(String(line)) as { event: string; log_level: string }];
        } catch {
          return [];
        }
      });
      expect(logged).toContainEqual(expect.objectContaining({ event: 'factory_hook_relay_unavailable', log_level: 'WARNING' }));
      child.emit('exit', 0, null);
    } finally {
      warn.mockRestore();
      envState.kind = 'prod';
    }
  });

  it('spawns `uv run` with the resolveUv-resolved binary (PATH-only uv included)', async () => {
    enterDevMode();
    uvState.resolveUv = '/custom/tools/uv';

    const child = makeChild();
    vi.mocked(cp.spawn).mockImplementation((() => {
      setTimeout(() => child.emit('error', new Error('spawn EPERM')), 0);
      return child as never;
    }) as never);

    await startServer({ port: PORT, readyTimeoutMs: 5_000 });

    const spawnCall = vi.mocked(cp.spawn).mock.calls[0];
    expect(spawnCall?.[0]).toBe('/custom/tools/uv');
    expect(spawnCall?.[1]).toEqual(['run', 'cowork-server']);
  });

  it('passes only the fixed development OAuth file location to a local server', async () => {
    enterDevMode();
    const child = makeChild();
    vi.mocked(cp.spawn).mockImplementation((() => {
      setTimeout(() => child.emit('error', new Error('stop after env capture')), 0);
      return child as never;
    }) as never);

    await startServer({ port: PORT, readyTimeoutMs: 5_000 });

    const options = vi.mocked(cp.spawn).mock.calls[0]?.[2] as cp.SpawnOptions;
    expect(options.env).toMatchObject({
      COWORK_DEV_OAUTH_ENV_FILE: path.join(os.homedir(), '.cowork-dev', '.env'),
    });
    expect(options.env).not.toHaveProperty('GITHUB_CLIENT_SECRET');
    expect(options.env).not.toHaveProperty('LINEAR_CLIENT_SECRET');
  });

  it('reports a useful reason and never spawns when uv is unresolvable', async () => {
    enterDevMode();
    uvState.resolveUv = null;

    const result = await startServer({ port: PORT, readyTimeoutMs: 5_000 });

    expect(result.ok).toBe(false);
    expect(result.reason).toContain('uv not found');
    expect(cp.spawn).not.toHaveBeenCalled();
    /* An earlier start's factory screen doesn't describe this failure. */
    expect(clearFactoryStartState).toHaveBeenCalledOnce();
    expect(prepareFactoryStart).not.toHaveBeenCalled();
  });
});

describe('the factory start guard hooks', () => {
  it('prepares the factory start with the spawn environment, before the spawn', async () => {
    const child = makeChild();
    vi.mocked(cp.spawn).mockImplementation((() => {
      setTimeout(() => child.emit('error', new Error('stop after env capture')), 0);
      return child as never;
    }) as never);

    await startServer({ port: PORT, readyTimeoutMs: 5_000 });

    const spawnEnv = (vi.mocked(cp.spawn).mock.calls[0]?.[2] as cp.SpawnOptions).env;
    expect(prepareFactoryStart).toHaveBeenCalledOnce();
    expect(vi.mocked(prepareFactoryStart).mock.calls[0][0]).toBe(spawnEnv);
    expect(vi.mocked(prepareFactoryStart).mock.invocationCallOrder[0])
      .toBeLessThan(vi.mocked(cp.spawn).mock.invocationCallOrder[0]);
  });

  it("hands an early exit's output to settleFailedFactoryStart, once the child has exited", async () => {
    const refusal = `${SERVER_REFUSAL_PREFIX}${FACTORY_NEWER_REFUSAL}: 4af18a03 (revision 0044).\n`;
    const child = makeChild();
    vi.mocked(cp.spawn).mockImplementation((() => {
      setTimeout(() => {
        child.stderr.emit('data', Buffer.from(refusal));
        child.exitCode = 1;
        child.emit('exit', 1);
      }, 0);
      return child as never;
    }) as never);

    const result = await startServer({ port: PORT, readyTimeoutMs: 60_000 });

    expect(result.ok).toBe(false);
    expect(settleFailedFactoryStart).toHaveBeenCalledOnce();
    expect(settleFailedFactoryStart).toHaveBeenCalledWith(FACTORY_START, expect.objectContaining({
      output: expect.stringContaining(refusal.trimEnd()),
      exitMessage: getServerDiagnostics().lastError,
      sidecarExited: true,
    }));
    expect(settleStartedFactoryStart).not.toHaveBeenCalled();
  });

  it('settles a healthy start once, and never as a failure', async () => {
    const child = makeChild();
    vi.mocked(cp.spawn).mockImplementation((() => {
      setTimeout(() => { healthUp = true; }, 0);
      return child as never;
    }) as never);

    expect((await startServer({ port: PORT, readyTimeoutMs: 60_000 })).ok).toBe(true);

    expect(settleStartedFactoryStart).toHaveBeenCalledExactlyOnceWith(FACTORY_START);
    expect(settleFailedFactoryStart).not.toHaveBeenCalled();
    await stopServer();
  });

  it('never spawns over a cut-off restore it could not finish', async () => {
    vi.mocked(prepareFactoryStart).mockResolvedValueOnce({ ...FACTORY_START, unfinishedRestore: true });

    const result = await startServer({ port: PORT, readyTimeoutMs: 5_000 });

    expect(result.ok).toBe(false);
    expect(result.reason).toBe('a cut-off restore could not be finished');
    expect(cp.spawn).not.toHaveBeenCalled();
    expect(clearFactoryStartState).toHaveBeenCalledOnce();
  });

  it('clears the published factory failure when the installed server is missing', async () => {
    /* The packaged binary does not exist. */
    vi.mocked(fs.existsSync).mockImplementation(() => false);

    const result = await startServer({ port: PORT, readyTimeoutMs: 5_000 });

    expect(result.reason).toContain('not installed');
    expect(clearFactoryStartState).toHaveBeenCalledOnce();
    expect(prepareFactoryStart).not.toHaveBeenCalled();
    expect(cp.spawn).not.toHaveBeenCalled();
  });
});

describe("the build's environment", () => {
  const originalAuthHost = mindsUrls.authHost;
  afterEach(() => {
    envState.kind = 'prod';
    mindsUrls.envSlug = '';
    mindsUrls.authHost = originalAuthHost;
    (app as { isPackaged: boolean }).isPackaged = true;
    vi.unstubAllEnvs();
  });

  it.each([
    { kind: 'prod', slug: '', auth: 'https://auth.example.test' },
    { kind: 'stable', slug: 'staging', auth: 'https://auth.staging.example.test' },
    { kind: 'dev', slug: 'dev', auth: 'https://auth.dev.example.test' },
  ])('applies the $kind launch policy through the server spawn', async ({ kind, slug, auth }) => {
    const packaged = kind !== 'dev';
    (app as { isPackaged: boolean }).isPackaged = packaged;
    envState.kind = kind;
    mindsUrls.envSlug = slug;
    mindsUrls.authHost = auth;
    const inherited: NodeJS.ProcessEnv = {
      ENV: 'override',
      COWORK_MINDS_AUTH_ORIGIN: 'https://other.example.test',
      AUTH_SERVICE_BASE_URL: 'https://other.example.test/v1',
      HTTPS_PROXY: 'http://proxy.example.test:3128',
      SSL_CERT_FILE: '/tmp/other-ca',
      PYTHONPATH: '/tmp/other/modules',
      UV_TLS_CA_STORE: 'bundled',
      UV_SYSTEM_CERTS: '0',
      UV_NATIVE_TLS: '0',
    };
    const launch = { ...inherited };
    prepareLaunchEnvironment(launch, packaged);
    for (const name of Object.keys(inherited)) vi.stubEnv(name, launch[name]);
    vi.stubEnv('PYTHONUTF8', undefined);
    if (!packaged) {
      vi.stubEnv('COWORK_SERVER_DIR', '/dev/cowork-server');
      vi.mocked(fs.existsSync).mockImplementation((p) => String(p).endsWith('pyproject.toml'));
    }
    const child = makeChild();
    vi.mocked(cp.spawn).mockImplementation((() => {
      setTimeout(() => child.emit('error', new Error('stop after env capture')), 0);
      return child as never;
    }) as never);

    await startServer({ port: PORT, readyTimeoutMs: 5_000 });

    const options = vi.mocked(cp.spawn).mock.calls[0]?.[2] as cp.SpawnOptions;
    expect(options.env).toMatchObject({
      COWORK_MINDS_AUTH_ORIGIN: auth,
      HTTPS_PROXY: inherited.HTTPS_PROXY,
      PYTHONUNBUFFERED: '1',
      PYTHONUTF8: '1',
      UV_TLS_CA_STORE: packaged ? 'system' : 'bundled',
      UV_SYSTEM_CERTS: packaged ? '1' : '0',
      UV_NATIVE_TLS: packaged ? '1' : '0',
    });
    expect(options.env?.ENV).toBe(packaged ? slug || undefined : inherited.ENV);
    for (const name of ['AUTH_SERVICE_BASE_URL', 'SSL_CERT_FILE', 'PYTHONPATH']) {
      expect(options.env?.[name]).toBe(packaged ? undefined : inherited[name]);
    }
  });
});

describe('resolveServerPort', () => {
  // The global beforeEach forgets the resolved port, so each case probes afresh.
  afterEach(async () => { await stopServer(); });

  it('keeps the preferred port when nothing else holds it', async () => {
    const port = await resolveServerPort();

    expect(net.createServer).not.toHaveBeenCalled();
    expect(port).not.toBe(FREE_PORT);
  });

  it('moves to a free port when a process it did not start holds the preferred one, and leaves that process alone', async () => {
    osState.portHeld = true;

    const port = await resolveServerPort();

    expect(port).toBe(FREE_PORT);
    expect(signals).toEqual([]);
    expect(serverOs.stopProcessTree).not.toHaveBeenCalled();
    expect(execCalls.filter((c) => c.cmd === 'taskkill')).toEqual([]);
  });

  it("stops the server an earlier launch recorded while it still runs that launch's command", async () => {
    recordText = recordOf(777);
    osState.alive = true;
    osState.commandLine = '/usr/bin/python3 /fake/bin/cowork-server';

    await resolveServerPort();

    expect(serverOs.stopProcessTree).toHaveBeenCalledWith(777);
    expect(recordText).toBeNull();
  });

  it('leaves a recorded pid alone once it runs another command, and forgets the record', async () => {
    recordText = recordOf(777);
    osState.alive = true;
    osState.commandLine = '/Applications/Something Else.app/Contents/MacOS/else';

    await resolveServerPort();

    expect(serverOs.stopProcessTree).not.toHaveBeenCalled();
    expect(recordText).toBeNull();
  });

  it('leaves a recorded pid alone when its command cannot be read', async () => {
    recordText = recordOf(777);
    osState.alive = true;
    osState.commandLine = null;

    await resolveServerPort();

    expect(serverOs.stopProcessTree).not.toHaveBeenCalled();
  });

  it('fails the next start, without spawning, while the recorded server will not stop', async () => {
    recordText = recordOf(777);
    osState.alive = true;
    osState.commandLine = '/fake/bin/cowork-server';
    osState.stopWorks = false;

    const result = await startServer({ readyTimeoutMs: 5_000 });

    expect(result.ok).toBe(false);
    expect(result.reason).toContain('pid 777');
    expect(cp.spawn).not.toHaveBeenCalled();
    expect(getServerDiagnostics().portHolderPid).toBe(777);
  });

  it('moves off the preferred port when a listener holds it at another address only', async () => {
    // A listener on [::1] or a LAN address at the port lets a bind on
    // 127.0.0.1 through, so only the listener lookup sees it.
    setPlatform('darwin');
    execHandler = (cmd) => (cmd === 'lsof' ? { err: null, stdout: '5555\n' } : { err: new Error('nothing found'), stdout: '' });

    const port = await resolveServerPort();

    expect(port).toBe(FREE_PORT);
    expect(serverOs.portIsHeld).not.toHaveBeenCalled();
  });

  it('leaves a recorded pid alone when it started after the recorded server', async () => {
    // The OS gave the id to a later process that runs the same command.
    recordText = recordOf(777, 'Mon Dec  1 09:00:00 2026');
    osState.alive = true;
    osState.commandLine = '/usr/bin/python3 /fake/bin/cowork-server';
    osState.startedAt = 'Mon Dec  1 10:30:00 2026';

    await resolveServerPort();

    expect(serverOs.stopProcessTree).not.toHaveBeenCalled();
    expect(recordText).toBeNull();
  });

  it('stops a recorded server whose start time matches the record', async () => {
    recordText = recordOf(777, 'Mon Dec  1 09:00:00 2026');
    osState.alive = true;
    osState.commandLine = '/usr/bin/python3 /fake/bin/cowork-server';
    osState.startedAt = 'Mon Dec  1 09:00:00 2026';

    await resolveServerPort();

    expect(serverOs.stopProcessTree).toHaveBeenCalledWith(777);
  });

  it('leaves a recorded pid alone when the record names another server command than this build runs', async () => {
    recordText = JSON.stringify({ pid: 777, command: '/old/bin/cowork-server', args: [], port: PORT, startedAt: null });
    osState.alive = true;
    osState.commandLine = '/usr/bin/python3 /old/bin/cowork-server';

    await resolveServerPort();

    expect(serverOs.stopProcessTree).not.toHaveBeenCalled();
  });

  describe('a server an older desktop left running', () => {
    const OWNER_FILE = path.join('/tmp/cowork-test-home', '.server_owner');
    let ownerFile: string | null;

    beforeEach(() => {
      ownerFile = 'older-desktops-owner-token\n';
      vi.mocked(fs.existsSync).mockImplementation((p) => String(p) === '/fake/bin/cowork-server'
        || (String(p) === OWNER_FILE && ownerFile !== null)
        || (String(p) === RECORD_FILE && recordText !== null));
      const readRecord = vi.mocked(fs.readFileSync).getMockImplementation();
      vi.mocked(fs.readFileSync).mockImplementation(((p: unknown, ...rest: unknown[]) => {
        if (String(p) === OWNER_FILE && ownerFile !== null) return ownerFile as never;
        return (readRecord as (...a: unknown[]) => unknown)(p, ...rest) as never;
      }) as never);
      vi.mocked(fs.rmSync).mockImplementation(((p: unknown) => {
        if (String(p) === OWNER_FILE) ownerFile = null;
        if (String(p) === RECORD_FILE) recordText = null;
      }) as never);
      setPlatform('darwin');
      execHandler = (cmd) => (cmd === 'lsof' ? { err: null, stdout: '8080\n' } : { err: new Error('nothing found'), stdout: '' });
      osState.commandLine = '/usr/bin/python3 /fake/bin/cowork-server';
      healthUp = true;
    });

    it('stops it once when its /health names the owner that desktop stamped, and forgets the owner file', async () => {
      healthExtra = { owner: 'older-desktops-owner-token' };

      await resolveServerPort();

      expect(serverOs.stopProcessTree).toHaveBeenCalledWith(8080);
      expect(ownerFile).toBeNull();
    });

    /* Another account that wrote the file, while an older build left the
     * home open, names the owner its own server echoes, and that server
     * would be stopped as the user's. */
    it('leaves the holder alone, and the file as it is, when another account owns the owner file', async () => {
      healthExtra = { owner: 'older-desktops-owner-token' };
      othersFiles.add(OWNER_FILE);

      try {
        await resolveServerPort();
      } finally {
        othersFiles.clear();
      }

      expect(serverOs.stopProcessTree).not.toHaveBeenCalled();
      expect(ownerFile).toBe('older-desktops-owner-token\n');
    });

    it('leaves a holder alone whose /health names another owner', async () => {
      healthExtra = { owner: 'someone-elses-token' };

      await resolveServerPort();

      expect(serverOs.stopProcessTree).not.toHaveBeenCalled();
      expect(ownerFile).toBeNull();
    });

    it('leaves a holder alone that runs another command', async () => {
      healthExtra = { owner: 'older-desktops-owner-token' };
      osState.commandLine = '/usr/local/bin/something-else';

      await resolveServerPort();

      expect(serverOs.stopProcessTree).not.toHaveBeenCalled();
    });

    it('does nothing once a record exists', async () => {
      healthExtra = { owner: 'older-desktops-owner-token' };
      recordText = recordOf(777);

      await resolveServerPort();

      expect(serverOs.stopProcessTree).not.toHaveBeenCalledWith(8080);
      expect(ownerFile).not.toBeNull();
    });
  });
});

describe('the port across starts', () => {
  afterEach(async () => {
    (app as { isPackaged: boolean }).isPackaged = true;
    if (isServerRunning()) await stopServer();
  });

  function spawnHealthy(): ReturnType<typeof makeChild> {
    const child = makeChild();
    vi.mocked(cp.spawn).mockImplementation((() => {
      setTimeout(() => { healthUp = true; }, 0);
      return child as never;
    }) as never);
    return child;
  }

  it('keeps the moved port across a restart, where the window reaches the server', async () => {
    osState.portHeld = true;
    spawnHealthy();
    expect((await startServer({ readyTimeoutMs: 5_000 })).port).toBe(FREE_PORT);
    await stopServer();

    osState.portHeld = false;
    spawnHealthy();
    const restart = await startServer({ readyTimeoutMs: 5_000 });

    expect(restart.ok).toBe(true);
    expect(restart.port).toBe(FREE_PORT);
  });

  it("fails a restart, without spawning, while another process holds the window's port", async () => {
    spawnHealthy();
    const first = await startServer({ readyTimeoutMs: 5_000 });
    expect(first.ok).toBe(true);
    await stopServer();
    vi.mocked(cp.spawn).mockClear();

    osState.portHeld = true;
    const restart = await startServer({ readyTimeoutMs: 5_000 });

    expect(restart.ok).toBe(false);
    expect(restart.port).toBe(first.port);
    expect(restart.reason).toContain('this window reaches the backend on that port');
    expect(cp.spawn).not.toHaveBeenCalled();
    /* An earlier start's factory screen doesn't describe this failure. */
    expect(clearFactoryStartState).toHaveBeenCalledOnce();
  });

  it('fails a development start, without spawning or moving, while another process holds the fixed port', async () => {
    // Vite's /api proxy targets that port, so a server elsewhere would leave
    // the window's requests, with the bearer token, going to the holder.
    (app as { isPackaged: boolean }).isPackaged = false;
    osState.portHeld = true;
    spawnHealthy();

    const result = await startServer({ readyTimeoutMs: 5_000 });

    expect(result.ok).toBe(false);
    expect(result.port).toBe(26866);
    expect(result.reason).toContain('A development build reaches its backend through that port');
    expect(cp.spawn).not.toHaveBeenCalled();
    expect(authHeader()).toEqual({});
  });

  it('names the holder of the port when the answer that failed the start came from it', async () => {
    setPlatform('darwin');
    healthCapabilities = [];
    const child = makeChild();
    vi.mocked(cp.spawn).mockImplementation((() => {
      setTimeout(() => { healthUp = true; }, 0);
      return child as never;
    }) as never);
    execHandler = (cmd) => (cmd === 'lsof' ? { err: null, stdout: '9911\n' } : { err: new Error('nothing found'), stdout: '' });

    const result = await startServer({ port: PORT, readyTimeoutMs: 5_000 });

    expect(result.ok).toBe(false);
    expect(result.reason).toBe(`Another process (pid 9911) answers on port ${PORT}, so Cowork stopped its own backend.`);
    expect(getServerDiagnostics().lastErrorKind).toBeNull();
  });
});

describe('the connections the credentials travel over', () => {
  afterEach(async () => { if (isServerRunning()) await stopServer(); });

  it('opens a fresh connection for every /health probe', async () => {
    const child = makeChild();
    vi.mocked(cp.spawn).mockImplementation((() => {
      setTimeout(() => { healthUp = true; }, 0);
      return child as never;
    }) as never);

    expect((await startServer({ port: PORT, readyTimeoutMs: 5_000 })).ok).toBe(true);

    const probes = vi.mocked(http.get).mock.calls.map((call) => call[0] as { agent?: unknown });
    expect(probes.length).toBeGreaterThan(0);
    expect(probes.every((opts) => opts.agent === false)).toBe(true);
  });

  it("drops the window's pooled connections after the checks and before the credentials and the hook", async () => {
    const order: string[] = [];
    electronState.closeAllConnections.mockImplementation(async () => { order.push('drop'); });
    setServerStartedHook(async () => { order.push('hook'); });
    const child = makeChild();
    vi.mocked(cp.spawn).mockImplementation((() => {
      setTimeout(() => { healthUp = true; }, 0);
      return child as never;
    }) as never);

    expect((await startServer({ port: PORT, readyTimeoutMs: 5_000 })).ok).toBe(true);

    expect(order).toEqual(['drop', 'hook']);
    expect(vi.mocked(serverOs.judgeListeners).mock.invocationCallOrder[0])
      .toBeLessThan(electronState.closeAllConnections.mock.invocationCallOrder[0]);
    setServerStartedHook(null);
  });

  it("keeps the window's connections when the start is not trusted", async () => {
    osState.listenersOurs = false;
    const child = makeChild();
    vi.mocked(cp.spawn).mockImplementation((() => {
      setTimeout(() => { healthUp = true; }, 0);
      return child as never;
    }) as never);

    expect((await startServer({ port: PORT, readyTimeoutMs: 5_000 })).ok).toBe(false);

    expect(electronState.closeAllConnections).not.toHaveBeenCalled();
  });
});

describe('post-start credential hook', () => {
  // The sidecar holds the MindsHub credential in memory, so every start comes
  // up holding nothing. Before this hook existed only the app-launch path
  // re-pushed, which is how a signed-in user landed on the "Connect a provider
  // to start chatting" card after onboarding restarted the sidecar, after the
  // sidebar's stop/start, and after every over-the-air sidecar update.
  afterEach(async () => {
    setServerStartedHook(null);
    // Unconditional, not a trailing call in each test: the module keeps
    // `serverStarted` across tests, so one failed assertion would leave the
    // next test's start short-circuiting on an already-running server.
    if (isServerRunning()) await stopServer();
  });

  /** Spawn a child that comes up healthy, the way a real start does. */
  function spawnHealthy(): void {
    const child = makeChild();
    vi.mocked(cp.spawn).mockImplementation((() => {
      setTimeout(() => { healthUp = true; }, 0);
      return child as never;
    }) as never);
  }

  it('re-establishes the credential on the start half of a stop/start', async () => {
    const hook = vi.fn().mockResolvedValue(true);
    setServerStartedHook(hook);

    spawnHealthy();
    await startServer({ port: PORT, readyTimeoutMs: 60_000 });
    expect(hook).toHaveBeenCalledTimes(1);

    await stopServer();
    spawnHealthy();
    await startServer({ port: PORT, readyTimeoutMs: 60_000 });

    // The second start is the one that matters: the sidecar that went down took
    // the credential with it.
    expect(hook).toHaveBeenCalledTimes(2);
  });

  it('awaits the hook, so a caller reading /health sees a configured install', async () => {
    /* A caller that reads config_ready as soon as `startServer` resolves sees a
     * push still in flight as unconfigured, which is the bug from the caller's
     * side.
     *
     * The gate is what pins it. Asserting a flag the hook sets would pass
     * against a fire-and-forget call too, because the hook body runs to its
     * first await either way — so that version of this test would go green on
     * the refactor that reintroduces the bug. Entering the hook proves the
     * start itself is done, which leaves the gate as the only thing holding
     * `startServer` open. */
    let entered = false;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    setServerStartedHook(async () => { entered = true; await gate; });

    spawnHealthy();
    const started = startServer({ port: PORT, readyTimeoutMs: 60_000 });
    let resolved = false;
    void started.then(() => { resolved = true; });

    try {
      await vi.waitFor(() => expect(entered).toBe(true));
      await new Promise((resolve) => setImmediate(resolve));
      expect(resolved).toBe(false);
    } finally {
      release();
    }

    await started;
    expect(resolved).toBe(true);
  });

  /* The window reads the sidecar as starting until the hook ends, so a hook
     that runs on past ten seconds gets a line, and one that ended gets none. */
  it('logs a hand-over still running ten seconds after it began, and nothing once it ended', async () => {
    const timers = vi.spyOn(globalThis, 'setTimeout');
    const lines: string[] = [];
    setDiagnosticSink((line) => lines.push(line));
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    let entered = false;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    setServerStartedHook(async () => { entered = true; await gate; });

    spawnHealthy();
    const started = startServer({ port: PORT, readyTimeoutMs: 60_000 });
    try {
      await vi.waitFor(() => expect(entered).toBe(true));
      const slowCheck = timers.mock.calls
        .filter(([callback, ms]) => ms === 10_000 && String(callback).includes('server_hand_over_slow'))
        .map(([callback]) => callback as () => void);
      expect(slowCheck).toHaveLength(1);
      const slowLines = () => lines.map((line) => JSON.parse(line)).filter((line) => line.event === 'server_hand_over_slow');
      slowCheck[0]();
      expect(slowLines()).toEqual([expect.objectContaining({ log_level: 'WARNING', duration_ms: expect.any(Number) })]);

      release();
      await started;
      slowCheck[0]();
      expect(slowLines()).toHaveLength(1);
    } finally {
      release();
      setDiagnosticSink(null);
      timers.mockRestore();
    }
  });

  it('does not hand a credential to a start that failed', async () => {
    const hook = vi.fn();
    setServerStartedHook(hook);

    const child = makeChild();
    vi.mocked(cp.spawn).mockImplementation((() => {
      setTimeout(() => { child.exitCode = 1; child.emit('exit', 1); }, 0);
      return child as never;
    }) as never);

    const result = await startServer({ port: PORT, readyTimeoutMs: 60_000 });

    expect(result.ok).toBe(false);
    expect(hook).not.toHaveBeenCalled();
  });

  it('still reports a successful start when the hand-over throws', async () => {
    // A sidecar that is up is up. The hook reports its own failures; losing the
    // start result would turn a recoverable push failure into a dead backend.
    setServerStartedHook(async () => { throw new Error('loopback refused'); });

    spawnHealthy();
    const result = await startServer({ port: PORT, readyTimeoutMs: 60_000 });

    expect(result.ok).toBe(true);
    expect(isServerRunning()).toBe(true);
  });
});

/*
 * Another OS user's process can take the port while the child is still
 * importing and answer /health before the child tries to bind. The child then
 * loses the bind and exits. Reading that answer as ready would run the started
 * hook, which hands the listener the MindsHub credential, the server's key and
 * the in-app browser's key.
 */
describe('an answer this start cannot tie to its own child', () => {
  afterEach(async () => {
    setServerStartedHook(null);
    if (isServerRunning()) await stopServer();
  });

  /** A child that loses the bind to another listener a few polls in. */
  function spawnLosingBind(): ReturnType<typeof makeChild> {
    const child = makeChild();
    vi.mocked(cp.spawn).mockImplementation((() => {
      setTimeout(() => { healthUp = true; }, 0);
      setTimeout(() => { child.exitCode = 1; child.emit('exit', 1); }, 700);
      return child as never;
    }) as never);
    return child;
  }

  /* A listener this start did not spawn never received the launch's app
   * secret, so it answers without a proof of it, or with a replayed one. */
  it.each<['none' | 'wrong']>([['none'], ['wrong']])('fails the start and runs no hook when the answer carries proof %s', async (proof) => {
    healthProof = proof;
    const hook = vi.fn();
    setServerStartedHook(hook);
    const child = spawnLosingBind();

    const result = await startServer({ port: PORT, readyTimeoutMs: 60_000 });

    expect(result.ok).toBe(false);
    expect(hook).not.toHaveBeenCalled();
    expect(isServerRunning()).toBe(false);
    expect(runningServerPort()).toBeNull();
    expect(authHeader()).toEqual({});
    expect(child.stdin.ended).toBe(true);
  });

  /* A listener that relays the challenge to this start's own child gets a
   * valid proof back. It still isn't the child: it is not in the child's
   * process tree, and on macOS and Linux it runs as another OS user. */
  it('fails the start and runs no hook when a process outside the child tree listens on the port', async () => {
    osState.listenersOurs = false;
    const hook = vi.fn();
    setServerStartedHook(hook);
    spawnLosingBind();

    const result = await startServer({ port: PORT, readyTimeoutMs: 60_000 });

    expect(result.ok).toBe(false);
    expect(result.reason).toBe(`Another process (pid 999) also listens on port ${PORT}, so Cowork stopped its own backend there.`);
    expect(hook).not.toHaveBeenCalled();
    expect(authHeader()).toEqual({});
    expect(serverOs.judgeListeners).toHaveBeenCalledWith(PORT, { rootPid: 4242, provenPid: null });
  });

  it('retries a listener lookup that cannot answer, then fails the start naming the tool', async () => {
    osState.listenerVerdict = { verdict: 'unknown', tool: 'PowerShell' };
    const hook = vi.fn();
    setServerStartedHook(hook);
    vi.mocked(cp.spawn).mockImplementation((() => {
      setTimeout(() => { healthUp = true; }, 0);
      return makeChild() as never;
    }) as never);

    const result = await startServer({ port: PORT, readyTimeoutMs: 60_000 });

    expect(result.ok).toBe(false);
    expect(result.reason).toBe(`Cowork could not check which process listens on port ${PORT} (PowerShell did not answer), so it stopped its own backend.`);
    expect(serverOs.judgeListeners).toHaveBeenCalledTimes(3);
    expect(hook).not.toHaveBeenCalled();
  });

  it('checks the listeners against the pid a server binds into its proof', async () => {
    healthPid = 5151;
    spawnLosingBind();

    const result = await startServer({ port: PORT, readyTimeoutMs: 60_000 });

    expect(result.ok).toBe(true);
    expect(serverOs.judgeListeners).toHaveBeenCalledWith(PORT, { rootPid: 4242, provenPid: 5151 });
  });

  it('falls back to the process tree when the pid proof does not match', async () => {
    healthPid = 5151;
    healthPidProof = 'wrong';
    spawnLosingBind();

    const result = await startServer({ port: PORT, readyTimeoutMs: 60_000 });

    expect(result.ok).toBe(true);
    expect(serverOs.judgeListeners).toHaveBeenCalledWith(PORT, { rootPid: 4242, provenPid: null });
  });

  it('calls the start too old at once on an answer with no coding capability, and runs no hook', async () => {
    const hook = vi.fn();
    setServerStartedHook(hook);
    healthCapabilities = [];
    spawnLosingBind();

    const result = await startServer({ port: PORT, readyTimeoutMs: 60_000 });

    expect(result.ok).toBe(false);
    expect(getServerDiagnostics().lastErrorKind).toBe('incompatible');
    expect(hook).not.toHaveBeenCalled();
  });
});

describe('the owner value', () => {
  afterEach(async () => {
    vi.unstubAllEnvs();
    if (isServerRunning()) await stopServer();
  });

  it('is never stamped, and an inherited OWNER or COWORK_SERVER_OWNER stays out of the server environment', async () => {
    vi.stubEnv('OWNER', 'from-the-shell');
    vi.stubEnv('COWORK_SERVER_OWNER', 'from-the-shell-too');
    const child = makeChild();
    vi.mocked(cp.spawn).mockImplementation((() => {
      setTimeout(() => { healthUp = true; }, 0);
      return child as never;
    }) as never);

    const result = await startServer({ port: PORT, readyTimeoutMs: 60_000 });

    expect(result.ok).toBe(true);
    const env = (vi.mocked(cp.spawn).mock.calls.at(-1)?.[2] as cp.SpawnOptions).env ?? {};
    // Empty, so it outranks an OWNER line in a .env file the server reads.
    expect(env.OWNER).toBe('');
    expect(env).not.toHaveProperty('COWORK_SERVER_OWNER');
    vi.mocked(process.kill).mockImplementation(((pid: number, signal?: string) => {
      signals.push([pid, String(signal)]);
      child.exitCode = 0;
      setTimeout(() => child.emit('exit', 0), 0);
      return true;
    }) as never);
  });
});

describe('runningServerPort', () => {
  afterEach(async () => {
    if (isServerRunning()) await stopServer();
  });

  it('is null while a start is pending, the port once the start succeeds, and null after a stop', async () => {
    const child = makeChild();
    let comeUp: () => void = () => {};
    vi.mocked(cp.spawn).mockImplementation((() => {
      comeUp = () => { healthUp = true; };
      return child as never;
    }) as never);

    const started = startServer({ port: PORT, readyTimeoutMs: 60_000 });
    try {
      await vi.waitFor(() => expect(cp.spawn).toHaveBeenCalled());
      expect(isServerStarting()).toBe(true);
      expect(runningServerPort()).toBeNull();
    } finally {
      // A start left pending would hold up every later test.
      comeUp();
    }
    expect((await started).ok).toBe(true);
    expect(runningServerPort()).toBe(PORT);

    await stopServer();
    expect(runningServerPort()).toBeNull();
  });
});

describe('the sidecar account root', () => {
  afterEach(async () => {
    if (isServerRunning()) await stopServer();
  });

  /** Spawn a child that comes up healthy, the way a real start does. */
  function spawnHealthy(): ReturnType<typeof makeChild> {
    const child = makeChild();
    vi.mocked(cp.spawn).mockImplementation((() => {
      setTimeout(() => { healthUp = true; }, 0);
      return child as never;
    }) as never);
    return child;
  }

  it('hands a sidecar it moves to another root a new bearer token, and sends that one from then on', async () => {
    /* The token is main-process module state, so the renderer reload that
       follows a root change does not touch it. The move is a new launch, and
       every request after it must carry the token that launch was handed. */
    accountState.root = null;
    const first = spawnHealthy();
    await startServer({ port: PORT, readyTimeoutMs: 60_000 });
    expect(getServerAuthToken()).toBe(handoffOf(first).auth_token);

    accountState.root = 'accounts/second-account';
    const moved = spawnHealthy();
    await ensureSidecarOnCurrentAccountRoot();

    expect(handoffOf(first).minds_api_origin).toBe('https://gateway.example.test:8443');
    expect(handoffOf(moved).minds_api_origin).toBe(handoffOf(first).minds_api_origin);
    expect(getServerAuthToken()).toBe(handoffOf(moved).auth_token);
    expect(getServerAuthToken()).not.toBe(handoffOf(first).auth_token);
    expect(sidecarIsOnCurrentStores()).toBe(true);
  });

  it('sends the token the first start handed over, and never one from the dotenv', async () => {
    /* The fresh-install shape. Nothing is sent before a start, and the
       dotenv's COWORK_AUTH_TOKEN, which earlier servers wrote, is never read. */
    accountState.root = null;
    envState.authToken = 'ab'.repeat(32);
    expect(getServerAuthToken()).toBeNull();

    const child = spawnHealthy();
    await startServer({ port: PORT, readyTimeoutMs: 60_000 });

    expect(getServerAuthToken()).toBe(handoffOf(child).auth_token);
    expect(getServerAuthToken()).not.toBe('ab'.repeat(32));
  });

  it('sends no token between a stop and the next start, and the new launch\'s after it', async () => {
    /* A sign-in whose sidecar is not running starts one on the new account's
       root rather than moving one. */
    accountState.root = null;
    const first = spawnHealthy();
    await startServer({ port: PORT, readyTimeoutMs: 60_000 });

    await stopServer();
    expect(getServerAuthToken()).toBeNull();
    expect(getWindowProof()).toBeNull();
    expect(authHeader()).toEqual({});

    accountState.root = 'accounts/second-account';
    const second = spawnHealthy();
    await startServer({ port: PORT, readyTimeoutMs: 60_000 });

    expect(getServerAuthToken()).toBe(handoffOf(second).auth_token);
    expect(getWindowProof()).toBe(handoffOf(second).window_proof);
    expect(handoffOf(second).auth_token).not.toBe(handoffOf(first).auth_token);
    expect(handoffOf(second).window_proof).not.toBe(handoffOf(first).window_proof);
  });

  it('ends the hosted agents once, keeping their rows, before it stops the sidecar it moves to another root', async () => {
    /* A sign-in to another account moves the sidecar here, before
       commitMindsSignIn sees the move, so the stop has to run here too. */
    accountState.root = null;
    spawnHealthy();
    await startServer({ port: PORT, readyTimeoutMs: 60_000 });
    const runningAtStop: boolean[] = [];
    const hook = vi.fn(async () => { runningAtStop.push(isServerRunning()); });
    setServerStoreMoveHook(hook);
    try {
      await ensureSidecarOnCurrentAccountRoot();
      expect(hook).not.toHaveBeenCalled();

      accountState.root = 'accounts/second-account';
      spawnHealthy();
      await expect(ensureSidecarOnCurrentAccountRoot()).resolves.toBe(true);
      expect(hook).toHaveBeenCalledOnce();
      expect(runningAtStop).toEqual([true]);
    } finally {
      setServerStoreMoveHook(null);
    }
  });

  it('moves the sidecar even when the hook that ends the hosted agents fails', async () => {
    accountState.root = null;
    spawnHealthy();
    await startServer({ port: PORT, readyTimeoutMs: 60_000 });
    setServerStoreMoveHook(async () => { throw new Error('stop failed'); });
    try {
      accountState.root = 'accounts/second-account';
      const moved = spawnHealthy();
      await expect(ensureSidecarOnCurrentAccountRoot()).resolves.toBe(true);
      expect(getServerAuthToken()).toBe(handoffOf(moved).auth_token);
    } finally {
      setServerStoreMoveHook(null);
    }
  });

  it('leaves a running sidecar and its token alone when the root has not moved', async () => {
    accountState.root = 'accounts/second-account';
    const child = spawnHealthy();
    await startServer({ port: PORT, readyTimeoutMs: 60_000 });

    // A restart here would kill a live turn for nothing.
    vi.mocked(cp.spawn).mockImplementation((() => {
      throw new Error('the sidecar must not be restarted when the root is unchanged');
    }) as never);

    await expect(ensureSidecarOnCurrentAccountRoot()).resolves.toBe(true);
    expect(getServerAuthToken()).toBe(handoffOf(child).auth_token);
  });

  it('names the account data root a sidecar starts and runs on until it stops, even after the record moves', async () => {
    const SECOND = '/tmp/cowork-test-home/accounts/second-account';
    accountState.root = 'second-account';
    accountState.dataRoot = SECOND;
    const child = makeChild();
    let comeUp: () => void = () => {};
    vi.mocked(cp.spawn).mockImplementation((() => {
      comeUp = () => { healthUp = true; };
      return child as never;
    }) as never);
    expect(activeAccountDataRoot()).toBeNull();

    const started = startServer({ port: PORT, readyTimeoutMs: 60_000 });
    try {
      await vi.waitFor(() => expect(cp.spawn).toHaveBeenCalled());
      expect(activeAccountDataRoot()).toBe(SECOND);
    } finally {
      // A start left pending would hold up every later test.
      comeUp();
    }
    expect((await started).ok).toBe(true);
    // A sign-in records another account; the sidecar still serves this one.
    accountState.root = 'third-account';
    accountState.dataRoot = '/tmp/cowork-test-home/accounts/third-account';
    expect(activeAccountDataRoot()).toBe(SECOND);

    await stopServer();
    expect(activeAccountDataRoot()).toBeNull();
  });

  it('says whether a start in flight is on this account\'s roots, and only during the start', async () => {
    const SECOND = '/tmp/cowork-test-home/accounts/second-account';
    accountState.root = 'second-account';
    accountState.dataRoot = SECOND;
    const child = makeChild();
    let comeUp: () => void = () => {};
    vi.mocked(cp.spawn).mockImplementation((() => {
      comeUp = () => { healthUp = true; };
      return child as never;
    }) as never);
    expect(sidecarIsStartingOnCurrentStores()).toBe(false);

    const started = startServer({ port: PORT, readyTimeoutMs: 60_000 });
    try {
      await vi.waitFor(() => expect(cp.spawn).toHaveBeenCalled());
      expect(sidecarIsStartingOnCurrentStores()).toBe(true);
      // A sign-in records another account while the start is still coming up.
      accountState.root = 'third-account';
      accountState.dataRoot = '/tmp/cowork-test-home/accounts/third-account';
      expect(sidecarIsStartingOnCurrentStores()).toBe(false);
      accountState.root = 'second-account';
      accountState.dataRoot = SECOND;
      // An organization switch keeps the account but moves the stores.
      accountState.orgStoreRoot = `${SECOND}/orgs/org-b`;
      expect(sidecarIsStartingOnCurrentStores()).toBe(false);
      accountState.orgStoreRoot = null;
      expect(sidecarIsStartingOnCurrentStores()).toBe(true);
    } finally {
      // A start left pending would hold up every later test.
      comeUp();
    }
    expect((await started).ok).toBe(true);
    expect(sidecarIsStartingOnCurrentStores()).toBe(false);
  });
});

// An organization switch keeps the same ACCOUNT, so nothing comparing account
// ids can see it. The store root is what changes, and these cover that the
// restart decision reads it and that the overrides reach the spawned process.
describe('the sidecar organization stores', () => {
  afterEach(async () => {
    if (isServerRunning()) await stopServer();
  });

  function spawnHealthy(): void {
    const child = makeChild();
    vi.mocked(cp.spawn).mockImplementation((() => {
      setTimeout(() => { healthUp = true; }, 0);
      return child as never;
    }) as never);
  }

  const spawnedEnv = (): Record<string, string> =>
    (vi.mocked(cp.spawn).mock.calls.at(-1)?.[2] as { env: Record<string, string> }).env;

  it('names this process’s quarantine bucket to every sidecar it spawns, in place of an inherited value', async () => {
    const bucket = path.basename(accountData.accountDataHome('/tmp/cowork-test-home', { kind: 'unresolved' }));
    expect(bucket).toMatch(/^_unresolved-[0-9a-f]{8}$/);
    vi.stubEnv(PROCESS_QUARANTINE_BUCKET_ENV, '_unresolved-inherited');
    try {
      spawnHealthy();
      expect((await startServer({ port: PORT, readyTimeoutMs: 60_000 })).ok).toBe(true);
      expect(spawnedEnv()[PROCESS_QUARANTINE_BUCKET_ENV]).toBe(bucket);

      await stopServer();
      accountState.orgStoreRoot = '/root/orgs/org-b';
      accountState.orgEnv = { DATABASE_URI: 'sqlite:////root/orgs/org-b/cowork.db' };
      spawnHealthy();
      expect((await startServer({ port: PORT, readyTimeoutMs: 60_000 })).ok).toBe(true);
      expect(spawnedEnv()[PROCESS_QUARANTINE_BUCKET_ENV]).toBe(bucket);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('hands the organization store overrides to the spawned sidecar', async () => {
    accountState.orgStoreRoot = '/root/orgs/org-b';
    accountState.orgEnv = {
      DATABASE_URI: 'sqlite:////root/orgs/org-b/cowork.db',
      COWORK_CODING_DIR: '/root/orgs/org-b/coding',
    };
    spawnHealthy();
    await startServer({ port: PORT, readyTimeoutMs: 60_000 });

    expect(spawnedEnv().DATABASE_URI).toBe('sqlite:////root/orgs/org-b/cowork.db');
    expect(spawnedEnv().COWORK_CODING_DIR).toBe('/root/orgs/org-b/coding');
  });

  it.each([
    ['sign-in', { kind: 'unknown' }, '', { kind: 'signed-in', accountId: 'owner-a' }, 'owner-a'],
    ['switch', { kind: 'signed-in', accountId: 'owner-a' }, 'owner-a', { kind: 'signed-in', accountId: 'owner-b' }, 'owner-b'],
    ['sign-out', { kind: 'signed-in', accountId: 'owner-b' }, 'owner-b', { kind: 'signed-out', lastAccountId: 'owner-b' }, ''],
  ] as const)('restarts on %s on the same store and replaces the inherited Factory owner', async (_change, from, before, to, after) => {
    const readAccount = vi.spyOn(accountData, 'readActiveAccount').mockReturnValue(from);
    vi.stubEnv('COWORK_FACTORY_OWNER_USER_ID', 'inherited-owner');
    try {
      vi.mocked(factorySessionAccountId).mockReturnValue(before || null);
      spawnHealthy();
      expect((await startServer({ port: PORT, readyTimeoutMs: 60_000 })).ok).toBe(true);
      expect(spawnedEnv().COWORK_FACTORY_OWNER_USER_ID).toBe(before);
      const initialScope = factoryEditScope();

      readAccount.mockReturnValue(to);
      vi.mocked(factorySessionAccountId).mockReturnValue(after || null);
      if (initialScope) expect(canEditFactoryStore(initialScope)).toBe(false);
      expect(sidecarIsOnCurrentStores()).toBe(false);
      spawnHealthy();
      expect(await ensureSidecarOnCurrentAccountRoot()).toBe(true);
      expect(spawnedEnv().COWORK_FACTORY_OWNER_USER_ID).toBe(after);
      expect(sidecarIsOnCurrentStores()).toBe(true);
    } finally {
      readAccount.mockRestore();
      vi.mocked(factorySessionAccountId).mockReturnValue(null);
      vi.unstubAllEnvs();
    }
  });

  it.each([null, 'other-account'])('keeps the remembered store with no matching login (%s)', async (sessionId) => {
    const readAccount = vi.spyOn(accountData, 'readActiveAccount').mockReturnValue({ kind: 'signed-in', accountId: 'owner' });
    try {
      vi.mocked(factorySessionAccountId).mockReturnValue(sessionId);
      spawnHealthy();
      expect((await startServer({ port: PORT })).ok).toBe(true);
      expect(spawnedEnv().COWORK_FACTORY_OWNER_USER_ID).toBe('');
      expect(factoryEditScope()).toBeNull();
    } finally {
      readAccount.mockRestore();
      vi.mocked(factorySessionAccountId).mockReturnValue(null);
    }
  });

  it('leaves the Factory owner empty when the signed-in account cannot be resolved', async () => {
    const readAccount = vi.spyOn(accountData, 'readActiveAccount').mockReturnValue({ kind: 'unresolved' });
    try {
      spawnHealthy();
      expect((await startServer({ port: PORT, readyTimeoutMs: 60_000 })).ok).toBe(true);
      expect(spawnedEnv().COWORK_FACTORY_OWNER_USER_ID).toBe('');
    } finally {
      readAccount.mockRestore();
    }
  });

  it('binds an unidentified launch after refresh and keeps a queued edit in its original organization', async () => {
    const readAccount = vi.spyOn(accountData, 'readActiveAccount').mockReturnValue({ kind: 'signed-in', accountId: 'owner' });
    try {
      spawnHealthy();
      expect((await startServer({ port: PORT })).ok).toBe(true);
      expect(spawnedEnv().COWORK_FACTORY_OWNER_USER_ID).toBe('');
      vi.mocked(factorySessionAccountId).mockReturnValue('owner');
      const original = { owner: 'owner', orgId: null, storeRoot: accountState.dataRoot };
      expect(factoryEditScope()).toEqual(original);
      accountState.orgStoreRoot = '/root/orgs/org-b';
      spawnHealthy();
      await restoreFactoryOwnerAfterRefresh();
      const destination = { owner: 'owner', orgId: 'org-b', storeRoot: accountState.orgStoreRoot };
      expect(canEditFactoryStore(destination)).toBe(true);
      expect(canEditFactoryStore(original)).toBe(false);
      expect(canEditFactoryStore({ ...destination, orgId: 'previous-org' })).toBe(false);
      expect(spawnedEnv().COWORK_FACTORY_OWNER_USER_ID).toBe('owner');
    } finally {
      readAccount.mockRestore();
      vi.mocked(factorySessionAccountId).mockReturnValue(null);
    }
  });

  it('recovers a login that refreshes while the unidentified sidecar is starting', async () => {
    const readAccount = vi.spyOn(accountData, 'readActiveAccount').mockReturnValue({ kind: 'signed-in', accountId: 'owner' });
    try {
      const child = makeChild();
      vi.mocked(cp.spawn).mockReturnValueOnce(child as never);
      const starting = startServer({ port: PORT, readyTimeoutMs: 60_000 });
      await vi.waitFor(() => expect(cp.spawn).toHaveBeenCalled());
      expect(spawnedEnv().COWORK_FACTORY_OWNER_USER_ID).toBe('');
      vi.mocked(factorySessionAccountId).mockReturnValue('owner');
      const restored = restoreFactoryOwnerAfterRefresh();
      spawnHealthy();
      healthUp = true;
      expect((await starting).ok).toBe(true);
      await restored;
      expect(canEditFactoryStore({ owner: 'owner', orgId: null, storeRoot: accountState.dataRoot })).toBe(true);
      expect(spawnedEnv().COWORK_FACTORY_OWNER_USER_ID).toBe('owner');
    } finally {
      readAccount.mockRestore();
      vi.mocked(factorySessionAccountId).mockReturnValue(null);
    }
  });

  it('remembers the organization it was started on, not a later record', async () => {
    accountState.orgStoreRoot = '/root/orgs/org-b';
    spawnHealthy();
    await startServer({ port: PORT, readyTimeoutMs: 60_000 });
    expect(getRunningSidecarOrgId()).toBe('org-b');

    // A refresh after a switch on another device rewrites the record first.
    accountState.orgStoreRoot = null;
    expect(getRunningSidecarOrgId()).toBe('org-b');

    await stopServer();
    expect(getRunningSidecarOrgId()).toBeNull();
  });

  it('knows the organization while the sidecar is still starting', async () => {
    accountState.orgStoreRoot = '/root/orgs/org-b';
    const child = makeChild();
    vi.mocked(cp.spawn).mockImplementation((() => child) as never);
    const starting = startServer({ port: PORT, readyTimeoutMs: 60_000 });
    await vi.waitFor(() => expect(cp.spawn).toHaveBeenCalled());

    expect(getRunningSidecarOrgId()).toBe('org-b');

    healthUp = true;
    await starting;
  });

  it('picks up the org that claims its stores after starting with none', async () => {
    // A fresh install opens signed out, then the sign-in claims the same stores,
    // so nothing restarts the sidecar.
    spawnHealthy();
    await startServer({ port: PORT, readyTimeoutMs: 60_000 });
    expect(getRunningSidecarOrgId()).toBeNull();

    accountState.orgClaim = 'org-a';
    expect(getRunningSidecarOrgId()).toBe('org-a');

    await stopServer();
    expect(getRunningSidecarOrgId()).toBeNull();
  });

  it('forgets the organization when the sidecar crashes', async () => {
    accountState.orgStoreRoot = '/root/orgs/org-b';
    const child = makeChild();
    vi.mocked(cp.spawn).mockImplementation((() => {
      setTimeout(() => { healthUp = true; }, 0);
      return child as never;
    }) as never);
    await startServer({ port: PORT, readyTimeoutMs: 60_000 });
    expect(getRunningSidecarOrgId()).toBe('org-b');

    child.emit('exit', 1);

    expect(getRunningSidecarOrgId()).toBeNull();
  });

  it('a replaced child that exits late leaves its replacement running', async () => {
    accountState.orgStoreRoot = '/root/orgs/org-a';
    const old = makeChild();
    vi.mocked(cp.spawn).mockImplementation((() => {
      setTimeout(() => { healthUp = true; }, 0);
      return old as never;
    }) as never);
    await startServer({ port: PORT, readyTimeoutMs: 60_000 });

    // The old child ignores both signals, so the stop gives up on it and clears the slot.
    vi.useFakeTimers({ toFake: ['setTimeout'] });
    try {
      const stopping = stopServer();
      await vi.advanceTimersByTimeAsync(SERVER_STOP_CEILING_MS);
      await stopping;
    } finally {
      vi.useRealTimers();
    }

    accountState.orgStoreRoot = '/root/orgs/org-b';
    const replacement = makeChild();
    vi.mocked(cp.spawn).mockImplementation((() => {
      setTimeout(() => { healthUp = true; }, 0);
      return replacement as never;
    }) as never);
    await startServer({ port: PORT, readyTimeoutMs: 60_000 });

    old.emit('exit', null, 'SIGKILL');

    expect(isServerRunning()).toBe(true);
    expect(getRunningSidecarOrgId()).toBe('org-b');
  });

  it('a stopped child that exits late while its replacement starts is not a crash', async () => {
    const old = makeChild();
    vi.mocked(cp.spawn).mockImplementation((() => {
      setTimeout(() => { healthUp = true; }, 0);
      return old as never;
    }) as never);
    await startServer({ port: PORT, readyTimeoutMs: 60_000 });

    // The old child ignores both signals, so the stop gives up on it and clears the slot.
    vi.useFakeTimers({ toFake: ['setTimeout'] });
    try {
      const stopping = stopServer();
      await vi.advanceTimersByTimeAsync(SERVER_STOP_CEILING_MS);
      await stopping;
    } finally {
      vi.useRealTimers();
    }

    const output = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const replacement = makeChild();
      vi.mocked(cp.spawn).mockImplementation((() => {
        // The new start has already reset the stop intent and holds no child yet.
        old.emit('exit', null, 'SIGKILL');
        // Not read as a crash: the new start's own state stands.
        expect(getServerDiagnostics().lastStopIntentional).not.toBe(false);
        setTimeout(() => { healthUp = true; }, 0);
        return replacement as never;
      }) as never);
      await startServer({ port: PORT, readyTimeoutMs: 60_000 });

      const logged = output.mock.calls.map((call) => String(call[0]));
      expect(logged.some((line) => line.includes('backend_exited'))).toBe(false);
      expect(isServerRunning()).toBe(true);
    } finally {
      output.mockRestore();
    }
  });

  it('a stopped child that exits late after its replacement crashed leaves the crash on record', async () => {
    const old = makeChild();
    vi.mocked(cp.spawn).mockImplementation((() => {
      setTimeout(() => { healthUp = true; }, 0);
      return old as never;
    }) as never);
    await startServer({ port: PORT, readyTimeoutMs: 60_000 });

    // The old child ignores both signals, so the stop gives up on it and clears the slot.
    vi.useFakeTimers({ toFake: ['setTimeout'] });
    try {
      const stopping = stopServer();
      await vi.advanceTimersByTimeAsync(SERVER_STOP_CEILING_MS);
      await stopping;
    } finally {
      vi.useRealTimers();
    }

    const output = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const replacement = makeChild();
      vi.mocked(cp.spawn).mockImplementation((() => {
        setTimeout(() => { healthUp = true; }, 0);
        return replacement as never;
      }) as never);
      await startServer({ port: PORT, readyTimeoutMs: 60_000 });

      replacement.emit('exit', 3, null);
      old.emit('exit', null, 'SIGKILL');

      expect(getServerDiagnostics().lastStopIntentional).toBe(false);
      expect(getServerDiagnostics().lastExitCode).toBe(3);
      expect(isServerRunning()).toBe(false);
    } finally {
      output.mockRestore();
    }
  });

  it('names the auth it signs in against, so a PR environment mints its own keys', async () => {
    spawnHealthy();
    await startServer({ port: PORT, readyTimeoutMs: 60_000 });

    expect(spawnedEnv().COWORK_MINDS_AUTH_ORIGIN).toBe('https://auth-pr-example-1.dev.mindshub.ai');
  });

  it('has the sidecar revoke its turn keys before an organization switch restarts it', async () => {
    spawnHealthy();
    await startServer({ port: PORT, readyTimeoutMs: 60_000 });
    vi.mocked(fetch).mockClear();

    accountState.orgStoreRoot = '/root/orgs/org-b';
    spawnHealthy();
    await expect(ensureSidecarOnCurrentAccountRoot()).resolves.toBe(true);

    expect(vi.mocked(fetch)).toHaveBeenCalledWith(
      `http://127.0.0.1:${PORT}/api/v1/runtime-credential/minds/prepare-shutdown`,
      expect.objectContaining({ method: 'POST' }),
    );
  });

  it('reads as foreign after an organization switch, so it is restarted', async () => {
    // The regression that matters: the account never changes across a switch,
    // so an account-id comparison reads as unchanged and the sidecar is left
    // serving the previous organization's database.
    spawnHealthy();
    await startServer({ port: PORT, readyTimeoutMs: 60_000 });
    expect(sidecarIsOnCurrentStores()).toBe(true);

    accountState.orgStoreRoot = '/root/orgs/org-b';
    expect(sidecarIsOnCurrentStores()).toBe(false);
  });

  it('moves the sidecar when the organization changed', async () => {
    spawnHealthy();
    await startServer({ port: PORT, readyTimeoutMs: 60_000 });

    accountState.orgStoreRoot = '/root/orgs/org-b';
    accountState.orgEnv = { DATABASE_URI: 'sqlite:////root/orgs/org-b/cowork.db' };
    spawnHealthy();
    await expect(ensureSidecarOnCurrentAccountRoot()).resolves.toBe(true);

    expect(spawnedEnv().DATABASE_URI).toBe('sqlite:////root/orgs/org-b/cowork.db');
  });
});

describe('the Slack connector switch', () => {
  afterEach(async () => {
    envState.kind = 'prod';
    if (isServerRunning()) await stopServer();
  });

  async function spawnedEnvFor(kind: string): Promise<Record<string, string>> {
    envState.kind = kind;
    const child = makeChild();
    vi.mocked(cp.spawn).mockImplementation((() => {
      setTimeout(() => { healthUp = true; }, 0);
      return child as never;
    }) as never);
    await startServer({ port: PORT, readyTimeoutMs: 60_000 });
    return (vi.mocked(cp.spawn).mock.calls.at(-1)?.[2] as { env: Record<string, string> }).env;
  }

  it.each(['stable', 'preview', 'prod', 'dev'])('is left unset for a %s build', async (kind) => {
    expect(await spawnedEnvFor(kind)).not.toHaveProperty('SLACK_CONNECTOR_ENABLED');
  });
});

describe('the app a page check loads', () => {
  afterEach(async () => {
    vi.unstubAllEnvs();
    (app as { isPackaged: boolean }).isPackaged = true;
    if (isServerRunning()) await stopServer();
  });

  it.each([
    { packaged: false, expected: path.join(__dirname, 'index.js') },
    { packaged: true, expected: '' },
  ])('is this app in a run from source, and never an inherited name (packaged: $packaged)', async ({ packaged, expected }) => {
    vi.stubEnv('ANTON_HTML_LINT_APP', '--proxy-server=proxy.example.test:1');
    (app as { isPackaged: boolean }).isPackaged = packaged;
    const child = makeChild();
    vi.mocked(cp.spawn).mockImplementation((() => {
      setTimeout(() => { healthUp = true; }, 0);
      return child as never;
    }) as never);
    await startServer({ port: PORT, readyTimeoutMs: 60_000 });
    const { env } = vi.mocked(cp.spawn).mock.calls.at(-1)?.[2] as { env: Record<string, string> };
    expect(env.ANTON_HTML_LINT_APP).toBe(expected);
  });
});

describe('the desktop sandbox switch', () => {
  const realPlatform = process.platform;
  const setPlatform = (value: string) => Object.defineProperty(process, 'platform', { value });

  afterEach(async () => {
    envState.kind = 'prod';
    setPlatform(realPlatform);
    delete process.env.COWORK_DESKTOP_SANDBOX;
    if (isServerRunning()) await stopServer();
  });

  async function spawnedEnvFor(kind: string, platform: string): Promise<Record<string, string>> {
    envState.kind = kind;
    setPlatform(platform);
    const child = makeChild();
    vi.mocked(cp.spawn).mockImplementation((() => {
      setTimeout(() => { healthUp = true; }, 0);
      return child as never;
    }) as never);
    await startServer({ port: PORT, readyTimeoutMs: 60_000 });
    return (vi.mocked(cp.spawn).mock.calls.at(-1)?.[2] as { env: Record<string, string> }).env;
  }

  it.each(['prod', 'stable', 'preview', 'dev'])('is on for a %s build on macOS', async (kind) => {
    expect((await spawnedEnvFor(kind, 'darwin')).COWORK_DESKTOP_SANDBOX).toBe('on');
  });

  it.each(['prod', 'stable', 'preview', 'dev'])('is on for a %s build on Windows', async (kind) => {
    expect((await spawnedEnvFor(kind, 'win32')).COWORK_DESKTOP_SANDBOX).toBe('on');
  });

  it.each(['linux'])('is left unset on %s', async (platform) => {
    expect(await spawnedEnvFor('stable', platform)).not.toHaveProperty('COWORK_DESKTOP_SANDBOX');
  });

  it.each([
    ['prod', 'darwin'],
    ['stable', 'darwin'],
    ['prod', 'win32'],
  ])('stays off for a %s build on %s launched with COWORK_DESKTOP_SANDBOX=off', async (kind, platform) => {
    process.env.COWORK_DESKTOP_SANDBOX = 'off';
    expect((await spawnedEnvFor(kind, platform)).COWORK_DESKTOP_SANDBOX).toBe('off');
  });
});

describe('the sidecar analytics destination', () => {
  afterEach(async () => {
    envState.kind = 'prod';
    if (isServerRunning()) await stopServer();
  });

  function spawnHealthy(): void {
    const child = makeChild();
    vi.mocked(cp.spawn).mockImplementation((() => {
      setTimeout(() => { healthUp = true; }, 0);
      return child as never;
    }) as never);
  }

  const spawnedEnv = (): Record<string, string> =>
    (vi.mocked(cp.spawn).mock.calls.at(-1)?.[2] as { env: Record<string, string> }).env;

  it('points a staging build\'s anton at the non-production project', async () => {
    envState.kind = 'stable';
    spawnHealthy();
    await startServer({ port: PORT, readyTimeoutMs: 60_000 });

    expect(spawnedEnv().ANTON_POSTHOG_KEY).toBe(NON_PROD_POSTHOG_KEY);
    expect(spawnedEnv().ANTON_DEPLOYMENT_ENV).toBe('staging');
  });

  it('keeps an opt-out written in a dotenv file anton reads', async () => {
    // anton ranks the process environment above its dotenv files, so a key
    // injected here would override this empty one and switch PostHog back on.
    const dotenv = path.join(os.homedir(), '.cowork', '.env');
    const exists = vi.mocked(fs.existsSync).getMockImplementation();
    const read = vi.mocked(fs.readFileSync).getMockImplementation();
    vi.mocked(fs.existsSync).mockImplementation((p) => p === dotenv || (exists ? exists(p) : false));
    vi.mocked(fs.readFileSync).mockImplementation(((p: fs.PathOrFileDescriptor, ...rest: unknown[]) =>
      p === dotenv ? 'ANTON_POSTHOG_KEY=\n' : (read ? (read as (...a: unknown[]) => unknown)(p, ...rest) : 'owner-token\n')) as never);
    envState.kind = 'stable';
    spawnHealthy();
    await startServer({ port: PORT, readyTimeoutMs: 60_000 });

    expect(spawnedEnv()).not.toHaveProperty('ANTON_POSTHOG_KEY');
    expect(spawnedEnv().ANTON_DEPLOYMENT_ENV).toBe('staging');
  });

  it('leaves a prod build on anton\'s own default, labelled prod', async () => {
    spawnHealthy();
    await startServer({ port: PORT, readyTimeoutMs: 60_000 });

    expect(spawnedEnv().ANTON_POSTHOG_KEY).toBeUndefined();
    expect(spawnedEnv().ANTON_DEPLOYMENT_ENV).toBe('prod');
  });

  // The Settings switch is written to the account dotenv and read at each start.
  it('turns anton\'s usage events off when the person switched them off, above an inherited value', async () => {
    vi.stubEnv('ANTON_ANALYTICS_ENABLED', 'true');
    envState.accountVars = { COWORK_USAGE_EVENTS: 'false' };
    try {
      spawnHealthy();
      await startServer({ port: PORT, readyTimeoutMs: 60_000 });

      expect(spawnedEnv().ANTON_ANALYTICS_ENABLED).toBe('false');
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('leaves anton\'s usage events as the environment has them while the switch is on, the default', async () => {
    spawnHealthy();
    await startServer({ port: PORT, readyTimeoutMs: 60_000 });

    expect(spawnedEnv().ANTON_ANALYTICS_ENABLED).toBe(process.env.ANTON_ANALYTICS_ENABLED);
  });
});

/* cowork-server reads these four settings from its environment before any
   .env file, and code the agent runs can write .env. The spawn environment
   carries the local values whatever this app inherited. */
describe('the security settings in the sidecar launch environment', () => {
  afterEach(async () => {
    vi.unstubAllEnvs();
    if (isServerRunning()) await stopServer();
  });

  function spawnHealthy(): void {
    const child = makeChild();
    vi.mocked(cp.spawn).mockImplementation((() => {
      setTimeout(() => { healthUp = true; }, 0);
      return child as never;
    }) as never);
  }

  const spawnedEnv = (): Record<string, string> =>
    (vi.mocked(cp.spawn).mock.calls.at(-1)?.[2] as { env: Record<string, string> }).env;

  /* Inherited values that would turn auth off, select the cloud tenancy,
     trust client identity headers and allow a foreign origin. */
  function inheritHostileSwitches(): void {
    vi.stubEnv('COWORK_REQUIRE_AUTH', 'false');
    vi.stubEnv('COWORK_TENANCY_MODE', 'org');
    vi.stubEnv('COWORK_TRUST_IDENTITY_HEADERS', 'true');
    vi.stubEnv('COWORK_ALLOWED_ORIGINS', '["https://example.com"]');
  }

  /* The per-user port band, derived here independently of the code under test. */
  const bandPort = (suffix: string): number => {
    const { uid } = os.userInfo();
    const user = uid >= 0 ? `uid:${uid}` : `home:${os.homedir()}`;
    return 26866 + (crypto.createHash('sha256').update(`${user}${suffix}`).digest().readUInt16BE(0) % 2000);
  };

  it('prefers the per-user port for the API in a packaged run', async () => {
    vi.stubEnv('COWORK_SERVER_PORT', undefined);
    vi.stubEnv('ANTON_SERVER_PORT', undefined);

    expect(await resolveServerPort()).toBe(bandPort(''));
  });

  it('gives the server the same preview port on every packaged start, apart from the API port', async () => {
    const ports: string[] = [];
    for (let launch = 0; launch < 2; launch += 1) {
      spawnHealthy();
      expect((await startServer({ port: PORT, readyTimeoutMs: 5_000 })).ok).toBe(true);
      ports.push(spawnedEnv().COWORK_PREVIEW_PORT);
      await stopServer();
      healthUp = false;
    }

    expect(ports).toEqual([String(bandPort('|preview')), String(bandPort('|preview'))]);
  });

  it('lets the server pick the preview port in an unpackaged run', async () => {
    (app as { isPackaged: boolean }).isPackaged = false;
    try {
      spawnHealthy();
      expect((await startServer({ port: PORT, readyTimeoutMs: 5_000 })).ok).toBe(true);
      expect(spawnedEnv().COWORK_PREVIEW_PORT).toBe('0');
    } finally {
      (app as { isPackaged: boolean }).isPackaged = true;
    }
  });

  it('takes the next preview port when the preferred one is the API port', () => {
    expect(preferredPreviewPort(bandPort('|preview'))).toBe(bandPort('|preview') + 1);
    expect(preferredPreviewPort(PORT)).toBe(bandPort('|preview'));
  });

  it('sets auth on, local tenancy, no identity headers and the loopback origins over inherited values', async () => {
    inheritHostileSwitches();
    vi.stubEnv('COWORK_RENDERER_PORT', undefined);
    vi.stubEnv('VITE_RENDERER_PORT', undefined);
    spawnHealthy();

    expect((await startServer({ port: PORT, readyTimeoutMs: 5_000 })).ok).toBe(true);

    const env = spawnedEnv();
    expect(env.COWORK_LISTEN_PORT).toBe(String(PORT));
    expect(env.COWORK_REQUIRE_AUTH).toBe('true');
    expect(env.COWORK_TENANCY_MODE).toBe('local');
    expect(env.COWORK_TRUST_IDENTITY_HEADERS).toBe('false');
    expect(JSON.parse(env.COWORK_ALLOWED_ORIGINS)).toEqual([
      `http://localhost:${PORT}`,
      `http://127.0.0.1:${PORT}`,
      'http://localhost:5173',
      'http://127.0.0.1:5173',
    ]);
  });

  it('builds the renderer origins from the COWORK_RENDERER_PORT the server inherits', async () => {
    inheritHostileSwitches();
    vi.stubEnv('COWORK_RENDERER_PORT', '5199');
    vi.stubEnv('VITE_RENDERER_PORT', '5288');
    spawnHealthy();

    expect((await startServer({ port: PORT, readyTimeoutMs: 5_000 })).ok).toBe(true);

    expect(JSON.parse(spawnedEnv().COWORK_ALLOWED_ORIGINS)).toEqual([
      `http://localhost:${PORT}`,
      `http://127.0.0.1:${PORT}`,
      'http://localhost:5199',
      'http://127.0.0.1:5199',
    ]);
  });
});

/* The boot step holds the start on the launch whose home holds no pass
 * marker, until the pass has judged what is there: a pass that finds entries
 * another account owns refuses the home and names them. */
describe('the home’s one-time pass', () => {
  afterEach(async () => {
    holdForHomePass(Promise.resolve());
    homeRefusals.clear();
    startRefusals.clear();
    toolRefusals.clear();
    if (isServerRunning()) await stopServer();
  });

  function spawnHealthy(): void {
    vi.mocked(cp.spawn).mockImplementation((() => {
      const child = makeChild();
      setTimeout(() => { healthUp = true; }, 0);
      return child as never;
    }) as never);
  }

  it('spawns no sidecar until the pass the boot step holds the start for has finished', async () => {
    let finishPass!: () => void;
    holdForHomePass(new Promise<void>((resolve) => {
      finishPass = resolve;
    }));
    spawnHealthy();

    const start = startServer({ port: PORT, readyTimeoutMs: 5_000 });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(cp.spawn).not.toHaveBeenCalled();

    finishPass();
    expect((await start).ok).toBe(true);
    expect(cp.spawn).toHaveBeenCalledTimes(1);
  });

  it('refuses an offline start before spawn when the active account directory cannot be secured', async () => {
    accountState.failure = new Error('Another account owns the account root');
    spawnHealthy();
    try {
      expect(await startServer({ port: PORT, readyTimeoutMs: 5_000 })).toMatchObject({
        ok: false,
        refused: true,
        reason: expect.stringContaining('Another account owns the account root'),
      });
      expect(cp.spawn).not.toHaveBeenCalled();
    } finally {
      accountState.failure = null;
    }
  });

  it('refuses to start on a home the pass refused, naming the entries another account owns and what to do, and spawns nothing', async () => {
    const entries = ['/tmp/cowork-test-home/projects/theirs', '/tmp/cowork-test-home/files/upload.txt'];
    const refusal = new PrivateFolderError('another-owner-in-home', entries[0], { named: { entries, count: 3 } });
    startRefusals.set('/tmp/cowork-test-home', refusal);
    spawnHealthy();

    const result = await startServer({ port: PORT, readyTimeoutMs: 5_000 });

    expect(result).toEqual({ ok: false, reason: `${refusal.message}.`, refused: true });
    expect(getServerDiagnostics()).toMatchObject({ lastError: `${refusal.message}.`, lastErrorKind: null });
    expect(result.reason).toBe('Another account owns /tmp/cowork-test-home/projects/theirs, /tmp/cowork-test-home/files/upload.txt and 1 more in your Cowork folder, or can change them or what they lead to. Have an administrator check them and replace any unsafe entry with a private copy, then start Cowork again. Remove unsafe links without following them.');
    expect(cp.spawn).not.toHaveBeenCalled();
  });

  /* The updater reads it before it runs uv against the home's uv (server-updater.ts). */
  it('reports the start as refused once a start refused the home, and not once a later start runs', async () => {
    startRefusals.set('/tmp/cowork-test-home', new PrivateFolderError('another-owner-in-home', '/tmp/cowork-test-home/projects/theirs'));
    spawnHealthy();

    expect((await startServer({ port: PORT, readyTimeoutMs: 5_000 })).refused).toBe(true);
    startRefusals.clear();
    expect(await serverStartIsRefused()).toBe(true);

    expect((await startServer({ port: PORT, readyTimeoutMs: 5_000 })).ok).toBe(true);
    expect(await serverStartIsRefused()).toBe(false);
  });

  /* The start stops waiting for a slow pass, which may find another
   * account's entry once the sidecar runs. */
  it('stops the sidecar when the pass records a refusal of the home after the start, and names the entries in the start error', async () => {
    spawnHealthy();
    expect((await startServer({ port: PORT, readyTimeoutMs: 5_000 })).ok).toBe(true);
    expect(isServerRunning()).toBe(true);

    const refusal = new PrivateFolderError('another-owner-in-home', '/tmp/cowork-test-home/projects/p/skills/x/SKILL.md');
    startRefusals.set('/tmp/cowork-test-home', refusal);
    lateRefusal.hook!();

    await vi.waitFor(() => expect(isServerRunning()).toBe(false));
    expect(getServerDiagnostics()).toMatchObject({ lastError: `${refusal.message}.`, lastErrorKind: null, lastStopIntentional: false });
    expect(await serverStartIsRefused()).toBe(true);
  });

  it('leaves a running sidecar alone when a refusal is recorded for another home', async () => {
    spawnHealthy();
    expect((await startServer({ port: PORT, readyTimeoutMs: 5_000 })).ok).toBe(true);

    startRefusals.set('/tmp/another-cowork-home', new PrivateFolderError('another-owner-in-home', '/tmp/another-cowork-home/theirs'));
    lateRefusal.hook!();
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(isServerRunning()).toBe(true);
  });

  it('refuses to start on a Windows home outside the profile another account owns, and spawns nothing', async () => {
    const refusal = new PrivateFolderError('another-owner', '/tmp/cowork-test-home');
    homeRefusals.set('/tmp/cowork-test-home', refusal);
    spawnHealthy();

    expect(await startServer({ port: PORT, readyTimeoutMs: 5_000 })).toEqual({ ok: false, reason: `${refusal.message}.`, refused: true });
    expect(cp.spawn).not.toHaveBeenCalled();
  });

  it('spawns no sidecar until the verdict on the home’s uv is made, and refuses, naming uv, when that verdict refuses it', async () => {
    let decide!: (refusal: Error | null) => void;
    toolRefusals.set('/tmp/cowork-test-home', new Promise<Error | null>((resolve) => {
      decide = resolve;
    }));
    spawnHealthy();

    const start = startServer({ port: PORT, readyTimeoutMs: 5_000 });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(cp.spawn).not.toHaveBeenCalled();

    const refusal = new PrivateFolderError('cannot-remove-shared-folder', '/tmp/cowork-test-home/uv');
    decide(refusal);
    const result = await start;

    expect(result).toEqual({ ok: false, reason: `${refusal.message}.`, refused: true });
    expect(result.reason).toContain('/tmp/cowork-test-home/uv');
    expect(cp.spawn).not.toHaveBeenCalled();

    toolRefusals.set('/tmp/cowork-test-home', Promise.resolve(null));
    expect((await startServer({ port: PORT, readyTimeoutMs: 5_000 })).ok).toBe(true);
  });

  /* The start's own verdict can move an exposed uv out of the way, and the
   * cowork-server it would run with it. */
  it('reports cowork-server as not installed, and spawns nothing, once the verdict on uv has moved uv away', async () => {
    let decide!: (refusal: Error | null) => void;
    toolRefusals.set('/tmp/cowork-test-home', new Promise<Error | null>((resolve) => {
      decide = resolve;
    }));
    spawnHealthy();

    const start = startServer({ port: PORT, readyTimeoutMs: 5_000 });
    await new Promise((resolve) => setTimeout(resolve, 50));
    // The binary went with uv.
    vi.mocked(fs.existsSync).mockReturnValue(false);
    decide(null);

    expect(await start).toEqual({ ok: false, reason: 'cowork-server not installed. Run the installer to set up the backend.' });
    expect(getServerDiagnostics()).toMatchObject({ lastErrorKind: 'not-installed' });
    expect(cp.spawn).not.toHaveBeenCalled();
  });

  /* The start stops waiting for a slow pass and waits for the verdict on uv,
   * and the pass may find another account's entry meanwhile. */
  it('refuses to start on a home the pass refused while the start waited for the verdict on uv, and spawns nothing', async () => {
    let decide!: (refusal: Error | null) => void;
    toolRefusals.set('/tmp/cowork-test-home', new Promise<Error | null>((resolve) => {
      decide = resolve;
    }));
    spawnHealthy();

    const start = startServer({ port: PORT, readyTimeoutMs: 5_000 });
    await new Promise((resolve) => setTimeout(resolve, 50));
    const refusal = new PrivateFolderError('another-owner-in-home', '/tmp/cowork-test-home/projects/p/skills/x/SKILL.md');
    startRefusals.set('/tmp/cowork-test-home', refusal);
    decide(null);

    expect(await start).toEqual({ ok: false, reason: `${refusal.message}.`, refused: true });
    expect(cp.spawn).not.toHaveBeenCalled();
  });
});

describe('a store with a pending credential clear', () => {
  const MARKER = path.join('/tmp/cowork-test-home', '.pending-credential-clear');

  /* A stop clears the resolved-port memo, so each start resolves afresh. The
   * pending-clear checks look at each name by its own lstat, so on this fake
   * fs a name a test makes exist reads as a regular file there too. */
  beforeEach(async () => {
    await stopServer();
    vi.mocked(fs.lstatSync).mockImplementation(((p: fs.PathLike) =>
      fs.existsSync(p) ? { isFile: () => true, isDirectory: () => false, isSymbolicLink: () => false } : undefined) as never);
  });

  afterEach(async () => {
    if (isServerRunning()) await stopServer();
    vi.mocked(fs.lstatSync).mockReset();
  });

  /** Leaves the record of a server an earlier launch spawned, still running
   *  that launch's command. */
  function leaveRecordedServerRunning(): void {
    recordText = recordOf(777);
    osState.alive = true;
    osState.commandLine = '/fake/bin/cowork-server';
  }

  function markStore(): void {
    vi.mocked(fs.existsSync).mockImplementation((p) =>
      String(p) === '/fake/bin/cowork-server' || String(p) === MARKER);
  }

  function spawnFresh(): void {
    const fresh = makeChild();
    vi.mocked(cp.spawn).mockImplementation((() => {
      setTimeout(() => { healthUp = true; }, 0);
      return fresh as never;
    }) as never);
  }

  /*
   * A server left running never re-runs its startup, so it would keep serving
   * the keys the sign-out was supposed to remove.
   */
  it('stops the recorded server for that store and starts a new one', async () => {
    leaveRecordedServerRunning();
    markStore();
    spawnFresh();

    expect((await startServer({ readyTimeoutMs: 5_000 })).ok).toBe(true);

    expect(serverOs.stopProcessTree).toHaveBeenCalledWith(777);
    expect(cp.spawn).toHaveBeenCalledTimes(1);
  });

  it('fails the start, naming the credential clear, when the recorded server will not stop', async () => {
    leaveRecordedServerRunning();
    osState.stopWorks = false;
    markStore();
    spawnFresh();

    const result = await startServer({ readyTimeoutMs: 5_000 });

    expect(result.ok).toBe(false);
    expect(cp.spawn).not.toHaveBeenCalled();
    expect(getServerDiagnostics().lastErrorKind).toBe('credential-clear');
    expect(getServerDiagnostics().portHolderPid).toBe(777);
    /* An earlier start's factory screen doesn't describe this failure. */
    expect(clearFactoryStartState).toHaveBeenCalledOnce();
  });

  it('names a start that died on a failed credential clear', async () => {
    const child = makeChild();
    vi.mocked(cp.spawn).mockImplementation((() => {
      setTimeout(() => {
        child.stdout.emit('data', Buffer.from(
          '[ERROR] cowork.services.pending_credential_clear: pending credential clear failed for store /tmp/cowork-test-home (OperationalError)\n',
        ));
        child.exitCode = 3;
        child.emit('exit', 3);
      }, 0);
      return child as never;
    }) as never);

    const result = await startServer({ port: PORT, readyTimeoutMs: 5_000 });

    expect(result.ok).toBe(false);
    expect(getServerDiagnostics().lastErrorKind).toBe('credential-clear');
  });

  it('still calls an ordinary boot death an exit', async () => {
    const child = makeChild();
    vi.mocked(cp.spawn).mockImplementation((() => {
      setTimeout(() => {
        child.stdout.emit('data', Buffer.from('ERROR:    Application startup failed. Exiting.\n'));
        child.exitCode = 3;
        child.emit('exit', 3);
      }, 0);
      return child as never;
    }) as never);

    await startServer({ port: PORT, readyTimeoutMs: 5_000 });

    expect(getServerDiagnostics().lastErrorKind).toBe('exited');
  });

  /** A sidecar whose launcher hands off and exits once healthy, so a stop
   *  reaps it by port rather than waiting on a child exit. */
  function spawnHealthyServer(): void {
    vi.mocked(cp.spawn).mockImplementation((() => {
      const child = makeChild();
      setTimeout(() => { healthUp = true; }, 0);
      return child as never;
    }) as never);
  }

  it('remembers whether the running sidecar clears a pending store itself', async () => {
    spawnHealthyServer();
    expect((await startServer({ port: PORT, readyTimeoutMs: 5_000 })).ok).toBe(true);
    expect(serverClearsPendingCredentials()).toBe(false);
    await stopServer();

    healthUp = false;
    healthCapabilities = ['coding', 'pending-credential-clear'];
    spawnHealthyServer();
    expect((await startServer({ port: PORT, readyTimeoutMs: 5_000 })).ok).toBe(true);
    expect(serverClearsPendingCredentials()).toBe(true);
  });

  /*
   * A run whose sidecar never answers has only the record a previous run left.
   * Module state is per process, so a fresh module stands in for a new run.
   */
  it('falls back to the recorded answer before any sidecar has answered in this run', async () => {
    const recordPath = path.join('/tmp/cowork-test-home', '.server-clears-pending-credentials');
    vi.resetModules();
    vi.mocked(fs.existsSync).mockImplementation((p) => String(p) === recordPath);
    expect((await import('./server-process')).serverClearsPendingCredentials()).toBe(true);

    vi.resetModules();
    vi.mocked(fs.existsSync).mockImplementation(() => false);
    expect((await import('./server-process')).serverClearsPendingCredentials()).toBeNull();
  });

  it('records on disk what the started sidecar can do, for a run where none comes up', async () => {
    const recordPath = path.join('/tmp/cowork-test-home', '.server-clears-pending-credentials');

    healthCapabilities = ['coding', 'pending-credential-clear'];
    spawnHealthyServer();
    expect((await startServer({ port: PORT, readyTimeoutMs: 5_000 })).ok).toBe(true);
    expect(fs.writeFileSync).toHaveBeenCalledWith(recordPath, '');
    await stopServer();

    healthUp = false;
    healthCapabilities = ['coding'];
    spawnHealthyServer();
    expect((await startServer({ port: PORT, readyTimeoutMs: 5_000 })).ok).toBe(true);
    expect(fs.rmSync).toHaveBeenCalledWith(recordPath, { force: true });
  });

  const LIST = path.join('/tmp/cowork-test-home', '.pending-credential-clear-unconfirmed');
  const HELD_STORE = '/tmp/cowork-test-home/orgs/org-held';
  const HELD_MARKER = path.join(HELD_STORE, '.pending-credential-clear');

  /** A list a sign-out left before any sidecar had answered, holding one store. */
  function holdOneStore(): void {
    const exists = vi.mocked(fs.existsSync).getMockImplementation();
    vi.mocked(fs.existsSync).mockImplementation((p) => String(p) === LIST || (exists ? exists(p) : false));
    const read = vi.mocked(fs.readFileSync).getMockImplementation();
    vi.mocked(fs.readFileSync).mockImplementation(((p: unknown, ...rest: unknown[]) =>
      String(p) === LIST ? `${HELD_STORE}\n` : (read ? read(p as never, ...(rest as [never])) : 'owner-token\n')) as never);
  }

  it('takes back the markers a sign-out held when the first sidecar ignores them', async () => {
    const listPath = LIST;
    const heldStore = HELD_STORE;
    holdOneStore();

    healthCapabilities = ['coding'];
    spawnHealthyServer();
    expect((await startServer({ port: PORT, readyTimeoutMs: 5_000 })).ok).toBe(true);

    expect(fs.rmSync).toHaveBeenCalledWith(path.join(heldStore, '.pending-credential-clear'), { force: true });
    expect(fs.rmSync).toHaveBeenCalledWith(listPath, { force: true });
  });

  it('keeps the held markers for a first sidecar that reads them, and settles before the started hook', async () => {
    holdOneStore();
    let settledBeforeHook = false;
    setServerStartedHook(async () => {
      settledBeforeHook = vi.mocked(fs.rmSync).mock.calls.some(([p]) => String(p) === LIST);
    });

    healthCapabilities = ['coding', 'pending-credential-clear'];
    spawnHealthyServer();
    expect((await startServer({ port: PORT, readyTimeoutMs: 5_000 })).ok).toBe(true);

    expect(fs.rmSync).not.toHaveBeenCalledWith(HELD_MARKER, expect.anything());
    expect(settledBeforeHook).toBe(true);
    setServerStartedHook(null);
  });

  it('settles the held markers when it replaces a server an earlier launch left running', async () => {
    await stopServer(); // a stop clears the resolved-port memo, so the start resolves afresh
    recordText = recordOf(777);
    osState.alive = true;
    osState.commandLine = '/fake/bin/cowork-server';
    holdOneStore();
    healthCapabilities = ['coding'];
    spawnHealthyServer();

    expect((await startServer({ readyTimeoutMs: 5_000 })).ok).toBe(true);

    expect(serverOs.stopProcessTree).toHaveBeenCalledWith(777);
    expect(cp.spawn).toHaveBeenCalledTimes(1);
    expect(fs.rmSync).toHaveBeenCalledWith(HELD_MARKER, { force: true });
  });

  /*
   * An answer recorded from the server being replaced must not decide a
   * sign-out that lands before the new one answers.
   */
  it('forgets the replaced server\'s answer, in this run and on disk', async () => {
    healthCapabilities = ['coding'];
    spawnHealthyServer();
    expect((await startServer({ port: PORT, readyTimeoutMs: 5_000 })).ok).toBe(true);
    expect(serverClearsPendingCredentials()).toBe(false);
    await stopServer();

    forgetServerCapability();

    expect(serverClearsPendingCredentials()).toBeNull();
    for (const name of ['.server-clears-pending-credentials', '.server-ignores-pending-credentials']) {
      expect(fs.rmSync).toHaveBeenCalledWith(path.join('/tmp/cowork-test-home', name), { force: true });
    }
  });

  it('names the store a running sidecar serves, and none once it stops', async () => {
    accountState.orgStoreRoot = '/tmp/cowork-test-home/orgs/org-b';
    spawnHealthyServer();

    expect((await startServer({ port: PORT, readyTimeoutMs: 5_000 })).ok).toBe(true);
    expect(activeStoreRoot()).toBe('/tmp/cowork-test-home/orgs/org-b');

    await stopServer();
    expect(activeStoreRoot()).toBeNull();
  });
});

describe('app secret handoff', () => {
  afterEach(async () => {
    if (isServerRunning()) await stopServer();
  });

  /** Spawns a sidecar whose /health answers with `extra` once it is up. The
   *  launcher hands off and exits, so stopServer reaps by port. */
  function spawnAnswering(extra: Record<string, unknown>): ReturnType<typeof makeChild> {
    const child = makeChild();
    vi.mocked(cp.spawn).mockImplementation((() => {
      setTimeout(() => { healthExtra = extra; healthUp = true; }, 0);
      return child as never;
    }) as never);
    return child;
  }

  it('writes one JSON line with the three values to stdin, keeps the pipe open, and keeps the values out of the env', async () => {
    const child = spawnAnswering({ app_secret_protocol: HANDOFF_PROTOCOL });

    expect((await startServer({ port: PORT, readyTimeoutMs: 5_000 })).ok).toBe(true);

    const opts = vi.mocked(cp.spawn).mock.calls[0][2] as cp.SpawnOptions;
    expect(opts.stdio).toEqual(['pipe', 'pipe', 'pipe']);
    // The server watches the pipe and exits when it closes, so it stays open
    // while the server runs, and the line says so.
    expect(child.stdin.ended).toBe(false);
    const lines = child.stdin.written.split('\n');
    expect(lines).toHaveLength(2);
    expect(lines[1]).toBe('');
    const { stdin_held_open: heldOpen, minds_api_origin: origin, ...handoff } = handoffOf(child);
    expect(origin).toBe('https://gateway.example.test:8443');
    expect(heldOpen).toBe(true);
    expect(Object.keys(handoff).sort()).toEqual(['app_secret', 'auth_token', 'window_proof']);
    const values = Object.values(handoff).map(String);
    for (const value of values) expect(value).toMatch(/^[0-9a-f]{64}$/);
    expect(new Set(values).size).toBe(3);
    expect(opts.env?.COWORK_APP_SECRET_STDIN).toBe('2');
    expect(opts.env?.COWORK_PRIVATE_PROJECT_DIRS).toBe('true');
    expect(Object.values(opts.env ?? {}).some((v) => values.some((value) => String(v).includes(value)))).toBe(false);
    expect(appSecretHeader()).toEqual({ [APP_SECRET_HEADER]: handoff.app_secret });
    expect(authHeader()).toEqual({ Authorization: `Bearer ${handoff.auth_token}`, [WINDOW_PROOF_HEADER]: handoff.window_proof });
  });

  it.each([
    ['darwin', true], ['darwin', false], ['linux', true], ['linux', false],
  ] as const)('sends connector secrets only on stdin on %s (server support: %s)', async (platform, supported) => {
    setPlatform(platform);
    vi.stubEnv('github_client_secret', 'synthetic-inherited');
    vi.stubEnv('GOOGLE_DRIVE_CLIENT_ID', 'synthetic-public-id');
    const { loadBundledServerCredentials } = await import('./credential-provisioning');
    vi.mocked(loadBundledServerCredentials).mockResolvedValueOnce({ GITHUB_CLIENT_SECRET: 'synthetic-stored' });
    if (supported) healthCapabilities.push('connector-secrets-stdin');
    try {
      const child = spawnAnswering({ app_secret_protocol: HANDOFF_PROTOCOL });
      const result = await startServer({ port: PORT, readyTimeoutMs: 5_000 });
      expect(result.ok).toBe(supported);
      if (!supported) expect(getServerDiagnostics().lastErrorKind).toBe('incompatible');
      expect(JSON.parse(child.stdin.written).connector_secrets).toEqual({ GITHUB_CLIENT_SECRET: 'synthetic-stored' });
      const [, args, options] = vi.mocked(cp.spawn).mock.calls[0];
      const env = (options as cp.SpawnOptions).env;
      expect(env).toHaveProperty('GOOGLE_DRIVE_CLIENT_ID', 'synthetic-public-id');
      expect(env).not.toHaveProperty('github_client_secret');
      expect(env).not.toHaveProperty('GITHUB_CLIENT_SECRET');
      expect(JSON.stringify([env, args])).not.toContain('synthetic-stored');
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('ends the pipe once a server without the stdin watch answers, so its children never inherit it', async () => {
    healthCapabilities = ['coding'];
    const child = spawnAnswering({ app_secret_protocol: HANDOFF_PROTOCOL });

    expect((await startServer({ port: PORT, readyTimeoutMs: 5_000 })).ok).toBe(true);

    expect(child.stdin.ended).toBe(true);
    expect(handoffOf(child).stdin_held_open).toBe(true);
  });

  it('says auth is required, since every launch from this app hands over the token', async () => {
    spawnAnswering({ app_secret_protocol: HANDOFF_PROTOCOL });

    expect((await startServer({ port: PORT, readyTimeoutMs: 5_000 })).ok).toBe(true);

    const env = (vi.mocked(cp.spawn).mock.calls.at(-1)?.[2] as cp.SpawnOptions).env ?? {};
    expect(env.COWORK_REQUIRE_AUTH).toBe('true');
  });

  it('writes the record before it waits for /health, so a crash during the start leaves it', async () => {
    const child = makeChild();
    vi.mocked(cp.spawn).mockImplementation((() => child as never) as never);
    let recordAtFirstProbe: string | null = 'unread';
    const probe = vi.mocked(http.get).getMockImplementation();
    vi.mocked(http.get).mockImplementation(((...args: unknown[]) => {
      if (recordAtFirstProbe === 'unread') recordAtFirstProbe = recordText;
      return (probe as (...a: unknown[]) => unknown)(...args);
    }) as never);

    await startServer({ port: PORT, readyTimeoutMs: 600 });

    expect(JSON.parse(recordAtFirstProbe ?? 'null')).toMatchObject({ pid: 4242, command: '/fake/bin/cowork-server' });
  });

  it('records the spawned process for the next launch, and forgets it once the process exits', async () => {
    const child = spawnAnswering({ app_secret_protocol: HANDOFF_PROTOCOL });

    expect((await startServer({ port: PORT, readyTimeoutMs: 5_000 })).ok).toBe(true);

    expect(JSON.parse(recordText ?? 'null')).toEqual({ pid: 4242, command: '/fake/bin/cowork-server', args: [], port: PORT, startedAt: null });
    child.exitCode = 1;
    child.emit('exit', 1);
    expect(recordText).toBeNull();
    expect(child.stdin.ended).toBe(true);
  });

  it('points Node programs the server starts at the system trust store', async () => {
    spawnAnswering({ app_secret_protocol: HANDOFF_PROTOCOL });

    expect((await startServer({ port: PORT, readyTimeoutMs: 5_000 })).ok).toBe(true);

    const opts = vi.mocked(cp.spawn).mock.calls[0][2] as cp.SpawnOptions;
    expect(opts.env?.NODE_USE_SYSTEM_CA).toBe('1');
  });

  it("puts the server's refusal line in the start error when it exits over a bad hand-off", async () => {
    /* The line cowork-server prints for a hand-off without window_proof: the
       refusal prefix from cowork/cli.py, then the message of the
       LaunchHandoffError from cowork/app_secret.py. */
    const child = makeChild();
    vi.mocked(cp.spawn).mockImplementation((() => {
      setTimeout(() => {
        child.stderr.emit('data', Buffer.from('cowork-server: the launch hand-off on stdin has no window_proof\n'));
        child.exitCode = 1;
        child.emit('exit', 1, null);
      }, 0);
      return child as never;
    }) as never);
    const output = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    try {
      expect((await startServer({ port: PORT, readyTimeoutMs: 5_000 })).ok).toBe(false);
    } finally {
      output.mockRestore();
    }

    const diagnostics = getServerDiagnostics();
    expect(diagnostics.lastErrorKind).toBe('exited');
    expect(diagnostics.lastError).toMatch(/^The backend exited while starting up \(code 1\) after [0-9.]+s\. cowork-server: the launch hand-off on stdin has no window_proof$/);
    expect(authHeader()).toEqual({});
  });

  it('keeps an inherited COWORK_AUTH_TOKEN out of the server environment', async () => {
    vi.stubEnv('COWORK_AUTH_TOKEN', 'cd'.repeat(32));
    try {
      spawnAnswering({ app_secret_protocol: HANDOFF_PROTOCOL });

      expect((await startServer({ port: PORT, readyTimeoutMs: 5_000 })).ok).toBe(true);

      const opts = vi.mocked(cp.spawn).mock.calls[0][2] as cp.SpawnOptions;
      expect(opts.env).not.toHaveProperty('COWORK_AUTH_TOKEN');
      expect(getServerAuthToken()).not.toBe('cd'.repeat(32));
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("keeps a factory dev run's desktop main values out of the server environment, and passes UV_NO_SYNC to uv", async () => {
    vi.stubEnv('COWORK_DEV_HOME', '/tmp/factory-home');
    vi.stubEnv('COWORK_SERVER_DIR', '/tmp/cowork-server');
    vi.stubEnv('MINDS_API_HOST', 'https://api.mindshub.ai');
    vi.stubEnv('UV_NO_SYNC', '1');
    try {
      spawnAnswering({ app_secret_protocol: HANDOFF_PROTOCOL });

      expect((await startServer({ port: PORT, readyTimeoutMs: 5_000 })).ok).toBe(true);

      const opts = vi.mocked(cp.spawn).mock.calls[0][2] as cp.SpawnOptions;
      expect(opts.env).not.toHaveProperty('COWORK_DEV_HOME');
      expect(opts.env).not.toHaveProperty('COWORK_SERVER_DIR');
      expect(opts.env).not.toHaveProperty('MINDS_API_HOST');
      // `uv run cowork-server` needs it; the server drops it at launch.
      expect(opts.env).toHaveProperty('UV_NO_SYNC', '1');
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('keeps an inherited COWORK_SHARED_HOME out of the environment of the account on the default root', async () => {
    /* Desktop main names the shared home only to an account on its own root,
       and the server counts that folder as Cowork data. */
    vi.stubEnv('COWORK_SHARED_HOME', '/Users/someone');
    const accountEnv = vi.spyOn(accountData, 'sidecarEnvForSession').mockReturnValue({});
    try {
      spawnAnswering({ app_secret_protocol: HANDOFF_PROTOCOL });

      expect((await startServer({ port: PORT, readyTimeoutMs: 5_000 })).ok).toBe(true);

      const opts = vi.mocked(cp.spawn).mock.calls[0][2] as cp.SpawnOptions;
      expect(opts.env).not.toHaveProperty('COWORK_HOME');
      expect(opts.env).not.toHaveProperty('COWORK_SHARED_HOME');
    } finally {
      accountEnv.mockRestore();
      vi.unstubAllEnvs();
    }
  });

  it('passes an account on its own root the shared home desktop main names, over an inherited one', async () => {
    vi.stubEnv('COWORK_SHARED_HOME', '/Users/someone');
    const accountEnv = vi.spyOn(accountData, 'sidecarEnvForSession').mockReturnValue({
      COWORK_HOME: '/Users/me/.cowork/accounts/b', COWORK_SHARED_HOME: '/Users/me/.cowork',
    });
    try {
      spawnAnswering({ app_secret_protocol: HANDOFF_PROTOCOL });

      expect((await startServer({ port: PORT, readyTimeoutMs: 5_000 })).ok).toBe(true);

      const opts = vi.mocked(cp.spawn).mock.calls[0][2] as cp.SpawnOptions;
      expect(opts.env).toHaveProperty('COWORK_HOME', '/Users/me/.cowork/accounts/b');
      expect(opts.env).toHaveProperty('COWORK_SHARED_HOME', '/Users/me/.cowork');
    } finally {
      accountEnv.mockRestore();
      vi.unstubAllEnvs();
    }
  });

  it("sends the stop's shutdown checkpoint with the launch's token and proof, and drops both after it", async () => {
    const child = makeChild();
    vi.mocked(cp.spawn).mockImplementation((() => {
      setTimeout(() => {
        healthUp = true;
      }, 0);
      return child as never;
    }) as never);
    vi.mocked(process.kill).mockImplementation(((pid: number, signal?: string) => {
      signals.push([pid, String(signal)]);
      child.exitCode = 0;
      setTimeout(() => child.emit('exit', 0), 0);
      return true;
    }) as never);
    expect((await startServer({ port: PORT, readyTimeoutMs: 5_000 })).ok).toBe(true);
    const launched = handoffOf(child);

    await stopServer();

    const checkpoint = vi.mocked(fetch).mock.calls.find(([url]) => String(url).endsWith('/api/v1/coding/runtime/prepare-shutdown'));
    expect(checkpoint?.[1]?.headers).toEqual({ Authorization: `Bearer ${launched.auth_token}`, [WINDOW_PROOF_HEADER]: launched.window_proof });
    expect(authHeader()).toEqual({});
  });

  it('generates new values for every spawn', async () => {
    const first = spawnAnswering({ app_secret_protocol: HANDOFF_PROTOCOL });
    await startServer({ port: PORT, readyTimeoutMs: 5_000 });
    await stopServer();
    healthUp = false;
    const second = spawnAnswering({ app_secret_protocol: HANDOFF_PROTOCOL });
    await startServer({ port: PORT, readyTimeoutMs: 5_000 });

    for (const key of ['app_secret', 'auth_token', 'window_proof'] as const) {
      expect(handoffOf(second)[key]).not.toBe(handoffOf(first)[key]);
    }
    expect(appSecretHeader()[APP_SECRET_HEADER]).toBe(handoffOf(second).app_secret);
    expect(getServerAuthToken()).toBe(handoffOf(second).auth_token);
    expect(getWindowProof()).toBe(handoffOf(second).window_proof);
  });

  it.each([
    ['absent', {}],
    ['a string', { app_secret_protocol: String(HANDOFF_PROTOCOL) }],
    ['the previous version', { app_secret_protocol: 1 }],
    ['a later version', { app_secret_protocol: HANDOFF_PROTOCOL + 1 }],
  ])('refuses the start as incompatible when app_secret_protocol is %s', async (_label, extra) => {
    const hook = vi.fn(async () => {});
    setServerStartedHook(hook);
    try {
      spawnAnswering({ ...extra, custom_mcp: 1 });

      expect((await startServer({ port: PORT, readyTimeoutMs: 5_000 })).ok).toBe(false);

      expect(getServerDiagnostics().lastErrorKind).toBe('incompatible');
      expect(hook).not.toHaveBeenCalled();
      expect(isAppSecretProtected()).toBe(false);
      expect(serverMayReceiveTokens()).toBe(false);
      expect(isCustomMcpAvailable()).toBe(false);
      expect(appSecretHeader()).toEqual({});
      // Nothing is sent to whatever kept the port after the refused start.
      expect(authHeader()).toEqual({});
    } finally {
      setServerStartedHook(null);
    }
  });

  it('drops protected mode when the server stops', async () => {
    spawnAnswering({ app_secret_protocol: HANDOFF_PROTOCOL });
    await startServer({ port: PORT, readyTimeoutMs: 5_000 });
    expect(isAppSecretProtected()).toBe(true);

    await stopServer();

    expect(appSecretHeader()).toEqual({});
  });

  it.each([
    ['a protected server that reports it', { app_secret_protocol: HANDOFF_PROTOCOL, custom_mcp: 1 }, true],
    ['a protected server that does not', { app_secret_protocol: HANDOFF_PROTOCOL }, false],
    ['a protected server that reports another value', { app_secret_protocol: HANDOFF_PROTOCOL, custom_mcp: '1' }, false],
  ])('makes custom MCP available only for %s', async (_label, extra, available) => {
    spawnAnswering(extra);

    expect((await startServer({ port: PORT, readyTimeoutMs: 5_000 })).ok).toBe(true);

    expect(isCustomMcpAvailable()).toBe(available);
  });

  it('drops custom MCP when the server stops', async () => {
    spawnAnswering({ app_secret_protocol: HANDOFF_PROTOCOL, custom_mcp: 1 });
    await startServer({ port: PORT, readyTimeoutMs: 5_000 });
    expect(isCustomMcpAvailable()).toBe(true);

    await stopServer();

    expect(isCustomMcpAvailable()).toBe(false);
  });

});

describe('health proof', () => {
  afterEach(async () => {
    if (isServerRunning()) await stopServer();
    setServerStartedHook(null);
  });

  function spawnAnswering(extra: Record<string, unknown>): ReturnType<typeof makeChild> {
    const child = makeChild();
    vi.mocked(cp.spawn).mockImplementation((() => {
      setTimeout(() => {
        healthExtra = extra;
        healthUp = true;
      }, 0);
      return child as never;
    }) as never);
    return child;
  }

  it('is protected only with a proof of the secret over a fresh challenge', async () => {
    spawnAnswering({ app_secret_protocol: HANDOFF_PROTOCOL });

    expect((await startServer({ port: PORT, readyTimeoutMs: 5_000 })).ok).toBe(true);

    expect(isAppSecretProtected()).toBe(true);
    expect(challengesSeen.length).toBeGreaterThan(0);
    expect(challengesSeen.every((c) => /^[0-9a-f]{64}$/.test(c))).toBe(true);
    expect(new Set(challengesSeen).size).toBe(challengesSeen.length);
  });

  it.each([
    ['a wrong proof', 'wrong' as const],
    ['no proof', 'none' as const],
  ])('refuses a server claiming the protocol with %s', async (_label, proof) => {
    healthProof = proof;
    const child = spawnAnswering({ app_secret_protocol: HANDOFF_PROTOCOL });
    const hook = vi.fn(async () => {});
    setServerStartedHook(hook);
    vi.mocked(process.kill).mockImplementation(((pid: number, signal?: string) => {
      signals.push([pid, String(signal)]);
      child.exitCode = 0;
      setTimeout(() => child.emit('exit', 0), 0);
      return true;
    }) as never);

    const result = await startServer({ port: PORT, readyTimeoutMs: 5_000 });

    expect(result.ok).toBe(false);
    expect(getServerDiagnostics().lastError).toBe('The backend did not prove it was started by this app, so Cowork stopped it.');
    expect(signals).toContainEqual([-4242, 'SIGTERM']);
    // Only the child is stopped; whatever else holds the port stays.
    expect(signals.every(([pid]) => Math.abs(pid) === 4242)).toBe(true);
    expect(isServerRunning()).toBe(false);
    expect(hook).not.toHaveBeenCalled();
    expect(appSecretHeader()).toEqual({});
    expect(serverMayReceiveTokens()).toBe(false);
    expect(authHeader()).toEqual({});
  });

  it.each([
    ["the default organization's store", null],
    ["another organization's store", '/tmp/cowork-test-home/orgs/org-b'],
  ])('refuses a server without the protocol on %s as incompatible, with no legacy fallback', async (_label, orgStoreRoot) => {
    accountState.orgStoreRoot = orgStoreRoot;
    spawnAnswering({});

    const result = await startServer({ port: PORT, readyTimeoutMs: 5_000 });

    expect(result.ok).toBe(false);
    expect(getServerDiagnostics().lastErrorKind).toBe('incompatible');
    expect(serverMayReceiveTokens()).toBe(false);
  });

});

describe('health proof per store, and after a crash', () => {
  afterEach(async () => {
    if (isServerRunning()) await stopServer();
  });

  it('sends no tokens after the server crashes, until a new one proves the secret', async () => {
    const crashed = makeChild();
    vi.mocked(cp.spawn).mockImplementation((() => {
      setTimeout(() => { healthExtra = { app_secret_protocol: HANDOFF_PROTOCOL }; healthUp = true; }, 0);
      return crashed as never;
    }) as never);
    expect((await startServer({ port: PORT, readyTimeoutMs: 5_000 })).ok).toBe(true);
    expect(serverMayReceiveTokens()).toBe(true);

    crashed.exitCode = 1;
    crashed.emit('exit', 1, null);

    expect(serverMayReceiveTokens()).toBe(false);
    expect(appSecretHeader()).toEqual({});

    const fresh = makeChild();
    vi.mocked(cp.spawn).mockImplementation((() => {
      return fresh as never;
    }) as never);
    expect((await startServer({ port: PORT, readyTimeoutMs: 5_000 })).ok).toBe(true);
    expect(isAppSecretProtected()).toBe(true);
    expect(appSecretHeader()[APP_SECRET_HEADER]).toBe(JSON.parse(fresh.stdin.written).app_secret);
  });
});

/*
 * What the main window's fetches to the server carry while a start runs and
 * after the server exits on its own. A process can take the port between the
 * reap and the child's bind and answer the window's requests in that time, so
 * the window's requests wait for the start instead of reaching the port, and
 * neither value goes out before the server proves the app secret.
 */
describe("the window's requests to the server across a start and an exit", () => {
  afterEach(async () => {
    setServerStartedHook(null);
    if (isServerRunning()) await stopServer();
  });

  /** A fetch from the main window's top-level frame to the server, through
   *  the listener and the start hold as app.ts wires them. `sent` resolves
   *  with what the listener hands Electron once it lets the fetch go. */
  function windowFetch(): { sent: Promise<BeforeSendResponse>; isSent: () => boolean } {
    const listener = serverTokenListener({
      access: { accessFor: () => ({ kind: 'shell' }) },
      serverPort: () => PORT,
      token: getServerAuthToken,
      windowProof: getWindowProof,
      factoryEditScope,
      factoryLaunchDocumentScope: () => null,
      libraryDocumentScope: () => null,
      canEditFactoryStore,
      mainWindow: () => ({ id: 1, mainFrame: { frameTreeNodeId: 7 } }),
      viteDevPort: null,
      viteProxyPort: null,
      gate: holdWhileServerStarts(() => PORT, untilServerStartSettles),
    });
    let isSent = false;
    const sent = new Promise<BeforeSendResponse>((resolve) => {
      listener(
        {
          url: `http://127.0.0.1:${PORT}/api/v1/conversations`,
          method: 'GET',
          frame: { frameTreeNodeId: 7, name: '', url: 'file:///index.html', parent: null },
          resourceType: 'xhr',
          webContentsId: 1,
          requestHeaders: {},
        },
        (response) => { isSent = true; resolve(response); },
      );
    });
    return { sent, isSent: () => isSent };
  }

  /** What a fetch goes out with when it carries the launch's two values. */
  const withBothOf = (child: { stdin: { written: string } }): BeforeSendResponse => ({
    requestHeaders: {
      Authorization: `Bearer ${handoffOf(child).auth_token}`,
      [WINDOW_PROOF_HEADER]: handoffOf(child).window_proof,
    },
  });
  const withNeither: BeforeSendResponse = { requestHeaders: {} };

  /** A stop's signal makes the child exit, as a real one does. */
  function exitOnSignal(child: ReturnType<typeof makeChild>): void {
    vi.mocked(process.kill).mockImplementation(((pid: number, signal?: string) => {
      signals.push([pid, String(signal)]);
      child.exitCode = 0;
      setTimeout(() => child.emit('exit', 0), 0);
      return true;
    }) as never);
  }

  it('holds a fetch sent mid-start and sends it with both values once the server proves the secret', async () => {
    const child = makeChild();
    vi.mocked(cp.spawn).mockImplementation((() => child) as never);
    exitOnSignal(child);
    let inHook: BeforeSendResponse | null = null;
    setServerStartedHook(async () => {
      const request = windowFetch();
      inHook = request.isSent() ? await request.sent : null;
    });

    const start = startServer({ port: PORT, readyTimeoutMs: 5_000 });
    /* Spawned and handed its values, while nothing on the port answers
       /health yet. Read now and checked once the start settles, so a failure
       leaves no start running into the next test. */
    await vi.waitFor(() => expect(child.stdin.written).not.toBe(''));
    await new Promise((resolve) => setTimeout(resolve, 300));
    const held = windowFetch();
    const before = { held: !held.isSent(), main: authHeader() };

    healthUp = true;
    expect((await start).ok).toBe(true);

    expect(before).toEqual({ held: true, main: {} });
    expect(await held.sent).toEqual(withBothOf(child));
    expect(inHook).toEqual(withBothOf(child));
  });

  it('sends a fetch held through a failed start with neither value, rather than canceling it', async () => {
    const child = makeChild();
    vi.mocked(cp.spawn).mockImplementation((() => {
      setTimeout(() => { child.exitCode = 1; child.emit('exit', 1); }, 400);
      return child as never;
    }) as never);

    const start = startServer({ port: PORT, readyTimeoutMs: 5_000 });
    await vi.waitFor(() => expect(child.stdin.written).not.toBe(''));
    const held = windowFetch();
    const heldDuringStart = !held.isSent();

    expect((await start).ok).toBe(false);

    expect(heldDuringStart).toBe(true);
    expect(await held.sent).toEqual(withNeither);
    expect(untilServerStartSettles()).toBeNull();
  });

  it("holds nothing after the server exits on its own, and sends the next launch's values once it proves the secret", async () => {
    const crashed = makeChild();
    vi.mocked(cp.spawn).mockImplementation((() => {
      setTimeout(() => { healthUp = true; }, 0);
      return crashed as never;
    }) as never);
    expect((await startServer({ port: PORT, readyTimeoutMs: 5_000 })).ok).toBe(true);
    const live = windowFetch();
    expect(live.isSent()).toBe(true);
    expect(await live.sent).toEqual(withBothOf(crashed));

    crashed.exitCode = 1;
    crashed.emit('exit', 1, null);

    const afterExit = windowFetch();
    expect(untilServerStartSettles()).toBeNull();
    expect(afterExit.isSent()).toBe(true);
    expect(await afterExit.sent).toEqual(withNeither);
    expect(authHeader()).toEqual({});

    const fresh = makeChild();
    vi.mocked(cp.spawn).mockImplementation((() => {
      return fresh as never;
    }) as never);
    expect((await startServer({ port: PORT, readyTimeoutMs: 5_000 })).ok).toBe(true);

    const next = windowFetch();
    expect(next.isSent()).toBe(true);
    expect(await next.sent).toEqual(withBothOf(fresh));
    expect(handoffOf(fresh).window_proof).not.toBe(handoffOf(crashed).window_proof);
    expect(handoffOf(fresh).auth_token).not.toBe(handoffOf(crashed).auth_token);
  });

  /* stopServer queues behind a start on the lifecycle lock, so the stop that
     lands mid-start is the quit path's forced reap. */
  it('sends a fetch held when a stop ends the start with neither value', async () => {
    const child = makeChild();
    vi.mocked(cp.spawn).mockImplementation((() => child) as never);
    exitOnSignal(child);

    const start = startServer({ port: PORT, readyTimeoutMs: 5_000 });
    await vi.waitFor(() => expect(child.stdin.written).not.toBe(''));
    const held = windowFetch();
    const heldDuringStart = !held.isSent();

    await forceReapServer();

    expect((await start).ok).toBe(false);
    expect(heldDuringStart).toBe(true);
    expect(await held.sent).toEqual(withNeither);
    expect(untilServerStartSettles()).toBeNull();
  });
});

describe('the pre-migration backup around a start', () => {
  const DB = '/tmp/cowork-test-home/orgs/org-b/cowork.db';

  beforeEach(() => {
    accountState.orgEnv = { DATABASE_URI: `sqlite:///${DB}` };
  });

  afterEach(async () => {
    await stopServer();
  });

  /* A sidecar that answers /health as the one this start spawned, and exits
     on the stop's signal (the default process.kill stub). */
  function spawnHealthy(): ReturnType<typeof makeChild> {
    const child = makeChild();
    vi.mocked(cp.spawn).mockImplementation((() => {
      setTimeout(() => { healthUp = true; }, 0);
      return child as never;
    }) as never);
    return child;
  }

  function spawnExiting(): ReturnType<typeof makeChild> {
    const child = makeChild();
    vi.mocked(cp.spawn).mockImplementation((() => {
      setTimeout(() => { child.exitCode = 1; child.emit('exit', 1); }, 0);
      return child as never;
    }) as never);
    return child;
  }

  /* The proof that no server is left, which the start handed
     finishInterruptedRestore. */
  function noServerLeftProofOfLastStart(): () => Promise<boolean> {
    return vi.mocked(finishInterruptedRestore).mock.calls.at(-1)![1];
  }

  /* A recorded server whose process could not be checked, left beside the
     record by an earlier launch. */
  function leaveUncheckedServer(): void {
    const read = vi.mocked(fs.readFileSync).getMockImplementation() as (...args: unknown[]) => never;
    vi.mocked(fs.readFileSync).mockImplementation(((p: unknown, ...rest: unknown[]) => (String(p) === `${RECORD_FILE}.unchecked`
      ? recordOf(777, 'Mon Dec  1 09:00:00 2026') as never
      : read(p, ...rest))) as never);
  }

  it('puts back the backup a failed start took, once its server is gone', async () => {
    spawnExiting();

    const result = await startServer({ port: PORT, readyTimeoutMs: 5_000 });

    expect(result).toMatchObject({ ok: false, databaseRestore: { status: 'restored' } });
    expect(restoreMigrationBackup).toHaveBeenCalledOnce();
    const [spawn, moment, serverStopped, credentialClearOf] = vi.mocked(restoreMigrationBackup).mock.calls[0];
    expect(spawn).toEqual({
      databasePath: DB,
      credentialClearAtSpawn: { markerPath: path.join(path.dirname(DB), '.pending-credential-clear'), marked: false, markSequence: 0 },
      recordsDeleteAtSpawn: { kind: 'none' },
      copyAtSpawn: null,
    });
    expect(moment).toBe('start-failed');
    expect(serverStopped).toBe(true);
    expect(credentialClearOf).toBe(credentialClearState);
    expect(cleanUpMigrationBackup).not.toHaveBeenCalled();
  });

  it('counts the server as not gone while something still holds its port after its stop', async () => {
    setPlatform('darwin');
    spawnExiting();
    execHandler = (cmd) => (cmd === 'lsof' ? { err: null, stdout: '9999\n' } : { err: new Error('nothing found'), stdout: '' });

    await startServer({ port: PORT, readyTimeoutMs: 5_000 });

    expect(vi.mocked(restoreMigrationBackup).mock.calls[0][2]).toBe(false);
  });

  it.each([
    ['lsof is missing', () => ({ err: Object.assign(new Error('spawn lsof ENOENT'), { code: 'ENOENT' }), stdout: '' })],
    ['lsof times out', () => ({ err: Object.assign(new Error('Command failed: lsof'), { killed: true, signal: 'SIGTERM', code: null }), stdout: '' })],
    ['lsof reports an error', () => ({ err: nothingListens(), stdout: '', stderr: 'lsof: status error on /dev: Permission denied\n' })],
  ])('counts the server as not gone when the port lookup fails: %s', async (_label, lsof) => {
    setPlatform('darwin');
    spawnExiting();
    execHandler = (cmd) => (cmd === 'lsof' ? lsof() : { err: nothingListens(), stdout: '' });

    await startServer({ port: PORT, readyTimeoutMs: 5_000 });

    expect(vi.mocked(restoreMigrationBackup).mock.calls[0][2]).toBe(false);
    // The diagnostics still name no holder, as before.
    expect(getServerDiagnostics().portHolderPid).toBeNull();
  });

  it('counts the server as not gone on Windows when netstat fails', async () => {
    setPlatform('win32');
    const child = makeChild();
    vi.mocked(cp.spawn).mockImplementation((() => {
      setTimeout(() => { child.exitCode = 1; child.emit('exit', 1); }, 0);
      return child as never;
    }) as never);
    execHandler = () => ({ err: new Error('netstat failed'), stdout: '' });

    await startServer({ port: PORT, readyTimeoutMs: 5_000 });

    expect(vi.mocked(restoreMigrationBackup).mock.calls[0][2]).toBe(false);
  });

  it('counts the server as not gone while a recorded server that could not be checked is left', async () => {
    spawnExiting();
    leaveUncheckedServer();

    await startServer({ port: PORT, readyTimeoutMs: 5_000 });

    expect(vi.mocked(restoreMigrationBackup).mock.calls[0][2]).toBe(false);
  });

  it('proves for Delete all that no server but the sidecar is left, until a recorded server is left unchecked', async () => {
    await expect(noOtherServerLeft()).resolves.toBe(true);

    leaveUncheckedServer();

    await expect(noOtherServerLeft()).resolves.toBe(false);
  });

  it('proves for Delete all only once a Windows tree kill has finished', async () => {
    setPlatform('win32');
    const child = makeChild();
    vi.mocked(cp.spawn).mockImplementation((() => child) as never);
    let finishTaskkill: () => void = () => {};
    vi.mocked(cp.execFile).mockImplementation(((cmd: string, args: string[], _opts: unknown, cb: (e: Error | null, o: string, s: string) => void) => {
      execCalls.push({ cmd, args });
      if (cmd === 'taskkill') {
        // The launcher exits at once; its python goes only when taskkill ends.
        child.exitCode = 0;
        setTimeout(() => child.emit('exit', 0), 0);
        finishTaskkill = () => cb(null, '', '');
      } else {
        setTimeout(() => cb(null, '\r\nActive Connections\r\n\r\n  Proto  Local Address          Foreign Address        State           PID\r\n', ''), 0);
      }
      return {} as never;
    }) as never);
    const start = startServer({ port: PORT, readyTimeoutMs: 0 });
    await vi.waitFor(() => expect(execCalls.some((c) => c.cmd === 'taskkill')).toBe(true));

    let proven: boolean | null = null;
    let provenBeforeTaskkillEnded: boolean | null;
    try {
      const proof = noOtherServerLeft().then((answer) => { proven = answer; });
      await new Promise((resolve) => setTimeout(resolve, 100));
      provenBeforeTaskkillEnded = proven;
      finishTaskkill();
      await proof;
    } finally {
      finishTaskkill();
      await start;
    }

    expect(provenBeforeTaskkillEnded).toBeNull();
    expect(proven).toBe(true);
  });

  it('restores after a start that answered /health but failed the app-secret proof', async () => {
    spawnHealthy();
    healthProof = 'wrong';

    const result = await startServer({ port: PORT, readyTimeoutMs: 5_000 });

    expect(result).toMatchObject({ ok: false, databaseRestore: { status: 'restored' } });
    expect(getServerDiagnostics().lastError).toBe('The backend did not prove it was started by this app, so Cowork stopped it.');
    const [, moment, serverStopped] = vi.mocked(restoreMigrationBackup).mock.calls[0];
    expect([moment, serverStopped]).toEqual(['start-failed', true]);
  });

  it('finishes an owed restore before the spawn, and refuses the spawn when it cannot', async () => {
    spawnExiting();
    vi.mocked(finishInterruptedRestore).mockResolvedValueOnce({ status: 'failed', reason: 'backup-missing' });

    const result = await startServer({ port: PORT, readyTimeoutMs: 5_000 });

    expect(finishInterruptedRestore).toHaveBeenCalledWith(DB, expect.any(Function));
    expect(result).toMatchObject({ ok: false, databaseRestore: { status: 'failed', reason: 'backup-missing' } });
    expect(cp.spawn).not.toHaveBeenCalled();
    expect(getServerDiagnostics().lastError).toContain('pre-migration backup');
  });

  it('finishes an owed restore only after the stop of a recorded server, and only when no server is left', async () => {
    setPlatform('darwin');
    recordText = recordOf(777, 'Mon Dec  1 09:00:00 2026');
    osState.alive = true;
    osState.commandLine = '/usr/bin/python3 /fake/bin/cowork-server';
    osState.startedAt = 'Mon Dec  1 09:00:00 2026';
    spawnExiting();

    await startServer({ readyTimeoutMs: 5_000 });

    expect(vi.mocked(serverOs.stopProcessTree).mock.invocationCallOrder[0])
      .toBeLessThan(vi.mocked(finishInterruptedRestore).mock.invocationCallOrder[0]);
    const proof = noServerLeftProofOfLastStart();
    await expect(proof()).resolves.toBe(true);
    execHandler = () => ({ err: null, stdout: '9999\n' });
    await expect(proof()).resolves.toBe(false);
    execHandler = () => ({ err: Object.assign(new Error('spawn lsof ENOENT'), { code: 'ENOENT' }), stdout: '' });
    await expect(proof()).resolves.toBe(false);
    execHandler = () => ({ err: nothingListens(), stdout: '' });
    leaveUncheckedServer();
    await expect(proof()).resolves.toBe(false);
  });

  it('reports an owed restore it finished before the spawn when the failed start had nothing to put back', async () => {
    spawnExiting();
    vi.mocked(finishInterruptedRestore).mockResolvedValueOnce({ status: 'restored' });
    vi.mocked(restoreMigrationBackup).mockResolvedValueOnce({ status: 'not-needed', reason: 'stale' });

    expect(await startServer({ port: PORT, readyTimeoutMs: 5_000 })).toMatchObject({ ok: false, databaseRestore: { status: 'restored' } });

    spawnExiting();
    vi.mocked(finishInterruptedRestore).mockResolvedValueOnce({ status: 'restored' });
    vi.mocked(restoreMigrationBackup).mockResolvedValueOnce({ status: 'failed', reason: 'replace', error: 'EBUSY' });

    expect(await startServer({ port: PORT, readyTimeoutMs: 5_000 }))
      .toMatchObject({ ok: false, databaseRestore: { status: 'failed', reason: 'replace' } });
  });

  it('deletes the backup after a start nothing holds', async () => {
    spawnHealthy();

    expect((await startServer({ port: PORT, readyTimeoutMs: 5_000 })).ok).toBe(true);

    expect(vi.mocked(finishInterruptedRestore).mock.invocationCallOrder[0])
      .toBeLessThan(vi.mocked(cp.spawn).mock.invocationCallOrder[0]);
    expect(cleanUpMigrationBackup).toHaveBeenCalledExactlyOnceWith(DB, { kind: 'start-succeeded', held: false });
    expect(restoreMigrationBackup).not.toHaveBeenCalled();
  });

  it('keeps the backup the updater holds, and deletes it when the updater accepts the build', async () => {
    spawnHealthy();

    expect((await startServer({ port: PORT, readyTimeoutMs: 5_000, holdMigrationBackup: true })).ok).toBe(true);
    expect(cleanUpMigrationBackup).toHaveBeenCalledExactlyOnceWith(DB, { kind: 'start-succeeded', held: true });

    await acceptMigrationBackup();

    expect(cleanUpMigrationBackup).toHaveBeenLastCalledWith(DB, { kind: 'update-accepted' });
  });

  it('puts back the backup of a build the updater stopped after rejecting it', async () => {
    spawnHealthy();
    expect((await startServer({ port: PORT, readyTimeoutMs: 5_000, holdMigrationBackup: true })).ok).toBe(true);
    await stopServer();

    await expect(restoreMigrationBackupAfterStop()).resolves.toEqual({ status: 'restored' });

    const [spawn, moment, serverStopped, credentialClearOf] = vi.mocked(restoreMigrationBackup).mock.calls[0];
    expect(spawn.databasePath).toBe(DB);
    expect([moment, serverStopped]).toEqual(['update-rejected', true]);
    expect(credentialClearOf).toBe(credentialClearState);
  });

  it('waits on Windows for the tree kill to finish before it touches the database', async () => {
    setPlatform('win32');
    const child = makeChild();
    vi.mocked(cp.spawn).mockImplementation((() => child) as never);
    let finishTaskkill: () => void = () => {};
    vi.mocked(cp.execFile).mockImplementation(((cmd: string, args: string[], _opts: unknown, cb: (e: Error | null, o: string, s: string) => void) => {
      execCalls.push({ cmd, args });
      if (cmd === 'taskkill') {
        // The launcher exits at once; its python goes only when taskkill ends.
        child.exitCode = 0;
        setTimeout(() => child.emit('exit', 0), 0);
        finishTaskkill = () => cb(null, '', '');
      } else {
        // netstat with no listener on any port: its header only.
        setTimeout(() => cb(null, '\r\nActive Connections\r\n\r\n  Proto  Local Address          Foreign Address        State           PID\r\n', ''), 0);
      }
      return {} as never;
    }) as never);

    const start = startServer({ port: PORT, readyTimeoutMs: 0 });
    await vi.waitFor(() => expect(execCalls.some((c) => c.cmd === 'taskkill')).toBe(true));
    await new Promise((resolve) => setTimeout(resolve, 100));
    const restoredBeforeTaskkillEnded = vi.mocked(restoreMigrationBackup).mock.calls.length;
    finishTaskkill();

    expect((await start).databaseRestore).toEqual({ status: 'restored' });
    expect(restoredBeforeTaskkillEnded).toBe(0);
    expect(vi.mocked(restoreMigrationBackup).mock.calls[0][2]).toBe(true);
  });
});

/*
 * A sign-in that lands while the sidecar starts. The start read the account and
 * the Factory owner when it spawned, so the sign-in is not in it. The placement
 * waits for the start, then moves the sidecar if it came up on another owner or
 * on another account's data.
 *
 * Regression: a guard that answered "not placed" for any start in flight failed
 * this sign-in with one spawn, and left the sidecar on the signed-out owner.
 */
describe('placing the sidecar on the account that signed in', () => {
  beforeEach(() => {
    setServerStartedHook(null);
  });

  afterEach(async () => {
    vi.mocked(factorySessionAccountId).mockReturnValue(null);
    if (isServerRunning()) await stopServer();
  });

  /** Each spawn makes its child at spawn time. A child made earlier would wait
   *  unspawned through the move's stop, where the process.kill stub's group
   *  probe counts it as a live member of the stopped group. */
  function spawnEach(behavior: 'healthy' | 'dies'): void {
    vi.mocked(cp.spawn).mockImplementation((() => {
      const child = makeChild();
      if (behavior === 'healthy') {
        setTimeout(() => { healthUp = true; }, 0);
      } else {
        healthUp = false;
        setTimeout(() => { child.exitCode = 1; child.emit('exit', 1, null); }, 0);
      }
      return child as never;
    }) as never);
  }

  const spawnedEnv = (): Record<string, string> =>
    (vi.mocked(cp.spawn).mock.calls.at(-1)?.[2] as { env: Record<string, string> }).env;

  it.each([
    ['placeSidecarOnCurrentAccountRoot', placeSidecarOnCurrentAccountRoot, { kind: 'placed', movedDataRoot: false }],
    ['ensureSidecarOnCurrentAccountRoot', ensureSidecarOnCurrentAccountRoot, true],
  ] as const)('%s waits for a start in flight and moves the sidecar onto the owner who signed in during it', async (_name, place, placed) => {
    const readAccount = vi.spyOn(accountData, 'readActiveAccount').mockReturnValue({ kind: 'signed-out', lastAccountId: 'owner' });
    try {
      spawnEach('healthy');
      const first = makeChild();
      vi.mocked(cp.spawn).mockReturnValueOnce(first as never);
      const starting = startServer({ port: PORT, readyTimeoutMs: 60_000 });
      await vi.waitFor(() => expect(cp.spawn).toHaveBeenCalledTimes(1));
      expect(spawnedEnv().COWORK_FACTORY_OWNER_USER_ID).toBe('');
      expect(sidecarIsStartingOnCurrentStores()).toBe(true);

      // The sign-in lands after the spawn read the owner.
      readAccount.mockReturnValue({ kind: 'signed-in', accountId: 'owner' });
      vi.mocked(factorySessionAccountId).mockReturnValue('owner');
      expect(sidecarIsStartingOnCurrentStores()).toBe(false);
      const placing = place();
      healthUp = true;

      expect((await starting).ok).toBe(true);
      await expect(placing).resolves.toEqual(placed);
      expect(cp.spawn).toHaveBeenCalledTimes(2);
      expect(spawnedEnv().COWORK_FACTORY_OWNER_USER_ID).toBe('owner');
      expect(sidecarIsOnCurrentStores()).toBe(true);
    } finally {
      readAccount.mockRestore();
    }
  });

  it('answers not-running, and spawns nothing more, when the start it waited for fails', async () => {
    const readAccount = vi.spyOn(accountData, 'readActiveAccount').mockReturnValue({ kind: 'signed-out', lastAccountId: 'owner' });
    try {
      spawnEach('healthy');
      const first = makeChild();
      vi.mocked(cp.spawn).mockReturnValueOnce(first as never);
      const starting = startServer({ port: PORT, readyTimeoutMs: 60_000 });
      await vi.waitFor(() => expect(cp.spawn).toHaveBeenCalledTimes(1));

      readAccount.mockReturnValue({ kind: 'signed-in', accountId: 'owner' });
      vi.mocked(factorySessionAccountId).mockReturnValue('owner');
      const placing = placeSidecarOnCurrentAccountRoot();
      first.exitCode = 1;
      first.emit('exit', 1, null);

      expect((await starting).ok).toBe(false);
      await expect(placing).resolves.toEqual({ kind: 'not-running' });
      expect(cp.spawn).toHaveBeenCalledTimes(1);
    } finally {
      readAccount.mockRestore();
    }
  });

  it("answers move-failed with the start's reason when the moved sidecar does not come up", async () => {
    const readAccount = vi.spyOn(accountData, 'readActiveAccount').mockReturnValue({ kind: 'signed-out', lastAccountId: 'owner' });
    try {
      spawnEach('healthy');
      expect((await startServer({ port: PORT, readyTimeoutMs: 60_000 })).ok).toBe(true);

      readAccount.mockReturnValue({ kind: 'signed-in', accountId: 'owner' });
      vi.mocked(factorySessionAccountId).mockReturnValue('owner');
      spawnEach('dies');
      const placement = await placeSidecarOnCurrentAccountRoot();

      expect(placement).toEqual({ kind: 'move-failed', reason: getServerDiagnostics().lastError });
      expect(getServerDiagnostics().lastError).toContain('code 1');
      expect(cp.spawn).toHaveBeenCalledTimes(2);
      expect(isServerRunning()).toBe(false);
    } finally {
      readAccount.mockRestore();
    }
  });

  it('says the data root moved when it moves the sidecar to another account', async () => {
    const SECOND = '/tmp/cowork-test-home/accounts/second-account';
    spawnEach('healthy');
    expect((await startServer({ port: PORT, readyTimeoutMs: 60_000 })).ok).toBe(true);
    expect(activeAccountDataRoot()).toBe('/tmp/cowork-test-home');

    accountState.root = 'accounts/second-account';
    accountState.dataRoot = SECOND;
    await expect(placeSidecarOnCurrentAccountRoot()).resolves.toEqual({ kind: 'placed', movedDataRoot: true });

    expect(cp.spawn).toHaveBeenCalledTimes(2);
    expect(activeAccountDataRoot()).toBe(SECOND);
  });

  it('answers at once for a sidecar already in place, without waiting for the lifecycle lock', async () => {
    spawnEach('healthy');
    expect((await startServer({ port: PORT, readyTimeoutMs: 60_000 })).ok).toBe(true);

    let entered = false;
    let release!: () => void;
    const held = withServerLifecycle(async () => {
      entered = true;
      await new Promise<void>((resolve) => { release = resolve; });
    });
    try {
      await vi.waitFor(() => expect(entered).toBe(true));
      const waited = new Promise<'waited'>((resolve) => setTimeout(() => resolve('waited'), 200));
      await expect(Promise.race([placeSidecarOnCurrentAccountRoot(), waited]))
        .resolves.toEqual({ kind: 'placed', movedDataRoot: false });
      expect(cp.spawn).toHaveBeenCalledTimes(1);
    } finally {
      release();
      await held;
    }
  });
});

/*
 * The restart supervisor. A sidecar that proved the secret and then exits
 * unasked comes back after 1, 2, 4, 8, 16 and 30 s, and main gives up after the
 * sixth failed attempt. These run on a fake clock. Besides setTimeout, the
 * clock fakes clearTimeout, so a cancelled restart's timer is really gone, and
 * Date, so the 120 s budget reset reads the clock the timers run on. Every
 * spawn's child gets its own pid, as real processes do, so the stub can tell a
 * dead sidecar's process group from the one that replaced it.
 */
describe('the restart supervisor', () => {
  type FakeChild = ReturnType<typeof makeChild>;
  /* beforeEach replaces the fake setTimeout with a wrapper, which
     vi.useRealTimers can't undo: put the real one back after each test, so
     the describe blocks after this one still have it. */
  const realSetTimeout = globalThis.setTimeout;
  type Logged = { readonly at: number; readonly event: Record<string, unknown> };

  const BACKOFF_MS = [1_000, 2_000, 4_000, 8_000, 16_000, 30_000];
  const RUNNING: ServerState = { running: true, starting: false, restarting: false, stopping: false };
  const STARTING: ServerState = { running: false, starting: true, restarting: false, stopping: false };
  const RESTARTING: ServerState = { running: false, starting: false, restarting: true, stopping: false };
  const STOPPING: ServerState = { running: false, starting: false, restarting: false, stopping: true };
  const STOPPED: ServerState = { running: false, starting: false, restarting: false, stopping: false };

  /** Each spawn, with its child and the fake clock's time. */
  let spawns: Array<{ readonly at: number; readonly child: FakeChild }> = [];
  /** What the next spawned child does: answer /health, or exit before it. */
  let nextChild: 'healthy' | 'dies' = 'healthy';
  /** Children that ignore SIGTERM and SIGKILL, as a wedged process does. */
  let stubborn = new Set<FakeChild>();
  /** The diagnostics main wrote to the console, with the fake clock's time. */
  let logged: Logged[] = [];
  let consoleSpies: Array<{ mockRestore: () => void }> = [];

  function record(line: unknown): void {
    try {
      const event: unknown = JSON.parse(String(line));
      if (event !== null && typeof event === 'object') logged.push({ at: Date.now(), event: event as Record<string, unknown> });
    } catch {
      // Not a diagnostic line.
    }
  }

  function eventsNamed(name: string): Logged[] {
    return logged.filter(({ event }) => event.event === name);
  }

  /** The child exits on its own, as a crash or an outside kill ends it. */
  function exitUnasked(child: FakeChild, code: number | null, signal: NodeJS.Signals | null = null): void {
    child.exitCode = code;
    child.signalCode = signal;
    child.emit('exit', code, signal);
  }

  /** Moves the fake clock until `promise` settles: a start polls /health and a
   *  stop waits out its grace on the clock. */
  async function settle<T>(promise: Promise<T>, stepMs = 10, limitMs = 300_000): Promise<T> {
    let done = false;
    void promise.then(() => { done = true; }, () => { done = true; });
    for (let waited = 0; !done && waited < limitMs; waited += stepMs) {
      await vi.advanceTimersByTimeAsync(stepMs);
    }
    // Fail here rather than hang the test on a promise that never settles.
    if (!done) throw new Error(`still pending after ${limitMs} ms on the fake clock`);
    return promise;
  }

  async function startHealthy(): Promise<FakeChild> {
    nextChild = 'healthy';
    expect((await settle(startServer({ port: PORT }))).ok).toBe(true);
    return spawns[spawns.length - 1].child;
  }

  /** Holds the lifecycle lock until `release`, as a start, a stop or an update does. */
  function holdLifecycle(): { readonly entered: Promise<void>; readonly release: () => void; readonly done: Promise<void> } {
    let enter!: () => void;
    let release!: () => void;
    const entered = new Promise<void>((resolve) => { enter = resolve; });
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const done = withServerLifecycle(async () => { enter(); await gate; });
    return { entered, release, done };
  }

  beforeEach(() => {
    // The hold reads performance.now(), so the fake clock moves it too.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date', 'performance'] });
    /* A real timer's callback runs in the async context that set it, and the
       fake clock's would run in the test's. Keep the real behavior, so a timer
       set inside a lifecycle scope stays in it, as in production. */
    const fakeSetTimeout = globalThis.setTimeout;
    globalThis.setTimeout = ((callback: (...args: unknown[]) => void, ms?: number, ...args: unknown[]) =>
      fakeSetTimeout(AsyncResource.bind(callback), ms, ...args)) as typeof setTimeout;
    // The supervisor's events are warnings; a shell's LOG_LEVEL must not hide them.
    vi.stubEnv('LOG_LEVEL', 'WARNING');
    spawns = [];
    nextChild = 'healthy';
    stubborn = new Set();
    logged = [];
    consoleSpies = [
      vi.spyOn(console, 'warn').mockImplementation(record),
      vi.spyOn(console, 'error').mockImplementation(record),
    ];
    setServerStartedHook(null);

    vi.mocked(cp.spawn).mockImplementation((() => {
      const child = makeChild();
      child.pid = 5000 + spawns.length;
      /* Node runs a child's listeners in the async context of its spawn(),
         which is inside the start's lifecycle scope. So do these, wherever a
         test emits the event from, or a timer set in a listener would escape
         the lock as it can't in production. */
      const spawnedIn = new AsyncResource('FakeChild');
      const emit = child.emit.bind(child);
      child.emit = ((event: string | symbol, ...args: unknown[]) => spawnedIn.runInAsyncScope(() => emit(event, ...args))) as typeof child.emit;
      spawns.push({ at: Date.now(), child });
      if (nextChild === 'healthy') {
        healthUp = true;
      } else {
        healthUp = false;
        setTimeout(() => exitUnasked(child, 1), 0);
      }
      return child as never;
    }) as never);

    // lsof answers within the same turn, so nothing between a restart's timer
    // and its spawn waits on the clock.
    vi.mocked(cp.execFile).mockImplementation(((cmd: string, args: string[], _opts: unknown, cb: unknown) => {
      execCalls.push({ cmd, args });
      const { err, stdout, stderr = '' } = execHandler(cmd, args);
      if (typeof cb === 'function') queueMicrotask(() => (cb as (e: Error | null, o: string, s: string) => void)(err, stdout, stderr));
      return {} as never;
    }) as never);

    // A child is gone once it has an exit code or a signal, as Node reports it.
    vi.mocked(process.kill).mockImplementation(((pid: number, signal?: string | number) => {
      const live = (child: FakeChild) => child.pid === Math.abs(pid) && child.exitCode === null && child.signalCode === null;
      if (signal === 0) {
        if (fakeChildren.some(live)) return true;
        throw Object.assign(new Error('ESRCH'), { code: 'ESRCH' });
      }
      signals.push([pid, String(signal)]);
      if (signal === 'SIGTERM' || signal === 'SIGKILL') {
        for (const { child } of spawns) {
          if (!live(child) || stubborn.has(child)) continue;
          child.signalCode = signal;
          setTimeout(() => child.emit('exit', null, signal), 0);
        }
      }
      return true;
    }) as never);
  });

  afterEach(async () => {
    try {
      // Whatever a failed assertion left running ends here, on the fake clock.
      endServerSupervision();
      await settle(stopServer(), 1_000, 250_000);
    } finally {
      setServerStartedHook(null);
      for (const spy of consoleSpies) spy.mockRestore();
      vi.unstubAllEnvs();
      vi.useRealTimers();
      globalThis.setTimeout = realSetTimeout;
    }
  });

  it.each([
    { how: 'with code 1', code: 1, signal: null, fields: { exit_code: 1 } },
    { how: 'on SIGTERM', code: null, signal: 'SIGTERM', fields: { exit_signal: 'SIGTERM' } },
    { how: 'with code 0', code: 0, signal: null, fields: { exit_code: 0 } },
  ] as const)('restarts a healthy sidecar that exits $how unasked one second later', async ({ code, signal, fields }) => {
    const hook = vi.fn(async () => {});
    setServerStartedHook(hook);
    const child = await startHealthy();

    const crashAt = Date.now();
    exitUnasked(child, code, signal);
    expect(isServerRunning()).toBe(false);
    expect(serverRestartPending()).toBe(true);
    const restarted = untilServerRestartSettles();
    expect(restarted).not.toBeNull();

    await vi.advanceTimersByTimeAsync(999);
    expect(spawns).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(spawns).toHaveLength(2);
    expect(spawns[1].at - crashAt).toBe(1_000);

    await vi.advanceTimersByTimeAsync(1_000);
    expect(isServerRunning()).toBe(true);
    expect(hook).toHaveBeenCalledTimes(2);
    expect(serverRestartPending()).toBe(false);
    await expect(restarted).resolves.toBe('started');
    expect(eventsNamed('backend_restart_scheduled').map(({ event }) => event)).toEqual([
      expect.objectContaining({ log_level: 'WARNING', ...fields }),
    ]);
  });

  it('logs the attempt and its wait with each scheduled restart', async () => {
    // docs/structured-logging.md promises both fields on backend_restart_scheduled.
    const child = await startHealthy();
    exitUnasked(child, 1);

    expect(eventsNamed('backend_restart_scheduled').map(({ event }) => event)).toEqual([
      expect.objectContaining({ count: 1, duration_ms: 1_000, exit_code: 1 }),
    ]);
  });

  it('backs off 1, 2, 4, 8, 16 and 30 s between restarts that die before /health, then gives up once', async () => {
    expect(SERVER_RESTART_DELAYS_MS).toEqual(BACKOFF_MS);
    const child = await startHealthy();
    nextChild = 'dies';
    exitUnasked(child, 1);
    await vi.advanceTimersByTimeAsync(70_000);

    // The first spawn and six restarts.
    expect(spawns).toHaveLength(7);
    const scheduledAt = eventsNamed('backend_restart_scheduled').map(({ at }) => at);
    expect(scheduledAt).toHaveLength(6);
    // Each restart spawns its wait after the failure that scheduled it.
    expect(spawns.slice(1).map(({ at }, i) => at - scheduledAt[i])).toEqual(BACKOFF_MS);
    expect(eventsNamed('backend_restart_gave_up')).toHaveLength(1);
    expect(serverRestartGaveUp()).toBe(true);
    expect(serverRestartPending()).toBe(false);
    expect(untilServerRestartSettles()).toBeNull();

    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(spawns).toHaveLength(7);
    expect(eventsNamed('backend_restart_gave_up')).toHaveLength(1);

    // A person's start gets the whole budget back.
    resetServerRestartBudget();
    expect(serverRestartGaveUp()).toBe(false);
    nextChild = 'healthy';
    expect((await settle(startServer({ port: PORT }))).ok).toBe(true);
    expect(spawns).toHaveLength(8);
  });

  it.each([
    [120_000, 1_000],
    [119_999, 2_000],
  ])('gives a sidecar that stayed healthy %i ms before it died a restart after %i ms', async (healthyMs, delayMs) => {
    let healthyAt = 0;
    // The hook takes a while, so an anchor moved to its end would miss by 50 ms.
    setServerStartedHook(async () => {
      healthyAt = Date.now();
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    const first = await startHealthy();
    exitUnasked(first, 1);
    // The first restart comes up.
    await vi.advanceTimersByTimeAsync(2_000);
    expect(spawns).toHaveLength(2);
    expect(isServerRunning()).toBe(true);

    await vi.advanceTimersByTimeAsync(healthyAt + healthyMs - Date.now());
    const crashAt = Date.now();
    exitUnasked(spawns[1].child, 1);
    await vi.advanceTimersByTimeAsync(delayMs - 1);
    expect(spawns).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(spawns).toHaveLength(3);
    expect(spawns[2].at - crashAt).toBe(delayMs);
  });

  it('does not restart once a stop lands before the timer fires', async () => {
    const child = await startHealthy();
    exitUnasked(child, 1);
    const restarted = untilServerRestartSettles();

    await settle(stopServer());
    expect(serverRestartPending()).toBe(false);
    expect(serverState().restarting).toBe(false);
    await expect(restarted).resolves.toBe('cancelled');
    await vi.advanceTimersByTimeAsync(SERVER_RESTART_BUDGET_RESET_MS);
    expect(spawns).toHaveLength(1);
  });

  /* The Code view asks for a start before its requests, with no byPerson. */
  describe("a window's start", () => {
    it('waits for a pending restart and starts nothing beside it', async () => {
      const child = await startHealthy();
      exitUnasked(child, 1);

      const result = await settle(startServerForWindow());

      expect(result.ok).toBe(true);
      expect(spawns).toHaveLength(2);
      expect(isServerRunning()).toBe(true);
    });

    it('starts nothing once a Stop ends the restart it waited for', async () => {
      const child = await startHealthy();
      exitUnasked(child, 1);
      const viewStart = startServerForWindow();

      await settle(stopServer());
      const result = await settle(viewStart);
      await vi.advanceTimersByTimeAsync(SERVER_RESTART_BUDGET_RESET_MS);

      expect(result.ok).toBe(false);
      expect(spawns).toHaveLength(1);
      expect(isServerRunning()).toBe(false);
      // The person stopped a crash, and its output stays for the panel they open next.
      expect(getServerDiagnostics().lastCrash).not.toBeNull();
    });

    it("starts nothing after a person's Stop until the person starts the sidecar", async () => {
      const child = await startHealthy();
      exitUnasked(child, 1);
      const viewStart = startServerForWindow();

      await settle(stopServerForPerson());
      const waited = await settle(viewStart);
      // The Code view asks again on each read that fails after the Stop.
      const later = await settle(startServerForWindow());
      await vi.advanceTimersByTimeAsync(SERVER_RESTART_BUDGET_RESET_MS);
      const muchLater = await settle(startServerForWindow());

      expect(waited).toEqual({ ok: false, stoppedByPerson: true });
      expect(later).toEqual({ ok: false, stoppedByPerson: true });
      expect(muchLater).toEqual({ ok: false, stoppedByPerson: true });
      expect(spawns).toHaveLength(1);
      expect(isServerRunning()).toBe(false);

      expect((await settle(startServerForWindow({ byPerson: true }))).ok).toBe(true);
      expect((await settle(startServerForWindow())).ok).toBe(true);
      expect(spawns).toHaveLength(2);
    });

    it("ends a person's Stop once another start brings the sidecar up", async () => {
      await startHealthy();
      await settle(stopServerForPerson());
      expect((await settle(startServerForWindow())).ok).toBe(false);

      // A start main runs itself, such as an install's, brings the sidecar back.
      expect((await settle(startServer())).ok).toBe(true);
      exitUnasked(spawns[1].child, 1);
      await vi.advanceTimersByTimeAsync(1_000);

      // The supervisor restarts it, and a window's start finds it up.
      expect(spawns).toHaveLength(3);
      expect((await settle(startServerForWindow())).ok).toBe(true);
      expect(spawns).toHaveLength(3);
    });

    it("starts nothing after a give-up, while a person's Start starts with the whole budget", async () => {
      const child = await startHealthy();
      nextChild = 'dies';
      exitUnasked(child, 1);
      const viewStart = startServerForWindow();
      await vi.advanceTimersByTimeAsync(70_000);
      expect(serverRestartGaveUp()).toBe(true);

      expect((await settle(viewStart)).ok).toBe(false);
      expect((await settle(startServerForWindow())).ok).toBe(false);
      expect(spawns).toHaveLength(7);

      nextChild = 'healthy';
      expect(getServerDiagnostics().lastCrash).not.toBeNull();
      expect((await settle(startServerForWindow({ byPerson: true }))).ok).toBe(true);
      expect(spawns).toHaveLength(8);
      expect(serverRestartGaveUp()).toBe(false);
      // A person's Start drops the crash they have seen, so a later failure shows only its own log.
      expect(getServerDiagnostics().lastCrash).toBeNull();
      // The whole budget: the next crash waits the first delay again.
      const crashAt = Date.now();
      exitUnasked(spawns[7].child, 1);
      await vi.advanceTimersByTimeAsync(1_000);
      expect(spawns).toHaveLength(9);
      expect(spawns[8].at - crashAt).toBe(1_000);
    });
  });

  it('gives the next crash the whole budget after a stop, and keeps the spent budget when supervision ends', async () => {
    // Each restart waits its delay, then comes up.
    async function crashAndComeBack(delayMs: number): Promise<void> {
      exitUnasked(spawns[spawns.length - 1].child, 1);
      await vi.advanceTimersByTimeAsync(delayMs + 500);
      expect(isServerRunning()).toBe(true);
    }
    await startHealthy();

    // Supervision ends, as for a quit that did not follow, so a crash stays
    // down until a view's start brings the sidecar up and arms it again.
    await crashAndComeBack(1_000);
    await crashAndComeBack(2_000);
    endServerSupervision();
    exitUnasked(spawns[spawns.length - 1].child, 1);
    expect(serverRestartPending()).toBe(false);
    expect((await settle(startServerForWindow())).ok).toBe(true);
    let crashAt = Date.now();
    exitUnasked(spawns[spawns.length - 1].child, 1);
    await vi.advanceTimersByTimeAsync(4_000);
    expect(spawns[spawns.length - 1].at - crashAt).toBe(4_000);

    // A stop gives the budget back.
    await settle(stopServer());
    await startHealthy();
    crashAt = Date.now();
    exitUnasked(spawns[spawns.length - 1].child, 1);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(spawns[spawns.length - 1].at - crashAt).toBe(1_000);
  });

  it('does not restart when a stop lands while the restart waits behind a held scope', async () => {
    const child = await startHealthy();
    exitUnasked(child, 1);
    const scope = holdLifecycle();
    try {
      await scope.entered;
      await vi.advanceTimersByTimeAsync(1_000);
      // The timer fired, and its start waits behind the scope.
      expect(spawns).toHaveLength(1);
      expect(serverRestartPending()).toBe(true);

      const stopping = stopServer();
      expect(serverRestartPending()).toBe(false);
      scope.release();
      await settle(Promise.all([stopping, scope.done]));
      await vi.advanceTimersByTimeAsync(SERVER_RESTART_BUDGET_RESET_MS);
      expect(spawns).toHaveLength(1);
    } finally {
      // A scope left held would block every later test's start and stop.
      scope.release();
    }
  });

  it.each([
    ['before the restart timer fires', 0],
    ['after the restart timer queued its start behind the stop', 1_000],
  ] as const)('lets a queued stop win over a crash that lands while it waits behind a held scope (%s)', async (_when, waitMs) => {
    const child = await startHealthy();
    const scope = holdLifecycle();
    try {
      await scope.entered;
      const stopping = stopServer();
      exitUnasked(child, 1);
      expect(serverRestartPending()).toBe(true);
      await vi.advanceTimersByTimeAsync(waitMs);
      expect(spawns).toHaveLength(1);

      scope.release();
      await settle(Promise.all([stopping, scope.done]));
      expect(serverRestartPending()).toBe(false);
      await vi.advanceTimersByTimeAsync(SERVER_RESTART_BUDGET_RESET_MS);
      expect(spawns).toHaveLength(1);
    } finally {
      scope.release();
    }
  });

  it('does not restart after a forced reap, of a dead sidecar or of a live one', async () => {
    const first = await startHealthy();
    exitUnasked(first, 1);
    await forceReapServer();
    expect(serverRestartPending()).toBe(false);
    await vi.advanceTimersByTimeAsync(SERVER_RESTART_BUDGET_RESET_MS);
    expect(spawns).toHaveLength(1);

    await startHealthy();
    await forceReapServer();
    await vi.advanceTimersByTimeAsync(SERVER_RESTART_BUDGET_RESET_MS);
    expect(spawns).toHaveLength(2);
    expect(serverRestartPending()).toBe(false);
  });

  it('starts nothing once supervision ends, for a restart already waiting', async () => {
    const child = await startHealthy();
    exitUnasked(child, 1);
    endServerSupervision();
    expect(serverRestartPending()).toBe(false);
    await vi.advanceTimersByTimeAsync(SERVER_RESTART_BUDGET_RESET_MS);
    expect(spawns).toHaveLength(1);
    expect(eventsNamed('backend_restart_scheduled')).toHaveLength(1);
  });

  it('starts nothing for a sidecar that dies after supervision ended', async () => {
    const child = await startHealthy();
    endServerSupervision();
    exitUnasked(child, 1);
    expect(serverRestartPending()).toBe(false);
    await vi.advanceTimersByTimeAsync(SERVER_RESTART_BUDGET_RESET_MS);
    expect(spawns).toHaveLength(1);
    expect(eventsNamed('backend_restart_scheduled')).toHaveLength(0);
  });

  /* A quit that did not follow, such as a cancelled logout or an update that
     failed to install, ends with a start. That start arms the supervisor again. */
  it('arms the supervisor again once a start comes up after supervision ended', async () => {
    await startHealthy();
    endServerSupervision();
    await settle(stopServer());
    const second = await startHealthy();
    exitUnasked(second, 1);
    expect(serverRestartPending()).toBe(true);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(spawns).toHaveLength(3);
  });

  /* A macOS or Linux shutdown or an update's quit holds restarts back for a
     while, since each can fail to follow: another app cancels the logout, or
     the installer fails after the quit began. */
  describe('a hold from a shutdown or an update', () => {
    it('restarts a sidecar that dies after the hold, as a cancelled logout leaves it', async () => {
      const child = await startHealthy();
      holdServerSupervision();
      await vi.advanceTimersByTimeAsync(SERVER_SUPERVISION_HOLD_MS);
      exitUnasked(child, null, 'SIGTERM');
      expect(serverRestartPending()).toBe(true);
      expect(eventsNamed('backend_restart_scheduled').map(({ event }) => event.duration_ms)).toEqual([1_000]);
      await vi.advanceTimersByTimeAsync(1_000);
      expect(spawns).toHaveLength(2);
    });

    it('restarts a sidecar that dies during the hold once the hold ends, and not before', async () => {
      const child = await startHealthy();
      holdServerSupervision();
      await vi.advanceTimersByTimeAsync(10_000);
      exitUnasked(child, 1);
      expect(serverRestartPending()).toBe(true);
      expect(eventsNamed('backend_restart_scheduled').map(({ event }) => event.duration_ms))
        .toEqual([SERVER_SUPERVISION_HOLD_MS - 10_000]);
      await vi.advanceTimersByTimeAsync(SERVER_SUPERVISION_HOLD_MS - 10_000 - 1);
      expect(spawns).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(spawns).toHaveLength(2);
    });

    it('holds a restart that was already waiting until the hold ends', async () => {
      const child = await startHealthy();
      exitUnasked(child, 1);
      holdServerSupervision();
      await vi.advanceTimersByTimeAsync(1_000);
      expect(spawns).toHaveLength(1);
      expect(serverRestartPending()).toBe(true);
      expect(eventsNamed('backend_restart_held')).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(SERVER_SUPERVISION_HOLD_MS - 1_000);
      expect(spawns).toHaveLength(2);
    });

    it('starts nothing when the quit lands while a held restart waits', async () => {
      const child = await startHealthy();
      exitUnasked(child, 1);
      holdServerSupervision();
      await vi.advanceTimersByTimeAsync(1_000);
      expect(eventsNamed('backend_restart_held')).toHaveLength(1);
      endServerSupervision();
      expect(serverRestartPending()).toBe(false);
      await vi.advanceTimersByTimeAsync(SERVER_RESTART_BUDGET_RESET_MS);
      expect(spawns).toHaveLength(1);
    });

    it.skipIf(process.platform === 'win32')('holds a restart that was ending the dead group when the hold began', async () => {
      let groupEnded!: (gone: boolean) => void;
      const endGroup = vi.spyOn(serverOs, 'endGroup').mockImplementation(() => new Promise<boolean>((resolve) => {
        groupEnded = resolve;
      }));
      try {
        const child = await startHealthy();
        exitUnasked(child, 1);
        await vi.advanceTimersByTimeAsync(1_000);
        expect(endGroup).toHaveBeenCalledTimes(1);
        holdServerSupervision();
        groupEnded(true);
        await vi.advanceTimersByTimeAsync(0);
        expect(spawns).toHaveLength(1);
        expect(eventsNamed('backend_restart_held')).toHaveLength(1);
        await vi.advanceTimersByTimeAsync(SERVER_SUPERVISION_HOLD_MS - 1);
        expect(spawns).toHaveLength(1);
        await vi.advanceTimersByTimeAsync(1);
        expect(spawns).toHaveLength(2);
        // The group ended once, before the hold, so the held restart skips it.
        expect(endGroup).toHaveBeenCalledTimes(1);
      } finally {
        endGroup.mockRestore();
      }
    });

    it('starts nothing when the quit follows the hold', async () => {
      const child = await startHealthy();
      holdServerSupervision();
      exitUnasked(child, null, 'SIGTERM');
      endServerSupervision();
      expect(serverRestartPending()).toBe(false);
      await vi.advanceTimersByTimeAsync(SERVER_RESTART_BUDGET_RESET_MS);
      expect(spawns).toHaveLength(1);
    });

    it('lets a start that comes up end the hold', async () => {
      await startHealthy();
      holdServerSupervision();
      await settle(stopServer());
      const second = await startHealthy();
      exitUnasked(second, 1);
      expect(eventsNamed('backend_restart_scheduled').map(({ event }) => event.duration_ms)).toEqual([1_000]);
    });
  });

  it('does not restart when a stop inside a maintenance scope lands while the restart waits', async () => {
    const child = await startHealthy();
    exitUnasked(child, 1);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const maintenance = withServerMaintenance(async () => { await gate; await stopServer(); });
    try {
      await vi.advanceTimersByTimeAsync(1_000);
      expect(spawns).toHaveLength(1);

      release();
      await settle(maintenance);
      await vi.advanceTimersByTimeAsync(SERVER_RESTART_BUDGET_RESET_MS);
      expect(spawns).toHaveLength(1);
      expect(serverRestartPending()).toBe(false);
    } finally {
      release();
    }
  });

  /* Windows doesn't spawn the sidecar detached, and the restart can't end a
     dead launcher's python, which keeps the port until it reads its closed stdin. */
  describe('on Windows', () => {
    beforeEach(() => {
      execHandler = (cmd) => (cmd === 'netstat' ? { err: null, stdout: '' } : { err: new Error('nothing found'), stdout: '' });
    });
    afterEach(() => {
      // Before the suite's own stop, which takes the POSIX path.
      setPlatform(originalPlatform);
      osState.portHeld = false;
    });

    it('waits for the port the dead sidecar held before the first restart', async () => {
      const child = await startHealthy();
      setPlatform('win32');
      osState.portHeld = true;
      exitUnasked(child, 1);

      await vi.advanceTimersByTimeAsync(1_000 + 2_000);
      expect(spawns).toHaveLength(1);
      osState.portHeld = false;
      await vi.advanceTimersByTimeAsync(500);
      expect(spawns).toHaveLength(2);
      expect(eventsNamed('backend_restart_scheduled')).toHaveLength(1);
    });

    it('waits at most 5 s for the port, and then starts anyway', async () => {
      const child = await startHealthy();
      setPlatform('win32');
      osState.portHeld = true;
      exitUnasked(child, 1);

      await vi.advanceTimersByTimeAsync(1_000 + 4_900);
      expect(spawns).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(600);
      expect(spawns).toHaveLength(2);
    });
  });

  it('does not restart a child that dies during its own start', async () => {
    nextChild = 'dies';
    expect((await settle(startServer({ port: PORT }))).ok).toBe(false);

    await vi.advanceTimersByTimeAsync(SERVER_RESTART_BUDGET_RESET_MS);
    expect(spawns).toHaveLength(1);
    expect(serverRestartPending()).toBe(false);
    expect(eventsNamed('backend_restart_scheduled')).toEqual([]);
  });

  it('does not restart for an old child that exits after its replacement came up', async () => {
    const old = await startHealthy();
    // It ignores both signals, so the stop gives up on it and clears the slot.
    stubborn.add(old);
    await settle(stopServer(), 100);
    const replacement = await startHealthy();

    exitUnasked(old, 1);
    await vi.advanceTimersByTimeAsync(SERVER_RESTART_BUDGET_RESET_MS);
    expect(spawns).toHaveLength(2);
    expect(spawns[1].child).toBe(replacement);
    expect(isServerRunning()).toBe(true);
    expect(serverRestartPending()).toBe(false);
  });

  it.each([500, 999])('makes one new spawn when a start at +%i ms races the restart timer', async (atMs) => {
    const child = await startHealthy();
    exitUnasked(child, 1);
    await vi.advanceTimersByTimeAsync(atMs);

    expect((await settle(startServer({ port: PORT }))).ok).toBe(true);
    await vi.advanceTimersByTimeAsync(SERVER_RESTART_BUDGET_RESET_MS);
    expect(spawns).toHaveLength(2);
    expect(isServerRunning()).toBe(true);
    expect(serverRestartPending()).toBe(false);
  });

  it('holds a restart that comes due during a maintenance scope until the scope ends', async () => {
    const child = await startHealthy();
    exitUnasked(child, 1);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const maintenance = withServerMaintenance(() => gate);
    try {
      await vi.advanceTimersByTimeAsync(10_000);
      expect(spawns).toHaveLength(1);

      release();
      await settle(maintenance);
      await vi.advanceTimersByTimeAsync(1_000);
      expect(spawns).toHaveLength(2);
      expect(isServerRunning()).toBe(true);
      expect(serverRestartPending()).toBe(false);
    } finally {
      release();
    }
  });

  it('starts nothing more when the maintenance scope a restart waited behind started a sidecar itself', async () => {
    const child = await startHealthy();
    exitUnasked(child, 1);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const maintenance = withServerMaintenance(async () => { await gate; return startServer({ port: PORT }); });
    try {
      await vi.advanceTimersByTimeAsync(1_000);
      expect(spawns).toHaveLength(1);

      release();
      expect((await settle(maintenance)).ok).toBe(true);
      await vi.advanceTimersByTimeAsync(SERVER_RESTART_BUDGET_RESET_MS);
      expect(spawns).toHaveLength(2);
      expect(isServerRunning()).toBe(true);
      expect(serverRestartPending()).toBe(false);
    } finally {
      release();
    }
  });

  it('pushes a crash, a restart that runs only once its hand-over ends, and a stop', async () => {
    const states: ServerState[] = [];
    setServerStateListener((state) => { states.push(state); });
    let gateHandOver = false;
    let handingOver = false;
    let handOver!: () => void;
    setServerStartedHook(() => (gateHandOver
      ? new Promise<void>((resolve) => { handingOver = true; handOver = resolve; })
      : Promise.resolve()));

    const child = await startHealthy();
    expect(states).toEqual([STARTING, RUNNING]);

    exitUnasked(child, 1);
    expect(states.at(-1)).toEqual(RESTARTING);
    expect(serverState()).toEqual(RESTARTING);

    // The restart proves the secret; its credential hand-over waits.
    gateHandOver = true;
    await vi.advanceTimersByTimeAsync(2_000);
    expect(handingOver).toBe(true);
    expect(states.slice(2)).toEqual([RESTARTING, STARTING]);
    expect(serverState()).toEqual(STARTING);

    handOver();
    await vi.advanceTimersByTimeAsync(0);
    expect(states.slice(2)).toEqual([RESTARTING, STARTING, RUNNING]);
    expect(serverState()).toEqual(RUNNING);

    await settle(stopServer());
    expect(states.slice(2)).toEqual([RESTARTING, STARTING, RUNNING, STOPPING, STOPPED]);
    expect(serverState()).toEqual(STOPPED);
  });

  it('pushes the give-up as neither running nor restarting', async () => {
    const states: ServerState[] = [];
    setServerStateListener((state) => { states.push(state); });
    const child = await startHealthy();
    nextChild = 'dies';
    exitUnasked(child, 1);
    await vi.advanceTimersByTimeAsync(70_000);

    expect(serverRestartGaveUp()).toBe(true);
    expect(states).toEqual([STARTING, RUNNING, RESTARTING, STOPPED]);
    expect(serverState()).toEqual(STOPPED);
  });

  it('shows a start that races the restart as running only once its hand-over ends', async () => {
    const child = await startHealthy();
    const states: ServerState[] = [];
    setServerStateListener((state) => { states.push(state); });
    let handingOver = false;
    let handOver!: () => void;
    setServerStartedHook(() => new Promise<void>((resolve) => { handingOver = true; handOver = resolve; }));

    exitUnasked(child, 1);
    await vi.advanceTimersByTimeAsync(999);
    // A start lands just before the restart's timer, whose start then queues
    // behind it and finds nothing to do.
    const started = startServer({ port: PORT });
    try {
      await vi.advanceTimersByTimeAsync(1_000);
      expect(handingOver).toBe(true);
      expect(states.filter((state) => state.running)).toEqual([]);
      expect(serverState()).toEqual(STARTING);

      handOver();
      expect((await settle(started)).ok).toBe(true);
      expect(serverState()).toEqual(RUNNING);
    } finally {
      if (handingOver) handOver();
    }
  });

  it('appends a restart to the log of the crash it recovers from, and keeps that output as lastCrash', async () => {
    const logPath = getServerLogPath();
    const output = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    try {
      const child = await startHealthy();
      expect(fs.renameSync).toHaveBeenCalledWith(logPath, `${logPath}.1`);
      expect(fs.createWriteStream).toHaveBeenLastCalledWith(logPath, { flags: 'w' });
      child.stderr.emit('data', Buffer.from('Traceback (most recent call last): boom\n'));

      const crashAt = Date.now();
      exitUnasked(child, 1);
      vi.mocked(fs.renameSync).mockClear();
      vi.mocked(fs.createWriteStream).mockClear();
      await vi.advanceTimersByTimeAsync(2_000);
      expect(isServerRunning()).toBe(true);
      expect(fs.createWriteStream).toHaveBeenCalledWith(logPath, { flags: 'a' });
      expect(fs.renameSync).not.toHaveBeenCalledWith(logPath, expect.anything());

      spawns[1].child.stderr.emit('data', Buffer.from('restarted\n'));
      const diagnostics = getServerDiagnostics();
      expect(diagnostics.recentLog).toBe('restarted\n');
      expect(diagnostics.lastCrash).toEqual({
        at: crashAt, exitCode: 1, exitSignal: null, log: expect.stringContaining('boom'),
      });

      // A start the supervisor did not make still rotates the log.
      await settle(stopServer());
      vi.mocked(fs.renameSync).mockClear();
      vi.mocked(fs.createWriteStream).mockClear();
      await startHealthy();
      expect(fs.renameSync).toHaveBeenCalledWith(logPath, `${logPath}.1`);
      expect(fs.createWriteStream).toHaveBeenCalledWith(logPath, { flags: 'w' });
    } finally {
      output.mockRestore();
    }
  });

  it.skipIf(process.platform === 'win32')('ends what is left of the dead sidecar\'s process group before the restart spawns', async () => {
    let groupEnding = false;
    let groupEnded!: (gone: boolean) => void;
    const endGroup = vi.spyOn(serverOs, 'endGroup').mockImplementation(() => new Promise<boolean>((resolve) => {
      groupEnding = true;
      groupEnded = resolve;
    }));
    try {
      const child = await startHealthy();
      exitUnasked(child, 1);
      await vi.advanceTimersByTimeAsync(1_000);
      expect(groupEnding).toBe(true);
      expect(endGroup).toHaveBeenCalledWith(child.pid, expect.any(Number));

      // A member of the group may still hold the port, so the start waits.
      await vi.advanceTimersByTimeAsync(5_000);
      expect(spawns).toHaveLength(1);
      groupEnded(true);
      await vi.advanceTimersByTimeAsync(0);
      expect(spawns).toHaveLength(2);
      expect(endGroup).toHaveBeenCalledTimes(1);
    } finally {
      endGroup.mockRestore();
    }
  });

  it('no longer reports a give-up once another start brings the sidecar up', async () => {
    // app.ts answers server:start (not a person's) with running: false while
    // serverRestartGaveUp() holds, so a stale give-up hides a running sidecar.
    const child = await startHealthy();
    nextChild = 'dies';
    exitUnasked(child, 1);
    await vi.advanceTimersByTimeAsync(70_000);
    expect(serverRestartGaveUp()).toBe(true);

    // A start that is not a person's, such as the one a sign-in makes.
    nextChild = 'healthy';
    expect((await settle(startServer({ port: PORT }))).ok).toBe(true);
    expect(isServerRunning()).toBe(true);
    expect(serverRestartGaveUp()).toBe(false);
  });
});

describe('a local data store the backend will not open', () => {
  const DB = '/tmp/cowork-test-home/orgs/org-b/cowork.db';
  const SET_ASIDE = 'cowork.db.set-aside-20261217T101509Z';

  beforeEach(() => {
    accountState.orgEnv = { DATABASE_URI: `sqlite:///${DB}` };
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    await stopServer();
  });

  /* The line cowork-server prints before it exits 3 over its data store: the
     refusal prefix, the code in brackets, then a sentence. A literal, since
     this repository cannot import the server's code. */
  function refusalLine(code: string): string {
    return `cowork-server: [${code}] the local data store could not be opened\n`;
  }

  /* Each spawn runs the next plan: 'healthy' answers /health as the server
     this start spawned, and anything else is printed on stderr before the
     server exits 3. A spawn past the last plan repeats it. */
  function spawnInTurn(...plans: Array<'healthy' | string>): void {
    let turn = 0;
    vi.mocked(cp.spawn).mockImplementation((() => {
      const plan = plans[Math.min(turn, plans.length - 1)];
      turn += 1;
      const child = makeChild();
      setTimeout(() => {
        if (plan === 'healthy') { healthUp = true; return; }
        child.stderr.emit('data', Buffer.from(plan));
        child.exitCode = 3;
        child.emit('exit', 3, null);
      }, 0);
      return child as never;
    }) as never);
  }

  function spawnEnv(call: number): NodeJS.ProcessEnv {
    return (vi.mocked(cp.spawn).mock.calls[call][2] as cp.SpawnOptions).env ?? {};
  }

  async function failedStart(): Promise<void> {
    const output = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    try {
      expect((await startServer({ port: PORT, readyTimeoutMs: 5_000 })).ok).toBe(false);
    } finally {
      output.mockRestore();
    }
  }

  /* Runs an action whose start may print the server's refusal. */
  async function quietly<T>(action: () => Promise<T>): Promise<T> {
    const output = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    try {
      return await action();
    } finally {
      output.mockRestore();
    }
  }

  it.each(Object.values(DATA_STORE_REFUSALS))('classifies an exit that prints %s, and keeps the code and the store beside the error', async (code) => {
    spawnInTurn(refusalLine(code));

    await failedStart();

    const diagnostics = getServerDiagnostics();
    expect(diagnostics.lastErrorKind).toBe('data-store');
    expect(diagnostics.dataStoreRefusal).toBe(code);
    expect(diagnostics.dataStorePath).toBe(DB);
    expect(diagnostics.lastExitCode).toBe(3);
    expect(diagnostics.lastError).toMatch(new RegExp(`^The backend exited while starting up \\(code 3\\) after [0-9.]+s\\. cowork-server: \\[${code}\\] the local data store could not be opened$`));
  });

  it.each([
    ['a refusal with no code', 'cowork-server: the pre-migration backup could not be written\n'],
    ['a code this build does not know', 'cowork-server: [data_store_locked] another program holds the store\n'],
    ['a code outside the bracket', 'cowork-server: the update named data_store_newer could not run\n'],
  ])('keeps %s a plain exit', async (_name, line) => {
    spawnInTurn(line);

    await failedStart();

    const diagnostics = getServerDiagnostics();
    expect(diagnostics.lastErrorKind).toBe('exited');
    expect(diagnostics.dataStoreRefusal).toBeNull();
    expect(diagnostics.dataStorePath).toBeNull();
  });

  it('keeps a start that printed the refusal and did not exit a timeout, with nothing to set aside', async () => {
    const child = makeChild();
    vi.mocked(cp.spawn).mockImplementation((() => {
      setTimeout(() => child.stderr.emit('data', Buffer.from(refusalLine('data_store_newer'))), 0);
      return child as never;
    }) as never);

    const result = await quietly(() => startServer({ port: PORT, readyTimeoutMs: 300 }));

    expect(result.ok).toBe(false);
    expect(getServerDiagnostics()).toMatchObject({ lastErrorKind: 'timeout', dataStoreRefusal: null, dataStorePath: null });
    // The line was read: it is in the log, and it still makes no data-store failure.
    expect(getServerDiagnostics().recentLog).toContain('[data_store_newer]');
    expect(await startFreshDataStore()).toEqual({ ok: false, reason: 'not-a-data-store-failure' });
    expect(setAsideDataStore).not.toHaveBeenCalled();
  });

  it('leaves a refused credential clear the failure it is, with nothing to set aside or upgrade', async () => {
    spawnInTurn(`${PENDING_CLEAR_FAILURE_LOG}\n${refusalLine('data_store_unstamped')}`);

    await failedStart();

    expect(getServerDiagnostics()).toMatchObject({ lastErrorKind: 'credential-clear', dataStoreRefusal: null, dataStorePath: null });
    expect(await startFreshDataStore()).toEqual({ ok: false, reason: 'not-a-data-store-failure' });
    expect((await upgradeDataStoreAndStart()).running).toBe(false);
    expect(setAsideDataStore).not.toHaveBeenCalled();
    expect(cp.spawn).toHaveBeenCalledOnce();
  });

  it('forgets the refusal once a later start comes up', async () => {
    spawnInTurn(refusalLine('data_store_unstamped'), 'healthy');
    await failedStart();

    expect((await startServer({ port: PORT, readyTimeoutMs: 5_000 })).ok).toBe(true);

    expect(getServerDiagnostics()).toMatchObject({ lastErrorKind: null, dataStoreRefusal: null, dataStorePath: null });
  });

  describe('Back up and start fresh', () => {
    it.each(Object.values(DATA_STORE_REFUSALS))('sets the refused store aside after %s, then starts a server', async (code) => {
      spawnInTurn(refusalLine(code), 'healthy');
      await failedStart();

      const result = await startFreshDataStore();

      expect(result).toEqual({ ok: true, setAside: SET_ASIDE });
      expect(setAsideDataStore).toHaveBeenCalledOnce();
      expect(vi.mocked(setAsideDataStore).mock.calls[0][0]).toBe(DB);
      expect(vi.mocked(setAsideDataStore).mock.calls[0][1]).toBeInstanceOf(Date);
      expect(cp.spawn).toHaveBeenCalledTimes(2);
      expect(isServerRunning()).toBe(true);
      expect(spawnEnv(1)[UPGRADE_UNSTAMPED_STORE_ENV]).toBeUndefined();
    });

    it('renames nothing and starts nothing when the last start failed on something else', async () => {
      spawnInTurn('cowork-server: the pre-migration backup could not be written\n');
      await failedStart();

      const result = await startFreshDataStore();

      expect(result).toEqual({ ok: false, reason: 'not-a-data-store-failure' });
      expect(setAsideDataStore).not.toHaveBeenCalled();
      expect(cp.spawn).toHaveBeenCalledOnce();
    });

    it('renames nothing of a healthy store, running or stopped', async () => {
      spawnInTurn('healthy');
      expect((await startServer({ port: PORT, readyTimeoutMs: 5_000 })).ok).toBe(true);

      expect(await startFreshDataStore()).toEqual({ ok: false, reason: 'server-active' });
      await stopServer();
      expect(await startFreshDataStore()).toEqual({ ok: false, reason: 'not-a-data-store-failure' });

      expect(setAsideDataStore).not.toHaveBeenCalled();
      expect(cp.spawn).toHaveBeenCalledOnce();
    });

    it('sets the store aside once when two requests arrive together', async () => {
      spawnInTurn(refusalLine('data_store_newer'), 'healthy');
      await failedStart();

      const [first, second] = await Promise.all([startFreshDataStore(), startFreshDataStore()]);

      expect(first).toEqual({ ok: true, setAside: SET_ASIDE });
      expect(second).toEqual({ ok: false, reason: 'not-a-data-store-failure' });
      expect(setAsideDataStore).toHaveBeenCalledOnce();
      expect(cp.spawn).toHaveBeenCalledTimes(2);
    });

    it('sets nothing aside for a store that is not a SQLite file main can name', async () => {
      accountState.orgEnv = { DATABASE_URI: 'postgresql://user@host/cowork' };
      spawnInTurn(refusalLine('data_store_newer'));
      await failedStart();

      expect(await startFreshDataStore()).toEqual({ ok: false, reason: 'no-store-file' });

      expect(setAsideDataStore).not.toHaveBeenCalled();
      expect(cp.spawn).toHaveBeenCalledOnce();
    });

    it('starts nothing when the files could not be set aside, and can be asked again', async () => {
      spawnInTurn(refusalLine('data_store_migration_failed'), 'healthy');
      await failedStart();
      vi.mocked(setAsideDataStore).mockResolvedValueOnce({ ok: false, reason: 'target-exists' });

      expect(await startFreshDataStore()).toEqual({ ok: false, reason: 'target-exists' });
      expect(cp.spawn).toHaveBeenCalledOnce();
      expect(getServerDiagnostics().dataStoreRefusal).toBe('data_store_migration_failed');

      expect(await startFreshDataStore()).toEqual({ ok: true, setAside: SET_ASIDE });
      expect(cp.spawn).toHaveBeenCalledTimes(2);
    });

    it('names the set-aside file when the start after it fails', async () => {
      spawnInTurn(refusalLine('data_store_newer'), 'cowork-server: the launch hand-off on stdin has no window_proof\n');
      await failedStart();

      const result = await quietly(() => startFreshDataStore());

      expect(result).toMatchObject({ ok: false, reason: 'start-failed', setAside: SET_ASIDE });
      expect(result.ok === false && result.detail).toContain('has no window_proof');
      // The store was set aside once: a second request has nothing to move.
      expect(await startFreshDataStore()).toEqual({ ok: false, reason: 'not-a-data-store-failure' });
      expect(setAsideDataStore).toHaveBeenCalledOnce();
    });
  });

  describe('Upgrade this data', () => {
    it('starts one server with the upgrade variable, and no later start carries it', async () => {
      spawnInTurn(refusalLine('data_store_unstamped'), 'healthy');
      await failedStart();

      expect((await upgradeDataStoreAndStart()).running).toBe(true);

      expect(spawnEnv(0)[UPGRADE_UNSTAMPED_STORE_ENV]).toBeUndefined();
      expect(spawnEnv(1)[UPGRADE_UNSTAMPED_STORE_ENV]).toBe('true');
      expect(setAsideDataStore).not.toHaveBeenCalled();

      await stopServer();
      expect((await startServer({ port: PORT, readyTimeoutMs: 5_000 })).ok).toBe(true);
      expect(cp.spawn).toHaveBeenCalledTimes(3);
      expect(spawnEnv(2)[UPGRADE_UNSTAMPED_STORE_ENV]).toBeUndefined();
    });

    it('keeps an inherited upgrade variable out of every start a person did not ask for', async () => {
      vi.stubEnv(UPGRADE_UNSTAMPED_STORE_ENV, 'true');
      spawnInTurn('healthy');

      expect((await startServer({ port: PORT, readyTimeoutMs: 5_000 })).ok).toBe(true);

      expect(spawnEnv(0)[UPGRADE_UNSTAMPED_STORE_ENV]).toBeUndefined();
    });

    it('reports a failed upgrade as the failed start it is, and offers no second upgrade', async () => {
      spawnInTurn(refusalLine('data_store_unstamped'), refusalLine('data_store_migration_failed'));
      await failedStart();

      const result = await quietly(() => upgradeDataStoreAndStart());

      expect(result.running).toBe(false);
      expect(result.error).toContain('[data_store_migration_failed]');
      expect(getServerDiagnostics().dataStoreRefusal).toBe('data_store_migration_failed');
      expect(restoreMigrationBackup).toHaveBeenCalledTimes(2);
      expect((await upgradeDataStoreAndStart()).running).toBe(false);
      expect(cp.spawn).toHaveBeenCalledTimes(2);
    });

    it.each<DataStoreRefusal>(['data_store_newer', 'data_store_migration_failed'])('starts nothing after %s', async (code) => {
      spawnInTurn(refusalLine(code), 'healthy');
      await failedStart();

      const result = await upgradeDataStoreAndStart();

      expect(result.running).toBe(false);
      expect(result.error).toContain('nothing to upgrade');
      expect(cp.spawn).toHaveBeenCalledOnce();
    });

    it('starts nothing when the last start did not fail on the store, or a server runs', async () => {
      spawnInTurn('healthy');
      expect((await upgradeDataStoreAndStart()).running).toBe(false);
      expect(cp.spawn).not.toHaveBeenCalled();

      expect((await startServer({ port: PORT, readyTimeoutMs: 5_000 })).ok).toBe(true);
      const result = await upgradeDataStoreAndStart();

      expect(result.running).toBe(false);
      expect(result.error).toContain('already running or starting');
      expect(cp.spawn).toHaveBeenCalledOnce();
      expect(spawnEnv(0)[UPGRADE_UNSTAMPED_STORE_ENV]).toBeUndefined();
    });
  });
});
