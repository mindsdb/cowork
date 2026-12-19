// ENG-1533: the `unhandled` outcome of key_provisioning_refused — the SSO
// sign-in path, where a 402 from finalize leaves the user signed in with no
// working key, no BYOK route and no message. Nothing acts on that result by
// design (key provisioning is not a sign-in gate), so the only thing standing
// between the read and silence is this test: without it the
// `?.upgradeRequired` read can be deleted and the suite stays green, which is
// exactly what review pointed out.
//
// Mounting pattern copied from App.askUser.send.test.jsx — the one other file
// that renders the whole App — because `handleSsoSignIn` is an inner closure,
// not an exported helper.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const spies = vi.hoisted(() => ({
  mindshubLogin: vi.fn(async () => ({ ok: true })),
  mindshubFinalize: vi.fn(async () => ({ ok: true })),
  trackKeyProvisioningRefused: vi.fn(),
}));

vi.mock('./api');

vi.mock('../platform/host');

vi.mock('./lib/analytics', () => ({
  trackViewOpened: vi.fn(), trackProjectCreated: vi.fn(), trackTaskOpened: vi.fn(), trackScheduleCreated: vi.fn(),
  trackSettingsOpened: vi.fn(), trackSettingsSectionViewed: vi.fn(), trackSettingsChanged: vi.fn(),
  trackDataSourceConnected: vi.fn(),
  trackArtifactBuilt: vi.fn(),
  trackAgentSessionStarted: vi.fn(),
  trackAppInstalled: vi.fn(),
  trackFirstQuery: vi.fn(),
  trackFirstResponse: vi.fn(),
  classifyFirstResponse: vi.fn(() => null),
  trackKeyProvisioningRefused: (...args) => spies.trackKeyProvisioningRefused(...args),
  trackAddonAdded: vi.fn(),
  trackAddonQueued: vi.fn(),
  trackAddonOverridden: vi.fn(),
  trackGalleryShown: vi.fn(),
  trackGalleryClosed: vi.fn(),
  trackGalleryExampleOpened: vi.fn(),
  trackGalleryExampleStarted: vi.fn(),
  trackGallerySearched: vi.fn(),
  trackGalleryUnavailable: vi.fn(),
}));

import App from './App';
import { fetchPins } from './api';
import { host } from '../platform/host';
import { __resetDraftsForTests } from './lib/draftStore';
import { FIRST_TASK_KEY } from './lib/firstRun';

fetchPins.mockImplementation(async () => []);

// Every SSO affordance is gated on isElectron.
host.isElectron = true;
host.mindshubLogin = spies.mindshubLogin;
host.mindshubFinalize = spies.mindshubFinalize;

/** Mounts App and runs the SSO sign-in from the settings header. */
async function signIn(user) {
  render(<App />);
  await user.click(await screen.findByRole('button', { name: 'Settings' }));
  await user.click(await screen.findByRole('button', { name: 'Sign in' }));
}

beforeEach(() => {
  // An existing user: past the first visit's short sidebar and Home (ENG-5349).
  localStorage.setItem(FIRST_TASK_KEY, '1');
  __resetDraftsForTests();
  spies.trackKeyProvisioningRefused.mockClear();
  spies.mindshubLogin.mockReset().mockResolvedValue({ ok: true });
  spies.mindshubFinalize.mockReset().mockResolvedValue({ ok: true });
});

describe('key_provisioning_refused on the SSO sign-in path', () => {
  it('records the `unhandled` outcome when finalize refuses to mint a key', async () => {
    const user = userEvent.setup();
    spies.mindshubFinalize.mockResolvedValue({ ok: false, upgradeRequired: true });

    await signIn(user);

    await waitFor(() =>
      expect(spies.trackKeyProvisioningRefused).toHaveBeenCalledWith('unhandled'));
  });

  it('records nothing when the key is provisioned — a sign-in is not a refusal', async () => {
    const user = userEvent.setup();

    await signIn(user);

    await waitFor(() => expect(spies.mindshubFinalize).toHaveBeenCalled());
    expect(spies.trackKeyProvisioningRefused).not.toHaveBeenCalled();
  });

  it('records nothing when finalize fails for a reason other than a refusal', async () => {
    const user = userEvent.setup();
    // A non-402 failure is not a refusal. Counting it would put ordinary
    // failures into a metric meant to size a paywall cohort.
    //
    // Resolved rather than rejected on purpose: a rejection throws at the
    // `await`, so control jumps to the catch and the `?.upgradeRequired` read
    // never executes — the assertion would then pass with that read deleted,
    // which is the thing it exists to protect. A resolved non-refusal shape
    // runs the guard and takes the false branch.
    spies.mindshubFinalize.mockResolvedValue({ ok: false, reason: 'no session' });

    await signIn(user);

    await waitFor(() => expect(spies.mindshubFinalize).toHaveBeenCalled());
    expect(spies.trackKeyProvisioningRefused).not.toHaveBeenCalled();
  });

  it('records nothing when finalize rejects outright', async () => {
    const user = userEvent.setup();
    // The transport-failure case the above used to cover. Kept as its own test
    // rather than folded in, because it exercises the catch, not the guard.
    spies.mindshubFinalize.mockRejectedValue(new Error('socket hang up'));

    await signIn(user);

    await waitFor(() => expect(spies.mindshubFinalize).toHaveBeenCalled());
    expect(spies.trackKeyProvisioningRefused).not.toHaveBeenCalled();
  });
});
