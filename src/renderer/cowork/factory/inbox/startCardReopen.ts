/*
 * What the first agent's card on a work item (PreparedStartCard), its
 * Repositories row (StartCardRepositories) and a to-do's Start (todoStart)
 * share about the reopen an edit of the card waits for: the sidecar closes the
 * ask and opens it again in one write, with a later opening, once a new kind
 * or new repositories save.
 */
import type { WorkKind } from '../../../../shared/factory-contract';
import { hasOpeningSequence, type FactoryAsk } from '../asks/types';

/* The ask a card waits for: `ask` reopened on `kind` after an edit of the
   card. `arrived` once it reopened. */
export interface AwaitedReopen {
  readonly ask: FactoryAsk;
  readonly kind: WorkKind | null;
  readonly arrived?: boolean;
}

/* How long a held go waits for its reopen once the edit saved. The save
   reopens the ask in its own write, so a reopen that hasn't come by then
   won't, as when the window's list was rebuilt meanwhile. */
export const REOPEN_WAIT_MS = 10_000;

/* Whether `ask` is `before` opened again since, and open. */
export const reopenedSince = (ask: FactoryAsk, before: FactoryAsk) => ask.ask_id === before.ask_id && ask.state === 'open'
  && hasOpeningSequence(ask.opened_seq) && hasOpeningSequence(before.opened_seq) && ask.opened_seq > before.opened_seq;

/* Whether two lists name the same repositories, in any order. */
export function sameRepositories(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every(id => b.includes(id));
}

/* Whether `ask` starts its agent in the repositories `ids`. One that names
   none starts in the work item's own. */
export function holdsRepositories(ask: FactoryAsk, ids: readonly string[]): boolean {
  const held = ask.proposal?.repositories;
  return held === undefined || sameRepositories(held.map(repository => repository.resource_id), ids);
}
