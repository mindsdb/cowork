import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { createServer as createSocket, type Server as SocketServer } from 'node:net';
import { dirname, join, relative, resolve } from 'node:path';
import { once } from 'node:events';
import { PassThrough, Readable } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { UNCHECKED_DENY } from './codex-shell-check';
import {
  type ClaudeHookSeen, MAX_HOOK_BYTES, OBSERVATION_DEADLINE_MS, PLAN_STOP_DEADLINE_MS, runClaudeHook, runCodexHook, runCodexShellHook,
  runSendGateHook, SEND_GATE_BUDGET_MS, SEND_GATE_INPUT_MS, SEND_GATE_REPORT_MS,
} from './cowork-hook';
import { SEND_FILE_REFUSED, SEND_GATE_ALLOW, SEND_UNCHECKED, SEND_UNDECIDED, sendGateLine } from './send-gate';
import { SEND_GATE_HOOK_TIMEOUT_SECONDS } from './session-settings';

/* The checkout's own modules a module loads at run time, followed through
   each: every relative import but an `import type` or one that names only
   types, which TypeScript drops from the compiled entry. */
function runtimeModules(file: string, seen = new Set<string>()): Set<string> {
  const source = readFileSync(file, 'utf8');
  for (const [, clause, path] of source.matchAll(/^import\s+([^;]*?)\s+from\s+'(\.[^']+)';/gmu)) {
    const names = /^\{([\s\S]*)\}$/u.exec(clause)?.[1].split(',').map((name) => name.trim()).filter((name) => name !== '');
    if (clause.startsWith('type ') || names?.every((name) => name.startsWith('type '))) continue;
    const target = `${resolve(dirname(file), path)}.ts`;
    if (seen.has(target)) continue;
    seen.add(target);
    runtimeModules(target, seen);
  }
  return seen;
}

describe('the Claude hook entry', () => {
  it("loads no screen parser: a cold hook loads only the shared contract and the prompt head's module, which imports nothing", () => {
    const loaded = [...runtimeModules(join(__dirname, 'cowork-hook.ts'))].map((file) => relative(join(__dirname, '..', '..'), file)).sort();
    expect(loaded).toEqual(['main/factory/screen-skeleton.ts', 'shared/factory-contract.ts']);
    expect([...runtimeModules(join(__dirname, 'screen-skeleton.ts'))]).toEqual([]);
  });
});

describe.skipIf(process.platform === 'win32')('the Claude hook helper', () => {
  let home: string;
  let factory: string;
  let folder: string;
  let server: ReturnType<typeof createServer> | undefined;
  const token = 'fixture-hook-credential';

  function prepareSession(accountRoot: string): void {
    factory = join(accountRoot, 'factory');
    folder = join(factory, 'sessions', 'one');
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    writeFileSync(join(folder, 'tokens.json'), JSON.stringify({ hooks: token, mcp: 'different' }), { mode: 0o600 });
  }

  async function listen(path: string, reply: (req: IncomingMessage, res: ServerResponse) => void): Promise<void> {
    server = createServer(reply);
    server.listen(path);
    await once(server, 'listening');
  }

  beforeEach(() => {
    // Keep the short case under the macOS sockaddr_un limit even on CI.
    home = mkdtempSync('/tmp/cw-hook-');
    prepareSession(home);
  });

  afterEach(async () => {
    if (server) {
      server.closeAllConnections();
      await new Promise<void>(resolve => server!.close(() => resolve()));
      server = undefined;
    }
    rmSync(home, { recursive: true, force: true });
  });

  /* The body a hook posted, with the relay's started_at taken out, and that
     time. */
  function unstamped(body: string): { body: string; startedAt: string } {
    const stamp = /^\{"started_at":("[^"]*"),/.exec(body);
    expect(stamp).not.toBeNull();
    return { body: `{${body.slice(stamp![0].length)}`, startedAt: JSON.parse(stamp![1]) };
  }

  it('posts the original stdin after the started_at it adds, and the session’s hooks credential, and suppresses observational responses', async () => {
    const received: string[] = [];
    let header: string | string[] | undefined;
    let endpoint: string | undefined;
    await listen(join(factory, 'cowork.sock'), async (req, res) => {
      endpoint = req.method + ' ' + req.url;
      header = req.headers['x-cowork-hook-token'];
      for await (const chunk of req) received.push(chunk.toString());
      res.end('{"unused":true}');
    });
    const input = '{ "hook_event_name": "UserPromptSubmit", "prompt":"café", "future":42 }\n';
    const before = Date.now();
    expect(await runClaudeHook(folder, Readable.from([input]), performance.now() - 1_500)).toBeUndefined();
    const after = Date.now();
    expect(endpoint).toBe('POST /api/v1/factory/hooks');
    expect(header).toBe(token);
    const posted = unstamped(received.join(''));
    expect(posted.body).toBe(input);
    /* The time the relay started, 1.5 s before the call, on the wall clock. */
    expect(posted.startedAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    expect(Date.parse(posted.startedAt)).toBeGreaterThanOrEqual(before - 1_502);
    expect(Date.parse(posted.startedAt)).toBeLessThanOrEqual(after - 1_498);
  });

  it("replaces a started_at the hook's input carries, and posts a body the field would take over the cap as it came", async () => {
    const received: string[] = [];
    await listen(join(factory, 'cowork.sock'), async (req, res) => {
      const chunks: string[] = [];
      for await (const chunk of req) chunks.push(chunk.toString());
      received.push(chunks.join(''));
      res.end('{}');
    });
    const own = '{"hook_event_name":"Stop","started_at":"2020-01-01T00:00:00Z","session_id":"s1"}';
    await runClaudeHook(folder, Readable.from([own]));
    const replaced = JSON.parse(received[0]);
    expect(replaced).toEqual({ hook_event_name: 'Stop', started_at: expect.any(String), session_id: 's1' });
    expect(Date.now() - Date.parse(replaced.started_at)).toBeLessThan(60_000);
    const lead = '{"hook_event_name":"Stop","pad":"';
    const full = `${lead}${'x'.repeat(MAX_HOOK_BYTES - lead.length - 2)}"}`;
    expect(Buffer.byteLength(full)).toBe(MAX_HOOK_BYTES);
    await runClaudeHook(folder, Readable.from([full]));
    expect(received[1]).toBe(full);
  });

  it('finds a short socket when the default would exceed the limit in UTF-8 bytes', async () => {
    prepareSession(join(home, '界'.repeat(26)));
    const normal = join(factory, 'cowork.sock');
    expect(normal.length).toBeLessThan(104);
    expect(Buffer.byteLength(normal)).toBeGreaterThanOrEqual(104);
    const socket = join(home, 's');
    await listen(socket, (_req, res) => res.end('{"hookSpecificOutput":{"decision":{"behavior":"allow"}}}'));
    writeFileSync(join(factory, 'cowork.sock.path'), socket + '\n', { mode: 0o600 });
    const reply = await runClaudeHook(folder, Readable.from(['{"hook_event_name":"PermissionRequest"}']));
    expect(reply).toBe('{"hookSpecificOutput":{"decision":{"behavior":"allow"}}}');
  });

  /* A plan approval that restarts the agent stops it at the plan's
     PostToolUse: Claude Code reads the stop from the hook's stdout
     (cowork-server's PostToolUse answer). */
  it("returns a PostToolUse's answer for Claude Code to read, and nothing for an empty one or another observational hook's", async () => {
    const stop = '{"continue":false,"stopReason":"Restarting Build on effort high with Ultracode off."}';
    let answer = stop;
    await listen(join(factory, 'cowork.sock'), async (req, res) => {
      await once(req.resume(), 'end'); // Read the whole body.
      res.end(answer);
    });
    const postToolUse = JSON.stringify({ hook_event_name: 'PostToolUse', tool_name: 'ExitPlanMode', tool_use_id: 'toolu_1', tool_input: {}, tool_response: {} });
    expect(await runClaudeHook(folder, Readable.from([postToolUse]))).toBe(stop);
    expect(await runClaudeHook(folder, Readable.from(['{"hook_event_name":"Stop"}']))).toBeUndefined();
    expect(await runClaudeHook(folder, Readable.from(['{"hook_event_name":"PostToolUseFailure"}']))).toBeUndefined();
    for (const quiet of ['{}', '[]', 'null', 'not json']) {
      answer = quiet;
      expect(await runClaudeHook(folder, Readable.from([postToolUse]))).toBeUndefined();
    }
  });

  /* The sidecar answers ExitPlanMode's PostToolUse once the store commits
     the closed ask, so that answer may come after an observational hook's
     deadline. The hook waits PLAN_STOP_DEADLINE_MS for it, and every other
     PostToolUse still OBSERVATION_DEADLINE_MS. Each run starts 2.4 s before
     the call, and the listener answers 300 ms in. */
  it("waits past 2.5 s for ExitPlanMode's PostToolUse answer and returns it late, while another tool's gives up at 2.5 s", async () => {
    const stop = '{"continue":false,"stopReason":"Restarting Build on effort high with Ultracode off."}';
    await listen(join(factory, 'cowork.sock'), async (req, res) => {
      await once(req.resume(), 'end'); // Read the whole body.
      setTimeout(() => res.end(stop), 300);
    });
    const postToolUse = (tool_name: string) => JSON.stringify({ hook_event_name: 'PostToolUse', tool_name, tool_use_id: 'toolu_1', tool_input: {}, tool_response: {} });
    const planStart = performance.now() - 2_400;
    expect(await runClaudeHook(folder, Readable.from([postToolUse('ExitPlanMode')]), planStart)).toBe(stop);
    expect(performance.now() - planStart).toBeGreaterThan(OBSERVATION_DEADLINE_MS);
    const otherStart = performance.now() - 2_400;
    expect(await runClaudeHook(folder, Readable.from([postToolUse('Bash')]), otherStart)).toBeUndefined();
    expect(performance.now() - otherStart).toBeLessThan(OBSERVATION_DEADLINE_MS + 500);
  });

  it("gives up on ExitPlanMode's PostToolUse at PLAN_STOP_DEADLINE_MS", async () => {
    let received = false;
    await listen(join(factory, 'cowork.sock'), () => { received = true; });
    const input = JSON.stringify({ hook_event_name: 'PostToolUse', tool_name: 'ExitPlanMode', tool_input: {}, tool_response: {} });
    const start = performance.now() - (PLAN_STOP_DEADLINE_MS - 200);
    expect(await runClaudeHook(folder, Readable.from([input]), start)).toBeUndefined();
    expect(received).toBe(true);
    expect(performance.now() - start).toBeLessThan(PLAN_STOP_DEADLINE_MS + 500);
  });

  it('stays silent on missing listeners, refused credentials, and invalid input', async () => {
    const input = '{"hook_event_name":"PermissionRequest"}';
    expect(await runClaudeHook(folder, Readable.from([input]))).toBeUndefined();
    let calls = 0;
    await listen(join(factory, 'cowork.sock'), (_req, res) => {
      calls++;
      res.writeHead(403);
      res.end('{"detail":"denied"}');
    });
    expect(await runClaudeHook(folder, Readable.from([input]))).toBeUndefined();
    expect(await runClaudeHook(folder, Readable.from(['{']))).toBeUndefined();
    expect(await runClaudeHook(folder, Readable.from([Buffer.alloc(4 * 1024 * 1024 + 1)]))).toBeUndefined();
    expect(calls).toBe(1);
  });

  it("hands the tap each hook's event, notification type, interrupt source, reason and via, session start source, asked tool and agent, and posts and answers as without it", async () => {
    const decision = '{"hookSpecificOutput":{"decision":{"behavior":"allow"}}}';
    const received: string[] = [];
    await listen(join(factory, 'cowork.sock'), async (req, res) => {
      for await (const chunk of req) received.push(chunk.toString());
      res.end(decision);
    });
    const seen: ClaudeHookSeen[] = [];
    const tap = (hook: ClaudeHookSeen) => { seen.push(hook); };
    const notification = '{"hook_event_name":"Notification","notification_type":"permission_prompt","source":"user","reason":"stop","tool_name":"Bash"}';
    expect(await runClaudeHook(folder, Readable.from([notification]), undefined, undefined, tap)).toBeUndefined();
    const ask = '{"hook_event_name":"PermissionRequest","notification_type":7,"tool_name":"Bash","source":"user","agent_id":"a1"}';
    expect(await runClaudeHook(folder, Readable.from([ask]), undefined, undefined, tap)).toBe(decision);
    const unnamed = '{"hook_event_name":"PermissionRequest","tool_name":3,"agent_id":5}';
    await runClaudeHook(folder, Readable.from([unnamed]), undefined, undefined, tap);
    const prompt = '{"hook_event_name":"UserPromptSubmit","source":"system","tool_name":"Bash","prompt":"[Cowork snd_1] Notes: page\\nmore"}';
    await runClaudeHook(folder, Readable.from([prompt]), undefined, undefined, tap);
    const interrupt = '{"hook_event_name":"Interrupt","source":"user","reason":"stop","via":"terminal","tool_name":"Bash"}';
    await runClaudeHook(folder, Readable.from([interrupt]), undefined, undefined, tap);
    const bare = '{"hook_event_name":"Interrupt","source":["user"],"reason":1}';
    await runClaudeHook(folder, Readable.from([bare]), undefined, undefined, tap);
    const start = '{"hook_event_name":"SessionStart","source":"startup","reason":"stop","via":"terminal","model":"claude-opus-5-5"}';
    await runClaudeHook(folder, Readable.from([start]), undefined, undefined, tap);
    const none = {
      source: null, reason: null, via: null, toolName: null, toolUseId: null, toolCall: null, agentId: null, startedAt: expect.any(Number),
      promptHead: null, permissionMode: null, peerPrompt: false,
    };
    expect(seen).toEqual([
      { event: 'Notification', notificationType: 'permission_prompt', ...none },
      { event: 'PermissionRequest', notificationType: null, ...none, toolName: 'Bash', agentId: 'a1' },
      { event: 'PermissionRequest', notificationType: null, ...none },
      { event: 'UserPromptSubmit', notificationType: null, ...none, promptHead: 'Coworksnd1Notespage' },
      { event: 'Interrupt', notificationType: null, ...none, source: 'user', reason: 'stop', via: 'terminal' },
      { event: 'Interrupt', notificationType: null, ...none },
      { event: 'SessionStart', notificationType: null, ...none, source: 'startup' },
    ]);
    expect(received.map((body) => unstamped(body).body)).toEqual([notification, ask, unnamed, prompt, interrupt, bare, start]);
  });

  /* cowork-server's peer_sends.py tells these prompts apart by the same
     rule. The user's own text may hold the tag or a notice further in. */
  it("says whether a UserPromptSubmit's prompt starts as another session's message or Claude Code's notice about one does", async () => {
    await listen(join(factory, 'cowork.sock'), (req, res) => { req.resume(); res.end('{}'); });
    const seen: ClaudeHookSeen[] = [];
    const tap = (hook: ClaudeHookSeen) => { seen.push(hook); };
    const peers = [
      '<cross-session-message from="uds:/tmp/cc-socks/1.sock" from-name="build">\nhello\n</cross-session-message>',
      '<cross-session-message from-name="build">hello</cross-session-message>', '<cross-session-message>hello</cross-session-message>',
      '<cross-session-message\nfrom="uds:/tmp/cc-socks/1.sock">hello', ' \n\t<cross-session-message from="bridge:1">hello',
      '[Cross-session delivery notice] Your message was held.', '\n[Cross-session idle notice] "build" is idle now.',
    ];
    const users = [
      'Go on', '', 'Why does <cross-session-message from="x"> show?', '<cross-session-messages>', '<cross-session-message', '< cross-session-message >',
      '<Cross-session-message from="x">', '[Cross-session notice] x', 'see [Cross-session idle notice]', '[cross-session idle notice]',
    ];
    for (const prompt of [...peers, ...users]) {
      await runClaudeHook(folder, Readable.from([JSON.stringify({ hook_event_name: 'UserPromptSubmit', prompt })]), undefined, undefined, tap);
    }
    expect(seen.map((hook) => hook.peerPrompt)).toEqual([...peers.map(() => true), ...users.map(() => false)]);
    seen.length = 0;
    for (const hook of [{ hook_event_name: 'Stop', prompt: peers[0] }, { hook_event_name: 'UserPromptSubmit', prompt: [peers[0]] }]) {
      await runClaudeHook(folder, Readable.from([JSON.stringify(hook)]), undefined, undefined, tap);
    }
    expect(seen.map((hook) => hook.peerPrompt)).toEqual([false, false]);
  });

  /* The shapes are Claude Code 2.1.337's: a PermissionRequest names no tool
     use id, and an AskUserQuestion's PostToolUse adds the answers and
     annotations to its input. */
  it('names the tool call a PreToolUse, its PermissionRequest and its PostToolUse share, and no other call', async () => {
    await listen(join(factory, 'cowork.sock'), (req, res) => { req.resume(); res.end('{}'); });
    const calls: Array<string | null> = [];
    const tap = (hook: ClaudeHookSeen) => { calls.push(hook.toolCall); };
    const touch = { command: 'touch k10-0.txt', description: 'Create empty file k10-0.txt' };
    const questions = [{ question: 'Pick a color', header: 'Color', options: [{ label: 'Red' }, { label: 'Blue' }], multiSelect: false }];
    const hooks = [
      { hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_input: touch, permission_suggestions: [] },
      { hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_use_id: 'toolu_1', tool_response: {}, tool_input: {
        description: touch.description, command: touch.command,
      } },
      { hook_event_name: 'PostToolUseFailure', tool_name: 'Bash', tool_use_id: 'toolu_2', tool_input: { ...touch, command: 'touch k10-1.txt' } },
      { hook_event_name: 'PostToolUse', tool_name: 'Write', tool_use_id: 'toolu_3', tool_input: touch },
      { hook_event_name: 'PermissionRequest', tool_name: 'AskUserQuestion', tool_input: { questions } },
      { hook_event_name: 'PostToolUse', tool_name: 'AskUserQuestion', tool_use_id: 'toolu_4', tool_input: {
        questions, answers: { 'Pick a color': 'Red' }, annotations: {},
      } },
      { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_use_id: 'toolu_1', tool_input: touch },
      { hook_event_name: 'PermissionRequest', tool_name: 'Bash' },
      { hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_input: 'touch k10-0.txt' },
    ];
    for (const hook of hooks) await runClaudeHook(folder, Readable.from([JSON.stringify(hook)]), undefined, undefined, tap);
    const [ask, report, failed, otherTool, question, answered, preToolUse, ...none] = calls;
    expect(ask).toMatch(/^[0-9a-f]{64}$/);
    expect(report).toBe(ask);
    expect(preToolUse).toBe(ask);
    expect(question).toMatch(/^[0-9a-f]{64}$/);
    expect(answered).toBe(question);
    expect(new Set([ask, failed, otherTool, question]).size).toBe(4);
    expect(none).toEqual([null, null]);
    expect(calls.join('')).not.toContain('touch');
  });

  /* The counter clears an Agent call's mark at its subagent's start, and a
     call's mark when its ask closes, matched by the ask's tool_use_id when
     a later Claude Code names it. */
  it("names a PreToolUse's tool, and a PermissionRequest's tool_use_id when its input carries one", async () => {
    await listen(join(factory, 'cowork.sock'), (req, res) => { req.resume(); res.end('{}'); });
    const seen: ClaudeHookSeen[] = [];
    const tap = (hook: ClaudeHookSeen) => { seen.push(hook); };
    for (const hook of [
      { hook_event_name: 'PreToolUse', tool_name: 'Agent', tool_use_id: 'toolu_1', tool_input: { prompt: 'look' } },
      { hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_use_id: 'toolu_3', tool_input: { command: 'ls' } },
    ]) await runClaudeHook(folder, Readable.from([JSON.stringify(hook)]), undefined, undefined, tap);
    expect(seen.map((hook) => [hook.event, hook.toolName, hook.toolUseId])).toEqual([
      ['PreToolUse', 'Agent', 'toolu_1'], ['PermissionRequest', 'Bash', 'toolu_3'],
    ]);
  });

  /* Cowork's tool gate: the sidecar has no model for these hooks, so the
     relay and the cold shim tap them and answer with no output. */
  it('posts nothing for PreToolUse or PermissionDenied, answers with no output, and hands the tap their tool_use_id', async () => {
    const received: string[] = [];
    await listen(join(factory, 'cowork.sock'), async (req, res) => {
      for await (const chunk of req) received.push(chunk.toString());
      res.end('{"hookSpecificOutput":{"permissionDecision":"deny"}}');
    });
    const seen: ClaudeHookSeen[] = [];
    const tap = (hook: ClaudeHookSeen) => { seen.push(hook); };
    const hooks = [
      { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_use_id: 'toolu_1', tool_input: { command: 'ls' } },
      { hook_event_name: 'PreToolUse', tool_name: 'Read', tool_use_id: '', agent_id: 'a1', tool_input: {} },
      { hook_event_name: 'PermissionDenied', tool_name: 'Bash', tool_use_id: 'toolu_1', tool_input: { command: 'ls' }, reason: 'auto mode' },
      { hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_use_id: 'toolu_2', tool_input: { command: 'ls' }, tool_response: {} },
    ];
    const answers = [];
    for (const hook of hooks) answers.push(await runClaudeHook(folder, Readable.from([JSON.stringify(hook)]), undefined, undefined, tap));
    /* The PostToolUse goes to the sidecar, whose answer Claude Code reads. */
    expect(answers).toEqual([undefined, undefined, undefined, '{"hookSpecificOutput":{"permissionDecision":"deny"}}']);
    expect(received.map((body) => JSON.parse(body).hook_event_name)).toEqual(['PostToolUse']);
    expect(seen.map((hook) => [hook.event, hook.toolUseId, hook.agentId])).toEqual([
      ['PreToolUse', 'toolu_1', null], ['PreToolUse', null, 'a1'], ['PermissionDenied', 'toolu_1', null], ['PostToolUse', 'toolu_2', null],
    ]);
    received.length = 0;
    expect(await runClaudeHook(folder, Readable.from([JSON.stringify(hooks[0])]))).toBeUndefined();
    expect(received).toEqual([]);
  });

  it.each(['README.md', '.env'])("waits for the Enter receipt before answering PreToolUse for %s", async path => {
    await listen(join(factory, 'cowork.sock'), (req, res) => { req.resume(); res.end('{}'); });
    let land: () => void = () => undefined;
    const receipt = new Promise<void>((resolve) => { land = resolve; });
    const preToolUse = JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Read', tool_input: { file_path: path } });
    let answered = false;
    const answer = runClaudeHook(folder, Readable.from([preToolUse]), undefined, undefined, () => receipt).then((reply) => {
      answered = true;
      return reply;
    });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(answered).toBe(false);
    land();
    const reply = await answer;
    if (path === 'README.md') expect(reply).toBeUndefined();
    else expect(JSON.parse(reply!)).toEqual({ hookSpecificOutput: {
      hookEventName: 'PreToolUse', permissionDecision: 'ask', permissionDecisionReason: expect.stringContaining(path),
    } });
    const failed = runClaudeHook(folder, Readable.from([preToolUse]), undefined, undefined, () => Promise.reject(new Error('host gone')));
    expect(await failed).toBe(reply);
  });

  it('keeps the answer when the tap throws, and taps nothing without an event name', async () => {
    const decision = '{"hookSpecificOutput":{"decision":{"behavior":"deny"}}}';
    await listen(join(factory, 'cowork.sock'), (req, res) => { req.resume(); res.end(decision); });
    const throwing = () => { throw new Error('tap failed'); };
    const ask = '{"hook_event_name":"PermissionRequest"}';
    expect(await runClaudeHook(folder, Readable.from([ask]), undefined, undefined, throwing)).toBe(decision);
    const seen: ClaudeHookSeen[] = [];
    expect(await runClaudeHook(folder, Readable.from(['{"prompt":"x"}']), undefined, undefined, (hook) => { seen.push(hook); })).toBeUndefined();
    expect(seen).toEqual([]);
  });

  it('returns before the 1.5 s SessionEnd deadline when the listener stops answering', async () => {
    let received = false;
    await listen(join(factory, 'cowork.sock'), () => { received = true; });
    const start = performance.now();
    const reply = await runClaudeHook(folder, Readable.from(['{"hook_event_name":"SessionEnd"}']), start - 1_000);
    expect(received).toBe(true);
    expect(reply).toBeUndefined();
    expect(performance.now() - start + 1_000).toBeLessThan(1_500);
  });

  /* The cold form's `startedAt` is the process's start. The stdin timer
     counts from the call, so an Electron that took longer than the timer's
     1.2 s to start still reads its input, and posts it while the 2.5 s from
     the process start has room. Counted from the process start, the timer
     would destroy the input before its first read. */
  it('reads and posts an input that arrives after a slow Electron start', async () => {
    const received: string[] = [];
    await listen(join(factory, 'cowork.sock'), async (req, res) => {
      for await (const chunk of req) received.push(chunk.toString());
      res.end('{}');
    });
    const input = new PassThrough();
    /* The process started 1.5 s before the hook runs. */
    const answer = runClaudeHook(folder, input, performance.now() - 1_500);
    const hook = '{"hook_event_name":"Stop"}';
    setTimeout(() => input.end(hook), 20);
    expect(await answer).toBeUndefined();
    expect(input.readableEnded).toBe(true);
    expect(unstamped(received.join('')).body).toBe(hook);
  });

  it('still ends a stalled read 1.2 s after its call, after a slow Electron start too', async () => {
    let received = false;
    await listen(join(factory, 'cowork.sock'), (req) => { received = true; req.resume(); });
    const input = new PassThrough();
    input.write('{"hook_event_name":');
    const start = performance.now();
    expect(await runClaudeHook(folder, input, start - 1_500)).toBeUndefined();
    const took = performance.now() - start;
    expect(received).toBe(false);
    expect(input.destroyed).toBe(true);
    expect(took).toBeGreaterThanOrEqual(1_150);
    expect(took).toBeLessThan(2_000);
  });
});

/* Claude Code runs no hook after a PreToolUse hook's deny, so the gate itself
   hands desktop main the call's end, through the account's cowork-hook. Here
   a script stands in for that command and keeps what each run got. */
describe.skipIf(process.platform === 'win32')("the send gate's report of a call it refuses", () => {
  let home: string;
  let folder: string;
  let reports: string;
  let sidecar: ReturnType<typeof createServer> | undefined;
  let session: SocketServer | undefined;
  const AGENT = 'a8fa8eb7ae2fcad2e';

  beforeEach(() => {
    home = mkdtempSync('/tmp/cw-gate-report-');
    folder = join(home, 'factory', 'sessions', 'one');
    reports = join(home, 'reports');
    for (const path of [folder, reports, join(home, 'bin'), join(home, 'claude', 'sessions')]) mkdirSync(path, { recursive: true, mode: 0o700 });
    writeFileSync(join(folder, 'tokens.json'), JSON.stringify({ hooks: 'fixture-only' }), { mode: 0o600 });
    installReport(`out=$(/usr/bin/mktemp ${reports}/run-XXXXXX)\nprintf '%s|%s|%s\\n' "$#" "$1" "$2" > "$out"\n/bin/cat >> "$out"\nmv "$out" "$out.done"`);
  });

  afterEach(async () => {
    if (sidecar) {
      sidecar.closeAllConnections();
      await new Promise<void>(resolve => sidecar!.close(() => resolve()));
      sidecar = undefined;
    }
    session?.close();
    session = undefined;
    rmSync(home, { recursive: true, force: true });
  });

  function installReport(script: string): void {
    writeFileSync(join(home, 'bin', 'cowork-hook'), `#!/bin/sh\n${script}\n`, { mode: 0o700 });
  }

  /* A sidecar that answers each question with `body`, or never. */
  async function answers(body: string | null): Promise<void> {
    sidecar = createServer((req, res) => {
      req.resume();
      if (body !== null) res.end(body);
    });
    sidecar.listen(join(home, 'factory', 'cowork.sock'));
    await once(sidecar, 'listening');
  }

  const call = (to: unknown, more: Record<string, unknown> = {}) => ({
    hook_event_name: 'PreToolUse', tool_name: 'SendMessage', tool_use_id: 'toolu_1', tool_input: { to, message: 'Hello.' }, ...more,
  });
  const folders = () => ({ session: folder, tabConfig: join(home, 'claude'), personalConfig: join(home, 'claude') });
  const gate = (input: string, budgetMs = 4_000) => runSendGateHook(folders(), Readable.from([input]), performance.now(), budgetMs);
  const denied = (reason: string) => sendGateLine({ kind: 'deny', reason });
  /* The one report that landed: its arguments, then its input. */
  async function reported(): Promise<unknown> {
    const done = await vi.waitFor(() => {
      const files = readdirSync(reports).filter((name) => name.endsWith('.done'));
      expect(files).toHaveLength(1);
      return files[0];
    }, { timeout: 10_000 });
    const [args, input] = readFileSync(join(reports, done), 'utf8').split('\n');
    expect(args).toBe(`2|claude|${folder}`);
    return JSON.parse(input);
  }

  const DENY = JSON.stringify({ decision: 'deny', reason: 'Not on the list.', own_agent: false });
  const SENDERS: Array<[string, Record<string, unknown>]> = [['the agent', {}], ['a subagent', { agent_id: AGENT }]];
  const REFUSALS: Array<[string, Record<string, unknown>, string | null | undefined, string]> = [
    ["the sidecar's deny", call('Payroll'), DENY, 'Not on the list.'],
    ['a file', call('Payroll', { tool_name: 'SendFile' }), undefined, SEND_FILE_REFUSED],
    ['a sidecar that is down', call('Payroll'), undefined, SEND_UNDECIDED],
    ['a sidecar that never answers', call('Payroll'), null, SEND_UNDECIDED],
    ['an answer that is no decision', call('Payroll'), '{}', SEND_UNDECIDED],
    ['a send that names no receiver', call(undefined), undefined, SEND_UNCHECKED],
  ];
  it.each(SENDERS.flatMap(([sender, from]) => REFUSALS.map(([name, hook, body, reason]) => (
    [`${name}, from ${sender}`, { ...hook, ...from }, body, reason] as const))))("reports the call's end: %s", { timeout: 20_000 }, async (_name, hook, body, reason) => {
    if (body !== undefined) await answers(body);
    expect(await gate(JSON.stringify(hook), body === null ? 300 : undefined)).toBe(denied(reason));
    expect(await reported()).toEqual({
      hook_event_name: 'PermissionDenied', tool_use_id: 'toolu_1', ...('agent_id' in hook && { agent_id: AGENT }),
    });
  });

  it('reports nothing for a send it lets through, or for an input that names no call', async () => {
    expect(await gate(JSON.stringify(call(AGENT)))).toBe(SEND_GATE_ALLOW);
    expect(await gate(JSON.stringify(call('main', { agent_id: AGENT })))).toBe(SEND_GATE_ALLOW);
    await answers(JSON.stringify({ decision: 'allow', reason: '', own_agent: true }));
    expect(await gate(JSON.stringify(call('scout')))).toBe(SEND_GATE_ALLOW);
    for (const input of ['', '{', '[]', 'null']) expect(await gate(input), input).toBe(denied(SEND_UNCHECKED));
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(readdirSync(reports)).toEqual([]);
  });

  /* Claude Code's own permission check may still ask about a send whose
     receiver the gate rewrote, so its call keeps its mark. */
  it.each(SENDERS)('reports nothing for a send it lets through with the receiver rewritten, from %s', { timeout: 20_000 }, async (_sender, from) => {
    const socket = join(home, `${process.pid}.sock`);
    session = createSocket().listen(socket);
    await once(session, 'listening');
    writeFileSync(join(home, 'claude', 'sessions', `${process.pid}.json`), JSON.stringify({
      pid: process.pid, name: 'Payroll', sessionId: 'session-1', messagingSocketPath: socket,
    }));
    await answers(JSON.stringify({ decision: 'allow', reason: '', own_agent: false }));
    expect(await gate(JSON.stringify(call('payroll', { ...from, tool_use_id: 'toolu_rewritten' }))))
      .toBe(sendGateLine({ kind: 'rewrite', input: { to: `uds:${socket}`, message: 'Hello.' } }));
    /* The report of a later refusal is the only one. */
    expect(await gate(JSON.stringify(call('payroll', { ...from, tool_name: 'SendFile' })))).toBe(denied(SEND_FILE_REFUSED));
    expect(await reported()).toMatchObject({ tool_use_id: 'toolu_1' });
    expect(readdirSync(reports)).toHaveLength(1);
  });

  it("leaves room for the report inside Claude Code's timeout for the gate", () => {
    expect(SEND_GATE_BUDGET_MS + SEND_GATE_INPUT_MS + SEND_GATE_REPORT_MS).toBeLessThan(SEND_GATE_HOOK_TIMEOUT_SECONDS * 1_000 - 1_000);
  });

  /* The process started 6 s before the gate runs, past its whole budget, and
     its input comes 20 ms later. */
  function lateGate(input: PassThrough, body?: string): Promise<string> {
    const line = runSendGateHook(folders(), input, performance.now() - 6_000, SEND_GATE_BUDGET_MS);
    if (body !== undefined) setTimeout(() => input.end(body), 20);
    return line;
  }

  it.each(SENDERS)("refuses and reports a send that needs the sidecar after a start that took the budget, from %s", { timeout: 20_000 }, async (_sender, from) => {
    await answers(JSON.stringify({ decision: 'allow', reason: '', own_agent: true }));
    expect(await lateGate(new PassThrough(), JSON.stringify(call('scout', from)))).toBe(denied(SEND_UNDECIDED));
    expect(await reported()).toEqual({ hook_event_name: 'PermissionDenied', tool_use_id: 'toolu_1', ...from });
  });

  it("lets a send to the agent's own subagent through after a start that took the budget", async () => {
    expect(await lateGate(new PassThrough(), JSON.stringify(call(AGENT)))).toBe(SEND_GATE_ALLOW);
  });

  it('ends a stalled read soon after its call, after a start that took the budget', async () => {
    const input = new PassThrough();
    input.write('{"hook_event_name":');
    const started = performance.now();
    expect(await lateGate(input)).toBe(denied(SEND_UNCHECKED));
    const took = performance.now() - started;
    expect(input.destroyed).toBe(true);
    expect(took).toBeGreaterThanOrEqual(SEND_GATE_INPUT_MS - 50);
    expect(took).toBeLessThan(SEND_GATE_INPUT_MS + 1_000);
  });

  /* The refusal is the gate's answer whatever becomes of the report. */
  it.each<[string, () => void, string?]>([
    ['is missing', () => rmSync(join(home, 'bin', 'cowork-hook'))],
    ["can't run", () => writeFileSync(join(home, 'bin', 'cowork-hook'), 'no script', { mode: 0o600 })],
    ['fails at once', () => installReport('exit 1')],
    ['reads nothing and stays', () => installReport('exec /bin/sleep 3')],
    /* More than a pipe holds, so the write itself never ends. */
    ['never takes its whole input', () => installReport('exec /bin/sleep 3'), 'x'.repeat(1_000_000)],
    ['prints on both outputs', () => installReport('echo no; echo no >&2')],
  ])("gives the same refusal in time when the account's command %s", async (_name, install, toolUseId = 'toolu_1') => {
    install();
    const started = performance.now();
    expect(await gate(JSON.stringify(call('x', { tool_name: 'SendFile', tool_use_id: toolUseId })))).toBe(denied(SEND_FILE_REFUSED));
    expect(performance.now() - started).toBeLessThan(SEND_GATE_REPORT_MS + 1_000);
  });
});

describe.skipIf(process.platform === 'win32')('the Codex hook helper', () => {
  let home: string;
  let factory: string;
  let server: ReturnType<typeof createServer> | undefined;
  const token = 'fixture-codex-only';

  async function listen(reply: (req: IncomingMessage, res: ServerResponse) => void): Promise<void> {
    server = createServer(reply);
    server.listen(join(factory, 'cowork.sock'));
    await once(server, 'listening');
  }

  beforeEach(() => {
    home = mkdtempSync('/tmp/cw-codex-hook-');
    factory = join(home, 'factory');
    mkdirSync(factory, { mode: 0o700 });
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    if (server) {
      server.closeAllConnections();
      await new Promise<void>(resolve => server!.close(() => resolve()));
      server = undefined;
    }
    rmSync(home, { recursive: true, force: true });
  });

  /* Codex's timeout runs from the hook's start, so the helper's 2.5 s
     counts from its process's start, Electron's own start included. */
  it('counts its 2.5 s from the process start by default', async () => {
    let received = false;
    await listen((req) => { received = true; req.resume(); });
    const now = performance.now.bind(performance);
    const offset = now() - 1_000;
    /* The process started 1 s before the hook runs. */
    vi.spyOn(performance, 'now').mockImplementation(() => now() - offset);
    const start = Date.now();
    expect(await runCodexHook(factory, token, Readable.from(['{"hook_event_name":"Stop"}']))).toBeUndefined();
    const took = Date.now() - start;
    expect(received).toBe(true);
    expect(took).toBeGreaterThanOrEqual(1_300);
    expect(took).toBeLessThan(2_000);
  });

  /* The stdin timer counts from the call, so an Electron that took longer
     than the timer's 1.2 s to start still reads its input, and posts it
     while the 2.5 s from the process start has room. Counted from the
     process start, the timer would destroy the input before its first read. */
  it('reads and posts an input that arrives after a slow Electron start', async () => {
    let received = false;
    await listen((req, res) => { received = true; req.resume(); res.end('{}'); });
    const input = new PassThrough();
    /* The process started 1.5 s before the hook runs. */
    const answer = runCodexHook(factory, token, input, performance.now() - 1_500);
    setTimeout(() => input.end('{"hook_event_name":"Stop"}'), 20);
    expect(await answer).toBeUndefined();
    expect(received).toBe(true);
    expect(input.readableEnded).toBe(true);
  });

  it('still ends a stalled read 1.2 s after its call, after a slow Electron start too', async () => {
    let received = false;
    await listen((req) => { received = true; req.resume(); });
    const input = new PassThrough();
    input.write('{"hook_event_name":');
    const start = performance.now();
    expect(await runCodexHook(factory, token, input, start - 1_500)).toBeUndefined();
    const took = performance.now() - start;
    expect(received).toBe(false);
    expect(input.destroyed).toBe(true);
    expect(took).toBeGreaterThanOrEqual(1_150);
    expect(took).toBeLessThan(2_000);
  });

  it('prints only a 200 answer’s SessionStart additionalContext, and nothing for any other answer or hook', async () => {
    const answers: Array<{ status: number; body: string }> = [];
    await listen((req, res) => {
      req.resume();
      const answer = answers.shift()!;
      res.writeHead(answer.status);
      res.end(answer.body);
    });
    const ask = async (event: string, status: number, body: unknown) => {
      answers.push({ status, body: typeof body === 'string' ? body : JSON.stringify(body) });
      return runCodexHook(factory, token, Readable.from([JSON.stringify({ hook_event_name: event })]), performance.now());
    };
    const context = { hookEventName: 'SessionStart', additionalContext: 'fixture context' };
    expect(await ask('SessionStart', 200, { continue: false, systemMessage: 'stop', hookSpecificOutput: { ...context, extra: 1 } }))
      .toBe(JSON.stringify({ hookSpecificOutput: context }));
    expect(await ask('SessionStart', 200, { hookSpecificOutput: { ...context, hookEventName: 'Stop' } })).toBeUndefined();
    expect(await ask('SessionStart', 200, { hookSpecificOutput: { ...context, additionalContext: 7 } })).toBeUndefined();
    expect(await ask('SessionStart', 200, [context])).toBeUndefined();
    expect(await ask('SessionStart', 200, '{not json')).toBeUndefined();
    expect(await ask('SessionStart', 500, { hookSpecificOutput: context })).toBeUndefined();
    expect(await ask('Stop', 200, { hookSpecificOutput: context })).toBeUndefined();
  });

  it('posts nothing for a credential of another form, or an input past the cap, and reads each input to its end', async () => {
    let posts = 0;
    await listen((req, res) => { posts += 1; req.resume(); res.end('{}'); });
    for (const [credential, size] of [['a b', 10], ['', 10], [token, MAX_HOOK_BYTES + 1]] as const) {
      const input = new PassThrough();
      const answer = runCodexHook(factory, credential, input, performance.now());
      input.end(size > MAX_HOOK_BYTES ? Buffer.alloc(size, 0x20) : '{"hook_event_name":"Stop"}');
      expect(await answer).toBeUndefined();
      expect(input.readableEnded).toBe(true);
    }
    expect(posts).toBe(0);
  });
});

describe('the Codex shell check helper', () => {
  const input = (command: string) => JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command } });

  it('prints a deny for a hidden write and nothing for a read', async () => {
    const denied = JSON.parse((await runCodexShellHook(Readable.from([input('env A=b git push')])))!);
    expect(denied.hookSpecificOutput.permissionDecision).toBe('deny');
    expect(denied.hookSpecificOutput.permissionDecisionReason).toMatch(/: git push$/);
    expect(await runCodexShellHook(Readable.from([input('git status 2>&1')]))).toBeUndefined();
  });

  it('denies an input too large or too slow to read, since Codex runs the command after a failed hook', async () => {
    const unchecked = JSON.stringify(UNCHECKED_DENY);
    expect(await runCodexShellHook(Readable.from([Buffer.alloc(MAX_HOOK_BYTES + 1)]))).toBe(unchecked);
    const stalled = new PassThrough();
    stalled.write(input('git status').slice(0, 10));
    const start = performance.now();
    expect(await runCodexShellHook(stalled, 50)).toBe(unchecked);
    expect(performance.now() - start).toBeLessThan(1_000);
  });

  /* Codex writes a hook's whole input, so the check reads one past the cap
     to its end before it denies it, and Codex reads the deny. */
  it('reads an input past the cap to its end before it denies it', async () => {
    const input = new PassThrough();
    const answer = runCodexShellHook(input);
    input.end(Buffer.alloc(MAX_HOOK_BYTES + 1, 0x20));
    expect(await answer).toBe(JSON.stringify(UNCHECKED_DENY));
    expect(input.readableEnded).toBe(true);
  });
});
