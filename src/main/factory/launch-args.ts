/*
 * The argument list desktop main spawns the user's own `claude` with, one
 * argument per element:
 *
 *   --name <name> --session-id <uuid>
 *   --settings <folder>/settings.json --mcp-config <folder>/mcp.json
 *   --plugin-dir <folder>/plugin [--disallowedTools <rule>...]
 *   --append-system-prompt-file <folder>/memory.md
 *   [--model <id>] [--effort <level>] [--permission-mode <mode>]
 *   [--add-dir <dir>]... -- <start line>
 *
 * Where the send gate can't hold (gateHolds() in ask-rules.ts),
 * --disallowedTools takes SEND_TOOLS away beside settings.json's deny rules,
 * and it refuses a sub-session's edits in its parent's folders the same way.
 * Under managed settings that set allowManagedPermissionRulesOnly, Claude Code
 * ignores every permission rule in a --settings file and keeps the command
 * line's (code.claude.com/docs/en/settings-reference). Before 2.1.257 it drops
 * the command line's at the first settings reload under that key. The option
 * takes every argument up to the next one, so a flag always follows it.
 *
 * Under managed settings that set disableSideloadFlags, Claude Code exits 1
 * on --plugin-dir and --mcp-config, so a launch whose Cowork tools aren't
 * `flags` leaves both out and keeps every other argument. The skills and the
 * MCP server then come from the worktree (worktree-sideload.ts), or not at
 * all for an agent with no worktree.
 *
 * The start line goes last, as one argument after `--`, so claude reads it
 * as the launch prompt and never as an option: a start line of
 * `--dangerously-skip-permissions` is a prompt with that text. Cowork never
 * types the first prompt into the terminal, so the go is the only thing that
 * starts the session.
 *
 * claude still dispatches on its first operand after `--` (Claude Code
 * 2.1.335's commander, the dispatch in #c), so a start line that is exactly a
 * subcommand word would run that subcommand instead of a session: `update`
 * or `install` would rewrite the user's Claude Code install. Such a start
 * line is refused, as is one that is exactly a flag word claude reads from
 * anywhere in its arguments, past `--` too.
 *
 * A relaunch passes the same flags with no `--` and no start line
 * (buildClaudeSessionArgs, which resume-args.ts builds on).
 */

import { isAbsolute } from 'node:path';
import { CLAUDE_EFFORT_LEVELS, isOneOf, MODEL_ID_PATTERN, PERMISSION_MODE_FLAGS, type ClaudeEffortLevel, type CoworkTools, type LaunchFailedReason } from '../../shared/factory-contract';
import { isRefusedStartLine } from '../../shared/factory-start-line';
export { CLAUDE_ARGV_FLAG_WORDS, CLAUDE_COMMAND_WORDS, isRefusedStartLine } from '../../shared/factory-start-line';
import { sessionFilePaths, type SessionFilePaths } from './session-files';
import { SEND_TOOLS } from './session-settings';

export { CLAUDE_EFFORT_LEVELS, type ClaudeEffortLevel };

/* The effort level Ultracode rides on as a flag: `--effort ultracode` is
   claude's alias for xhigh with Ultracode on. */
const ULTRACODE_FLAG_LEVEL: ClaudeEffortLevel = 'xhigh';


export interface ClaudeArgsInput {
  /* The go check's name, unique among the project's open launches. */
  readonly name: string;
  /* The UUID Claude Code keeps this conversation under (HostedTab.harness_session_id). */
  readonly harnessSessionId: string;
  /* The parent's conversation a sub-session starts as a copy of. */
  readonly forkOf?: string | null;
  /* The session's folder, which holds every file the flags name. */
  readonly sessionFolder: string;
  /* null leaves the harness default: no flag. */
  readonly model: string | null;
  readonly effort: string | null;
  readonly ultracode: boolean;
  /* null keeps the user's own Claude Code setting: no flag. */
  readonly permissionMode: string | null;
  /* Each passed as --add-dir, in order: the other repositories' worktrees,
     then the Project's extra folders the launcher checked right before the
     spawn. */
  readonly extraDirs: readonly string[];
  /* Only `flags` passes --plugin-dir and --mcp-config. */
  readonly coworkTools: CoworkTools;
  readonly pluginDisabled?: boolean;
  /* gateHolds() in ask-rules.ts: false passes SEND_TOOLS with
     --disallowedTools. */
  readonly sendGateHolds: boolean;
  /* As SessionSettingsInput.refusedEdits, passed with --disallowedTools. */
  readonly refusedEdits: readonly string[];
  readonly startLine: string;
}

/* The conversation a launch opens: `new` starts one under the id with
   --session-id, and `resume` reopens the one Claude Code keeps under it with
   --resume. A `new` one with `forkOf` starts as a copy of the conversation
   that names, which Claude Code leaves as it is. */
export type ClaudeConversation =
  | { readonly kind: 'new'; readonly harnessSessionId: string; readonly forkOf?: string | null }
  | { readonly kind: 'resume'; readonly harnessSessionId: string };

/* Every flag of a launch but the start line. */
export interface ClaudeSessionArgsInput {
  readonly name: string;
  readonly conversation: ClaudeConversation;
  readonly sessionFolder: string;
  /* null leaves the harness default: no flag. */
  readonly model: string | null;
  readonly effort: string | null;
  readonly ultracode: boolean;
  /* null keeps the user's own Claude Code setting: no flag. */
  readonly permissionMode: string | null;
  readonly extraDirs: readonly string[];
  /* Only `flags` passes --plugin-dir and --mcp-config. */
  readonly coworkTools: CoworkTools;
  readonly pluginDisabled?: boolean;
  /* gateHolds() in ask-rules.ts: false passes SEND_TOOLS with
     --disallowedTools. */
  readonly sendGateHolds: boolean;
  /* As SessionSettingsInput.refusedEdits, passed with --disallowedTools. */
  readonly refusedEdits: readonly string[];
}

/* Where Ultracode goes: nowhere when it is off, `--effort ultracode` at
   xhigh, and `"ultracode": true` in settings.json at any other level or at
   the default effort. */
export type UltracodeCarrier = 'off' | 'effort_flag' | 'settings';

export type ClaudeArgsRefusal = 'start_line' | 'model' | 'effort' | 'permission_mode';

export type ClaudeArgsResult =
  | { readonly ok: true; readonly args: readonly string[]; readonly ultracode: UltracodeCarrier }
  | { readonly ok: false; readonly refused: ClaudeArgsRefusal };

/* The reason the launch-failed route records for each refusal. */
export const ARGS_REFUSAL_REASONS: Readonly<Record<ClaudeArgsRefusal, LaunchFailedReason>> = {
  start_line: 'start_line_refused',
  model: 'model_refused',
  effort: 'effort_refused',
  permission_mode: 'permission_mode_refused',
};

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function ultracodeCarrier(effort: ClaudeEffortLevel | null, ultracode: boolean): UltracodeCarrier {
  if (!ultracode) return 'off';
  return effort === ULTRACODE_FLAG_LEVEL ? 'effort_flag' : 'settings';
}

/* The session's files, once the values desktop main made itself check out.
   A bad one is a bug, not a pick, so it throws. */
function launchFiles(input: Pick<ClaudeSessionArgsInput, 'name' | 'conversation' | 'sessionFolder' | 'extraDirs'>): SessionFilePaths {
  if (input.name === '' || input.name.includes('\0')) throw new Error('The session name must be non-empty text');
  if (!UUID_PATTERN.test(input.conversation.harnessSessionId)) {
    throw new Error(`${conversationFlag(input.conversation)} needs a lowercase UUID`);
  }
  if (input.conversation.kind === 'new' && input.conversation.forkOf && !UUID_PATTERN.test(input.conversation.forkOf)) {
    throw new Error('--fork-session needs the lowercase UUID of the conversation it copies');
  }
  for (const dir of input.extraDirs) {
    if (!isAbsolute(dir) || dir.includes('\0')) throw new Error('Each --add-dir must be an absolute path');
  }
  return sessionFilePaths(input.sessionFolder);
}

function conversationFlag(conversation: ClaudeConversation): '--session-id' | '--resume' {
  return conversation.kind === 'new' ? '--session-id' : '--resume';
}

/* The hosted process's actual argv ends its options before the user's start line.
   A plan-mode process can offer bypass independently of its current mode. */
export function claudeBypassAvailable(args: readonly string[], effectiveMode: string | null): boolean {
  const end = args.indexOf('--');
  const flags = end < 0 ? args : args.slice(0, end);
  return effectiveMode === 'bypassPermissions' || flags.includes('--allow-dangerously-skip-permissions')
    || flags.includes('--dangerously-skip-permissions');
}

function sessionArgs(input: ClaudeSessionArgsInput, files: SessionFilePaths): ClaudeArgsResult {
  if (input.model !== null && !MODEL_ID_PATTERN.test(input.model)) return { ok: false, refused: 'model' };
  if (input.effort !== null && !isOneOf(CLAUDE_EFFORT_LEVELS, input.effort)) return { ok: false, refused: 'effort' };
  if (input.permissionMode !== null && !isOneOf(PERMISSION_MODE_FLAGS, input.permissionMode)) {
    return { ok: false, refused: 'permission_mode' };
  }
  const effort = input.effort;
  const ultracode = ultracodeCarrier(effort, input.ultracode);
  const denied = [...(input.sendGateHolds ? [] : [SEND_TOOLS.join(',')]), ...input.refusedEdits];

  const args = [
    '--name', input.name,
    ...(input.conversation.kind === 'new' && input.conversation.forkOf ? ['--resume', input.conversation.forkOf, '--fork-session'] : []),
    conversationFlag(input.conversation), input.conversation.harnessSessionId,
    '--settings', files.settings,
    ...(input.coworkTools === 'flags' ? ['--mcp-config', files.mcpConfig] : []),
    ...(input.coworkTools === 'flags' && !input.pluginDisabled ? ['--plugin-dir', files.pluginDir] : []),
    ...(denied.length > 0 ? ['--disallowedTools', ...denied] : []),
    '--append-system-prompt-file', files.memory,
  ];
  if (input.model !== null) args.push('--model', input.model);
  if (effort !== null) args.push('--effort', ultracode === 'effort_flag' ? 'ultracode' : effort);
  if (input.permissionMode !== null) args.push('--permission-mode', input.permissionMode);
  for (const dir of input.extraDirs) args.push('--add-dir', dir);
  return { ok: true, args, ultracode };
}

/* A launch's flags with no start line: claude opens the conversation and
   waits at its prompt. resume-args.ts builds a relaunch's lists with it. */
export function buildClaudeSessionArgs(input: ClaudeSessionArgsInput): ClaudeArgsResult {
  return sessionArgs(input, launchFiles(input));
}

export function buildClaudeArgs(input: ClaudeArgsInput): ClaudeArgsResult {
  const session: ClaudeSessionArgsInput = { ...input, conversation: { kind: 'new', harnessSessionId: input.harnessSessionId, forkOf: input.forkOf } };
  const files = launchFiles(session);
  if (isRefusedStartLine(input.startLine)) return { ok: false, refused: 'start_line' };
  const result = sessionArgs(session, files);
  return result.ok ? { ...result, args: [...result.args, '--', input.startLine] } : result;
}
