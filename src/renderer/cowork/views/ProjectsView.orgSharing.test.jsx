// ENG-4943: in MindsHub mode the Projects page and the picker group like the
// Artifacts page and tag each project; an open project gets Share / Shared.
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const sharing = vi.hoisted(() => ({ capabilities: { enabled: true, canShareArtifactsOrg: true } }));
vi.mock('../hooks/useOrgSharing', async (importOriginal) => ({
  ...(await importOriginal()),
  useSharingCapabilities: () => ({ status: 'ready', capabilities: sharing.capabilities, retry: () => {} }),
  useSharingOrgName: () => 'Acme',
  useMindsHubTeams: () => ({ status: 'ready', reachable: true, teams: [] }),
  useKnownPeople: (ids) => ({
    people: (ids || []).map((id) => (id === 'u-ana' ? { id, name: 'Ana Ruiz', email: 'ana@acme.com' } : { id, pending: true })),
    remember: () => {}, retry: () => {}, failure: null,
  }),
}));
vi.mock('../api', () => ({
  createProject: vi.fn(), renameProject: vi.fn(), revealProjectInFinder: vi.fn(),
  fetchArtifacts: vi.fn(async () => []), fetchMemory: vi.fn(async () => ({})), countNonEmptyMemory: vi.fn(() => 0),
  fetchProjectSharing: vi.fn(async () => ({ access: null })), setProjectSharing: vi.fn(), dismissProjectSharingNotice: vi.fn(),
}));
vi.mock('../components/rail', () => ({ WorkingFolderBox: () => null, ContextBox: () => null, ScheduledBox: () => null }));
vi.mock('../components/Composer', () => ({ default: () => <div>Agent composer</div> }));
vi.mock('../components/task', () => ({ TaskList: () => null }));
vi.mock('../components/project/NewProjectModal', () => ({ default: () => null }));
vi.mock('../../platform/host', () => ({ host: { isWeb: true, isMobileShell: false } }));

import ProjectsView from './ProjectsView';
import ProjectPicker from '../components/ProjectPicker';

const access = (over = {}) => ({
  mode: 'private', owner_user_id: 'u-me', is_owner: true, org_allowed: false,
  allowed_team_ids: [], allowed_user_ids: [], shared_notice: false, ...over,
});
const mine = { id: 'p-mine', name: 'roadmap', display_name: 'Roadmap', display_label: 'Roadmap', access: access() };
const mineOrg = {
  id: 'p-org', name: 'launch', display_name: 'Launch', display_label: 'org-Launch',
  access: access({ mode: 'org', org_allowed: true, shared_notice: true }),
};
const theirs = {
  id: 'p-theirs', name: 'roadmap-2', display_name: 'Roadmap', display_label: 'Roadmap',
  access: access({ is_owner: false, owner_user_id: 'u-ana', mode: 'specific' }),
};

beforeEach(() => {
  sharing.capabilities = { enabled: true, canShareArtifactsOrg: true };
  localStorage.clear();
});

describe('Projects page', () => {
  it('groups Yours and Shared by others, with tags and who shared', () => {
    render(<ProjectsView projects={[theirs, mine, mineOrg]} />);
    const yours = screen.getByRole('region', { name: 'Yours' });
    const others = screen.getByRole('region', { name: 'Shared by others' });
    expect(within(yours).getByText('Roadmap')).toBeInTheDocument();
    expect(within(yours).getByText('org-Launch')).toBeInTheDocument();
    expect(within(yours).getAllByTestId('project-access-tag').map((tag) => tag.textContent))
      .toEqual(expect.arrayContaining(['Only you', 'Everyone at Acme']));
    expect(within(others).getByTestId('project-owner-tag')).toHaveTextContent('Ana Ruiz');
    expect(within(others).queryByTestId('project-access-tag')).toBeNull();
  });

  it('stays as it was with sharing off', () => {
    sharing.capabilities = { enabled: false };
    render(<ProjectsView projects={[theirs, mine]} />);
    expect(screen.queryByRole('region', { name: 'Yours' })).toBeNull();
    expect(screen.queryByTestId('project-access-tag')).toBeNull();
  });

  it('gives the owner Share and the shared notice, and anyone else a read-only Shared', async () => {
    const { unmount } = render(<ProjectsView projects={[mineOrg]} selectedProject={mineOrg} />);
    expect(screen.getByTestId('project-share-trigger')).toHaveTextContent('Shared');
    expect(screen.getByTestId('project-shared-notice')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Change' }));
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    unmount();

    render(<ProjectsView projects={[theirs]} selectedProject={theirs} />);
    expect(screen.queryByTestId('project-share-trigger')).toBeNull();
    expect(screen.getByTestId('project-shared-with-trigger')).toBeInTheDocument();
    expect(screen.queryByTestId('project-shared-notice')).toBeNull();
  });
});

describe('project picker', () => {
  it('shows the same sections and tags', async () => {
    render(<ProjectPicker projects={[theirs, mine]} project={mine} onChange={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: 'Choose project' }));
    await waitFor(() => expect(screen.getAllByTestId('picker-section').map((el) => el.textContent))
      .toEqual(['Yours', 'Shared by others']));
    const others = screen.getByRole('group', { name: 'Shared by others' });
    expect(within(others).getByTestId('project-owner-tag')).toHaveTextContent('Ana Ruiz');
    expect(within(screen.getByRole('group', { name: 'Yours' })).getByTestId('project-access-tag')).toHaveTextContent('Only you');
  });
});
