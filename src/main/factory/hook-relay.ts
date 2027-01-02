import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { chmodSync, lstatSync, realpathSync, unlinkSync, type Stats } from 'node:fs';
import * as inspector from 'node:inspector';
import { createConnection, createServer, type Socket } from 'node:net';
import { basename, dirname, isAbsolute, join, normalize } from 'node:path';
import { Readable } from 'node:stream';
import { diagnostic } from '../../shared/diagnostics';
import { DENIED_LAUNCH_SWITCHES } from '../launch-guard';
import {
  type ClaudeHookSeen, CODEX_HOOK_CREDENTIAL, factoryHookSocket, type HookObserver, type HookRunEnd, MAX_HOOK_BYTES,
  OBSERVATION_DEADLINE_MS, runClaudeHook, runCodexHook,
} from './cowork-hook';
import { installHookShim } from './hook-shim';

export interface HookRelay {
  socketPath: string;
  stop(): Promise<void>;
}

/* Sees each Claude hook the relay runs, with its session: the session
   folder's name, which is the Cowork session id. A Codex hook names no
   session folder, and the tap sees none. It observes, and the relay passes the
   hook on as it would without it, except that it may answer a wait for a
   PreToolUse: the receipt of Cowork's Enter on its way to the session's pty
   (redirects.ts's claudeHook). The relay then answers that hook once the
   wait settles, or after ENTER_RECEIPT_WAIT_MS. `end` settles once the
   hook's run ends, with how it ended, so the counter learns when a
   PermissionRequest's ask closed. */
export type HookTap = (sessionId: string, hook: ClaudeHookSeen, end: Promise<HookRunEnd>) => Promise<void> | null | void;

/* How long the relay holds a PreToolUse's answer for Cowork's Enter on its
   way to the pty. A receipt comes within milliseconds while the host runs,
   and this stays well under the hook's 2 s timeout (session-settings.ts's
   TOOL_GATE_HOOK_TIMEOUT_SECONDS), past which Claude Code goes on without
   the hook. */
export const ENTER_RECEIPT_WAIT_MS = 1_000;
/* How long after Cowork's Enter registers (redirects.ts's coworkEnterSent)
   the pty host may still write it. Past this the host refuses it with
   nothing written (coding-pty-host.ts), so no Enter reaches the pty after the
   relay stopped waiting for it, and the rest of ENTER_RECEIPT_WAIT_MS leaves
   room for the receipt's way back to desktop main. A PreToolUse the relay
   taps waits from its own tap, which comes no earlier than the Enter's
   registration it waits for. */
export const ENTER_WRITE_WINDOW_MS = ENTER_RECEIPT_WAIT_MS - 250;
const LOGGER = 'main.factory.hook-relay';

/* Whether a hook's answer holds a decision Claude Code applies, as the
   sidecar's answer to a PermissionRequest does. */
function holdsDecision(answer: string | undefined): boolean {
  if (!answer) return false;
  try {
    const behavior = (JSON.parse(answer) as { hookSpecificOutput?: { decision?: { behavior?: unknown } } })?.hookSpecificOutput?.decision?.behavior;
    return behavior === 'allow' || behavior === 'deny';
  } catch {
    return false;
  }
}

/* The tap's wait, cut at ENTER_RECEIPT_WAIT_MS, which logs a warning. */
function boundedWait(wait: Promise<void> | null | void): Promise<void> | null {
  if (!wait) return null;
  return new Promise<void>((resolve) => {
    const bound = setTimeout(() => {
      diagnostic(LOGGER, 'WARNING', 'factory_hook_relay_enter_wait_bound');
      resolve();
    }, ENTER_RECEIPT_WAIT_MS);
    bound.unref?.();
    const done = () => {
      clearTimeout(bound);
      resolve();
    };
    wait.then(done, done);
  });
}

export function isSessionFolder(folder: string, accountHome: string): boolean {
  const sessions = join(accountHome, 'factory', 'sessions');
  if (!isAbsolute(folder) || folder !== normalize(folder) || !basename(folder) || folder.includes('\0')) return false;
  // Do not follow a session directory symlink outside the account. The
  // compiled helper also checks the factory directory and token descriptor.
  const parent = lstatSync(sessions);
  const uid = process.getuid?.();
  if (!parent.isDirectory() || parent.uid !== uid || (parent.mode & 0o022) !== 0) return false;
  const requestedParent = dirname(folder);
  // macOS may present the same account path under /var and /private/var.
  if (requestedParent !== sessions && (realpathSync(requestedParent) !== realpathSync(sessions) ||
      !lstatSync(requestedParent).isDirectory())) return false;
  const session = lstatSync(folder);
  return session.isDirectory() && session.uid === uid && (session.mode & 0o077) === 0;
}

/* Version 3 requires a client that forwards Claude PreToolUse asks.
   Earlier clients drop those answers from stdout. */
const HOOK_FRAME_VERSION = 3;
/* The frame's first four bytes: "CWH" and the frame's version. The relay
   reads no frame that starts otherwise. It writes these bytes back once it
   has read the whole frame and before it runs the hook, ahead of the hook's
   answer. A client that sees the connection close without them knows the
   relay ran nothing, so it runs the hook cold
   (scripts/factory-hook-relay-client.h's FrameMarker). */
export const HOOK_FRAME_MARKER: Buffer = Buffer.from([0x43, 0x57, 0x48, HOOK_FRAME_VERSION]);
/* The client's `--check-peer` exit status for a peer of this account: 42
   plus the version of the frame it writes. A client built before this
   answer exits 42 whatever frame it writes, and an older one exits 0 for
   the unknown command, so neither passes. */
const CHECK_PEER_ANSWER = 42 + HOOK_FRAME_VERSION;

/* Whether the client says the peer on `stdin` runs as this account and that
   it writes this relay's frame. The client asks the system who holds the
   other end of the socket it gets as its stdin, and reads no bytes from it. */
async function checkPeer(client: string, stdin: Socket | 'pipe', signal: AbortSignal): Promise<boolean> {
  const checker = spawn(client, ['--check-peer'], {
    env: {}, stdio: [stdin, 'ignore', 'ignore'], signal, killSignal: 'SIGKILL',
  });
  try {
    const [code] = await once(checker, 'exit');
    return code === CHECK_PEER_ANSWER;
  } finally {
    checker.stdin?.destroy();
  }
}

/* The harness a frame names, and what its key holds: a Claude hook's
   session folder, whose tokens.json the relay reads, or a Codex hook's
   credential, which Codex holds in its environment and cowork-hook's shim
   pipes to the client's fd 3 (scripts/factory-hook-relay-client.h's
   Harness). */
export const FRAME_HARNESSES = { claude: 1, codex: 2 } as const;
/* The longest key a frame may name: a session folder's path. */
const FRAME_KEY_MAX_BYTES = 4096;
/* The frame's header: the marker, the harness, the key's and the body's
   sizes, then the wall time the native client started for the hook, in
   epoch milliseconds, as two halves, high first, each a big-endian u32. */
const FRAME_HEADER_BYTES = 24;
/* How far before the frame's header the client's start may lie: an
   observation's whole deadline. The client writes the header once it has
   read its input, which it gives at most 1.2 s, so a longer wait for the
   answer, as ExitPlanMode's PostToolUse has, never reaches this clamp. */
const CLIENT_START_MAX_AGE_MS = OBSERVATION_DEADLINE_MS;

/* The client's start on performance.now()'s clock, from its wall time,
   clamped into the CLIENT_START_MAX_AGE_MS before `now`: a start after `now`,
   or one that isn't a number, reads as `now`, and one more than
   CLIENT_START_MAX_AGE_MS before reads as that long before. So a clock step
   between the two processes moves the hook's start by at most
   CLIENT_START_MAX_AGE_MS. */
export function clientStart(wallStartMs: number, nowWall = Date.now(), nowPerf = performance.now()): number {
  const age = Math.min(Math.max(nowWall - wallStartMs, 0), CLIENT_START_MAX_AGE_MS);
  return nowPerf - (Number.isFinite(age) ? age : 0);
}

function receiveHook(socket: Socket, accountHome: string, client: string, tap: HookTap | undefined): void {
  /* Until the header names the client's start, the accept's. */
  let started = performance.now();
  const disconnected = new AbortController();
  const deadline = setTimeout(() => socket.destroy(), 1200);
  let harness = 0;
  let keySize = 0;
  let bodySize = 0;
  let key: string | undefined;

  socket.on('error', () => socket.destroy());
  socket.once('close', () => {
    clearTimeout(deadline);
    disconnected.abort();
  });
  socket.once('end', () => socket.destroy());
  // The native relay sends one length-delimited frame (FRAME_HEADER_BYTES). It keeps its write
  // side open while waiting so a disappearing Claude process cancels the ask. A frame this
  // relay can't read closes the connection before the marker goes back.
  function readFrame(): void {
    try {
      if (!keySize) {
        const header: Buffer | null = socket.read(FRAME_HEADER_BYTES);
        if (!header) return;
        if (!header.subarray(0, HOOK_FRAME_MARKER.length).equals(HOOK_FRAME_MARKER)) {
          socket.destroy();
          return;
        }
        harness = header.readUInt32BE(4);
        keySize = header.readUInt32BE(8);
        bodySize = header.readUInt32BE(12);
        started = clientStart(header.readUInt32BE(16) * 2 ** 32 + header.readUInt32BE(20));
        if ((harness !== FRAME_HARNESSES.claude && harness !== FRAME_HARNESSES.codex)
            || !keySize || keySize > FRAME_KEY_MAX_BYTES || !bodySize || bodySize > MAX_HOOK_BYTES) {
          socket.destroy();
          return;
        }
      }
      if (key === undefined) {
        const bytes: Buffer | null = socket.read(keySize);
        if (!bytes) return;
        key = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
        if (harness === FRAME_HARNESSES.codex ? !CODEX_HOOK_CREDENTIAL.test(key) : !isSessionFolder(key, accountHome)) {
          socket.destroy();
          return;
        }
      }
      const body: Buffer | null = socket.read(bodySize);
      if (!body) return;
      clearTimeout(deadline);
      socket.off('readable', readFrame);
      socket.on('data', () => socket.destroy());
      socket.write(HOOK_FRAME_MARKER);
      if (harness === FRAME_HARNESSES.codex) {
        /* A Codex hook runs as its cold form does, with no tap: the relay
           hands back only a SessionStart's additionalContext. */
        void runCodexHook(join(accountHome, 'factory'), key, Readable.from([body]), started).then(answer => {
          if (!socket.destroyed) socket.end(answer ?? '');
        }, () => socket.destroy());
        return;
      }
      const folder = key;
      const sessionId = basename(folder);
      let ended: (end: HookRunEnd) => void = () => undefined;
      const end = new Promise<HookRunEnd>((resolve) => { ended = resolve; });
      const observe: HookObserver | undefined = tap && ((hook) => boundedWait(tap(sessionId, hook, end)));
      void runClaudeHook(folder, Readable.from([body]), started, disconnected.signal, observe).then(answer => {
        /* The client leaves only once the answer went, so one gone before it
           is Claude Code's cancel. */
        ended(disconnected.signal.aborted ? 'cancelled' : holdsDecision(answer) ? 'answered' : 'no_decision');
        if (!socket.destroyed) socket.end(answer ?? '');
      }, () => {
        ended('no_decision');
        socket.destroy();
      });
    } catch {
      socket.destroy();
    }
  }
  void checkPeer(client, socket, disconnected.signal).then(verified => {
    if (verified && !socket.destroyed) socket.on('readable', readFrame);
    else socket.destroy();
  }, () => socket.destroy());
}

function removeOwnedSocket(path: string, expected: Stats): void {
  const current = lstatSync(path, { throwIfNoEntry: false });
  if (current?.isSocket() && current.dev === expected.dev && current.ino === expected.ino) unlinkSync(path);
}

async function clearStaleRelay(path: string): Promise<void> {
  const prior = lstatSync(path, { throwIfNoEntry: false });
  if (!prior) return;
  if (!prior.isSocket() || prior.uid !== process.getuid?.()) throw new Error('Unexpected hook relay entry');
  const probe = createConnection(path);
  probe.setTimeout(200, () => probe.destroy(new Error('Hook relay probe timed out')));
  try {
    await once(probe, 'connect');
    throw new Error('The account already has a live hook relay');
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== 'ECONNREFUSED' && code !== 'ENOENT') throw error;
    removeOwnedSocket(path, prior);
  } finally {
    probe.destroy();
  }
}

/** Run the checkout helper in the desktop Electron that already owns this
 * account. The private endpoint receives the same stdin and returns the same
 * stdout as the cold command. A Claude hook's credential never crosses the
 * relay connection: the relay reads it in the session folder. A Codex hook's
 * credential, which Codex holds in its environment, crosses it inside the
 * frame, on this account's socket with each peer checked, as the cold form
 * hands it to the sidecar on the sidecar's. */
export async function startHookRelay(
  accountHome: string,
  client = join(__dirname, 'hook-relay-client'),
  tap?: HookTap,
): Promise<HookRelay> {
  // Reuse the sidecar's checked 0700 directory, including its short location
  // for long account paths. This name is shorter than cowork.sock on macOS.
  const directory = dirname(factoryHookSocket(join(accountHome, 'factory')));
  const socketPath = join(directory, 'hook.relay');
  await clearStaleRelay(socketPath);
  const clients = new Set<Socket>();
  const server = createServer({ pauseOnConnect: true }, socket => {
    clients.add(socket);
    socket.once('close', () => clients.delete(socket));
    receiveHook(socket, accountHome, client, tap);
  });
  let owned: Stats | undefined;
  function onExit(): void {
    try { if (owned) removeOwnedSocket(socketPath, owned); } catch { /* Process is exiting. */ }
  }
  let stopping: Promise<void> | undefined;
  function stop(): Promise<void> {
    stopping ??= new Promise(resolve => {
      server.close(() => {
        process.off('exit', onExit);
        resolve();
      });
      for (const socket of clients) socket.destroy();
    });
    return stopping;
  }
  try {
    server.listen(socketPath);
    await once(server, 'listening');
    owned = lstatSync(socketPath);
    process.once('exit', onExit);
    chmodSync(socketPath, 0o600);
    server.unref();
    return { socketPath, stop };
  } catch (error) {
    await stop();
    throw error;
  }
}

/* How long the install's check of the client may take. */
const CLIENT_CHECK_TIMEOUT_MS = 2_000;

/* Why an account keeps the cold hook command: Node instrumentation in
   desktop main (canHostHookRelay), no client binary this account may run
   beside the JS, or a client that doesn't answer this relay's frame
   version, as one an earlier build left in dist. */
export type ColdHookCause = 'instrumentation' | 'no_client' | 'stale_client';

/* Logs why the account keeps the cold hook command. It runs each hook with
   no tap, so the counter sees no dialog or turn of the writer's and the
   restore watch no prompt hook. */
function keepCold(cause: ColdHookCause): undefined {
  diagnostic(LOGGER, 'WARNING', `factory_hook_relay_cold_${cause}`);
  return undefined;
}

/* Starts the account's relay and installs cowork-hook in its relay form,
   or keeps the cold form and logs why (ColdHookCause). make dev builds the
   client beside the JS. It never opens tokens.json or sends a sidecar
   request. */
export async function installWarmHookShim(
  accountHome: string,
  tap?: HookTap,
  client = join(__dirname, 'hook-relay-client'),
  helper = join(__dirname, 'cowork-hook.js'),
): Promise<HookRelay | undefined> {
  // The checkout can also run this module in Electron's Node mode, where
  // there is no app or Chromium command line, so Electron loads only in the
  // main process.
  const commandLine = process.type === 'browser' ? (await import('electron')).app?.commandLine : undefined;
  if (!canHostHookRelay(process.env, process.execArgv, process.argv, commandLine)) return keepCold('instrumentation');
  const binary = lstatSync(client, { throwIfNoEntry: false });
  if (!binary?.isFile() || (binary.uid !== 0 && binary.uid !== process.getuid?.()) ||
      (binary.mode & 0o022) !== 0 || (binary.mode & 0o100) === 0) return keepCold('no_client');
  // Node hands a child its piped stdin as one end of a socket pair, so the
  // client's peer is this process. A client that writes another frame would
  // have every hook it sends dropped by this relay.
  const current = await checkPeer(client, 'pipe', AbortSignal.timeout(CLIENT_CHECK_TIMEOUT_MS)).catch(() => false);
  if (!current) return keepCold('stale_client');
  const relay = await startHookRelay(accountHome, client, tap);
  try {
    return keepWarmHookShim(accountHome, client, relay, helper);
  } catch (error) {
    await relay.stop();
    throw error;
  }
}

/* The relay form of each account's cowork-hook while its relay runs, so a
   reinstall keeps it. */
const warmShims = new Map<string, { client: string; socketPath: string }>();

/** Install cowork-hook in the form that tries `relay` first, and keep that
 * form for reinstallHookShim() until the returned relay stops. */
export function keepWarmHookShim(accountHome: string, client: string, relay: HookRelay, helper = join(__dirname, 'cowork-hook.js')): HookRelay {
  const warm = { client, socketPath: relay.socketPath };
  installHookShim(accountHome, process.execPath, helper, warm);
  warmShims.set(accountHome, warm);
  return {
    socketPath: relay.socketPath,
    stop() {
      if (warmShims.get(accountHome) === warm) warmShims.delete(accountHome);
      return relay.stop();
    },
  };
}

/** Install cowork-hook again, as a launch does when it finds the helper
 * missing: in the relay form while this account's relay runs, else in the
 * cold form. */
export function reinstallHookShim(accountHome: string, helper = join(__dirname, 'cowork-hook.js')): void {
  installHookShim(accountHome, process.execPath, helper, warmShims.get(accountHome));
}

/** A checkout with Node instrumentation keeps the isolated Electron command.
 * In particular NODE_DEBUG=http can print request headers from desktop main. */
export function canHostHookRelay(
  env: NodeJS.ProcessEnv,
  execArgv: readonly string[],
  argv: readonly string[] = [],
  commandLine?: Pick<Electron.CommandLine, 'hasSwitch'>,
): boolean {
  const instrumentation = [
    'NODE_DEBUG', 'NODE_DEBUG_NATIVE', 'NODE_OPTIONS', 'NODE_REPL_EXTERNAL_MODULE', 'NODE_V8_COVERAGE',
    'ELECTRON_ENABLE_LOGGING', 'ELECTRON_LOG_FILE', 'DYLD_INSERT_LIBRARIES', 'DYLD_LIBRARY_PATH', 'DYLD_FRAMEWORK_PATH',
    'LD_PRELOAD', 'LD_LIBRARY_PATH', 'LD_AUDIT',
  ];
  if (inspector.url() !== undefined || instrumentation.some(name => env[name])) return false;
  // Prefer Chromium's own normalization, including switches supplied by the
  // app. Keep the argv check for Electron Node mode and Node-only options.
  if (commandLine && DENIED_LAUNCH_SWITCHES.some(name => commandLine.hasSwitch(name))) return false;
  const separator = argv.indexOf('--');
  const switches = separator === -1 ? argv : argv.slice(0, separator);
  const debugFlag = /^--?(?:require|import|loader|experimental-loader|inspect|remote-debugging|log-net-log|trace-|cpu-prof|heap-prof)/;
  return !execArgv.some(arg => arg.startsWith('-r') || debugFlag.test(arg)) &&
    !switches.some(arg => arg === '-r' || debugFlag.test(arg));
}
