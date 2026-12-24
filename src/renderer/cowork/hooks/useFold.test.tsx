import { act, renderHook } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { FOLD_MS, useFold } from './useFold';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('cancels a pending unmount when reopened before closing finishes', () => {
  vi.useFakeTimers();
  vi.stubGlobal('matchMedia', () => ({ matches: false }));
  const { result, rerender } = renderHook((open: boolean) => useFold(open), { initialProps: true });
  expect(result.current).toEqual({ mounted: true, folded: false });
  rerender(false);
  expect(result.current).toEqual({ mounted: true, folded: true });
  act(() => vi.advanceTimersByTime(FOLD_MS - 1));
  rerender(true);
  expect(result.current).toEqual({ mounted: true, folded: true });
  act(() => vi.advanceTimersByTime(FOLD_MS));
  expect(result.current).toEqual({ mounted: true, folded: false });
  rerender(false);
  act(() => vi.advanceTimersByTime(FOLD_MS));
  expect(result.current).toEqual({ mounted: false, folded: true });
});

it('skips both animation waits with reduced motion', () => {
  vi.stubGlobal('matchMedia', () => ({ matches: true }));
  const { result, rerender } = renderHook((open: boolean) => useFold(open), { initialProps: false });
  rerender(true);
  expect(result.current).toEqual({ mounted: true, folded: false });
  rerender(false);
  expect(result.current).toEqual({ mounted: false, folded: true });
});
