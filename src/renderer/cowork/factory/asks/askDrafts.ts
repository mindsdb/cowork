/*
 * The note the user types on each open ask's card, for the whole window: a
 * Claude Code plan's input, or a hand-off's send-back note. The work item
 * page draws its asks in Overview, which stays mounted, and again in
 * Activity (WorkItemPage, ActivityList), so every copy of a card reads and
 * writes its note here, and Approve plan on one copy sends what another
 * copy holds. A note belongs to its ask's project, its store's epoch and
 * its projection key (askProjectionKey), and lives while a copy of its card
 * is mounted, as a card's own state would.
 */
import { useCallback, useSyncExternalStore } from 'react';
import { askProjectionKey, type FactoryAsk } from './types';

const notes = new Map<string, string>();
/* The mounted copies' listeners, by note key. */
const listeners = new Map<string, Set<() => void>>();

function noteKey(ask: Pick<FactoryAsk, 'project_id' | 'storeEpoch' | 'ask_id' | 'opened_seq'>): string {
  return JSON.stringify([ask.project_id, ask.storeEpoch ?? null, askProjectionKey(ask)]);
}

/* The ask's note, and the setter every mounted copy of its card shares. The
   note goes once the last copy unmounts. */
export function useAskDraft(ask: FactoryAsk): readonly [string, (text: string) => void] {
  const key = noteKey(ask);
  const subscribe = useCallback((listener: () => void) => {
    const copies = listeners.get(key) ?? new Set<() => void>();
    listeners.set(key, copies);
    copies.add(listener);
    return () => {
      copies.delete(listener);
      if (copies.size > 0) return;
      listeners.delete(key);
      notes.delete(key);
    };
  }, [key]);
  const note = useSyncExternalStore(subscribe, () => notes.get(key) ?? '');
  const setNote = useCallback((text: string) => {
    if (text) notes.set(key, text);
    else notes.delete(key);
    for (const listener of [...(listeners.get(key) ?? [])]) listener();
  }, [key]);
  return [note, setNote];
}
