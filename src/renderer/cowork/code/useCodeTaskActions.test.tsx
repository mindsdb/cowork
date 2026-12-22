import { act, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import type { CodingSession } from './api';

const { createSession, forkSession, setArchived, listSessions, analytics } = vi.hoisted(() => ({
  createSession: vi.fn(async (): Promise<{ id: string }> => ({ id: 'task-created' })),
  forkSession: vi.fn(async (): Promise<{ id: string }> => ({ id: 'task-forked' })),
  setArchived: vi.fn(async () => ({})),
  listSessions: vi.fn(async () => ({ items: [] })),
  analytics: { trackCodeTaskStarted: vi.fn(), trackCodeTaskStartFailed: vi.fn() },
}));

vi.mock('./api', () => ({
  codingApi: { create: createSession, forkSession, setArchived, sessions: listSessions },
}));
vi.mock('../lib/analytics', () => analytics);

import { useCodeTaskActions } from './useCodeTaskActions';
import { useCodeWorkspace } from './useCodeWorkspace';


function renderActions({
  refresh = vi.fn(async () => {}),
  loadSessions = vi.fn(async () => []),
  session = null,
  sessions = [],
  onSessionsChange = vi.fn(),
  onSelectionChange = vi.fn(),
}: {
  refresh?: () => Promise<void>;
  loadSessions?: () => Promise<CodingSession[]>;
  session?: CodingSession | null;
  sessions?: CodingSession[];
  onSessionsChange?: (sessions: CodingSession[]) => void;
  onSelectionChange?: (sessionId: string | null, newTask?: boolean) => void;
} = {}) {
  return renderHook(() => useCodeTaskActions({
    selectedId: 'task-1',
    session,
    sessions,
    refresh,
    loadSessions,
    onSessionsChange,
    onSelectionChange,
  }));
}


describe('useCodeTaskActions', () => {
  it('forwards per-task repository choices without updating project defaults', async () => {
    createSession.mockClear();
    const {result} = renderActions();
    const repositorySetup = {branch:'feat/qa',base_branches:{app:'staging'},include_local_changes:true};
    await act(async () => {await result.current.create({projectId:'p',prompt:'Read',engineId:'codex',model:'gpt',permissionMode:'supervised',attachments:[],sourceContexts:[],resourceIds:['app'],repositorySetup});});
    expect(createSession).toHaveBeenCalledWith(expect.objectContaining({project_id:'p',resource_ids:['app'],repository_setup:repositorySetup}));
  });
  it('sends exactly one project workspace selector when creating tasks', async () => {
    createSession.mockClear();
    const { result } = renderActions();

    await act(async () => {
      await result.current.create({
        projectId: 'project-1',
        prompt: 'Ship it',
        engineId: 'codex',
        model: 'gpt-5.6-sol',
        permissionMode: 'supervised',
        attachments: [],
        sourceContexts: [],
      });
    });

    expect(createSession).toHaveBeenCalledWith({
      project_id: 'project-1',
      prompt: 'Ship it',
      engine_id: 'codex',
      model: 'gpt-5.6-sol',
      permission_mode: 'supervised',
      attachments: [],
      source_contexts: [],
    });
  });

  it('forwards a chosen reasoning effort and leaves it out when the task inherits', async () => {
    createSession.mockClear();
    const { result } = renderActions();

    await act(async () => {
      await result.current.create({
        projectId: 'project-1', prompt: 'Think hard', engineId: 'codex', model: 'gpt',
        reasoningEffort: 'xhigh', permissionMode: 'supervised', attachments: [], sourceContexts: [],
      });
    });
    expect(createSession).toHaveBeenLastCalledWith(expect.objectContaining({ reasoning_effort: 'xhigh' }));

    await act(async () => {
      await result.current.create({
        projectId: 'project-1', prompt: 'Inherit', engineId: 'codex', model: 'gpt',
        reasoningEffort: null, permissionMode: 'supervised', attachments: [], sourceContexts: [],
      });
    });
    expect(createSession).toHaveBeenLastCalledWith(expect.not.objectContaining({ reasoning_effort: expect.anything() }));
  });

  it('sends a folder path instead of a project for no-project tasks', async () => {
    createSession.mockClear();
    const { result } = renderActions();

    await act(async () => {
      await result.current.create({
        projectId: null,
        path: 'C:\\work\\one-off',
        prompt: 'Inspect this folder',
        engineId: 'codex',
        model: 'gpt-5.6-sol',
        permissionMode: 'workspace',
        attachments: [],
        sourceContexts: [],
      });
    });

    expect(createSession).toHaveBeenCalledWith({
      path: 'C:\\work\\one-off',
      allow_direct_folder: true,
      prompt: 'Inspect this folder',
      engine_id: 'codex',
      model: 'gpt-5.6-sol',
      permission_mode: 'workspace',
      attachments: [],
      source_contexts: [],
    });
  });

  it('sends the chosen workspace mode only when the composer offered one', async () => {
    createSession.mockClear();
    const { result } = renderActions();
    const task = {
      projectId: null, path: '/work/repo', prompt: 'Fix it', engineId: 'codex', model: 'gpt',
      permissionMode: 'supervised' as const, attachments: [], sourceContexts: [],
    };

    await act(async () => { await result.current.create({ ...task, workspaceMode: 'in_place' }); });
    expect(createSession).toHaveBeenLastCalledWith(expect.objectContaining({ workspace_mode: 'in_place' }));

    await act(async () => { await result.current.create(task); });
    expect(createSession).toHaveBeenLastCalledWith(expect.not.objectContaining({ workspace_mode: expect.anything() }));

    // A default lets the server isolate a task whose folder is busy.
    await act(async () => { await result.current.create({ ...task, workspaceMode: 'in_place', workspaceModeIsDefault: true }); });
    expect(createSession).toHaveBeenLastCalledWith(expect.objectContaining({ workspace_mode: 'in_place', workspace_mode_is_default: true }));
  });

  it('caches a created task before opening it so the view does not show a restoring state', async () => {
    const existing = { id: 'task-1' } as CodingSession;
    const calls: string[] = [];
    const onSessionsChange = vi.fn((items: CodingSession[]) => { calls.push(`list:${items.map((item) => item.id).join(',')}`); });
    const onSelectionChange = vi.fn((id: string | null) => { calls.push(`select:${id}`); });
    const { result } = renderActions({ sessions: [existing], onSessionsChange, onSelectionChange });

    await act(async () => {
      await result.current.create({
        projectId: 'project-1', prompt: 'Ship it', engineId: 'codex', model: 'gpt',
        permissionMode: 'supervised', attachments: [], sourceContexts: [],
      });
    });

    expect(calls.slice(0, 2)).toEqual(['list:task-created,task-1', 'select:task-created']);
  });

  it('does not report a successful mutation as failed when list reconciliation drops', async () => {
    const loadSessions = vi.fn(async () => { throw new Error('temporary list failure'); });
    const action = vi.fn(async () => {});
    const { result } = renderActions({ loadSessions });

    await act(async () => {
      await expect(result.current.run(action, true, true)).resolves.toBeUndefined();
    });

    expect(action).toHaveBeenCalledTimes(1);
    expect(result.current.error).toContain('The operation completed');
    expect(result.current.error).toContain('temporary list failure');
  });

  it('returns a successful result when only detail refresh fails', async () => {
    const action = vi.fn(async () => ({ status: 'applied' }));
    const refresh = vi.fn(async () => { throw new Error('temporary detail failure'); });
    const { result } = renderActions({ refresh });
    let resolved: { status: string } | undefined;

    await act(async () => {
      resolved = await result.current.runResult(action, false, true);
    });

    expect(action).toHaveBeenCalledTimes(1);
    expect(resolved).toEqual({ status: 'applied' });
    expect(result.current.error).toContain('The operation completed');
    expect(result.current.error).toContain('temporary detail failure');
  });

  it('still rethrows a mutation failure so the composer can restore its draft', async () => {
    const action = vi.fn(async () => { throw new Error('turn rejected'); });
    const { result } = renderActions();

    await act(async () => {
      await expect(result.current.run(action, true, true)).rejects.toThrow('turn rejected');
    });

    expect(result.current.error).toBe('turn rejected');
  });

  it('reports a created task once, from the created session, with the request attachment count', async () => {
    createSession.mockClear();
    analytics.trackCodeTaskStarted.mockClear();
    const { result } = renderActions();
    const input = {
      projectId: 'project-1', prompt: 'Ship it', engineId: 'codex', model: 'gpt', permissionMode: 'supervised' as const,
      attachments: [{ kind: 'file', path: 'a.png' }] as never[], sourceContexts: [],
    };

    await act(async () => { await result.current.create(input); });

    expect(analytics.trackCodeTaskStarted).toHaveBeenCalledOnce();
    expect(analytics.trackCodeTaskStarted).toHaveBeenCalledWith({ id: 'task-created' }, { origin: 'new', attachmentCount: 1 });
    expect(analytics.trackCodeTaskStartFailed).not.toHaveBeenCalled();
  });

  it('reports a refused create as a failed start, not a start', async () => {
    analytics.trackCodeTaskStarted.mockClear();
    analytics.trackCodeTaskStartFailed.mockClear();
    const refusal = Object.assign(new Error('Git identity missing'), { status: 409, code: 'git_identity_missing' });
    createSession.mockRejectedValueOnce(refusal);
    const { result } = renderActions();
    const input = {
      projectId: null, path: '/tmp/work', prompt: 'Ship it', engineId: 'codex', model: 'gpt', permissionMode: 'supervised' as const,
      attachments: [], sourceContexts: [],
    };

    await act(async () => { await result.current.create(input); });

    expect(analytics.trackCodeTaskStarted).not.toHaveBeenCalled();
    expect(analytics.trackCodeTaskStartFailed).toHaveBeenCalledWith('new', input, refusal);
  });

  it('reports a fork once, from the forked session', async () => {
    analytics.trackCodeTaskStarted.mockClear();
    analytics.trackCodeTaskStartFailed.mockClear();
    const { result } = renderActions({ session: { id: 'task-1' } as CodingSession });

    await act(async () => { await result.current.fork(); });

    expect(forkSession).toHaveBeenCalledWith('task-1');
    expect(analytics.trackCodeTaskStarted).toHaveBeenCalledOnce();
    expect(analytics.trackCodeTaskStarted).toHaveBeenCalledWith({ id: 'task-forked' }, { origin: 'fork' });
    expect(analytics.trackCodeTaskStartFailed).not.toHaveBeenCalled();
  });

  it('reports a refused fork as a failed start, not a start', async () => {
    analytics.trackCodeTaskStarted.mockClear();
    analytics.trackCodeTaskStartFailed.mockClear();
    const refusal = Object.assign(new Error('Workspace missing'), { status: 409, code: 'workspace_missing' });
    forkSession.mockRejectedValueOnce(refusal);
    const { result } = renderActions({ session: { id: 'task-1' } as CodingSession });

    await act(async () => { await result.current.fork(); });

    expect(analytics.trackCodeTaskStarted).not.toHaveBeenCalled();
    expect(analytics.trackCodeTaskStartFailed).toHaveBeenCalledWith('fork', null, refusal);
    expect(result.current.error).toBe('Workspace missing');
  });

  it('archives through the task list loader, then opens the next active task', async () => {
    setArchived.mockClear();
    listSessions.mockClear();
    const task = { id: 'task-1', archived: false } as CodingSession;
    const next = { id: 'task-2', archived: false } as CodingSession;
    const loadSessions = vi.fn(async (): Promise<CodingSession[]> => [{ ...task, archived: true }, next]);
    const onSessionsChange = vi.fn();
    const onSelectionChange = vi.fn();
    const { result } = renderActions({ session: task, sessions: [task, next], loadSessions, onSessionsChange, onSelectionChange });

    await act(async () => { await result.current.toggleArchive(); });

    expect(setArchived).toHaveBeenCalledWith('task-1', true);
    /* The loader publishes the list, so a poll that started earlier cannot overwrite it. */
    expect(loadSessions).toHaveBeenCalledExactlyOnceWith();
    expect(listSessions).not.toHaveBeenCalled();
    expect(onSessionsChange).not.toHaveBeenCalled();
    expect(onSelectionChange).toHaveBeenCalledWith('task-2', false);
  });

  it('restores through the task list loader, then selects the restored task', async () => {
    setArchived.mockClear();
    listSessions.mockClear();
    const task = { id: 'task-1', archived: true } as CodingSession;
    const loadSessions = vi.fn(async (): Promise<CodingSession[]> => [{ ...task, archived: false }]);
    const refresh = vi.fn(async () => {});
    const onSessionsChange = vi.fn();
    const onSelectionChange = vi.fn();
    const { result } = renderActions({ session: task, sessions: [task], loadSessions, refresh, onSessionsChange, onSelectionChange });

    await act(async () => { await result.current.toggleArchive(); });

    expect(setArchived).toHaveBeenCalledWith('task-1', false);
    expect(loadSessions).toHaveBeenCalledExactlyOnceWith();
    expect(onSelectionChange).toHaveBeenCalledWith('task-1', false);
    expect(refresh).toHaveBeenCalledOnce();
    expect(listSessions).not.toHaveBeenCalled();
    expect(onSessionsChange).not.toHaveBeenCalled();
  });

  it('keeps a slow action on one task from disabling another task', async () => {
    const settle: Array<() => void> = [];
    const pending = () => new Promise<void>(resolve => { settle.push(resolve); });
    const { result, rerender } = renderHook(({ selectedId }) => useCodeTaskActions({
      selectedId, session: null, sessions: [], refresh: async () => {}, loadSessions: async () => [],
      onSessionsChange: () => {}, onSelectionChange: () => {},
    }), { initialProps: { selectedId: 'task-a' as string | null } });

    act(() => { void result.current.run(pending); });
    expect(result.current.busy).toBe(true);
    rerender({ selectedId: 'task-b' });
    expect(result.current.busy).toBe(false);
    rerender({ selectedId: null });
    expect(result.current.busy).toBe(false);

    rerender({ selectedId: 'task-a' });
    act(() => { void result.current.run(pending); });
    await act(async () => { settle[0](); });
    // The second action on task A is still in flight.
    expect(result.current.busy).toBe(true);
    await act(async () => { settle[1](); });
    expect(result.current.busy).toBe(false);
  });

  it('keeps the new-task panel and the task selected behind it independent', async () => {
    let finishAction = () => {};
    let finishCreate: (task: { id: string }) => void = () => {};
    createSession.mockImplementationOnce(() => new Promise(resolve => { finishCreate = resolve; }));
    const { result } = renderHook(() => {
      const workspace = useCodeWorkspace(() => {});
      const actions = useCodeTaskActions({
        selectedId: workspace.selectedId, newTask: workspace.newTask, session: null, sessions: [],
        refresh: async () => {}, loadSessions: async () => [],
        onSessionsChange: () => {}, onSelectionChange: workspace.changeSelection,
      });
      return { workspace, actions };
    });

    act(() => { result.current.workspace.selectSession('task-a'); });
    act(() => { void result.current.actions.run(() => new Promise<void>(resolve => { finishAction = resolve; })); });
    act(() => { result.current.workspace.openNewTask(); });
    expect(result.current.workspace.selectedId).toBe('task-a');
    expect(result.current.actions.busy).toBe(false);

    act(() => {
      void result.current.actions.create({
        projectId: 'p', prompt: 'Read', engineId: 'codex', model: 'gpt', permissionMode: 'supervised',
        attachments: [], sourceContexts: [], resourceIds: [],
      });
    });
    expect(result.current.actions.busy).toBe(true);
    await act(async () => { finishAction(); });
    expect(result.current.actions.busy).toBe(true);
    act(() => { result.current.workspace.selectSession('task-a'); });
    expect(result.current.actions.busy).toBe(false);
    act(() => { result.current.workspace.openNewTask(); });
    expect(result.current.actions.busy).toBe(true);

    await act(async () => { finishCreate({ id: 'task-created' }); });
    expect(result.current.workspace.selectedId).toBe('task-created');
    expect(result.current.actions.busy).toBe(false);
  });
});
