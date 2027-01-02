import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { listProjects, createProject, legacyProject, deleteProject, updateProject, trackProjectCreated } = vi.hoisted(() => ({
  updateProject: vi.fn(),
  trackProjectCreated: vi.fn(),
  listProjects: vi.fn(),
  createProject: vi.fn(),
  legacyProject: vi.fn(),
  deleteProject: vi.fn(),
}));

vi.mock('./api', () => ({
  codingApi: { projects: listProjects, createProject, legacyProject, deleteProject, updateProject },
}));
vi.mock('../lib/analytics', () => ({ trackProjectCreated }));

import { useCodeProjects } from './useCodeProjects';

const project = {
  schema_version: 1,
  id: 'project-1',
  name: 'MindsHub',
  folders: [{ id: 'cowork', name: 'cowork', path: '/work/cowork', commands: [] }],
  connections: [],
  environment: { variables: {}, port_names: ['PORT'] },
  default_engine_id: 'codex',
  default_model: 'gpt-5.6-sol',
  permission_mode: 'supervised',
  created_at: '2026-08-24T09:00:00Z',
  updated_at: '2026-08-24T09:00:00Z',
};

describe('useCodeProjects', () => {
  beforeEach(() => {
    localStorage.clear();
    listProjects.mockReset();
    listProjects.mockResolvedValue({ items: [project] });
  });

  it('keeps the new session projects when the previous request finishes last', async () => {
    let finish!: (page: { items: typeof project[] }) => void;
    listProjects.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    const { result, rerender } = renderHook((id: string) => useCodeProjects(id), { initialProps: 'previous' });
    rerender(project.id);
    await waitFor(() => expect(result.current.loading).toBe(false));
    await act(async () => { finish({ items: [{ ...project, id: 'previous' }] }); });
    expect(result.current.selectedId).toBe(project.id);
    expect(result.current.projects).toEqual([project]);
  });

  it('selects the first project for an existing user without a saved choice', async () => {
    const { result } = renderHook(() => useCodeProjects());

    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.selectedId).toBe('project-1');
  });

  it('remembers an explicit No project choice across task screens', async () => {
    const first = renderHook(() => useCodeProjects());
    await waitFor(() => expect(first.result.current.loading).toBe(false));

    act(() => first.result.current.setSelectedId(null));
    expect(first.result.current.selectedId).toBeNull();
    first.unmount();

    const second = renderHook(() => useCodeProjects());
    await waitFor(() => expect(second.result.current.loading).toBe(false));
    expect(second.result.current.selectedId).toBeNull();
  });

  it('resolves the saved Code identity even when the old UUID now names a different Project', async () => {
    const imported = { ...project, id: 'imported', name: 'Imported' };
    listProjects.mockResolvedValue({ items: [project, imported], unified_projects: true });
    localStorage.setItem('mindshub-code:last-project', project.id);
    legacyProject.mockResolvedValue({ id: imported.id });

    const first = renderHook(() => useCodeProjects());
    await waitFor(() => expect(first.result.current.selectedId).toBe(imported.id));
    expect(legacyProject).toHaveBeenCalledWith(project.id);
    first.unmount();

    legacyProject.mockClear();
    const second = renderHook(() => useCodeProjects());
    await waitFor(() => expect(second.result.current.selectedId).toBe(imported.id));
    expect(legacyProject).not.toHaveBeenCalled();
  });

  it('keeps the project selected when its Code setup is removed', async () => {
    listProjects.mockResolvedValue({ items: [project], unified_projects: true });
    const { result } = renderHook(() => useCodeProjects());
    await waitFor(() => expect(result.current.selectedId).toBe(project.id));
    await act(async () => { await result.current.remove(project.id); });
    expect(deleteProject).toHaveBeenCalledWith(project.id);
    expect(result.current.selectedId).toBe(project.id);
  });

  it('keeps a reasoning default chosen while creating a project', async () => {
    createProject.mockImplementation(async (body: Record<string, unknown>) => ({ ...project, ...body, id: 'project-2' }));
    const { result } = renderHook(() => useCodeProjects());
    await waitFor(() => expect(result.current.loading).toBe(false));

    await act(async () => {
      await result.current.save(null, { name: 'Effort', resources: [], default_reasoning_effort: 'low' } as never);
    });

    expect(createProject).toHaveBeenCalledWith(expect.objectContaining({ name: 'Effort', default_reasoning_effort: 'low' }));
  });

  it('counts a new project, and not an edit or a refused create', async () => {
    createProject.mockRejectedValueOnce(new Error('refused'));
    updateProject.mockResolvedValue(project);
    const { result } = renderHook(() => useCodeProjects());
    await waitFor(() => expect(result.current.loading).toBe(false));
    trackProjectCreated.mockClear();

    await act(async () => {
      await result.current.save(project as never, { name: 'Renamed', resources: [] } as never);
      await result.current.save(null, { name: 'New', resources: [] } as never).catch(() => {});
    });
    expect(trackProjectCreated).not.toHaveBeenCalled();

    createProject.mockResolvedValueOnce({ ...project, id: 'project-3' });
    await act(async () => { await result.current.save(null, { name: 'New', resources: [] } as never); });
    expect(trackProjectCreated).toHaveBeenCalledExactlyOnceWith({ from: 'code_view' });
  });

  it('replaces a project in the list at once, without another fetch', async () => {
    const { result } = renderHook(() => useCodeProjects());
    await waitFor(() => expect(result.current.loading).toBe(false));
    listProjects.mockClear();

    act(() => result.current.replace({ ...project, connections: [{ provider: 'github', name: 'octo', label: 'Octo Cat' }] } as never));

    expect(result.current.projects[0].connections).toEqual([{ provider: 'github', name: 'octo', label: 'Octo Cat' }]);
    expect(listProjects).not.toHaveBeenCalled();
  });

});
