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
import { EventEmitter } from 'events';
import * as cp from 'child_process';
import * as fs from 'fs';
import * as http from 'http';
import * as net from 'net';
import * as os from 'os';
import * as path from 'path';
import type { BeforeSendResponse } from 'electron';

vi.mock('electron', () => ({
  app: { isPackaged: true, getPath: () => '/tmp/cowork-test-logs' },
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
  buildKind: () => envState.kind,
  readEnvFile: () => ({
    ...(envState.authToken ? { COWORK_AUTH_TOKEN: envState.authToken } : {}),
    ...envState.accountVars,
  }),
}));
/** Only the root resolution is faked; the rest of account-data stays real so
 *  the owner token every other test in this file depends on is unchanged. */
const accountState = vi.hoisted(() => ({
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
}));
vi.mock('./account-data', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./account-data')>()),
  resolveAccountRoot: () => accountState.root,
  readActiveOrg: () => (accountState.orgStoreRoot ? 'org-b' : null),
  orgStoreRoot: (accountRoot: string) => accountState.orgStoreRoot ?? accountRoot,
  orgStoreEnv: () => accountState.orgEnv,
}));
vi.mock('./minds-urls', () => ({ MINDS_ENV_SLUG: '' }));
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
vi.mock('fs');
vi.mock('child_process');
vi.mock('http');
vi.mock('net');

import { app } from 'electron';
import {
  startServer,
  getServerDiagnostics,
  isServerRunning,
  resolveServerPort,
  stopServer,
  setServerStartedHook,
  ensureSidecarOnCurrentAccountRoot,
  sidecarIsOnCurrentStores,
  serverClearsPendingCredentials,
  forgetServerCapability,
  activeStoreRoot,
  activeAccountDataRoot,
  isServerStarting,
  runningServerPort,
  forceReapServer,
  untilServerStartSettles,
  acceptMigrationBackup,
  restoreMigrationBackupAfterStop,
} from './server-process';
import { cleanUpMigrationBackup, finishInterruptedRestore, restoreMigrationBackup } from './migration-backup';
import { credentialClearState } from './pending-credential-clear';
import { NON_PROD_POSTHOG_KEY } from './analytics-env';
import { authHeader, getServerAuthToken, getWindowProof } from './server-auth';
import { holdWhileServerStarts, serverTokenListener } from './server-token-listener';
import { APP_SECRET_HEADER, appSecretHeader, isAppSecretProtected, isCustomMcpAvailable, serverMayReceiveTokens } from './app-secret';
import { HANDOFF_PROTOCOL, WINDOW_PROOF_HEADER } from '../shared/server-launch';
import * as crypto from 'crypto';

const PORT = 27903;
/** What the OS hands back when resolveServerPort asks for a free port. Outside
 *  the per-user band so a test can tell a relocation from the preferred port. */
const FREE_PORT = 41999;
/** Where the install's owner secret lives under the test home. */
const OWNER_FILE = path.join('/tmp/cowork-test-home', '.server_owner');

/** The owner the latest spawn was stamped with: what that sidecar answers at
 *  /health. Differs from 'owner-token' for another account or organization. */
const spawnedOwner = (): string | null =>
  (vi.mocked(cp.spawn).mock.calls.at(-1)?.[2] as cp.SpawnOptions | undefined)?.env?.COWORK_SERVER_OWNER ?? null;

/** A stand-in for the spawned sidecar. Nothing is emitted until a test says
 *  so, so each test drives its own failure mode. */
function makeChild(): EventEmitter & { pid: number; stdin: FakeStdin; stdout: EventEmitter; stderr: EventEmitter; exitCode: number | null; killed: boolean; kill: (s?: unknown) => boolean } {
  const child = new EventEmitter() as ReturnType<typeof makeChild>;
  child.pid = 4242;
  child.stdin = makeStdin();
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.exitCode = null;
  child.killed = false;
  child.kill = () => { child.killed = true; return true; };
  return child;
}

/** The child's stdin: what was written, and whether it was closed. */
type FakeStdin = EventEmitter & { written: string; ended: boolean; write: (chunk: string) => boolean; end: (chunk?: string) => void };
function makeStdin(): FakeStdin {
  const stdin = new EventEmitter() as FakeStdin;
  stdin.written = '';
  stdin.ended = false;
  stdin.write = (chunk) => { stdin.written += chunk; return true; };
  stdin.end = (chunk) => { if (chunk) stdin.written += chunk; stdin.ended = true; };
  return stdin;
}

/** The hand-off a spawned child read on stdin: the last line written, since a
 *  test that hands the same fake child to two spawns sees both lines. */
interface WrittenHandoff { app_secret: string; auth_token: string; window_proof: string }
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

/** A /health answer with no owner field at all, as a server from before the
 *  owner echo sends. Not the same as '', an owner field left empty. */
const NO_OWNER_FIELD = Symbol('no owner field');
/** Owner token /health answers with, NO_OWNER_FIELD to leave the field out,
 *  or null to make every probe fail. */
let healthOwner: string | typeof NO_OWNER_FIELD | null = null;
/** Capabilities advertised by /health. Code Mode must not adopt a sidecar
 *  merely because it is healthy when the coding routes are absent. */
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
  envState.authToken = null;
  envState.accountVars = {};
  accountState.root = null;
  accountState.dataRoot = '/tmp/cowork-test-home';
  accountState.orgStoreRoot = null;
  accountState.orgEnv = {};
  execCalls = [];
  execHandler = () => ({ err: nothingListens(), stdout: '' });
  uvState.resolveUv = '/usr/bin/uv';
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, status: 200 }));

  // process.kill is the real global — killTree calls it directly, so without
  // this stub the POSIX branch would SIGTERM and then SIGKILL whatever process
  // group happens to own the fake child's pid on the machine running the
  // tests. Reporting success (rather than throwing) also keeps the code on the
  // group-kill path instead of falling through to child.kill().
  signals = [];
  vi.spyOn(process, 'kill').mockImplementation(((pid: number, signal?: string) => {
    signals.push([pid, String(signal)]);
    return true;
  }) as never);

  /* The packaged binary exists; no dev source tree does. The owner secret file
   * exists too and reads 'owner-token', so a sidecar spawned for the default
   * root is stamped 'owner-token', and a fake /health answering that is ours. */
  vi.mocked(fs.existsSync).mockImplementation((p) => String(p) === '/fake/bin/cowork-server' || String(p) === OWNER_FILE);
  vi.mocked(fs.readFileSync).mockReturnValue('owner-token\n' as never);
  vi.mocked(fs.mkdirSync).mockReturnValue(undefined as never);
  vi.mocked(fs.writeFileSync).mockReturnValue(undefined);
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
  // starts. A test opts into a healthy backend by flipping `healthOwner`.
  healthOwner = null;
  healthCapabilities = ['coding'];
  healthExtra = PAIRED_HEALTH;
  healthProof = 'valid';
  challengesSeen = [];
  vi.mocked(http.get).mockImplementation(((opts: { headers?: Record<string, string> }, cb: unknown) => {
    const owner = healthOwner;
    const challenge = opts?.headers?.['X-Cowork-App-Challenge'];
    if (challenge) challengesSeen.push(challenge);
    const proof = challenge && healthExtra.app_secret_protocol === HANDOFF_PROTOCOL ? proofFor(challenge) : undefined;
    const extra = { ...healthExtra, ...(proof ? { app_secret_proof: proof } : {}) };
    if (owner !== null && typeof cb === 'function') {
      const res = new EventEmitter() as EventEmitter & { statusCode: number; resume: () => void };
      res.statusCode = 200;
      res.resume = () => {};
      setTimeout(() => {
        (cb as (r: unknown) => void)(res);
        res.emit('data', JSON.stringify(owner === NO_OWNER_FIELD
          ? { capabilities: healthCapabilities, ...extra }
          : { owner, capabilities: healthCapabilities, ...extra }));
        res.emit('end');
      }, 0);
    }
    const req = {
      on: (event: string, handler: () => void) => {
        if (event === 'error' && owner === null) setTimeout(handler, 0);
        return req;
      },
      destroy: () => {},
    };
    return req as never;
  }) as never);
});

afterEach(() => {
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
      setTimeout(() => { healthOwner = 'owner-token'; }, 0);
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
      setTimeout(() => { healthOwner = 'owner-token'; }, 0);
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
      setTimeout(() => { healthOwner = 'owner-token'; child.exitCode = 0; child.emit('exit', 0); }, 0);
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
          healthOwner = 'owner-token';
          child.exitCode = 0;
          child.emit('exit', 0);
        }, 0);
        return child as never;
      }) as never);
    };
    const logPath = path.join('/tmp/cowork-test-logs', 'cowork-server.log');

    spawnRun('first run: inference 404\n');
    expect((await startServer({ port: PORT, readyTimeoutMs: 60_000 })).ok).toBe(true);
    await stopServer();
    healthOwner = null;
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
      setTimeout(() => { healthOwner = 'owner-token'; child.exitCode = 0; child.emit('exit', 0); }, 0);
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

  it('tracks a handed-off backend and replaces it if it later disappears', async () => {
    // On Windows the thing we spawn can hand off to a python child and exit.
    // Health is the authority: the server is up, so this is a start, not a
    // death — and it has to keep reading as running afterwards.
    const child = makeChild();
    vi.mocked(cp.spawn).mockImplementation((() => {
      setTimeout(() => {
        healthOwner = 'owner-token';
        child.exitCode = 0;
        child.emit('exit', 0);
      }, 0);
      return child as never;
    }) as never);

    const result = await startServer({ port: PORT, readyTimeoutMs: 60_000 });

    expect(result.ok).toBe(true);
    expect(isServerRunning()).toBe(true);
    expect(getServerDiagnostics().lastError).toBeNull();

    // The handed-off python has no ChildProcess handle. Once its health
    // endpoint disappears, a later ensure must spawn a replacement instead of
    // trusting the stale `serverStarted` flag forever.
    healthOwner = null;
    const replacement = makeChild();
    vi.mocked(cp.spawn).mockImplementation((() => {
      setTimeout(() => { healthOwner = 'owner-token'; }, 0);
      return replacement as never;
    }) as never);
    vi.mocked(process.kill).mockImplementation(((pid: number, signal?: string) => {
      signals.push([pid, String(signal)]);
      replacement.exitCode = 0;
      setTimeout(() => replacement.emit('exit', 0), 0);
      return true;
    }) as never);
    const spawnCount = vi.mocked(cp.spawn).mock.calls.length;

    const recovered = await startServer({ port: PORT, readyTimeoutMs: 5_000 });

    expect(recovered.ok).toBe(true);
    expect(vi.mocked(cp.spawn).mock.calls).toHaveLength(spawnCount + 1);
    await stopServer(); // leave the module's state clean for the next test
  });

  it('replaces an owned but incompatible sidecar instead of adopting its healthy port', async () => {
    healthOwner = 'owner-token';
    healthCapabilities = [];
    const child = makeChild();
    vi.mocked(cp.spawn).mockImplementation((() => {
      setTimeout(() => { healthCapabilities = ['coding']; }, 0);
      return child as never;
    }) as never);

    const result = await startServer({ port: PORT, readyTimeoutMs: 5_000 });

    expect(result.ok).toBe(true);
    expect(vi.mocked(cp.spawn)).toHaveBeenCalledTimes(1);
    vi.mocked(process.kill).mockImplementation(((pid: number, signal?: string) => {
      signals.push([pid, String(signal)]);
      child.exitCode = 0;
      setTimeout(() => child.emit('exit', 0), 0);
      return true;
    }) as never);
    await stopServer();
  });

  it('reports a freshly spawned incompatible backend immediately', async () => {
    healthOwner = 'owner-token';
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
      setTimeout(() => { healthOwner = 'owner-token'; }, 0);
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

  it('checkpoints coding tasks on a sidecar with no child handle before reaping it by port', async () => {
    // A launcher that hands off and exits leaves no ChildProcess handle, and
    // that branch of stopServer used to go straight to the port kill — the one
    // stop path with no checkpoint, on a sidecar that may hold live tasks.
    const child = makeChild();
    vi.mocked(cp.spawn).mockImplementation((() => {
      setTimeout(() => { healthOwner = spawnedOwner(); child.exitCode = 0; child.emit('exit', 0); }, 0);
      return child as never;
    }) as never);
    expect((await startServer({ port: PORT, readyTimeoutMs: 5_000 })).ok).toBe(true);
    vi.mocked(fetch).mockClear();
    vi.mocked(cp.execFile).mockClear();
    execCalls = [];

    await stopServer();

    const checkpoint = vi.mocked(fetch);
    expect(checkpoint).toHaveBeenCalledWith(
      `http://127.0.0.1:${PORT}/api/v1/coding/runtime/prepare-shutdown`,
      expect.objectContaining({ method: 'POST' }),
    );
    const reapIndex = execCalls.findIndex((c) => c.cmd === 'lsof' && c.args.includes(`tcp:${PORT}`));
    expect(reapIndex).toBeGreaterThanOrEqual(0);
    expect(checkpoint.mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(cp.execFile).mock.invocationCallOrder[reapIndex],
    );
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
    // A live child gets reaped by process GROUP, not by pid: the packaged
    // binary can have a python of its own, and killing only the leader is
    // what left an orphan holding the port.
    expect(signals).toContainEqual([-4242, 'SIGTERM']);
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

  it.each(STATE_WORDS)('finds the port holder when the state column is $shape', async ({ state }) => {
    setPlatform('win32');
    const child = makeChild();
    vi.mocked(cp.spawn).mockImplementation((() => child as never) as never);
    const netstat = [
      '',
      '  Proto  Local Address          Foreign Address        State            PID',
      `  TCP    127.0.0.1:${PORT}      0.0.0.0:0              ${state}          9911`,
      `  TCP    [::]:${PORT}           [::]:0                 ${state}          9911`,
      // Same local port, but a real peer: a connection to the server, not the
      // server. Must never be reaped.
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

    // Reaped before the spawn, and named as the port holder after the failure.
    const killed = execCalls.filter((c) => c.cmd === 'taskkill').flatMap((c) => c.args);
    expect(killed).toContain('9911');
    expect(killed).not.toContain('777');
    expect(killed).not.toContain('123');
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
  });
});

describe('resolveServerPort', () => {
  // stopServer clears the resolved-port memo so each case probes afresh.
  afterEach(async () => { await stopServer(); });

  it('moves off a port held by another install even when that server is too old to be compatible', async () => {
    // An owned server predating the coding capability probed as incompatible,
    // fell through to reap-and-respawn, and failed with EPERM then EADDRINUSE.
    healthOwner = 'someone-elses-token';
    healthCapabilities = [];

    const port = await resolveServerPort();

    expect(net.createServer).toHaveBeenCalled();
    expect(port).toBe(FREE_PORT);
  });

  it('keeps the preferred port for an owner-less legacy server so startServer can reap it', async () => {
    healthOwner = '';

    const port = await resolveServerPort();

    expect(net.createServer).not.toHaveBeenCalled();
    expect(port).not.toBe(FREE_PORT);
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
      setTimeout(() => { healthOwner = 'owner-token'; child.exitCode = 0; child.emit('exit', 0); }, 0);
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
describe('an answer from a listener this start did not stamp', () => {
  afterEach(async () => {
    setServerStartedHook(null);
    if (isServerRunning()) await stopServer();
  });

  /** A child that loses the bind to `owner`'s listener a few polls in. */
  function spawnLosingTo(owner: string | typeof NO_OWNER_FIELD): void {
    const child = makeChild();
    vi.mocked(cp.spawn).mockImplementation((() => {
      setTimeout(() => { healthOwner = owner; }, 0);
      setTimeout(() => { child.exitCode = 1; child.emit('exit', 1); }, 700);
      return child as never;
    }) as never);
  }

  it.each<[string, string | typeof NO_OWNER_FIELD]>([
    ['no owner field', NO_OWNER_FIELD],
    ['an empty owner', ''],
    ['another owner', 'someone-elses-token'],
  ])('does not read a healthy answer with %s as ready, and runs no hook', async (_label, owner) => {
    const hook = vi.fn();
    setServerStartedHook(hook);
    spawnLosingTo(owner);

    const result = await startServer({ port: PORT, readyTimeoutMs: 60_000 });

    expect(result.ok).toBe(false);
    expect(getServerDiagnostics().lastErrorKind).toBe('exited');
    expect(hook).not.toHaveBeenCalled();
    expect(isServerRunning()).toBe(false);
    expect(runningServerPort()).toBeNull();
  });

  /* The production shape: a listener this start did not spawn never received
   * the launch's app secret, so it answers without a proof of it. */
  it.each<[string, string | typeof NO_OWNER_FIELD]>([
    ['no owner field', NO_OWNER_FIELD],
    ['an empty owner', ''],
    ['another owner', 'someone-elses-token'],
    ['the stamped owner', 'owner-token'],
  ])('fails the start and runs no hook when a listener with %s cannot prove the secret', async (_label, owner) => {
    healthProof = 'none';
    const hook = vi.fn();
    setServerStartedHook(hook);
    spawnLosingTo(owner);

    const result = await startServer({ port: PORT, readyTimeoutMs: 60_000 });

    expect(result.ok).toBe(false);
    expect(hook).not.toHaveBeenCalled();
    expect(isServerRunning()).toBe(false);
    expect(runningServerPort()).toBeNull();
    expect(authHeader()).toEqual({});
  });

  it.each([
    ['another owner', 'someone-elses-token'],
    ['an empty owner', ''],
  ])('does not call the start too old on an incompatible answer with %s', async (_label, owner) => {
    healthCapabilities = [];
    spawnLosingTo(owner);

    const result = await startServer({ port: PORT, readyTimeoutMs: 60_000 });

    expect(result.ok).toBe(false);
    expect(getServerDiagnostics().lastErrorKind).toBe('exited');
  });

  /* A server from before the owner echo also predates the coding capability.
   * Failing the start runs no hook, so it need not wait for the child to exit. */
  it('calls the start too old at once on an answer with no owner field and no coding capability, and runs no hook', async () => {
    const hook = vi.fn();
    setServerStartedHook(hook);
    healthCapabilities = [];
    spawnLosingTo(NO_OWNER_FIELD);

    const result = await startServer({ port: PORT, readyTimeoutMs: 60_000 });

    expect(result.ok).toBe(false);
    expect(getServerDiagnostics().lastErrorKind).toBe('incompatible');
    expect(hook).not.toHaveBeenCalled();
  });
});

/*
 * cowork-server reads the owner it echoes from an unprefixed OWNER before
 * COWORK_SERVER_OWNER, so an OWNER inherited from the shell would stand in for
 * the stamped value and no start would read as ours.
 */
describe('the owner a spawned sidecar echoes', () => {
  afterEach(async () => {
    vi.unstubAllEnvs();
    if (isServerRunning()) await stopServer();
  });

  it('is the stamped owner even when the environment carries an OWNER of its own', async () => {
    vi.stubEnv('OWNER', 'from-the-shell');
    const child = makeChild();
    vi.mocked(cp.spawn).mockImplementation(((_cmd: string, _args: string[], opts: cp.SpawnOptions) => {
      setTimeout(() => {
        // What cowork-server echoes: OWNER when set, else COWORK_SERVER_OWNER.
        healthOwner = opts.env?.OWNER ?? opts.env?.COWORK_SERVER_OWNER ?? '';
        child.exitCode = 0;
        child.emit('exit', 0);
      }, 0);
      return child as never;
    }) as never);

    const result = await startServer({ port: PORT, readyTimeoutMs: 60_000 });

    expect(result.ok).toBe(true);
    expect(spawnedOwner()).toBe('owner-token');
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
      comeUp = () => { healthOwner = 'owner-token'; child.exitCode = 0; child.emit('exit', 0); };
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
      setTimeout(() => { healthOwner = spawnedOwner(); child.exitCode = 0; child.emit('exit', 0); }, 0);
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
      comeUp = () => { healthOwner = spawnedOwner(); child.exitCode = 0; child.emit('exit', 0); };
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
      setTimeout(() => { healthOwner = spawnedOwner(); child.exitCode = 0; child.emit('exit', 0); }, 0);
      return child as never;
    }) as never);
  }

  const spawnedEnv = (): Record<string, string> =>
    (vi.mocked(cp.spawn).mock.calls.at(-1)?.[2] as { env: Record<string, string> }).env;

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
      setTimeout(() => { healthOwner = 'owner-token'; child.exitCode = 0; child.emit('exit', 0); }, 0);
      return child as never;
    }) as never);
    await startServer({ port: PORT, readyTimeoutMs: 60_000 });
    return (vi.mocked(cp.spawn).mock.calls.at(-1)?.[2] as { env: Record<string, string> }).env;
  }

  it.each(['stable', 'preview', 'prod', 'dev'])('is left unset for a %s build', async (kind) => {
    expect(await spawnedEnvFor(kind)).not.toHaveProperty('SLACK_CONNECTOR_ENABLED');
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
      setTimeout(() => { healthOwner = 'owner-token'; child.exitCode = 0; child.emit('exit', 0); }, 0);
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
      setTimeout(() => { healthOwner = spawnedOwner(); child.exitCode = 0; child.emit('exit', 0); }, 0);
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

// Adoption matches the owner token exactly, so an orphan from another
// organization must not match — while OUR OWN stale orphan still must, or the
// documented rule breaks: it would keep the preferred port while we move to a
// random one and the renderer keeps reading the previous organization's data.
describe('adopting a sidecar across organizations', () => {
  afterEach(async () => {
    if (isServerRunning()) await stopServer();
  });

  function spawnHealthy(): void {
    const child = makeChild();
    vi.mocked(cp.spawn).mockImplementation((() => {
      setTimeout(() => { healthOwner = spawnedOwner(); child.exitCode = 0; child.emit('exit', 0); }, 0);
      return child as never;
    }) as never);
  }

  it('stamps a different owner for a partitioned organization', async () => {
    spawnHealthy();
    await startServer({ port: PORT, readyTimeoutMs: 60_000 });
    const owningOrg = spawnedOwner();
    await stopServer();

    accountState.orgStoreRoot = '/root/orgs/org-b';
    spawnHealthy();
    await startServer({ port: PORT, readyTimeoutMs: 60_000 });

    expect(spawnedOwner()).not.toBe(owningOrg);
  });

  it('stamps the owning organization exactly as before it was partitioned', async () => {
    // An install upgrading into this change must still adopt its own running
    // sidecar; a changed token there would strand the preferred port.
    spawnHealthy();
    await startServer({ port: PORT, readyTimeoutMs: 60_000 });
    const withNoRecord = spawnedOwner();
    await stopServer();

    accountState.orgStoreRoot = null;   // the organization that owns the root
    spawnHealthy();
    await startServer({ port: PORT, readyTimeoutMs: 60_000 });

    expect(spawnedOwner()).toBe(withNoRecord);
  });
});

describe('a store with a pending credential clear', () => {
  const MARKER = path.join('/tmp/cowork-test-home', '.pending-credential-clear');

  afterEach(async () => {
    if (isServerRunning()) await stopServer();
  });

  /** Spawns a sidecar that hands off and exits, then answers /health as the
   *  orphan it left behind, owned by this session. */
  async function leaveOwnOrphanRunning(): Promise<void> {
    const child = makeChild();
    vi.mocked(cp.spawn).mockImplementation((() => {
      setTimeout(() => { healthOwner = 'owner-token'; child.exitCode = 0; child.emit('exit', 0); }, 0);
      return child as never;
    }) as never);
    expect((await startServer({ port: PORT, readyTimeoutMs: 5_000 })).ok).toBe(true);
    const env = (vi.mocked(cp.spawn).mock.calls[0]?.[2] as cp.SpawnOptions).env ?? {};
    await stopServer();
    healthOwner = env.COWORK_SERVER_OWNER ?? null;
  }

  function markStore(): void {
    vi.mocked(fs.existsSync).mockImplementation((p) =>
      String(p) === '/fake/bin/cowork-server' || String(p) === MARKER);
  }

  function spawnFresh(): void {
    const fresh = makeChild();
    vi.mocked(cp.spawn).mockImplementation((() => fresh as never) as never);
  }

  /*
   * An adopted process never re-runs its startup, so it would keep serving the
   * keys the sign-out was supposed to remove.
   */
  it('replaces a running sidecar for that store instead of adopting it', async () => {
    await leaveOwnOrphanRunning();
    markStore();
    spawnFresh();

    expect((await startServer({ port: PORT, readyTimeoutMs: 5_000 })).ok).toBe(true);

    expect(cp.spawn).toHaveBeenCalledTimes(2);
  });

  it('fails the start when the sidecar it refused still holds the port', async () => {
    await leaveOwnOrphanRunning();
    markStore();
    spawnFresh();
    execHandler = (cmd) => (cmd === 'lsof' ? { err: null, stdout: '9999\n' } : { err: new Error('nothing found'), stdout: '' });

    const result = await startServer({ port: PORT, readyTimeoutMs: 5_000 });

    expect(result.ok).toBe(false);
    expect(cp.spawn).toHaveBeenCalledTimes(1);
    expect(getServerDiagnostics().lastErrorKind).toBe('credential-clear');
    expect(getServerDiagnostics().portHolderPid).toBe(9999);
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
  function spawnHandingOff(): void {
    vi.mocked(cp.spawn).mockImplementation((() => {
      const child = makeChild();
      setTimeout(() => { healthOwner = spawnedOwner(); child.exitCode = 0; child.emit('exit', 0); }, 0);
      return child as never;
    }) as never);
  }

  it('remembers whether the running sidecar clears a pending store itself', async () => {
    spawnHandingOff();
    expect((await startServer({ port: PORT, readyTimeoutMs: 5_000 })).ok).toBe(true);
    expect(serverClearsPendingCredentials()).toBe(false);
    await stopServer();

    healthOwner = null;
    healthCapabilities = ['coding', 'pending-credential-clear'];
    spawnHandingOff();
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
    spawnHandingOff();
    expect((await startServer({ port: PORT, readyTimeoutMs: 5_000 })).ok).toBe(true);
    expect(fs.writeFileSync).toHaveBeenCalledWith(recordPath, '', expect.anything());
    await stopServer();

    healthOwner = null;
    healthCapabilities = ['coding'];
    spawnHandingOff();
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
    spawnHandingOff();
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
    spawnHandingOff();
    expect((await startServer({ port: PORT, readyTimeoutMs: 5_000 })).ok).toBe(true);

    expect(fs.rmSync).not.toHaveBeenCalledWith(HELD_MARKER, expect.anything());
    expect(settledBeforeHook).toBe(true);
    setServerStartedHook(null);
  });

  it('settles the held markers when it replaces a running sidecar', async () => {
    await leaveOwnOrphanRunning();
    holdOneStore();
    healthCapabilities = ['coding'];

    expect((await startServer({ port: PORT, readyTimeoutMs: 5_000 })).ok).toBe(true);

    expect(cp.spawn).toHaveBeenCalledTimes(2);
    expect(fs.rmSync).toHaveBeenCalledWith(HELD_MARKER, { force: true });
  });

  /*
   * An answer recorded from the server being replaced must not decide a
   * sign-out that lands before the new one answers.
   */
  it('forgets the replaced server\'s answer, in this run and on disk', async () => {
    healthCapabilities = ['coding'];
    spawnHandingOff();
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
    spawnHandingOff();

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
      setTimeout(() => { healthExtra = extra; healthOwner = spawnedOwner(); child.exitCode = 0; child.emit('exit', 0); }, 0);
      return child as never;
    }) as never);
    return child;
  }

  it('writes one JSON line with the three values to stdin, closes it, and keeps them out of the env', async () => {
    const child = spawnAnswering({ app_secret_protocol: HANDOFF_PROTOCOL });

    expect((await startServer({ port: PORT, readyTimeoutMs: 5_000 })).ok).toBe(true);

    const opts = vi.mocked(cp.spawn).mock.calls[0][2] as cp.SpawnOptions;
    expect(opts.stdio).toEqual(['pipe', 'pipe', 'pipe']);
    expect(child.stdin.ended).toBe(true);
    const lines = child.stdin.written.split('\n');
    expect(lines).toHaveLength(2);
    expect(lines[1]).toBe('');
    const handoff = JSON.parse(lines[0]) as Record<string, unknown>;
    expect(Object.keys(handoff).sort()).toEqual(['app_secret', 'auth_token', 'window_proof']);
    const values = Object.values(handoff).map(String);
    for (const value of values) expect(value).toMatch(/^[0-9a-f]{64}$/);
    expect(new Set(values).size).toBe(3);
    expect(opts.env?.COWORK_APP_SECRET_STDIN).toBe('2');
    expect(Object.values(opts.env ?? {}).some((v) => values.some((value) => String(v).includes(value)))).toBe(false);
    expect(appSecretHeader()).toEqual({ [APP_SECRET_HEADER]: handoff.app_secret });
    expect(authHeader()).toEqual({ Authorization: `Bearer ${handoff.auth_token}`, [WINDOW_PROOF_HEADER]: handoff.window_proof });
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

  it.each([
    ['a server whose launcher handed off', true],
    ['a server it still supervises', false],
  ])("sends the stop's shutdown checkpoint to %s with the launch's token and proof, and drops both after it", async (_label, handsOff) => {
    const child = makeChild();
    vi.mocked(cp.spawn).mockImplementation((() => {
      setTimeout(() => {
        healthOwner = spawnedOwner();
        if (handsOff) { child.exitCode = 0; child.emit('exit', 0); }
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
    healthOwner = null;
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

  it('replaces a running server of its own that holds a secret from an earlier process', async () => {
    spawnAnswering({ app_secret_protocol: HANDOFF_PROTOCOL });
    await startServer({ port: PORT, readyTimeoutMs: 5_000 });
    await stopServer();
    // The orphan still answers /health as ours, with a secret this run cannot know.
    healthExtra = { app_secret_protocol: HANDOFF_PROTOCOL };
    await resolveServerPort();
    const fresh = spawnAnswering({ app_secret_protocol: HANDOFF_PROTOCOL });

    expect((await startServer({ port: PORT, readyTimeoutMs: 5_000 })).ok).toBe(true);

    expect(cp.spawn).toHaveBeenCalledTimes(2);
    expect(appSecretHeader()[APP_SECRET_HEADER]).toBe(JSON.parse(fresh.stdin.written).app_secret);
  });

  it('replaces a running server of its own without app_secret_protocol instead of adopting it', async () => {
    spawnAnswering({ app_secret_protocol: HANDOFF_PROTOCOL });
    await startServer({ port: PORT, readyTimeoutMs: 5_000 });
    await stopServer();
    /* The orphan still answers /health as ours, without the protocol, as a
       server from before the launch hand-off does. */
    healthExtra = {};
    const fresh = spawnAnswering({ app_secret_protocol: HANDOFF_PROTOCOL });

    expect((await startServer({ port: PORT, readyTimeoutMs: 5_000 })).ok).toBe(true);

    expect(cp.spawn).toHaveBeenCalledTimes(2);
    expect(execCalls.some((c) => c.cmd === 'lsof' && c.args.includes(`tcp:${PORT}`))).toBe(true);
    expect(appSecretHeader()[APP_SECRET_HEADER]).toBe(JSON.parse(fresh.stdin.written).app_secret);
  });

  it('fails the start rather than trusting the old server when it cannot be stopped', async () => {
    spawnAnswering({ app_secret_protocol: HANDOFF_PROTOCOL });
    await startServer({ port: PORT, readyTimeoutMs: 5_000 });
    await stopServer();
    execHandler = (cmd) => (cmd === 'lsof' ? { err: null, stdout: '9999\n' } : { err: new Error('nothing'), stdout: '' });

    const result = await startServer({ port: PORT, readyTimeoutMs: 5_000 });

    expect(result.ok).toBe(false);
    expect(getServerDiagnostics().lastError).toBe(`The previous Cowork server on port ${PORT} could not be stopped.`);
    expect(cp.spawn).toHaveBeenCalledTimes(1);
  });
});

describe('health proof', () => {
  afterEach(async () => {
    if (isServerRunning()) await stopServer();
    setServerStartedHook(null);
  });

  function spawnAnswering(extra: Record<string, unknown>, handOff = true): ReturnType<typeof makeChild> {
    const child = makeChild();
    vi.mocked(cp.spawn).mockImplementation((() => {
      setTimeout(() => {
        healthExtra = extra;
        healthOwner = spawnedOwner();
        if (handOff) { child.exitCode = 0; child.emit('exit', 0); }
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
    const child = spawnAnswering({ app_secret_protocol: HANDOFF_PROTOCOL }, false);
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
    expect(getServerDiagnostics().lastError).toBe('The backend did not prove it was started by this app, so it was stopped.');
    expect(signals).toContainEqual([-4242, 'SIGTERM']);
    expect(execCalls.some((c) => c.cmd === 'lsof' && c.args.includes(`tcp:${PORT}`))).toBe(true);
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

  it('re-verifies a handed-off server and replaces one that no longer proves the secret', async () => {
    spawnAnswering({ app_secret_protocol: HANDOFF_PROTOCOL });
    expect((await startServer({ port: PORT, readyTimeoutMs: 5_000 })).ok).toBe(true);
    expect(isAppSecretProtected()).toBe(true);

    // A stand-in now answers the port with our owner token but not our secret.
    healthProof = 'wrong';
    const fresh = makeChild();
    vi.mocked(cp.spawn).mockImplementation((() => {
      setTimeout(() => { healthProof = 'valid'; fresh.exitCode = 0; fresh.emit('exit', 0); }, 0);
      return fresh as never;
    }) as never);

    expect((await startServer({ port: PORT, readyTimeoutMs: 5_000 })).ok).toBe(true);

    expect(cp.spawn).toHaveBeenCalledTimes(2);
    expect(appSecretHeader()[APP_SECRET_HEADER]).toBe(JSON.parse(fresh.stdin.written).app_secret);
  });
});

describe('health proof per store, and after a crash', () => {
  afterEach(async () => {
    if (isServerRunning()) await stopServer();
  });

  it('sends no tokens after the server crashes, until a new one proves the secret', async () => {
    const crashed = makeChild();
    vi.mocked(cp.spawn).mockImplementation((() => {
      setTimeout(() => { healthExtra = { app_secret_protocol: HANDOFF_PROTOCOL }; healthOwner = spawnedOwner(); }, 0);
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
      setTimeout(() => { fresh.exitCode = 0; fresh.emit('exit', 0); }, 0);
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
      guard: { mayCarryServerToken: () => true },
      serverPort: () => PORT,
      token: getServerAuthToken,
      windowProof: getWindowProof,
      mainWindow: () => ({ id: 1, mainFrame: { frameTreeNodeId: 7 } }),
      viteDevPort: null,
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
    await vi.waitFor(() => expect(child.stdin.ended).toBe(true));
    await new Promise((resolve) => setTimeout(resolve, 300));
    const held = windowFetch();
    const before = { held: !held.isSent(), main: authHeader() };

    healthOwner = spawnedOwner();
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
    await vi.waitFor(() => expect(child.stdin.ended).toBe(true));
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
      setTimeout(() => { healthOwner = spawnedOwner(); }, 0);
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
      setTimeout(() => { fresh.exitCode = 0; fresh.emit('exit', 0); }, 0);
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
    await vi.waitFor(() => expect(child.stdin.ended).toBe(true));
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

  /* A sidecar that answers /health as the one this start spawned. Its
     launcher exits at once when it hands off, else on the stop's signal. */
  function spawnHealthy(handsOff: boolean): ReturnType<typeof makeChild> {
    const child = makeChild();
    vi.mocked(cp.spawn).mockImplementation((() => {
      setTimeout(() => {
        healthOwner = spawnedOwner();
        if (handsOff) { child.exitCode = 0; child.emit('exit', 0); }
      }, 0);
      return child as never;
    }) as never);
    vi.mocked(process.kill).mockImplementation(((pid: number, signal?: string) => {
      signals.push([pid, String(signal)]);
      if (child.exitCode === null) { child.exitCode = 0; setTimeout(() => child.emit('exit', 0), 0); }
      return true;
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

  /* The port proof the start handed finishInterruptedRestore. */
  function portProofOfLastStart(): () => Promise<boolean> {
    return vi.mocked(finishInterruptedRestore).mock.calls.at(-1)![1];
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
      copyAtSpawn: null,
    });
    expect(moment).toBe('start-failed');
    expect(serverStopped).toBe(true);
    expect(credentialClearOf).toBe(credentialClearState);
    expect(cleanUpMigrationBackup).not.toHaveBeenCalled();
  });

  it('counts the server as not gone while something still holds its port after the reap', async () => {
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

  it('restores after a start that answered /health but failed the app-secret proof', async () => {
    spawnHealthy(false);
    healthProof = 'wrong';

    const result = await startServer({ port: PORT, readyTimeoutMs: 5_000 });

    expect(result).toMatchObject({ ok: false, databaseRestore: { status: 'restored' } });
    expect(getServerDiagnostics().lastError).toBe('The backend did not prove it was started by this app, so it was stopped.');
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

  it('finishes an owed restore only after the reap, and only on a port proven free', async () => {
    spawnExiting();

    await startServer({ port: PORT, readyTimeoutMs: 5_000 });

    const [reapLookup] = vi.mocked(cp.execFile).mock.invocationCallOrder;
    expect(reapLookup).toBeLessThan(vi.mocked(finishInterruptedRestore).mock.invocationCallOrder[0]);
    const proof = portProofOfLastStart();
    await expect(proof()).resolves.toBe(true);
    execHandler = () => ({ err: null, stdout: '9999\n' });
    await expect(proof()).resolves.toBe(false);
    execHandler = () => ({ err: Object.assign(new Error('spawn lsof ENOENT'), { code: 'ENOENT' }), stdout: '' });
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
    spawnHealthy(false);

    expect((await startServer({ port: PORT, readyTimeoutMs: 5_000 })).ok).toBe(true);

    expect(vi.mocked(finishInterruptedRestore).mock.invocationCallOrder[0])
      .toBeLessThan(vi.mocked(cp.spawn).mock.invocationCallOrder[0]);
    expect(cleanUpMigrationBackup).toHaveBeenCalledExactlyOnceWith(DB, { kind: 'start-succeeded', held: false });
    expect(restoreMigrationBackup).not.toHaveBeenCalled();
  });

  it('keeps the backup the updater holds, and deletes it when the updater accepts the build', async () => {
    spawnHealthy(false);

    expect((await startServer({ port: PORT, readyTimeoutMs: 5_000, holdMigrationBackup: true })).ok).toBe(true);
    expect(cleanUpMigrationBackup).toHaveBeenCalledExactlyOnceWith(DB, { kind: 'start-succeeded', held: true });

    await acceptMigrationBackup();

    expect(cleanUpMigrationBackup).toHaveBeenLastCalledWith(DB, { kind: 'update-accepted' });
  });

  it('puts back the backup of a build the updater stopped after rejecting it', async () => {
    spawnHealthy(false);
    expect((await startServer({ port: PORT, readyTimeoutMs: 5_000, holdMigrationBackup: true })).ok).toBe(true);
    await stopServer();

    await expect(restoreMigrationBackupAfterStop()).resolves.toEqual({ status: 'restored' });

    const [spawn, moment, serverStopped, credentialClearOf] = vi.mocked(restoreMigrationBackup).mock.calls[0];
    expect(spawn.databasePath).toBe(DB);
    expect([moment, serverStopped]).toEqual(['update-rejected', true]);
    expect(credentialClearOf).toBe(credentialClearState);
  });

  it('only owes the restore after stopping a server whose launcher handed off, since its exit proves nothing', async () => {
    spawnHealthy(true);
    expect((await startServer({ port: PORT, readyTimeoutMs: 5_000, holdMigrationBackup: true })).ok).toBe(true);
    await stopServer();

    await restoreMigrationBackupAfterStop();

    expect(vi.mocked(restoreMigrationBackup).mock.calls[0][2]).toBe(false);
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
