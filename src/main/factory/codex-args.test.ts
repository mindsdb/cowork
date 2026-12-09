import { describe, expect, it } from 'vitest';
import { parse as parseToml } from 'smol-toml';

import {
  buildCodexArgs,
  buildCodexResumeArgs,
  CODEX_HOOK_EVENTS,
  CODEX_TOKEN_ENV_NAMES,
  codexAskFirstArgs,
  codexHookDefinitions,
  codexHookFingerprint,
  codexTrustArgs,
  tomlString,
  type CodexLaunchInput,
} from './codex-args';
import { RESERVED_PORT_NAMES } from '../../shared/factory-worktree';

const HOME = '/Users/me/.cowork-factory/accounts/a1';
const FOLDER = `${HOME}/factory/sessions/3b2f6a9e-1c44-4d5e-9e8a-000000000001`;
const TOKEN = 't'.repeat(43);

function input(overrides: Partial<CodexLaunchInput> = {}): CodexLaunchInput {
  return {
    accountHome: HOME,
    sessionFolder: FOLDER,
    askServers: [{ name: 'linear', tools: ['create_comment', 'get_issue'] }, { name: 'github', tools: [] }],
    telemetry: { choice: 'cowork', sidecarPort: 47311, token: TOKEN },
    extraDirs: ['/Users/me/.cowork/worktrees/wt_2'],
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
    expect(at('mcp_servers.cowork.command')).toBeLessThan(at('mcp_servers.linear.default_tools_approval_mode'));
    expect(at('mcp_servers.linear.default_tools_approval_mode')).toBeLessThan(at('mcp_servers.cowork_hooks.command'));
    expect(at('mcp_servers.cowork_hooks.command')).toBeLessThan(at('shell_environment_policy.set.COWORK_SESSION_TOKEN'));
    expect(at('shell_environment_policy.set.COWORK_TELEMETRY_TOKEN')).toBeLessThan(at('otel.exporter'));
    expect(at('otel.tool_result.max_bytes')).toBeLessThan(at('hooks.SessionStart'));
    expect(args.slice(-5)).toEqual(['--add-dir', '/Users/me/.cowork/worktrees/wt_2', '--no-daemon', '--', 'Start work item 12.']);
  });

  it('gives the cowork server the session folder, a 600-second timeout and approves all but its writes', () => {
    const args = launchArgs();
    expect(value(args, 'mcp_servers.cowork.command')).toBe(`${HOME}/bin/cowork-mcp`);
    expect(value(args, 'mcp_servers.cowork.args')).toEqual([FOLDER]);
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
  ])('passes the start line %j as one argument after --', (startLine) => {
    const args = launchArgs({ startLine });
    expect(args.at(-2)).toBe('--');
    expect(args.at(-1)).toBe(startLine);
    expect(args.indexOf('--')).toBe(args.length - 2);
  });

  it.each(['', '   ', 'a\0b', 'lone \ud800'])('refuses the start line %j', (startLine) => {
    expect(buildCodexArgs(input({ startLine }))).toEqual({ ok: false, refused: 'start_line' });
  });

  it('refuses a model id outside the character check and an effort Codex lacks', () => {
    expect(buildCodexArgs(input({ model: '-c x' }))).toEqual({ ok: false, refused: 'model' });
    expect(buildCodexArgs(input({ effort: 'minimal' }))).toEqual({ ok: false, refused: 'effort' });
  });

  it('refuses a Linear or GitHub server or tool name Codex would split on a dot', () => {
    expect(() => buildCodexArgs(input({ askServers: [{ name: 'my.linear', tools: [] }] }))).toThrow();
    expect(() => buildCodexArgs(input({ askServers: [{ name: 'linear', tools: ['issues.list'] }] }))).toThrow();
  });

  it('never bypasses hook trust', () => {
    for (const args of [launchArgs(), codexTrustArgs(HOME)]) {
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
    expect(args.slice(4, 8)).toEqual(['--sandbox', 'read-only', '--ask-for-approval', 'on-request']);
  });
});

describe('a Codex resume', () => {
  const ID = '019a8c3e-7b2f-7d10-9c4e-2f1a6b8d0e31';
  const session = { accountHome: HOME, sessionFolder: FOLDER, askServers: [], telemetry: { choice: 'user_exporter' as const }, extraDirs: [], askFirst: [] };

  it('runs codex resume <id> with the other overrides, no -m and no start line', () => {
    const result = buildCodexResumeArgs({ ...session, harnessSessionId: ID, resumeEffort: null });
    if (!result.ok) throw new Error('refused');
    expect(result.args[0]).toBe('resume');
    expect(result.args).not.toContain('-m');
    expect(result.args).not.toContain('--');
    expect(result.args.at(-1)).toBe(ID);
    expect(result.args.at(-2)).toBe('--no-daemon');
    expect(value(result.args, 'mcp_servers.cowork.args')).toEqual([FOLDER]);
    expect(overrides(result.args).some((arg) => arg.startsWith('model_reasoning_effort='))).toBe(false);
  });

  it('runs bare codex resume, for Codex’s picker, with no id', () => {
    const result = buildCodexResumeArgs({ ...session, harnessSessionId: null, resumeEffort: 'medium' });
    if (!result.ok) throw new Error('refused');
    expect(result.args[0]).toBe('resume');
    expect(result.args.at(-1)).toBe('--no-daemon');
    expect(value(result.args, 'model_reasoning_effort')).toBe('medium');
  });

  it('throws on an id that is not a lowercase UUID', () => {
    expect(() => buildCodexResumeArgs({ ...session, harnessSessionId: '--last', resumeEffort: null })).toThrow();
  });
});

describe('the trust step', () => {
  it('passes only the hook definitions and --no-daemon', () => {
    const args = codexTrustArgs(HOME);
    expect(args.at(-1)).toBe('--no-daemon');
    expect(args).not.toContain('--');
    expect(overrides(args).every((arg) => arg.startsWith('hooks.'))).toBe(true);
    expect(overrides(args)).toHaveLength(CODEX_HOOK_EVENTS.length + 1);
  });

  it('keeps the fingerprint for a Cowork home and changes it with the home', () => {
    expect(codexHookFingerprint(HOME)).toBe(codexHookFingerprint(HOME));
    expect(codexHookFingerprint(HOME)).not.toBe(codexHookFingerprint('/Users/me/.cowork/accounts/a2'));
    expect(codexHookDefinitions(HOME)).toEqual(codexTrustArgs(HOME).slice(0, -1));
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
