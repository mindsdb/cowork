// Sharing a cloud database connection: who may use it, then a check of what
// they will see, then the share.

import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

vi.mock('../../hooks/useOrgSharing', async (importOriginal) => ({
  ...(await importOriginal()),
  useMindsHubTeams: () => ({ status: 'ready', reachable: true, teams: [] }),
}));
const api = vi.hoisted(() => ({ shareDatasourceConnection: vi.fn(async () => ({})) }));
vi.mock('../../api', async (importOriginal) => ({ ...(await importOriginal()), ...api }));

import DatasourceShareDialog from './DatasourceShareDialog';

const NOBODY = { orgAllowed: false, allowedTeamIds: [], allowedUserIds: [] };
const CONNECTION = { datasourceId: 80, name: 'Sales', description: '', audience: NOBODY };
const MEMBER = { can_share: true, shares_to_admins: false, members_can_share: true };
const ADMIN = { ...MEMBER, shares_to_admins: true };

afterEach(() => vi.clearAllMocks());

function renderDialog({ connection = CONNECTION, sharing = MEMBER } = {}) {
  const onShared = vi.fn();
  render(<DatasourceShareDialog connection={connection} sharing={sharing} orgName="Acme" onClose={vi.fn()} onShared={onShared} />);
  return { dialog: screen.getByRole('dialog'), onShared };
}

async function toReview(dialog) {
  await userEvent.click(within(dialog).getByRole('radio', { name: /^Everyone at Acme/ }));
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

  it('tells an admin the organization will manage it', async () => {
    const { dialog } = renderDialog({ sharing: ADMIN });
    await toReview(dialog);

    expect(within(dialog).getByText('Admins of Acme will manage this connection.')).toBeInTheDocument();
  });

  it('says nothing about admins to a member', async () => {
    const { dialog } = renderDialog();
    await toReview(dialog);

    expect(within(dialog).queryByText(/will manage this connection/)).toBeNull();
  });

  it('stops sharing without a review: nobody else will see anything', async () => {
    const { dialog, onShared } = renderDialog({ connection: { ...CONNECTION, audience: { ...NOBODY, orgAllowed: true } } });
    await userEvent.click(within(dialog).getByRole('radio', { name: /^Only me/ }));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));

    expect(api.shareDatasourceConnection).toHaveBeenCalledWith(80, { orgAllowed: false, allowedTeamIds: [], allowedUserIds: [] });
    expect(onShared).toHaveBeenCalled();
  });

  it('says why when the organization has member sharing off', async () => {
    api.shareDatasourceConnection.mockRejectedValueOnce(Object.assign(new Error('forbidden'), { code: 'sharing_disabled' }));
    const { dialog, onShared } = renderDialog();
    await toReview(dialog);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Share' }));

    expect(await within(dialog).findByText(/doesn't let members share connections/)).toBeInTheDocument();
    expect(onShared).not.toHaveBeenCalled();
  });

  it('shows any other refusal in its own words', async () => {
    api.shareDatasourceConnection.mockRejectedValueOnce(new Error('That name is taken.'));
    const { dialog } = renderDialog();
    await toReview(dialog);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Share' }));

    expect(await within(dialog).findByText('That name is taken.')).toBeInTheDocument();
  });

  it('never offers outside emails: a connection reaches only people in the org', async () => {
    const { dialog } = renderDialog();
    await userEvent.click(within(dialog).getByRole('radio', { name: /^Specific teams and people/ }));

    expect(within(dialog).getByRole('button', { name: 'Next' })).toBeDisabled();
    expect(screen.queryByText(/outside|email address/i)).toBeNull();
  });
});
