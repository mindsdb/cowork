import { act, renderHook } from '@testing-library/react';
import { expect, it } from 'vitest';
import { useFactorySearchQuery } from './useFactorySearchQuery';

it('keeps the query for its account, reads empty in the first render for another account, and stays cleared on the way back', () => {
  const seen: string[] = [];
  const { result, rerender } = renderHook(({ accountKey }) => {
    const state = useFactorySearchQuery(accountKey);
    seen.push(`${accountKey}:${state[0]}`);
    return state;
  }, { initialProps: { accountKey: 'alice' } });
  expect(result.current[0]).toBe('');
  act(() => result.current[1]('sync'));
  expect(result.current[0]).toBe('sync');
  rerender({ accountKey: 'alice' });
  expect(result.current[0]).toBe('sync');

  seen.length = 0;
  rerender({ accountKey: 'bob' });
  expect(result.current[0]).toBe('');
  /* Not one render for bob reads alice's query. */
  expect([...new Set(seen)]).toEqual(['bob:']);

  rerender({ accountKey: 'alice' });
  expect(result.current[0]).toBe('');
});

it('drops a write from the setter an earlier account was given', () => {
  const { result, rerender } = renderHook(({ accountKey }) => useFactorySearchQuery(accountKey), { initialProps: { accountKey: 'alice' } });
  const aliceSetQuery = result.current[1];
  rerender({ accountKey: 'bob' });
  act(() => result.current[1]('bob query'));
  act(() => aliceSetQuery('alice query'));
  expect(result.current[0]).toBe('bob query');
});
