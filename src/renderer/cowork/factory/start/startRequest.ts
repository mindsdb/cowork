import { authFetch } from '../../api';
import { factoryRouteUrl } from '../factoryRead';
import {
  FACTORY_START_PREFILL_PATH, FACTORY_WORK_ITEMS_PATH, PR_FIX_REFUSALS, START_REFUSALS as UPDATE_PAGE_REFUSALS, type FactoryStartPick,
  type FactoryStartReceipt, type FactoryStartRequest, type MemoryLevel, type PrFixRefusal, type StartHarness, type StartPrefill,
  type StartRefusal as UpdatePageRefusal, type TodoRefusal, type WorkKind,
} from '../../../../shared/factory-contract';
import { sharedTranslator } from '../../../lib/i18n';
import { parseRefusalBody } from '../../lib/httpRefusal';
import { validStartPrefill, type ResolvedStartPrefill } from './firstStart';

const t = sharedTranslator('factory');

export class StartRequestError extends Error {}

/* The refusal of the to-do a Start request names as `work_item_id`: it
   already started, or it closed, so a retry with it repeats the refusal. */
type TodoStartRefusal = Extract<TodoRefusal, 'not_a_draft_todo'>;

/* The sidecar refused the Start request, so nothing was made. `refusal` names
   a refusal of the request's `update_page_id` or `work_item_id`, which a retry
   with the same page or to-do repeats. */
export class StartCreateRefused extends StartRequestError {
  constructor(message: string, readonly refusal: UpdatePageRefusal | TodoStartRefusal | null = null) {
    super(message);
  }
}

export class StartSignInRequired extends StartCreateRefused {
  constructor() { super(t('startBox.errors.signIn')); }
}

export class MindsHubCostRecordsPending extends StartCreateRefused {
  constructor() { super(t('mindsHubLaunch.costPending')); }
}

/* The sidecar refused a Fix my PR because of the pasted PR. The Start box
   shows it under the box and keeps Start off until the draft changes. */
export class PrFixRefused extends StartCreateRefused {
  constructor(message: string, readonly reason: PrFixRefusal) { super(message); }
}

/** A Start box draft's request. */
export interface StartDraftRequest {
  projectId: string;
  text: string;
  /** Null when the user picked no kind. */
  kind: WorkKind | null;
  pick: FactoryStartPick;
  opening: StartPrefill | null;
  memoryLevel: MemoryLevel | null;
  /** The page an "Update it with an agent" draft still names. */
  updatePageId?: string;
  /** The Draft to-do whose Start opened the draft. */
  workItemId?: string;
}

/** The body a draft's Start sends, with a new request id. It carries
    `update_page_id` only for a page's grant, and `work_item_id` only for a
    to-do's Start, which turns that to-do into the work item in place. */
export function startRequestBody(draft: StartDraftRequest): FactoryStartRequest {
  return {
    request_id: crypto.randomUUID(), project_id: draft.projectId, text: draft.text, work_kind: draft.kind,
    pick: draft.pick, opening: draft.opening, memory_level: draft.memoryLevel,
    ...(draft.updatePageId !== undefined && { update_page_id: draft.updatePageId }),
    ...(draft.workItemId !== undefined && { work_item_id: draft.workItemId }),
  };
}

/* With no kind, cowork-server's `resolve_start_prefill` skips the
   kind-of-work table and answers the project's, the user's or the harness's
   defaults. */
export async function readStartPrefill(projectId: string, kind: WorkKind | null, signal: AbortSignal, harness?: StartHarness): Promise<ResolvedStartPrefill> {
  const url = factoryRouteUrl(FACTORY_START_PREFILL_PATH);
  url.searchParams.set('project_id', projectId);
  if (kind) url.searchParams.set('work_kind', kind);
  if (harness) url.searchParams.set('harness', harness);
  const response = await authFetch(url.href, { signal });
  if (!response.ok) throw new StartRequestError(t('startBox.prefillUnavailable'));
  const opening = await response.json();
  if (!validStartPrefill(opening) || (harness && opening.prefill.harness !== harness)) {
    throw new StartRequestError(t('startBox.prefillUnavailable'));
  }
  return opening;
}

/* A refused start the user can act on, read from the sidecar's status and
   body. The Start box and the coordinator's start each put it in their own
   words. Only the Start box sends `update_page_id` and `work_item_id`, so
   only it gets a refusal of that page or to-do, and only its Fix my PR gets a
   refusal of the PR. */
export type StartRefusal =
  | 'request_conflict' | 'sign_in' | 'reopen' | 'project_unavailable' | 'clone_required' | 'invalid_input'
  | 'mindshub_cost_records_pending' | UpdatePageRefusal | TodoStartRefusal | PrFixRefusal;

export function startRefusal(status: number, text: string): StartRefusal | null {
  const { code, message, body } = parseRefusalBody(text);
  const reason = code || (body && typeof body === 'object' && 'reason' in body ? body.reason : message);
  if (status === 409 && reason === 'mindshub_cost_records_pending') return reason;
  const prRefusal = PR_FIX_REFUSALS.find(code => code === reason);
  if (status === 409 && prRefusal) return prRefusal;
  if (reason === 'start_request_conflict') return 'request_conflict';
  if (reason === 'not_a_draft_todo') return reason;
  if (status === 401) return 'sign_in';
  if (status === 403) return 'reopen';
  if (reason === 'project_not_found') return 'project_unavailable';
  const pageRefusal = UPDATE_PAGE_REFUSALS.find(code => code === reason);
  if (status === 422 && pageRefusal) return pageRefusal;
  if (status === 422) return message === 'Clone this repository to start an agent on it.' ? 'clone_required' : 'invalid_input';
  return null;
}

const CREATE_REFUSALS: Record<StartRefusal, string> = {
  mindshub_cost_records_pending: 'mindsHubLaunch.costPending',
  request_conflict: 'startBox.errors.existingItem',
  sign_in: 'startBox.errors.signIn',
  reopen: 'startBox.errors.reopen',
  project_unavailable: 'startBox.errors.projectUnavailable',
  clone_required: 'startBox.cloneRequired',
  invalid_input: 'startBox.errors.invalidInput',
  update_page_not_found: 'startBox.errors.updatePageNotFound',
  update_page_not_in_text: 'startBox.errors.updatePageNotInText',
  not_a_draft_todo: 'startBox.errors.notADraftTodo',
  pr_link_missing: 'startBox.prFixRefusals.pr_link_missing',
  pr_out_of_project: 'startBox.prFixRefusals.pr_out_of_project',
  pr_unreadable: 'startBox.prFixRefusals.pr_unreadable',
  pr_not_open: 'startBox.prFixRefusals.pr_not_open',
  pr_head_in_fork: 'startBox.prFixRefusals.pr_head_in_fork',
  pr_not_yours: 'startBox.prFixRefusals.pr_not_yours',
};

/* `project` is the Project's name, which some refusals of a Fix my PR name. */
function createRefusal(status: number, text: string, project: string): StartRequestError {
  const refusal = startRefusal(status, text);
  if (refusal === 'sign_in') return new StartSignInRequired();
  if (refusal === 'mindshub_cost_records_pending') return new MindsHubCostRecordsPending();
  if (!refusal) return new StartRequestError(t('startBox.createFailed'));
  if (refusal === 'request_conflict') return new StartRequestError(t(CREATE_REFUSALS[refusal]));
  const prRefusal = PR_FIX_REFUSALS.find(code => code === refusal);
  if (prRefusal) return new PrFixRefused(t(CREATE_REFUSALS[prRefusal], { project }), prRefusal);
  const heldRefusal = refusal === 'not_a_draft_todo' ? refusal : UPDATE_PAGE_REFUSALS.find(code => code === refusal) ?? null;
  return new StartCreateRefused(t(CREATE_REFUSALS[refusal], { project }), heldRefusal);
}

export async function createStartWorkItem(body: FactoryStartRequest, signal: AbortSignal, project: string): Promise<FactoryStartReceipt> {
  const response = await authFetch(factoryRouteUrl(FACTORY_WORK_ITEMS_PATH).href, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal,
  });
  if (!response.ok) throw createRefusal(response.status, await response.text(), project);
  const result = await response.json().catch(() => null);
  if (!result || typeof result.id !== 'string' || !result.id
    || typeof result.proposal_ask_id !== 'string' || !result.proposal_ask_id) throw new StartRequestError(t('startBox.createFailed'));
  return { id: result.id, proposal_ask_id: result.proposal_ask_id };
}
