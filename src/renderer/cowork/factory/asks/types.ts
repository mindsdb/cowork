import type { LaunchAnswer } from '../../../../shared/factory-launch';
import {
  CLAUDE_EFFORT_LEVELS, CODEX_EFFORT_LEVELS, ENGINE_EFFORT_PATTERN, ENGINE_PERMISSION_MODES, EVENT_SOURCES, FIRST_AGENTS, FLOW_AGENTS,
  LAUNCH_FAILED_REASONS, PROPOSAL_LAUNCH_MODES, type ClaudeEffortLevel, type CodexEffortLevel, type EnginePermissionMode,
  type FactoryEventSource, type FlowAgent, type ProposalLaunchMode,
} from '../../../../shared/factory-contract';
import { HARNESSES } from '../health/coverage';
import { MalformedBody, oneOf, record, text } from '../health/parseHelpers';

/** The card's fields from the sidecar's open_asks projection. */
export type AskKind = 'permission' | 'question' | 'plan_review' | 'next_agent' | 'sign_off'
  | 'reaches_people' | 'rule_proposal' | 'work_item_change' | 'memory_change' | 'session_close';
export type AskState = 'open' | 'answered' | 'answered_in_tab' | 'withdrawn' | 'expired';
/** Mirrored in cowork-server's cowork/factory/ask_records.py as
 * TerminalReason. Why an open ask still needs the agent's Terminal.
 * `still_asks`: Claude Code ignored an Inbox allow and still asks in its own
 * Terminal. */
export const ASK_TERMINAL_REASONS = ['still_asks'] as const;
export type AskTerminalReason = typeof ASK_TERMINAL_REASONS[number];
/** Why the sidecar reopened a next-agent ask, for the reasons its card
 * names: a launch that ended after its go (LAUNCH_FAILED_REASONS, which
 * stays paired with the launch failures desktop main posts), or an unused
 * "Codex · MindsHub" go whose Code Project's permission mode changed after
 * the ask showed it. The sidecar sends the reason as free text and reopens
 * an ask for other reasons too, which the card doesn't name. */
export const ASK_REOPEN_REASONS = [...LAUNCH_FAILED_REASONS, 'permission_changed'] as const;
export type AskReopenReason = typeof ASK_REOPEN_REASONS[number];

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
}

export const RULE_KINDS = ['always', 'never', 'when'] as const;
export type RuleKind = typeof RULE_KINDS[number];

export interface RuleItem {
  slot: 'profile' | 'rules' | 'lessons';
  text: string;
  rule_kind: RuleKind | null;
  quote: string | null;
  quote_turn_id: string | null;
  quote_at?: string | null;
  scope: 'global' | 'project';
  replaces: string | null;
  replaces_kind?: RuleKind | null;
  learned_by_anton: boolean;
  decision?: 'save' | 'edit' | 'drop' | null;
}

/** The bounded card body from the sidecar. See the change reads the complete diff for this version. */
export interface MemoryChange {
  slot: RuleItem['slot'];
  scope: 'global' | 'project' | 'managed';
  external_version_id: string;
  diff: string;
  initial_snapshot: boolean;
  /** The file is gone. Revert writes the comparison version back; Keep leaves it removed. */
  removed?: boolean;
  revert_pending?: boolean;
  suspected_writer?: string | null;
  changed_at?: string | null;
}

export interface FactoryAsk {
  ask_id: string;
  /** The durable opening's position, available for stores with structural event correlation. */
  opened_seq?: number | null;
  kind: AskKind;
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
  /** A next-agent ask's folder: where its agent would work first on Claude
   * Code, whose Claude settings apply to it, whatever harness the proposal
   * names. null for any other ask, and where the sidecar can't name the
   * folder. */
  agent_folder?: AskAgentFolder | null;
  handoff?: { kind: 'next' | 'sign_off' | 'ended' | 'final' | 'plan'; flow_agent: FlowAgent; report_written: boolean; redo_of?: string | null } | null;
  launch_failure_reason?: AskReopenReason | null;
  plan?: string | null;
  parts?: { label: string; behavior: string; repository_ids: string[]; low_hours: number; high_hours: number; effort?: string | null }[];
  questions: AskQuestion[];
  rules?: RuleItem[];
  memory_change?: MemoryChange | null;
  messages_unchecked?: boolean;
  rule_publication_pending?: boolean;
  answered_at?: string | null;
  undoAvailable?: boolean;
  files?: string[];
  grant: { type: string; tool_name?: string | null; command: string | null; paths: string[]; hosts: string[]; remember: string | null } | null;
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
  /** The shared renderer owner is waiting for this POST's receipt. */
  submitting?: boolean;
  /** The sidecar refused an answer to this open ask as moved_on: the agent's
      own view answered first. The store keeps the mark until the ask closes. */
  movedOn?: boolean;
  disconnected?: boolean;
  /** Restore starts another stream epoch, which may reuse opening sequences. */
  storeEpoch?: number;
  /** Shared by every view until this ask closes or its store is replaced.
      `minuteDeadline` is the deadline whose last minute was announced, so a
      deadline that More time moved gets its own. */
  announcementState?: { opened: boolean; minute: boolean; minuteDeadline?: string };
}

/* A proposal's harness and an effort that harness takes: one of Claude Code's
   levels; one of Codex's for a Codex tab; for the Codex engine, any effort of
   ENGINE_EFFORT_PATTERN's shape, since the engine takes the levels its model
   advertises, such as "none", and the sidecar checks the level against that
   listing; or none for Anton, which has no effort set on this build. Mirrored in
   cowork-server's harness_offers (cowork/factory/ask_records.py), which its
   stored Proposal follows, so the sidecar never stores a pair this card
   refuses. The paired test in src/shared/factory-contract.test.ts pins both
   sides. */
type HarnessEffort =
  | { harness: 'claude_code'; effort: ClaudeEffortLevel | null }
  | { harness: 'codex_tab'; effort: CodexEffortLevel | null }
  | { harness: 'codex_engine'; effort: string | null }
  | { harness: 'anton'; effort: null };

/** A next-agent ask's suggested picks, which the user keeps or changes before Start. */
export type AskProposal = HarnessEffort & {
  part_label?: string;
  flow_agent: FlowAgent;
  launch_mode: ProposalLaunchMode | null;
  model: string | null;
  ultracode: boolean;
  /** The new agent's first prompt, which Start sends as the user's own words. */
  start_line: string;
  /** The repositories the opening selected, which the card's repository
   * check reads alone; missing from a sidecar that predates them. */
  repositories?: readonly { resource_id: string }[];
  /** The coordinator session whose proposal this is, and its launch name,
   * such as coord-auth; both null for Cowork's own. */
  proposed_by_session_id: string | null;
  proposed_by_name: string | null;
};

/** The Code Project's permission mode a "Codex · MindsHub" agent runs in,
 * read by the sidecar when it projects the ask, and whether that mode skips
 * the Inbox's asks, which stops Auto. Mirrored in cowork-server's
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

/** A proposal for Claude Code. */
export type ClaudeAskProposal = Extract<AskProposal, { harness: 'claude_code' }>;

/** A proposal the next-agent card shows with its picks: Claude Code on the
 * user's own sign-in, or Codex through the engine. A hand-off's next agent
 * and a Draft's first agent (Start work, PR review) start on Start. A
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

function engineEffort(value: unknown): string {
  const effort = text(value);
  if (!ENGINE_EFFORT_PATTERN.test(effort)) throw new MalformedBody();
  return effort;
}

function harnessEffort(harness: unknown, effort: unknown): HarnessEffort {
  const name = oneOf(HARNESSES, harness);
  if (name === 'claude_code') return { harness: name, effort: effort === null ? null : oneOf(CLAUDE_EFFORT_LEVELS, effort) };
  if (name === 'anton') {
    if (effort !== null) throw new MalformedBody();
    return { harness: name, effort };
  }
  if (name === 'codex_engine') return { harness: name, effort: effort === null ? null : engineEffort(effort) };
  return { harness: name, effort: effort === null ? null : oneOf(CODEX_EFFORT_LEVELS, effort) };
}

function proposalRepositories(value: unknown): { repositories?: readonly { resource_id: string }[] } {
  if (value === undefined) return {};
  if (!Array.isArray(value)) throw new MalformedBody();
  return { repositories: value.map(repository => ({ resource_id: text(record(repository).resource_id) })) };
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
    launch_mode: row.launch_mode === null ? null : oneOf(PROPOSAL_LAUNCH_MODES, row.launch_mode),
    model: stringOrNull(row.model),
    ultracode: row.ultracode,
    start_line: row.start_line,
    ...proposalRepositories(row.repositories),
    ...(row.part_label != null && { part_label: text(row.part_label) }),
    proposed_by_session_id: stringOrNull(row.proposed_by_session_id),
    proposed_by_name: stringOrNull(row.proposed_by_name),
  };
}

/** The card's proposal: a next-agent ask for Claude on the user's own
 * sign-in or for the Codex engine. A hand-off's proposal starts once it
 * carries a start line. Otherwise a first agent's proposal starts, and a
 * coordinator's proposal of a later agent on Claude Code shows with Start
 * off. The coordinator's start is answered in its panel, never from a card. */
export function agentProposal(ask: FactoryAsk): AgentProposal | null {
  const proposal = ask.proposal;
  if (ask.kind !== 'next_agent' || !proposal || proposal.flow_agent === 'coordinator') return null;
  const claude = proposal.harness === 'claude_code' && proposal.launch_mode === 'own_login';
  const engine = proposal.harness === 'codex_engine' && proposal.launch_mode === null;
  if (!claude && !engine) return null;
  if (ask.handoff) return ask.handoff.kind === 'next' && proposal.start_line.trim() ? { proposal, startable: true } : null;
  if ((FIRST_AGENTS as readonly FlowAgent[]).includes(proposal.flow_agent)) return { proposal, startable: true };
  return claude && proposal.proposed_by_session_id ? { proposal, startable: false } : null;
}

/** An ask's producer as the snapshot or a stream event names it. A value
    this build doesn't know reads as none, so no producer's card claims it. */
export function askSource(value: unknown): FactoryEventSource | null {
  return EVENT_SOURCES.find(source => source === value) ?? null;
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

/** Whether the window can answer this open ask now, as an ask card reads it. */
export function answerableNow(ask: FactoryAsk): boolean {
  return ask.state === 'open' && ask.answerable_in.includes('inbox') && !ask.sent_at && !ask.secret
    && !ask.queue_blocked && !ask.disconnected && !ask.submitting;
}

/** A question an agent asked through the Factory MCP tool `ask_user`. */
export function isAgentQuestion(ask: FactoryAsk): boolean {
  return ask.source === 'mcp' && ask.kind === 'question' && ask.expiry_effect === 'no_answer';
}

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

export function isWorkItemCard(ask: FactoryAsk): boolean {
  return Boolean(ask.handoff) || isAgentQuestion(ask) || isPageQuestion(ask) || isEngineAsk(ask) || isAntonAsk(ask)
    || Boolean(agentProposal(ask));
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
export type HandoffDecision = { decision: 'not_now' | 'sign_off' | 'rerun' | 'start' | 'approve_review_edits'; opened_seq: number }
  | { decision: 'send_back'; opened_seq: number; note: string };

/** An Anton ask's More time: the sidecar moves the ask's deadline, and
    Anton's own, by five minutes. It goes through the views' answer function,
    so every copy of the card shares its outcome, but it answers nothing and
    never goes to the Factory's answer route. */
export interface MoreTimeRequest { more_time: true }

/** What the Factory's answer route takes. */
export type FactoryAnswerBody = { decision: 'allow_once' | 'deny' | 'allow_rule'; rule: string | null }
  | { answers: QuestionReply[] } | LaunchAnswer | HandoffDecision
  | { decision: 'keep' | 'revert'; external_version_id: string }
  | { retry: true }
  | { items: { index: number; decision: 'save' | 'drop'; text?: string; rule_kind?: RuleKind }[] };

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
}
