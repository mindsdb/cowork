import { describe, expect, it } from 'vitest';
import { renderHook } from '@testing-library/react';
import { nextOpenSeq, useOpenSeq } from './openSeq';

const A = { id: '0123456789abcdef0123456789abcdef', path: '/a' };
const B = { id: 'fedcba9876543210fedcba9876543210', path: '/b' };

describe('useOpenSeq', () => {
  it('gives every open a value never used before', () => {
    const before = nextOpenSeq();
    const { result, rerender } = renderHook(({ open, artifact }) => useOpenSeq(open, artifact), {
      initialProps: { open: true, artifact: A },
    });
    const first = result.current;
    expect(first).toBeGreaterThan(before);
    rerender({ open: false, artifact: A });
    rerender({ open: true, artifact: A });
    expect(result.current).toBeGreaterThan(first);
  });

  it('keeps the value while the same artifact changes, and moves on for another artifact in the same render', () => {
    const { result, rerender } = renderHook(({ artifact }) => useOpenSeq(true, artifact), {
      initialProps: { artifact: A },
    });
    const first = result.current;
    rerender({ artifact: { ...A, mtime: 5 } });
    expect(result.current).toBe(first);
    rerender({ artifact: B });
    expect(result.current).toBeGreaterThan(first);
  });
});
