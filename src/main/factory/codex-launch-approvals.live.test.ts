/*
 * Launcher test (b) for a Codex tab on on-request. The launch's own arguments
 * (buildCodexArgs(), with the on-request flag codexAskFirstArgs() passes for
 * an agent whose go recorded ask_first) run in a real `codex exec` against a local
 * stand-in for the Responses API, in a throwaway home and Codex home with a
 * fake API key, so the user's own Codex home is never read. A stub sits at
 * the path the launch names for cowork-mcp and serves both of the launch's
 * servers: `cowork` with five of Cowork's tools, and `cowork_hooks` with
 * permission_request. Unlike the sidecar's tools, none carries annotations,
 * so only the launch's approval overrides decide which call asks. The
 * stand-in model calls each tool in turn and keeps the tools Codex offers it.
 *
 * `codex exec` has no one to ask, so Codex refuses a call it would ask about,
 * and a call it runs with no ask reaches the stub. A server from the user's
 * own config, with the same kind of tool and none of the launch's overrides,
 * is the control: its call is refused, so the launch's `approve` is what runs
 * Cowork's tools, and its tool is offered, so a tool the launch didn't hide
 * would be offered too. The stand-in's catalog entry turns tool search off,
 * so every tool Codex offers is in the request's own `tools`, none behind
 * tool_search.
 *
 * Codex's hooks stay untrusted here, so no hook runs, and the
 * PermissionRequest hook's call to cowork_hooks is outside this test. The
 * stub records each server's start and tool list, so the last test checks
 * that Codex starts cowork_hooks as `cowork-mcp hooks` with the launch's
 * session folder in its environment. The folder's name holds a space, a
 * quote and a non-ASCII letter, which the launch's TOML strings must keep.
 * The config turns Codex's plugin sync off, so the run fetches nothing from
 * GitHub.
 */

import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, type TestContext } from 'vitest';
import {
  CODEX_PERMISSION_TOOL, COWORK_MCP_SERVER, COWORK_SESSION_FOLDER_ENV, COWORK_WRITE_TOOLS, isOneOf,
} from '../../shared/factory-contract';
import { MIN_RECORDED_CODEX_VERSION } from '../../shared/factory-cli';
import { liveCodex, standInModel, type ModelCall, type ModelRequest } from '../../../tests/helpers/codexStandIn';
import { buildCodexArgs, codexAskFirstArgs, COWORK_HOOKS_SERVER, tomlString } from './codex-args';
import { coworkMcpPath } from './session-files';

const codex = await liveCodex(MIN_RECORDED_CODEX_VERSION);

/* Cowork's tools a tab runs with no ask. cowork-server's
   cowork/factory/mcp_tools.py names them; no constant here holds them. */
const APPROVED_TOOLS = ['library_write', 'step_done', 'mail_read'] as const;
/* The one tool of `cowork-mcp hooks`, as HOOKS_PERMISSION_TOOL in
   cowork-server's cowork/factory/mcp_bridge.py defines it. */
const PERMISSION_TOOL = {
  name: CODEX_PERMISSION_TOOL,
  description: "Cowork's ask broker for a Codex tab's permission requests.",
  inputSchema: { type: 'object', additionalProperties: true },
};
/* The user's own server, which no launch override names. */
const CONTROL_SERVER = 'control';
const CONTROL_TOOL = 'control_write';
type StubServer = typeof COWORK_MCP_SERVER | typeof COWORK_HOOKS_SERVER | typeof CONTROL_SERVER;

/* One call the stand-in model makes: a tool on one of the stub's servers. */
interface PlannedCall {
  readonly server: StubServer;
  readonly tool: string;
}

/* The calls the stand-in model makes, in order: call n is `call_<n>`. */
const PLAN: readonly PlannedCall[] = [
  ...[...APPROVED_TOOLS, ...COWORK_WRITE_TOOLS].map((tool): PlannedCall => ({ server: COWORK_MCP_SERVER, tool })),
  { server: CONTROL_SERVER, tool: CONTROL_TOOL },
];
const CALLS: readonly ModelCall[] = PLAN.map(({ server, tool }) => ({ namespace: `mcp__${server}`, name: tool, arguments: '{}' }));

/* The stand-in's model, which copies the catalog entry of a model Codex
   bundles. */
const STAND_IN_MODEL = 'cowork-stand-in';
const CATALOG_SOURCE_MODEL = 'gpt-5.5';
const START_LINE = 'Call each tool once.';
/* What Codex hands the model for a call it would ask about in `codex exec`. */
const NO_ASK_IN_EXEC = 'interactive approval is unavailable';

/* The requests a stub records: its server's start and list, and each call. */
type StubMethod = 'initialize' | 'tools/list' | 'tools/call';

/* One request a stub took, with the arguments its server was started with
   and the session folder its environment names, or null where it names none. */
interface StubRequest {
  readonly server: StubServer;
  readonly method: StubMethod;
  /* The tool a tools/call names; null on the other methods. */
  readonly tool: string | null;
  readonly argv: readonly string[];
  readonly folder: string | null;
}

/* What the one `codex exec` run left behind. */
interface CodexRun {
  readonly sessionFolder: string;
  readonly requests: readonly ModelRequest[];
  readonly stub: readonly StubRequest[];
  /* The end of what Codex printed, for a failure's message. */
  readonly printed: string;
}

/* cowork-mcp's stand-in: `cowork-mcp hooks` serves cowork_hooks,
   `cowork-mcp control` the control's server, and `cowork-mcp <session
   folder>` Cowork's server. Each initialize, tools/list and tools/call adds
   a line to `record`. A tools/call answers "ran <tool>", or, on
   cowork_hooks, the empty answer that `cowork-mcp hooks` gives, which
   decides nothing. */
function stubServer(record: string): string {
  if (/\s/.test(process.execPath)) throw new Error('The stub runs node by a #! line, which a path with a space breaks');
  const tool = (name: string) => ({ name, description: `The stand-in's ${name}.`, inputSchema: { type: 'object', properties: {} } });
  const tools: Record<StubServer, readonly object[]> = {
    [COWORK_MCP_SERVER]: [...APPROVED_TOOLS, ...COWORK_WRITE_TOOLS].map(tool),
    [COWORK_HOOKS_SERVER]: [PERMISSION_TOOL],
    [CONTROL_SERVER]: [tool(CONTROL_TOOL)],
  };
  return `#!${process.execPath}
const { appendFileSync } = require('node:fs');
const TOOLS = ${JSON.stringify(tools)};
const argv = process.argv.slice(2);
const server = argv[0] === 'hooks' ? ${JSON.stringify(COWORK_HOOKS_SERVER)}
  : argv[0] === ${JSON.stringify(CONTROL_SERVER)} ? ${JSON.stringify(CONTROL_SERVER)} : ${JSON.stringify(COWORK_MCP_SERVER)};
const folder = process.env[${JSON.stringify(COWORK_SESSION_FOLDER_ENV)}] ?? null;
const note = (method, tool) =>
  appendFileSync(${JSON.stringify(record)}, JSON.stringify({ server, method, tool, argv, folder }) + '\\n');
const send = (message) => process.stdout.write(JSON.stringify(message) + '\\n');
let buffered = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  buffered += chunk;
  for (let end; (end = buffered.indexOf('\\n')) >= 0;) {
    const line = buffered.slice(0, end);
    buffered = buffered.slice(end + 1);
    if (!line.trim()) continue;
    const message = JSON.parse(line);
    if (message.id === undefined) continue;
    const reply = (result) => send({ jsonrpc: '2.0', id: message.id, result });
    if (message.method === 'initialize') {
      note(message.method, null);
      reply({ protocolVersion: message.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: server, version: '1' } });
    } else if (message.method === 'tools/list') {
      note(message.method, null);
      reply({ tools: TOOLS[server] });
    } else if (message.method === 'tools/call') {
      const tool = message.params.name;
      note(message.method, tool);
      reply({ content: [{ type: 'text', text: server === ${JSON.stringify(COWORK_HOOKS_SERVER)} ? '' : 'ran ' + tool }], isError: false });
    } else {
      reply({});
    }
  }
});
`;
}

/* Codex's bundled catalog entry for CATALOG_SOURCE_MODEL as the stand-in's
   one model, with tool search off, so Codex lists each tool it offers in the
   request's own `tools` rather than behind tool_search. */
function standInCatalog(codexPath: string, env: NodeJS.ProcessEnv): { readonly models: readonly object[] } {
  const bundled = JSON.parse(execFileSync(codexPath, ['debug', 'models', '--bundled'], {
    env, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, timeout: 30_000,
  })) as { models?: Record<string, unknown>[] };
  const entry = bundled.models?.find((model) => model.slug === CATALOG_SOURCE_MODEL);
  if (entry === undefined) throw new Error(`Codex's bundled catalog has no ${CATALOG_SOURCE_MODEL}`);
  return { models: [{ ...entry, slug: STAND_IN_MODEL, supports_search_tool: false }] };
}

/* The launch's arguments as `codex exec` takes them: exec has no
   --ask-for-approval, so the policy goes as the config key that flag sets,
   and no daemon, so --no-daemon goes. The start line after `--` stays. */
function execForm(args: readonly string[]): string[] {
  const end = args.indexOf('--');
  const options = end === -1 ? args : args.slice(0, end);
  const out: string[] = [];
  for (let i = 0; i < options.length; i += 1) {
    if (options[i] === '--ask-for-approval') out.push('-c', `approval_policy=${tomlString(options[++i])}`);
    else if (options[i] !== '--no-daemon') out.push(options[i]);
  }
  return end === -1 ? out : [...out, ...args.slice(end)];
}

function stubRequests(record: string): StubRequest[] {
  if (!existsSync(record)) return [];
  return readFileSync(record, 'utf8').split('\n').filter((line) => line !== '').map((line) => JSON.parse(line) as StubRequest);
}

/* The tools/call requests the stubs took. */
function callsOf(run: CodexRun): StubRequest[] {
  return run.stub.filter((request) => request.method === 'tools/call');
}

/* What Codex handed the model for the plan's call of `tool` on `server`. */
function outputOf(run: CodexRun, server: StubServer, tool: string): string | undefined {
  const index = PLAN.findIndex((call) => call.server === server && call.tool === tool);
  return run.requests.at(-1)?.outputs.get(`call_${index}`);
}

/* Whether a request offered the model `tool`: by its own name, as in its
   server's namespace, or by a name that ends in `__<tool>`. */
function offers(request: ModelRequest, tool: string): boolean {
  return request.toolNames.some((name) => name === tool || name.endsWith(`__${tool}`));
}

describe('a Codex tab on on-request, as its launch arguments run in codex exec', () => {
  let root: string | undefined;
  let run: CodexRun | undefined;

  beforeAll(async () => {
    if (codex.kind === 'skip') return;
    root = realpathSync(mkdtempSync(join(tmpdir(), 'cw-codex-approvals-')));
    const accountHome = join(root, 'cowork');
    const sessionFolder = join(accountHome, 'factory', 'sessions', 'stand-in "café" folder');
    const codexHome = join(root, 'codex');
    const work = join(root, 'work');
    const record = join(root, 'stub-calls.jsonl');
    for (const dir of [join(accountHome, 'bin'), sessionFolder, codexHome, work]) mkdirSync(dir, { recursive: true });
    writeFileSync(coworkMcpPath(accountHome), stubServer(record), { mode: 0o700 });
    writeFileSync(join(codexHome, 'auth.json'), JSON.stringify({ OPENAI_API_KEY: 'sk-fake-probe-key' }), { mode: 0o600 });
    const env = { HOME: root, PATH: `/usr/bin:/bin:${dirname(codex.path)}`, CODEX_HOME: codexHome };
    const catalog = join(root, 'catalog.json');
    writeFileSync(catalog, JSON.stringify(standInCatalog(codex.path, env)));

    const launch = buildCodexArgs({
      accountHome, sessionFolder, askServers: [], apps: [], telemetry: { choice: 'user_exporter' },
      extraDirs: [], extraFolders: [], ownRoots: null, folderProfile: null, askFirst: codexAskFirstArgs(null), model: null, effort: null, startLine: START_LINE,
    });
    if (!launch.ok) throw new Error(`The launch refused its ${launch.refused}`);

    const model = await standInModel(CALLS);
    try {
      writeFileSync(join(codexHome, 'config.toml'), [
        `model = ${tomlString(STAND_IN_MODEL)}`,
        'model_provider = "standin"',
        `model_catalog_json = ${tomlString(catalog)}`,
        '[model_providers.standin]',
        'name = "standin"',
        `base_url = ${tomlString(model.url)}`,
        'wire_api = "responses"',
        'requires_openai_auth = true',
        `[projects.${tomlString(work)}]`,
        'trust_level = "trusted"',
        '[features]',
        'plugins = false',
        `[mcp_servers.${CONTROL_SERVER}]`,
        `command = ${tomlString(coworkMcpPath(accountHome))}`,
        `args = [${tomlString(CONTROL_SERVER)}]`,
        '',
      ].join('\n'));
      const child = spawn(codex.path, ['exec', '--skip-git-repo-check', ...execForm(launch.args)], {
        cwd: work, env, stdio: ['ignore', 'pipe', 'pipe'],
      });
      const printed: Buffer[] = [];
      child.stdout.on('data', (part: Buffer) => printed.push(part));
      child.stderr.on('data', (part: Buffer) => printed.push(part));
      const timer = setTimeout(() => child.kill('SIGKILL'), 150_000);
      await once(child, 'exit');
      clearTimeout(timer);
      run = { sessionFolder, requests: model.requests, stub: stubRequests(record), printed: Buffer.concat(printed).toString('utf8').slice(-6000) };
    } finally {
      model.server.closeAllConnections();
      model.server.close();
    }
  }, 240_000);

  /* The removal retries in case a process Codex started still writes into
     CODEX_HOME after `codex exec` exits, as its plugin sync did before the
     config turned it off. */
  afterAll(() => { if (root) rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 }); }, 120_000);

  function ran(ctx: TestContext): CodexRun {
    if (codex.kind === 'skip') ctx.skip(codex.reason);
    if (run === undefined) throw new Error('codex exec never ran');
    return run;
  }

  it('runs library_write, step_done and mail_read with no ask, on the cowork-mcp and session folder the launch names', (ctx) => {
    const result = ran(ctx);
    for (const tool of APPROVED_TOOLS) {
      expect(outputOf(result, COWORK_MCP_SERVER, tool), result.printed).toContain(`ran ${tool}`);
      expect(callsOf(result).filter((call) => call.server === COWORK_MCP_SERVER && call.tool === tool))
        .toEqual([{ server: COWORK_MCP_SERVER, method: 'tools/call', tool, argv: [result.sessionFolder], folder: null }]);
    }
  });

  it('refuses pr_create_draft and linear_issue_create, which ask first, and never runs them', (ctx) => {
    const result = ran(ctx);
    for (const tool of COWORK_WRITE_TOOLS) {
      expect(outputOf(result, COWORK_MCP_SERVER, tool), result.printed).toContain(NO_ASK_IN_EXEC);
    }
    expect(callsOf(result).filter((call) => call.tool !== null && isOneOf(COWORK_WRITE_TOOLS, call.tool))).toEqual([]);
  });

  it('refuses the same kind of tool on a server the launch does not approve, so approve is what runs Cowork’s', (ctx) => {
    const result = ran(ctx);
    expect(outputOf(result, CONTROL_SERVER, CONTROL_TOOL), result.printed).toContain(NO_ASK_IN_EXEC);
    expect(callsOf(result).filter((call) => call.server === CONTROL_SERVER)).toEqual([]);
  });

  it('never offers the model permission_request, though the cowork_hooks stub lists it and every other tool is offered', (ctx) => {
    const result = ran(ctx);
    expect(result.requests.length, result.printed).toBeGreaterThan(0);
    for (const request of result.requests) {
      const offered = `offered: ${request.toolNames.join(', ')}`;
      for (const { tool } of PLAN) expect(offers(request, tool), `${tool} is not ${offered}`).toBe(true);
      expect(offers(request, PERMISSION_TOOL.name), offered).toBe(false);
    }
    expect(callsOf(result).filter((call) => call.server === COWORK_HOOKS_SERVER)).toEqual([]);
  });

  it('starts cowork_hooks as `cowork-mcp hooks` with the launch’s session folder in its environment', (ctx) => {
    const result = ran(ctx);
    const listed = result.stub.filter((request) => request.server === COWORK_HOOKS_SERVER && request.method === 'tools/list');
    expect(listed.length, result.printed).toBeGreaterThan(0);
    for (const request of listed) {
      expect(request).toEqual({ server: COWORK_HOOKS_SERVER, method: 'tools/list', tool: null, argv: ['hooks'], folder: result.sessionFolder });
    }
  });
});
