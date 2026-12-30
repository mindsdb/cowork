import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../api', () => ({
  addCommentReply: vi.fn(),
  createCommentThread: vi.fn(),
  deleteCommentReply: vi.fn(),
  deleteCommentThread: vi.fn(),
  editCommentReply: vi.fn(),
  editCommentThread: vi.fn(),
  listCommentThreads: vi.fn(),
  markCommentsRead: vi.fn(),
  openCommentsStream: vi.fn(),
  setCommentThreadStatus: vi.fn(),
}));

import { addCommentReply, createCommentThread, listCommentThreads, openCommentsStream } from '../../../api';
import { useArtifactComments } from './useArtifactComments';

const VIEWER = { user_id: 'owner-user', email: 'owner@example.com', role: 'owner' };
const EXTERNAL_EVENT = {
  type: 'thread.updated',
  id: 'thread-1',
  actor_user_id: 'reviewer-user',
  updated_at: '2026-08-25T16:00:00Z',
  payload: { author: { user_id: 'reviewer-user' }, text: 'Please fix this.' },
};

describe('useArtifactComments unread feedback', () => {
  let streamHandlers;

  beforeEach(() => {
    vi.clearAllMocks();
    streamHandlers = null;
    listCommentThreads
      .mockResolvedValueOnce({ threads: [], viewer: VIEWER, unreadCount: 0 })
      .mockResolvedValue({ threads: [EXTERNAL_EVENT], viewer: VIEWER, unreadCount: 1 });
    openCommentsStream.mockImplementation((_userDir, _reportId, _since, handlers) => {
      streamHandlers = handlers;
      return { abort: vi.fn() };
    });
  });

  it('uses the server thread count when one unread thread emits multiple events', async () => {
    const { result } = renderHook(() => useArtifactComments('artifact', 'stable-id'));
    await waitFor(() => expect(streamHandlers).not.toBeNull());

    await act(async () => {
      streamHandlers.onEvent(EXTERNAL_EVENT);
    });
    await waitFor(() => expect(result.current.unreadCount).toBe(1));

    await act(async () => {
      streamHandlers.onEvent({ ...EXTERNAL_EVENT, updated_at: '2026-08-25T16:01:00Z' });
    });
    await waitFor(() => expect(listCommentThreads).toHaveBeenCalledTimes(3));
    expect(result.current.unreadCount).toBe(1);
  });
});

// The hook lives at the viewer level, not on the short-lived panel, so a change
// of artifact has to drop the previous one's state itself. Nothing crashes when
// it doesn't: the old threads simply keep drawing markers on the new artifact.
describe('useArtifactComments on switching artifact', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    openCommentsStream.mockReturnValue({ abort: vi.fn() });
  });

  it('drops the previous artifact\'s threads before the next set arrives', async () => {
    listCommentThreads
      .mockResolvedValueOnce({ threads: [{ id: 'thread-1' }], viewer: VIEWER, unreadCount: 3 })
      // The next artifact's load is still in flight — the window in which stale
      // state would be on screen.
      .mockReturnValue(new Promise(() => {}));

    const { result, rerender } = renderHook(
      ({ reportId }) => useArtifactComments('artifact', reportId),
      { initialProps: { reportId: 'first' } },
    );
    await waitFor(() => expect(result.current.threads).toHaveLength(1));
    expect(result.current.viewer).toEqual(VIEWER);

    rerender({ reportId: 'second' });

    expect(result.current.threads).toEqual([]);
    expect(result.current.viewer).toBeNull();
    expect(result.current.unreadCount).toBe(0);
  });
});

// A session that expired is terminal. Retrying it is invisible from the UI and
// turns one dead tab into a backoff loop hammering the server forever.
describe('useArtifactComments on a terminal auth failure', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    openCommentsStream.mockReturnValue({ abort: vi.fn() });
  });
  afterEach(() => vi.useRealTimers());

  it('stops for good on 401 instead of retrying', async () => {
    listCommentThreads.mockRejectedValue(
      Object.assign(new Error('Unauthorized'), { status: 401 }),
    );

    const { result } = renderHook(() => useArtifactComments('artifact', 'stable-id'));
    await act(async () => { await vi.advanceTimersByTimeAsync(60000); });

    expect(result.current.expired).toBe(true);
    expect(result.current.error).toBe('');
    expect(listCommentThreads).toHaveBeenCalledTimes(1);
    expect(openCommentsStream).not.toHaveBeenCalled();
  });
});

// A dropped connection is a passing warning (ENG-4383): plain words, cleared
// when loading recovers or after a few seconds; marking read retries quietly.
describe('useArtifactComments warnings', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    openCommentsStream.mockImplementation(() => ({ abort: vi.fn() }));
  });
  afterEach(() => { vi.useRealTimers(); });

  it('shows a dropped connection as "Failed to load comments" and clears it when loading recovers', async () => {
    listCommentThreads
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValue({ threads: [], viewer: VIEWER, unreadCount: 0 });
    const { result } = renderHook(() => useArtifactComments('artifact', 'stable-id'));

    await waitFor(() => expect(result.current.error).toBe('Failed to load comments'));
    await waitFor(() => expect(result.current.error).toBe(''), { timeout: 3000 });
    expect(listCommentThreads).toHaveBeenCalledTimes(2);
  });

  it('clears a warning on its own after a few seconds', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    listCommentThreads.mockResolvedValue({ threads: [], viewer: VIEWER, unreadCount: 0 });
    const { createCommentThread } = await import('../../../api');
    createCommentThread.mockRejectedValue(new Error('Comment too long'));
    const { result } = renderHook(() => useArtifactComments('artifact', 'stable-id'));
    await waitFor(() => expect(listCommentThreads).toHaveBeenCalled());

    await act(async () => { await result.current.create({ text: 'hi' }); });
    expect(result.current.error).toBe('Comment too long');

    await act(async () => { vi.advanceTimersByTime(6000); });
    expect(result.current.error).toBe('');
  });

  it('retries marking read quietly instead of showing an error', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    listCommentThreads.mockResolvedValue({ threads: [], viewer: VIEWER, unreadCount: 2 });
    const { markCommentsRead } = await import('../../../api');
    markCommentsRead.mockRejectedValueOnce(new TypeError('Failed to fetch')).mockResolvedValue({});
    const { result } = renderHook(() => useArtifactComments('artifact', 'stable-id'));
    await waitFor(() => expect(result.current.unreadCount).toBe(2));

    await act(async () => { await result.current.markRead(); });
    expect(result.current.error).toBe('');
    expect(result.current.unreadCount).toBe(2);

    await act(async () => { vi.advanceTimersByTime(4000); });
    await waitFor(() => expect(result.current.unreadCount).toBe(0));
    expect(markCommentsRead).toHaveBeenCalledTimes(2);
  });
});

// A viewer may read comments but not write them (ENG-5283). When the role
// changed after the list loaded, the comments service refuses the write with
// 403 `comment_not_allowed`; the comments then turn read-only, as a list
// answering `canComment: false` would, rather than flashing a warning that
// invites another try.
describe('useArtifactComments when commenting is refused', () => {
  const refusal = () => Object.assign(new Error('Only commenters and owners can comment.'), {
    status: 403, code: 'comment_not_allowed',
  });

  beforeEach(() => {
    vi.clearAllMocks();
    openCommentsStream.mockReturnValue({ abort: vi.fn() });
    listCommentThreads.mockResolvedValue({
      threads: [], viewer: { ...VIEWER, role: 'commenter' }, capabilities: { canComment: true, canResolve: false }, unreadCount: 0,
    });
  });

  it.each([
    ['a new comment', (current) => current.create({ text: 'hi' }), createCommentThread],
    ['a reply', (current) => current.reply('thread-1', 'hi'), addCommentReply],
  ])('turns read-only on a refused %s', async (_name, write, endpoint) => {
    endpoint.mockRejectedValue(refusal());
    const { result } = renderHook(() => useArtifactComments('artifact', 'stable-id'));
    await waitFor(() => expect(result.current.capabilities?.canComment).toBe(true));

    let ok;
    await act(async () => { ok = await write(result.current); });

    expect(ok).toBe(false);
    expect(result.current.capabilities).toEqual({ canComment: false, canResolve: false });
    expect(result.current.error).toBe('');
  });

  it('keeps commenting on any other refusal', async () => {
    createCommentThread.mockRejectedValue(Object.assign(new Error('not author'), { status: 403, code: null }));
    const { result } = renderHook(() => useArtifactComments('artifact', 'stable-id'));
    await waitFor(() => expect(result.current.capabilities?.canComment).toBe(true));

    await act(async () => { await result.current.create({ text: 'hi' }); });

    expect(result.current.capabilities?.canComment).toBe(true);
    expect(result.current.error).toBe('not author');
  });
});
