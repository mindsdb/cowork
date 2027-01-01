/*
 * What the window and desktop main share about a Claude Code or Codex agent
 * that a go launches in a Cowork tab: the launch's answer, the agent's Terminal output
 * and the preload's `factoryLaunch` member. src/main/factory/launcher.ts makes
 * the launch; the agent's page is in src/renderer/cowork/factory/agent/.
 */

import type { ContinueResult, CoordinatorReplacement, ResumeEdit, ResumePreview } from './factory-resume';
import {
  REFUSAL_CODES, WORKTREE_CALL_FAILURES, type WorktreeAuthority, type WorktreeCall, type WorktreeCallFailure, type WorktreeOpening,
  type WorktreePreview, type WorktreeRefusalCode, type WorktreeTarget,
} from './factory-worktree';
import type { BranchCheckAnswer, BranchRefusal, BranchTarget } from './factory-branch';
import {
  ERROR_SKILL_HEADER, ERROR_SKILL_CHAIN_HEADER, ERROR_SKILL_LAYER_HEADER, ERROR_SKILL_SOURCE_HEADER, PLUGIN_SKILL_NAME_PATTERN,
  REFUSED_SKILL_LAYERS, isOneOf,
  LAUNCH_FAILED_REASONS, RELAUNCH_REFUSALS, isAntonReopenReason, type AntonReopenReason, type AntonTooOld, type AUTO_DECLINED,
  type CoordinatorLifecycleAction, type CoordinatorProposalLink, type FactoryProposalStart, type FactoryStartPick, type FlowAgent, type GoRefusal,
  type HostedHarness, type KeptOnQuit, type ServiceHarness, type LaunchFailedReason, type LibraryFolderRefusal, type MemoryLevel, type PlanRestart, type RefusedSkill,
  type RelaunchIntent, type RelaunchRefusal,
} from './factory-contract';
import type { LaunchCheck, LaunchCheckContext } from './factory-launch-checks';
import type { CancelQueuedStartResult, QueuedStartChange } from './factory-queued-start';
import type { PermissionReading, PermissionReadRequest } from './factory-permission';

/* A refusal header's value, which the sidecar percent-encodes with
   quote(value, safe=""). null when the header is absent or isn't valid
   percent-encoding. */
export function decodedHeader(headers: Headers, name: string): string | null {
  const encoded = headers.get(name);
  if (encoded === null) return null;
  try {
    return decodeURIComponent(encoded);
  } catch {
    return null;
  }
}

/* The skill a 409 skill_unavailable names in ERROR_SKILL_HEADER and
   ERROR_SKILL_LAYER_HEADER, with a team skill's source in
   ERROR_SKILL_SOURCE_HEADER. null, so the card names every place a skill can
   come from, when a sidecar from before the headers sends none, or when one
   can't be read: a name that is no plugin skill name, a layer outside
   REFUSED_SKILL_LAYERS, or a team skill without a source name. */
export function refusedSkill(headers: Headers): RefusedSkill | null {
  const name = decodedHeader(headers, ERROR_SKILL_HEADER);
  const layer = decodedHeader(headers, ERROR_SKILL_LAYER_HEADER);
  if (name === null || !PLUGIN_SKILL_NAME_PATTERN.test(name) || !isOneOf(REFUSED_SKILL_LAYERS, layer)) return null;
  if (layer !== 'team') return { name, layer };
  const source = decodedHeader(headers, ERROR_SKILL_SOURCE_HEADER);
  return source !== null && source.trim() !== '' && !source.includes('\0') ? { name, layer, source } : null;
}

export function refusedSkillDependency(code: 'skill_missing' | 'skill_cycle', headers: Headers) {
  const name = decodedHeader(headers, ERROR_SKILL_HEADER);
  const slug = name !== null && PLUGIN_SKILL_NAME_PATTERN.test(name) ? name : null;
  let chain: string[] = [];
  const encoded = decodedHeader(headers, ERROR_SKILL_CHAIN_HEADER);
  if (encoded !== null) {
    try {
      const parsed: unknown = JSON.parse(encoded);
      if (Array.isArray(parsed) && parsed.every(item => typeof item === 'string' && PLUGIN_SKILL_NAME_PATTERN.test(item))) chain = parsed;
    } catch { /* An unreadable header leaves the refusal in effect. */ }
  }
  return { kind: 'refused' as const, code, slug, chain };
}

/* Why a launch started nothing. */
export type SetupAction = 'retry' | 'start_anyway';

/* A next-agent ask's Start, with a hand-off's edited start line. A coordinator
   proposal's card that starts the hand-off names that proposal and sends the
   start line it shows. `by_auto` marks the window's Auto sender's Start,
   which sends the pick the ask opened on and no start line, and
   `by_send_back` the sender's Start of a Send back's redo, on the same terms
   (HandoffStart in cowork-server's cowork/factory/handoff_answers.py). */
export type LaunchAnswer = FactoryProposalStart & {
  readonly start_line?: string;
  readonly coordinator_proposal?: CoordinatorProposalLink;
  readonly by_auto?: true;
  readonly by_send_back?: true;
  /* Desktop main's own: the queued Start this go uses up (QueuedStart's
     queued_at), on the stored click it sends back. The sidecar records the go
     only while that queue stands and the folder is free. */
  readonly queued_at?: string;
};

export interface LaunchOptions {
  /** Project profile for the telemetry choice sent with a Claude · MindsHub go. */
  readonly hostedProjectId?: string;
  /** The exact click to record after Git succeeds, or a read-only resume of its recorded branch. */
  readonly branchApproval?: LaunchAnswer | 'approved';
  /** Main re-reads the approved opening for this work item before preparing its worktrees. */
  readonly engineWorkItemId?: string;
  readonly antonWorkItemId?: string;
  readonly expectedOpenedSeq?: number;
  /* A writer's opening and the agent it takes the branch's folder from. */
  readonly worktree?: WorktreeTarget;
  readonly acknowledgedWarnings?: readonly LaunchCheck[];
  readonly skillWarningRevision?: string;
  /* The context the window ran the checks with, so the go runs them the same way. */
  readonly checkContext?: LaunchCheckContext;
  /* The work item's branch, for an agent whose first start makes it. Desktop
     main makes it after the checks and before the go check. */
  readonly branch?: BranchTarget;
  /* The hosted harness the go's pick names, so the checks look for its CLI.
     Absent means Claude Code. The sidecar refuses a go whose pick differs. */
  readonly harness?: HostedHarness;
  /* A Codex tab's repository checkouts (CodexCheckout). Desktop main reads
     Codex's config for them before the go: one Codex doesn't trust refuses
     the launch, and one with no entry is a warning the window
     acknowledges. */
  readonly codexCheckouts?: readonly CodexCheckout[];
  /* The app's language as the window shows it (currentServerLocale in
     src/renderer/lib/i18n.ts). The go check names it to the sidecar in
     UI_LOCALE_HEADER, so an Anton agent's first turn answers in it. Desktop
     main reads it with normalizeLocale, and a language it doesn't know sends
     no header. */
  readonly uiLocale?: string;
}

/* A repository checkout a Codex tab's launch names before the go, as the
   Project names it or as a next-agent ask's agent_folder does. With one
   checkout, desktop main reads Codex's config as the spawn will
   (codexFirstRead() in launcher.ts). */
export interface CodexCheckout {
  /* The checkout's folder (isCheckoutPath). */
  readonly path: string;
  /* The ref the go makes the agent's worktree at: agent_folder's base_ref,
     or the base branch of the repository the go makes it from. null when
     the go works in `path` itself, as an in-place writer does and as a
     checkout with no remote runs, or the window doesn't know the ref. */
  readonly baseRef: string | null;
  /* Whether the go copies into that worktree the ignored files the
     checkout's .worktreeinclude lists, as it does for a work item's agent
     and never for the coordinator. false with no baseRef. */
  readonly includeCopy: boolean;
}

/* The most checkouts a launch or a preflight names, and the longest path. */
export const CODEX_CHECKOUTS_MAX = 64;
const CHECKOUT_PATH_MAX_CHARS = 4096;

/* A repository checkout's folder as a Project stores it, which the sidecar
   expands with Python's expanduser() before it makes a worktree there: an
   absolute path, or `~` or a path under `~/`, with no `..` segment. */
export function isCheckoutPath(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > CHECKOUT_PATH_MAX_CHARS || value.includes('\0')) return false;
  if (!value.startsWith('/') && value !== '~' && !value.startsWith('~/')) return false;
  return !value.split('/').includes('..');
}

export type HeldSetup = { readonly code: 'setup_failed'; readonly output: string; readonly timedOut: boolean };

/* The branch route made no branch, so the go stays unused and the ask shows
   why. Start stays off while the refusal holds it (branchRefusalHoldsStart);
   otherwise Start tries again. `openedSeq` is the opening whose Start it
   refused, and `pick` the one that Start was on, which desktop main names
   where it keeps the refusal (heldSetup). */
export type HeldBranch = { readonly code: 'branch_refused'; readonly refusal: BranchRefusal; readonly openedSeq?: number; readonly pick?: FactoryStartPick };

/* The branch route refused the Start's answer, so the sidecar made no branch
   and recorded no go: `ask_changed`, the ask no longer proposes this agent
   for this work item, or `auto_declined`, Auto's Start of an ask its rules
   don't cover (AUTO_DECLINED). A card shows either as a changed go. */
export type StartAnswerRefusal = { readonly code: 'start_answer_refused'; readonly reason: Extract<BranchRefusal['error'], 'ask_changed' | typeof AUTO_DECLINED> };

export type LaunchRefusal =
  | HeldSetup
  | StartAnswerRefusal
  | { readonly code: 'mindshub_unavailable'; readonly reason: string }
  | HeldBranch
  | AntonTooOld
  | { readonly code: 'anton_port_name_not_supported'; readonly port: string }
  | { readonly code: 'row_pending'; readonly sessionId: string }
  /* The call came from a subframe or another window. */
  | { readonly code: 'not_main_frame' }
  /* A launch of this ask is already running. */
  | { readonly code: 'launch_running' }
  /* A check refused, or the sidecar isn't ready: the Start box or the ask
     shows these checks, and Start stays off. */
  | { readonly code: 'checks'; readonly checks: readonly LaunchCheck[] }
  /* The sidecar answered no for this go. Desktop main reads anton_too_old
     with its versions as AntonTooOld; a window names it by this code only for
     a reopened ask after a reload (useAntonRefusal). */
  | { readonly code: 'go_refused'; readonly go: GoRefusal; readonly slug?: string | null; readonly chain?: readonly string[] }
  /* The go check got no yes from the sidecar this app started: no answer, a
     refusal of the call itself, or a sidecar that isn't proven. */
  | { readonly code: 'go_unanswered' }
  | { readonly code: 'anton_start_unconfirmed' }
  /* The go check's yes came from a sidecar older than this desktop: it left
     out a field this desktop requires, which the go check reads as the
     unanswered reason version_mismatch (unusableAnswer() in
     src/main/factory/launch-client.ts). Nothing started. Desktop main still
     tells the sidecar go_check_unanswered, one of the reasons that older
     sidecar takes, so it reopens the ask. The window asks the user to update
     Cowork's service. */
  | { readonly code: 'sidecar_outdated' }
  /* A step after the go check's yes failed; the ask stays open with this.
     Only the window hears `git`, what stopped the agent's worktree: Git's
     own error, or the sidecar's when it stopped before Git ran. */
  | { readonly code: 'launch_failed'; readonly reason: LaunchFailedReason; readonly git?: string }
  /* The spawn's own read of the user's Codex config refused these checks
     after the go check's yes, as a folder Codex doesn't trust: nothing
     started, the sidecar reopened the ask, and Start makes a new go. */
  | { readonly code: 'spawn_checks'; readonly checks: readonly LaunchCheck[] }
  /* One of the Project's extra folders is missing, can't be read, or moved,
     and `folder` names it: the sidecar's go check refused, and the ask
     stays open, or desktop main's own check right before the spawn did, and
     the sidecar reopens the ask with launch_failed's reason. Only the window
     hears the folder. */
  | { readonly code: 'extra_folder_unavailable'; readonly folder: string }
  /* One of the tab's agent config folders, as its own environment names
     them, is, holds or sits inside a Project's Library folder, and
     `overlap` names both: nothing started, and the sidecar reopened the ask
     with launch_failed's reason spawn_failed. Only the window hears this
     code and the folders. */
  | { readonly code: 'library_folder_overlaps_config'; readonly overlap: LibraryFolderOverlap }
  /* The sidecar's go check refused with skill_unavailable, and its headers
     named the skill and its layer, so the card says where to fix it. A
     refusal whose headers name none stays go_refused. */
  | { readonly code: 'skill_unavailable'; readonly skill: RefusedSkill }
  /* The agent Start would take the branch's folder from is working, or its
     user just pressed Enter: nothing started, and Start tries again later. */
  | { readonly code: 'worktree_busy' };

/* Each LaunchRefusal's code, which a diagnostic may name (refusal_code in
   diagnostics.ts). The record's type holds every code. */
export const LAUNCH_REFUSAL_CODES = Object.keys({
  setup_failed: true, start_answer_refused: true, mindshub_unavailable: true, branch_refused: true, anton_too_old: true,
  anton_port_name_not_supported: true, row_pending: true, not_main_frame: true, launch_running: true, checks: true, go_refused: true,
  go_unanswered: true, anton_start_unconfirmed: true, sidecar_outdated: true, launch_failed: true, spawn_checks: true,
  extra_folder_unavailable: true, library_folder_overlaps_config: true, skill_unavailable: true, worktree_busy: true,
} satisfies Record<LaunchRefusal['code'], true>);

/* A refusal of an Anton go for the sidecar's Anton or the Project, which the
   same go meets again (ANTON_REOPEN_REASONS): the sidecar reopens the go's
   ask, and the user can start the agent on another harness. A refusal named
   by its code alone is one desktop main heard without more detail, or a
   reopened ask's launch_failure_reason after a reload emptied the refusal
   the window kept (useAntonRefusal). */
export type AntonRefusal =
  | AntonTooOld
  | { readonly code: 'anton_port_name_not_supported'; readonly port: string }
  | { readonly code: 'go_refused'; readonly go: AntonReopenReason };

export function isAntonRefusal(refusal: LaunchRefusal): refusal is AntonRefusal {
  return refusal.code === 'anton_too_old' || refusal.code === 'anton_port_name_not_supported'
    || (refusal.code === 'go_refused' && isAntonReopenReason(refusal.go));
}

export type LaunchResult =
  | { readonly ok: true; readonly agent: FactoryAgentInfo }
  | { readonly ok: false; readonly refusal: LaunchRefusal };

/* A refusal that leaves the ask's go in place: a held setup, a tab row the
   sidecar hasn't confirmed yet, a check that refused before the go check, or
   a work item branch desktop main couldn't make.
   The next click launches the same ask again with the pick its go recorded,
   so a Start surface freezes its picks until then. */
export function isHeldRefusal(refusal: LaunchRefusal): boolean {
  return refusal.code === 'setup_failed' || refusal.code === 'row_pending' || refusal.code === 'checks'
    || (refusal.code === 'go_refused' && refusal.go === 'skill_warnings_changed')
    || refusal.code === 'branch_refused' || refusal.code === 'worktree_busy' || refusal.code === 'anton_start_unconfirmed';
}

/* End agent's outcome. `not_found`: the sidecar holds no agent with that id.
   `close_check_changed`: the asks the end would withdraw differ from the ones
   the confirm sent, so nothing ended, and the window reads the check again.
   `failed`: the sidecar refused, or gave no answer even when main asked a
   second time. A post that got no answer may still be recorded, so the end
   may land later. Ending again is safe: an agent already ended answers ok. */
export type EndAgentResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: 'not_found' | 'failed' | 'close_check_changed' };

export type FactoryAgentInfo = HostedAgentInfo | ServiceAgentInfo<'codex_engine'> | ServiceAgentInfo<'anton'>;

export type EngineAgentInfo = ServiceAgentInfo<'codex_engine'>;

/* Starting includes queued restores and the time before the sidecar confirms the hosted row.
   Restarted requires evidence that this launch ran here before this process. */
export interface HostedAgentStatus {
  readonly hosted: HostedAgentInfo | null;
  /* False only for an exited tab with no replay. Older shells omit it. */
  readonly hasOutput?: boolean;
  readonly starting: boolean;
  readonly restarted: boolean;
}

export interface ServiceAgentInfo<Harness extends ServiceHarness> {
  readonly harness: Harness;
  readonly sessionId: string;
  readonly workItemId: string | null;
  readonly flowAgent: string;
  readonly name?: string;
}

/* What the agent's page shows above Terminal. */
export interface HostedAgentInfo {
  readonly projectSkillsOff?: true;
  readonly mindsHubAccessEnded?: boolean;
  /* Absent from an older shell's receipts, which ran only Claude Code. */
  readonly harness?: HostedHarness;
  /* The Claude path a Claude Code launch runs on. Absent on a Codex tab and
     from an older shell's receipts. */
  readonly launchMode?: 'own_login' | 'mindshub';
  /* A Codex tab's trust step: Codex opened with Cowork's hook definitions
     and no start line. The Terminal shows the trust line with Start again,
     running or exited, and never Resume. */
  readonly trustStep?: boolean;
  /* A trust step whose Codex lists none of Cowork's hooks, as when its
     hooks are turned off: the trust line says to turn them on, since Codex
     offers no trust to pick. */
  readonly hooksNotListed?: boolean;
  /* A Codex tab whose folder holds no Cowork rules (codex-rules.ts), as a
     Project's own folder: Codex's sandbox and the user's own Codex rules
     decide whether a plain `git push` or `gh` write asks there, and the trust
     line says so. A Linear or GitHub server's tools still ask there. */
  readonly noWriteAsks?: boolean;
  /* A trust step desktop main opened in place of a restore's or Resume's
     `codex resume`: its Start again resumes the conversation, and no start
     line waits behind it, so the trust line says so. */
  readonly resumesConversation?: boolean;
  /* A Codex tab relaunched into Codex's picker, as a restore or Resume with
     no conversation id: the go's start line (the relaunch's pick_hint), which
     the agent's own conversation starts with. The Terminal shows it with
     Copy, so the user can paste it when the picker lists no conversation that
     starts with it. null on every other Codex relaunch, and absent on a go
     and on Claude Code. */
  readonly pickHint?: string | null;
  /* The go of a Claude Code agent's plan that desktop main didn't type into
     this launch: the go's line, with the approval's note after a blank line,
     when main started the agent again for a held approval and couldn't type
     it (plan-restart.ts). The Terminal shows it with Copy while the launch
     runs and until a prompt other than another session's message starts a
     turn, for the user to paste. null on a relaunch that typed its go or
     carried none, and absent on a go and on Codex. */
  readonly untypedPlanGo?: string | null;
  /* The effort and Ultracode desktop main is starting a Claude Code agent
     again on, for an approval of its plan the sidecar holds: set on the
     launch main ends (restartAgent in src/main/factory/launcher.ts), carried
     onto the launch that resumes it, and null once that launch's go typed or
     didn't, or the restart failed or its process exited. While it is set,
     the agent's page reads Restarting, and its Terminal shows the restart
     line and sends none of the user's keys. null on every other relaunch,
     and absent on a go and on Codex. */
  readonly planRestart?: PlanRestart | null;
  /* Desktop main is starting the Claude Code agent again on the picks the
     window saved for it (picks-restart.ts): set on the launch main ends, and
     gone with it once the agent runs again or the restart failed. While it
     is set, the agent's page reads Restarting, and its Terminal sends none
     of the user's keys. */
  readonly picksRestart?: true;
  readonly sessionId: string;
  /* Older shells omit the launch sequence from their Terminal receipts. */
  readonly launchSeq?: number;
  readonly name: string;
  readonly flowAgent: string;
  /* null for the coordinator, which works on no work item. */
  readonly workItemId: string | null;
  /* `claude --version` or `codex --version` at the go, or null when it gave none. */
  readonly cliVersion: string | null;
  /* null: the harness default. */
  readonly model: string | null;
  readonly effort: string | null;
  readonly ultracode: boolean;
  /* The mode the process starts in: the go's pick, else the defaultMode
     Claude Code applies from the settings files (effectiveClaudeMode() in
     factory-permission.ts), else null for Claude Code's built-in default. */
  readonly permissionMode: string | null;
  /* Claude Code only: the mode the agent is in now, from its newest hook, or
     from its footer after a Shift+Tab, which fires none. Absent until either
     names one, when the agent is in `permissionMode`. */
  readonly currentMode?: string;
  /* The agent's working folder. */
  readonly cwd: string;
  /* The commit a detached worktree sits at, or null for a Project's folder. */
  readonly commit: string | null;
  readonly setupOutput?: string;
  readonly running: boolean;
  readonly exitCode: number | null;
  /* The process exited without Cowork asking, and the agent was not ended,
     so its page offers Resume. Absent on an older shell. */
  readonly resumable?: boolean;
}

/* One agent the quit dialog names: its kind, with its work item's title, or
   the coordinator's project label. */
export interface QuitAskAgent {
  readonly flowAgent: FlowAgent;
  readonly name: string;
  readonly workItemTitle: string | null;
  readonly projectLabel: string | null;
}

/* The running hosted agents a quit ends: each agent that comes back at the
   next open, by name, and how many stay stopped. */
export interface QuitAskAgents {
  readonly agents: readonly QuitAskAgent[];
  /* Running agents the restore leaves down, as a Stopped agent, which comes
     back only on a Resume. */
  readonly stoppedCount: number;
  /* The plans, questions, and draft PR or Linear requests of the named
     agents that wait for the user as kept cards after the quit, summed over
     the restorable list's rows. Null when the list didn't come in time, no
     row carries the count, or every count is 0. */
  readonly kept: KeptOnQuit | null;
}

/* Main's question before a quit while hosted agents run. The window says it
   drew the dialog with `quitAskShown` and answers it with `answerQuit`, both
   by id. */
export interface QuitAsk extends QuitAskAgents {
  readonly id: string;
}

/* Whether a restore after an unexpected close brought the agent back, and
   whether it came back idle. */
export type RestoreCardBack = 'back' | 'back_idle' | 'not_back';

export interface RestoreCardAgent {
  readonly sessionId: string;
  readonly name: string;
  readonly flowAgent: FlowAgent;
  readonly workItemTitle: string | null;
  readonly projectLabel: string | null;
  readonly back: RestoreCardBack;
  /* A Codex restore needs a newer launch in the Inbox before it can say
     the agent came back. The spawn alone can't confirm the conversation. */
  readonly previousLaunchSeq?: number;
  readonly interrupted?: boolean;
}

/* The card at the top of the work items list after Cowork closed
   unexpectedly, until the user dismisses it. */
export interface RestoreCard {
  /* ISO 8601: when the last run closed. */
  readonly closedAt: string;
  readonly agentCount: number;
  readonly agents: readonly RestoreCardAgent[];
}

/* Why a write to the sidecar got no answer that says what it wrote. An
   `unanswered` write may have been written: a timeout, a lost connection, a
   sidecar that restarted meanwhile, a body that couldn't be read, a body from
   a sidecar older than this desktop (`version_mismatch`), or a 5xx. An
   `unavailable` one wrote nothing: a refused connection, a redirect, or
   another status. */
export const WRITE_UNANSWERED_REASONS = [
  'transport', 'timeout', 'unreadable', 'version_mismatch', 'restarted', 'server_error',
] as const;
export type WriteUnansweredReason = (typeof WRITE_UNANSWERED_REASONS)[number];
export const WRITE_UNAVAILABLE_REASONS = ['unreachable', 'redirect', 'status'] as const;
export type WriteUnavailableReason = (typeof WRITE_UNAVAILABLE_REASONS)[number];

/* Why the sidecar's relaunch launched nothing (relaunchNoReason in
   launch-client.ts). */
export type RelaunchNoReason =
  | RelaunchRefusal | 'stale_launch' | 'sidecar_untrusted'
  | `relaunch_unanswered_${WriteUnansweredReason}` | `relaunch_unavailable_${WriteUnavailableReason}`;

/* Why the restore route left a relaunch's missing folder missing: the
   `error` of its refusal, or why its call got no answer desktop main can use
   (WorktreesFailure in src/main/factory/worktrees.ts). */
export type RestoreRouteFailure = `restore_${WorktreeRefusalCode | WorktreeCallFailure}`;

/* Why a Resume, or a restore, launched nothing: the sidecar's no, the
   restore route's, a launch step that failed, a folder that couldn't be
   read, a process that exited as it started, or desktop main's own refusal.
   A relaunch's failure log names it (relaunch_reason in diagnostics.ts). */
export const RESUME_FAILURES = [
  ...RELAUNCH_REFUSALS, 'stale_launch', 'sidecar_untrusted',
  ...WRITE_UNANSWERED_REASONS.map((reason) => `relaunch_unanswered_${reason}` as const),
  ...WRITE_UNAVAILABLE_REASONS.map((reason) => `relaunch_unavailable_${reason}` as const),
  ...[...REFUSAL_CODES, ...WORKTREE_CALL_FAILURES].map((error) => `restore_${error}` as const),
  ...LAUNCH_FAILED_REASONS, 'folder_unreadable',
  /* One of the tab's agent config folders is, holds or sits inside a
     Project's Library folder. The agent stays restorable. */
  'library_folder_overlaps_config',
  'unavailable', 'running', 'cleanup_pending', 'checks', 'ended', 'superseded', 'exited',
  'not_main_frame', 'not_found', 'mindshub_unavailable',
  /* Start again on a running trust step whose Codex doesn't trust Cowork's
     hooks, lists none of them, or couldn't say. */
  'hooks_untrusted', 'hooks_not_listed', 'hooks_unread',
  /* Start again on a Claude Code tab that waited on Claude Code's
     folder-trust prompt, whose relaunch was unavailable after desktop main
     had stopped the tab: the agent no longer waits there, so a Retry finds
     nothing to start again. */
  'unavailable_after_stop',
] as const;
export type ResumeFailure = (typeof RESUME_FAILURES)[number];

/* What makes a bring of a project's coordinator with no click: entering
   Factory, or the user's pick of a project there. */
export const COORDINATOR_BRING_TRIGGERS = ['entry', 'pick'] as const;
export type CoordinatorBringTrigger = (typeof COORDINATOR_BRING_TRIGGERS)[number];

/* What such a bring did: the step it brought (start, resume), or why it
   brought none. Its desktop.log line names it (coordinator_bring in
   diagnostics.ts). */
export const COORDINATOR_BRINGS = [
  'start', 'resume', 'read_failed', 'replace_open', 'left_stopped', 'running', 'failed_already_resumed', 'own_sign_in',
  'joined', 'dropped', 'held', 'not_ready',
] as const;
export type CoordinatorBring = (typeof COORDINATOR_BRINGS)[number];

/* A Factory project's id, which the sidecar makes: a lowercase UUID. */
export const PROJECT_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/* One bring of a project's coordinator with no click, for desktop.log. */
export interface CoordinatorBringLog {
  readonly trigger: CoordinatorBringTrigger;
  readonly projectId: string;
  readonly bring: CoordinatorBring;
}

/* The line the window sent, or null for anything else. */
export function parseCoordinatorBringLog(value: unknown): CoordinatorBringLog | null {
  if (typeof value !== 'object' || value === null) return null;
  const { trigger, projectId, bring } = value as Record<string, unknown>;
  if (!(COORDINATOR_BRING_TRIGGERS as readonly unknown[]).includes(trigger) || !(COORDINATOR_BRINGS as readonly unknown[]).includes(bring)
    || typeof projectId !== 'string' || !PROJECT_ID_PATTERN.test(projectId)) return null;
  return { trigger: trigger as CoordinatorBringTrigger, projectId, bring: bring as CoordinatorBring };
}

/* Resume's outcome. `reason` says why nothing launched. A relaunch that one
   of the Project's extra folders stopped, by the sidecar's refusal or by
   desktop main's own check, names that folder, or null when the sidecar's
   refusal named none it could read. A relaunch that a Library folder over
   one of the tab's agent config folders stopped names both folders. A
   relaunch the sidecar refused with skill_unavailable names the skill as
   its headers did, or null when they named none desktop main could read. A
   tray send's reopen the sidecar refused with stale_passage names the stale
   notes as its body did, or none when the body named none desktop main
   could read. */
export type ResumeResult =
  | { readonly ok: true }
  | {
    readonly ok: false;
    readonly reason: Exclude<
      ResumeFailure,
      'extra_folder_unavailable' | 'library_folder_overlaps_config' | 'skill_unavailable' | 'mindshub_unavailable' | 'skill_missing' | 'skill_cycle'
      | 'stale_passage'
    >;
  }
  | { readonly ok: false; readonly reason: 'stale_passage'; readonly staleNoteIds: readonly string[] }
  | { readonly ok: false; readonly reason: 'skill_missing' | 'skill_cycle'; readonly slug?: string | null; readonly chain?: readonly string[] }
  | { readonly ok: false; readonly reason: 'extra_folder_unavailable'; readonly folder: string | null }
  | { readonly ok: false; readonly reason: 'library_folder_overlaps_config'; readonly overlap: LibraryFolderOverlap }
  | { readonly ok: false; readonly reason: 'skill_unavailable'; readonly skill: RefusedSkill | null }
  | { readonly ok: false; readonly reason: 'mindshub_unavailable'; readonly detail: string };

/* The window's request to start a Claude Code agent again for the approval
   of its plan that the sidecar holds: the agent's row said `plan_restart`
   on the launch `launchSeq` (InboxAgent), with the effort and Ultracode the
   agent starts again on. Desktop main ends that launch's process and
   resumes the agent, and the relaunch's answer carries the go
   (src/main/factory/plan-restart.ts). The picks name the restart on the
   agent's page (HostedAgentInfo.planRestart); the sidecar alone decides
   what the relaunch runs at. */
export interface PlanRestartRequest extends PlanRestart {
  readonly sessionId: string;
  readonly launchSeq: number;
}

/* The key the window and desktop main each keep one held launch under. */
export function planRestartKey(request: Pick<PlanRestartRequest, 'sessionId' | 'launchSeq'>): string {
  return `${request.sessionId}:${request.launchSeq}`;
}

/* `not_restarted`: nothing started again, for `reason`. `ended` says whether
   main ended the launch's process first, so the relaunch refused, or found
   none of that launch to end and ended nothing. `refused`: the request was
   out of shape or came from another frame, and nothing ended. A second
   request for the same agent and launch answers the first one's outcome once
   that one ended the process, and tries again after one that ended nothing. */
export type PlanRestartOutcome =
  | { readonly kind: 'restarted' }
  | { readonly kind: 'not_restarted'; readonly reason: ResumeFailure; readonly ended: boolean }
  | { readonly kind: 'refused' };

/* Whether a plan restart's outcome ended the launch's process, which no
   later request for that launch ends again. */
export function planRestartEnded(outcome: PlanRestartOutcome): boolean {
  return outcome.kind === 'restarted' || (outcome.kind === 'not_restarted' && outcome.ended);
}

/* The window's request to start a running Claude Code agent again on the
   picks it saved (SESSION_PICKS_PATH), in the same conversation. With `now`,
   the user clicked Restart now, and main ends the launch `launchSeq` whatever
   it does. Without it, the agent's row said `picks_restart_due`
   (InboxAgent), and main first checks that the Terminal's box holds nothing
   the end would lose. */
export interface PicksRestartRequest {
  readonly sessionId: string;
  readonly launchSeq: number;
  readonly now: boolean;
}

/* `held`: nothing ended, since the Terminal's box holds text nobody sent
   (`unsent_text`), or its screen shows a turn, a dialog or a key just typed
   (`terminal_busy`); the window asks again while the row says due.
   `not_restarted` and `refused` read as PlanRestartOutcome's do. */
export const PICKS_RESTART_HOLDS = ['unsent_text', 'terminal_busy'] as const;
export type PicksRestartHold = (typeof PICKS_RESTART_HOLDS)[number];
export type PicksRestartOutcome = PlanRestartOutcome | { readonly kind: 'held'; readonly reason: PicksRestartHold };

export interface MindsHubNotice {
  readonly launchMode: 'own_login' | 'mindshub';
  readonly sessionId: string;
  readonly launchSeq: number;
  readonly reason: string;
}

/* A Project's Library folder that one of a tab's agent config folders,
   as the tab's environment names it, is, holds or sits inside, and that
   config folder: Claude Code's config folder or plugins folder, Codex's
   home or ~/.agents (checkLibraryFolders() in src/main/factory/launcher.ts).
   The window names both, so the user can find the Project, which may sit
   in another organization's store, and the shell variable that moves the
   config folder. */
export interface LibraryFolderOverlap {
  readonly libraryFolder: string;
  readonly configFolder: string;
}

/* A relaunch that one of the Project's extra folders stopped, as a restore
   at the start, which opens no page. Desktop main keeps the newest one per
   agent, in the store it belongs to, until the agent starts again, ends, or
   the window dismisses it. */
export interface ExtraFolderUnavailable {
  readonly sessionId: string;
  readonly folder: string;
}

/* A restore that the Library folder check stopped: one of the tab's agent
   config folders is, holds or sits inside a Project's Library folder, and
   `overlap` names both. Desktop main keeps it as it keeps an
   ExtraFolderUnavailable. */
export interface LibraryFolderStopped {
  readonly sessionId: string;
  readonly overlap: LibraryFolderOverlap;
}

/* A restore that a check the user fixes stopped, which the restore card
   shows with Retry: a missing extra folder names the folder, and a Library
   folder over the tab's agent config folders names both folders. */
export type RestoreStopNotice = ExtraFolderUnavailable | LibraryFolderStopped;

/* The relaunch intents a Codex tab's Start again sends. `start_again` sends
   the go's start line, which the launch still owes after a go's trust step
   or a Start again whose start line no process received. `resume` resumes
   the conversation after a trust step desktop main opened in place of a
   restore's, Resume's or Reopen's `codex resume`, which owes no start
   line. */
export const START_AGAIN_INTENTS = ['start_again', 'resume'] as const satisfies readonly RelaunchIntent[];
export type StartAgainIntent = (typeof START_AGAIN_INTENTS)[number];

/* Start again on an agent this run holds no tab of, as after a restart. The
   window reads both fields off the agent's row (stoppedStartAgain() in
   src/renderer/cowork/factory/inbox/inboxModel.ts): `launchSeq` is the
   newest launch it names (InboxAgent.launch_seq), and `intent` is the one
   that launch needs, `start_again` while it owes its start line
   (InboxAgent.owes_start_line) and `resume` otherwise. The sidecar refuses
   either intent on a launch that doesn't take it. */
export interface StartAgainRow {
  readonly launchSeq: number;
  readonly intent: StartAgainIntent;
}

/* A Stopped agent's newest launch, which the window reads off the agent's
   row: `launchSeq` is the launch it names, and `harness` the harness that
   launch ran, whose CLI resumes its conversation. */
export interface StoppedLaunch {
  readonly launchSeq: number;
  readonly harness: HostedHarness;
  /* The project profile to read for a MindsHub-funded Claude conversation. */
  readonly hostedProjectId?: string;
}

/* A terminal's size in cells. */
export interface TerminalSize {
  readonly cols: number;
  readonly rows: number;
}

export interface TerminalChunk {
  readonly seq: number;
  readonly data: string;
  /* The pty's size when the program wrote the chunk, so a view that replays
     it draws it at the size it was drawn for. Absent from a source that
     doesn't track it. */
  readonly size?: TerminalSize;
}

export interface TerminalPage {
  readonly items: readonly TerminalChunk[];
  /* The oldest seq still held. */
  readonly firstSeq: number;
  /* The newest seq, 0 before any output; the live stream continues after it. */
  readonly nextSeq: number;
  readonly status: 'running' | 'exited';
  readonly exitCode: number | null;
}

/* Where hosted agents run: Apple silicon Macs. The preload's
   supportsHostedClaude tells the window, and desktop main answers the
   permission read only here. */
export function hostedAgentsRun(platform: string, arch: string): boolean {
  return platform === 'darwin' && arch === 'arm64';
}

/* The preload's `factoryLaunch` member. Every call answers only the main
   window's top-level frame. */
export interface FactoryLaunchBridge {
  supportsHostedClaude(): boolean;
  /** Absent on an older preload. */
  supportsEngine?(): boolean;
  readMemory(): Promise<FactoryMemoryReading | null>;
  /* The user's own permission setting for the next-agent ask's harness, read
     from the user's files at each call, or null where hosted agents can't
     run. A shell from before the permission line answers null. */
  readPermission(request: PermissionReadRequest): Promise<PermissionReading | null>;
  /* The checks for a hosted agent on `harness` (Claude Code when absent),
     run when the Start box or the next-agent ask opens. A Codex tab's
     `checkouts` add the checks of Codex's config for them
     (LaunchOptions.codexCheckouts); an older shell reads none. */
  preflight(harness?: HostedHarness, checkouts?: readonly CodexCheckout[]): Promise<readonly LaunchCheck[]>;
  /* The checks that depend on the project and agent a card starts. A shell
     from before them has none. */
  projectChecks?(context: LaunchCheckContext): Promise<readonly LaunchCheck[]>;
  /* Launches from the sidecar’s go. A branch approval first records the exact click in the branch transaction. */
  launch(askId: string, setupAction?: SetupAction, options?: LaunchOptions): Promise<LaunchResult>;
  /* The ask's held setup, or the branch refusal its last start got, so a
     card that remounts still shows it. */
  heldSetup(askId: string): Promise<HeldSetup | HeldBranch | null>;
  /* The asks whose start runs now, which a window that reloads reads back.
     Absent on an older preload. */
  runningStarts?(): Promise<readonly string[]>;
  /* Cancels the ask's queued Start that `queuedAt` names, one that desktop
     main is already preparing included. Absent on an older preload, which
     starts no queued ask, so the window queues only when this is here. */
  cancelQueuedStart?(askId: string, queuedAt: string): Promise<CancelQueuedStartResult>;
  /* A queued Start that desktop main began or ended. Returns its
     unsubscribe. */
  onQueuedStart?(callback: (change: QueuedStartChange) => void): () => void;
  /* Whether the work item's branch name is free in each of its repositories,
     asked while the next-agent ask shows. An older shell answers
     `unavailable`. */
  checkBranch(target: BranchTarget): Promise<BranchCheckAnswer>;
  /* The branch folder's holder, uncommitted files and ports for a writer's
     opening, as the sidecar reads them now. */
  previewWorktree(opening: WorktreeOpening): Promise<WorktreeCall<WorktreePreview>>;
  /* Whether a writer may use its branch's folder now. */
  worktreeAuthority(sessionId: string): Promise<WorktreeCall<WorktreeAuthority>>;
  /* Takes the branch's folder back for a stopped writer from `expectedHolder`. */
  reacquireWorktree(sessionId: string, expectedHolder: string | null): Promise<WorktreeCall<true>>;
  /* Ends the agent for good, after the user's confirm: the sidecar records
     the end and withdraws its asks, then main stops a hosted agent's process.
     `askIds` are the open asks the confirm named, which the sidecar compares
     with the asks the end would withdraw. null ends without that comparison,
     after a close check that failed and a confirm that said every open ask
     closes. */
  endAgent(sessionId: string, askIds: readonly string[] | null): Promise<EndAgentResult>;
  /* Saves the terminal's visibility without stopping its process. */
  setVisible(sessionId: string, visible: boolean): Promise<void>;
  /* Running agents and retained finished terminals in the current store. */
  agents(): Promise<readonly HostedAgentInfo[]>;
  agentStatus?(sessionId: string, launchSeq?: number | null): Promise<HostedAgentStatus>;
  /** Interrupt an agent. A launch sequence binds the request to the launch the user confirmed. */
  stopNow(sessionId: string, force?: boolean, interruptPending?: boolean, launchSeq?: number, closeWorkItemId?: string, closeOperationId?: string): Promise<boolean>;
  stopAllNow(): Promise<boolean>;
  /* Pause one agent, or every agent in the current store: the running turn
     ends, then the agent writes its resume card. */
  stop(sessionId: string, launchSeq?: number, closeWorkItemId?: string, closeOperationId?: string): Promise<boolean>;
  stopAll(): Promise<boolean>;
  /* The buffered output after `after`, or null for an unknown agent. */
  page(sessionId: string, after: number): Promise<TerminalPage | null>;
  write(sessionId: string, data: string, launchSeq?: number): void;
  resize(sessionId: string, cols: number, rows: number): void;
  /* Each returns its unsubscribe. */
  onData(callback: (sessionId: string, chunk: TerminalChunk) => void): () => void;
  /* `resumable`: the process exited without Cowork asking, and an older
     shell omits it. */
  onExit(callback: (sessionId: string, exitCode: number | null, resumable?: boolean) => void): () => void;
  /* A go launched an agent: the window opens its page. */
  onOpened(callback: (agent: HostedAgentInfo) => void): () => void;
  /* A hosted launch began or ended without publishing a tab, or a retained
     tab was evicted. A confirmed tab still sends onOpened or onRelaunched. */
  onAgentStatusChanged?(callback: (sessionId: string) => void): () => void;
  /* The members below are absent on an older shell, so the window calls
     them with `?.`. */
  coordinatorLifecycle?(action: CoordinatorLifecycleAction): Promise<boolean>;
  promptStoppedCoordinator?(sessionId: string, revision: string, prompt: string): Promise<ContinueResult>;
  replaceCoordinator?(sessionId: string, revision: string, edits: readonly ResumeEdit[], replacement: CoordinatorReplacement): Promise<ContinueResult>;
  previewStoppedAgent?(sessionId: string): Promise<ResumePreview | null>;
  continueStoppedAgent?(sessionId: string, revision: string, edits?: readonly ResumeEdit[], reviewed?: boolean): Promise<ContinueResult>;
  /* Resume relaunches an agent whose process exited without Cowork asking, in the same Terminal. */
  resumeAgent?(sessionId: string, mode?: 'own_login' | 'mindshub'): Promise<ResumeResult>;
  /* Starts a Claude Code agent again for the approval of its plan that the
     sidecar holds, once for each agent and launch (PlanRestartRequest).
     `refused` answers a request out of shape or from another frame. */
  restartForPlan?(request: PlanRestartRequest): Promise<PlanRestartOutcome>;
  /* Starts a running agent again on its saved picks. Absent in older shells. */
  restartForPicks?(request: PicksRestartRequest): Promise<PicksRestartOutcome>;
  mindshubNotices?(): Promise<readonly MindsHubNotice[]>;
  /* Start again after a Codex tab's trust step: once Codex trusts Cowork's
     hooks, stops the trust process and starts the agent with its start line,
     or resumes it, in the same Terminal. While Codex doesn't, it answers
     hooks_untrusted, hooks_not_listed or hooks_unread and leaves the trust
     step open. When this run holds no tab of the agent, as after a restart,
     `row` names the launch the agent row reads and the intent that row
     needs (StartAgainRow), and desktop main relaunches that launch with
     that intent. An older shell reads no row and answers not_found. On a
     Claude Code tab whose agent waits on Claude Code's folder-trust prompt,
     after the Save of the Project's trust question, it stops the tab and
     starts the agent again, so the new trust is written before Claude Code
     starts; desktop main reads the agent's row at the call, and answers
     not_found once the agent no longer waits there. */
  startAgain?(sessionId: string, row?: StartAgainRow): Promise<ResumeResult>;
  /* Resumes an agent on its own conversation, in its newest launch
     (StoppedLaunch), whether or not this run holds a tab of it. Its one
     caller is the Start box, for the project's Stopped coordinator. Desktop
     main checks only the session id's and the launch's shapes and this run's
     tab: it answers running while that tab runs, and not_found when the tab
     names another launch or harness. Whether the agent is Stopped, and is a
     coordinator, is the window's read: desktop main holds no flow agent for a
     session without a tab. The sidecar decides the rest, and refuses a launch
     that doesn't take a resume, as one End ruled out. */
  resumeStopped?(sessionId: string, launch: StoppedLaunch): Promise<ResumeResult>;
  /* Writes one line to desktop.log for a bring of a project's coordinator
     with no click. Desktop main keeps only a line it reads. */
  logCoordinatorBring?(line: CoordinatorBringLog): void;
  /* The restore card for the current store, or null when none shows. */
  restoreCard?(): Promise<RestoreCard | null>;
  /* Closes the card until Cowork closes unexpectedly again. */
  dismissRestoreCard?(): Promise<void>;
  onRestoreCard?(callback: (card: RestoreCard | null) => void): () => void;
  /* Main asks before a quit while hosted agents run. */
  onQuitAsk?(callback: (ask: QuitAsk) => void): () => void;
  /* Main withdraws the ask with this id: the quit went on, as when the
     window never said it drew the dialog, or the window answered it. */
  onQuitAskClosed?(callback: (id: string) => void): () => void;
  /* A relaunch that opened no page, as a restore at the start, has its row
     confirmed: a page already open for the session reads the agent again. */
  onRelaunched?(callback: (sessionId: string) => void): () => void;
  /* The relaunches of the current store that a Project's extra folder or
     the Library folder check stopped, newest per agent, so a window that
     opens after the restore still shows them. */
  extraFoldersUnavailable?(): Promise<readonly RestoreStopNotice[]>;
  /* Drops the agent's notice until a relaunch is stopped again. */
  dismissExtraFolderUnavailable?(sessionId: string): Promise<void>;
  /* The notice's Retry: a new restore pass for the current store, which
     brings back each agent still restorable and leaves every running one
     alone. An agent whose folder is still missing, or whose config folder
     still overlaps a Library folder, gets its notice again. */
  retryExtraFolders?(): Promise<void>;
  /* A relaunch, as a restore at the start, was stopped by one of the
     Project's extra folders or by the Library folder check. */
  onExtraFolderUnavailable?(callback: (notice: RestoreStopNotice) => void): () => void;
  /* Tells main the dialog for the quit ask with this id is drawn, so the
     quit waits for its answer. */
  quitAskShown?(id: string): Promise<void>;
  /* Answers the quit ask with this id: true quits, false cancels. */
  answerQuit?(id: string, quit: boolean): Promise<void>;
  /* Desktop main's check of a picked Library folder before the Project's
     Library folder row sends its Save: the refusal the sidecar would answer
     if its own environment named the agent config folders as the login
     shell does, or null when the folder overlaps none of them. */
  checkLibraryFolder?(folder: string): Promise<LibraryFolderConfigRefusal | null>;
  /* Desktop main's check of the Project's extra folders, a picked one or the
     saved list, against the agent config folders the login shell names: one
     answer per folder, in the order sent (ExtraFolderCheck). null from a
     call desktop main refuses, such as one with more folders than a Project
     lists. */
  checkExtraFolders?(folders: readonly string[]): Promise<readonly ExtraFolderCheck[] | null>;
  /* Desktop main's read of Claude Code's lasting trust for a Project's
     repositories and extra folders: one answer per folder, in the order sent
     (ClaudeTrustReading). null from a call desktop main refuses, or when
     Claude Code's config file couldn't be read. */
  readClaudeTrust?(folders: readonly string[]): Promise<readonly ClaudeTrustReading[] | null>;
}

/* A link inside an agent config folder whose target an extra folder is,
   holds or sits inside: the harness that loads what it points to, and the
   link's own path, as the login shell's environment names its folder, such
   as ~/.claude/skills/start-work. */
export interface ExtraFolderLink {
  readonly harness: 'claude_code' | 'codex';
  readonly link: string;
}

/* Desktop main's answer for one extra folder:
   - config_folder: the folder is, holds or sits inside Claude Code's config
     or plugins folder, Codex's home or ~/.agents, as the login shell names
     them. The row answers it as the sidecar's user_config_folder refusal.
   - links: the folder holds what these links inside those folders point
     to, Claude Code's first. Agents could change what the user's own
     sessions load, so the row warns before it adds the folder.
   - clear: neither. */
export type ExtraFolderCheck =
  | { readonly kind: 'config_folder' }
  | { readonly kind: 'links'; readonly links: readonly ExtraFolderLink[] }
  | { readonly kind: 'clear' };

/* Why Claude Code's lasting trust can't be recorded for a folder:
   - git_unknown: git couldn't say which repository holds it.
   - inside_repository: it sits inside a repository but isn't a checkout's
     root, so Claude Code would trust the whole repository, more than the
     person added.
   - no_checkout_root: its repository has no checkout root, as a bare one.
   - foreign_git_dir: git names a repository the folder is neither the main
     checkout of nor a linked worktree git registered for, as when its
     `.git` file points at another repository's.
   - not_allowed: the home folder, whose trust Claude Code never records, a
     filesystem root, or a path that isn't absolute or holds NUL.
   - missing: the folder isn't there. */
export const CLAUDE_TRUST_ROOT_REFUSALS = [
  'git_unknown', 'inside_repository', 'no_checkout_root', 'foreign_git_dir', 'not_allowed', 'missing',
] as const;
export type ClaudeTrustRootRefusal = typeof CLAUDE_TRUST_ROOT_REFUSALS[number];

/* Desktop main's answer for one folder: whether Claude Code, as the login
   shell's environment configures it, already trusts the folder, or why no
   trust can be recorded for it. A trusted or not trusted folder names, as
   `root`, the root Cowork would record trust for, only when that root
   differs from the folder, as a linked worktree's main checkout. A folder
   inside a repository names, as `inside`, the checkout's folder it sits
   inside, as git names it. */
export type ClaudeTrustReading =
  | { readonly kind: 'trusted'; readonly root?: string }
  | { readonly kind: 'not_trusted'; readonly root?: string }
  | { readonly kind: 'no_root'; readonly refused: Exclude<ClaudeTrustRootRefusal, 'inside_repository'> }
  | { readonly kind: 'no_root'; readonly refused: 'inside_repository'; readonly inside: string };

/* The refusals desktop main's own Library folder check answers:
   library_folder_memory_folder when the folder is, holds or sits inside
   Claude Code's config folder, and library_folder_agent_config for Claude
   Code's plugins folder, Codex's home or ~/.agents, as the login shell
   names them. */
export type LibraryFolderConfigRefusal = Extract<LibraryFolderRefusal, 'library_folder_memory_folder' | 'library_folder_agent_config'>;

export interface FactoryMemoryReading {
  readonly level: MemoryLevel;
  /** The amount of swap in use with the unit sysctl reported, such as 512.00M. */
  readonly swap: string;
}
