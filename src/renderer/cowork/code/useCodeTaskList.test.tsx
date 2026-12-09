import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { CodingSession } from './api';
import { resetDocumentVisibility, setDocumentVisibility } from '../../../../tests/helpers/visibility';


const sessions = vi.hoisted(() => vi.fn());
const windowSignal = vi.hoisted(() => ({ send: null as ((visible: boolean) => void) | null }));

vi.mock('./api', () => ({
  codingApi: { sessions },
}));
vi.mock('../../platform/host', () => ({
  host: {
    onWindowVisibility: (cb: (visible: boolean) => void) => { windowSignal.send = cb; return () => {}; },
  },
}));

import { useCodeTaskList, withKnownArchived } from './useCodeTaskList';


function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}


function renderTaskList(newTask: boolean) {
  const onSelectionChange = vi.fn();
  const onSessionsChange = vi.fn();
  const rendered = renderHook(
    ({ intentionalSurface }: { intentionalSurface: boolean }) => useCodeTaskList({
      sessions: [],
      selectedId: null,
      newTask: intentionalSurface,
      currentSession: null,
      onSessionsChange,
      onSelectionChange,
    }),
    { initialProps: { intentionalSurface: newTask } },
  );
  return { ...rendered, onSelectionChange, onSessionsChange };
}


function codingSession(overrides: Partial<CodingSession> = {}): CodingSession {
  return {
    schema_version: 1,
    id: 'task-1',
    title: 'Task',
    engine_id: 'codex',
    engine_adapter_version: '1',
    model: 'gpt',
    permission_mode: 'supervised',
    status: 'running',
    source_path: '/tmp/repo',
    workspace_path: '/tmp/workspace',
    workspace_kind: 'local_copy',
    source_dirty: false,
    event_count: 1,
    created_at: '2026-08-31T09:00:00Z',
    updated_at: '2026-08-31T09:00:00Z',
    ...overrides,
  };
}


describe('useCodeTaskList', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    sessions.mockResolvedValue({ items: [] });
  });

  it('retries list errors without navigating away from the task browser', async () => {
    sessions.mockRejectedValueOnce(new Error('Offline'));
    const view = renderTaskList(true);
    await act(async () => {});
    expect(view.result.current.error).toBe('Offline');
    sessions.mockResolvedValueOnce({ items: [codingSession()] });
    await act(async () => view.result.current.retry());
    expect(view.result.current).toMatchObject({ loading: false, error: '' });
    expect(view.onSelectionChange).not.toHaveBeenCalled();
    expect(view.onSessionsChange).toHaveBeenCalledWith([codingSession()]);
    expect(sessions).toHaveBeenLastCalledWith(true);
  });

  it('lists direct tasks and their forks when a Factory agent shares their project', async () => {
    const direct = codingSession({ id: 'direct', project_id: 'proj' });
    const fork = { ...direct, id: 'fork' };
    const agent = { ...direct, id: 'agent', factory_owned: true };
    sessions.mockResolvedValue({ items: [agent, direct, fork] });
    const view = renderTaskList(false);
    await act(async () => {});
    expect(view.onSessionsChange).toHaveBeenLastCalledWith([direct, fork]);
    expect(view.onSelectionChange).toHaveBeenLastCalledWith(direct.id, false);
    await act(async () => {
      expect(await view.result.current.load(undefined, true)).toEqual([direct, fork]);
    });
  });

  it('does not replace a management surface when an empty task refresh finishes', async () => {
    const pending = deferred<{ items: CodingSession[] }>();
    sessions.mockReturnValueOnce(pending.promise);
    const view = renderTaskList(false);

    view.rerender({ intentionalSurface: true });
    await act(async () => { pending.resolve({ items: [] }); await pending.promise; });

    expect(view.onSessionsChange).not.toHaveBeenCalled();
    expect(view.onSelectionChange).not.toHaveBeenCalled();
  });

  it('does not rebuild a large task history when a poll returns the same payload', async () => {
    const history = Array.from({ length: 500 }, (_, index) => codingSession({
      id: `task-${index}`,
      title: `Task ${index}`,
    }));
    sessions.mockResolvedValueOnce({ items: history.map((item) => ({ ...item })) });
    const onSessionsChange = vi.fn();

    renderHook(() => useCodeTaskList({
      sessions: history,
      selectedId: history[0].id,
      newTask: false,
      currentSession: null,
      onSessionsChange,
      onSelectionChange: vi.fn(),
    }));

    await act(async () => { await Promise.resolve(); await Promise.resolve(); });

    expect(onSessionsChange).not.toHaveBeenCalled();
  });

  it('publishes a task-list poll when any persisted session field changes', async () => {
    const previous = codingSession();
    const updated = codingSession({ event_count: 2, updated_at: '2026-08-31T09:00:01Z' });
    sessions.mockResolvedValueOnce({ items: [updated] });
    const onSessionsChange = vi.fn();

    renderHook(() => useCodeTaskList({
      sessions: [previous],
      selectedId: previous.id,
      newTask: false,
      currentSession: null,
      onSessionsChange,
      onSelectionChange: vi.fn(),
    }));

    await act(async () => { await Promise.resolve(); await Promise.resolve(); });

    expect(onSessionsChange).toHaveBeenCalledWith([updated]);
  });

  it('opens New Task when the task area itself becomes empty', async () => {
    const view = renderTaskList(false);

    await act(async () => { await Promise.resolve(); await Promise.resolve(); });

    expect(view.onSelectionChange).toHaveBeenCalledWith(null, true);
  });

  it('does not poll while the Code workspace is hidden', async () => {
    vi.useFakeTimers();
    try {
      const view = renderHook(
        ({ active }: { active: boolean }) => useCodeTaskList({
          active,
          sessions: [],
          selectedId: null,
          newTask: true,
          currentSession: null,
          onSessionsChange: vi.fn(),
          onSelectionChange: vi.fn(),
        }),
        { initialProps: { active: false } },
      );

      await act(async () => { vi.advanceTimersByTime(15_000); });
      expect(sessions).not.toHaveBeenCalled();

      view.rerender({ active: true });
      await act(async () => { await Promise.resolve(); });
      expect(sessions).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });

  it('pauses the list refresh while the document is hidden and catches up once it is visible', async () => {
    vi.useFakeTimers();
    try {
      renderTaskList(true);
      await act(async () => { await Promise.resolve(); });
      expect(sessions).toHaveBeenCalledOnce();

      act(() => setDocumentVisibility('hidden'));
      await act(async () => { vi.advanceTimersByTime(15_000); });
      expect(sessions).toHaveBeenCalledOnce();

      act(() => setDocumentVisibility('visible'));
      expect(sessions).toHaveBeenCalledTimes(2);
    } finally {
      resetDocumentVisibility();
      vi.useRealTimers();
    }
  });

  it('pauses the list refresh when the main window hides while the document still reads visible', async () => {
    vi.useFakeTimers();
    try {
      renderTaskList(true);
      await act(async () => { await Promise.resolve(); });
      expect(sessions).toHaveBeenCalledOnce();

      act(() => windowSignal.send!(false));
      await act(async () => { vi.advanceTimersByTime(15_000); });
      expect(document.visibilityState).toBe('visible');
      expect(sessions).toHaveBeenCalledOnce();

      act(() => windowSignal.send!(true));
      expect(sessions).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not rebuild the sidebar for stream-only session changes', async () => {
    const previous = codingSession();
    const onSessionsChange = vi.fn();
    const view = renderHook(
      ({ currentSession }: { currentSession: CodingSession }) => useCodeTaskList({
        active: false,
        sessions: [previous],
        selectedId: previous.id,
        newTask: false,
        currentSession,
        onSessionsChange,
        onSelectionChange: vi.fn(),
      }),
      { initialProps: { currentSession: previous } },
    );

    onSessionsChange.mockClear();
    view.rerender({ currentSession: codingSession({ event_count: 42, updated_at: '2026-08-31T09:00:01Z' }) });
    expect(onSessionsChange).not.toHaveBeenCalled();

    view.rerender({ currentSession: codingSession({ status: 'completed', event_count: 43 }) });
    expect(onSessionsChange).toHaveBeenCalledOnce();
  });

  it('polls active tasks only, with a full list every sixth poll', async () => {
    vi.useFakeTimers();
    try {
      renderTaskList(true);
      await act(async () => { await Promise.resolve(); });
      expect(sessions).toHaveBeenLastCalledWith(true);

      await act(async () => { await vi.advanceTimersByTimeAsync(25_000); });
      expect(sessions.mock.calls.slice(1)).toEqual(Array(5).fill([false]));
      await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
      expect(sessions).toHaveBeenLastCalledWith(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('skips poll ticks while a list request is still pending, then polls again once it answers', async () => {
    vi.useFakeTimers();
    try {
      renderTaskList(true);
      await act(async () => { await Promise.resolve(); });
      expect(sessions).toHaveBeenCalledOnce();

      const slowPoll = deferred<{ items: CodingSession[] }>();
      sessions.mockReturnValueOnce(slowPoll.promise);
      await act(async () => { vi.advanceTimersByTime(5_000); });
      expect(sessions).toHaveBeenCalledTimes(2);

      await act(async () => { await vi.advanceTimersByTimeAsync(20_000); });
      expect(sessions).toHaveBeenCalledTimes(2);

      await act(async () => { slowPoll.resolve({ items: [] }); await slowPoll.promise; });
      await act(async () => { vi.advanceTimersByTime(5_000); });
      expect(sessions).toHaveBeenCalledTimes(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it('runs an explicit load during a pending poll and ignores the older poll answer', async () => {
    vi.useFakeTimers();
    try {
      const view = renderTaskList(false);
      await act(async () => { await Promise.resolve(); });

      const stalePoll = deferred<{ items: CodingSession[] }>();
      sessions.mockReturnValueOnce(stalePoll.promise);
      await act(async () => { vi.advanceTimersByTime(5_000); });
      expect(sessions).toHaveBeenCalledTimes(2);

      const created = [codingSession({ id: 'task-created', title: 'Created' })];
      sessions.mockResolvedValueOnce({ items: created });
      let loaded: CodingSession[] = [];
      await act(async () => { loaded = await view.result.current.load('task-created'); });
      expect(sessions).toHaveBeenCalledTimes(3);
      expect(sessions).toHaveBeenLastCalledWith(true);
      expect(loaded).toEqual(created);
      expect(view.onSessionsChange).toHaveBeenLastCalledWith(created);
      expect(view.onSelectionChange).toHaveBeenLastCalledWith('task-created', false);

      const stale = [codingSession({ id: 'task-stale', title: 'Stale' })];
      await act(async () => { stalePoll.resolve({ items: stale }); await stalePoll.promise; });
      expect(view.onSessionsChange).not.toHaveBeenCalledWith(stale);
      expect(view.onSessionsChange).toHaveBeenLastCalledWith(created);
      expect(view.onSelectionChange).toHaveBeenLastCalledWith('task-created', false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('drops a poll that answers while a newer explicit load is still pending', async () => {
    vi.useFakeTimers();
    try {
      const existing = codingSession({ id: 'task-existing' });
      const created = codingSession({ id: 'task-created', updated_at: '2026-08-31T09:00:02Z' });
      sessions.mockResolvedValueOnce({ items: [existing] });
      const onSessionsChange = vi.fn();
      const onSelectionChange = vi.fn();
      const view = renderHook(
        ({ selectedId }: { selectedId: string }) => useCodeTaskList({
          sessions: [existing],
          selectedId,
          newTask: false,
          currentSession: null,
          onSessionsChange,
          onSelectionChange,
        }),
        { initialProps: { selectedId: existing.id } },
      );
      await act(async () => { await Promise.resolve(); });

      /* A poll leaves before the task exists. */
      const poll = deferred<{ items: CodingSession[] }>();
      sessions.mockReturnValueOnce(poll.promise);
      await act(async () => { vi.advanceTimersByTime(5_000); });
      expect(sessions).toHaveBeenLastCalledWith(false);

      /* The create flow selects the new task and loads the list with it. */
      view.rerender({ selectedId: created.id });
      const createLoad = deferred<{ items: CodingSession[] }>();
      sessions.mockReturnValueOnce(createLoad.promise);
      let loading: Promise<CodingSession[]> = Promise.resolve([]);
      act(() => { loading = view.result.current.load(created.id); });
      expect(sessions).toHaveBeenLastCalledWith(true);

      /* The older poll answers first, without the new task. */
      await act(async () => { poll.resolve({ items: [existing] }); await poll.promise; });
      expect(onSessionsChange).not.toHaveBeenCalled();
      expect(onSelectionChange).not.toHaveBeenCalled();

      await act(async () => { createLoad.resolve({ items: [created, existing] }); await loading; });
      expect(onSessionsChange).toHaveBeenCalledExactlyOnceWith([created, existing]);
      expect(onSelectionChange).toHaveBeenCalledExactlyOnceWith(created.id, false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('returns a superseded load its own items without applying them', async () => {
    const view = renderTaskList(false);
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    view.onSessionsChange.mockClear();
    view.onSelectionChange.mockClear();

    const older = deferred<{ items: CodingSession[] }>();
    const olderItems = [codingSession({ id: 'task-older' })];
    const newerItems = [codingSession({ id: 'task-newer' })];
    sessions.mockReturnValueOnce(older.promise).mockResolvedValueOnce({ items: newerItems });
    let olderLoad: Promise<CodingSession[]> = Promise.resolve([]);
    await act(async () => {
      olderLoad = view.result.current.load('task-older');
      await view.result.current.load('task-newer');
    });

    let olderResult: CodingSession[] = [];
    await act(async () => { older.resolve({ items: olderItems }); olderResult = await olderLoad; });
    expect(olderResult).toEqual(olderItems);
    expect(view.onSessionsChange).toHaveBeenCalledOnce();
    expect(view.onSessionsChange).toHaveBeenCalledWith(newerItems);
    expect(view.onSelectionChange).toHaveBeenCalledOnce();
    expect(view.onSelectionChange).toHaveBeenCalledWith('task-newer', false);
  });

  it("a projection during a pending poll keeps the stream's newer state", async () => {
    vi.useFakeTimers();
    try {
      const running = codingSession();
      sessions.mockResolvedValueOnce({ items: [running] });
      const onSessionsChange = vi.fn();
      const view = renderHook(
        ({ list, currentSession }: { list: CodingSession[]; currentSession: CodingSession }) => useCodeTaskList({
          sessions: list,
          selectedId: running.id,
          newTask: false,
          currentSession,
          onSessionsChange,
          onSelectionChange: vi.fn(),
        }),
        { initialProps: { list: [running], currentSession: running } },
      );
      await act(async () => { await Promise.resolve(); });
      onSessionsChange.mockClear();

      /* The poll reads the task while it is still running. */
      const poll = deferred<{ items: CodingSession[] }>();
      sessions.mockReturnValueOnce(poll.promise);
      await act(async () => { vi.advanceTimersByTime(5_000); });
      expect(sessions).toHaveBeenLastCalledWith(false);

      /* The stream then reports the task completed, and CodeView applies the projection. */
      const completed = codingSession({ status: 'completed', event_count: 2 });
      view.rerender({ list: [running], currentSession: completed });
      expect(onSessionsChange).toHaveBeenLastCalledWith([completed]);
      view.rerender({ list: onSessionsChange.mock.lastCall![0], currentSession: completed });

      await act(async () => { poll.resolve({ items: [codingSession()] }); await poll.promise; });
      expect(onSessionsChange).toHaveBeenCalledOnce();
      expect(onSessionsChange).not.toHaveBeenCalledWith([codingSession()]);
      expect(onSessionsChange).toHaveBeenLastCalledWith([completed]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a projection during a pending fork load still lands the fork and keeps the stream state', async () => {
    const running = codingSession();
    const forked = codingSession({ id: 'task-forked', updated_at: '2026-08-31T09:00:02Z' });
    const onSessionsChange = vi.fn();
    const onSelectionChange = vi.fn();
    const view = renderHook(
      ({ list, currentSession }: { list: CodingSession[]; currentSession: CodingSession }) => useCodeTaskList({
        active: false,
        sessions: list,
        selectedId: running.id,
        newTask: false,
        currentSession,
        onSessionsChange,
        onSelectionChange,
      }),
      { initialProps: { list: [running], currentSession: running } },
    );

    /* The fork's load reads the source task while it is still running. */
    const forkLoad = deferred<{ items: CodingSession[] }>();
    sessions.mockReturnValueOnce(forkLoad.promise);
    let loading: Promise<CodingSession[]> = Promise.resolve([]);
    act(() => { loading = view.result.current.load(forked.id); });

    /* The stream then reports the source task completed. */
    const completed = codingSession({ status: 'completed', event_count: 2 });
    view.rerender({ list: [running], currentSession: completed });
    expect(onSessionsChange).toHaveBeenLastCalledWith([completed]);
    view.rerender({ list: [completed], currentSession: completed });

    await act(async () => { forkLoad.resolve({ items: [forked, running] }); await loading; });
    expect(onSessionsChange).toHaveBeenLastCalledWith([forked, completed]);
    expect(onSelectionChange).toHaveBeenLastCalledWith(forked.id, false);
  });

  it.each([
    ['a pin', (task: CodingSession) => [{ ...task, pinned: true }]],
    ['a rename', (task: CodingSession) => [{ ...task, title: 'Renamed' }]],
    ['an archive', (task: CodingSession) => [{ ...task, archived: true }]],
    ['a delete', () => []],
  ])('%s during a pending poll survives the poll answer', async (_, write) => {
    vi.useFakeTimers();
    try {
      const task = codingSession();
      const other = codingSession({ id: 'task-other' });
      sessions.mockResolvedValueOnce({ items: [task, other] });
      const onSessionsChange = vi.fn();
      const view = renderHook(
        ({ list }: { list: CodingSession[] }) => useCodeTaskList({
          sessions: list,
          selectedId: other.id,
          newTask: false,
          currentSession: null,
          onSessionsChange,
          onSelectionChange: vi.fn(),
        }),
        { initialProps: { list: [task, other] } },
      );
      await act(async () => { await Promise.resolve(); });

      /* A poll reads the list before the write. */
      const poll = deferred<{ items: CodingSession[] }>();
      sessions.mockReturnValueOnce(poll.promise);
      await act(async () => { vi.advanceTimersByTime(5_000); });

      /* The workspace writes the row, as the sidebar's task menu does. */
      view.rerender({ list: [...write(task), other] });

      await act(async () => { poll.resolve({ items: [{ ...task }, { ...other }] }); await poll.promise; });
      expect(onSessionsChange).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("a newer load that fails doesn't discard an older load's answer", async () => {
    vi.useFakeTimers();
    try {
      const view = renderTaskList(true);
      await act(async () => { await Promise.resolve(); });
      view.onSessionsChange.mockClear();

      const poll = deferred<{ items: CodingSession[] }>();
      sessions.mockReturnValueOnce(poll.promise);
      await act(async () => { vi.advanceTimersByTime(5_000); });
      expect(sessions).toHaveBeenCalledTimes(2);

      sessions.mockRejectedValueOnce(new Error('Offline'));
      await act(async () => { await expect(view.result.current.load()).rejects.toThrow('Offline'); });
      expect(sessions).toHaveBeenCalledTimes(3);

      const fresh = [codingSession({ id: 'task-fresh' })];
      await act(async () => { poll.resolve({ items: fresh }); await poll.promise; });
      expect(view.onSessionsChange).toHaveBeenCalledOnce();
      expect(view.onSessionsChange).toHaveBeenCalledWith(fresh);
    } finally {
      vi.useRealTimers();
    }
  });

  it('returning to view while a load is pending makes the next counted tick a full refresh', async () => {
    vi.useFakeTimers();
    try {
      renderTaskList(true);
      await act(async () => { await Promise.resolve(); });

      const poll = deferred<{ items: CodingSession[] }>();
      sessions.mockReturnValueOnce(poll.promise);
      await act(async () => { vi.advanceTimersByTime(5_000); });
      expect(sessions).toHaveBeenCalledTimes(2);
      expect(sessions).toHaveBeenLastCalledWith(false);

      /* The catch-up on return finds the active-only poll still pending. */
      act(() => windowSignal.send!(false));
      act(() => windowSignal.send!(true));
      expect(sessions).toHaveBeenCalledTimes(2);

      await act(async () => { poll.resolve({ items: [] }); await poll.promise; });
      await act(async () => { vi.advanceTimersByTime(5_000); });
      expect(sessions).toHaveBeenCalledTimes(3);
      expect(sessions).toHaveBeenLastCalledWith(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps polling after a poll request fails', async () => {
    vi.useFakeTimers();
    try {
      renderTaskList(true);
      await act(async () => { await Promise.resolve(); });

      sessions.mockRejectedValueOnce(new Error('Offline'));
      await act(async () => { vi.advanceTimersByTime(5_000); });
      expect(sessions).toHaveBeenCalledTimes(2);

      await act(async () => { vi.advanceTimersByTime(5_000); });
      expect(sessions).toHaveBeenCalledTimes(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it('still fetches the full list every sixth poll when a slow server makes ticks skip', async () => {
    vi.useFakeTimers();
    try {
      renderTaskList(true);
      await act(async () => { await Promise.resolve(); });

      /* Each poll answers between the next two ticks, so every other tick
         finds it in flight. */
      for (let poll = 0; poll < 6; poll += 1) {
        const slowPoll = deferred<{ items: CodingSession[] }>();
        sessions.mockReturnValueOnce(slowPoll.promise);
        await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
        await act(async () => { slowPoll.resolve({ items: [] }); await slowPoll.promise; });
      }
      expect(sessions.mock.calls.slice(1)).toEqual([...Array(5).fill([false]), [true]]);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('withKnownArchived', () => {
  const live = (id: string, updated: string) => ({ id, archived: false, updated_at: updated }) as CodingSession;
  const shelved = (id: string, updated: string) => ({ id, archived: true, updated_at: updated }) as CodingSession;

  it('carries known archived rows over in newest-first order', () => {
    const previous = [live('a', '3'), shelved('x', '2'), live('b', '1')];
    const active = [live('b', '4'), live('a', '3')];
    expect(withKnownArchived(active, previous)?.map((item) => item.id)).toEqual(['b', 'a', 'x']);
  });

  it('drops an archived row the active page now lists as restored', () => {
    expect(withKnownArchived([live('x', '5')], [shelved('x', '2')])?.map((item) => item.id)).toEqual(['x']);
  });

  it('asks for the full list when an active task vanished', () => {
    expect(withKnownArchived([live('a', '3')], [live('a', '3'), live('b', '1')])).toBeNull();
  });
});
