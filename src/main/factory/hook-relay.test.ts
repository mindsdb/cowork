import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createConnection, createServer as createSocketServer, type Socket } from 'node:net';
import { dirname, join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, type MockInstance, vi } from 'vitest';
import {
  canHostHookRelay, clientStart, ENTER_RECEIPT_WAIT_MS, ENTER_WRITE_WINDOW_MS, FRAME_HARNESSES, HOOK_FRAME_MARKER, type HookRelay, installWarmHookShim,
  keepWarmHookShim, reinstallHookShim, startHookRelay,
} from './hook-relay';
import { CODEX_HOOK_EVENTS, codexShellHookCommand } from './codex-args';
import { plainFormReason, UNCHECKED_DENY } from './codex-shell-check';
import { PACKAGED_HOOK_SWITCH, LINUX_HOOK_SWITCHES, packagedHookArgs } from '../../shared/factory-launch-checks';
import { type ClaudeHookSeen, type HookRunEnd, MAX_HOOK_BYTES, OBSERVATION_DEADLINE_MS, PLAN_STOP_DEADLINE_MS, PLAN_STOP_TOOL } from './cowork-hook';
import { installCodexShellHelper, installHookShim, installSendGateHelper } from './hook-shim';
import { createRedirectCounter } from './redirects';
import { SEND_FILE_REFUSED, sendDeny } from './send-gate';
import { TOOL_GATE_HOOK_TIMEOUT_SECONDS } from './session-settings';

const inspectorState = vi.hoisted(() => ({ url: undefined as string | undefined }));
vi.mock('node:inspector', () => ({ url: () => inspectorState.url }));

/* A hook's frame as the native client writes it: `marker` (the relay's,
   another, or none, as round 11's client wrote it), the harness, the key's
   and the body's sizes, the client's wall start in epoch milliseconds as two
   big-endian halves, high first, then the key and the body. The key is a
   Claude hook's session folder or a Codex hook's credential. */
function frame(key: string, kind: string, wallStart = Date.now(), marker: Buffer | null = HOOK_FRAME_MARKER,
  harness: number = FRAME_HARNESSES.claude, input: Record<string, unknown> = { prompt: 'hello' }): Buffer {
  const keyBytes = Buffer.from(key);
  const body = Buffer.from(JSON.stringify({ hook_event_name: kind, ...input }));
  const header = Buffer.alloc(20);
  header.writeUInt32BE(harness);
  header.writeUInt32BE(keyBytes.length, 4);
  header.writeUInt32BE(body.length, 8);
  header.writeUInt32BE(Math.floor(wallStart / 2 ** 32), 12);
  header.writeUInt32BE(wallStart % 2 ** 32, 16);
  return Buffer.concat([...marker ? [marker] : [], header, keyBytes, body]);
}

/* A Claude hook's frame as version 1's client wrote it: no harness, so the
   folder's size came first. */
function versionOneFrame(folder: string, kind: string): Buffer {
  const path = Buffer.from(folder);
  const body = Buffer.from(JSON.stringify({ hook_event_name: kind, prompt: 'hello' }));
  const header = Buffer.alloc(16);
  header.writeUInt32BE(path.length);
  header.writeUInt32BE(body.length, 4);
  header.writeUInt32BE(Math.floor(Date.now() / 2 ** 32), 8);
  header.writeUInt32BE(Date.now() % 2 ** 32, 12);
  return Buffer.concat([Buffer.from([0x43, 0x57, 0x48, 0x01]), header, path, body]);
}

/* A Codex hook's credential and conversation. The credential is a fixture,
   of the form the shim, the client and the relay take. */
const CODEX_TOKEN = 'fixture-codex-only';
const CODEX_SESSION = '019a8c3e-7b2f-7d10-9c4e-2f1a6b8d0e31';
/* All a Codex hook may print: a SessionStart's additionalContext. */
const SESSION_START_OUTPUT = JSON.stringify({ hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: 'fixture context' } });

async function response(socket: Socket): Promise<string> {
  const parts: Buffer[] = [];
  for await (const part of socket) parts.push(part);
  return Buffer.concat(parts).toString('latin1');
}

/* What the relay writes back for a frame it reads: the marker, then the hook's answer. */
const ACCEPTED = HOOK_FRAME_MARKER.toString('latin1');

/* How this system compiles its native client, as scripts/build-factory-hook-client.sh does. */
const scripts = join(__dirname, '../../../scripts');
const NATIVE_CLIENT = process.platform === 'darwin'
  ? { check: ['xcrun', '--find', 'clang'], build: ['xcrun', 'clang', '-O2', '-Wall', '-Wextra', '-Werror', '-fobjc-arc', '-framework', 'Foundation', join(scripts, 'factory-hook-relay-client.m')] }
  : { check: ['cc', '--version'], build: ['cc', '-O2', '-Wall', '-Wextra', '-Werror', join(scripts, 'factory-hook-relay-client-linux.c')] };

/* Why the compiled client's tests skip, or null when this host builds it. */
function noCompiler(): string | null {
  if (process.platform !== 'darwin' && process.platform !== 'linux') return 'the native client is for macOS and Linux';
  const [command, ...args] = NATIVE_CLIENT.check;
  return spawnSync(command, args, { stdio: 'ignore' }).status === 0 ? null : `no C compiler: ${NATIVE_CLIENT.check.join(' ')} failed`;
}
const compilerMissing = noCompiler();

/* How a run of a hook command ended: its stdout, stderr and exit status,
   and the error code of the write of its stdin, such as EPIPE when the
   command stopped reading it, as Codex's write would fail. */
interface ClientRun {
  readonly stdout: string;
  readonly stderr: string;
  readonly code: number | null;
  readonly writeError: string | null;
}

/* Runs the compiled client as cowork-hook's shim does, with `body` on its
   stdin and, for a Codex hook, `credential` on its fd 3. */
async function runClient(client: string, args: string[], body: string | Buffer, env: NodeJS.ProcessEnv = {}, credential?: string): Promise<ClientRun> {
  const child = spawn(client, args, { env, stdio: credential === undefined ? ['pipe', 'pipe', 'pipe'] : ['pipe', 'pipe', 'pipe', 'pipe'] });
  if (credential !== undefined) (child.stdio[3] as NodeJS.WritableStream).end(credential);
  const out: Buffer[] = [];
  const err: Buffer[] = [];
  let writeError: string | null = null;
  child.stdout.on('data', (part: Buffer) => out.push(part));
  child.stderr.on('data', (part: Buffer) => err.push(part));
  child.stdin.on('error', (error: NodeJS.ErrnoException) => { writeError = error.code ?? error.message; });
  const written = new Promise<void>(resolve => child.stdin.on('close', () => resolve()));
  child.stdin.end(body);
  const [[code]] = await Promise.all([once(child, 'close'), written]);
  return { stdout: Buffer.concat(out).toString(), stderr: Buffer.concat(err).toString(), code: code as number | null, writeError };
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
      const [command, ...args] = NATIVE_CLIENT.build;
      execFileSync(command, [...args, '-o', peerChecker]);
    } else {
      // Exercise framing on hosts that can't build the client.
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
      toolUseId: null, toolCall: null, agentId: null, startedAt: expect.any(Number), promptHead: null, permissionMode: null, peerPrompt: false,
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
    client.write(frame(folder, 'UserPromptSubmit', Date.now(), Buffer.from([0x43, 0x57, 0x48, HOOK_FRAME_MARKER[3] + 1])));
    expect(await response(client)).toBe('');
    const older = createConnection(relay.socketPath);
    older.write(versionOneFrame(folder, 'UserPromptSubmit'));
    expect(await response(older)).toBe('');
    expect(posts).toBe(0);
  });

  /* A Codex hook's frame carries the credential Codex holds in its
     environment, since a Codex hook names no session folder. */
  describe('a Codex frame', () => {
    it("posts the hook with the frame's credential and the client's start, hands back only a SessionStart's additionalContext, and taps nothing", async () => {
      await relay.stop();
      const tapped: string[] = [];
      relay = await startHookRelay(home, peerChecker, (_sessionId, hook) => { tapped.push(hook.event); });
      const posts: Array<{ token: unknown; event: string; startedAt: string; session: string }> = [];
      sidecar.on('request', async (req, res) => {
        const chunks: Buffer[] = [];
        for await (const chunk of req) chunks.push(chunk);
        const input = JSON.parse(Buffer.concat(chunks).toString());
        posts.push({ token: req.headers['x-cowork-hook-token'], event: input.hook_event_name, startedAt: input.started_at, session: input.session_id });
        res.end(JSON.stringify({
          continue: false, systemMessage: 'fixture message', hookSpecificOutput: { hookEventName: input.hook_event_name, additionalContext: 'fixture context' },
        }));
      });
      const wallStart = Date.now() - 300;
      for (const kind of ['SessionStart', 'UserPromptSubmit', 'Stop']) {
        const client = createConnection(relay.socketPath);
        client.write(frame(CODEX_TOKEN, kind, wallStart, HOOK_FRAME_MARKER, FRAME_HARNESSES.codex, { session_id: CODEX_SESSION }));
        expect(await response(client)).toBe(ACCEPTED + (kind === 'SessionStart' ? SESSION_START_OUTPUT : ''));
      }
      expect(posts.map(({ token, event, session }) => [token, event, session])).toEqual([
        [CODEX_TOKEN, 'SessionStart', CODEX_SESSION], [CODEX_TOKEN, 'UserPromptSubmit', CODEX_SESSION], [CODEX_TOKEN, 'Stop', CODEX_SESSION],
      ]);
      for (const { startedAt } of posts) expect(Math.abs(Date.parse(startedAt) - wallStart)).toBeLessThan(5);
      expect(tapped).toEqual([]);
    });

    /* A frame whose key isn't what its harness takes, or whose harness
       this relay doesn't know, is read no further. */
    it.each<[string, () => Buffer]>([
      ['a Codex credential with a space', () => frame('a b', 'SessionStart', Date.now(), HOOK_FRAME_MARKER, FRAME_HARNESSES.codex)],
      ['a Codex credential with a quote', () => frame('a"b', 'SessionStart', Date.now(), HOOK_FRAME_MARKER, FRAME_HARNESSES.codex)],
      ['a Codex credential that is a command', () => frame('$(id)', 'SessionStart', Date.now(), HOOK_FRAME_MARKER, FRAME_HARNESSES.codex)],
      ['a Codex credential past 128 characters', () => frame('x'.repeat(129), 'SessionStart', Date.now(), HOOK_FRAME_MARKER, FRAME_HARNESSES.codex)],
      ['a session folder as a Codex credential', () => frame(folder, 'SessionStart', Date.now(), HOOK_FRAME_MARKER, FRAME_HARNESSES.codex)],
      ['a Codex credential as a Claude session folder', () => frame(CODEX_TOKEN, 'SessionStart')],
      ['no harness', () => frame(CODEX_TOKEN, 'SessionStart', Date.now(), HOOK_FRAME_MARKER, 0)],
      ['a harness this relay does not know', () => frame(CODEX_TOKEN, 'SessionStart', Date.now(), HOOK_FRAME_MARKER, 3)],
    ])('reads no frame with %s, writes nothing back and posts nothing', async (_case, written) => {
      let posts = 0;
      sidecar.on('request', (_req, res) => { posts++; res.end(SESSION_START_OUTPUT); });
      const client = createConnection(relay.socketPath);
      client.write(written());
      expect(await response(client)).toBe('');
      expect(posts).toBe(0);
    });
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
      expect(await runClient(peerChecker, ['--check-peer'], '')).toMatchObject({ stdout: '', code: 42 + HOOK_FRAME_MARKER[3] });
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
      expect(run).toMatchObject({ stdout: decision, code: 0 });
      expect(hooks).toEqual(['PermissionRequest']);
      expect(existsSync(join(coldOut, 'stdin'))).toBe(false);
    });

    /* A plan approval that restarts the agent stops it at the plan's
       PostToolUse, which Claude Code reads from this client's stdout. */
    it("prints a PostToolUse's answer from the warm relay, and nothing for another observational hook's", async ctx => {
      if (compilerMissing) ctx.skip(compilerMissing);
      const stop = '{"continue":false,"stopReason":"Restarting Build on effort high with Ultracode off."}';
      sidecar.on('request', async (req, res) => {
        await once(req.resume(), 'end'); // Read the whole body.
        res.end(stop);
      });
      const postToolUse = JSON.stringify({ hook_event_name: 'PostToolUse', tool_name: 'ExitPlanMode', tool_input: {}, tool_response: {} });
      expect(await runClient(peerChecker, args(relay.socketPath), postToolUse)).toMatchObject({ stdout: stop, code: 0 });
      expect(await runClient(peerChecker, args(relay.socketPath), JSON.stringify({ hook_event_name: 'Stop' })))
        .toMatchObject({ stdout: '', code: 0 });
      expect(existsSync(join(coldOut, 'stdin'))).toBe(false);
    });

    /* The sidecar answers ExitPlanMode's PostToolUse once the store commits
       the closed ask, which may take longer than an observation's 2.5 s. */
    it("prints ExitPlanMode's PostToolUse answer that the sidecar gives after 2.5 s, through the warm relay", async ctx => {
      if (compilerMissing) ctx.skip(compilerMissing);
      const stop = '{"continue":false,"stopReason":"Restarting Build on effort high with Ultracode off."}';
      sidecar.on('request', async (req, res) => {
        await once(req.resume(), 'end'); // Read the whole body.
        setTimeout(() => res.end(stop), 3_000);
      });
      const postToolUse = JSON.stringify({ hook_event_name: 'PostToolUse', tool_name: 'ExitPlanMode', tool_input: {}, tool_response: {} });
      const start = performance.now();
      expect(await runClient(peerChecker, args(relay.socketPath), postToolUse)).toMatchObject({ stdout: stop, code: 0 });
      expect(performance.now() - start).toBeGreaterThan(3_000);
      expect(existsSync(join(coldOut, 'stdin'))).toBe(false);
    }, 15_000);

    /* The client's own wait, apart from the relay's: a relay that takes the
       frame and answers 3 s later. */
    it("waits past 2.5 s for ExitPlanMode's PostToolUse answer, and gives up at 2.5 s on another tool's", async ctx => {
      if (compilerMissing) ctx.skip(compilerMissing);
      const stop = '{"continue":false,"stopReason":"Restarting Build on effort high with Ultracode off."}';
      const late = join(home, 'late-relay');
      mkdirSync(late, { mode: 0o700 });
      const server = createSocketServer(socket => {
        socket.on('error', () => socket.destroy());
        socket.once('data', () => {
          socket.write(HOOK_FRAME_MARKER);
          setTimeout(() => { if (!socket.destroyed) socket.end(stop); }, 3_000);
        });
      });
      server.listen(join(late, 'hook.relay'));
      await once(server, 'listening');
      const postToolUse = (tool_name: string) => JSON.stringify({ hook_event_name: 'PostToolUse', tool_name, tool_input: {}, tool_response: {} });
      const timed = async (body: string) => {
        const start = performance.now();
        const run = await runClient(peerChecker, args(join(late, 'hook.relay')), body);
        return { run, took: performance.now() - start };
      };
      try {
        const [plan, escaped, other] = await Promise.all([
          timed(postToolUse('ExitPlanMode')), timed(postToolUse('ExitPlanMode').replace('ExitPlan', '\\u0045xitPlan')), timed(postToolUse('Bash')),
        ]);
        for (const waited of [plan, escaped]) {
          expect(waited.run).toMatchObject({ stdout: stop, code: 0 });
          expect(waited.took).toBeGreaterThan(3_000);
        }
        expect(other.run).toMatchObject({ stdout: '', code: 0 });
        expect(other.took).toBeGreaterThanOrEqual(2_400);
        expect(other.took).toBeLessThan(3_000);
        expect(existsSync(join(coldOut, 'stdin'))).toBe(false);
      } finally {
        server.close();
      }
    }, 15_000);

    it("waits as long as cowork-hook.ts's deadlines", () => {
      const source = readFileSync(join(scripts, 'factory-hook-relay-client.h'), 'utf8');
      expect(/\bObservationMs = (\d+)/.exec(source)?.[1]).toBe(String(OBSERVATION_DEADLINE_MS));
      expect(/\bPlanStopMs = (\d+)/.exec(source)?.[1]).toBe(String(PLAN_STOP_DEADLINE_MS));
      expect(source).toContain(`field_is(&names->tool, "${PLAN_STOP_TOOL}")`);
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
        socket.on('error', () => socket.destroy());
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
        socket.on('error', () => socket.destroy());
        socket.once('data', () => socket.end('{"x":1}'));
      });
      server.listen(join(other, 'hook.relay'));
      await once(server, 'listening');
      try {
        const run = await runClient(peerChecker, args(join(other, 'hook.relay')), body);
        expect(run).toMatchObject({ stdout: '', code: 0 });
        expect(readFileSync(join(coldOut, 'stdin'), 'utf8')).toBe(body);
      } finally {
        server.close();
      }
    });

    /* Neither system queues a connection past the listener's backlog: macOS
       refuses it, and Linux answers EAGAIN. The relay then holds none of the
       hook, so the hook runs cold. */
    it("runs the hook cold when the relay's queue is full", async ctx => {
      if (compilerMissing) ctx.skip(compilerMissing);
      const full = join(home, 'full-relay');
      mkdirSync(full, { mode: 0o700 });
      const socketPath = join(full, 'hook.relay');
      const stalled = spawn(process.execPath, ['-e', `require('node:net').createServer().listen({ path: process.argv[1], backlog: 1 }, () => {
        require('node:fs').writeSync(1, 'listening');
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);
      })`, socketPath], { stdio: ['ignore', 'pipe', 'ignore'] });
      const queued: Socket[] = [];
      try {
        await once(stalled.stdout, 'data');
        for (let i = 0; i < 4; i++) {
          const socket = createConnection(socketPath);
          queued.push(socket);
          await new Promise(resolve => socket.once('connect', resolve).once('error', resolve));
        }
        expect(await runClient(peerChecker, args(socketPath), body)).toMatchObject({ stdout: '', code: 0 });
        expect(readFileSync(join(coldOut, 'stdin'), 'utf8')).toBe(body);
      } finally {
        stalled.kill('SIGKILL');
        for (const socket of queued) socket.destroy();
      }
    });

    /* A packaged app's cold command, which the client passes on whole, so
       the app takes it as a hook. */
    it("runs a packaged app's hook cold with its switches and the installing desktop's home", async ctx => {
      if (compilerMissing) ctx.skip(compilerMissing);
      await relay.stop();
      const switches = process.platform === 'linux' ? LINUX_HOOK_SWITCHES : [];
      const packaged = [relay.socketPath, cold, PACKAGED_HOOK_SWITCH, ...switches, 'claude', folder];
      expect(await runClient(peerChecker, packaged, body, { HOME: home, NODE_OPTIONS: 'fixture' })).toMatchObject({ code: 0, writeError: null });
      expect(readFileSync(join(coldOut, 'stdin'), 'utf8')).toBe(body);
      const coldArgs = readFileSync(join(coldOut, 'args'), 'utf8').trimEnd().split(' ');
      expect(packagedHookArgs([cold, ...coldArgs], process.platform)).toEqual(['claude', folder]);
      const env = readFileSync(join(coldOut, 'env'), 'utf8');
      expect(env).toContain(`HOME=${home}\n`);
      expect(env).not.toMatch(/ELECTRON_RUN_AS_NODE|NODE_OPTIONS/);
    });

    it('runs nothing for a command of another shape', async ctx => {
      if (compilerMissing) ctx.skip(compilerMissing);
      await relay.stop();
      const switches = process.platform === 'linux' ? LINUX_HOOK_SWITCHES : [];
      const socket = relay.socketPath;
      for (const wrong of [
        [socket, cold, PACKAGED_HOOK_SWITCH, ...switches, '--another', 'claude', folder],
        [socket, cold, PACKAGED_HOOK_SWITCH, ...switches, 'claude'],
        [socket, cold, '/helper/cowork-hook.js', ...LINUX_HOOK_SWITCHES, 'claude', folder],
        [socket, cold, '--another', 'claude', folder],
        [socket, 'electron', '/helper/cowork-hook.js', 'claude', folder],
        [socket, cold, '/helper/cowork-hook.js', 'other', folder],
        [socket, cold, '/helper/cowork-hook.js', 'claude', 'folder'],
        [socket, cold, '/helper/cowork-hook.js', 'claude', '/' + 'x'.repeat(4096)],
      ]) {
        expect(await runClient(peerChecker, wrong, '', { HOME: home }), wrong.join(' ')).toMatchObject({ stdout: '', stderr: '', code: 0 });
      }
      expect(existsSync(join(coldOut, 'args'))).toBe(false);
    });

    /* Claude Code closes its end of a PermissionRequest's stdout as the user
       answers in the tab, which cancels the ask. Its stdout is a socket when
       Node makes it and a pipe when a shell does. */
    describe.skipIf(compilerMissing !== null)("with a PermissionRequest whose stdout's reader goes away", () => {
      async function cancels(start: () => ReturnType<typeof spawn>, leave: (child: ReturnType<typeof spawn>) => void): Promise<void> {
        await relay.stop();
        const ends: Array<Promise<HookRunEnd>> = [];
        relay = await startHookRelay(home, peerChecker, (_sessionId, _hook, end) => { ends.push(end); });
        const held = once(sidecar, 'request');
        const child = start();
        const closed = once(child, 'close');
        child.stdin!.on('error', () => undefined);
        child.stdin!.write(body); // No end: the reader alone ends the wait.
        child.stdin!.end();
        await held;
        /* The hook waits while its reader stays. */
        await new Promise(resolve => setTimeout(resolve, 200));
        expect(child.exitCode).toBeNull();
        leave(child);
        await closed;
        expect(await ends[0]).toBe('cancelled');
        expect(existsSync(join(coldOut, 'stdin'))).toBe(false);
      }

      it('cancels the ask for a socket', async () => {
        await cancels(
          () => spawn(peerChecker, args(relay.socketPath), { env: {}, stdio: ['pipe', 'pipe', 'ignore'] }),
          child => child.stdout!.destroy(),
        );
      });

      it('cancels the ask for a pipe', async () => {
        /* The shell's reader goes once its own stdin, fd 4 here, ends. */
        await cancels(
          () => spawn('/bin/sh', ['-c', '"$0" "$@" | /bin/cat <&4 >/dev/null', peerChecker, ...args(relay.socketPath)],
            { env: {}, stdio: ['pipe', 'ignore', 'ignore', 'ignore', 'pipe'] }),
          child => (child.stdio[4] as NodeJS.WritableStream).end(),
        );
      });
    });

    /* What the client reads of its input: `prints` for a PermissionRequest,
       whose answer it prints, `forwards` for an input that names another
       event, and `drops` for one that is no JSON object with an event, which
       reaches no relay and runs nothing cold. */
    describe.skipIf(compilerMissing !== null)('reading its input', () => {
      const answer = '{"read":true}';
      const nested = (arrays: number) => '{"hook_event_name":"PermissionRequest","x":' + '['.repeat(arrays) + ']'.repeat(arrays) + '}';
      const withValue = (json: string) => `{"hook_event_name":"PermissionRequest","x":${json}}`;
      let frames: number;
      let server: ReturnType<typeof createSocketServer>;
      let socketPath: string;

      beforeEach(async () => {
        frames = 0;
        const folder = join(home, 'reading-relay');
        mkdirSync(folder, { mode: 0o700 });
        socketPath = join(folder, 'hook.relay');
        server = createSocketServer(socket => {
          socket.on('error', () => socket.destroy());
          socket.once('data', () => {
            frames += 1;
            socket.resume();
            socket.end(Buffer.concat([HOOK_FRAME_MARKER, Buffer.from(answer)]));
          });
        });
        server.listen(socketPath);
        await once(server, 'listening');
      });
      afterEach(() => { server.close(); });

      async function reads(input: string | Buffer): Promise<'prints' | 'forwards' | 'drops'> {
        const before = frames;
        const run = await runClient(peerChecker, args(socketPath), input);
        expect(run).toMatchObject({ stderr: '', code: 0 });
        expect(existsSync(join(coldOut, 'stdin'))).toBe(false);
        if (frames === before) return 'drops';
        return run.stdout === answer ? 'prints' : 'forwards';
      }

      it.each<[string, string | Buffer, 'prints' | 'forwards' | 'drops']>([
        ['white space around every part', ' \t\r\n{ "hook_event_name" : "PermissionRequest" , "x" : [ 1 , { } , [ ] ] } \n', 'prints'],
        ['escapes in the key and the value', '{"hook\\u005Fevent_name":"\\u0050ermission\\u0052equest"}', 'prints'],
        ['every escape', withValue('"\\"\\\\\\/\\b\\f\\n\\r\\t\\u00fF\\ud83d\\ude00"'), 'prints'],
        ['raw characters of each UTF-8 length', withValue('"\u007f\u00e9\u20ac\ufeff\u{1f600}"'), 'prints'],
        ['each kind of value', withValue('[true,false,null,"",0,-0,10,0.5,-1.25e+10,1E-3,{"a":{"b":[]}}]'), 'prints'],
        ['a string far past a name', withValue(JSON.stringify('x'.repeat(1024 * 1024))), 'prints'],
        ['the name in a nested object', '{"x":{"hook_event_name":"Stop"},"hook_event_name":"PermissionRequest"}', 'prints'],
        ['the first of two events', '{"hook_event_name":"PermissionRequest","hook_event_name":"Stop"}', 'prints'],
        ['the second of two events', '{"hook_event_name":"Stop","hook_event_name":"PermissionRequest"}', 'forwards'],
        ['a string after an event that is none', '{"hook_event_name":1,"hook_event_name":"PermissionRequest"}', 'drops'],
        ['the deepest nesting', nested(512), 'prints'],
        ['a deeper nesting', nested(513), 'drops'],
        ['a nesting that would fill the stack', '{"x":' + '['.repeat(2_000_000), 'drops'],
        ['an event with a NUL past the name', '{"hook_event_name":"PermissionRequest\\u0000"}', 'forwards'],
        ['an event cut short', '{"hook_event_name":"PermissionReques"}', 'forwards'],
        ['a long event', JSON.stringify({ hook_event_name: 'PermissionRequest'.repeat(1000) }), 'forwards'],
        ['an empty event', '{"hook_event_name":""}', 'forwards'],
        ['a key with a NUL past the name', '{"hook_event_name\\u0000":"PermissionRequest"}', 'drops'],
        ['only a nested event', '{"x":{"hook_event_name":"PermissionRequest"}}', 'drops'],
        ['an array', '[{"hook_event_name":"PermissionRequest"}]', 'drops'],
        ['an empty object', '{}', 'drops'],
        ['no input', '', 'drops'],
        ['only white space', ' \n', 'drops'],
        ['text after the object', '{"hook_event_name":"PermissionRequest"}x', 'drops'],
        ['a NUL after the object', '{"hook_event_name":"PermissionRequest"}\0', 'drops'],
        ['an object cut short', '{"hook_event_name":"PermissionRequest"', 'drops'],
        ['a string cut short', '{"hook_event_name":"PermissionRequest', 'drops'],
        ['an escape cut short', '{"hook_event_name":"PermissionRequest\\', 'drops'],
        ['a hex escape cut short', '{"hook_event_name":"\\u00', 'drops'],
        ['an unknown escape', withValue('"\\x"'), 'drops'],
        ['a hex escape with another letter', withValue('"\\u00g0"'), 'drops'],
        ['a raw line break in a string', withValue('"a\nb"'), 'drops'],
        ['a raw NUL in a string', withValue('"a\0b"'), 'drops'],
        ['a leading zero', withValue('01'), 'drops'],
        ['a bare minus sign', withValue('-'), 'drops'],
        ['a point with no digit', withValue('1.'), 'drops'],
        ['an exponent with no digit', withValue('1e+'), 'drops'],
        ['a plus sign', withValue('+1'), 'drops'],
        ['a word cut short', withValue('tru'), 'drops'],
        ['a key with no quotes', '{hook_event_name:"PermissionRequest"}', 'drops'],
        ['a missing colon', '{"hook_event_name" "PermissionRequest"}', 'drops'],
        ['another kind of space', '\f{"hook_event_name":"PermissionRequest"}', 'drops'],
        ['a byte that is no UTF-8', Buffer.from(withValue('"\xff"'), 'latin1'), 'drops'],
        ['a character in more bytes than it takes', Buffer.from(withValue('"\xc0\xaf"'), 'latin1'), 'drops'],
        ['a surrogate as UTF-8', Buffer.from(withValue('"\xed\xa0\x80"'), 'latin1'), 'drops'],
        ['a code past the last character', Buffer.from(withValue('"\xf4\x90\x80\x80"'), 'latin1'), 'drops'],
        ['a character cut short', Buffer.from(withValue('"\xe2\x82"'), 'latin1'), 'drops'],
      ])('handles %s', async (_case, input, outcome) => {
        expect(await reads(input)).toBe(outcome);
      });

      /* NSJSONSerialization refuses these valid values, and the Linux
         client's own reader takes them as JSON.parse does. */
      it.skipIf(process.platform !== 'linux').each([
        ['half a surrogate pair, as JSON.stringify writes one', withValue(JSON.stringify('cut \ud83d'))],
        ['two halves of the wrong order', withValue('"\\ude00\\ud83d"')],
        ['a number past a double', withValue('1e400')],
      ])('takes %s', async (_case, input) => {
        expect(await reads(input)).toBe('prints');
      });
    });

    /* A Codex hook: `codex` and the account's factory folder, with the hook
       credential on fd 3, as cowork-hook's shim runs the client. */
    describe.skipIf(compilerMissing !== null)('with a Codex hook', () => {
      let codexCold: string;
      const codexArgs = (socketPath: string) => [socketPath, codexCold, '/helper/cowork-hook.js', 'codex', join(home, 'factory')];
      const codexInput = (kind: string, extra: Record<string, unknown> = {}) => JSON.stringify({ hook_event_name: kind, session_id: CODEX_SESSION, ...extra });

      beforeEach(() => {
        // The cold target stands in for Electron: it keeps its stdin, its fd 3, its environment and its arguments.
        codexCold = join(home, 'codex-electron');
        writeFileSync(codexCold, '#!/bin/sh\n/bin/cat > ' + join(coldOut, 'stdin') + '\n/bin/cat <&3 > ' + join(coldOut, 'fd3')
          + '\n/usr/bin/env > ' + join(coldOut, 'env') + '\necho "$@" > ' + join(coldOut, 'args') + '\n', { mode: 0o700 });
      });

      /* Each post the sidecar got: the credential and the event. */
      function sidecarPosts(): Array<[unknown, string]> {
        const posts: Array<[unknown, string]> = [];
        sidecar.on('request', async (req, res) => {
          const chunks: Buffer[] = [];
          for await (const chunk of req) chunks.push(chunk);
          const input = JSON.parse(Buffer.concat(chunks).toString());
          posts.push([req.headers['x-cowork-hook-token'], input.hook_event_name]);
          res.end(JSON.stringify({ continue: false, systemMessage: 'fixture message', hookSpecificOutput: { hookEventName: input.hook_event_name, additionalContext: 'fixture context' } }));
        });
        return posts;
      }

      it('hands each hook to the warm relay with the credential from fd 3 and prints only a SessionStart’s context, with no cold run', async () => {
        const posts = sidecarPosts();
        for (const kind of ['SessionStart', 'UserPromptSubmit', 'SessionEnd']) {
          const run = await runClient(peerChecker, codexArgs(relay.socketPath), codexInput(kind), {}, CODEX_TOKEN);
          expect(run).toEqual({ stdout: kind === 'SessionStart' ? SESSION_START_OUTPUT : '', stderr: '', code: 0, writeError: null });
        }
        expect(posts).toEqual([[CODEX_TOKEN, 'SessionStart'], [CODEX_TOKEN, 'UserPromptSubmit'], [CODEX_TOKEN, 'SessionEnd']]);
        expect(existsSync(join(coldOut, 'stdin'))).toBe(false);
      });

      it.each([
        ['the warm relay refuses the frame', true],
        ['no relay listens on the socket', false],
      ])('runs the hook cold with its whole body and its credential on fd 3 when %s', async (_case, listening) => {
        await relay.stop();
        if (listening) {
          const checker = join(home, 'checker');
          writeFileSync(checker, '#!/bin/sh\nexit 1\n', { mode: 0o700 });
          relay = await startHookRelay(home, checker);
        }
        const posts = sidecarPosts();
        const large = codexInput('UserPromptSubmit', { prompt: 'x'.repeat(200_000) });
        const run = await runClient(peerChecker, codexArgs(relay.socketPath), large, {}, CODEX_TOKEN);
        expect(run).toEqual({ stdout: '', stderr: '', code: 0, writeError: null });
        expect(posts).toEqual([]);
        expect(readFileSync(join(coldOut, 'stdin'), 'utf8')).toBe(large);
        expect(readFileSync(join(coldOut, 'fd3'), 'utf8')).toBe(CODEX_TOKEN);
        expect(readFileSync(join(coldOut, 'args'), 'utf8')).toBe('/helper/cowork-hook.js codex ' + join(home, 'factory') + '\n');
        const env = readFileSync(join(coldOut, 'env'), 'utf8');
        expect(env).toContain('ELECTRON_RUN_AS_NODE=1\n');
        expect(env).toMatch(/^COWORK_HOOK_START_MS=\d{13}$/m);
        expect(env).not.toContain(CODEX_TOKEN);
      });

      /* More than a pipe holds, so a client that stopped reading would leave
         the writer's write to fail with EPIPE, as Codex's would. */
      const pastPipe = codexInput('PostToolUse', { tool_response: 'x'.repeat(1024 * 1024) });
      it.each<[string, string | undefined]>([
        ['no fd 3', undefined],
        ['an empty credential', ''],
        ['a credential with a space', 'a b'],
        ['a credential with a quote', 'a"b'],
        ['a credential that is a command', '$(id)'],
        ['a credential past 128 characters', 'x'.repeat(129)],
      ])('reads the input to its end, posts nothing, runs nothing cold and prints nothing with %s', async (_case, credential) => {
        const posts = sidecarPosts();
        const run = await runClient(peerChecker, codexArgs(relay.socketPath), pastPipe, {}, credential);
        expect(run).toEqual({ stdout: '', stderr: '', code: 0, writeError: null });
        expect(posts).toEqual([]);
        expect(existsSync(join(coldOut, 'stdin'))).toBe(false);
      });

      /* Desktop main's relay hands back only a SessionStart's
         additionalContext. The client prints nothing for another hook,
         whatever a relay answers it. */
      it.each([['SessionStart', true], ['UserPromptSubmit', false], ['Stop', false]] as const)(
        'prints what a relay answers a Codex %s only for a SessionStart', async (kind, prints) => {
        const other = join(home, 'answering-relay');
        mkdirSync(other, { mode: 0o700 });
        const answer = JSON.stringify({ continue: false, hookSpecificOutput: { hookEventName: kind, additionalContext: 'fixture context' } });
        const server = createSocketServer(socket => {
          socket.on('error', () => socket.destroy());
          socket.once('data', () => socket.end(Buffer.concat([HOOK_FRAME_MARKER, Buffer.from(answer)])));
        });
        server.listen(join(other, 'hook.relay'));
        await once(server, 'listening');
        try {
          const run = await runClient(peerChecker, codexArgs(join(other, 'hook.relay')), codexInput(kind), {}, CODEX_TOKEN);
          expect(run).toEqual({ stdout: prints ? answer : '', stderr: '', code: 0, writeError: null });
          expect(existsSync(join(coldOut, 'stdin'))).toBe(false);
        } finally {
          server.close();
        }
      });

      it('reads an input past the cap to its end, posts nothing and runs nothing cold', async () => {
        const posts = sidecarPosts();
        const over = codexInput('PostToolUse', { tool_response: 'x'.repeat(MAX_HOOK_BYTES + 1024 * 1024) });
        const run = await runClient(peerChecker, codexArgs(relay.socketPath), over, {}, CODEX_TOKEN);
        expect(run).toEqual({ stdout: '', stderr: '', code: 0, writeError: null });
        expect(posts).toEqual([]);
        expect(existsSync(join(coldOut, 'stdin'))).toBe(false);
      }, 10_000);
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
        'ELECTRON_ENABLE_LOGGING', 'ELECTRON_LOG_FILE', 'DYLD_INSERT_LIBRARIES', 'DYLD_LIBRARY_PATH', 'DYLD_FRAMEWORK_PATH',
        'LD_PRELOAD', 'LD_LIBRARY_PATH', 'LD_AUDIT']) {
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

    it.each([42, 44])('keeps the cold command for an older client whose check-peer exits %i', async code => {
      const older = join(home, 'older-client');
      writeFileSync(older, `#!/bin/sh\nexit ${code}\n`, { mode: 0o700 });
      expect(await installWarmHookShim(home, undefined, older)).toBeUndefined();
      expect(shim()).not.toContain('hook.relay');
      expect(shim()).toContain('ELECTRON_RUN_AS_NODE=1');
      expect(existsSync(relay.socketPath)).toBe(false);
      expect(coldWarnings(warn)).toEqual([
        { event: 'factory_hook_relay_cold_stale_client', log_level: 'WARNING', logger: 'main.factory.hook-relay' },
      ].map((line) => expect.objectContaining(line)));
    });

    it("takes a checkout's client built under a umask that lets the group write", async ctx => {
      if (compilerMissing) ctx.skip(compilerMissing);
      const checkout = join(home, 'checkout');
      const scripts = join(__dirname, '../../../scripts');
      for (const name of readdirSync(scripts).filter(file => /^(build-factory-hook-client|factory-(hook-relay-client|writer-session))/.test(file))) {
        cpSync(join(scripts, name), join(checkout, 'scripts', name));
      }
      execFileSync('/bin/sh', ['-c', 'umask 002; exec sh scripts/build-factory-hook-client.sh'], { cwd: checkout });
      const client = join(checkout, 'dist', 'main', 'main', 'factory', 'hook-relay-client');
      const warm = await installWarmHookShim(home, undefined, client);
      expect(coldWarnings(warn)).toEqual([]);
      expect(warm).toBeDefined();
      await warm?.stop();
    }, 30_000);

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

  describe('the installed hook shims', () => {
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

    it('exits 0 quietly in the relay form without a hook credential', async ctx => {
      if (compilerMissing) ctx.skip(compilerMissing);
      await runsQuietly(() => installHookShim(home, process.execPath, helper, { client: peerChecker, socketPath: relay.socketPath }));
    });

    /* Claude Code runs both PreToolUse hooks of a send side by side, and no
       hook after the gate's deny. Cowork's Enter holds while a call is
       pending (terminal-typing.ts). */
    it.for([
      { sender: 'the agent', agentId: null, first: 'mark' }, { sender: 'the agent', agentId: null, first: 'refusal' },
      { sender: 'a subagent', agentId: 'a8fa8eb7ae2fcad2e', first: 'mark' }, { sender: 'a subagent', agentId: 'a8fa8eb7ae2fcad2e', first: 'refusal' },
    ])('leaves no call of $sender pending once the installed send gate refused it, with the $first first', { timeout: 30_000 }, async ({ agentId, first }, ctx) => {
      if (compilerMissing) ctx.skip(compilerMissing);
      await relay.stop();
      const counter = createRedirectCounter({
        fetch: async () => new Response('{}'), origin: () => 'http://127.0.0.1:1', headers: () => ({}), now: () => new Date(), timeoutMs: 1_000,
      });
      const seen: ClaudeHookSeen[] = [];
      relay = await startHookRelay(home, peerChecker, (sessionId, hook, end) => {
        seen.push(hook);
        return counter.claudeHook(sessionId, hook, end);
      });
      installHookShim(home, process.execPath, helper, { client: peerChecker, socketPath: relay.socketPath });
      installSendGateHelper(home, process.execPath, helper);
      const runHook = async (name: string, args: string[], toolUseId: string) => {
        const input = JSON.stringify({
          hook_event_name: 'PreToolUse', tool_name: 'SendFile', tool_use_id: toolUseId, tool_input: { to: 'Payroll', path: 'x' },
          ...(agentId !== null && { agent_id: agentId }),
        });
        const run = await runClient(join(home, 'bin', name), args, input, { PATH: '/missing' });
        expect(run.code).toBe(0);
        return run.stdout;
      };
      const mark = async (toolUseId: string) => expect(await runHook('cowork-hook', ['claude', folder], toolUseId)).toBe('');
      const refuse = async (toolUseId: string) => {
        expect(await runHook('cowork-send-gate', [folder, home, home], toolUseId)).toBe(JSON.stringify(sendDeny(SEND_FILE_REFUSED)));
        await vi.waitFor(() => expect(seen).toContainEqual(expect.objectContaining({ event: 'PermissionDenied', toolUseId, agentId })), { timeout: 5_000 });
      };
      if (first === 'mark') {
        await mark('toolu_1');
        expect(counter.toolPending('one')).toBe(true);
        await refuse('toolu_1');
      } else {
        await refuse('toolu_1');
        await mark('toolu_1');
      }
      expect(counter.toolPending('one')).toBe(false);
      /* A call nothing refused still holds the Enter. */
      await mark('toolu_2');
      expect(counter.toolPending('one')).toBe(true);
    });

    it('exits 0 quietly in the cold form without a hook credential', async () => {
      await runsQuietly(() => installHookShim(home, process.execPath, helper));
    });

    /* The forms of cowork-hook a case installs: the relay form, which needs
       the compiled client, and the cold form. */
    const forms: boolean[] = compilerMissing ? [false] : [true, false];
    const install = (warm: boolean, electron = process.execPath) =>
      installHookShim(home, electron, helper, warm ? { client: peerChecker, socketPath: relay.socketPath } : undefined);

    it.each(forms)('prints a native Claude ask for a secrets-file read and nothing for a template (relay installed: %s)', async warm => {
      install(warm);
      const command = join(home, 'bin', 'cowork-hook');
      const read = (path: string) => runClient(command, ['claude', folder], JSON.stringify({
        hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: `grep PLACEHOLDER ${path}` },
      }));
      const secret = await read('.env');
      expect(secret.code).toBe(0);
      expect(JSON.parse(secret.stdout)).toEqual({ hookSpecificOutput: {
        hookEventName: 'PreToolUse', permissionDecision: 'ask', permissionDecisionReason: expect.stringContaining('.env'),
      } });
      expect(await read('.env.example')).toMatchObject({ code: 0, stdout: '' });
    });

    it.each(forms)('delivers the complete launch memory on startup and after compaction (relay installed: %s)', async warm => {
      // Codex's default spill keeps both ends of a long answer. The middle rule must reach the CLI too.
      const paragraph = 'Use the project notes. '.repeat(350);
      const memory = [paragraph, 'Ask before changing the schema.', paragraph, 'Prefix branches with eng-.'].join('\n');
      const sources: string[] = [];
      sidecar.on('request', async (req, res) => {
        const chunks: Buffer[] = [];
        for await (const chunk of req) chunks.push(chunk);
        sources.push(JSON.parse(Buffer.concat(chunks).toString()).source);
        res.end(JSON.stringify({ hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: memory } }));
      });
      install(warm);
      for (const source of ['startup', 'compact']) {
        const input = JSON.stringify({ hook_event_name: 'SessionStart', session_id: CODEX_SESSION, source });
        const run = await runClient(join(home, 'bin', 'cowork-hook'), ['codex'], input, { COWORK_HOOK_TOKEN: CODEX_TOKEN });
        expect(run.code).toBe(0);
        expect(run.stderr).toBe('');
        expect(JSON.parse(run.stdout)).toEqual({ hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: memory } });
      }
      expect(sources).toEqual(['startup', 'compact']);
    });

    /* The sidecar answers each hook with its own event's output, and with
       fields that would stop Codex or reach the user, so the test pins what
       may reach Codex: SessionStart's additionalContext alone. */
    it.each(forms)('posts only with the working launch credential (relay installed: %s)', async warm => {
      const names: string[] = [];
      sidecar.on('request', async (req, res) => {
        expect(req.url).toBe('/api/v1/factory/hooks');
        expect(req.headers['x-cowork-hook-token']).toBe(CODEX_TOKEN);
        const chunks: Buffer[] = [];
        for await (const chunk of req) chunks.push(chunk);
        const input = JSON.parse(Buffer.concat(chunks).toString());
        names.push(input.hook_event_name);
        expect(input.session_id).toBe(CODEX_SESSION);
        res.end(JSON.stringify({
          continue: false, systemMessage: 'fixture message', hookSpecificOutput: { hookEventName: input.hook_event_name, additionalContext: 'fixture context' },
        }));
      });
      install(warm);
      const shim = join(home, 'bin', 'cowork-hook');
      for (const name of CODEX_HOOK_EVENTS) {
        const input = JSON.stringify({ hook_event_name: name, session_id: CODEX_SESSION });
        const result = await runClient(shim, ['codex'], input, { COWORK_HOOK_TOKEN: CODEX_TOKEN, NODE_OPTIONS: '--invalid-fixture-option' });
        expect(result).toEqual({ stdout: name === 'SessionStart' ? SESSION_START_OUTPUT : '', stderr: '', code: 0, writeError: null });
      }
      expect(names).toEqual(CODEX_HOOK_EVENTS);
    });

    /* With the working launch credential and a sidecar that is gone, refuses,
       fails, answers no JSON or never answers, the tab carries on with no
       hook error: nothing reaches Codex's stdout or the user's terminal. Each
       refusal carries a SessionStart's body, which only a 200 may hand to
       Codex. */
    const answering = (status: number, body: string) => () => {
      sidecar.on('request', (req, res) => { req.resume(); res.writeHead(status); res.end(body); });
    };
    const failures: Array<[string, () => void, number]> = [
      ['the sidecar’s socket is removed', () => rmSync(join(home, 'factory', 'cowork.sock')), 0],
      ['the sidecar answers 401', answering(401, SESSION_START_OUTPUT), 1],
      ['the sidecar answers 413', answering(413, SESSION_START_OUTPUT), 1],
      ['the sidecar answers 500', answering(500, SESSION_START_OUTPUT), 1],
      ['the sidecar returns no launch memory', answering(200, '{}'), 1],
      ['the serialized memory exceeds the hook response limit', answering(200, JSON.stringify({
        hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: 'x'.repeat(MAX_HOOK_BYTES) },
      })), 1],
      ['the sidecar answers with no JSON', answering(200, '{not json'), 1],
      ['the sidecar never answers', () => { sidecar.on('request', (req) => { req.resume(); }); }, 1],
    ];
    it.each(forms.flatMap(warm => failures.map(([name, arrange, posts]) => [name, warm, arrange, posts] as const)))(
      'exits 0 with no output, with the working launch credential, when %s (relay installed: %s)', async (_case, warm, arrange, posts) => {
      let requests = 0;
      sidecar.on('request', () => { requests += 1; });
      arrange();
      install(warm);
      const input = JSON.stringify({ hook_event_name: 'SessionStart', session_id: CODEX_SESSION });
      const result = await runClient(join(home, 'bin', 'cowork-hook'), ['codex'], input, { COWORK_HOOK_TOKEN: CODEX_TOKEN });
      expect(result).toEqual({ stdout: '', stderr: '', code: 0, writeError: null });
      expect(requests).toBe(posts);
    }, 10_000);

    /* Codex writes a hook's whole input to its stdin. The helper reads an
       input past the sidecar's cap to its end, keeping none of it, so the
       write never meets a closed pipe. The input runs a mebibyte past the
       cap, more than a pipe holds once the helper stops reading. */
    it.each(forms)('reads an input past the cap to its end, posts nothing, and exits 0 with no output (relay installed: %s)', async warm => {
      let requests = 0;
      sidecar.on('request', (req, res) => { requests += 1; req.resume(); res.end('{}'); });
      install(warm);
      const input = JSON.stringify({ hook_event_name: 'PostToolUse', session_id: CODEX_SESSION, tool_response: 'x'.repeat(MAX_HOOK_BYTES + 1024 * 1024) });
      const result = await runClient(join(home, 'bin', 'cowork-hook'), ['codex'], input, { COWORK_HOOK_TOKEN: CODEX_TOKEN });
      expect(result).toEqual({ stdout: '', stderr: '', code: 0, writeError: null });
      expect(requests).toBe(0);
    }, 10_000);

    /* While the relay runs, desktop main runs each Codex hook, so no hook
       starts an Electron of its own: a fresh Electron costs about 80 ms per
       hook, and Codex waits for each one. Once the relay stops, the same
       command starts the Electron as before. The stand-in Electron notes
       each start and runs the helper as the real one would. */
    it.skipIf(compilerMissing !== null)('runs every Codex hook in desktop main while the relay runs, and starts the Electron once it stops', async () => {
      const names: string[] = [];
      sidecar.on('request', async (req, res) => {
        const chunks: Buffer[] = [];
        for await (const chunk of req) chunks.push(chunk);
        names.push(JSON.parse(Buffer.concat(chunks).toString()).hook_event_name);
        res.end(SESSION_START_OUTPUT);
      });
      const starts = join(home, 'electron-starts');
      const electron = join(home, 'stand-in-electron');
      writeFileSync(electron, '#!/bin/sh\necho started >> ' + starts + '\nexec ' + process.execPath + ' "$@"\n', { mode: 0o700 });
      install(true, electron);
      const shim = join(home, 'bin', 'cowork-hook');
      const hook = (name: string) => runClient(shim, ['codex'], JSON.stringify({ hook_event_name: name, session_id: CODEX_SESSION }),
        { COWORK_HOOK_TOKEN: CODEX_TOKEN });
      for (const name of CODEX_HOOK_EVENTS) {
        expect(await hook(name)).toEqual({ stdout: name === 'SessionStart' ? SESSION_START_OUTPUT : '', stderr: '', code: 0, writeError: null });
      }
      expect(names).toEqual(CODEX_HOOK_EVENTS);
      expect(existsSync(starts)).toBe(false);

      await relay.stop();
      expect(await hook('SessionStart')).toEqual({ stdout: SESSION_START_OUTPUT, stderr: '', code: 0, writeError: null });
      expect(names).toEqual([...CODEX_HOOK_EVENTS, 'SessionStart']);
      expect(readFileSync(starts, 'utf8')).toBe('started\n');
    }, 20_000);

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
       relay, which runs only cowork-hook's hooks. */
    async function checksShell(install: () => void): Promise<void> {
      let requests = 0;
      sidecar.on('request', (_req, res) => { requests += 1; res.end('{}'); });
      install();
      installCodexShellHelper(home, process.execPath, helper);
      expect(JSON.parse(runCheck("sh -c 'git push'"))).toEqual(HIDDEN_PUSH);
      expect(runCheck('git status')).toBe('');
      expect(JSON.parse(runCheck('grep PLACEHOLDER .env'))).toEqual({ hookSpecificOutput: {
        hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: expect.stringContaining('.env'),
      } });
      expect(runCheck('grep PLACEHOLDER .env.example')).toBe('');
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
  for (const name of ['DYLD_INSERT_LIBRARIES', 'LD_PRELOAD', 'LD_LIBRARY_PATH', 'LD_AUDIT']) {
    expect(canHostHookRelay({ [name]: '/tmp/fixture' }, []), name).toBe(false);
  }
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
