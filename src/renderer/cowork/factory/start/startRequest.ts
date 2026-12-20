import { authFetch } from '../../api';
import { factoryRouteUrl } from '../factoryRead';
import {
  FACTORY_ASSERTION_REQUIRED, FACTORY_SIGNED_IN_ACCOUNT_REQUIRED, FACTORY_START_PREFILL_PATH, FACTORY_WORK_ITEMS_PATH, NO_COORDINATOR, PR_FIX_REFUSALS, START_MODE_CHANGED,
  START_REFUSALS as UPDATE_PAGE_REFUSALS, TODO_NOTE_REFUSALS,
  type FactoryStartAnswer, type FactoryStartPick, type FactoryStartReceipt, type FactoryStartRequest, type MemoryLevel, type PrFixRefusal, type StartHarness, type StartOwnPicks,
  type StartPrefill, type StartRefusal as UpdatePageRefusal, type TodoNoteRefusal, type TodoRefusal, type WorkKind,
} from '../../../../shared/factory-contract';
import { sharedTranslator } from '../../../lib/i18n';
import { parseRefusalBody } from '../../lib/httpRefusal';
import { validStartPrefill, type ResolvedStartPrefill } from './firstStart';
import { showStartedRows } from './startedRows';
import { parseStartedRows } from '../inbox/inboxModel';
import { diagnostic } from '../../../../shared/diagnostics';

const LOGGER = 'renderer.factory';

const t = sharedTranslator('factory');

export class StartRequestError extends Error {}

/* The refusals of the to-do a Start request names as `work_item_id`, each of
   which a retry with it repeats: the to-do already started or closed, it is
   gone (`todo_gone`, the sidecar's 404 `work_item_not_found`), or the sidecar
   can't save the Start text as its note. */
export type TodoStartRefusal = Extract<TodoRefusal, 'not_a_draft_todo'> | 'todo_gone' | TodoNoteRefusal;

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

/* The sidecar refused a Start that asks for no go, since the project has no
   coordinator session at all to prepare the work item, and made nothing. The
   Start box sends the Start again without the wait, as when the coordinator
   can't start. */
export class NoCoordinatorRefused extends StartCreateRefused {
  constructor(project: string) { super(t('startBox.coordinator.missed', { project })); }
}

/* The sidecar refused a Start that sent the mode its Mode pill showed
   (`shown_mode`), since the work item would start in another mode, as after a
   pick in another Start box of the project (START_MODE_CHANGED). The sidecar
   made nothing. The Start box reads the project's mode again, and the next
   click sends the mode the pill shows then. */
export class StartModeChanged extends StartCreateRefused {
  constructor() { super(t('startBox.errors.modeChanged')); }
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
  /** The to-do's note version the draft's text was read from. */
  noteBaseVersion?: number;
  /** The project's coordinator prepares the new work item, so the sidecar
   *  opens Start work's card with no go. */
  coordinatorPrepares?: boolean;
  /** Which of `pick`'s picks the user made, which Start work's card keeps. */
  ownPicks?: StartOwnPicks;
}

/** The body a draft's Start sends, with a new request id. It carries
    `update_page_id` only for a page's grant, and `work_item_id` only for a
    to-do's Start, which turns that to-do into the work item in place, with
    the note version the draft read as `note_base_version`. It carries
    `coordinator_prepares` only when the project's coordinator prepares the
    work item, and `own_picks` only beside it, since any other Start launches
    `pick` itself. */
export function startRequestBody(draft: StartDraftRequest): FactoryStartRequest {
  return {
    request_id: crypto.randomUUID(), project_id: draft.projectId, text: draft.text, work_kind: draft.kind,
    pick: draft.pick, opening: draft.opening, memory_level: draft.memoryLevel,
    ...(draft.coordinatorPrepares && { coordinator_prepares: true, ...(draft.ownPicks && { own_picks: draft.ownPicks }) }),
    ...(draft.updatePageId !== undefined && { update_page_id: draft.updatePageId }),
    ...(draft.workItemId !== undefined && { work_item_id: draft.workItemId }),
    ...(draft.workItemId !== undefined && draft.noteBaseVersion !== undefined && { note_base_version: draft.noteBaseVersion }),
  };
}

/** The same Start as `request` with no wait for the coordinator: a new
    request id, so the sidecar takes it as a new click, and the go recorded. */
export function withoutPreparing(request: FactoryStartRequest): FactoryStartRequest {
  const { coordinator_prepares: _prepares, own_picks: _own, ...rest } = request;
  return { ...rest, request_id: crypto.randomUUID() };
}

/* With no kind, cowork-server's `resolve_start_prefill` skips the
   kind-of-work table and answers the project's or the user's default, else
   the pick it recommends for the harness, else the harness's own defaults.
   With no project, as Settings reads it, it skips the project's too. */
export async function readStartPrefill(projectId: string | null, kind: WorkKind | null, signal: AbortSignal, harness?: StartHarness): Promise<ResolvedStartPrefill> {
  const url = factoryRouteUrl(FACTORY_START_PREFILL_PATH);
  if (projectId) url.searchParams.set('project_id', projectId);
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
   refusal of the PR. `todoStart` says the request named a to-do, so a 404
   `work_item_not_found` is that to-do's, and a 409 naming a note save code is
   its note's. The sidecar's 401s about Factory's account,
   FACTORY_ASSERTION_REQUIRED and FACTORY_SIGNED_IN_ACCOUNT_REQUIRED, are no
   refusal the user acts on: desktop main says whether Factory is signed out
   (useFactoryAccount), and Start is off then, so such a 401 is a failed
   start the user tries again. */
export type StartRefusal =
  | 'request_conflict' | 'sign_in' | 'reopen' | 'project_unavailable' | 'clone_required' | 'invalid_input'
  | 'mindshub_cost_records_pending' | typeof NO_COORDINATOR | typeof START_MODE_CHANGED | UpdatePageRefusal | TodoStartRefusal | PrFixRefusal;

export function startRefusal(status: number, text: string, todoStart = false): StartRefusal | null {
  const { code, message, body } = parseRefusalBody(text);
  const reason = code || (body && typeof body === 'object' && 'reason' in body ? body.reason : message);
  if (todoStart && status === 404 && reason === 'work_item_not_found') return 'todo_gone';
  const noteRefusal = TODO_NOTE_REFUSALS.find(code => code === reason);
  if (todoStart && status === 409 && noteRefusal) return noteRefusal;
  if (status === 409 && reason === 'mindshub_cost_records_pending') return reason;
  if (status === 409 && reason === NO_COORDINATOR) return NO_COORDINATOR;
  if (status === 409 && reason === START_MODE_CHANGED) return START_MODE_CHANGED;
  const prRefusal = PR_FIX_REFUSALS.find(code => code === reason);
  if (status === 409 && prRefusal) return prRefusal;
  if (reason === 'start_request_conflict') return 'request_conflict';
  if (reason === 'not_a_draft_todo') return reason;
  if (status === 401 && reason !== FACTORY_ASSERTION_REQUIRED && reason !== FACTORY_SIGNED_IN_ACCOUNT_REQUIRED) return 'sign_in';
  if (status === 403) return 'reopen';
  if (reason === 'project_not_found') return 'project_unavailable';
  const pageRefusal = UPDATE_PAGE_REFUSALS.find(code => code === reason);
  if (status === 422 && pageRefusal) return pageRefusal;
  if (status === 422) return message === 'Clone this repository to start an agent on it.' ? 'clone_required' : 'invalid_input';
  return null;
}

const CREATE_REFUSALS: Record<StartRefusal, string> = {
  mindshub_cost_records_pending: 'mindsHubLaunch.costPending',
  no_coordinator: 'startBox.coordinator.missed',
  mode_changed: 'startBox.errors.modeChanged',
  request_conflict: 'startBox.errors.existingItem',
  sign_in: 'startBox.errors.signIn',
  reopen: 'startBox.errors.reopen',
  project_unavailable: 'startBox.errors.projectUnavailable',
  clone_required: 'startBox.cloneRequired',
  invalid_input: 'startBox.errors.invalidInput',
  update_page_not_found: 'startBox.errors.updatePageNotFound',
  update_page_not_in_text: 'startBox.errors.updatePageNotInText',
  not_a_draft_todo: 'startBox.errors.notADraftTodo',
  todo_gone: 'startBox.errors.todoGone',
  page_file_link: 'startBox.todoNoteRefusals.page_file_link',
  page_file_unreadable: 'startBox.todoNoteRefusals.page_file_unreadable',
  page_file_not_text: 'startBox.todoNoteRefusals.page_file_not_text',
  page_file_too_large: 'startBox.todoNoteRefusals.page_file_too_large',
  invalid_argument: 'startBox.todoNoteRefusals.invalid_argument',
  pr_link_missing: 'startBox.prFixRefusals.pr_link_missing',
  pr_out_of_project: 'startBox.prFixRefusals.pr_out_of_project',
  pr_unreadable: 'startBox.prFixRefusals.pr_unreadable',
  pr_not_open: 'startBox.prFixRefusals.pr_not_open',
  pr_head_in_fork: 'startBox.prFixRefusals.pr_head_in_fork',
  pr_not_yours: 'startBox.prFixRefusals.pr_not_yours',
};

const TODO_START_REFUSALS: readonly TodoStartRefusal[] = ['not_a_draft_todo', 'todo_gone', ...TODO_NOTE_REFUSALS];

/* `project` is the Project's name, which some refusals of a Fix my PR name.
   `todoStart` says the request named a to-do as `work_item_id`. */
function createRefusal(status: number, text: string, project: string, todoStart: boolean): StartRequestError {
  const refusal = startRefusal(status, text, todoStart);
  if (refusal === 'sign_in') return new StartSignInRequired();
  if (refusal === 'mindshub_cost_records_pending') return new MindsHubCostRecordsPending();
  if (refusal === NO_COORDINATOR) return new NoCoordinatorRefused(project);
  if (refusal === START_MODE_CHANGED) return new StartModeChanged();
  if (!refusal) return new StartRequestError(t('startBox.createFailed'));
  if (refusal === 'request_conflict') return new StartRequestError(t(CREATE_REFUSALS[refusal]));
  const prRefusal = PR_FIX_REFUSALS.find(code => code === refusal);
  if (prRefusal) return new PrFixRefused(t(CREATE_REFUSALS[prRefusal], { project }), prRefusal);
  const heldRefusal = TODO_START_REFUSALS.find(code => code === refusal) ?? UPDATE_PAGE_REFUSALS.find(code => code === refusal) ?? null;
  return new StartCreateRefused(t(CREATE_REFUSALS[refusal], { project }), heldRefusal);
}

export async function createStartWorkItem(body: FactoryStartRequest, signal: AbortSignal, project: string): Promise<FactoryStartReceipt> {
  const response = await authFetch(factoryRouteUrl(FACTORY_WORK_ITEMS_PATH).href, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal,
  });
  if (!response.ok) throw createRefusal(response.status, await response.text(), project, body.work_item_id !== undefined);
  const result: Partial<FactoryStartAnswer> | null = await response.json().catch(() => null);
  if (!result || typeof result.id !== 'string' || !result.id
    || typeof result.proposal_ask_id !== 'string' || !result.proposal_ask_id
    || typeof result.last_seq !== 'number' || !Number.isSafeInteger(result.last_seq) || result.last_seq < 0) throw new StartRequestError(t('startBox.createFailed'));
  /* An older sidecar's answer brings no row, a sidecar that couldn't read the
     row sends null, and a row this window can't read waits for the next read
     of the state: the work item exists either way. */
  if (result.started != null) {
    try {
      showStartedRows(parseStartedRows(result.started));
    } catch (error) {
      diagnostic(LOGGER, 'WARNING', 'factory_start_rows_unread', error);
    }
  }
  return { id: result.id, proposal_ask_id: result.proposal_ask_id, last_seq: result.last_seq };
}
