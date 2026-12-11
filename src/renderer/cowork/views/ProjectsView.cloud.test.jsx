// The desktop's Projects page with a MindsHub cloud (ENG-4938): this
// computer's projects and the cloud's in one list, each cloud one marked, and
// a cloud project opens in the browser rather than as a local project.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';

const api = vi.hoisted(() => ({
  createProject: vi.fn(),
  renameProject: vi.fn(),
  revealProjectInFinder: vi.fn(),
  fetchMemory: vi.fn(async () => ({ sections: [] })),
  fetchArtifacts: vi.fn(async () => []),
  countNonEmptyMemory: vi.fn(() => 0),
  cloudApi: {
    fetchProjects: vi.fn(),
    fetchWebOrigin: vi.fn(),
  },
}));
const platform = vi.hoisted(() => ({ isWeb: false, isElectron: true, openExternal: vi.fn() }));
const cloud = vi.hoisted(() => ({ state: 'ready' }));

vi.mock('../api', () => api);
vi.mock('../components/rail', () => ({ WorkingFolderBox: () => null, ContextBox: () => null, ScheduledBox: () => null }));
vi.mock('../components/Composer', () => ({ default: () => null }));
vi.mock('../components/task', () => ({ TaskList: () => null }));
vi.mock('../components/project/NewProjectModal', () => ({ default: () => null }));
vi.mock('../../platform/host', () => ({ host: platform, getAccessToken: async () => null }));
vi.mock('../lib/cloudAvailability', () => ({
  useCloud: () => ({ state: cloud.state, capabilities: null }),
  refreshCloud: vi.fn(),
  showsCloud: (state) => ['ready', 'signedOut', 'unreachable'].includes(state),
}));

import ProjectsView from './ProjectsView';

const LOCAL_GENERAL = { id: 'local-general', name: 'general', display_label: 'General', path: '/p/general' };
const CLOUD_GENERAL = { id: 'cloud-general', name: '_general-7', display_label: 'General' };
// A local task in the local General: it must not count toward the cloud one.
const TASKS = [{ id: 't1', projectName: 'general', projectPath: '/p/general', updatedAt: '2026-12-01T00:00:00Z' }];

describe('Projects page with a cloud', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    cloud.state = 'ready';
    api.cloudApi.fetchProjects.mockResolvedValue([CLOUD_GENERAL]);
    api.cloudApi.fetchWebOrigin.mockResolvedValue({ webOrigin: 'https://cowork.example' });
    localStorage.clear();
  });

  it('lists local and cloud projects together, the cloud one marked', async () => {
    render(<ProjectsView projects={[LOCAL_GENERAL]} tasks={TASKS} />);
    await waitFor(() => expect(screen.getAllByText('General')).toHaveLength(2));
    const marks = screen.getAllByRole('img', { name: 'Project in MindsHub cloud' });
    expect(marks).toHaveLength(1);
    expect(screen.getByText('Cloud')).toBeInTheDocument();
    expect(screen.getByText('In MindsHub cloud. Opens in your browser.')).toBeInTheDocument();
    // The cloud project never reads this computer's memory or artifacts.
    expect(api.fetchMemory).toHaveBeenCalledTimes(1);
    expect(api.fetchMemory).toHaveBeenCalledWith(LOCAL_GENERAL);
  });

  it('opens a cloud project in the browser, not as a local project', async () => {
    const onSelectProject = vi.fn();
    render(<ProjectsView projects={[LOCAL_GENERAL]} tasks={TASKS} onSelectProject={onSelectProject} />);
    const cloudCard = await screen.findByText('In MindsHub cloud. Opens in your browser.');
    const card = cloudCard.closest('[data-slot], article, li, div[role]') || cloudCard.parentElement;
    fireEvent.click(within(card).getByText('General'));
    await waitFor(() => expect(platform.openExternal).toHaveBeenCalledWith('https://cowork.example/projects/cloud-general'));
    expect(onSelectProject).not.toHaveBeenCalled();
  });

  it('filters to the cloud or this computer from the Filter button', async () => {
    render(<ProjectsView projects={[LOCAL_GENERAL]} tasks={TASKS} />);
    await waitFor(() => expect(screen.getAllByText('General')).toHaveLength(2));
    fireEvent.click(screen.getByRole('button', { name: 'Filter' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: /Location/ }));
    fireEvent.click(await screen.findByRole('menuitemradio', { name: 'This computer' }));
    await waitFor(() => expect(screen.getAllByText('General')).toHaveLength(1));
    expect(screen.queryByRole('img', { name: 'Project in MindsHub cloud' })).toBeNull();
    expect(localStorage.getItem('anton:location-filter:projects')).toBe('local');
  });

  it('shows only local projects when signed out', async () => {
    cloud.state = 'signedOut';
    render(<ProjectsView projects={[LOCAL_GENERAL]} tasks={TASKS} />);
    expect(screen.getAllByText('General')).toHaveLength(1);
    expect(screen.queryByRole('img', { name: 'Project in MindsHub cloud' })).toBeNull();
    expect(api.cloudApi.fetchProjects).not.toHaveBeenCalled();
  });
});
