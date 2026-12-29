/*
 * The coordinator's two routes on the sidecar: the read of a Cowork project's
 * coordinator, and its start, which opens the coordinator's next-agent ask and
 * records the go in one write. Desktop main adds the window's proof and the
 * signed-in assertion to the start (src/main/server-token-listener.ts).
 */
import { isResumeNote } from '../../../../shared/factory-resume';
import { authFetch, BASE } from '../../api';
import {
  COORDINATOR_LIFECYCLE_KINDS, type CoordinatorLifecycle, type CoordinatorStartedFrom, COORDINATOR_RUNNING, type ReplaceCheck, type ReplaceHold, FACTORY_COORDINATOR_PATH, FLOW_AGENTS, HOSTED_HARNESSES, PROPOSAL_LAUNCH_MODES, SESSION_STATES, type FactoryCoordinator,
  type FactoryCoordinatorReply, type FactoryCoordinatorSession, type FactoryCoordinatorStart,
  type FactoryCoordinatorStartReceipt, type FactoryCoordinatorStartRequest,
} from '../../../../shared/factory-contract';
import { sharedTranslator } from '../../../lib/i18n';
import { readRefusalObject } from '../../lib/httpRefusal';
import { underBase } from '../contractRoute';
import { readFactoryRoute } from '../factoryRead';
import { MindsHubCostRecordsPending, startRefusal, StartRequestError, StartSignInRequired, type StartRefusal } from '../start/startRequest';

const t = sharedTranslator('factory');

/* The route under BASE, for readFactoryRoute. */
const COORDINATOR_ROUTE = underBase(FACTORY_COORDINATOR_PATH);

/* An answer that doesn't hold the contract's shape. */
export class CoordinatorAnswerUnreadable extends Error {}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function filled(value: unknown): value is string {
  return typeof value === 'string' && value !== '';
}

function isTime(value: unknown): value is string {
  return typeof value === 'string' && Number.isFinite(Date.parse(value));
}

function isOneOf<T extends string>(allowed: readonly T[], value: unknown): value is T {
  return typeof value === 'string' && (allowed as readonly string[]).includes(value);
}

function session(value: unknown): FactoryCoordinatorSession | null {
  if (value === null) return null;
  if (!isRecord(value) || !filled(value.session_id) || !filled(value.name) || !isOneOf(SESSION_STATES, value.state)
    || !isTime(value.launched_at) || !Number.isSafeInteger(value.launch_seq) || (value.launch_seq as number) < 1
    || !isOneOf(HOSTED_HARNESSES, value.harness)
    || (value.launch_mode != null && (value.harness !== 'claude_code' || !isOneOf(PROPOSAL_LAUNCH_MODES, value.launch_mode)))
    || (value.left_stopped !== undefined && typeof value.left_stopped !== 'boolean')) {
    throw new CoordinatorAnswerUnreadable();
  }
  const from = startedFrom(value.started_from);
  return {
    session_id: value.session_id, name: value.name, state: value.state, launched_at: value.launched_at,
    launch_seq: value.launch_seq as number, harness: value.harness,
    ...(value.launch_mode !== undefined && { launch_mode: value.launch_mode }),
    /* An earlier sidecar omits it: it records no Leave it stopped. */
    left_stopped: value.left_stopped === true,
    ...(from && { started_from: from }),
  };
}

/* The note a Replace started the coordinator from. A sidecar that doesn't
   send it started none from a note. */
function startedFrom(value: unknown): CoordinatorStartedFrom | null {
  if (value === undefined || value === null) return null;
  if (!isRecord(value) || !filled(value.page_id) || !Number.isSafeInteger(value.version) || (value.version as number) < 1
    || !filled(value.writer_name) || !isTime(value.written_at)) throw new CoordinatorAnswerUnreadable();
  return { page_id: value.page_id, version: value.version as number, writer_name: value.writer_name, written_at: value.written_at };
}

function check(value: unknown): ReplaceCheck {
  if (!isRecord(value) || !filled(value.code) || !isOneOf(['refusal', 'wait', 'warning'] as const, value.level)
    || (value.detail !== undefined && !isRecord(value.detail))) throw new CoordinatorAnswerUnreadable();
  return { code: value.code, level: value.level, ...(value.detail !== undefined && { detail: value.detail }) };
}

function hold(value: unknown): ReplaceHold | null {
  if (value === undefined) return null;
  if (!isRecord(value) || !filled(value.code) || !(value.go === null || filled(value.go))
    || !(value.reason == null || filled(value.reason)) || !Array.isArray(value.checks)) {
    throw new CoordinatorAnswerUnreadable();
  }
  return { code: value.code, go: value.go, reason: value.reason ?? null, checks: value.checks.map(check) };
}

function lifecycle(value: unknown, coordinator: FactoryCoordinatorSession | null): CoordinatorLifecycle | null {
  if (value == null) return null;
  if (!coordinator || !isRecord(value) || value.session_id !== coordinator.session_id || !filled(value.ask_id)
    || !isOneOf(COORDINATOR_LIFECYCLE_KINDS, value.kind) || !isOneOf(['offer', 'writing', 'starting', 'held'] as const, value.stage)
    || !(value.stopped_at === null || isTime(value.stopped_at)) || !(value.note === null || isResumeNote(value.note))
    || (value.replace_refused !== undefined && !isOneOf(['note_changed', 'note_invalid'] as const, value.replace_refused))) {
    throw new CoordinatorAnswerUnreadable();
  }
  const held = hold(value.hold);
  if ((value.stage === 'held') !== !!held) throw new CoordinatorAnswerUnreadable();
  return { ask_id: value.ask_id, session_id: coordinator.session_id, kind: value.kind, stage: value.stage,
    stopped_at: value.stopped_at, note: value.note, ...(held && { hold: held }),
    ...(value.replace_refused !== undefined && { replace_refused: value.replace_refused }) };
}

function reply(value: unknown): FactoryCoordinatorReply {
  if (!isRecord(value) || !filled(value.id) || !filled(value.sender) || typeof value.subject !== 'string'
    || typeof value.body !== 'string' || !isTime(value.sent_at)) {
    throw new CoordinatorAnswerUnreadable();
  }
  return { id: value.id, sender: value.sender, subject: value.subject, body: value.body, sent_at: value.sent_at };
}

function started(value: unknown): FactoryCoordinatorStart {
  if (!isRecord(value) || !filled(value.ask_id) || !isOneOf(FLOW_AGENTS, value.flow_agent) || !filled(value.work_item_id)
    || typeof value.work_item_title !== 'string' || !isTime(value.started_at)) {
    throw new CoordinatorAnswerUnreadable();
  }
  return {
    ask_id: value.ask_id, flow_agent: value.flow_agent, work_item_id: value.work_item_id,
    work_item_title: value.work_item_title, started_at: value.started_at,
  };
}

/* The answer for `projectId` alone: an answer about another project, or one
   out of shape, throws, so the panel never shows another project's state. */
export function parseCoordinator(body: unknown, projectId: string): FactoryCoordinator {
  if (!isRecord(body) || body.project_id !== projectId || !filled(body.name) || !Array.isArray(body.replies)
    || !Array.isArray(body.started)) {
    throw new CoordinatorAnswerUnreadable();
  }
  const coordinator = session(body.coordinator);
  return {
    ...(body.lifecycle !== undefined && { lifecycle: lifecycle(body.lifecycle, coordinator) }),
    project_id: projectId, name: body.name, coordinator, replies: body.replies.map(reply),
    started: body.started.map(started),
  };
}

/* Reads the project's coordinator. Any status but 200, a 404 included,
   rejects: a sidecar without the route can't start one either. */
export async function readCoordinator(projectId: string, signal: AbortSignal): Promise<FactoryCoordinator> {
  const read = await readFactoryRoute(COORDINATOR_ROUTE + '?project_id=' + encodeURIComponent(projectId), signal);
  if (read.kind !== 'body') throw new CoordinatorAnswerUnreadable();
  return parseCoordinator(read.body, projectId);
}

/* `running` when the project's coordinator already runs, so the start made
   nothing. */
export type CoordinatorStartAnswer =
  | { readonly kind: 'started'; readonly receipt: FactoryCoordinatorStartReceipt }
  | { readonly kind: 'running' };

/* The coordinator's words for a refused start the user can act on, as the
   Start box words its own; any other refusal reads coordinator.startFailed. */
const START_REFUSALS: Partial<Record<StartRefusal, string>> = {
  sign_in: 'startBox.errors.signIn',
  reopen: 'coordinator.reopen',
  project_unavailable: 'startBox.errors.projectUnavailable',
  clone_required: 'startBox.cloneRequired',
};

/* Takes no abort signal: the sidecar may record the go before it answers,
   and the request_id makes a second send of the same body safe, so the
   request runs to its answer even after the panel closes. */
export async function startCoordinator(body: FactoryCoordinatorStartRequest): Promise<CoordinatorStartAnswer> {
  const response = await authFetch(new URL(FACTORY_COORDINATOR_PATH, new URL(BASE, window.location.href)).href, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  if (!response.ok) {
    /* The sidecar names a 409's cause in `reason`, as its other ask
       conflicts do; other refusals carry `detail`. */
    const text = await response.text();
    if (response.status === 409 && readRefusalObject(text)?.reason === COORDINATOR_RUNNING) return { kind: 'running' };
    const refusal = startRefusal(response.status, text);
    if (refusal === 'sign_in') throw new StartSignInRequired();
    if (refusal === 'mindshub_cost_records_pending') throw new MindsHubCostRecordsPending();
    /* A 422 that names its cause in a sentence is the sidecar's check of the
       Project's repositories, which the user fixes before a start can work.
       FastAPI's list of field errors is a body this build never sends. */
    const repositories = refusal === 'invalid_input' && typeof readRefusalObject(text)?.detail === 'string';
    throw new StartRequestError(t(repositories ? 'coordinator.checkRepositories'
      : (refusal && START_REFUSALS[refusal]) || 'coordinator.startFailed'));
  }
  const result: unknown = await response.json();
  if (!isRecord(result) || !filled(result.proposal_ask_id) || !filled(result.name)) throw new CoordinatorAnswerUnreadable();
  return { kind: 'started', receipt: { proposal_ask_id: result.proposal_ask_id, name: result.name } };
}
