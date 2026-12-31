import { describe, expect, it } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { useSideColumnLayout } from './useSideColumnLayout';

function setup(initial = { taskId: 'c1', occupied: true }) {
  return renderHook((props) => useSideColumnLayout(props), { initialProps: initial });
}

describe('useSideColumnLayout', () => {
  it('toggles expand and keeps a dragged share', () => {
    const { result } = setup();
    act(() => result.current.toggleExpand());
    expect(result.current.expanded).toBe(true);
    act(() => result.current.setShare(0.4));
    expect(result.current.share).toBe(0.4);
  });

  it('resets expanded when the column empties, and keeps it while it stays occupied', () => {
    const { result, rerender } = setup();
    act(() => result.current.setExpanded(true));
    rerender({ taskId: 'c1', occupied: true });
    expect(result.current.expanded).toBe(true);
    rerender({ taskId: 'c1', occupied: false });
    expect(result.current.expanded).toBe(false);
  });

  it('stays expanded when the chat gets its server id', () => {
    const { result, rerender } = setup({ taskId: 'tmp-1', occupied: true });
    act(() => result.current.setExpanded(true));
    rerender({ taskId: 'c1', renamedFrom: 'tmp-1', occupied: true });
    expect(result.current.expanded).toBe(true);
  });

  it('starts another chat collapsed and keeps the share', () => {
    const { result, rerender } = setup();
    act(() => { result.current.setExpanded(true); result.current.setShare(0.5); result.current.setResizing(true); });
    rerender({ taskId: 'c2', occupied: true });
    expect(result.current).toMatchObject({ expanded: false, resizing: false, share: 0.5 });
  });
});
