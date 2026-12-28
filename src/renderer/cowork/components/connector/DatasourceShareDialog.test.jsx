// Sharing a cloud database connection: who may use it, then a check of what
// they will see, then the share.

import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

vi.mock('../../hooks/useOrgSharing', async (importOriginal) => ({
  ...(await importOriginal()),
  useMindsHubTeams: () => ({
    status: 'ready', reachable: true, teams: [{ id: 't-design', display_name: 'Design team' }],
  }),
}));
const api = vi.hoisted(() => ({ shareDatasourceConnection: vi.fn(async () => ({})) }));
vi.mock('../../api', async (importOriginal) => ({ ...(await importOriginal()), ...api }));

import DatasourceShareDialog from './DatasourceShareDialog';

const NOBODY = { orgAllowed: false, allowedTeamIds: [], allowedUserIds: [] };
const CONNECTION = { datasourceId: 80, name: 'Sales', description: '', audience: NOBODY };

afterEach(() => vi.clearAllMocks());

function renderDialog({ connection = CONNECTION, canWiden = true } = {}) {
  const onShared = vi.fn();
  render(
    <DatasourceShareDialog connection={connection} orgName="Acme" canWiden={canWiden} onClose={vi.fn()} onShared={onShared} />,
  );
  return { dialog: screen.getByRole('dialog'), onShared };
}

async function chooseGeneral(dialog, name) {
  await userEvent.click(within(dialog).getByRole('combobox', { name: 'General access' }));
  await userEvent.click(await screen.findByRole('option', { name }));
}

async function toReview(dialog) {
  await chooseGeneral(dialog, 'Anyone at Acme');
  await userEvent.click(within(dialog).getByRole('button', { name: 'Next' }));
}

describe('sharing a database connection', () => {
  it('shows what they will see, with the name and description editable, before it shares', async () => {
    const { dialog, onShared } = renderDialog();
    await toReview(dialog);

    expect(within(dialog).getByText(/They won't see the host, username or password/)).toBeInTheDocument();
    const name = within(dialog).getByRole('textbox', { name: /Name/ });
    const description = within(dialog).getByRole('textbox', { name: /Description/ });
    await userEvent.clear(name);
    await userEvent.type(name, ' Sales warehouse ');
    await userEvent.type(description, 'Orders and refunds');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Share' }));

    expect(api.shareDatasourceConnection).toHaveBeenCalledWith(80, {
      orgAllowed: true, allowedTeamIds: [], allowedUserIds: [], name: 'Sales warehouse', description: 'Orders and refunds',
    });
    expect(onShared).toHaveBeenCalled();
  });

  it('waits for a name', async () => {
    const { dialog } = renderDialog();
    await toReview(dialog);
    await userEvent.clear(within(dialog).getByRole('textbox', { name: /Name/ }));

    expect(within(dialog).getByRole('button', { name: 'Share' })).toBeDisabled();
  });

  it('says nothing about who will manage it: it stays its owner\'s', async () => {
    const { dialog } = renderDialog();
    await toReview(dialog);

    expect(within(dialog).queryByText(/will manage this connection/)).toBeNull();
  });

  it('saves Restricted with nobody listed as one empty audience, and nothing else', async () => {
    const { dialog, onShared } = renderDialog();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));

    expect(api.shareDatasourceConnection).toHaveBeenCalledTimes(1);
    expect(api.shareDatasourceConnection).toHaveBeenCalledWith(80, { orgAllowed: false, allowedTeamIds: [], allowedUserIds: [] });
    expect(onShared).toHaveBeenCalled();
  });

  it('stops sharing without a review: nobody else will see anything', async () => {
    const { dialog, onShared } = renderDialog({ connection: { ...CONNECTION, audience: { ...NOBODY, orgAllowed: true } } });
    await chooseGeneral(dialog, 'Restricted');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));

    expect(api.shareDatasourceConnection).toHaveBeenCalledWith(80, { orgAllowed: false, allowedTeamIds: [], allowedUserIds: [] });
    expect(onShared).toHaveBeenCalled();
  });

  it('offers only to stop sharing to an owner who may no longer share', async () => {
    const { dialog, onShared } = renderDialog({
      connection: { ...CONNECTION, audience: { ...NOBODY, orgAllowed: true } }, canWiden: false,
    });

    expect(within(dialog).queryByRole('combobox')).toBeNull();
    expect(within(dialog).queryByRole('button', { name: 'Next' })).toBeNull();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Stop sharing' }));

    expect(api.shareDatasourceConnection).toHaveBeenCalledWith(80, { orgAllowed: false, allowedTeamIds: [], allowedUserIds: [] });
    expect(onShared).toHaveBeenCalled();
  });

  it('shows any other refusal in its own words', async () => {
    api.shareDatasourceConnection.mockRejectedValueOnce(new Error('That name is taken.'));
    const { dialog, onShared } = renderDialog();
    await toReview(dialog);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Share' }));

    expect(await within(dialog).findByText('That name is taken.')).toBeInTheDocument();
    expect(onShared).not.toHaveBeenCalled();
  });

  it('offers only Restricted and everyone at the org, with no roles on a team or on everyone', async () => {
    const { dialog } = renderDialog({
      connection: { ...CONNECTION, audience: { ...NOBODY, orgAllowed: true, allowedTeamIds: ['t-design'] } },
    });

    expect(within(dialog).getByText('Design team')).toBeInTheDocument();
    expect(within(dialog).queryByRole('combobox', { name: /^Role for/ })).toBeNull();
    expect(within(dialog).queryByTestId('share-org-role')).toBeNull();
    await userEvent.click(within(dialog).getByRole('combobox', { name: 'General access' }));
    expect((await screen.findAllByRole('option')).map((o) => o.textContent)).toEqual(['Restricted', 'Anyone at Acme']);
  });

  it('shows you as the owner of your own connection', () => {
    renderDialog();
    expect(within(screen.getByRole('dialog')).getByText('Owner')).toBeInTheDocument();
  });

  it('shows no owner on an org-managed connection: every admin manages it', () => {
    renderDialog({ connection: { ...CONNECTION, managedBy: 'org_admins' } });
    expect(within(screen.getByRole('dialog')).queryByText('Owner')).toBeNull();
  });

  it('never offers outside emails or roles: a connection reaches only people in the org, who may use it', async () => {
    const { dialog } = renderDialog();

    await userEvent.type(within(dialog).getByRole('combobox', { name: 'Add teams or people' }), 'ana@partner.com{Enter}');

    expect(screen.queryByRole('option', { name: /ana@partner\.com/ })).toBeNull();
    expect(within(dialog).queryByText('ana@partner.com')).toBeNull();
    expect(within(dialog).getByRole('button', { name: 'Save' })).toBeInTheDocument();
    expect(within(dialog).queryByRole('combobox', { name: /^Role for/ })).toBeNull();
    expect(within(dialog).getByText('Only you and the people above can use this connection.')).toBeInTheDocument();
  });
});
