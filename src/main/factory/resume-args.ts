/*
 * The argument lists desktop main relaunches a hosted Claude Code agent with,
 * after a quit, a crash or the process's own exit:
 *
 *   --name <name> --resume <harness session id>
 *   --settings <folder>/settings.json --mcp-config <folder>/mcp.json
 *   --plugin-dir <folder>/plugin [--disallowedTools SendMessage,SendFile]
 *   --append-system-prompt-file <folder>/memory.md
 *   [--model <id>] [--effort <level>] [--permission-mode <mode>] [--add-dir <dir>]...
 *
 * --resume takes the model of the conversation's last reply, so a resume
 * passes --model only for the sidecar's resume_model: a model the user picked
 * with /model after the last turn, which that reply doesn't carry yet. Else it
 * passes no --model, and the conversation keeps its own. It passes the effort
 * only while the row's resume_effort is set: once an event reported another
 * level, the conversation keeps that one. Ultracode rides on the effort, so it
 * is passed only with it.
 *
 * When the newest conversation has nothing to resume (the sidecar's
 * conversation_empty: a first start, or a /clear, with no turn since), a fresh
 * session starts instead: --session-id with a new id and the agent's current
 * model pick. Its effort is the row's resume_effort, with Ultracode only
 * beside it, as a resume passes them: the pick's effort is the launch's level
 * after an /effort change, which no hook reports. A first start with no turn
 * still has the launch's level as its resume_effort. A conversation that
 * /resume or /branch opened holds history from its first moment, so it is
 * resumed even before its first turn.
 *
 * Each --add-dir names one of the other repositories' worktrees
 * (RelaunchAnswer.extra_dirs), then one of the Project's extra folders as the
 * list stands now (RelaunchAnswer.extra_folders, which the launcher checked
 * and stripped of any worktree), so a folder taken off the list is gone from
 * the relaunch.
 *
 * --disallowedTools goes in where the send gate can't hold, as on a first
 * launch (launch-args.ts).
 *
 * Neither list carries `--` or a start line, so claude opens the conversation
 * and waits at its prompt: nothing starts a turn until the user types. A
 * reopen with a tray send's notes is the one exception: its list ends with
 * `--` and the send's message, which the first launch's start line check
 * (isRefusedStartLine) passes, so the reopened writer's first turn reads the
 * notes.
 */

import type { ClaudeRelaunchAnswer, CoworkTools, HeldPlanGo, PermissionModeFlag } from '../../shared/factory-contract';
import {
  buildClaudeSessionArgs,
  isRefusedStartLine,
  type ClaudeArgsRefusal,
  type ClaudeArgsResult,
  type UltracodeCarrier,
} from './launch-args';
import type { TranscriptMode } from './transcript-mode';

export interface ClaudeResumeArgsInput {
  readonly name: string;
  /* The conversation --resume reopens (HostedTab.harness_session_id). */
  readonly harnessSessionId: string;
  readonly sessionFolder: string;
  /* HostedTab.resume_effort: null passes no --effort and no Ultracode. */
  readonly resumeEffort: string | null;
  /* The sidecar's resume_model: null passes no --model. */
  readonly resumeModel: string | null;
  readonly ultracode: boolean;
  /* From resumePermissionMode. */
  readonly permissionMode: PermissionModeFlag | null;
  readonly extraDirs: readonly string[];
  readonly coworkTools: CoworkTools;
  readonly pluginDisabled?: boolean;
  /* As ClaudeSessionArgsInput.sendGateHolds. */
  readonly sendGateHolds: boolean;
}

/* `ultracode` says where Ultracode goes: settings.json carries
   `"ultracode": true` only when it is 'settings'. */
export function buildClaudeResumeArgs(input: ClaudeResumeArgsInput): ClaudeArgsResult {
  return buildClaudeSessionArgs({
    name: input.name,
    conversation: { kind: 'resume', harnessSessionId: input.harnessSessionId },
    sessionFolder: input.sessionFolder,
    model: input.resumeModel,
    effort: input.resumeEffort,
    ultracode: input.resumeEffort !== null && input.ultracode,
    permissionMode: input.permissionMode,
    extraDirs: input.extraDirs,
    coworkTools: input.coworkTools, pluginDisabled: input.pluginDisabled, sendGateHolds: input.sendGateHolds,
  });
}

export interface ClaudeFreshArgsInput {
  readonly name: string;
  /* The new conversation's id, which the hosted-tab row then records. */
  readonly harnessSessionId: string;
  readonly sessionFolder: string;
  /* The agent's current model pick. */
  readonly model: string | null;
  /* HostedTab.resume_effort: null passes no --effort and no Ultracode. */
  readonly effort: string | null;
  readonly ultracode: boolean;
  readonly permissionMode: PermissionModeFlag | null;
  readonly extraDirs: readonly string[];
  readonly coworkTools: CoworkTools;
  readonly pluginDisabled?: boolean;
  /* As ClaudeSessionArgsInput.sendGateHolds. */
  readonly sendGateHolds: boolean;
}

export function buildClaudeFreshArgs(input: ClaudeFreshArgsInput): ClaudeArgsResult {
  return buildClaudeSessionArgs({
    name: input.name,
    conversation: { kind: 'new', harnessSessionId: input.harnessSessionId },
    sessionFolder: input.sessionFolder,
    model: input.model,
    effort: input.effort,
    ultracode: input.effort !== null && input.ultracode,
    permissionMode: input.permissionMode,
    extraDirs: input.extraDirs,
    coworkTools: input.coworkTools, pluginDisabled: input.pluginDisabled, sendGateHolds: input.sendGateHolds,
  });
}

/* The names Claude Code gives its own ask-first mode. */
const MANUAL_PERMISSION_MODES: readonly string[] = ['default', 'manual'];

export interface ResumePermissionInput {
  /* The agent's own permission pick from its next-agent ask. */
  readonly pick: PermissionModeFlag | null;
  /* lastPermissionMode's reading of the transcript (transcript-mode.ts).
     Shift+Tab fires no hook, and Claude Code writes the transcript's entry,
     so a mode found there wins over the hook's value, plan aside. */
  readonly transcriptMode: TranscriptMode;
  /* The mode the last hook reported (RelaunchAnswer.permission_mode). Claude
     Code writes the transcript's entry only at its next metadata flush, so
     after EnterPlanMode, or a go on the plan, the entry still names the mode
     before it, while the hook's value is exact from the first hook after. */
  readonly hookMode: PermissionModeFlag | null;
  /* The mode a held approval of the agent's plan starts it in
     (ClaudeRelaunchAnswer.held_plan_go), or null on any other relaunch. */
  readonly heldPlanGoMode: HeldPlanGo['permission_mode'] | null;
}

/* The relaunch's --permission-mode: the held approval's mode on each start
   that carries out an approval that held the agent in plan mode for new
   picks, which is every relaunch of the plan's conversation until a prompt
   starts a turn (ClaudeRelaunchAnswer.held_plan_go). Else `plan` while the
   last hook reported plan mode, so an agent waiting on its plan's go keeps
   waiting after a restore or Resume, whatever its pick. Else the agent's own pick, else
   `default` when the last mode was Claude Code's manual mode, which a launch
   without the flag would replace with the user's default mode, else none. An
   unreadable transcript may hold a Shift+Tab into manual mode that the hook
   never saw, so it passes `default` too, the stricter of the two. */
export function resumePermissionMode(input: ResumePermissionInput): PermissionModeFlag | null {
  if (input.heldPlanGoMode !== null) return input.heldPlanGoMode;
  if (input.hookMode === 'plan') return 'plan';
  if (input.pick !== null) return input.pick;
  const { transcriptMode } = input;
  if (transcriptMode.kind === 'unreadable') return 'default';
  const last = transcriptMode.kind === 'mode' ? transcriptMode.mode : input.hookMode;
  return last !== null && MANUAL_PERMISSION_MODES.includes(last) ? 'default' : null;
}

export interface RelaunchArgsInput {
  /* A Claude Code answer, which always names its conversation. */
  readonly answer: ClaudeRelaunchAnswer;
  readonly sessionFolder: string;
  /* lastPermissionMode's answer for answer.harness_session_id. */
  readonly transcriptMode: TranscriptMode;
  /* The id a fresh session starts under, used only when the newest
     conversation is empty. */
  readonly newHarnessSessionId: string;
  /* How this relaunch gives the agent Cowork's tools (sideloadDelivery). */
  readonly coworkTools: CoworkTools;
  readonly pluginDisabled?: boolean;
  /* As ClaudeSessionArgsInput.sendGateHolds. */
  readonly sendGateHolds: boolean;
  /* The Project's extra folders the launcher checked, without any that is
     the working folder or a worktree, passed with --add-dir after
     answer.extra_dirs. */
  readonly extraFolders: readonly string[];
  /* A reopen's prompt, the tray send's message, passed after `--`. */
  readonly prompt?: string;
}

export type RelaunchArgsResult =
  | {
    readonly ok: true;
    readonly args: readonly string[];
    readonly ultracode: UltracodeCarrier;
    /* The conversation the process runs: the answer's, or the new one. */
    readonly harnessSessionId: string;
    readonly fresh: boolean;
    /* The --permission-mode the list carries, or null when it carries none. */
    readonly permissionMode: PermissionModeFlag | null;
  }
  | { readonly ok: false; readonly refused: ClaudeArgsRefusal };

/* The relaunch's list from the sidecar's answer: a fresh session when the
   newest conversation is empty, else a resume of it. */
export function buildRelaunchArgs(input: RelaunchArgsInput): RelaunchArgsResult {
  const { answer, prompt } = input;
  if (prompt !== undefined && isRefusedStartLine(prompt)) return { ok: false, refused: 'start_line' };
  const permissionMode = resumePermissionMode({
    pick: answer.permission_pick, transcriptMode: input.transcriptMode, hookMode: answer.permission_mode,
    heldPlanGoMode: answer.held_plan_go?.permission_mode ?? null,
  });
  const fresh = answer.conversation_empty;
  const harnessSessionId = fresh ? input.newHarnessSessionId : answer.harness_session_id;
  const extraDirs = [...answer.extra_dirs, ...input.extraFolders];
  const result = fresh
    ? buildClaudeFreshArgs({
      name: answer.name, harnessSessionId, sessionFolder: input.sessionFolder, model: answer.model,
      effort: answer.resume_effort, ultracode: answer.ultracode, permissionMode, extraDirs,
      coworkTools: input.coworkTools, pluginDisabled: input.pluginDisabled, sendGateHolds: input.sendGateHolds,
    })
    : buildClaudeResumeArgs({
      name: answer.name, harnessSessionId, sessionFolder: input.sessionFolder, resumeEffort: answer.resume_effort,
      resumeModel: answer.resume_model, ultracode: answer.ultracode, permissionMode, extraDirs,
      coworkTools: input.coworkTools, pluginDisabled: input.pluginDisabled, sendGateHolds: input.sendGateHolds,
    });
  if (!result.ok) return result;
  return { ...result, args: prompt === undefined ? result.args : [...result.args, '--', prompt], harnessSessionId, fresh, permissionMode };
}
