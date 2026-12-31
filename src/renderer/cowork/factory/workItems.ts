import { authFetch, BASE } from '../api';
import { parseRefusalBody } from '../lib/httpRefusal';
import {
  FACTORY_ASSERTION_REQUIRED, FACTORY_INBOX_IN_VIEW_PATH, FACTORY_SIGNED_IN_ACCOUNT_REQUIRED, FACTORY_TODOS_PATH, FACTORY_WORK_ITEM_READ_PATH, FACTORY_WORK_ITEM_SNOOZE_PATH,
  FACTORY_WORK_ITEM_COMMENTS_PATH, FACTORY_WORK_ITEMS_PATH, isOneOf, isWorkItemSnoozeRefusal, TODO_REFUSALS, type FlowAgent, type InboxInViewReport,
  type SourceLink, type TodoCapture, type WorkItemComment, type WorkItemMode, type SnapshotWorkItemOrigin, type WorkItemReadRequest,
  type WorkItemSnoozeRequest, type WorkKind,
  WORK_ITEM_LINEAR_TICKET_PATH, LINEAR_TICKET_REFUSALS, type TicketPreview, type CreateTicket, type TicketCreated,
  WORK_ITEM_FINDINGS_SYNC_PATH, WORK_ITEM_FINDINGS_RESOLVE_PATH, WORK_ITEM_FINDINGS_RETRY_PATH,
  type FindingsSyncConsent, type FindingsSyncResolution, type FindingsSyncState,
} from '../../../shared/factory-contract';
import { underBase, type ContractPath } from './contractRoute';
import { parseLinearWrite } from './inbox/inboxModel';
import { MalformedBody, record, text } from './health/parseHelpers';

export type { WorkKind };

export interface WorkItemRepository {
  resource_id: string;
  repo: string;
  base_branch: string;
  branch_created_at: string | null;
  /** The key of the repository's facts tier, such as
      "github.com/mindsdb/cowork-server", which an outside edit of those facts
      names as its `memory_change.repo`. cowork-server derives both from
      repository_key in cowork/factory/repository_memory.py, which lowercases
      them. Null when the Project no longer holds the repository or its
      remote names no tier. */
  tier_key: string | null;
}

export interface WorkItemPart {
  label: string;
  behavior: string;
  repository_ids: string[];
  low_hours: number;
  high_hours: number;
  session_id: string | null;
  branch: string | null;
  ticket_ref: string | null;
  state: 'proposed' | 'running' | 'done' | 'failed' | 'merged' | 'dropped';
  agent_step: string | null;
  /* Why a failed part stopped, in one line, such as "2 tests fail on a 503";
     null on every other part. */
  failure: string | null;
}

export interface WorkItem {
  id: string;
  item_type: 'work_item' | 'todo';
  title: string;
  state: 'draft' | 'in_progress' | 'done' | 'dropped' | 'combined';
  flow_step: FlowAgent | null;
  agent_step: string | null;
  project_id: string;
  sources: SourceLink[];
  /** The choice remains in Activity after a later ticket is linked. */
  no_ticket_at?: string | null;
  no_ticket_by?: string | null;
  origin: SnapshotWorkItemOrigin | null;
  repositories: WorkItemRepository[];
  work_kind: WorkKind | null;
  /* True once the kind can no longer change: a kind the user picked, from the
     moment Plan starts, or with Change on a started work item. An
     agent's pick stays open until the agent after Plan starts. A
     sidecar that predates the field sends none. */
  work_kind_fixed?: boolean;
  owner_user_id: string;
  session_ids: string[];
  parts_requested: number | null;
  parts: WorkItemPart[];
  branch: string | null;
  prs: {
    repo: string;
    number: number;
    branch: string;
    session_id: string;
    linked_by: 'branch' | 'user';
    merge_after: string[];
    state: 'draft' | 'open' | 'merged' | 'closed';
    ci: 'pending' | 'passing' | 'failing' | 'none';
  }[];
  priority: 0 | 1 | 2 | 3 | 4;
  due: string | null;
  notes_page_id: string | null;
  /** The shared findings page. Older sidecars omit this field. */
  findings_page_id?: string | null;
  mode: WorkItemMode;
  prompts: { text: string; session_id: string; saved_at: string }[];
  combined_into: string | null;
  combined_from: string[];
  snoozed_until: string | null;
  created_at: string;
  updated_at: string;
  outcome?: 'open' | 'accepted' | 'abandoned' | 'merged' | 'combined';
  finished_at?: string | null;
  /** Snapshot of working hours at Close and the first estimate's upper bound. */
  took_hours?: number | null;
  first_estimate_high_hours?: number | null;
  pending_close?: 'merge' | 'cleanup' | null;
  closed_reason: 'done' | 'dropped' | null;
  /* While it is dropped, the open state its Reopen gives back. A sidecar
     that predates the field sends none. */
  dropped_from?: 'draft' | 'in_progress' | null;
}

/* A work item without its repositories, which a Factory state read sends
   only while a view follows them (followPart): what a view takes that draws
   no repository, so a snapshot's row fits it as it comes. */
export type WorkItemWithoutRepositories = Omit<WorkItem, 'repositories'>;

export interface WorkItemPatch {
  title?: string;
  priority?: WorkItem['priority'];
  due?: string | null;
  /* null clears an unfixed kind on a work item no agent has started, as a
     change card's Undo does to restore "no kind". */
  work_kind?: WorkKind | null;
  repositories?: { resource_id: string; base_branch?: string | null }[];
  /* The work item page's Manual / Auto switch. Auto answers only the asks
     that open after the switch. */
  mode?: WorkItemMode;
}

/** A refused work item request: its HTTP status, the sidecar's reason code
    when it gave one, and the parsed body. */
export class WorkItemRequestError extends Error {
  constructor(
    readonly status: number,
    readonly code: string | null,
    readonly body: unknown,
    message: string,
  ) {
    super(message);
    this.name = 'WorkItemRequestError';
  }
}

export class WorkItemPatchError extends WorkItemRequestError {
  override name = 'WorkItemPatchError';
}

/* Statuses a later try can get past: a timeout, a throttle, and a 401,
   which the sidecar answers while the window's request lacks the signed-in
   account desktop main adds once it names one. Any other refusal, such as a
   404 or a 409, answers a resend the same way, while a request that got no
   answer and a server error are worth another try. Whether Factory is
   signed out is main's to say (useFactoryAccount), not a 401's. */
const RETRYABLE_REFUSALS: ReadonlySet<number> = new Set([401, 408, 429]);

/** Whether a later try of a failed work item request can succeed, so its line offers Retry. */
export function retryable(cause: unknown): boolean {
  return !(cause instanceof WorkItemRequestError) || cause.status >= 500 || RETRYABLE_REFUSALS.has(cause.status);
}

/* The refusal a work item request answered, with the sidecar's code when it names one. */
async function refusal(response: Response, Kind: typeof WorkItemRequestError): Promise<WorkItemRequestError> {
  const text = await response.text().catch(() => '');
  const parsed = parseRefusalBody(text);
  const { body, message } = parsed;
  let code = response.headers.get('X-Cowork-Reason') ?? parsed.code;
  if (body && typeof body === 'object' && 'error' in body && typeof body.error === 'string') {
    code ??= body.error;
  }
  if (message === 'work_item_not_found' || message === FACTORY_SIGNED_IN_ACCOUNT_REQUIRED || message === FACTORY_ASSERTION_REQUIRED
    || Object.hasOwn(LINEAR_TICKET_REFUSALS, message)
    || isOneOf(TODO_REFUSALS, message)
    || isWorkItemSnoozeRefusal(message)) {
    code ??= message;
  }
  return new Kind(response.status, code, body, message || code || `HTTP ${response.status}`);
}

/* Sends one of the window's work item requests to a route under BASE, as
   JSON when it has a body, and throws its refusal. A 204 answers undefined. */
async function send<T>(route: string, init: RequestInit, Kind: typeof WorkItemRequestError = WorkItemRequestError): Promise<T> {
  const response = await authFetch(BASE + route, {
    ...init,
    headers: init.body === undefined ? init.headers : { 'Content-Type': 'application/json', ...init.headers },
  });
  if (!response.ok) throw await refusal(response, Kind);
  return (response.status === 204 ? undefined : await response.json()) as T;
}

const itemPath = (id: string) => `${underBase(FACTORY_WORK_ITEMS_PATH)}/${encodeURIComponent(id)}`;

/** One work item's route under BASE, such as FACTORY_WORK_ITEM_READ_PATH or
    WORK_ITEM_EVENTS_PATH, with its `{work_item_id}` filled as one encoded
    path segment. */
export function workItemPath(contractPath: ContractPath<`factory/work-items/{work_item_id}/${string}`>, id: string): string {
  return underBase(contractPath).replace('{work_item_id}', encodeURIComponent(id));
}

export async function readTicketPreview(id: string, signal: AbortSignal): Promise<TicketPreview> {
  const body = record(await send<unknown>(workItemPath(WORK_ITEM_LINEAR_TICKET_PATH, id), { method: 'GET', signal }));
  const card = parseLinearWrite(body.card);
  if (card?.kind !== 'ticket' || card.published || !card.team.trim()) throw new MalformedBody();
  return { card, connection: text(body.connection), revision: text(body.revision) };
}

export async function createWorkItemTicket(id: string, ticket: CreateTicket): Promise<TicketCreated> {
  const body = record(await send<unknown>(workItemPath(WORK_ITEM_LINEAR_TICKET_PATH, id), { method: 'POST', body: JSON.stringify(ticket) }));
  const source = record(body.source);
  if (source.provider !== 'linear' || typeof body.findings_sync_started !== 'boolean') throw new MalformedBody();
  return { source: { provider: 'linear', ref: text(source.ref), url: text(source.url) }, findings_sync_started: body.findings_sync_started };
}

export function readFindingsSync(id: string, signal?: AbortSignal): Promise<FindingsSyncState> {
  return send(workItemPath(WORK_ITEM_FINDINGS_SYNC_PATH, id), { method: 'GET', signal });
}

export function setFindingsSyncConsent(id: string, consent: FindingsSyncConsent): Promise<FindingsSyncState> {
  return send(workItemPath(WORK_ITEM_FINDINGS_SYNC_PATH, id), { method: 'PUT', body: JSON.stringify(consent) });
}

export function retryFindingsSync(id: string): Promise<FindingsSyncState> {
  return send(workItemPath(WORK_ITEM_FINDINGS_RETRY_PATH, id), { method: 'POST' });
}

export function resolveFindingsSync(id: string, resolution: FindingsSyncResolution): Promise<FindingsSyncState> {
  return send(workItemPath(WORK_ITEM_FINDINGS_RESOLVE_PATH, id), { method: 'POST', body: JSON.stringify(resolution) });
}

/** Omitted fields keep their values. An empty repository selection clears the list. */
export function patchWorkItem(id: string, patch: WorkItemPatch): Promise<WorkItem> {
  return send(itemPath(id), { method: 'PATCH', body: JSON.stringify(patch) }, WorkItemPatchError);
}

/** Moves the work item's Inbox entry's read point to `throughSeq`, which clears its New mark at or below it. */
export async function markWorkItemRead(id: string, throughSeq: number): Promise<void> {
  const body: WorkItemReadRequest = { through_seq: throughSeq };
  await send(workItemPath(FACTORY_WORK_ITEM_READ_PATH, id), { method: 'POST', body: JSON.stringify(body) }, WorkItemPatchError);
}

/** Tells the sidecar which agents' pages the user has in view, so their events don't mark the Inbox New. */
export async function reportAgentsInView(sessionIds: readonly string[]): Promise<void> {
  const body: InboxInViewReport = { session_ids: sessionIds };
  await send(underBase(FACTORY_INBOX_IN_VIEW_PATH), { method: 'PUT', body: JSON.stringify(body) }, WorkItemPatchError);
}

/** Reminds the user about the work item at `until`, an ISO 8601 time with an offset; null clears the reminder. */
export function snoozeWorkItem(id: string, until: string | null): Promise<WorkItem> {
  const body: WorkItemSnoozeRequest = { until };
  return send(workItemPath(FACTORY_WORK_ITEM_SNOOZE_PATH, id), { method: 'PUT', body: JSON.stringify(body) }, WorkItemPatchError);
}

/** Capture's Add: a Draft to-do with no agent, its quote in its note. */
export function captureTodo(capture: TodoCapture): Promise<WorkItem> {
  return send(underBase(FACTORY_TODOS_PATH), { method: 'POST', body: JSON.stringify(capture) });
}

/** The Undo on Capture's toast. The sidecar refuses with `not_removable`
    once the to-do has an agent, a comment or an edited note. */
export function deleteTodo(id: string): Promise<void> {
  return send(itemPath(id), { method: 'DELETE' });
}

/* One comment as cowork-server's WorkItemComment model answers it: its IDs,
   a body that is never empty, and a time that parses. Anything else throws
   MalformedBody. */
function commentOf(value: unknown): WorkItemComment {
  const row = record(value);
  const createdAt = text(row.created_at);
  if (!Number.isFinite(Date.parse(createdAt))) throw new MalformedBody();
  return { id: text(row.id), work_item_id: text(row.work_item_id), body: text(row.body), created_at: createdAt };
}

/** The work item's comments, oldest first, checked against cowork-server's
    WorkItemComments model: a body that doesn't match throws MalformedBody. */
export async function workItemComments(id: string, signal?: AbortSignal): Promise<WorkItemComment[]> {
  const body = record(await send<unknown>(workItemPath(FACTORY_WORK_ITEM_COMMENTS_PATH, id), { method: 'GET', signal }));
  if (!Array.isArray(body.comments)) throw new MalformedBody();
  return body.comments.map(commentOf);
}

/** Only a to-do takes a comment here; a work item's comments are its sends. */
export function addWorkItemComment(id: string, text: string): Promise<WorkItemComment> {
  return send(workItemPath(FACTORY_WORK_ITEM_COMMENTS_PATH, id), { method: 'POST', body: JSON.stringify({ body: text }) });
}
