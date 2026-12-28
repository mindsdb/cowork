import { describe, expect, it, vi } from 'vitest';
import { useEffect } from 'react';
import { act, renderHook } from '@testing-library/react';
import { useArtifactBesideChat } from './useArtifactBesideChat';

const A = { id: '0123456789abcdef0123456789abcdef', path: '/p/a/index.html', title: 'A', projectId: 'p1' };
const B = { id: 'fedcba9876543210fedcba9876543210', path: '/p/b/index.html', title: 'B' };
const NO_ID = { path: '/p/c.md', title: 'C' };

function setup(taskId = 'c1') {
  return renderHook((props) => useArtifactBesideChat(props), { initialProps: { taskId } });
}

describe('useArtifactBesideChat', () => {
  it('opens and closes, with the view and share requests', () => {
    const { result } = setup();
    act(() => result.current.open(A, { view: { scroll: 3 } }));
    expect(result.current.item).toMatchObject({ artifact: A, viewRequest: { view: { scroll: 3 } }, shareRequest: null });
    act(() => result.current.close());
    expect(result.current.item).toBeNull();
  });

  it('keeps the shown artifact and its open counter for the same artifact, and only adds a share request', () => {
    const { result } = setup();
    act(() => result.current.open(A));
    act(() => result.current.update({ ...A, publishedUrl: 'https://x' }));
    const seq = result.current.openSeq;
    act(() => result.current.open({ id: '01234567', stableId: A.id, path: A.path }, { share: true, view: { scroll: 9 } }));
    expect(result.current.openSeq).toBe(seq);
    expect(result.current.item.artifact.publishedUrl).toBe('https://x');
    expect(result.current.item.shareRequest).toEqual({});
    expect(result.current.item.viewRequest).toBeNull();
  });

  it('reopens an artifact with no identity, so a click reloads it', () => {
    const { result } = setup();
    act(() => result.current.open(NO_ID));
    const seq = result.current.openSeq;
    act(() => result.current.open(NO_ID));
    expect(result.current.openSeq).toBeGreaterThan(seq);
  });

  it('goes through the registered guard for another artifact, and runs onLeft only once it lets go', () => {
    const { result } = setup();
    act(() => result.current.open(A));
    let held = null;
    act(() => result.current.registerLeave((then) => { held = then; }));
    const onLeft = vi.fn();
    act(() => result.current.open(B, { onLeft }));
    expect(result.current.item.artifact).toBe(A);
    expect(onLeft).not.toHaveBeenCalled();
    act(() => { result.current.close(); held(); });
    expect(onLeft).toHaveBeenCalledTimes(1);
    expect(result.current.item.artifact).toBe(B);
  });

  it('leave with nothing shown just runs then', () => {
    const { result } = setup();
    const then = vi.fn();
    act(() => result.current.leave(then));
    expect(then).toHaveBeenCalledTimes(1);
  });

  it('update ignores another artifact, never changes id, path or projectId, and does nothing after close', () => {
    const { result } = setup();
    act(() => result.current.open({ id: '01234567', stableId: A.id, path: A.path, title: 'A' }));
    act(() => result.current.update(B));
    expect(result.current.item.artifact.title).toBe('A');
    act(() => result.current.update({ id: A.id, path: '/other', projectId: 'p9', mtime: 7 }));
    expect(result.current.item.artifact).toMatchObject({ id: '01234567', path: A.path, mtime: 7 });
    expect(result.current.item.artifact.projectId).toBeUndefined();
    act(() => result.current.close());
    act(() => result.current.update({ ...A, mtime: 8 }));
    expect(result.current.item).toBeNull();
  });

  it('shows nothing in another chat', () => {
    const { result, rerender } = setup();
    act(() => result.current.open(A));
    rerender({ taskId: 'c2' });
    expect(result.current.item).toBeNull();
    rerender({ taskId: 'c1' });
    expect(result.current.item).toBeNull();
  });

  it('keeps the artifact when the chat gets its server id, and still drops it for another chat', () => {
    const { result, rerender } = setup('tmp-1');
    act(() => result.current.open(A));
    const seq = result.current.openSeq;
    rerender({ taskId: 'c1', renamedFrom: 'tmp-1' });
    expect(result.current.item).toMatchObject({ taskId: 'c1', artifact: A });
    expect(result.current.openSeq).toBe(seq);
    act(() => result.current.open(A, { share: true }));
    expect(result.current.item.shareRequest).toEqual({});
    rerender({ taskId: 'c2', renamedFrom: 'tmp-2' });
    expect(result.current.item).toBeNull();
  });

  it('keeps an item opened by an effect of the commit that switches chats', () => {
    const { result, rerender } = renderHook(({ taskId }) => {
      const side = useArtifactBesideChat({ taskId });
      const { open } = side;
      useEffect(() => {
        if (taskId === 'c2') open(B);
      // Only the chat switch opens; `open` is new on every render.
      // eslint-disable-next-line react-hooks/exhaustive-deps
      }, [taskId]);
      return side;
    }, { initialProps: { taskId: 'c1' } });
    act(() => result.current.open(A));
    rerender({ taskId: 'c2' });
    expect(result.current.item).toMatchObject({ taskId: 'c2', artifact: B });
  });

  it('update does not add a stableId the shown artifact did not have', () => {
    const { result } = setup();
    act(() => result.current.open(A));
    act(() => result.current.update({ id: '01234567', stableId: '01234567-89ab-cdef-0123-456789abcdef', mtime: 7 }));
    expect(result.current.item.artifact).toMatchObject({ id: A.id, mtime: 7 });
    expect(result.current.item.artifact).not.toHaveProperty('stableId');
  });

  it('opens nothing when disabled', () => {
    const { result } = renderHook(() => useArtifactBesideChat({ taskId: 'c1', enabled: false }));
    act(() => result.current.open(A));
    expect(result.current.item).toBeNull();
  });
});
