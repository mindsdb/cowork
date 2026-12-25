import { dialogOwnsFactoryKeys, isFactoryField, isVisibleKeyTarget } from '../keys/factoryKeys';
import { askProjectionKey, type FactoryAsk } from './types';

/** The attributes an open ask's card or row carries, which focusAsk finds
 * it by: FactoryAskCard sets the same ones on its card and its row. */
export function askIdentity(ask: FactoryAsk): Record<string, string | number | undefined> {
  return {
    'data-factory-ask': ask.ask_id, 'data-factory-opening': askProjectionKey(ask), 'data-factory-epoch': ask.storeEpoch,
    'data-factory-project': ask.project_id, 'data-factory-ask-state': ask.state,
  };
}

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

/** Focuses the open, visible card of the ask `askId`, wherever it draws, and
 * says whether focus landed on it. A Create knows its ask only by its id,
 * before the window reads its opening. */
export function focusOpenAsk(askId: string): boolean {
  const card = Array.from(document.querySelectorAll<HTMLElement>('[data-factory-ask]')).find(element =>
    element.dataset.factoryAsk === askId && element.dataset.factoryAskState === 'open' && isVisibleKeyTarget(element));
  card?.focus();
  return card !== undefined && document.activeElement === card;
}

/** Focuses the visible card of the work item's first agent, a to-do's too,
 * which has no ask yet, and says whether focus landed on it. */
export function focusFirstAgentCard(workItemId: string): boolean {
  const card = Array.from(document.querySelectorAll<HTMLElement>('[data-factory-first-agent]'))
    .find(element => element.dataset.factoryFirstAgent === workItemId && isVisibleKeyTarget(element));
  card?.focus();
  return card !== undefined && document.activeElement === card;
}

/* The card attributes whose change can mount the card a wait looks for. */
const CARD_ATTRIBUTES = ['data-factory-ask', 'data-factory-opening', 'data-factory-epoch', 'data-factory-ask-state'];

/**
 * Focuses an ask's card once it mounts. An ask a control opened, or the one
 * A goes to, may show its card only after the stream delivers it or after
 * navigation renders its page. `attempt` tries to focus the card, usually
 * through focusAsk, and says whether focus landed. It runs now, then each
 * time a card appears or changes anywhere in the document, until focus
 * lands or the user moves on first: a key, a pointer press, focus moving
 * elsewhere, or a dialog or a field that holds focus. A key still held from
 * the press that opened the ask is no move. Either ending calls
 * `onEnd`. The returned function stops the wait without calling `onEnd`, as
 * an effect's cleanup does before the effect waits again.
 */
export function focusAskOnceMounted(attempt: () => boolean, onEnd?: () => void): () => void {
  let waiting = true;
  const observer = new MutationObserver(tryFocus);
  function stop() {
    observer.disconnect();
    document.removeEventListener('keydown', pressed, true);
    document.removeEventListener('pointerdown', end, true);
    document.removeEventListener('focusin', end, true);
  }
  function end() {
    if (!waiting) return;
    waiting = false;
    stop();
    onEnd?.();
  }
  function pressed(event: KeyboardEvent) {
    if (!event.repeat) end();
  }
  function tryFocus() {
    if (!waiting) return;
    if (dialogOwnsFactoryKeys(document.activeElement) || isFactoryField(document.activeElement)) { end(); return; }
    if (attempt()) end();
  }
  tryFocus();
  if (!waiting) return stop;
  observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: CARD_ATTRIBUTES });
  document.addEventListener('keydown', pressed, true);
  document.addEventListener('pointerdown', end, true);
  document.addEventListener('focusin', end, true);
  return () => {
    waiting = false;
    stop();
  };
}
