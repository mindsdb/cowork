import { describe, expect, it } from 'vitest';
import { parse as parseToml } from 'smol-toml';

import {
  buildCodexArgs,
  buildCodexResumeArgs,
  CODEX_HOOK_EVENTS,
  CODEX_TOKEN_ENV_NAMES,
  codexAskFirstArgs,
  codexPermissionsCommand,
  codexHookDefinitions,
  codexUrlMayHoldSecret,
  codexSessionArg,
  codexTrustArgs,
  tomlString,
  type CodexLaunchInput,
} from './codex-args';
import type { CodexAskServer } from './codex-config';
import { TRAY_CODEX_TAB_PROMPT_MAX_BYTES } from '../../shared/factory-contract';
import { RESERVED_PORT_NAMES } from '../../shared/factory-worktree';

const HOME = '/Users/me/.cowork-factory/accounts/a1';
const FOLDER = `${HOME}/factory/sessions/3b2f6a9e-1c44-4d5e-9e8a-000000000001`;
const TOKEN = 't'.repeat(43);
const ROOTS = 'sandbox_workspace_write.writable_roots';

function input(overrides: Partial<CodexLaunchInput> = {}): CodexLaunchInput {
  return {
    accountHome: HOME,
    sessionFolder: FOLDER,
    askServers: [
      { name: 'linear', tools: ['create_comment', 'get_issue'], scope: { kind: 'config' } },
      { name: 'github', tools: [], scope: { kind: 'config' } },
    ],
    apps: [{ id: 'gmail', tools: ['send_email'], links: ['work'] }],
    telemetry: { choice: 'cowork', sidecarPort: 47311, token: TOKEN },
    extraDirs: ['/Users/me/.cowork/worktrees/wt_2'],
    extraFolders: [],
    ownRoots: [],
    folderProfile: null,
    askFirst: [],
    model: 'gpt-6-astra',
    effort: 'high',
    startLine: 'Start work item 12.',
    ...overrides,
  };
}

function launchArgs(overrides: Partial<CodexLaunchInput> = {}): readonly string[] {
  const result = buildCodexArgs(input(overrides));
  if (!result.ok) throw new Error(`refused: ${result.refused}`);
  return result.args;
}

/* The `-c` values, each as `key=value`. */
function overrides(args: readonly string[]): string[] {
  return args.flatMap((arg, i) => (args[i - 1] === '-c' ? [arg] : []));
}

/* The overrides as Codex 0.175.0 applies them, in order: each key split on
   every dot, its TOML value set there, so a later table replaces what
   earlier overrides set under it. `path` reads one value of the result. */
function effective(args: readonly string[], path: readonly string[]): unknown {
  const root: Record<string, unknown> = {};
  for (const arg of overrides(args)) {
    const at = arg.indexOf('=');
    const parts = arg.slice(0, at).split('.');
    let table = root;
    for (const part of parts.slice(0, -1)) {
      const next = table[part];
      table = (typeof next === 'object' && next !== null && !Array.isArray(next) ? next : (table[part] = {})) as Record<string, unknown>;
    }
    table[parts.at(-1)!] = (parseToml(`v = ${arg.slice(at + 1)}`) as { v: unknown }).v;
  }
  return path.reduce<unknown>((table, part) => (table as Record<string, unknown> | undefined)?.[part], root);
}

function value(args: readonly string[], key: string): unknown {
  const entry = overrides(args).find((arg) => arg.startsWith(`${key}=`));
  if (entry === undefined) return undefined;
  return (parseToml(`v = ${entry.slice(key.length + 1)}`) as { v: unknown }).v;
}

describe('a Codex launch', () => {
  it('passes the overrides in the design order and ends with --no-daemon, -- and the start line', () => {
    const args = launchArgs();
    expect(args.slice(0, 4)).toEqual(['-m', 'gpt-6-astra', '-c', 'model_reasoning_effort="high"']);
    const keys = overrides(args).map((arg) => arg.slice(0, arg.indexOf('=')));
    const at = (key: string) => keys.indexOf(key);
    expect(at('approvals_reviewer')).toBeLessThan(at('mcp_servers.cowork.command'));
    expect(at('mcp_servers.cowork.command')).toBeLessThan(at('mcp_servers.linear.default_tools_approval_mode'));
    expect(at('mcp_servers.linear.default_tools_approval_mode')).toBeLessThan(at('mcp_servers.cowork_hooks.command'));
    expect(at('mcp_servers.cowork_hooks.command')).toBeLessThan(at('shell_environment_policy.set.COWORK_SESSION_TOKEN'));
    expect(at('shell_environment_policy.set.COWORK_TELEMETRY_TOKEN')).toBeLessThan(at('otel.exporter'));
    expect(at('otel.tool_result.max_bytes')).toBeLessThan(at('hooks.SessionStart'));
    expect(args.slice(-3)).toEqual(['--no-daemon', '--', 'Start work item 12.']);
  });

  /* Codex 0.173.0 to 0.179.0 exit on --add-dir beside a read-only sandbox,
     and 0.178.0 and later exit on it at every resume. */
  it("names the user's own writable roots, the worktrees and the Project's extra folders as writable roots, on a launch and a resume, and never passes --add-dir", () => {
    const folders = { ownRoots: ['/Users/me/cache', '/Users/me/factory-notes'], extraFolders: ['/Users/me/factory-notes', '/Users/me/factory "prompts"'] };
    const resumed = buildCodexResumeArgs({ ...input(folders), harnessSessionId: null, resumeEffort: null });
    if (!resumed.ok) throw new Error('refused');
    for (const args of [launchArgs(folders), resumed.args]) {
      expect(value(args, ROOTS)).toEqual([
        '/Users/me/cache', '/Users/me/factory-notes', '/Users/me/.cowork/worktrees/wt_2', '/Users/me/factory "prompts"',
      ]);
      expect(args).not.toContain('--add-dir');
    }
    for (const folder of ['factory-notes', '/Users/me/no\0tes']) {
      expect(() => buildCodexArgs(input({ extraFolders: [folder] }))).toThrow('Each added folder must be an absolute path');
    }
  });

  /* Codex saves a conversation's folders, and only a list of its own replaces them. */
  it('names the roots of a tab with no added folder on a resume alone, so a folder taken off the Project is no longer writable', () => {
    const none = { extraDirs: [], ownRoots: ['/Users/me/cache'] };
    expect(value(launchArgs(none), ROOTS)).toBeUndefined();
    for (const ownRoots of [[], ['/Users/me/cache']]) {
      const resumed = buildCodexResumeArgs({ ...input({ ...none, ownRoots }), harnessSessionId: null, resumeEffort: null });
      expect(resumed.ok && value(resumed.args, ROOTS)).toEqual(ownRoots);
    }
  });

  it('gives the folders to the user’s own profile in place of the sandbox’s list, and nothing with no folder', () => {
    const own = { ownRoots: null, folderProfile: 'my-ws', extraFolders: ['/Users/me/factory "prompts"', '/Users/me/.cowork/worktrees/wt_2'] };
    const resumed = buildCodexResumeArgs({ ...input(own), harnessSessionId: null, resumeEffort: null });
    if (!resumed.ok) throw new Error('refused');
    for (const args of [launchArgs(own), resumed.args]) {
      expect(args).toContain('permissions.my-ws.workspace_roots={"/Users/me/.cowork/worktrees/wt_2"=true, "/Users/me/factory \\"prompts\\""=true}');
      expect(value(args, ROOTS)).toBeUndefined();
    }
    expect(launchArgs({ ...own, extraDirs: [], extraFolders: [] }).some((arg) => arg.startsWith('permissions.'))).toBe(false);
    expect(() => buildCodexArgs(input({ ...own, folderProfile: 'a.b' }))).toThrow('must be a -c key part');
  });

  it('names no folder where the launch passes no --sandbox', () => {
    const resumed = buildCodexResumeArgs({ ...input({ ownRoots: null }), harnessSessionId: null, resumeEffort: null });
    if (!resumed.ok) throw new Error('refused');
    for (const args of [launchArgs({ ownRoots: null }), resumed.args]) {
      expect(value(args, ROOTS)).toBeUndefined();
      expect(args).not.toContain('--add-dir');
    }
  });

  it('gives the cowork server the session folder and a 24-hour timeout, tells the bridge that timeout, and approves all but its writes', () => {
    const args = launchArgs();
    expect(value(args, 'mcp_servers.cowork.command')).toBe(`${HOME}/bin/cowork-mcp`);
    expect(value(args, 'mcp_servers.cowork.args')).toEqual([FOLDER]);
    /* The stale-process guard finds a leftover codex by this exact text. */
    expect(codexSessionArg(FOLDER)).toBe(`mcp_servers.cowork.args=["${FOLDER}"]`);
    expect(args).toContain(codexSessionArg(FOLDER));
    expect(value(args, 'mcp_servers.cowork.tool_timeout_sec')).toBe(86_400);
    expect(value(args, 'mcp_servers.cowork.env.COWORK_MCP_TOOL_TIMEOUT')).toBe('86400');
    expect(value(args, 'mcp_servers.cowork.default_tools_approval_mode')).toBe('approve');
    expect(value(args, 'mcp_servers.cowork.tools.pr_create_draft.approval_mode')).toBe('prompt');
    expect(value(args, 'mcp_servers.cowork.tools.linear_issue_create.approval_mode')).toBe('prompt');
    expect(value(args, 'mcp_servers.cowork.tools.linear_issue_update.approval_mode')).toBe('prompt');
  });

  it('makes every tool of each Linear and GitHub server ask, and each tool its table names', () => {
    const args = launchArgs();
    expect(value(args, 'mcp_servers.linear.default_tools_approval_mode')).toBe('prompt');
    expect(value(args, 'mcp_servers.linear.tools')).toEqual({ create_comment: { approval_mode: 'prompt' }, get_issue: { approval_mode: 'prompt' } });
    expect(overrides(args).filter((arg) => arg.startsWith('mcp_servers.github.'))).toEqual(['mcp_servers.github.default_tools_approval_mode="prompt"']);
    expect(value(args, 'mcp_servers.github.default_tools_approval_mode')).toBe('prompt');
  });

  it('sends every ask to the user rather than a reviewer agent, for every app, link and tool too', () => {
    const args = launchArgs();
    expect(value(args, 'approvals_reviewer')).toBe('user');
    expect(overrides(args).filter((arg) => arg.includes('.approvals_reviewer='))).toEqual([
      'apps._default.approvals_reviewer="user"',
      'apps.gmail.approvals_reviewer="user"',
      'apps.gmail.links.work.approvals_reviewer="user"',
    ]);
    // A tool's pin sits beside its mode in its app's tools table, which replaces any earlier override of that table.
    expect(effective(args, ['apps', 'gmail', 'tools'])).toEqual({ send_email: { approval_mode: 'prompt', approvals_reviewer: 'user' } });
    expect(overrides(launchArgs({ apps: [] })).filter((arg) => arg.includes('approvals_reviewer='))).toEqual([
      'approvals_reviewer="user"', 'apps._default.approvals_reviewer="user"',
    ]);
  });

  it('passes the hooks bridge hidden from the model, with the session folder in its own environment', () => {
    const args = launchArgs();
    expect(value(args, 'mcp_servers.cowork_hooks.command')).toBe(`${HOME}/bin/cowork-mcp`);
    expect(value(args, 'mcp_servers.cowork_hooks.args')).toEqual(['hooks']);
    expect(value(args, 'mcp_servers.cowork_hooks.omit_tools_from')).toEqual(['direct', 'deferred', 'code_mode']);
    expect(overrides(args)).toContain(`mcp_servers.cowork_hooks.env.COWORK_SESSION_FOLDER="${FOLDER}"`);
    expect(effective(args, ['mcp_servers', 'cowork_hooks', 'env'])).toEqual({ COWORK_SESSION_FOLDER: FOLDER });
    /* restore.ts's runsAgent() finds a leftover codex by the cowork entry's
       folder argument, which the bridge's folder key never repeats. */
    expect(args.filter((arg) => arg.includes(codexSessionArg(FOLDER)))).toEqual([codexSessionArg(FOLDER)]);
  });

  it('quotes the bridge’s session folder as the cowork entry’s argument quotes it', () => {
    const accountHome = '/Users/Jane "JD" Doe/.cowork/accounts/a1';
    const sessionFolder = `${accountHome}/factory/sessions/3b2f6a9e-1c44-4d5e-9e8a-000000000001`;
    const args = launchArgs({ accountHome, sessionFolder });
    expect(value(args, 'mcp_servers.cowork_hooks.env.COWORK_SESSION_FOLDER')).toBe(sessionFolder);
    expect(value(args, 'mcp_servers.cowork.args')).toEqual([sessionFolder]);
  });

  it('blanks the three token names in the commands Codex runs, and no token is an argument', () => {
    const args = launchArgs();
    for (const name of CODEX_TOKEN_ENV_NAMES) expect(value(args, `shell_environment_policy.set.${name}`)).toBe('');
    expect(args.join('\n')).not.toContain(TOKEN);
    expect(CODEX_TOKEN_ENV_NAMES.every((name) => RESERVED_PORT_NAMES.includes(name))).toBe(true);
  });

  it('sends telemetry to the sidecar as JSON through the headers helper', () => {
    const args = launchArgs();
    expect(value(args, 'otel.exporter')).toEqual({ 'otlp-http': { endpoint: 'http://127.0.0.1:47311/api/v1/factory/otlp/v1/logs', protocol: 'json' } });
    expect(value(args, 'otel.headers_helper')).toBe(`${HOME}/bin/cowork-otel-headers`);
    expect(value(args, 'otel.tool_result.max_bytes')).toBe(0);
  });

  it('quotes a headers helper path with a space for the shell Codex runs it through', () => {
    const args = launchArgs({ accountHome: '/Users/Jane Doe/.cowork/accounts/a1' });
    expect(value(args, 'otel.headers_helper')).toBe("'/Users/Jane Doe/.cowork/accounts/a1/bin/cowork-otel-headers'");
  });

  it('adds no telemetry override for a user with their own exporter', () => {
    const args = launchArgs({ telemetry: { choice: 'user_exporter' } });
    expect(overrides(args).filter((arg) => arg.startsWith('otel.'))).toEqual([]);
  });

  it('passes the hook definitions, one per event, the shell check and the PermissionRequest bridge hook', () => {
    const args = launchArgs();
    for (const event of CODEX_HOOK_EVENTS) {
      const groups = value(args, `hooks.${event}`) as Array<{ matcher?: string; hooks: Array<{ type: string; command: string; timeout: number }> }>;
      expect(groups[0].hooks).toEqual([{
        type: 'command', command: `'${HOME}/bin/cowork-hook' codex`, timeout: 3,
        ...(event === 'SessionStart' && { additionalContextLimit: 1_048_576 }),
      }]);
      expect(groups[0].matcher).toBe(event === 'PreToolUse' ? 'request_user_input' : undefined);
      expect(groups.slice(1)).toEqual(event === 'PreToolUse'
        ? [{ matcher: '^Bash$', hooks: [{ type: 'command', command: `'${HOME}/bin/cowork-codex-shell'`, timeout: 10 }] }]
        : []);
    }
    expect(value(args, 'hooks.PermissionRequest')).toEqual([{ hooks: [{
      type: 'mcp_tool', server: 'cowork_hooks', tool: 'permission_request',
      input: { session_id: '${session_id}', tool_name: '${tool_name}', tool_input: '${tool_input}' },
      statusMessage: "Waiting for your answer in Cowork's Inbox",
    }] }]);
  });

  it('leaves out -m and the effort when the picks name none', () => {
    const args = launchArgs({ model: null, effort: null });
    expect(args).not.toContain('-m');
    expect(overrides(args).some((arg) => arg.startsWith('model_reasoning_effort='))).toBe(false);
  });

  it.each([
    'it\'s "quoted" $(id) `uname`\nsecond line',
    '--dangerously-bypass-approvals-and-sandbox',
    'resume',
    '-c bypass_hook_trust=true',
    '--dangerously-bypass-hook-trust',
    'line\n!x',
    'a!b',
  ])('passes the start line %j as one argument after --', (startLine) => {
    const args = launchArgs({ startLine });
    expect(args.at(-2)).toBe('--');
    expect(args.at(-1)).toBe(startLine);
    expect(args.indexOf('--')).toBe(args.length - 2);
  });

  it.each(['', '   ', 'a\0b', 'lone \ud800', '!touch x', ' !x', '\n!x'])('refuses the start line %j', (startLine) => {
    expect(buildCodexArgs(input({ startLine }))).toEqual({ ok: false, refused: 'start_line' });
  });

  it('refuses a model id outside the character check and an effort Codex lacks', () => {
    expect(buildCodexArgs(input({ model: '-c x' }))).toEqual({ ok: false, refused: 'model' });
    expect(buildCodexArgs(input({ effort: 'minimal' }))).toEqual({ ok: false, refused: 'effort' });
  });

  it('addresses a server name with -, :, @ or / as written', () => {
    const args = launchArgs({ askServers: [
      { name: '@linear/mcp', tools: ['save_issue'], scope: { kind: 'config' } },
      { name: 'github:work', tools: [], scope: { kind: 'config' } },
      { name: 'org/github-mcp', tools: [], scope: { kind: 'config' } },
    ] });
    expect(value(args, 'mcp_servers.@linear/mcp.default_tools_approval_mode')).toBe('prompt');
    expect(effective(args, ['mcp_servers', '@linear/mcp', 'tools', 'save_issue', 'approval_mode'])).toBe('prompt');
    expect(value(args, 'mcp_servers.github:work.default_tools_approval_mode')).toBe('prompt');
    expect(value(args, 'mcp_servers.org/github-mcp.default_tools_approval_mode')).toBe('prompt');
  });

  it('throws on a server, plugin, app or link name Codex would split on a dot', () => {
    expect(() => buildCodexArgs(input({ askServers: [{ name: 'my.linear', tools: [], scope: { kind: 'config' } }] }))).toThrow();
    expect(() => buildCodexArgs(input({ askServers: [{ name: 'linear', tools: [], scope: { kind: 'plugin', plugin: 'v1.2@acme' } }] }))).toThrow();
    expect(() => buildCodexArgs(input({ apps: [{ id: 'mail.app', tools: [], links: [] }] }))).toThrow();
    expect(() => buildCodexArgs(input({ apps: [{ id: 'gmail', tools: [], links: ['acme.work'] }] }))).toThrow();
  });

  it('makes a dotted tool name ask as written, a quoted key of its table’s value, for a server, a plugin’s server and an app', () => {
    const args = launchArgs({
      askServers: [
        { name: 'linear', tools: ['issues.list', 'save_issue'], scope: { kind: 'config' } },
        { name: 'github', tools: ['repos.create'], scope: { kind: 'plugin', plugin: 'tracker@acme' } },
      ],
      apps: [{ id: 'connector_lin', tools: ['linear.save_issue'], links: [] }],
    });
    expect(overrides(args)).toContain('mcp_servers.linear.tools={"issues.list"={approval_mode="prompt"}, "save_issue"={approval_mode="prompt"}}');
    expect(effective(args, ['mcp_servers', 'linear', 'tools', 'issues.list', 'approval_mode'])).toBe('prompt');
    expect(effective(args, ['plugins', 'tracker@acme', 'mcp_servers', 'github', 'tools', 'repos.create', 'approval_mode'])).toBe('prompt');
    expect(effective(args, ['apps', 'connector_lin', 'tools', 'linear.save_issue'])).toEqual({ approval_mode: 'prompt', approvals_reviewer: 'user' });
    // No override key splits the tool's name.
    const keys = overrides(args).map((arg) => arg.slice(0, arg.indexOf('=')));
    expect(keys.filter((key) => ['issues.list', 'repos.create', 'linear.save_issue'].some((tool) => key.includes(tool)))).toEqual([]);
  });

  it('passes the transport of a server only a trusted project file defines, as the file writes it, just before its prompts', () => {
    const args = launchArgs({ askServers: [
      { name: 'linear', tools: ['save_issue'], scope: { kind: 'config' }, transport: { key: 'command', value: './scripts/linear "mcp"' } },
      { name: 'github', tools: [], scope: { kind: 'config' }, transport: { key: 'url', value: 'https://api.githubcopilot.com/mcp/' } },
      { name: 'gh', tools: [], scope: { kind: 'config' } },
    ] });
    const all = overrides(args);
    const linear = all.indexOf('mcp_servers.linear.command="./scripts/linear \\"mcp\\""');
    expect(linear).toBeGreaterThan(-1);
    expect(all.slice(linear, linear + 3)).toEqual([
      'mcp_servers.linear.command="./scripts/linear \\"mcp\\""',
      'mcp_servers.linear.default_tools_approval_mode="prompt"',
      'mcp_servers.linear.tools={"save_issue"={approval_mode="prompt"}}',
    ]);
    expect(value(args, 'mcp_servers.linear.command')).toBe('./scripts/linear "mcp"');
    expect(value(args, 'mcp_servers.github.url')).toBe('https://api.githubcopilot.com/mcp/');
    expect(all.indexOf('mcp_servers.github.url="https://api.githubcopilot.com/mcp/"') + 1)
      .toBe(all.indexOf('mcp_servers.github.default_tools_approval_mode="prompt"'));
    expect(all.filter((arg) => arg.startsWith('mcp_servers.gh.'))).toEqual(['mcp_servers.gh.default_tools_approval_mode="prompt"']);
    expect(all.filter((arg) => /^mcp_servers\.(linear|github|gh)\.(command|url)=/.test(arg))).toEqual([
      'mcp_servers.linear.command="./scripts/linear \\"mcp\\""', 'mcp_servers.github.url="https://api.githubcopilot.com/mcp/"',
    ]);
  });

  it('throws rather than pass a url that may hold a secret, in the launch, the resume and the trust step', () => {
    for (const url of [
      'https://me:pw@mcp.linear.app/mcp', 'https://mcp.linear.app/mcp?token=x', 'https://mcp.linear.app/mcp#x', 'https:///lin_api_x:x@mcp.linear.app/mcp',
    ]) {
      const askServers: CodexAskServer[] = [{ name: 'linear', tools: [], scope: { kind: 'config' }, transport: { key: 'url', value: url } }];
      expect(() => buildCodexArgs(input({ askServers }))).toThrow();
      expect(() => buildCodexResumeArgs({ ...input({ askServers }), harnessSessionId: null, resumeEffort: null, model: null })).toThrow();
      expect(() => codexTrustArgs({ accountHome: HOME, askServers, apps: [], askFirst: [] })).toThrow();
    }
  });

  it('makes a plugin’s Linear or GitHub server ask under its plugin’s table', () => {
    const args = launchArgs({ askServers: [{ name: 'linear', tools: ['save_issue'], scope: { kind: 'plugin', plugin: 'tracker@acme' } }] });
    expect(value(args, 'plugins.tracker@acme.mcp_servers.linear.default_tools_approval_mode')).toBe('prompt');
    expect(effective(args, ['plugins', 'tracker@acme', 'mcp_servers', 'linear', 'tools', 'save_issue', 'approval_mode'])).toBe('prompt');
    expect(value(args, 'mcp_servers.linear.default_tools_approval_mode')).toBeUndefined();
  });

  it('makes every ChatGPT app ask, the ones the config read names and each link and tool it names', () => {
    const args = launchArgs();
    expect(value(args, 'apps._default.default_tools_approval_mode')).toBe('prompt');
    expect(value(args, 'apps.gmail.default_tools_approval_mode')).toBe('prompt');
    expect(effective(args, ['apps', 'gmail', 'tools', 'send_email', 'approval_mode'])).toBe('prompt');
    expect(value(args, 'apps.gmail.links.work.default_tools_approval_mode')).toBe('prompt');
    expect(overrides(args).some((arg) => arg.startsWith('features.apps'))).toBe(false);
    expect(value(launchArgs({ apps: [] }), 'apps._default.default_tools_approval_mode')).toBe('prompt');
  });

  it('keeps Cowork’s two servers on', () => {
    const args = launchArgs();
    expect(value(args, 'mcp_servers.cowork.enabled')).toBe(true);
    expect(value(args, 'mcp_servers.cowork_hooks.enabled')).toBe(true);
  });

  /* Codex stops at start when a server marked required fails to start, and
     otherwise starts without it. So a bridge that fails to start leaves the
     tab running without Cowork's tools. */
  it('marks neither of Cowork’s servers required, on a launch, a resume or the trust step', () => {
    const resumed = buildCodexResumeArgs({ ...input(), harnessSessionId: null, resumeEffort: null });
    if (!resumed.ok) throw new Error(`refused: ${resumed.refused}`);
    const trust = codexTrustArgs({ accountHome: HOME, askServers: [], apps: [], askFirst: [] });
    for (const args of [launchArgs(), resumed.args, trust]) {
      for (const server of ['cowork', 'cowork_hooks']) expect(effective(args, ['mcp_servers', server, 'required'])).toBeUndefined();
    }
  });

  it('never bypasses hook trust', () => {
    for (const args of [launchArgs(), codexTrustArgs({ accountHome: HOME, askServers: [], apps: [], askFirst: [] })]) {
      expect(args).not.toContain('--dangerously-bypass-hook-trust');
      expect(overrides(args).some((arg) => arg.startsWith('bypass_hook_trust'))).toBe(false);
    }
  });
});

describe('ask first', () => {
  it('passes the sandbox and on-request', () => {
    expect(codexAskFirstArgs({ kind: 'sandbox', sandboxMode: 'read-only', approvalPolicy: 'on-request' }))
      .toEqual(['--sandbox', 'read-only', '--ask-for-approval', 'on-request']);
  });

  it('keeps the writing sandbox off the network, as the command typed after a plan approval does', () => {
    expect(codexAskFirstArgs({ kind: 'sandbox', sandboxMode: 'workspace-write', approvalPolicy: 'on-request' }))
      .toEqual(['--sandbox', 'workspace-write', '-c', 'sandbox_workspace_write.network_access=false', '--ask-for-approval', 'on-request']);
  });

  it('passes the profile when the user’s config uses default_permissions', () => {
    expect(codexAskFirstArgs({ kind: 'profile', defaultPermissions: ':workspace', approvalPolicy: 'on-request' }))
      .toEqual(['-c', 'default_permissions=":workspace"', '--ask-for-approval', 'on-request']);
  });

  /* As codex-screens.json's permissions recordings typed it. */
  it('names the command that moves a running Codex to a setting, in the setting’s form, closed by a space', () => {
    expect(codexPermissionsCommand({ kind: 'sandbox', sandboxMode: 'workspace-write', approvalPolicy: 'on-request' }))
      .toBe('/permissions :workspace --approval-policy=on-request --reviewer=user ');
    expect(codexPermissionsCommand({ kind: 'own_profile', profile: 'my-ws', approvalPolicy: 'on-request' }))
      .toBe('/permissions my-ws --approval-policy=on-request --reviewer=user ');
    expect(codexAskFirstArgs({ kind: 'own_profile', profile: 'my-ws', approvalPolicy: 'on-request' }))
      .toEqual(['-c', 'default_permissions="my-ws"', '--ask-for-approval', 'on-request']);
    expect(codexPermissionsCommand({ kind: 'profile', defaultPermissions: ':workspace', approvalPolicy: 'on-request' }))
      .toBe('/permissions :workspace --approval-policy=on-request --reviewer=user ');
  });

  it('passes on-request alone where Cowork recommends no setting', () => {
    expect(codexAskFirstArgs(null)).toEqual(['--ask-for-approval', 'on-request']);
  });

  it('puts the flags before the overrides', () => {
    const args = launchArgs({ extraDirs: [], askFirst: ['--sandbox', 'read-only', '--ask-for-approval', 'on-request'] });
    expect(args.slice(4, 10)).toEqual(['--sandbox', 'read-only', '--ask-for-approval', 'on-request', '-c', 'approvals_reviewer="user"']);
  });
});

describe('a Codex resume', () => {
  const ID = '019a8c3e-7b2f-7d10-9c4e-2f1a6b8d0e31';
  const session = { accountHome: HOME, sessionFolder: FOLDER, askServers: [], apps: [], telemetry: { choice: 'user_exporter' as const }, extraDirs: [], extraFolders: [], ownRoots: null, folderProfile: null, askFirst: [] };

  const hasEffort = (args: readonly string[]) => overrides(args).some((arg) => arg.startsWith('model_reasoning_effort='));

  /* Codex 0.173.0 restores the conversation's saved model and effort, which
     the user may have changed with /model since the go, only when the resume
     passes no -m and no -c model, model_provider or model_reasoning_effort. */
  it.each([
    ['no model', null],
    ['the agent’s current model', 'gpt-6-luna'],
  ])('runs codex resume <id> with the other overrides, and no -m, effort or start line, whatever the go’s effort, given %s', (_case, model) => {
    const result = buildCodexResumeArgs({ ...session, harnessSessionId: ID, resumeEffort: 'ultra', model });
    if (!result.ok) throw new Error('refused');
    expect(result.args[0]).toBe('resume');
    expect(result.args).not.toContain('-m');
    expect(result.args).not.toContain('--');
    expect(result.args.at(-1)).toBe(ID);
    expect(result.args.at(-2)).toBe('--no-daemon');
    expect(value(result.args, 'mcp_servers.cowork.args')).toEqual([FOLDER]);
    expect(result.args).toContain(codexSessionArg(FOLDER));
    expect(hasEffort(result.args)).toBe(false);
    expect(overrides(result.args).filter((arg) => /^model(_provider)?=/.test(arg))).toEqual([]);
  });

  it("passes a tray reopen's working folder with -C just before the id, and throws on one that is not absolute", () => {
    const plain = buildCodexResumeArgs({ ...session, harnessSessionId: ID, resumeEffort: null, model: null });
    const reopened = buildCodexResumeArgs({ ...session, harnessSessionId: ID, resumeEffort: null, model: null, cwd: '/Users/me/wt/one' });
    if (!plain.ok || !reopened.ok) throw new Error('refused');
    expect(reopened.args).toEqual([...plain.args.slice(0, -1), '-C', '/Users/me/wt/one', ID]);
    for (const cwd of ['wt/one', '/Users/me/\0wt']) {
      expect(() => buildCodexResumeArgs({ ...session, harnessSessionId: ID, resumeEffort: null, model: null, cwd })).toThrow();
    }
  });

  it("passes a tray reopen's prompt after --, behind the id, so a prompt that looks like a flag stays the prompt", () => {
    const plain = buildCodexResumeArgs({ ...session, harnessSessionId: ID, resumeEffort: null, model: null, cwd: '/Users/me/wt/one' });
    if (!plain.ok) throw new Error('refused');
    for (const prompt of ['ts_1: fix the clock', '--last', '-c model="x"']) {
      const reopened = buildCodexResumeArgs({ ...session, harnessSessionId: ID, resumeEffort: null, model: null, cwd: '/Users/me/wt/one', prompt });
      if (!reopened.ok) throw new Error('refused');
      expect(reopened.args).toEqual([...plain.args.slice(0, -1), '--', ID, prompt]);
    }
    expect(() => buildCodexResumeArgs({ ...session, harnessSessionId: null, resumeEffort: null, model: null, prompt: 'ts_1: notes' })).toThrow();
  });

  /* Codex's TUI runs a prompt that starts with `!` as a shell command, as
     it does a start line. */
  it.each(['', '  ', 'notes\0', '!ls', '  !ls', 'ts_1: \uD800'])('refuses the tray reopen prompt %j as a start line', (prompt) => {
    expect(buildCodexResumeArgs({ ...session, harnessSessionId: ID, resumeEffort: null, model: null, cwd: '/Users/me/wt/one', prompt }))
      .toEqual({ ok: false, refused: 'start_line' });
  });

  /* macOS caps a process's arguments and environment together at 1 MiB, so
     a prompt is measured in UTF-8 bytes, not code points. */
  it('refuses a tray reopen prompt over TRAY_CODEX_TAB_PROMPT_MAX_BYTES of UTF-8, and takes one at the limit', () => {
    const reopen = (prompt: string) => buildCodexResumeArgs({
      ...session, harnessSessionId: ID, resumeEffort: null, model: null, cwd: '/Users/me/wt/one', prompt,
    });
    expect(reopen(`ts_1: ${'注'.repeat(300_000)}`)).toEqual({ ok: false, refused: 'start_line' });
    const atLimit = `ts_1: ${'a'.repeat(TRAY_CODEX_TAB_PROMPT_MAX_BYTES - 'ts_1: '.length)}`;
    expect(reopen(atLimit).ok).toBe(true);
    expect(reopen(`${atLimit}a`)).toEqual({ ok: false, refused: 'start_line' });
    /* A three-byte character that ends past the limit is refused too. */
    expect(reopen(`${atLimit.slice(0, -1)}注`)).toEqual({ ok: false, refused: 'start_line' });
  });

  it.each(['--last', '-c', 'gpt 6', ''])('refuses the model %j on a resume that would pass it, which could read as a flag or split', (model) => {
    expect(buildCodexResumeArgs({ ...session, harnessSessionId: null, resumeEffort: 'medium', model })).toEqual({ ok: false, refused: 'model' });
  });

  /* A model that never reaches the arguments can't read as a flag, so it
     doesn't stop the resume. */
  it.each([[ID, 'medium'], [ID, null], [null, null]] as const)('passes no -m and refuses nothing for the model "--last" on a resume with the id %j and the effort %j', (harnessSessionId, resumeEffort) => {
    const result = buildCodexResumeArgs({ ...session, harnessSessionId, resumeEffort, model: '--last' });
    if (!result.ok) throw new Error('refused');
    expect(result.args).not.toContain('-m');
    expect(result.args).not.toContain('--last');
  });

  /* An effort alone would resume on the user's configured model, so the
     agent's current model goes beside it. */
  it('runs bare codex resume, for Codex’s picker, with no id, the go’s effort and the agent’s current model beside it', () => {
    const result = buildCodexResumeArgs({ ...session, harnessSessionId: null, resumeEffort: 'medium', model: 'gpt-6-luna' });
    if (!result.ok) throw new Error('refused');
    expect(result.args.slice(0, 5)).toEqual(['resume', '-m', 'gpt-6-luna', '-c', 'model_reasoning_effort="medium"']);
    expect(result.args.at(-1)).toBe('--no-daemon');
  });

  it('passes the picker’s effort alone when the sidecar names no model', () => {
    const result = buildCodexResumeArgs({ ...session, harnessSessionId: null, resumeEffort: 'medium', model: null });
    if (!result.ok) throw new Error('refused');
    expect(result.args.slice(0, 3)).toEqual(['resume', '-c', 'model_reasoning_effort="medium"']);
    expect(result.args).not.toContain('-m');
  });

  /* With no effort to pass, the resume passes no -m either, so Codex
     restores the saved model and effort of the conversation the user picks. */
  it.each([null, 'gpt-6-luna'])('passes no -m and no effort through Codex’s picker while the row holds no effort, given the model %j', (model) => {
    const result = buildCodexResumeArgs({ ...session, harnessSessionId: null, resumeEffort: null, model });
    if (!result.ok) throw new Error('refused');
    expect(result.args).not.toContain('-m');
    expect(hasEffort(result.args)).toBe(false);
  });

  it('sends every ask to the user, for every app, link and tool, and makes them ask, with an id and without', () => {
    const apps = [{ id: 'connector_lin', tools: ['create_issue'], links: ['ws1'] }];
    for (const harnessSessionId of [ID, null]) {
      const result = buildCodexResumeArgs({ ...session, apps, harnessSessionId, resumeEffort: null, model: null });
      if (!result.ok) throw new Error('refused');
      for (const key of [
        'approvals_reviewer', 'apps._default.approvals_reviewer', 'apps.connector_lin.approvals_reviewer',
        'apps.connector_lin.links.ws1.approvals_reviewer', 'apps.connector_lin.tools.create_issue.approvals_reviewer',
      ]) expect(effective(result.args, key.split('.'))).toBe('user');
      for (const key of [
        'apps._default.default_tools_approval_mode', 'apps.connector_lin.default_tools_approval_mode',
        'apps.connector_lin.links.ws1.default_tools_approval_mode', 'apps.connector_lin.tools.create_issue.approval_mode',
      ]) expect(effective(result.args, key.split('.'))).toBe('prompt');
    }
  });

  it('gives the hooks bridge the session folder in its own environment, with an id and without', () => {
    for (const harnessSessionId of [ID, null]) {
      const result = buildCodexResumeArgs({ ...session, harnessSessionId, resumeEffort: null, model: null });
      if (!result.ok) throw new Error('refused');
      expect(effective(result.args, ['mcp_servers', 'cowork_hooks', 'env'])).toEqual({ COWORK_SESSION_FOLDER: FOLDER });
      expect(value(result.args, 'mcp_servers.cowork_hooks.args')).toEqual(['hooks']);
    }
  });

  it('throws on an id that is not a lowercase UUID', () => {
    expect(() => buildCodexResumeArgs({ ...session, harnessSessionId: '--last', resumeEffort: null, model: null })).toThrow();
  });

  it('passes a project-only server’s transport before its prompts, with an id and without', () => {
    const askServers = [{ name: 'linear', tools: [], scope: { kind: 'config' as const }, transport: { key: 'command' as const, value: './linear-mcp' } }];
    for (const harnessSessionId of [ID, null]) {
      const result = buildCodexResumeArgs({ ...session, askServers, harnessSessionId, resumeEffort: null, model: null });
      if (!result.ok) throw new Error('refused');
      const all = overrides(result.args);
      expect(all.indexOf('mcp_servers.linear.command="./linear-mcp"') + 1).toBe(all.indexOf('mcp_servers.linear.default_tools_approval_mode="prompt"'));
    }
  });
});

describe('the trust step', () => {
  const ASK_FIRST = ['--sandbox', 'read-only', '--ask-for-approval', 'on-request'];
  const trust = {
    accountHome: HOME, askServers: [{ name: 'linear', tools: ['get_issue'], scope: { kind: 'config' as const } }], apps: [], askFirst: ASK_FIRST,
  };

  it('passes the ask-first flags, the Linear, GitHub and app prompts, the hooks server, the hook definitions and --no-daemon', () => {
    const args = codexTrustArgs(trust);
    expect(args.slice(0, 4)).toEqual(ASK_FIRST);
    expect(args.at(-1)).toBe('--no-daemon');
    expect(args).not.toContain('--');
    expect(overrides(args).filter((arg) => !arg.startsWith('hooks.'))).toEqual([
      'mcp_servers.linear.default_tools_approval_mode="prompt"', 'mcp_servers.linear.tools={"get_issue"={approval_mode="prompt"}}',
      'apps._default.default_tools_approval_mode="prompt"',
      'mcp_servers.cowork_hooks.enabled=true',
      `mcp_servers.cowork_hooks.command="${HOME}/bin/cowork-mcp"`,
      'mcp_servers.cowork_hooks.args=["hooks"]',
      'mcp_servers.cowork_hooks.omit_tools_from=["direct","deferred","code_mode"]',
    ]);
    expect(overrides(args).filter((arg) => arg.startsWith('hooks.'))).toHaveLength(CODEX_HOOK_EVENTS.length + 1);
  });

  it('passes a project-only server’s transport before its prompts', () => {
    const args = codexTrustArgs({ ...trust, askServers: [{ ...trust.askServers[0], transport: { key: 'url', value: 'https://mcp.linear.app/mcp' } }] });
    expect(overrides(args).filter((arg) => arg.startsWith('mcp_servers.linear.'))).toEqual([
      'mcp_servers.linear.url="https://mcp.linear.app/mcp"',
      'mcp_servers.linear.default_tools_approval_mode="prompt"', 'mcp_servers.linear.tools={"get_issue"={approval_mode="prompt"}}',
    ]);
  });

  it('passes no Cowork tools server, session folder, token or reviewer pin, the session’s or an app’s', () => {
    const args = codexTrustArgs({ ...trust, apps: [{ id: 'gmail', tools: ['send_email'], links: ['work'] }] });
    const keys = overrides(args).map((arg) => arg.slice(0, arg.indexOf('=')));
    expect(keys.filter((key) => key.startsWith('mcp_servers.cowork.') || key.startsWith('shell_environment_policy.')
      || key.startsWith('otel.') || key.endsWith('approvals_reviewer'))).toEqual([]);
    expect(args.join('\n')).not.toContain(FOLDER);
    expect(effective(args, ['apps', 'gmail', 'tools'])).toEqual({ send_email: { approval_mode: 'prompt' } });
    expect(value(args, 'apps.gmail.links.work.default_tools_approval_mode')).toBe('prompt');
  });

  /* `env` is launch-only: a launch and a resume name the session's folder
     there, and the trust step has no session, so its bridge answers each ask
     with no decision. Every other key is the same in both. */
  it('defines the cowork_hooks server its PermissionRequest hook calls as a launch does, less the launch-only session folder', () => {
    const args = codexTrustArgs(trust);
    const launch = launchArgs();
    const shared = ['enabled', 'command', 'args', 'omit_tools_from'];
    const launchOnly = ['env'];
    const server = (all: readonly string[]) => effective(all, ['mcp_servers', 'cowork_hooks']) as Record<string, unknown>;
    expect(Object.keys(server(args))).toEqual(shared);
    expect(Object.keys(server(launch))).toEqual([...shared, ...launchOnly]);
    for (const key of shared) expect(server(args)[key]).toEqual(server(launch)[key]);
    const hook = value(args, 'hooks.PermissionRequest') as { hooks: { server: string }[] }[];
    expect(hook[0].hooks[0].server).toBe('cowork_hooks');
  });

  /* Codex keeps its trust on the hook definitions, so a launch and a resume
     pass the very ones the trust step showed it. */
  it('gives a launch and a resume the trust step’s hook definitions, byte for byte', () => {
    const hooks = (all: readonly string[]) => overrides(all).filter((arg) => arg.startsWith('hooks.'));
    const resumed = buildCodexResumeArgs({ ...input(), harnessSessionId: null, resumeEffort: null });
    if (!resumed.ok) throw new Error(`refused: ${resumed.refused}`);
    const setup = hooks(codexTrustArgs(trust));
    expect(setup).toHaveLength(CODEX_HOOK_EVENTS.length + 1);
    expect(hooks(launchArgs())).toEqual(setup);
    expect(hooks(resumed.args)).toEqual(setup);
  });

  it('keeps the hook definitions, and so the trust Codex keeps for them, whatever overrides come before them', () => {
    const hooks = [...codexHookDefinitions(HOME), '--no-daemon'];
    const server = [
      '-c', 'mcp_servers.cowork_hooks.enabled=true',
      '-c', `mcp_servers.cowork_hooks.command="${HOME}/bin/cowork-mcp"`,
      '-c', 'mcp_servers.cowork_hooks.args=["hooks"]',
      '-c', 'mcp_servers.cowork_hooks.omit_tools_from=["direct","deferred","code_mode"]',
    ];
    expect(codexTrustArgs({ accountHome: HOME, askServers: [], apps: [], askFirst: [] }))
      .toEqual(['-c', 'apps._default.default_tools_approval_mode="prompt"', ...server, ...hooks]);
    expect(codexTrustArgs(trust).slice(-hooks.length)).toEqual(hooks);
  });

  it('uses the same SessionStart handler for setup, launch, and resume alongside the user’s developer instructions', () => {
    const resumed = buildCodexResumeArgs({ ...input(), harnessSessionId: null, resumeEffort: null });
    if (!resumed.ok) throw new Error(`refused: ${resumed.refused}`);
    const setup = codexTrustArgs(trust);
    for (const args of [setup, launchArgs(), resumed.args]) {
      expect(value(args, 'developer_instructions')).toBeUndefined();
      expect(value(args, 'hooks.SessionStart')).toEqual(value(setup, 'hooks.SessionStart'));
    }
  });
});

describe('codexUrlMayHoldSecret', () => {
  it.each([
    'https://me@mcp.linear.app/mcp', 'https://me:pw@mcp.linear.app/mcp', 'https://mcp.linear.app/mcp?x=1', 'https://mcp.linear.app/mcp?',
    'https://mcp.linear.app/mcp#frag', 'https://mcp.linear.app/mcp#', 'mcp.linear.app@evil/mcp', 'me@mcp.linear.app',
    /* Codex parses a url by the WHATWG rules, which skip extra slashes, read
       a backslash as a slash and drop a tab, so each of these has a user name. */
    'https:///u:p@mcp.linear.app/mcp', 'https:////u@mcp.linear.app/mcp', 'https://\\/u:p@mcp.linear.app/mcp', 'HTTPS:///u@mcp.linear.app/mcp',
    'https://u\t:p@mcp.linear.app/mcp',
  ])('takes %s as one that may', (url) => {
    expect(codexUrlMayHoldSecret(url)).toBe(true);
  });

  it.each(['https://mcp.linear.app/mcp', 'http://127.0.0.1:8080/mcp', 'https://mcp.linear.app/@team/mcp', 'https://api.githubcopilot.com/mcp/'])(
    'takes %s as one that may not', (url) => {
      expect(codexUrlMayHoldSecret(url)).toBe(false);
    },
  );

  /* Each key holds 16 characters past its prefix, with a digit among them,
     and no run of letters and digits long enough to count alone. One a
     character shorter, or one with no digit, is a name. */
  it.each(['lin_api_', 'lin_oauth_', 'ghp_', 'gho_', 'ghu_', 'ghs_', 'ghr_', 'github_pat_', 'sk-', 'xoxb-', 'xoxp-', 'glpat-'])(
    'takes a path part that starts with %s and a key as one that may', (prefix) => {
      expect(codexUrlMayHoldSecret(`https://mcp.example.test/${prefix}k7Q2-xW9p_L4mN-8/mcp`)).toBe(true);
      expect(codexUrlMayHoldSecret(`https://mcp.example.test/mcp/${prefix}k7Q2-xW9p_L4mN-8`)).toBe(true);
      expect(codexUrlMayHoldSecret(`https://mcp.example.test/${prefix}k7Q2-xW9p_L4mN-/mcp`)).toBe(false);
      expect(codexUrlMayHoldSecret(`https://mcp.example.test/${prefix}proxy-for-the-servers/mcp`)).toBe(false);
    },
  );

  it('takes a path part that holds a run of 20 or more letters and digits with both among them as one that may, and no other', () => {
    expect(codexUrlMayHoldSecret('https://mcp.example.test/mcp/k7Q2xW9pL4mN8vR3tY6z')).toBe(true);
    expect(codexUrlMayHoldSecret('https://mcp.example.test/abcdefghij0123456789/mcp')).toBe(true);
    expect(codexUrlMayHoldSecret('https://mcp.example.test/token;abcdefghij0123456789/mcp')).toBe(true);
    expect(codexUrlMayHoldSecret('https://mcp.example.test/abcdefghi0123456789/mcp')).toBe(false);
    expect(codexUrlMayHoldSecret('https://mcp.example.test/organizations-and-teams/mcp')).toBe(false);
    expect(codexUrlMayHoldSecret('https://mcp.example.test/12345678901234567890123/mcp')).toBe(false);
    expect(codexUrlMayHoldSecret('https://mcp.example.test/abcdefghijklmnopqrstuvwxyz/mcp')).toBe(false);
  });

  it.each([
    'https://mcp.example.test/linear-mcp-server-v2/sse', 'https://mcp.example.test/api/github-enterprise-2024/mcp',
    'https://mcp.example.test/sk-proxy/mcp', 'https://mcp.example.test/linear_mcp_server_v2/sse', 'https://mcp.example.test/v2025-06-18/mcp',
    'https://mcp.example.test/workspaces/123e4567-e89b-12d3-a456-426614174000/mcp', 'https://mcp.example.test/mcp/x/repos/readonly',
  ])('takes the named path of %s as one that may not', (url) => {
    expect(codexUrlMayHoldSecret(url)).toBe(false);
  });

  it('decodes each path part before it looks for a key, and reads a part that doesn’t decode as written', () => {
    expect(codexUrlMayHoldSecret('https://mcp.example.test/lin%5Fapi%5Fk7Q2xW9pL4mN8vR3/mcp')).toBe(true);
    expect(codexUrlMayHoldSecret('https://mcp.example.test/%67%68%70_k7Q2xW9pL4mN8vR3')).toBe(true);
    /* Escaped, `abcdefg` has 21 characters with digits among them; decoded, it has 7 letters. */
    expect(codexUrlMayHoldSecret('https://mcp.example.test/%61%62%63%64%65%66%67/mcp')).toBe(false);
    expect(codexUrlMayHoldSecret('https://mcp.example.test/ghp_k7Q2xW9pL4mN8vR3%zz')).toBe(true);
    expect(codexUrlMayHoldSecret('https://mcp.example.test/100%zz/mcp')).toBe(false);
    /* The WHATWG rules read a backslash as a slash, so this path part is `ghp_k7Q2xW9pL4mN8vR3`. */
    expect(codexUrlMayHoldSecret('https://mcp.example.test\\ghp_k7Q2xW9pL4mN8vR3')).toBe(true);
  });

  /* The parse drops a dot segment with the part before it, so the parsed path
     is /mcp or /sse, while Codex's arguments hold the url as written. */
  it.each([
    'https://mcp.linear.app/lin_api_k7Q2xW9pL4mN8vR3tY6zA1b2/../mcp', 'https://mcp.linear.app/lin_api_k7Q2xW9pL4mN8vR3tY6zA1b2/%2e%2E/mcp',
    'https://mcp.linear.app/mcp/lin_api_k7Q2xW9pL4mN8vR3tY6zA1b2/..', 'https://mcp.linear.app/lin_api_k7Q2xW9pL4mN8vR3tY6zA1b2/.%2E/mcp',
    'https://mcp.linear.app/k7Q2xW9pL4mN8vR3tY6zA1b2/../sse', 'https://mcp.linear.app/lin_api_k7Q2xW9pL4mN8vR3tY6zA1b2/.\t./mcp',
    'https://mcp.linear.app/lin_api_k7Q2xW9pL4mN8vR3tY6zA1b2\\..\\mcp',
  ])('takes %s, whose dot segment hides a key from the parsed path, as one that may', (url) => {
    expect(new URL(url).pathname).not.toContain('k7Q2');
    expect(codexUrlMayHoldSecret(url)).toBe(true);
  });

  it('takes a dot segment with no key as one that may not', () => {
    expect(codexUrlMayHoldSecret('https://mcp.example.test/api/../mcp')).toBe(false);
    expect(codexUrlMayHoldSecret('https://mcp.example.test/./mcp')).toBe(false);
  });

  it('counts any @ of a url that isn’t http or https, whose path the WHATWG rules keep opaque', () => {
    expect(new URL('foo:user:s3cr3t@mcp.example.test/mcp').username).toBe('');
    expect(codexUrlMayHoldSecret('foo:user:s3cr3t@mcp.example.test/mcp')).toBe(true);
    expect(codexUrlMayHoldSecret('foo:mcp.example.test/ghp_k7Q2xW9pL4mN8vR3')).toBe(true);
    expect(codexUrlMayHoldSecret('foo:mcp.example.test\\ghp_k7Q2xW9pL4mN8vR3')).toBe(true);
    expect(codexUrlMayHoldSecret('ws://mcp.example.test/mcp')).toBe(false);
  });

  it('checks each piece between the slashes of a url the WHATWG rules refuse', () => {
    expect(codexUrlMayHoldSecret('https://mcp example.test/ghp_k7Q2xW9pL4mN8vR3')).toBe(true);
    expect(codexUrlMayHoldSecret('https://mcp example.test/ghp_x1')).toBe(false);
    expect(codexUrlMayHoldSecret('https://mcp example.test/mcp')).toBe(false);
  });

  /* A backslash splits the pieces as a slash does, so the last piece is
     `ghp_k7Q2xW9pL4mN8vR3`. Read whole, the piece starts with no prefix,
     and its longest run of letters and digits is 16 characters. */
  it('splits a url the WHATWG rules refuse at a backslash too', () => {
    expect(() => new URL('https://mcp example.test\\ghp_k7Q2xW9pL4mN8vR3')).toThrow();
    expect(codexUrlMayHoldSecret('https://mcp example.test\\ghp_k7Q2xW9pL4mN8vR3')).toBe(true);
    expect(codexUrlMayHoldSecret('https://mcp example.test\\mcp')).toBe(false);
  });
});

describe('tomlString', () => {
  it.each(['plain', 'a "quote" and \\ back', 'tab\tand\nnewline\u007f', 'emoji 😀'])('round-trips %j through TOML', (text) => {
    expect((parseToml(`v = ${tomlString(text)}`) as { v: string }).v).toBe(text);
  });

  it('throws on a lone surrogate', () => {
    expect(() => tomlString('\ud800')).toThrow();
  });
});
