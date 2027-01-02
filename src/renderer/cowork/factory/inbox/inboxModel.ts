/*
 * The Inbox's rules over one `GET /api/v1/factory/state` snapshot: which side
 * bar group each work item falls in, the order inside each group and each
 * Work items tab, and how long an entry has been where it is. Everything here
 * is pure, so the views and their tests share one source of each rule.
 *
 * The snapshot's `work_items`, `open_asks` and `sessions` come from one read
 * at one `as_of_seq` (cowork-server's cowork/factory/snapshot.py), so the
 * groups never mix an ask from one moment with a work item from another.
 */
import {
  ASK_TERMINAL_REASONS, AUTO_START_HOLDS, CHOICE_WARNINGS, LASTING_ALLOWS, WITHHELD_REASONS, askProjectionKey, askSource, askWaitingSince, isAgentQuestion, isExternalWriteAsk, isHookPlan, isHookQuestion, isOpenMemoryChange, isPageQuestion, isPageVersion,
  parseAntonWriteApproval, parseAskAgentFolder, parseAskPermission, parseAskProposal, parseAutoAnswer, parseDraftPr, parsePlanPicks, parseReopenReason, parseRepositoryAdd, suggestedOption, MEMORY_CHANGE_SCOPES, RULE_KINDS, RULE_SCOPES,
  SENT_BACK_MARKS, SIGN_OFF_GOES_ON, WORK_ITEM_CHANGE_ACTIONS, type AskOption, type AskQuestion, type FactoryAsk, type FactoryAskSnapshot, type KeptAsk, type KeptShown, type MemoryChange,
  type NextStagePick, type SentBack, type SignOffThen,
  type LinearChange, type LinearTicketDraft, type LinearWrite, type PermissionGrant, type WorkItemChange, type WorkItemPriority,
} from '../asks/types';
import { reopensOnRepositories } from '../asks/cardOpenings';
import { NO_RULE_ITEMS, addRuleItems, ruleItemTotal, type RuleItemCounts } from '../asks/ruleItemCounts';
import { MalformedBody, oneOf, record, text } from '../health/parseHelpers';
import {
  ASK_ID_MAX_CHARS, FACTORY_STATE_INCLUDES, FLOW_AGENTS, HOSTED_HARNESSES, INBOX_NEW_LINE_CODES, KEPT_ACTIONS, KEPT_CUTS, KEPT_SHOWS, LINEAR_CHANGE_LABELS, LINEAR_WRITE_KINDS,
  CLAUDE_TRUST_TARGET_KINDS, isOneOf, parsePlanRestart, PROPOSAL_LAUNCH_MODES, SEND_RECORD_REASONS, SESSION_STATES, STANDARD_KINDS, START_HARNESSES, type StageStepDefinition, type StartHarness,
  WORK_ITEM_CHANGE_OUTCOMES, WORK_ITEM_CHANGE_REFUSALS, WORK_KINDS, type AgentLatestPage, type AnsweredPick, type FlowAgent,
  type ClaudeTrustWaitFolder, type CloseHandoff, type DeniedDraftPr, type FactoryStateInclude, type InboxNewLineCode, type InboxNewLineParams, type PlanRestart, type ProposalLaunchMode, type SessionState, type StartSignOff,
  type WorkItemSuggestion, type WorkKind,
  type SubSessionLink,
} from '../../../../shared/factory-contract';
import type { StartAgainRow } from '../../../../shared/factory-launch';
import type { StartLineHeads } from '../../../../shared/factory-start-line';
import { parseQueuedStart, waitsInQueue } from '../../../../shared/factory-queued-start';
import { isCoordinatorRequest, isRemindedLater } from '../../../../shared/factory-notifications';
import { workItemAgents } from '../../../../shared/factory-worktree';
import { diagnostic } from '../../../../shared/diagnostics';
import type { WorkItem, WorkItemRepository } from '../workItems';
import { NO_HANDOFF_STARTS, type HandoffStart, type HandoffStarts } from '../start/handoffStart';
import { progressOf, type ProgressLine } from './progress';
import { parseSuggestion } from '../start/coordinatorSuggestion';
import type { SuggestedPick } from '../start/suggestedPick';
import { HARNESSES } from '../health/coverage';

const LOGGER = 'renderer.factory';

/* The ask kinds that put a work item under Needs you. An agent's ask to
   add a repository to its work item (`repository_add`) holds the agent until
   the user answers, as a question does. An agent's own
   request to end (`session_close`) counts, so its work item waits on the
   user, while the agent's row stays where the sidecar puts it: SessionRow's
   group counts only the asks in WAITING_ASK_KINDS (cowork-server's
   cowork/factory/session_state.py), never that request. A cut-off request
   (`kept_ask`), which no agent waits on any more, a rule card
   (`rule_proposal`), an outside-edit card (`memory_change`) and the
   coordinator's change card (`work_item_change`) block nothing. */
export const BLOCKING_ASK_KINDS: ReadonlySet<FactoryAsk['kind']> = new Set([
  'permission', 'question', 'plan_review', 'next_agent', 'sign_off', 'skill_stop', 'reaches_people', 'repository_add', 'session_close',
]);

/* The literals a SessionRow carries, as cowork-server's
   cowork/factory/session_state.py publishes them: StateGroup, AgentHarness,
   WatchCause, WatchCode and LineCode. SessionRow.state is the shared
   contract's SESSION_STATES. */
export const AGENT_GROUPS = ['needs_you', 'working', 'idle', 'stopped', 'ended'] as const;
export type AgentGroup = typeof AGENT_GROUPS[number];

/* The harnesses a launch makes an agent row for; the Agents list's harness
   filter offers these. */
export const AGENT_HARNESSES = ['claude_code', 'codex_engine', 'codex_tab', 'anton'] as const;
export type AgentHarness = typeof AGENT_HARNESSES[number];

export function isAgentHarness(value: unknown): value is AgentHarness {
  return (AGENT_HARNESSES as readonly unknown[]).includes(value);
}

/* Why Cowork watches an agent below full. */
export const WATCH_CAUSES = [
  'trust_declined', 'sidecar_restarted', 'managed_hooks_only', 'all_hooks_off', 'agent_view_disabled', 'no_hooks',
] as const;
export type WatchCause = typeof WATCH_CAUSES[number];

/* Why an agent started without Cowork's skills and tools, as
   SessionRow.tools_cause names it: `sideload_flags` when managed settings
   turned off Claude Code's sideload flags and the agent ran with no worktree
   to load them from. Its hooks still reach Cowork, so its watch is as usual. */
export const TOOLS_CAUSES = ['sideload_flags'] as const;
export type ToolsCause = typeof TOOLS_CAUSES[number];

/* What Cowork can't see of an agent below full watch. */
export const WATCH_CODES = ['asks_in_terminal', 'chat_unavailable', 'cost_unavailable'] as const;
export type WatchCode = typeof WATCH_CODES[number];

/* How a Stop that waits stops the agent (SessionRow.stop_pending): at once,
   or after the agent wrote its note. */
export const STOPS_PENDING = ['now', 'wrap_up'] as const;
export type StopPending = typeof STOPS_PENDING[number];

/* The row's own line, with SessionRow.line_args. */
export const LINE_CODES = [
  'starting', 'waiting_on_trust', 'waiting_on_setup', 'waiting_on_approval', 'working', 'needs_you', 'waiting_outside',
  'stopping_now', 'stop_no_row', 'stop_dialog', 'stop_force_offered', 'stop_unconfirmed',
  'stop_pending_ask', 'stop_pending_limit', 'stopped_then_sent', 'stopped_then_peer_message', 'stop_codex_unconfirmed',
  'stopping_wrap_up', 'stop_wrap_up_waits_ask', 'stop_wrap_up_waits_limit', 'stop_wrap_up_unfinished',
  'stop_wrap_up_waits_draft', 'stop_wrap_up_typed_not_sent', 'stop_wrap_up_waits_outside',
  'stopped_wrote_note', 'stopped_no_note',
  'background_tasks', 'recurring_crons', 'wait_ended', 'limit_reached', 'idle', 'stopped', 'interrupted',
  'failed', 'failed_exit', 'not_back', 'trust_not_accepted', 'managed_settings_rejected', 'done', 'task_deleted', 'archived',
  'chat_deleted', 'turn_cut', 'ended_by_user', 'model_request_failed', 'interrupted_step', 'transcript_missing',
] as const;
export type LineCode = typeof LINE_CODES[number];

export interface AgentPick {
  harness?: string | null;
  model?: string | null;
  effort?: string | null;
  ultracode?: boolean | null;
  mode?: string | null;
  /* The Claude path a Claude Code agent runs on. A path a newer sidecar adds
     reads as null. */
  launch_mode?: ProposalLaunchMode | null;
}

/* What kept a Stop's wrap-up from finishing before the agent wrote its
   note, as line_args.cause names it with stop_wrap_up_unfinished: work the
   agent left outside its turn, or a note request Cowork couldn't put to it,
   because a dialog is open in its terminal (`dialog`), Cowork can't find its
   terminal (`no_row`), or for any other reason, on any harness (`not_typed`). */
export const WRAP_UP_CAUSES = ['background_tasks', 'recurring_crons', 'waiting_set', 'dialog', 'no_row', 'not_typed'] as const;
export type WrapUpCause = typeof WRAP_UP_CAUSES[number];

/* The values a row's state line names: SessionRow.line_args. */
export interface LineArgs {
  exit_code: number | null;
  background_tasks: number;
  recurring_crons: number;
  reason: string | null;
  until: string | null;
  /* A cause this build doesn't name reads as null. */
  cause: WrapUpCause | null;
  /* Only with a Claude Code row's waiting_on_trust: the first folder its
     process asks to trust, and how many more it asks about after it. null
     and 0 from a sidecar older than the fields, from a spawn that named no
     folder, and for a folder kind this build doesn't know. */
  trust_folder: ClaudeTrustWaitFolder | null;
  more_folders: number;
  /* With trust_folder: whether the Project's trust question answers any
     folder the process asks to trust, the first or a later one, so the row
     offers Answer. false when the sidecar leaves it out. */
  answerable_any: boolean;
}

/* An agent as the snapshot's `sessions` part carries it (SessionRow). The
   Inbox and the Agents list read the same row. A sidecar older than a field
   leaves it at its default, and a harness, state, watch cause, tools cause or
   line code that a newer sidecar adds reads as null. */
/* The question an agent ended its turn on in its reply, where it opened no
   ask, once it waited a minute for the answer. Mirrors ReplyWait in
   cowork-server's cowork/factory/reply_waits.py. */
export interface ReplyWait {
  question: string;
  /* Only the end of a long question is here. */
  cut: boolean;
  /* The turn that asked. */
  turn_index: number | null;
  since: string;
}

export const MAIL_BADGES = ['stopped', 'loop_stopped', 'permission_class', 'no_wait'] as const;

export interface InboxAgent {
  unread_mail: number;
  held_mail: number;
  mail_badge: (typeof MAIL_BADGES)[number] | null;
  mail_batch_id: string | null;
  woken_by: string | null;
  woken_by_fallback: 'agent' | 'claude_session' | null;
  woken_by_others: number;
  session_id: string;
  project_id: string;
  work_item_id: string | null;
  /* The launch's handle, such as build-3f9a1c2e. */
  name: string;
  harness: AgentHarness | null;
  flow_agent: string;
  /* The agent a sub-session was started from, and its place under it
     (SessionRow.sub_session). Absent for every other agent. */
  sub_session?: SubSessionLink;
  /* Absent until the sub-session reported or was asked to. */
  sub_session_report?: SubSessionReport;
  stage_steps?: readonly StageStepDefinition[];
  /* The ids of the declared stops the user approved in this session and in
     the attempts it continues (SnapshotSessionRow.approved_stops). Absent
     while they approved none. */
  approved_stops?: readonly string[];
  pick: AgentPick | null;
  /* The model, effort and Ultracode a Claude Code agent's process still runs
     on, while a pick the window saved waits for its next start
     (SessionRow.runs_on). null while the process runs on `pick`. */
  runs_on: AgentPick | null;
  /* Such an agent is at rest with nothing the end of its process would cut,
     so the window asks desktop main to start it again on its saved picks
     (SnapshotSessionRow.picks_restart_due, usePicksRestarts). */
  picks_restart_due: boolean;
  conversation_count: number;
  background_tasks: number;
  recurring_crons: number;
  permission_mode: string | null;
  state: SessionState | null;
  state_since: string;
  last_signal_at: string | null;
  /* When the latest launch began; null before the first launch. */
  launched_at: string | null;
  /* The latest launch's seq (SessionRow.launch_seq), which Start again names
     when desktop main holds no tab of the agent, as after a restart. null
     before the first launch, and on a row stored before the sidecar recorded
     it. */
  launch_seq: number | null;
  /* The latest launch's process runs a Codex tab's trust step
     (SessionRow.trust_step): the launch opened it, or desktop main opened
     it in place of a restore's, Resume's or Reopen's `codex resume` while
     Codex didn't trust Cowork's hooks. */
  trust_step: boolean;
  /* The latest launch still owes the agent its go's start line
     (SnapshotSessionRow.owes_start_line): it opened the trust step, or it is
     a Start again whose start line no process received. While the row's
     group is stopped, Start again starts the agent on launch_seq
     (stoppedStartAgain()). */
  owes_start_line: boolean;
  /* An approval of the agent's own plan holds the process of the launch
     `launch_seq` names (SnapshotSessionRow.plan_restart): the newest plan
     ask the agent opened since that launch closed as answered with a held
     approval, whose effort and Ultracode the agent starts again on. The
     window asks desktop main to end that process and start the agent again
     when it turns set, and again at each change of the agent's state while
     it stays set and no answer ended the process (usePlanRestarts). null
     once a later launch is on record, whether or not that launch carried
     the go out: every relaunch of the conversation carries the go until a
     prompt starts a turn (ClaudeRelaunchAnswer.held_plan_go). null too once
     that launch closed, as after End agent or its process's own exit, while
     a quit leaves it open; when the hold was discarded or the Terminal's
     answer won; for picks out of shape; and on every row of a sidecar from
     before the field. */
  plan_restart: PlanRestart | null;
  watch_level: string;
  watch_cause: WatchCause | null;
  /* The sidecar has a Codex request hook whose telemetry did not arrive in time. */
  codex_telemetry_missing: boolean;
  /* Set when the agent started without Cowork's skills and tools. */
  tools_cause: ToolsCause | null;
  /* The user's Pause or Stop that waits on the row's ask, tool or usage limit, or
     that a finished turn left on an idle row (SessionRow.stop_pending). */
  stop_pending: StopPending | null;
  line_code: LineCode | null;
  line_args: LineArgs;
  action_code: string | null;
  group: AgentGroup;
  watch_codes: WatchCode[];
  watch_action_code: 'open_terminal' | null;
  /* The user deleted this agent's records (SessionRow.records_deleted in
     cowork-server's session_state.py). Its next launch clears it, and so
     does a turn the user opens for a Claude Code agent; Code refuses an
     engine agent's turn (ENGINE_RECORDS_DELETED). A row whose state still
     runs can carry it only in a store no process serves again, a quarantine
     bucket or the store of an organization the person left: when a start
     applies that store's records marker, each engine agent whose records it
     deleted loses its Code task whatever its state, and its row gets the
     flag in whatever state it holds. */
  records_deleted: boolean;
  /* The latest Library page the agent's session wrote, which an Anton row
     names (writtenPage()); null while it wrote none, and from a sidecar
     older than the field. */
  latest_page: AgentLatestPage | null;
  /* The label of the part of a split this agent builds, such as `b`, from
     the go that launched it (SnapshotSessionRow.part_label in
     cowork-server's cowork/factory/schemas.py); null for every agent that
     builds no part, Build's own included. The work item page nests such an
     agent under Build (agentGroups), and it never stands in for Build
     (newestAgentOfStep). */
  part_label: string | null;
  /* The wakeups and crons the agent set itself: while one is pending, an Idle
     agent starts its next turn on its own. */
  pending_wakeups: number;
  /* Text the user sent waits in desktop main's queue, or was typed seconds
     ago, and starts the Idle agent's next turn (SnapshotSessionRow.text_on_its_way
     in cowork-server's cowork/factory/schemas.py). */
  text_on_its_way: boolean;
  /* What the agent waits for a reply to (SnapshotSessionRow.reply_wait).
     Absent while it waits for none, and from a sidecar older than the field.
     It puts the agent's work item under Needs you and its stage at "Waiting
     for your reply", while the agent's own state stays Idle (agentWork). */
  reply_wait?: ReplyWait;
}

/* One agent's cost over all its conversations, in integer micro-USD
   (SessionCost in cowork-server's snapshot). */
export interface SessionCost {
  session_id: string;
  usd_priced: number;
  unpriced_requests: number;
  usd_list: number | null;
  working_seconds: number;
  served_by: string[];
  cost_unavailable: boolean;
}

/* The signed-in owner's totals since the sidecar's local midnight. */
export interface TodayTotals {
  since: string;
  usd_priced: number;
  unpriced_requests: number;
  working_seconds: number;
  /* The agents whose cost is unavailable and that were active since `since` (a
     first launch, a turn or a request), so today's total leaves their spend
     out. A deleted project's coordinator counts, though no row lists it. */
  agents_without_cost: number;
}

/* A work item as the snapshot carries it: the record, plus the seq of its
   last event that changes its Inbox entry (SnapshotWorkItem.changed_seq),
   whether its Linear ticket can still be created
   (SnapshotWorkItem.takes_linear_ticket), the Sign off that counts for its
   current Plan (SnapshotWorkItem.start_sign_off), whether a hand-off on it is
   on its way to an agent (SnapshotWorkItem.handoff_under_way), and the
   project's coordinator's suggestion (SnapshotWorkItem.suggestion), which
   only the snapshot's work item carries. */
export interface InboxWorkItem extends Omit<WorkItem, 'repositories'> {
  /* Null when the read left them out: the store asks for them only while a
     view follows them (followPart). */
  repositories: WorkItemRepository[] | null;
  changed_seq: number;
  /* True only while the work item is in progress at Plan, its kind creates a
     Linear ticket, it has no Linear source and its Project names one Linear
     connection with a team. Plan's Continue offers the ticket's line only
     while this is true (continueAsk); whether Build waits for the ticket is
     start_sign_off's to say. */
  takes_linear_ticket: boolean;
  /* The Sign off that counts for the current Plan, its own or the one an
     earlier Plan's draft left it, and whether Build waits for its Linear
     ticket; null off Plan and before that Sign off. */
  start_sign_off: StartSignOff | null;
  denied_draft_pr?: DeniedDraftPr | null;
  /* Absent on older sidecars. Only an eligible Plan or Build hand-off carries a reference. */
  close_handoff?: CloseHandoff | null;
  /* True while a Start's go waits for its launch, or a Sign off's line waits
     to start its agent's next turn, on a Draft or in-progress item. No agent
     of the item runs then and no ask of it is open, so the item stands In
     progress through the hand-off rather than Idle (buildEntries). */
  handoff_under_way: boolean;
  /* The agent whose stage, the one the work item is at, the user has
     accepted: a Sign off or a Stop here, or a closing note where the stage
     has no sign-off, such as Answer's (SnapshotWorkItem.done_stage_session).
     Null while the stage isn't done. */
  done_stage_session: string | null;
  /* The project's coordinator's suggestion of a kind, a model and a depth,
     or null: none stored, "Suggest each agent's picks" off, or a sidecar
     that predates the field. */
  suggestion?: WorkItemSuggestion | null;
  /* What the project's coordinator noted for Plan, in Markdown: an agent's
     reading of the work, never the user's words. Plan's start line quotes
     them, so they come whatever "Suggest each agent's picks" says. Null where
     it noted nothing, and absent on a sidecar that predates the field. */
  coordinator_notes?: string | null;
  /* The version of the User story that holds the plan the user signed off
     last; null before a sign-off, and absent on a sidecar that predates the
     field. */
  signed_story_version?: number | null;
}

/* A New entry as the snapshot's `unread` part carries it (UnreadEntry in the
   shared contract). A line code a newer sidecar adds reads as null, so the
   row still shows its New dot. */
export interface InboxUnread {
  entry_key: string;
  last_read_seq: number;
  marked_seq: number;
  unread_reason: InboxNewLineCode | null;
  unread_params: InboxNewLineParams;
}

/* The one line a New row shows on what changed: its code and the values its
   text names (newLineText in inboxLabels.ts). */
export interface NewLine {
  code: InboxNewLineCode | null;
  params: InboxNewLineParams;
}

export interface InboxSnapshot extends FactoryAskSnapshot {
  sessions: InboxAgent[];
  work_items: InboxWorkItem[];
  /* The New entries; empty from a sidecar from before them. */
  unread: InboxUnread[];
  session_costs: SessionCost[];
  /* null from a sidecar that sends no `today` part. */
  today: TodayTotals | null;
  /* The parts this read left out (`include` on /factory/state): its work
     items' repositories are null, and no dropped work item is listed. A
     sidecar from before `included` leaves nothing out. */
  left_out: readonly FactoryStateInclude[];
}

export type SideBarGroup = 'needs_you' | 'in_progress' | 'idle' | 'todos';
export const SIDE_BAR_GROUPS: readonly SideBarGroup[] = ['needs_you', 'in_progress', 'idle', 'todos'];

/* Where an entry stands: a side bar group while it is open, or how it closed. */
export type EntryStanding = SideBarGroup | 'done' | 'dropped' | 'combined';

/* An agent that waits for a reply, with what it waits on. */
export type ReplyingAgent = InboxAgent & { reply_wait: ReplyWait };

/* What a Needs you entry waits on: one of its open blocking asks; one of
   its agents in the needs-you group, such as one at a trust prompt in its
   terminal, which opens no ask, or one whose ask counts toward another work
   item; or an agent that waits for a reply. */
export type EntryWait = { kind: 'ask'; ask: FactoryAsk } | { kind: 'agent'; agent: InboxAgent } | { kind: 'reply'; agent: ReplyingAgent };

/* An open outside-edit card on one of the user's standards. Settings ›
   Factory › Standards and learning shows it under the standard's row, so no
   work item's page shows or counts it, and Memories doesn't list it. */
export function isOpenStandardChange(ask: FactoryAsk): ask is FactoryAsk & { memory_change: Extract<MemoryChange, { scope: 'standards' }> } {
  return isOpenMemoryChange(ask) && ask.memory_change.scope === 'standards';
}

/* An open outside-edit card on a memory slot, which a work item's page and
   Memories show. */
export function isOpenSlotChange(ask: FactoryAsk): ask is FactoryAsk & { memory_change: MemoryChange } {
  return isOpenMemoryChange(ask) && ask.memory_change.scope !== 'standards';
}

/* The prompts in its terminal that an agent waits on with no ask, which the
   Agents list words in its line (stateLine): the sidecar's needs-you states
   other than `needs_you` itself. */
export const TERMINAL_PROMPTS: ReadonlySet<LineCode> = new Set(['waiting_on_trust', 'waiting_on_setup', 'waiting_on_approval']);

/* A session of a work item, with its own open asks of the kinds in
   BLOCKING_ASK_KINDS, oldest first. */
export interface EntrySession {
  agent: InboxAgent;
  asks: FactoryAsk[];
}

/* Whether the session needs the user now: an ask of its own, or a prompt in
   its terminal. */
export function sessionAsks({ agent, asks }: EntrySession): boolean {
  return asks.length > 0 || agent.group === 'needs_you';
}

/* Every open blocking ask on the work item, its sessions' included. */
export function everyAsk(entry: Pick<InboxEntry, 'asks' | 'sessions'>): FactoryAsk[] {
  return [...entry.asks, ...entry.sessions.flatMap(session => session.asks)];
}

export interface InboxEntry {
  item: InboxWorkItem;
  standing: EntryStanding;
  /* Its open asks of the kinds in BLOCKING_ASK_KINDS, oldest first, less its
     sessions' own (`sessions`): a session runs beside the stages, so its ask
     never moves the work item or shows on its stage row. */
  asks: FactoryAsk[];
  /* The open cut-off requests (`kept_ask`) of its agents, its sessions'
     included, oldest first. They put nothing under Needs you: each waits on
     its agent's page, and the work item page's stage row opens them, less a
     session's. */
  cutOff: FactoryAsk[];
  /* Every agent on it, in the order they joined. */
  agents: InboxAgent[];
  /* The sessions people started from its agents' work, in the same order. */
  sessions: EntrySession[];
  /* While it is done or dropped, its agents that still run and keep it
     under In progress (retainedAgents), less any the window is stopping. */
  retained: InboxAgent[];
  /* Rules, lessons and repository facts its open rule cards hold, counted apart. */
  reviewCounts: RuleItemCounts;
  hasOutsideEdit: boolean;
  /* ISO time the entry entered its standing: the start of its first wait,
     the running agents' earliest start, the newest agent change, or its
     creation. */
  since: string;
  /* On a Needs you entry, the wait that began first, which sets `since` and
     the entry's place among waits that began together. Null on every other
     entry. */
  wait: EntryWait | null;
  /* On a Needs you entry with no open blocking ask, the longest-waiting
     agent at a prompt in its terminal that the Agents list words
     (TERMINAL_PROMPTS), whose line the row shows. Null otherwise. */
  prompt: InboxAgent | null;
  /* The bar and the label's agent, step and parts count. */
  progress: ProgressLine;
  /* The start of its next agent that runs in this window, or that ended
     without the agent, which the standing and the progress already count.
     The item and the asks stay as the snapshot has them. */
  start?: HandoffStart;
  /* Set while the entry is New: something changed since the user last
     opened it (the snapshot's `unread`). */
  newLine: NewLine | null;
  /* The work item's reminder time while it lies ahead. Remind me later
     takes the entry out of the side bar and the Open tab until then. */
  remindedUntil: string | null;
}

export type WorkItemsTab = 'open' | 'done' | 'dropped' | 'all';
export const WORK_ITEMS_TABS: readonly WorkItemsTab[] = ['open', 'done', 'dropped', 'all'];

/* Whether the agent runs a turn now, which a hand-off's Start and a Stop go
   by: its state is in the reducer's working or needs-you group. An agent that
   waits outside Cowork runs no turn, so the next agent can start beside it. */
export function agentRuns(agent: InboxAgent): boolean {
  return agent.group === 'working' || agent.group === 'needs_you';
}

/* Whether the agent works, as every screen words it (agentWork): it runs a
   turn, waits on something other than the user (outside Cowork, or at a usage
   limit), or starts its next turn on its own, from its own wakeup or from text
   on its way to it. A close counts the same agents as working
   (agent_rest.py in cowork-server). */
export function agentWorks(agent: Pick<InboxAgent, 'state' | 'group' | 'pending_wakeups' | 'text_on_its_way'>): boolean {
  return agent.group === 'working' || agent.state === 'waiting_outside' || agent.state === 'limit_reached'
    || agent.state === 'idle' && (agent.pending_wakeups > 0 || agent.text_on_its_way);
}

/* An agent that works or needs the user keeps its work item In progress, and
   counts in the Agents list's totals. */
export function agentBusy(agent: InboxAgent): boolean {
  return agent.group === 'needs_you' || agentWorks(agent);
}

/* Close and Drop follow the sidecar's INACTIVE_SESSION_STATES, including an idle
   agent that can take another turn. A missing state gives no evidence it is live. */
export const INACTIVE_SESSION_STATES: ReadonlySet<SessionState> = new Set(['stopped', 'failed', 'interrupted', 'done']);

/* Whether Close (done) or Drop may move the item. A work item closes from In
   progress and drops from Draft or In progress. A to-do runs no agents, so
   Mark done and Drop both move it from Draft, with no checks. */
export function canMoveWorkItem(item: Pick<WorkItem, 'state' | 'item_type'>, action: 'done' | 'drop'): boolean {
  if (item.item_type === 'todo') return isDraftTodo(item);
  return item.item_type === 'work_item' && (item.state === 'in_progress' || (action === 'drop' && item.state === 'draft'));
}

/* The states of a work item or to-do that is still open, which a Drop
   keeps as dropped_from for its Reopen to give back. */
export const OPEN_WORK_ITEM_STATES = ['draft', 'in_progress'] as const satisfies readonly NonNullable<WorkItem['dropped_from']>[];
export type OpenWorkItemState = (typeof OPEN_WORK_ITEM_STATES)[number];

/* A work item or to-do that is still open: a Draft or in progress, not
   done, dropped or combined. */
export function isOpenWorkItem<T extends Pick<WorkItem, 'state'>>(item: T): item is T & { state: OpenWorkItemState } {
  return isOneOf(OPEN_WORK_ITEM_STATES, item.state);
}

/* A to-do no Start has taken yet. */
export function isDraftTodo(item: Pick<WorkItem, 'state' | 'item_type'>): boolean {
  return item.item_type === 'todo' && item.state === 'draft';
}

/* The kind of work the first agent's card opens on: the item's own, else the
   one the coordinator suggests, or null while neither names one. */
export function openingKind(item: Pick<InboxWorkItem, 'work_kind' | 'suggestion'>): WorkKind | null {
  return item.work_kind ?? item.suggestion?.work_kind ?? null;
}

/* Remind me later takes an open work item or to-do. A done, dropped or
   combined one has nothing to come back to, and the sidecar's snooze route
   refuses it; a reminder it still holds can only be cleared. */
export function canRemindWorkItem(item: Pick<WorkItem, 'state'>): boolean {
  return isOpenWorkItem(item);
}

const NO_SESSIONS: ReadonlySet<string> = new Set();

/* Names one launch of an agent whose Stop the window asked for. A later
   launch of the same agent, as after a Reopen, has a key of its own. */
export function stopKey(sessionId: string, launchSeq: number | null): string {
  return `${sessionId}#${launchSeq ?? ''}`;
}

/* Its agents that still run, as the close checks list them (`_agents` in
   cowork-server's cowork/factory/work_item_lifecycle.py). */
export function runningAgents(entry: Pick<InboxEntry, 'item' | 'agents'>): InboxAgent[] {
  const members = new Set(entry.item.session_ids);
  return entry.agents.filter(agent => members.has(agent.session_id) && agent.project_id === entry.item.project_id &&
    (agent.work_item_id === null || agent.work_item_id === entry.item.id) && agent.state !== null && !INACTIVE_SESSION_STATES.has(agent.state));
}

function retainedAgents(entry: Pick<InboxEntry, 'item' | 'agents'>): InboxAgent[] {
  if (entry.item.state !== 'done' && entry.item.state !== 'dropped') return [];
  return runningAgents(entry);
}

/* The lines an agent's row reads while the wrap-up its Stop asked for has
   not ended the launch: the wrap-up waits on an ask, a usage limit, the
   user's unsent text or a wait outside its turn, it was typed but never
   sent, or it ended before the note. The launch still runs. */
const STOP_NOT_TAKEN: ReadonlySet<LineCode> = new Set([
  'stop_wrap_up_waits_ask', 'stop_wrap_up_waits_limit', 'stop_wrap_up_waits_draft', 'stop_wrap_up_waits_outside',
  'stop_wrap_up_typed_not_sent', 'stop_wrap_up_unfinished',
]);

/* The Stops in `stopping` (stopKey) that still keep their launch from
   holding a closed work item under In progress, read from `snapshot`, the
   store's own rows. A Stop no longer holds once its launch's row reads a
   line that says the wrap-up didn't end it (STOP_NOT_TAKEN), or once its
   work item is open again with no move of the window's over it (`moving`,
   by work item id). A move that shows the item open, as a Reopen's or an
   Undo's does from the click, keeps the Stop until the snapshot carries
   it: when the request fails, the item goes back to its closed state, and
   the Stop still keeps it out of In progress. Returns `stopping` itself
   when every Stop holds. */
export function heldStops(snapshot: InboxSnapshot, stopping: ReadonlySet<string>, moving: ReadonlyMap<string, unknown>): ReadonlySet<string> {
  if (!stopping.size) return stopping;
  const gone = new Set(snapshot.sessions.flatMap(agent => {
    const key = stopKey(agent.session_id, agent.launch_seq);
    if (!stopping.has(key)) return [];
    const notTaken = agent.line_code !== null && STOP_NOT_TAKEN.has(agent.line_code);
    /* The launch runs on a work item that is open again (runningAgents names it there). */
    const reopened = snapshot.work_items.some(item => isOpenWorkItem(item) && !moving.has(item.id) &&
      runningAgents({ item, agents: [agent] }).length > 0);
    return notTaken || reopened ? [key] : [];
  }));
  return gone.size ? new Set([...stopping].filter(key => !gone.has(key))) : stopping;
}

/* The Start again a stopped Codex tab's row offers when desktop main holds
   no tab of the agent, as after a restart, or null. A row that still owes
   its go's start line, after a trust step or a Start again that failed to
   start, sends it with `start_again`. A trust step desktop main opened in
   place of a restore's, Resume's or Reopen's `codex resume` owes none: its
   exit leaves the row Stopped with action `resume` and trust_step, and
   Start again resumes the conversation with `resume`
   (SnapshotSessionRow.owes_start_line in cowork-server's
   cowork/factory/schemas.py). Every other Stopped or Failed row offers
   none. Both name the row's newest launch. */
export function stoppedStartAgain(agent: InboxAgent): StartAgainRow | null {
  if (agent.harness !== 'codex_tab' || agent.group !== 'stopped' || agent.launch_seq === null) return null;
  if (agent.owes_start_line) return { launchSeq: agent.launch_seq, intent: 'start_again' };
  if (agent.trust_step && agent.state === 'stopped' && agent.action_code === 'resume') {
    return { launchSeq: agent.launch_seq, intent: 'resume' };
  }
  return null;
}

function list(value: unknown): unknown[] {
  if (!Array.isArray(value)) throw new MalformedBody();
  return value;
}

function stamp(value: unknown): string {
  if (!Number.isFinite(Date.parse(text(value)))) throw new MalformedBody();
  return value as string;
}

/* A non-negative safe integer, such as a seq or a count. */
export function count(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) throw new MalformedBody();
  return value;
}

function stringFields(row: Record<string, unknown>, keys: string[]): void {
  for (const key of keys) {
    if (typeof row[key] !== 'string') throw new MalformedBody();
  }
}

/* A sidecar from before `tier_key` sends none, which reads as a checkout of
   no facts tier, so no repository's outside-edit card shows on it. */
function workItemRepository(value: unknown): WorkItemRepository {
  const row = record(value);
  stringFields(row, ['repo', 'base_branch']);
  return { ...(row as unknown as WorkItemRepository), tier_key: optionalText(row.tier_key) };
}

function workItem(value: unknown): InboxWorkItem {
  const row = record(value);
  text(row.id);
  text(row.state);
  text(row.item_type);
  stringFields(row, ['title', 'project_id', 'mode']);
  if (row.origin != null) optionalText(record(row.origin).url);
  count(row.priority);
  for (const hours of [row.took_hours, row.first_estimate_high_hours]) {
    if (hours != null && number(hours) < 0) throw new MalformedBody();
  }
  stamp(row.created_at);
  stamp(row.updated_at);
  for (const key of ['flow_step', 'agent_step', 'work_kind', 'branch', 'due', 'notes_page_id', 'findings_page_id']) {
    optionalText(row[key]);
  }
  if (row.pending_close != null) oneOf(['merge', 'cleanup'], row.pending_close);
  if (row.dropped_from != null) oneOf(OPEN_WORK_ITEM_STATES, row.dropped_from);
  texts(row.session_ids);
  texts(row.combined_from);
  for (const source of list(row.sources)) stringFields(record(source), ['ref', 'url']);
  const repositories = row.repositories === null ? null : list(row.repositories).map(workItemRepository);
  for (const part of list(row.parts)) {
    const fields = record(part);
    stringFields(fields, ['label', 'behavior', 'state']);
    optionalText(fields.ticket_ref);
    optionalText(fields.failure);
  }
  for (const pr of list(row.prs)) {
    const fields = record(pr);
    stringFields(fields, ['repo', 'state', 'ci']);
    count(fields.number);
  }
  /* A sidecar from before `changed_seq` still lists its items; they then order
     by creation time alone. */
  const changed = row.changed_seq === undefined ? 0 : count(row.changed_seq);
  /* A sidecar from before `suggestion` sends none, which reads as no suggestion. */
  return {
    ...(row as unknown as WorkItem), repositories, changed_seq: changed, takes_linear_ticket: boolean(row.takes_linear_ticket),
    start_sign_off: startSignOff(row.start_sign_off),
    ...(row.denied_draft_pr != null && { denied_draft_pr: deniedDraftPr(row.denied_draft_pr) }),
    ...(row.close_handoff != null && { close_handoff: readCloseHandoff(row.close_handoff) }),
    /* A sidecar from before `handoff_under_way` sends none, which reads as no
       hand-off under way. */
    handoff_under_way: row.handoff_under_way === undefined ? false : boolean(row.handoff_under_way),
    done_stage_session: optionalText(row.done_stage_session),
    ...(row.suggestion !== undefined && { suggestion: readSuggestion(row.suggestion) }),
    ...(row.coordinator_notes !== undefined && { coordinator_notes: optionalText(row.coordinator_notes) }),
    ...(row.signed_story_version != null && { signed_story_version: count(row.signed_story_version) }),
  };
}

function deniedDraftPr(value: unknown): DeniedDraftPr {
  const row = record(value);
  const opened_seq = count(row.opened_seq);
  const ask_id = text(row.ask_id);
  const session_id = text(row.session_id);
  if (!opened_seq || !ask_id || !session_id) throw new MalformedBody();
  return { session_id, ask_id, opened_seq };
}

/** Read the hand-off reference from the snapshot or from a saved Close. */
export function readCloseHandoff(value: unknown): CloseHandoff {
  const row = record(value);
  const sign_off_seq = count(row.sign_off_seq);
  const handoff_seq = row.handoff_seq === null ? null : count(row.handoff_seq);
  if (!sign_off_seq || handoff_seq === 0) throw new MalformedBody();
  return { session_id: text(row.session_id), sign_off_seq, next_agent: oneOf(FLOW_AGENTS, row.next_agent), handoff_seq };
}

/* A work item with no `start_sign_off` is out of shape, as one with no
   `takes_linear_ticket` is. */
function startSignOff(value: unknown): StartSignOff | null {
  if (value === null) return null;
  const fields = record(value);
  return { session_id: text(fields.session_id), linear_ticket_due: boolean(fields.linear_ticket_due) };
}

/* A suggestion this build can't read, such as one with a depth a newer
   sidecar added, shows as none, so it never costs the user the whole Inbox. */
function readSuggestion(value: unknown): WorkItemSuggestion | null {
  try {
    return parseSuggestion(value);
  } catch {
    diagnostic(LOGGER, 'WARNING', 'factory_suggestion_unreadable');
    return null;
  }
}

function number(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new MalformedBody();
  return value;
}

/* A field an older sidecar doesn't send reads as its default; one that is
   there with the wrong type is a malformed snapshot. */
function optionalNumber(value: unknown, fallback: number): number {
  return value === undefined || value === null ? fallback : number(value);
}

function optionalText(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') throw new MalformedBody();
  return value;
}

function optionalStamp(value: unknown): string | null {
  return value === undefined || value === null ? null : stamp(value);
}

export function texts(value: unknown): string[] {
  return list(value).map(item => {
    if (typeof item !== 'string') throw new MalformedBody();
    return item;
  });
}

/* A list of strings that a row leaves off when it has none: null when it is
   missing or null, and MalformedBody when it is there in another shape, as
   parseDraftPr treats a draft PR. */
export function optionalTexts(value: unknown): string[] | null {
  return value === undefined || value === null ? null : texts(value);
}

function parseTrustWaitFolder(value: unknown): ClaudeTrustWaitFolder | null {
  if (value === undefined || value === null) return null;
  const folder = record(value);
  const kind = known(CLAUDE_TRUST_TARGET_KINDS, text(folder.kind));
  if (kind === null) return null;
  const inside = optionalText(folder.inside);
  const insideName = optionalText(folder.inside_name);
  return {
    kind, target: text(folder.target), name: text(folder.name), folder: text(folder.folder),
    library: boolean(folder.library), working: boolean(folder.working), answerable: boolean(folder.answerable),
    ...(inside === null ? {} : { inside }), ...(insideName === null ? {} : { inside_name: insideName }),
  };
}

function lineArgs(value: unknown): LineArgs {
  const args = value === undefined || value === null ? {} : record(value);
  return {
    exit_code: args.exit_code === undefined || args.exit_code === null ? null : number(args.exit_code),
    background_tasks: optionalNumber(args.background_tasks, 0),
    recurring_crons: optionalNumber(args.recurring_crons, 0),
    reason: optionalText(args.reason),
    until: optionalStamp(args.until),
    cause: known(WRAP_UP_CAUSES, optionalText(args.cause)),
    trust_folder: parseTrustWaitFolder(args.trust_folder),
    more_folders: args.more_folders === undefined || args.more_folders === null ? 0 : count(args.more_folders),
    answerable_any: args.answerable_any === undefined || args.answerable_any === null ? false : boolean(args.answerable_any),
  };
}

/* A literal a newer sidecar adds reads as null, so the row shows what it knows. */
function known<T extends string>(values: readonly T[], value: string | null): T | null {
  return value !== null && (values as readonly string[]).includes(value) ? value as T : null;
}

/* A code a newer sidecar adds is left out, so the row shows what it knows. */
function watchCodes(value: unknown): WatchCode[] {
  if (value === undefined || value === null) return [];
  return texts(value).filter((code): code is WatchCode => (WATCH_CODES as readonly string[]).includes(code));
}

function replyWait(value: unknown): ReplyWait {
  const wait = record(value);
  return { question: text(wait.question), cut: boolean(wait.cut), turn_index: wait.turn_index === null ? null : count(wait.turn_index), since: stamp(wait.since) };
}

function latestPage(value: unknown): AgentLatestPage | null {
  if (value === undefined || value === null) return null;
  const page = record(value);
  return { page_id: text(page.page_id), title: text(page.title) };
}

function agent(value: unknown): InboxAgent {
  const row = record(value);
  const unread = row.unread_mail == null ? 0 : count(row.unread_mail);
  const pick = row.pick == null ? null : record(row.pick);
  if (pick) {
    optionalText(pick.model);
    optionalText(pick.effort);
  }
  return {
    unread_mail: unread,
    held_mail: row.held_mail == null ? unread : count(row.held_mail),
    mail_badge: known(MAIL_BADGES, optionalText(row.mail_badge)),
    mail_batch_id: optionalText(row.mail_batch_id),
    woken_by: optionalText(row.woken_by),
    woken_by_fallback: known(['agent', 'claude_session'] as const, optionalText(row.woken_by_fallback)),
    woken_by_others: row.woken_by_others == null ? 0 : count(row.woken_by_others),
    session_id: text(row.session_id),
    project_id: optionalText(row.project_id) ?? '',
    work_item_id: typeof row.work_item_id === 'string' ? row.work_item_id : null,
    name: text(row.name),
    harness: isAgentHarness(row.harness) ? row.harness : null,
    ...(row.stage_steps != null && { stage_steps: list(row.stage_steps).map(value => {
      const step = record(value);
      return { id: text(step.id), label: step.label === null ? null : text(step.label), kind: oneOf(['work', 'stop'] as const, step.kind) };
    }) }),
    ...(row.approved_stops != null && { approved_stops: texts(row.approved_stops) }),
    ...(row.sub_session != null && { sub_session: subSessionLink(row.sub_session) }),
    ...(row.sub_session_report != null && { sub_session_report: subSessionReport(row.sub_session_report) }),
    flow_agent: typeof row.flow_agent === 'string' ? row.flow_agent : '',
    pick: pick && { ...pick, launch_mode: known(PROPOSAL_LAUNCH_MODES, optionalText(pick.launch_mode)) } as AgentPick,
    runs_on: row.runs_on ? record(row.runs_on) as AgentPick : null,
    picks_restart_due: row.picks_restart_due === true,
    conversation_count: optionalNumber(row.conversation_count, 0),
    background_tasks: optionalNumber(row.background_tasks, 0),
    recurring_crons: optionalNumber(row.recurring_crons, 0),
    permission_mode: optionalText(row.permission_mode),
    state: known(SESSION_STATES, text(row.state)),
    state_since: stamp(row.state_since),
    last_signal_at: optionalStamp(row.last_signal_at),
    launched_at: optionalStamp(row.launched_at),
    launch_seq: row.launch_seq === undefined || row.launch_seq === null ? null : count(row.launch_seq),
    trust_step: row.trust_step === true,
    owes_start_line: row.owes_start_line === true,
    plan_restart: parsePlanRestart(row.plan_restart) ?? null,
    watch_level: optionalText(row.watch_level) ?? '',
    watch_cause: known(WATCH_CAUSES, optionalText(row.watch_cause)),
    codex_telemetry_missing: row.codex_telemetry_missing === true,
    tools_cause: known(TOOLS_CAUSES, optionalText(row.tools_cause)),
    stop_pending: known(STOPS_PENDING, optionalText(row.stop_pending)),
    line_code: known(LINE_CODES, optionalText(row.line_code)),
    line_args: lineArgs(row.line_args),
    action_code: optionalText(row.action_code),
    group: oneOf(AGENT_GROUPS, row.group),
    watch_codes: watchCodes(row.watch_codes),
    watch_action_code: row.watch_action_code === 'open_terminal' ? 'open_terminal' : null,
    records_deleted: row.records_deleted === true,
    latest_page: latestPage(row.latest_page),
    part_label: optionalText(row.part_label),
    pending_wakeups: optionalNumber(row.pending_wakeups, 0),
    text_on_its_way: row.text_on_its_way === true,
    ...(row.reply_wait != null && { reply_wait: replyWait(row.reply_wait) }),
  };
}

/* Mirrors SubSessionReport in cowork-server's cowork/factory/session_state.py. */
export interface SubSessionReport {
  /* The latest press of Report to {agent}; null when it only reported by itself. */
  asked_at: string | null;
  /* The parent's Messages, or, once the parent ended, the sub-session's own
     section of the findings page. */
  to: 'parent' | 'findings';
  /* When its latest report arrived. A press clears it. */
  arrived_at: string | null;
}

function subSessionReport(value: unknown): SubSessionReport {
  const row = record(value);
  return { asked_at: optionalStamp(row.asked_at), to: oneOf(['parent', 'findings'] as const, row.to), arrived_at: optionalStamp(row.arrived_at) };
}

/* The agents a sub-session's tree starts under. */
export const SUB_SESSION_ROOTS = FLOW_AGENTS.filter((agent): agent is SubSessionLink['root_agent'] => agent !== 'coordinator' && agent !== 'sub_session');

function subSessionLink(value: unknown): SubSessionLink {
  const row = record(value);
  const numbers = list(row.numbers).map(count);
  if (numbers.length === 0 || numbers.includes(0)) throw new MalformedBody();
  return {
    parent_session_id: text(row.parent_session_id), root_agent: oneOf(SUB_SESSION_ROOTS, row.root_agent), numbers,
    fork_of: optionalText(row.fork_of), may_write: boolean(row.may_write),
  };
}

function flowAgent(value: unknown): FlowAgent | undefined {
  return known(FLOW_AGENTS, optionalText(value)) ?? undefined;
}

function optionalCount(value: unknown): number | undefined {
  return value === undefined || value === null ? undefined : count(value);
}

/* A New line's values. A flow agent this build doesn't know reads as absent,
   so the line names the generic agent instead. */
function newLineParams(value: unknown): InboxNewLineParams {
  const row = record(value);
  const params: { -readonly [K in keyof InboxNewLineParams]: InboxNewLineParams[K] } = {};
  const named = flowAgent(row.agent);
  const other = flowAgent(row.other_agent);
  if (named) params.agent = named;
  if (other) params.other_agent = other;
  for (const key of ['target', 'repo', 'summary', 'part', 'step', 'folder', 'inside', 'stopped_by'] as const) {
    const words = optionalText(row[key]);
    if (words !== null) params[key] = words;
  }
  for (const key of ['number', 'count', 'agent_number', 'other_agent_number'] as const) {
    const amount = optionalCount(row[key]);
    if (amount !== undefined) params[key] = amount;
  }
  if (row.checks !== undefined && row.checks !== null) params.checks = texts(row.checks);
  return params;
}

function unread(value: unknown): InboxUnread {
  const row = record(value);
  return {
    entry_key: text(row.entry_key),
    last_read_seq: count(row.last_read_seq),
    marked_seq: count(row.marked_seq),
    unread_reason: known(INBOX_NEW_LINE_CODES, optionalText(row.unread_reason)),
    unread_params: row.unread_params === undefined || row.unread_params === null ? {} : newLineParams(row.unread_params),
  };
}

function sessionCost(value: unknown): SessionCost {
  const row = record(value);
  if (typeof row.cost_unavailable !== 'boolean') throw new MalformedBody();
  return {
    session_id: text(row.session_id),
    usd_priced: number(row.usd_priced),
    unpriced_requests: number(row.unpriced_requests),
    usd_list: row.usd_list === null ? null : number(row.usd_list),
    working_seconds: number(row.working_seconds),
    served_by: texts(row.served_by),
    cost_unavailable: row.cost_unavailable,
  };
}

function todayTotals(value: unknown): TodayTotals {
  const row = record(value);
  return {
    since: stamp(row.since),
    usd_priced: number(row.usd_priced),
    unpriced_requests: number(row.unpriced_requests),
    working_seconds: number(row.working_seconds),
    agents_without_cost: optionalNumber(row.agents_without_cost, 0),
  };
}

function boolean(value: unknown): boolean {
  if (typeof value !== 'boolean') throw new MalformedBody();
  return value;
}

/* An option's label, the Codex engine's or Anton's description of it, which
   is null for a Factory MCP question, and Anton's value for it, which only an
   Anton option carries. */
function askOption(value: unknown): AskOption {
  const { label, description, value: optionValue } = record(value);
  if (typeof label !== 'string' || (description !== null && typeof description !== 'string')) throw new MalformedBody();
  const picked = optionalText(optionValue);
  return picked === null ? { label, description } : { label, description, value: picked };
}

/* A question's `suggested` names one of its options by label; any other
   value reads as no suggestion (suggestedOption). */
function askQuestion(value: unknown): AskQuestion {
  const row = record(value);
  if (typeof row.text !== 'string') throw new MalformedBody();
  const options = list(row.options).map(askOption);
  return {
    text: row.text,
    options,
    multi_select: boolean(row.multi_select),
    is_other: boolean(row.is_other),
    ...suggestedOption(row.suggested, options),
  };
}

/* An ask's questions as the snapshot reads them. A list or a question out
   of shape throws MalformedBody. */
export function askQuestions(value: unknown): AskQuestion[] {
  return list(value).map(askQuestion);
}

/* A rule, profile line or lesson (QuotedRuleItem), which names no repository. */
function quotedRuleItem(rule: Record<string, unknown>): void {
  oneOf(['profile', 'rules', 'lessons'], rule.slot);
  if (rule.repo != null || rule.repo_name != null) throw new MalformedBody();
}

/* A repository fact (RepositoryFactItem), which names its repository and sits in lessons. */
function repositoryFactItem(rule: Record<string, unknown>): void {
  oneOf(['lessons'], rule.slot);
  text(rule.repo);
  text(rule.repo_name);
  optionalText(rule.command);
  if (rule.evidence_seq != null) count(rule.evidence_seq);
}

/* One item of a rule card, read as the branch of RuleItem its scope names. */
function ruleItem(value: unknown): void {
  const rule = record(value);
  text(rule.text);
  if (rule.decision != null) oneOf(['save', 'edit', 'drop'], rule.decision);
  if (rule.replaces_kind != null) oneOf(RULE_KINDS, rule.replaces_kind);
  if (rule.rule_kind != null) oneOf(RULE_KINDS, rule.rule_kind);
  for (const key of ['quote', 'quote_turn_id', 'replaces']) optionalText(rule[key]);
  if (rule.quote_at != null) stamp(rule.quote_at);
  if (oneOf(RULE_SCOPES, rule.scope) === 'repository') repositoryFactItem(rule);
  else quotedRuleItem(rule);
}

const PRIORITIES: readonly WorkItemPriority[] = [0, 1, 2, 3, 4];

function priority(value: unknown): WorkItemPriority {
  const level = PRIORITIES.find(candidate => candidate === value);
  if (level === undefined) throw new MalformedBody();
  return level;
}

/* A text that may be empty, such as a ticket's description or the passage a
   patch removes. */
function textOrEmpty(value: unknown): string {
  if (typeof value !== 'string') throw new MalformedBody();
  return value;
}

function linearTicketDraft(value: unknown): LinearTicketDraft {
  const row = record(value);
  return { title: text(row.title), description: textOrEmpty(row.description) };
}

/* One row of an update's card, read as the branch of LinearChange its label
   names. */
function linearChange(value: unknown): LinearChange {
  const row = record(value);
  const label = oneOf(LINEAR_CHANGE_LABELS, row.label);
  if (label === 'relation') {
    return { label, action: oneOf(['add', 'remove'] as const, row.action), type: oneOf(['blocks', 'related'] as const, row.type),
      left: text(row.left), right: text(row.right) };
  }
  return { label, before: textOrEmpty(row.before), after: textOrEmpty(row.after) };
}

/* A card's rows, of which there is at least one. */
function linearRows<Row>(value: unknown, parse: (row: unknown) => Row): Row[] {
  const rows = list(value).map(parse);
  if (!rows.length) throw new MalformedBody();
  return rows;
}

/** A card only offers an outside write when it can display the entire change,
 * so a write of any other shape throws MalformedBody. */
export function parseLinearWrite(value: unknown): LinearWrite | undefined {
  if (value == null) return undefined;
  const row = record(value);
  const team = { team: text(row.team), ...(row.team_name != null && { team_name: text(row.team_name) }) };
  const kind = oneOf(LINEAR_WRITE_KINDS, row.kind);
  switch (kind) {
    case 'ticket':
      return { ...team, kind, priority: priority(row.priority), ...linearTicketDraft(row),
        ...(row.story_version != null && { story_version: count(row.story_version) }),
        ...(row.replaces_story != null && { replaces_story: boolean(row.replaces_story) }),
        ...(row.published != null && { published: linearTicketDraft(row.published) }) };
    case 'sub_issues':
      return { ...team, kind, priority: priority(row.priority), parent: text(row.parent),
        parts: linearRows(row.parts, part => ({ label: text(record(part).label), ...linearTicketDraft(part) })) };
    case 'update':
      return { ...team, kind, issue: text(row.issue), changes: linearRows(row.changes, linearChange) };
  }
}

/* What a kept card shows, read as the branch of KeptShown its `shows`
   names. */
function keptShown(value: unknown): KeptShown {
  const row = record(value);
  const shows = oneOf(KEPT_SHOWS, row.shows);
  switch (shows) {
    case 'plan':
      return { shows, plan: textOrEmpty(row.plan), plan_truncated: boolean(row.plan_truncated) };
    case 'questions': {
      const questions = askQuestions(row.questions);
      if (!questions.length) throw new MalformedBody();
      return { shows, questions };
    }
    case 'draft_pr': {
      const head = record(row.draft_pr);
      return { shows, draft_pr: {
        repo: textOrEmpty(head.repo), head: textOrEmpty(head.head), base: textOrEmpty(head.base), title: textOrEmpty(head.title),
      } };
    }
    case 'linear_write':
      return { shows, linear_kind: oneOf(LINEAR_WRITE_KINDS, row.linear_kind), summary: textOrEmpty(row.summary) };
  }
}

/** A `kept_ask` card's `kept` (KeptAsk in cowork-server's
 * cowork/factory/ask_records.py), read strictly: a field out of shape, or a
 * `shows`, `cut` or action this build doesn't know, throws MalformedBody, so
 * a contract drift shows as a load error, never as a card whose buttons
 * type a line it doesn't show. An Answer needs the questions it answers and
 * the bound its box shows. */
export function parseKeptAsk(value: unknown): KeptAsk {
  const row = record(value);
  const keptFrom = text(row.kept_from);
  if (keptFrom.length > ASK_ID_MAX_CHARS) throw new MalformedBody();
  const shown = keptShown(row.shown);
  const actions = list(row.actions).map(action => oneOf(KEPT_ACTIONS, action));
  /* Every kept card offers Dismiss. */
  if (!actions.includes('dismiss')) throw new MalformedBody();
  const answerMaxChars = row.answer_max_chars === null ? null : count(row.answer_max_chars);
  if (answerMaxChars === 0) throw new MalformedBody();
  if (actions.includes('answer') && (shown.shows !== 'questions' || answerMaxChars === null)) throw new MalformedBody();
  return {
    kept_from: keptFrom,
    original_kind: oneOf(['plan_review', 'question', 'reaches_people'] as const, row.original_kind),
    original_opened_at: stamp(row.original_opened_at),
    cut: oneOf(KEPT_CUTS, row.cut),
    shown,
    actions,
    answer_max_chars: answerMaxChars,
    answer_may_have_reached: boolean(row.answer_may_have_reached),
    ...(row.send_hold != null && { send_hold: oneOf(SEND_RECORD_REASONS, row.send_hold) }),
  };
}

/* One row of a change card, read as the branch its action names. The
   answer's fields are missing or null until the card is answered. A refusal
   this build doesn't know reads as null, so the row still says it couldn't
   apply. */
function workItemChange(value: unknown): WorkItemChange {
  const row = record(value);
  if (typeof row.reason !== 'string') throw new MalformedBody();
  const fields = {
    work_item_id: text(row.work_item_id),
    reason: row.reason,
    selected: boolean(row.selected),
    title: optionalText(row.title),
    outcome: row.outcome == null ? null : oneOf(WORK_ITEM_CHANGE_OUTCOMES, row.outcome),
    refusal: known(WORK_ITEM_CHANGE_REFUSALS, optionalText(row.refusal)),
    undo: row.undo == null ? false : boolean(row.undo),
  };
  const none = { target_id: null, target_title: null };
  switch (oneOf(WORK_ITEM_CHANGE_ACTIONS, row.action)) {
    case 'set_priority':
      return { ...fields, ...none, action: 'set_priority', value: priority(row.value), before: row.before == null ? null : priority(row.before) };
    case 'set_kind':
      return { ...fields, ...none, action: 'set_kind', value: oneOf(WORK_KINDS, row.value),
        before: row.before == null ? null : oneOf(WORK_KINDS, row.before) };
    case 'combine':
      return { ...fields, action: 'combine', value: null, target_id: text(row.target_id), target_title: optionalText(row.target_title), before: null };
    case 'split':
      return { ...fields, ...none, action: 'split', value: count(row.value), before: null };
  }
}

/* A change card's rows, and on a recent card the rows whose Undo shows,
   each an index of one of its rows. */
function changeCard(row: Record<string, unknown>): Pick<FactoryAsk, 'changes' | 'undo_available'> {
  const changes = row.changes == null ? [] : list(row.changes).map(workItemChange);
  const undo = row.undo_available == null ? [] : list(row.undo_available).map(count);
  if (undo.some(index => index >= changes.length)) throw new MalformedBody();
  return { changes, undo_available: undo };
}

/* What a permission's Allow lets run. A choice this build doesn't know is
   left out, so the card offers only what it can name, and Allow once and Deny
   stay. A warning or a hidden-request reason it doesn't know fails the read:
   dropping either would show a wide choice with no warning, or a request that
   hides part of itself as whole. */
function permissionGrant(value: unknown): PermissionGrant {
  const grant = record(value);
  stringFields(grant, ['type']);
  return {
    type: text(grant.type), tool_name: optionalText(grant.tool_name), command: optionalText(grant.command),
    paths: texts(grant.paths), hosts: texts(grant.hosts),
    arguments: list(grant.arguments).map(item => {
      const argument = record(item);
      stringFields(argument, ['name', 'value']);
      return { name: argument.name as string, value: argument.value as string };
    }),
    patch: optionalText(grant.patch), program: optionalText(grant.program),
    withheld: grant.withheld == null ? null : oneOf(WITHHELD_REASONS, grant.withheld),
    choices: list(grant.choices).map(record).flatMap(choice => {
      const decision = known(LASTING_ALLOWS, typeof choice.decision === 'string' ? choice.decision : null);
      return decision ? [{
        decision, keeps: texts(choice.keeps),
        warning: choice.warning == null ? null : oneOf(CHOICE_WARNINGS, choice.warning),
      }] : [];
    }),
  };
}

function ask(value: unknown): FactoryAsk {
  const row = record(value);
  text(row.ask_id);
  text(row.kind);
  stamp(row.opened_at);
  stringFields(row, ['summary', 'project_id', 'state']);
  texts(row.answerable_in);
  if (row.coordinator_writing !== undefined) boolean(row.coordinator_writing);
  if (row.claude_mindshub_skips_asks != null) boolean(row.claude_mindshub_skips_asks);
  optionalText(row.estimate_text);
  optionalText(row.skill_step_id);
  const questions = askQuestions(row.questions);
  if (row.kind === 'rule_proposal' && row.rules !== undefined) {
    if (row.rule_publication_pending !== undefined && typeof row.rule_publication_pending !== 'boolean') throw new MalformedBody();
    for (const item of list(row.rules)) ruleItem(item);
  }
  if (row.kind === 'memory_change' && row.memory_change != null) {
    const change = record(row.memory_change);
    /* A standard changes only in the standards scope, and a memory slot only in a memory tier. */
    if (change.scope === 'standards') oneOf(STANDARD_KINDS, change.slot);
    else {
      oneOf(['profile', 'rules', 'lessons'], change.slot);
      oneOf(MEMORY_CHANGE_SCOPES, change.scope);
    }
    optionalText(change.repo);
    text(change.external_version_id);
    stringFields(change, ['diff']);
    boolean(change.initial_snapshot);
    if (change.removed !== undefined) boolean(change.removed);
    if (change.revert_pending !== undefined) boolean(change.revert_pending);
    optionalText(change.suspected_writer);
    optionalStamp(change.changed_at);
  }
  if (row.answered_at != null) stamp(row.answered_at);
  if (row.closed_at != null) stamp(row.closed_at);
  const grant = row.grant == null ? null : permissionGrant(row.grant);
  const terminalReason = known(ASK_TERMINAL_REASONS, optionalText(row.terminal_reason));
  /* A page question's card names its page and opens it at the item's line,
     counted from 1. An Anton ask names the chat and question its answer goes to,
     and one a restart withdrew names why. */
  for (const key of ['page_id', 'item_key', 'page_title', 'conversation_id', 'question_id', 'withdrawal_reason']) optionalText(row[key]);
  /* A queued ask names the ask that holds it, which its card links to. */
  optionalText(row.queue_blocked_by);
  if (row.line != null && count(row.line) === 0) throw new MalformedBody();
  /* Only a draft PR ask carries `draft_pr`; the sidecar leaves the key off every other ask. */
  const draftPr = parseDraftPr(row.draft_pr);
  const linearWrite = parseLinearWrite(row.linear_write);
  if (linearWrite && (draftPr || row.kind !== 'reaches_people')) throw new MalformedBody();
  /* Only a repository_add ask carries `repository_add`, and it always does. */
  const repositoryAdd = parseRepositoryAdd(row.kind, row.repository_add);
  /* Only a kept card carries `kept`, and it carries its copy there alone:
     never a plan, questions, parts, a draft PR or a Linear write of its
     own, which its card would show as the live ask's and answer as one. */
  const kept = row.kind === 'kept_ask' ? parseKeptAsk(row.kept) : undefined;
  if (row.kind !== 'kept_ask' && row.kept != null) throw new MalformedBody();
  if (kept && (row.plan != null || questions.length > 0 || (row.parts != null && list(row.parts).length > 0) || draftPr || linearWrite)) {
    throw new MalformedBody();
  }
  /* The producer decides which card renders the ask. A sidecar from before
     `source` names none, and a newer one may name a producer this build
     doesn't know, so neither the MCP question card nor the engine card
     claims it. */
  /* Auto's answer and a plan's rows read as absent when this build can't
     read them, so the ask waits on the user and shows no rows. A kept
     card's `kept` goes on as parsed above, never as sent. */
  const { plan_picks: planPicks, auto, auto_start_hold: startHold, auto_start_hold_personal_row: personalRow,
    anton_write_approval: approval, launch_failure_reason: reopenReason, launch_failure_folder: failedFolder, queued_start: queued, kept: _sentKept, ...rest } = row;
  const shownPicks = parsePlanPicks(planPicks);
  const autoAnswer = parseAutoAnswer(auto);
  /* A write approval this build can't read is left out, as the sidecar
     leaves out one it can't read. */
  const writeApproval = parseAntonWriteApproval(approval);
  /* A Send back's mark this build can't read reads as absent, so the redo
     waits on the user's Start. */
  const handoff = row.handoff == null ? row.handoff
    : { ...record(row.handoff), sent_back: sentBack(record(row.handoff).sent_back), sent_back_at: sentBackAt(record(row.handoff).sent_back_at),
      then: signOffThen(record(row.handoff).then),
      suggested: signOffSuggested(record(row.handoff).suggested) };
  return {
    ...(rest as unknown as FactoryAsk), handoff: handoff as FactoryAsk['handoff'], grant, questions, proposal: parseAskProposal(row.proposal), permission: parseAskPermission(row.permission),
    agent_folder: parseAskAgentFolder(row.agent_folder),
    ...(writeApproval && { anton_write_approval: writeApproval }),
    ...(shownPicks && { plan_picks: shownPicks }),
    ...(autoAnswer && { auto: autoAnswer }),
    ...(isOneOf(AUTO_START_HOLDS, startHold) && {
      auto_start_hold: startHold, ...(personalRow === true && { auto_start_hold_personal_row: true }),
    }),
    ...(draftPr && { draft_pr: draftPr }),
    ...(linearWrite && { linear_write: linearWrite }),
    ...(repositoryAdd && { repository_add: repositoryAdd }),
    ...(kept && { kept }),
    /* Why the sidecar reopened the ask, read as the reasons this build
       names, and any other as `other`. */
    ...(reopenReason !== undefined && { launch_failure_reason: parseReopenReason(reopenReason) }),
    /* A queue this build can't read reads as none, so the ask waits on the user. */
    ...(queued !== undefined && { queued_start: parseQueuedStart(queued) }),
    /* A folder this build can't read reads as none, so the card names no folder. */
    ...(failedFolder !== undefined && { launch_failure_folder: typeof failedFolder === 'string' && failedFolder ? failedFolder : null }),
    terminal_reason: terminalReason,
    source: askSource(row.source),
    ...(row.kind === 'work_item_change' && changeCard(row)),
  };
}

/** One page of the answers route: closed asks, newest close first, and
 * the cursor for the next page, or null on the last one. The cursor is the
 * sidecar's own string, which the next read sends back unchanged as `before`. */
export interface AnswerHistoryPage {
  asks: FactoryAsk[];
  next_before: string | null;
}

/**
 * A page of the answers route (FACTORY_ANSWERS_PATH), read as the snapshot
 * reads its asks. An open ask, one with no close time, a note that isn't text
 * or a pick out of shape throws MalformedBody, so History shows a load error
 * rather than a wrong row.
 */
export function parseAnswerHistory(body: unknown): AnswerHistoryPage {
  const page = record(body);
  return {
    asks: list(page.asks).map(answeredAsk),
    next_before: page.next_before == null ? null : text(page.next_before),
  };
}

/* A recent change card: an answered `work_item_change` ask. */
function changeCardAsk(value: unknown): FactoryAsk {
  const parsed = ask(value);
  if (parsed.kind !== 'work_item_change' || parsed.state === 'open') throw new MalformedBody();
  return parsed;
}

function sentBack(value: unknown): SentBack | null {
  return (SENT_BACK_MARKS as readonly unknown[]).includes(value) ? value as SentBack : null;
}

/* A sign-off's `then` this build can't read reads as absent, so its buttons
   keep their own names and its Sign off starts nothing more. Its next pick
   goes with `next_agent` alone, as the sidecar pairs them. */
function signOffThen(value: unknown): SignOffThen | null {
  if (typeof value !== 'object' || value === null) return null;
  const then = value as Record<string, unknown>;
  const agent = (field: unknown): FlowAgent | null | undefined =>
    field == null ? null : isOneOf(FLOW_AGENTS, field) ? field : undefined;
  const nextAgent = agent(then.next_agent);
  const sendBackTo = agent(then.send_back_to);
  const goesOn = then.goes_on == null ? null : isOneOf(SIGN_OFF_GOES_ON, then.goes_on) ? then.goes_on : undefined;
  if (nextAgent === undefined || sendBackTo === undefined || goesOn === undefined || (nextAgent === null) === (goesOn === null)) return null;
  return {
    next_agent: nextAgent, goes_on: goesOn, send_back_to: sendBackTo,
    next_pick: nextAgent === null ? null : nextStagePick(then.next_pick),
    next_start_line_heads: nextAgent === null ? null : nextStartLineHeads(then.next_start_line_heads),
    ...(isPageVersion(then.replaces_edit) && { replaces_edit: then.replaces_edit }),
  };
}

/* Start line heads this build can't read read as none, so the picks menu
   shows no start line rather than one the Sign off wouldn't send. */
function nextStartLineHeads(value: unknown): StartLineHeads | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const heads: Partial<Record<StartHarness, string>> = {};
  for (const [harness, head] of Object.entries(value)) {
    if (!isOneOf(START_HARNESSES, harness) || typeof head !== 'string') return null;
    heads[harness] = head;
  }
  return heads;
}

/* A Send back's time this build can't read reads as absent, so the note
   card names no time. */
function sentBackAt(value: unknown): string | null {
  return typeof value === 'string' && Number.isFinite(Date.parse(value)) ? value : null;
}

/* A next pick this build can't read reads as none, so the picks pill names
   its stage alone and the Sign off leaves the pick to the sidecar. */
function nextStagePick(value: unknown): NextStagePick | null {
  if (typeof value !== 'object' || value === null) return null;
  const { harness, launch_mode: launchMode = null, model = null, effort = null, ultracode = false } = value as Record<string, unknown>;
  if (!isOneOf(START_HARNESSES, harness)) return null;
  if (launchMode !== null && !isOneOf(PROPOSAL_LAUNCH_MODES, launchMode)) return null;
  if ((model !== null && typeof model !== 'string') || (effort !== null && typeof effort !== 'string') || typeof ultracode !== 'boolean') return null;
  const alias = (value as Record<string, unknown>).model_alias;
  if (alias != null && typeof alias !== 'string') return null;
  return { harness, launch_mode: launchMode, model, effort, ultracode, ...(alias != null && { model_alias: alias }) };
}

/* A sign-off's kept suggestion this build can't read reads as none, so
   the picks pill tags nothing. */
function signOffSuggested(value: unknown): SuggestedPick | null {
  if (typeof value !== 'object' || value === null) return null;
  const { harness = null, model = null, effort = null, ultracode = null } = value as Record<string, unknown>;
  if (harness !== null && !isOneOf(HARNESSES, harness)) return null;
  if ((model !== null && typeof model !== 'string') || (effort !== null && typeof effort !== 'string')
    || (ultracode !== null && typeof ultracode !== 'boolean')) return null;
  return { harness, model, effort, ultracode };
}

function answeredAsk(value: unknown): FactoryAsk {
  const parsed = ask(value);
  if (parsed.state === 'open') throw new MalformedBody();
  const row = record(value);
  if (row.handoff != null) optionalText(record(row.handoff).note);
  return { ...parsed, closed_at: stamp(row.closed_at), go_pick: row.go_pick == null ? null : answeredPick(row.go_pick) };
}

function answeredPick(value: unknown): AnsweredPick {
  const pick = record(value);
  return {
    harness: oneOf([...START_HARNESSES, 'anton'] as const, pick.harness),
    launch_mode: pick.launch_mode == null ? null : oneOf(['own_login', 'mindshub'] as const, pick.launch_mode),
    model: optionalText(pick.model),
    effort: optionalText(pick.effort),
  };
}

/* A session whose start failed gives its number back (_next_number in
   cowork-server's cowork/factory/sub_sessions.py). Its row says that it
   failed until another start takes the number, whose row then stands for
   both. */
function withoutRetriedStarts(sessions: InboxAgent[]): InboxAgent[] {
  const launched = (row: InboxAgent) => row.launched_at ? Date.parse(row.launched_at) : 0;
  return sessions.filter(row => {
    if (!row.sub_session || row.state !== 'failed' || row.conversation_count > 0) return true;
    const number = row.sub_session.numbers.at(-1);
    return !sessions.some(other => other.work_item_id === row.work_item_id && other.sub_session?.numbers.at(-1) === number
      && launched(other) > launched(row));
  });
}

/**
 * The parts of a snapshot body the Inbox and the Agents list read, from the
 * window's one read. A sidecar from before `work_items`, `unread`,
 * `session_costs` or `today` answers no such part, which reads as no work
 * items, no New entries, no costs and no totals. A part that is there but has the wrong shape throws MalformedBody,
 * so a contract drift shows as a load error, never as an empty Inbox.
 */
export function parseInboxSnapshot(body: unknown): InboxSnapshot {
  const snapshot = record(body);
  return {
    epoch: count(snapshot.epoch),
    as_of_seq: count(snapshot.as_of_seq),
    open_asks: snapshot.open_asks === undefined ? [] : list(snapshot.open_asks).map(ask),
    recent_expired_asks: snapshot.recent_expired_asks === undefined ? [] : list(snapshot.recent_expired_asks).map(ask),
    recent_restarted_asks: snapshot.recent_restarted_asks === undefined ? [] : list(snapshot.recent_restarted_asks).map(ask),
    recent_rule_saves: snapshot.recent_rule_saves === undefined ? [] : list(snapshot.recent_rule_saves).map(ask),
    recent_change_cards: snapshot.recent_change_cards === undefined ? [] : list(snapshot.recent_change_cards).map(changeCardAsk),
    sessions: snapshot.sessions === undefined ? [] : withoutRetriedStarts(list(snapshot.sessions).map(agent)),
    work_items: snapshot.work_items === undefined ? [] : list(snapshot.work_items).map(workItem),
    unread: snapshot.unread === undefined ? [] : list(snapshot.unread).map(unread),
    session_costs: snapshot.session_costs === undefined ? [] : list(snapshot.session_costs).map(sessionCost),
    today: snapshot.today === undefined || snapshot.today === null ? null : todayTotals(snapshot.today),
    left_out: snapshot.included === undefined ? [] : leftOut(list(snapshot.included)),
  };
}

/* Whether one of `sessions` names a dropped work item, or one the snapshot
   doesn't hold, which a lean read leaves out when dropped: a view that names
   their work items asks for the dropped ones (followPart) while it shows. It
   stays true once they come, so the view keeps asking. */
export function namesDroppedItem(snapshot: InboxSnapshot | null, sessions: readonly Pick<InboxAgent, 'work_item_id' | 'project_id'>[]): boolean {
  if (!snapshot) return false;
  return sessions.some(agent => agent.work_item_id !== null && !snapshot.work_items.some(item =>
    item.id === agent.work_item_id && item.project_id === agent.project_id && item.state !== 'dropped'));
}

/* A work item's key across projects, for joining one snapshot's rows to another's. */
function workItemKey(item: InboxWorkItem): string {
  return item.project_id + ':' + item.id;
}

/* A held snapshot (useFactoryInbox) with the parts a later read sent and it
   left out: the latest's dropped work items join its own, and its work
   items take the latest's repositories. Its own rows otherwise stay as held. */
export function withReadParts(held: InboxSnapshot, latest: InboxSnapshot): InboxSnapshot {
  const read = held.left_out.filter(part => !latest.left_out.includes(part));
  if (read.length === 0) return held;
  const latestItems = new Map(latest.work_items.map(item => [workItemKey(item), item]));
  const heldKeys = new Set(held.work_items.map(workItemKey));
  const repositories = read.includes('repositories');
  return {
    ...held,
    left_out: held.left_out.filter(part => !read.includes(part)),
    work_items: [
      ...held.work_items.map(item => (repositories && item.repositories === null
        ? { ...item, repositories: latestItems.get(workItemKey(item))?.repositories ?? null } : item)),
      ...(read.includes('dropped') ? latest.work_items.filter(item => item.state === 'dropped' && !heldKeys.has(workItemKey(item))) : []),
    ],
  };
}

/* A Start's new work item and its open asks as the lean state carries them,
   read just after the create (cowork-server's FactoryStartedRows): the Start
   box's answer brings them, so the window draws the row before its next read
   of the state. */
export interface StartedRows {
  epoch: number;
  as_of_seq: number;
  work_items: InboxWorkItem[];
  open_asks: FactoryAsk[];
}

export function parseStartedRows(body: unknown): StartedRows {
  const rows = record(body);
  return {
    epoch: count(rows.epoch),
    as_of_seq: count(rows.as_of_seq),
    work_items: list(rows.work_items).map(workItem),
    open_asks: list(rows.open_asks).map(ask),
  };
}

/* Whether a read of `snapshot` comes before `rows` were read, so it can lack
   them: the same store, at an earlier position. */
export function startedAhead(rows: StartedRows, snapshot: Pick<InboxSnapshot, 'epoch' | 'as_of_seq'>): boolean {
  return rows.epoch === snapshot.epoch && rows.as_of_seq > snapshot.as_of_seq;
}

/* `snapshot` with each of `started` that it comes before (startedAhead):
   their work items and open asks that it lacks join its own. A started row
   is lean, so a joined item with no repositories marks them left out, and a
   view that follows them reads them again. */
export function withStartedRows(snapshot: InboxSnapshot, started: readonly StartedRows[]): InboxSnapshot {
  const ahead = started.filter(rows => startedAhead(rows, snapshot));
  const items = new Set(snapshot.work_items.map(workItemKey));
  const asks = new Set(snapshot.open_asks.map(askProjectionKey));
  const newItems = ahead.flatMap(rows => rows.work_items).filter(item => !items.has(workItemKey(item)));
  const newAsks = ahead.flatMap(rows => rows.open_asks).filter(row => !asks.has(askProjectionKey(row)));
  if (newItems.length === 0 && newAsks.length === 0) return snapshot;
  const leftOut = newItems.some(item => item.repositories === null) && !snapshot.left_out.includes('repositories')
    ? [...snapshot.left_out, 'repositories' as const] : snapshot.left_out;
  return { ...snapshot, left_out: leftOut, work_items: [...snapshot.work_items, ...newItems], open_asks: [...snapshot.open_asks, ...newAsks] };
}

function leftOut(included: readonly unknown[]): FactoryStateInclude[] {
  if (!included.every(part => isOneOf(FACTORY_STATE_INCLUDES, part))) throw new MalformedBody();
  return FACTORY_STATE_INCLUDES.filter(part => !included.includes(part));
}

function time(value: string): number {
  return Date.parse(value);
}

export function compareAsks(a: FactoryAsk, b: FactoryAsk): number {
  return time(a.opened_at) - time(b.opened_at) || (a.opened_seq ?? 0) - (b.opened_seq ?? 0);
}

/* `running` holds while an agent of the item runs or a hand-off on it is on
   its way to an agent, so a Draft whose first Start is on its way stands In
   progress, as it does once that agent launches. */
export function workItemStanding(item: Pick<InboxWorkItem, 'state' | 'item_type'>, needsYou: boolean, running: boolean): EntryStanding {
  if (item.state === 'done' || item.state === 'dropped' || item.state === 'combined') return item.state;
  if (needsYou) return 'needs_you';
  if (item.item_type === 'todo' || (item.state === 'draft' && !running)) return 'todos';
  return running ? 'in_progress' : 'idle';
}

function earliest(stamps: string[]): string {
  return stamps.reduce((a, b) => (time(a) <= time(b) ? a : b));
}

/* When a wait began: an ask's opening, the agent's entry into its state, or
   the end of the turn that asked for a reply. */
function waitStart(wait: EntryWait): string {
  switch (wait.kind) {
    case 'ask': return askWaitingSince(wait.ask);
    case 'agent': return wait.agent.state_since;
    case 'reply': return wait.agent.reply_wait.since;
  }
}

/* A Needs you entry waits from its first wait's start (InboxEntry.wait). */
function sinceOf(standing: EntryStanding, item: InboxWorkItem, agents: InboxAgent[], wait: EntryWait | null): string {
  if (standing === 'needs_you' && wait) return waitStart(wait);
  if (standing === 'in_progress' && (item.state === 'done' || item.state === 'dropped')) return item.updated_at;
  const running = agents.filter(agentBusy);
  if (standing === 'in_progress' && running.length) return earliest(running.map(a => a.state_since));
  /* An idle item, or one in progress through a hand-off while no agent of it
     runs: the last agent to stop. An edit to the item's own fields isn't
     activity. */
  if (standing === 'idle' || standing === 'in_progress') {
    if (agents.length === 0) return item.updated_at;
    return agents.map(a => a.state_since).reduce((a, b) => (time(a) >= time(b) ? a : b));
  }
  if (standing === 'todos') return item.created_at;
  return item.updated_at;
}

export function askWorkItemId(ask: FactoryAsk, agent: InboxAgent | undefined) {
  return ask.work_item_id ?? agent?.work_item_id;
}

/* The agent whose wait began first; of two that began together, the one
   that joined first. Undefined when none waits. */
function longestWaiting(agents: InboxAgent[]): InboxAgent | undefined {
  return agents.length ? agents.reduce((a, b) => (time(a.state_since) <= time(b.state_since) ? a : b)) : undefined;
}

/** The agents that wait for a reply, in their order. A sub-session never
    does: between its turns it needs the user until its report arrives. */
export function replyingAgents(agents: readonly InboxAgent[]): ReplyingAgent[] {
  return agents.filter((agent): agent is ReplyingAgent => agent.reply_wait !== undefined && agent.flow_agent !== 'sub_session');
}

/* The first of a Needs you entry's waits, its oldest ask, its agents' waits
   and the replies they wait for alike. An ask wins a tie, as waitSeq puts an
   agent's wait after every ask that began with it. */
function firstWait(asks: FactoryAsk[], waiting: InboxAgent[], replying: ReplyingAgent[]): EntryWait | null {
  const ask = asks.at(0);
  const agent = longestWaiting(waiting);
  const waits: EntryWait[] = [...(ask ? [{ kind: 'ask' as const, ask }] : []), ...(agent ? [{ kind: 'agent' as const, agent }] : []),
    ...replying.map(reply => ({ kind: 'reply' as const, agent: reply }))];
  return waits.length ? waits.reduce((a, b) => (time(waitStart(a)) <= time(waitStart(b)) ? a : b)) : null;
}

export interface TerminalPromptScope {
  projectId: string;
  workItemId: string;
  /* The store the page reads, so an ask from an older store never shows. */
  epoch: number | undefined;
  /* The work item's agent for a session, or undefined for any other. */
  agent: (sessionId: string) => InboxAgent | undefined;
}

/**
 * A prompt a work item's hosted agents, in Claude Code and Codex tabs, wait on
 * in their terminals: each permission ask, each question or plan a Claude Code
 * agent's hook opened, which the window may answer too, and each other
 * question or plan review the window can't answer, such as a Codex tab's Plan
 * mode question. A Codex tab's permission ask counts while the Inbox holds it
 * too, when Codex's Terminal shows only a status line and the Inbox takes the
 * answer. The work item's page shows them all, and a hosted agent's own page
 * shows its own (agentPageAsks), so both pages pick them with this one rule.
 */
export function terminalPrompts(asks: readonly FactoryAsk[], scope: TerminalPromptScope): FactoryAsk[] {
  return asks.filter(ask => {
    if (ask.project_id !== scope.projectId || ask.storeEpoch !== scope.epoch) return false;
    const agent = ask.session_id ? scope.agent(ask.session_id) : undefined;
    if (askWorkItemId(ask, agent) !== scope.workItemId || !isOneOf(HOSTED_HARNESSES, ask.harness ?? agent?.harness)) return false;
    if (ask.kind === 'permission' || isHookQuestion(ask) || isHookPlan(ask)) return true;
    const terminalPrompt = (ask.kind === 'question' && !isAgentQuestion(ask)) || ask.kind === 'plan_review';
    return terminalPrompt && !ask.answerable_in.includes('inbox');
  });
}

export interface AgentPageScope {
  projectId: string;
  /* The agent's own work item: the page shows no other item's asks. */
  workItemId: string;
  epoch: number | undefined;
  sessionId: string;
  /* The agent's row, when the snapshot holds it. */
  agent: InboxAgent | undefined;
  /* A page that shows a hosted agent's Terminal, a Claude Code or Codex
     tab's, whose strip shows the agent's terminal prompts above every
     section. */
  showsPrompts: boolean;
  /* A hosted Claude Code agent's page, whose strip also shows the agent's
     open questions above every section. */
  hostedClaude: boolean;
}

export interface AgentPageAsks {
  /* Its terminal prompts. The oldest open one still unanswered is the dialog
     its Terminal shows, since Claude Code keeps a newer one waiting behind
     it. */
  prompts: FactoryAsk[];
  /* Every card the page shows: those prompts first, then its open sign-offs,
     other hand-offs, draft PR and Linear asks, kept cards, the questions on
     the pages it wrote and, on a Claude Code page, its open `ask_user`
     questions. */
  cards: FactoryAsk[];
}

/**
 * The asks an agent's page shows above its sections. A notification click
 * opens the agent only for an ask this rule shows, so the click never lands
 * on a Terminal without its card.
 */
export function agentPageAsks(asks: readonly FactoryAsk[], scope: AgentPageScope): AgentPageAsks {
  const { projectId, workItemId, epoch, sessionId, agent, showsPrompts, hostedClaude } = scope;
  const prompts = showsPrompts && agent ? terminalPrompts(asks, {
    projectId, workItemId, epoch, agent: id => (id === sessionId ? agent : undefined),
  }).filter(ask => ask.session_id === sessionId) : [];
  const own = asks.filter(ask => {
    if (ask.project_id !== projectId || ask.work_item_id !== workItemId || ask.session_id !== sessionId) return false;
    if (isPageQuestion(ask)) return true;
    /* A hand-off that a change of the work item's repositories closed opens
       again at once, and its card stays between the two. */
    if (reopensOnRepositories(ask, asks)) return Boolean(ask.handoff);
    /* The Sign-off step can focus a hook's open sign-off even when it
       has a summary and no hand-off controls. */
    return ask.state === 'open' && (ask.kind === 'sign_off' || ask.kind === 'skill_stop' || ask.handoff || (hostedClaude && isAgentQuestion(ask))
      || isExternalWriteAsk(ask) || ask.kind === 'kept_ask' || ask.kind === 'repository_add');
  });
  return { prompts, cards: [...prompts, ...own.filter(ask => !prompts.includes(ask))] };
}

type OpenMemoryChange = FactoryAsk & { memory_change: MemoryChange };

/**
 * Whether an open outside-edit card shows on a work item. A repository's
 * facts belong to every work item with a checkout of that repository, since
 * one repository can sit in several projects. The card names the repository
 * by its facts tier's key, and the sidecar gives each checkout the same key
 * (`tier_key`). The keys match as the sidecar made them, so a remote with
 * capitals still matches its card, and the same path on another host never
 * does. Any other slot shows on its own project's work items.
 */
export function outsideEditBelongsTo(change: OpenMemoryChange, item: Pick<InboxWorkItem, 'project_id' | 'repositories'>): boolean {
  const { scope, repo } = change.memory_change;
  if (scope !== 'repository') return change.project_id === item.project_id;
  /* Repositories the read left out match nothing until the store reads them
     (useFactoryInbox follows them while a repository's edit waits). */
  return Boolean(repo) && (item.repositories ?? []).some(row => row.tier_key === repo);
}

/**
 * One entry per work item, never one per agent. An ask counts toward the
 * work item it names, or else toward its agent's work item; an ask whose
 * agent belongs to no work item, such as a Code mode task's, makes no entry.
 * A work item stands in Needs you while it has an open blocking ask, or an
 * agent in the needs-you group, such as one at a trust prompt in its
 * terminal, or an agent that waits for a reply (`reply_wait`), even while
 * another of its agents works. A session's own ask or wait doesn't count
 * (InboxEntry.sessions), and its work item stays In progress. Nor does a
 * cut-off request (InboxEntry.cutOff).
 *
 * ⌘K search's Needs you filter keeps the same rule as SQL, in `_work_items`
 * in cowork-server's cowork/factory/search.py. Change both together.
 *
 * `now` decides whether a reminder still lies ahead (InboxEntry.remindedUntil).
 */
/* `stopping` names the launches (stopKey) whose Stop the window has asked
   for at a Close or Drop (useFactoryInbox): none of them keeps its work item
   under In progress, so the item moves on the click, as it will once they
   end. `starts` are this window's starts of next agents. */
export function buildEntries(snapshot: InboxSnapshot, now = Date.now(), stopping: ReadonlySet<string> = NO_SESSIONS,
  starts: HandoffStarts = NO_HANDOFF_STARTS): InboxEntry[] {
  const newLines = new Map(snapshot.unread.map(row => [row.entry_key, { code: row.unread_reason, params: row.unread_params }]));
  const agentsById = new Map(snapshot.sessions.map(a => [a.session_id, a]));
  const agentsByItem = new Map<string, InboxAgent[]>();
  for (const agent of snapshot.sessions) {
    if (!agent.work_item_id) continue;
    const agents = agentsByItem.get(agent.work_item_id);
    if (agents) agents.push(agent);
    else agentsByItem.set(agent.work_item_id, [agent]);
  }
  const outsideEdits: OpenMemoryChange[] = [];
  const ruleCounts = new Map<string, RuleItemCounts>();
  const itemProjects = new Map(snapshot.work_items.map(item => [item.id, item.project_id]));
  const asksByItem = new Map<string, FactoryAsk[]>();
  const cutOffByItem = new Map<string, FactoryAsk[]>();
  for (const open of snapshot.open_asks) {
    if (open.state !== 'open') continue;
    if (isOpenSlotChange(open)) outsideEdits.push(open);
    const itemId = askWorkItemId(open, open.session_id ? agentsById.get(open.session_id) : undefined);
    if (!itemId) continue;
    if (open.kind === 'rule_proposal' && open.project_id === itemProjects.get(itemId)) {
      ruleCounts.set(itemId, addRuleItems(ruleCounts.get(itemId) ?? NO_RULE_ITEMS, open.rules ?? []));
    }
    const byItem = open.kind === 'kept_ask' ? cutOffByItem : BLOCKING_ASK_KINDS.has(open.kind) ? asksByItem : null;
    if (!byItem) continue;
    const asks = byItem.get(itemId);
    if (asks) asks.push(open);
    else byItem.set(itemId, [open]);
  }
  return snapshot.work_items.map(item => {
    const agents = workItemAgents(item, agentsById, agentsByItem.get(item.id) ?? []);
    const open = (asksByItem.get(item.id) ?? []).sort(compareAsks);
    const sessions = agents.filter(agent => agent.flow_agent === 'sub_session')
      .map((agent): EntrySession => ({ agent, asks: open.filter(ask => ask.session_id === agent.session_id) }));
    const ofSessions = new Set(sessions.flatMap(session => session.asks));
    const cutOff = (cutOffByItem.get(item.id) ?? []).sort(compareAsks);
    const asks = open.filter(ask => !ofSessions.has(ask));
    const start = isOpenWorkItem(item) ? starts.get(item.id) : undefined;
    const answered = answeredByStart(start, asks);
    const openAsks = asks.filter(ask => !answered.includes(ask) && !waitsInQueue(ask));
    /* An agent in the needs-you group is busy (agentBusy); a stopped one never waits. */
    const waiting = agents.filter(a => a.group === 'needs_you' && a.flow_agent !== 'sub_session' && !answered.some(ask => ask.session_id === a.session_id));
    const replying = replyingAgents(agents);
    const retained = retainedAgents({ item, agents }).filter(agent => !stopping.has(stopKey(agent.session_id, agent.launch_seq)));
    const standing = retained.length
      ? 'in_progress' : workItemStanding(item, openAsks.length > 0 || waiting.length > 0 || replying.length > 0,
        agents.some(agentBusy) || item.handoff_under_way || start?.end === null);
    /* An agent with an open ask here waits through that ask, so only the
       other agents' waits compete with the oldest ask. */
    const asking = new Set(openAsks.map(open => open.session_id));
    const wait = standing === 'needs_you' ? firstWait(openAsks, waiting.filter(a => !asking.has(a.session_id)), replying) : null;
    /* The line names a prompt only while no ask's heading takes its place,
       and only one the Agents list words: an agent that waits on another work
       item's ask names nothing here. */
    const prompt = standing === 'needs_you' && openAsks.length === 0
      ? longestWaiting(waiting.filter(a => a.line_code !== null && TERMINAL_PROMPTS.has(a.line_code))) ?? null : null;
    return {
      item, standing, asks, cutOff, agents, sessions, retained, since: standing === 'in_progress' && start?.end === null ? start.since : sinceOf(standing, item, agents, wait), wait, prompt,
      hasOutsideEdit: outsideEdits.some(change => outsideEditBelongsTo(change, item)) && SIDE_BAR_GROUPS.includes(standing as SideBarGroup),
      progress: progressOf({ item, asks: openAsks, agents }, startMayQueue({ start, agents }) ? undefined : start), reviewCounts: ruleCounts.get(item.id) ?? NO_RULE_ITEMS,
      newLine: newLines.get(item.id) ?? null,
      remindedUntil: isRemindedLater(item, now) ? item.snoozed_until : null,
      ...(start && { start }),
    };
  });
}

/** Whether the click's checks still run while an agent of the work item is in
    its turn. The start can queue behind that agent, so until it asks the
    sidecar the stage stays the working agent's. */
export function startMayQueue({ start, agents }: Pick<InboxEntry, 'start' | 'agents'>): boolean {
  return start?.end === null && !start.asked && agents.some(agent => agent.group === 'working' && agent.flow_agent !== 'sub_session');
}

/* The asks that the click behind a running start answers, which wait on
   nobody while it runs. */
function answeredByStart(start: HandoffStart | undefined, asks: readonly FactoryAsk[]): readonly FactoryAsk[] {
  return start?.end === null ? asks.filter(open => start.answers.includes(open.ask_id)) : [];
}

/** The entry's open blocking asks that wait on the person: neither answered by
    the click behind a running start, nor waiting by themselves for their
    folder (waitsInQueue). */
export function waitingAsks({ asks, start }: Pick<InboxEntry, 'asks' | 'start'>): readonly FactoryAsk[] {
  const answered = answeredByStart(start, asks);
  return asks.filter(open => !answered.includes(open) && !waitsInQueue(open));
}

/* Urgent (1), High, Medium, Low, then No priority (0). */
function priorityRank(priority: number): number {
  return priority === 0 ? 5 : priority;
}

/* Oldest created first, then by ID, so items created in the same
   millisecond keep one order whatever order the snapshot lists them in. */
function compareCreated(a: InboxEntry, b: InboxEntry): number {
  const byTime = time(a.item.created_at) - time(b.item.created_at);
  if (byTime) return byTime;
  return a.item.id < b.item.id ? -1 : a.item.id > b.item.id ? 1 : 0;
}

/* "Priority, then due": priority, then due date with none last, then oldest
   created first. */
export function comparePriorityThenDue(a: InboxEntry, b: InboxEntry): number {
  const byPriority = priorityRank(a.item.priority) - priorityRank(b.item.priority);
  if (byPriority) return byPriority;
  const aDue = a.item.due, bDue = b.item.due;
  if (aDue !== bDue) {
    if (aDue === null) return 1;
    if (bDue === null) return -1;
    return aDue < bDue ? -1 : 1;
  }
  return compareCreated(a, b);
}

/* Most recently changed first, then newest created first. */
function compareChanged(a: InboxEntry, b: InboxEntry): number {
  return b.item.changed_seq - a.item.changed_seq || compareCreated(b, a);
}

/* The order an entry's first wait began in among waits that began at the
   same time: an ask's opening order (compareAsks), and an agent's wait after
   every ask. */
function waitSeq(entry: InboxEntry): number {
  return entry.wait?.kind === 'ask' ? entry.wait.ask.opened_seq ?? 0 : Number.POSITIVE_INFINITY;
}

/* Longest wait first, by `since`: the start of the entry's first wait, an
   ask and a wait in a terminal alike. Then by waitSeq, then oldest created
   first, so the order holds whatever order the entries come in. */
function compareLongestWait(a: InboxEntry, b: InboxEntry): number {
  const seqA = waitSeq(a), seqB = waitSeq(b);
  return time(a.since) - time(b.since) || (seqA === seqB ? 0 : seqA < seqB ? -1 : 1) || compareCreated(a, b);
}

const GROUP_ORDER: Record<SideBarGroup, (a: InboxEntry, b: InboxEntry) => number> = {
  needs_you: compareLongestWait,
  in_progress: compareChanged,
  idle: compareChanged,
  todos: comparePriorityThenDue,
};

/* The side bar's four groups, each in its own order. Closed entries leave,
   and so do reminded ones until their reminder comes due. */
export function sideBarGroups(entries: InboxEntry[]): Record<SideBarGroup, InboxEntry[]> {
  const groups: Record<SideBarGroup, InboxEntry[]> = { needs_you: [], in_progress: [], idle: [], todos: [] };
  for (const entry of entries) {
    if (entry.standing in groups && !entry.remindedUntil) groups[entry.standing as SideBarGroup].push(entry);
  }
  for (const group of SIDE_BAR_GROUPS) groups[group].sort(GROUP_ORDER[group]);
  return groups;
}

export function matchesRulesFilter(entry: InboxEntry): boolean {
  return ruleItemTotal(entry.reviewCounts) > 0 || entry.hasOutsideEdit;
}

/* Open lists what the side bar does, so a reminded entry shows only on All
   until its reminder comes due. */
export function inWorkItemsTab(entry: InboxEntry, tab: WorkItemsTab): boolean {
  if (tab === 'all') return true;
  if (tab === 'done') return entry.standing === 'done';
  if (tab === 'dropped') return entry.standing === 'dropped' || entry.standing === 'combined';
  return SIDE_BAR_GROUPS.includes(entry.standing as SideBarGroup) && !entry.remindedUntil;
}

/* What a row shows, so the hold can count the rows a change would move or
   rewrite: the oldest ask names the Needs you line's heading, and the
   prompt's line code names its prompt. The turn of the reply it waits for
   tells one wait from the next. Time labels are left out: they
   tick on their own. So is the progress line, which a held row takes from the
   latest snapshot in place (withLatestProgress). */
export function entrySignature(entry: InboxEntry): string {
  const { item } = entry;
  return JSON.stringify([entry.standing, entry.since, entry.asks.length, entry.asks.filter(waitsInQueue).length, entry.retained.length, entry.reviewCounts, entry.hasOutsideEdit, item.title, item.priority, item.due,
    item.work_kind, item.changed_seq, entry.sessions.map(({ agent, asks }) => [agent.session_id, agent.group, asks.length]), entry.asks.at(0)?.ask_id ?? null, entry.prompt?.line_code ?? null,
    entry.wait?.kind === 'reply' ? [entry.wait.agent.session_id, entry.wait.agent.reply_wait.turn_index] : null, entry.newLine, entry.remindedUntil]);
}

/* Held rows keep their place, group and time, and take each work item's
   progress line from the latest snapshot, so a step report or a segment's
   new state shows at once and moves no row. */
export function withLatestProgress(shown: InboxEntry[], latest: InboxEntry[]): InboxEntry[] {
  const progress = new Map(latest.map(entry => [entry.item.id, entry.progress]));
  return shown.map(entry => {
    const next = progress.get(entry.item.id);
    return next ? { ...entry, progress: next } : entry;
  });
}

/* An entry the side bar lists: open, and not reminded for later. */
function isOpen(entry: InboxEntry | undefined): boolean {
  return entry !== undefined && SIDE_BAR_GROUPS.includes(entry.standing as SideBarGroup) && !entry.remindedUntil;
}

/* How many open entries differ between what a held list shows and the latest
   snapshot: changed, added, gone or closed. A change to an entry that was
   closed before and after moves no row the side bar shows. */
export function countUpdates(shown: InboxEntry[], latest: InboxEntry[]): number {
  const before = new Map(shown.map(e => [e.item.id, e]));
  let changed = 0;
  for (const entry of latest) {
    const previous = before.get(entry.item.id);
    before.delete(entry.item.id);
    if (!isOpen(previous) && !isOpen(entry)) continue;
    if (!previous || entrySignature(previous) !== entrySignature(entry)) changed++;
  }
  for (const gone of before.values()) if (isOpen(gone)) changed++;
  return changed;
}

/* What a coordinator request's entry in the Inbox's list shows and offers,
   as the sidecar changes it: a sent answer, a prompt left to the Terminal,
   a queue, a deadline, a Replace whose note is being written. While the list
   holds, a change here turns the entry's buttons off. */
export function requestRevision(ask: FactoryAsk): string {
  return JSON.stringify([ask.state, ask.sent_at, ask.decision, ask.terminal_reason ?? null, ask.answerable_in, ask.queue_blocked,
    ask.expires_at, ask.coordinator_writing ?? false]);
}

/* How many coordinator requests (isCoordinatorRequest) differ between what a
   held list shows and the latest snapshot: come, gone or changed. */
export function countRequestUpdates(held: InboxSnapshot, latest: InboxSnapshot): number {
  const requests = (snapshot: InboxSnapshot) => new Map(snapshot.open_asks.filter(ask => isCoordinatorRequest(ask, snapshot.sessions))
    .map(ask => [askProjectionKey(ask), requestRevision(ask)]));
  const before = requests(held);
  let changed = 0;
  for (const [key, revision] of requests(latest)) {
    if (before.get(key) !== revision) changed++;
    before.delete(key);
  }
  return changed + before.size;
}
