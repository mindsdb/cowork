import { act, renderHook } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { createFactorySearchStore, useFactorySearchQuery, useFactorySearchStore } from './useFactorySearchQuery';

/* The store and the query an account's readers see, as App and a field read them. */
function useAccountQuery(accountKey: string) {
  const store = useFactorySearchStore(accountKey);
  const [query, setQuery] = useFactorySearchQuery(store);
  return { store, query, setQuery };
}

it('keeps the query for its account, reads empty in the first render for another account, and stays cleared on the way back', () => {
  const seen: string[] = [];
  const { result, rerender } = renderHook(({ accountKey }) => {
    const state = useAccountQuery(accountKey);
    seen.push(`${accountKey}:${state.query}`);
    return state;
  }, { initialProps: { accountKey: 'alice' } });
  expect(result.current.query).toBe('');
  act(() => result.current.setQuery('sync'));
  expect(result.current.query).toBe('sync');
  rerender({ accountKey: 'alice' });
  expect(result.current.query).toBe('sync');

  seen.length = 0;
  rerender({ accountKey: 'bob' });
  expect(result.current.query).toBe('');
  /* Not one render for bob reads alice's query. */
  expect([...new Set(seen)]).toEqual(['bob:']);

  rerender({ accountKey: 'alice' });
  expect(result.current.query).toBe('');
});

it('drops a write from the setter an earlier account was given', () => {
  const { result, rerender } = renderHook(({ accountKey }) => useAccountQuery(accountKey), { initialProps: { accountKey: 'alice' } });
  const aliceSetQuery = result.current.setQuery;
  rerender({ accountKey: 'bob' });
  act(() => result.current.setQuery('bob query'));
  act(() => aliceSetQuery('alice query'));
  expect(result.current.query).toBe('bob query');
});

it('keeps one store for an account across renders, so its readers keep listening to it', () => {
  const { result, rerender } = renderHook(({ accountKey }) => useFactorySearchStore(accountKey), { initialProps: { accountKey: 'alice' } });
  const store = result.current;
  rerender({ accountKey: 'alice' });
  expect(result.current).toBe(store);
});

it('tells each listener about a new query, once, and not about the same query again', () => {
  const store = createFactorySearchStore();
  const listener = vi.fn();
  const stop = store.subscribe(listener);
  store.set('sync');
  store.set('sync');
  expect(store.get()).toBe('sync');
  expect(listener).toHaveBeenCalledOnce();
  stop();
  store.set('retry');
  expect(listener).toHaveBeenCalledOnce();
});
