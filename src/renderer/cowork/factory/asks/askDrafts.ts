/*
 * What the user sets on each open ask's card before answering, for the
 * whole window: a Claude Code plan's input and its Effort and Ultracode
 * rows, or a hand-off's send-back note. The work item page draws its asks in
 * Overview, which stays mounted, and again in Activity (WorkItemPage,
 * ActivityList), so every copy of a card reads and writes its draft here,
 * and Approve plan on one copy sends what another copy holds. A draft
 * belongs to its ask's project, its store's epoch and its projection key
 * (askProjectionKey), and lives while a copy of its card is mounted, as a
 * card's own state would.
 */
import { useCallback, useSyncExternalStore } from 'react';
import type { PlanRows } from './planRestart';
import { askProjectionKey, type FactoryAsk, type LinearTicketDraft } from './types';

/* One kind of draft, by its ask's key, with the mounted copies' listeners. */
class DraftStore<T> {
  readonly values = new Map<string, T>();
  readonly listeners = new Map<string, Set<() => void>>();
}

const ticketDrafts = new DraftStore<LinearTicketDraft>();
const notes = new DraftStore<string>();
const planRows = new DraftStore<PlanRows>();

function draftKey(ask: Pick<FactoryAsk, 'project_id' | 'storeEpoch' | 'ask_id' | 'opened_seq'>): string {
  return JSON.stringify([ask.project_id, ask.storeEpoch ?? null, askProjectionKey(ask)]);
}

/* The ask's draft in `store`, undefined until a copy sets one, and the setter
   every mounted copy of its card shares. The draft goes once the last copy
   unmounts. */
function useDraft<T>(store: DraftStore<T>, ask: FactoryAsk): readonly [T | undefined, (value: T | undefined) => void] {
  const key = draftKey(ask);
  const subscribe = useCallback((listener: () => void) => {
    const copies = store.listeners.get(key) ?? new Set<() => void>();
    store.listeners.set(key, copies);
    copies.add(listener);
    return () => {
      copies.delete(listener);
      if (copies.size > 0) return;
      store.listeners.delete(key);
      store.values.delete(key);
    };
  }, [store, key]);
  const value = useSyncExternalStore(subscribe, () => store.values.get(key));
  const setValue = useCallback((next: T | undefined) => {
    if (next === undefined) store.values.delete(key);
    else store.values.set(key, next);
    for (const listener of [...(store.listeners.get(key) ?? [])]) listener();
  }, [store, key]);
  return [value, setValue];
}

/** Edits made on one copy of a Linear ticket card are also shown and submitted by its other copies. */
export function useLinearTicketDraft(ask: FactoryAsk) {
  return useDraft(ticketDrafts, ask);
}

/* The ask's note, and the setter every mounted copy of its card shares. */
export function useAskDraft(ask: FactoryAsk): readonly [string, (text: string) => void] {
  const [note, setDraft] = useDraft(notes, ask);
  const setNote = useCallback((text: string) => setDraft(text || undefined), [setDraft]);
  return [note ?? '', setNote];
}

/* What a Claude Code plan's Effort and Ultracode rows hold once a copy of its
   card changed them, undefined while they still hold what the card opened
   them on (openingPlanRows), and the setter every copy shares. */
export function usePlanRowsDraft(ask: FactoryAsk): readonly [PlanRows | undefined, (rows: PlanRows) => void] {
  return useDraft(planRows, ask);
}
