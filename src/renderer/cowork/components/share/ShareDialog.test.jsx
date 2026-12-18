// ENG-5283: the one Share dialog. Each change saves as it is made, with the
// roles the kind offers; the owner edits, everyone else reads.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';

const api = vi.hoisted(() => ({ byIds: vi.fn(), byEmails: vi.fn(), directory: vi.fn() }));
vi.mock('../../api', async (importOriginal) => ({
  ...(await importOriginal()),
  fetchMindsHubPeopleByIds: api.byIds,
  fetchMindsHubPeopleByEmails: api.byEmails,
  fetchMindsHubDirectory: api.directory,
}));
const account = vi.hoisted(() => ({ user: { name: 'David Fraser', email: 'david@acme.com' } }));
vi.mock('../../hooks/useAccountUser', () => ({ useAccountUser: () => account.user }));

import { ShareDialog } from './ShareDialog';
import { Modal } from '../ui/Modal';
import { __resetOrgSharingForTests } from '../../hooks/useOrgSharing';
import { LOAD_STATUS } from '../../lib/sharingContract';
import { GENERAL_ACCESS, emptyShareState } from '../../lib/shareState';
import { orgSkillRole } from './shareLabels';

const DIRECTORY = [
  { id: 'u-ana', name: 'Ana Ruiz', email: 'ana@acme.com' },
  { id: 'u-bo', name: 'Bo Chen', email: 'bo@acme.com' },
];
const TEAMS = { status: 'ready', reachable: true, teams: [{ id: 't-design', display_name: 'Design team' }] };
const ALL = [GENERAL_ACCESS.RESTRICTED, GENERAL_ACCESS.ORG, GENERAL_ACCESS.LINK];

beforeEach(() => {
  __resetOrgSharingForTests();
  api.directory.mockReset().mockImplementation(async () => ({ reachable: true, people: DIRECTORY, truncated: false }));
  api.byIds.mockReset().mockImplementation(async (ids) => ({ reachable: true, people: DIRECTORY.filter((p) => ids.includes(p.id)) }));
  api.byEmails.mockReset().mockImplementation(async () => ({ reachable: true, people: [] }));
});

const shared = (over = {}) => ({
  ...emptyShareState(),
  teamIds: ['t-design'],
  userIds: ['u-ana'],
  emails: ['ana@partner.com'],
  roles: { 'team:t-design': 'commenter', 'user:u-ana': 'commenter', 'email:ana@partner.com': 'viewer' },
  ...over,
});

/* The dialog as a kind's dialog drives it: `onSave` answers true (saved)
   or false (refused, with `error`), and the saved state follows a save. */
function Harness({ initial = shared(), kind = 'artifact', save = async () => true, error = 'Refused by the server', fields = {}, notifyOffered = false, onClose = vi.fn(), settings = null, copyLink = null, headerAction = null, topNotice = null }) {
  const [value, setValue] = useState(initial);
  return (
    <ShareDialog
      onClose={onClose}
      title="Q4 board update"
      kind={kind}
      status={LOAD_STATUS.READY}
      value={value}
      onSave={async (next, options) => {
        const ok = await save(next, options);
        if (ok) setValue(next);
        return ok;
      }}
      error={error}
      notifyOffered={notifyOffered}
      settings={settings}
      copyLink={copyLink}
      headerAction={headerAction}
      topNotice={topNotice}
      fields={{
        rolesOn: true, owner: { you: true }, orgName: 'MindsDB', teamsState: TEAMS, allowExternal: true,
        generalOptions: ALL, ...fields,
      }}
    />
  );
}

const dialog = () => screen.getByRole('dialog', { name: 'Share Q4 board update' });

describe('ShareDialog, for the owner', () => {
  it('opens with focus on its body, not on a control or the add field', async () => {
    render(<Harness settings={<p>Settings</p>} />);
    await waitFor(() => expect(screen.getByTestId('share-dialog')).toHaveFocus());
  });

  it('lists the owner first, then each one with their role and a trash, then general access', async () => {
    render(<Harness />);
    const people = within(dialog()).getByTestId('share-people');
    const rows = within(people).getAllByRole('listitem');
    expect(rows[0]).toHaveTextContent('David Fraser (you)');
    expect(rows[0]).toHaveTextContent('Owner');
    expect(within(rows[0]).queryByRole('combobox')).toBeNull();
    expect(await within(people).findByText('Ana Ruiz')).toBeInTheDocument();
    expect(within(people).getByText('Design team')).toBeInTheDocument();
    // Someone outside the org is invited by email.
    expect(within(people).getByText('Invited')).toBeInTheDocument();
    expect(within(people).getByRole('combobox', { name: 'Role for Design team' })).toHaveTextContent('Commenter');
    expect(within(people).getByRole('combobox', { name: 'Role for ana@partner.com' })).toHaveTextContent('Viewer');
    expect(within(people).getByRole('button', { name: 'Remove Design team' })).toBeInTheDocument();
    expect(within(dialog()).getByRole('combobox', { name: 'General access' })).toHaveTextContent('Restricted');
  });

  it("adds a person at the kind's default role, saving at once", async () => {
    const user = userEvent.setup();
    const save = vi.fn(async () => true);
    render(<Harness initial={emptyShareState()} kind="project" save={save} />);
    await user.type(within(dialog()).getByRole('combobox', { name: 'Add teams, people or emails' }), 'bo');
    await user.click(await screen.findByRole('option', { name: /Bo Chen/ }));
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    expect(save.mock.calls[0][0]).toMatchObject({ userIds: ['u-bo'], roles: { 'user:u-bo': 'editor' } });
    expect(await within(dialog()).findByRole('combobox', { name: 'Role for Bo Chen' })).toHaveTextContent('Editor');
  });

  it('asks whether to email the people a change adds, then saves with the answer', async () => {
    const user = userEvent.setup();
    const save = vi.fn(async () => true);
    render(<Harness initial={emptyShareState()} save={save} notifyOffered />);
    await user.type(within(dialog()).getByRole('combobox', { name: 'Add teams, people or emails' }), 'ana');
    await user.click(await screen.findByRole('option', { name: /Ana Ruiz/ }));
    const confirm = await within(dialog()).findByTestId('notify-confirm');
    expect(save).not.toHaveBeenCalled();
    await user.click(within(confirm).getByRole('button', { name: 'Notify' }));
    await waitFor(() => expect(save).toHaveBeenCalledWith(
      expect.objectContaining({ userIds: ['u-ana'], roles: { 'user:u-ana': 'commenter' } }),
      { notify: { userIds: ['u-ana'], emails: [] } },
    ));
  });

  it("changes a role, and the save carries everyone's roles", async () => {
    const user = userEvent.setup();
    const save = vi.fn(async () => true);
    render(<Harness save={save} />);
    await user.click(within(dialog()).getByRole('combobox', { name: 'Role for Design team' }));
    await user.click(await screen.findByRole('option', { name: 'Viewer' }));
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    expect(save.mock.calls[0][0].roles).toEqual({
      'team:t-design': 'viewer', 'user:u-ana': 'commenter', 'email:ana@partner.com': 'viewer',
    });
  });

  it('removes a person', async () => {
    const user = userEvent.setup();
    const save = vi.fn(async () => true);
    render(<Harness save={save} />);
    await user.click(within(dialog()).getByRole('button', { name: 'Remove ana@partner.com' }));
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    expect(save.mock.calls[0][0]).toMatchObject({ emails: [], roles: { 'team:t-design': 'commenter', 'user:u-ana': 'commenter' } });
    expect(within(dialog()).queryByText('ana@partner.com')).toBeNull();
  });

  it('opens it to everyone at the org with a role of its own', async () => {
    const user = userEvent.setup();
    const save = vi.fn(async () => true);
    render(<Harness save={save} />);
    await user.click(within(dialog()).getByRole('combobox', { name: 'General access' }));
    await user.click(await screen.findByRole('option', { name: 'Anyone at MindsDB' }));
    await waitFor(() => expect(save).toHaveBeenCalledWith(expect.objectContaining({ general: 'org', roles: expect.objectContaining({ org: 'commenter' }) }), { notify: null }));
    expect(await within(dialog()).findByRole('combobox', { name: 'Role for Anyone at MindsDB' })).toHaveTextContent('Commenter');
  });

  it('says what Anyone with the link means, with no role to pick and nobody to add', async () => {
    render(<Harness initial={{ ...emptyShareState(), general: GENERAL_ACCESS.LINK }} copyLink={<button type="button">Copy link</button>} />);
    expect(within(dialog()).getByTestId('share-general-info')).toHaveTextContent('Anyone on the internet with the link can view it');
    expect(within(dialog()).queryByRole('combobox', { name: /^Role for/ })).toBeNull();
    expect(within(dialog()).queryByRole('combobox', { name: 'Add teams, people or emails' })).toBeNull();
    // As in Google Docs, Copy link sits in the footer, not in the general access row.
    expect(within(dialog()).getByRole('button', { name: 'Copy link' })).toBeInTheDocument();
    expect(within(dialog().querySelector('[data-testid="share-general-access"]')).queryByRole('button', { name: 'Copy link' })).toBeNull();
  });

  it('says what Restricted means under the choice, and the org choice shows its role instead', () => {
    const { unmount } = render(<Harness />);
    expect(within(dialog()).getByTestId('share-general-info')).toHaveTextContent('Only you and the people above can open it.');
    unmount();
    render(<Harness initial={{ ...shared(), general: GENERAL_ACCESS.ORG, roles: { ...shared().roles, org: 'commenter' } }} />);
    expect(within(dialog()).queryByTestId('share-general-info')).toBeNull();
    expect(within(dialog()).getByRole('combobox', { name: /^Role for Anyone at/ })).toHaveTextContent('Commenter');
  });

  it('closes with Done', async () => {
    const onClose = vi.fn();
    render(<Harness onClose={onClose} />);
    await userEvent.click(within(dialog()).getByRole('button', { name: 'Done' }));
    expect(onClose).toHaveBeenCalled();
  });

  it("shows a skill's everyone row as Can use, which can't be changed", () => {
    render(<Harness kind="skill" initial={{ ...emptyShareState(), general: GENERAL_ACCESS.ORG, roles: { org: 'editor' } }} fields={{ orgRoleFixed: orgSkillRole(), generalOptions: [GENERAL_ACCESS.RESTRICTED, GENERAL_ACCESS.ORG] }} />);
    expect(within(dialog()).getByTestId('share-org-role')).toHaveTextContent('Can use');
    expect(within(dialog()).queryByRole('combobox', { name: /^Role for/ })).toBeNull();
  });

  it('offers no roles on Desktop, where people are shared with by email', async () => {
    render(<Harness initial={{ ...emptyShareState(), emails: ['ana@partner.com'] }} fields={{ rolesOn: false, emailsOnly: true }} />);
    expect(await within(dialog()).findByText('ana@partner.com')).toBeInTheDocument();
    expect(within(dialog()).queryByRole('combobox', { name: /^Role for/ })).toBeNull();
    expect(within(dialog()).getByRole('button', { name: 'Remove ana@partner.com' })).toBeInTheDocument();
  });

  it('shows a failed save on its row, back at what is saved, and tries again', async () => {
    const user = userEvent.setup();
    const save = vi.fn(async () => false);
    render(<Harness save={save} error="Roles are available in organizations only" />);
    await user.click(within(dialog()).getByRole('combobox', { name: 'Role for Design team' }));
    await user.click(await screen.findByRole('option', { name: 'Viewer' }));
    const error = await within(dialog()).findByTestId('share-row-error-team:t-design');
    expect(error).toHaveTextContent('Roles are available in organizations only');
    expect(within(dialog()).getByRole('combobox', { name: 'Role for Design team' })).toHaveTextContent('Commenter');
    save.mockResolvedValueOnce(true);
    await user.click(within(error).getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(save).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(within(dialog()).queryByTestId('share-row-error-team:t-design')).toBeNull());
  });

  it('folds Advanced settings out from the chevron beside Copy link', async () => {
    const user = userEvent.setup();
    render(<Harness settings={<p>Link settings here</p>} copyLink={<button type="button">Copy link</button>} />);
    expect(within(dialog()).queryByText('Link settings here')).toBeNull();
    const toggle = within(dialog()).getByRole('button', { name: 'Password and other link settings' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await user.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(within(dialog()).getByRole('region', { name: 'Advanced settings' })).toHaveTextContent('Link settings here');
    // The people stay: the settings fold out under them, not in their place.
    expect(within(dialog()).getByTestId('share-people')).toBeInTheDocument();
    // Folds back, then leaves.
    await user.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await waitFor(() => expect(within(dialog()).queryByText('Link settings here')).toBeNull());
  });

  it('offers More settings where there is no link, and puts the header action beside close', async () => {
    const user = userEvent.setup();
    render(<Harness kind="skill" settings={<p>Always on here</p>} fields={{ generalOptions: [GENERAL_ACCESS.RESTRICTED, GENERAL_ACCESS.ORG] }} headerAction={<button type="button">Export</button>} />);
    expect(within(dialog()).getByRole('button', { name: 'Export' })).toBeInTheDocument();
    await user.click(within(dialog()).getByRole('button', { name: /More settings/ }));
    expect(within(dialog()).getByText('Always on here')).toBeInTheDocument();
  });

  it('puts what an export left as the first row under the title, above the people', async () => {
    render(<Harness topNotice={<p role="status">PowerPoint ready</p>} />);
    const body = within(dialog()).getByTestId('share-dialog');
    const notice = within(body).getByRole('status');
    expect(body.firstElementChild).toBe(notice);
    // In the flow of the dialog, not laid over it.
    expect(notice.closest('[class*="absolute"]')).toBeNull();
    expect(await within(body).findByText('Ana Ruiz')).toBeInTheDocument();
  });
});

describe('ShareDialog, for everyone else', () => {
  it('shows the same rows with nothing to change, and its own role', async () => {
    render(<Harness fields={{ readOnly: true, owner: { userId: 'u-bo' }, yourRole: 'viewer' }} />);
    const people = within(dialog()).getByTestId('share-people');
    expect(await within(people).findByText('Bo Chen')).toBeInTheDocument();
    expect(within(people).getByText('David Fraser (you)')).toBeInTheDocument();
    expect(within(people).getByTestId('share-your-role')).toHaveTextContent('Viewer');
    expect(within(dialog()).queryByRole('combobox')).toBeNull();
    expect(within(dialog()).queryByRole('button', { name: /^Remove/ })).toBeNull();
    expect(within(dialog()).getAllByTestId('share-role').map((r) => r.textContent)).toEqual(['Owner', 'Commenter', 'Commenter', 'Viewer']);
  });
});

describe('ShareDialog over another dialog', () => {
  function Viewer() {
    const [open, setOpen] = useState(false);
    return (
      <Modal open onClose={vi.fn()} ariaLabel="Artifact viewer">
        <button type="button" onClick={() => setOpen(true)}>Share</button>
        {open && <Harness onClose={() => setOpen(false)} />}
      </Modal>
    );
  }

  it('closes on Escape alone, leaving the viewer open, and gives the focus back to Share', async () => {
    const user = userEvent.setup();
    render(<Viewer />);
    const share = screen.getByRole('button', { name: 'Share' });
    await user.click(share);
    expect(dialog()).toBeInTheDocument();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Share Q4 board update' })).toBeNull());
    expect(screen.getByRole('dialog', { name: 'Artifact viewer' })).toBeInTheDocument();
    await waitFor(() => expect(share).toHaveFocus());
  });
});
