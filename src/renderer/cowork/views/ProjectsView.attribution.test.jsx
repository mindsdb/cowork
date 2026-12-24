// On a project's page, who made the project sits under the composer
// ("Created by you · <date>"), not above it. The page is the project, so the
// row drops the project's own pill, and goes when it has nothing to say.
import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';

const token = vi.hoisted(() => ({ email: 'me@example.com' }));
const jwt = (claims) => `x.${btoa(JSON.stringify(claims)).replace(/=+$/, '')}.y`;

vi.mock('../api', () => ({
  createProject: vi.fn(),
  renameProject: vi.fn(),
  revealProjectInFinder: vi.fn(),
  fetchMemory: vi.fn(async () => ({ sections: [] })),
  fetchArtifacts: vi.fn(async () => []),
  countNonEmptyMemory: vi.fn(() => 0),
}));
vi.mock('../components/rail', async (importOriginal) => ({
  ...(await importOriginal()), WorkingFolderBox: () => null, ContextBox: () => null, ScheduledBox: () => null }));
// The composer's meta row, reduced to the project's pill (unless hidden) and
// what it is handed.
vi.mock('../components/Composer', () => ({
  default: ({ project, metaTrailing, metaHideProject, hideMeta }) => (hideMeta ? null : (
    <div data-testid="meta-row">{metaHideProject ? null : project.name}{metaTrailing}</div>
  )),
}));
vi.mock('../components/task', () => ({ TaskList: () => null }));
vi.mock('../components/project/NewProjectModal', () => ({ default: () => null }));
vi.mock('../../platform/host', () => ({
  host: { isWeb: true },
  getAccessToken: async () => jwt({ sub: 'u1', email: token.email }),
}));

import ProjectsView from './ProjectsView';

const project = (createdBy) => ({
  id: 'p1',
  name: 'general',
  path: '/projects/general',
  attribution: { createdBy, lastModifiedAt: '2026-12-01T01:29:12Z' },
});

describe('ProjectsView project page attribution', () => {
  it('says "Created by you" beside the project name for the signed-in person', async () => {
    const p = project({ userId: 'u1', email: 'me@example.com' });
    render(<ProjectsView projects={[p]} selectedProject={p} />);
    const row = screen.getByTestId('meta-row');
    expect(await screen.findByText(/Created by you/)).toBeInTheDocument();
    expect(row.textContent).toMatch(/^Created by you· /);
  });

  it('names another creator', async () => {
    const p = project({ userId: 'u2', email: 'ana@example.com' });
    render(<ProjectsView projects={[p]} selectedProject={p} />);
    expect(screen.getByTestId('meta-row')).toHaveTextContent('Created by ana@example.com');
  });

  it('drops the row when there is no one to name', () => {
    const p = { id: 'p1', name: 'general', path: '/projects/general' };
    render(<ProjectsView projects={[p]} selectedProject={p} />);
    expect(screen.queryByTestId('meta-row')).not.toBeInTheDocument();
  });
});
