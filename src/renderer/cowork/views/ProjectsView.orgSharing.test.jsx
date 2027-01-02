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
vi.mock('../components/rail', async (importOriginal) => ({
  ...(await importOriginal()), WorkingFolderBox: () => null, ContextBox: () => null, ScheduledBox: () => null }));
vi.mock('../components/Composer', () => ({ default: ({ metaProjectTag }) => <div>Agent composer{metaProjectTag}</div> }));
vi.mock('../components/task', () => ({ TaskList: () => null }));
vi.mock('../components/project/NewProjectModal', () => ({ default: () => null }));
vi.mock('../../platform/host', () => ({ host: { isMac: () => false, isWeb: true, isMobileShell: false } }));

import ProjectsView from './ProjectsView';
import ProjectPicker from '../components/ProjectPicker';

const access = (over = {}) => ({
  mode: 'private', owner_user_id: 'u-me', is_owner: true, org_allowed: false,
  allowed_team_ids: [], allowed_user_ids: [], shared_notice: false, ...over,
});
const mine = { id: 'p-mine', name: 'roadmap', display_name: 'Roadmap', display_label: 'Roadmap', access: access() };
const mineOrg = {
  id: 'p-org', name: 'launch', display_name: 'Launch', display_label: 'Launch',
  access: access({ mode: 'org', org_allowed: true, shared_notice: true }),
};
const theirs = {
  id: 'p-theirs', name: 'roadmap-2', display_name: 'Roadmap', display_label: 'Roadmap',
  access: access({ is_owner: false, owner_user_id: 'u-ana', mode: 'specific' }),
};
// The org's General: shared with everyone, and nobody's.
const orgGeneral = {
  id: 'p-general', name: 'general', display_name: 'general', display_label: 'general',
  access: access({ is_owner: false, owner_user_id: null, mode: 'org', org_allowed: true }),
};

beforeEach(() => {
  window.happyDOM.setViewport({ width: 1440 }); // wide enough for the panel to start open
  sharing.capabilities = { enabled: true, canShareArtifactsOrg: true };
  localStorage.clear();
});

describe('Projects page', () => {
  it('groups Yours and Shared by others, with tags and who shared', () => {
    render(<ProjectsView projects={[theirs, mine, mineOrg]} />);
    const yours = screen.getByRole('region', { name: 'Yours' });
    const others = screen.getByRole('region', { name: 'Shared by others' });
    expect(within(yours).getByText('Roadmap')).toBeInTheDocument();
    expect(within(yours).getByText('Launch')).toBeInTheDocument();
    expect(within(yours).getAllByTestId('project-access-tag').map((tag) => tag.textContent))
      .toEqual(expect.arrayContaining(['Only you', 'Everyone at Acme']));
    expect(within(others).getByTestId('project-owner-tag')).toHaveTextContent('Ana Ruiz');
    // Someone else's project: its lists aren't sent, so no count (ENG-5823).
    expect(within(others).getByTestId('project-access-tag')).toHaveTextContent(/^Shared$/);
  });

  /* ENG-5106: a project shared by others reads as its own name (no `org-`
     prefix) and says who can see it, as one's own does. */
  it("shows the org's General by its name, with Everyone at the org and no owner", () => {
    render(<ProjectsView projects={[orgGeneral]} />);
    const others = screen.getByRole('region', { name: 'Shared by others' });
    expect(within(others).getByText('general')).toBeInTheDocument();
    expect(within(others).getByTestId('project-access-tag')).toHaveTextContent('Everyone at Acme');
    expect(within(others).queryByTestId('project-owner-tag')).toBeNull();
  });

  it('stays as it was with sharing off', () => {
    sharing.capabilities = { enabled: false };
    render(<ProjectsView projects={[theirs, mine]} />);
    expect(screen.queryByRole('region', { name: 'Yours' })).toBeNull();
    expect(screen.queryByTestId('project-access-tag')).toBeNull();
  });

  /* Share sits just left of the side panel's toggle: in the panel's top row
     while it is open, and at the end of the header, before Expand, once it
     is closed, never under the floating toggle. */
  it('keeps Share just left of the panel toggle, open or closed', () => {
    render(<ProjectsView projects={[mineOrg]} selectedProject={mineOrg} />);
    const besideToggle = (label) => {
      const toggle = screen.getByRole('button', { name: label });
      const row = toggle.parentElement;
      const items = Array.from(row.children);
      const share = screen.getByTestId('project-share-trigger');
      return row.contains(share) && items.indexOf(items.find((el) => el.contains(share))) < items.indexOf(toggle);
    };
    expect(besideToggle('Collapse panel')).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Collapse panel' }));
    expect(besideToggle('Expand panel')).toBe(true);
    expect(screen.getAllByTestId('project-share-trigger')).toHaveLength(1);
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

  /* ENG-5823: who can see the project sits beside its name, and opens Share. */
  it('shows who can see the project beside its name, and opens Share from it', async () => {
    render(<ProjectsView projects={[mineOrg]} selectedProject={mineOrg} />);
    const tag = screen.getByTestId('project-header-access-tag');
    expect(tag).toHaveTextContent('Everyone at Acme');
    // Beside the name, in the breadcrumb, before the Share button.
    expect(tag.closest('div').textContent).toContain('Launch');
    fireEvent.click(tag);
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
  });

  it('reads Shared with a count for specific people and teams', () => {
    const team = {
      ...mine, id: 'p-team', name: 'team', display_label: 'Team',
      access: access({ mode: 'specific', allowed_user_ids: ['u-ana', 'u-bo'] }),
    };
    render(<ProjectsView projects={[team]} selectedProject={team} />);
    expect(screen.getByTestId('project-header-access-tag')).toHaveTextContent('Shared · 2');
  });

  /* The default project stays private: no Share, and its tag says why when
     clicked instead of opening anything. Replaces "Not shareable". */
  it('says the default project stays private instead of sharing it', async () => {
    const workspace = {
      id: 'p-own', name: '_general-abc', display_name: 'My workspace', display_label: 'My workspace',
      is_default: true, is_personal: true, access: access(),
    };
    render(<ProjectsView projects={[workspace]} selectedProject={workspace} />);
    expect(screen.queryByTestId('project-share-trigger')).toBeNull();
    expect(screen.queryByTestId('project-not-shareable')).toBeNull();
    const tag = screen.getByTestId('project-header-access-tag');
    expect(tag).toHaveTextContent('Only you');
    expect(screen.getByTestId('project-default-badge')).toHaveTextContent('Default');
    fireEvent.click(tag);
    expect(await screen.findByText('Your default project stays private. To share it, choose another default first.')).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

/* The built-in project is always private, default or not (server: 403 on
   sharing it): no Share, and its tag says why. */
describe('built-in project', () => {
  it('has no Share once another project is the default, and says why', async () => {
    const workspace = {
      id: 'p-own', name: '_general-abc', display_label: 'My workspace', is_default: false, is_personal: true, access: access(),
    };
    render(<ProjectsView projects={[workspace]} selectedProject={workspace} />);
    expect(screen.queryByTestId('project-share-trigger')).toBeNull();
    expect(screen.queryByTestId('project-default-badge')).toBeNull();
    fireEvent.click(screen.getByTestId('project-header-access-tag'));
    expect(await screen.findByText(/Your built-in project is always private/)).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

/* ENG-5823: "Use as default for new tasks" only on a private project the
   caller owns that isn't the default already; the built-in project can be
   renamed but not deleted; the org's General has no menu at all. */
describe('default project menu', () => {
  const workspace = {
    id: 'p-own', name: '_general-abc', display_name: 'My workspace', display_label: 'My workspace',
    is_default: true, is_personal: true, access: access(), capabilities: { canRename: true, canDelete: false },
  };
  const research = { ...mine, id: 'p-research', name: 'research', display_label: 'Research', capabilities: { canRename: true, canDelete: true, canSetDefault: true } };

  it('offers the default action on a private project the caller owns, and calls it', () => {
    const onMakeDefaultProject = vi.fn();
    render(<ProjectsView projects={[workspace, research]} selectedProject={research} onMakeDefaultProject={onMakeDefaultProject} />);
    fireEvent.click(screen.getByRole('button', { name: 'Project menu' }));
    fireEvent.click(screen.getByRole('menuitem', { name: /Use as default for new tasks/ }));
    expect(onMakeDefaultProject).toHaveBeenCalledWith(research);
  });

  // An older server sends no canSetDefault and has no route to set one.
  it('does not offer it when the server does not say the caller can', () => {
    const old = { ...research, capabilities: { canRename: true, canDelete: true } };
    render(<ProjectsView projects={[old]} selectedProject={old} onMakeDefaultProject={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: 'Project menu' }));
    expect(screen.queryByRole('menuitem', { name: /Use as default/ })).toBeNull();
  });

  it('does not offer it on the default, a shared project, or someone else’s', () => {
    const { unmount } = render(<ProjectsView projects={[workspace]} selectedProject={workspace} onMakeDefaultProject={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: 'Project menu' }));
    expect(screen.queryByRole('menuitem', { name: /Use as default/ })).toBeNull();
    // The built-in project renames, but never deletes.
    expect(screen.getByRole('menuitem', { name: /Rename/ })).not.toHaveAttribute('data-disabled');
    expect(screen.getByRole('menuitem', { name: /Delete/ })).toHaveAttribute('data-disabled');
    unmount();

    const { unmount: unmount2 } = render(<ProjectsView projects={[mineOrg]} selectedProject={mineOrg} onMakeDefaultProject={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: 'Project menu' }));
    expect(screen.queryByRole('menuitem', { name: /Use as default/ })).toBeNull();
    unmount2();

    render(<ProjectsView projects={[theirs]} selectedProject={theirs} onMakeDefaultProject={() => {}} />);
    const trigger = screen.queryByRole('button', { name: 'Project menu' });
    if (trigger) {
      fireEvent.click(trigger);
      expect(screen.queryByRole('menuitem', { name: /Use as default/ })).toBeNull();
    }
  });

  it('keeps the org General without a menu', () => {
    render(<ProjectsView projects={[orgGeneral]} selectedProject={{ ...orgGeneral, access: access({ mode: 'org', org_allowed: true }) }} />);
    expect(screen.queryByRole('button', { name: 'Project menu' })).toBeNull();
  });

  it('shows the composer chip with the same access tag as the header', () => {
    render(<ProjectsView projects={[workspace]} selectedProject={workspace} />);
    const chip = screen.getByTestId('composer-project-access');
    expect(chip).toHaveAttribute('data-access', 'private');
    expect(chip).toHaveTextContent('Only you');
  });

  it('marks the default in the projects list', () => {
    render(<ProjectsView projects={[workspace, research]} />);
    const yours = screen.getByRole('region', { name: 'Yours' });
    expect(within(yours).getAllByTestId('project-default-badge')).toHaveLength(1);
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

/* Desktop: the server marks its one General `is_default`, but nothing about
   who can see a project shows there, so it looks as it did before. */
describe('desktop (no access)', () => {
  it('shows no Default marker, tag or chip tag on the General', () => {
    sharing.capabilities = { enabled: false };
    const general = { id: 'p-g', name: 'general', is_default: true, capabilities: { canRename: false } };
    const { unmount } = render(<ProjectsView projects={[general, { id: 'p-x', name: 'reports' }]} />);
    expect(screen.queryByTestId('project-default-badge')).toBeNull();
    unmount();
    render(<ProjectsView projects={[general]} selectedProject={general} />);
    expect(screen.queryByTestId('project-default-badge')).toBeNull();
    expect(screen.queryByTestId('project-header-access-tag')).toBeNull();
    expect(screen.queryByTestId('composer-project-access')).toBeNull();
  });
});
