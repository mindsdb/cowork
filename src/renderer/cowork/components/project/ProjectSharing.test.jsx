// ENG-4943: an open project's Share dropdown, the read-only "Shared with",
// the one-time shared notice, removing someone else's artifact, and what a
// delete gives back.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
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

import { ProjectShareMenu, ProjectSharedWithMenu } from './ProjectShareMenu';
import { ProjectSharedNotice } from './ProjectSharedNotice';
import { RemoveArtifactDialog } from './RemoveArtifactDialog';
import { ProjectDeleteImpactNote, OTHERS_WORK, useProjectDeleteImpact } from './ProjectDeleteImpactNote';
import { ProjectAccessTag } from './ProjectAccessTag';
import { __resetOrgSharingForTests } from '../../hooks/useOrgSharing';

const DIRECTORY = [
  { id: 'u-ana', name: 'Ana Ruiz', email: 'ana@acme.com' },
  { id: 'u-bo', name: 'Bo Chen', email: 'bo@acme.com' },
];
const ADMIN = { enabled: true, canShareArtifactsOrg: true };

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

async function openShare(proj, { capabilities = ADMIN, onSaved = vi.fn() } = {}) {
  api.fetchProjectSharing.mockResolvedValue({ access: proj.access, capabilities: { canShare: true } });
  render(<ProjectShareMenu project={proj} capabilities={capabilities} orgName="Acme" onSaved={onSaved} />);
  fireEvent.click(screen.getByTestId('project-share-trigger'));
  const dialog = await screen.findByRole('dialog');
  await within(dialog).findByRole('radio', { name: /^Only me/ });
  return { dialog, onSaved };
}

describe('ProjectShareMenu', () => {
  it('reads Share for a private project and offers the artifact choices', async () => {
    const { dialog } = await openShare(project());
    expect(screen.getByTestId('project-share-trigger')).toHaveTextContent('Share');
    expect(within(dialog).getAllByRole('radio').map((r) => r.textContent)).toEqual([
      'Only meNobody else can open this',
      'Everyone at AcmeAnyone in your organization',
      'Specific teams and peoplePick teams or colleagues',
    ]);
    expect(within(dialog).getByRole('radio', { name: /^Only me/ })).toHaveAttribute('aria-checked', 'true');
    expect(within(dialog).getByText('Up to date')).toBeInTheDocument();
    expect(api.fetchProjectSharing).toHaveBeenCalledWith('p1');
  });

  it('shares with everyone at the org through PUT /projects/{id}/sharing', async () => {
    const user = userEvent.setup();
    api.setProjectSharing.mockResolvedValue({ access: access({ mode: 'org', org_allowed: true }) });
    const { dialog, onSaved } = await openShare(project());
    await user.click(within(dialog).getByRole('radio', { name: /^Everyone at Acme/ }));
    await user.click(within(dialog).getByRole('button', { name: 'Update' }));
    await waitFor(() => expect(api.setProjectSharing).toHaveBeenCalledWith('p1', {
      org_allowed: true, allowed_team_ids: [], allowed_user_ids: [],
    }));
    expect(onSaved).toHaveBeenCalledWith(expect.objectContaining({ access: expect.objectContaining({ mode: 'org' }) }));
  });

  it('locks Everyone at the org without the share-with-everyone permission', async () => {
    const { dialog } = await openShare(project(), { capabilities: { enabled: true, canShareArtifactsOrg: false } });
    expect(within(dialog).getByTestId('org-option-locked')).toBeInTheDocument();
  });

  it('asks whether to email people a save adds, and sends notify as a flag', async () => {
    const user = userEvent.setup();
    api.setProjectSharing.mockResolvedValue({ access: access({ mode: 'specific', allowed_user_ids: ['u-ana'] }) });
    const { dialog } = await openShare(project());
    await user.click(within(dialog).getByRole('radio', { name: /^Specific teams and people/ }));
    await user.click(within(dialog).getByRole('combobox', { name: 'Add teams or people' }));
    await user.click(await screen.findByRole('option', { name: /Ana Ruiz/ }));
    await user.click(within(dialog).getByRole('button', { name: 'Update' }));
    expect(within(dialog).getByTestId('notify-confirm')).toHaveTextContent('Let 1 new person know by email?');
    await user.click(within(dialog).getByRole('button', { name: 'Notify' }));
    await waitFor(() => expect(api.setProjectSharing).toHaveBeenCalledWith('p1', {
      org_allowed: false, allowed_team_ids: [], allowed_user_ids: ['u-ana'], notify: true,
    }));
  });

  it('reads Shared for a project shared with the org', () => {
    render(<ProjectShareMenu project={project({ mode: 'org', org_allowed: true })} capabilities={ADMIN} orgName="Acme" />);
    expect(screen.getByTestId('project-share-trigger')).toHaveTextContent('Shared');
    expect(screen.getByTestId('project-share-trigger')).toHaveAttribute('data-share-state', 'org');
  });
});

describe('ProjectSharedWithMenu', () => {
  it('shows a member how it is shared and by whom, with nothing to change', async () => {
    render(<ProjectSharedWithMenu project={project({ is_owner: false, owner_user_id: 'u-ana', mode: 'org', org_allowed: true })} orgName="Acme" />);
    fireEvent.click(screen.getByTestId('project-shared-with-trigger'));
    const panel = await screen.findByTestId('project-shared-with-panel');
    expect(panel).toHaveTextContent('Everyone at Acme');
    await waitFor(() => expect(within(panel).getByTestId('project-shared-by')).toHaveTextContent('Shared by Ana Ruiz'));
    expect(within(panel).queryByRole('radio')).toBeNull();
    expect(api.fetchProjectSharing).not.toHaveBeenCalled();
  });
});

describe('ProjectAccessTag', () => {
  it('uses the artifact tags', () => {
    const { rerender } = render(<ProjectAccessTag project={project()} orgName="Acme" />);
    expect(screen.getByTestId('project-access-tag')).toHaveTextContent('Only you');
    rerender(<ProjectAccessTag project={project({ mode: 'specific', allowed_user_ids: ['u-bo'] })} orgName="Acme" />);
    expect(screen.getByTestId('project-access-tag')).toHaveTextContent('Restricted');
    rerender(<ProjectAccessTag project={project({ mode: 'org', org_allowed: true })} orgName="Acme" />);
    expect(screen.getByTestId('project-access-tag')).toHaveTextContent('Everyone at Acme');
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
    capabilities: { role: 'reviewer', ownerUserId: 'u-ana', canEdit: false },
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
