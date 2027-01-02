import type { LaunchAnswer } from '../../../../shared/factory-launch';
import {
  ANTON_REOPEN_REASONS, EDIT_REOPEN_REASONS, KIND_CHANGED_REOPEN, CLAUDE_EFFORT_LEVELS, ENGINE_PERMISSION_MODES, EVENT_SOURCES, FLOW_AGENTS, LAUNCH_FAILED_REASONS, PROPOSAL_LAUNCH_MODES, REPORT_WRITTEN_KIND, START_HARNESSES,
  WORK_KINDS, harnessOffers, isOneOf, isServiceHarness, proposesFirstAgent, readDraftPr, type AnswerRefusal, type AnsweredPick, type AntonReopenReason, type ClaudeEffortLevel, type DraftPr, type EditReopenReason,
  type EnginePermissionMode, type HarnessEffort, type CoordinatorLifecycleKind, type FactoryEventSource, type FlowAgent, type KeptAction,
  type KeptCut, type KeptDismiss, type KeptLine, type LinearWriteKind, type MemoryLevel, type PlanRestart, type RepositoryAddRequest, type SendRecordReason,
  type ProposalLaunchMode, type StandardKind, type StartHarness, type StartOwnPicks, type TrayReopenGoAnswer, type WorkKind, type WorkItemChangeOutcome, type WorkItemChangeRefusal,
} from '../../../../shared/factory-contract';
import type { FactoryNotificationTarget } from '../../../../shared/factory-notifications';
import type { SendReturnCause, SendTypeOutcome } from '../../../../shared/factory-send-queue';
import type { StartLineHeads } from '../../../../shared/factory-start-line';
import type { QueuedStart } from '../../../../shared/factory-queued-start';
import { HARNESSES } from '../health/coverage';
import { MalformedBody, oneOf, record, text } from '../health/parseHelpers';
import { PAGE_ACTOR_KINDS, type WrittenVersion } from '../library/pages';
import type { WorkItem } from '../workItems';
import type { SuggestedPick } from '../start/suggestedPick';

/** The card's fields from the sidecar's open_asks projection. */
export type AskKind = 'permission' | 'question' | 'plan_review' | 'next_agent' | 'sign_off' | 'skill_stop'
  | 'reaches_people' | 'repository_add' | 'rule_proposal' | 'work_item_change' | 'memory_change' | 'session_close' | 'kept_ask'
  | CoordinatorLifecycleKind;
export type AskState = 'open' | 'answered' | 'answered_in_tab' | 'withdrawn' | 'expired';
/** Mirrored in cowork-server's cowork/factory/ask_records.py as
 * TerminalReason. Why an open ask still needs the agent's Terminal.
 * `still_asks`: Claude Code's prompt still shows in its Terminal after an
 * Inbox allow, as while another PermissionRequest hook holds it. The ask
 * keeps the allow's `sent_at` and `decision`, so it closes as answered in the
 * Inbox once Claude Code applies it. Or Claude Code asks there whatever the
 * hook answers: an MCP tool whose PermissionRequest carries an empty
 * `permission_suggestions` list reads as a requiresUserInteraction tool,
 * whose hook allow Claude Code ignores, so its ask opens for the Terminal
 * alone, with no `sent_at` (cowork-server's
 * cowork/factory/claude_permission_asks.py). */
export const ASK_TERMINAL_REASONS = ['still_asks'] as const;
export type AskTerminalReason = typeof ASK_TERMINAL_REASONS[number];
/** Mirrored in cowork-server's cowork/factory/ask_records.py as
 * ReplaceReason. The coordinator's context was compacted, the user started
 * a coordinator while it ran, or it proposed its own replacement. */
export const REPLACE_REASONS = ['compacted', 'second_start', 'proposed'] as const;
export type ReplaceReason = typeof REPLACE_REASONS[number];
/** Why the sidecar reopened a next-agent ask, for the reasons its card
 * names: a launch that ended after its go (LAUNCH_FAILED_REASONS, which
 * stays paired with the launch failures desktop main posts), an unused
 * "Codex · MindsHub" go whose Code Project changed to or from Read only
 * after the ask opened, or an unused go Auto recorded whose harness came to
 * run on the person's own sign-in or provider key (`own_login_changed`), or an
 * unused go its work item's Mode no longer fits (`work_item_mode_changed`):
 * a Codex go recorded in the other Mode than the work item now holds, or a
 * Claude Code go whose work item's Mode now gives its model another
 * permission mode than the go recorded. Both are cowork-server's
 * NotStartedReason in cowork/factory/auto_mode.py. The
 * sidecar sends the reason as free text and reopens an ask for other reasons
 * too, which the card doesn't name, Anton's refusals of an unused go among
 * them (ANTON_REOPEN_REASONS): the card shows the launch's own refusal for
 * those. */
export const ASK_REOPEN_REASONS = [...LAUNCH_FAILED_REASONS, 'permission_changed', 'own_login_changed', 'work_item_mode_changed', 'mindshub_cost_records_pending'] as const;
export type AskReopenReason = typeof ASK_REOPEN_REASONS[number];
/** The sidecar reopened a first start with no go on the work item's new kind
 * (`reopen_for_kind` in cowork-server's cowork/factory/first_start.py). The
 * card names no failure for it: the first agent's card that waits for the user's
 * Start stays that card (PreparedStartCard). */
export { KIND_CHANGED_REOPEN };
/** Any other reason the sidecar reopened the ask for, which this build
 * doesn't know: the ask still reads as reopened, and no card names why. */
export const OTHER_REOPEN_REASON = 'other';
/** Why the sidecar reopened an ask, as the window reads `launch_failure_reason`. */
export type LaunchReopenReason = AskReopenReason | AntonReopenReason | EditReopenReason | typeof OTHER_REOPEN_REASON;
const KNOWN_REOPEN_REASONS: readonly LaunchReopenReason[] = [...ASK_REOPEN_REASONS, ...ANTON_REOPEN_REASONS, ...EDIT_REOPEN_REASONS];

/** The ask's `launch_failure_reason` as the window reads it: null for none,
 * a reason this build names, or `other` for any other text. A value that
 * isn't text throws MalformedBody, as the rest of the ask does. */
export function parseReopenReason(value: unknown): LaunchReopenReason | null {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string') throw new MalformedBody();
  return isOneOf(KNOWN_REOPEN_REASONS, value) ? value : OTHER_REOPEN_REASON;
}

/** Mirrored in cowork-server's cowork/factory/ask_records.py as
 * AskOption. One choice of a question. */
export interface AskOption {
  /** What the card shows, and what an answer names when the option carries no value. */
  label: string;
  /** What picking it does, as the Codex engine or Anton describes it. A question from the Factory MCP tool has none. */
  description: string | null;
  /** What an answer names when it picks this option: Anton's own value for
      it, which its answer route checks. Missing on every other asker's option. */
  value?: string | null;
}

/** What an answer names when it picks this option. */
export function optionValue(option: AskOption): string {
  return option.value ?? option.label;
}

/** Mirrored in cowork-server's cowork/factory/ask_records.py as AskQuestion. */
export interface AskQuestion {
  text: string;
  options: AskOption[];
  multi_select: boolean;
  /** False when the asker takes only its own options, never typed text, so the card offers no text box. */
  is_other: boolean;
  /** The label of the option the agent would pick, which only an agent's
   * `ask_user` question carries: the card marks it Suggested, and Auto
   * answers with it. Missing when the question names none, or names one
   * that isn't among its options. */
  suggested?: string;
}

/** A question's suggested option, read from the snapshot: a label among its
 * options, else absent. */
export function suggestedOption(value: unknown, options: readonly AskOption[]): { suggested?: string } {
  return typeof value === 'string' && options.some(option => option.label === value) ? { suggested: value } : {};
}

export const RULE_KINDS = ['always', 'never', 'when'] as const;
export type RuleKind = typeof RULE_KINDS[number];

/** Where a saved rule applies. `repository` is a fact an agent learned about
    one repository, kept in that repository's lessons. */
export const RULE_SCOPES = ['global', 'project', 'repository'] as const;
export type RuleScope = typeof RULE_SCOPES[number];

/* The fields every item on a rule card carries. */
interface RuleItemFields {
  text: string;
  rule_kind: RuleKind | null;
  quote: string | null;
  quote_turn_id: string | null;
  quote_at?: string | null;
  replaces: string | null;
  replaces_kind?: RuleKind | null;
  learned_by_anton: boolean;
  decision?: 'save' | 'edit' | 'drop' | null;
}

/** A rule, profile line or lesson for the user's own memory or a project's.
    It names no repository: the sidecar refuses one that does. */
export interface QuotedRuleItem extends RuleItemFields {
  slot: 'profile' | 'rules' | 'lessons';
  scope: Exclude<RuleScope, 'repository'>;
  repo?: never;
  repo_name?: never;
}

/** A fact an agent learned about one repository, which a command it ran
    backs. It always names its repository and sits in that repository's
    lessons. The sidecar's _collect_fact (cowork/factory/rule_proposals.py)
    gives it no quote, quote turn, quote time or rule kind. */
export interface RepositoryFactItem extends RuleItemFields {
  slot: 'lessons';
  scope: 'repository';
  /** The repository's facts tier, such as "github.com/mindsdb/cowork-server". */
  repo: string;
  /** The repository's short name, such as "cowork-server". */
  repo_name: string;
  /** The command the agent ran when it learned the fact; missing or null when none was recorded. */
  command?: string | null;
  /** The event that showed the fact, which the sidecar's Save reads; the card only carries it. */
  evidence_seq?: number | null;
}

/** Mirrored in cowork-server's cowork/factory/ask_records.py as RuleItem,
    whose `_repository` validator lets only a repository fact name a
    repository, needs both of its repository fields, and keeps it in lessons. */
export type RuleItem = QuotedRuleItem | RepositoryFactItem;

/** Where the changed file sits: a memory tier, one repository's facts, or
    the user's standards in Cowork's home. Mirrors MemoryChangeScope in
    cowork-server's cowork/factory/ask_records.py. */
export const MEMORY_CHANGE_SCOPES = ['global', 'project', 'managed', 'repository', 'standards'] as const;
export type MemoryChangeScope = typeof MEMORY_CHANGE_SCOPES[number];

/** The bounded card body from the sidecar. See the change reads the complete diff for this version.
    Mirrored in cowork-server's cowork/factory/ask_records.py as MemoryChange.
    A standard changes only in the standards scope, and a memory slot only in a memory tier. */
export type MemoryChange = MemoryChangeFields & (
  | { slot: RuleItem['slot']; scope: Exclude<MemoryChangeScope, 'standards'> }
  | { slot: StandardKind; scope: 'standards' }
);

interface MemoryChangeFields {
  /** The repository whose facts changed, such as "github.com/mindsdb/cowork-server"; the repository scope only. */
  repo?: string | null;
  external_version_id: string;
  diff: string;
  initial_snapshot: boolean;
  /** The file is gone. Revert writes the comparison version back; Keep leaves it removed. */
  removed?: boolean;
  revert_pending?: boolean;
  suspected_writer?: string | null;
  changed_at?: string | null;
}

/** Mirrored as WorkItemChange's `action` in cowork-server's cowork/factory/ask_records.py. */
export const WORK_ITEM_CHANGE_ACTIONS = ['set_kind', 'set_priority', 'combine', 'split'] as const;
export type WorkItemChangeAction = typeof WORK_ITEM_CHANGE_ACTIONS[number];

/* The fields every row of a change card carries. The answer fills
   `outcome`, `refusal` and `undo`; until then they are null, null and false. */
interface WorkItemChangeFields {
  work_item_id: string;
  /** The coordinator's reason, which stays on the record; the card doesn't show it. */
  reason: string;
  /** Whether the row starts ticked. */
  selected: boolean;
  /** The work item's title as the coordinator named it at the call. */
  title: string | null;
  outcome: WorkItemChangeOutcome | null;
  /** Why a refused row didn't apply; null on any other row, and for a code this build doesn't know. */
  refusal: WorkItemChangeRefusal | null;
  /** Whether the apply offers Undo: a priority, and a kind the apply left unfixed. */
  undo: boolean;
}

/** One row of the coordinator's change card. Mirrored as WorkItemChange in
    cowork-server's cowork/factory/ask_records.py. `before` is the field's
    value before the apply, which Undo sends back; a kind's null is "no
    kind". Only a combine names a target, and only a priority or a kind row
    applies today, so only those carry `before`. */
export type WorkItemChange = WorkItemChangeFields & (
  | { action: 'set_priority'; value: WorkItemPriority; target_id: null; target_title: null; before: WorkItemPriority | null }
  | { action: 'set_kind'; value: WorkKind; target_id: null; target_title: null; before: WorkKind | null }
  | { action: 'combine'; value: null; target_id: string; target_title: string | null; before: null }
  | { action: 'split'; value: number; target_id: null; target_title: null; before: null }
);

export type WorkItemPriority = WorkItem['priority'];

/** Mirrored as KeptDraftPrHead in cowork-server's
 * cowork/factory/ask_records.py: what a cut-off draft PR request named. It
 * holds no body and no commit, so nothing on a kept card can be allowed. */
export interface KeptDraftPrHead {
  repo: string;
  head: string;
  base: string;
  title: string;
}

/** Mirrored as KeptShown: what a kept card copies of the ask a cut closed,
 * by KEPT_SHOWS. A plan's `plan_truncated` says the stored plan reached the
 * bound its opening cut at, so the card says it may be cut. */
export type KeptShown =
  | { shows: 'plan'; plan: string; plan_truncated: boolean }
  | { shows: 'questions'; questions: AskQuestion[] }
  | { shows: 'draft_pr'; draft_pr: KeptDraftPrHead }
  | { shows: 'linear_write'; linear_kind: LinearWriteKind; summary: string };

/** Mirrored as KeptAsk in cowork-server's cowork/factory/ask_records.py: a
 * `kept_ask` card's copy of the ask a restart, a quit or the time
 * limit cut off, and what the card offers. `actions` always holds
 * `dismiss`; `answer` comes only with a question the agent can still take an
 * answer for, and then `answer_max_chars` bounds the typed text of all
 * answers together, in code points. `answer_may_have_reached` says the user
 * sent the original an Inbox answer that its agent never confirmed.
 * `send_hold` is the hold reason of the card's queued send while it is Sent,
 * and only the snapshot carries it. */
export interface KeptAsk {
  kept_from: string;
  original_kind: 'plan_review' | 'question' | 'reaches_people';
  original_opened_at: string;
  cut: KeptCut;
  shown: KeptShown;
  actions: KeptAction[];
  answer_max_chars: number | null;
  answer_may_have_reached: boolean;
  send_hold?: SendRecordReason | null;
}

/* The kind of ask whose words and icon a kept card takes, by what it shows. */
const KEPT_SHOWN_KINDS: Readonly<Record<KeptShown['shows'], AskKind>> = {
  plan: 'plan_review', questions: 'question', draft_pr: 'reaches_people', linear_write: 'reaches_people',
};

/** When `ask` began waiting on the user: a kept card's original opening,
 * since the card carries on the ask a cut closed, and any other ask's own. */
export function askWaitingSince(ask: Pick<FactoryAsk, 'kind' | 'kept' | 'opened_at'>): string {
  return ask.kind === 'kept_ask' && ask.kept ? ask.kept.original_opened_at : ask.opened_at;
}

/** The kind whose words and icon `ask` takes: a kept card's, by what it
 * shows (a kept plan reads as a plan), and any other ask's own. A kept card's
 * stream preview, which carries no `kept`, keeps its own kind. */
export function shownKind(ask: Pick<FactoryAsk, 'kind' | 'kept'>): AskKind {
  return ask.kind === 'kept_ask' && ask.kept ? KEPT_SHOWN_KINDS[ask.kept.shown.shows] : ask.kind;
}

/** The ask ids that the kept cards in `asks` copy, open or closed. The
 * window hides a closed original beside its card. */
export function keptOriginalIds(asks: Iterable<FactoryAsk>): Set<string> {
  const ids = new Set<string>();
  for (const ask of asks) {
    if (ask.kind === 'kept_ask' && ask.kept) ids.add(ask.kept.kept_from);
  }
  return ids;
}

/** What a Send back's redo does (Handoff.sent_back in cowork-server's
 * cowork/factory/ask_records.py). */
export const SENT_BACK_MARKS = ['starts', 'waits'] as const;
export type SentBack = typeof SENT_BACK_MARKS[number];

/** The agent's own work a Sign off leads to when it opens no next agent
 * (SignOffGoesOn in cowork-server's cowork/factory/ask_records.py). */
export const SIGN_OFF_GOES_ON = ['draft_pr', 'linear_ticket', 'own_work'] as const;
export type SignOffGoesOn = typeof SIGN_OFF_GOES_ON[number];

/** The pick the ask a Sign off opens would propose for its next agent
 * (NextStagePick in cowork-server's cowork/factory/ask_records.py): the
 * kind's opening with the signed-off agent's suggestion laid over it. Mode
 * stays the work item's. */
export interface NextStagePick {
  model_alias?: string | null;
  harness: StartHarness;
  launch_mode: ProposalLaunchMode | null;
  model: string | null;
  effort: string | null;
  ultracode: boolean;
}

/** NextStagePick's fields, in the sidecar model's order, which the paired
 * sidecar's contract test compares. */
export const NEXT_STAGE_PICK_FIELDS = ['harness', 'launch_mode', 'model', 'effort', 'ultracode', 'model_alias'] as const satisfies readonly (keyof NextStagePick)[];

/** What a sign-off's answers lead to, as the sign-off opened (SignOffThen in
 * cowork-server's cowork/factory/ask_records.py): Sign off starts
 * `next_agent`, on `next_pick` where the sidecar sends one, or the agent's
 * own work goes on (`goes_on`), and Send back runs `send_back_to` again, or
 * isn't offered when that is null. */
export interface SignOffThen {
  next_agent: FlowAgent | null;
  goes_on: SignOffGoesOn | null;
  send_back_to: FlowAgent | null;
  /** Set with `next_agent` alone. Null from an older sidecar, when no start
   * could open on the kind's picks, and when this build can't read it. */
  next_pick: NextStagePick | null;
  /** The opening words of the start line the ask a Sign off opens would
   * propose, on each harness its picks can land on, as that ask's
   * `start_line_heads` holds them. A Sign off carries no note, so the head
   * for the pill's harness is the whole start line. Set with `next_agent`
   * alone; missing from an older sidecar, and null when this build can't
   * read it. */
  next_start_line_heads?: StartLineHeads | null;
  /** The newest version of the User story that anyone saved since Plan
   * started and since the last signed version. Plan's signed plan replaces it
   * as the page's text, and it stays in the page's Versions. Absent when there
   * is none, and on every other sign-off. */
  replaces_edit?: number;
}

/** SignOffThen's fields, in the sidecar model's order, which the paired
 * sidecar's contract test compares. */
export const SIGN_OFF_THEN_FIELDS = ['next_agent', 'goes_on', 'send_back_to', 'next_pick', 'next_start_line_heads', 'replaces_edit'] as const satisfies readonly (keyof SignOffThen)[];

export interface FactoryAsk {
  ask_id: string;
  /** The durable opening's position, available for stores with structural event correlation. */
  opened_seq?: number | null;
  kind: AskKind;
  skill_step_id?: string | null;
  coordinator_writing?: boolean;
  harness?: 'claude_code' | 'codex_tab' | 'codex_engine' | 'anton' | null;
  /** What opened the ask: "mcp" for the Factory MCP tool, "engine" for the coding engine's own broker.
      Null when the sidecar names none, or a value this build doesn't know. */
  source?: FactoryEventSource | null;
  session_id: string | null;
  agent_name: string | null;
  project_id: string;
  work_item_id: string | null;
  /** The chat and the question an Anton ask answers through Anton's own
      route; null on every other ask, and missing from a sidecar that
      predates them. Mirrors AskOpening in cowork-server's
      cowork/factory/ask_records.py. */
  conversation_id?: string | null;
  question_id?: string | null;
  summary: string;
  proposal?: AskProposal | null;
  /** A next-agent ask's engine setting: the mode its agent would run in on
   * "Codex · MindsHub", whatever harness the proposal names, since the card
   * lets the user switch. null for any other ask, and where the sidecar
   * couldn't read the Project's mode. */
  permission?: AskPermission | null;
  /** Whether the project's hosted Claude settings skip Inbox asks. An unreadable
   * setting is absent or null, so Auto needs an explicit false to proceed. */
  claude_mindshub_skips_asks?: boolean | null;
  /** A next-agent ask's Anton write approval: how Anton holds an Anton
   * agent's writes for a card the person approves, whatever harness the
   * proposal names. Absent or null on a next-agent ask means the setting
   * can't be read; absent on every other ask. */
  anton_write_approval?: AntonWriteApproval | null;
  /** A next-agent ask's folder: where its agent would work first on Claude
   * Code, whose Claude settings apply to it, whatever harness the proposal
   * names. null for any other ask, and where the sidecar can't name the
   * folder. */
  agent_folder?: AskAgentFolder | null;
  handoff?: {
    kind: 'next' | 'sign_off' | 'ended' | 'final' | 'plan'; flow_agent: FlowAgent; report_written: boolean; redo_of?: string | null;
    /** The note a Send back sent with the sign-off, which the sidecar keeps on the answered ask. */
    note?: string | null;
    /** Set when the person signed off an agent whose own work goes on after
     * its sign-off, so Cowork sends the agent the Sign off line. */
    continue_line?: boolean;
    /** Set on the next-agent ask a Send back opened (its agent's redo).
     * `starts`: the window starts it with no click, on the picks the
     * sent-back attempt ran on. `waits`: it waits on the person's Start, as
     * when the sidecar couldn't read those picks or a launch reopened it. */
    sent_back?: SentBack | null;
    /** When the person's Send back opened this ask, set with `sent_back`.
     * The ask's `opened_at` moves at each reopen, so the note card reads the
     * Send back's time from here. Null from an older sidecar. */
    sent_back_at?: string | null;
    /** Set on a sign-off ask: what its Sign off and Send back lead to. Null
     * when the sidecar sent none or this build can't read it, and the
     * buttons then keep Sign off's and Send back's own names. */
    then?: SignOffThen | null;
    /** Set on a sign-off ask: the picks the signed-off agent suggested for
     * the next agent, as the sidecar keeps them (SuggestedPicks in
     * cowork-server's cowork/factory/ask_records.py). Null while the
     * person's "Suggest each agent's picks" is off, and when this build
     * can't read them. The picks pill tags what the pick still holds. */
    suggested?: SuggestedPick | null;
  } | null;
  /** The person's Start that waits on this next-agent ask until its folder is
   * free, with what it waits on. Null when none waits, and missing from a
   * sidecar that queues no Start. */
  queued_start?: QueuedStart | null;
  /** The pick the user started the agent with, on a next-agent ask whose
   * Start recorded a go. Only the answers route sends it. */
  go_pick?: AnsweredPick | null;
  launch_failure_reason?: LaunchReopenReason | null;
  /** The Project's extra folder that stopped the last go, with
   * `launch_failure_reason` `extra_folder_unavailable`. Null with any other
   * reason, from an older sidecar, and when desktop main couldn't name it. */
  launch_failure_folder?: string | null;
  plan?: string | null;
  /** The wording saved with this plan approval, including an Anton native question. Older sidecars omit it. */
  estimate_text?: string | null;
  parts?: { label: string; behavior: string; repository_ids: string[]; low_hours: number; high_hours: number; effort?: string | null }[];
  questions: AskQuestion[];
  rules?: RuleItem[];
  memory_change?: MemoryChange | null;
  /** The coordinator's change card's rows, each with its result once the card is answered. */
  changes?: WorkItemChange[];
  /** On a card in the snapshot's `recent_change_cards`: the indexes of the
      applied rows whose field still holds the applied value, whose Undo shows. */
  undo_available?: number[];
  /** A draft PR ask's push and PR (isDraftPrAsk); missing on every other ask. */
  draft_pr?: DraftPr | null;
  /** A Linear ask's ticket, sub-issues or update; missing on every other ask. */
  linear_write?: LinearWrite | null;
  /** The repository a running agent asks to add to its work item
   * (isRepositoryAddAsk); missing on every other ask. */
  repository_add?: RepositoryAddRequest | null;
  messages_unchecked?: boolean;
  rule_publication_pending?: boolean;
  answered_at?: string | null;
  /** Where the answer came from: the Inbox, the agent's own Terminal or chat,
   * or Auto. An open ask reads `auto` while Auto's sent answer waits on the
   * agent's harness. */
  answered_in?: 'inbox' | 'tab' | 'auto' | null;
  /** A Claude Code writer's own open plan only: what its Effort and
   * Ultracode rows show (parsePlanPicks). Missing on every other ask. */
  plan_picks?: PlanPicks;
  /** The answer Auto gives this open ask, which the window's Auto sender
   * sends marked `by_auto` (useAutoAnswers). Missing for an ask that waits on
   * the user. The window never decides this itself. */
  auto?: AutoAnswer;
  /** Why the next agent's kind row holds this Auto start. Display only. */
  auto_start_hold?: AutoStartHold;
  /** True when a skipped project override would hide the personal row that supplied the pick. */
  auto_start_hold_personal_row?: boolean;
  /** A typed answer's length. The sidecar keeps the length, never the words. */
  answer_chars?: number | null;
  undoAvailable?: boolean;
  files?: string[];
  grant: PermissionGrant | null;
  secret: boolean;
  state: AskState;
  opened_at: string;
  expires_at: string | null;
  expiry_effect?: 'model_told' | 'deny' | 'tab_dialog' | 'no_answer' | null;
  /** Missing from a sidecar that predates it, and from a stream preview. */
  terminal_reason?: AskTerminalReason | null;
  /** A Library page question's page, the item's line on it (counted from 1)
   * and the item's key, such as q2; null on every other ask. Mirrors
   * AskOpening in cowork-server's cowork/factory/ask_records.py. */
  page_id?: string | null;
  line?: number | null;
  item_key?: string | null;
  /** The page's title, for the card's "From the finding" line (OpenAsk). */
  page_title?: string | null;
  /** The text the user sent from this window for a page question, which the
   * card shows once the ask is answered. The sidecar's events never carry it. */
  answer_text?: string | null;
  sent_at: string | null;
  refused_at: string | null;
  answerable_in: ('inbox' | 'tab')[];
  decision: string | null;
  withdrawal_reason?: string;
  /** When the closing event happened: for a card this view saw close, and for an expired ask the snapshot lists. */
  closed_at?: string | null;
  repeatedly_asking: boolean;
  repeatedly_asking_until: string | null;
  queue_blocked: boolean;
  /** The ask_id of the open ask that holds this one's answers, and null
   * when nothing holds it: `queue_blocked` is true exactly when it is set.
   * cowork-server's cowork/factory/snapshot.py names the same holder
   * AskBroker._require_oldest in cowork/factory/ask_broker.py refuses an
   * answer behind. Missing from a sidecar that predates it and from a
   * stream preview. */
  queue_blocked_by?: string | null;
  /** The shared renderer owner is waiting for this POST's receipt. */
  submitting?: boolean;
  /** The sidecar refused an answer to this open ask as moved_on: the agent's
      own view answered first. The store keeps the mark until the ask closes. */
  movedOn?: boolean;
  /** The input the user added to Approve plan on a Claude Code plan, when
      it never reached the agent's Terminal, for any UntypedNoteOutcome.
      Every view of the window reads it from one store (untypedNotes.ts), so
      every copy of the card says so and shows the words. */
  untypedNote?: UntypedNote;
  disconnected?: boolean;
  /** A `kept_ask` card's copy and offer (KeptAsk); absent on every other
   * ask, and on a kept card's stream preview, which offers no action. */
  kept?: KeptAsk;
  /** Restore starts another stream epoch, which may reuse opening sequences. */
  storeEpoch?: number;
  /** Shared by every view until this ask closes or its store is replaced.
      `minuteDeadline` is the deadline whose last minute was announced, so a
      deadline that More time moved gets its own. */
  announcementState?: { opened: boolean; minute: boolean; minuteDeadline?: string };
}

export type { PlanRestart };

/** What a Claude Code writer's own plan shows in its Effort and Ultracode
 * rows: the level and Ultracode its process runs at (a null level when its
 * launch passed none and no turn reported one), and the plan's own
 * suggestion, both null while the plan names none or "Suggest each agent's
 * picks" is off. Mirrored as PlanPicks in cowork-server's
 * cowork/factory/ask_records.py. */
export interface PlanPicks {
  readonly running_effort: ClaudeEffortLevel | null;
  readonly running_ultracode: boolean;
  readonly suggested_effort: ClaudeEffortLevel | null;
  readonly suggested_ultracode: boolean | null;
}

/* Mirrored as AutoStartHold in cowork-server's cowork/factory/ask_records.py. */
export const AUTO_START_HOLDS = ['kind_own_login', 'kind_anton_outside_mindshub'] as const;
export type AutoStartHold = typeof AUTO_START_HOLDS[number];

/** Mirrored as AutoAnswer's `decision` in cowork-server's
 * cowork/factory/ask_records.py. */
export const AUTO_DECISIONS = ['start', 'sign_off', 'plan_accepted', 'approve_review_edits', 'answer'] as const;
export type AutoDecision = typeof AUTO_DECISIONS[number];

/** The answer Auto gives one open ask. Mirrored as AutoAnswer in
 * cowork-server's cowork/factory/ask_records.py: `option` rides only on
 * `answer`. Auto approves a plan as shown, on the picks its agent runs at,
 * so its `plan_accepted` never restarts the agent. */
export type AutoAnswer =
  | { readonly decision: 'start' | 'sign_off' | 'approve_review_edits' | 'plan_accepted' }
  | { readonly decision: 'answer'; readonly option: string };

/* A JSON object's fields, or null for any other value. */
function fields(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? { ...value } : null;
}

/* A Claude effort level, null for none, or undefined for a value this build doesn't know. */
function effortOrNull(value: unknown): ClaudeEffortLevel | null | undefined {
  if (value === null || value === undefined) return null;
  return CLAUDE_EFFORT_LEVELS.find(level => level === value);
}

/** An open ask's `plan_picks`, or undefined for an ask that carries none or
 * carries them out of shape, so a value this build can't read shows no rows
 * rather than fail the Inbox read. */
export function parsePlanPicks(value: unknown): PlanPicks | undefined {
  const row = fields(value);
  if (!row) return undefined;
  const running = effortOrNull(row.running_effort);
  const suggested = effortOrNull(row.suggested_effort);
  const suggestedUltracode = row.suggested_ultracode ?? null;
  if (running === undefined || suggested === undefined || typeof row.running_ultracode !== 'boolean'
    || (suggestedUltracode !== null && typeof suggestedUltracode !== 'boolean')) return undefined;
  return { running_effort: running, running_ultracode: row.running_ultracode, suggested_effort: suggested, suggested_ultracode: suggestedUltracode };
}

/** An open ask's `auto`, or undefined for an ask that waits on the user: one
 * that carries none, a decision this build doesn't know, or an answer that
 * names no option. Auto then sends nothing, and the ask waits for a click.
 * A plan's approval from a sidecar that still sends a `restart` beside it
 * reads as the approval alone, as shown. */
export function parseAutoAnswer(value: unknown): AutoAnswer | undefined {
  const row = fields(value);
  const decision = row ? AUTO_DECISIONS.find(known => known === row.decision) : undefined;
  if (!row || decision === undefined) return undefined;
  if (decision === 'answer') return typeof row.option === 'string' && row.option ? { decision, option: row.option } : undefined;
  return { decision };
}

/** A next-agent ask's suggested picks, which the user keeps or changes before Start. */
export type AskProposal = HarnessEffort & {
  model_alias?: string | null;
  /** The signed preview can no longer start as shown. Confirm the fresh pick on the card. */
  unavailable_suggested_model?: boolean;
  replaces?: string | null;
  /** Why a coordinator's Replace is offered; missing on every other proposal,
   * and for a reason this build doesn't know. */
  replace_reason?: ReplaceReason;
  part_label?: string;
  flow_agent: FlowAgent;
  /** The work item's kind of work, which decides with the agent whether its
   * first start takes a branch and whether it is a first agent; missing on a
   * proposal for a work item with no kind, and on the coordinator's own. */
  work_kind?: WorkKind;
  launch_mode: ProposalLaunchMode | null;
  model: string | null;
  ultracode: boolean;
  /** The new agent's first prompt, which Start sends as the user's own words. */
  start_line: string;
  /** The sidecar's own opening words of `start_line` on each harness the
   * card can pick, which the card puts in place when the user picks another
   * harness (startLineForHarness); missing on a proposal whose line no pick
   * changes, such as a coordinator's. */
  start_line_heads?: StartLineHeads;
  /** The repositories the opening selected, which the card's repository
   * check reads alone; missing from a sidecar that predates them. */
  repositories?: readonly SelectedRepository[];
  /** The coordinator session whose proposal this is, and its launch name,
   * such as coord-auth; both null for Cowork's own. */
  proposed_by_session_id: string | null;
  proposed_by_name: string | null;
  /** The agent whose hand-off suggested the picks the card opens on, from
   * the proposal's `suggested_by`, and those picks, from its `recommended_*`
   * fields. Missing when nothing was suggested: with "Suggest each agent's
   * picks" off, when the agent suggested nothing, and on a coordinator's
   * proposal. */
  suggestion?: ProposalSuggestion;
  /** Which of these picks the user made in New work item, on the first
   * agent's card while it waits for Start. The card keeps those
   * over the kind's row and the coordinator's suggestion (PreparedStartCard).
   * Missing when the user made none, and on every other proposal. */
  own_picks?: StartOwnPicks;
};

/** Who suggested a proposal's picks, and the picks. */
export interface ProposalSuggestion {
  readonly by: FlowAgent;
  readonly pick: SuggestedPick;
}

/** The Code Project's permission mode, read by the sidecar when it projects
 * the ask, or `read_only` for a "Codex · MindsHub" agent that writes no code.
 * The card names the Mode's setting, so it reads `engine_mode` alone, for
 * Read only. The sidecar always sends `skips_asks` as false, and no card
 * reads it. The field stays because parseAskPermission, here and in an older
 * window, refuses an ask's permission without it. Mirrored in cowork-server's
 * cowork/factory/permission_contracts.py. */
export interface AskPermission {
  engine_mode: EnginePermissionMode;
  skips_asks: boolean;
}

/** A snapshot ask's engine setting, or null for an ask that carries none. */
export function parseAskPermission(value: unknown): AskPermission | null {
  if (value === null || value === undefined) return null;
  const row = record(value);
  if (typeof row.skips_asks !== 'boolean') throw new MalformedBody();
  return { engine_mode: oneOf(ENGINE_PERMISSION_MODES, row.engine_mode), skips_asks: row.skips_asks };
}

/** How Anton's write approval holds an Anton agent's writes for a card the
 * person approves: `on` is ANTON_WRITE_APPROVAL, and `unchecked` is
 * ANTON_WRITE_APPROVAL_UNCHECKED, which says which writes whose code the
 * check can't read wait on a card, or null for an Anton without that
 * setting. Mirrored in cowork-server's cowork/factory/permission_contracts.py
 * as AntonWriteApproval. */
export const ANTON_UNCHECKED_MODES = ['all', 'own', 'off'] as const;
export type AntonUncheckedMode = typeof ANTON_UNCHECKED_MODES[number];
export interface AntonWriteApproval {
  readonly on: boolean;
  readonly unchecked: AntonUncheckedMode | null;
}

/** A next-agent ask's Anton write approval, or null where the ask carries
 * none or one this build can't read, which the card reads as a setting that
 * can't be read. */
export function parseAntonWriteApproval(value: unknown): AntonWriteApproval | null {
  const row = fields(value);
  if (!row || typeof row.on !== 'boolean') return null;
  if (row.unchecked === null || row.unchecked === undefined) return { on: row.on, unchecked: null };
  const unchecked = ANTON_UNCHECKED_MODES.find(mode => mode === row.unchecked);
  return unchecked === undefined ? null : { on: row.on, unchecked };
}

/** Why Auto won't start an Anton agent, as the sidecar decides it
 * (`AntonWriteApproval.holds_every_write` in cowork-server):
 * `off`, the write approval is off; `unchecked`, some writes whose code the
 * check can't read run with no card (`own`, `off`, or an Anton without the
 * setting); `unread`, the setting can't be read. Null while the approval
 * holds every write. */
export type AntonApprovalGap = 'off' | 'unchecked' | 'unread';
export function antonApprovalGap(approval: AntonWriteApproval | null): AntonApprovalGap | null {
  if (approval === null) return 'unread';
  if (!approval.on) return 'off';
  /* An Anton that names no unchecked setting can't say which writes it
     leaves unchecked, so the card reads it as unread rather than claim it. */
  if (approval.unchecked === null) return 'unread';
  return approval.unchecked === 'all' ? null : 'unchecked';
}

/** A repository a work item's opening selected, and the base branch the go
 * makes its worktree at, which a new item takes from the repository's
 * default branch. */
export interface SelectedRepository {
  readonly resource_id: string;
  readonly base_branch?: string | null;
}

/** The folder a Claude Code agent works in first, read by the sidecar when
 * it projects the ask, in one of three forms: a worktree of the checkout at
 * `path`, made at `base_ref`, so the shared .claude/settings.json is the one
 * that ref commits; a folder the agent works in as it is, such as a plain
 * folder of the Project or a writer's branch folder that is already there
 * (`path` alone); or a private folder, which holds no settings (neither).
 * `base_ref` is the ref exactly as preparing the agent's folders hands it to
 * the worktree manager, so desktop main reads `<base_ref>:.claude/settings.json`
 * inside `path`. Mirrored in cowork-server's
 * cowork/factory/permission_contracts.py. */
export interface AskAgentFolder {
  path: string | null;
  base_ref: string | null;
}

/** A snapshot ask's agent folder, or null for an ask that carries none. A
 * base ref belongs to a checkout, so one without a path is out of shape, as
 * the sidecar's validator says. */
export function parseAskAgentFolder(value: unknown): AskAgentFolder | null {
  if (value === null || value === undefined) return null;
  const row = record(value);
  const path = stringOrNull(row.path);
  const baseRef = stringOrNull(row.base_ref);
  if (baseRef !== null && path === null) throw new MalformedBody();
  return { path, base_ref: baseRef };
}

export interface LinearTicketDraft { title: string; description: string }
export interface LinearPartDraft extends LinearTicketDraft { label: string }

/** A status's names, or the one passage of the description that a patch
 * replaces, never the whole description. An empty `after` removes it. */
export interface LinearTextChange { label: 'status' | 'description'; before: string; after: string }
/** One link between two issues, read left to right: `left` blocks or relates
 * to `right`. */
export interface LinearRelationChange {
  label: 'relation';
  action: 'add' | 'remove';
  type: 'blocks' | 'related';
  left: string;
  right: string;
}
export type LinearChange = LinearTextChange | LinearRelationChange;

/** The team's key, and its name, which the sidecar leaves out when Linear
 * gave none. */
interface LinearTeam { team: string; team_name?: string }

/** The whole change a Linear ask approves, as `linear_write` carries it.
 * Mirrored in cowork-server's cowork/factory/linear_contracts.py as
 * LinearCard. A ticket's `title` is the agent's, or the one the user approved for the
 * same request when Linear then failed, and its `description` is
 * the User story's text at `story_version`, which follows the page while the
 * card is open. The answer names that version; a card an earlier sidecar
 * opened has none. `replaces_story` is true where the card shows the signed
 * plan while the User story holds other text too, so an edit of the
 * description replaces the whole User story; the sidecar leaves it out
 * otherwise. `published` is the text the user approved with their
 * edits, which only an approved card carries. `priority` is the work item's
 * when the card opened, which the ticket and each sub-issue get. */
export type LinearWrite = LinearTeam & (
  | ({ kind: 'ticket'; priority: WorkItemPriority; story_version?: number; replaces_story?: boolean; published?: LinearTicketDraft } & LinearTicketDraft)
  | { kind: 'sub_issues'; priority: WorkItemPriority; parent: string; parts: LinearPartDraft[] }
  | { kind: 'update'; issue: string; changes: LinearChange[] }
);

/** These writes must show the whole preview on every surface that can approve them. */
export function isExternalWriteAsk(ask: FactoryAsk): boolean {
  return ask.kind === 'reaches_people' && (ask.linear_write != null || ask.draft_pr != null);
}

/** Whether Cowork itself opened this ask of other people before its agent
 * waits on it: the sub-issues' card, which opens when the user approves
 * Build's split. Build keeps working beside it, so it holds neither Build
 * nor Build's later asks. Mirrors opened_ahead in cowork-server's
 * cowork/factory/ask_records.py, which session_state's _ask and
 * queues_inbox_answers read; sidecarContract.test.ts pairs the two. */
export function openedAhead(ask: Pick<FactoryAsk, 'kind' | 'source'>): boolean {
  return ask.kind === 'reaches_people' && ask.source === 'sidecar';
}

/** The ask kinds whose open ask makes the sidecar hold a send to its agent:
 * WAITING_ASK_KINDS in cowork-server's cowork/factory/session_state.py,
 * which fill the blocking asks that writer_answer in cowork/factory/tray.py
 * reads. A hand-off's next-agent card and an agent's own request to end wait
 * on the user in the Inbox (BLOCKING_ASK_KINDS), but never hold a send. */
export const WAITING_ASK_KINDS: ReadonlySet<AskKind> = new Set<AskKind>([
  'permission', 'question', 'plan_review', 'sign_off', 'skill_stop', 'reaches_people', 'repository_add',
]);

/** Whether an ask holds the agent on the user: an open one of
 * WAITING_ASK_KINDS that carries no page_id and no proposal, and that Cowork
 * didn't open ahead of its agent (openedAhead), as session_state's _ask skips
 * a Library page's question, a proposal's card and the sub-issues' card. */
export function holdsAgent(ask: FactoryAsk, sessionId: string): boolean {
  return ask.state === 'open' && ask.session_id === sessionId && WAITING_ASK_KINDS.has(ask.kind)
    && !ask.page_id && !ask.proposal && !openedAhead(ask);
}

/** A draft PR ask: a `reaches_people` ask that carries its push and PR. */
export type DraftPrAsk = FactoryAsk & { kind: 'reaches_people'; draft_pr: DraftPr };

export function isDraftPrAsk(ask: FactoryAsk): ask is DraftPrAsk {
  return ask.kind === 'reaches_people' && ask.draft_pr != null;
}

/** A sidecar answer's draft PR, or null for an ask that carries none. A
 * draft PR of another shape (readDraftPr) throws MalformedBody, so a
 * contract drift shows as a load error, never as a card whose Allow once
 * pushes what it doesn't show. */
export function parseDraftPr(value: unknown): DraftPr | null {
  if (value === null || value === undefined) return null;
  const draft = readDraftPr(value);
  if (!draft) throw new MalformedBody();
  return draft;
}

/** A running agent's ask to add one of the Project's repositories to its
 * work item: the agent waits on Allow or Deny. */
export type RepositoryAddAsk = FactoryAsk & { kind: 'repository_add'; repository_add: RepositoryAddRequest };

export function isRepositoryAddAsk(ask: FactoryAsk): ask is RepositoryAddAsk {
  return ask.kind === 'repository_add' && ask.repository_add != null;
}

/** A sidecar ask's `repository_add`, read with its `kind`: the request on a
 * `repository_add` ask, and null on any other. A `repository_add` ask
 * without its request, a request of another shape, or a request on another
 * kind throws MalformedBody, so a contract drift shows as a load error, never
 * as a row whose Allow adds a repository it doesn't name. The reason may be
 * empty, and the row then draws no reason line. */
export function parseRepositoryAdd(kind: unknown, value: unknown): RepositoryAddRequest | null {
  if (kind !== 'repository_add') {
    if (value != null) throw new MalformedBody();
    return null;
  }
  const row = record(value);
  if (typeof row.reason !== 'string') throw new MalformedBody();
  return { resource_id: text(row.resource_id), name: text(row.name), repo: text(row.repo), reason: row.reason };
}

/** A proposal for Claude Code. */
export type ClaudeAskProposal = Extract<AskProposal, { harness: 'claude_code' }>;

/** A proposal the next-agent card shows with its picks: Claude Code on the
 * user's own sign-in, or Codex through the engine. A hand-off's next agent
 * and a Draft's first agent (Plan, PR review) start on Start. A
 * coordinator's proposal of a later agent (Build, Review, Debug, Answer) on
 * Claude Code shows with `startable` false: that agent starts from the
 * hand-off its work item's current agent sends, and the card's Start turns on
 * once that hand-off is open (`coordinatorRoute`). On a coordinator's
 * proposal, the sidecar has the last word: it refuses the Start with
 * `unsupported_start_proposal` unless the agent runs on Claude Code and the
 * work item is a Draft whose kind of work begins with that agent, and the
 * card then says so. */
export interface AgentProposal {
  proposal: AskProposal;
  startable: boolean;
}

function stringOrNull(value: unknown): string | null {
  if (value !== null && typeof value !== 'string') throw new MalformedBody();
  return value;
}

/* A proposal's harness and an effort that harness takes (harnessOffers),
   which the sidecar's stored Proposal follows through harness_offers in
   cowork/factory/ask_records.py, so the sidecar never stores a pair this
   card refuses. The paired test in src/shared/factory-contract.test.ts pins
   both sides. */
function harnessEffort(harness: unknown, effort: unknown): HarnessEffort {
  const pair = { harness: oneOf(HARNESSES, harness), effort };
  if (!harnessOffers(pair)) throw new MalformedBody();
  return pair;
}

function proposalHeads(value: unknown): { start_line_heads?: StartLineHeads } {
  if (value === undefined || value === null) return {};
  const heads: Partial<Record<StartHarness, string>> = {};
  for (const [harness, head] of Object.entries(record(value))) heads[oneOf(START_HARNESSES, harness)] = text(head);
  return { start_line_heads: heads };
}

/* The proposal's suggestion, read only with its `suggested_by`. */
function proposalSuggestion(row: Record<string, unknown>): { suggestion?: ProposalSuggestion } {
  if (row.suggested_by === undefined || row.suggested_by === null) return {};
  const ultracode = row.recommended_ultracode ?? null;
  if (ultracode !== null && typeof ultracode !== 'boolean') throw new MalformedBody();
  return {
    suggestion: {
      by: oneOf(FLOW_AGENTS, row.suggested_by),
      pick: {
        harness: row.recommended_harness == null ? null : oneOf(HARNESSES, row.recommended_harness),
        model: stringOrNull(row.recommended_model ?? null),
        effort: stringOrNull(row.recommended_effort ?? null),
        ultracode,
      },
    },
  };
}

function flag(value: unknown): boolean {
  if (typeof value !== 'boolean') throw new MalformedBody();
  return value;
}

/* The Start box's own picks on a first start. */
function proposalOwnPicks(value: unknown): { own_picks?: StartOwnPicks } {
  if (value === undefined || value === null) return {};
  const row = record(value);
  return { own_picks: { harness: flag(row.harness), model: flag(row.model), effort: flag(row.effort) } };
}

function proposalRepositories(value: unknown): { repositories?: readonly SelectedRepository[] } {
  if (value === undefined) return {};
  if (!Array.isArray(value)) throw new MalformedBody();
  return {
    repositories: value.map(repository => {
      const row = record(repository);
      return { resource_id: text(row.resource_id), base_branch: row.base_branch === undefined ? null : stringOrNull(row.base_branch) };
    }),
  };
}

/** A snapshot ask's proposal, or null for an ask that carries none. A
 * proposal of another shape throws MalformedBody, so a contract drift shows
 * as a load error, never as a card whose Start sends a start line it doesn't
 * show or hides who proposed it. */
export function parseAskProposal(value: unknown): AskProposal | null {
  if (value === null || value === undefined) return null;
  const row = record(value);
  if (typeof row.ultracode !== 'boolean' || typeof row.start_line !== 'string') throw new MalformedBody();
  return {
    ...harnessEffort(row.harness, row.effort),
    flow_agent: oneOf(FLOW_AGENTS, row.flow_agent),
    ...(row.work_kind != null && { work_kind: oneOf(WORK_KINDS, row.work_kind) }),
    launch_mode: row.launch_mode === null ? null : oneOf(PROPOSAL_LAUNCH_MODES, row.launch_mode),
    model: stringOrNull(row.model),
    ultracode: row.ultracode,
    start_line: row.start_line,
    ...(row.model_alias != null && { model_alias: text(row.model_alias) }),
    ...(row.unavailable_suggested_model != null && { unavailable_suggested_model: flag(row.unavailable_suggested_model) }),
    ...proposalHeads(row.start_line_heads),
    ...proposalRepositories(row.repositories),
    ...(row.part_label != null && { part_label: text(row.part_label) }),
    ...(row.replaces !== undefined && { replaces: stringOrNull(row.replaces) }),
    ...(isOneOf(REPLACE_REASONS, row.replace_reason) && { replace_reason: row.replace_reason }),
    proposed_by_session_id: stringOrNull(row.proposed_by_session_id),
    proposed_by_name: stringOrNull(row.proposed_by_name),
    ...proposalSuggestion(row),
    ...proposalOwnPicks(row.own_picks),
  };
}

/** The card's proposal: a next-agent ask for Claude or Codex on the user's
 * own sign-in, or for the Codex engine. A hand-off's proposal starts once it
 * carries a start line. Otherwise a first agent's proposal starts, and a
 * coordinator's proposal of a later agent on Claude Code shows with Start
 * off. The coordinator's start is answered in its panel, never from a card. */
export function agentProposal(ask: FactoryAsk): AgentProposal | null {
  const proposal = ask.proposal;
  if (ask.kind !== 'next_agent' || !proposal || proposal.flow_agent === 'coordinator') return null;
  const claude = proposal.harness === 'claude_code' && proposal.launch_mode !== null;
  const supported = (isServiceHarness(proposal.harness) || proposal.harness === 'codex_tab') && proposal.launch_mode === null;
  if (!claude && !supported) return null;
  if (ask.handoff) return ask.handoff.kind === 'next' && proposal.start_line.trim() ? { proposal, startable: true } : null;
  if (proposesFirstAgent(proposal.flow_agent, proposal.work_kind)) return { proposal, startable: true };
  return claude && proposal.proposed_by_session_id ? { proposal, startable: false } : null;
}

/** An ask's producer as the snapshot or a stream event names it. A value
    this build doesn't know reads as none, so no producer's card claims it. */
export function askSource(value: unknown): FactoryEventSource | null {
  return EVENT_SOURCES.find(source => source === value) ?? null;
}

/** A `report.written` event: a version a session saved to a Library page,
 * as cowork-server's ReportWritten event (cowork/factory/events.py) carries
 * it. `work_item_id` and `source` come from the event's envelope, and the
 * rest from its data (ReportWrittenData). The work item is the page's, or
 * the one of an agent started to update the page, which saves under its own
 * work item. */
export interface ReportWritten extends Omit<WrittenVersion, 'version'> {
  work_item_id: string | null;
  /** The event's producer; null when the frame names none, or one this build doesn't know (askSource). */
  source: FactoryEventSource | null;
  page_id: string;
  /** The page's kind, such as `findings`, or `user_story` for a change to a
   * work item's User story; null when the frame names none. */
  report_kind: string | null;
  /** The version the save made; null on an event stored before events carried versions. */
  version: number | null;
}

/* A page version: a whole number from 1. */
export function isPageVersion(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 1;
}

/* A field that may be left out or null, else a non-empty string. */
function optionalText(value: unknown): value is string | null | undefined {
  return value == null || (typeof value === 'string' && value !== '');
}

/** The `report.written` event a stream frame carries, or null when the frame
 * is of another kind or its fields don't match ReportWritten, which every
 * reader then ignores: a frame whose data isn't an object or names no page,
 * and a work item, a kind or a version of the wrong type. A
 * `concurrent_actor` this build doesn't know, as from an older or newer
 * sidecar, reads as null, so the page says only that two saves raced. */
export function parseReportWritten(frame: unknown): ReportWritten | null {
  if (typeof frame !== 'object' || frame === null) return null;
  const { kind, work_item_id: workItem, source, data } = frame as Record<string, unknown>;
  if (kind !== REPORT_WRITTEN_KIND || typeof data !== 'object' || data === null || Array.isArray(data)) return null;
  const {
    page_id: page, report_kind: reportKind, version, concurrent_with: raced, concurrent_actor: actor, actor_name: actorName,
  } = data as Record<string, unknown>;
  if (typeof page !== 'string' || !page || !optionalText(workItem) || !optionalText(reportKind)
    || !(version == null || isPageVersion(version)) || !(raced == null || isPageVersion(raced))) return null;
  return {
    work_item_id: workItem ?? null, source: askSource(source), page_id: page, report_kind: reportKind ?? null,
    version: version ?? null, concurrent_with: raced ?? null, concurrent_actor: isOneOf(PAGE_ACTOR_KINDS, actor) ? actor : null,
    actor_name: typeof actorName === 'string' && actorName ? actorName : null,
  };
}

/** The open hand-off a coordinator's proposal of a later agent starts through:
 * its work item's `next` hand-off to the same agent. The hand-off names that
 * agent in its proposal; its own `handoff.flow_agent` is the agent that sent
 * it. Null for any other ask, and while no such hand-off is open. */
export function coordinatorRoute(ask: FactoryAsk, asks: readonly FactoryAsk[]): FactoryAsk | null {
  const offered = agentProposal(ask);
  if (!offered || offered.startable || ask.handoff || !ask.work_item_id) return null;
  return asks.find(row => row !== ask && row.ask_id !== ask.ask_id && row.state === 'open' && row.handoff?.kind === 'next'
    && row.project_id === ask.project_id && row.work_item_id === ask.work_item_id
    && hasOpeningSequence(row.opened_seq) && agentProposal(row)?.startable === true
    && row.proposal?.flow_agent === offered.proposal.flow_agent) ?? null;
}

/** Where an ask with no work item is answered: its project's coordinator, on the Chat. */
export function coordinatorAskTarget(ask: FactoryAsk, storeEpoch: number | undefined): Extract<FactoryNotificationTarget, { kind: 'coordinator' }> {
  return { kind: 'coordinator', projectId: ask.project_id, section: 'chat', askId: ask.ask_id, storeEpoch, openedSeq: ask.opened_seq ?? undefined };
}

/** Whether the window can answer this open ask now, as an ask card reads it. */
export function answerableNow(ask: FactoryAsk): boolean {
  return ask.state === 'open' && ask.answerable_in.includes('inbox') && !ask.sent_at && !ask.secret
    && !ask.queue_blocked && !ask.disconnected && !ask.submitting;
}

/** A question an agent asked through the Factory MCP tool `ask_user`. */
export function isAgentQuestion(ask: FactoryAsk): boolean {
  return ask.source === 'mcp' && ask.kind === 'question' && ask.expiry_effect === 'no_answer';
}

/** A Codex tab's Plan mode question, which desktop main's ask notifier reads
    by the same shared check. */
export { isCodexTabQuestion } from '../../../../shared/factory-notifications';

/** An approval or question from a Codex · MindsHub agent's own broker. Its
    Chat shows the same ask on the engine's native card. */
export function isEngineAsk(ask: FactoryAsk): boolean {
  return ask.source === 'engine' && ask.harness === 'codex_engine' && (ask.kind === 'permission' || ask.kind === 'question');
}

/** An Anton ask: one Anton agent's question or write approval, which its
    chat shows on its own card. The window answers it through Anton's answer
    route, by the chat and question it names. */
export type AntonAsk = FactoryAsk & { conversation_id: string; question_id: string };

export function isAntonAsk(ask: FactoryAsk): ask is AntonAsk {
  return ask.source === 'anton_stream' && ask.harness === 'anton' && ask.kind === 'question'
    && Boolean(ask.conversation_id && ask.question_id);
}

/** A question about an item in a Library page's "Needs your word" section,
 * which the user answers in free text and the sidecar writes back under it. */
export function isPageQuestion(ask: FactoryAsk): boolean {
  return ask.kind === 'question' && ask.page_id != null;
}

/** A Claude Code agent's own plan, its ExitPlanMode, which its hook opened.
 * Cowork's own plan asks carry a hand-off. Mirrors _plan_opening, and
 * hook_plan on the stored row, in cowork-server's
 * cowork/factory/ask_answers.py. */
export function isHookPlan(ask: FactoryAsk): boolean {
  return ask.kind === 'plan_review' && ask.harness === 'claude_code' && !ask.handoff;
}

/** A Claude Code agent's own question, its AskUserQuestion or an MCP
 * server's form, which its hook opened. */
export function isHookQuestion(ask: FactoryAsk): boolean {
  return ask.kind === 'question' && ask.source === 'hook' && ask.harness === 'claude_code';
}

/** An agent's ended card: the hand-off ask the sidecar opens when the work
 * item's current agent ends without a hand-off, with Rerun (agent_ended in
 * cowork-server's cowork/factory/handoffs.py). */
export function isEndedCard(ask: FactoryAsk): boolean {
  return ask.handoff?.kind === 'ended';
}

/** An ask the work item's page lists. A sign-off with no hand-off, as a
 * hook can open, shows too, since the stage row's Sign-off step names it
 * (signOffAsk) and goes to its row, as the agent page lists it
 * (agentPageAsks). */
export function isWorkItemCard(ask: FactoryAsk): boolean {
  return Boolean(ask.handoff) || ask.kind === 'sign_off' || ask.kind === 'skill_stop' || isAgentQuestion(ask) || isPageQuestion(ask) || isEngineAsk(ask) || isAntonAsk(ask)
    || Boolean(agentProposal(ask)) || isExternalWriteAsk(ask) || isRepositoryAddAsk(ask) || ask.kind === 'kept_ask';
}

export function isOpenMemoryChange(ask: FactoryAsk): ask is FactoryAsk & { memory_change: MemoryChange } {
  return ask.kind === 'memory_change' && ask.state === 'open' && ask.memory_change != null;
}

/** A question without options, or one whose asker also takes other text. */
export function takesTypedAnswer(question: AskQuestion): boolean {
  return question.options.length === 0 || question.is_other;
}

export function askProjectionKey(ask: Pick<FactoryAsk, 'ask_id' | 'opened_seq'>): string {
  return hasOpeningSequence(ask.opened_seq) ? 'seq:' + ask.opened_seq : 'id:' + ask.ask_id;
}

export function hasOpeningSequence(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

export interface QuestionReply {
  index: number;
  values: string[];
  text: string | null;
}

export type { LaunchAnswer } from '../../../../shared/factory-launch';
/** A hand-off ask's answer, mirrored as HandoffAnswer and FactoryPlanAnswer
    in cowork-server's cowork/factory/handoff_answers.py. A next-agent ask's
    Not now, and an ended card's Start and Rerun, carry the memory pressure
    the window read, as a proposal's Start does, so the usage summary counts
    each answer at its level. The level is null when the window had no
    reading. `by_auto` marks the window's Auto sender's Sign off and plan
    approval (useAutoAnswers), which the sidecar checks against the answer
    Auto gives the ask. `send_back` with its note is a sign-off's Send back,
    or Keep planning on a Codex tab writer's plan. `stop_here` is a
    sign-off's Stop here: it signs the agent off and opens no next agent, and
    the sidecar then offers the work item's close at that hand-off. */
export type HandoffDecision = { decision: 'not_now' | 'start' | 'rerun'; opened_seq: number; memory_level: MemoryLevel | null }
  | { decision: 'sign_off' | 'approve_review_edits'; opened_seq: number; by_auto?: true }
  | { decision: 'send_back'; opened_seq: number; note: string }
  | { decision: 'stop_here'; opened_seq: number };

/** The answer to a Claude Code agent's own plan (isHookPlan): Approve plan
    (`plan_accepted`), or Keep planning (`send_back`). Mirrors PlanAnswer in
    cowork-server's cowork/factory/ask_answers.py. */
export interface PlanAnswer {
  decision: 'plan_accepted' | 'send_back';
  /** The input the user added: some words, at most PLAN_NOTE_MAX_CHARS code
      points, with no NUL. Keep planning hands it to the agent with the deny.
      After Approve plan's receipt, desktop main types it into the agent's
      Terminal as the user's own words, since the hook's allow carries none.
      An approval with `restart` types none: the sidecar keeps the input for
      the agent's start again (HeldPlanGo.note). */
  note?: string;
  /** Approve plan only: the effort and Ultracode the build runs at, where
      they differ from what the agent's process runs at (planRestart). The
      receipt then says `restart`, the sidecar holds the approval, and the
      agent's row says `plan_restart`, which starts the agent again on them
      (usePlanRestarts). */
  restart?: PlanRestart;
  /** Approve plan only: the window's Auto sender's approval, which carries no note. */
  by_auto?: true;
}

/** A question's answer: one reply to each question. `by_auto` marks the
 * window's Auto sender's answer, one option of a lone question (QuestionAnswer
 * in cowork-server's cowork/factory/ask_answers.py). */
export interface QuestionAnswer {
  answers: QuestionReply[];
  by_auto?: true;
}

/** Why Cowork didn't type the input added to Approve plan. `refused` and
    `failed` are desktop main's answer to the type, which typed and queued
    nothing (SendTypeOutcome). `returned` is input the tab's queue gave back
    unsent, with the queue's SendReturnCause. `answer_refused` is an Approve
    plan the sidecar refused because the agent no longer waits on the card
    (AnswerRefusal), and `answer_failed` one that failed in any other way, so
    Cowork typed nothing, though the sidecar may have taken the approval. */
export type UntypedNoteOutcome =
  | Extract<SendTypeOutcome, { kind: 'refused' | 'failed' }>
  | { readonly kind: 'returned'; readonly cause: SendReturnCause }
  | { readonly kind: 'answer_refused'; readonly refusal: AnswerRefusal }
  /* `restart`: the approval would have restarted the agent at other picks,
     and its POST got no answer from the sidecar (it failed or was aborted)
     or got a server error, so the sidecar may have taken it. Where it did,
     the restart types the input, so the note only refills the open plan's
     field. A closed plan hides the note only when a window approved it: it
     closed answered with plan_accepted, not by Auto. */
  | { readonly kind: 'answer_failed'; readonly restart?: true };

/** The input added to Approve plan that never reached the agent's
    Terminal: the words, and why. */
export interface UntypedNote {
  note: string;
  outcome: UntypedNoteOutcome;
}

/** An Anton ask's More time: the sidecar moves the ask's deadline, and
    Anton's own, by five minutes. It goes through the views' answer function,
    so every copy of the card shares its outcome, but it answers nothing and
    never goes to the Factory's answer route. */
export interface MoreTimeRequest { more_time: true }

/** One row of a change card's answer. Mirrored as ChangeChoice in
    cowork-server's cowork/factory/change_decisions.py. */
export interface ChangeChoice {
  index: number;
  apply: boolean;
}

/** A change card's answer: every row's index exactly once. Apply selected
    sends the ticked rows with `apply` true, and Dismiss sends every row with
    `apply` false. Mirrored as ChangeAnswer in cowork-server's
    cowork/factory/change_decisions.py. */
export interface ChangeAnswer {
  items: ChangeChoice[];
}

/** An allow that outlasts its request, until the agent's session ends.
 * Mirrors LastingAllow in cowork-server's cowork/factory/permission_choices.py. */
export const LASTING_ALLOWS = [
  'allow_rule', 'allow_session', 'allow_reads', 'allow_folder', 'allow_edits', 'allow_edits_folder', 'allow_auto',
] as const;
export type LastingAllow = typeof LASTING_ALLOWS[number];

/** Why a choice allows more than its words suggest, so the card warns and
 * asks for a second click. Mirrors ChoiceWarning in cowork-server's
 * cowork/factory/permission_choices.py. */
export const CHOICE_WARNINGS = ['any_code', 'editable_scripts', 'whole_disk', 'home_folder'] as const;
export type ChoiceWarning = typeof CHOICE_WARNINGS[number];

/** One lasting allow a permission card offers. Mirrors PermissionChoice in
 * cowork-server's cowork/factory/permission_choices.py. */
export interface PermissionChoice {
  decision: LastingAllow;
  /** What the choice allows from then on: each rule, folder or site. Empty for a mode. */
  keeps: string[];
  warning: ChoiceWarning | null;
}

/** Why a card can't show a request, which only the agent's own prompt then
 * answers. Mirrors Withheld in cowork-server's cowork/factory/ask_records.py. */
export const WITHHELD_REASONS = ['credential', 'too_long', 'unprintable'] as const;
export type WithheldReason = typeof WITHHELD_REASONS[number];

/** What a permission's Allow lets run. Mirrors Grant in cowork-server's
 * cowork/factory/ask_records.py. */
export interface PermissionGrant {
  type: string;
  tool_name?: string | null;
  command: string | null;
  paths: string[];
  hosts: string[];
  /** Every argument of a tool call that the fields above don't name. */
  arguments: { name: string; value: string }[];
  /** The whole patch of a Codex file change. */
  patch: string | null;
  withheld: WithheldReason | null;
  /** The program a withheld command runs. */
  program: string | null;
  choices: PermissionChoice[];
}

/** A permission's answer: Allow once, Deny, or a choice its card offers. The
 * note tells the agent what to do instead, and only a Deny carries one.
 * Mirrors PermissionAnswer in cowork-server's cowork/factory/ask_answers.py. */
export type PermissionAnswer = { decision: 'allow_once' | LastingAllow } | { decision: 'deny'; note?: string };

/** A draft PR ask's answer: Allow once pushes and opens the PR, and Deny
 * refuses it. It carries no rule and no note. Mirrors ReachesPeopleAnswer in
 * cowork-server's cowork/factory/ask_answers.py, whose validate_answer
 * refuses send_back and a note on a draft PR ask. */
export interface DraftPrAnswer { decision: 'allow_once' | 'deny' }

/** A repository_add ask's answer: Allow (`allow_once`) adds the repository
 * to the work item and gives the agent a folder there, and Deny tells the
 * agent no. It carries no rule and no note. */
export interface RepositoryAddAnswer { decision: 'allow_once' | 'deny' }

/** A Linear ticket's go: the text the user read, with their edits, and the
 * version of the User story the card showed, which the sidecar compares with
 * the page's (LINEAR_ANSWER_REFUSALS' `linear_changed`). */
export type LinearTicketAnswer = { decision: 'allow_once'; story_version?: number } & LinearTicketDraft;

/** What the Factory's answer route takes. */
export type FactoryAnswerBody = PermissionAnswer
  | { decision: 'continue_step'; opened_seq: number }
  | DraftPrAnswer | RepositoryAddAnswer | LinearTicketAnswer
  | QuestionAnswer | LaunchAnswer | HandoffDecision | PlanAnswer
  | { decision: 'keep' | 'revert'; external_version_id: string }
  | { retry: true }
  | { items: { index: number; decision: 'save' | 'drop'; text?: string; rule_kind?: RuleKind }[] }
  | ChangeAnswer
  /* A Proposed tray send's Reopen, the go its writer_reopen ask records. */
  | TrayReopenGoAnswer
  /* Dismiss on a kept card, and a Codex engine agent's Ask again or Answer.
     A hosted agent's go through desktop main's send instead. */
  | KeptDismiss | KeptLine;

/** A change card's answer, told from a rule card's by its rows' `apply`. */
export function isChangeAnswer(body: AskAnswer): body is ChangeAnswer {
  if (!('items' in body)) return false;
  const items: readonly object[] = body.items;
  return items.some(item => 'apply' in item);
}

export type AskAnswer = FactoryAnswerBody | MoreTimeRequest;

export interface FactoryAskSnapshot {
  epoch: number;
  as_of_seq: number;
  open_asks: FactoryAsk[];
  /** The latest expired asks whose card closes to one row: MCP questions, a Codex engine's approvals and questions, and Anton's. */
  recent_expired_asks?: FactoryAsk[];
  /** The latest Anton and Codex engine asks that a quit or restart withdrew as "Cowork restarted", each with its
      `closed_at` and `withdrawal_reason` (FactoryState in cowork-server's cowork/factory/schemas.py). */
  recent_restarted_asks?: FactoryAsk[];
  recent_rule_saves?: FactoryAsk[];
  /** The owner's answered change cards with an applied or refused row: every
      one answered in the last 24 hours, and every older one with an Undo
      still available, newest first, at most 20 (FactoryState in
      cowork-server's cowork/factory/schemas.py). */
  recent_change_cards?: FactoryAsk[];
}
