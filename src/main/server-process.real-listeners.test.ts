// The server start against real processes and real ports: a listener that
// replays a captured /health body, a listener this app did not start, and a
// server an earlier launch left running and paused. Only Electron, the Cowork
// home and the server binary's location are faked. The binary is a small Node
// script that reads the launch hand-off from stdin, answers /health with the
// proof of its app secret, and exits when stdin closes, as cowork-server does.
import { describe, it, expect, vi, beforeAll, afterAll, afterEach } from 'vitest';
import { spawn, type ChildProcess } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';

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
vi.mock('./minds-urls', () => ({ MINDS_ENV_SLUG: '' }));

/* The stand-in for cowork-server. */
const FAKE_SERVER = `#!/usr/bin/env node
const http = require('http');
const crypto = require('crypto');
let buffered = '';
let secret = null;
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  buffered += chunk;
  const end = buffered.indexOf('\\n');
  if (secret === null && end >= 0) {
    secret = JSON.parse(buffered.slice(0, end)).app_secret;
    http.createServer((req, res) => {
      const challenge = req.headers['x-cowork-app-challenge'];
      const body = { status: 'ok', capabilities: ['coding'], app_secret_protocol: 2 };
      if (challenge) body.app_secret_proof = crypto.createHmac('sha256', secret).update(challenge).digest('hex');
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify(body));
    }).listen(Number(process.env.COWORK_SERVER_PORT), '127.0.0.1');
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
const [port, log, body] = process.argv.slice(1);
net.createServer((socket) => {
  socket.once('data', (data) => {
    fs.appendFileSync(log, data.toString().split('\\r\\n')[0] + '\\n');
    if (body) socket.end('HTTP/1.1 200 OK\\r\\ncontent-type: application/json\\r\\ncontent-length: ' + Buffer.byteLength(body) + '\\r\\n\\r\\n' + body);
    else socket.end();
  });
}).listen(Number(port), '127.0.0.1', () => process.stdout.write('ready\\n'));
`;

const others: ChildProcess[] = [];

function startOtherListener(port: number, body?: string): Promise<{ proc: ChildProcess; log: string }> {
  const log = path.join(dirs.root, `listener-${port}-${others.length}.log`);
  fs.writeFileSync(log, '');
  const proc = spawn(process.execPath, ['-e', OTHER_LISTENER, String(port), log, body ?? ''], { stdio: ['ignore', 'pipe', 'inherit'] });
  others.push(proc);
  return new Promise((resolve, reject) => {
    proc.stdout?.once('data', () => resolve({ proc, log }));
    proc.once('exit', (code) => reject(new Error(`listener exited with ${code}`)));
  });
}

function alive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch { return false; }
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

const recordFile = () => path.join(dirs.home, '.server_process.json');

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
    const hook = vi.fn();

    running = await launch();
    running.setServerStartedHook(hook);
    const result = await running.startServer({ readyTimeoutMs: 20_000 });
    // Give a stray SIGTERM time to land before reading the listener's state.
    await new Promise((r) => setTimeout(r, 300));

    expect(alive(listener.proc.pid as number)).toBe(true);
    expect(listener.proc.signalCode).toBeNull();
    expect(result.ok).toBe(true);
    expect(result.port).not.toBe(port);
    expect(hook).toHaveBeenCalledTimes(1);
    const requests = fs.readFileSync(listener.log, 'utf-8').split('\n').filter(Boolean);
    expect(requests.every((line) => line.startsWith('GET /api/v1/health/'))).toBe(true);
  }, 30_000);

  it('leaves a same-user listener it did not start running, and starts its own server elsewhere', async () => {
    const port = await preferredPort();
    const listener = await startOtherListener(port);

    running = await launch();
    const result = await running.startServer({ readyTimeoutMs: 20_000 });
    // Give a stray SIGTERM time to land before reading the listener's state.
    await new Promise((r) => setTimeout(r, 300));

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
