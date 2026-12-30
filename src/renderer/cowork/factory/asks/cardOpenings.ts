/*
 * One card for a next agent's ask through the reopens that a change of the
 * work item's repositories makes. The sidecar closes the ask and opens it
 * again in one write, and the window can draw the two one at a time. A list
 * keys each card by its opening (askProjectionKey), so without this each such
 * change would drop the card's open Details, its tab, the picks and a typed
 * branch name, on every copy of the card.
 *
 * Only an opening that was open and closed for that change goes on. One that
 * was answered, or that reopened for another reason, is a new card, since what
 * the old one held was about another start.
 */
import { REPOSITORIES_CHANGED_REOPEN } from '../../../../shared/factory-contract';
import { askProjectionKey, hasOpeningSequence, type FactoryAsk } from './types';

/* An ask's card: `key` is the key of the opening it first drew, and `ask` the
   opening it drew last while that was open. */
interface CardOpening {
  readonly key: string;
  readonly ask: FactoryAsk;
}

/* The cards a list drew, by ask id. */
export type CardOpenings = ReadonlyMap<string, CardOpening>;

export const NO_CARD_OPENINGS: CardOpenings = new Map();

const closedForRepositories = (ask: FactoryAsk) => ask.state === 'withdrawn' && ask.withdrawal_reason === REPOSITORIES_CHANGED_REOPEN;

/* Whether `ask` closed for a change of the work item's repositories and
   `asks` don't hold the opening that follows it yet. A view that shows open
   asks alone keeps such an ask, so its card stays (FactoryAskCards). */
export function reopensOnRepositories(ask: FactoryAsk, asks: readonly FactoryAsk[]): boolean {
  return ask.kind === 'next_agent' && closedForRepositories(ask) && !asks.some(other => other.ask_id === ask.ask_id && later(other, ask));
}

const later = (ask: FactoryAsk, than: FactoryAsk) => hasOpeningSequence(ask.opened_seq) && hasOpeningSequence(than.opened_seq)
  && ask.opened_seq > than.opened_seq;

/* The newest opening of each next agent's ask among `asks`. */
function newestOpenings(asks: readonly FactoryAsk[]): Map<string, FactoryAsk> {
  const newest = new Map<string, FactoryAsk>();
  for (const ask of asks) {
    if (ask.kind !== 'next_agent') continue;
    const current = newest.get(ask.ask_id);
    if (!current || later(ask, current)) newest.set(ask.ask_id, ask);
  }
  return newest;
}

/* `current` brought up to date with the list's asks, or `current` itself where
   nothing changed. */
export function followCardOpenings(current: CardOpenings, asks: readonly FactoryAsk[]): CardOpenings {
  const next = new Map<string, CardOpening>();
  let changed = false;
  for (const [id, ask] of newestOpenings(asks)) {
    const drawn = current.get(id);
    const same = drawn && drawn.ask.storeEpoch === ask.storeEpoch ? drawn : undefined;
    if (ask.state === 'open') {
      const goesOn = same && (askProjectionKey(same.ask) === askProjectionKey(ask)
        || (later(ask, same.ask) && ask.launch_failure_reason === REPOSITORIES_CHANGED_REOPEN));
      next.set(id, same && same.ask === ask ? same : { key: goesOn ? same.key : askProjectionKey(ask), ask });
    } else if (same && closedForRepositories(ask)) next.set(id, same);
    changed ||= next.get(id) !== drawn;
  }
  return changed || next.size !== current.size ? next : current;
}

/* The list's asks as its cards draw them: an opening closed for a change of
   repositories gives way to the one that follows it, and until that one comes
   its card stays on the last one it drew, which takes no answer meanwhile
   (`submitting`). */
export function drawnOpenings(openings: CardOpenings, asks: readonly FactoryAsk[]): readonly FactoryAsk[] {
  const newest = newestOpenings(asks);
  let changed = false;
  const drawn = asks.flatMap(ask => {
    if (ask.kind !== 'next_agent' || !closedForRepositories(ask)) return [ask];
    const last = openings.get(ask.ask_id);
    if (!last) return [ask];
    changed = true;
    return newest.get(ask.ask_id) === ask ? [{ ...last.ask, submitting: true }] : [];
  });
  return changed ? drawn : asks;
}

/* The key of `ask`'s card in a list: the same through those reopens. */
export function cardOpeningKey(openings: CardOpenings, ask: FactoryAsk): string {
  const card = openings.get(ask.ask_id);
  return card && askProjectionKey(card.ask) === askProjectionKey(ask) ? card.key : askProjectionKey(ask);
}
