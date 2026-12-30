// ENG-5283: an artifact's Share dialog over its publish controller: each
// change saves through `publish(access)`, with roles in MindsHub mode and
// without on Desktop; the link's password and website live in its settings.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const api = vi.hoisted(() => ({ byIds: vi.fn(), directory: vi.fn() }));
vi.mock('../../api', async (importOriginal) => ({
  ...(await importOriginal()),
  fetchMindsHubPeopleByIds: api.byIds,
  fetchMindsHubDirectory: api.directory,
}));
vi.mock('../../hooks/useAccountUser', () => ({ useAccountUser: () => ({ name: 'David Fraser', email: 'david@acme.com' }) }));
vi.mock('../artifact/stats/useArtifactStats', () => ({
  useArtifactStats: () => ({ data: { tracking: false }, error: null, loading: false, trackingBusy: false, setTracking: vi.fn() }),
}));
vi.mock('../../../lib/artifactWebsites', () => ({ useArtifactWebsites: () => true }));

import { ArtifactShareDialog } from './ArtifactShareDialog';
import { __resetOrgSharingForTests } from '../../hooks/useOrgSharing';

const TEAMS = { status: 'ready', reachable: true, teams: [{ id: 't-design', display_name: 'Design team' }] };

beforeEach(() => {
  __resetOrgSharingForTests();
  api.directory.mockReset().mockResolvedValue({ reachable: true, people: [{ id: 'u-ana', name: 'Ana Ruiz', email: 'ana@acme.com' }], truncated: false });
  api.byIds.mockReset().mockImplementation(async (ids) => ({ reachable: true, people: [{ id: 'u-ana', name: 'Ana Ruiz', email: 'ana@acme.com' }].filter((p) => ids.includes(p.id)) }));
});

/* A usePublish controller, as the viewer hands it over. */
function controller(over = {}) {
  return {
    orgMode: true,
    artifact: { id: 'a1', projectId: 'p1', path: '', format: 'html' },
    entry: 'viewer',
    publishedUrl: 'https://view.example/a1',
    accessMode: 'restricted',
    accessPassword: '',
    accessEmails: [],
    orgAllowed: false,
    ownerOnly: false,
    allowedTeamIds: ['t-design'],
    allowedUserIds: [],
    roles: { 'team:t-design': 'commenter' },
    accessLoaded: true,
    accessLoadFailed: false,
    orgSharing: { status: 'ready', capabilities: { enabled: true, canShareArtifactsOrg: true }, teams: TEAMS, orgName: 'MindsDB', retry: vi.fn() },
    orgAudience: { capabilities: null },
    phase: 'idle', busy: false, error: '', notice: '', linkOwnerRecorded: true, lastNotified: null,
    pendingDatasources: [], versions: [], modified: false,
    publish: vi.fn(async () => true),
    update: vi.fn(), unpublish: vi.fn(), refresh: vi.fn(), loadVersions: vi.fn(), activate: vi.fn(), setError: vi.fn(),
    ...over,
  };
}

const dialog = () => screen.getByRole('dialog', { name: 'Share Weather' });

describe('ArtifactShareDialog', () => {
  it("saves a changed role with everyone's roles in MindsHub mode", async () => {
    const user = userEvent.setup();
    const pub = controller();
    render(<ArtifactShareDialog pub={pub} title="Weather" onClose={vi.fn()} />);
    await user.click(within(dialog()).getByRole('combobox', { name: 'Role for Design team' }));
    await user.click(await screen.findByRole('option', { name: 'Viewer' }));
    await waitFor(() => expect(pub.publish).toHaveBeenCalledWith({
      mode: 'restricted', org_allowed: false, allowed_team_ids: ['t-design'], allowed_user_ids: [], allowed_emails: [],
      owner_only: false, roles: { 'team:t-design': 'viewer' },
    }, { approvedDatasources: [] }));
  });

  it('offers Editor only where the server does, to people of the organization', async () => {
    const user = userEvent.setup();
    const options = async (name) => {
      await user.click(within(dialog()).getByRole('combobox', { name: `Role for ${name}` }));
      const listed = (await screen.findAllByRole('option')).map((o) => o.textContent);
      await user.keyboard('{Escape}');
      return listed;
    };
    const shared = {
      accessEmails: ['eve@partner.com'], orgAllowed: true,
      roles: { org: 'viewer', 'team:t-design': 'commenter', 'email:eve@partner.com': 'viewer' },
    };
    const { rerender } = render(<ArtifactShareDialog pub={controller(shared)} title="Weather" onClose={vi.fn()} />);
    expect(await options('Design team')).toEqual(['Viewer', 'Commenter']);
    expect(await options('Anyone at MindsDB')).toEqual(['Viewer', 'Commenter']);
    rerender(<ArtifactShareDialog pub={controller({ ...shared, editorOffered: true })} title="Weather" onClose={vi.fn()} />);
    expect(await options('Design team')).toEqual(['Viewer', 'Commenter', 'Editor']);
    expect(await options('Anyone at MindsDB')).toEqual(['Viewer', 'Commenter', 'Editor']);
    expect(await options('eve@partner.com')).toEqual(['Viewer', 'Commenter']);
  });

  it('keeps an editor one, and says what editors need, where the role is not offered any more', () => {
    const { rerender } = render(<ArtifactShareDialog pub={controller()} title="Weather" onClose={vi.fn()} />);
    expect(within(dialog()).queryByText(/Editors can change this doc/)).toBeNull();
    rerender(<ArtifactShareDialog pub={controller({ roles: { 'team:t-design': 'editor' } })} title="Weather" onClose={vi.fn()} />);
    expect(within(dialog()).getByRole('combobox', { name: 'Role for Design team' })).toHaveTextContent('Editor');
    expect(within(dialog()).getByText(/share it with a link, they can no longer edit/)).toBeInTheDocument();
  });

  it('shares by email without roles on Desktop', async () => {
    const user = userEvent.setup();
    const pub = controller({
      orgMode: false, orgSharing: { status: 'idle', capabilities: null, teams: null, orgName: null, retry: vi.fn() },
      allowedTeamIds: [], accessEmails: ['ana@partner.com'], roles: null, artifact: { path: '/p/a.html' },
    });
    render(<ArtifactShareDialog pub={pub} title="Weather" onClose={vi.fn()} />);
    expect(within(dialog()).getByText('ana@partner.com')).toBeInTheDocument();
    expect(within(dialog()).queryByRole('combobox', { name: /^Role for/ })).toBeNull();
    await user.click(within(dialog()).getByRole('button', { name: 'Remove ana@partner.com' }));
    await waitFor(() => expect(pub.publish).toHaveBeenCalledWith(
      { mode: 'restricted', emails: [], org_allowed: false, owner_only: true },
      { approvedDatasources: [] },
    ));
  });

  it('shows the link as Viewer with Copy link, and saves a password from its settings', async () => {
    const user = userEvent.setup();
    const pub = controller({ accessMode: 'public', allowedTeamIds: [], roles: null });
    render(<ArtifactShareDialog pub={pub} title="Weather" onClose={vi.fn()} />);
    expect(within(dialog()).getByRole('combobox', { name: 'General access' })).toHaveTextContent('Anyone with the link');
    expect(within(dialog()).getByTestId('share-general-info')).toHaveTextContent('can view it');
    expect(within(dialog()).getByRole('button', { name: 'Copy link' })).toBeInTheDocument();

    await user.click(within(dialog()).getByTestId('share-advanced-toggle'));
    await user.click(within(dialog()).getByRole('switch', { name: 'Require a password' }));
    await user.type(within(dialog()).getByLabelText('Add a password'), 'hunter2');
    await user.click(within(dialog()).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(pub.publish).toHaveBeenCalledWith({ mode: 'password', password: 'hunter2' }, { approvedDatasources: [] }));
  });

  it('offers a password only while general access is Anyone with the link', async () => {
    const user = userEvent.setup();
    const pub = controller({ accessMode: 'restricted', allowedTeamIds: [], versions: [] });
    render(<ArtifactShareDialog pub={pub} title="Weather" onClose={vi.fn()} />);
    const toggle = within(dialog()).queryByTestId('share-advanced-toggle');
    if (toggle) await user.click(toggle);
    expect(within(dialog()).queryByRole('switch', { name: 'Require a password' })).toBeNull();
  });

  it('publishes as a website from its settings, where offered', async () => {
    const user = userEvent.setup();
    const pub = controller({ accessMode: 'public', allowedTeamIds: [], roles: null });
    render(<ArtifactShareDialog pub={pub} title="Weather" onClose={vi.fn()} />);
    await user.click(within(dialog()).getByTestId('share-advanced-toggle'));
    await user.click(within(dialog()).getByRole('switch', { name: 'Publish as a website' }));
    await waitFor(() => expect(pub.publish).toHaveBeenCalledWith({ mode: 'website' }, { approvedDatasources: [] }));
  });

  it("shows the controller's refusal on the row that made the change", async () => {
    const user = userEvent.setup();
    const pub = controller();
    pub.publish.mockImplementation(async () => { pub.error = "Your role can't share with everyone in the organization"; return false; });
    const { rerender } = render(<ArtifactShareDialog pub={pub} title="Weather" onClose={vi.fn()} />);
    await user.click(within(dialog()).getByRole('combobox', { name: 'General access' }));
    await user.click(await screen.findByRole('option', { name: 'Anyone at MindsDB' }));
    await waitFor(() => expect(pub.publish).toHaveBeenCalled());
    rerender(<ArtifactShareDialog pub={{ ...pub }} title="Weather" onClose={vi.fn()} />);
    expect(await within(dialog()).findByTestId('share-row-error-general'))
      .toHaveTextContent("Your role can't share with everyone in the organization");
  });

  it('waits for who it reaches before showing anything to change', () => {
    render(<ArtifactShareDialog pub={controller({ accessLoaded: false })} title="Weather" onClose={vi.fn()} />);
    expect(within(dialog()).getByText(/current access/)).toBeInTheDocument();
    expect(within(dialog()).queryByRole('combobox', { name: 'General access' })).toBeNull();
  });
});
