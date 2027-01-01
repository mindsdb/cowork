import { isAntonReopenReason, isOneOf, type FlowAgent, type StartHarness } from '../../../../shared/factory-contract';
import type { LaunchRefusal } from '../../../../shared/factory-launch';
import { waitsInQueue } from '../../../../shared/factory-queued-start';
import type { SignOffStart } from '../asks/signOffStarts';
import { ASK_REOPEN_REASONS, type AskReopenReason, type FactoryAsk } from '../asks/types';
import { leavesGo, startGoesOn, startRecordOf, type HeldBy, type StartRecord, type StartRecordState } from './startRecord';

/*
 * The start of each work item's next agent, as every list and page of the
 * window shows it, from the click that asks for it to the agent's launch or
 * the reason there was none. Three things say a start is there, in the order
 * they come: the sign-off's click (signOffStarts.ts), then the start's own
 * record (startRecord.ts), and last the ask, which the sidecar opens again
 * with the reason a launch failed after the go.
 */

/* Why a start ended without its agent: what its record keeps, or the reason
   the sidecar opened its ask again for. `again` where the window's sender
   starts the agent once what held it clears. */
export type StartEnd =
  | { readonly kind: 'refused'; readonly refusal: LaunchRefusal | { readonly code: 'launch_failed'; readonly reason: AskReopenReason } }
  | { readonly kind: 'held'; readonly held: HeldBy; readonly again?: true };

export interface HandoffStart {
  /* Names this start apart from the work item's other ones. */
  readonly id: string;
  readonly agent: FlowAgent;
  /* The harness it starts on, whose CLI a failure names. */
  readonly harness: StartHarness | undefined;
  /* The next-agent ask it answers, or null until the sign-off opens it. */
  readonly ask_id: string | null;
  /* The asks its click answers: the sign-off, and the ask that opens. */
  readonly answers: readonly string[];
  /* ISO time the click came, or, once the start ended, its ask opened. */
  readonly since: string;
  /* The start asked the sidecar, which then runs the branch step. */
  readonly asked: boolean;
  /* Null while the start runs. */
  readonly end: StartEnd | null;
}

/* Each work item's start, by the work item's id. */
export type HandoffStarts = ReadonlyMap<string, HandoffStart>;
export const NO_HANDOFF_STARTS: HandoffStarts = new Map();

/* An agent that started while Cowork still saves its tab, and a start that
   desktop main runs since before this window loaded: the start goes on. */
function endOf(state: StartRecordState): StartEnd | null {
  return state.kind === 'running' || (state.kind === 'refused' && startGoesOn(state.refusal)) ? null : state;
}

/** The open ask of a hand-off's next agent. A Send back's redo is one too. */
export function isHandoffStartAsk(ask: FactoryAsk): boolean {
  return ask.kind === 'next_agent' && ask.state === 'open' && ask.handoff?.kind === 'next';
}

/** Why the last start of the open hand-off ask `ask` ended without its agent,
 * or null while one runs and where none ended so. `record` is the ask's own
 * (startRecordOf). An ask opened again for the person's own edit of its card
 * failed at nothing. An answered one says why its saved go has no agent. A
 * queued one says what it waits on itself, until a click on it fails. */
export function startEndOf(ask: FactoryAsk, record: StartRecord | null): StartEnd | null {
  if (ask.state === 'answered') return savedGoEnd(record);
  if (!isHandoffStartAsk(ask)) return null;
  /* A start that waits in the queue hasn't ended, whatever the last one did. */
  if (waitsInQueue(ask)) return null;
  if (record) return endOf(record.state);
  if (ask.queued_start) return null;
  const reason = ask.launch_failure_reason;
  if (isAntonReopenReason(reason)) return { kind: 'refused', refusal: { code: 'go_refused', go: reason } };
  return isOneOf(ASK_REOPEN_REASONS, reason) ? { kind: 'refused', refusal: { code: 'launch_failed', reason } } : null;
}

/** Why the launch of a go the sidecar still holds started no agent, or null
 * where none was refused. */
export function savedGoEnd(record: StartRecord | null): StartEnd | null {
  return record && leavesGo(record) ? endOf(record.state) : null;
}

/** Whether the start made no branch because the work item names none of its
 * Project's several repositories, as the window's sender found or the branch
 * route answered. The person picks one first (HandoffRepositories). */
export function needsRepositories(end: StartEnd): boolean {
  return end.kind === 'held' ? end.held.by === 'repositories' && end.held.status === 'unselected'
    : end.refusal.code === 'branch_refused' && end.refusal.refusal.error === 'no_repository_selected';
}

/** Whether the window's sender starts the agent by itself once what held it
 * clears, so nothing failed and nobody has to act. */
export function startWaits(end: StartEnd): boolean {
  return end.kind === 'held' && end.again === true;
}

/** Whether the start failed. One that needs a repository first, or whose work
 * item's repositories changed since, waits for the person, as an ask that was
 * never started does. */
export function startFailed(end: StartEnd): boolean {
  return !startWaits(end) && !needsRepositories(end) && !(end.kind === 'held' && (end.held.by === 'reopened' || end.held.by === 'removed'));
}

function fromSignOff(start: SignOffStart, opened: FactoryAsk | undefined): HandoffStart {
  return {
    id: `sign-off:${start.ask_id}:${start.asked_at}`, agent: start.next_agent, harness: start.pick?.harness, ask_id: opened?.ask_id ?? null,
    answers: [start.ask_id, ...(opened ? [opened.ask_id] : [])],
    /* The click's time is on the window's monotonic clock. */
    since: new Date(Date.now() - (performance.now() - start.asked_at)).toISOString(), asked: false, end: null,
  };
}

function fromRecord({ ask_id, agent, pick, state }: StartRecord): HandoffStart {
  const running = state.kind === 'running' ? state : null;
  const since = state.kind === 'held' ? undefined : state.since;
  return {
    id: `start:${ask_id}:${running?.since ?? ''}`, agent, harness: pick.harness, ask_id, answers: [ask_id],
    since: new Date(since ?? Date.now()).toISOString(), asked: running?.stage !== 'checking', end: null,
  };
}

/** The start of each work item, from the store's open asks, the window's
 * start records and the starts its sign-offs asked for. A Send back's redo
 * keeps its own words, so it is none of these. */
export function handoffStarts(asks: readonly FactoryAsk[], epoch: number | undefined, records: readonly StartRecord[],
  signOffs: readonly SignOffStart[]): HandoffStarts {
  const found = new Map<string, HandoffStart>();
  const open = asks.filter(ask => isHandoffStartAsk(ask) && !ask.handoff?.sent_back);
  for (const ask of open) {
    const record = startRecordOf(ask);
    const end = startEndOf(ask, record);
    if (!end || !ask.work_item_id || !ask.proposal) continue;
    found.set(ask.work_item_id, { id: `end:${ask.ask_id}:${ask.opened_seq ?? ''}`, agent: ask.proposal.flow_agent,
      harness: (record?.pick ?? ask.proposal).harness, ask_id: ask.ask_id,
      answers: [ask.ask_id], since: ask.opened_at, asked: true, end });
  }
  for (const start of signOffs) {
    found.set(start.work_item_id, fromSignOff(start, open.find(ask => ask.project_id === start.project_id
      && ask.work_item_id === start.work_item_id && ask.session_id === start.session_id)));
  }
  for (const record of records) {
    const redo = asks.some(ask => ask.ask_id === record.ask_id && ask.handoff?.sent_back);
    if (record.work_item_id === null || redo || endOf(record.state) || (epoch !== undefined && record.store_epoch !== undefined && record.store_epoch !== epoch)) continue;
    found.set(record.work_item_id, fromRecord(record));
  }
  return found;
}
