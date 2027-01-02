import { useSyncExternalStore } from 'react';
import { isEditReopenReason, REPOSITORIES_CHANGED_REOPEN, type FactoryStartPick, type FlowAgent } from '../../../../shared/factory-contract';
import type { HeldBranch, LaunchRefusal, LaunchResult } from '../../../../shared/factory-launch';
import type { LaunchCheck } from '../../../../shared/factory-launch-checks';
import { hasOpeningSequence, type FactoryAsk } from '../asks/types';
import { isOwnPick, menuPick, proposalPick } from './firstStart';
import type { StartHold } from './startGate';
import { seenWarnings } from './useHostedPreflight';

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
 * record. A launch that refused the go the sidecar had recorded (refusesGo)
 * keeps its own: that ask is answered with no agent, and the rows of its saved
 * Start say why, one drawn later included. They draw only while the sidecar
 * holds the go unused, so an agent that starts after all takes the words with
 * them. When the work item's repositories change, the ask opens
 * again, and three things move to that opening (followStarts): the pick the
 * person chose, Git's failures in the repositories the work item still holds,
 * so each of them can leave in its turn, and a start that ran meanwhile, which
 * then says that the repositories changed and Start waits for a click.
 */

/* Why a start sent nothing, or got no launch.
   repositories: one needs a clone on this computer (`remote`), the Project
   didn't read (`failed`), or the work item names none of the several its
   Project has (`unselected`). checks: the ones that wait on the person. skills: the skill
   preview refuses, warns the person for the first time, or changed the
   warnings they saw. gate: what
   the start gate holds on (startHold). read_failed: another read the start
   needs failed, or its reads didn't answer in time (readInTime). not_sent:
   this window sent nothing, or the request reached no sidecar. answer_refused:
   the sidecar refused the answer, for the reason `why` names where it gave one
   the person can act on, or the request failed after it went out.
   reopened: the ask opened again on other repositories while the start ran, or
   after one on a pick the person chose. removed: the same after a start that Git
   failed, once the work item holds none of the repositories it failed in. */
export type HeldBy =
  | { readonly by: 'repositories'; readonly status: 'remote' | 'failed' | 'unselected' }
  | { readonly by: 'checks'; readonly checks: readonly LaunchCheck[] }
  | { readonly by: 'skills'; readonly gate: 'refused' | 'warned' | 'changed' }
  | { readonly by: 'gate'; readonly hold: StartHold }
  | { readonly by: 'read_failed' }
  | { readonly by: 'not_sent' }
  | { readonly by: 'answer_refused'; readonly why?: AnswerRefusedWhy }
  | { readonly by: 'reopened' }
  | { readonly by: 'removed' };

/* sign_in: the pick needs a sign-in to Cowork. cost_records: MindsHub still
   records the last attempt's cost. go_changed: what the card showed no longer
   holds. worktree: the agent can't get its worktree. start_line: Codex would
   run the start line as a shell command. */
export type AnswerRefusedWhy = 'sign_in' | 'cost_records' | 'go_changed' | 'worktree' | 'start_line';

/* running: `since` is when the start began (Date.now()), and `stage` says
   whether it still reads its checks or already asked the sidecar. refused: the
   launch's refusal, with the `since` of a start that goes on (startGoesOn).
   held: why nothing launched. `again` where the window's sender tries again by
   itself, so the start waits on nobody. */
export type StartRecordState =
  | { readonly kind: 'running'; readonly since: number; readonly stage: 'checking' | 'asked' }
  | { readonly kind: 'refused'; readonly refusal: LaunchRefusal; readonly since?: number }
  | { readonly kind: 'held'; readonly held: HeldBy; readonly again?: true };

/* While a start waits on checks or repositories, its card still lets the
   person change sign-in. Keep the family beside the version the click
   named. Only the version goes into the launch request. */
export type StartRecordPick = FactoryStartPick & { readonly model_alias?: string };

/* The hand-off a start is for, and the pick it starts on. */
export interface StartOf {
  readonly ask_id: string;
  readonly opened_seq: number;
  /* The ask's store (FactoryAsk.storeEpoch). A restored store can hold an ask
     with the same id and opening. */
  readonly store_epoch: number | undefined;
  readonly work_item_id: string | null;
  readonly agent: FlowAgent;
  readonly pick: StartRecordPick;
  /* The person chose `pick`: it isn't the one the ask proposes (isOwnPick),
     or a coordinator's proposal starts the hand-off on it. */
  readonly own_pick: boolean;
  /* The launch warnings the person's click went past: the ones it showed them.
     Their next Start of the ask stops at any other. A try nobody clicked for
     goes past none, and keeps the ones of the person's last click. */
  readonly accepted?: readonly LaunchCheck[];
  /* The start launches a go the sidecar already holds, whose ask is answered. */
  readonly saved_go?: true;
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
     counts as `not_sent`: this window raised that error itself. `again` where
     the sender tries again by itself. */
  held(held: HeldBy, again?: boolean): void;
  /* Whether the record keeps what the start ended on, for each copy of the
     ask's card. A first agent's keeps nothing: its one card says it. */
  readonly keepsEnd: boolean;
}

/* What the window's asks said of a running start's ask: it closed, a newer
   opening replaced it, or it opened again and keeps the pick. */
type AskMoved = 'closed' | 'replaced' | 'moved' | null;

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
/* Every record, as one list that stays the same until a record changes. */
let records: readonly StartRecord[] = [];

type Opening = Pick<FactoryAsk, 'ask_id' | 'opened_seq' | 'storeEpoch'>;

function changed(): void {
  records = [...entries.values()].map(entry => entry.record);
  listeners.forEach(notify => notify());
}

function subscribe(notify: () => void): () => void {
  listeners.add(notify);
  return () => { listeners.delete(notify); };
}

function drop(askId: string): void {
  if (entries.delete(askId)) changed();
}

/* The start as its record keeps it. */
function recorded(start: StartOf, state: StartRecordState): StartRecord {
  const accepted = start.accepted ?? entries.get(start.ask_id)?.record.accepted;
  return { ...start, ...(accepted && { accepted }), state };
}

/* The refusal with the warnings the person hasn't gone past first, since a
   list's row names one check alone. */
function newWarningsFirst(refusal: LaunchRefusal, accepted: readonly LaunchCheck[] | undefined): LaunchRefusal {
  if (refusal.code !== 'checks' || !accepted?.length) return refusal;
  const seen = seenWarnings(accepted, refusal.checks);
  return { ...refusal, checks: [...refusal.checks.filter(check => !seen.includes(check)), ...seen] };
}

/* The refusals that come before the sidecar records the go. */
const BEFORE_THE_GO: readonly LaunchRefusal['code'][] = ['checks', 'branch_refused', 'start_answer_refused'];

/* Whether `refusal` left the go the sidecar holds with no agent. A start of a
   saved go has one from its first check on. */
export function refusesGo(refusal: LaunchRefusal, savedGo = false): boolean {
  return !startGoesOn(refusal) && (savedGo || !BEFORE_THE_GO.includes(refusal.code));
}

/* Whether the record's start ended with the sidecar's go saved and unused. */
export function leavesGo({ state, saved_go: savedGo }: Pick<StartRecord, 'state' | 'saved_go'>): boolean {
  return state.kind === 'refused' && refusesGo(state.refusal, savedGo);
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
    if (entry.ask === 'replaced' || (entry.ask === 'closed' && !leavesGo({ ...entry.record, state }))) {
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
        return;
      }
      const entry = running();
      if (entry?.record.state.kind !== 'running') return;
      const { refusal } = result;
      end({ kind: 'refused', refusal: newWarningsFirst(refusal, entry.record.accepted), ...(startGoesOn(refusal) && { since: entry.record.state.since }) });
    },
    held: (held, again = false) => {
      const state = running()?.record.state;
      const asked = state?.kind === 'running' && state.stage === 'asked';
      end({ kind: 'held', held: held.by === 'answer_refused' && !asked ? { by: 'not_sent' } : held, ...(again && { again }) });
    },
    keepsEnd: true,
  };
  entries.set(askId, { record: recorded(start, { kind: 'running', since: Date.now(), stage: 'checking' }), run, answer: null, listed: false, ask: null });
  changed();
  return run;
}

/* Records the start of a work item's first agent while it runs, so the lists
   and the stage row show it. The card that starts it says how it ended, but
   for a refused go, whose ask closes and takes that card along. */
export function beginFirstStart(start: StartOf): StartRun | null {
  const run = beginStart(start);
  const refused = (result: LaunchResult | void) => (result && !result.ok && refusesGo(result.refusal, start.saved_go) ? result : undefined);
  return run && { asks: run.asks, ended: result => run.ended(refused(result)), held: () => run.ended(), keepsEnd: false };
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

/* Keeps why a try nobody clicked for held before it asked the sidecar, and
   whether the sender tries `again`, unless it gives way. A refusal that the
   cards show for this opening stays. */
export function holdUnattendedStart(start: StartOf, held: HeldBy, again: boolean): void {
  const record = entries.get(start.ask_id)?.record;
  if (givesWay(start) || (record?.state.kind === 'refused' && record.opened_seq === start.opened_seq)) return;
  keepEnded(start, { kind: 'held', held, ...(again && { again }) });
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
  entries.set(start.ask_id, { record: recorded(start, state), run: null, answer: null, listed: false, ask: null });
  changed();
}

/* Whether the ask comes from another store than the record's start, as after
   a restore. An ask that names no store counts as the record's. */
function otherStore(opening: Opening, record: StartRecord): boolean {
  return opening.storeEpoch !== undefined && record.store_epoch !== undefined && opening.storeEpoch !== record.store_epoch;
}

function newerThan(opening: Opening, record: StartRecord): opening is Opening & { opened_seq: number } {
  return hasOpeningSequence(opening.opened_seq) && opening.opened_seq > record.opened_seq;
}

/* Whether `ask`, a newer opening, is the record's hand-off with only the work
   item's repositories changed. */
function changedRepositories(record: StartRecord, ask: FactoryAsk): boolean {
  return ask.launch_failure_reason === REPOSITORIES_CHANGED_REOPEN && ask.proposal?.flow_agent === record.agent;
}

/* Whether the pick a record keeps goes on to `ask`: the person chose it. */
function carriesPick(record: StartRecord, ask: FactoryAsk): boolean {
  return record.own_pick && changedRepositories(record, ask);
}

/* Whether the window starts `ask` with no click: Auto's ask, or a Send back's
   redo (senderAnswer). */
function startsItself(ask: FactoryAsk): boolean {
  return Boolean(ask.auto) || ask.handoff?.sent_back === 'starts';
}

/* What an ended start reads as on `ask`, the opening after a change of the
   repositories. One that Git failed keeps the failures in the ones the work item
   still holds, or says that it holds none of them, and one that already says the
   repositories changed says so still. Null for a start that ended on anything
   else. */
function endOn({ state }: Pick<StartRecord, 'state'>, ask: FactoryAsk): StartRecordState | null {
  if (state.kind === 'held') return state.held.by === 'removed' || state.held.by === 'reopened' ? state : null;
  if (state.kind !== 'refused' || state.refusal.code !== 'branch_refused' || state.refusal.refusal.error !== 'git_failed') return null;
  const { repositories } = ask.proposal ?? {};
  if (!repositories) return null;
  const [first, ...rest] = state.refusal.refusal.failures.filter(({ resource_id: id }) => repositories.some(({ resource_id }) => resource_id === id));
  return first ? { kind: 'refused', refusal: { code: 'branch_refused', refusal: { error: 'git_failed', failures: [first, ...rest] } } }
    : { kind: 'held', held: { by: 'removed' } };
}

/* Whether a refused launch's agent starts all the same: desktop main runs a
   start of the ask already, or the agent started while Cowork still saves its
   tab. */
export function startGoesOn(refusal: LaunchRefusal): boolean {
  return refusal.code === 'launch_running' || refusal.code === 'row_pending';
}

/* Whether desktop main answered that it runs a start of the ask already, as
   the one a reload took from this window. */
export function runsElsewhere({ state }: Pick<StartRecord, 'state'>): boolean {
  return state.kind === 'refused' && state.refusal.code === 'launch_running';
}

/* Keeps `held`, a refusal the window lost at a reload and desktop main still
   holds, on the open hand-off ask `ask`, as followStarts would have. It counts
   for the opening it refused, or for the next ones after a change of the
   repositories alone. A record the ask has since the reload stays, unless it
   only says that the start ran elsewhere, or `givesWay` owns it. Answers
   whether the refusal shows now. */
export function restoreRefusedStart(ask: FactoryAsk, held: HeldBranch, givesWay?: StartRun | null): boolean {
  const last = entries.get(ask.ask_id);
  if (last && !runsElsewhere(last.record) && !(givesWay && last.run === givesWay)) return false;
  if (!ask.proposal || held.openedSeq === undefined || !hasOpeningSequence(ask.opened_seq)) return false;
  const pick = held.pick ? menuPick(held.pick) : proposalPick(ask.proposal);
  const refused: StartRecord = { ask_id: ask.ask_id, opened_seq: held.openedSeq, store_epoch: ask.storeEpoch, work_item_id: ask.work_item_id,
    agent: ask.proposal.flow_agent, pick, own_pick: isOwnPick(pick, ask.proposal), state: { kind: 'refused', refusal: { code: held.code, refusal: held.refusal } } };
  const state = held.openedSeq === ask.opened_seq ? refused.state
    : newerThan(ask, refused) && changedRepositories(refused, ask) ? endOn(refused, ask) : null;
  if (!state || state.kind === 'running') return false;
  keepEnded({ ...refused, opened_seq: ask.opened_seq }, state);
  return true;
}

/* The start of the hand-off `ask` that desktop main runs by itself, on the
   pick of the click it queued while the ask's row still holds the queue, or
   null for an ask that is no hand-off. */
function elsewhere(ask: FactoryAsk): StartOf | null {
  if (ask.handoff?.kind !== 'next' || !ask.proposal || !hasOpeningSequence(ask.opened_seq)) return null;
  const queued = ask.queued_start?.click;
  return { ask_id: ask.ask_id, opened_seq: ask.opened_seq, store_epoch: ask.storeEpoch, work_item_id: ask.work_item_id, agent: ask.proposal.flow_agent,
    pick: queued ? menuPick(queued.pick) : proposalPick(ask.proposal), own_pick: queued !== undefined && isOwnPick(queued.pick, ask.proposal) };
}

const runningElsewhere = () => ({ kind: 'refused', refusal: { code: 'launch_running' }, since: Date.now() }) as const;

/* Records the start of `ask` that desktop main still runs for a window that
   reloaded, as a click that meets it does. A record the ask has stays. */
export function keepStartElsewhere(ask: FactoryAsk): void {
  const start = entries.has(ask.ask_id) ? null : elsewhere(ask);
  if (start) keepEnded(start, runningElsewhere());
}

/* Records the queued Start of `ask` that desktop main runs, or the refusal it
   ended on, in place of what an earlier start of the ask left. A start that
   runs in this window keeps its own record. */
export function keepQueuedStart(ask: FactoryAsk, refusal: LaunchRefusal | null): void {
  const start = startRuns(ask.ask_id) ? null : elsewhere(ask);
  if (!start) return;
  /* The go ends the queue, so once its start ended the ask's row no longer
     holds the click, and the record of its beginning does. */
  const began = ask.queued_start ? undefined : entries.get(ask.ask_id)?.record;
  const { pick, own_pick } = began && runsElsewhere(began) ? began : start;
  keepEnded({ ...start, pick, own_pick }, refusal ? { kind: 'refused', refusal } : runningElsewhere());
}

/* Forgets that a start of the ask ran elsewhere, once it ended with no
   refusal that desktop main holds. */
export function forgetStartElsewhere(askId: string): void {
  const record = entries.get(askId)?.record;
  if (record && runsElsewhere(record)) drop(askId);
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
      if (running) entry.ask = 'closed';
      /* Its agent launches after the go closed the ask (useStartsElsewhere),
         or its launch refused that go. */
      else if (!runsElsewhere(entry.record) && !(leavesGo(entry.record) && (!latest || latest.state === 'answered'))) drop(askId);
    } else if (newerThan(latest, entry.record)) {
      const changedOnly = changedRepositories(entry.record, latest);
      const end = changedOnly ? endOn(entry.record, latest) : null;
      if (!carriesPick(entry.record, latest) && !end && !(running && changedOnly && !startsItself(latest))) {
        if (running) entry.ask = 'replaced';
        else drop(askId);
      } else {
        entry.ask = 'moved';
        entry.record = { ...entry.record, saved_go: undefined, opened_seq: latest.opened_seq, ...(!running && { state: end ?? { kind: 'held', held: { by: 'reopened' } } }) };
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

/* Every ask's record, for the lists that show each work item's start. */
export function useStartRecords(): readonly StartRecord[] {
  return useSyncExternalStore(subscribe, () => records);
}

/* Whether Git failed the ask's last start, in repositories the work item still
   holds or has lost since (`removed`). The person takes one off or clicks
   Retry, so nothing else starts the agent (senderAnswer). */
export function failedInGit(record: StartRecord | null): boolean {
  const state = record?.state;
  return state?.kind === 'held' ? state.held.by === 'removed'
    : state?.kind === 'refused' && state.refusal.code === 'branch_refused' && state.refusal.refusal.error === 'git_failed';
}

/* Whether the ask's last start ended and the sender makes no other of it, so
   the ask waits on the person. An ask that opened again on other repositories
   gets a try of its own. */
export function startWaitsOnPerson({ state }: Pick<StartRecord, 'state'>): boolean {
  if (state.kind === 'running') return false;
  return state.kind === 'refused' ? !startGoesOn(state.refusal) : !state.again && state.held.by !== 'reopened';
}

/* The pick the person chose for the start of `ask`, while it runs and after it
   ended without the agent, or null. An ask that has opened again on other
   repositories keeps it from its first render, before followStarts moves the
   record. */
export function keptStartPick(ask: FactoryAsk): StartRecordPick | null {
  const record = entries.get(ask.ask_id)?.record;
  if (!record?.own_pick || otherStore(ask, record)) return null;
  return record.opened_seq === ask.opened_seq || (newerThan(ask, record) && carriesPick(record, ask)) ? record.pick : null;
}

/* The same, as every copy of the ask's card reads it. */
export function useKeptStartPick(ask: FactoryAsk | null): StartRecordPick | null {
  return useSyncExternalStore(subscribe, () => (ask ? keptStartPick(ask) : null));
}

/* Forgets every record, so each test starts with none. */
export function forgetStartRecords(): void {
  entries.clear();
  changed();
}
