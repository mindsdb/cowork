/*
 * Desktop main's calls to the sidecar's factory worktree routes. The hosted
 * launcher prepares at the go and releases when the process exits.
 *
 * - prepareFactoryWorktrees: at an agent's go, before the launch spawns it.
 *   Code-writing agents claim the work item's branch folder in each selected
 *   repository. The sidecar returns the branch's uncommitted filenames and
 *   assigns this agent's named ports. Other roles retain their private or
 *   detached folders. A Project with no repository answers its own folder.
 * - restoreFactoryWorktrees: reopen at the session's recorded paths. The
 *   sidecar checks who holds a shared branch before allowing a writer back.
 * - releaseFactoryWorktrees: process exit releases this session's claim and
 *   ports. Shared branch folders keep their files for the next agent.
 *   Closing a tab and stopping an agent keep its session.
 *
 * The calls for one session run one at a time, in the order they were made,
 * so a reopen never overlaps the release before it. A release made while the
 * session's prepare or restore runs waits for it first.
 *
 * The module remembers, for each session it prepared or restored in this run,
 * the store the sidecar served then (activeStoreRoot() in server-process.ts),
 * which an organization or account switch changes. It records that store for
 * every call except one whose connection never opened and one the sidecar
 * answered with 404, which says that store holds no such work item or
 * session. A call whose connection broke or whose deadline passed is
 * recorded, since the sidecar may have made the session's worktrees before an
 * organization switch stopped it. A release for a recorded session while the
 * sidecar serves another store sends nothing, answers `skipped: 'other_store'`
 * and keeps the record, so a later release on the session's own store removes
 * its worktrees. A release for a session this run never saw still asks the
 * sidecar, and a store that doesn't hold the session answers `unknown_session`
 * and removes nothing. A release while no sidecar runs, as between a stop and
 * a start, sends nothing, answers `sidecar_unreachable` and keeps the record.
 *
 * The calls go through node:http, as httpsGet() in http-get.ts does, not
 * through fetch: fetch gives up on an answer whose headers take more than 300
 * seconds, and the sidecar answers prepare and restore only once setup ends.
 * Each call opens a connection of its own (agent: false), so none reuses a
 * connection opened before the sidecar proved itself, the case
 * dropPooledConnections() in server-process.ts handles for fetch. Each call
 * has one absolute deadline instead of a header limit, PREPARE_DEADLINE_MS or
 * RELEASE_DEADLINE_MS, counted from its own POST, so a release's 10 seconds
 * start once the session's earlier calls have ended. A call that passes it
 * answers `timed_out`, and a connection the sidecar refused or broke answers
 * `sidecar_unreachable`.
 *
 * The environment sent is factoryAgentEnv() (login-shell-env.ts): the login
 * shell's, minus Cowork's own variables. The calls carry authHeader()
 * (server-auth.ts), the bearer token and the window proof, which the sidecar
 * requires on these routes.
 */

import * as http from 'http';
import { factoryRunEnabled } from './run-mode';
import { diagnostic } from '../../shared/diagnostics';
import { LAUNCH_SEQ_HEADER, parseAntonTooOld, type AntonTooOld, type FlowAgent } from '../../shared/factory-contract';
import {
  parseHeld, REFUSAL_CODES, validPorts, type WorktreeCallFailure, type WorktreeRefusalCode,
} from '../../shared/factory-worktree';
import { describeFetchError } from '../fetch-error';
import { authHeader } from '../server-auth';
import { activeStoreRoot, getServerOrigin } from '../server-process';
import type { BranchBody, BranchCreateBody } from './branch';
import { factoryAgentEnv, readLoginShellEnv, type FactoryAgentEnv, type LoginShellFailure } from './login-shell-env';

/* The sidecar's setup (cowork-server's cowork/factory/worktrees.py) starts
   no command after 1,800 seconds, and the last one it started may still run
   for ProjectCommandRunner's 600. The rest of the 2,700 seconds is Git's time. */
export const PREPARE_DEADLINE_MS = 2_700_000;
/* The sidecar's release route answers at once and deletes the folders after
   it answers. */
export const RELEASE_DEADLINE_MS = 10_000;

const PREPARE_PATH = '/api/v1/factory/worktrees';
const RESTORE_PATH = '/api/v1/factory/worktrees/restore';
const RELEASE_PATH = '/api/v1/factory/worktrees/release';
const LOGGER = 'main.factory.worktrees';

export interface PreparedWorktree {
  /* null for the Project's own folder, which the sidecar never removes. A
     private folder the sidecar made has an id, as a worktree does. */
  readonly worktreeId: string | null;
  /* null for a Project's folder and a private folder. */
  readonly resourceId: string | null;
  readonly path: string;
  /* null for a Project's folder and a private folder. */
  readonly commit: string | null;
  /* The user's checkout holds uncommitted edits the agent won't see. */
  readonly sourceDirty: boolean;
  readonly reused: boolean;
}

export interface WorktreeSetup {
  readonly ok: boolean;
  readonly timedOut: boolean;
  readonly output: string;
}

export interface WorktreesAnswer {
  readonly ports?: Readonly<Record<string, number>>;
  /* The first entry is the working folder; the rest are the agent's added folders. */
  readonly worktrees: readonly PreparedWorktree[];
  /* The setup this call ran or, when it prepared nothing new, the session's
     last one. null when no setup command ran and the sidecar's
     .worktreeinclude copy skipped nothing, as for a Project's folder or a
     private folder. A file the copy skipped is named in `output`, and alone
     leaves `ok` true. */
  readonly setup: WorktreeSetup | null;
}

export interface WorktreesSuccess {
  readonly ok: true;
  readonly answer: WorktreesAnswer;
  readonly shellFallback: LoginShellFailure | null;
}

export interface WorktreesFailure {
  readonly ok: false;
  /* The answer's HTTP status, or 0 when no answer came. */
  readonly status: number;
  readonly error: WorktreeRefusalCode | WorktreeCallFailure;
  /* The refusal's text, which holds Git's message when Git refused. null for
     `no_repository_selected`, for the 404 codes `work_item_not_found` and
     `session_not_found`, and for every failure that is not a refusal. */
  readonly git: string | null;
  /* The connection's error, the fields request validation refused, or the
     text of an unexpected answer. */
  readonly detail: string | null;
}

export type WorktreesResult = WorktreesSuccess | WorktreesFailure;

/* The sidecar refused an Anton opening's prepare before it made a worktree
   or ran setup, since its Anton can't run a Factory agent: the go check's
   anton_too_old refusal, with the same headers. */
export interface WorktreesAntonRefused {
  readonly ok: false;
  readonly status: number;
  readonly error: 'anton_too_old';
  readonly refusal: AntonTooOld;
}

export type PrepareResult = WorktreesResult | WorktreesAntonRefused;

/* Why a release sent nothing:
   - quitting: Cowork is quitting, and the agent comes back after the restart.
   - other_store: this run prepared or restored the session on a store the
     sidecar doesn't serve now. */
export type ReleaseSkip = 'quitting' | 'other_store';

/* The sidecar leaves worktrees alone when the session is unknown or the
   release cannot be matched to the current launch. */
export type ReleaseError = 'unknown_session' | 'launch_precondition_failed' | WorktreeCallFailure;

export interface ReleaseResult {
  readonly skipped: ReleaseSkip | null;
  /* The ids of the worktrees and private folders the sidecar removed now. */
  readonly removed: readonly string[];
  readonly error: ReleaseError | null;
}

/* A writer's opening and the holder it expects to take the branch's folder from. */
export interface PrepareOpening {
  readonly ask_id: string;
  readonly opened_seq: number;
  readonly expected_holder_session_id: string | null;
  readonly part_label?: string;
  /* The user's Start takes the folder from a holder whose turn ended and left
     a task running (WorktreeOpening in factory-worktree.ts). */
  readonly take_background?: true;
}

export interface PrepareRequest {
  readonly opening?: PrepareOpening;
  readonly retrySetup?: boolean;
  readonly maySend?: () => boolean;
  readonly signal?: AbortSignal;
  readonly sessionId: string;
  /* null only for the coordinator, whose worktrees belong to its session. */
  readonly workItemId: string | null;
  readonly flowAgent: FlowAgent;
}

/* The bodies the sidecar's routes take, as PrepareRequest, RestoreRequest and
   ReleaseRequest in cowork-server's cowork/factory/worktree_routes.py
   name them. Those refuse any field they don't name. */
export interface PrepareBody extends Partial<PrepareOpening> {
  readonly retry_setup?: boolean;
  readonly session_id: string;
  readonly work_item_id: string | null;
  readonly flow_agent: FlowAgent;
  readonly env: Readonly<Record<string, string>>;
}

export interface RestoreBody {
  readonly session_id: string;
  readonly env: Readonly<Record<string, string>>;
}

export interface ReleaseBody {
  readonly session_id: string;
}

/* One POST to the sidecar, with a JSON body. branch.ts posts its own body. */
export interface SidecarPost<Body extends object = PrepareBody | RestoreBody | ReleaseBody> {
  readonly signal?: AbortSignal;
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: Body;
  readonly deadlineMs: number;
}

/* Every body desktop main posts to the sidecar through postToSidecar(). */
export type SidecarBody = PrepareBody | RestoreBody | ReleaseBody | BranchBody | BranchCreateBody;

/* An answer's status, its JSON body (null when it isn't JSON) and its
   headers, under lowercase names as node:http gives them. */
export interface AnsweredSidecar {
  readonly kind: 'answered';
  readonly status: number;
  readonly body: unknown;
  readonly headers: Readonly<http.IncomingHttpHeaders>;
}

/* unreachable: the connection never opened, so the sidecar got nothing.
   broken: the connection opened and then broke, so the sidecar may have acted
   on the request. */
export type SidecarAnswer =
  | AnsweredSidecar
  | { readonly kind: 'timed_out' }
  | { readonly kind: 'unreachable'; readonly error: Error }
  | { readonly kind: 'broken'; readonly error: Error };

export interface FactoryWorktreeDeps {
  readonly send: (post: SidecarPost) => Promise<SidecarAnswer>;
  readonly origin: () => string;
  readonly headers: () => Record<string, string>;
  readonly agentEnv: () => Promise<FactoryAgentEnv>;
  readonly quitting: () => boolean;
  /* The store the sidecar serves now, or null when none runs. */
  readonly storeScope: () => string | null;
}

export interface FactoryWorktrees {
  prepare(request: PrepareRequest): Promise<PrepareResult>;
  /* Puts the session's missing worktrees back at their recorded paths. A
     `maySend` that answers false sends nothing, and `signal` aborts the
     call, as for a prepare. */
  restore(sessionId: string, maySend?: () => boolean, signal?: AbortSignal): Promise<WorktreesResult>;
  release(sessionId: string, maySend?: () => boolean, launchSeq?: number): Promise<ReleaseResult>;
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/*
 * Posts to the sidecar and reads its whole answer, with no limit on how long
 * the headers take, only the post's own deadline. `request` is http.request,
 * which tests replace.
 */
export function postToSidecar(post: SidecarPost<SidecarBody>, request: typeof http.request = http.request): Promise<SidecarAnswer> {
  const body = JSON.stringify(post.body);
  return new Promise((resolve) => {
    let settled = false;
    let connected = false;
    const call = request(
      post.url,
      {
        method: 'POST',
        signal: post.signal,
        agent: false,
        headers: { ...post.headers, 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) },
      },
      (response) => {
        const chunks: Buffer[] = [];
        response.on('data', (chunk: Buffer) => chunks.push(chunk));
        response.on('end', () => settle({
          kind: 'answered',
          status: response.statusCode ?? 0,
          body: parseJson(Buffer.concat(chunks).toString('utf8')),
          headers: response.headers,
        }));
        response.on('error', (error) => settle({ kind: 'broken', error }));
      },
    );
    const deadline = setTimeout(() => {
      settle({ kind: 'timed_out' });
      call.destroy();
    }, post.deadlineMs);
    /* agent: false gives the call a new socket, which is still connecting
       when 'socket' fires. */
    call.on('socket', (socket) => socket.once('connect', () => { connected = true; }));
    call.on('error', (error) => settle(connected ? { kind: 'broken', error } : { kind: 'unreachable', error }));
    call.end(body);

    function settle(answer: SidecarAnswer): void {
      if (settled) return;
      settled = true;
      clearTimeout(deadline);
      resolve(answer);
    }
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function stringOrNull(value: unknown): string | null | undefined {
  if (value === null) return null;
  return typeof value === 'string' ? value : undefined;
}

function parseWorktree(value: unknown): PreparedWorktree | null {
  if (!isRecord(value)) return null;
  const worktreeId = stringOrNull(value.worktree_id);
  const resourceId = stringOrNull(value.resource_id);
  const commit = stringOrNull(value.commit);
  if (worktreeId === undefined || resourceId === undefined || commit === undefined) return null;
  if (typeof value.path !== 'string' || typeof value.source_dirty !== 'boolean' || typeof value.reused !== 'boolean') return null;
  return { worktreeId, resourceId, path: value.path, commit, sourceDirty: value.source_dirty, reused: value.reused };
}

function parseSetup(value: unknown): WorktreeSetup | null | undefined {
  if (value === null) return null;
  if (!isRecord(value)) return undefined;
  if (typeof value.ok !== 'boolean' || typeof value.timed_out !== 'boolean' || typeof value.output !== 'string') return undefined;
  return { ok: value.ok, timedOut: value.timed_out, output: value.output };
}

/* The answer's shape, or null when it isn't one. */
export function parseWorktreesAnswer(body: unknown): WorktreesAnswer | null {
  if (!isRecord(body) || !Array.isArray(body.worktrees) || body.worktrees.length === 0) return null;
  const worktrees: PreparedWorktree[] = [];
  for (const entry of body.worktrees) {
    const parsed = parseWorktree(entry);
    if (!parsed) return null;
    worktrees.push(parsed);
  }
  const setup = parseSetup(body.setup);
  if (setup === undefined) return null;
  if (body.ports !== undefined && !validPorts(body.ports)) return null;
  return { worktrees, setup, ...(body.ports !== undefined && { ports: body.ports }) };
}

/* The ids a release answer names, or null when it isn't one. */
function parseRemoved(body: unknown): string[] | null {
  if (!isRecord(body) || !Array.isArray(body.removed)) return null;
  const removed: string[] = [];
  for (const id of body.removed) {
    if (typeof id !== 'string') return null;
    removed.push(id);
  }
  return removed;
}

/* The prepare route's body for this request. */
export function prepareBody(request: PrepareRequest, env: Readonly<Record<string, string>>): PrepareBody {
  return { session_id: request.sessionId, work_item_id: request.workItemId, flow_agent: request.flowAgent, env,
    ...request.opening, ...(request.retrySetup && { retry_setup: true }) };
}

function isRefusalCode(value: unknown): value is WorktreeRefusalCode {
  return REFUSAL_CODES.some((code) => code === value);
}

/* The fields FastAPI's request validation refused, from its 422 body
   `{"detail": [{"loc": [...], "msg": ...}, ...]}`, or null for any other body. */
function validationDetail(body: unknown): string | null {
  if (!isRecord(body) || !Array.isArray(body.detail)) return null;
  const problems = body.detail.map((problem) => {
    if (!isRecord(problem)) return 'invalid';
    const where = Array.isArray(problem.loc) ? problem.loc.join('.') : '';
    const message = typeof problem.msg === 'string' ? problem.msg : 'invalid';
    return where ? `${where}: ${message}` : message;
  });
  return problems.join('; ');
}

/* An answer that is neither a success nor a refusal, with the fields request
   validation refused or the answer's own text. */
interface UnexpectedAnswer {
  readonly error: Extract<WorktreeCallFailure, 'invalid_request' | 'unexpected_answer'>;
  readonly detail: string | null;
}

function unexpectedAnswer(status: number, body: unknown): UnexpectedAnswer {
  const invalid = status === 422 ? validationDetail(body) : null;
  if (invalid !== null) return { error: 'invalid_request', detail: invalid };
  return { error: 'unexpected_answer', detail: isRecord(body) && typeof body.detail === 'string' ? body.detail : null };
}

/* What a failed answer says, as a refusal, a validation failure or an
   unexpected answer. */
function failedAnswer(status: number, body: unknown): Pick<WorktreesFailure, 'error' | 'git' | 'detail'> {
  const held = status === 409 ? parseHeld(body) : null;
  if (held) return { error: held.error, git: null, detail: held.held_by };
  if (isRecord(body) && isRefusalCode(body.error)) {
    return { error: body.error, git: typeof body.git === 'string' ? body.git : null, detail: null };
  }
  return { ...unexpectedAnswer(status, body), git: null };
}

/* An Anton opening's prepare that the sidecar refused for its Anton, or null
   for any other answer, and for this refusal when its headers can't be read. */
function antonRefused(answer: AnsweredSidecar): WorktreesAntonRefused | null {
  if (answer.status !== 409 || !isRecord(answer.body) || answer.body.detail !== 'anton_too_old') return null;
  const refusal = parseAntonTooOld((name) => {
    const value = answer.headers[name.toLowerCase()];
    return typeof value === 'string' ? value : null;
  });
  return refusal && { ok: false, status: answer.status, error: 'anton_too_old', refusal };
}

/* Why a call got no answer, and the connection's error when it broke. */
interface NoAnswer {
  readonly error: Extract<WorktreeCallFailure, 'timed_out' | 'sidecar_unreachable'>;
  readonly detail: string | null;
}

function noAnswer(answer: Exclude<SidecarAnswer, { kind: 'answered' }>): NoAnswer {
  if (answer.kind === 'timed_out') {
    diagnostic(LOGGER, 'WARNING', 'factory_worktrees_call_timed_out');
    return { error: 'timed_out', detail: null };
  }
  const event = answer.kind === 'broken' ? 'factory_worktrees_connection_broken' : 'factory_worktrees_sidecar_unreachable';
  diagnostic(LOGGER, 'WARNING', event, answer.error);
  return { error: 'sidecar_unreachable', detail: describeFetchError(answer.error) };
}

/* Whether the store a prepare or restore went to may hold the session's
   worktrees afterward. The sidecar got the request unless the connection never
   opened, and it may have made worktrees even when its answer never came. A
   404 says that store holds no such work item or session. */
function mayHoldSession(answer: SidecarAnswer): boolean {
  if (answer.kind === 'unreachable') return false;
  return answer.kind !== 'answered' || answer.status !== 404;
}

function isSuccess(status: number): boolean {
  return status >= 200 && status < 300;
}

export function createFactoryWorktrees(deps: FactoryWorktreeDeps): FactoryWorktrees {
  /* The store each session was last prepared or restored on in this run. */
  const storeBySession = new Map<string, string>();
  /* Per session, the end of the calls queued so far. */
  const queues = new Map<string, Promise<void>>();

  /* Runs `work` once every earlier call for the session has settled. */
  function inTurn<T>(sessionId: string, work: () => Promise<T>): Promise<T> {
    const previous = queues.get(sessionId) ?? Promise.resolve();
    const result = previous.then(work);
    /* The caller gets the call's own failure; the queue only waits for it. */
    const settled: Promise<void> = result.then(dequeue, dequeue);
    queues.set(sessionId, settled);
    return result;

    function dequeue(): void {
      if (queues.get(sessionId) === settled) queues.delete(sessionId);
    }
  }

  /* `body` builds the request around the environment the call sends.
     `refusedFirst` reads a refusal the call's own route adds. */
  async function prepareOrRestore<Refused = never>(
    sessionId: string,
    path: string,
    body: (env: Record<string, string>) => PrepareBody | RestoreBody,
    request?: Pick<PrepareRequest, 'maySend' | 'signal'>,
    refusedFirst?: (answer: AnsweredSidecar) => Refused | null,
  ): Promise<WorktreesResult | Refused> {
    const agentEnv = await deps.agentEnv();
    /* Read after the shell read, which can take 11 seconds, so it names the
       store the POST below reaches. */
    const scope = deps.storeScope();
    if ((request?.maySend && !request.maySend()) || request?.signal?.aborted) {
      return { ok: false, status: 0, git: null, error: 'sidecar_unreachable', detail: null };
    }
    const answer = await deps.send({
      url: `${deps.origin()}${path}`, headers: deps.headers(), body: body(agentEnv.env), deadlineMs: PREPARE_DEADLINE_MS,
      ...(request?.signal && { signal: request.signal }),
    });
    if (scope !== null && mayHoldSession(answer)) storeBySession.set(sessionId, scope);
    if (answer.kind !== 'answered') return { ok: false, status: 0, git: null, ...noAnswer(answer) };
    if (!isSuccess(answer.status)) {
      const refused = refusedFirst?.(answer);
      if (refused) return refused;
      const failure = failedAnswer(answer.status, answer.body);
      if (failure.error === 'invalid_request' || failure.error === 'unexpected_answer') {
        diagnostic(LOGGER, 'WARNING', 'factory_worktrees_answer_refused', { status: answer.status });
      }
      return { ok: false, status: answer.status, ...failure };
    }
    const parsed = parseWorktreesAnswer(answer.body);
    if (!parsed) {
      diagnostic(LOGGER, 'WARNING', 'factory_worktrees_answer_unreadable');
      return { ok: false, status: answer.status, error: 'unexpected_answer', git: null, detail: null };
    }
    return { ok: true, answer: parsed, shellFallback: agentEnv.fallback };
  }

  async function releaseNow(sessionId: string, maySend?: () => boolean, launchSeq?: number): Promise<ReleaseResult> {
    if (deps.quitting()) return { skipped: 'quitting', removed: [], error: null };
    const current = deps.storeScope();
    if (current === null) {
      diagnostic(LOGGER, 'WARNING', 'factory_worktrees_release_without_sidecar');
      return { skipped: null, removed: [], error: 'sidecar_unreachable' };
    }
    const recorded = storeBySession.get(sessionId);
    if ((maySend && !maySend()) || (recorded !== undefined && recorded !== current)) return { skipped: 'other_store', removed: [], error: null };
    const headers = { ...deps.headers() };
    if (launchSeq !== undefined) headers[LAUNCH_SEQ_HEADER] = String(launchSeq);
    const answer = await deps.send({
      url: `${deps.origin()}${RELEASE_PATH}`, headers, body: { session_id: sessionId }, deadlineMs: RELEASE_DEADLINE_MS,
    });
    if (answer.kind !== 'answered') return { skipped: null, removed: [], error: noAnswer(answer).error };
    if (answer.status === 412 || answer.status === 428) {
      return { skipped: null, removed: [], error: 'launch_precondition_failed' };
    }
    if (answer.status === 404 && isRecord(answer.body) && answer.body.error === 'session_not_found') {
      storeBySession.delete(sessionId);
      return { skipped: null, removed: [], error: 'unknown_session' };
    }
    if (!isSuccess(answer.status)) {
      diagnostic(LOGGER, 'WARNING', 'factory_worktrees_release_refused', { status: answer.status });
      return { skipped: null, removed: [], error: unexpectedAnswer(answer.status, answer.body).error };
    }
    const removed = parseRemoved(answer.body);
    if (removed === null) {
      diagnostic(LOGGER, 'WARNING', 'factory_worktrees_answer_unreadable');
      return { skipped: null, removed: [], error: 'unexpected_answer' };
    }
    storeBySession.delete(sessionId);
    return { skipped: null, removed, error: null };
  }

  return {
    prepare: (request) => inTurn(request.sessionId, () => prepareOrRestore(
      request.sessionId,
      PREPARE_PATH,
      (env) => prepareBody(request, env),
      request,
      antonRefused,
    )),
    restore: (sessionId, maySend, signal) => inTurn(sessionId, () => prepareOrRestore(
      sessionId, RESTORE_PATH, (env) => ({ session_id: sessionId, env }), { maySend, signal },
    )),
    release: (sessionId, maySend, launchSeq) => inTurn(sessionId, () => releaseNow(sessionId, maySend, launchSeq)),
  };
}

export { factoryRunEnabled };

let appQuitting: (() => boolean) | null = null;

/* Whether Cowork quits: the launcher's exit keeps its agents' rows open for a restore. */
export function factoryQuitting(): boolean {
  return appQuitting?.() ?? false;
}
let instance: FactoryWorktrees | null = null;

/*
 * Desktop main's hook at app ready (app.ts). It hands this module the app's
 * own quit flag and, in a factory run, starts the login shell read in the
 * background, so an agent's prepare finds it done or under way. A failed read
 * stays uncached, and the prepare reads again.
 */
export function initFactoryWorktrees(quitting: () => boolean): Promise<void> {
  appQuitting = quitting;
  if (!factoryRunEnabled()) return Promise.resolve();
  return readLoginShellEnv().then(
    () => undefined,
    (error: unknown) => diagnostic(LOGGER, 'WARNING', 'factory_login_shell_read_failed', error),
  );
}

function defaultInstance(): FactoryWorktrees {
  if (instance) return instance;
  const quitting = appQuitting;
  if (!quitting) throw new Error('initFactoryWorktrees() has not run');
  instance = createFactoryWorktrees({
    send: (post) => postToSidecar(post),
    origin: getServerOrigin,
    headers: authHeader,
    agentEnv: () => factoryAgentEnv(),
    quitting,
    storeScope: activeStoreRoot,
  });
  return instance;
}

/* async, so a call before initFactoryWorktrees() rejects instead of throwing. */
export async function prepareFactoryWorktrees(request: PrepareRequest): Promise<PrepareResult> {
  return defaultInstance().prepare(request);
}

export async function restoreFactoryWorktrees(sessionId: string, maySend?: () => boolean, signal?: AbortSignal): Promise<WorktreesResult> {
  return defaultInstance().restore(sessionId, maySend, signal);
}

export async function releaseFactoryWorktrees(sessionId: string, maySend?: () => boolean, launchSeq?: number): Promise<ReleaseResult> {
  return defaultInstance().release(sessionId, maySend, launchSeq);
}
