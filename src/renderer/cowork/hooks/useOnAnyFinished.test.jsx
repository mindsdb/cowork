import { describe, it, expect, vi } from 'vitest';
import { renderHook } from '@testing-library/react';

import { useOnAnyFinished } from './useOnAnyFinished';

function setup(initial) {
  const onFinished = vi.fn();
  const view = renderHook(({ ids }) => useOnAnyFinished(ids, onFinished), { initialProps: { ids: initial } });
  return { onFinished, update: (ids) => view.rerender({ ids }) };
}

describe('useOnAnyFinished', () => {
  it('fires when a running task stops', () => {
    const { onFinished, update } = setup(['a']);
    update([]);
    expect(onFinished).toHaveBeenCalledTimes(1);
  });

  it('fires when one task finishes as another starts in the same update', () => {
    const { onFinished, update } = setup(['a']);
    update(['b']);
    expect(onFinished).toHaveBeenCalledTimes(1);
  });

  it('fires once for an update in which several tasks stop', () => {
    const { onFinished, update } = setup(['a', 'b', 'c']);
    update(['c']);
    expect(onFinished).toHaveBeenCalledTimes(1);
  });

  it('stays quiet while tasks only start, reorder or stay running', () => {
    const { onFinished, update } = setup([]);
    update(['a']);
    update(['a', 'b']);
    update(['b', 'a']);
    update(new Set(['a', 'b']));
    expect(onFinished).not.toHaveBeenCalled();
  });

  it('does not fire on mount for what is already running', () => {
    const { onFinished } = setup(['a']);
    expect(onFinished).not.toHaveBeenCalled();
  });

  it('does not fire when only the callback changes', () => {
    const first = vi.fn();
    const second = vi.fn();
    const view = renderHook(({ cb }) => useOnAnyFinished(['a'], cb), { initialProps: { cb: first } });
    view.rerender({ cb: second });
    expect(first).not.toHaveBeenCalled();
    expect(second).not.toHaveBeenCalled();
  });
});
