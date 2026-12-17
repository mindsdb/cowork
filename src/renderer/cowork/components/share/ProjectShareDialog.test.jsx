// ENG-5283: a project's Share button opens the Share dialog: its owner
// changes who can open it and as what (Viewer or Editor), saved with
// `PUT /projects/{id}/sharing`; anyone else reads it.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const teams = vi.hoisted(() => ({ state: { status: 'ready', reachable: true, teams: [] } }));
vi.mock('../../hooks/useOrgSharing', async (importOriginal) => ({
  ...(await importOriginal()),
  useMindsHubTeams: () => teams.state,
}));
const api = vi.hoisted(() => ({ byIds: vi.fn(), directory: vi.fn(), fetchProjectSharing: vi.fn(), setProjectSharing: vi.fn() }));
vi.mock('../../api', async (importOriginal) => ({
  ...(await importOriginal()),
  fetchMindsHubPeopleByIds: api.byIds,
  fetchMindsHubDirectory: api.directory,
  fetchProjectSharing: api.fetchProjectSharing,
  setProjectSharing: api.setProjectSharing,
}));
vi.mock('../../hooks/useAccountUser', () => ({ useAccountUser: () => ({ name: 'Me Myself', email: 'me@acme.com' }) }));

import { ProjectShareButton, ProjectNotShareable } from './ProjectShareDialog';
import { __resetOrgSharingForTests } from '../../hooks/useOrgSharing';

const DIRECTORY = [
  { id: 'u-ana', name: 'Ana Ruiz', email: 'ana@acme.com' },
  { id: 'u-bo', name: 'Bo Chen', email: 'bo@acme.com' },
];
const ADMIN = { enabled: true, canShareArtifactsOrg: true };

const access = (over = {}) => ({
  mode: 'specific', owner_user_id: 'u-me', is_owner: true, role: 'owner', org_allowed: false,
  allowed_team_ids: [], allowed_user_ids: ['u-ana'], roles: { 'user:u-ana': 'editor' }, shared_notice: false, ...over,
});
const project = (over = {}) => ({ id: 'p1', name: 'roadmap', display_label: 'Roadmap', access: access(over) });

beforeEach(() => {
  __resetOrgSharingForTests();
  Object.values(api).forEach((fn) => fn.mockReset());
  api.directory.mockResolvedValue({ reachable: true, people: DIRECTORY, truncated: false });
  api.byIds.mockImplementation(async (ids) => ({ reachable: true, people: DIRECTORY.filter((p) => ids.includes(p.id)) }));
  teams.state = { status: 'ready', reachable: true, teams: [] };
});

async function openShare(proj, { onSaved = vi.fn() } = {}) {
  api.fetchProjectSharing.mockResolvedValue({ access: proj.access, capabilities: { canShare: proj.access.is_owner } });
  render(<ProjectShareButton project={proj} capabilities={ADMIN} orgName="Acme" onSaved={onSaved} />);
  await userEvent.click(screen.getByRole('button', { name: /^Share/ }));
  const dialog = await screen.findByRole('dialog', { name: 'Share Roadmap' });
  await within(dialog).findByText('Ana Ruiz');
  return { dialog, onSaved };
}

describe('ProjectShareButton', () => {
  it('lists each one as a Viewer or an Editor and saves a changed role with PUT', async () => {
    const user = userEvent.setup();
    const saved = { access: access({ roles: { 'user:u-ana': 'viewer' } }), capabilities: { canShare: true } };
    api.setProjectSharing.mockResolvedValue(saved);
    const { dialog, onSaved } = await openShare(project());
    expect(api.fetchProjectSharing).toHaveBeenCalledWith('p1');
    expect(within(dialog).getByRole('combobox', { name: 'Role for Ana Ruiz' })).toHaveTextContent('Editor');

    await user.click(within(dialog).getByRole('combobox', { name: 'Role for Ana Ruiz' }));
    await user.click(await screen.findByRole('option', { name: 'Viewer' }));

    await waitFor(() => expect(api.setProjectSharing).toHaveBeenCalledWith('p1', {
      org_allowed: false, allowed_team_ids: [], allowed_user_ids: ['u-ana'], roles: { 'user:u-ana': 'viewer' },
    }));
    expect(onSaved).toHaveBeenCalledWith(saved);
  });

  it('adds people as Editors, asking whether to tell them, and sends notify as a flag', async () => {
    const user = userEvent.setup();
    api.setProjectSharing.mockImplementation(async (_id, body) => ({ access: access({ allowed_user_ids: body.allowed_user_ids, roles: body.roles }), capabilities: { canShare: true } }));
    const { dialog } = await openShare(project());

    await user.type(within(dialog).getByRole('combobox', { name: 'Add teams or people' }), 'bo');
    await user.click(await screen.findByRole('option', { name: /Bo Chen/ }));
    await user.click(await within(dialog).findByRole('button', { name: 'Notify' }));

    await waitFor(() => expect(api.setProjectSharing).toHaveBeenCalledWith('p1', {
      org_allowed: false, allowed_team_ids: [], allowed_user_ids: ['u-ana', 'u-bo'],
      roles: { 'user:u-ana': 'editor', 'user:u-bo': 'editor' }, notify: true,
    }));
  });

  it('shows its refusal on the row', async () => {
    const user = userEvent.setup();
    api.setProjectSharing.mockRejectedValue(new Error("Only a project's owner can share it"));
    const { dialog } = await openShare(project());
    await user.click(within(dialog).getByRole('button', { name: 'Remove Ana Ruiz' }));
    expect(await within(dialog).findByTestId('share-row-error-user:u-ana')).toHaveTextContent("Only a project's owner can share it");
    // Back at what is saved.
    expect(within(dialog).getByText('Ana Ruiz')).toBeInTheDocument();
  });

  it('shows anyone else the dialog read-only, with their own role', async () => {
    api.fetchProjectSharing.mockResolvedValue({
      access: access({ is_owner: false, owner_user_id: 'u-ana', role: 'viewer', mode: 'org', org_allowed: true, allowed_user_ids: [], roles: {} }),
      capabilities: { canShare: false },
    });
    const proj = project({ is_owner: false, owner_user_id: 'u-ana', role: 'viewer', mode: 'org', org_allowed: true, allowed_user_ids: [], roles: {} });
    render(<ProjectShareButton project={proj} capabilities={ADMIN} orgName="Acme" />);
    expect(screen.getByTestId('project-shared-with-trigger')).toHaveTextContent('Shared');
    await userEvent.click(screen.getByTestId('project-shared-with-trigger'));
    const dialog = await screen.findByRole('dialog', { name: 'Share Roadmap' });
    expect(await within(dialog).findByText('Ana Ruiz')).toBeInTheDocument();
    expect(within(dialog).getByTestId('share-your-role')).toHaveTextContent('Viewer');
    expect(within(dialog).getByText('Anyone at Acme')).toBeInTheDocument();
    expect(within(dialog).queryByRole('combobox')).toBeNull();
    expect(within(dialog).queryByRole('button', { name: /^Remove/ })).toBeNull();
  });

  it("can't share the caller's own General, and says why", () => {
    render(<ProjectNotShareable />);
    expect(screen.getByTestId('project-not-shareable')).toHaveAttribute('aria-disabled', 'true');
  });
});
