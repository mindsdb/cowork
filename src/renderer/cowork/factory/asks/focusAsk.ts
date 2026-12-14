import { isVisibleKeyTarget } from '../keys/factoryKeys';
import { askProjectionKey, type FactoryAsk } from './types';

/**
 * Focuses the open card of `ask` inside `scope` and says whether focus
 * landed on it. A card matches on the ask's id, its opening
 * (askProjectionKey), its Project and its store's epoch, and only while it
 * is open and visible, which are the attributes FactoryAskCard sets. A card
 * that names no epoch matches only when `requireEpoch` is false. The keys
 * host's A uses it, and so does a control that opens an ask and then shows
 * its card.
 */
export function focusAsk(scope: HTMLElement, ask: FactoryAsk, epoch: number, requireEpoch = false): boolean {
  const key = askProjectionKey(ask);
  /* The Inbox and the card store can observe a restore at different times.
     Opening sequences and ask IDs can both be reused in the new epoch. */
  const card = Array.from(scope.querySelectorAll<HTMLElement>('[data-factory-ask]')).find(element =>
    element.dataset.factoryAsk === ask.ask_id && element.dataset.factoryOpening === key &&
    element.dataset.factoryProject === ask.project_id &&
    ((!requireEpoch && element.dataset.factoryEpoch === undefined) || element.dataset.factoryEpoch === String(epoch)) &&
    element.dataset.factoryAskState === 'open' && isVisibleKeyTarget(element));
  if (!card) return false;
  card.focus();
  return document.activeElement === card;
}
