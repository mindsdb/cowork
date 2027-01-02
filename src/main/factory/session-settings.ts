/*
 * The settings.json a Claude Code agent's launch passes with --settings. It
 * holds only what the session needs from Cowork:
 *
 * - hooks: one command on each event, `<account data root>/bin/cowork-hook
 *   claude <session folder>` (the shim hook-shim.ts installs, which runs
 *   cowork-hook.ts with those two arguments). Hook entries merge with the
 *   user's own. Observational hooks time out after 3 seconds and SessionEnd
 *   after 1.5; PermissionRequest waits up to a day for an answer from the
 *   tab or the Inbox. PostToolUse goes in as two entries. ExitPlanMode's
 *   has its own matcher and PLAN_STOP_HOOK_TIMEOUT_SECONDS, since the hook
 *   prints the sidecar's answer to it, which stops the agent after a plan
 *   approval that restarts it (cowork-hook.ts's ANSWERED_HOOKS), and that
 *   answer waits on the store's commit of the closed ask. Every other tool's
 *   keeps the 3 seconds, under a matcher that leaves ExitPlanMode out:
 *   Claude Code runs every entry whose matcher fits the tool, so a matcher
 *   for all tools would run the hook twice for it.
 *   PostModelSwitch goes in only from Claude Code 2.1.251, and Interrupt,
 *   which a stopping Esc or Ctrl+C fires in place of Stop, only from
 *   2.1.337.
 * - The tool gate: PreToolUse for every tool, and from Claude Code 2.1.337
 *   PermissionDenied, each with TOOL_GATE_HOOK_TIMEOUT_SECONDS. A lone Enter
 *   that reaches a permission dialog approves it, and Claude Code 2.1.337
 *   makes the dialog live up to about 36 ms before it draws, so no screen
 *   read can keep a tray send's Enter out of it. Claude Code awaits
 *   PreToolUse before its permission check, so desktop main marks the tool
 *   pending at that hook and holds Cowork's Enter until the call's
 *   PostToolUse, PostToolUseFailure or PermissionDenied (the one auto mode's
 *   denial fires in place of the others), or the turn's end
 *   (redirects.ts). The relay answers a PreToolUse once any Enter of
 *   Cowork's on its way to the pty has its receipt (hook-relay.ts), so that
 *   Enter reaches the prompt before the dialog is live. A PreToolUse that
 *   reads a secrets file returns a native ask. Neither hook posts to the
 *   sidecar. The gate costs each tool step one
 *   shim run: on the warm relay, its native client and its peer check spawn
 *   two processes, and the cold shim starts a node, which taps nothing, so
 *   there only the screen gates the Enter (claude-screen.ts's toolMayAsk).
 *   A long tool holds a send's Enter until it ends, with Cowork's words in
 *   the box meanwhile.
 * - No PostToolBatch goes in: Claude Code waits on it before each batch of
 *   tool calls goes on, and a shim run added a median of more than 25 ms
 *   there, so the sidecar folds a queued prompt at the PostToolUse of the
 *   batch's tool call and ends a drained turn no hook confirmed from the
 *   screen's idle read (its phantom backstop). No MessageDisplay goes in:
 *   what the writer's turn showed comes from the tab's screen
 *   (redirects.ts), and the hook would hold each batch of a reply's lines
 *   for a shim run.
 * - The read gate, for an agent that starts in any mode but
 *   bypassPermissions, where it can hold: a second PreToolUse entry that
 *   asks before every Linear or GitHub tool but the known reads (readGate()
 *   in ask-rules.ts). Claude Code runs both entries for those tools and
 *   takes the ask. With it, `disableAllHooks: false`, so no user, project or
 *   local setting turns the gate off.
 * - The send gate, for every agent in every mode: one more PreToolUse entry,
 *   for SendMessage and SendFile, which runs `<account data root>/bin/
 *   cowork-send-gate` (send-gate.ts) and blocks the call when it fails. An
 *   agent may message its own subagents and the Claude Code sessions its
 *   Project lists. With it come `disableAllHooks: false`, as for the read
 *   gate, and `isolatePeerMachines: true`, so Claude Code itself asks before
 *   a message leaves this computer. Where the gate can't hold (gateHolds() in
 *   ask-rules.ts), deny rules take both tools away instead, here and on the
 *   command line (launch-args.ts), and nothing pins disableAllHooks, so a
 *   user who turned hooks off keeps them off. isolatePeerMachines goes in
 *   there too: Claude Code before 2.1.257 can drop both denies under
 *   allowManagedPermissionRulesOnly, and the key is no permission rule.
 * - permissions: `mcp__cowork__*` allowed, a Read rule for each folder the
 *   launch answer names for reading (readFolderRule()), the ask rules of
 *   ask-rules.ts (claudeAsks()), and no deny rule but the two that stand in
 *   for the send gate and a sub-session's for its parent's folders
 *   (refusedEditRules()). Permission arrays merge with the user's own, and an
 *   ask rule wins over any allow rule. A writer,
 *   once the user approved its plan or the split plan that started a Build
 *   part, also gets an `Edit` allow for each of its worktrees and four ask
 *   rules inside each (worktreeEditRules() below). An agent that may run in
 *   auto mode gets the same four ask rules inside each folder Cowork made for
 *   it, and an `Edit` ask for each folder it works in in place, the person's
 *   own (launchEditRules() below): auto mode approves an edit inside the
 *   working folders with no ask, apart from Claude Code's own protected
 *   paths, and an explicit ask rule still asks there. A command that writes
 *   the same paths still goes to auto mode's classifier.
 * - `"useAutoModeDuringPlan": false` for an agent that asks first in the
 *   Inbox, so Claude Code's plan mode asks for a test or a script as
 *   `default` does, rather than letting the auto mode classifier run it.
 * - env: CLAUDE_CODE_MCP_AUTO_BACKGROUND_MS=0 always, so an MCP call that
 *   waits on the user stays in the foreground; and Cowork's telemetry block
 *   unless the user exports telemetry themselves (telemetry-choice.ts), since
 *   --settings outranks the user's settings and would take their telemetry
 *   over.
 * - `"ultracode": true` when Ultracode is on at a level other than xhigh
 *   (launch-args.ts, ultracodeCarrier).
 * - `autoMemoryDirectory`: the memory folder the sidecar names for the
 *   launch's project (GoCheckPick.auto_memory_directory), only when one is
 *   in effect. Claude Code reads the key from any settings scope, --settings
 *   included ("Storage location" in code.claude.com/docs/en/memory), and
 *   --settings outranks every settings file but a managed one. With no
 *   folder in effect the key is absent, so a value in one of the user's
 *   own settings files holds, else Claude Code's per-repository folder.
 *   Cowork never reads or writes inside the folder. The launcher leaves the
 *   key out, too, for a folder that reaches the tab environment's agent
 *   config (memoryFolderReachesConfig() below).
 *
 * It never sets statusLine (one passed with --settings replaces the user's
 * own), model, any authentication variable, or autoContinueAtUsageLimit.
 */

import { readdir, readlink, realpath, stat } from 'node:fs/promises';
import { basename, dirname, join, normalize, posix, resolve, win32 } from 'node:path';
import { COWORK_MCP_SERVER, OTLP_PATH, type HostedHarness } from '../../shared/factory-contract';
import type { ExtraFolderCheck, ExtraFolderLink } from '../../shared/factory-launch';
import {
  CLAUDE_CODE_INTERRUPT_HOOK_VERSION, CLAUDE_CODE_POST_MODEL_SWITCH_VERSION, claudeCodeAtLeast,
} from './claude-cli';
import type { ClaudeAsks } from './ask-rules';
import { PLAN_STOP_TOOL } from './cowork-hook';
import { claudeConfigLocations } from './permission-keys';
import { codexLocations } from './permission-reading';
import { coworkHookPath, coworkSendGatePath } from './session-files';
import type { TelemetryChoice } from './telemetry-choice';

export type { TelemetryChoice };

/* The allow rule every session gets: Cowork's own MCP tools run without an
   ask, except the ones ask-rules.ts names. */
export const COWORK_ALLOW_RULE = `mcp__${COWORK_MCP_SERVER}__*`;

/* Characters that make a folder's path mean more than the folder in a Claude
   Code path rule, which follows the gitignore pattern syntax, plus the
   parentheses that close the rule. A folder whose real path holds one gets
   no allow rule, so its edits keep asking, and an ask rule names a folder
   above it (askPattern() below). Mirrored in cowork-server's
   cowork/factory/worktree_edit_rules.py. */
export const RULE_PATH_SPECIALS = '*?[]\\!#()';

/* The paths inside a worktree whose edits keep asking after the user
   approves the writer's plan, and in auto mode, since each one runs code
   later: a `.git` pointer file can name a Git folder whose `core.fsmonitor`
   runs on the next `git status`, `.codex/` and `.agents/` change what a
   Codex agent in the same worktree runs, and `.mcp.json` starts MCP
   servers. Claude Code
   2.1.351 already asks for the `.git` file and `.mcp.json`, but not for
   `.codex/` or `.agents/`. Mirrored in cowork-server's
   cowork/factory/worktree_edit_rules.py. */
export const CARVE_OUTS = ['.git', '.codex/**', '.agents/**', '.mcp.json'] as const;

/* The tool every rule names. Claude Code applies an `Edit` rule to every
   tool that edits files, Write included. */
const RULE_TOOL = 'Edit';

/* The rules, written as settings.json takes them. */
export interface WorktreeEditRules {
  readonly allow: readonly string[];
  readonly ask: readonly string[];
}

export const NO_EDIT_RULES: WorktreeEditRules = { allow: [], ask: [] };

/* `realPath` when a rule can name it, else null: a path that is the root,
   holds a rule special character or a control character, or has a name
   that ends in a space, which gitignore drops. */
function ruleFolder(realPath: string): string | null {
  if (realPath === '/') return null;
  for (const char of realPath) {
    const code = char.codePointAt(0) ?? 0;
    if (RULE_PATH_SPECIALS.includes(char) || code < 0x20 || code === 0x7f) return null;
  }
  if (realPath.split('/').some((name) => name.endsWith(' '))) return null;
  return realPath;
}

/* The CARVE_OUTS ask rules inside the folder whose rule path is `pattern`,
   an absolute path or askPattern()'s answer. */
function carveOutAsks(pattern: string): string[] {
  return CARVE_OUTS.map((carveOut) => `${RULE_TOOL}(/${pattern}/${carveOut})`);
}

/* The path an ask rule names the real path `realPath` by, with its leading
   `/`: the path itself when ruleFolder() takes it, else the nearest folder
   above it that ruleFolder() takes followed by `/**`, which stands for the
   names below that folder. A path that isn't absolute on POSIX, or with no
   such folder above it, takes `/**`, which covers every folder. An ask rule
   on the answer covers the folder and may cover more, never less. An allow
   rule can leave out a folder that ruleFolder() refuses, since its edits
   then keep asking, but an ask rule that left one out would ask for
   nothing there. Mirrored as _ask_pattern() in cowork-server's
   cowork/factory/worktree_edit_rules.py. */
function askPattern(realPath: string): string {
  if (!realPath.startsWith('/')) return '/**';
  if (ruleFolder(realPath) !== null) return realPath;
  for (let folder = posix.dirname(realPath); folder !== '/'; folder = posix.dirname(folder)) {
    if (ruleFolder(folder) !== null) return `${folder}/**`;
  }
  return '/**';
}

/* The allow and ask rules for a writer's worktrees, each named by its real
   path, as cowork-server's worktree_edit_rules() names them in the
   approval's hook answer. A leading `//` makes a rule's path absolute. A
   folder that isn't absolute on POSIX, that ruleFolder() refuses, or that
   repeats one gets none, so its edits keep asking. The real path takes the
   nearest folder that exists, as Python's os.path.realpath does. */
export async function worktreeEditRules(
  folders: readonly string[], readRealPath: (folder: string) => Promise<string> = realpath,
): Promise<WorktreeEditRules> {
  const allow: string[] = [];
  const ask: string[] = [];
  for (const path of folders) {
    if (!path.startsWith('/')) continue;
    const real = ruleFolder(await realPathOfNearest(path, readRealPath));
    if (real === null) continue;
    const rule = `${RULE_TOOL}(/${real}/**)`;
    if (allow.includes(rule)) continue;
    allow.push(rule);
    ask.push(...carveOutAsks(real));
  }
  return { allow, ask };
}

/* The folders a Claude Code agent edits in, by who owns them. */
export interface AgentFolders {
  /* The worktrees and the private folder Cowork made for the agent. */
  readonly made: readonly string[];
  /* The folders it works in in place, which are the person's own: the
     Project's own folder, a folder the Project lists, or a checkout with no
     remote (in_place_folder in cowork-server's
     cowork/factory/work_item_repositories.py). */
  readonly inPlace: readonly string[];
}

export const NO_AGENT_FOLDERS: AgentFolders = { made: [], inPlace: [] };

/* The folders a launch's edit rules name. */
export interface LaunchEditFolders {
  /* The writer's worktrees whose edits the user's plan approval allows. */
  readonly approvedWorktrees: readonly string[];
  /* The folders of an agent that may run in auto mode, else
     NO_AGENT_FOLDERS. */
  readonly autoMode: AgentFolders;
}

/* A launch's edit rules: worktreeEditRules() of the worktrees the user's
   plan approval allows, and for an agent that may run in auto mode, ask
   rules on the folders auto mode would let it edit with no ask: CARVE_OUTS
   inside each folder Cowork made for it, and every edit inside each folder
   it works in in place, which may hold work that no Git history keeps. Each
   ask names its folder by askPattern() of the folder's real path, which
   resolves the nearest folder that exists as worktreeEditRules() does. No
   rule repeats. cowork-server's auto_mode_edit_asks() builds the same auto
   mode asks for an agent switched to auto mode from the Inbox. */
export async function launchEditRules(
  folders: LaunchEditFolders, readRealPath: (folder: string) => Promise<string> = realpath,
): Promise<WorktreeEditRules> {
  const approved = await worktreeEditRules(folders.approvedWorktrees, readRealPath);
  const pattern = async (path: string): Promise<string> => askPattern(
    path.startsWith('/') ? await realPathOfNearest(path, readRealPath) : path,
  );
  const ask = [...approved.ask];
  for (const path of folders.autoMode.made) ask.push(...carveOutAsks(await pattern(path)));
  for (const path of folders.autoMode.inPlace) ask.push(`${RULE_TOOL}(/${await pattern(path)}/**)`);
  return { allow: approved.allow, ask: [...new Set(ask)] };
}

/* The characters a Read rule's path can't hold as plain text: the glob
   characters of the rule's gitignore-style pattern, the backslash that
   escapes one, the parentheses that close the rule, and a line break. */
const READ_RULE_PATH_SPECIALS = /[*?[\]{}()\\\r\n]/;

/* The allow rule that lets the agent read everything under `folder`, an
   absolute path, with no ask: `Read(//<path>/**)`, where `//` starts an
   absolute path in Claude Code's rule syntax. It is a Read rule only, so
   the agent still asks before any write there, and the folder never goes
   in as an --add-dir, which would make it writable. null for a folder whose
   path holds a character the pattern or the rule would read as something
   other than itself (READ_RULE_PATH_SPECIALS), such as a Windows path's
   backslashes: a rule for it could grant more or less than the folder, so
   none goes in, and the agent asks before it reads there. */
export function readFolderRule(folder: string): string | null {
  const path = folder.replace(/^\/+/, '').replace(/\/+$/, '');
  /* The root itself would name the whole disk. */
  if (!folder.startsWith('/') || path === '' || READ_RULE_PATH_SPECIALS.test(folder)) return null;
  return `Read(//${path}/**)`;
}

/* What a path holds that a rule can't take as plain text: the characters a
   gitignore pattern reads as something else, the parentheses that close the
   rule, the comma between rules on a command line, a control character, and
   the space that ends a name, which gitignore drops. */
const REFUSED_PATH_SPECIALS = /[*?[\]{}()\\!#,\p{Cc}]| (?=\/|$)/gu;

/* A path as a rule spells it. Claude Code matches `C:\w` as `/c/w`. */
function rulePath(path: string): string {
  if (path.startsWith('/')) return path;
  return path.replace(/^([A-Za-z]):/, (_, drive: string) => `/${drive.toLowerCase()}`).replaceAll('\\', '/');
}

/* The deny rules that refuse the agent's edits inside each of `folders`,
   named by its real path. `?`, any one character but `/`, stands in for each
   character REFUSED_PATH_SPECIALS names, so no folder goes without its rule,
   and no rule reaches the folders above it, where the agent's own may be: an
   ask rule may name one of those (askPattern()), since that costs only an
   ask. The root gets none, since its rule would refuse every edit. */
export async function refusedEditRules(
  folders: readonly string[], readRealPath: (folder: string) => Promise<string> = realpath,
): Promise<readonly string[]> {
  const rules = await Promise.all(folders.map(async (folder) => {
    const path = rulePath(await realPathOfNearest(folder, readRealPath)).replace(REFUSED_PATH_SPECIALS, '?').replace(/^\/+|\/+$/g, '');
    return path === '' ? [] : [`${RULE_TOOL}(//${path}/**)`];
  }));
  return [...new Set(rules.flat())];
}

/* The sidecar listens on loopback only (SERVER_HOST in server-process.ts). */
const SIDECAR_HOST = '127.0.0.1';

export const PERMISSION_REQUEST_TIMEOUT_SECONDS = 86_400;
export const PERMISSION_REQUEST_STATUS = 'Waiting for an answer here or in Cowork';
export const OBSERVATIONAL_HOOK_TIMEOUT_SECONDS = 3;
export const SESSION_END_HOOK_TIMEOUT_SECONDS = 1.5;
/* ExitPlanMode's PostToolUse, whose answer may stop the agent for a restart:
   above cowork-hook.ts's PLAN_STOP_DEADLINE_MS, so the hook gives up before
   Claude Code does. */
export const PLAN_STOP_HOOK_TIMEOUT_SECONDS = 60;
/* The PostToolUse matchers: ExitPlanMode's own, and every other tool's.
   Claude Code reads a matcher of letters, digits, `_` and `|` as exact tool
   names, and any other as a JavaScript regular expression, which the second
   is. On Claude Code 2.1.337 and 2.1.350, a pair of entries written this way
   ran only the exact entry for its tool and only the other for any other
   tool. */
export const PLAN_STOP_MATCHER = PLAN_STOP_TOOL;
export const OTHER_TOOLS_MATCHER = `^(?!${PLAN_STOP_TOOL}$).*`;
/* The tool gate's hooks, which Claude Code awaits at each tool step: short,
   since the relay answers within ENTER_RECEIPT_WAIT_MS (hook-relay.ts). */
export const TOOL_GATE_HOOK_TIMEOUT_SECONDS = 2;
/* The tools that can reach another session, which the send gate judges and
   which an agent goes without where the gate can't hold. */
export const SEND_TOOLS: readonly string[] = ['SendMessage', 'SendFile'];
export const SEND_GATE_MATCHER = `^(${SEND_TOOLS.join('|')})$`;
/* Twice cowork-hook.ts's SEND_GATE_BUDGET_MS, so the gate refuses in its own
   words before Claude Code gives up on it. */
export const SEND_GATE_HOOK_TIMEOUT_SECONDS = 10;
/* The oldest Claude Code whose binary holds the PermissionDenied hook event.
   Below it the launch leaves that hook out of settings.json. */
export const CLAUDE_CODE_PERMISSION_DENIED_HOOK_VERSION = '2.1.337';

export const HOOK_EVENTS = [
  'SessionStart',
  'UserPromptSubmit',
  'PreToolUse',
  'PermissionRequest',
  'PermissionDenied',
  'PostToolUse',
  'PostToolUseFailure',
  'Notification',
  'Stop',
  'StopFailure',
  'Interrupt',
  'SubagentStart',
  'SubagentStop',
  'PreCompact',
  'PostCompact',
  'SessionEnd',
  'Elicitation',
  'PostModelSwitch',
] as const;
export type HookEvent = (typeof HOOK_EVENTS)[number];

export interface CommandHook {
  readonly type: 'command';
  readonly command: string;
  readonly timeout: number;
  readonly statusMessage?: string;
  readonly args?: readonly string[];
  readonly asyncRewake?: true;
  /* "block" makes a PreToolUse hook that fails or times out block the call,
     where by default the call goes on through the permission flow. */
  readonly onFailure?: 'block';
}

export interface HookMatcher {
  /* The tools the entry runs for; absent for every tool, or for an event
     that names none. */
  readonly matcher?: string;
  readonly hooks: readonly CommandHook[];
}

export interface SessionSettings {
  readonly hooks: Readonly<Partial<Record<HookEvent, readonly HookMatcher[]>>>;
  readonly permissions: {
    readonly allow: readonly string[];
    readonly ask: readonly string[];
    /* SEND_TOOLS where the send gate can't hold, and the input's
       refusedEdits. Absent with neither. */
    readonly deny?: readonly string[];
  };
  readonly env: Readonly<Record<string, string>>;
  readonly ultracode?: true;
  readonly autoMemoryDirectory?: string;
  readonly useAutoModeDuringPlan?: false;
  /* Set with the send gate and the read gate, which are hooks. Command-line
     settings outrank user, project and local settings, so a `true` in one of
     those can't turn a gate off, a worktree's own project file and one
     written during the session included; on Claude Code 2.1.351, a local `true` turned the
     gate off without it and didn't with it. Only managed settings outrank
     it. */
  readonly disableAllHooks?: false;
  /* Claude Code asks before a message to a session on another computer, in
     every permission mode. A `true` from any settings file holds. */
  readonly isolatePeerMachines: true;
}

export type SessionTelemetry =
  | { readonly choice: Extract<TelemetryChoice, 'cowork'>; readonly sidecarPort: number; readonly token: string }
  | { readonly choice: Extract<TelemetryChoice, 'user_exporter'> };

/* The Claude Code config folder a tab runs with, and the one the user's own
   sessions run with. They are one folder, except for a tab launched through
   MindsHub or resumed in another profile. */
export interface ClaudeConfigFolders {
  readonly tab: string;
  readonly personal: string;
}

export interface SessionSettingsInput {
  readonly accountHome: string;
  readonly sessionFolder: string;
  /* The `claude --version` read at the go, or null when it gave none; then
     PostModelSwitch, Interrupt and PermissionDenied, which need a known
     version, are left out. */
  readonly claudeVersion: string | null;
  /* gateHolds() in ask-rules.ts: the send gate goes in, else the deny rules
     in its place. The launch's arguments take the same answer. */
  readonly sendGateHolds: boolean;
  /* The Claude Code config folders the send gate looks for sessions in. */
  readonly configFolders: ClaudeConfigFolders;
  /* claudeAsks() in ask-rules.ts: the ask rules, and the read gate where it
     applies. */
  readonly asks: ClaudeAsks;
  readonly telemetry: SessionTelemetry;
  /* True when ultracodeCarrier() in launch-args.ts says 'settings'. */
  readonly ultracodeInSettings: boolean;
  /* The absolute memory folder in effect for the launch's project, or null
     for none. */
  readonly autoMemoryDirectory: string | null;
  /* The go's Ask in the Inbox. */
  readonly askFirst: boolean;
  /* launchEditRules() of the launch's folders: the writer's worktree edit
     rules once the user approved its plan, and the ask rules of an agent
     that may run in auto mode. NO_EDIT_RULES when neither holds. */
  readonly editRules: WorktreeEditRules;
  /* The folders the agent reads and never writes, as the go's or the
     relaunch's answer names them (GoCheckPick.read_folders). */
  readonly readFolders: readonly string[];
  /* refusedEditRules() of a sub-session's parent's folders
     (SubSessionLaunch.parent_folders), whose files its copy of the parent's
     conversation still names. The launch's arguments take the same rules. */
  readonly refusedEdits: readonly string[];
}

/* POSIX single quotes, so a path with a space or quote stays one word when
   Claude Code runs the hook command through the shell. */
function shellWord(value: string): string {
  return "'" + value.replaceAll("'", "'\\''") + "'";
}

export function hookCommand(accountHome: string, sessionFolder: string): string {
  return [coworkHookPath(accountHome), 'claude', sessionFolder].map(shellWord).join(' ');
}

/* A config folder as the send gate takes it (sendGateFolders() in
   cowork-hook.ts): normalized, with no slash at its end. */
function configFolderWord(folder: string): string {
  return normalize(folder).replace(/(?<=.)\/+$/, '');
}

export function sendGateCommand(accountHome: string, sessionFolder: string, folders: ClaudeConfigFolders): string {
  return [coworkSendGatePath(accountHome), sessionFolder, configFolderWord(folders.tab), configFolderWord(folders.personal)].map(shellWord).join(' ');
}

/* The send gate's PreToolUse entry. Claude Code reads its matcher as a
   JavaScript regular expression, as readGate()'s. */
function sendGate(input: SessionSettingsInput): HookMatcher {
  const command = sendGateCommand(input.accountHome, input.sessionFolder, input.configFolders);
  return { matcher: SEND_GATE_MATCHER, hooks: [{ type: 'command', command, timeout: SEND_GATE_HOOK_TIMEOUT_SECONDS, onFailure: 'block' }] };
}

function hookTimeout(event: HookEvent): number {
  if (event === 'PermissionRequest') return PERMISSION_REQUEST_TIMEOUT_SECONDS;
  if (event === 'SessionEnd') return SESSION_END_HOOK_TIMEOUT_SECONDS;
  if (event === 'PreToolUse' || event === 'PermissionDenied') return TOOL_GATE_HOOK_TIMEOUT_SECONDS;
  return OBSERVATIONAL_HOOK_TIMEOUT_SECONDS;
}

function telemetryEnv(telemetry: SessionTelemetry): Record<string, string> {
  if (telemetry.choice === 'user_exporter') return {};
  const { sidecarPort, token } = telemetry;
  if (!Number.isInteger(sidecarPort) || sidecarPort < 1 || sidecarPort > 65_535) throw new Error('Not a sidecar port');
  if (!/^[A-Za-z0-9_-]+$/.test(token)) throw new Error('Not a telemetry token');
  const endpoint = `http://${SIDECAR_HOST}:${sidecarPort}${OTLP_PATH}`;
  const headers = `Authorization=Bearer ${token}`;
  return {
    CLAUDE_CODE_ENABLE_TELEMETRY: '1',
    OTEL_LOGS_EXPORTER: 'otlp',
    OTEL_LOGS_EXPORT_INTERVAL: '1000',
    OTEL_METRICS_EXPORTER: 'otlp',
    OTEL_EXPORTER_OTLP_PROTOCOL: 'http/json',
    OTEL_EXPORTER_OTLP_ENDPOINT: endpoint,
    OTEL_EXPORTER_OTLP_LOGS_PROTOCOL: 'http/json',
    OTEL_EXPORTER_OTLP_LOGS_ENDPOINT: `${endpoint}/v1/logs`,
    OTEL_EXPORTER_OTLP_LOGS_HEADERS: headers,
    OTEL_EXPORTER_OTLP_METRICS_PROTOCOL: 'http/json',
    OTEL_EXPORTER_OTLP_METRICS_ENDPOINT: `${endpoint}/v1/metrics`,
    OTEL_EXPORTER_OTLP_METRICS_HEADERS: headers,
    OTEL_LOG_MANAGED_SETTINGS: '1',
  };
}

export function buildSessionSettings(input: SessionSettingsInput): SessionSettings {
  const deny = [
    ...(input.sendGateHolds ? [] : SEND_TOOLS),
    ...input.refusedEdits,
  ];
  const command = hookCommand(input.accountHome, input.sessionFolder);
  const atLeast = (minimum: string) => input.claudeVersion !== null && claudeCodeAtLeast(input.claudeVersion, minimum);
  const withModelSwitch = atLeast(CLAUDE_CODE_POST_MODEL_SWITCH_VERSION);
  const withInterrupt = atLeast(CLAUDE_CODE_INTERRUPT_HOOK_VERSION);
  const withPermissionDenied = atLeast(CLAUDE_CODE_PERMISSION_DENIED_HOOK_VERSION);
  const hooks: Partial<Record<HookEvent, readonly HookMatcher[]>> = {};
  for (const event of HOOK_EVENTS) {
    if (event === 'PostModelSwitch' && !withModelSwitch) continue;
    if (event === 'Interrupt' && !withInterrupt) continue;
    if (event === 'PermissionDenied' && !withPermissionDenied) continue;
    const hook: CommandHook = event === 'PermissionRequest'
      ? { type: 'command', command, timeout: hookTimeout(event), statusMessage: PERMISSION_REQUEST_STATUS }
      : { type: 'command', command, timeout: hookTimeout(event) };
    if (event === 'Stop') {
      hooks.Stop = [{ hooks: [hook, {
        type: 'command', command: join(input.accountHome, 'bin', 'cowork-mail'),
        args: ['wait', input.sessionFolder], asyncRewake: true, timeout: 86_400,
      }] }];
    } else if (event === 'PostToolUse') {
      hooks.PostToolUse = [
        { matcher: OTHER_TOOLS_MATCHER, hooks: [hook] },
        { matcher: PLAN_STOP_MATCHER, hooks: [{ type: 'command', command, timeout: PLAN_STOP_HOOK_TIMEOUT_SECONDS }] },
      ];
    } else if (event === 'PreToolUse') {
      hooks.PreToolUse = [
        { hooks: [hook] },
        ...(input.asks.readGate !== null ? [input.asks.readGate] : []),
        ...(input.sendGateHolds ? [sendGate(input)] : []),
      ];
    } else {
      hooks[event] = [{ hooks: [hook] }];
    }
  }
  return {
    hooks,
    ...(input.sendGateHolds ? { disableAllHooks: false as const } : {}),
    isolatePeerMachines: true,
    permissions: {
      allow: [
        COWORK_ALLOW_RULE,
        ...input.readFolders.flatMap((folder) => readFolderRule(folder) ?? []),
        ...input.editRules.allow,
      ],
      ask: [...input.asks.rules, ...input.editRules.ask],
      ...(deny.length > 0 ? { deny } : {}),
    },
    env: { CLAUDE_CODE_MCP_AUTO_BACKGROUND_MS: '0', ...telemetryEnv(input.telemetry) },
    ...(input.ultracodeInSettings ? { ultracode: true as const } : {}),
    ...(input.autoMemoryDirectory !== null ? { autoMemoryDirectory: input.autoMemoryDirectory } : {}),
    ...(input.askFirst ? { useAutoModeDuringPlan: false as const } : {}),
  };
}

/* `path` with the links in its nearest existing folder resolved, and the
   names below that folder, which don't exist yet, kept as written. A folder
   that can't be resolved, such as a link loop, keeps its name too.
   `readRealPath` reads each folder's real path, realpath() unless a check
   reads each folder once. The reads go through the file system's thread
   pool, so a slow volume holds only the check that reads it, never desktop
   main's thread. */
export async function realPathOfNearest(path: string, readRealPath: (folder: string) => Promise<string> = realpath): Promise<string> {
  const rest: string[] = [];
  let folder = path;
  for (;;) {
    try {
      return join(await readRealPath(folder), ...rest);
    } catch {
      const parent = dirname(folder);
      if (parent === folder) return path;
      rest.unshift(basename(folder));
      folder = parent;
    }
  }
}

/* A folder's file identity: its device and inode, read exactly. Any error
   reads as no identity, which leaves the path comparison alone to decide.
   That is safe here because the error that hides a folder from this check
   keeps Claude Code and Codex from writing there too, while failing closed
   would let one unreadable Library folder stop every launch, and
   cowork-server's codex_config.within skips a folder it can't stat the same
   way. */
async function folderIdentity(path: string): Promise<string | null> {
  try {
    const found = await stat(path, { bigint: true });
    return `${found.dev}:${found.ino}`;
  } catch {
    return null;
  }
}

/* The agent config folders a tab with the environment `env` loads, and the
   comparison every check against them makes:
   - Claude Code's config folder, which is $CLAUDE_CONFIG_DIR or else
     ~/.claude, and its plugins folder, which is
     $CLAUDE_CODE_PLUGIN_CACHE_DIR or else the config folder's plugins
     folder (claudeConfigLocations() in permission-keys.ts). A Claude Code
     tab loads these two.
   - Codex's home, which is $CODEX_HOME or else ~/.codex (codexLocations()
     in permission-reading.ts), and ~/.agents, whose skills Codex loads in
     every session. A Codex tab loads these two.
   The sidecar refuses these folders and more as its own environment names
   them, which it inherits from desktop main, while a tab runs with the login
   shell's (launch-env.ts), which may move them, so only desktop main can
   check the tab's. Each path compares absolute, with the links in its
   nearest existing folder resolved (realPathOfNearest() above), so a link to
   a config folder counts as that folder. macOS and Windows disks ignore case
   by default, and macOS ignores the Unicode form too, so on those platforms
   the comparison folds both. A path also counts as inside a folder when its
   resolved path, or a folder above that, is that folder by file identity, as
   cowork-server's codex_config.within compares them, so another spelling of
   an existing folder, such as macOS's /System/Volumes/Data path to it,
   counts as that folder, while a config folder named through a link inside
   a folder that points outside it doesn't. The links and identities are read
   only when `platform` is this computer's own, and once per path in each
   check. */
interface AgentConfigFolders {
  readonly claudeConfig: string;
  readonly claudePlugins: string;
  readonly codexHome: string;
  readonly agents: string;
  /* Whether `path` is `root` or sits inside it. */
  within(path: string, root: string): Promise<boolean>;
  /* Whether either folder is or sits inside the other. */
  overlaps(a: string, b: string): Promise<boolean>;
}

/* Reads `key` once per check: a second ask for the same path takes the
   first read. */
function readOnce<T>(read: (key: string) => Promise<T>): (key: string) => Promise<T> {
  const reads = new Map<string, Promise<T>>();
  return (key) => {
    let found = reads.get(key);
    if (found === undefined) {
      found = read(key);
      reads.set(key, found);
    }
    return found;
  };
}

function agentConfigFolders(
  env: Readonly<Record<string, string | undefined>>,
  homeDir: string,
  platform: NodeJS.Platform,
): AgentConfigFolders {
  const paths = platform === 'win32' ? win32 : posix;
  const foldsCase = platform === 'darwin' || platform === 'win32';
  const local = platform === process.platform;
  const realPathOnce = readOnce((folder) => realpath(folder));
  const resolveLinks = readOnce((path) => realPathOfNearest(path, realPathOnce));
  const identity = readOnce(folderIdentity);
  /* `path` absolute, with its links resolved on this computer. */
  const resolved = (path: string): Promise<string> => (local ? resolveLinks(paths.resolve(path)) : Promise.resolve(paths.resolve(path)));
  const comparable = async (path: string): Promise<string> => {
    const found = await resolved(path);
    return foldsCase ? found.normalize('NFC').toLowerCase() : found;
  };
  /* Whether `path`'s resolved path, or a folder above it, is `root` by file
     identity. */
  const withinByIdentity = async (path: string, root: string): Promise<boolean> => {
    const rootIdentity = await identity(await resolved(root));
    if (rootIdentity === null) return false;
    for (let folder = await resolved(path); ; folder = paths.dirname(folder)) {
      if (await identity(folder) === rootIdentity) return true;
      if (paths.dirname(folder) === folder) return false;
    }
  };
  const within = async (path: string, root: string): Promise<boolean> => {
    const relative = paths.relative(await comparable(root), await comparable(path));
    if (relative !== '..' && !relative.startsWith(`..${paths.sep}`) && !paths.isAbsolute(relative)) return true;
    return local && withinByIdentity(path, root);
  };
  const claude = claudeConfigLocations(env, homeDir);
  return {
    claudeConfig: claude.configDir,
    claudePlugins: claude.pluginsDir,
    codexHome: dirname(codexLocations(env, homeDir).configFile),
    agents: join(claude.home, '.agents'),
    within,
    overlaps: async (a, b) => await within(a, b) || await within(b, a),
  };
}

/* The agent config folder a folder reaches: Claude Code's config folder, or
   one of the others (agentConfigFolders() above). */
export type AgentConfigReach = 'claude_config' | 'agent_config';

/* An agent config folder that a folder is, holds or sits inside: which
   kind it is, and the folder as the tab's environment names it, such as
   $CLAUDE_CONFIG_DIR or ~/.agents. */
export interface AgentConfigOverlap {
  readonly reach: AgentConfigReach;
  readonly configFolder: string;
}

/* Whose agent config folders a check compares a folder with: a Claude Code
   tab's, a Codex tab's, or every harness's, for a folder any tab may meet. */
export type AgentConfigHarness = HostedHarness | 'every_harness';

/* The config folders `harness` loads, in the order a check asks them, each
   with the reach a check answers for it. Claude Code's config folder comes
   first. */
function harnessConfigFolders(config: AgentConfigFolders, harness: AgentConfigHarness): readonly AgentConfigOverlap[] {
  const claudeCode: AgentConfigOverlap[] = [
    { reach: 'claude_config', configFolder: config.claudeConfig },
    { reach: 'agent_config', configFolder: config.claudePlugins },
  ];
  const codex: AgentConfigOverlap[] = [
    { reach: 'agent_config', configFolder: config.codexHome },
    { reach: 'agent_config', configFolder: config.agents },
  ];
  if (harness === 'claude_code') return claudeCode;
  if (harness === 'codex_tab') return codex;
  return [...claudeCode, ...codex];
}

/* A check of folders against the agent config folders that `harness` loads
   in a tab with the environment `env`: for each folder, which of them it
   is, holds or sits inside, `claude_config` for Claude Code's config folder,
   its projects folder and every repository's memory folder in it included,
   which comes first, and `agent_config` for any of the others, each with
   the config folder's path. null when it overlaps none, as a notes folder
   beside them does. A Project's Library folder must overlap none: the agent
   writes its own files there with no ask, and the tab loads them. The
   launcher checks every Library folder against the folders the tab's own
   harness loads, as the environment its process gets names them, as soon
   as the go or relaunch answer names them (checkLibraryFolders in
   launcher.ts). One check reads each path's links and identity once, however
   many folders it compares. */
export function agentConfigCheck(
  env: Readonly<Record<string, string | undefined>>,
  homeDir: string,
  harness: AgentConfigHarness,
  platform: NodeJS.Platform = process.platform,
): (folder: string) => Promise<AgentConfigOverlap | null> {
  const config = agentConfigFolders(env, homeDir, platform);
  const folders = harnessConfigFolders(config, harness);
  return async (folder) => {
    for (const configFolder of folders) {
      if (await config.overlaps(folder, configFolder.configFolder)) return configFolder;
    }
    return null;
  };
}

/* Which agent config folder of every harness a tab with the environment
   `env` loads the folder `folder` is, holds or sits inside
   (agentConfigCheck() above). The Library folder row's Save asks desktop
   main this before it saves a folder, which any tab may meet
   (launch-wiring.ts). */
export function folderReachesAgentConfig(
  folder: string,
  env: Readonly<Record<string, string | undefined>>,
  homeDir: string,
  platform: NodeJS.Platform = process.platform,
): Promise<AgentConfigOverlap | null> {
  return agentConfigCheck(env, homeDir, 'every_harness', platform)(folder);
}

/* The folders inside an agent config folder that a harness loads files
   from: skills, subagents, commands, rules, and Codex's prompts. */
const LOADED_FOLDERS = ['skills', 'agents', 'commands', 'rules', 'prompts'] as const;

/* The read errors that say a folder holds nothing a harness loads: it isn't
   there, it isn't a folder, or this user can't read it, so the harness,
   which runs as the same user, can't read it either. Any other error, such
   as EIO or EMFILE, raises, so a failed read never passes as no links. */
const NOTHING_TO_READ: ReadonlySet<string> = new Set(['ENOENT', 'ENOTDIR', 'EACCES', 'EPERM', 'ELOOP']);

function errorCode(error: unknown): string | undefined {
  return error instanceof Error ? (error as NodeJS.ErrnoException).code : undefined;
}

/* The links directly inside `folder`, as full paths, sorted by name. */
async function linksIn(folder: string): Promise<string[]> {
  let names: string[];
  try {
    const entries = await readdir(folder, { withFileTypes: true });
    names = entries.filter((entry) => entry.isSymbolicLink()).map((entry) => entry.name);
  } catch (error) {
    if (NOTHING_TO_READ.has(errorCode(error) ?? '')) return [];
    throw error;
  }
  return names.sort().map((name) => join(folder, name));
}

/* Where `link` points, as an absolute path: a relative target resolves from
   the link's own folder. A target that doesn't exist still counts, since a
   harness loads whatever an agent later writes there. null when the link
   went away or stopped being a link after the folder's listing. */
async function linkTarget(link: string): Promise<string | null> {
  try {
    return resolve(dirname(link), await readlink(link));
  } catch (error) {
    const code = errorCode(error);
    if (code === 'ENOENT' || code === 'EINVAL') return null;
    throw error;
  }
}

/* A link a harness loads through, and where it points. */
interface LoadedLink {
  readonly link: ExtraFolderLink;
  readonly target: string;
}

/* The links inside the agent config folders `config` names: those directly
   inside Claude Code's config folder, Codex's home and ~/.agents, such as a
   settings.json or a skills folder linked from a dotfiles folder, and those
   directly inside each one's LOADED_FOLDERS, such as one skill linked from
   a prompts folder. Claude Code's come first. A link inside a linked
   LOADED_FOLDERS folder counts too, since the harness reads through it. */
async function loadedLinks(config: AgentConfigFolders): Promise<LoadedLink[]> {
  const folders: ReadonlyArray<readonly [ExtraFolderLink['harness'], string]> = [
    ['claude_code', config.claudeConfig], ['codex', config.codexHome], ['codex', config.agents],
  ];
  const found: LoadedLink[] = [];
  for (const [harness, folder] of folders) {
    const links = await linksIn(folder);
    for (const name of LOADED_FOLDERS) links.push(...await linksIn(join(folder, name)));
    for (const link of links) {
      const target = await linkTarget(link);
      if (target !== null) found.push({ link: { harness, link }, target });
    }
  }
  return found;
}

/* Desktop main's check of a Project's extra folders against the agent
   config folders a tab with the environment `env` loads, one answer per
   folder in `folders`' order (ExtraFolderCheck in
   src/shared/factory-launch.ts). A folder that is, holds or sits inside one
   of every harness's config folders (agentConfigCheck() above) answers
   config_folder. Otherwise the folder answers links when it is, holds or
   sits inside what a link inside those config folders points to, as a
   prompts folder whose skills ~/.claude/skills links to does, since every
   agent of the Project could then change what the user's own sessions
   load. The links are read once per check, and only on this computer's own
   platform. */
export async function checkExtraFolders(
  folders: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
  homeDir: string,
  platform: NodeJS.Platform = process.platform,
): Promise<ExtraFolderCheck[]> {
  const config = agentConfigFolders(env, homeDir, platform);
  const configFolders = harnessConfigFolders(config, 'every_harness');
  const links = platform === process.platform ? await loadedLinks(config) : [];
  return Promise.all(folders.map(async (folder): Promise<ExtraFolderCheck> => {
    for (const { configFolder } of configFolders) {
      if (await config.overlaps(folder, configFolder)) return { kind: 'config_folder' };
    }
    const held: ExtraFolderLink[] = [];
    for (const { link, target } of links) {
      if (await config.overlaps(folder, target)) held.push(link);
    }
    return held.length > 0 ? { kind: 'links', links: held } : { kind: 'clear' };
  }));
}

/* Whether Claude Code's memory folder `folder` reaches the agent config that
   a tab with the environment `env` loads, so that an agent could rewrite it
   unasked: Claude Code writes any Markdown file under its memory folder with
   no permission ask. The folder reaches that config when it is, holds or
   sits inside one of agentConfigFolders(), compared as that says. A folder
   strictly inside Claude Code's config folder's projects folder is the
   exception, since Claude Code keeps each repository's own auto memory
   there. The projects folder itself spans every repository's memory, so it
   counts. The sidecar refuses these folders and more, when it stores a
   memory folder and again at each launch (memory_folder_refusal() in
   cowork-server's cowork/factory/standards.py). */
export async function memoryFolderReachesConfig(
  folder: string,
  env: Readonly<Record<string, string | undefined>>,
  homeDir: string,
  platform: NodeJS.Platform = process.platform,
): Promise<boolean> {
  const config = agentConfigFolders(env, homeDir, platform);
  for (const other of [config.claudePlugins, config.codexHome, config.agents]) {
    if (await config.overlaps(folder, other)) return true;
  }
  const projects = (platform === 'win32' ? win32 : posix).join(config.claudeConfig, 'projects');
  const insideProjects = await config.within(folder, projects) && !await config.within(projects, folder);
  return !insideProjects && await config.overlaps(folder, config.claudeConfig);
}
