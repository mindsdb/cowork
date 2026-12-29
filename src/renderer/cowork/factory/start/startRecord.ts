import { useSyncExternalStore } from 'react';
import { isEditReopenReason, REPOSITORIES_CHANGED_REOPEN, type FactoryStartPick, type FlowAgent } from '../../../../shared/factory-contract';
import type { LaunchRefusal, LaunchResult } from '../../../../shared/factory-launch';
import type { LaunchCheck } from '../../../../shared/factory-launch-checks';
import { hasOpeningSequence, type FactoryAsk } from '../asks/types';
import type { StartHold } from './startGate';

/*
 * The start of each hand-off's next agent that runs now, or that ended
 * without starting the agent, by the hand-off's ask id. The ask can draw in
 * the Inbox, on the work item's page and in the coordinator's chat, and the
 * window's sender (useAutoAnswers) starts it with no card at all, so every
 * copy reads what became of the start here, a card that mounts later
 * included.
 *
 * A start the person's click asked for begins its record before anything
 * waits: the sender's, for a sign-off's click and the first try of a Send
 * back's redo; a card's or a row's Start (ProposalStart); and `answer` in
 * useFactoryAsks, for a Start that began none. One start of an ask runs at a
 * time. The start names the one answer it sends, and `answer` sends no other
 * Start of that ask, whichever card or panel it comes from.
 *
 * A try nobody clicked for, which is each of Auto's and the redo's later ones,
 * begins its record only as it asks the sidecar. Until then the person can
 * pick and start on the card, and a start of theirs goes first
 * (beginUnattendedStart). A try that holds before that leaves its reason
 * (holdUnattendedStart).
 *
 * A record leaves once the start succeeds, the ask is no longer open, a
 * newer opening of the ask arrives or a restored backup replaces the store,
 * and the ask's next start takes its place. A start desktop main gave up on
 * can still succeed in the sidecar, so an ask that was answered drops its
 * record whatever the start ended on. An ask its own start answered keeps no
 * refusal here either: the kept Start (keptStarts.ts) and desktop main's held
 * setup show that one. When the work item's repositories change, the ask opens
 * again, and the pick the person chose moves to that opening (followStarts).
 */

/* Why a start sent nothing, or got no launch.
   repositories: one needs a clone on this computer (`remote`), or the Project
   didn't read. checks: the ones that wait on the person. skills: the skill
   preview refuses, or warns of something the person didn't see. gate: what
   the start gate holds on (startHold). read_failed: another read the start
   needs failed, or its reads didn't answer in time (readInTime). not_sent:
   this window sent nothing, or the request reached no sidecar. answer_refused:
   the sidecar refused the answer, or the request failed after it went out.
   reopened: the ask opened again on other repositories since the start, which
   kept the person's pick. */
export type HeldBy =
  | { readonly by: 'repositories'; readonly status: 'remote' | 'failed' }
  | { readonly by: 'checks'; readonly checks: readonly LaunchCheck[] }
  | { readonly by: 'skills'; readonly gate: 'refused' | 'warned' }
  | { readonly by: 'gate'; readonly hold: StartHold }
  | { readonly by: 'read_failed' }
  | { readonly by: 'not_sent' }
  | { readonly by: 'answer_refused' }
  | { readonly by: 'reopened' };

/* running: `since` is when the start began (Date.now()), and `stage` says
   whether it still reads its checks or already asked the sidecar. refused: the
   launch's refusal. held: why nothing launched. */
export type StartRecordState =
  | { readonly kind: 'running'; readonly since: number; readonly stage: 'checking' | 'asked' }
  | { readonly kind: 'refused'; readonly refusal: LaunchRefusal }
  | { readonly kind: 'held'; readonly held: HeldBy };

/* The hand-off a start is for, and the pick it starts on. */
export interface StartOf {
  readonly ask_id: string;
  readonly opened_seq: number;
  /* The ask's store (FactoryAsk.storeEpoch). A restored store can hold an ask
     with the same id and opening. */
  readonly store_epoch: number | undefined;
  readonly work_item_id: string | null;
  readonly agent: FlowAgent;
  readonly pick: FactoryStartPick;
  /* The person chose `pick`: it isn't the one the ask proposes (isOwnPick),
     or a coordinator's proposal starts the hand-off on it. */
  readonly own_pick: boolean;
}

export interface StartRecord extends StartOf {
  readonly state: StartRecordState;
}

/* One start, as its owner reports it. The first end counts: a later one, and
   any after the record left, changes nothing. */
export interface StartRun {
  /* The start asks the sidecar now: `answer` is the one body it sends, and a
     go the sidecar already holds launches with none. */
  asks(answer?: object): void;
  /* The launch answered, or the ask's answer needed no launch. */
  ended(result: LaunchResult | void): void;
  /* Nothing launched. `answer_refused` before the start asked the sidecar
     counts as `not_sent`: this window raised that error itself. */
  held(held: HeldBy): void;
}

/* What the window's asks said of a running start's ask: it was answered or
   replaced, or it opened again and keeps the pick. */
type AskMoved = 'over' | 'moved' | null;

interface Entry {
  record: StartRecord;
  /* The start that owns the record, or null for one no start here ran. */
  readonly run: StartRun | null;
  answer: object | null;
  /* The window's asks listed the ask, so its absence later means it closed. */
  listed: boolean;
  ask: AskMoved;
}

const entries = new Map<string, Entry>();
const listeners = new Set<() => void>();

type Opening = Pick<FactoryAsk, 'ask_id' | 'opened_seq' | 'storeEpoch'>;

/* The longest a start may read before it asks the sidecar, in ms. The login
   shell, the CLI's version, the skill preview and the folder's preview each
   give up after about 10 seconds, so a start whose reads answer asks well
   within this. The Project's read has no limit of its own. */
export const START_READS_DEADLINE_MS = 60_000;

function changed(): void {
  listeners.forEach(notify => notify());
}

function subscribe(notify: () => void): () => void {
  listeners.add(notify);
  return () => { listeners.delete(notify); };
}

function drop(askId: string): void {
  if (entries.delete(askId)) changed();
}

/* Answers as `reads` do, or fails once START_READS_DEADLINE_MS passed. A read
   that never answers would otherwise keep its start running, and Start off on
   every copy of the card. */
export async function readInTime<T>(reads: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error('A read the start needs did not answer in time')), START_READS_DEADLINE_MS);
  });
  try {
    return await Promise.race([reads, late]);
  } finally {
    clearTimeout(timer);
  }
}

/* Records a start that runs, in place of what the ask's last start left, and
   answers the run its owner reports to. Null while another start of the ask
   runs. */
export function beginStart(start: StartOf): StartRun | null {
  if (startRuns(start.ask_id)) return null;
  const { ask_id: askId } = start;
  const running = () => {
    const entry = entries.get(askId);
    return entry?.run === run && entry.record.state.kind === 'running' ? entry : null;
  };
  const end = (state: StartRecordState) => {
    const entry = running();
    if (!entry) return;
    if (entry.ask === 'over') {
      drop(askId);
      return;
    }
    /* What ended the start is about the opening before the repositories
       changed. */
    entry.record = { ...entry.record, state: entry.ask === 'moved' ? { kind: 'held', held: { by: 'reopened' } } : state };
    changed();
  };
  const run: StartRun = {
    asks: (answer) => {
      const entry = running();
      if (!entry || entry.record.state.kind !== 'running') return;
      entry.answer = answer ?? null;
      entry.record = { ...entry.record, state: { ...entry.record.state, stage: 'asked' } };
      changed();
    },
    ended: (result) => {
      if (!result || result.ok) {
        if (running()) drop(askId);
      } else end({ kind: 'refused', refusal: result.refusal });
    },
    held: (held) => {
      const state = running()?.record.state;
      const asked = state?.kind === 'running' && state.stage === 'asked';
      end({ kind: 'held', held: held.by === 'answer_refused' && !asked ? { by: 'not_sent' } : held });
    },
  };
  entries.set(askId, { record: { ...start, state: { kind: 'running', since: Date.now(), stage: 'checking' } }, run, answer: null, listed: false, ask: null });
  changed();
  return run;
}

/* Whether a try nobody clicked for gives way to what became of its ask while
   it read its checks: another start of the ask runs, the person chose a pick
   for it, or the ask opened again. */
function givesWay(start: StartOf): boolean {
  const record = entries.get(start.ask_id)?.record;
  return record !== undefined && (record.state.kind === 'running' || record.own_pick || record.opened_seq > start.opened_seq);
}

/* The same for a try nobody clicked for, as it asks the sidecar. Null too
   where the try gives way. */
export function beginUnattendedStart(start: StartOf): StartRun | null {
  return givesWay(start) ? null : beginStart(start);
}

/* Keeps why a try nobody clicked for held before it asked the sidecar, unless
   it gives way. A refusal that the cards show for this opening stays. */
export function holdUnattendedStart(start: StartOf, held: HeldBy): void {
  const record = entries.get(start.ask_id)?.record;
  if (givesWay(start) || (record?.state.kind === 'refused' && record.opened_seq === start.opened_seq)) return;
  keepEnded(start, { kind: 'held', held });
}

/* Whether a start of the ask runs now. */
export function startRuns(askId: string): boolean {
  return entries.get(askId)?.record.state.kind === 'running';
}

/* Whether `answer` is the one the ask's running start sends. */
export function startSends(askId: string, answer: object): boolean {
  return startRuns(askId) && entries.get(askId)?.answer === answer;
}

/* Ends the running start that sends `answer` on its launch's result, for an
   answer path that throws the refusal instead of answering with it. */
export function endStart(askId: string, answer: object, result: LaunchResult): void {
  if (startSends(askId, answer)) entries.get(askId)?.run?.ended(result);
}

/* Keeps what a start ended on that no run here reports. */
function keepEnded(start: StartOf, state: Exclude<StartRecordState, { kind: 'running' }>): void {
  entries.set(start.ask_id, { record: { ...start, state }, run: null, answer: null, listed: false, ask: null });
  changed();
}

/* Keeps a refusal the window lost at a reload and desktop main still holds,
   for the opening it refused. A record the ask has since the reload stays. */
export function restoreRefusedStart(start: StartOf, refusal: LaunchRefusal): void {
  if (!entries.has(start.ask_id)) keepEnded(start, { kind: 'refused', refusal });
}

/* Whether the ask comes from another store than the record's start, as after
   a restore. An ask that names no store counts as the record's. */
function otherStore(opening: Opening, record: StartRecord): boolean {
  return opening.storeEpoch !== undefined && record.store_epoch !== undefined && opening.storeEpoch !== record.store_epoch;
}

function newerThan(opening: Opening, record: StartRecord): opening is Opening & { opened_seq: number } {
  return hasOpeningSequence(opening.opened_seq) && opening.opened_seq > record.opened_seq;
}

/* Whether the pick a record keeps goes on to `ask`, a newer opening: the
   person chose it, and only the work item's repositories changed. */
function carriesPick(record: StartRecord, ask: FactoryAsk): boolean {
  return record.own_pick && ask.launch_failure_reason === REPOSITORIES_CHANGED_REOPEN && ask.proposal?.flow_agent === record.agent;
}

/* Brings the records up to date with the window's asks (useAutoAnswers), the
   closed ones included. An edit of the work item closes its ask and opens it
   again, which the window can draw one at a time, so an ask closed for an edit
   keeps its record until it opens. A running start keeps its record until it
   ends, which then counts what the asks said meanwhile. No start of a store
   that is gone keeps one: what it ends on says nothing of the restored ask. */
export function followStarts(asks: readonly FactoryAsk[]): void {
  for (const [askId, entry] of entries) {
    const latest = asks.filter(ask => ask.ask_id === askId)
      .reduce<FactoryAsk | null>((last, ask) => (last && (last.opened_seq ?? 0) >= (ask.opened_seq ?? 0) ? last : ask), null);
    if (!latest && !entry.listed) continue;
    entry.listed = true;
    if (latest && otherStore(latest, entry.record)) {
      drop(askId);
      continue;
    }
    if (latest && latest.state === 'withdrawn' && isEditReopenReason(latest.withdrawal_reason)) continue;
    const running = entry.record.state.kind === 'running';
    if (!latest || latest.state !== 'open') {
      if (running) entry.ask = 'over';
      else drop(askId);
    } else if (newerThan(latest, entry.record)) {
      if (!running && !carriesPick(entry.record, latest)) drop(askId);
      else if (!carriesPick(entry.record, latest)) entry.ask = 'over';
      else {
        entry.ask = 'moved';
        entry.record = { ...entry.record, opened_seq: latest.opened_seq, ...(!running && { state: { kind: 'held', held: { by: 'reopened' } } }) };
        changed();
      }
    }
  }
}

/* The ask's record: the start that runs, whichever opening it began on, or
   what the last start of this opening ended on. */
export function startRecordOf(ask: Opening): StartRecord | null {
  const record = entries.get(ask.ask_id)?.record;
  return record && !otherStore(ask, record) && (record.state.kind === 'running' || record.opened_seq === ask.opened_seq) ? record : null;
}

/* The same, as every copy of the ask's card reads it. */
export function useStartRecord(ask: Opening | null): StartRecord | null {
  return useSyncExternalStore(subscribe, () => (ask ? startRecordOf(ask) : null));
}

/* The pick the person chose for the start of `ask`, while it runs and after it
   ended without the agent, or null. An ask that has opened again on other
   repositories keeps it from its first render, before followStarts moves the
   record. */
export function keptStartPick(ask: FactoryAsk): FactoryStartPick | null {
  const record = entries.get(ask.ask_id)?.record;
  if (!record?.own_pick || otherStore(ask, record)) return null;
  return record.opened_seq === ask.opened_seq || (newerThan(ask, record) && carriesPick(record, ask)) ? record.pick : null;
}

/* The same, as every copy of the ask's card reads it. */
export function useKeptStartPick(ask: FactoryAsk | null): FactoryStartPick | null {
  return useSyncExternalStore(subscribe, () => (ask ? keptStartPick(ask) : null));
}

/* Forgets every record, so each test starts with none. */
export function forgetStartRecords(): void {
  entries.clear();
}
