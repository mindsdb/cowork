/* The settings load fills the composer's MindsHub model list once, and that
   load comes back empty when the server's MindsHub listing was slow or failed.
   One such load must not leave a signed-in person on "Connect a provider" until
   they reload. Through App, the composer reads as loading and the list is
   re-fetched until it arrives. A list the server served from its store
   (`mindsCatalog: 'stored'`) shows the picker and is re-fetched until a live
   one arrives. With no provider configured, nothing polls.

   Mounting pattern copied from App.modelPicker.test.jsx. Fake setTimeout that
   also follows the wall clock, as App.askUser.send.test.jsx's schedule poll
   uses: a full App needs its timers to keep running, and each test moves the
   clock past the retries it waits for instead of sleeping through them. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const spies = vi.hoisted(() => ({
  // App reads /health once at import, before any test sets its answer.
  fetchHealth: vi.fn(async () => ({ status: 'ok' })),
  fetchRecommendedModels: vi.fn(),
  fetchSessions: vi.fn(),
  fetchSettings: vi.fn(),
}));

// What cowork-server's settings carry when the MindsHub listing behind them failed.
const SETTINGS = {
  planningProvider: 'minds_cloud',
  recommendedModels: { 'minds-cloud': [] },
  configReady: true,
};
const TASK = {
  id: 'conv-a', title: 'Alpha task', status: 'idle', projectName: 'general',
  hasMoreMessages: false, messagesCursor: null, messages: [],
};
const LISTED = {
  recommendedModels: { 'minds-cloud': ['opus-5-5'] },
  modelLabels: { 'opus-5-5': 'Opus 5.5' },
  modelEnabled: { 'opus-5-5': true },
};

vi.mock('./api', async (importOriginal) => ({
  ...(await importOriginal()),
  fetchHealth: (...args) => spies.fetchHealth(...args),
  fetchSessions: (...args) => spies.fetchSessions(...args),
  fetchSession: vi.fn(async () => ({ id: 'conv-a', messages: [], hasMoreMessages: false, messagesCursor: null })),
  fetchSessionResult: vi.fn(async () => ({ status: 'ok', task: TASK })),
  fetchOlderMessages: vi.fn(async () => ({ messages: [] })),
  fetchConversationList: vi.fn(async () => []),
  fetchProjects: vi.fn(async () => [{ name: 'general', path: '/tmp/general' }]),
  fetchComparisons: vi.fn(async () => ({ comparisons: [], hasMore: false })),
  fetchArtifacts: vi.fn(async () => []),
  fetchSettings: (...args) => spies.fetchSettings(...args),
  fetchPins: vi.fn(async () => ({ pins: [] })),
  fetchSchedules: vi.fn(async () => []),
  fetchDatasources: vi.fn(async () => ({ connections: [] })),
  fetchInFlightList: vi.fn(async () => []),
  fetchInFlightStatus: vi.fn(async () => ({ in_flight: false })),
  fetchRecommendedModels: (...args) => spies.fetchRecommendedModels(...args),
  fetchConnector: vi.fn(async () => ({})),
  fetchSavedConnection: vi.fn(async () => ({})),
  updateSettings: vi.fn(async () => ({})),
  recordTaskVisit: vi.fn(async () => ({})),
  cancelResponse: vi.fn(async () => ({})),
}));

vi.mock('../platform/host', async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    host: {
      ...actual.host,
      isElectron: false,
      isMac: () => false,
      getApiOrigin: () => 'http://localhost:1',
      openPath: vi.fn(),
      openExternal: vi.fn(),
      onUpdateStatus: () => () => {},
      onOAuthRefreshError: () => () => {},
      onMindsHubAuthChanged: () => () => {},
      serverDiagnostics: vi.fn(async () => ({})),
      getShellUpdate: vi.fn(async () => null),
      removeCodingTask: vi.fn(async () => ({})),
    },
    getAccessToken: vi.fn(async () => null),
    getVersionInfo: vi.fn(async () => ({ app: '', ui: null, source: 'web' })),
    isElectron: false,
  };
});

import App from './App';
import { __resetDraftsForTests } from './lib/draftStore';
import { mergeRecommendedModels } from './lib/settingsTransform';
import { setOrgMode } from '../lib/orgMode';

/* Opens a task, then goes home: App passes skipIntro once the backend has been
   online, so HomeView mounts straight at 'idle' with its composer. */
async function openHome(user) {
  spies.fetchSessions.mockResolvedValue([TASK]);
  render(<App />);
  await user.click(await screen.findByText('Alpha task'));
  await user.click(screen.getByRole('button', { name: /new task/i }));
}

const retries = (scope) => spies.fetchRecommendedModels.mock.calls.filter(([opts]) => opts?.refresh && opts.scope === scope);

/* Moves App's clock forward, running every retry due in that time. */
async function wait(ms) {
  await act(async () => { await vi.advanceTimersByTimeAsync(ms); });
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'], shouldAdvanceTime: true });
  window.history.replaceState(null, '', '/');
  __resetDraftsForTests();
  spies.fetchSessions.mockReset().mockResolvedValue([]);
  spies.fetchSettings.mockReset().mockResolvedValue(SETTINGS);
  // A listing that is still failing: the server answers 200 with an empty MindsHub list.
  spies.fetchRecommendedModels.mockReset().mockResolvedValue({ recommendedModels: { 'minds-cloud': [] } });
});

afterEach(() => {
  vi.useRealTimers();
  setOrgMode(false);
});

describe('an empty MindsHub model list', () => {
  it('on the hosted web app, is retried with no click until the list arrives', async () => {
    setOrgMode(true);
    // /health need not say anything: the hosted app always runs on MindsHub.
    spies.fetchHealth.mockResolvedValue({ status: 'ok' });
    await openHome(userEvent.setup());
    expect(await screen.findByRole('button', { name: 'Loading models' })).toBeInTheDocument();
    spies.fetchRecommendedModels.mockResolvedValue(LISTED);

    // The 2 s retry, or the 7 s one when the 2 s one ran before the list was there.
    await wait(7_000);
    expect(await screen.findByRole('combobox', { name: 'Choose model' }, { timeout: 8_000 })).toBeInTheDocument();
    expect(retries('minds').length).toBeGreaterThan(0);
    expect(screen.queryByRole('button', { name: 'Loading models' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Model Router' })).toBeNull();
  }, 15_000);

  it('on a desktop signed in to MindsHub, reads as loading and retries on a click', async () => {
    // Nothing here waits on a retry, and the pill's focus does not survive the
    // fake clock, so this test runs on the real one.
    vi.useRealTimers();
    spies.fetchHealth.mockResolvedValue({ status: 'ok', config_ready: true, provider: 'minds_cloud' });
    const user = userEvent.setup();
    await openHome(user);

    const pill = await screen.findByRole('button', { name: 'Loading models' });
    expect(screen.queryByRole('button', { name: 'Model Router' })).toBeNull();
    spies.fetchRecommendedModels.mockResolvedValue(LISTED);
    await user.click(pill);
    // A click within 5 s of a timed retry waits for the refresher's throttle
    // window, which runs on the wall clock: hence the longer find.
    const picker = await screen.findByRole('combobox', { name: 'Choose model' }, { timeout: 6_000 });
    // The click forces only the MindsHub listing, never a custom endpoint's as well.
    expect(retries('minds').length).toBeGreaterThan(0);
    expect(retries('all')).toHaveLength(0);
    // The pill had focus when the list arrived, so focus moves to the picker that replaced it.
    expect(picker).toHaveFocus();
  }, 15_000);

  it('with nobody signed in and no provider, never polls', async () => {
    spies.fetchHealth.mockResolvedValue({ status: 'ok', config_ready: false, provider: 'minds_cloud' });
    await openHome(userEvent.setup());

    // Home is open, and with no provider it shows the connect card where the composer goes.
    expect(await screen.findByText('Connect a provider to start chatting')).toBeInTheDocument();
    await wait(2_500);
    expect(screen.queryByRole('button', { name: 'Loading models' })).toBeNull();
    expect(spies.fetchRecommendedModels).not.toHaveBeenCalled();
  });

  it('served from the store, shows the picker and retries until a live list arrives', async () => {
    spies.fetchHealth.mockResolvedValue({ status: 'ok', config_ready: true, provider: 'minds_cloud' });
    // The settings load folds the endpoint's answer in with the same merge api.js uses.
    const stored = { recommendedModels: { 'minds-cloud': ['opus-5-5'] }, modelEnabled: { 'opus-5-5': true }, mindsCatalog: 'stored' };
    spies.fetchSettings.mockResolvedValue({ ...SETTINGS, ...mergeRecommendedModels(SETTINGS, stored) });
    spies.fetchRecommendedModels.mockResolvedValue({ ...LISTED, mindsCatalog: 'live' });
    await openHome(userEvent.setup());

    expect(await screen.findByRole('combobox', { name: 'Choose model' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Loading models' })).toBeNull();
    // The 2 s retry asks again although the list is not empty.
    await wait(2_000);
    await waitFor(() => expect(retries('minds')).toHaveLength(1), { timeout: 4_000 });

    // The live answer clears the marker, so the 7 s retry never comes.
    await wait(5_500);
    expect(retries('minds')).toHaveLength(1);
  }, 15_000);

  it('with planning resolved to another provider, keeps "Connect a provider" and never polls', async () => {
    spies.fetchHealth.mockResolvedValue({ status: 'ok', config_ready: true, provider: 'anthropic' });
    await openHome(userEvent.setup());

    expect(await screen.findByRole('button', { name: 'Model Router' })).toBeInTheDocument();
    await wait(2_500);
    expect(screen.queryByRole('button', { name: 'Loading models' })).toBeNull();
    expect(spies.fetchRecommendedModels).not.toHaveBeenCalled();
  });
});
