import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';

import { changedSinceSeen, readSeen, useSeenMarks, withSeen } from './useSeenMarks';


const KEY = 'test:seen';
const EARLY = '2026-12-01T09:00:00.000Z';
const LATER = '2026-12-01T10:00:00.000Z';


beforeEach(() => window.localStorage.clear());


describe('seen marks', () => {
  it('starts from a baseline, so history from before the upgrade reads as seen', () => {
    const state = readSeen(KEY);
    expect(changedSinceSeen(state, 'old', EARLY)).toBe(false);
    expect(changedSinceSeen(state, 'new', new Date(Date.now() + 60_000).toISOString())).toBe(true);
  });

  it('marks a task seen up to its change, and unseen again after a later one', () => {
    const state = withSeen({ baseline: EARLY, seen: {} }, [['t1', LATER]]);
    expect(changedSinceSeen(state, 't1', LATER)).toBe(false);
    expect(changedSinceSeen(state, 't1', '2026-12-01T11:00:00.000Z')).toBe(true);
  });

  it('never moves a mark back, and changes nothing when nothing is newer', () => {
    const state = { baseline: EARLY, seen: { t1: LATER } };
    expect(withSeen(state, [['t1', EARLY]])).toBe(state);
    expect(withSeen(state, [])).toBe(state);
  });

  it('keeps one store per key', () => {
    const one = renderHook(() => useSeenMarks('test:a', 't1', LATER));
    const other = readSeen('test:b');
    expect(changedSinceSeen(one.result.current.state, 't1', LATER)).toBe(false);
    expect(other.seen).toEqual({});
  });
});


/* ENG-5106: opening a finished task never marked it seen, so Home listed it
   again every time the person came back. */
describe('useSeenMarks', () => {
  it('marks the open task seen, and keeps it seen after the person leaves it', () => {
    const { result, rerender } = renderHook(
      ({ id, at }: { id: string | null; at: string | null }) => useSeenMarks(KEY, id, at),
      { initialProps: { id: 't1' as string | null, at: '2099-01-01T00:00:00.000Z' as string | null } },
    );
    expect(changedSinceSeen(result.current.state, 't1', '2099-01-01T00:00:00.000Z')).toBe(false);
    rerender({ id: null, at: null });
    expect(changedSinceSeen(result.current.state, 't1', '2099-01-01T00:00:00.000Z')).toBe(false);
    // Stored, so the next app start agrees.
    expect(changedSinceSeen(readSeen(KEY), 't1', '2099-01-01T00:00:00.000Z')).toBe(false);
  });

  it('marks others seen on request, as Clear does', () => {
    const { result } = renderHook(() => useSeenMarks(KEY, null, null));
    act(() => result.current.markSeen([['t2', '2099-01-01T00:00:00.000Z']]));
    expect(changedSinceSeen(result.current.state, 't2', '2099-01-01T00:00:00.000Z')).toBe(false);
  });
});
