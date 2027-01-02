/*
 * The argument lists desktop main spawns the user's own `codex` with, one
 * argument per element. A launch:
 *
 *   [-m <model>] [-c model_reasoning_effort="<level>"]
 *   [--sandbox <mode> | -c default_permissions="<profile>"] [--ask-for-approval on-request]   (ask first)
 *   [-c sandbox_workspace_write.network_access=false]                 (beside --sandbox workspace-write)
 *   [-c sandbox_workspace_write.writable_roots=["<dir>", ...]]        (beside --sandbox: folderArgs())
 *   -c approvals_reviewer="user"
 *   -c apps._default.approvals_reviewer="user"
 *   -c apps.<app>.approvals_reviewer="user"                           (each app the config read names)
 *   -c apps.<app>.links.<link>.approvals_reviewer="user"              (each link its table names)
 *   -c mcp_servers.cowork.command="<cowork home>/bin/cowork-mcp"
 *   -c mcp_servers.cowork.args=["<session folder>"]
 *   -c mcp_servers.cowork.tool_timeout_sec=86400
 *   -c mcp_servers.cowork.env.COWORK_MCP_TOOL_TIMEOUT="86400"
 *   -c mcp_servers.cowork.default_tools_approval_mode="approve"
 *   -c mcp_servers.cowork.tools.<write tool>.approval_mode="prompt"     (each Cowork write tool)
 *   [-c mcp_servers.<server>.command="<command>" | -c mcp_servers.<server>.url="<url>"]
 *                                      (a server only a trusted project file defines: its file's own value)
 *   -c mcp_servers.<server>.default_tools_approval_mode="prompt"       (each Linear or GitHub server)
 *   -c mcp_servers.<server>.tools={"<tool>"={approval_mode="prompt"}, ...}   (the tools its table names)
 *   -c plugins.<plugin>.mcp_servers.<server>.default_tools_approval_mode="prompt"   (a plugin's server)
 *   -c apps._default.default_tools_approval_mode="prompt"
 *   -c apps.<app>.default_tools_approval_mode="prompt"                 (each app the config read names)
 *   -c apps.<app>.tools={"<tool>"={approval_mode="prompt", approvals_reviewer="user"}, ...}
 *                                      (the tools its table names)
 *   -c apps.<app>.links.<link>.default_tools_approval_mode="prompt"   (each link its table names)
 *   -c mcp_servers.cowork.enabled=true -c mcp_servers.cowork_hooks.enabled=true
 *   -c mcp_servers.cowork_hooks.command=... args=["hooks"] omit_tools_from=[...]
 *   -c mcp_servers.cowork_hooks.env.COWORK_SESSION_FOLDER="<session folder>"
 *   -c shell_environment_policy.set.<token name>=""                  (each token name)
 *   [-c otel.exporter=... -c otel.headers_helper=... -c otel.tool_result.max_bytes=0]
 *   -c hooks.<Event>=[...]                                            (CODEX_HOOK_DEFINITIONS)
 *   --no-daemon -- <start line>
 *
 * Every value after `-c` is TOML, so Codex never falls back to reading it as
 * a raw string. Codex 0.175.0 splits a `-c` key on every dot, quoted or not,
 * so a table's tools go in one inline-table value whose keys are quoted, and
 * a dotted tool name such as `linear.save_issue` asks first as written. That
 * value replaces any earlier override of the same table, so it carries all
 * of a tool's keys, and it merges with the user's config.toml key by key. The bridge reads the session's token from the folder's
 * tokens.json (session-files.ts), so no token is ever an argument; the
 * telemetry token reaches the headers helper through Codex's environment,
 * and the shell_environment_policy lines blank all three names in the
 * commands Codex runs. `set` merges with the user's own policy, so their
 * filters stay as written. Codex 0.175.0 marks `-c` as deprecated, and its
 * only replacement, `-p`, layers a file in the user's Codex home, which
 * Cowork never writes.
 *
 * The trust step (codexTrustArgs) passes the ask-first flags, the Linear,
 * GitHub and app prompt overrides with the transport keys before them, the
 * cowork_hooks server its PermissionRequest hook calls, with no session
 * folder, the hook definitions and --no-daemon, and no reviewer pin, the
 * session's or an app's: Codex shows its "Hooks need
 * review" prompt, and no start line runs before Codex trusts them
 * (codex-hook-trust.ts reads that trust before each start). Codex
 * keys that trust on each event's definition and position, never on the
 * other arguments, so the session's own folder and servers stay out of the
 * hooks and a trust holds for every later session of the same Cowork home.
 *
 * A restore or a Resume (buildCodexResumeArgs) runs `codex resume` with the
 * same overrides and no start line: with the conversation's id when the row
 * has one, else with no id, which opens Codex's own picker for the folder. A
 * tray's reopen adds `-C` with the tab's folder, and the send's message as
 * the prompt after `--`, behind the id.
 * Codex 0.173.0 restores the conversation's saved model and effort only when
 * the resume passes no -m and no -c model, model_provider or
 * model_reasoning_effort. Any one of them makes Codex take the rest from the
 * user's config, so a resume by id passes none of them. A resume through the
 * picker passes the row's resume_effort while it is set, with the agent's
 * current model as -m beside it. The tray's reopen of an ended writer adds
 * `-C <the tab's folder>` before the id.
 *
 * Codex's `--` ends its options, so a start line after it is never an
 * option. A start line is refused when Codex couldn't receive it as written,
 * and when it starts with `!`, which Codex's TUI runs as a shell command
 * instead of sending it to the model (isRefusedCodexStartLine() in
 * factory-start-line.ts). A tray reopen's prompt gets the same check, and
 * one over TRAY_CODEX_TAB_PROMPT_MAX_BYTES of UTF-8 is refused too, since
 * macOS caps a process's arguments and environment together at 1 MiB. The
 * sidecar already stores a longer send in its tray_read form, so this is
 * the last guard before the spawn.
 */

import { isAbsolute } from 'node:path';
import {
  CODEX_CONVERSATION_ID_PATTERN,
  CODEX_EFFORT_LEVELS,
  CODEX_PERMISSION_TOOL,
  CODEX_QUESTION_TOOL,
  COWORK_MCP_SERVER,
  COWORK_SESSION_FOLDER_ENV,
  COWORK_TOOL_TIMEOUT_ENV,
  COWORK_TOOL_TIMEOUT_SECONDS,
  COWORK_WRITE_TOOLS,
  isOneOf,
  MAX_HOOK_BYTES,
  MODEL_ID_PATTERN,
  OTLP_PATH,
  TRAY_CODEX_TAB_PROMPT_MAX_BYTES,
} from '../../shared/factory-contract';
import { CODEX_PROFILES, type CodexOwnProfileSetting, type CodexSetting } from '../../shared/factory-permission';
import { isRefusedCodexStartLine, LONE_SURROGATE } from '../../shared/factory-start-line';
import type { CodexApp, CodexAskServer } from './codex-config';
import { CODEX_SHELL_TOOL } from './codex-shell-check';
import { coworkCodexShellPath, coworkHookPath, coworkMcpPath, coworkOtelHeadersPath } from './session-files';
import type { SessionTelemetry } from './session-settings';

/* The bridge's hook mode, which Codex's PermissionRequest hook calls. */
export const COWORK_HOOKS_SERVER = 'cowork_hooks';
export const OBSERVATIONAL_CODEX_HOOK_TIMEOUT_SECONDS = 3;
/* The CLI estimates one token per four encoded bytes when deciding whether to
   spill hook context. Keep every memory response runCodexHook accepts inline. */
const SESSION_START_CONTEXT_TOKENS = Math.ceil(MAX_HOOK_BYTES / 4);
/* The shell check starts an Electron for each command, and Codex runs the
   command when the hook times out, so the timeout leaves room for a slow
   start. */
export const CODEX_SHELL_HOOK_TIMEOUT_SECONDS = 10;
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

/* PreToolUse's observational hook fires only for the tool that asks the
   user a question. */
const HOOK_MATCHERS: Partial<Record<CodexHookEvent, string>> = { PreToolUse: CODEX_QUESTION_TOOL };

/* The session token names: each is blanked in the commands Codex runs. */
export const CODEX_TOKEN_ENV_NAMES = ['COWORK_SESSION_TOKEN', 'COWORK_HOOK_TOKEN', 'COWORK_TELEMETRY_TOKEN'] as const;

/* Arguments no Cowork launch may carry: each runs hooks the user never trusted. */
const REFUSED_ARGS = ['--dangerously-bypass-hook-trust'];

/* A key part Codex's `-c` path takes as written. Codex 0.175.0 splits the
   path on every dot, quoted or not, and the override on its first `=`, and
   `codex mcp add` takes letters, digits, `-`, `_`, `:`, `@`, `/` and `.` in
   a server's name. Every one of those but the dot addresses the server as
   written; a dotted server, plugin, app or link name can't be addressed at
   all. A tool's name is a quoted key inside its table's value (toolsArg()),
   so it needs none of this. */
const CODEX_KEY_PART = /^[A-Za-z0-9_:@/-]+$/;

export function isCodexKeyPart(name: string): boolean {
  return CODEX_KEY_PART.test(name);
}

export type CodexArgsRefusal = 'start_line' | 'model' | 'effort';

export type CodexArgsResult =
  | { readonly ok: true; readonly args: readonly string[] }
  | { readonly ok: false; readonly refused: CodexArgsRefusal };

/* Every override of a launch or a resume but the model, the effort and the start line. */
export interface CodexSessionInput {
  readonly accountHome: string;
  readonly sessionFolder: string;
  /* The Linear and GitHub servers of Codex's config layers and enabled
     plugins (codex-config.ts): each asks first. */
  readonly askServers: readonly CodexAskServer[];
  /* The ChatGPT apps the layers and enabled plugins name: each asks first
     too, and sends its asks to the user. */
  readonly apps: readonly CodexApp[];
  readonly telemetry: SessionTelemetry;
  /* The other repositories' worktrees, each a writable root. */
  readonly extraDirs: readonly string[];
  /* The Project's extra folders the launcher checked, without any that is
     the working folder or a worktree, each a writable root after extraDirs. */
  readonly extraFolders: readonly string[];
  /* The writable roots of the user's own Codex config
     (CodexLaunchConfig.writableRoots), which folderArgs() repeats ahead of
     the session's folders, or null when `askFirst` passes no --sandbox and
     so the launch passes no folder. */
  readonly ownRoots: readonly string[] | null;
  /* The user's own profile (CodexLaunchConfig.folderProfile) the tab starts
     under or moves to after the go on its plan, which takes the folders in
     place of the sandbox's list, or null. */
  readonly folderProfile: string | null;
  /* codexAskFirstArgs() for an agent whose go recorded ask_first, as every
     new Codex go does. None for an agent an older go started without it,
     when a restore or a Resume brings it back. */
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
  /* HostedTab.resume_effort, which only a resume through Codex's picker
     passes. A resume by id passes no effort and no -m, so Codex restores
     the conversation's saved model and effort, which the user may have
     changed with /model (the comment at the top of this file). null passes
     no effort. */
  readonly resumeEffort: string | null;
  /* The relaunch answer's model: the agent's current model, which /model in
     the tab moves (the sidecar's model.changed). It goes as -m only beside
     the picker's effort, since Codex takes the model from the user's config
     when a resume passes an effort alone. */
  readonly model: string | null;
  /* The working folder a reopen passes with -C, the hosted tab's own. */
  readonly cwd?: string;
  /* A tray reopen's prompt, the send's message: it goes after `--`, behind
     the conversation's id, which it needs. A resumed Codex runs no hook
     before its first prompt, so its row never reads as taking input until
     then, and only the command line can carry the notes. */
  readonly prompt?: string;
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

/* A matcher group of one command hook. */
function hookGroup(event: CodexHookEvent, command: string, timeoutSeconds: number, matcher = HOOK_MATCHERS[event]): string {
  const context = event === 'SessionStart' ? `, additionalContextLimit=${SESSION_START_CONTEXT_TOKENS}` : '';
  const hooks = `hooks=[{type="command", command=${tomlString(command)}, timeout=${timeoutSeconds}${context}}]`;
  return `{${matcher ? `matcher=${tomlString(matcher)}, ` : ''}${hooks}}`;
}

/* The shell check's hook command: its own helper, which each Codex spawn
   writes (installCodexShellHelper() in hook-shim.ts). */
export function codexShellHookCommand(accountHome: string): string {
  return shellWord(coworkCodexShellPath(accountHome));
}

/* The `hooks.<Event>` overrides, the same for every session of a Cowork
   home. PreToolUse also runs the shell check (codex-shell-check.ts) on
   each command of Codex's shell tool. */
export function codexHookDefinitions(accountHome: string): string[] {
  const observe = hookCommand(accountHome);
  const shellCheck = hookGroup('PreToolUse', codexShellHookCommand(accountHome), CODEX_SHELL_HOOK_TIMEOUT_SECONDS, `^${CODEX_SHELL_TOOL}$`);
  const args: string[] = [];
  for (const event of CODEX_HOOK_EVENTS) {
    const groups = [hookGroup(event, observe, OBSERVATIONAL_CODEX_HOOK_TIMEOUT_SECONDS)];
    if (event === 'PreToolUse') groups.push(shellCheck);
    args.push(...config(`hooks.${event}`, `[${groups.join(', ')}]`));
  }
  const input = '{session_id="${session_id}", tool_name="${tool_name}", tool_input="${tool_input}"}';
  args.push(...config('hooks.PermissionRequest',
    `[{hooks=[{type="mcp_tool", server="${COWORK_HOOKS_SERVER}", tool="${CODEX_PERMISSION_TOOL}", input=${input}, statusMessage=${tomlString(CODEX_PERMISSION_STATUS)}}]}]`));
  return args;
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

/* codexConfigChecks() in codex-config.ts refuses an unaddressable name
   before the go; this throw is the last guard. */
function assertKeyParts(names: readonly string[]): void {
  if (!names.every(isCodexKeyPart)) throw new Error('A name a Codex launch makes ask first must be a -c key part');
}

/* `<prefix>.tools` as one inline table, each tool's name a quoted key, so a
   dotted name stays one key: `{"<tool>"={<field>="<value>", ...}, ...}`. No
   tools pass nothing, so the user's table stays as written. */
function toolsArg(prefix: string, tools: readonly string[], fields: Readonly<Record<string, string>>): string[] {
  if (tools.length === 0) return [];
  const value = Object.entries(fields).map(([key, field]) => `${key}=${tomlString(field)}`).join(', ');
  return config(`${prefix}.tools`, `{${tools.map((tool) => `${tomlString(tool)}={${value}}`).join(', ')}}`);
}

/* `prompt` for a table's default and for each tool its own table names,
   with `fields` beside each tool's mode. */
function promptArgs(prefix: string, names: readonly string[], tools: readonly string[], fields: Readonly<Record<string, string>> = {}): string[] {
  assertKeyParts(names);
  return [
    ...config(`${prefix}.default_tools_approval_mode`, '"prompt"'),
    ...toolsArg(prefix, tools, { approval_mode: 'prompt', ...fields }),
  ];
}

/* The prefixes of the keys and tokens a server's url path may carry:
   Linear's API and OAuth tokens, GitHub's six token kinds, `sk-` secret
   keys, Slack's bot and user tokens, and GitLab's personal tokens. */
const KEY_PREFIXES: readonly string[] = [
  'lin_api_', 'lin_oauth_', 'ghp_', 'gho_', 'ghu_', 'ghs_', 'ghr_', 'github_pat_', 'sk-', 'xoxb-', 'xoxp-', 'glpat-',
];
/* A key holds 20 or more characters after one of KEY_PREFIXES, GitLab's
   personal tokens being the shortest. The check asks for 16, a margin below
   that, so a name such as `sk-proxy` isn't a key. */
const PREFIXED_KEY_MIN_CHARS = 16;
/* A run of letters and digits this long, with both among them, reads as a key. */
const KEY_RUN_MIN_CHARS = 20;

/* Whether one part of a url's path, percent-decoded, looks like a key: it
   starts with one of KEY_PREFIXES, followed by PREFIXED_KEY_MIN_CHARS or more
   characters with a digit among them, or it holds a run of KEY_RUN_MIN_CHARS
   or more letters and digits with both among them. A hyphen, an underscore or
   a dot ends a run, so a name such as `linear-mcp-server-v2` or `sk-proxy`
   isn't a key. A part whose escapes don't decode is read as written. */
function pathPartLooksLikeKey(part: string): boolean {
  let text = part;
  try {
    text = decodeURIComponent(part);
  } catch {
    /* A malformed escape, such as `%zz`: the part as written. */
  }
  const prefix = KEY_PREFIXES.find((name) => text.startsWith(name));
  const rest = prefix === undefined ? '' : text.slice(prefix.length);
  if (rest.length >= PREFIXED_KEY_MIN_CHARS && /[0-9]/.test(rest)) return true;
  return (text.match(/[A-Za-z0-9]+/g) ?? []).some((run) => run.length >= KEY_RUN_MIN_CHARS && /[A-Za-z]/.test(run) && /[0-9]/.test(run));
}

/* Whether a piece of a url, as written, is a dot segment, which the WHATWG
   URL rules drop from the path with the piece before it: `.` or `..`, with
   either dot written as `%2e` in either case. */
function isDotSegment(piece: string): boolean {
  const dots = piece.toLowerCase().replaceAll('%2e', '.');
  return dots === '.' || dots === '..';
}

/* Whether a server's url has a user name or password, a query, a fragment
   or a path part that looks like a key, any of which can hold a secret. The
   url is parsed by the WHATWG URL rules, which Codex's url crate follows
   too, so `https:///me:pw@host` has the user name `me` here as it does in
   Codex, and each part of the parsed path is checked
   (pathPartLooksLikeKey()). The url reaches Codex's arguments as written,
   though, so a piece the parse drops still counts: with a dot segment in the
   url, each piece between its slashes is checked as written too, after the
   tabs and newlines the rules remove, with a backslash read as a slash. A
   raw `?` or `#` counts even when its query or fragment is empty and the
   parse drops it. A url the rules refuse, or one that isn't http or https,
   whose path the rules keep opaque, counts any `@` as a user name's, and
   each of the same pieces as a path part. */
export function codexUrlMayHoldSecret(url: string): boolean {
  if (url.includes('?') || url.includes('#')) return true;
  const pieces = url.replace(/[\t\n\r]/g, '').replaceAll('\\', '/').split('/');
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return url.includes('@') || pieces.some(pathPartLooksLikeKey);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return url.includes('@') || pieces.some(pathPartLooksLikeKey);
  return parsed.username !== '' || parsed.password !== '' || parsed.search !== '' || parsed.hash !== ''
    || parsed.pathname.split('/').some(pathPartLooksLikeKey)
    || (pieces.some(isDotSegment) && pieces.some(pathPartLooksLikeKey));
}

/* The transport key of a server only a trusted project file defines, ahead
   of its prompts (CodexAskServer.transport). A url that may hold a secret
   never reaches Codex's arguments, which other processes can read:
   codexConfigChecks() in codex-config.ts refuses it before the go, and
   this throw is the last guard. */
function transportArgs(server: CodexAskServer): string[] {
  const { transport } = server;
  if (transport === undefined) return [];
  if (transport.key === 'url' && codexUrlMayHoldSecret(transport.value)) throw new Error('A url that may hold a secret never goes into Codex arguments');
  return config(`mcp_servers.${server.name}.${transport.key}`, tomlString(transport.value));
}

/* A config server under `mcp_servers.<name>`; a plugin's under its
   plugin's table, which Codex 0.175.0 validates as the same fields. */
function askServerArgs(servers: readonly CodexAskServer[]): string[] {
  return servers.flatMap((server) => {
    if (server.scope.kind === 'plugin') {
      return promptArgs(`plugins.${server.scope.plugin}.mcp_servers.${server.name}`, [server.scope.plugin, server.name], server.tools);
    }
    const prompts = promptArgs(`mcp_servers.${server.name}`, [server.name], server.tools);
    return [...transportArgs(server), ...prompts];
  });
}

/* Every ChatGPT app asks first: `_default` for the apps no layer names, and
   each app a layer or an enabled plugin names, with each of its links and
   tools. Codex 0.175.0 takes a tool's mode, then its link's, then its
   app's, then `_default`'s, and the top-level `apps` over a plugin's, so no
   "approve" of theirs outranks these. `toolFields`: what each tool's table
   carries beside its mode, a session's reviewer pin (reviewerArgs()). */
function appArgs(apps: readonly CodexApp[], toolFields: Readonly<Record<string, string>> = {}): string[] {
  return [
    ...config('apps._default.default_tools_approval_mode', '"prompt"'),
    ...apps.flatMap((app) => [
      ...promptArgs(`apps.${app.id}`, [app.id, ...app.links], app.tools, toolFields),
      ...app.links.flatMap((link) => config(`apps.${app.id}.links.${link}.default_tools_approval_mode`, '"prompt"')),
    ]),
  ];
}

/* At launch every ask reaches the user, so a reviewer agent the user's
   config names (approvals_reviewer = "auto_review") doesn't approve a git
   push, a gh write, or a Linear, GitHub or ChatGPT app tool for them. For an
   app's tool, Codex 0.175.0 takes the tool's reviewer, then its link's, then
   its app's, then `apps._default`'s, before the session's, so each of those
   is pinned too: each tool's pin sits in its app's tools table (appArgs()),
   which replaces any earlier override of that table.
   These pins are launch flags, so the user can still change who answers.
   Picking "Approve for me" in Codex's /permissions, or a model that defaults
   to it, sets the session's reviewer to the reviewer agent. From then on, an
   ask that Cowork's hook holds unanswered for its 30 seconds
   (CODEX_PERMISSION_HOLD_SECONDS in cowork-server's
   cowork/factory/contract.py) goes to that agent, a git push included. That
   is the user's own choice, and Cowork doesn't undo it. */
const USER_REVIEWER = { approvals_reviewer: 'user' } as const;

function reviewerArgs(apps: readonly CodexApp[]): string[] {
  const user = '"user"';
  return [
    ...config('approvals_reviewer', user),
    ...config('apps._default.approvals_reviewer', user),
    ...apps.flatMap((app) => {
      assertKeyParts([app.id, ...app.links]);
      return [
        ...config(`apps.${app.id}.approvals_reviewer`, user),
        ...app.links.flatMap((link) => config(`apps.${app.id}.links.${link}.approvals_reviewer`, user)),
      ];
    }),
  ];
}

/* An ask-first launch: the agent's recommended setting
   (codexRecommendation() in factory-permission.ts) for this launch only,
   with on-request approvals. null, where Cowork recommends none, passes
   on-request alone. config.toml stays as the user set it. The writing
   sandbox and built-in :workspace profile keep the network off. A named
   profile keeps the user's network rules. An administrator's
   managed file can keep its own profile, or hold the sandbox to read-only,
   in place of the one these pass (codexManagedSandbox() in
   factory-permission.ts). */
export function codexAskFirstArgs(setting: CodexSetting | CodexOwnProfileSetting | null): string[] {
  const sandbox = setting === null ? []
    : setting.kind === 'sandbox' ? [
      '--sandbox', setting.sandboxMode,
      ...(setting.sandboxMode === 'workspace-write' ? config('sandbox_workspace_write.network_access', 'false') : []),
    ]
      : config('default_permissions', tomlString(setting.kind === 'profile' ? setting.defaultPermissions : setting.profile));
  return [...sandbox, '--ask-for-approval', 'on-request'];
}

/* The command that moves a running Codex 0.178.0 to `setting`, as a launch
   with codexAskFirstArgs(setting) starts it: `/permissions` with the
   default_permissions profile that the setting names, or the one its
   sandbox maps to, its approval policy, and the user as the reviewer of its
   asks. The user's own profile carries the folders the launch gave it
   (folderArgs()). It ends with a space, which closes the value list Codex opens at
   the cursor and which would take the Enter (codex-screens.json's
   permissions-line and permissions-line-space). Cowork types it into a
   Codex tab that started in its agent's ask-first setting once the user
   approves the agent's plan, before the approval's line (tray-send.ts). */
export function codexPermissionsCommand(setting: CodexSetting | CodexOwnProfileSetting): string {
  const profile = setting.kind === 'own_profile' ? setting.profile
    : setting.kind === 'profile' ? setting.defaultPermissions : CODEX_PROFILES[setting.sandboxMode];
  return `/permissions ${profile} --approval-policy=${setting.approvalPolicy} --reviewer=user `;
}

/* The command that ends every command a running Codex 0.180.0 still runs in
   the background. Esc ends its turn and leaves those running, and a Pause
   stops them too, so Cowork types this after a Pause's Esc (agent-stop.ts's
   endCodexCommands), as the stop-120x40 screen fixture records. The space at
   its end closes the command list, as in codexPermissionsCommand. */
export const CODEX_STOP_COMMAND = '/stop ';

/* The `-c` value that names the session's folder to Cowork's MCP server.
   Every launch and resume past the trust step passes it, and restore.ts's
   stale-process guard looks for it in a leftover codex's command line. */
export function codexSessionArg(sessionFolder: string): string {
  return `mcp_servers.${COWORK_MCP_SERVER}.args=${tomlArray([sessionFolder])}`;
}

/* The bridge's hook mode, which the PermissionRequest hook of
   codexHookDefinitions() calls: a launch and the trust step both define it,
   since Codex fails a hook whose server it doesn't know. These keys name no
   session, so the hook mode runs in the trust step, before Cowork starts the
   agent. A launch and a resume add the session's folder after them
   (sessionArgs()). */
function hooksServerArgs(accountHome: string): string[] {
  return [
    ...config(`mcp_servers.${COWORK_HOOKS_SERVER}.enabled`, 'true'),
    ...config(`mcp_servers.${COWORK_HOOKS_SERVER}.command`, tomlString(coworkMcpPath(accountHome))),
    ...config(`mcp_servers.${COWORK_HOOKS_SERVER}.args`, tomlArray(['hooks'])),
    ...config(`mcp_servers.${COWORK_HOOKS_SERVER}.omit_tools_from`, tomlArray(['direct', 'deferred', 'code_mode'])),
  ];
}

/* The folders past the working one that the agent may write once its sandbox
   is workspace-write, as the sandbox's own list. Codex 0.173.0 to 0.179.0
   take the list on a launch and a resume, and keep it out of use while the
   sandbox is read-only, so an agent that starts read-only gets the folders
   when `/permissions :workspace` follows its plan's approval. They refuse
   --add-dir beside a read-only sandbox, and 0.178.0 and later refuse it on
   every resume.

   The list replaces the user's own `writable_roots` and the folders Codex
   saved with the conversation, so it repeats the first, and a resume passes
   it even when it is empty: a folder taken off the Project is then no longer
   writable. A launch with no folder leaves the user's config alone. With no
   --sandbox the list passes nothing, since Codex ignores it beside
   default_permissions and forgets the saved folders, and alone it resets the
   conversation's sandbox.

   The user's own profile takes the folders in its `workspace_roots`, for
   this process alone: Codex adds them to the ones the profile lists, keeps
   them out of use while the tab is read-only, and saves none with the
   conversation. */
function folderArgs(input: CodexSessionInput, resumes: boolean): string[] {
  const added = [...input.extraDirs, ...input.extraFolders];
  for (const dir of added) {
    if (!isAbsolute(dir) || dir.includes('\0')) throw new Error('Each added folder must be an absolute path');
  }
  if (input.folderProfile !== null) {
    assertKeyParts([input.folderProfile]);
    if (added.length === 0) return [];
    const roots = [...new Set(added)].map((folder) => `${tomlString(folder)}=true`);
    return config(`permissions.${input.folderProfile}.workspace_roots`, `{${roots.join(', ')}}`);
  }
  if (input.ownRoots === null || (added.length === 0 && !resumes)) return [];
  return config('sandbox_workspace_write.writable_roots', tomlArray([...new Set([...input.ownRoots, ...added])]));
}

function sessionArgs(input: CodexSessionInput, resumes: boolean): string[] {
  if (!isAbsolute(input.accountHome) || !isAbsolute(input.sessionFolder)) throw new Error('Codex paths must be absolute');
  const mcp = tomlString(coworkMcpPath(input.accountHome));
  return [
    ...input.askFirst,
    ...folderArgs(input, resumes),
    ...reviewerArgs(input.apps),
    ...config(`mcp_servers.${COWORK_MCP_SERVER}.command`, mcp),
    '-c', codexSessionArg(input.sessionFolder),
    ...config(`mcp_servers.${COWORK_MCP_SERVER}.tool_timeout_sec`, String(COWORK_TOOL_TIMEOUT_SECONDS)),
    ...config(`mcp_servers.${COWORK_MCP_SERVER}.env.${COWORK_TOOL_TIMEOUT_ENV}`, tomlString(String(COWORK_TOOL_TIMEOUT_SECONDS))),
    ...config(`mcp_servers.${COWORK_MCP_SERVER}.default_tools_approval_mode`, '"approve"'),
    ...COWORK_WRITE_TOOLS.flatMap((tool) => config(`mcp_servers.${COWORK_MCP_SERVER}.tools.${tool}.approval_mode`, '"prompt"')),
    ...askServerArgs(input.askServers),
    ...appArgs(input.apps, USER_REVIEWER),
    /* A user server of the same name merges into Cowork's entries key by
       key; codexConfigChecks() refuses one, and these keep both on. */
    ...config(`mcp_servers.${COWORK_MCP_SERVER}.enabled`, 'true'),
    ...hooksServerArgs(input.accountHome),
    /* The session's folder in the bridge's own environment table, since
       Codex gives a stdio server only its default variables and the ones its
       `env` and `env_vars` name. The hook mode reads it (SESSION_FOLDER_ENV in cowork-server's
       cowork/factory/mcp_bridge.py) to relay each permission ask; with none,
       as in the trust step, it answers with no decision. args stays
       ["hooks"], so a bridge that predates the variable still runs its hook
       mode. Codex hashes the hook definitions alone, so this server key
       leaves the hooks' trust as it was. */
    ...config(`mcp_servers.${COWORK_HOOKS_SERVER}.env.${COWORK_SESSION_FOLDER_ENV}`, tomlString(input.sessionFolder)),
    ...CODEX_TOKEN_ENV_NAMES.flatMap((name) => config(`shell_environment_policy.set.${name}`, '""')),
    ...telemetryArgs(input.accountHome, input.telemetry),
    ...codexHookDefinitions(input.accountHome),
    '--no-daemon',
  ];
}

/* Callers pass the options alone: a start line after `--` is the prompt,
   whatever it says. */
function checked(args: string[]): string[] {
  if (args.some((arg) => REFUSED_ARGS.includes(arg))) throw new Error('A Codex launch never bypasses hook trust');
  return args;
}

function effortArgs(effort: string | null): CodexArgsResult {
  if (effort === null) return { ok: true, args: [] };
  if (!isOneOf(CODEX_EFFORT_LEVELS, effort)) return { ok: false, refused: 'effort' };
  return { ok: true, args: config('model_reasoning_effort', tomlString(effort)) };
}

export function buildCodexArgs(input: CodexLaunchInput): CodexArgsResult {
  if (isRefusedCodexStartLine(input.startLine)) return { ok: false, refused: 'start_line' };
  if (input.model !== null && !MODEL_ID_PATTERN.test(input.model)) return { ok: false, refused: 'model' };
  const effort = effortArgs(input.effort);
  if (!effort.ok) return effort;
  const model = input.model === null ? [] : ['-m', input.model];
  return { ok: true, args: [...checked([...model, ...effort.args, ...sessionArgs(input, false)]), '--', input.startLine] };
}

export function buildCodexResumeArgs(input: CodexResumeInput): CodexArgsResult {
  if (input.prompt !== undefined && (isRefusedCodexStartLine(input.prompt)
    || Buffer.byteLength(input.prompt, 'utf8') > TRAY_CODEX_TAB_PROMPT_MAX_BYTES)) return { ok: false, refused: 'start_line' };
  const id = input.harnessSessionId;
  if (id !== null && !CODEX_CONVERSATION_ID_PATTERN.test(id)) throw new Error('A Codex conversation id must be a lowercase UUID');
  /* The model and the effort go together or not at all (the comment at
     the top of this file). */
  const effortLevel = id === null ? input.resumeEffort : null;
  const modelName = effortLevel === null ? null : input.model;
  if (modelName !== null && !MODEL_ID_PATTERN.test(modelName)) return { ok: false, refused: 'model' };
  const effort = effortArgs(effortLevel);
  if (!effort.ok) return effort;
  const model = modelName === null ? [] : ['-m', modelName];
  if (input.cwd !== undefined && (!isAbsolute(input.cwd) || input.cwd.includes('\0'))) throw new Error('A reopen\'s -C must be an absolute path');
  const folder = input.cwd === undefined ? [] : ['-C', input.cwd];
  const options = checked(['resume', ...model, ...effort.args, ...sessionArgs(input, true), ...folder]);
  if (input.prompt === undefined) return { ok: true, args: [...options, ...(id === null ? [] : [id])] };
  if (id === null) throw new Error('A reopen\'s prompt needs the conversation\'s id');
  return { ok: true, args: [...options, '--', id, input.prompt] };
}

/* What the trust step passes past Cowork's hook definitions. */
export type CodexTrustInput = Pick<CodexSessionInput, 'accountHome' | 'askServers' | 'apps' | 'askFirst'>;

/* The trust step: the agent's ask-first flags, its Linear, GitHub and
   ChatGPT app prompt overrides with any server's transport key before its
   prompts, the cowork_hooks server, Cowork's hook definitions, and no start
   line. It passes no Cowork tools server, session folder, token or reviewer
   pin. Codex hashes each hook alone, so the overrides before the hooks don't
   change its trust. */
export function codexTrustArgs(input: CodexTrustInput): string[] {
  if (!isAbsolute(input.accountHome)) throw new Error('Codex paths must be absolute');
  return checked([
    ...input.askFirst, ...askServerArgs(input.askServers), ...appArgs(input.apps), ...hooksServerArgs(input.accountHome),
    ...codexHookDefinitions(input.accountHome), '--no-daemon',
  ]);
}
