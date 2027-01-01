/*
 * The argument lists desktop main relaunches a hosted Claude Code agent with,
 * after a quit, a crash or the process's own exit:
 *
 *   --name <name> --resume <harness session id>
 *   --settings <folder>/settings.json --mcp-config <folder>/mcp.json
 *   --plugin-dir <folder>/plugin [--disallowedTools <rule>...]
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
 * --disallowedTools goes in where the send gate can't hold and for a
 * sub-session, as on a first launch (launch-args.ts).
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
  /* As ClaudeSessionArgsInput.refusedEdits. */
  readonly refusedEdits: readonly string[];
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
    coworkTools: input.coworkTools, pluginDisabled: input.pluginDisabled, sendGateHolds: input.sendGateHolds, refusedEdits: input.refusedEdits,
  });
}

export interface ClaudeFreshArgsInput {
  readonly name: string;
  /* The new conversation's id, which the hosted-tab row then records. */
  readonly harnessSessionId: string;
  /* As ClaudeArgsInput.forkOf. */
  readonly forkOf?: string | null;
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
  /* As ClaudeSessionArgsInput.refusedEdits. */
  readonly refusedEdits: readonly string[];
}

export function buildClaudeFreshArgs(input: ClaudeFreshArgsInput): ClaudeArgsResult {
  return buildClaudeSessionArgs({
    name: input.name,
    conversation: { kind: 'new', harnessSessionId: input.harnessSessionId, forkOf: input.forkOf },
    sessionFolder: input.sessionFolder,
    model: input.model,
    effort: input.effort,
    ultracode: input.effort !== null && input.ultracode,
    permissionMode: input.permissionMode,
    extraDirs: input.extraDirs,
    coworkTools: input.coworkTools, pluginDisabled: input.pluginDisabled, sendGateHolds: input.sendGateHolds, refusedEdits: input.refusedEdits,
  });
}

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
  /* The mode this run last saw the agent in (HostedAgentInfo.currentMode),
     from its hooks and, after a Shift+Tab, its footer, or null when this run
     saw none, as after Cowork restarted. It is newer than the two above. */
  readonly currentMode: string | null;
  /* The pick wins over the mode the agent was last in
     (ClaudeRelaunchAnswer.permission_pick_holds). */
  readonly pickHolds: boolean;
  /* The mode a held approval of the agent's plan starts it in
     (ClaudeRelaunchAnswer.held_plan_go), or null on any other relaunch. */
  readonly heldPlanGoMode: HeldPlanGo['permission_mode'] | null;
}

/* The modes a relaunch brings back as the user left them. Plan mode comes
   back only from a source that is exact about it (resumePermissionMode), and
   a mode that skips every ask only from the agent's pick or the user's own
   settings. */
const KEPT_MODES: Readonly<Record<string, PermissionModeFlag>> = {
  default: 'default', manual: 'default', acceptEdits: 'acceptEdits', auto: 'auto',
};

/* The relaunch's --permission-mode: the held approval's mode on each start
   that carries out an approval that held the agent in plan mode for new
   picks, which is every relaunch of the plan's conversation until a prompt
   starts a turn (ClaudeRelaunchAnswer.held_plan_go). Else `plan` while the
   agent was last in plan mode, so one that waits on its plan's go keeps
   waiting after a restore or Resume, whatever its pick. The transcript alone
   never says `plan`, since its entry can still name the mode before a go.
   Else the pick where the sidecar says it holds. Else the mode the agent was
   last in, so the user's own Shift+Tab outlives a Resume. Else the pick, and
   with none no flag, which leaves the user's default mode. A transcript that
   can't be read, with no mode seen in this run, may hold a Shift+Tab into
   manual mode, so it passes the pick, else `default`, the strictest. */
export function resumePermissionMode(input: ResumePermissionInput): PermissionModeFlag | null {
  if (input.heldPlanGoMode !== null) return input.heldPlanGoMode;
  const { transcriptMode, currentMode, hookMode, pick } = input;
  if ((currentMode ?? hookMode) === 'plan') return 'plan';
  if (input.pickHolds) return pick;
  if (currentMode === null && transcriptMode.kind === 'unreadable') return pick ?? 'default';
  const last = currentMode ?? (transcriptMode.kind === 'mode' ? transcriptMode.mode : hookMode);
  return (last !== null && Object.hasOwn(KEPT_MODES, last) ? KEPT_MODES[last] : null) ?? pick;
}

export interface RelaunchArgsInput {
  /* A Claude Code answer, which always names its conversation. */
  readonly answer: ClaudeRelaunchAnswer;
  readonly sessionFolder: string;
  /* lastPermissionMode's answer for answer.harness_session_id. */
  readonly transcriptMode: TranscriptMode;
  /* ResumePermissionInput.currentMode. */
  readonly currentMode: string | null;
  /* The id a fresh session starts under, used only when the newest
     conversation is empty. */
  readonly newHarnessSessionId: string;
  /* How this relaunch gives the agent Cowork's tools (sideloadDelivery). */
  readonly coworkTools: CoworkTools;
  readonly pluginDisabled?: boolean;
  /* As ClaudeSessionArgsInput.sendGateHolds. */
  readonly sendGateHolds: boolean;
  /* As ClaudeSessionArgsInput.refusedEdits. */
  readonly refusedEdits: readonly string[];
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
    currentMode: input.currentMode, pickHolds: answer.permission_pick_holds === true,
    heldPlanGoMode: answer.held_plan_go?.permission_mode ?? null,
  });
  const fresh = answer.conversation_empty;
  const harnessSessionId = fresh ? input.newHarnessSessionId : answer.harness_session_id;
  const extraDirs = [...answer.extra_dirs, ...input.extraFolders];
  const result = fresh
    ? buildClaudeFreshArgs({
      name: answer.name, harnessSessionId, sessionFolder: input.sessionFolder, model: answer.model,
      /* The start line says that the go's own process never reached Claude
         Code, so the copy of the parent's conversation is still to make. An
         empty conversation without one is the person's own /clear. */
      forkOf: answer.start_line !== null ? answer.sub_session?.fork_of ?? null : null,
      effort: answer.resume_effort, ultracode: answer.ultracode, permissionMode, extraDirs,
      coworkTools: input.coworkTools, pluginDisabled: input.pluginDisabled, sendGateHolds: input.sendGateHolds, refusedEdits: input.refusedEdits,
    })
    : buildClaudeResumeArgs({
      name: answer.name, harnessSessionId, sessionFolder: input.sessionFolder, resumeEffort: answer.resume_effort,
      resumeModel: answer.resume_model, ultracode: answer.ultracode, permissionMode, extraDirs,
      coworkTools: input.coworkTools, pluginDisabled: input.pluginDisabled, sendGateHolds: input.sendGateHolds, refusedEdits: input.refusedEdits,
    });
  if (!result.ok) return result;
  return { ...result, args: prompt === undefined ? result.args : [...result.args, '--', prompt], harnessSessionId, fresh, permissionMode };
}
