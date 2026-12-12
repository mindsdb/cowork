import { useState, useSyncExternalStore } from 'react';

/* Factory's search query, which the search modal edits and each pane's
   search field shows. It lives in a small store, not in App's state, so a
   keystroke re-renders only the modal and the fields that read it. */
export interface FactorySearchStore {
  get: () => string;
  set: (query: string) => void;
  subscribe: (listener: () => void) => () => void;
}

export function createFactorySearchStore(): FactorySearchStore {
  let query = '';
  const listeners = new Set<() => void>();
  return {
    get: () => query,
    set: next => {
      if (next === query) return;
      query = next;
      for (const listener of listeners) listener();
    },
    subscribe: listener => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}

/* A store that reads '' and keeps no write, for a workspace given none. */
export const NO_FACTORY_SEARCH: FactorySearchStore = { get: () => '', set: () => {}, subscribe: () => () => {} };

/* One store per account: a new account key gets a new, empty store in the
   same render, so no bar or modal ever shows another account's query.
   Coming back to an earlier account starts empty too, and a write to an
   earlier account's store reaches nobody. */
export function useFactorySearchStore(accountKey: string): FactorySearchStore {
  const [entry, setEntry] = useState(() => ({ accountKey, store: createFactorySearchStore() }));
  if (entry.accountKey === accountKey) return entry.store;
  const next = { accountKey, store: createFactorySearchStore() };
  setEntry(next);
  return next.store;
}

export function useFactorySearchQuery(store: FactorySearchStore): [string, (query: string) => void] {
  return [useSyncExternalStore(store.subscribe, store.get), store.set];
}
