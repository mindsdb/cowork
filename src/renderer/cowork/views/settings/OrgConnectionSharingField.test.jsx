// The org admin's switch for members sharing their database connections:
// shown only when the server answers it, saved at once, and turned off only
// after saying how many connections it stops.

import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const api = vi.hoisted(() => ({ fetchOrgConnectionSharing: vi.fn(), setOrgConnectionSharing: vi.fn(async () => ({})) }));
vi.mock('../../api', async (importOriginal) => ({ ...(await importOriginal()), ...api }));

import OrgConnectionSharingField from './OrgConnectionSharingField';

afterEach(() => vi.clearAllMocks());

const switchControl = () => screen.findByRole('switch', { name: 'Members can share database connections' });

describe('the member sharing switch', () => {
  it('shows nothing when the server answers no switch', async () => {
    api.fetchOrgConnectionSharing.mockResolvedValue(null);
    const { container } = render(<OrgConnectionSharingField />);

    await vi.waitFor(() => expect(api.fetchOrgConnectionSharing).toHaveBeenCalled());
    expect(container).toBeEmptyDOMElement();
  });

  it('names how many connections turning it off stops, and turns it off only on yes', async () => {
    api.fetchOrgConnectionSharing.mockResolvedValue({ membersCanShare: true, memberSharedConnections: 3 });
    render(<OrgConnectionSharingField />);
    await userEvent.click(await switchControl());

    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(/3 connections members shared will stop being shared/)).toBeInTheDocument();
    expect(api.setOrgConnectionSharing).not.toHaveBeenCalled();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Turn off' }));

    expect(api.setOrgConnectionSharing).toHaveBeenCalledWith(false);
    expect(await switchControl()).not.toBeChecked();
  });

  it('keeps it on when the warning is dismissed', async () => {
    api.fetchOrgConnectionSharing.mockResolvedValue({ membersCanShare: true, memberSharedConnections: 1 });
    render(<OrgConnectionSharingField />);
    await userEvent.click(await switchControl());
    await userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: /Cancel/ }));

    expect(api.setOrgConnectionSharing).not.toHaveBeenCalled();
    expect(await switchControl()).toBeChecked();
  });

  it('turns it off at once when nothing is shared', async () => {
    api.fetchOrgConnectionSharing.mockResolvedValue({ membersCanShare: true, memberSharedConnections: 0 });
    render(<OrgConnectionSharingField />);
    await userEvent.click(await switchControl());

    expect(screen.queryByRole('dialog')).toBeNull();
    expect(api.setOrgConnectionSharing).toHaveBeenCalledWith(false);
  });

  it('turns it on at once', async () => {
    api.fetchOrgConnectionSharing.mockResolvedValue({ membersCanShare: false, memberSharedConnections: 0 });
    render(<OrgConnectionSharingField />);
    await userEvent.click(await switchControl());

    expect(api.setOrgConnectionSharing).toHaveBeenCalledWith(true);
    expect(await switchControl()).toBeChecked();
  });

  it('says so when the change fails, and stays as it was', async () => {
    api.fetchOrgConnectionSharing.mockResolvedValue({ membersCanShare: false, memberSharedConnections: 0 });
    api.setOrgConnectionSharing.mockRejectedValueOnce(new Error('Only an admin can change this.'));
    render(<OrgConnectionSharingField />);
    await userEvent.click(await switchControl());

    expect(await screen.findByText('Only an admin can change this.')).toBeInTheDocument();
    expect(await switchControl()).not.toBeChecked();
  });
});
