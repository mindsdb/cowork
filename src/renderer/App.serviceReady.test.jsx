import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

const mocks = vi.hoisted(() => ({
  checkConfigured: vi.fn(),
  readSettings: vi.fn(),
  saveSettings: vi.fn(),
  setOrgMode: vi.fn(),
  setLiveApps: vi.fn(),
  setDraftLinks: vi.fn(),
  setArtifactWebsites: vi.fn(),
  setDocsEnabled: vi.fn(),
  syncSettingsToDb: vi.fn(),
  onboarding: vi.fn(() => <div>Provider onboarding</div>),
  factoryStartState: vi.fn(async () => null),
}));

vi.mock('./lib/deployment', () => ({ PLATFORM_UI: false }));
vi.mock('./platform/host', () => ({ host: {
  isWeb: true,
  isMac: () => false,
  hasWindowButtonOverlay: () => false,
  checkConfigured: mocks.checkConfigured,
  readSettings: mocks.readSettings,
  saveSettings: mocks.saveSettings,
  getShellSupport: async () => null,
  watchUpdateState: () => () => {},
  accountOwnershipPending: async () => null,
  factoryStart: { getState: mocks.factoryStartState, onStateChange: () => () => {}, showServerLog: async () => {}, quit: async () => {} },
} }));
vi.mock('./lib/orgMode', () => ({ setOrgMode: mocks.setOrgMode }));
/* A spy, not the real store: the store starts false, so reading it can't tell a stored false from no call at all. */
vi.mock('./lib/liveApps', () => ({ setLiveApps: mocks.setLiveApps }));
// A spy, not the real store: the store starts false, so reading it can't tell
// a stored false from no call at all.
vi.mock('./lib/draftLinks', () => ({ setDraftLinks: mocks.setDraftLinks }));
// A spy, not the real store, for the same reason as the draft-links flag.
vi.mock('./lib/artifactWebsites', () => ({ setArtifactWebsites: mocks.setArtifactWebsites }));
// A spy for the store (it starts true, so reading it can't tell a stored true
// from no call); the real resolveDocsEnabled, so the default rule is under test.
vi.mock('./lib/docsEnabled', async (importOriginal) => ({
  ...(await importOriginal()),
  setDocsEnabled: mocks.setDocsEnabled,
}));
vi.mock('./lib/syncSettings', () => ({
  syncSettingsToDb: mocks.syncSettingsToDb,
  syncModelsToDbWithRetry: vi.fn(),
}));
vi.mock('./lib/keycloak', () => { throw new Error('Service readiness must not read platform registration'); });
vi.mock('./cowork/lib/analytics', () => ({
  trackBootScreenResolved: vi.fn(),
  trackShellUpdatePhase: vi.fn(),
  drainUpdateJournal: vi.fn(),
}));
vi.mock('./pages/arcade/OnboardingScreen', () => ({ default: mocks.onboarding }));
vi.mock('./pages/arcade/SetupScreen', () => ({ default: () => <div>Installer</div> }));
vi.mock('./CoworkApp', () => ({ default: () => <div>Workspace ready</div> }));
vi.mock('./RestartConfirmHost', () => ({ default: () => null }));
vi.mock('./QuitConfirmHost', () => ({ default: () => null }));
vi.mock('./cowork/components/AccountOwnershipModal', () => ({ default: () => null }));
vi.mock('./WelcomeLoading', () => ({
  WelcomeLoading: () => <div>Loading</div>,
  applyArcadePreset: vi.fn(),
}));
vi.mock('./cowork/components/ui/OrbitMorph', () => ({ default: () => null }));

import App from './App';

function expectNoProviderSetup() {
  expect(mocks.onboarding).not.toHaveBeenCalled();
  expect(mocks.readSettings).not.toHaveBeenCalled();
  expect(mocks.saveSettings).not.toHaveBeenCalled();
  expect(mocks.syncSettingsToDb).not.toHaveBeenCalled();
  expect(localStorage.getItem('anton.termsConsent')).toBeNull();
  expect(screen.queryByText('Installer')).not.toBeInTheDocument();
  expect(document.querySelectorAll('a, input[type=password]')).toHaveLength(0);
}

describe('service readiness', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    mocks.checkConfigured.mockReset();
  });

  it.each([false, true])('opens a configured service without provider or consent setup (org=%s)', async (orgMode) => {
    mocks.checkConfigured.mockResolvedValue({ configured: true, orgMode });
    render(<App />);
    expect(await screen.findByText('Workspace ready')).toBeInTheDocument();
    expect(mocks.setOrgMode).toHaveBeenCalledWith(orgMode);
    expectNoProviderSetup();
  });

  it('offers a retry after a failed health read and enters when the service recovers', async () => {
    mocks.checkConfigured.mockRejectedValueOnce(new Error('Restarting'))
      .mockResolvedValue({ configured: true, orgMode: false });
    render(<App />);
    expect(await screen.findByRole('heading')).toHaveTextContent('The service is unavailable');
    expect(mocks.setOrgMode).toHaveBeenCalledWith(true);
    expectNoProviderSetup();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('Workspace ready')).toBeInTheDocument();
    expect(mocks.setOrgMode).toHaveBeenLastCalledWith(false);
    expectNoProviderSetup();
  });

  /* App.tsx mounts the factory start screens over every page. */
  it('shows the factory start failure desktop main published', async () => {
    mocks.checkConfigured.mockResolvedValue({ configured: true, orgMode: false });
    mocks.factoryStartState.mockResolvedValueOnce({ kind: 'newer-commit' });
    render(<App />);
    expect(await screen.findByRole('dialog', { name: 'This data is from a newer factory-m0 commit' })).toBeInTheDocument();
  });

  it('keeps an unconfigured service retryable without saving defaults', async () => {
    mocks.checkConfigured.mockResolvedValue({ configured: false, orgMode: false });
    render(<App />);
    expect(await screen.findByRole('heading')).toHaveTextContent('The service is not configured yet');
    expect(screen.getByText(/Ask your administrator/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(mocks.checkConfigured).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Try again' })).toBeEnabled());
    expectNoProviderSetup();
    mocks.checkConfigured.mockResolvedValue({ configured: true, orgMode: false });
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('Workspace ready')).toBeInTheDocument();
    expectNoProviderSetup();
  });

  /*
   * Builds without the platform UI boot through this path, and every
   * deployment that runs live apps builds that way, so the live-apps flag from
   * /health has to reach the store here, not only in resolveBootTarget.
   */
  describe('the live-apps flag', () => {
    it.each([
      ['true', { liveApps: true }, true],
      ['absent', {}, false],
    ])('stores what /health reported when the flag is %s', async (_label, flag, stored) => {
      mocks.checkConfigured.mockResolvedValue({ configured: true, orgMode: false, ...flag });
      render(<App />);
      expect(await screen.findByText('Workspace ready')).toBeInTheDocument();
      expect(mocks.setLiveApps).toHaveBeenLastCalledWith(stored);
    });

    it('reads off when /health fails, and on once Try again reaches a server that runs live apps', async () => {
      mocks.checkConfigured.mockRejectedValueOnce(new Error('Restarting'))
        .mockResolvedValue({ configured: true, orgMode: false, liveApps: true });
      render(<App />);
      expect(await screen.findByRole('heading')).toHaveTextContent('The service is unavailable');
      expect(mocks.setLiveApps).toHaveBeenLastCalledWith(false);
      fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
      expect(await screen.findByText('Workspace ready')).toBeInTheDocument();
      expect(mocks.setLiveApps).toHaveBeenLastCalledWith(true);
    });
  });

  /*
   * Builds without the platform UI (the Python-served image) boot through this
   * path, so the draft-links flag from /health has to reach the store here
   * too, not only in resolveBootTarget.
   */
  describe('the draft-links flag', () => {
    it.each([
      ['true', { draftLinks: true }, true],
      ['absent', {}, false],
    ])('stores what /health reported when the flag is %s', async (_label, flag, stored) => {
      mocks.checkConfigured.mockResolvedValue({ configured: true, orgMode: true, ...flag });
      render(<App />);
      expect(await screen.findByText('Workspace ready')).toBeInTheDocument();
      expect(mocks.setDraftLinks).toHaveBeenLastCalledWith(stored);
    });

    it('reads off when /health fails, and on once Try again reaches a server that issues draft links', async () => {
      mocks.checkConfigured.mockRejectedValueOnce(new Error('Restarting'))
        .mockResolvedValue({ configured: true, orgMode: true, draftLinks: true });
      render(<App />);
      expect(await screen.findByRole('heading')).toHaveTextContent('The service is unavailable');
      expect(mocks.setDraftLinks).toHaveBeenLastCalledWith(false);
      fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
      expect(await screen.findByText('Workspace ready')).toBeInTheDocument();
      expect(mocks.setDraftLinks).toHaveBeenLastCalledWith(true);
    });
  });

  /*
   * Builds without the platform UI boot through this path too. A server older
   * than docs_enabled reports nothing: on outside org mode, off in org mode.
   */
  describe('the docs flag', () => {
    it.each([
      ['on as reported', { orgMode: true, docsEnabled: true }, true],
      ['off as reported', { orgMode: false, docsEnabled: false }, false],
      ['off from an old server in org mode', { orgMode: true }, false],
      ['on from an old server outside org mode', { orgMode: false }, true],
    ])('stores %s', async (_label, health, stored) => {
      mocks.checkConfigured.mockResolvedValue({ configured: true, ...health });
      render(<App />);
      expect(await screen.findByText('Workspace ready')).toBeInTheDocument();
      expect(mocks.setDocsEnabled).toHaveBeenLastCalledWith(stored);
    });

    it('reads off when /health fails in the web build, and what the server says on Try again', async () => {
      mocks.checkConfigured.mockRejectedValueOnce(new Error('Restarting'))
        .mockResolvedValue({ configured: true, orgMode: true, docsEnabled: true });
      render(<App />);
      expect(await screen.findByRole('heading')).toHaveTextContent('The service is unavailable');
      expect(mocks.setDocsEnabled).toHaveBeenLastCalledWith(false);
      fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
      expect(await screen.findByText('Workspace ready')).toBeInTheDocument();
      expect(mocks.setDocsEnabled).toHaveBeenLastCalledWith(true);
    });
  });
});

describe('service readiness stores the public-websites flag', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    mocks.checkConfigured.mockReset();
  });

  it.each([
    ['true', { artifactWebsites: true }, true],
    ['absent', {}, false],
  ])('stores what /health reported when the flag is %s', async (_label, flag, stored) => {
    mocks.checkConfigured.mockResolvedValue({ configured: true, orgMode: true, ...flag });
    render(<App />);
    expect(await screen.findByText('Workspace ready')).toBeInTheDocument();
    expect(mocks.setArtifactWebsites).toHaveBeenLastCalledWith(stored);
  });

  it('reads off when /health fails, and on once Try again reaches a server that allows websites', async () => {
    mocks.checkConfigured.mockRejectedValueOnce(new Error('Restarting'))
      .mockResolvedValue({ configured: true, orgMode: true, artifactWebsites: true });
    render(<App />);
    expect(await screen.findByRole('heading')).toHaveTextContent('The service is unavailable');
    expect(mocks.setArtifactWebsites).toHaveBeenLastCalledWith(false);
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('Workspace ready')).toBeInTheDocument();
    expect(mocks.setArtifactWebsites).toHaveBeenLastCalledWith(true);
  });
});
