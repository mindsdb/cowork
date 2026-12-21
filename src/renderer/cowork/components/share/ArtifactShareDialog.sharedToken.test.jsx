// ENG-5283: a deployment that publishes with one shared token has no owner to
// let in, so its publisher refuses a link only its owner could open (400).
// There the dialog offers Restricted only once someone is on it, and says why
// on the locked choice, rather than letting the save fail on the row.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

vi.mock('../../../lib/deployment', () => ({ PLATFORM_UI: false }));
vi.mock('../../../lib/sharedPublishToken', () => ({ hasSharedPublishToken: () => true }));
vi.mock('../../hooks/useAccountUser', () => ({ useAccountUser: () => ({ name: 'David Fraser', email: 'david@acme.com' }) }));
vi.mock('../artifact/stats/useArtifactStats', () => ({
  useArtifactStats: () => ({ data: null, error: null, loading: false, trackingBusy: false, setTracking: vi.fn() }),
}));

import { ArtifactShareDialog } from './ArtifactShareDialog';

const LOCKED = "Add someone first: this deployment doesn't publish a link only you can open.";

function desktopController(over = {}) {
  return {
    orgMode: false,
    artifact: { path: '/p/a.html' },
    entry: 'viewer',
    publishedUrl: 'https://share.example/a',
    accessMode: 'public', accessPassword: '', accessEmails: [], orgAllowed: false, ownerOnly: false,
    allowedTeamIds: [], allowedUserIds: [], roles: null, accessLoaded: true, accessLoadFailed: false,
    orgSharing: { status: 'idle', capabilities: null, teams: null, orgName: null, retry: vi.fn() },
    orgAudience: { capabilities: null },
    phase: 'idle', busy: false, error: '', notice: '', linkOwnerRecorded: true, lastNotified: null,
    pendingDatasources: [], versions: [], modified: false,
    publish: vi.fn(async () => true),
    update: vi.fn(), unpublish: vi.fn(), refresh: vi.fn(), loadVersions: vi.fn(), activate: vi.fn(), setError: vi.fn(),
    ...over,
  };
}

const dialog = () => screen.getByRole('dialog', { name: 'Share Weather' });
async function generalOptions(user) {
  await user.click(within(dialog()).getByRole('combobox', { name: 'General access' }));
  return screen.findByRole('option', { name: 'Restricted' });
}

beforeEach(() => { vi.clearAllMocks(); });

describe('ArtifactShareDialog on a shared-token deployment', () => {
  it('locks Restricted with nobody on it, says why, and saves nothing', async () => {
    const user = userEvent.setup();
    const pub = desktopController();
    render(<ArtifactShareDialog pub={pub} title="Weather" onClose={vi.fn()} />);
    const restricted = await generalOptions(user);
    expect(restricted).toHaveAttribute('aria-disabled', 'true');
    expect(restricted).toHaveAttribute('title', LOCKED);
    await user.click(restricted);
    expect(pub.publish).not.toHaveBeenCalled();
    // A link here reaches anyone with it, not the whole internet.
    expect(screen.getByRole('option', { name: 'Anyone with the link' })).not.toHaveAttribute('aria-disabled', 'true');
  });

  it('offers Restricted once someone is on it', async () => {
    const user = userEvent.setup();
    const pub = desktopController({ accessMode: 'restricted', accessEmails: ['ana@partner.com'] });
    render(<ArtifactShareDialog pub={pub} title="Weather" onClose={vi.fn()} />);
    await user.click(within(dialog()).getByRole('combobox', { name: 'General access' }));
    const link = await screen.findByRole('option', { name: 'Anyone with the link' });
    expect(screen.getByRole('option', { name: 'Restricted' })).not.toHaveAttribute('aria-disabled', 'true');
    expect(link).not.toHaveAttribute('aria-disabled', 'true');
  });

  it('keeps the last row of a Restricted share, saying why, and lets any other row go', async () => {
    const user = userEvent.setup();
    const pub = desktopController({ accessMode: 'restricted', accessEmails: ['ana@partner.com', 'bo@partner.com'] });
    const { rerender } = render(<ArtifactShareDialog pub={pub} title="Weather" onClose={vi.fn()} />);
    // Two rows: either can go.
    expect(within(dialog()).getByRole('button', { name: 'Remove bo@partner.com' })).not.toHaveAttribute('aria-disabled');

    const last = desktopController({ accessMode: 'restricted', accessEmails: ['ana@partner.com'] });
    rerender(<ArtifactShareDialog pub={last} title="Weather" onClose={vi.fn()} />);
    const trash = within(dialog()).getByRole('button', { name: 'Remove ana@partner.com' });
    expect(trash).toHaveAttribute('aria-disabled', 'true');
    await user.hover(trash);
    expect(await screen.findByText(LOCKED)).toBeInTheDocument();
    await user.click(trash);
    expect(last.publish).not.toHaveBeenCalled();
    expect(within(dialog()).getByText('ana@partner.com')).toBeInTheDocument();
  });

  it('lets the last row go once the link reaches someone else', async () => {
    const user = userEvent.setup();
    const pub = desktopController({ accessMode: 'restricted', accessEmails: ['ana@partner.com'], orgAllowed: true });
    pub.orgAudience = { capabilities: { orgAudience: true }, orgName: 'Acme' };
    render(<ArtifactShareDialog pub={pub} title="Weather" onClose={vi.fn()} />);
    expect(within(dialog()).getByRole('combobox', { name: 'General access' })).toHaveTextContent('Anyone at Acme');
    const trash = within(dialog()).getByRole('button', { name: 'Remove ana@partner.com' });
    expect(trash).not.toHaveAttribute('aria-disabled');
    await user.click(trash);
    await waitFor(() => expect(pub.publish).toHaveBeenCalledWith(
      { mode: 'restricted', emails: [], org_allowed: true, owner_only: false },
      { approvedDatasources: [] },
    ));
  });
});
