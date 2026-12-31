import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../api', () => ({
  createProject: vi.fn(),
  renameProject: vi.fn(),
  revealProjectInFinder: vi.fn(),
  fetchMemory: vi.fn(async () => ({ sections: [] })),
  fetchArtifacts: vi.fn(async () => []),
  countNonEmptyMemory: vi.fn(() => 0),
  fetchDatasources: vi.fn(async () => ({ connections: [] })),
}));

// The project page's other side-panel cards read their own routes; the
// Repositories card is the one under test, so it stays real.
// Code mode's client: the Repositories card reads the project's rows through it.
const { codingApi } = vi.hoisted(() => ({
  codingApi: { project: vi.fn(async (id: string) => ({ id, resources: [] })) },
}));
vi.mock('../../code/api', () => ({ codingApi }));

vi.mock('../../components/rail', async (importOriginal) => ({
  ...await importOriginal<Record<string, unknown>>(),
  WorkingFolderBox: () => null,
  ContextBox: () => null,
  ScheduledBox: () => null,
}));
vi.mock('../../components/Composer', () => ({ default: () => null }));
vi.mock('../../components/task', () => ({ TaskList: () => null }));
vi.mock('../../components/project/NewProjectModal', () => ({ default: () => null }));
vi.mock('../../../platform/host', () => ({
  host: { isMac: () => false, isWeb: true },
  getAccessToken: async () => null,
  getApiOrigin: () => 'http://sidecar.test',
}));

// @ts-expect-error ProjectsView.jsx ships no declaration file.
import ProjectsView from '../../views/ProjectsView';
import { UnifiedProjectsContext } from '../../code/UnifiedProjectsContext';
import { FactoryProjectsPane, type PaneProject } from './FactoryProjectsPane';

const alpha = { id: 'p-alpha', name: 'alpha' };
const beta = { id: 'p-beta', name: 'beta', display_name: 'Beta team' };

/** The pane beside the Projects view, wired the way Settings' Factory group
 * wires it: a click selects the project, and the view opens its page. A
 * factory dev run's sidecar keeps one project store, so the page shows the
 * Repositories card. */
function PaneAndProjectsView() {
  const [selected, setSelected] = useState<PaneProject | null>(null);
  return (
    <UnifiedProjectsContext.Provider value={{ enabled: true, connections: [] }}>
      <FactoryProjectsPane projects={[alpha, beta]} onOpenProject={setSelected} />
      <ProjectsView projects={[alpha, beta]} selectedProject={selected} />
    </UnifiedProjectsContext.Provider>
  );
}

beforeEach(() => {
  localStorage.removeItem('anton:projects-view');
  codingApi.project.mockClear();
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ detail: 'Not Found' }, { status: 404 })));
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('FactoryProjectsPane', () => {
  it('lists each project by its label and opens alpha\'s page with its Repositories card', async () => {
    const user = userEvent.setup();
    render(<PaneAndProjectsView />);
    const pane = screen.getByRole('region', { name: 'Projects' });

    expect(within(pane).getByRole('button', { name: 'Open alpha' })).toBeInTheDocument();
    expect(within(pane).getByRole('button', { name: 'Open Beta team' })).toBeInTheDocument();
    expect(screen.queryByText('Repositories')).toBeNull();

    await user.click(within(pane).getByRole('button', { name: 'Open alpha' }));

    expect(await screen.findByText('Repositories')).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: 'Project settings' })).toBeInTheDocument();
    expect(codingApi.project).toHaveBeenCalledWith('p-alpha');
  });

  it("draws its title and lead line at the sizes of Settings' other Factory pages, and its rows in one box", () => {
    render(<FactoryProjectsPane projects={[alpha, beta]} onOpenProject={vi.fn()} />);
    expect(screen.getByRole('heading', { level: 2, name: 'Projects' })).toHaveClass('text-[22px]', 'leading-[1.5]', 'font-semibold');
    /* The lead line is 13 px, as the Notifications pane's is, not text-sm's 12.5 px. */
    const lead = screen.getByText('Open a project to set its repositories, each with a base branch and setup commands.');
    expect(lead).toHaveClass('text-[13px]');
    expect(lead).not.toHaveClass('text-sm');
    const list = screen.getByRole('list');
    expect(list).toHaveClass('rounded-card', 'border', 'border-solid', 'border-line', 'bg-surface');
    expect(within(list).getAllByRole('button').map(row => row.getAttribute('aria-label'))).toEqual(['Open alpha', 'Open Beta team']);
  });

  it('says so when the user has no project, with no empty box', () => {
    render(<FactoryProjectsPane projects={[]} onOpenProject={vi.fn()} />);
    expect(screen.getByText('No projects yet')).toBeInTheDocument();
    expect(screen.queryByRole('list')).toBeNull();
  });
});
