// The Share panel on Web for an artifact only its owner can open: it asks who
// should see it before it offers the link, emails the people a share adds
// when the box beside Share is ticked, says "emailed" only when the server
// says so, and keeps the choices when a share fails.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

vi.mock('../../../../lib/deployment', () => ({ PLATFORM_UI: true }));
const report = vi.hoisted(() => ({
  reportShareOpened: vi.fn(), reportLinkCopied: vi.fn(), reportSharePanelShown: vi.fn(), reportCopyWarningAnswered: vi.fn(),
}));
vi.mock('../../../lib/artifactShareAnalytics', async (importOriginal) => ({ ...(await importOriginal()), ...report }));
const clipboard = vi.hoisted(() => ({ copyText: vi.fn(async () => true) }));
vi.mock('../../../lib/clipboard', () => clipboard);

import { PublishMenu } from './PublishMenu';
import { SHARING_OFF } from '../../../lib/orgSharing';
import { setOrgMode } from '../../../../lib/orgMode';

const ARTIFACT = { id: 'a1', type: 'html' };

function makeController(overrides = {}) {
  return {
    artifact: ARTIFACT,
    entry: 'viewer',
    publishedUrl: 'https://view.example/r/a',
    phase: 'idle', busy: false, error: '', notice: '', linkOwnerRecorded: null, lastNotified: null,
    accessMode: 'restricted', accessPassword: '', accessEmails: [], allowedTeamIds: [], allowedUserIds: [],
    orgAllowed: false, ownerOnly: true, accessLoaded: true,
    versions: [], modified: false, orgMode: true,
    orgSharing: { status: 'ready', capabilities: SHARING_OFF, orgName: null, teams: null, retry: vi.fn() },
    setError: vi.fn(), loadVersions: vi.fn(), publish: vi.fn(async () => true),
    unpublish: vi.fn(), activate: vi.fn(), update: vi.fn(), refresh: vi.fn(),
    ...overrides,
  };
}

const openPanel = (user) => user.click(screen.getByRole('button', { name: /^Share/ }));
const shareButton = () => screen.getAllByRole('button', { name: /^(Share|Try again)$/ }).at(-1);

async function addEmail(user, email) {
  await user.click(screen.getByRole('radio', { name: /^Specific people/ }));
  await user.type(screen.getByRole('combobox', { name: 'Add people by email' }), `${email}{Enter}`);
}

beforeEach(() => {
  vi.clearAllMocks();
  setOrgMode(true);
});
afterEach(() => setOrgMode(false));

describe('the Share panel for an artifact only its owner can open, on Web', () => {
  it('opens on who should see it, with nothing picked, no link, and Share disabled', async () => {
    const user = userEvent.setup();
    render(<PublishMenu controller={makeController()} />);
    await openPanel(user);

    expect(screen.getByText('Who should see it?')).toBeInTheDocument();
    expect(screen.queryByText('view.example/r/a')).toBeNull();
    expect(screen.queryByRole('radio', { name: /^Only me/ })).toBeNull();
    expect(screen.getAllByRole('radio').some((r) => r.getAttribute('aria-checked') === 'true')).toBe(false);
    expect(shareButton()).toBeDisabled();
    expect(report.reportSharePanelShown).toHaveBeenCalledWith(ARTIFACT, { entry: 'viewer', panel: 'choose_audience' });
  });

  it('turns to the choices once Web learns it is Only me, and records the panel once', async () => {
    const user = userEvent.setup();
    const { rerender } = render(<PublishMenu controller={makeController({ accessLoaded: false, ownerOnly: null })} />);
    await openPanel(user);
    expect(report.reportSharePanelShown).not.toHaveBeenCalled();
    // The link waits until who can open it is known.
    expect(screen.queryByText('view.example/r/a')).toBeNull();

    rerender(<PublishMenu controller={makeController()} />);
    expect(await screen.findByText('Who should see it?')).toBeInTheDocument();
    rerender(<PublishMenu controller={makeController({ notice: 'x' })} />);
    expect(report.reportSharePanelShown).toHaveBeenCalledTimes(1);
  });

  it('keeps the current-access panel for an artifact someone else can open', async () => {
    const user = userEvent.setup();
    render(<PublishMenu controller={makeController({ ownerOnly: false, accessEmails: ['sam@x.io'] })} />);
    await openPanel(user);

    expect(screen.queryByText('Who should see it?')).toBeNull();
    expect(screen.getByText('view.example/r/a')).toBeInTheDocument();
    expect(report.reportSharePanelShown).toHaveBeenCalledWith(ARTIFACT, { entry: 'viewer', panel: 'current_access' });
  });

  it('emails the people it adds by default, naming them beside Share, and says so once the server confirms', async () => {
    const user = userEvent.setup();
    const pub = makeController();
    const { rerender } = render(<PublishMenu controller={pub} />);
    await openPanel(user);
    await addEmail(user, 'sam@x.io');

    expect(screen.getByTestId('email-added')).toHaveTextContent('Email this person a link');
    expect(screen.getByRole('checkbox')).toBeChecked();
    await user.click(shareButton());

    expect(pub.publish).toHaveBeenCalledWith(expect.objectContaining({
      allowed_emails: ['sam@x.io'], owner_only: false, notify: { user_ids: [], emails: ['sam@x.io'] },
    }), expect.anything());
    rerender(<PublishMenu controller={{ ...pub, ownerOnly: false, accessEmails: ['sam@x.io'], lastNotified: true }} />);
    expect(screen.getByTestId('share-result')).toHaveTextContent('Shared. sam@x.io got an email with the link.');
  });

  it('does not say anyone was emailed when the server does not say (an older server)', async () => {
    const user = userEvent.setup();
    const pub = makeController();
    const { rerender } = render(<PublishMenu controller={pub} />);
    await openPanel(user);
    await addEmail(user, 'sam@x.io');
    await user.click(shareButton());

    rerender(<PublishMenu controller={{ ...pub, ownerOnly: false, accessEmails: ['sam@x.io'], lastNotified: null }} />);
    expect(screen.getByTestId('share-result')).toHaveTextContent(/^Shared\.$/);
  });

  it('says the email did not go out when the server could not ask MindsHub to send it', async () => {
    const user = userEvent.setup();
    const pub = makeController();
    const { rerender } = render(<PublishMenu controller={pub} />);
    await openPanel(user);
    await addEmail(user, 'sam@x.io');
    await user.click(shareButton());

    rerender(<PublishMenu controller={{ ...pub, ownerOnly: false, accessEmails: ['sam@x.io'], lastNotified: false }} />);
    expect(screen.getByTestId('share-result')).toHaveTextContent(
      "Shared, but the email to sam@x.io didn't go out. Send them the link yourself.",
    );
    expect(screen.getByTestId('share-result')).toHaveAttribute('role', 'alert');
  });

  it('announces a successful share', async () => {
    const user = userEvent.setup();
    const pub = makeController();
    const { rerender } = render(<PublishMenu controller={pub} />);
    await openPanel(user);
    await user.click(screen.getByRole('radio', { name: /^Public/ }));
    await user.click(shareButton());

    rerender(<PublishMenu controller={{ ...pub, ownerOnly: false, accessMode: 'public' }} />);
    const result = screen.getByTestId('share-result');
    expect(result).toHaveAttribute('role', 'status');
    expect(result).toHaveTextContent(/^Shared\.$/);
  });

  describe('the result line belongs to the share that made it', () => {
    async function shareWithSam(user, pub) {
      const view = render(<PublishMenu controller={pub} />);
      await openPanel(user);
      await addEmail(user, 'sam@x.io');
      await user.click(shareButton());
      const shared = { ...pub, ownerOnly: false, accessEmails: ['sam@x.io'], lastNotified: true };
      view.rerender(<PublishMenu controller={shared} />);
      expect(screen.getByTestId('share-result')).toHaveTextContent('sam@x.io got an email');
      return { ...view, shared };
    }

    it('goes when a later save narrows it back to Only me', async () => {
      const user = userEvent.setup();
      const { rerender, shared } = await shareWithSam(user, makeController());
      await user.click(screen.getByTestId('access-dropdown'));
      await user.click(screen.getByRole('radio', { name: /^Only me/ }));
      await user.click(screen.getByRole('button', { name: 'Update' }));
      rerender(<PublishMenu controller={{ ...shared, ownerOnly: true, accessEmails: [], lastNotified: null }} />);

      expect(screen.queryByTestId('share-result')).toBeNull();
    });

    it('goes after a second save, so it never names people another save emailed', async () => {
      const user = userEvent.setup();
      const { rerender, shared } = await shareWithSam(user, makeController());
      await user.click(screen.getByText('Edit list'));
      await user.type(screen.getByRole('combobox', { name: 'Add people by email' }), 'lee@x.io{Enter}');
      await user.click(screen.getByRole('button', { name: 'Update' }));
      await user.click(screen.getByRole('button', { name: 'Notify' }));
      expect(shared.publish).toHaveBeenLastCalledWith(
        expect.objectContaining({ notify: { user_ids: [], emails: ['lee@x.io'] } }), expect.anything(),
      );
      rerender(<PublishMenu controller={{ ...shared, accessEmails: ['sam@x.io', 'lee@x.io'], lastNotified: true }} />);

      expect(screen.getByText('view.example/r/a')).toBeInTheDocument();
      expect(screen.queryByTestId('share-result')).toBeNull();
    });
  });

  it('sends no notify when the box is unticked', async () => {
    const user = userEvent.setup();
    const pub = makeController();
    render(<PublishMenu controller={pub} />);
    await openPanel(user);
    await addEmail(user, 'sam@x.io');
    await user.click(screen.getByRole('checkbox'));
    await user.click(shareButton());

    expect(pub.publish.mock.calls[0][0]).not.toHaveProperty('notify');
  });

  it('stays on the choices when a share fails: what was picked is kept, it says so, and offers Try again', async () => {
    const user = userEvent.setup();
    const pub = makeController({ publish: vi.fn(async () => false) });
    const { rerender } = render(<PublishMenu controller={pub} />);
    await openPanel(user);
    await addEmail(user, 'sam@x.io');
    await user.click(shareButton());

    rerender(<PublishMenu controller={{ ...pub, error: 'Sharing failed: network' }} />);
    expect(screen.getByText('Who should see it?')).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: /^Specific people/ })).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByText('sam@x.io')).toBeInTheDocument();
    expect(screen.getByText('Sharing failed: network')).toBeInTheDocument();
    expect(shareButton()).toHaveTextContent('Try again');
    expect(screen.queryByTestId('share-result')).toBeNull();
    expect(screen.queryByText('view.example/r/a')).toBeNull();
  });

  describe('copying the link for myself', () => {
    it('warns first, and "Copy for myself" copies it and records the access it had', async () => {
      const user = userEvent.setup();
      render(<PublishMenu controller={makeController()} />);
      await openPanel(user);
      await user.click(screen.getByRole('button', { name: 'Copy link for myself' }));

      expect(screen.getByTestId('owner-only-copy-warning')).toHaveTextContent('Only you can open this link');
      expect(clipboard.copyText).not.toHaveBeenCalled();
      await user.click(screen.getByRole('button', { name: 'Copy for myself' }));

      expect(clipboard.copyText).toHaveBeenCalledWith('https://view.example/r/a');
      expect(report.reportCopyWarningAnswered).toHaveBeenCalledWith(ARTIFACT, { entry: 'viewer', choice: 'copy_for_myself', copiedFrom: 'panel' });
      await waitFor(() => expect(report.reportLinkCopied).toHaveBeenCalledWith(ARTIFACT, { entry: 'viewer', access: 'only_me', copiedFrom: 'panel' }));
    });

    it('"Choose who" goes back to the choices without copying', async () => {
      const user = userEvent.setup();
      render(<PublishMenu controller={makeController()} />);
      await openPanel(user);
      await user.click(screen.getByRole('button', { name: 'Copy link for myself' }));
      await user.click(screen.getByRole('button', { name: 'Choose who' }));

      expect(screen.getByText('Who should see it?')).toBeInTheDocument();
      expect(clipboard.copyText).not.toHaveBeenCalled();
      expect(report.reportCopyWarningAnswered).toHaveBeenCalledWith(ARTIFACT, { entry: 'viewer', choice: 'choose_who', copiedFrom: 'panel' });
    });

    it('closing the panel at the warning records it as dismissed', async () => {
      const user = userEvent.setup();
      render(<PublishMenu controller={makeController()} />);
      await openPanel(user);
      await user.click(screen.getByRole('button', { name: 'Copy link for myself' }));
      await user.click(screen.getByTestId('publish-menu-outside-dismiss'));

      expect(screen.queryByTestId('owner-only-copy-warning')).toBeNull();
      expect(report.reportCopyWarningAnswered).toHaveBeenCalledTimes(1);
      expect(report.reportCopyWarningAnswered).toHaveBeenCalledWith(ARTIFACT, { entry: 'viewer', choice: 'dismissed', copiedFrom: 'panel' });
    });

    it('Escape at the warning goes back to the panel, recorded as dismissed', async () => {
      const user = userEvent.setup();
      render(<PublishMenu controller={makeController()} />);
      await openPanel(user);
      await user.click(screen.getByRole('button', { name: 'Copy link for myself' }));
      await act(async () => { await user.keyboard('{Escape}'); });

      expect(screen.getByText('Who should see it?')).toBeInTheDocument();
      expect(report.reportCopyWarningAnswered).toHaveBeenCalledWith(ARTIFACT, { entry: 'viewer', choice: 'dismissed', copiedFrom: 'panel' });
    });
  });

  it('opens on the choices when the viewer header asks ("Choose who" at its warning)', async () => {
    const pub = makeController();
    const { rerender } = render(<PublishMenu controller={pub} chooseSignal={0} />);
    expect(screen.queryByText('Who should see it?')).toBeNull();
    rerender(<PublishMenu controller={pub} chooseSignal={1} />);
    expect(await screen.findByText('Who should see it?')).toBeInTheDocument();
    expect(report.reportShareOpened).toHaveBeenCalledTimes(1);
  });
});

describe('on Desktop', () => {
  it('keeps the panel it had for an Only me artifact', async () => {
    setOrgMode(false);
    const user = userEvent.setup();
    render(<PublishMenu controller={makeController({ orgMode: false })} />);
    await openPanel(user);

    expect(screen.queryByText('Who should see it?')).toBeNull();
    expect(screen.getByText('view.example/r/a')).toBeInTheDocument();
  });
});
