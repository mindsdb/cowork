import { COORDINATOR_LIFECYCLE_KINDS, isOneOf } from './factory-contract';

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
     (isAntonAsk in the renderer's asks/types.ts). */
  source?: string | null;
  harness?: string | null;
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
  unread?: { entry_key: string; last_read_seq: number; unread_reason: string | null }[];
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
    && optionalText(value.source) && optionalText(value.harness);
}

function isSession(value: unknown): value is NotificationSession {
  return isNotificationRecord(value) && typeof value.session_id === 'string' && typeof value.name === 'string'
    && optionalText(value.work_item_id) && (value.flow_agent === undefined || typeof value.flow_agent === 'string')
    && (value.harness === undefined || typeof value.harness === 'string')
    && (value.watch_level === undefined || typeof value.watch_level === 'string')
    && (value.state === undefined || typeof value.state === 'string')
    && (value.state_since === undefined || typeof value.state_since === 'string');
}

function isWorkItem(value: unknown): value is NotificationWorkItem {
  return isNotificationRecord(value) && typeof value.id === 'string' && typeof value.title === 'string'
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
    && (value.unread === undefined || (Array.isArray(value.unread) && value.unread.every(row =>
      isNotificationRecord(row) && typeof row.entry_key === 'string' && isPosition(row.last_read_seq)
      && (typeof row.unread_reason === 'string' || row.unread_reason === null))));
}

export function isFactoryNotificationEvent(value: unknown): value is FactoryNotificationEvent {
  return isNotificationRecord(value) && isPosition(value.seq) && value.seq > 0 && typeof value.kind === 'string'
    && typeof value.project_id === 'string' && optionalText(value.session_id)
    && optionalText(value.work_item_id) && optionalText(value.at) && isNotificationRecord(value.data)
    && (value.partial_fields === undefined || (Array.isArray(value.partial_fields) && value.partial_fields.every(field => typeof field === 'string')));
}

const countedKinds = new Set([
  'permission', 'question', 'plan_review', 'next_agent', 'sign_off', 'reaches_people', 'work_item_change', ...COORDINATOR_LIFECYCLE_KINDS,
]);

type CountableAsk = Pick<NotificationAsk, 'ask_id' | 'kind' | 'state' | 'coordinator_writing'>;

/** A coordinator's restart or replace card that waits on the user. The
 * Inbox makes a project group for each, so only these belong here. */
export function isActionableCoordinatorAsk(ask: CountableAsk): boolean {
  return isOneOf(COORDINATOR_LIFECYCLE_KINDS, ask.kind) && countsAsOpenFactoryAsk(ask);
}

/** The coordinator's change card while it waits on the user. It blocks no
 * agent, so the coordinator's own state never reads Needs you for it, and the
 * Inbox makes no row for it. */
export function isWaitingChangeCard(ask: CountableAsk): boolean {
  return ask.kind === 'work_item_change' && countsAsOpenFactoryAsk(ask);
}

/** Whether an open ask lights the coordinator's own marks: the side bar's
 * Coordinator row, and a notification's landing on the coordinator's chat,
 * where both kinds of card show. */
export function lightsCoordinator(ask: CountableAsk): boolean {
  return isActionableCoordinatorAsk(ask) || isWaitingChangeCard(ask);
}

export function countsAsOpenFactoryAsk(ask: CountableAsk): boolean {
  return (ask.state === undefined || ask.state === 'open') && countedKinds.has(ask.kind) && !ask.coordinator_writing;
}

/** The Dock and the renderer count each open card once, including a coordinator's
 * proposal with any number of changes. Starting a coordinator is a UI action. */
export function countOpenFactoryAsks(asks: Iterable<CountableAsk>): number {
  const ids = new Set<string>();
  for (const ask of asks) {
    if (countsAsOpenFactoryAsk(ask)) ids.add(ask.ask_id);
  }
  return ids.size;
}
