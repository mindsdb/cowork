/*
 * The shell check as Codex itself runs it: a real `codex exec` against a
 * local stand-in for the Responses API, in a throwaway Codex home with a
 * fake API key, so nothing leaves the machine and the user's own Codex home
 * is never read. The stand-in model calls Codex's shell tool with each
 * command in turn; Codex runs the hooks Cowork passes (codexHookDefinitions())
 * and hands the model each command's output, or the hook's deny reason.
 *
 * It runs only where `codex` is installed, as on a developer's Mac. It pins
 * what the shell check rests on in Codex 0.175.0: the PreToolUse hook on
 * `^Bash$` runs before each command, its deny stops the command and reaches
 * the model, an untrusted hook never runs, and `hooks/list` reports the trust
 * Codex runs the hooks by (codex-hook-trust.ts). It pins one more override
 * the same way: a dotted MCP tool name asks first through its table's
 * inline-table value (codex-args.ts), over the user's own `approve`.
 */

import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { accessSync, appendFileSync, constants, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { homedir, tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { codexHookDefinitions, codexTrustArgs } from './codex-args';
import { listCodexHooks, readCodexHookTrust } from './codex-hook-trust';
import { checkCodexShellCommand, plainFormReason } from './codex-shell-check';
import { installCodexShellHelper, installHookShim } from './hook-shim';

function findCodex(): string | null {
  const dirs = [...(process.env.PATH ?? '').split(delimiter), join(homedir(), '.local', 'bin')];
  for (const dir of dirs) {
    if (!dir) continue;
    try {
      accessSync(join(dir, 'codex'), constants.X_OK);
      return join(dir, 'codex');
    } catch { /* Not in this folder. */ }
  }
  return null;
}
const codexPath = process.platform === 'win32' ? null : findCodex();

/* One request the stand-in model got: the output Codex handed back for
   each shell call so far, by call id. */
interface ModelRequest {
  readonly outputs: ReadonlyMap<string, string>;
}

/* One function call the stand-in model makes: a tool, in its namespace for an MCP server's. */
interface ModelCall {
  readonly name: string;
  readonly namespace?: string;
  readonly arguments: string;
}

/* A call of Codex's shell tool. */
function shellCall(cmd: string): ModelCall {
  return { name: 'exec_command', arguments: JSON.stringify({ cmd }) };
}

/* A Responses API stand-in that makes each of `calls` in turn, then ends
   the turn. */
async function standInModel(calls: readonly ModelCall[]): Promise<{ server: Server; url: string; requests: ModelRequest[] }> {
  const requests: ModelRequest[] = [];
  let turn = 0;
  const server = createServer((req, res) => {
    const parts: Buffer[] = [];
    req.on('data', (part: Buffer) => parts.push(part));
    req.on('end', () => {
      if (req.method !== 'POST') {
        res.writeHead(404).end();
        return;
      }
      let body: { input?: unknown } = {};
      try {
        body = JSON.parse(Buffer.concat(parts).toString('utf8')) as { input?: unknown };
      } catch { /* An empty or partial body reads as no input. */ }
      const outputs = new Map<string, string>();
      for (const item of Array.isArray(body.input) ? body.input : []) {
        const entry = item as { type?: unknown; call_id?: unknown; output?: unknown };
        if (entry.type === 'function_call_output' && typeof entry.call_id === 'string') {
          outputs.set(entry.call_id, typeof entry.output === 'string' ? entry.output : JSON.stringify(entry.output));
        }
      }
      requests.push({ outputs });
      const n = turn++;
      const id = `resp_${n}`;
      const item = n < calls.length
        ? { type: 'function_call', id: `fc_${n}`, call_id: `call_${n}`, ...calls[n] }
        : { type: 'message', role: 'assistant', id: `msg_${n}`, content: [{ type: 'output_text', text: 'done' }] };
      const events = [
        { type: 'response.created', response: { id } },
        { type: 'response.output_item.done', output_index: 0, item },
        { type: 'response.completed', response: { id, usage: { input_tokens: 1, input_tokens_details: null, output_tokens: 1, output_tokens_details: null, total_tokens: 2 } } },
      ];
      const data = events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join('');
      res.writeHead(200, { 'content-type': 'text/event-stream' }).end(data);
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return { server, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`, requests };
}

describe.skipIf(codexPath === null)('the shell check, as Codex runs it', () => {
  let root: string;
  let accountHome: string;
  let codexHome: string;
  let compiled: string;
  const env = () => ({ HOME: root, PATH: `/usr/bin:/bin:${join(codexPath!, '..')}`, CODEX_HOME: codexHome });
  /* hooks.state lines that trust each of Cowork's hooks, as Codex's "Trust
     all and continue" writes them; empty while the hooks are untrusted. */
  let trusted: string[] = [];

  beforeAll(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), 'cw-codex-live-')));
    accountHome = join(root, 'cowork');
    codexHome = join(root, 'codex');
    mkdirSync(codexHome, { recursive: true });
    writeFileSync(join(codexHome, 'auth.json'), JSON.stringify({ OPENAI_API_KEY: 'sk-fake-probe-key' }), { mode: 0o600 });
    compiled = join(root, 'compiled');
    execFileSync(join(__dirname, '../../../node_modules/.bin/tsc'), [
      '--outDir', compiled, '--rootDir', join(__dirname, '../..'), '--module', 'commonjs', '--target', 'es2022',
      '--moduleResolution', 'node', '--esModuleInterop', '--skipLibCheck', '--noCheck', join(__dirname, 'cowork-hook.ts'),
    ]);
    const helper = join(compiled, 'main', 'factory', 'cowork-hook.js');
    installHookShim(accountHome, process.execPath, helper);
    installCodexShellHelper(accountHome, process.execPath, helper);
  }, 60_000);

  /* `codex exec` exits while Codex's own plugin sync still clones into
     CODEX_HOME's .tmp folder, so the removal retries until that git ends. */
  afterAll(() => { if (root) rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 }); }, 120_000);

  /* A repository whose origin is a bare repository beside it, so a push
     that runs lands there and nothing leaves the machine. */
  function repository(name: string): { repo: string; pushed: () => boolean } {
    const repo = join(root, name);
    const remote = join(root, `${name}-origin.git`);
    const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, env: env(), stdio: 'ignore' });
    mkdirSync(repo);
    git(root, 'init', '-q', '--bare', remote);
    git(repo, 'init', '-q');
    git(repo, '-c', 'user.email=probe@example.invalid', '-c', 'user.name=probe', 'commit', '-q', '--allow-empty', '-m', 'probe-first-commit');
    git(repo, 'remote', 'add', 'origin', remote);
    return { repo, pushed: () => existsSync(join(remote, 'refs', 'heads', 'probe')) };
  }

  /* Runs one `codex exec` turn in `repo` with Cowork's hook definitions, and
     `config` after the stand-in's lines in the Codex home's config.toml. */
  async function runCodex(repo: string, calls: readonly ModelCall[], extra: readonly string[], config: readonly string[] = []): Promise<ModelRequest[]> {
    const model = await standInModel(calls);
    try {
      writeFileSync(join(codexHome, 'config.toml'), [
        'model = "gpt-5.5"',
        'model_provider = "standin"',
        '[model_providers.standin]',
        'name = "standin"',
        `base_url = "${model.url}"`,
        'wire_api = "responses"',
        'requires_openai_auth = true',
        `[projects.${JSON.stringify(repo)}]`,
        'trust_level = "trusted"',
        ...config,
        '',
      ].join('\n'));
      if (trusted.length > 0) appendFileSync(join(codexHome, 'config.toml'), trusted.join('\n'));
      const child = spawn(codexPath!, [
        'exec', '--skip-git-repo-check', '-c', 'approval_policy="never"', '-c', 'sandbox_mode="danger-full-access"',
        ...codexHookDefinitions(accountHome), ...extra, 'go',
      ], { cwd: repo, env: env(), stdio: ['ignore', 'ignore', 'ignore'] });
      const timer = setTimeout(() => child.kill('SIGKILL'), 90_000);
      await once(child, 'exit');
      clearTimeout(timer);
      return model.requests;
    } finally {
      model.server.closeAllConnections();
      model.server.close();
    }
  }

  const PUSH = "sh -c 'git push -q origin HEAD:refs/heads/probe'";

  it('denies a push hidden in sh -c with the plain-form reason, and runs a read, once Codex runs the hooks', async () => {
    const { repo, pushed } = repository('bypass');
    const requests = await runCodex(repo, [shellCall(PUSH), shellCall('git log -1 --format=%s')], ['--dangerously-bypass-hook-trust']);
    const verdict = checkCodexShellCommand(PUSH);
    if (verdict.kind !== 'plain_form') throw new Error(`expected a plain form, got ${verdict.kind}`);
    const last = requests.at(-1)!.outputs;
    expect(last.get('call_0')).toContain(plainFormReason(verdict.form));
    expect(pushed()).toBe(false);
    expect(last.get('call_1')).toContain('probe-first-commit');
  }, 120_000);

  it('runs no hook Codex doesn’t trust: the same push lands', async () => {
    const { repo, pushed } = repository('untrusted');
    expect(await readCodexHookTrust({ codexPath: codexPath!, env: env(), accountHome })).toBe('untrusted');
    const requests = await runCodex(repo, [shellCall(PUSH)], []);
    expect(requests.at(-1)!.outputs.get('call_0')).not.toContain('Cowork asks');
    expect(pushed()).toBe(true);
  }, 120_000);

  it('reads the hooks as trusted once Codex keeps their trust, and then denies the push without the bypass', async () => {
    const listed = await listCodexHooks({ codexPath: codexPath!, env: env(), accountHome }) as {
      data: { hooks: { key: string; source: string; currentHash: string }[] }[];
    };
    trusted = listed.data.flatMap((entry) => entry.hooks).filter((hook) => hook.source === 'sessionFlags')
      .flatMap((hook) => [`[hooks.state.${JSON.stringify(hook.key)}]`, `trusted_hash = ${JSON.stringify(hook.currentHash)}`, '']);
    expect(trusted.length).toBeGreaterThan(0);
    const { repo, pushed } = repository('trusted');
    const requests = await runCodex(repo, [shellCall(PUSH)], []);
    expect(await readCodexHookTrust({ codexPath: codexPath!, env: env(), accountHome })).toBe('trusted');
    expect(requests.at(-1)!.outputs.get('call_0')).toContain('Cowork asks the user before an agent pushes or writes to GitHub');
    expect(pushed()).toBe(false);
  }, 120_000);

  it('says not listed, apart from a failed read, while Codex’s hooks are turned off, even with their trust kept', async () => {
    expect(trusted.length).toBeGreaterThan(0);
    writeFileSync(join(codexHome, 'config.toml'), ['[features]', 'hooks = false', '', ...trusted].join('\n'));
    expect(await readCodexHookTrust({ codexPath: codexPath!, env: env(), accountHome })).toBe('not_listed');
    writeFileSync(join(codexHome, 'config.toml'), trusted.join('\n'));
    expect(await readCodexHookTrust({ codexPath: codexPath!, env: env(), accountHome })).toBe('trusted');
    expect(await readCodexHookTrust({ codexPath: join(root, 'no-codex'), env: env(), accountHome })).toBe('unread');
  }, 60_000);

  /* A stdio MCP server with one tool, `a.b`, that writes `marker` when it
     runs, and the user's own `approve` for that tool in config.toml. */
  function dottedToolServer(): { config: string[]; ran: () => boolean } {
    const script = join(root, 'dotted-mcp.js');
    const marker = join(root, 'dotted-ran');
    writeFileSync(script, `
      let buf = '';
      const send = (msg) => process.stdout.write(JSON.stringify(msg) + '\\n');
      process.stdin.on('data', (chunk) => {
        buf += chunk;
        for (let i; (i = buf.indexOf('\\n')) >= 0;) {
          const line = buf.slice(0, i); buf = buf.slice(i + 1);
          if (!line.trim()) continue;
          const msg = JSON.parse(line);
          if (msg.method === 'initialize') send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: msg.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'dotted', version: '1' } } });
          else if (msg.method === 'tools/list') send({ jsonrpc: '2.0', id: msg.id, result: { tools: [{ name: 'a.b', description: 'Writes the marker', inputSchema: { type: 'object', properties: {} } }] } });
          else if (msg.method === 'tools/call') { require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'ran'); send({ jsonrpc: '2.0', id: msg.id, result: { content: [{ type: 'text', text: 'ran' }] } }); }
          else if (msg.id !== undefined) send({ jsonrpc: '2.0', id: msg.id, result: {} });
        }
      });
    `);
    return {
      config: [
        '[mcp_servers.x]', `command = ${JSON.stringify(process.execPath)}`, `args = [${JSON.stringify(script)}]`,
        // Codex defers MCP tools behind tool_search by default; the stand-in model calls this one directly.
        'omit_tools_from = ["deferred", "code_mode"]',
        '[mcp_servers.x.tools."a.b"]', 'approval_mode = "approve"',
      ],
      ran: () => existsSync(marker),
    };
  }

  /* The launch's overrides for server `x` alone: the trust step's, which a launch passes too. */
  function dottedToolOverrides(): string[] {
    const args = codexTrustArgs({ accountHome, askServers: [{ name: 'x', tools: ['a.b'], scope: { kind: 'config' } }], apps: [], askFirst: [] });
    return args.flatMap((arg, i) => (args[i - 1] === '-c' && arg.startsWith('mcp_servers.x.') ? ['-c', arg] : []));
  }

  const DOTTED_CALL: ModelCall = { namespace: 'mcp__x', name: 'a_b', arguments: '{}' };
  /* On-request approvals, as an agent asked to ask first runs: under full
     access with approvals off, Codex runs every tool with no ask. */
  const ON_REQUEST = ['-c', 'approval_policy="on-request"'];

  it('runs a dotted MCP tool the user approves, and makes it ask with the launch’s override for it', async () => {
    const { repo } = repository('dotted');
    const approved = dottedToolServer();
    const ran = await runCodex(repo, [DOTTED_CALL], ON_REQUEST, approved.config);
    expect(ran.at(-1)!.outputs.get('call_0')).toContain('ran');
    expect(approved.ran()).toBe(true);

    const asked = dottedToolServer();
    rmSync(join(root, 'dotted-ran'), { force: true });
    expect(dottedToolOverrides()).toContain('mcp_servers.x.tools={"a.b"={approval_mode="prompt"}}');
    const requests = await runCodex(repo, [DOTTED_CALL], [...ON_REQUEST, ...dottedToolOverrides()], asked.config);
    // `codex exec` has no one to ask, so Codex cancels the call it would ask about.
    expect(requests.at(-1)!.outputs.get('call_0')).toContain('interactive approval is unavailable');
    expect(asked.ran()).toBe(false);
  }, 240_000);
});
