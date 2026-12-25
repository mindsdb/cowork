import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { CodingEvent, CodingSession, DiffFile, GitState } from './api';
import { resetDocumentVisibility, setDocumentVisibility } from '../../../../tests/helpers/visibility';


const api = vi.hoisted(() => ({
  session: vi.fn(),
  events: vi.fn(),
  git: vi.fn(),
  diff: vi.fn(),
  openStream: vi.fn(() => () => {}),
}));

vi.mock('./api', async (importOriginal) => {
  const original = await importOriginal<typeof import('./api')>();
  return {
    ...original,
    codingApi: api,
    openCodingEventStream: api.openStream,
  };
});

import { reconcileDelayMs, useCodingSession } from './useCodingSession';


function session(id: string, title = id): CodingSession {
  return {
    schema_version: 1,
    id,
    title,
    engine_id: 'codex',
    engine_adapter_version: '1',
    model: 'fable',
    permission_mode: 'supervised',
    status: 'completed',
    source_path: `/work/${id}`,
    workspace_path: `/work/${id}-task`,
    workspace_kind: 'git_worktree',
    source_dirty: false,
    event_count: 0,
    created_at: '2026-08-21T09:00:00Z',
    updated_at: '2026-08-21T09:05:00Z',
  };
}


function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}


function event(seq: number, type: CodingEvent['type'], text = ''): CodingEvent {
  return {
    schema_version: 1,
    seq,
    timestamp: '',
    type,
    title: '',
    text,
    phase: 'progress',
    data: {},
  };
}


describe('useCodingSession', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    api.events.mockResolvedValue({ items: [], next_seq: 0 });
    api.git.mockImplementation(async (id: string) => ({
      is_git: true,
      detached: true,
      dirty: false,
      status_lines: [],
      worktree_path: `/work/${id}-task`,
      source_path: `/work/${id}`,
    }));
    api.diff.mockResolvedValue({ files: [] });
  });

  it('does not let a late refresh from the previous task overwrite the selected task', async () => {
    const lateA = deferred<CodingSession>();
    let aCalls = 0;
    api.session.mockImplementation(async (id: string) => {
      if (id === 'a' && ++aCalls > 1) return lateA.promise;
      return session(id);
    });
    const { result, rerender } = renderHook(
      ({ id }: { id: string }) => useCodingSession(id),
      { initialProps: { id: 'a' } },
    );
    await waitFor(() => expect(result.current.session?.id).toBe('a'));

    let refresh!: Promise<void>;
    act(() => { refresh = result.current.refresh(); });
    rerender({ id: 'b' });
    await waitFor(() => expect(result.current.session?.id).toBe('b'));

    lateA.resolve(session('a', 'late result'));
    await act(async () => { await refresh; });

    expect(result.current.session?.id).toBe('b');
    expect(result.current.session?.title).toBe('b');
  });

  it('skips Git and full diff requests for chat on open, live file changes and manual refresh', async () => {
    api.session.mockResolvedValue(session('a'));
    const { result } = renderHook(() => useCodingSession('a', true, { includeReview: false }));
    await waitFor(() => expect(api.openStream).toHaveBeenCalled());
    const live = vi.mocked(api.openStream).mock.calls.at(-1) as unknown as [string, number, (e: CodingEvent) => void];
    await act(async () => {
      live[2](event(1, 'file_change'));
      await result.current.refresh();
      await new Promise(resolve => setTimeout(resolve, 180));
    });
    expect(result.current.events).toHaveLength(1);
    expect(api.git).not.toHaveBeenCalled();
    expect(api.diff).not.toHaveBeenCalled();
  });

  it('loads the task and opens live updates when optional Git review data fails', async () => {
    api.session.mockResolvedValue(session('a'));
    api.git.mockRejectedValueOnce(new Error('git temporarily unavailable'));
    api.diff.mockRejectedValueOnce(new Error('diff temporarily unavailable'));

    const { result } = renderHook(() => useCodingSession('a'));

    await waitFor(() => expect(result.current.session?.id).toBe('a'));
    expect(api.openStream).toHaveBeenCalledWith('a', 0, expect.any(Function), expect.any(Function), expect.any(Function));
    expect(result.current.loading).toBe(false);
  });

  it('keeps the last review when a read fails, and reports it only once the turn is over', async () => {
    const file: DiffFile = { path: 'a.ts', status: 'M', additions: 1, deletions: 0, patch: '+a', binary: false };
    api.session.mockResolvedValue({ ...session('a'), status: 'running' });
    api.diff.mockResolvedValueOnce({ files: [file] });
    const { result } = renderHook(() => useCodingSession('a'));
    await waitFor(() => expect(result.current.diff).toEqual([file]));
    await waitFor(() => expect(result.current.session?.status).toBe('running'));

    api.diff.mockRejectedValue(new Error('Files changed since review'));
    await act(async () => { await result.current.refreshReview('a'); });
    expect(result.current.diff).toEqual([file]);
    expect(result.current.reviewError).toBe('');

    api.session.mockResolvedValue(session('a'));
    await act(async () => { await result.current.refresh(); });
    await waitFor(() => expect(result.current.reviewError).toBe('Files changed since review'));
    expect(result.current.diff).toEqual([file]);

    api.diff.mockResolvedValue({ files: [] });
    await act(async () => { await result.current.refreshReview('a'); });
    expect(result.current.diff).toEqual([]);
    expect(result.current.reviewError).toBe('');
  });

  it('closes live updates and reconciliation while the Code workspace is hidden', async () => {
    vi.useFakeTimers();
    try {
      const close = vi.fn();
      api.openStream.mockReturnValueOnce(close);
      api.session.mockResolvedValue(session('a'));
      const view = renderHook(
        ({ active }: { active: boolean }) => useCodingSession('a', active),
        { initialProps: { active: true } },
      );
      await act(async () => { await Promise.resolve(); await Promise.resolve(); });
      expect(api.openStream).toHaveBeenCalledOnce();
      const callsBeforeHiding = api.session.mock.calls.length;

      view.rerender({ active: false });
      expect(close).toHaveBeenCalledOnce();
      await act(async () => { vi.advanceTimersByTime(10_000); });

      expect(api.session).toHaveBeenCalledTimes(callsBeforeHiding);
    } finally {
      vi.useRealTimers();
    }
  });

  it('retains a suspended transcript and resumes from its last buffered event', async () => {
    const late = deferred<CodingSession>();
    api.session.mockResolvedValueOnce(session('a')).mockReturnValueOnce(late.promise);
    api.events.mockResolvedValueOnce({ items: [event(1, 'command_result', 'first')], next_seq: 1 })
      .mockResolvedValueOnce({ items: [event(3, 'command_result', 'third')], next_seq: 3 });
    const view = renderHook(({ active }) => useCodingSession('a', active, { includeReview: false }),
      { initialProps: { active: true } });
    await waitFor(() => expect(api.openStream).toHaveBeenCalledOnce());
    const live = api.openStream.mock.calls[0] as unknown as [string, number, (e: CodingEvent) => void];
    act(() => live[2](event(2, 'file_change', 'second')));
    view.rerender({ active: false });
    expect(view.result.current.events.map(item => item.seq)).toEqual([1, 2]);

    view.rerender({ active: true });
    expect(view.result.current.session?.id).toBe('a');
    expect(api.events).toHaveBeenLastCalledWith('a', 2);
    await waitFor(() => expect(view.result.current.events.map(item => item.seq)).toEqual([1, 2, 3]));
    await act(async () => { late.resolve(session('a', 'updated')); });
    expect(view.result.current.session?.title).toBe('updated');
  });

  it('pauses reconciliation while the document is hidden and catches up once it is visible', async () => {
    vi.useFakeTimers();
    try {
      api.session.mockResolvedValue(session('a'));
      renderHook(() => useCodingSession('a'));
      await act(async () => { await Promise.resolve(); await Promise.resolve(); });
      const callsBeforeHiding = api.session.mock.calls.length;

      act(() => setDocumentVisibility('hidden'));
      await act(async () => { vi.advanceTimersByTime(10_000); });
      expect(api.session).toHaveBeenCalledTimes(callsBeforeHiding);

      act(() => setDocumentVisibility('visible'));
      expect(api.session).toHaveBeenCalledTimes(callsBeforeHiding + 1);
    } finally {
      resetDocumentVisibility();
      vi.useRealTimers();
    }
  });

  it('closes the live stream while the document is hidden and reopens it from the cursor once visible', async () => {
    vi.useFakeTimers();
    try {
      const close = vi.fn();
      const closeReopened = vi.fn();
      api.openStream.mockReturnValueOnce(close).mockReturnValueOnce(closeReopened);
      api.session.mockResolvedValue(session('a'));
      api.events.mockResolvedValueOnce({ items: [event(1, 'agent_message', 'Hello'), event(2, 'agent_message', 'World')], next_seq: 2 });
      const { unmount } = renderHook(() => useCodingSession('a'));
      await act(async () => { await Promise.resolve(); await Promise.resolve(); });
      expect(api.openStream).toHaveBeenCalledWith('a', 2, expect.any(Function), expect.any(Function), expect.any(Function));

      act(() => setDocumentVisibility('hidden'));
      expect(close).toHaveBeenCalledOnce();
      expect(api.openStream).toHaveBeenCalledOnce();

      act(() => setDocumentVisibility('visible'));
      expect(api.openStream).toHaveBeenCalledTimes(2);
      expect(api.openStream).toHaveBeenLastCalledWith('a', 2, expect.any(Function), expect.any(Function), expect.any(Function));
      expect(closeReopened).not.toHaveBeenCalled();

      unmount();
      expect(closeReopened).toHaveBeenCalledOnce();
      expect(close).toHaveBeenCalledOnce();
    } finally {
      resetDocumentVisibility();
      vi.useRealTimers();
    }
  });

  it('restores the conversation without waiting for slow Git review data', async () => {
    const slowGit = deferred<never>();
    const slowDiff = deferred<never>();
    api.session.mockResolvedValue(session('a'));
    api.git.mockReturnValue(slowGit.promise);
    api.diff.mockReturnValue(slowDiff.promise);

    const { result } = renderHook(() => useCodingSession('a'));

    await waitFor(() => expect(result.current.session?.id).toBe('a'));
    expect(result.current.loading).toBe(false);
    expect(api.openStream).toHaveBeenCalledWith('a', 0, expect.any(Function), expect.any(Function), expect.any(Function));
  });

  it('batches live event deltas into one display-frame update', async () => {
    vi.useFakeTimers();
    try {
      api.session.mockResolvedValue(session('a'));
      const { result } = renderHook(() => useCodingSession('a'));
      await act(async () => { await Promise.resolve(); await Promise.resolve(); });
      const streamCalls = api.openStream.mock.calls as unknown as Array<[
        string,
        number,
        (event: CodingEvent) => void,
      ]>;
      const onEvent = streamCalls[0]?.[2];
      expect(onEvent).toBeTypeOf('function');
      if (!onEvent) throw new Error('Live event handler was not registered.');

      act(() => {
        onEvent(event(1, 'agent_message', 'Hello'));
        onEvent(event(2, 'agent_message', ' world'));
      });

      await act(async () => { vi.advanceTimersByTime(16); });
      // The hook preserves both persisted frames, but publishes them to React
      // together so the transcript only rerenders once per display frame.
      expect(result.current.events.map((item) => item.text)).toEqual(['Hello', ' world']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('orders a reconciled event behind an earlier buffered live event', async () => {
    vi.useFakeTimers();
    try {
      api.session.mockResolvedValue(session('a'));
      const { result } = renderHook(() => useCodingSession('a'));
      await act(async () => { await Promise.resolve(); await Promise.resolve(); });
      const streamCalls = api.openStream.mock.calls as unknown as Array<[
        string,
        number,
        (event: CodingEvent) => void,
      ]>;
      const onEvent = streamCalls[0]?.[2];
      if (!onEvent) throw new Error('Live event handler was not registered.');

      act(() => { onEvent(event(1, 'agent_message', 'First')); });
      api.events.mockResolvedValueOnce({ items: [event(2, 'agent_message', 'Second')], next_seq: 2 });
      await act(async () => { await result.current.refresh(); });
      await act(async () => { vi.advanceTimersByTime(16); });

      expect(result.current.events.map((item) => item.seq)).toEqual([1, 2]);
      expect(result.current.events.map((item) => item.text)).toEqual(['First', 'Second']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('reports a backend that stops answering instead of showing stale state as live', async () => {
    vi.useFakeTimers();
    try {
      api.session.mockImplementation(async () => session('a'));
      const { result } = renderHook(() => useCodingSession('a'));
      await act(async () => { await Promise.resolve(); await Promise.resolve(); });
      expect(result.current.session?.id).toBe('a');
      expect(result.current.error).toBe('');

      api.session.mockRejectedValue(new Error('Coding request failed (502)'));
      api.events.mockRejectedValue(new Error('Coding request failed (502)'));
      await act(async () => { vi.advanceTimersByTime(2_500); await Promise.resolve(); await Promise.resolve(); });
      expect(result.current.error).toBe('Coding request failed (502)');
      expect(result.current.session?.id).toBe('a');

      api.session.mockImplementation(async () => session('a'));
      api.events.mockResolvedValue({ items: [], next_seq: 0 });
      await act(async () => { vi.advanceTimersByTime(2_500); await Promise.resolve(); await Promise.resolve(); });
      expect(result.current.error).toBe('');
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps the session and events identity across a reconcile poll that returns identical data', async () => {
    vi.useFakeTimers();
    try {
      api.session.mockImplementation(async () => session('a'));
      api.events.mockResolvedValueOnce({ items: [event(1, 'agent_message', 'Hello')], next_seq: 1 });
      const { result } = renderHook(() => useCodingSession('a'));
      await act(async () => { await Promise.resolve(); await Promise.resolve(); });
      const loaded = result.current.session;
      const loadedEvents = result.current.events;
      expect(loaded?.id).toBe('a');
      expect(loadedEvents).toHaveLength(1);

      await act(async () => { vi.advanceTimersByTime(2_500); await Promise.resolve(); await Promise.resolve(); });
      expect(api.session.mock.calls.length).toBeGreaterThanOrEqual(2);
      expect(api.events.mock.calls.length).toBeGreaterThanOrEqual(2);
      expect(result.current.session).toBe(loaded);
      expect(result.current.events).toBe(loadedEvents);

      api.session.mockImplementation(async () => session('a', 'renamed'));
      await act(async () => { vi.advanceTimersByTime(2_500); await Promise.resolve(); await Promise.resolve(); });
      expect(result.current.session?.title).toBe('renamed');
    } finally {
      vi.useRealTimers();
    }
  });

  it('indexes the latest event per type as events arrive instead of on every read', async () => {
    api.session.mockResolvedValue(session('a'));
    api.events.mockResolvedValueOnce({
      items: [
        event(1, 'agent_message', 'Hello'),
        { ...event(2, 'agent_message'), phase: 'completed' },
        event(3, 'error', 'First failure'),
      ],
      next_seq: 3,
    });
    const { result } = renderHook(() => useCodingSession('a'));
    await waitFor(() => expect(result.current.events).toHaveLength(3));

    const indexed = result.current.latestEvents;
    expect(indexed.agent_message?.latest.seq).toBe(2);
    expect(indexed.agent_message?.latestWithText?.text).toBe('Hello');
    expect(indexed.error?.latest.text).toBe('First failure');

    await act(async () => { await result.current.refresh(); });
    expect(result.current.latestEvents).toBe(indexed);

    const onEvent = (api.openStream.mock.calls as unknown as Array<[
      string,
      number,
      (event: CodingEvent) => void,
    ]>)[0]?.[2];
    if (!onEvent) throw new Error('Live event handler was not registered.');
    await act(async () => {
      onEvent(event(4, 'error', 'Second failure'));
      await new Promise((resolve) => window.setTimeout(resolve, 20));
    });

    expect(result.current.latestEvents.error?.latest.text).toBe('Second failure');
    expect(result.current.latestEvents.agent_message).toBe(indexed.agent_message);
  });

  it('falls back to the previous wording when a reconciled event replaces the latest text with none', async () => {
    api.session.mockResolvedValue(session('a'));
    api.events.mockResolvedValueOnce({
      items: [
        event(1, 'agent_message', 'Hello'),
        event(2, 'agent_message', 'Draft'),
        event(3, 'agent_message', 'Final'),
      ],
      next_seq: 3,
    });
    const { result } = renderHook(() => useCodingSession('a'));
    await waitFor(() => expect(result.current.events).toHaveLength(3));
    expect(result.current.latestEvents.agent_message?.latestWithText?.text).toBe('Final');

    api.events.mockResolvedValueOnce({ items: [{ ...event(3, 'agent_message'), phase: 'completed' }], next_seq: 3 });
    await act(async () => { await result.current.refresh(); });
    expect(result.current.latestEvents.agent_message?.latest.phase).toBe('completed');
    expect(result.current.latestEvents.agent_message?.latestWithText?.text).toBe('Draft');

    api.events.mockResolvedValueOnce({ items: [{ ...event(2, 'agent_message'), phase: 'completed' }], next_seq: 3 });
    await act(async () => { await result.current.refresh(); });
    expect(result.current.latestEvents.agent_message?.latest.seq).toBe(3);
    expect(result.current.latestEvents.agent_message?.latestWithText?.text).toBe('Hello');
  });

  it('reloads the task when the runtime reports a command result', async () => {
    api.session.mockResolvedValue(session('a'));
    renderHook(() => useCodingSession('a'));
    await waitFor(() => expect(api.openStream).toHaveBeenCalledOnce());
    const onEvent = (api.openStream.mock.calls as unknown as Array<[
      string,
      number,
      (event: CodingEvent) => void,
    ]>)[0]?.[2];
    if (!onEvent) throw new Error('Live event handler was not registered.');
    const callsBefore = api.session.mock.calls.length;

    act(() => { onEvent({ ...event(1, 'command_result', 'Cancel rejected'), phase: 'failed' }); });

    expect(api.session).toHaveBeenCalledTimes(callsBefore + 1);
  });

  it('reloads the task when an answer from another view arrives, so its question card closes at once', async () => {
    const pending_question = { id: 'q1', questions: [] };
    api.session.mockResolvedValue({ ...session('a'), status: 'running', pending_question });
    const { result } = renderHook(() => useCodingSession('a'));
    await waitFor(() => expect(result.current.session?.pending_question?.id).toBe('q1'));
    await waitFor(() => expect(api.openStream).toHaveBeenCalledOnce());
    const onEvent = (api.openStream.mock.calls as unknown as Array<[
      string,
      number,
      (event: CodingEvent) => void,
    ]>)[0]?.[2];
    if (!onEvent) throw new Error('Live event handler was not registered.');
    api.session.mockResolvedValue({ ...session('a'), status: 'running', pending_question: null });

    act(() => { onEvent({ ...event(1, 'user_message', 'Your answers'), phase: 'completed', data: { questionId: 'q1' } }); });

    await waitFor(() => expect(result.current.session?.pending_question).toBeNull());
  });

  it('coalesces repeated review invalidations while a scan is in flight', async () => {
    vi.useFakeTimers();
    try {
      const firstGit = deferred<GitState>();
      const firstDiff = deferred<{ files: DiffFile[] }>();
      api.session.mockResolvedValue(session('a'));
      api.git
        .mockReturnValueOnce(firstGit.promise)
        .mockResolvedValue({ is_git: true, detached: true, dirty: true, status_lines: [], worktree_path: '/work/a-task', source_path: '/work/a' });
      api.diff
        .mockReturnValueOnce(firstDiff.promise)
        .mockResolvedValue({ files: [] });
      renderHook(() => useCodingSession('a'));
      await act(async () => { await Promise.resolve(); await Promise.resolve(); });
      const onEvent = (api.openStream.mock.calls as unknown as Array<[
        string,
        number,
        (event: CodingEvent) => void,
      ]>)[0]?.[2];
      if (!onEvent) throw new Error('Live event handler was not registered.');

      act(() => {
        onEvent(event(1, 'file_change'));
        onEvent(event(2, 'diff'));
        onEvent(event(3, 'file_change'));
        vi.advanceTimersByTime(150);
      });
      expect(api.git).toHaveBeenCalledTimes(1);
      expect(api.diff).toHaveBeenCalledTimes(1);

      firstGit.resolve({ is_git: true, detached: true, dirty: false, status_lines: [], worktree_path: '/work/a-task', source_path: '/work/a' });
      firstDiff.resolve({ files: [] });
      await act(async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); });

      expect(api.git).toHaveBeenCalledTimes(2);
      expect(api.diff).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('reconciles event frames missed while the live stream is disconnected', async () => {
    vi.useFakeTimers();
    try {
      api.session.mockResolvedValue(session('a'));
      api.events
        .mockResolvedValueOnce({ items: [], next_seq: 0 })
        .mockResolvedValueOnce({
          items: [{
            schema_version: 1,
            seq: 1,
            timestamp: '2026-08-21T09:05:01Z',
            type: 'agent_message',
            title: '',
            text: 'Recovered output',
            phase: 'completed',
            data: {},
          }],
          next_seq: 1,
        });
      const { result } = renderHook(() => useCodingSession('a'));
      await act(async () => { await Promise.resolve(); await Promise.resolve(); });

      await act(async () => { vi.advanceTimersByTime(2_500); await Promise.resolve(); await Promise.resolve(); });

      expect(result.current.events.map((item) => item.text)).toEqual(['Recovered output']);
      expect(api.events).toHaveBeenLastCalledWith('a', 0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('polls only as a slow safety net while the live stream is connected', async () => {
    vi.useFakeTimers();
    try {
      api.session.mockResolvedValue(session('a'));
      renderHook(() => useCodingSession('a'));
      await act(async () => { await Promise.resolve(); await Promise.resolve(); });
      const [, , , markError, markOpen] = api.openStream.mock.calls[0] as unknown as
        [string, number, unknown, () => void, () => void];
      act(() => markOpen());
      const callsWhileHealthy = api.events.mock.calls.length;

      await act(async () => { vi.advanceTimersByTime(27_500); });
      expect(api.events).toHaveBeenCalledTimes(callsWhileHealthy);
      await act(async () => { vi.advanceTimersByTime(2_500); });
      expect(api.events).toHaveBeenCalledTimes(callsWhileHealthy + 1);

      act(() => markError());
      await act(async () => { vi.advanceTimersByTime(2_500); });
      expect(api.events).toHaveBeenCalledTimes(callsWhileHealthy + 2);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('reconcileDelayMs', () => {
  it('backs off while the backend keeps failing and caps at the safety interval', () => {
    expect(reconcileDelayMs(false, 0)).toBe(2_500);
    expect(reconcileDelayMs(false, 1)).toBe(2_500);
    expect(reconcileDelayMs(false, 2)).toBe(5_000);
    expect(reconcileDelayMs(false, 4)).toBe(20_000);
    expect(reconcileDelayMs(false, 9)).toBe(30_000);
    expect(reconcileDelayMs(true, 0)).toBe(30_000);
  });
});
