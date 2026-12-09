/*
 * The argument lists desktop main spawns the user's own `codex` with, one
 * argument per element. A launch:
 *
 *   [-m <model>] [-c model_reasoning_effort="<level>"]
 *   [--sandbox <mode> | -c default_permissions="<profile>"] [--ask-for-approval on-request]   (ask first)
 *   -c mcp_servers.cowork.command="<cowork home>/bin/cowork-mcp"
 *   -c mcp_servers.cowork.args=["<session folder>"]
 *   -c mcp_servers.cowork.tool_timeout_sec=600
 *   -c mcp_servers.cowork.default_tools_approval_mode="approve"
 *   -c mcp_servers.cowork.tools.<write tool>.approval_mode="prompt"     (each Cowork write tool)
 *   -c mcp_servers.<server>.default_tools_approval_mode="prompt"       (each Linear or GitHub server)
 *   -c mcp_servers.<server>.tools.<tool>.approval_mode="prompt"        (each tool its table names)
 *   -c mcp_servers.cowork_hooks.command=... args=["hooks"] omit_tools_from=[...]
 *   -c shell_environment_policy.set.<token name>=""                  (each token name)
 *   [-c otel.exporter=... -c otel.headers_helper=... -c otel.tool_result.max_bytes=0]
 *   -c hooks.<Event>=[...]                                            (CODEX_HOOK_DEFINITIONS)
 *   [--add-dir <dir>]... --no-daemon -- <start line>
 *
 * Every value after `-c` is TOML, so Codex never falls back to reading it as
 * a raw string. The bridge reads the session's token from the folder's
 * tokens.json (session-files.ts), so no token is ever an argument; the
 * telemetry token reaches the headers helper through Codex's environment,
 * and the shell_environment_policy lines blank all three names in the
 * commands Codex runs. `set` merges with the user's own policy, so their
 * filters stay as written.
 *
 * The trust step (codexTrustArgs) passes only the hook definitions and
 * --no-daemon: Codex shows its "Hooks need review" prompt, and no start line
 * runs before the user trusts them. Codex keys that trust on each event's
 * definition and position, never on the other arguments, so the session's
 * own folder and servers stay out of the hooks and a trust holds for every
 * later session of the same Cowork home.
 *
 * A restore or a Resume (codexResumeArgs) runs `codex resume` with the same
 * overrides and no start line: with the conversation's id when the row has
 * one, else with no id, which opens Codex's own picker for the folder. It
 * passes no -m, since the conversation keeps its own model, and the effort
 * only while the row's resume_effort is set.
 *
 * Codex's `--` ends its options, so a start line is always the prompt; it is
 * refused only when Codex couldn't receive it as written.
 */

import { createHash } from 'node:crypto';
import { isAbsolute } from 'node:path';
import {
  CODEX_CONVERSATION_ID_PATTERN,
  CODEX_EFFORT_LEVELS,
  COWORK_MCP_SERVER,
  COWORK_WRITE_TOOLS,
  isOneOf,
  MODEL_ID_PATTERN,
  OTLP_PATH,
} from '../../shared/factory-contract';
import type { CodexSetting } from '../../shared/factory-permission';
import type { CodexAskServer } from './codex-config';
import { coworkHookPath, coworkMcpPath, coworkOtelHeadersPath } from './session-files';
import type { SessionTelemetry } from './session-settings';

/* The bridge's hook mode, which Codex's PermissionRequest hook calls. */
export const COWORK_HOOKS_SERVER = 'cowork_hooks';
export const COWORK_TOOL_TIMEOUT_SECONDS = 600;
export const OBSERVATIONAL_CODEX_HOOK_TIMEOUT_SECONDS = 3;
/* An English literal: a translated one would change the trust hash with the app's language. */
export const CODEX_PERMISSION_STATUS = "Waiting for your answer in Cowork's Inbox";

/* The command hooks of a Codex tab, in the order Codex lists them. */
export const CODEX_HOOK_EVENTS = [
  'SessionStart',
  'UserPromptSubmit',
  'PreToolUse',
  'PostToolUse',
  'PreModelRequest',
  'PostModelRequest',
  'PreCompact',
  'SubagentStart',
  'Stop',
  'Interrupt',
  'SessionEnd',
] as const;

type CodexHookEvent = (typeof CODEX_HOOK_EVENTS)[number];

/* PreToolUse fires only for the tool that asks the user a question. */
const HOOK_MATCHERS: Partial<Record<CodexHookEvent, string>> = { PreToolUse: 'request_user_input' };

/* The session token names: each is blanked in the commands Codex runs. */
export const CODEX_TOKEN_ENV_NAMES = ['COWORK_SESSION_TOKEN', 'COWORK_HOOK_TOKEN', 'COWORK_TELEMETRY_TOKEN'] as const;

/* Arguments no Cowork launch may carry: each runs hooks the user never trusted. */
const REFUSED_ARGS = ['--dangerously-bypass-hook-trust'];
const REFUSED_CONFIG_KEY = /^bypass_hook_trust\s*=/;

/* A lone surrogate can't be encoded as UTF-8, so the start line would not
   arrive as written. */
const LONE_SURROGATE = /\p{Cs}/u;
/* A key part Codex's `-c` path takes as written: it splits the path on dots. */
const BARE_KEY = /^[A-Za-z0-9_-]+$/;

export type CodexArgsRefusal = 'start_line' | 'model' | 'effort';

export type CodexArgsResult =
  | { readonly ok: true; readonly args: readonly string[] }
  | { readonly ok: false; readonly refused: CodexArgsRefusal };

/* Every override of a launch or a resume but the model, the effort and the start line. */
export interface CodexSessionInput {
  readonly accountHome: string;
  readonly sessionFolder: string;
  /* The user's Linear and GitHub servers (codex-config.ts): each asks first. */
  readonly askServers: readonly CodexAskServer[];
  readonly telemetry: SessionTelemetry;
  /* The other repositories' worktrees, each passed as --add-dir. */
  readonly extraDirs: readonly string[];
  /* codexAskFirstArgs() for an agent the user asked to ask first, else none. */
  readonly askFirst: readonly string[];
}

export interface CodexLaunchInput extends CodexSessionInput {
  /* null leaves the user's own Codex default: no flag. */
  readonly model: string | null;
  readonly effort: string | null;
  readonly startLine: string;
}

export interface CodexResumeInput extends CodexSessionInput {
  /* The conversation to reopen, or null for Codex's own picker. */
  readonly harnessSessionId: string | null;
  /* HostedTab.resume_effort: null passes no effort. */
  readonly resumeEffort: string | null;
}

/* A TOML basic string: quote, backslash and every control character but tab
   escaped. A lone surrogate has no TOML form, so it throws. */
export function tomlString(value: string): string {
  if (LONE_SURROGATE.test(value)) throw new Error('A TOML string must be valid Unicode');
  let out = '"';
  for (const char of value) {
    const code = char.codePointAt(0)!;
    if (char === '"' || char === '\\') out += '\\' + char;
    else if (code === 0x09) out += char;
    else if (code < 0x20 || code === 0x7f) out += '\\u' + code.toString(16).padStart(4, '0');
    else out += char;
  }
  return out + '"';
}

function tomlArray(values: readonly string[]): string {
  return '[' + values.map(tomlString).join(',') + ']';
}

/* POSIX single quotes, so a path with a space stays one word when Codex runs
   the hook command through the shell. */
function shellWord(value: string): string {
  return "'" + value.replaceAll("'", "'\\''") + "'";
}

function config(key: string, value: string): string[] {
  return ['-c', `${key}=${value}`];
}

function hookCommand(accountHome: string): string {
  return `${shellWord(coworkHookPath(accountHome))} codex`;
}

/* The `hooks.<Event>` overrides, the same for every session of a Cowork home. */
export function codexHookDefinitions(accountHome: string): string[] {
  const command = tomlString(hookCommand(accountHome));
  const args: string[] = [];
  for (const event of CODEX_HOOK_EVENTS) {
    const matcher = HOOK_MATCHERS[event];
    const group = `hooks=[{type="command", command=${command}, timeout=${OBSERVATIONAL_CODEX_HOOK_TIMEOUT_SECONDS}}]`;
    args.push(...config(`hooks.${event}`, `[{${matcher ? `matcher=${tomlString(matcher)}, ` : ''}${group}}]`));
  }
  const input = '{session_id="${session_id}", tool_name="${tool_name}", tool_input="${tool_input}"}';
  args.push(...config('hooks.PermissionRequest',
    `[{hooks=[{type="mcp_tool", server="${COWORK_HOOKS_SERVER}", tool="permission_request", input=${input}, statusMessage=${tomlString(CODEX_PERMISSION_STATUS)}}]}]`));
  return args;
}

/* What the trust marker holds: Codex asks again whenever a definition
   changes, as a new Cowork home's paths change them. */
export function codexHookFingerprint(accountHome: string): string {
  return createHash('sha256').update(JSON.stringify(codexHookDefinitions(accountHome)), 'utf8').digest('hex');
}

/* Codex's headers helper runs a value with a space through `sh -c`, and
   execs a plain path. */
function helperCommand(path: string): string {
  return /\s/.test(path) ? shellWord(path) : path;
}

function telemetryArgs(accountHome: string, telemetry: SessionTelemetry): string[] {
  if (telemetry.choice === 'user_exporter') return [];
  const { sidecarPort } = telemetry;
  if (!Number.isInteger(sidecarPort) || sidecarPort < 1 || sidecarPort > 65_535) throw new Error('Not a sidecar port');
  const endpoint = `http://127.0.0.1:${sidecarPort}${OTLP_PATH}/v1/logs`;
  return [
    ...config('otel.exporter', `{otlp-http={endpoint=${tomlString(endpoint)}, protocol="json"}}`),
    ...config('otel.headers_helper', tomlString(helperCommand(coworkOtelHeadersPath(accountHome)))),
    ...config('otel.tool_result.max_bytes', '0'),
  ];
}

function askServerArgs(servers: readonly CodexAskServer[]): string[] {
  const args: string[] = [];
  for (const server of servers) {
    if (!BARE_KEY.test(server.name) || server.tools.some((tool) => !BARE_KEY.test(tool))) {
      throw new Error('A Linear or GitHub server or tool name must be a bare TOML key');
    }
    args.push(...config(`mcp_servers.${server.name}.default_tools_approval_mode`, '"prompt"'));
    for (const tool of server.tools) args.push(...config(`mcp_servers.${server.name}.tools.${tool}.approval_mode`, '"prompt"'));
  }
  return args;
}

/* "Ask in the Inbox for this agent": the agent's recommended setting
   (codexRecommendation() in factory-permission.ts) for this launch only,
   with on-request approvals. null, where Cowork recommends none, passes
   on-request alone. config.toml stays as the user set it. */
export function codexAskFirstArgs(setting: CodexSetting | null): string[] {
  const sandbox = setting === null ? []
    : setting.kind === 'sandbox' ? ['--sandbox', setting.sandboxMode]
      : config('default_permissions', tomlString(setting.defaultPermissions));
  return [...sandbox, '--ask-for-approval', 'on-request'];
}

function sessionArgs(input: CodexSessionInput): string[] {
  if (!isAbsolute(input.accountHome) || !isAbsolute(input.sessionFolder)) throw new Error('Codex paths must be absolute');
  for (const dir of input.extraDirs) {
    if (!isAbsolute(dir) || dir.includes('\0')) throw new Error('Each --add-dir must be an absolute path');
  }
  const mcp = tomlString(coworkMcpPath(input.accountHome));
  const args = [
    ...input.askFirst,
    ...config(`mcp_servers.${COWORK_MCP_SERVER}.command`, mcp),
    ...config(`mcp_servers.${COWORK_MCP_SERVER}.args`, tomlArray([input.sessionFolder])),
    ...config(`mcp_servers.${COWORK_MCP_SERVER}.tool_timeout_sec`, String(COWORK_TOOL_TIMEOUT_SECONDS)),
    ...config(`mcp_servers.${COWORK_MCP_SERVER}.default_tools_approval_mode`, '"approve"'),
    ...COWORK_WRITE_TOOLS.flatMap((tool) => config(`mcp_servers.${COWORK_MCP_SERVER}.tools.${tool}.approval_mode`, '"prompt"')),
    ...askServerArgs(input.askServers),
    ...config(`mcp_servers.${COWORK_HOOKS_SERVER}.command`, mcp),
    ...config(`mcp_servers.${COWORK_HOOKS_SERVER}.args`, tomlArray(['hooks'])),
    ...config(`mcp_servers.${COWORK_HOOKS_SERVER}.omit_tools_from`, tomlArray(['direct', 'deferred', 'code_mode'])),
    ...CODEX_TOKEN_ENV_NAMES.flatMap((name) => config(`shell_environment_policy.set.${name}`, '""')),
    ...telemetryArgs(input.accountHome, input.telemetry),
    ...codexHookDefinitions(input.accountHome),
  ];
  for (const dir of input.extraDirs) args.push('--add-dir', dir);
  args.push('--no-daemon');
  return args;
}

function checked(args: string[]): string[] {
  if (args.some((arg, i) => REFUSED_ARGS.includes(arg) || (args[i - 1] === '-c' && REFUSED_CONFIG_KEY.test(arg)))) {
    throw new Error('A Codex launch never bypasses hook trust');
  }
  return args;
}

function effortArgs(effort: string | null): CodexArgsResult {
  if (effort === null) return { ok: true, args: [] };
  if (!isOneOf(CODEX_EFFORT_LEVELS, effort)) return { ok: false, refused: 'effort' };
  return { ok: true, args: config('model_reasoning_effort', tomlString(effort)) };
}

export function isRefusedCodexStartLine(startLine: string): boolean {
  return startLine.trim() === '' || startLine.includes('\0') || LONE_SURROGATE.test(startLine);
}

export function buildCodexArgs(input: CodexLaunchInput): CodexArgsResult {
  if (isRefusedCodexStartLine(input.startLine)) return { ok: false, refused: 'start_line' };
  if (input.model !== null && !MODEL_ID_PATTERN.test(input.model)) return { ok: false, refused: 'model' };
  const effort = effortArgs(input.effort);
  if (!effort.ok) return effort;
  const model = input.model === null ? [] : ['-m', input.model];
  return { ok: true, args: checked([...model, ...effort.args, ...sessionArgs(input), '--', input.startLine]) };
}

export function buildCodexResumeArgs(input: CodexResumeInput): CodexArgsResult {
  const id = input.harnessSessionId;
  if (id !== null && !CODEX_CONVERSATION_ID_PATTERN.test(id)) throw new Error('A Codex conversation id must be a lowercase UUID');
  const effort = effortArgs(input.resumeEffort);
  if (!effort.ok) return effort;
  return { ok: true, args: checked(['resume', ...effort.args, ...sessionArgs(input), ...(id === null ? [] : [id])]) };
}

/* The trust step: Cowork's hook definitions alone, and no start line. */
export function codexTrustArgs(accountHome: string): string[] {
  if (!isAbsolute(accountHome)) throw new Error('Codex paths must be absolute');
  return checked([...codexHookDefinitions(accountHome), '--no-daemon']);
}
