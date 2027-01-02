/* The server start against real processes and real ports: a listener that
   replays a captured /health body, one that takes the port during the start,
   a stand-in that keeps a connection open, a listener this app did not start
   (on 127.0.0.1 and on [::1]), and a server an earlier launch left running and
   paused. Only Electron, the Cowork home, the OS user id and the server
   binary's location are faked. The binary is a small Node script that reads
   the launch hand-off from stdin, answers /health with the proofs of its app
   secret and its pid, and exits when stdin closes, as cowork-server does. */
import { describe, it, expect, vi, beforeAll, afterAll, afterEach, onTestFinished } from 'vitest';
import { spawn, type ChildProcess } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { serverRecordFile } from './server-record';

const dirs = vi.hoisted(() => {
  const nodeFs = require('fs') as typeof import('fs');
  const nodeOs = require('os') as typeof import('os');
  const nodePath = require('path') as typeof import('path');
  const root = nodeFs.mkdtempSync(nodePath.join(nodeOs.tmpdir(), 'cowork-real-listeners-'));
  return { root, home: nodePath.join(root, 'home'), bin: nodePath.join(root, 'fake-cowork-server') };
});

vi.mock('electron', () => ({
  app: { isPackaged: true, getPath: () => dirs.root },
}));
vi.mock('./cowork-home', () => ({
  coworkHome: () => dirs.home,
  accountDataRoot: () => dirs.home,
  ensureAccountDataRoot: () => dirs.home,
  buildKind: () => 'preview',
  readEnvFile: () => ({}),
}));
vi.mock('./uv-paths', () => ({
  getEnvPath: () => process.env.PATH ?? '',
  resolveUv: async () => null,
  coworkServerBinCandidates: () => [dirs.bin],
}));
vi.mock('./credential-provisioning', () => ({
  loadBundledServerCredentials: vi.fn().mockResolvedValue({}),
}));
vi.mock('./minds-urls', () => ({ MINDS_API_HOST: 'https://gateway.example.test:8443', MINDS_ENV_SLUG: '', MINDS_AUTH_HOST: 'https://auth.example.test' }));
/* A user id no real account has, so the port these tests derive is never the
   one this machine's own Cowork Preview uses. */
vi.mock('os', async (importOriginal) => {
  const real = await importOriginal<typeof import('os')>();
  const userInfo = () => ({ ...real.userInfo(), uid: 3_999_999_999 });
  return { ...real, default: { ...real, userInfo }, userInfo };
});

/* The stand-in for cowork-server. */
const FAKE_SERVER = `#!/usr/bin/env node
const http = require('http');
const crypto = require('crypto');
let buffered = '';
let secret = null;
const hmac = (text) => crypto.createHmac('sha256', secret).update(text).digest('hex');
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  buffered += chunk;
  const end = buffered.indexOf('\\n');
  if (secret === null && end >= 0) {
    secret = JSON.parse(buffered.slice(0, end)).app_secret;
    const server = http.createServer((req, res) => {
      const challenge = req.headers['x-cowork-app-challenge'];
      const body = { status: 'ok', capabilities: ['coding', 'stdin-watch'], app_secret_protocol: 2 };
      if (challenge) {
        body.app_secret_proof = hmac(challenge);
        body.server_pid = process.pid;
        body.app_secret_pid_proof = hmac(challenge + ':' + process.pid);
      }
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify(body));
    });
    // A lost bind leaves it running, as a server still importing would be,
    // so a start can only refuse it through its checks.
    server.on('error', () => {});
    // FAKE_BIND_DELAY_MS stands for a slow import before the server binds.
    setTimeout(() => server.listen(Number(process.env.COWORK_SERVER_PORT), '127.0.0.1'), Number(process.env.FAKE_BIND_DELAY_MS || 0));
  }
});
process.stdin.on('end', () => process.exit(0));
`;

/* A listener this app did not start. With a body, it answers every request
   with it, as a replay of a captured /health does; without one, it is a bare
   TCP listener. Each request line goes to the log file. */
const OTHER_LISTENER = `
const net = require('net');
const fs = require('fs');
const [port, log, body, host] = process.argv.slice(1);
net.createServer((socket) => {
  socket.once('data', (data) => {
    fs.appendFileSync(log, data.toString().split('\\r\\n')[0] + '\\n');
    if (body) socket.end('HTTP/1.1 200 OK\\r\\ncontent-type: application/json\\r\\ncontent-length: ' + Buffer.byteLength(body) + '\\r\\n\\r\\n' + body);
    else socket.end();
  });
}).listen(Number(port), host || '127.0.0.1', () => process.stdout.write('ready\\n'));
`;

/* A stand-in that takes the port before the server binds it: it answers its
   first request with a keep-alive 503, which the start reads as "not up yet",
   closes its listener but keeps that connection, and logs every request line
   that arrives on it. A start that reused the connection would send it the
   next probe, and could later send it the credentials. */
const STAND_IN = `
const net = require('net');
const fs = require('fs');
const [port, log] = process.argv.slice(1);
const server = net.createServer((socket) => {
  socket.on('data', (data) => {
    fs.appendFileSync(log, data.toString().split('\\r\\n')[0] + '\\n');
    const body = JSON.stringify({ status: 'starting' });
    socket.write('HTTP/1.1 503 Service Unavailable\\r\\nconnection: keep-alive\\r\\ncontent-type: application/json\\r\\ncontent-length: ' + Buffer.byteLength(body) + '\\r\\n\\r\\n' + body);
    server.close();
  });
}).listen(Number(port), '127.0.0.1', () => process.stdout.write('ready\\n'));
setInterval(() => {}, 1000);
`;

const others: ChildProcess[] = [];

function startOtherListener(port: number, body?: string, host = '127.0.0.1', script = OTHER_LISTENER): Promise<{ proc: ChildProcess; log: string }> {
  const log = path.join(dirs.root, `listener-${port}-${others.length}.log`);
  fs.writeFileSync(log, '');
  const proc = spawn(process.execPath, ['-e', script, String(port), log, body ?? '', host], { stdio: ['ignore', 'pipe', 'inherit'] });
  others.push(proc);
  return new Promise((resolve, reject) => {
    proc.stdout?.once('data', () => resolve({ proc, log }));
    proc.once('exit', (code) => reject(new Error(`listener exited with ${code}`)));
  });
}

function alive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch { return false; }
}

/** The signals this process sends to `pid` or its group from now on, liveness probes (signal 0) aside. */
function signalsTo(pid: number): () => unknown[] {
  const kill = vi.spyOn(process, 'kill');
  onTestFinished(() => kill.mockRestore());
  return () => kill.mock.calls
    .filter(([target, signal]) => Math.abs(Number(target)) === pid && signal !== 0)
    .map(([, signal]) => signal ?? 'SIGTERM');
}

async function waitFor(check: () => boolean, ms: number): Promise<boolean> {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    if (check()) return true;
    await new Promise((r) => setTimeout(r, 50));
  }
  return check();
}

/** A fresh copy of the module, as a new launch of the app has. */
async function launch(): Promise<typeof import('./server-process')> {
  vi.resetModules();
  return import('./server-process');
}

/** The port this build prefers, read from a launch that found it free. */
async function preferredPort(): Promise<number> {
  const sp = await launch();
  return sp.resolveServerPort();
}

const recordFile = () => serverRecordFile(dirs.home, dirs.root);

/** Request lines a listener logged. */
function requestsTo(log: string): string[] {
  return fs.readFileSync(log, 'utf-8').split('\n').filter(Boolean);
}

describe.skipIf(process.platform === 'win32')('the server start against real processes', () => {
  let running: typeof import('./server-process') | null = null;

  beforeAll(() => {
    fs.mkdirSync(dirs.home, { recursive: true });
    fs.writeFileSync(dirs.bin, FAKE_SERVER, { mode: 0o755 });
  });

  afterEach(async () => {
    if (running) await running.stopServer();
    running = null;
    for (const proc of others.splice(0)) proc.kill('SIGKILL');
    fs.rmSync(recordFile(), { force: true });
    delete process.env.FAKE_BIND_DELAY_MS;
  });

  afterAll(() => {
    fs.rmSync(dirs.root, { recursive: true, force: true });
  });

  it('leaves a listener that replays a captured /health body running, sends it nothing but /health, and starts its own server elsewhere', async () => {
    const port = await preferredPort();
    // Captured from a running server: the owner this install stamped (the
    // install's own owner file says so, as before this app stopped stamping
    // one), and a proof of an earlier launch's secret.
    fs.writeFileSync(path.join(dirs.home, '.server_owner'), 'captured-owner\n');
    const captured = JSON.stringify({
      status: 'ok', owner: 'captured-owner', capabilities: ['coding'], app_secret_protocol: 2, app_secret_proof: 'ab'.repeat(32),
    });
    const listener = await startOtherListener(port, captured);
    const signals = signalsTo(listener.proc.pid as number);
    const hook = vi.fn();

    running = await launch();
    running.setServerStartedHook(hook);
    const result = await running.startServer({ readyTimeoutMs: 20_000 });
    // A stray SIGTERM would still be on its way, so check what was sent too.
    expect(signals()).toEqual([]);

    expect(alive(listener.proc.pid as number)).toBe(true);
    expect(listener.proc.signalCode).toBeNull();
    expect(result.ok).toBe(true);
    expect(result.port).not.toBe(port);
    expect(hook).toHaveBeenCalledTimes(1);
    const requests = fs.readFileSync(listener.log, 'utf-8').split('\n').filter(Boolean);
    expect(requests.every((line) => line.startsWith('GET /api/v1/health/'))).toBe(true);
  }, 30_000);

  it('sends nothing but /health to a replay listener that takes the port during the start', async () => {
    // The port is free when the launch checks it; the replay listener binds
    // it while the server is still importing.
    const port = await preferredPort();
    process.env.FAKE_BIND_DELAY_MS = '6000';
    const captured = JSON.stringify({ status: 'ok', capabilities: ['coding', 'stdin-watch'], app_secret_protocol: 2, app_secret_proof: 'ab'.repeat(32), server_pid: 4242, app_secret_pid_proof: 'cd'.repeat(32) });
    const hook = vi.fn();

    running = await launch();
    running.setServerStartedHook(hook);
    const start = running.startServer({ readyTimeoutMs: 20_000 });
    // The record is written right after the spawn, so the port check is done.
    expect(await waitFor(() => fs.existsSync(recordFile()), 10_000)).toBe(true);
    const listener = await startOtherListener(port, captured);
    const result = await start;

    expect(result.ok).toBe(false);
    expect(hook).not.toHaveBeenCalled();
    expect(alive(listener.proc.pid as number)).toBe(true);
    expect(requestsTo(listener.log).every((line) => line.startsWith('GET /api/v1/health/'))).toBe(true);
  }, 30_000);

  it('sends nothing over a connection a stand-in kept open from before the server bound the port', async () => {
    // The stand-in answers one /health probe with keep-alive, closes its
    // listener, and keeps that connection, so a pooled request would reach it.
    const port = await preferredPort();
    process.env.FAKE_BIND_DELAY_MS = '6000';
    const hook = vi.fn();

    running = await launch();
    running.setServerStartedHook(hook);
    const start = running.startServer({ readyTimeoutMs: 20_000 });
    // The record is written right after the spawn, so the port check is done.
    expect(await waitFor(() => fs.existsSync(recordFile()), 10_000)).toBe(true);
    const standIn = await startOtherListener(port, undefined, '127.0.0.1', STAND_IN);
    const result = await start;

    expect(result.ok).toBe(true);
    expect(result.port).toBe(port);
    expect(hook).toHaveBeenCalledTimes(1);
    expect(requestsTo(standIn.log)).toHaveLength(1);
    expect(requestsTo(standIn.log)[0]).toMatch(/^GET \/api\/v1\/health\//);
  }, 30_000);

  it('leaves a listener on [::1] at the preferred port running, and starts its own server elsewhere', async () => {
    // A bind on 127.0.0.1 gets through beside it, so only the listener lookup
    // sees it; started there, the server would fail its own listener check.
    const port = await preferredPort();
    const listener = await startOtherListener(port, undefined, '::1');

    running = await launch();
    const result = await running.startServer({ readyTimeoutMs: 20_000 });

    expect(alive(listener.proc.pid as number)).toBe(true);
    expect(result.ok).toBe(true);
    expect(result.port).not.toBe(port);
  }, 30_000);

  it('leaves a same-user listener it did not start running, and starts its own server elsewhere', async () => {
    const port = await preferredPort();
    const listener = await startOtherListener(port);
    const signals = signalsTo(listener.proc.pid as number);

    running = await launch();
    const result = await running.startServer({ readyTimeoutMs: 20_000 });
    // A stray SIGTERM would still be on its way, so check what was sent too.
    expect(signals()).toEqual([]);

    expect(alive(listener.proc.pid as number)).toBe(true);
    expect(listener.proc.signalCode).toBeNull();
    expect(result.ok).toBe(true);
    expect(result.port).not.toBe(port);
  }, 30_000);

  it('stops the server an earlier launch left running and paused, and starts a new one', async () => {
    const first = await launch();
    const firstStart = await first.startServer({ readyTimeoutMs: 20_000 });
    expect(firstStart.ok).toBe(true);
    const record = JSON.parse(fs.readFileSync(recordFile(), 'utf-8')) as { pid: number };
    const oldPid = record.pid;
    // The earlier launch is gone without stopping it, and its server is paused.
    process.kill(oldPid, 'SIGSTOP');

    running = await launch();
    const result = await running.startServer({ readyTimeoutMs: 20_000 });

    expect(result.ok).toBe(true);
    expect(await waitFor(() => !alive(oldPid), 3_000)).toBe(true);
    const newRecord = JSON.parse(fs.readFileSync(recordFile(), 'utf-8')) as { pid: number };
    expect(newRecord.pid).not.toBe(oldPid);
    expect(alive(newRecord.pid)).toBe(true);
  }, 40_000);
});
