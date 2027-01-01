import { act, renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { messageNotice, type ComposerNotice } from './composerNotices';
import { useComposerNotice } from './useComposerNotice';


const queue: ComposerNotice = { key: 'queue', tone: 'neutral', title: '', queue: true };
const paused: ComposerNotice = { key: 'recovery:paused', tone: 'warning', title: 'Task paused', reopen: true };


function renderNotices(initial: Array<ComposerNotice | null>, scope = 'task-1') {
  return renderHook(({ candidates, taskId }) => useComposerNotice(candidates, taskId), {
    initialProps: { candidates: initial, taskId: scope },
  });
}


describe('useComposerNotice', () => {
  it('shows the most blocking notice with the rest behind it, next first, the queue included', () => {
    const { result } = renderNotices([paused, messageNotice('workspace', 'Uncommitted changes.'), queue]);

    expect(result.current.notice?.key).toBe('recovery:paused');
    expect(result.current.behind.map((notice) => notice.key)).toEqual(['workspace:Uncommitted changes.', 'queue']);
  });

  it('brings a waiting notice to the front, and the one it replaced waits behind it', () => {
    const { result } = renderNotices([paused, messageNotice('workspace', 'Uncommitted changes.'), queue]);

    act(() => result.current.show('queue'));
    expect(result.current.notice?.key).toBe('queue');
    expect(result.current.behind.map((notice) => notice.key)).toEqual(['recovery:paused', 'workspace:Uncommitted changes.']);
    act(() => result.current.show('recovery:paused'));
    expect(result.current.notice?.key).toBe('recovery:paused');
  });

  it('shows a dismissed error again when a retry fails with the same message', () => {
    const failed = messageNotice('error', 'Could not send your message.');
    const { result, rerender } = renderNotices([failed, queue]);
    act(() => result.current.dismiss(failed!.key));
    expect(result.current.notice?.key).toBe('queue');

    // The retry clears the error while it runs, then the same failure returns.
    rerender({ candidates: [null, queue], taskId: 'task-1' });
    rerender({ candidates: [failed, queue], taskId: 'task-1' });
    expect(result.current.notice?.key).toBe(failed!.key);
  });

  it('keeps a dismissal while the same notice stays present', () => {
    const warning = messageNotice('workspace', 'Uncommitted changes.');
    const { result, rerender } = renderNotices([warning]);
    act(() => result.current.dismiss(warning!.key));
    rerender({ candidates: [messageNotice('workspace', 'Uncommitted changes.')], taskId: 'task-1' });

    expect(result.current.notice).toBeNull();
  });

  it('returns to the top notice when a new one arrives, and resets on another task', () => {
    const warning = messageNotice('workspace', 'Uncommitted changes.');
    const { result, rerender } = renderNotices([warning, queue]);
    act(() => result.current.show('queue'));
    rerender({ candidates: [paused, warning, queue], taskId: 'task-1' });
    expect(result.current.notice?.key).toBe('recovery:paused');

    act(() => result.current.dismiss('recovery:paused'));
    rerender({ candidates: [paused, warning, queue], taskId: 'task-2' });
    expect(result.current.notice?.key).toBe('recovery:paused');
  });
});
