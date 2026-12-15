/*
 * Why a step's earlier attempt was replaced, from the work item's closed
 * hand-off asks as the answers route returns them (useAnswerHistory with the
 * work item's id). The snapshot's agent rows don't say it, so the Agents
 * list reads it once the user opens a step's earlier attempts.
 *
 * The sidecar records each hand-off on an ask (Handoff in cowork-server's
 * cowork/factory/handoffs.py): an agent's own sign-off (`sign_off`), the card
 * of an agent that ended with no hand-off (`ended`), and the ask that offers
 * the next agent (`next`), whose `redo_of` names the session a new attempt
 * redoes. A Send back keeps its note on the answered sign-off.
 */
import type { FactoryAsk } from '../asks/types';

export const ATTEMPT_REASONS = ['sent_back', 'no_handoff', 'run_again'] as const;
export type AttemptReason = typeof ATTEMPT_REASONS[number];

export interface AttemptEnd {
  reason: AttemptReason;
  /* A Send back's note; null for every other reason, and for a Send back whose note the history doesn't hold. */
  note: string | null;
}

function sentBack(ask: FactoryAsk): boolean {
  return ask.handoff?.kind === 'sign_off' && ask.decision === 'send_back';
}

function noteOf(ask: FactoryAsk | undefined): string | null {
  return ask?.handoff?.note?.trim() || null;
}

/* The order two asks opened in: by their opening seq, else by their opening time. */
function openedBefore(a: FactoryAsk, b: FactoryAsk): boolean {
  if (a.opened_seq != null && b.opened_seq != null) return a.opened_seq < b.opened_seq;
  return Date.parse(a.opened_at) < Date.parse(b.opened_at);
}

function newestFirst(a: FactoryAsk, b: FactoryAsk): number {
  return openedBefore(a, b) ? 1 : -1;
}

/* The sign-off whose Send back opened `redo`: the newest sign-off of the
   redo's own agent that was sent back and opened before it. */
function sendBackBehind(redo: FactoryAsk, answers: readonly FactoryAsk[]): FactoryAsk | undefined {
  return answers
    .filter(ask => ask.session_id === redo.session_id && sentBack(ask) && openedBefore(ask, redo))
    .sort(newestFirst)[0];
}

/**
 * Why the attempt `sessionId` was replaced, in this order: its hand-off was
 * sent back, its own sign-off or the sign-off of a later agent whose Send
 * back redid it; else it ended with no hand-off; else the user ran the step
 * again. `complete` says the answers hold the work item's whole history.
 * Null while only a later page could say: an attempt with no hand-off in the
 * pages read so far.
 */
export function attemptEnd(sessionId: string, answers: readonly FactoryAsk[], complete: boolean): AttemptEnd | null {
  const own = answers.filter(ask => ask.session_id === sessionId && ask.handoff);
  const ownSendBack = own.filter(sentBack).sort(newestFirst)[0];
  if (ownSendBack) return { reason: 'sent_back', note: noteOf(ownSendBack) };
  for (const redo of answers) {
    if (redo.handoff?.redo_of !== sessionId) continue;
    const signOff = sendBackBehind(redo, answers);
    if (signOff) return { reason: 'sent_back', note: noteOf(signOff) };
  }
  if (own.some(ask => ask.handoff?.kind === 'ended')) return { reason: 'no_handoff', note: null };
  if (own.length > 0) return { reason: 'run_again', note: null };
  return complete ? { reason: 'no_handoff', note: null } : null;
}

/* Whether a later page of the history could still name the reason of one of `sessionIds`. */
export function reasonsNeedMore(sessionIds: readonly string[], answers: readonly FactoryAsk[]): boolean {
  return sessionIds.some(id => attemptEnd(id, answers, false) === null);
}
