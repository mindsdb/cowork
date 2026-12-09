import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { chmodSync, lstatSync, realpathSync, unlinkSync, type Stats } from 'node:fs';
import * as inspector from 'node:inspector';
import { createConnection, createServer, type Socket } from 'node:net';
import { basename, dirname, isAbsolute, join, normalize } from 'node:path';
import { Readable } from 'node:stream';
import { DENIED_LAUNCH_SWITCHES } from '../launch-guard';
import { type ClaudeHookSeen, factoryHookSocket, MAX_HOOK_BYTES, runClaudeHook } from './cowork-hook';
import { installHookShim } from './hook-shim';

export interface HookRelay {
  socketPath: string;
  stop(): Promise<void>;
}

/* Sees each hook the relay runs, with its session: the session folder's name,
   which is the Cowork session id. It only observes, and the relay passes the
   hook on as it would without it. */
export type HookTap = (sessionId: string, hook: ClaudeHookSeen) => void;

function isSessionFolder(folder: string, accountHome: string): boolean {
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

async function verifyPeer(socket: Socket, client: string, signal: AbortSignal): Promise<boolean> {
  // macOS getpeereid(3) works on the accepted descriptor. The checker reads
  // no frame bytes and exits with 42 only when the peer matches our euid.
  const checker = spawn(client, ['--check-peer'], {
    env: {}, stdio: [socket, 'ignore', 'ignore'], signal, killSignal: 'SIGKILL',
  });
  const [code] = await once(checker, 'exit');
  return code === 42;
}

/* The frame's first four bytes: "CWH" and the frame's version, 1. The relay
   reads no frame that starts otherwise. It writes these bytes back once it
   has read the whole frame and before it runs the hook, ahead of the hook's
   answer. A client that sees the connection close without them knows the
   relay ran nothing, so it runs the hook cold
   (scripts/factory-hook-relay-client.m's FrameMarker). */
export const HOOK_FRAME_MARKER: Buffer = Buffer.from([0x43, 0x57, 0x48, 0x01]);
/* The frame's header: the marker, the folder's and the body's sizes, then the
   wall time the native client started for the hook, in epoch milliseconds,
   as two halves, high first, each a big-endian u32. */
const FRAME_HEADER_BYTES = 20;
/* How far before the frame's header the client's start may lie: the
   longest an observation's client waits before it gives up. */
const CLIENT_START_MAX_AGE_MS = 2_500;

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
  let folderSize = 0;
  let bodySize = 0;
  let folder: string | undefined;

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
      if (!folderSize) {
        const header: Buffer | null = socket.read(FRAME_HEADER_BYTES);
        if (!header) return;
        if (!header.subarray(0, HOOK_FRAME_MARKER.length).equals(HOOK_FRAME_MARKER)) {
          socket.destroy();
          return;
        }
        folderSize = header.readUInt32BE(4);
        bodySize = header.readUInt32BE(8);
        started = clientStart(header.readUInt32BE(12) * 2 ** 32 + header.readUInt32BE(16));
        if (!folderSize || folderSize > 4096 || !bodySize || bodySize > MAX_HOOK_BYTES) {
          socket.destroy();
          return;
        }
      }
      if (folder === undefined) {
        const name: Buffer | null = socket.read(folderSize);
        if (!name) return;
        folder = new TextDecoder('utf-8', { fatal: true }).decode(name);
        if (!isSessionFolder(folder, accountHome)) {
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
      const sessionId = basename(folder);
      const observe = tap && ((hook: ClaudeHookSeen) => tap(sessionId, hook));
      void runClaudeHook(folder, Readable.from([body]), started, disconnected.signal, observe).then(answer => {
        if (!socket.destroyed) socket.end(answer ?? '');
      }, () => socket.destroy());
    } catch {
      socket.destroy();
    }
  }
  void verifyPeer(socket, client, disconnected.signal).then(verified => {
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
 * stdout as the cold command. No credential crosses the relay connection. */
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

export async function installWarmHookShim(accountHome: string, tap?: HookTap): Promise<HookRelay | undefined> {
  // The checkout can also run this module in Electron's Node mode, where
  // there is no app or Chromium command line, so Electron loads only in the
  // main process.
  const commandLine = process.type === 'browser' ? (await import('electron')).app?.commandLine : undefined;
  if (!canHostHookRelay(process.env, process.execArgv, process.argv, commandLine)) return;
  // make dev builds this byte relay beside the JS. It never opens tokens.json
  // or sends a sidecar request. An old or partial checkout keeps the cold shim.
  const client = join(__dirname, 'hook-relay-client');
  const binary = lstatSync(client, { throwIfNoEntry: false });
  if (!binary?.isFile() || (binary.uid !== 0 && binary.uid !== process.getuid?.()) ||
      (binary.mode & 0o022) !== 0 || (binary.mode & 0o100) === 0) return;
  const relay = await startHookRelay(accountHome, client, tap);
  try {
    return keepWarmHookShim(accountHome, client, relay);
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
export function keepWarmHookShim(accountHome: string, client: string, relay: HookRelay): HookRelay {
  const warm = { client, socketPath: relay.socketPath };
  installHookShim(accountHome, process.execPath, join(__dirname, 'cowork-hook.js'), warm);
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
export function reinstallHookShim(accountHome: string): void {
  installHookShim(accountHome, process.execPath, join(__dirname, 'cowork-hook.js'), warmShims.get(accountHome));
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
