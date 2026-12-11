import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createConnection, createServer as createSocketServer, type Socket } from 'node:net';
import { dirname, join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, type MockInstance, vi } from 'vitest';
import {
  canHostHookRelay, clientStart, ENTER_RECEIPT_WAIT_MS, ENTER_WRITE_WINDOW_MS, HOOK_FRAME_MARKER, type HookRelay, installWarmHookShim, keepWarmHookShim,
  reinstallHookShim, startHookRelay,
} from './hook-relay';
import { codexShellHookCommand } from './codex-args';
import { plainFormReason, UNCHECKED_DENY } from './codex-shell-check';
import type { HookRunEnd } from './cowork-hook';
import { installCodexShellHelper, installHookShim } from './hook-shim';
import { TOOL_GATE_HOOK_TIMEOUT_SECONDS } from './session-settings';

const inspectorState = vi.hoisted(() => ({ url: undefined as string | undefined }));
vi.mock('node:inspector', () => ({ url: () => inspectorState.url }));

/* The native client's frame: the marker, the folder's and the body's sizes,
   then its wall start in epoch milliseconds as two big-endian halves, high
   first. `marker` false writes round 11's frame, which had none. */
/* A hook's frame as the native client writes it, after `marker`: the
   relay's marker, another, or none, as round 11's client wrote it. */
function frame(folder: string, kind: string, wallStart = Date.now(), marker: Buffer | null = HOOK_FRAME_MARKER): Buffer {
  const path = Buffer.from(folder);
  const body = Buffer.from(JSON.stringify({ hook_event_name: kind, prompt: 'hello' }));
  const header = Buffer.alloc(16);
  header.writeUInt32BE(path.length);
  header.writeUInt32BE(body.length, 4);
  header.writeUInt32BE(Math.floor(wallStart / 2 ** 32), 8);
  header.writeUInt32BE(wallStart % 2 ** 32, 12);
  return Buffer.concat([...marker ? [marker] : [], header, path, body]);
}

async function response(socket: Socket): Promise<string> {
  const parts: Buffer[] = [];
  for await (const part of socket) parts.push(part);
  return Buffer.concat(parts).toString('latin1');
}

/* What the relay writes back for a frame it reads: the marker, then the hook's answer. */
const ACCEPTED = HOOK_FRAME_MARKER.toString('latin1');

/* Why the compiled client's tests skip, or null when this host builds it. */
function noCompiler(): string | null {
  if (process.platform !== 'darwin') return 'the native client is macOS only (getpeereid, kqueue)';
  const found = spawnSync('xcrun', ['--find', 'clang'], { stdio: 'ignore' });
  return found.status === 0 ? null : 'no clang: xcrun --find clang failed';
}
const compilerMissing = noCompiler();

/* Runs the compiled client as cowork-hook's shim does, with `body` on its
   stdin, and returns its stdout and exit status. */
async function runClient(client: string, args: string[], body: string, env: NodeJS.ProcessEnv = {}): Promise<{ stdout: string; code: number | null }> {
  const child = spawn(client, args, { env, stdio: ['pipe', 'pipe', 'ignore'] });
  const out: Buffer[] = [];
  child.stdout.on('data', (part: Buffer) => out.push(part));
  child.stdin.end(body);
  const [code] = await once(child, 'exit');
  return { stdout: Buffer.concat(out).toString(), code: code as number | null };
}

describe.skipIf(process.platform === 'win32')('the checkout Electron hook relay', () => {
  let home: string;
  let folder: string;
  let relay: HookRelay;
  let sidecar: ReturnType<typeof createServer>;
  let tools: string;
  let peerChecker: string;

  beforeAll(() => {
    tools = mkdtempSync('/tmp/cw-relay-tools-');
    peerChecker = join(tools, 'hook-relay-client');
    if (!compilerMissing) {
      execFileSync('xcrun', ['clang', '-O2', '-fobjc-arc', '-framework', 'Foundation',
        join(__dirname, '../../../scripts/factory-hook-relay-client.m'), '-o', peerChecker]);
    } else {
      // The macOS native client uses getpeereid. Exercise framing on hosts that can't build it.
      writeFileSync(peerChecker, `#!/bin/sh\nexit ${42 + HOOK_FRAME_MARKER[3]}\n`, { mode: 0o700 });
    }
  }, 30_000);

  afterAll(() => rmSync(tools, { recursive: true, force: true }));

  beforeEach(async () => {
    home = mkdtempSync('/tmp/cw-relay-test-');
    folder = join(home, 'factory', 'sessions', 'one');
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    writeFileSync(join(folder, 'tokens.json'), JSON.stringify({ hooks: 'fixture-only' }), { mode: 0o600 });
    sidecar = createServer();
    sidecar.listen(join(home, 'factory', 'cowork.sock'));
    await once(sidecar, 'listening');
    relay = await startHookRelay(home, peerChecker);
  });

  afterEach(async () => {
    await relay.stop();
    sidecar.closeAllConnections();
    await new Promise<void>(resolve => sidecar.close(() => resolve()));
    rmSync(home, { recursive: true, force: true });
  });

  it('serves another hook while a decision is held and cancels the wait when its client leaves', async () => {
    const received: string[] = [];
    let held!: () => void;
    const waiting = new Promise<void>(resolve => { held = resolve; });
    let dropped!: () => void;
    const cancelled = new Promise<void>(resolve => { dropped = resolve; });
    sidecar.on('request', async (req, res) => {
      expect(req.headers['x-cowork-hook-token']).toBe('fixture-only');
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk);
      const event = JSON.parse(Buffer.concat(chunks).toString()).hook_event_name;
      received.push(event);
      if (event === 'PermissionRequest') {
        res.once('close', dropped);
        held();
      } else res.end('{}');
    });
    const permission = createConnection(relay.socketPath);
    permission.write(frame(folder, 'PermissionRequest'));
    await waiting;
    const observation = createConnection(relay.socketPath);
    observation.write(frame(folder, 'UserPromptSubmit'));
    expect(await response(observation)).toBe(ACCEPTED);
    permission.destroy();
    await cancelled;
    expect(received).toEqual(['PermissionRequest', 'UserPromptSubmit']);
  });

  it('returns the complete permission answer and removes its private endpoint at shutdown', async () => {
    const decision = '{"hookSpecificOutput":{"decision":{"behavior":"deny"}}}';
    sidecar.on('request', (req, res) => { req.resume(); res.end(decision); });
    expect(statSync(dirname(relay.socketPath)).mode & 0o777).toBe(0o700);
    expect(statSync(relay.socketPath).mode & 0o777).toBe(0o600);
    const client = createConnection(relay.socketPath);
    const bytes = frame(folder, 'PermissionRequest');
    client.write(bytes.subarray(0, 4));
    client.write(bytes.subarray(4));
    expect(await response(client)).toBe(ACCEPTED + decision);
    await relay.stop();
    expect(existsSync(relay.socketPath)).toBe(false);
  });

  it("hands its tap each hook with the session id its folder names, and answers as without it", async () => {
    await relay.stop();
    const seen: unknown[] = [];
    relay = await startHookRelay(home, peerChecker, (sessionId, hook) => {
      seen.push({ sessionId, ...hook });
      throw new Error('tap failed');
    });
    const decision = '{"hookSpecificOutput":{"decision":{"behavior":"deny"}}}';
    sidecar.on('request', (req, res) => { req.resume(); res.end(decision); });
    const client = createConnection(relay.socketPath);
    client.write(frame(folder, 'PermissionRequest'));
    expect(await response(client)).toBe(ACCEPTED + decision);
    expect(seen).toEqual([{
      sessionId: 'one', event: 'PermissionRequest', notificationType: null, source: null, reason: null, via: null, toolName: null,
      toolUseId: null, toolCall: null, agentId: null, startedAt: expect.any(Number), promptHead: null,
    }]);
  });

  /* Cowork's tool gate: Claude Code checks a tool's permission only once its
     PreToolUse answers, so Cowork's Enter on its way to the pty lands before
     any dialog that check opens. */
  it("answers a PreToolUse once the tap's wait settles, and posts nothing to the sidecar", async () => {
    await relay.stop();
    let land: () => void = () => undefined;
    const receipt = new Promise<void>((resolve) => { land = resolve; });
    relay = await startHookRelay(home, peerChecker, (_sessionId, hook) => (hook.event === 'PreToolUse' ? receipt : undefined));
    const posted: string[] = [];
    sidecar.on('request', (req, res) => { posted.push(String(req.url)); req.resume(); res.end('{}'); });
    const client = createConnection(relay.socketPath);
    let answered = false;
    const answer = response(client).then((text) => { answered = true; return text; });
    client.write(frame(folder, 'PreToolUse'));
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(answered).toBe(false);
    land();
    expect(await answer).toBe(ACCEPTED);
    expect(posted).toEqual([]);
  });

  /* The counter clears a call's mark once its ask closed: Claude Code
     applies a decision, or aborts the hook as the user denies the dialog in
     the tab. A hook that ends with no decision leaves the dialog to the
     user. */
  it("hands its tap how each hook's run ended: with a decision, by Claude Code leaving first, or with no decision", async () => {
    await relay.stop();
    const ends: Array<Promise<HookRunEnd>> = [];
    relay = await startHookRelay(home, peerChecker, (_sessionId, _hook, end) => { ends.push(end); });
    const decision = '{"hookSpecificOutput":{"hookEventName":"PermissionRequest","decision":{"behavior":"deny"}}}';
    const answers = [decision, '{}', null];
    let held!: () => void;
    const holding = new Promise<void>((resolve) => { held = resolve; });
    sidecar.on('request', (req, res) => {
      req.resume();
      const answer = answers.shift();
      if (answer === null) held();
      else res.end(answer);
    });
    const decided = createConnection(relay.socketPath);
    decided.write(frame(folder, 'PermissionRequest'));
    expect(await response(decided)).toBe(ACCEPTED + decision);
    const empty = createConnection(relay.socketPath);
    empty.write(frame(folder, 'PermissionRequest'));
    await response(empty);
    const cancelled = createConnection(relay.socketPath);
    cancelled.write(frame(folder, 'PermissionRequest'));
    await holding;
    cancelled.destroy();
    await vi.waitFor(() => expect(ends).toHaveLength(3));
    expect(await Promise.all(ends)).toEqual(['answered', 'no_decision', 'cancelled']);
  });

  it('answers a PreToolUse after ENTER_RECEIPT_WAIT_MS when the wait never settles, and logs a warning', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      await relay.stop();
      relay = await startHookRelay(home, peerChecker, () => new Promise<void>(() => undefined));
      const client = createConnection(relay.socketPath);
      const started = performance.now();
      client.write(frame(folder, 'PreToolUse'));
      expect(await response(client)).toBe(ACCEPTED);
      const took = performance.now() - started;
      expect(ENTER_RECEIPT_WAIT_MS).toBe(1_000);
      expect(took).toBeGreaterThanOrEqual(ENTER_RECEIPT_WAIT_MS - 5);
      expect(took).toBeLessThan(ENTER_RECEIPT_WAIT_MS + 1_000);
      expect(warn.mock.calls.map(([line]) => JSON.parse(String(line)).event)).toContain('factory_hook_relay_enter_wait_bound');
    } finally {
      warn.mockRestore();
    }
  });

  /* The pty host refuses Cowork's Enter from ENTER_WRITE_WINDOW_MS after it
     registers, so an Enter whose receipt the relay stopped waiting for, or
     whose PreToolUse Claude Code stopped waiting for, never reaches the
     pty, and its receipt has the rest of the bound to come back. */
  it("gives Cowork's Enter a write window inside the relay's bound and the hook's timeout", () => {
    expect(ENTER_WRITE_WINDOW_MS).toBeGreaterThan(0);
    expect(ENTER_RECEIPT_WAIT_MS - ENTER_WRITE_WINDOW_MS).toBeGreaterThanOrEqual(200);
    expect(ENTER_RECEIPT_WAIT_MS).toBeLessThan(TOOL_GATE_HOOK_TIMEOUT_SECONDS * 1_000);
  });

  it("stamps a hook with its client's wall start, not the relay's accept", async () => {
    await relay.stop();
    const seen: number[] = [];
    relay = await startHookRelay(home, peerChecker, (_sessionId, hook) => { seen.push(hook.startedAt); });
    const bodies: Array<{ started_at: string; prompt: string }> = [];
    sidecar.on('request', async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk);
      bodies.push(JSON.parse(Buffer.concat(chunks).toString()));
      res.end('{}');
    });
    const wallStart = Date.now() - 700;
    const client = createConnection(relay.socketPath);
    client.write(frame(folder, 'UserPromptSubmit', wallStart));
    expect(await response(client)).toBe(ACCEPTED);
    await vi.waitFor(() => expect(bodies).toHaveLength(1));
    expect(Math.abs(Date.parse(bodies[0].started_at) - wallStart)).toBeLessThan(5);
    expect(Math.abs(seen[0] - wallStart)).toBeLessThan(5);
    expect(bodies[0].prompt).toBe('hello');
  });

  it('refuses a session outside the account before forwarding', async () => {
    let posts = 0;
    sidecar.on('request', (_req, res) => { posts++; res.end('{}'); });
    const client = createConnection(relay.socketPath);
    client.write(frame(join(home, 'other', 'factory', 'sessions', 'one'), 'UserPromptSubmit'));
    expect(await response(client)).toBe('');
    expect(posts).toBe(0);
  });

  it.each([
    ['mismatched UID', 'exit 1'],
    ['older executable', 'exit 0'],
    ['a client from before the frame version, which answers 42 whatever frame it writes', 'exit 42'],
    ['unavailable checker', ''],
    ['unresponsive checker', 'exec /bin/sleep 10'],
  ])('never forwards a frame with %s', async (_reason, command) => {
    await relay.stop();
    const checker = join(home, 'checker');
    if (command) writeFileSync(checker, '#!/bin/sh\n' + command + '\n', { mode: 0o700 });
    relay = await startHookRelay(home, checker);
    let posts = 0;
    sidecar.on('request', (_req, res) => { posts++; res.end('{}'); });
    const client = createConnection(relay.socketPath);
    client.write(frame(folder, 'UserPromptSubmit'));
    const answer = await response(client).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ECONNRESET' || error.code === 'EPIPE') return '';
      throw error;
    });
    expect(answer).toBe('');
    expect(posts).toBe(0);
  });

  it("reads no frame without the marker, as round 11's client wrote, and writes nothing back", async () => {
    let posts = 0;
    sidecar.on('request', (_req, res) => { posts++; res.end('{}'); });
    const client = createConnection(relay.socketPath);
    client.write(frame(folder, 'UserPromptSubmit', Date.now(), null));
    expect(await response(client)).toBe('');
    expect(posts).toBe(0);
  });

  it('reads no frame whose marker names another version, however well formed the rest, and writes nothing back', async () => {
    let posts = 0;
    sidecar.on('request', (_req, res) => { posts++; res.end('{}'); });
    const client = createConnection(relay.socketPath);
    client.write(frame(folder, 'UserPromptSubmit', Date.now(), Buffer.from([0x43, 0x57, 0x48, 0x02])));
    expect(await response(client)).toBe('');
    expect(posts).toBe(0);
  });

  describe('the compiled native client', () => {
    let cold: string;
    let coldOut: string;
    const body = JSON.stringify({ hook_event_name: 'PermissionRequest', prompt: 'hello' });

    beforeEach(() => {
      coldOut = join(home, 'cold');
      mkdirSync(coldOut, { mode: 0o700 });
      // The cold target stands in for Electron: it keeps what the client handed it.
      cold = join(home, 'electron');
      writeFileSync(cold, '#!/bin/sh\n/bin/cat > ' + join(coldOut, 'stdin') + '\n/usr/bin/env > ' + join(coldOut, 'env')
        + '\necho "$@" > ' + join(coldOut, 'args') + '\n', { mode: 0o700 });
    });

    const args = (socketPath: string) => [socketPath, cold, '/helper/cowork-hook.js', 'claude', folder];

    it('answers --check-peer with 42 plus the frame version it writes, for a peer of this account', async ctx => {
      if (compilerMissing) ctx.skip(compilerMissing);
      /* Node hands a child its piped stdin as one end of a socket pair, so
         the peer is this process. */
      expect(await runClient(peerChecker, ['--check-peer'], '')).toEqual({ stdout: '', code: 42 + HOOK_FRAME_MARKER[3] });
    });

    it('forwards a permission hook to the warm relay and prints its answer, with no cold run', async ctx => {
      if (compilerMissing) ctx.skip(compilerMissing);
      const decision = '{"hookSpecificOutput":{"decision":{"behavior":"allow"}}}';
      const hooks: string[] = [];
      sidecar.on('request', async (req, res) => {
        const chunks: Buffer[] = [];
        for await (const chunk of req) chunks.push(chunk);
        hooks.push(JSON.parse(Buffer.concat(chunks).toString()).hook_event_name);
        res.end(decision);
      });
      const run = await runClient(peerChecker, args(relay.socketPath), body);
      expect(run).toEqual({ stdout: decision, code: 0 });
      expect(hooks).toEqual(['PermissionRequest']);
      expect(existsSync(join(coldOut, 'stdin'))).toBe(false);
    });

    it('runs the hook cold with its whole body when the warm relay refuses the frame', async ctx => {
      if (compilerMissing) ctx.skip(compilerMissing);
      await relay.stop();
      const checker = join(home, 'checker');
      writeFileSync(checker, '#!/bin/sh\nexit 1\n', { mode: 0o700 });
      relay = await startHookRelay(home, checker);
      let posts = 0;
      sidecar.on('request', (_req, res) => { posts++; res.end('{}'); });
      const large = JSON.stringify({ hook_event_name: 'UserPromptSubmit', prompt: 'x'.repeat(200_000) });
      const run = await runClient(peerChecker, args(relay.socketPath), large);
      expect(run.code).toBe(0);
      expect(posts).toBe(0);
      expect(readFileSync(join(coldOut, 'stdin'), 'utf8')).toBe(large);
      expect(readFileSync(join(coldOut, 'args'), 'utf8')).toBe('/helper/cowork-hook.js claude ' + folder + '\n');
      const env = readFileSync(join(coldOut, 'env'), 'utf8');
      expect(env).toContain('ELECTRON_RUN_AS_NODE=1\n');
      expect(env).toMatch(/^COWORK_HOOK_START_MS=\d{13}$/m);
    });

    it("runs the hook cold when a relay that can't read the frame closes without the marker", async ctx => {
      if (compilerMissing) ctx.skip(compilerMissing);
      // An older relay reads the marker as an oversized folder and closes.
      const older = join(home, 'older');
      mkdirSync(older, { mode: 0o700 });
      const server = createSocketServer(socket => {
        socket.once('data', () => socket.destroy());
      });
      server.listen(join(older, 'hook.relay'));
      await once(server, 'listening');
      try {
        const run = await runClient(peerChecker, args(join(older, 'hook.relay')), body);
        expect(run.code).toBe(0);
        expect(readFileSync(join(coldOut, 'stdin'), 'utf8')).toBe(body);
      } finally {
        server.close();
      }
    });

    it('takes an answer that starts with other bytes as a refusal', async ctx => {
      if (compilerMissing) ctx.skip(compilerMissing);
      const other = join(home, 'other-relay');
      mkdirSync(other, { mode: 0o700 });
      const server = createSocketServer(socket => {
        socket.once('data', () => socket.end('{"x":1}'));
      });
      server.listen(join(other, 'hook.relay'));
      await once(server, 'listening');
      try {
        const run = await runClient(peerChecker, args(join(other, 'hook.relay')), body);
        expect(run).toEqual({ stdout: '', code: 0 });
        expect(readFileSync(join(coldOut, 'stdin'), 'utf8')).toBe(body);
      } finally {
        server.close();
      }
    });
  });

  describe("the account's hook command at a sidecar's start", () => {
    /* Each cold-path warning installWarmHookShim logged, by event. */
    const coldWarnings = (warn: MockInstance<typeof console.warn>) => warn.mock.calls
      .map(([line]) => JSON.parse(String(line)) as { event: string; log_level: string; logger: string })
      .filter((line) => line.event.startsWith('factory_hook_relay_cold_'));
    const shim = () => readFileSync(join(home, 'bin', 'cowork-hook'), 'utf8');
    let warn: MockInstance<typeof console.warn>;
    /* Vitest's worker runs with `--require`, which reads as instrumentation,
       so each test runs as desktop main does, with none. */
    const workerExecArgv = process.execArgv;

    beforeEach(async () => {
      /* The sidecar's start installs the cold command first, then asks for
         the warm one (server-process.ts). */
      await relay.stop();
      installHookShim(home);
      for (const name of ['NODE_DEBUG', 'NODE_DEBUG_NATIVE', 'NODE_OPTIONS', 'NODE_REPL_EXTERNAL_MODULE', 'NODE_V8_COVERAGE',
        'ELECTRON_ENABLE_LOGGING', 'ELECTRON_LOG_FILE', 'DYLD_INSERT_LIBRARIES', 'DYLD_LIBRARY_PATH', 'DYLD_FRAMEWORK_PATH']) {
        vi.stubEnv(name, '');
      }
      process.execArgv = [];
      warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    });

    afterEach(() => {
      warn.mockRestore();
      vi.unstubAllEnvs();
      process.execArgv = workerExecArgv;
    });

    it('installs the relay form with a client that answers the frame version', async () => {
      const warm = await installWarmHookShim(home, undefined, peerChecker);
      expect(warm).toBeDefined();
      relay = warm!;
      expect(shim()).toContain(relay.socketPath);
      expect(coldWarnings(warn)).toEqual([]);
    });

    it('keeps the cold command, starts no relay and names the cause, for a client from before the frame version', async () => {
      const older = join(home, 'older-client');
      writeFileSync(older, '#!/bin/sh\nexit 42\n', { mode: 0o700 });
      expect(await installWarmHookShim(home, undefined, older)).toBeUndefined();
      expect(shim()).not.toContain('hook.relay');
      expect(shim()).toContain('ELECTRON_RUN_AS_NODE=1');
      expect(existsSync(relay.socketPath)).toBe(false);
      expect(coldWarnings(warn)).toEqual([
        { event: 'factory_hook_relay_cold_stale_client', log_level: 'WARNING', logger: 'main.factory.hook-relay' },
      ].map((line) => expect.objectContaining(line)));
    });

    it('names a missing client as the cause', async () => {
      expect(await installWarmHookShim(home, undefined, join(home, 'no-client'))).toBeUndefined();
      expect(shim()).not.toContain('hook.relay');
      expect(coldWarnings(warn).map((line) => line.event)).toEqual(['factory_hook_relay_cold_no_client']);
    });

    it('names Node instrumentation as the cause', async () => {
      vi.stubEnv('NODE_OPTIONS', '--require=instrumentation');
      expect(await installWarmHookShim(home, undefined, peerChecker)).toBeUndefined();
      expect(shim()).not.toContain('hook.relay');
      expect(coldWarnings(warn).map((line) => line.event)).toEqual(['factory_hook_relay_cold_instrumentation']);
    });
  });

  it('leaves the running relay in place on a second startup', async () => {
    await expect(startHookRelay(home)).rejects.toThrow('live hook relay');
    expect(statSync(relay.socketPath).isSocket()).toBe(true);
  });

  it('reinstalls a missing cowork-hook in the relay form while the relay runs, and in the cold form once it stops', async () => {
    const shim = join(home, 'bin', 'cowork-hook');
    const warm = keepWarmHookShim(home, peerChecker, relay);
    rmSync(shim);
    reinstallHookShim(home);
    expect(readFileSync(shim, 'utf8')).toContain(relay.socketPath);

    const other = mkdtempSync('/tmp/cw-relay-other-');
    try {
      reinstallHookShim(other);
      expect(readFileSync(join(other, 'bin', 'cowork-hook'), 'utf8')).not.toContain(relay.socketPath);
    } finally {
      rmSync(other, { recursive: true, force: true });
    }

    await warm.stop();
    rmSync(shim);
    reinstallHookShim(home);
    const cold = readFileSync(shim, 'utf8');
    expect(cold).not.toContain(relay.socketPath);
    expect(cold).toContain('ELECTRON_RUN_AS_NODE=1');
  });

  /* Codex uses the same command with either installed shim. Only the
     working launch has a per-session hook credential. */
  describe('a Codex hook', () => {
    let helper: string;

    beforeAll(() => {
      const compiled = join(tools, 'compiled');
      execFileSync(join(__dirname, '../../../node_modules/.bin/tsc'), [
        '--outDir', compiled, '--rootDir', join(__dirname, '../..'), '--module', 'commonjs', '--target', 'es2022',
        '--moduleResolution', 'node', '--esModuleInterop', '--skipLibCheck', '--noCheck', join(__dirname, 'cowork-hook.ts'),
      ]);
      helper = join(compiled, 'main', 'factory', 'cowork-hook.js');
    }, 60_000);

    async function runsQuietly(install: () => void): Promise<void> {
      let requests = 0;
      sidecar.on('request', (_req, res) => { requests += 1; res.end('{}'); });
      const input = JSON.stringify({ hook_event_name: 'SessionStart', session_id: '019a8c3e-7b2f-7d10-9c4e-2f1a6b8d0e31' });
      install();
      const shim = join(home, 'bin', 'cowork-hook');
      expect(execFileSync(shim, ['codex'], { input, encoding: 'utf8', env: { PATH: '/usr/bin:/bin' } })).toBe('');
      await new Promise(resolve => setTimeout(resolve, 100));
      expect(requests).toBe(0);
    }

    it('exits 0 quietly in the relay form', async ctx => {
      if (compilerMissing) ctx.skip(compilerMissing);
      await runsQuietly(() => installHookShim(home, process.execPath, helper, { client: peerChecker, socketPath: relay.socketPath }));
    });

    it('exits 0 quietly in the cold form', async () => {
      await runsQuietly(() => installHookShim(home, process.execPath, helper));
    });

    it.each([true, false])('posts only with the working launch credential (relay installed: %s)', async warm => {
      const names: string[] = [];
      const token = 'fixture-codex-only';
      sidecar.on('request', async (req, res) => {
        expect(req.url).toBe('/api/v1/factory/hooks');
        expect(req.headers['x-cowork-hook-token']).toBe(token);
        const chunks: Buffer[] = [];
        for await (const chunk of req) chunks.push(chunk);
        const input = JSON.parse(Buffer.concat(chunks).toString());
        names.push(input.hook_event_name);
        expect(input.session_id).toBe('019a8c3e-7b2f-7d10-9c4e-2f1a6b8d0e31');
        res.end(JSON.stringify({ hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: 'fixture context' } }));
      });
      installHookShim(home, process.execPath, helper, warm ? { client: peerChecker, socketPath: relay.socketPath } : undefined);
      const shim = join(home, 'bin', 'cowork-hook');
      for (const name of ['UserPromptSubmit', 'SubagentStart', 'SessionStart']) {
        const input = JSON.stringify({ hook_event_name: name, session_id: '019a8c3e-7b2f-7d10-9c4e-2f1a6b8d0e31' });
        const result = await runClient(shim, ['codex'], input, { COWORK_HOOK_TOKEN: token, NODE_OPTIONS: '--invalid-fixture-option' });
        expect(result.code).toBe(0);
        if (name === 'SessionStart') expect(JSON.parse(result.stdout).hookSpecificOutput.additionalContext).toBe('fixture context');
        else expect(result.stdout).toBe('');
      }
      expect(names).toEqual(['UserPromptSubmit', 'SubagentStart', 'SessionStart']);
    });

    /* Codex runs the shell check's hook command (codexShellHookCommand())
       with sh, as it runs every command hook. */
    function runCheck(command: string): string {
      return execFileSync('/bin/sh', ['-c', codexShellHookCommand(home)], {
        input: JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command } }),
        encoding: 'utf8', env: { PATH: '/usr/bin:/bin' },
      });
    }
    const HIDDEN_PUSH = {
      hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: plainFormReason({ command: 'git push', nested: false, shellValue: 'none' }) },
    };

    /* The shell check runs in its own helper, past cowork-hook and its
       relay, whose client answers only Claude's hooks. */
    async function checksShell(install: () => void): Promise<void> {
      let requests = 0;
      sidecar.on('request', (_req, res) => { requests += 1; res.end('{}'); });
      install();
      installCodexShellHelper(home, process.execPath, helper);
      expect(JSON.parse(runCheck("sh -c 'git push'"))).toEqual(HIDDEN_PUSH);
      expect(runCheck('git status')).toBe('');
      await new Promise(resolve => setTimeout(resolve, 100));
      expect(requests).toBe(0);
    }

    it('answers the shell check beside the relay form', async ctx => {
      if (compilerMissing) ctx.skip(compilerMissing);
      await checksShell(() => installHookShim(home, process.execPath, helper, { client: peerChecker, socketPath: relay.socketPath }));
    });

    it('answers the shell check beside the cold form', async () => {
      await checksShell(() => installHookShim(home, process.execPath, helper));
    });

    /* Another checkout that starts a sidecar on the same Cowork home writes
       cowork-hook again, pointing at its own build's helper. A build from
       before the shell check prints nothing for an argument it doesn't
       read and exits 0, which Codex takes as no objection. */
    it('keeps the shell check while cowork-hook runs an older build’s helper', async () => {
      const older = join(tools, 'older-cowork-hook.js');
      writeFileSync(older, 'process.stdin.resume();\n');
      await checksShell(() => installHookShim(home, process.execPath, older));
      expect(execFileSync(join(home, 'bin', 'cowork-hook'), ['codex-shell'], { input: '{}', encoding: 'utf8', env: { PATH: '/usr/bin:/bin' } })).toBe('');
    });

    it.each([
      ['its helper is gone', (bin: string) => installCodexShellHelper(home, process.execPath, join(bin, 'gone.js'))],
      ['its Electron is gone', (bin: string) => installCodexShellHelper(home, join(bin, 'gone'), helper)],
      ['its helper fails', (bin: string) => {
        const failing = join(bin, 'failing.js');
        writeFileSync(failing, 'process.exit(1);\n');
        installCodexShellHelper(home, process.execPath, failing);
      }],
    ])('denies each command with the check’s own reason when %s, since Codex runs a command whose hook fails', (_case, install) => {
      install(tools);
      expect(JSON.parse(runCheck('git status'))).toEqual(UNCHECKED_DENY);
      expect(JSON.parse(runCheck("sh -c 'git push'"))).toEqual(UNCHECKED_DENY);
    });
  });
});

it("clamps a client's start into the 2.5 s before the relay's now, so a clock step moves it at most that far", () => {
  expect(clientStart(9_300, 10_000, 500)).toBe(-200);
  expect(clientStart(7_500, 10_000, 500)).toBe(500 - 2_500);
  expect(clientStart(7_499, 10_000, 500)).toBe(500 - 2_500);
  expect(clientStart(0, 10_000, 500)).toBe(500 - 2_500);
  expect(clientStart(10_000, 10_000, 500)).toBe(500);
  expect(clientStart(12_000, 10_000, 500)).toBe(500);
  expect(clientStart(Number.NaN, 10_000, 500)).toBe(500);
  expect(clientStart(Number.POSITIVE_INFINITY, 10_000, 500)).toBe(500);
  expect(clientStart(Number.NEGATIVE_INFINITY, 10_000, 500)).toBe(500 - 2_500);
});

it('keeps hook credentials in isolated Electron when desktop main has Node instrumentation', () => {
  expect(canHostHookRelay({ PATH: '/bin', NODE_ENV: 'production' }, ['--max-old-space-size=2048'])).toBe(true);
  expect(canHostHookRelay({ NODE_DEBUG: 'http' }, [])).toBe(false);
  expect(canHostHookRelay({ NODE_OPTIONS: '--require=instrumentation' }, [])).toBe(false);
  expect(canHostHookRelay({}, ['--inspect'])).toBe(false);
  expect(canHostHookRelay({}, [], ['electron', '--remote-debugging-port=9222'])).toBe(false);
  expect(canHostHookRelay({}, [], ['electron', '-log-net-log=/tmp/fixture'])).toBe(false);
  expect(canHostHookRelay({}, [], ['electron', '--', '-log-net-log=/tmp/fixture'])).toBe(true);
});

it('uses Chromium’s parsed switches and works without Electron app in Node mode', () => {
  expect(canHostHookRelay({}, [], ['electron'], { hasSwitch: name => name === 'remote-debugging-pipe' })).toBe(false);
  expect(canHostHookRelay({}, [], ['electron'], undefined)).toBe(true);
});

it('uses the isolated command when the Node inspector is already listening without a debug flag', () => {
  inspectorState.url = 'ws://127.0.0.1:9229/fixture';
  try {
    expect(canHostHookRelay({}, [], ['electron'])).toBe(false);
  } finally {
    inspectorState.url = undefined;
  }
});
