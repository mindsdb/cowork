import { authFetch, BASE } from '../api';
import { parseRefusalBody } from '../lib/httpRefusal';
import {
  FACTORY_SIGNED_IN_ACCOUNT_REQUIRED, FACTORY_TODOS_PATH, FACTORY_WORK_ITEMS_PATH, factoryWorkItemCommentsPath, isOneOf, TODO_REFUSALS,
  type FlowAgent, type SourceLink, type TodoCapture, type WorkItemComment, type WorkItemOrigin, type WorkKind,
} from '../../../shared/factory-contract';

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
  origin: WorkItemOrigin | null;
  repositories: WorkItemRepository[];
  work_kind: WorkKind | null;
  /* True once the kind can no longer change: a kind the user picked, from the
     moment Start work starts, or with Change on a started work item. An
     agent's pick stays open until the agent after Start work starts. A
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
  mode: 'manual' | 'auto';
  prompts: { text: string; session_id: string; saved_at: string }[];
  combined_into: string | null;
  combined_from: string[];
  snoozed_until: string | null;
  created_at: string;
  updated_at: string;
  outcome?: 'open' | 'accepted' | 'abandoned' | 'merged' | 'combined';
  finished_at?: string | null;
  pending_close?: 'merge' | 'cleanup' | null;
  closed_reason: 'done' | 'dropped' | null;
}

export interface WorkItemPatch {
  title?: string;
  priority?: WorkItem['priority'];
  due?: string | null;
  work_kind?: WorkKind;
  repositories?: { resource_id: string; base_branch?: string | null }[];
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

async function refusal(response: Response, Kind: typeof WorkItemRequestError): Promise<WorkItemRequestError> {
  const text = await response.text().catch(() => '');
  const parsed = parseRefusalBody(text);
  const { body, message } = parsed;
  let code = response.headers.get('X-Cowork-Reason') ?? parsed.code;
  if (body && typeof body === 'object' && 'error' in body && typeof body.error === 'string') {
    code ??= body.error;
  }
  if (message === 'work_item_not_found' || message === FACTORY_SIGNED_IN_ACCOUNT_REQUIRED || isOneOf(TODO_REFUSALS, message)) {
    code ??= message;
  }
  return new Kind(response.status, code, body, message || code || `HTTP ${response.status}`);
}

async function send<T>(path: string, init: RequestInit, Kind: typeof WorkItemRequestError = WorkItemRequestError): Promise<T> {
  const response = await authFetch(BASE + path.slice('/api/v1'.length), {
    ...init,
    headers: init.body === undefined ? init.headers : { 'Content-Type': 'application/json', ...init.headers },
  });
  if (!response.ok) throw await refusal(response, Kind);
  return (response.status === 204 ? undefined : await response.json()) as T;
}

const itemPath = (id: string) => `${FACTORY_WORK_ITEMS_PATH}/${encodeURIComponent(id)}`;

/** Omitted fields keep their values. An empty repository selection clears the list. */
export function patchWorkItem(id: string, patch: WorkItemPatch): Promise<WorkItem> {
  return send(itemPath(id), { method: 'PATCH', body: JSON.stringify(patch) }, WorkItemPatchError);
}

/** Capture's Add: a Draft to-do with no agent, its quote in its note. */
export function captureTodo(capture: TodoCapture): Promise<WorkItem> {
  return send(FACTORY_TODOS_PATH, { method: 'POST', body: JSON.stringify(capture) });
}

/** The Undo on Capture's toast. The sidecar refuses with `not_removable`
    once the to-do has an agent, a comment or an edited note. */
export function deleteTodo(id: string): Promise<void> {
  return send(itemPath(id), { method: 'DELETE' });
}

export async function workItemComments(id: string, signal?: AbortSignal): Promise<WorkItemComment[]> {
  const body = await send<{ comments: WorkItemComment[] }>(factoryWorkItemCommentsPath(id), { method: 'GET', signal });
  return body.comments;
}

/** Only a to-do takes a comment here; a work item's comments are its sends. */
export function addWorkItemComment(id: string, text: string): Promise<WorkItemComment> {
  return send(factoryWorkItemCommentsPath(id), { method: 'POST', body: JSON.stringify({ body: text }) });
}
