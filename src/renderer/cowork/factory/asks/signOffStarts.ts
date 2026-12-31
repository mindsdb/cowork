import { useEffect, useEffectEvent, useSyncExternalStore } from 'react';
import type { FactoryStartPick, FlowAgent } from '../../../../shared/factory-contract';
import type { LaunchCheck } from '../../../../shared/factory-launch-checks';
import type { SkillPreview } from '../skills/skillDependencies';
import type { StartRecordPick } from '../start/startRecord';
import type { FactoryAsk } from './types';

/*
 * The next agents the user's own click on a sign-off asked to start, by the
 * sign-off's ask id. A button named for the next stage, such as "Start
 * build", records its start here right before it sends Sign off, and the
 * sidecar then opens the next-agent ask that Sign off leads to
 * (open_next_in_transaction in cowork-server's cowork/factory/handoffs.py).
 * The answer's receipt doesn't name that ask, so the window's sender
 * (useAutoAnswers) matches it as it arrives in the ask stream, and starts it
 * once.
 *
 * The store also keeps the pick the user chose in a sign-off's picks pill,
 * which every copy of the sign-off's card shows. Once the sender begins the
 * start, the opened ask's own record keeps its pick (startRecord.ts), and
 * until then the ask's Start card reads it here (useSignOffStartPick).
 * Window-wide, so every copy of a card and the sender read the same records.
 * An account switch reloads the window (shouldReloadForAccountChange in
 * lib/accountLocalState.ts), which empties the store.
 *
 * A start whose work item names no repository can't begin, so the opened
 * ask's card asks for one, and the list the user clicked in opens it once
 * (askForRepositories).
 */

/* How long after the click a next-agent ask may still start by it, in ms.
   The sidecar opens the ask in the same transaction that records the Sign
   off (open_next_in_transaction), so it arrives within seconds while the
   stream is live. A window that
   was offline or reconnecting longer than this shows the user a card they
   may no longer expect to start by itself, so the card waits on their own
   Start instead. */
export const SIGN_OFF_START_MAX_AGE_MS = 2 * 60_000;

/* What a sign-off's card showed of the next agent's start when the user
   clicked: its launch checks, and its skill preview, or null for none. The
   start goes past a warning the user saw there, as a Start card's Start
   anyway does, and waits on the user for any other. */
export interface SignOffChecks {
  readonly checks: readonly LaunchCheck[];
  readonly skills: SkillPreview | null;
}

/* A sign-off's card that shows none of the next agent's checks. */
export const NO_SIGN_OFF_CHECKS: SignOffChecks = { checks: [], skills: null };

/* What the button records when the user signs off by it: the sign-off's own
   ask, project, work item and session (the agent signed off, which the ask
   its Sign off opens names too), the next agent the button named, the pick
   the user chose in the next stage's picks pill, or null for the pick the
   opened ask proposes, and the checks the card showed. */
export interface SignOffStartRequest {
  readonly ask_id: string;
  readonly project_id: string;
  readonly work_item_id: string;
  readonly session_id: string;
  readonly next_agent: FlowAgent;
  readonly pick: StartRecordPick | null;
  /* An edit to effort alone still depends on the suggested model. */
  readonly changed_target?: true;
  readonly shown: SignOffChecks;
  /* The list of cards the user clicked in (FactoryAskCards), or none for a
     card in no list. */
  readonly list?: string;
}

/* One recorded start, with when the click asked for it, by this window's
   monotonic clock (performance.now), which a change of the system clock
   can't move. */
export interface SignOffStart extends SignOffStartRequest {
  readonly asked_at: number;
}

const starts = new Map<string, SignOffStart>();
/* The pills' picks, by the sign-off's opening (openingKey): a sign-off the
   sidecar opens again, as with a new `then`, opens its pill on the new
   `next_pick`. */
const chosenPicks = new Map<string, FactoryStartPick>();
/* The list that opens an ask's card on its question for a repository, by the
   ask's opening (openingKey), until it did. */
const questions = new Map<string, string>();
const listeners = new Set<() => void>();
/* Every recorded start, as one list that stays the same until one changes. */
let recorded: readonly SignOffStart[] = [];

/* An ask's opening: its id and the opening it shows. */
function openingKey(ask: Pick<FactoryAsk, 'ask_id' | 'opened_seq'>): string {
  return JSON.stringify([ask.ask_id, ask.opened_seq ?? null]);
}

function changed(): void {
  recorded = [...starts.values()];
  listeners.forEach(notify => notify());
}

function subscribe(notify: () => void): () => void {
  listeners.add(notify);
  return () => { listeners.delete(notify); };
}

/* Drops every start older than SIGN_OFF_START_MAX_AGE_MS, and answers
   whether it dropped one. */
function dropExpired(now: number): boolean {
  let dropped = false;
  for (const [askId, start] of starts) {
    if (now - start.asked_at <= SIGN_OFF_START_MAX_AGE_MS) continue;
    starts.delete(askId);
    dropped = true;
  }
  return dropped;
}

/* Records the start the user's click asked for. The button calls it right
   before it sends Sign off, since the ask that Sign off opens can arrive
   before the answer's receipt does. A later click on the same sign-off
   replaces it. */
export function requestSignOffStart(request: SignOffStartRequest): void {
  const now = performance.now();
  dropExpired(now);
  starts.set(request.ask_id, { ...request, asked_at: now });
  /* The next agent's row reads as a start in progress until the start leaves,
     so one that no ask arrives for leaves on time by itself. */
  setTimeout(() => { if (dropExpired(performance.now())) changed(); }, SIGN_OFF_START_MAX_AGE_MS + 1);
  changed();
}

/* Drops the start recorded for the sign-off `signOffAskId`: the button
   calls it when the Sign off answer fails, and the sender as its one try
   begins. */
export function dropSignOffStart(signOffAskId: string): void {
  if (starts.delete(signOffAskId)) changed();
}

/* The recorded start for the hand-off that opened the next-agent ask `ask`,
   whichever agent the ask proposes. */
function startOfHandoff(ask: FactoryAsk): SignOffStart | undefined {
  return ask.state === 'open' && ask.kind === 'next_agent' && ask.handoff?.kind === 'next'
    ? [...starts.values()].find(row => row.project_id === ask.project_id && row.work_item_id === ask.work_item_id
      && row.session_id === ask.session_id)
    : undefined;
}

/* Keep a dropped model suggestion out of both the pending card and the
   sender. A harness, sign-in or model the person chose still stands. */
function fulfillsClick(ask: FactoryAsk, start: SignOffStart): boolean {
  return !ask.handoff?.sent_back && ask.proposal?.flow_agent === start.next_agent
    && (!ask.proposal.unavailable_suggested_model || start.changed_target === true);
}

/* The recorded start that the open next-agent ask `ask` fulfills, or null.
   It is the ask a Sign off opens: a hand-off's next agent on the sign-off's
   project and work item, for the same agent signed off (`session_id`, which
   `_open` in cowork-server's cowork/factory/handoffs.py sets to the
   hand-off's subject on both asks), and not a Send back's redo. A start for
   that same hand-off whose ask proposes another agent than the button named,
   or that is a Send back's redo, is dropped, so the window never starts a
   stage the user didn't name, and the card waits on their own Start. A start
   past SIGN_OFF_START_MAX_AGE_MS never matches and is dropped. */
export function signOffStartFor(ask: FactoryAsk): SignOffStart | null {
  let dropped = dropExpired(performance.now());
  const start = startOfHandoff(ask);
  let found: SignOffStart | null = null;
  if (start && fulfillsClick(ask, start)) found = start;
  else if (start) dropped = starts.delete(start.ask_id) || dropped;
  if (dropped) changed();
  return found;
}

/* Every recorded start, for the lists that show each work item's start. */
export function useSignOffStarts(): readonly SignOffStart[] {
  return useSyncExternalStore(subscribe, () => recorded);
}

/* The pick of the recorded start that `ask` fulfills, or null, as every copy
   of the ask's Start card reads it before the sender begins that start. It
   drops nothing. */
export function useSignOffStartPick(ask: FactoryAsk | null): StartRecordPick | null {
  return useSyncExternalStore(subscribe, () => {
    const start = ask ? startOfHandoff(ask) : undefined;
    return ask && start && performance.now() - start.asked_at <= SIGN_OFF_START_MAX_AGE_MS && fulfillsClick(ask, start) ? start.pick : null;
  });
}

/* Keeps the pick the user chose in the picks pill of the sign-off
   `signOff`, at its opening. */
export function chooseNextPick(signOff: Pick<FactoryAsk, 'ask_id' | 'opened_seq'>, pick: FactoryStartPick): void {
  chosenPicks.set(openingKey(signOff), pick);
  changed();
}

/* The pick the user chose in the picks pill of the sign-off `signOff` at
   its current opening, or null, as every copy of its card reads it. */
export function useChosenNextPick(signOff: Pick<FactoryAsk, 'ask_id' | 'opened_seq'>): FactoryStartPick | null {
  const key = openingKey(signOff);
  return useSyncExternalStore(subscribe, () => chosenPicks.get(key)) ?? null;
}

/* The start that a sign-off's click asked for can't begin before the work item
   of `ask`, the ask that Sign off opened, names a repository: the ask's card
   opens on that question in `list`, where the user clicked. */
export function askForRepositories(ask: Pick<FactoryAsk, 'ask_id' | 'opened_seq'>, list: string): void {
  questions.set(openingKey(ask), list);
  changed();
}

/* Calls `open` once in the card of `ask` that `list` draws, when a click there
   led to the question (askForRepositories). A card the user closes after stays
   closed. */
export function useRepositoryQuestion(ask: Pick<FactoryAsk, 'ask_id' | 'opened_seq'>, list: string | undefined, open: () => void): void {
  const key = openingKey(ask);
  const asked = useSyncExternalStore(subscribe, () => list !== undefined && questions.get(key) === list);
  const show = useEffectEvent(open);
  useEffect(() => {
    if (!asked || !questions.delete(key)) return;
    changed();
    show();
  }, [asked, key]);
}

/* Forgets every record, so each test starts with none. */
export function forgetSignOffStarts(): void {
  starts.clear();
  chosenPicks.clear();
  questions.clear();
  changed();
}
