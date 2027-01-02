import { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  ANSWER_REFUSALS, CODEX_START_LINE_SHELL, type FactoryStateInclude, COORDINATOR_LIFECYCLE_KINDS, HOSTED_HARNESSES, isOneOf,
  REPOSITORY_NOT_CLONED, START_DRAFT_SIGN_OFF_REFUSALS, type AnswerReceipt, type AnswerRefusal, type ContinueLine, type FactoryEventSource,
  FINDINGS_WRITE_REFUSAL, type FactoryStartPick, type StartDraftSignOffRefusal,
} from '../../../../shared/factory-contract';
import type { WorktreeTarget } from '../../../../shared/factory-worktree';
import type { BranchTarget } from '../../../../shared/factory-branch';
import type { CodexCheckout } from '../../../../shared/factory-launch';
import type { LaunchCheck } from '../../../../shared/factory-launch-checks';
import { QUEUED_START_PATH, type QueueStartRefusal, type QueueStartRequest } from '../../../../shared/factory-queued-start';
import { sharedTranslator } from '../../../lib/i18n';
import { parseRefusalBody, readRefusalObject } from '../../lib/httpRefusal';
import { MindsHubCostRecordsPending, RepositoryNotCloned, StartHeld, StartRequestError, StartSignInRequired, startRefusal } from '../start/startRequest';
import { isOwnPick, launchHarness, menuPick, readFirstStart, readLaunchOpening, samePick } from '../start/firstStart';
import { beginStart, endStart, startRuns, startSends, type AnswerRefusedWhy, type HeldBy, type StartRun } from '../start/startRecord';
import { queueChanged, subscribeQueueChanges } from '../start/queuedStart';
import type { ShownChecks } from '../start/useHostedPreflight';
import { deliverFactoryPlanLine, deliverFactorySignOff, factoryLaunch } from '../../../platform/host';
import { diagnostic } from '../../../../shared/diagnostics';
import { authFetch, BASE, submitAnswer, type AnswerSource } from '../../api';
import { FactoryReadFailed, readFactoryRoute } from '../factoryRead';
import { useFactorySignedOut } from '../account/useFactoryAccount';
import { IGNORED_FRAME_KINDS, openFactoryStream, type FactoryStream } from '../factoryStream';
import { factoryStatePath } from '../health/snapshot';
import { HARNESSES } from '../health/coverage';
import { MalformedBody, record } from '../health/parseHelpers';
import { askQuestions, parseInboxSnapshot, startedAhead, withStartedRows, type InboxSnapshot, type StartedRows } from '../inbox/inboxModel';
import { subscribeStartedRows } from '../start/startedRows';
import { WorkspaceViewShownContext } from '../workspace/workspaceViewContext';
import type { PageKind } from '../library/pages';
import { useSendQueueStore } from '../queue/sendQueueStore';
import type { SendTypeOutcome } from '../../../../shared/factory-send-queue';
import { askContractRoute, askRoute } from './askRoute';
import { WorkItemFrameCounter } from './workItemChanges';
import { dropReplacedAsks, recordReplacedAsk } from './replacedAsks';
import { antonAnswer, postMoreTime } from './antonAnswer';
import {
  askProjectionKey, askSource, hasOpeningSequence, isAgentQuestion, isAntonAsk, isChangeAnswer, isEngineAsk, isHookPlan, isPageQuestion,
  keptOriginalIds, parseReportWritten, type AntonAsk, type AskAnswer, type AskKind, type AskQuestion, type AskState, type FactoryAnswerBody, type FactoryAsk,
  type FactoryAskSnapshot, type LaunchAnswer, type LinearTicketDraft, type ReportWritten,
} from './types';
import {
  claimReturnedNotes, dropUntypedNote, followQueuedNote, keepUntypedNote, planNoteTarget, readUntypedNote, resetUntypedNotes,
  subscribeUntypedNotes, type PlanNoteTarget,
} from './untypedNotes';

const LOGGER = 'renderer.factory';

/* The hosted tab that takes the line of an answer to `opening`, or null
   when the agent runs in none. The sidecar starts a Codex engine agent's
   turn itself. */
function lineTab(opening: FactoryAsk | undefined): string | null {
  return opening?.session_id && isOneOf(HOSTED_HARNESSES, opening.harness) ? opening.session_id : null;
}

/* The line `body` types into the tab of `opening`'s agent once the sidecar
   marks the answer `continue_line`, or null: a Sign off's, or on a Codex tab
   writer's plan, Approve build plan's or Keep planning's. A sign-off's Send
   back and a Claude Code agent's own plan type none. */
function answerLine(opening: FactoryAsk | undefined, body: AskAnswer): ContinueLine | null {
  if (!('decision' in body)) return null;
  if (opening?.kind === 'skill_stop') return body.decision === 'continue_step' ? 'skill_stop' : null;
  if (opening?.kind !== 'plan_review' || opening.harness !== 'codex_tab') return body.decision === 'sign_off' ? 'sign_off' : null;
  return body.decision === 'approve_review_edits' ? 'plan_approved' : body.decision === 'send_back' ? 'keep_planning' : null;
}

/* Carries an answer whose agent's own work goes on after it to the agent's
   hosted tab: a Sign off, or the approval or Keep planning of a Codex tab
   writer's plan. Desktop main types the fixed line, or queues it while the
   tab shows a dialog, and a plan's line until the agent's turn ends. During
   a turn it types a Sign off's line too, and the agent reads it at the
   turn's next step. A line that can't go leaves the agent idle at its
   prompt, so the answer still stands and the failure is logged. The agent's
   frame then makes the person's own "continue" read the sign-off (`agent_frame`
   in cowork-server's cowork/factory/launch_frame.py), and Continue sends a
   plan's line. */
async function sendLine(sessionId: string, askId: string, line: ContinueLine): Promise<void> {
  try {
    const outcome = line === 'sign_off' ? await deliverFactorySignOff(sessionId, askId)
      : line === 'skill_stop' ? await deliverFactorySignOff(sessionId, askId, line)
      : await deliverFactoryPlanLine(sessionId, askId, line);
    if (outcome.kind === 'refused' || outcome.kind === 'failed') {
      diagnostic(LOGGER, 'WARNING', `factory_${line}_line_${outcome.kind === 'refused' ? outcome.refusal : outcome.failure}`);
    }
  } catch (error) {
    diagnostic(LOGGER, 'WARNING', `factory_${line}_line_failed`, error);
  }
}

/* Whether a snapshot holds `part`: one with none yet holds nothing. */
function snapshotHolds(snapshot: InboxSnapshot | null, part: FactoryStateInclude): boolean {
  return snapshot !== null && !snapshot.left_out.includes(part);
}

export async function getAskSnapshot(signal: AbortSignal, parts: Iterable<FactoryStateInclude> = []): Promise<InboxSnapshot> {
  const read = await readFactoryRoute(factoryStatePath(parts), signal);
  if (read.kind !== 'body') throw new FactoryReadFailed('404');
  /* The card branches on the proposal, so a proposal out of the contract's
     shape fails the read rather than reach a card (parseInboxSnapshot). */
  return parseInboxSnapshot(read.body);
}

/* How long past a Codex engine ask's deadline the sidecar waits for the
   engine's own record (ENGINE_RECORD_GRACE in cowork-server's
   cowork/factory/ask_broker.py) before it may withdraw the ask as Hold lost. */
const ENGINE_RECORD_GRACE_MS = 120_000;

/* Why the agent no longer waits on an answer the sidecar refused, or null
   when the refusal says something else. A 409 names one of ANSWER_REFUSALS in
   its reason. A 409 for an ask that the agent's own view already answered
   carries the ask's state instead (_window_conflict in cowork-server's
   cowork/factory/ask_broker.py), and that reads as moved_on. */
function answerRefusal(status: number, body: Record<string, unknown> | null): AnswerRefusal | null {
  if (status !== 409) return null;
  if (body?.state === 'answered_in_tab') return 'moved_on';
  return ANSWER_REFUSALS.find(known => known === body?.reason) ?? null;
}

/* The sidecar refused an answer. `detail` is its body's string detail, such
   as `unsupported_start_proposal`, or null when the body names none. `reason`
   says why the agent no longer waits on the answer (answerRefusal), and is
   null for every other refusal. `bodyReason` is the body's string reason as
   sent, such as a page question's `ask_closed` or `page_file_not_text`
   (cowork-server's AskBroker._reserve, cowork/factory/ask_broker.py), or
   null when the body names none. `askState` is the ask's state where the body
   names it, as for an ask that closed before the answer arrived
   (`window_conflict` there). */
export class AskAnswerRefused extends Error {
  constructor(
    readonly status: number, readonly detail: string | null, readonly reason: AnswerRefusal | null = null,
    readonly bodyReason: string | null = null, readonly askState: string | null = null,
  ) {
    super(String(status));
  }
}

/* What a refused answer says of its ask: that it closed, or that the answer
   came too late for it (`lost`), or nothing of either. After hold_lost, the
   next snapshot says whether the ask closed or waits on the agent's own page,
   and after ask_reopened it brings the hand-off's new opening. */
function goneAsk(cause: unknown): 'closed' | 'lost' | null {
  if (!(cause instanceof AskAnswerRefused)) return null;
  if (cause.askState !== null) return cause.askState === 'open' ? null : 'closed';
  if (cause.reason === 'hold_lost' || cause.bodyReason === 'ask_reopened') return 'lost';
  return cause.status === 404 || cause.bodyReason === 'ask_closed' ? 'closed' : null;
}

/** Whether the sidecar refused the answer because its ask had closed. The
 * note in the ask's place says so (ReplacedAskNote), so its card shows no
 * failure to send. */
export function answeredClosedAsk(cause: unknown): boolean {
  return goneAsk(cause) === 'closed';
}

export function findingsWriteRefused(cause: unknown): boolean {
  return cause instanceof AskAnswerRefused && cause.status === FINDINGS_WRITE_REFUSAL.status
    && cause.detail === FINDINGS_WRITE_REFUSAL.detail;
}

/* The code with which the sidecar refused an answer whose text the work
   item's User story can't take, or null for every other failure: Plan's Sign
   off or Stop here, which save the plan there (`_save_signed_draft` in
   cowork-server's cowork/factory/handoff_answers.py), or a Linear ticket's
   Create, which saves the user's edit there (`answer_linear` in
   cowork/factory/linear_writes.py). The sidecar wrote nothing of such an
   answer, and the ask stays open. */
export function startDraftRefusal(ask: FactoryAsk | undefined, body: AskAnswer, cause: unknown): StartDraftSignOffRefusal | null {
  if (!(cause instanceof AskAnswerRefused) || cause.status !== 409) return null;
  const signsPlan = 'decision' in body && (body.decision === 'sign_off' || body.decision === 'stop_here') && ask?.handoff?.flow_agent === 'start_work';
  const createsTicket = 'title' in body && ask?.linear_write?.kind === 'ticket';
  if (!signsPlan && !createsTicket) return null;
  return START_DRAFT_SIGN_OFF_REFUSALS.find(code => code === cause.bodyReason) ?? null;
}

/* The answer path sent nothing: the window's view of the store is changing,
   or a Start of the ask already runs. Nothing reached the sidecar, so the
   same answer may go again later. */
export class AnswerNotSent extends Error {}

/* The answer path sent nothing: it refused the answer itself (AnswerNotSent),
   or the store changed under the request and ended it. */
export function answerNotSent(cause: unknown): boolean {
  return cause instanceof AnswerNotSent || (cause instanceof DOMException && cause.name === 'AbortError');
}

/* An answer whose request never reached the sidecar: fetch's own failure. */
export function networkFailure(cause: unknown): boolean {
  return cause instanceof TypeError;
}

/* What a hand-off's start record says when its answer threw `cause`. */
export function heldAnswer(cause: unknown): HeldBy {
  if (answerNotSent(cause) || networkFailure(cause)) return { by: 'not_sent' };
  if (cause instanceof StartHeld) return cause.held;
  if (cause instanceof RepositoryNotCloned) return { by: 'repositories', status: 'remote' };
  const why = answerRefusedWhy(cause);
  return { by: 'answer_refused', ...(why && { why }) };
}

/* Why the sidecar refused a Start's answer, where the person can act on it. */
function answerRefusedWhy(cause: unknown): AnswerRefusedWhy | null {
  if (cause instanceof StartSignInRequired) return 'sign_in';
  if (cause instanceof MindsHubCostRecordsPending) return 'cost_records';
  if (cause instanceof StartGoChanged) return 'go_changed';
  if (cause instanceof StartWorktreeUnavailable) return 'worktree';
  return cause instanceof StartLineRefused ? 'start_line' : null;
}

/* The sidecar refused a Start's answer with a 409, so it recorded no go for
   this answer. `bodyReason` is the body's reason as sent, such as
   `ask_closed`, or Auto's `auto_declined` (AUTO_DECLINED), or null when the
   body names none. The message is the status, and a card shows its own
   failure for it. */
export class StartAnswerRefused extends Error {
  constructor(readonly status: number, readonly bodyReason: string | null) {
    super(String(status));
  }
}

/* The sidecar refused the answer since its ask opened again after the opening
   the answer names. */
export const isAskReopened = (cause: unknown) => cause instanceof StartAnswerRefused && cause.bodyReason === 'ask_reopened';

/* The sidecar refused a Start's answer with 409 `go_changed`, so it recorded
   no go for it: its go no longer holds, such as an engine pick whose Code
   Project changed to or from Read only since the ask opened. The card says so
   in its words. */
export class StartGoChanged extends StartRequestError {
  constructor() {
    super(sharedTranslator('factory')('startBox.proposalChanged'));
  }
}

/* The sidecar, or the launch, can't give the Start's agent a code worktree. */
export class StartWorktreeUnavailable extends StartRequestError {
  constructor() {
    super(sharedTranslator('factory')('handoff.worktreeUnavailable'));
  }
}

/* The sidecar refused a Codex tab's Start whose start line Codex would run as
   a shell command (CODEX_START_LINE_SHELL). */
export class StartLineRefused extends StartRequestError {
  constructor() {
    super(sharedTranslator('factory')('handoff.invalidStartLine'));
  }
}

/* What a refusal of a Start's answer throws, from the answer route and from
   the queue's, or null for a refusal that no Start's words name. */
function startRefused(status: number, text: string, pick: Pick<FactoryStartPick, 'launch_mode'>): Error | null {
  /* A 401 about Factory's account is no MindsHub sign-in (startRefusal). */
  if (pick.launch_mode === 'mindshub' && startRefusal(status, text) === 'sign_in') return new StartSignInRequired();
  if (status === 409) {
    const { code, message, body } = parseRefusalBody(text);
    const reason = code ?? (body && typeof body === 'object' && 'reason' in body ? body.reason : message);
    if (reason === 'mindshub_cost_records_pending') return new MindsHubCostRecordsPending();
    if (reason === 'code_worktree_unavailable') return new StartWorktreeUnavailable();
    if (reason === 'go_changed') return new StartGoChanged();
    return new StartAnswerRefused(status, body && typeof body === 'object' && 'reason' in body && typeof body.reason === 'string' ? body.reason : null);
  }
  if (status !== 422) return null;
  const body: Record<string, unknown> | null = readRefusalObject(text);
  /* The card refuses such a line first (isRefusedCodexStartLine), so this
     is the sidecar's own check of the same rule, before the go is spent. */
  if (body?.detail === CODEX_START_LINE_SHELL) return new StartLineRefused();
  return body?.reason === REPOSITORY_NOT_CLONED
    ? new RepositoryNotCloned(Array.isArray(body.repositories) ? body.repositories.filter(name => typeof name === 'string') : []) : null;
}

/** Queues a Start behind the agent that works in its folder. The sidecar
    keeps the click and records no go for it, so this resolves with nothing
    to launch, and every view of the window's asks reads them again. A Start
    that is queued already resolves too, since its row then shows that queue.
    Any other refusal throws what the same refusal of the Start's answer
    throws. */
export async function putQueuedStart(askId: string, request: QueueStartRequest): Promise<void> {
  const response = await authFetch(BASE + askContractRoute(QUEUED_START_PATH, askId), {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(request),
  });
  if (response.ok) {
    queueChanged();
    return;
  }
  const refused = startRefused(response.status, await response.text(), request.answer.pick);
  if (refused instanceof StartAnswerRefused && refused.bodyReason === ('already_queued' satisfies QueueStartRefusal)) {
    queueChanged();
    return;
  }
  throw refused ?? new AskAnswerRefused(response.status, null);
}

/** Posts an answer and returns the sidecar's receipt. A refused rule answer
    throws an Error whose message is the body's reason or detail. A refused
    change card answer throws AskAnswerRefused, whose `bodyReason` is
    CARD_CHANGED when the card gained a row after the window drew it. A Start that
    the sidecar refuses with a 409 because it can't give the agent a code
    worktree throws StartWorktreeUnavailable, and one whose go
    no longer holds throws StartGoChanged. Any other 409 to a Start throws
    StartAnswerRefused with the body's reason. A Start whose work item holds a
    repository with no checkout on this computer throws RepositoryNotCloned,
    which names each one. A Codex tab's Start whose start line Codex would run
    as a shell command throws StartLineRefused, which asks for an edit. Every
    other refusal throws AskAnswerRefused. */
export async function postFactoryAnswer(askId: string, answer: FactoryAnswerBody, signal: AbortSignal): Promise<AnswerReceipt> {
  const response = await authFetch(BASE + askRoute(askId, 'answer'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(answer),
    signal,
  });
  if (!response.ok) {
    /* A rule's answer says why in its reason; a Start the sidecar can't give
       a code worktree says so in the card's words, and so does a Start whose
       go no longer holds, such as an engine pick whose Code Project's mode
       changed since the card showed it; any other answer's detail names a
       refusal the card acts on, such as `unsupported_start_proposal`. */
    if (('items' in answer && !isChangeAnswer(answer)) || 'retry' in answer) throw await ruleRefusal(response);
    const text = await response.text();
    const refused = 'pick' in answer ? startRefused(response.status, text, answer.pick) : null;
    if (refused) throw refused;
    const body: Record<string, unknown> | null = readRefusalObject(text);
    const named = (value: unknown) => (typeof value === 'string' ? value : null);
    throw new AskAnswerRefused(response.status, named(body?.detail), answerRefusal(response.status, body), named(body?.reason), named(body?.state));
  }
  return response.json();
}

async function ruleRefusal(response: Response) {
  const body = readRefusalObject(await response.text().catch(() => ''));
  const reason = body?.reason ?? body?.detail;
  return new Error(typeof reason === 'string' ? reason : String(response.status));
}

/** Where the view that calls `answer` shows its cards. The Inbox and a work
    item's page pass `inbox`; the agent tab and the coordinator panel pass
    none, which the sidecar records as an answer from the agent's own tab. */
export interface AnswerOptions {
  source?: AnswerSource;
  /** The work item of an ask the view just had opened, whose launch follows
      the answer even when the store hasn't read the ask yet. */
  workItemId?: string;
}

/* Records the Start `body` of the hand-off `ask`, for one whose caller
   recorded none, or answers null for an ask that is no hand-off. The answer
   path's own rows name no store, so it names `storeEpoch`. */
function recordHandoffStart(ask: FactoryAsk, body: LaunchAnswer, storeEpoch: number | undefined, accepted: readonly LaunchCheck[]): StartRun | null {
  if (ask.handoff?.kind !== 'next' || !ask.proposal) return null;
  const run = beginStart({ ask_id: ask.ask_id, opened_seq: body.opened_seq, store_epoch: storeEpoch, work_item_id: ask.work_item_id,
    agent: ask.proposal.flow_agent, pick: menuPick(body.pick), own_pick: isOwnPick(body.pick, ask.proposal), accepted });
  run?.asks(body);
  return run;
}

/* Posts an Anton ask's answer to Anton's own route and returns the receipt
   the card shows as Sent until the ask's closing event. A refusal because
   Anton no longer waits on the answer raises no alert on the card: the
   question is gone (hold_lost), which the next snapshot shows, or another
   view answered it first (moved_on). */
async function postAntonAskAnswer(ask: AntonAsk, body: FactoryAnswerBody, options: AnswerOptions & { signal: AbortSignal }): Promise<AnswerReceipt> {
  if (!('answers' in body) || body.answers.length !== 1) throw new Error('Anton takes one answer to its one question');
  const result = await submitAnswer(ask.conversation_id, ask.question_id, antonAnswer(body.answers[0]), options);
  const status = 'status' in result ? result.status : result.accepted === true ? 'accepted' : 'error';
  if (status === 'accepted') return { ask_id: ask.ask_id, state: 'open', sent_at: new Date().toISOString() };
  if (status === 'not_found') throw new AskAnswerRefused(404, null, 'hold_lost');
  if (status === 'already_answered') throw new AskAnswerRefused(409, null, 'moved_on');
  if (status === 'rejected') throw new AskAnswerRefused(400, null);
  throw new Error('Anton answer not sent');
}

/* Asks the sidecar for More time on an Anton ask. A 409 means Anton no longer
   waits on it, which marks the ask moved on, as a refused answer does. */
async function requestMoreTime(askId: string, signal: AbortSignal): Promise<void> {
  const outcome = await postMoreTime(askId, signal);
  if (outcome.kind === 'moved_on') throw new AskAnswerRefused(409, null, 'moved_on', 'moved_on');
  if (outcome.kind === 'refused') throw new AskAnswerRefused(outcome.status, null);
}

export async function postFirstStartAnswer(
  workItemId: string, askId: string, body: LaunchAnswer, signal: AbortSignal, later = false,
): Promise<AnswerReceipt> {
  try {
    const result = await postFactoryAnswer(askId, body, signal);
    if (result.ask_id !== askId || result.state !== 'answered') throw new Error('409');
    return result;
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof StartRequestError) throw error;
    // A lost response can follow a committed answer. Recover only the exact
    // opening and model controls this click submitted. Auto's Start sends no
    // start line, so the sidecar records the proposal's own for it, and only
    // a line the body carries is compared.
    // A refusal rethrown below (StartAnswerRefused) means the sidecar holds
    // no go of this Start: the opening still waits, or another Start answered
    // it first, as the user's own click while Auto's Start was on its way.
    const actual = later ? await readLaunchOpening(workItemId, signal, askId) : await readFirstStart(workItemId, signal);
    if (later && (!actual || !('start_line' in actual) || (body.start_line !== undefined && actual.start_line !== body.start_line))) throw error;
    if (actual?.ask_id === askId && actual.opened_seq === body.opened_seq && actual.state !== 'open' && samePick(actual.pick, body.pick)) {
      if (actual.state === 'approved' && actual.session_id) throw new StartRequestError(sharedTranslator('factory')('startBox.preparing'));
      return { ask_id: askId, state: 'answered' };
    }
    throw error;
  }
}

/** A `factory-event` frame as the stream carries it. */
interface FactoryEventFrame {
  kind: string;
  seq: number;
  /** The project the event belongs to; null when the frame names none. */
  project_id: string | null;
  /** The work item the event belongs to, from the event's own row; null when
   *  the frame names none. A body can name an ID the store has since
   *  rewritten, so readers take this one. */
  work_item_id: string | null;
  /** The session the event belongs to; null when the frame names none. */
  session_id: string | null;
  /** The event's producer; null when the frame names none, or one this build doesn't know. */
  source: FactoryEventSource | null;
  /** When the event happened, as its producer recorded it; null when the frame carries no readable time. */
  at: string | null;
  data: Record<string, unknown>;
  /** The version a `report.written` frame names; null on a frame of another
   *  kind, and on one whose fields don't match ReportWritten. */
  written: ReportWritten | null;
}

/* The frame one `factory-event` message carries, or null for a message that
   isn't JSON or lacks a kind, a sequence or its data. */
function parseEventFrame(message: string): FactoryEventFrame | null {
  try {
    const frame = record(JSON.parse(message));
    const { kind, seq, project_id: project, work_item_id: workItem, session_id: session, at } = frame;
    if (typeof kind !== 'string' || typeof seq !== 'number' || !Number.isSafeInteger(seq)) return null;
    return {
      kind, seq, data: record(frame.data),
      project_id: typeof project === 'string' ? project : null,
      work_item_id: typeof workItem === 'string' ? workItem : null,
      session_id: typeof session === 'string' ? session : null,
      source: askSource(frame.source),
      at: typeof at === 'string' && Number.isFinite(Date.parse(at)) ? at : null,
      written: parseReportWritten(frame),
    };
  } catch {
    return null;
  }
}

/** What an `ask.answered`, `ask.withdrawn` or `ask.expired` frame says of the ask it closes. */
interface AskClose {
  ask_id: string;
  opened_seq: number | null;
  state: AskState;
  decision: string | null;
  /** Who answered an answered ask: the user, or Auto. */
  answered_in: FactoryAsk['answered_in'];
  reason: string | undefined;
  /** The label a notification gained while this window was offline. */
  display: { kind: AskKind; summary: string } | null;
  closed_at: string | null;
}

/* The close a frame reports, or null for a frame of another kind or one that
   names no ask. */
function askClose(frame: FactoryEventFrame): AskClose | null {
  const { kind, data } = frame;
  if ((kind !== 'ask.answered' && kind !== 'ask.withdrawn' && kind !== 'ask.expired') || typeof data.ask_id !== 'string') return null;
  return {
    ask_id: data.ask_id,
    opened_seq: hasOpeningSequence(data.opened_seq) ? data.opened_seq : null,
    state: kind === 'ask.withdrawn' ? 'withdrawn' : kind === 'ask.expired' ? 'expired'
      : data.answered_in === 'tab' ? 'answered_in_tab' : 'answered',
    decision: typeof data.decision === 'string' ? data.decision : null,
    answered_in: kind !== 'ask.answered' ? null : data.answered_in === 'tab' ? 'tab' : data.answered_in === 'auto' ? 'auto' : 'inbox',
    reason: typeof data.reason === 'string' ? data.reason : undefined,
    display: isAskKind(data.display_kind) && typeof data.display_summary === 'string'
      ? { kind: data.display_kind, summary: data.display_summary } : null,
    closed_at: frame.at,
  };
}

const askKinds: ReadonlySet<string> = new Set<AskKind>([
  'permission', 'question', 'plan_review', 'next_agent', 'sign_off', 'skill_stop', 'reaches_people', 'repository_add',
  'rule_proposal', 'work_item_change', 'memory_change', 'session_close', 'kept_ask', ...COORDINATOR_LIFECYCLE_KINDS,
]);

function isAskKind(value: unknown): value is AskKind {
  return typeof value === 'string' && askKinds.has(value);
}

/* The questions an opening's preview carries, read as the snapshot reads
   them, so History words a Claude Code agent's own question from its text.
   A preview the stream cut to another shape carries none. */
function previewQuestions(value: unknown): AskQuestion[] {
  try {
    return askQuestions(value);
  } catch (error) {
    if (error instanceof MalformedBody) return [];
    throw error;
  }
}

/* The ask a kept card's opening copies, from the frame's `kept.kept_from`,
   or null for any other frame. The stream's preview of `kept` may be cut,
   so the id is all the window reads of it. */
function keptFromFrame({ kind, data }: FactoryEventFrame): string | null {
  const { kept } = data;
  if (kind !== 'ask.opened' || data.kind !== 'kept_ask' || typeof kept !== 'object' || kept === null || !('kept_from' in kept)) return null;
  return typeof kept.kept_from === 'string' && kept.kept_from ? kept.kept_from : null;
}

/** A short-lived opening may never appear in a snapshot. Keep its historical
 * label for a later close. Only a snapshot can supply an actionable card, so
 * a kept card's preview carries no `kept` and offers no action. */
function openingPreview({ project_id: project, work_item_id: workItem, source, seq, data }: FactoryEventFrame): FactoryAsk | undefined {
  if (project === null || typeof data.ask_id !== 'string' || !data.ask_id || !isAskKind(data.kind)
    || typeof data.summary !== 'string' || typeof data.opened_at !== 'string'
    || !Number.isFinite(Date.parse(data.opened_at))) return;
  return {
    ask_id: data.ask_id, opened_seq: seq, project_id: project, kind: data.kind, summary: data.summary,
    harness: HARNESSES.find(harness => harness === data.harness) ?? null,
    source,
    session_id: typeof data.session_id === 'string' ? data.session_id : null,
    work_item_id: workItem,
    agent_name: null, state: 'open', opened_at: data.opened_at,
    expires_at: typeof data.expires_at === 'string' && Number.isFinite(Date.parse(data.expires_at)) ? data.expires_at : null,
    expiry_effect: data.expiry_effect === 'model_told' || data.expiry_effect === 'deny'
      || data.expiry_effect === 'tab_dialog' || data.expiry_effect === 'no_answer' ? data.expiry_effect : null,
    questions: previewQuestions(data.questions), grant: null, secret: data.secret === true, answerable_in: [],
    sent_at: null, refused_at: null, decision: null, repeatedly_asking: false,
    repeatedly_asking_until: null, queue_blocked: false,
    /* A page question's opening names its page and item but not the page's
       title, which the snapshot read every ask frame triggers brings. */
    ...(typeof data.page_id === 'string' && data.page_id && {
      page_id: data.page_id,
      line: typeof data.line === 'number' && Number.isSafeInteger(data.line) && data.line > 0 ? data.line : null,
      item_key: typeof data.item_key === 'string' ? data.item_key : null,
    }),
  };
}

/* The kind of the one event that joins a session to a work item. It names
   both, and the sidecar appends it at the go that joins them
   (go_write_in_transaction in cowork-server's cowork/factory/launches.py)
   and at a relaunch, which keeps the launch's work item
   (_relaunch_in_transaction in cowork/factory/relaunch.py). */
const SESSION_JOIN_KIND = 'session.launching';

/* The longest a frame the Inbox shows waits for the snapshot read it
   triggers; frames in that window share one read. */
export const INBOX_FRAME_READ_MS = 250;
/* The same for a `usage.request` frame while a view follows costs: a busy
   agent settles several requests a second, and each would otherwise read the
   whole snapshot. */
export const INBOX_USAGE_READ_MS = 1_000;

interface FactoryAsksOptions {
  enabled?: boolean;
  /* The Inbox shows this snapshot, so a change of any kind but the ignored
     ones reads it again, within INBOX_FRAME_READ_MS. A `usage.request` frame
     reads it within INBOX_USAGE_READ_MS while a view follows costs
     (followUsage). */
  followInbox?: boolean;
}

/* For each work item and each Library page that a `report.written` frame
   named, how many snapshot reads landed after such a frame: one read counts
   each of them once, however many frames named it. A frame for a work item's
   User story counts its page and not its work item, since the work item's page
   list leaves it out. A work item's page lists its pages again when the
   count of its work item moves (workItemPagesRead), and reads its User story
   again when that count or the count of that page moves (workItemFileRead),
   so a version saved to another work item's page reads nothing there. */
export interface LibraryWrites {
  readonly workItems: ReadonlyMap<string, number>;
  readonly pages: ReadonlyMap<string, number>;
}

const NO_LIBRARY_WRITES: LibraryWrites = { workItems: new Map(), pages: new Map() };

/* The kind of a work item's User story, as a `report.written` frame's
   `report_kind` names it. */
const USER_STORY_KIND: PageKind = 'user_story';

/* `counts` with each of `ids` counted once more. */
function countedOnce(counts: ReadonlyMap<string, number>, ids: ReadonlySet<string>): ReadonlyMap<string, number> {
  if (!ids.size) return counts;
  const next = new Map(counts);
  for (const id of ids) next.set(id, (next.get(id) ?? 0) + 1);
  return next;
}

/** Mount once per active Factory store and pass its projection to each view.
 * Each listener of `subscribeStoreMoved` hears each change the factory's
 * stream reports, an ask's or any other but a model request's telemetry or a
 * tray send's change (IGNORED_FRAME_KINDS), and a store that another one
 * replaced, so a view that reads more than asks reads again with no stream
 * of its own, and every view of the window shares this one store's reads. `live` is true while the view follows an
 * open stream and has read the store since it opened, the state an answer
 * needs. `workItemChanges` counts the frames that name each work item, a
 * tray send's and a comment's included, but not a model request's telemetry
 * (WorkItemFrameCounter). `fileRead` counts the snapshot reads after which
 * any Library file may differ, and `libraryWrites` the reads after a
 * `report.written` frame, by the page it named and by the work item it
 * named for a page other than a note (LibraryWrites).
 * The snapshot and the stream answer with no owner, so a dropped stream
 * tries again every second whether or not Factory is signed out, and
 * signing in (useFactorySignedOut) reads again at once. */
export function useFactoryAsks(storeKey?: string, { enabled = true, followInbox = false }: FactoryAsksOptions = {}) {
  /* The views that hear each move of the store (subscribeStoreMoved). */
  const storeMovedListeners = useRef(new Set<() => void>());
  const signedOut = useFactorySignedOut();
  const [snapshot, setSnapshot] = useState<InboxSnapshot | null>(null);
  const [fileRead, setFileRead] = useState(0);
  const [libraryWrites, setLibraryWrites] = useState(NO_LIBRARY_WRITES);
  const [syncedAt, setSyncedAt] = useState<number | null>(null);
  /* Counts the event stream's opens: each is a new connection, perhaps to a sidecar that restarted. */
  const [streamOpens, setStreamOpens] = useState(0);
  const [asks, setAsks] = useState<FactoryAsk[]>([]);
  const [error, setError] = useState(false);
  const [loading, setLoading] = useState(enabled);
  const [live, setLive] = useState(false);
  const [workItemChanges] = useState(() => new WorkItemFrameCounter());
  const refresh = useRef<() => void>(() => {});
  const receivedAnswer = useRef<(result: AnswerReceipt, body: AskAnswer) => void>(() => {});
  /* The answers on their way, by ask id: the opening each one answers, which an ask that a failed launch
     opened again doesn't share with its earlier openings. */
  const sending = useRef(new Map<string, FactoryAsk['opened_seq']>());
  /* The open asks whose answer the sidecar refused as moved_on, by
     askProjectionKey. The store keeps the mark rather than the card, so a card
     mounted again, as after the user leaves its page and comes back, keeps its
     answers off until the ask closes. */
  const movedOn = useRef(new Set<string>());
  /* When this window sent an answer to each open Anton ask, by
     askProjectionKey. Anton's answer route keeps no sent_at on the ask, so the
     store keeps the mark, as it keeps a moved_on mark, until the ask closes. */
  const antonSent = useRef(new Map<string, string>());
  const sendQueue = useSendQueueStore();
  const showPending = useRef<() => void>(() => {});
  const store = useMemo(() => ({ key: storeKey, enabled, followInbox }), [storeKey, enabled, followInbox]);
  /* Another store starts from nothing. The reset follows the store during
     render, React's pattern for state that follows a prop, so no render shows
     the last store's asks. */
  const [stateStore, setStateStore] = useState(store);
  if (stateStore !== store) {
    setStateStore(store);
    setSnapshot(null);
    setSyncedAt(null);
    setAsks([]);
    setError(false);
    setLoading(store.enabled);
    setLive(false);
  }
  const activeStore = useRef(store);
  const activeAnswerSignal = useRef<AbortSignal | null>(null);
  /* The store's epoch that the active answer signal belongs to. */
  const answerEpoch = useRef<number | undefined>(undefined);
  const openById = useRef<(id: string) => FactoryAsk | undefined>(() => undefined);
  /* The last row this view holds for an ask, open or closed. */
  const knownById = useRef<(id: string) => FactoryAsk | undefined>(() => undefined);

  const synchronized = useRef(false);
  /* How many mounted views follow `usage.request` frames (followUsage). */
  const usageFollowers = useRef(0);
  /* How many mounted views follow each part the state leaves out unless a
     read asks for it (followPart). */
  const partFollowers = useRef(new Map<FactoryStateInclude, number>());
  /* The running effect's read for a part's first follower. */
  const catchUpPart = useRef<((part: FactoryStateInclude) => void) | null>(null);
  /* The running effect's catch-up read for a first follower, while it follows
     a stream. */
  const catchUpUsage = useRef<(() => void) | null>(null);

  useLayoutEffect(() => {
    activeStore.current = store;
    if (!store.enabled) return;
    const controller = new AbortController();
    const { signal } = controller;
    let answerController: AbortController | undefined;
    let stream: FactoryStream | undefined;
    let openedStream: FactoryStream | undefined;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let deadlineTimer: ReturnType<typeof setTimeout> | undefined;
    let frameTimer: ReturnType<typeof setTimeout> | undefined;
    /* When the pending frame read runs, on performance.now()'s clock. */
    let frameDue = 0;
    let lastDeadline = 0;
    let writeVersion = 0;
    /* A reconnect or a state-only frame can change a Library note at the same
       event cursor. Coalesce these with the Inbox snapshot that follows them,
       which then counts as a file read (`fileRead`). */
    let filesChanged = true;
    /* The work items and Library pages that `report.written` frames named
       since the last snapshot landed: each names a version a session saved
       to a page, such as an agent's change to a work item's User story.
       The snapshot that follows them counts each once (`libraryWrites`). */
    let writtenItems = new Set<string>();
    let writtenPages = new Set<string>();
    let reading = false;
    let dirty = false;
    /* The parts the read in flight asks for. */
    let readingParts: readonly FactoryStateInclude[] = [];
    function storeMoved() {
      for (const listener of [...storeMovedListeners.current]) listener();
    }
    let epoch: number | undefined;
    let lastSnapshot: InboxSnapshot | null = null;
    /* Each Start's new row from the Start box's answer, kept until a read
       at or past its position holds it (withStartedRows). */
    let started: StartedRows[] = [];
    let lastSeq: number | undefined;
    let lastAskSeq = 0;
    /* Each session's work item, as the last snapshot names it, for a frame
       that names its session but no work item. A session that joined a work
       item since that snapshot is known by its launch's frame
       (SESSION_JOIN_KIND), until a snapshot lists it; the store's next epoch
       forgets those. Any other frame that names a session and a work item
       joins nothing: the coordinator works on no work item, and its append
       to one's User story names that work item and the coordinator's own
       session. */
    let sessionItems = new Map<string, string>();
    const joinedItems = new Map<string, string>();
    /* Keep the card when its resolution arrives on the stream. Snapshots can
       also restore recently expired MCP questions after the window reopens. */
    const seen = new Map<string, FactoryAsk>();
    openById.current = id => Array.from(seen.values()).find(row => row.ask_id === id);
    const announcements = new Map<string, { opened: boolean; minute: boolean }>();
    const previews = new Map<string, FactoryAsk>();
    const closed = new Map<string, FactoryAsk>();
    const recentHistory = new Map<string, FactoryAsk>();
    const disappeared = new Map<string, FactoryAsk>();
    /* The asks that kept cards' openings on the stream copy, in this epoch.
       With the kept cards this view holds, they name the closed originals
       that stay hidden beside their cards (keptOriginalIds). */
    const streamKeptFrom = new Set<string>();
    /* A snapshot read or the stream's close can move an ask out of the open
       cards at any moment, so a lookup by id reads the closed rows too. */
    function rowById(id: string) {
      return [seen, disappeared, closed].map(rows => Array.from(rows.values()).find(candidate => candidate.ask_id === id))
        .find(Boolean);
    }
    knownById.current = rowById;
    /* The text the user sent for each page question this window answered, by
       its projection key. No event carries it, and the answer's receipt, its
       `ask.answered` frame and a snapshot read that no longer lists the ask
       can come in any order, so whichever closes the card adds the text. */
    const sentText = new Map<string, string>();
    /* The title and description each ticket this window created was sent
       with, by its projection key, which the sidecar stores as the ticket's
       `published` text. No receipt or event carries it back either, so it
       closes the card the same way. */
    const sentTickets = new Map<string, LinearTicketDraft>();
    sending.current = new Map();
    movedOn.current = new Set();
    antonSent.current = new Map();
    synchronized.current = false;

    /* `synchronized` for the answers, which read it at click time, and
       `live` for the views. */
    function synchronize(value: boolean) {
      synchronized.current = value;
      setLive(value);
    }

    function remember(map: Map<string, FactoryAsk>, ask: FactoryAsk) {
      map.set(askProjectionKey(ask), ask);
      /* Only the open queue is unbounded. Keep the most recent cards that
         this view saw disappear or close, so it can display the outcome. */
      if (map.size > 50) map.delete(map.keys().next().value!);
    }

    /* Closes a card, with the text the user sent when it is a page question
       this window answered or a ticket this window created. */
    function rememberClosed(ask: FactoryAsk) {
      const rowKey = askProjectionKey(ask);
      const text = ask.state === 'answered' && isPageQuestion(ask) ? sentText.get(rowKey) : undefined;
      const ticket = ask.state === 'answered' && ask.linear_write?.kind === 'ticket' ? ask.linear_write : null;
      const published = ticket && sentTickets.get(rowKey);
      remember(closed, { ...ask, ...(text !== undefined && { answer_text: text }), ...(published && { linear_write: { ...ticket, published } }) });
    }

    function legacyCloseKey(askId: string) {
      const idKey = askProjectionKey({ ask_id: askId });
      // Older snapshots lack opening sequences. Prefer their exact record;
      // a preview's ID can be redacted or shortened for stream display.
      if (seen.has(idKey) || disappeared.has(idKey) || closed.has(idKey)) return idKey;
      let match: string | undefined;
      for (const rows of [seen, disappeared, closed, previews]) {
        for (const [rowKey, row] of rows) {
          if (row.ask_id !== askId) continue;
          if (match && match !== rowKey) return;
          match = rowKey;
        }
      }
      return match;
    }

    function show() {
      const copied = keptOriginalIds([...seen.values(), ...closed.values(), ...recentHistory.values()]);
      for (const id of streamKeptFrom) copied.add(id);
      /* A closed ask that a kept card copies stays hidden: the card shows it. */
      const terminal = new Map([...closed, ...recentHistory].filter(([, ask]) => !copied.has(ask.ask_id)));
      setAsks([...seen.values()].map<FactoryAsk>(ask => {
        const rowKey = askProjectionKey(ask);
        let announcementState = announcements.get(rowKey);
        if (!announcementState) {
          announcementState = { opened: false, minute: false };
          announcements.set(rowKey, announcementState);
        }
        const sentHere = antonSent.current.get(rowKey);
        const untypedNote = readUntypedNote(store.key, epoch, rowKey);
        return { ...ask, storeEpoch: epoch, announcementState, disconnected: !synchronized.current,
          submitting: sending.current.has(ask.ask_id), movedOn: movedOn.current.has(rowKey),
          ...(sentHere && !ask.sent_at && { sent_at: sentHere }), ...(untypedNote && { untypedNote }) };
      }).concat(Array.from(terminal.values(), ask => {
        const kept = readUntypedNote(store.key, epoch, askProjectionKey(ask));
        /* A plan that a window approved outside its tab shows no input of a
           failed approval that would restart its agent: the sidecar took
           that approval, and the restart types the input after the go's
           line. A plan that closed any other way, Auto's approval included,
           took no such approval, so its card asks the user to type the
           input. */
        const restartTypes = kept?.outcome.kind === 'answer_failed' && kept.outcome.restart
          && ask.state === 'answered' && ask.decision === 'plan_accepted' && ask.answered_in !== 'auto';
        const untypedNote = restartTypes ? undefined : kept;
        /* A Start's ask closes with its answer, before its launch ends. */
        return { ...ask, storeEpoch: epoch, disconnected: !synchronized.current, ...(sending.current.has(ask.ask_id) && sending.current.get(ask.ask_id) === ask.opened_seq && { submitting: true }),
          ...(untypedNote && { untypedNote }) };
      })));
    }

    function scheduleRefresh(rows: FactoryAsk[]) {
      clearTimeout(deadlineTimer);
      let next = Infinity;
      for (const row of rows) {
        const deadlines = [];
        for (const at of [row.repeatedly_asking_until, row.expires_at]) if (at) deadlines.push(Date.parse(at));
        /* The sidecar asks an engine's broker whether it still waits only once
           ENGINE_RECORD_GRACE passes the deadline, so the view reads again then. */
        if (row.expires_at && isEngineAsk(row)) deadlines.push(Date.parse(row.expires_at) + ENGINE_RECORD_GRACE_MS);
        for (const deadline of deadlines) if (deadline > lastDeadline && deadline < next) next = deadline;
      }
      if (next !== Infinity) deadlineTimer = setTimeout(() => {
        /* SQLite retains microseconds; Date.parse rounds down to milliseconds. */
        if (Date.now() >= next) lastDeadline = next;
        void read();
      }, Math.min(2_147_483_647, Math.max(1, next + 1 - Date.now())));
    }

    function reconnect() {
      clearTimeout(frameTimer);
      frameTimer = undefined;
      stream?.close();
      stream = undefined;
      openedStream = undefined;
      if (synchronized.current) setSyncedAt(Date.now());
      synchronize(false);
      if (signal.aborted) return;
      show();
      setError(true);
      if (retry !== undefined) return;
      retry = setTimeout(() => {
        retry = undefined;
        void read();
      }, 1000);
    }

    // Coalesce Inbox activity while permission events and their receipts stay
    // immediate. Frames inside one window share its read, and a frame with a
    // shorter window brings a pending read forward.
    function readSoon(delay = INBOX_FRAME_READ_MS) {
      const due = performance.now() + delay;
      if (frameTimer !== undefined && frameDue <= due) return;
      clearTimeout(frameTimer);
      frameDue = due;
      frameTimer = setTimeout(() => { frameTimer = undefined; void read(); }, delay);
    }

    function subscribe(snapshot: FactoryAskSnapshot) {
      /* A temporary disconnect can hide an answer event. Resume from the last
         consumed sequence so the view can still show who answered the ask. */
      lastSeq ??= snapshot.as_of_seq;
      const source = openFactoryStream(snapshot.epoch, lastSeq);
      stream = source;
      source.onopen = () => {
        if (stream !== source) return;
        openedStream = source;
        filesChanged = true;
        setStreamOpens(opens => opens + 1);
        void read();
      };
      source.onerror = () => { if (!signal.aborted && stream === source) reconnect(); };
      source.addEventListener('factory-state-changed', () => {
        if (stream !== source) return;
        filesChanged = true;
        storeMoved();
        if (store.followInbox) readSoon();
        else void read();
      });
      source.addEventListener('factory-event', event => {
        if (signal.aborted || stream !== source) return;
        const frame = parseEventFrame(event.data);
        if (!frame) {
          lastSeq = undefined;
          reconnect();
          return;
        }
        if (lastSeq !== undefined && frame.seq <= lastSeq) return;
        lastSeq = frame.seq;
        const session = frame.session_id;
        if (frame.kind === SESSION_JOIN_KIND && session !== null && frame.work_item_id !== null) joinedItems.set(session, frame.work_item_id);
        const workItem = frame.work_item_id ?? (session === null ? undefined : sessionItems.get(session) ?? joinedItems.get(session));
        if (workItem) workItemChanges.count(workItem, frame.kind);
        if (!IGNORED_FRAME_KINDS.has(frame.kind)) storeMoved();
        if (!frame.kind.startsWith('ask.') && frame.kind !== 'security.denied') {
          /* A text send record and a to-do's comment change no Inbox row,
             and their views follow them themselves. A tray send changes one
             only once answered: it marks its work item New (`new_line` in
             cowork-server's cowork/factory/inbox_new.py). A settled request
             changes only costs, so it reads only while a view shows them,
             and at most once per INBOX_USAGE_READ_MS. */
          if (frame.kind === 'send_record.changed' || frame.kind === 'work_item.comment_added') return;
          if (frame.kind === 'tray_send.changed' && frame.data.state !== 'answered') return;
          /* A version a session saved to a Library page, such as an agent's
             change to a work item's User story, changes a file that no
             Inbox row holds. The snapshot read this frame brings counts its
             work item and its page (`libraryWrites`), so the pages that show
             them read their files again, and no other page does. A User
             story's version counts its page only (LibraryWrites). A frame whose
             fields don't match ReportWritten counts nothing. */
          if (frame.written) {
            const { work_item_id: writtenItem, report_kind: writtenKind } = frame.written;
            if (writtenItem !== null && writtenKind !== USER_STORY_KIND) writtenItems.add(writtenItem);
            writtenPages.add(frame.written.page_id);
          }
          const usage = frame.kind === 'usage.request';
          if (store.followInbox && (!usage || usageFollowers.current > 0)) {
            readSoon(usage ? INBOX_USAGE_READ_MS : INBOX_FRAME_READ_MS);
          }
          return;
        }
        lastAskSeq = frame.seq;
        if (frame.kind === 'ask.opened') {
          const keptFrom = keptFromFrame(frame);
          if (keptFrom !== null) streamKeptFrom.add(keptFrom);
          // The opening's producer is the event's own source, not a data field.
          const preview = openingPreview(frame);
          if (preview) {
            const rowKey = askProjectionKey(preview);
            if (!seen.has(rowKey) && !closed.has(rowKey)) previews.set(rowKey, preview);
          }
        }
        const close = askClose(frame);
        if (close) {
          // The terminal frame's display ID need not equal the snapshot ID.
          // An explicit sequence must never fall back to another ask's text.
          const rowKey = close.opened_seq !== null ? askProjectionKey(close) : legacyCloseKey(close.ask_id);
          const previous = rowKey && (seen.get(rowKey) ?? disappeared.get(rowKey) ?? closed.get(rowKey) ?? previews.get(rowKey));
          if (previous) {
            seen.delete(rowKey);
            disappeared.delete(rowKey);
            previews.delete(rowKey);
            if (close.opened_seq === null && !hasOpeningSequence(previous.opened_seq)) {
              // An older snapshot and close can both lack the sequence even
              // though we saw their SSE opening earlier in the same epoch.
              for (const [previewKey, preview] of previews) {
                if (preview.ask_id === previous.ask_id && preview.project_id === previous.project_id
                  && preview.opened_at === previous.opened_at && preview.kind === previous.kind) previews.delete(previewKey);
              }
            }
            announcements.delete(rowKey);
            /* A notification can gain its definitive label while this window is offline. */
            const display = close.display && { ...close.display, grant: previous.kind === close.display.kind ? previous.grant : null };
            rememberClosed({ ...previous, ...display, state: close.state, decision: close.decision, answered_in: close.answered_in,
              withdrawal_reason: close.reason, closed_at: close.closed_at });
            show();
          }
        }
        void read();
      });
    }

    async function read() {
      if (signal.aborted) return;
      clearTimeout(frameTimer);
      frameTimer = undefined;
      if (reading) { dirty = true; return; }
      reading = true;
      try {
        do {
          dirty = false;
          const before = writeVersion;
          const source = stream;
          const connection = openedStream;
          const parts = [...partFollowers.current].flatMap(([part, count]) => (count > 0 ? [part] : []));
          readingParts = parts;
          let snapshot = await getAskSnapshot(signal, parts);
          if (signal.aborted || retry !== undefined) return;
          if (source !== stream || writeVersion !== before) {
            dirty = true;
            continue;
          }
          if (epoch === snapshot.epoch && stream && snapshot.as_of_seq < lastAskSeq) {
            /* Do not re-enable a card from before its latest ask or security event. */
            dirty = true;
            continue;
          }
          if (epoch !== snapshot.epoch || (!stream && lastSeq !== undefined && snapshot.as_of_seq < lastSeq)) {
            /* A restore replaced the store: nothing in it continues from what
               this view heard, and no frame tells of the change. */
            if (epoch !== undefined) storeMoved();
            // A restored store may reuse both the ask ID and the opening sequence.
            // Its pending answers belong to a new generation even in the same window.
            answerController?.abort();
            answerController = new AbortController();
            activeAnswerSignal.current = answerController.signal;
            answerEpoch.current = snapshot.epoch;
            sending.current = new Map();
            movedOn.current = new Set();
            antonSent.current = new Map();
            /* At the epoch this view already read, the restore only took
               the sequences back. */
            resetUntypedNotes(store.key, snapshot.epoch, epoch === snapshot.epoch);
            closed.clear();
            sentText.clear();
            sentTickets.clear();
            previews.clear();
            streamKeptFrom.clear();
            announcements.clear();
            disappeared.clear();
            seen.clear();
            stream?.close();
            stream = undefined;
            openedStream = undefined;
            synchronize(false);
            lastAskSeq = 0;
            lastDeadline = 0;
            lastSeq = undefined;
            joinedItems.clear();
          }
          started = started.filter(rows => startedAhead(rows, snapshot));
          snapshot = withStartedRows(snapshot, started);
          epoch = snapshot.epoch;
          lastSnapshot = snapshot;
          setSnapshot(snapshot);
          sessionItems = new Map(snapshot.sessions.flatMap(row => (row.work_item_id ? [[row.session_id, row.work_item_id]] : [])));
          if (filesChanged) {
            filesChanged = false;
            setFileRead(read => read + 1);
          }
          if (writtenItems.size || writtenPages.size) {
            const items = writtenItems;
            const pages = writtenPages;
            writtenItems = new Set();
            writtenPages = new Set();
            setLibraryWrites(writes => ({ workItems: countedOnce(writes.workItems, items), pages: countedOnce(writes.pages, pages) }));
          }
          recentHistory.clear();
          /* An expired MCP question, an engine ask its engine's own record
             expired, and an Anton ask Anton stopped waiting on close to one
             row after a reload too, at the time the snapshot's closed_at names. */
          for (const expired of snapshot.recent_expired_asks ?? []) {
            if (expired.state !== 'expired' || !(isAgentQuestion(expired) || isEngineAsk(expired) || isAntonAsk(expired))) continue;
            recentHistory.set(askProjectionKey(expired), expired);
          }
          /* An Anton or Codex engine ask that a quit or restart withdrew
             closes as "Cowork restarted" in a window opened after the
             relaunch too, which never heard its ask.withdrawn: the snapshot
             names the close's time and reason. */
          for (const restarted of snapshot.recent_restarted_asks ?? []) {
            if (restarted.state !== 'withdrawn' || !(isEngineAsk(restarted) || isAntonAsk(restarted))) continue;
            recentHistory.set(askProjectionKey(restarted), restarted);
          }
          for (const saved of snapshot.recent_rule_saves ?? []) {
            if (saved.kind === 'rule_proposal' && saved.state === 'answered') {
              recentHistory.set(askProjectionKey(saved), { ...saved, undoAvailable: true });
            }
          }
          /* An answered change card shows its rows' results, and its Undo
             while the field holds the applied value, in a window opened
             after the answer too. */
          for (const card of snapshot.recent_change_cards ?? []) recentHistory.set(askProjectionKey(card), card);
          const openKeys = new Set(snapshot.open_asks.map(askProjectionKey));
          for (const [rowKey, row] of seen) {
            if (!openKeys.has(rowKey)) {
              remember(disappeared, row);
              announcements.delete(rowKey);
            }
          }
          seen.clear();
          for (const ask of snapshot.open_asks) {
            const rowKey = askProjectionKey(ask);
            previews.delete(rowKey);
            if (!closed.has(rowKey)) seen.set(rowKey, ask);
          }
          /* A moved_on mark lasts while its ask stays open. */
          for (const rowKey of movedOn.current) {
            if (!seen.has(rowKey)) movedOn.current.delete(rowKey);
          }
          for (const rowKey of antonSent.current.keys()) {
            if (!seen.has(rowKey)) antonSent.current.delete(rowKey);
          }
          scheduleRefresh(snapshot.open_asks);
          if (connection && connection === openedStream) {
            synchronize(true);
            setSyncedAt(Date.now());
            setError(false);
          }
          show();
          if (!stream) subscribe(snapshot);
        } while (dirty && !signal.aborted);
      } catch {
        if (!signal.aborted) reconnect();
      } finally {
        reading = false;
        if (!signal.aborted) setLoading(false);
      }
    }
    refresh.current = () => {
      clearTimeout(retry);
      retry = undefined;
      void read();
    };
    showPending.current = show;
    /* A note that any view of the window keeps or drops shows on this view's
       copy of the card too. */
    const stopNotes = subscribeUntypedNotes(show);
    /* A Start that queued, and a queue that ended, show from the sidecar's own rows. */
    const stopQueue = subscribeQueueChanges(() => refresh.current());
    /* A Start's new row shows from the Start box's answer, before the next
       read of the state, and stays through reads that come before it. */
    const stopStarted = subscribeStartedRows(rows => {
      started = [...started, rows];
      if (!lastSnapshot) return;
      const shown = withStartedRows(lastSnapshot, [rows]);
      if (shown === lastSnapshot) return;
      lastSnapshot = shown;
      setSnapshot(shown);
      for (const row of rows.open_asks) {
        const rowKey = askProjectionKey(row);
        if (!closed.has(rowKey) && !seen.has(rowKey)) seen.set(rowKey, row);
      }
      show();
    });
    receivedAnswer.current = (result, body) => {
      writeVersion++;
      const answerText = result.state === 'answered' && 'answers' in body ? body.answers[0]?.text ?? null : null;
      /* A snapshot read or the stream's close can come before the answer's
         receipt and move the row out of the open cards. */
      const row = rowById(result.ask_id);
      if (!row || ('opened_seq' in body && body.opened_seq !== row.opened_seq)) return;
      const rowKey = askProjectionKey(row);
      if (answerText !== null && isPageQuestion(row)) {
        sentText.set(rowKey, answerText);
        if (sentText.size > 50) sentText.delete(sentText.keys().next().value!);
      }
      if (result.state === 'answered' && 'title' in body && row.linear_write?.kind === 'ticket') {
        sentTickets.set(rowKey, { title: body.title, description: body.description });
        if (sentTickets.size > 50) sentTickets.delete(sentTickets.keys().next().value!);
      }
      if (!seen.has(rowKey)) {
        const shut = closed.get(rowKey);
        if (shut) rememberClosed(shut);
      } else if (result.state === 'open') seen.set(rowKey, { ...row, sent_at: result.sent_at ?? row.sent_at });
      else {
        seen.delete(rowKey);
        announcements.delete(rowKey);
        rememberClosed({ ...row, state: result.state, decision: 'decision' in body ? body.decision : null });
      }
      show();
    };
    function focus() { void read(); }
    window.addEventListener('focus', focus);
    /* Before the first snapshot, or while the stream reconnects, the next
       read already brings the costs up to date. */
    catchUpUsage.current = () => { if (stream && store.followInbox) readSoon(); };
    /* A part's first follower reads at once, since the snapshot it holds
       left the part out. Before the first snapshot, that read asks for it. A
       part the shown snapshot already holds needs no read, unless a read in
       flight left it out: that read replaces the snapshot, so the loop reads
       again with the part. */
    catchUpPart.current = part => {
      if (!snapshotHolds(lastSnapshot, part) || (reading && !readingParts.includes(part))) void read();
    };
    void read();
    return () => {
      controller.abort();
      answerController?.abort();
      stopNotes();
      stopQueue();
      stopStarted();
      stream?.close();
      clearTimeout(retry);
      clearTimeout(deadlineTimer);
      clearTimeout(frameTimer);
      window.removeEventListener('focus', focus);
      catchUpUsage.current = null;
      catchUpPart.current = null;
      if (activeStore.current === store) {
        synchronized.current = false;
        activeAnswerSignal.current = null;
        refresh.current = () => {};
        receivedAnswer.current = () => {};
        showPending.current = () => {};
      }
    };
  }, [store, workItemChanges]);

  /* Signing in reads again at once: the sidecar starts again with the owner. */
  const wasSignedOut = useRef(signedOut);
  useEffect(() => {
    if (wasSignedOut.current && !signedOut) refresh.current();
    wasSignedOut.current = signedOut;
  }, [signedOut]);

  /* Plan input that the send queue gives back unsent becomes its plan's
     note, whichever view of the window answered the plan. */
  useEffect(() => {
    if (!enabled) return;
    const claim = () => claimReturnedNotes(sendQueue);
    const stop = sendQueue.subscribe(claim);
    claim();
    return stop;
  }, [sendQueue, enabled]);

  /* Types an approved plan's input through desktop main's send queue, from the
     coordinator's panel box for the coordinator and from Chat's box for a
     work item's agent, where words a queue gives back belong. Queued input is
     followed until the queue gives it back (claimReturnedNotes). The note
     belongs to its store's notes (PlanNoteTarget), not to this view, so an
     outcome that lands after this view unmounts or moves to another store
     still shows on every copy of the plan in its own store, and one that
     lands after a restore goes. */
  const typePlanNote = useCallback(async (row: FactoryAsk, sessionId: string, note: string, target: PlanNoteTarget) => {
    let outcome: SendTypeOutcome;
    try {
      outcome = await sendQueue.type({ sessionId, box: row.work_item_id === null ? 'dock' : 'chat_view', text: note });
    } catch {
      outcome = { kind: 'failed', failure: 'unavailable' };
    }
    if (outcome.kind === 'queued') {
      followQueuedNote(outcome.id, target);
      claimReturnedNotes(sendQueue);
    } else if (outcome.kind === 'refused' || outcome.kind === 'failed') keepUntypedNote(target, { note, outcome });
  }, [sendQueue]);

  const sendAnswer = useCallback(async (askId: string, body: AskAnswer, shownChecks?: ShownChecks, branch?: BranchTarget, worktree?: WorktreeTarget,
    codexCheckouts?: readonly CodexCheckout[], { source, workItemId: openedOn }: AnswerOptions = {}) => {
    const signal = activeAnswerSignal.current;
    const epoch = answerEpoch.current;
    if (activeStore.current !== store || !signal || signal.aborted || epoch === undefined) throw new AnswerNotSent('Factory store changed');
    if (!synchronized.current) throw new AnswerNotSent('Factory is reconnecting');
    if (sending.current.has(askId)) {
      if ('decision' in body && body.decision === 'start') throw new AnswerNotSent('Launch already in progress');
      return;
    }
    const opening = openById.current(askId);
    sending.current.set(askId, 'opened_seq' in body ? body.opened_seq : opening?.opened_seq);
    showPending.current();
    /* A Claude Code agent's own plan, whose note keeps the input added to
       Approve plan when Cowork doesn't type it, and that input. */
    const plan = opening && isHookPlan(opening) ? planNoteTarget(store.key, epoch, askProjectionKey(opening)) : null;
    const planNote = plan && 'decision' in body && body.decision === 'plan_accepted' ? body.note : undefined;
    /* An Anton ask's answer and More time never go to the Factory's answer
       route. The ask may have closed since its card drew, so the check reads
       its last known row too. */
    const known = opening ?? knownById.current(askId);
    const anton = known && isAntonAsk(known) ? known : null;
    if (known) dropReplacedAsks(known);
    try {
      if ('more_time' in body) {
        if (!anton) throw new Error('More time is for an Anton ask');
        await requestMoreTime(askId, signal);
        return;
      }
      if (anton) {
        const result = await postAntonAskAnswer(anton, body, { source, signal });
        if (activeAnswerSignal.current !== signal) return;
        if (opening && result.sent_at) antonSent.current.set(askProjectionKey(opening), result.sent_at);
        receivedAnswer.current(result, body);
        return;
      }
      const submitted = 'pick' in body ? body : null;
      const workItemId = opening?.work_item_id ?? openedOn;
      if (submitted && workItemId && branch && opening?.handoff?.kind === 'next') {
        const launched = await factoryLaunch.launch(askId, undefined, {
          expectedOpenedSeq: submitted.opened_seq, ...shownChecks, branch, branchApproval: submitted, ...(worktree && { worktree }),
          ...launchHarness(submitted.pick, codexCheckouts, workItemId),
        });
        if (!launched.ok && launched.refusal.code === 'launch_failed' && launched.refusal.reason === 'agent_writes_code') {
          /* The start record keeps the launch's refusal, which this error drops. */
          endStart(askId, body, launched);
          throw new StartWorktreeUnavailable();
        }
        return launched;
      }
      const result = submitted && workItemId
        ? await postFirstStartAnswer(workItemId, askId, submitted, signal, opening?.handoff?.kind === 'next')
        : await postFactoryAnswer(askId, body, signal);
      /* The plan's note belongs to its store's notes (PlanNoteTarget), not
         to this view, so a receipt that lands after this view unmounted
         still types the input. */
      const typePlan = async () => {
        if (!plan) return;
        /* The sidecar took this answer, so a note that an earlier refused or
           failed Approve plan kept no longer holds. */
        dropUntypedNote(plan);
        if (!opening?.session_id) return;
        /* An approval that saved new picks held the agent in plan mode, and
           its process ends for a start again on them. The sidecar keeps the
           input and hands it to that start, which types it after the go's
           line (HeldPlanGo.note), so nothing types into the process that
           ends. The agent's row starts the restart (usePlanRestarts). */
        if (result.restart) return;
        /* The hook's allow that ends a Claude Code agent's plan mode carries
           no words, so the input added to Approve plan types into the
           agent's Terminal after the receipt, as the user's own words. A
           queued send types once the agent can take it. */
        if (planNote) await typePlanNote(opening, opening.session_id, planNote, plan);
      };
      if (activeAnswerSignal.current !== signal) {
        if (result.ask_id === askId) await typePlan();
        return;
      }
      if (result.ask_id !== askId) throw new Error('Unexpected ask receipt');
      receivedAnswer.current(result, body);
      await typePlan();
      const tab = lineTab(opening);
      const line = answerLine(opening, body);
      if (result.continue_line && tab && line) void sendLine(tab, askId, line);
      /* The accepted click belongs to this store. The card can disappear as
         soon as its answer reaches the event stream, even before this POST
         returns. Finish the launch here, independently of card rendering. */
      if (submitted && workItemId && result.state === 'answered') {
        return await factoryLaunch.launch(askId, undefined, { expectedOpenedSeq: submitted.opened_seq, ...shownChecks,
          ...launchHarness(submitted.pick, codexCheckouts, workItemId),
          ...(worktree && { worktree }), ...(branch && { branch }) });
      }
    } catch (error) {
      /* A lost response can follow a committed Sign off or plan answer. The
         sidecar's claim types only this agent's answered, due and unclaimed
         line (`claim_typed_line` in cowork-server's
         cowork/factory/sign_off_line.py, `claim_plan_line` in
         cowork/factory/plan_line.py), so the line is safe to try whether or
         not the answer committed. A Plan Sign off that the sidecar
         refused because the User story can't take the draft committed
         nothing, so no line is tried, and the card says why. */
      const tab = lineTab(opening);
      const line = answerLine(opening, body);
      if (line && tab && activeAnswerSignal.current === signal && !findingsWriteRefused(error) && !startDraftRefusal(opening, body, error)) {
        void sendLine(tab, askId, line);
      }
      /* The agent's own view answered first. The finally below shows the
         mark before the card hears of the refusal. */
      if (error instanceof AskAnswerRefused && error.reason === 'moved_on' && opening && activeAnswerSignal.current === signal) {
        movedOn.current.add(askProjectionKey(opening));
      }
      /* An answer that Cowork sent by itself was no click, so no note names it. */
      const gone = 'by_auto' in body || 'by_send_back' in body ? null : goneAsk(error);
      if (known && gone) recordReplacedAsk({ ask: known, closed: gone === 'closed' });
      /* The sidecar refused the Approve plan, or its POST failed, so Cowork
         typed none of its input: the plan's note keeps the words, also after
         this view unmounted and aborted the POST. An abort for a restore
         comes after resetUntypedNotes started the store's notes over, so
         keepUntypedNote refuses that note. An approval that would restart
         the agent and whose POST got no answer the sidecar gave, as when it
         failed, aborted or met a server error, keeps them only for the
         plan's field (`restart`): where the sidecar took it, the restart
         types them after the go's line (HeldPlanGo.note), so nothing asks
         the user to type them. A 4xx refusal, such as
         PLAN_RESTART_UNAVAILABLE, says the sidecar took no approval, and no
         restart types them. */
      if (plan && planNote) {
        const refused = error instanceof AskAnswerRefused && error.status < 500;
        const restart = 'restart' in body && body.restart !== undefined && !refused;
        keepUntypedNote(plan, { note: planNote, outcome: error instanceof AskAnswerRefused && error.reason
          ? { kind: 'answer_refused', refusal: error.reason } : { kind: 'answer_failed', ...(restart && { restart: true as const }) } });
      }
      throw error;
    } finally {
      if (activeAnswerSignal.current === signal) {
        sending.current.delete(askId);
        showPending.current();
        refresh.current();
      }
    }
  }, [store, typePlanNote]);

  /* The one path every card's click and the window's sender take. A hand-off's
     agent starts once, whichever copy of its card asks: while one start of the
     ask runs, only the answer that start sends goes out (startRecord.ts), also
     from another view's own useFactoryAsks, such as the coordinator's panel. A
     Start that no record began gets one here. */
  const answer = useCallback(async (...sent: Parameters<typeof sendAnswer>): ReturnType<typeof sendAnswer> => {
    const [askId, body, shownChecks] = sent;
    if (!('pick' in body) || startSends(askId, body)) return sendAnswer(...sent);
    if (startRuns(askId)) throw new AnswerNotSent('Launch already in progress');
    const opening = openById.current(askId);
    const run = opening ? recordHandoffStart(opening, body, answerEpoch.current, shownChecks?.acknowledgedWarnings ?? []) : null;
    try {
      const result = await sendAnswer(...sent);
      run?.ended(result);
      return result;
    } catch (cause) {
      run?.held(heldAnswer(cause));
      throw cause;
    }
  }, [sendAnswer]);

  const undoRuleSave = useCallback(async (askId: string) => {
    const signal = activeAnswerSignal.current;
    if (activeStore.current !== store || !signal || signal.aborted || !synchronized.current) {
      throw new Error('Factory store changed or is reconnecting');
    }
    const response = await authFetch(BASE + askRoute(askId, 'undo'), { method: 'POST', signal });
    if (!response.ok) throw await ruleRefusal(response);
    if (activeAnswerSignal.current === signal) refresh.current();
  }, [store]);

  const retry = useCallback(() => { refresh.current(); }, []);
  /* Calls `listener` on each move of the store, until the returned release. */
  const subscribeStoreMoved = useCallback((listener: () => void) => {
    storeMovedListeners.current.add(listener);
    return () => { storeMovedListeners.current.delete(listener); };
  }, []);
  /* Makes each `usage.request` frame read the snapshot again, for a view that
     shows costs, until the returned release. The first follower also reads
     once, since the frames before it read nothing. */
  const followUsage = useCallback(() => {
    usageFollowers.current += 1;
    if (usageFollowers.current === 1) catchUpUsage.current?.();
    let released = false;
    return () => {
      if (released) return;
      released = true;
      usageFollowers.current -= 1;
    };
  }, []);
  /* Makes each read ask for `part` (FACTORY_STATE_INCLUDES), for a view that
     shows it, until the returned release. The first follower also reads at
     once, unless the shown snapshot holds the part. Once the last one
     leaves, the next read leaves the part out. */
  const followPart = useCallback((part: FactoryStateInclude) => {
    const followers = partFollowers.current;
    followers.set(part, (followers.get(part) ?? 0) + 1);
    if (followers.get(part) === 1) catchUpPart.current?.(part);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      followers.set(part, (followers.get(part) ?? 1) - 1);
    };
  }, []);
  return {
    asks, loading, error, answer, undoRuleSave, snapshot, syncedAt, fileRead, libraryWrites, streamOpens, retry, followUsage, followPart, live,
    epoch: snapshot?.epoch, workItemChanges, subscribeStoreMoved,
  };
}

/* The window's one asks store as a view beside the Inbox reads it, such as
   the coordinator's chat, which keeps no store of its own. */
export type WindowAsks = Pick<ReturnType<typeof useFactoryAsks>,
  'asks' | 'answer' | 'undoRuleSave' | 'error' | 'snapshot' | 'subscribeStoreMoved' | 'followPart'>;

/* Follows `part` of the state while `when` holds (followPart) and the view
   it renders in shows: a kept view that doesn't show asks for nothing. Outside
   the workspace, such as the side bar, the view counts as shown. */
export function useFollowPart(followPart: ((part: FactoryStateInclude) => () => void) | undefined, part: FactoryStateInclude, when = true): void {
  const shown = useContext(WorkspaceViewShownContext);
  useEffect(() => (shown && when && followPart ? followPart(part) : undefined), [followPart, part, when, shown]);
}
