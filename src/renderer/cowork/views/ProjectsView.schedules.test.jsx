// A project's page lists its scheduled tasks. Schedules name their project
// only by id; the server sends no project name.
import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';

vi.mock('../api', () => ({
  createProject: vi.fn(),
  renameProject: vi.fn(),
  revealProjectInFinder: vi.fn(),
  fetchMemory: vi.fn(async () => ({ sections: [] })),
  fetchArtifacts: vi.fn(async () => []),
  countNonEmptyMemory: vi.fn(() => 0),
}));
vi.mock('../components/rail', async (importOriginal) => ({
  ...(await importOriginal()),
  WorkingFolderBox: () => null,
  ContextBox: () => null,
  ScheduledBox: ({ items }) => <ul data-testid="scheduled">{items.map((s) => <li key={s.id}>{s.title}</li>)}</ul>,
}));
vi.mock('../components/Composer', () => ({ default: () => null }));
vi.mock('../components/task', () => ({ TaskList: () => null }));
vi.mock('../components/project/NewProjectModal', () => ({ default: () => null }));
vi.mock('../../platform/host', () => ({ host: { isWeb: true }, getAccessToken: async () => null }));

import ProjectsView from './ProjectsView';

describe('ProjectsView project page schedules', () => {
  it('lists the schedules whose projectId is the project', () => {
    const p = { id: 'p1', name: 'alpha', path: '/projects/alpha' };
    const scheduled = [
      { id: 's1', title: 'Daily digest', projectId: 'p1' },
      { id: 's2', title: 'Weekly report', projectId: 'p2' },
    ];
    render(<ProjectsView projects={[p]} selectedProject={p} scheduled={scheduled} />);
    expect(screen.getByTestId('scheduled')).toHaveTextContent('Daily digest');
    expect(screen.getByTestId('scheduled')).not.toHaveTextContent('Weekly report');
  });
});
