// ENG-4943: the one-time shared notice, removing someone else's artifact, and what a
// delete gives back.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const teams = vi.hoisted(() => ({ state: { status: 'ready', reachable: true, teams: [] } }));
vi.mock('../../hooks/useOrgSharing', async (importOriginal) => ({
  ...(await importOriginal()),
  useMindsHubTeams: () => teams.state,
}));
const api = vi.hoisted(() => ({
  byIds: vi.fn(),
  directory: vi.fn(),
  fetchProjectSharing: vi.fn(),
  setProjectSharing: vi.fn(),
  dismissProjectSharingNotice: vi.fn(),
  removeProjectArtifact: vi.fn(),
  fetchProjectDeleteImpact: vi.fn(),
}));
vi.mock('../../api', async (importOriginal) => ({
  ...(await importOriginal()),
  fetchMindsHubPeopleByIds: api.byIds,
  fetchMindsHubDirectory: api.directory,
  fetchProjectSharing: api.fetchProjectSharing,
  setProjectSharing: api.setProjectSharing,
  dismissProjectSharingNotice: api.dismissProjectSharingNotice,
  removeProjectArtifact: api.removeProjectArtifact,
  fetchProjectDeleteImpact: api.fetchProjectDeleteImpact,
}));

import { ProjectSharedNotice } from './ProjectSharedNotice';
import { RemoveArtifactDialog } from './RemoveArtifactDialog';
import { ProjectDeleteImpactNote, OTHERS_WORK, useProjectDeleteImpact } from './ProjectDeleteImpactNote';
import { ProjectAccessTag } from './ProjectAccessTag';
import { __resetOrgSharingForTests } from '../../hooks/useOrgSharing';

const DIRECTORY = [
  { id: 'u-ana', name: 'Ana Ruiz', email: 'ana@acme.com' },
  { id: 'u-bo', name: 'Bo Chen', email: 'bo@acme.com' },
];

const access = (over = {}) => ({
  mode: 'private', owner_user_id: 'u-me', is_owner: true, org_allowed: false,
  allowed_team_ids: [], allowed_user_ids: [], shared_notice: false, ...over,
});
const project = (over = {}) => ({ id: 'p1', name: 'roadmap', display_name: 'Roadmap', access: access(over) });

beforeEach(() => {
  __resetOrgSharingForTests();
  Object.values(api).forEach((fn) => fn.mockReset());
  api.directory.mockImplementation(async () => ({ reachable: true, people: DIRECTORY, truncated: false }));
  api.byIds.mockImplementation(async (ids) => ({ reachable: true, people: DIRECTORY.filter((p) => ids.includes(p.id)) }));
  teams.state = { status: 'ready', reachable: true, teams: [] };
});

describe('ProjectAccessTag', () => {
  /* ENG-5823: Only you, Everyone at ‹org›, or Shared with how many teams and
     people (the org's default team counts as everyone, never as a team). */
  it('reads Only you, Everyone at the org, or Shared with a count', () => {
    teams.state = { status: 'ready', reachable: true, teams: [{ id: 't-all', display_name: 'All members', is_default: true }] };
    const { rerender } = render(<ProjectAccessTag project={project()} orgName="Acme" teams={teams.state.teams} />);
    expect(screen.getByTestId('project-access-tag')).toHaveTextContent('Only you');
    rerender(<ProjectAccessTag project={project({ mode: 'specific', allowed_user_ids: ['u-bo', 'u-ana'], allowed_team_ids: ['t-sales'] })} orgName="Acme" teams={teams.state.teams} />);
    expect(screen.getByTestId('project-access-tag')).toHaveTextContent('Shared · 3');
    rerender(<ProjectAccessTag project={project({ mode: 'org', org_allowed: true })} orgName="Acme" teams={teams.state.teams} />);
    expect(screen.getByTestId('project-access-tag')).toHaveTextContent('Everyone at Acme');
    rerender(<ProjectAccessTag project={project({ mode: 'org', org_allowed: true })} teams={teams.state.teams} />);
    expect(screen.getByTestId('project-access-tag')).toHaveTextContent('Everyone in the organization');
    // Shared with the default team: everyone.
    rerender(<ProjectAccessTag project={project({ allowed_team_ids: ['t-all'] })} orgName="Acme" teams={teams.state.teams} />);
    expect(screen.getByTestId('project-access-tag')).toHaveTextContent('Everyone at Acme');
    // Someone it was shared with isn't sent the lists: no count.
    rerender(<ProjectAccessTag project={project({ is_owner: false, mode: 'specific' })} orgName="Acme" />);
    expect(screen.getByTestId('project-access-tag')).toHaveTextContent(/^Shared$/);
  });

  it('is a button when it opens something', () => {
    const onClick = vi.fn();
    render(<ProjectAccessTag project={project()} orgName="Acme" onClick={onClick} />);
    const tag = screen.getByTestId('project-access-tag');
    expect(tag.tagName).toBe('BUTTON');
    fireEvent.click(tag);
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it('renders nothing without access (desktop)', () => {
    const { container } = render(<ProjectAccessTag project={{ name: 'roadmap' }} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('names who a restricted project is shared with on hover', async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    render(<ProjectAccessTag project={project({ mode: 'specific', allowed_user_ids: ['u-ana', 'u-bo'] })} orgName="Acme" />);
    expect(api.byIds).not.toHaveBeenCalled();
    await user.hover(screen.getByTestId('project-access-tag'));
    expect(await screen.findByText(/Shared with Ana Ruiz, Bo Chen/)).toBeInTheDocument();
  });
});

describe('ProjectSharedNotice', () => {
  const noticed = project({ mode: 'org', org_allowed: true, shared_notice: true });

  it('tells the owner once, with Change opening Share', async () => {
    const onChange = vi.fn();
    render(<ProjectSharedNotice project={noticed} orgName="Acme" onChange={onChange} />);
    expect(screen.getByTestId('project-shared-notice')).toHaveTextContent('After an update, this project is shared with everyone at Acme.');
    fireEvent.click(screen.getByRole('button', { name: 'Change' }));
    expect(onChange).toHaveBeenCalled();
  });

  it('Keep dismisses it through the notice endpoint', async () => {
    api.dismissProjectSharingNotice.mockResolvedValue({ ok: true });
    const onKept = vi.fn();
    render(<ProjectSharedNotice project={noticed} orgName="Acme" onKept={onKept} />);
    fireEvent.click(screen.getByRole('button', { name: 'Keep' }));
    await waitFor(() => expect(onKept).toHaveBeenCalled());
    expect(api.dismissProjectSharingNotice).toHaveBeenCalledWith('p1');
  });

  it('is not shown to anyone else, or once dismissed', () => {
    const { container, rerender } = render(<ProjectSharedNotice project={project({ is_owner: false, shared_notice: true })} />);
    expect(container).toBeEmptyDOMElement();
    rerender(<ProjectSharedNotice project={project({ shared_notice: false })} />);
    expect(container).toBeEmptyDOMElement();
  });
});

describe('RemoveArtifactDialog', () => {
  const artifact = {
    id: 'a'.repeat(32), title: 'Q3 deck', projectId: 'p1',
    capabilities: { role: 'commenter', ownerUserId: 'u-ana', canEdit: false },
  };

  it.each([
    ['Delete it', 'delete'],
    ['Give it back to Ana Ruiz', 'return'],
  ])('%s sends action %s', async (button, action) => {
    api.removeProjectArtifact.mockResolvedValue({ action });
    const onRemoved = vi.fn();
    const onClose = vi.fn();
    render(<RemoveArtifactDialog artifact={artifact} project={project()} onClose={onClose} onRemoved={onRemoved} />);
    expect(await screen.findByText('Remove "Q3 deck" from this project?')).toBeInTheDocument();
    fireEvent.click(await screen.findByRole('button', { name: button }));
    await waitFor(() => expect(onRemoved).toHaveBeenCalledWith(action, { action }));
    expect(api.removeProjectArtifact).toHaveBeenCalledWith('p1', 'a'.repeat(32), action);
    expect(onClose).toHaveBeenCalled();
  });

  it('keeps the dialog open with the reason when it fails', async () => {
    api.removeProjectArtifact.mockRejectedValue(new Error('Nope'));
    render(<RemoveArtifactDialog artifact={artifact} project={project()} onClose={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Delete it' }));
    expect(await screen.findByText('Nope')).toBeInTheDocument();
  });
});

function DeleteImpactHarness({ project, choice, onChoiceChange }) {
  const members = useProjectDeleteImpact(project);
  return <ProjectDeleteImpactNote members={members} choice={choice} onChoiceChange={onChoiceChange} />;
}

describe('ProjectDeleteImpactNote', () => {
  it('names who else worked there and asks what happens to their work', async () => {
    api.fetchProjectDeleteImpact.mockResolvedValue({ returned: [
      { user_id: 'u-ana', conversations: 2, artifacts: 1 },
      { user_id: 'u-bo', conversations: 1, artifacts: 0 },
    ] });
    render(<DeleteImpactHarness project={project({ mode: 'org', org_allowed: true })} />);
    await waitFor(() => expect(screen.getByTestId('project-delete-impact')).toHaveTextContent(
      'Ana Ruiz, Bo Chen worked here too. What should happen to their conversations and artifacts?',
    ));
    expect(api.fetchProjectDeleteImpact).toHaveBeenCalledWith('p1');
  });

  it('offers to give their work back (the default) or delete it with the project', () => {
    const members = [{ user_id: 'u-ana', conversations: 1, artifacts: 0 }];
    const onChoiceChange = vi.fn();
    const { rerender } = render(<ProjectDeleteImpactNote members={members} onChoiceChange={onChoiceChange} />);
    const giveBack = screen.getByRole('radio', { name: 'Give them back to them, in their own private project' });
    const remove = screen.getByRole('radio', { name: 'Delete them with the project' });
    expect(giveBack).toHaveAttribute('aria-checked', 'true');
    expect(remove).toHaveAttribute('aria-checked', 'false');

    fireEvent.click(remove);
    expect(onChoiceChange).toHaveBeenCalledWith(OTHERS_WORK.DELETE);

    rerender(<ProjectDeleteImpactNote members={members} choice={OTHERS_WORK.DELETE} onChoiceChange={onChoiceChange} />);
    expect(screen.getByRole('radio', { name: 'Delete them with the project' })).toHaveAttribute('aria-checked', 'true');
  });

  it('says nothing when nobody else worked there, the route fails, or the project has no access', async () => {
    api.fetchProjectDeleteImpact.mockResolvedValue({ returned: [] });
    const { container, rerender } = render(<DeleteImpactHarness project={project()} />);
    await waitFor(() => expect(api.fetchProjectDeleteImpact).toHaveBeenCalled());
    expect(container).toBeEmptyDOMElement();
    api.fetchProjectDeleteImpact.mockReset();
    rerender(<DeleteImpactHarness project={{ id: 'desktop', name: 'x' }} />);
    expect(api.fetchProjectDeleteImpact).not.toHaveBeenCalled();
    expect(container).toBeEmptyDOMElement();
  });
});
