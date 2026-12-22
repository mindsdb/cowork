import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fetchRecommendedModels } from '../../cowork/api';
import { PERSONAL_ORG_LABEL } from '../../../shared/minds-orgs';
import { render, screen, waitFor, fireEvent, act } from '@testing-library/react';

// Mutable host mock — flip isWeb / checkConfigured per test. ENG-912: a
// console-hosted (web) instance is pre-provisioned (config_ready:true, key
// seeded server-side, unreadable via the loopback-gated /raw), so onboarding
// must offer consent-only entry instead of a MindsHub-key prompt.
const hostMock = vi.hoisted(() => ({
  isWeb: true,
  isElectron: false,
  isMobileShell: false,
  isMac: () => false,
  checkConfigured: vi.fn(async () => ({ configured: true, provider: 'minds_cloud' })),
  openExternal: vi.fn(),
  saveSettings: vi.fn(async () => true),
  validateProvider: vi.fn(async () => ({ ok: true })),
  readSettings: vi.fn(async () => ({})),
  // Between signing in and minting, the screen asks which organization the key
  // belongs to. One organization is the default answer here, so every existing
  // test below goes straight to the mint as it always did.
  mindshubListOrgs: vi.fn(async () => ({ orgs: [], activeOrgId: null })),
  /* Main's view of the local server, read when a settings save reaches no
     server. A running server by default: the save failed for another reason. */
  serverDiagnostics: vi.fn(async () => ({ running: true, starting: false, lastError: null, lastErrorKind: null })),
  serverStart: vi.fn(async () => ({ running: true })),
  canRecoverDataStore: vi.fn(() => true),
  dataStoreStartFresh: vi.fn(async () => ({ ok: true, setAside: 'cowork.db.set-aside-20261217T101509Z' })),
  dataStoreUpgrade: vi.fn(async () => ({ running: true })),
  quitApp: vi.fn(async () => {}),
}));
// Mutable keycloak mock so a test can flip authenticated (standalone/localhost
// auto-finalize path). Hosted cloud never authenticates here → stays false.
const keycloakMock = vi.hoisted(() => ({ authenticated: false }));
// ENG-1533: the only analytics this screen emits is the provisioning-refusal
// fork. Mocked so the assertion is on the call, not on a network POST.
const analyticsMock = vi.hoisted(() => ({ trackKeyProvisioningRefused: vi.fn() }));
vi.mock('../../cowork/lib/analytics', () => analyticsMock);
vi.mock('../../platform/host', () => ({ host: hostMock }));
vi.mock('../../cowork/api', () => ({ BASE: '/api/v1', fetchRecommendedModels: vi.fn(async () => ({})) }));
vi.mock('../../lib/keycloak', () => ({ keycloak: keycloakMock }));
// Keep the REAL pure helpers (modelLinesFrom) — mock only the I/O functions —
// so the component test can't pass on a broken modelLinesFrom (no mock/real drift).
vi.mock('../../lib/syncSettings', async (importActual) => ({
  ...(await importActual()),
  syncSettingsToDb: vi.fn(async () => true),
  syncModelsToDb: vi.fn(async () => true),
}));

import OnboardingScreen from './OnboardingScreen';
// The syncSettings module is mocked above; grab the mocked syncToDb so a test
// can make it fail (simulating the server not being up yet during onboarding).
import { syncSettingsToDb } from '../../lib/syncSettings';

describe('OnboardingScreen — configured cloud instance (ENG-912)', () => {
  beforeEach(() => {
    hostMock.isWeb = true;
    hostMock.isElectron = false;
    hostMock.checkConfigured = vi.fn(async () => ({ configured: true, provider: 'minds_cloud' }));
    keycloakMock.authenticated = false;
    // syncModels fetches directly; keep it from throwing so the
    // auto-finalize path can reach 'success' rather than the error screen.
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({}) })));
  });

  it('web + config_ready:true → consent-only screen, no MindsHub key prompt', async () => {
    render(<OnboardingScreen onComplete={() => {}} />);
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Continue' })).toBeInTheDocument(),
    );
    // The key-entry prompt must NOT appear for an already-configured instance...
    expect(screen.queryByText('MindsHub API Key')).toBeNull();
    // ...but terms consent is still shown (never silently recorded).
    expect(screen.getByRole('button', { name: 'Terms of Service' })).toBeInTheDocument();
  });

  it('opens the terms over the screen and closes them with Back or Escape', async () => {
    render(<OnboardingScreen onComplete={() => {}} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Terms of Service' }));
    expect(screen.getByRole('dialog', { name: 'Terms of Service' })).toBeInTheDocument();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(await screen.findByRole('button', { name: 'Continue' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Privacy Policy' }));
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('Continue records consent + enters the app via onComplete', async () => {
    const onComplete = vi.fn();
    render(<OnboardingScreen onComplete={onComplete} />);
    const btn = await screen.findByRole('button', { name: 'Continue' });
    btn.click();
    expect(onComplete).toHaveBeenCalledTimes(1);
  });

  // ENG-2311 (AC2): the page a just-verified user lands on said nothing about
  // the desktop app, though the onboarding email sent minutes earlier makes
  // getting it step 1 of 5. Continue stays the primary action; this is an
  // offer next to it.
  it('welcome page offers the desktop app and opens the download page externally', async () => {
    hostMock.openExternal = vi.fn();
    render(<OnboardingScreen onComplete={() => {}} />);
    const link = await screen.findByRole('button', { name: 'Get the desktop app' });
    fireEvent.click(link);
    expect(hostMock.openExternal).toHaveBeenCalledWith(
      'https://mindshub.ai/download?os=auto&from=cowork-welcome',
    );
  });

  // ENG-4023: the mobile app cannot install the desktop app, so no offer.
  it('welcome page offers no desktop app inside the mobile app', async () => {
    hostMock.isMobileShell = true;
    try {
      render(<OnboardingScreen onComplete={() => {}} />);
      await screen.findByRole('button', { name: 'Continue' });
      expect(screen.queryByRole('button', { name: 'Get the desktop app' })).toBeNull();
    } finally {
      hostMock.isMobileShell = false;
    }
  });

  // ENG-2311 review: host.openExternal is window.open() on web, so two clicks
  // land two tabs on the download page. Guarded by elapsed time rather than by
  // a one-shot latch like Continue's finalizedRef: this screen stays mounted
  // after the click, so a latch would leave the link permanently dead for a
  // user who closed the tab and came back.
  it('double-clicking the desktop-app link opens one tab, not two', async () => {
    hostMock.openExternal = vi.fn();
    render(<OnboardingScreen onComplete={() => {}} />);
    const link = await screen.findByRole('button', { name: 'Get the desktop app' });
    // Two click events is what a browser dispatches for a double-click
    // (click, click, dblclick); React's onClick never sees the dblclick.
    fireEvent.click(link);
    fireEvent.click(link);
    expect(hostMock.openExternal).toHaveBeenCalledTimes(1);
  });

  // The other half of the guard: it must expire. Date.now is stubbed only
  // after the async find, so testing-library's own waitFor timers are unharmed.
  it('the desktop-app link still works on a later, deliberate second click', async () => {
    hostMock.openExternal = vi.fn();
    render(<OnboardingScreen onComplete={() => {}} />);
    const link = await screen.findByRole('button', { name: 'Get the desktop app' });
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(1_000_000);
    fireEvent.click(link);
    fireEvent.click(link);
    expect(hostMock.openExternal).toHaveBeenCalledTimes(1);
    nowSpy.mockReturnValue(1_000_000 + 5_000);
    fireEvent.click(link);
    expect(hostMock.openExternal).toHaveBeenCalledTimes(2);
    nowSpy.mockRestore();
  });

  it('web + config_ready:false → full provider flow (key prompt), no short-circuit', async () => {
    hostMock.checkConfigured = vi.fn(async () => ({ configured: false, provider: '' }));
    render(<OnboardingScreen onComplete={() => {}} />);
    await waitFor(() => expect(screen.getByText('MindsHub API Key')).toBeInTheDocument());
    expect(screen.queryByRole('button', { name: 'Continue' })).toBeNull();
  });

  // PR #445 review: the keycloak auto-finalize path (authenticated
  // standalone/localhost) must yield deterministically — never flash the
  // provider key form or the consent screen. Driven by state, not the ref.
  it('web + config_ready:true + keycloak authenticated → auto-finalizes, never shows the key form or consent screen', async () => {
    keycloakMock.authenticated = true;
    render(<OnboardingScreen onComplete={() => {}} />);
    // Auto-finalize completes → success screen.
    await waitFor(() => expect(screen.getByText(/You're all set/)).toBeInTheDocument());
    // The provider key form and the manual consent Continue never appeared.
    expect(screen.queryByText('MindsHub API Key')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Continue' })).toBeNull();
  });

  // The live cloud bug: hosted org deployments DO authenticate through Keycloak,
  // so the path above fired there and wrote admin-only provider keys. The 403 set
  // phase='error', which bypasses both branches below (each guarded
  // `phase !== 'error'`), trapping members on the key form on every reload.
  it('web + org_mode:true → consent-only, writes NOTHING (no org-setting 403 trap)', async () => {
    keycloakMock.authenticated = true;
    hostMock.checkConfigured = vi.fn(async () => ({
      configured: true,
      provider: 'minds_cloud',
      orgMode: true,
    }));
    // Module mocks persist across cases in this file, so the write assertions
    // below would otherwise see the previous test's auto-finalize call.
    syncSettingsToDb.mockClear();
    hostMock.saveSettings.mockClear();

    render(<OnboardingScreen onComplete={() => {}} />);

    // Assert the product name and the new body outright: a regex loose enough to
    // also match the old copy would pass whether or not this screen names itself.
    await waitFor(() => expect(screen.getByText('MindsHub Cowork')).toBeInTheDocument());
    expect(screen.getByText(/Give the agent a task/)).toBeInTheDocument();
    expect(screen.queryByText('MindsHub API Key')).toBeNull();
    // The org-classified write never happens — that 403 is what trapped members.
    expect(syncSettingsToDb).not.toHaveBeenCalled();
    expect(hostMock.saveSettings).not.toHaveBeenCalled();
  });
});

// ENG-917: desktop sign-up rides the same loopback PKCE flow as sign-in —
// the app must hear the flow complete (including after the email-verification
// pause) instead of firing an external link and going deaf.
describe('OnboardingScreen — desktop sign-up returns to the app (ENG-917)', () => {
  beforeEach(() => {
    hostMock.isWeb = false;
    hostMock.isElectron = true;
    hostMock.openExternal = vi.fn();
    hostMock.oauthCancel = vi.fn(async () => {});
    hostMock.checkInstall = vi.fn(async () => ({ antonInstalled: true, serverDepsReady: true }));
    hostMock.mindshubListOrgs = vi.fn(async () => ({ orgs: [], activeOrgId: null }));
    hostMock.mindshubLogin = vi.fn(async () => ({ ok: false, reason: 'unused in these tests' }));
    hostMock.mindshubFinalize = vi.fn(async () => ({ ok: true }));
    // Electron routes a pasted MindsHub key to main instead of writing it as an
    // env line, so `supported: true` is what these Electron-shell tests exercise.
    hostMock.mindshubSetUserKey = vi.fn(async () => ({ ok: true, supported: true }));
    keycloakMock.authenticated = false;
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({}) })));
  });

  const clickCreateAccount = async () => {
    render(<OnboardingScreen onComplete={() => {}} />);
    (await screen.findByRole('button', { name: /Create a free account/ })).click();
  };

  it('Create a free account drives the loopback signup flow, not a fire-and-forget link', async () => {
    let resolveSignup;
    hostMock.mindshubSignup = vi.fn(() => new Promise((r) => { resolveSignup = r; }));
    await clickCreateAccount();
    await waitFor(() => expect(hostMock.mindshubSignup).toHaveBeenCalledTimes(1));
    expect(hostMock.openExternal).not.toHaveBeenCalled();
    // The wait state sets the email-verification expectation and offers Cancel.
    expect(screen.getByText('Finish sign-up in your browser')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeInTheDocument();
    resolveSignup({ ok: false, reason: 'cancelled' }); // let the pending promise settle
  });

  it('Open it again restarts sign-up and stays on the wait screen when main cancels the first try', async () => {
    const pending = [];
    hostMock.mindshubSignup = vi.fn(() => new Promise((r) => { pending.push(r); }));
    await clickCreateAccount();
    fireEvent.click(await screen.findByRole('button', { name: 'Open it again' }));
    await waitFor(() => expect(hostMock.mindshubSignup).toHaveBeenCalledTimes(2));
    await act(async () => { pending[0]({ ok: false, reason: 'cancelled' }); });
    expect(screen.getByText('Finish sign-up in your browser')).toBeInTheDocument();
    await act(async () => { pending[1]({ ok: false, reason: 'cancelled' }); });
    expect(await screen.findByRole('button', { name: 'I already have an account' })).toBeEnabled();
  });

  it('completed signup finalizes like sign-in — no second sign-in required', async () => {
    hostMock.mindshubSignup = vi.fn(async () => ({ ok: true, access_token: 'kc-t' }));
    await clickCreateAccount();
    await waitFor(() => expect(hostMock.mindshubFinalize).toHaveBeenCalledTimes(1));
  });

  it('signup timeout degrades to a sign-in nudge, never an error', async () => {
    hostMock.mindshubSignup = vi.fn(async () => (
      { ok: false, reason: 'OAuth timed out — no callback received within 30 minutes.' }
    ));
    await clickCreateAccount();
    const nudge = await screen.findByText(/Verified your email\?/);
    // The nudge names the button the user can actually click.
    expect(nudge).toHaveTextContent('Verified your email? Choose I already have an account to finish.');
    expect(screen.getByRole('button', { name: 'I already have an account' })).toBeEnabled();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('a cancelled signup returns quietly to the idle sign-in screen', async () => {
    hostMock.mindshubSignup = vi.fn(async () => ({ ok: false, reason: 'cancelled' }));
    await clickCreateAccount();
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'I already have an account' })).toBeEnabled(),
    );
    expect(screen.queryByText('Finish sign-up in your browser')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

// ENG-922: on a fresh desktop install the cowork-server isn't up during
// onboarding, so the DB write fails and finalizeSettings DEFERS to the install
// screen. persistOnboarding returns before syncModels, and the post-install
// bulk .env re-sync excludes model keys (ENG-739) — so unless the chosen model
// is handed to onComplete for a one-time replay, a non-Anthropic BYOK user lands
// config-not-ready ("Select a model"). This locks the OnboardingScreen half of
// that wiring (the App-side replay is exercised by the manual clean-machine E2E).
describe('OnboardingScreen — BYOK setup-deferral hands the model up (ENG-922)', () => {
  beforeEach(() => {
    hostMock.isWeb = false;      // desktop
    hostMock.isElectron = true;
    keycloakMock.authenticated = false;
    hostMock.validateProvider = vi.fn(async () => ({ ok: true }));
    hostMock.saveSettings = vi.fn(async () => true);   // .env write succeeds (IPC, no server needed)
    hostMock.readSettings = vi.fn(async () => ({}));
    // The race: cowork-server not installed yet → DB sync fails AND checkInstall
    // reports not-ready → resolveFinalizeOutcome returns 'defer'.
    hostMock.checkInstall = vi.fn(async () => ({ antonInstalled: false, serverDepsReady: false }));
    syncSettingsToDb.mockResolvedValue(false);
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({}) })));
  });

  it('keeps a custom model when recommendations arrive after a provider switch', async () => {
    let finish;
    fetchRecommendedModels.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    render(<OnboardingScreen onComplete={() => {}} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Use your own API key' }));
    fireEvent.click(screen.getByRole('button', { name: 'OpenAI' }));
    fireEvent.change(screen.getByPlaceholderText('Enter model name...'), { target: { value: 'my-model' } });
    await act(async () => { finish({ recommendedModels: { openai: ['new-default'] } }); });
    expect(screen.getByDisplayValue('my-model')).toBeInTheDocument();
    expect(screen.getByRole('combobox')).toHaveTextContent('Custom');
  });

  it('holds the own-key form while the key is tested, and shows a rejection on it', async () => {
    let answer;
    hostMock.validateProvider = vi.fn(() => new Promise((r) => { answer = r; }));
    render(<OnboardingScreen onComplete={() => {}} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Use your own API key' }));
    fireEvent.click(screen.getByRole('button', { name: 'OpenAI' }));
    fireEvent.change(screen.getByPlaceholderText('Enter model name...'), { target: { value: 'gpt-x' } });
    fireEvent.change(screen.getByLabelText('OpenAI API key'), { target: { value: 'sk-bad' } });
    fireEvent.click(screen.getByRole('button', { name: 'Connect' }));
    const testingButton = await screen.findByRole('button', { name: 'Testing connection…' });
    expect(testingButton).toBeDisabled();
    expect(testingButton).toHaveAttribute('aria-busy', 'true');
    expect(screen.queryByRole('progressbar')).toBeNull();
    expect(screen.getByLabelText('OpenAI API key')).toBeDisabled();
    await act(async () => { answer({ ok: false, error: 'Invalid API key' }); });
    expect(screen.getByRole('alert')).toHaveTextContent('Invalid API key');
    expect(screen.getByRole('button', { name: 'Connect' })).toBeEnabled();
  });

  it('defers with a failed DB sync + uninstalled server → onComplete receives the chosen model lines', async () => {
    const onComplete = vi.fn();
    render(<OnboardingScreen onComplete={onComplete} />);

    // Electron start screen → drop into BYOK ("continue without an account").
    fireEvent.click(await screen.findByRole('button', { name: 'Use your own API key' }));
    // Custom (openai-compatible): free-text base URL + model — the exact
    // config-not-ready case (no server-side default model).
    fireEvent.click(await screen.findByRole('button', { name: 'Custom' }));
    fireEvent.change(screen.getByPlaceholderText('http://localhost:11434/v1'), {
      target: { value: 'http://localhost:11434/v1' },
    });
    fireEvent.change(screen.getByPlaceholderText('Enter model name...'), {
      target: { value: 'llama-3.3-70b' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Connect' }));

    await waitFor(() => expect(onComplete).toHaveBeenCalledTimes(1));
    // The just-chosen model is handed up for the post-install replay — never dropped.
    expect(onComplete).toHaveBeenCalledWith(
      expect.arrayContaining([
        'ANTON_PLANNING_MODEL=llama-3.3-70b',
        'ANTON_CODING_MODEL=llama-3.3-70b',
      ]),
    );
  });

  it('errors (does NOT defer) when the DB sync fails but the server IS installed', async () => {
    // Regression guard: a real DB failure against a ready server must still
    // surface the retryable error, not silently proceed.
    hostMock.checkInstall = vi.fn(async () => ({ antonInstalled: true, serverDepsReady: true }));
    const onComplete = vi.fn();
    render(<OnboardingScreen onComplete={onComplete} />);

    fireEvent.click(await screen.findByRole('button', { name: 'Use your own API key' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Custom' }));
    fireEvent.change(screen.getByPlaceholderText('http://localhost:11434/v1'), {
      target: { value: 'http://localhost:11434/v1' },
    });
    fireEvent.change(screen.getByPlaceholderText('Enter model name...'), {
      target: { value: 'llama-3.3-70b' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Connect' }));

    await waitFor(() => expect(screen.getByRole('alert')).toBeInTheDocument());
    expect(onComplete).not.toHaveBeenCalled();
  });
});

/* A settings save that reaches no server because the server did not start
   used to end on "Could not save your settings to the server", which names no
   cause. It now shows why the server did not start, and what can be done. */
describe('OnboardingScreen: the settings save after a server start that failed', () => {
  const READY = { antonInstalled: true, serverDepsReady: true };
  const SAVE_ERROR = 'Could not save your settings to the server. Please try again.';
  /* Main's diagnostics after a start that failed, as platform/host returns them. */
  const failedStart = (over = {}) => ({
    running: false,
    starting: false,
    port: 26866,
    lastError: 'The backend exited while starting up (code 1) after 2.0s.',
    lastErrorKind: 'exited',
    portHolderPid: null,
    lastExitCode: 1,
    lastStartAt: 1_800_000_000_000,
    recentLog: 'Traceback (most recent call last):',
    lastStopIntentional: false,
    dataStoreRefusal: null,
    dataStorePath: null,
    ...over,
  });
  const unstampedStore = (over = {}) => failedStart({
    lastError: 'The backend exited while starting up (code 3) after 0.4s. cowork-server: [data_store_unstamped] the store has no version record',
    lastErrorKind: 'data-store',
    lastExitCode: 3,
    dataStoreRefusal: 'data_store_unstamped',
    dataStorePath: '/Users/someone/.cowork/cowork.db',
    ...over,
  });

  beforeEach(() => {
    hostMock.isWeb = false;
    hostMock.isElectron = true;
    keycloakMock.authenticated = false;
    hostMock.validateProvider = vi.fn(async () => ({ ok: true }));
    hostMock.saveSettings = vi.fn(async () => true);
    hostMock.readSettings = vi.fn(async () => ({}));
    hostMock.checkInstall = vi.fn(async () => READY);
    hostMock.serverDiagnostics = vi.fn(async () => failedStart());
    hostMock.serverStart = vi.fn(async () => ({ running: true }));
    hostMock.canRecoverDataStore = vi.fn(() => true);
    hostMock.dataStoreStartFresh = vi.fn(async () => ({ ok: true, setAside: 'cowork.db.set-aside-20261217T101509Z' }));
    hostMock.dataStoreUpgrade = vi.fn(async () => ({ running: true }));
    syncSettingsToDb.mockReset().mockResolvedValue(false);
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({}) })));
  });

  /* Bring-your-own-key with a custom endpoint, up to the settings save. */
  async function connectCustomProvider() {
    fireEvent.click(await screen.findByRole('button', { name: 'Use your own API key' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Custom' }));
    fireEvent.change(screen.getByPlaceholderText('http://localhost:11434/v1'), {
      target: { value: 'http://localhost:11434/v1' },
    });
    fireEvent.change(screen.getByPlaceholderText('Enter model name...'), {
      target: { value: 'llama-3.3-70b' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Connect' }));
  }

  it('shows the start failure and the server\'s reason in place of the save error', async () => {
    const onComplete = vi.fn();
    render(<OnboardingScreen onComplete={onComplete} />);

    await connectCustomProvider();

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('The backend started and then exited before it finished booting.');
    expect(alert).toHaveTextContent('The backend exited while starting up (code 1) after 2.0s.');
    expect(screen.getByText('If it keeps failing, send this log to support.')).toBeInTheDocument();
    expect(screen.getByText('Traceback (most recent call last):')).toBeInTheDocument();
    expect(screen.queryByText(SAVE_ERROR)).toBeNull();
    expect(onComplete).not.toHaveBeenCalled();
  });

  it('keeps the save error when the server runs and refused the save', async () => {
    hostMock.serverDiagnostics = vi.fn(async () => failedStart({ running: true, lastError: null, lastErrorKind: null }));
    render(<OnboardingScreen onComplete={() => {}} />);

    await connectCustomProvider();

    expect(await screen.findByRole('alert')).toHaveTextContent(SAVE_ERROR);
    expect(screen.queryByTestId('start-failure-screen')).toBeNull();
  });

  it('keeps the save error when a start is still under way, or main cannot be asked', async () => {
    hostMock.serverDiagnostics = vi.fn(async () => failedStart({ starting: true }));
    const first = render(<OnboardingScreen onComplete={() => {}} />);
    await connectCustomProvider();
    expect(await screen.findByRole('alert')).toHaveTextContent(SAVE_ERROR);
    first.unmount();

    hostMock.serverDiagnostics = vi.fn(async () => { throw new Error('no bridge'); });
    render(<OnboardingScreen onComplete={() => {}} />);
    await connectCustomProvider();
    expect(await screen.findByRole('alert')).toHaveTextContent(SAVE_ERROR);
  });

  it('still defers to setup when the install is not ready, whatever the last start did', async () => {
    hostMock.checkInstall = vi.fn(async () => ({ antonInstalled: false, serverDepsReady: false }));
    const onComplete = vi.fn();
    render(<OnboardingScreen onComplete={onComplete} />);

    await connectCustomProvider();

    await waitFor(() => expect(onComplete).toHaveBeenCalledTimes(1));
    expect(screen.queryByTestId('start-failure-screen')).toBeNull();
  });

  it('does not ask main about the server when the save worked', async () => {
    syncSettingsToDb.mockResolvedValue(true);
    render(<OnboardingScreen onComplete={() => {}} />);

    await connectCustomProvider();

    await waitFor(() => expect(syncSettingsToDb).toHaveBeenCalled());
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Connect' })).toBeNull());
    expect(hostMock.serverDiagnostics).not.toHaveBeenCalled();
    expect(screen.queryByTestId('start-failure-screen')).toBeNull();
  });

  it('starts the backend from that page, then saves the same settings again', async () => {
    const onComplete = vi.fn();
    render(<OnboardingScreen onComplete={onComplete} />);
    await connectCustomProvider();
    const firstSave = (await waitFor(() => { expect(syncSettingsToDb).toHaveBeenCalledOnce(); return syncSettingsToDb.mock.calls[0][0]; }));
    syncSettingsToDb.mockResolvedValue(true);

    fireEvent.click(await screen.findByRole('button', { name: 'Start backend' }));

    await waitFor(() => expect(syncSettingsToDb).toHaveBeenCalledTimes(2));
    expect(hostMock.serverStart).toHaveBeenCalledOnce();
    expect(syncSettingsToDb.mock.calls[1][0]).toEqual(firstSave);
    await waitFor(() => expect(screen.queryByTestId('start-failure-screen')).toBeNull());
    expect(screen.queryByText(SAVE_ERROR)).toBeNull();
  });

  it('shows the new failure when the start from that page fails again', async () => {
    hostMock.serverStart = vi.fn(async () => ({ running: false, error: 'timed out' }));
    render(<OnboardingScreen onComplete={() => {}} />);
    await connectCustomProvider();
    await screen.findByRole('button', { name: 'Start backend' });
    hostMock.serverDiagnostics = vi.fn(async () => failedStart({ lastErrorKind: 'timeout', lastError: 'The backend did not answer within 180s.' }));

    fireEvent.click(screen.getByRole('button', { name: 'Start backend' }));

    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('The backend did not answer within 180s.'));
    expect(screen.getByRole('alert')).toHaveTextContent('The backend was still starting when the app stopped waiting.');
    expect(syncSettingsToDb).toHaveBeenCalledOnce();
    expect(screen.getByRole('button', { name: 'Start backend' })).toBeEnabled();
  });

  it('keeps the failure on screen when main cannot be asked again', async () => {
    hostMock.serverStart = vi.fn(async () => ({ running: false, error: 'timed out' }));
    render(<OnboardingScreen onComplete={() => {}} />);
    await connectCustomProvider();
    await screen.findByRole('button', { name: 'Start backend' });
    hostMock.serverDiagnostics = vi.fn(async () => { throw new Error('no bridge'); });

    fireEvent.click(screen.getByRole('button', { name: 'Start backend' }));

    await waitFor(() => expect(hostMock.serverDiagnostics).toHaveBeenCalledOnce());
    await waitFor(() => expect(screen.getByRole('button', { name: 'Start backend' })).toBeEnabled());
    expect(screen.getByRole('alert')).toHaveTextContent('The backend exited while starting up (code 1) after 2.0s.');
  });

  it('goes back to the form it came from', async () => {
    render(<OnboardingScreen onComplete={() => {}} />);
    await connectCustomProvider();

    fireEvent.click(await screen.findByRole('button', { name: 'Back to sign in' }));

    expect(await screen.findByRole('button', { name: 'Connect' })).toBeInTheDocument();
    expect(screen.queryByTestId('start-failure-screen')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  describe('when the backend would not open its local data', () => {
    beforeEach(() => { hostMock.serverDiagnostics = vi.fn(async () => unstampedStore()); });

    it('says so, with the reason, the data file and the actions, and no Start button', async () => {
      render(<OnboardingScreen onComplete={() => {}} />);

      await connectCustomProvider();

      const alert = await screen.findByRole('alert');
      expect(alert).toHaveTextContent("Cowork couldn't open your local data.");
      expect(alert).toHaveTextContent('cowork-server: [data_store_unstamped] the store has no version record');
      expect(screen.getByText(/has no version record, so Cowork can't tell which updates it needs/)).toBeInTheDocument();
      expect(screen.getByText('/Users/someone/.cowork/cowork.db')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Back up and start fresh' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Upgrade this data' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Quit' })).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Start backend' })).toBeNull();
      expect(screen.queryByText(SAVE_ERROR)).toBeNull();
    });

    it('saves the settings again once "Back up and start fresh" brought a server up', async () => {
      render(<OnboardingScreen onComplete={() => {}} />);
      await connectCustomProvider();
      const startFresh = await screen.findByRole('button', { name: 'Back up and start fresh' });
      syncSettingsToDb.mockResolvedValue(true);

      fireEvent.click(startFresh);

      await waitFor(() => expect(syncSettingsToDb).toHaveBeenCalledTimes(2));
      expect(hostMock.dataStoreStartFresh).toHaveBeenCalledOnce();
      expect(hostMock.serverStart).not.toHaveBeenCalled();
      await waitFor(() => expect(screen.queryByTestId('start-failure-screen')).toBeNull());
    });

    it('offers no upgrade once a failed upgrade left a store whose update failed', async () => {
      hostMock.dataStoreUpgrade = vi.fn(async () => ({ running: false, error: 'cowork-server: [data_store_migration_failed] the update failed' }));
      render(<OnboardingScreen onComplete={() => {}} />);
      await connectCustomProvider();
      const upgrade = await screen.findByRole('button', { name: 'Upgrade this data' });
      hostMock.serverDiagnostics = vi.fn(async () => unstampedStore({
        lastError: 'The backend exited while starting up (code 3) after 0.9s. cowork-server: [data_store_migration_failed] the update failed',
        dataStoreRefusal: 'data_store_migration_failed',
      }));

      fireEvent.click(upgrade);

      await waitFor(() => expect(screen.queryByRole('button', { name: 'Upgrade this data' })).toBeNull());
      expect(screen.getByText("The upgrade didn't finish, and the backend didn't start.")).toBeInTheDocument();
      expect(screen.getByText(/An update of the data on this computer failed, and Cowork undid it/)).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Back up and start fresh' })).toBeEnabled();
      expect(syncSettingsToDb).toHaveBeenCalledOnce();
    });

    it('shows the reason and the data file, and no button, on a shell without the actions', async () => {
      hostMock.canRecoverDataStore = vi.fn(() => false);
      render(<OnboardingScreen onComplete={() => {}} />);

      await connectCustomProvider();

      expect(await screen.findByRole('alert')).toHaveTextContent("Cowork couldn't open your local data.");
      expect(screen.getByText('/Users/someone/.cowork/cowork.db')).toBeInTheDocument();
      expect(screen.getByText(/Install the latest Cowork app/)).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Back up and start fresh' })).toBeNull();
      expect(screen.queryByRole('button', { name: 'Quit' })).toBeNull();
    });
  });
});
// ENG-1533: on first run a provisioning refusal does NOT show a paywall — it
// offers BYOK. That is why the refusal is its own event carrying an `outcome`,
// rather than a `billing_opened` trigger: on the commonest path there is no
// billing open to record.
describe('OnboardingScreen — a refused key routes to BYOK and is counted (ENG-1533)', () => {
  beforeEach(() => {
    hostMock.isWeb = false;
    hostMock.isElectron = true;
    hostMock.openExternal = vi.fn();
    hostMock.saveSettings = vi.fn(async () => true);
    hostMock.checkInstall = vi.fn(async () => ({ antonInstalled: true, serverDepsReady: true }));
    hostMock.mindshubSignup = vi.fn(async () => ({ ok: true, access_token: 'kc-t' }));
    hostMock.mindshubListOrgs = vi.fn(async () => ({ orgs: [], activeOrgId: null }));
    keycloakMock.authenticated = false;
    analyticsMock.trackKeyProvisioningRefused.mockClear();
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({}) })));
  });

  it('records outcome=byok_offered when MindsHub declines to mint a key', async () => {
    hostMock.mindshubFinalize = vi.fn(async () => ({ ok: false, upgradeRequired: true }));
    render(<OnboardingScreen onComplete={() => {}} />);
    (await screen.findByRole('button', { name: /Create a free account/ })).click();

    await waitFor(() =>
      expect(analyticsMock.trackKeyProvisioningRefused).toHaveBeenCalledWith('byok_offered'),
    );
    // The consent write is the BYOK route's first step — proof the outcome name
    // matches what the handler actually did.
    expect(hostMock.saveSettings).toHaveBeenCalledWith('ANTON_TERMS_CONSENT=true');
  });

  it('records nothing when the key is provisioned normally', async () => {
    hostMock.mindshubFinalize = vi.fn(async () => ({ ok: true }));
    render(<OnboardingScreen onComplete={() => {}} />);
    (await screen.findByRole('button', { name: /Create a free account/ })).click();

    await waitFor(() => expect(hostMock.mindshubFinalize).toHaveBeenCalledTimes(1));
    expect(analyticsMock.trackKeyProvisioningRefused).not.toHaveBeenCalled();
  });
});

// The MindsHub path used to probe twice: once on the free model (server-side),
// then again on the recommended *paid* model. An empty wallet denies the paid
// one, and that denial was read as a broken key, so a brand-new user was sent to
// bring-your-own-key holding a MindsHub key that worked. The second probe told us
// nothing the first had not, so the fix is that it is gone.
describe('OnboardingScreen — the MindsHub path probes once, on the free model', () => {
  beforeEach(() => {
    hostMock.isWeb = true;
    hostMock.isElectron = false;
    hostMock.checkConfigured = vi.fn(async () => ({ configured: false, provider: '' }));
    hostMock.validateProvider = vi.fn(async () => ({ ok: true }));
    hostMock.saveSettings = vi.fn(async () => true);
    hostMock.readSettings = vi.fn(async () => ({}));
    keycloakMock.authenticated = false;
    syncSettingsToDb.mockResolvedValue(true);
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({}) })));
  });

  const connectWithMindsKey = async (onComplete = () => {}) => {
    render(<OnboardingScreen onComplete={onComplete} />);
    await waitFor(() => expect(screen.getByText('MindsHub API Key')).toBeInTheDocument());
    fireEvent.change(screen.getByPlaceholderText('mdb_...'), {
      target: { value: 'mdb_test_key' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Connect' }));
  };

  it('sends exactly one probe, and never names a model', async () => {
    await connectWithMindsKey();

    // The count is the assertion that matters, and it is checked only after the
    // flow has settled on the success screen: the old code reached 2, but it
    // passes through 1 on the way, so a waitFor on the count alone would go
    // green against the very code this replaces.
    await waitFor(() => expect(screen.getByText(/You're all set/)).toBeInTheDocument());
    expect(hostMock.validateProvider).toHaveBeenCalledTimes(1);
    // Every call, not just the first. The paid model rode the *second* probe, so
    // asserting the first one carried no model would have passed before too.
    for (const [provider, key, , model] of hostMock.validateProvider.mock.calls) {
      expect(provider).toBe('minds');
      expect(key).toBe('mdb_test_key');
      expect(model).toBeUndefined();
    }
  });

  it('commits minds-cloud as the provider for both roles', async () => {
    // The finalize lines were rewritten by the same diff and nothing else reads
    // them back. Dropping either one leaves onboarding "successful" with the app
    // pointed at no provider.
    await connectWithMindsKey();

    await waitFor(() => expect(hostMock.saveSettings).toHaveBeenCalled());
    const written = hostMock.saveSettings.mock.calls.map(([c]) => c).join('\n');
    expect(written).toContain('ANTON_PLANNING_PROVIDER=minds-cloud');
    expect(written).toContain('ANTON_CODING_PROVIDER=minds-cloud');
  });

  it('hands a pasted MindsHub key to main and writes it nowhere', async () => {
    // The key the user typed must reach the keychain by IPC and leave no env
    // line behind — a line here is a long-lived bearer back on disk, which is
    // the whole defect this path was changed to remove.
    await connectWithMindsKey();

    await waitFor(() => expect(hostMock.saveSettings).toHaveBeenCalled());
    expect(hostMock.mindshubSetUserKey).toHaveBeenCalledWith('mdb_test_key');
    const written = hostMock.saveSettings.mock.calls.map(([c]) => c).join('\n');
    expect(written).not.toContain('ANTON_MINDS_API_KEY');
    expect(written).not.toContain('mdb_test_key');
  });

  it('a wallet-denied paid model can no longer route onboarding to BYOK', async () => {
    // What a $0 wallet used to answer on the second probe. With one probe left,
    // there is no call for this to fail, so the BYOK step must not appear.
    hostMock.validateProvider = vi.fn(async (provider) =>
      provider === 'minds'
        ? { ok: true }
        : { ok: false, error: 'HTTP 402: wallet balance is empty' },
    );
    await connectWithMindsKey();

    // Settle on the success screen first. Waiting on the call count would resolve
    // the moment it hit 1, which the two-probe version also does.
    await waitFor(() => expect(screen.getByText(/You're all set/)).toBeInTheDocument());
    expect(hostMock.validateProvider).toHaveBeenCalledTimes(1);
    expect(screen.queryByText('Anthropic')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('an invalid key still stops onboarding with the error surfaced', async () => {
    // The remaining probe keeps its job: a key that does not work must not pass.
    hostMock.validateProvider = vi.fn(async () => ({ ok: false, error: 'Invalid API key' }));
    await connectWithMindsKey();

    await waitFor(() => expect(screen.getByRole('alert')).toBeInTheDocument());
    expect(screen.getByText(/Invalid API key/)).toBeInTheDocument();
  });
});

// ── Which organization the key is minted in ───────────────────────
//
// An API key belongs to whatever organization the token names when it is
// minted, and nothing used to influence that in the user's favour: a Beta Labs
// employee whose console tab happened to have Personal active got a key their
// company could neither pay for nor revoke. Ranking fixes the common case in
// the main process; this screen covers the one it cannot answer on its own,
// which is an account belonging to two company organizations.
describe('OnboardingScreen — choosing an organization at sign-in', () => {
  const ACME = { id: 'org-acme', name: 'acme.example', displayName: 'acme.example', isPersonal: false };
  const BETA = { id: 'org-beta', name: 'beta.example', displayName: 'Beta Labs', isPersonal: false };
  const PERSONAL = {
    id: 'org-personal',
    name: 'personal_user-1',
    displayName: "hazem@example.com's organization",
    isPersonal: true,
  };

  beforeEach(() => {
    hostMock.isWeb = false;
    hostMock.isElectron = true;
    hostMock.openExternal = vi.fn();
    hostMock.saveSettings = vi.fn(async () => true);
    hostMock.checkInstall = vi.fn(async () => ({ antonInstalled: true, serverDepsReady: true }));
    hostMock.mindshubLogin = vi.fn(async () => ({ ok: true, access_token: 'kc-t' }));
    hostMock.mindshubFinalize = vi.fn(async () => ({ ok: true, apiKey: 'mdb_t', organization: ACME }));
    // The default is a shell that can carry the pick; the old-shell case has
    // its own test below.
    hostMock.canPickOrganization = vi.fn(() => true);
    keycloakMock.authenticated = false;
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({}) })));
  });

  const signIn = async () => {
    render(<OnboardingScreen onComplete={() => {}} />);
    (await screen.findByRole('button', { name: 'I already have an account' })).click();
  };

  it('asks nothing of a personal-only account, and mints straight away', async () => {
    // The path every existing user is on. It has to look exactly as it did.
    hostMock.mindshubListOrgs = vi.fn(async () => ({ orgs: [PERSONAL], activeOrgId: PERSONAL.id }));
    await signIn();
    await waitFor(() => expect(hostMock.mindshubFinalize).toHaveBeenCalledTimes(1));
    // No organization and no claim that anybody chose one: main stays free to
    // rank, and to move the session to one that can pay (ENG-2199).
    expect(hostMock.mindshubFinalize).toHaveBeenCalledWith(undefined, undefined);
    expect(screen.queryByText('Choose an organization')).toBeNull();
  });

  it('asks nothing when there is one company organization to rank ahead', async () => {
    // Ranking already has the answer, and a picker with one real option is a
    // question that reads as a decision the person has to make.
    hostMock.mindshubListOrgs = vi.fn(async () => ({ orgs: [ACME, PERSONAL], activeOrgId: PERSONAL.id }));
    await signIn();
    await waitFor(() => expect(hostMock.mindshubFinalize).toHaveBeenCalledTimes(1));
    expect(screen.queryByText('Choose an organization')).toBeNull();
  });

  it('offers a pick for two company organizations, defaulting to the first', async () => {
    hostMock.mindshubListOrgs = vi.fn(async () => ({ orgs: [ACME, BETA, PERSONAL], activeOrgId: PERSONAL.id }));
    await signIn();
    await screen.findByText('Choose an organization');
    // Nothing is minted until the person answers.
    expect(hostMock.mindshubFinalize).not.toHaveBeenCalled();
    // The default is the first company organization, which is the answer the
    // ranking would have reached on its own.
    expect(screen.getByRole('radio', { name: /acme\.example/ })).toBeChecked();
    // The personal organization is offered too: someone may deliberately want it.
    // Listed as `Personal`, not as auth's generated `<email>'s organization` —
    // the picker names it the same way the account menu does (ENG-2109).
    expect(screen.getByRole('radio', { name: new RegExp(PERSONAL_ORG_LABEL) })).toBeInTheDocument();
  });

  it('does not offer a pick a shell older than ENG-2199 cannot honour', async () => {
    // Renderer bundles update over the air while `src/main/**` waits for an
    // installer, so a new renderer against an old shell is routine. That shell
    // drops `chosenByUser` and its entitlement fallback overrides the answer,
    // so showing the picker would promise something it cannot keep. Those
    // installs get the ranking, exactly as before the picker existed.
    hostMock.canPickOrganization = vi.fn(() => false);
    hostMock.mindshubListOrgs = vi.fn(async () => ({ orgs: [ACME, BETA, PERSONAL], activeOrgId: PERSONAL.id }));
    await signIn();
    await waitFor(() => expect(hostMock.mindshubFinalize).toHaveBeenCalledTimes(1));
    expect(screen.queryByText('Choose an organization')).toBeNull();
    // And it does not quietly send a pick the shell would ignore.
    expect(hostMock.mindshubFinalize.mock.calls[0][0]).toBeUndefined();
  });

  it('mints in the organization that was picked', async () => {
    hostMock.mindshubListOrgs = vi.fn(async () => ({ orgs: [ACME, BETA, PERSONAL], activeOrgId: PERSONAL.id }));
    hostMock.mindshubFinalize = vi.fn(async () => ({ ok: true, apiKey: 'mdb_t', organization: BETA }));
    await signIn();
    await screen.findByText('Choose an organization');
    fireEvent.click(screen.getByRole('radio', { name: /Beta Labs/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    // The second argument is the whole point: it is what tells main a person
    // answered, and main refuses to move the session off an organization
    // carrying it. Sending the id alone is what shipped the bug (ENG-2199).
    await waitFor(() => expect(hostMock.mindshubFinalize).toHaveBeenCalledWith(BETA.id, true));
  });

  it('does not claim a person chose the organization when nobody was asked', async () => {
    // A picker that never rendered cannot have been answered. Marking this call
    // as chosen would pin every single-organization install to whatever the
    // ranking happened to reach, and silence the fallback for all of them.
    hostMock.mindshubListOrgs = vi.fn(async () => ({ orgs: [ACME, PERSONAL], activeOrgId: PERSONAL.id }));
    await signIn();
    await waitFor(() => expect(hostMock.mindshubFinalize).toHaveBeenCalledTimes(1));
    expect(hostMock.mindshubFinalize.mock.calls[0][1]).toBeFalsy();
  });

  it('names the organization the key actually landed in', async () => {
    // Not the one it asked for: the entitlement and personal-organization
    // fallbacks in main can still move it, and saying the wrong name is how
    // someone believes their usage is billed somewhere it is not.
    hostMock.mindshubListOrgs = vi.fn(async () => ({ orgs: [ACME, PERSONAL], activeOrgId: PERSONAL.id }));
    hostMock.mindshubFinalize = vi.fn(async () => ({ ok: true, apiKey: 'mdb_t', organization: PERSONAL }));
    await signIn();
    await waitFor(() => expect(screen.getByText(/Working in/)).toBeInTheDocument());
    // `Personal` rather than auth's generated label, same rule as everywhere
    // else the product names an organization (ENG-2109). The assertion that
    // matters is unchanged: it names the organization the key LANDED in.
    expect(screen.getByText(PERSONAL_ORG_LABEL)).toBeInTheDocument();
  });

  it('says nothing about an organization when the mint did not report one', async () => {
    hostMock.mindshubListOrgs = vi.fn(async () => ({ orgs: [], activeOrgId: null }));
    hostMock.mindshubFinalize = vi.fn(async () => ({ ok: true, apiKey: 'mdb_t' }));
    await signIn();
    await waitFor(() => expect(hostMock.mindshubFinalize).toHaveBeenCalled());
    expect(screen.queryByText(/Working in/)).toBeNull();
  });
});

// Memory prefs are changed in Settings and live only in the DB, so a sign-in
// that writes them resets the user's choice. The server supplies the defaults.
describe('OnboardingScreen — signing in leaves memory settings alone', () => {
  const STALE_ENV = { ANTON_MEMORY_MODE: 'autopilot', ANTON_EPISODIC_MEMORY: 'true' };

  beforeEach(() => {
    hostMock.isWeb = false;
    hostMock.isElectron = true;
    hostMock.openExternal = vi.fn();
    hostMock.saveSettings = vi.fn(async () => true);
    hostMock.readSettings = vi.fn(async () => ({ ...STALE_ENV }));
    hostMock.validateProvider = vi.fn(async () => ({ ok: true }));
    hostMock.checkInstall = vi.fn(async () => ({ antonInstalled: true, serverDepsReady: true }));
    hostMock.mindshubSignup = vi.fn(async () => ({ ok: true, access_token: 'kc-t' }));
    hostMock.mindshubListOrgs = vi.fn(async () => ({ orgs: [], activeOrgId: null }));
    hostMock.mindshubSetUserKey = vi.fn(async () => ({ ok: true, supported: true }));
    keycloakMock.authenticated = false;
    syncSettingsToDb.mockClear();
    syncSettingsToDb.mockResolvedValue(true);
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({}) })));
  });

  const everyWrittenLine = () => [
    ...hostMock.saveSettings.mock.calls.flatMap(([content]) => content.split('\n')),
    ...syncSettingsToDb.mock.calls.flatMap(([lines]) => lines),
  ];

  const expectNoMemoryWrite = () => {
    const lines = everyWrittenLine();
    expect(lines.some((l) => l.startsWith('ANTON_MEMORY_MODE='))).toBe(false);
    expect(lines.some((l) => l.startsWith('ANTON_EPISODIC_MEMORY='))).toBe(false);
  };

  it('MindsHub sign-in writes neither memory key', async () => {
    hostMock.mindshubFinalize = vi.fn(async () => ({ ok: true }));
    render(<OnboardingScreen onComplete={() => {}} />);
    (await screen.findByRole('button', { name: /Create a free account/ })).click();

    await waitFor(() => expect(syncSettingsToDb).toHaveBeenCalled());
    expect(everyWrittenLine()).toContain('ANTON_PLANNING_PROVIDER=minds-cloud');
    expectNoMemoryWrite();
  });

  it('a pasted MindsHub key writes neither memory key', async () => {
    hostMock.isWeb = true;
    hostMock.isElectron = false;
    hostMock.checkConfigured = vi.fn(async () => ({ configured: false, provider: '' }));
    render(<OnboardingScreen onComplete={() => {}} />);
    await waitFor(() => expect(screen.getByText('MindsHub API Key')).toBeInTheDocument());
    fireEvent.change(screen.getByPlaceholderText('mdb_...'), { target: { value: 'mdb_test_key' } });
    fireEvent.click(screen.getByRole('button', { name: 'Connect' }));

    await waitFor(() => expect(syncSettingsToDb).toHaveBeenCalled());
    expect(everyWrittenLine()).toContain('ANTON_PLANNING_PROVIDER=minds-cloud');
    expectNoMemoryWrite();
  });

  it('bring-your-own-key after a refused key leaves the stale .env memory keys out of its payload', async () => {
    hostMock.mindshubFinalize = vi.fn(async () => ({ ok: false, upgradeRequired: true }));
    render(<OnboardingScreen onComplete={() => {}} />);
    (await screen.findByRole('button', { name: /Create a free account/ })).click();

    fireEvent.click(await screen.findByRole('button', { name: 'Custom' }));
    fireEvent.change(screen.getByPlaceholderText('http://localhost:11434/v1'), {
      target: { value: 'http://localhost:11434/v1' },
    });
    fireEvent.change(screen.getByPlaceholderText('Enter model name...'), { target: { value: 'llama3' } });
    fireEvent.click(screen.getByRole('button', { name: 'Connect' }));

    await waitFor(() => expect(syncSettingsToDb).toHaveBeenCalled());
    expect(everyWrittenLine()).toContain('ANTON_PLANNING_PROVIDER=openai-compatible');
    expectNoMemoryWrite();
  });
});
