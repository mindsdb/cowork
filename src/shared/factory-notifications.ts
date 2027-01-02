import { COORDINATOR_LIFECYCLE_KINDS, isOneOf, type UnreadEntry } from './factory-contract';

// The notification reader uses this subset of cowork-server's FactoryState
// and event envelope. Other Factory features may extend either payload.
export interface NotificationAsk {
  ask_id: string;
  kind: string;
  summary: string;
  project_id: string;
  opened_seq?: number | null;
  opened_at?: string;
  state?: string;
  agent_name?: string | null;
  work_item_id?: string | null;
  session_id?: string | null;
  page_id?: string | null;
  secret?: boolean;
  coordinator_writing?: boolean;
  launch_failure_reason?: string | null;
  /* An Anton agent's ask carries source `anton_stream` and harness `anton`
     (isAntonAsk in the renderer's asks/types.ts), except its Linear ask,
     whose source is `mcp` and which its `linear_write` marks, and a Codex tab's Plan mode
     question source `hook` and harness `codex_tab` (isCodexTabQuestion). */
  source?: string | null;
  harness?: string | null;
  /* What the agent does once the ask's time runs out: `deny` on a write it
     asks to approve (isAntonApproval). */
  expiry_effect?: string | null;
}

export interface NotificationSession {
  session_id: string;
  name: string;
  work_item_id?: string | null;
  flow_agent?: string;
  harness?: string;
  watch_level?: string;
  state?: string;
  state_since?: string;
}

/* A work item, with the agents and steps a banner reads to tell Review's fix
   plan from its plan (agentStep in factory-worktree.ts). */
export interface NotificationWorkItem {
  id: string;
  title: string;
  /* When a work item reminded later comes back; null or absent when it isn't reminded. */
  snoozed_until?: string | null;
  session_ids?: string[];
  flow_step?: string | null;
  agent_step?: string | null;
  parts?: { label: string; state: string; session_id?: string | null; agent_step?: string | null }[];
  prs?: { repo: string; number: number; ci: string }[];
}

export interface FactoryNotificationSnapshot {
  epoch: number;
  as_of_seq: number;
  open_asks: NotificationAsk[];
  sessions: NotificationSession[];
  work_items: NotificationWorkItem[];
  /* The New Inbox entries; absent from a sidecar from before them. */
  unread?: NotificationUnreadEntry[];
}

export interface FactoryNotificationEvent {
  seq: number;
  kind: string;
  project_id: string;
  session_id?: string | null;
  work_item_id?: string | null;
  at?: string | null;
  partial_fields?: string[];
  data: Record<string, unknown>;
}

interface AskOpening { storeEpoch?: number; openedSeq?: number; openedAt?: string }

/* `anton` marks an Anton agent's ask, which a click opens in the agent's
   Chat rather than on its work item's page or in the coordinator's view.
   `library-thread` is a tray send a writer answered: a click opens its
   Library page with the send's thread in view. */
export type FactoryNotificationTarget =
  | (AskOpening & { kind: 'agent'; workItemId: string; sessionId: string; askId: string; anton?: true })
  | (AskOpening & { kind: 'coordinator'; projectId: string; section?: 'chat'; askId?: string; sessionId?: string; anton?: true })
  | (AskOpening & { kind: 'work-item'; workItemId: string; askId?: string; changeLine?: string })
  | { kind: 'library-thread'; pageId: string; sendId: string; storeEpoch?: number }
  | { kind: 'inbox'; needsYou: boolean };

/** A Codex tab's Plan mode question. The sidecar opens it from Codex's
    PreToolUse hook with the tool's name as its summary and no question text,
    since Codex shows the question in its own Terminal (_open_question in
    cowork-server's cowork/factory/codex_hook_adapter.py). The renderer's ask
    card and desktop main's ask notifier both read it here. */
export function isCodexTabQuestion(ask: Pick<NotificationAsk, 'source' | 'harness' | 'kind'>): boolean {
  return ask.source === 'hook' && ask.harness === 'codex_tab' && ask.kind === 'question';
}

/** A write an Anton agent asks the user to approve, which Anton leaves out
    once its time runs out. The renderer's ask card and desktop main's ask
    notifier both read it here. */
export function isAntonApproval(ask: Pick<NotificationAsk, 'source' | 'harness' | 'kind' | 'expiry_effect'>): boolean {
  return ask.source === 'anton_stream' && ask.harness === 'anton' && ask.kind === 'question' && ask.expiry_effect === 'deny';
}

/** The translate function claudeQuestionHeading takes: the renderer's `t`
    of any namespace, or desktop main's ask notifier's translator, whose
    catalog is the factory namespace and which leaves `ns` unused. */
export interface FactoryHeadingTranslate {
  (key: string, values: { ns: 'factory'; count?: number }): string;
}

/** The heading of a Claude Code agent's own question, whose summary is only
    its tool's name (CLAUDE_QUESTION_TOOL): its one question's text, a count
    of several, or, with no question or one with no text, that it asks in its
    Terminal. The sidecar keeps the texts of a question the Inbox can't
    answer, such as one whose option label holds ", ", and only the tab takes
    its answer. The ask's card and rows, End agent's confirm, the work item's
    Done dialog and desktop main's banner all read it here. */
export function claudeQuestionHeading(texts: readonly string[], translate: FactoryHeadingTranslate): string {
  if (texts.length > 1) return translate('asks.questionCount', { ns: 'factory', count: texts.length });
  const [only] = texts;
  return only?.trim() ? only : translate('asks.claudeTabQuestion', { ns: 'factory' });
}

export function isNotificationRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isPosition(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function optionalText(value: unknown): boolean {
  return value == null || typeof value === 'string';
}

function isAsk(value: unknown): value is NotificationAsk {
  return isNotificationRecord(value) && typeof value.ask_id === 'string' && value.ask_id.length > 0
    && typeof value.kind === 'string' && typeof value.summary === 'string' && typeof value.project_id === 'string'
    && (value.opened_seq == null || isPosition(value.opened_seq))
    && (value.opened_at === undefined || typeof value.opened_at === 'string')
    && (value.state === undefined || typeof value.state === 'string')
    && (value.coordinator_writing === undefined || typeof value.coordinator_writing === 'boolean')
    && (value.secret === undefined || typeof value.secret === 'boolean')
    && optionalText(value.launch_failure_reason) && optionalText(value.agent_name) && optionalText(value.work_item_id)
    && optionalText(value.session_id) && optionalText(value.page_id)
    && optionalText(value.source) && optionalText(value.harness) && optionalText(value.expiry_effect);
}

function isSession(value: unknown): value is NotificationSession {
  return isNotificationRecord(value) && typeof value.session_id === 'string' && typeof value.name === 'string'
    && optionalText(value.work_item_id) && (value.flow_agent === undefined || typeof value.flow_agent === 'string')
    && (value.harness === undefined || typeof value.harness === 'string')
    && (value.watch_level === undefined || typeof value.watch_level === 'string')
    && (value.state === undefined || typeof value.state === 'string')
    && (value.state_since === undefined || typeof value.state_since === 'string');
}

/* A New Inbox entry as this reader takes it. Its line's code stays a string,
   so a code a newer sidecar adds still leaves the snapshot readable; the
   Inbox's own parse reads only the codes it knows. */
export type NotificationUnreadEntry = Omit<UnreadEntry, 'unread_reason'> & { unread_reason: string };

function isUnreadEntry(value: unknown): value is NotificationUnreadEntry {
  return isNotificationRecord(value) && typeof value.entry_key === 'string' && isPosition(value.last_read_seq)
    && isPosition(value.marked_seq) && typeof value.unread_reason === 'string' && isNotificationRecord(value.unread_params);
}

function isWorkItem(value: unknown): value is NotificationWorkItem {
  return isNotificationRecord(value) && typeof value.id === 'string' && typeof value.title === 'string'
    && (value.snoozed_until === undefined || value.snoozed_until === null || typeof value.snoozed_until === 'string')
    && (value.session_ids === undefined || (Array.isArray(value.session_ids) && value.session_ids.every(id => typeof id === 'string')))
    && optionalText(value.flow_step) && optionalText(value.agent_step)
    && (value.parts === undefined || (Array.isArray(value.parts) && value.parts.every(part =>
      isNotificationRecord(part) && typeof part.label === 'string' && typeof part.state === 'string'
      && optionalText(part.session_id) && optionalText(part.agent_step))))
    && (value.prs === undefined || (Array.isArray(value.prs) && value.prs.every(pr =>
      isNotificationRecord(pr) && typeof pr.repo === 'string' && isPosition(pr.number) && typeof pr.ci === 'string')));
}

export function isFactoryNotificationSnapshot(value: unknown): value is FactoryNotificationSnapshot {
  return isNotificationRecord(value) && isPosition(value.epoch) && isPosition(value.as_of_seq)
    && Array.isArray(value.open_asks) && value.open_asks.every(isAsk)
    && Array.isArray(value.sessions) && value.sessions.every(isSession)
    && Array.isArray(value.work_items) && value.work_items.every(isWorkItem)
    && (value.unread === undefined || (Array.isArray(value.unread) && value.unread.every(isUnreadEntry)));
}

export function isFactoryNotificationEvent(value: unknown): value is FactoryNotificationEvent {
  return isNotificationRecord(value) && isPosition(value.seq) && value.seq > 0 && typeof value.kind === 'string'
    && typeof value.project_id === 'string' && optionalText(value.session_id)
    && optionalText(value.work_item_id) && optionalText(value.at) && isNotificationRecord(value.data)
    && (value.partial_fields === undefined || (Array.isArray(value.partial_fields) && value.partial_fields.every(field => typeof field === 'string')));
}

/* The open asks that light the Dock's dot and that the Inbox counts. A kept card (`kept_ask`) counts,
   since it waits on the user, though the notifier shows no banner for it
   (FactoryAskNotifier, src/main/factory/ask-notifier.ts). So does an
   agent's ask to add a repository to its work item (`repository_add`),
   which holds the agent as a question does. */
const countedKinds = new Set([
  'permission', 'question', 'plan_review', 'next_agent', 'sign_off', 'skill_stop', 'reaches_people', 'repository_add', 'work_item_change', 'kept_ask',
  ...COORDINATOR_LIFECYCLE_KINDS,
]);

type CountableAsk = Pick<NotificationAsk, 'ask_id' | 'kind' | 'state' | 'work_item_id' | 'session_id' | 'coordinator_writing'>;

/** The snapshot's session row as the count reads it: which work item its agent works on. */
type AskSession = Pick<NotificationSession, 'session_id' | 'work_item_id'>;

/** A coordinator's restart or replace card that waits on the user. The
 * Inbox makes a project group for each, so only these belong here. */
export function isActionableCoordinatorAsk(ask: CountableAsk): boolean {
  return isOneOf(COORDINATOR_LIFECYCLE_KINDS, ask.kind) && countsAsOpenFactoryAsk(ask);
}

/** The coordinator's change card while it waits on the user. It blocks no
 * agent, so the coordinator's own state never reads Needs you for it. */
export function isWaitingChangeCard(ask: CountableAsk): boolean {
  return ask.kind === 'work_item_change' && countsAsOpenFactoryAsk(ask);
}

/** Whether a notification for this ask lands on the coordinator's chat, where
 * both kinds of card show. The side bar's Coordinator row reads more than
 * these (waitingCoordinatorProject in the renderer's workspace/counts.ts). */
export function lightsCoordinator(ask: CountableAsk): boolean {
  return isActionableCoordinatorAsk(ask) || isWaitingChangeCard(ask);
}

function waitsOnUser(ask: CountableAsk): boolean {
  return (ask.state === undefined || ask.state === 'open') && !ask.coordinator_writing;
}

/** Whether an open ask is of a kind that posts a banner, which the Dock and
 * the Inbox count whoever opened it. */
export function countsAsOpenFactoryAsk(ask: CountableAsk): boolean {
  return waitsOnUser(ask) && countedKinds.has(ask.kind);
}

/** Whether an open ask is a coordinator's request: one that no work item
 * owns, by the ask or by the agent that opened it, so no work item's row
 * carries it. It takes the counted kinds and a coordinator's own request to
 * end. The Inbox's list and countOpenFactoryAsks both read it here, so each
 * request the count holds has its entry. A proposed rule and an outside edit
 * stay out of both. */
export function isCoordinatorRequest(ask: CountableAsk, sessions: readonly AskSession[]): boolean {
  return waitsOnUser(ask) && (countedKinds.has(ask.kind) || ask.kind === 'session_close') && !ask.work_item_id
    && !sessions.some(session => session.session_id === ask.session_id && session.work_item_id);
}

/** Whether the work item is reminded later at `now`: its reminder still lies
 * ahead. A reminder that came due no longer counts, though the snapshot keeps
 * it until the sidecar releases it (`release_due_work_items` in cowork-server's
 * cowork/factory/inbox_watch.py, which runs every few seconds). */
export function isRemindedLater(item: Pick<NotificationWorkItem, 'snoozed_until'>, now: number): boolean {
  return typeof item.snoozed_until === 'string' && Date.parse(item.snoozed_until) > now;
}

/** The work items reminded later at `now`, whose open asks wait with them until they come back. */
export function remindedWorkItemIds(items: Iterable<Pick<NotificationWorkItem, 'id' | 'snoozed_until'>>, now: number): Set<string> {
  const ids = new Set<string>();
  for (const item of items) {
    if (isRemindedLater(item, now)) ids.add(item.id);
  }
  return ids;
}

/** Whether an ask waits with its work item, reminded later, so neither the
 * open-ask count nor the A key takes it until the item comes back. */
export function waitsWithReminder(ask: Pick<NotificationAsk, 'work_item_id'>, reminded: ReadonlySet<string>): boolean {
  return Boolean(ask.work_item_id && reminded.has(ask.work_item_id));
}

/** The renderer's counts and the Dock's dot take each open card once, including a coordinator's
 * proposal with any number of changes and its own request to end. A work item
 * agent's request to end doesn't count. Starting a coordinator is a UI action. An
 * ask on a work item reminded later counts once the item comes back; a new ask
 * brings it back at once, since the sidecar's `mark_new` (cowork-server's
 * cowork/factory/inbox_new.py) then clears the reminder. */
export function countOpenFactoryAsks(asks: Iterable<CountableAsk>, sessions: readonly AskSession[], reminded: ReadonlySet<string> = new Set()): number {
  const ids = new Set<string>();
  for (const ask of asks) {
    if ((countsAsOpenFactoryAsk(ask) || isCoordinatorRequest(ask, sessions)) && !waitsWithReminder(ask, reminded)) ids.add(ask.ask_id);
  }
  return ids.size;
}
