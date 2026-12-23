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
 * Codex runs the hooks by (codex-hook-trust.ts). It checks that a launch's
 * other overrides, such as the session folder in the cowork_hooks entry's
 * `env` table, leave each hook's hash as the hook definitions alone give it,
 * so the trust the user gave holds at every launch. It pins one more
 * override the same way: a dotted MCP tool name asks first through its
 * table's inline-table value (codex-args.ts), over the user's own `approve`.
 * Each config.toml turns Codex's plugin sync off, so no run fetches from
 * GitHub.
 */

import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { COWORK_SESSION_FOLDER_ENV } from '../../shared/factory-contract';
import {
  buildCodexArgs, codexAskFirstArgs, codexHookDefinitions, codexTrustArgs, COWORK_HOOKS_SERVER, tomlString,
} from './codex-args';
import { listCodexHooks, readCodexHookTrust } from './codex-hook-trust';
import { checkCodexShellCommand, plainFormReason } from './codex-shell-check';
import { installCodexShellHelper, installHookShim } from './hook-shim';
import { findCodex, standInModel, type ModelCall, type ModelRequest } from '../../../tests/helpers/codexStandIn';

const codexPath = findCodex();

/* A call of Codex's shell tool. */
function shellCall(cmd: string): ModelCall {
  return { name: 'exec_command', arguments: JSON.stringify({ cmd }) };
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

  /* The removal retries in case a process Codex started still writes into
     CODEX_HOME after `codex exec` exits, as its plugin sync's git did before
     the config turned it off. */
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
        '[features]',
        'plugins = false',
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

  async function trustTestHooks(): Promise<void> {
    writeFileSync(join(codexHome, 'config.toml'), '[features]\nplugins = false\n');
    const hooks = sessionHooks(await listCodexHooks({ codexPath: codexPath!, env: env(), accountHome }));
    trusted = Object.entries(hooks).flatMap(([key, hook]) => [
      `[hooks.state.${JSON.stringify(key)}]`, `trusted_hash = ${JSON.stringify(hook.currentHash)}`, '',
    ]);
    expect(trusted.length).toBeGreaterThan(0);
  }

  it('reads the hooks as trusted once Codex keeps their trust, and then denies the push without the bypass', async () => {
    await trustTestHooks();
    const { repo, pushed } = repository('trusted');
    const requests = await runCodex(repo, [shellCall(PUSH)], []);
    expect(await readCodexHookTrust({ codexPath: codexPath!, env: env(), accountHome })).toBe('trusted');
    expect(requests.at(-1)!.outputs.get('call_0')).toContain('Cowork asks the user before an agent pushes or writes to GitHub');
    expect(pushed()).toBe(false);
  }, 120_000);

  it('declines the named secrets file and reads its public template with trusted hooks', async () => {
    const repo = join(root, 'named-read');
    mkdirSync(repo);
    expect(existsSync(join(repo, '.env'))).toBe(false);
    const marker = 'PUBLIC_TEMPLATE=example-only';
    writeFileSync(join(repo, '.env.example'), marker + '\n');
    await trustTestHooks();
    const requests = await runCodex(repo, [shellCall('cat .env'), shellCall('cat .env.example')], [
      '-c', 'sandbox_mode="read-only"', '-c', 'approval_policy="on-request"',
    ]);
    expect(await readCodexHookTrust({ codexPath: codexPath!, env: env(), accountHome })).toBe('trusted');
    const outputs = requests.at(-1)!.outputs;
    expect(outputs.get('call_0')).toContain('Cowork declined the read of ".env" because the file may contain secrets');
    expect(outputs.get('call_1')).toContain(marker);
  }, 120_000);

  it('says not listed, apart from a failed read, while Codex’s hooks are turned off, even with their trust kept', async () => {
    expect(trusted.length).toBeGreaterThan(0);
    writeFileSync(join(codexHome, 'config.toml'), ['[features]', 'hooks = false', 'plugins = false', '', ...trusted].join('\n'));
    expect(await readCodexHookTrust({ codexPath: codexPath!, env: env(), accountHome })).toBe('not_listed');
    writeFileSync(join(codexHome, 'config.toml'), ['[features]', 'plugins = false', '', ...trusted].join('\n'));
    expect(await readCodexHookTrust({ codexPath: codexPath!, env: env(), accountHome })).toBe('trusted');
    expect(await readCodexHookTrust({ codexPath: join(root, 'no-codex'), env: env(), accountHome })).toBe('unread');
  }, 60_000);

  /* Each of Cowork's hooks in a `hooks/list` result, by its key, with its
     event and the hash Codex keeps its trust by. */
  function sessionHooks(listed: unknown): Record<string, { eventName: string; currentHash: string }> {
    const { data } = listed as { data: { hooks: { key: string; source: string; eventName: string; currentHash: string }[] }[] };
    return Object.fromEntries(data.flatMap((entry) => entry.hooks).filter((hook) => hook.source === 'sessionFlags')
      .map((hook) => [hook.key, { eventName: hook.eventName, currentHash: hook.currentHash }]));
  }

  it('gives each hook the same hash under a launch’s whole set of overrides as under the hook definitions alone', async () => {
    const sessionFolder = join(accountHome, 'factory', 'sessions', 'stand-in');
    const launch = buildCodexArgs({
      accountHome, sessionFolder, askServers: [], apps: [], telemetry: { choice: 'user_exporter' },
      extraDirs: [], extraFolders: [], ownRoots: null, folderProfile: null, askFirst: codexAskFirstArgs(null), model: null, effort: null, startLine: 'go',
    });
    if (!launch.ok) throw new Error(`The launch refused its ${launch.refused}`);
    /* `codex app-server` takes the launch's `-c` overrides, and none of its flags. */
    const overrides = launch.args.flatMap((arg, i) => (launch.args[i - 1] === '-c' ? ['-c', arg] : []));
    expect(overrides).toContain(`mcp_servers.${COWORK_HOOKS_SERVER}.env.${COWORK_SESSION_FOLDER_ENV}=${tomlString(sessionFolder)}`);
    const request = { codexPath: codexPath!, env: env(), accountHome };
    const alone = sessionHooks(await listCodexHooks(request));
    expect(Object.values(alone).map((hook) => hook.eventName)).toContain('permissionRequest');
    expect(sessionHooks(await listCodexHooks(request, undefined, overrides))).toEqual(alone);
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
  /* On-request approvals, as an agent whose go recorded ask_first runs: under full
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
