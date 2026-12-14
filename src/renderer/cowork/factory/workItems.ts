import { authFetch, BASE } from '../api';
import { parseRefusalBody } from '../lib/httpRefusal';
import { FACTORY_SIGNED_IN_ACCOUNT_REQUIRED, type FlowAgent, type SourceLink, type WorkKind } from '../../../shared/factory-contract';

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
  origin: { page_id: string | null; session_id: string | null; url: string | null; line: number | null } | null;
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
  /* null clears an unfixed kind on a work item no agent has started, as a
     change card's Undo does to restore "no kind". */
  work_kind?: WorkKind | null;
  repositories?: { resource_id: string; base_branch?: string | null }[];
}

export class WorkItemPatchError extends Error {
  constructor(
    readonly status: number,
    readonly code: string | null,
    readonly body: unknown,
    message: string,
  ) {
    super(message);
    this.name = 'WorkItemPatchError';
  }
}

/** A PATCH a later try can fix: one that never got the sidecar's answer, or
    that the sidecar failed to answer. Any other answer, such as a 404 for a
    work item combined into another, comes again on a resend. */
export function patchRetryable(error: unknown): boolean {
  return !(error instanceof WorkItemPatchError) || error.status >= 500;
}

/** Omitted fields keep their values. An empty repository selection clears the list. */
export async function patchWorkItem(id: string, patch: WorkItemPatch): Promise<WorkItem> {
  const response = await authFetch(`${BASE}/factory/work-items/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(patch),
  });
  if (!response.ok) {
    const text = await response.text().catch(() => '');
    const refusal = parseRefusalBody(text);
    const { body, message } = refusal;
    let code = response.headers.get('X-Cowork-Reason') ?? refusal.code;
    if (body && typeof body === 'object' && 'error' in body && typeof body.error === 'string') {
      code ??= body.error;
    }
    if (message === 'work_item_not_found' || message === FACTORY_SIGNED_IN_ACCOUNT_REQUIRED) code ??= message;
    throw new WorkItemPatchError(response.status, code, body, message || code || `HTTP ${response.status}`);
  }
  return response.json();
}
