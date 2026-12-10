import { describe, expect, it } from 'vitest';
import { parse as parseToml } from 'smol-toml';

import {
  buildCodexArgs,
  buildCodexResumeArgs,
  CODEX_HOOK_EVENTS,
  CODEX_TOKEN_ENV_NAMES,
  codexAskFirstArgs,
  codexHookDefinitions,
  codexUrlMayHoldSecret,
  codexHookFingerprint,
  codexSessionArg,
  codexTrustArgs,
  tomlString,
  type CodexLaunchInput,
} from './codex-args';
import type { CodexAskServer } from './codex-config';
import { RESERVED_PORT_NAMES } from '../../shared/factory-worktree';

const HOME = '/Users/me/.cowork-factory/accounts/a1';
const FOLDER = `${HOME}/factory/sessions/3b2f6a9e-1c44-4d5e-9e8a-000000000001`;
const TOKEN = 't'.repeat(43);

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
    expect(args.slice(-5)).toEqual(['--add-dir', '/Users/me/.cowork/worktrees/wt_2', '--no-daemon', '--', 'Start work item 12.']);
  });

  it("passes the Project's extra folders with --add-dir after the worktrees, on a launch and a resume", () => {
    const extraFolders = ['/Users/me/factory-notes', '/Users/me/factory prompts'];
    const added = [
      '--add-dir', '/Users/me/.cowork/worktrees/wt_2', '--add-dir', '/Users/me/factory-notes', '--add-dir', '/Users/me/factory prompts',
      '--no-daemon',
    ];
    expect(launchArgs({ extraFolders }).slice(-9)).toEqual([...added, '--', 'Start work item 12.']);
    const resumed = buildCodexResumeArgs({ ...input({ extraFolders }), harnessSessionId: null, resumeEffort: null });
    expect(resumed.ok && resumed.args.slice(-7)).toEqual(added);
    for (const folder of ['factory-notes', '/Users/me/no\0tes']) {
      expect(() => buildCodexArgs(input({ extraFolders: [folder] }))).toThrow('Each --add-dir must be an absolute path');
    }
  });

  it('gives the cowork server the session folder, a 600-second timeout and approves all but its writes', () => {
    const args = launchArgs();
    expect(value(args, 'mcp_servers.cowork.command')).toBe(`${HOME}/bin/cowork-mcp`);
    expect(value(args, 'mcp_servers.cowork.args')).toEqual([FOLDER]);
    /* The stale-process guard finds a leftover codex by this exact text. */
    expect(codexSessionArg(FOLDER)).toBe(`mcp_servers.cowork.args=["${FOLDER}"]`);
    expect(args).toContain(codexSessionArg(FOLDER));
    expect(value(args, 'mcp_servers.cowork.tool_timeout_sec')).toBe(600);
    expect(value(args, 'mcp_servers.cowork.default_tools_approval_mode')).toBe('approve');
    expect(value(args, 'mcp_servers.cowork.tools.pr_create_draft.approval_mode')).toBe('prompt');
    expect(value(args, 'mcp_servers.cowork.tools.linear_issue_create.approval_mode')).toBe('prompt');
  });

  it('makes every tool of each Linear and GitHub server ask, and each tool its table names', () => {
    const args = launchArgs();
    expect(value(args, 'mcp_servers.linear.default_tools_approval_mode')).toBe('prompt');
    expect(value(args, 'mcp_servers.linear.tools.create_comment.approval_mode')).toBe('prompt');
    expect(value(args, 'mcp_servers.linear.tools.get_issue.approval_mode')).toBe('prompt');
    expect(value(args, 'mcp_servers.github.default_tools_approval_mode')).toBe('prompt');
  });

  it('sends every ask to the user rather than a reviewer agent, for every app, link and tool too', () => {
    const args = launchArgs();
    expect(value(args, 'approvals_reviewer')).toBe('user');
    expect(overrides(args).filter((arg) => arg.includes('.approvals_reviewer='))).toEqual([
      'apps._default.approvals_reviewer="user"',
      'apps.gmail.approvals_reviewer="user"',
      'apps.gmail.links.work.approvals_reviewer="user"',
      'apps.gmail.tools.send_email.approvals_reviewer="user"',
    ]);
    expect(overrides(launchArgs({ apps: [] })).filter((arg) => arg.includes('approvals_reviewer='))).toEqual([
      'approvals_reviewer="user"', 'apps._default.approvals_reviewer="user"',
    ]);
  });

  it('passes the hooks bridge with no folder, hidden from the model', () => {
    const args = launchArgs();
    expect(value(args, 'mcp_servers.cowork_hooks.command')).toBe(`${HOME}/bin/cowork-mcp`);
    expect(value(args, 'mcp_servers.cowork_hooks.args')).toEqual(['hooks']);
    expect(value(args, 'mcp_servers.cowork_hooks.omit_tools_from')).toEqual(['direct', 'deferred', 'code_mode']);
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

  it('passes the hook definitions, one per event, and the PermissionRequest bridge hook', () => {
    const args = launchArgs();
    for (const event of CODEX_HOOK_EVENTS) {
      const groups = value(args, `hooks.${event}`) as Array<{ matcher?: string; hooks: Array<{ type: string; command: string; timeout: number }> }>;
      expect(groups).toHaveLength(1);
      expect(groups[0].hooks).toEqual([{ type: 'command', command: `'${HOME}/bin/cowork-hook' codex`, timeout: 3 }]);
      expect(groups[0].matcher).toBe(event === 'PreToolUse' ? 'request_user_input' : undefined);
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
    expect(value(args, 'mcp_servers.@linear/mcp.tools.save_issue.approval_mode')).toBe('prompt');
    expect(value(args, 'mcp_servers.github:work.default_tools_approval_mode')).toBe('prompt');
    expect(value(args, 'mcp_servers.org/github-mcp.default_tools_approval_mode')).toBe('prompt');
  });

  it('throws on a server, tool, plugin or app name Codex would split on a dot', () => {
    expect(() => buildCodexArgs(input({ askServers: [{ name: 'my.linear', tools: [], scope: { kind: 'config' } }] }))).toThrow();
    expect(() => buildCodexArgs(input({ askServers: [{ name: 'linear', tools: ['issues.list'], scope: { kind: 'config' } }] }))).toThrow();
    expect(() => buildCodexArgs(input({ askServers: [{ name: 'linear', tools: [], scope: { kind: 'plugin', plugin: 'v1.2@acme' } }] }))).toThrow();
    expect(() => buildCodexArgs(input({ apps: [{ id: 'mail.app', tools: [], links: [] }] }))).toThrow();
    expect(() => buildCodexArgs(input({ apps: [{ id: 'gmail', tools: [], links: ['acme.work'] }] }))).toThrow();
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
      'mcp_servers.linear.tools.save_issue.approval_mode="prompt"',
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
      expect(() => buildCodexResumeArgs({ ...input({ askServers }), harnessSessionId: null, resumeEffort: null })).toThrow();
      expect(() => codexTrustArgs({ accountHome: HOME, askServers, apps: [], askFirst: [] })).toThrow();
    }
  });

  it('makes a plugin’s Linear or GitHub server ask under its plugin’s table', () => {
    const args = launchArgs({ askServers: [{ name: 'linear', tools: ['save_issue'], scope: { kind: 'plugin', plugin: 'tracker@acme' } }] });
    expect(value(args, 'plugins.tracker@acme.mcp_servers.linear.default_tools_approval_mode')).toBe('prompt');
    expect(value(args, 'plugins.tracker@acme.mcp_servers.linear.tools.save_issue.approval_mode')).toBe('prompt');
    expect(value(args, 'mcp_servers.linear.default_tools_approval_mode')).toBeUndefined();
  });

  it('makes every ChatGPT app ask, the ones the config read names and each link and tool it names', () => {
    const args = launchArgs();
    expect(value(args, 'apps._default.default_tools_approval_mode')).toBe('prompt');
    expect(value(args, 'apps.gmail.default_tools_approval_mode')).toBe('prompt');
    expect(value(args, 'apps.gmail.tools.send_email.approval_mode')).toBe('prompt');
    expect(value(args, 'apps.gmail.links.work.default_tools_approval_mode')).toBe('prompt');
    expect(overrides(args).some((arg) => arg.startsWith('features.apps'))).toBe(false);
    expect(value(launchArgs({ apps: [] }), 'apps._default.default_tools_approval_mode')).toBe('prompt');
  });

  it('keeps Cowork’s two servers on', () => {
    const args = launchArgs();
    expect(value(args, 'mcp_servers.cowork.enabled')).toBe(true);
    expect(value(args, 'mcp_servers.cowork_hooks.enabled')).toBe(true);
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

  it('passes the profile when the user’s config uses default_permissions', () => {
    expect(codexAskFirstArgs({ kind: 'profile', defaultPermissions: ':workspace', approvalPolicy: 'on-request' }))
      .toEqual(['-c', 'default_permissions=":workspace"', '--ask-for-approval', 'on-request']);
  });

  it('passes on-request alone where Cowork recommends no setting', () => {
    expect(codexAskFirstArgs(null)).toEqual(['--ask-for-approval', 'on-request']);
  });

  it('puts the flags before the overrides', () => {
    const args = launchArgs({ askFirst: ['--sandbox', 'read-only', '--ask-for-approval', 'on-request'] });
    expect(args.slice(4, 10)).toEqual(['--sandbox', 'read-only', '--ask-for-approval', 'on-request', '-c', 'approvals_reviewer="user"']);
  });
});

describe('a Codex resume', () => {
  const ID = '019a8c3e-7b2f-7d10-9c4e-2f1a6b8d0e31';
  const session = { accountHome: HOME, sessionFolder: FOLDER, askServers: [], apps: [], telemetry: { choice: 'user_exporter' as const }, extraDirs: [], extraFolders: [], askFirst: [] };

  it('runs codex resume <id> with the other overrides, no -m and no start line', () => {
    const result = buildCodexResumeArgs({ ...session, harnessSessionId: ID, resumeEffort: null });
    if (!result.ok) throw new Error('refused');
    expect(result.args[0]).toBe('resume');
    expect(result.args).not.toContain('-m');
    expect(result.args).not.toContain('--');
    expect(result.args.at(-1)).toBe(ID);
    expect(result.args.at(-2)).toBe('--no-daemon');
    expect(value(result.args, 'mcp_servers.cowork.args')).toEqual([FOLDER]);
    expect(result.args).toContain(codexSessionArg(FOLDER));
    expect(overrides(result.args).some((arg) => arg.startsWith('model_reasoning_effort='))).toBe(false);
  });

  it('runs bare codex resume, for Codex’s picker, with no id', () => {
    const result = buildCodexResumeArgs({ ...session, harnessSessionId: null, resumeEffort: 'medium' });
    if (!result.ok) throw new Error('refused');
    expect(result.args[0]).toBe('resume');
    expect(result.args.at(-1)).toBe('--no-daemon');
    expect(value(result.args, 'model_reasoning_effort')).toBe('medium');
  });

  it('sends every ask to the user, for every app, link and tool, and makes them ask, with an id and without', () => {
    const apps = [{ id: 'connector_lin', tools: ['create_issue'], links: ['ws1'] }];
    for (const harnessSessionId of [ID, null]) {
      const result = buildCodexResumeArgs({ ...session, apps, harnessSessionId, resumeEffort: null });
      if (!result.ok) throw new Error('refused');
      for (const key of [
        'approvals_reviewer', 'apps._default.approvals_reviewer', 'apps.connector_lin.approvals_reviewer',
        'apps.connector_lin.links.ws1.approvals_reviewer', 'apps.connector_lin.tools.create_issue.approvals_reviewer',
      ]) expect(value(result.args, key)).toBe('user');
      for (const key of [
        'apps._default.default_tools_approval_mode', 'apps.connector_lin.default_tools_approval_mode',
        'apps.connector_lin.links.ws1.default_tools_approval_mode', 'apps.connector_lin.tools.create_issue.approval_mode',
      ]) expect(value(result.args, key)).toBe('prompt');
    }
  });

  it('throws on an id that is not a lowercase UUID', () => {
    expect(() => buildCodexResumeArgs({ ...session, harnessSessionId: '--last', resumeEffort: null })).toThrow();
  });

  it('passes a project-only server’s transport before its prompts, with an id and without', () => {
    const askServers = [{ name: 'linear', tools: [], scope: { kind: 'config' as const }, transport: { key: 'command' as const, value: './linear-mcp' } }];
    for (const harnessSessionId of [ID, null]) {
      const result = buildCodexResumeArgs({ ...session, askServers, harnessSessionId, resumeEffort: null });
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

  it('passes the ask-first flags, the Linear, GitHub and app prompts, the hook definitions and --no-daemon', () => {
    const args = codexTrustArgs(trust);
    expect(args.slice(0, 4)).toEqual(ASK_FIRST);
    expect(args.at(-1)).toBe('--no-daemon');
    expect(args).not.toContain('--');
    expect(overrides(args).filter((arg) => !arg.startsWith('hooks.'))).toEqual([
      'mcp_servers.linear.default_tools_approval_mode="prompt"', 'mcp_servers.linear.tools.get_issue.approval_mode="prompt"',
      'apps._default.default_tools_approval_mode="prompt"',
    ]);
    expect(overrides(args).filter((arg) => arg.startsWith('hooks.'))).toHaveLength(CODEX_HOOK_EVENTS.length + 1);
  });

  it('passes a project-only server’s transport before its prompts', () => {
    const args = codexTrustArgs({ ...trust, askServers: [{ ...trust.askServers[0], transport: { key: 'url', value: 'https://mcp.linear.app/mcp' } }] });
    expect(overrides(args).filter((arg) => arg.startsWith('mcp_servers.'))).toEqual([
      'mcp_servers.linear.url="https://mcp.linear.app/mcp"',
      'mcp_servers.linear.default_tools_approval_mode="prompt"', 'mcp_servers.linear.tools.get_issue.approval_mode="prompt"',
    ]);
  });

  it('passes no Cowork server, token or reviewer pin, the session’s or an app’s', () => {
    const args = codexTrustArgs({ ...trust, apps: [{ id: 'gmail', tools: ['send_email'], links: ['work'] }] });
    const keys = overrides(args).map((arg) => arg.slice(0, arg.indexOf('=')));
    expect(keys.filter((key) => key.startsWith('mcp_servers.cowork') || key.startsWith('shell_environment_policy.')
      || key.startsWith('otel.') || key.endsWith('approvals_reviewer'))).toEqual([]);
    expect(value(args, 'apps.gmail.links.work.default_tools_approval_mode')).toBe('prompt');
  });

  it('keeps the hook definitions, and so the fingerprint, whatever overrides come before them', () => {
    const hooks = [...codexHookDefinitions(HOME), '--no-daemon'];
    expect(codexTrustArgs({ accountHome: HOME, askServers: [], apps: [], askFirst: [] }))
      .toEqual(['-c', 'apps._default.default_tools_approval_mode="prompt"', ...hooks]);
    expect(codexTrustArgs(trust).slice(-hooks.length)).toEqual(hooks);
  });

  it('keeps the fingerprint for a Cowork home and changes it with the home', () => {
    expect(codexHookFingerprint(HOME)).toBe(codexHookFingerprint(HOME));
    expect(codexHookFingerprint(HOME)).not.toBe(codexHookFingerprint('/Users/me/.cowork/accounts/a2'));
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
});

describe('tomlString', () => {
  it.each(['plain', 'a "quote" and \\ back', 'tab\tand\nnewline\u007f', 'emoji 😀'])('round-trips %j through TOML', (text) => {
    expect((parseToml(`v = ${tomlString(text)}`) as { v: string }).v).toBe(text);
  });

  it('throws on a lone surrogate', () => {
    expect(() => tomlString('\ud800')).toThrow();
  });
});
