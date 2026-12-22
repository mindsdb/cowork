import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, act } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

// The stranded-reservation self-heal (reservationReleaseDecision) reaps a turn
// the in-flight poll listed and then stopped listing. Its tally used to carry
// over from one turn to the next in the same conversation, so a follow-up
// whose registration lagged the poll was reaped as if the previous turn had
// vanished: the indicator went, and the next message started a second turn the
// server refused (ENG-5257).

vi.setConfig({ testTimeout: 15_000 });

// Spies asserted on must be reachable inside the hoisted vi.mock factories.
const spies = vi.hoisted(() => ({
  streamMessage: vi.fn(),
  fetchHealth: vi.fn(async () => ({ status: 'ok', config_ready: true })),
  fetchInFlightList: vi.fn(async () => []),
  fetchInFlightStatus: vi.fn(async () => ({ in_flight: false })),
  fetchSessionResult: vi.fn(async () => ({ status: 'unavailable', code: 0 })),
  fetchSession: vi.fn(async () => ({ messages: [] })),
}));

// The live stream handles are captured per streamMessage call so the test can
// push real SSE events through App's own reducer.
const streams = [];

vi.mock('./api', async (importOriginal) => {
  const actual = await importOriginal();
  const handle = (kind, args) => {
    const h = { kind, opts: args[args.length - 1], abort: vi.fn() };
    streams.push(h);
    return h;
  };
  return {
    ...actual,
    fetchHealth: (...args) => spies.fetchHealth(...args),
    fetchSessions: vi.fn(async () => [
      { id: 'conv-a', title: 'Alpha task', messages: [], status: 'idle', projectName: 'general' },
    ]),
    fetchSession: (...args) => spies.fetchSession(...args),
    fetchSessionResult: (...args) => spies.fetchSessionResult(...args),
    fetchConversationList: vi.fn(async () => []),
    fetchProjects: vi.fn(async () => [{ name: 'general', path: '/tmp/general' }]),
    fetchArtifacts: vi.fn(async () => []),
    fetchSettings: vi.fn(async () => ({})),
    fetchPins: vi.fn(async () => []),
    fetchSchedules: vi.fn(async () => []),
    fetchDatasources: vi.fn(async () => ({ connections: [] })),
    fetchInFlightList: (...args) => spies.fetchInFlightList(...args),
    fetchInFlightStatus: (...args) => spies.fetchInFlightStatus(...args),
    fetchConnector: vi.fn(async () => ({})),
    fetchSavedConnection: vi.fn(async () => ({})),
    createProject: vi.fn(async () => ({})),
    updateSettings: vi.fn(async () => ({})),
    allocateConversationId: vi.fn(() => 'conv-new'),
    uploadAttachments: vi.fn(async () => []),
    deleteAttachment: vi.fn(async () => ({})),
    deletePickedFile: vi.fn(async () => ({})),
    searchCowork: vi.fn(async () => ({ results: [] })),
    pinTask: vi.fn(async () => ({})),
    unpinTask: vi.fn(async () => ({})),
    recordTaskVisit: vi.fn(async () => ({})),
    renameConversation: vi.fn(async () => ({})),
    deleteConversation: vi.fn(async () => ({})),
    cancelResponse: vi.fn(async () => ({})),
    submitAnswer: vi.fn(async () => ({ accepted: true })),
    streamNewSession: (...args) => handle('new', args),
    streamDataVaultSubmission: (...args) => handle('datavault', args),
    tailInFlight: (...args) => handle('tail', args),
    streamMessage: (...args) => {
      spies.streamMessage(...args);
      return handle('reply', args);
    },
  };
});

// Same host mock as App.askUser.send.test.jsx: the real host spread, with only
// what this test controls overridden.
vi.mock('../platform/host', async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    host: {
      ...actual.host,
      isElectron: false,
      isMac: () => false,
      getApiOrigin: () => 'http://localhost:1',
      getAccessToken: vi.fn(async () => null),
      openPath: vi.fn(),
      openExternal: vi.fn(),
      onUpdateStatus: () => () => {},
      onOAuthRefreshError: () => () => {},
      getKeychainPref: vi.fn(async () => false),
      serverDiagnostics: vi.fn(async () => ({})),
      getShellUpdate: vi.fn(async () => null),
    },
    getAccessToken: vi.fn(async () => null),
    getVersionInfo: vi.fn(async () => ({ app: '', ui: null, source: 'web' })),
    isElectron: false,
  };
});

vi.mock('./lib/analytics', () => ({
  trackViewOpened: vi.fn(), trackProjectCreated: vi.fn(), trackTaskOpened: vi.fn(), trackScheduleCreated: vi.fn(),
  trackSettingsOpened: vi.fn(), trackSettingsSectionViewed: vi.fn(), trackSettingsChanged: vi.fn(),
  trackDataSourceConnected: vi.fn(),
  trackArtifactBuilt: vi.fn(),
  trackAgentSessionStarted: vi.fn(),
  trackNewTaskMessageSent: vi.fn(),
  sendWithStartVia: vi.fn((via, send) => send()),
  trackAppInstalled: vi.fn(),
  trackFirstQuery: vi.fn(),
  classifyFirstResponse: vi.fn(() => ({})),
  fireFirstResponse: vi.fn(),
  trackTurnFailed: vi.fn(),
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
import { __resetDraftsForTests } from './lib/draftStore';
import { __resetOwnAddonsForTests } from './lib/addons';

/** Renders App, opens the seeded conversation, and returns the composer. */
async function openTask(user) {
  render(<App />);
  await user.click(await screen.findByText('Alpha task'));
  return waitFor(() => {
    const ta = document.querySelector('textarea');
    if (!ta) throw new Error('composer not mounted');
    return ta;
  });
}

async function send(user, composer, text) {
  await user.click(composer);
  await user.keyboard(text);
  await user.keyboard('{Enter}');
}

/** Pushes one event through the newest stream, as the server would. */
async function emit(event) {
  await act(async () => {
    streams[streams.length - 1].opts.onEvent(event);
    await Promise.resolve();
  });
}

/** Lets the deferred work a poll schedules (a refetch, its merge) run. */
const settle = () => act(() => new Promise((r) => { setTimeout(r, 0); }));

/**
 * Runs one in-flight poll that answers `items`, through the focus refresh the
 * app does on every return to the window, and waits for it to be reconciled.
 */
async function poll(items) {
  const before = spies.fetchInFlightList.mock.calls.length;
  spies.fetchInFlightList.mockImplementation(async () => items);
  await act(async () => { window.dispatchEvent(new Event('focus')); });
  await waitFor(() => expect(spies.fetchInFlightList.mock.calls.length).toBeGreaterThan(before));
  await settle();
  await settle();
}

// The poll counts a miss only once 4 s have passed since the last one, so the
// clock is moved by hand between polls instead of waiting.
const realNow = Date.now;
let clockOffset = 0;

beforeEach(() => {
  window.history.replaceState(null, '', '/');
  __resetDraftsForTests();
  __resetOwnAddonsForTests();
  streams.length = 0;
  clockOffset = 0;
  vi.spyOn(Date, 'now').mockImplementation(() => realNow() + clockOffset);
  spies.streamMessage.mockClear();
  spies.fetchInFlightList.mockReset();
  spies.fetchInFlightList.mockImplementation(async () => []);
  spies.fetchSession.mockReset();
  spies.fetchSession.mockImplementation(async () => ({ messages: [] }));
});

afterEach(() => {
  Date.now.mockRestore?.();
});

describe('a follow-up turn the in-flight poll has not listed yet', () => {
  it.each(['before', 'after'])('stays live when the previous poll returns %s the follow-up starts (ENG-5257)', async (timing) => {
    const user = userEvent.setup();
    const composer = await openTask(user);

    // Start a poll while the first turn is live. Its response lists that turn.
    await send(user, composer, 'hi');
    await waitFor(() => expect(spies.streamMessage).toHaveBeenCalledTimes(1));
    await emit({ type: 'response.created', response: { id: 'resp_1' }, conversation_id: 'conv-a' });
    const listed = [{ conversation_id: 'conv-a' }];
    let finishPoll;
    if (timing === 'before') {
      await poll(listed);
    } else {
      spies.fetchInFlightList.mockImplementationOnce(() => new Promise((resolve) => {
        finishPoll = () => resolve(listed);
      }));
      await act(async () => { window.dispatchEvent(new Event('focus')); });
      expect(finishPoll).toBeTypeOf('function');
    }
    // It ends; the heartbeat stops with nothing in flight, so no poll runs
    // before the next send.
    await act(async () => { streams[0].opts.onDone(); await Promise.resolve(); });

    // The follow-up: its stream delivers events, but the poll lags its
    // registration, as it does for a just-started turn.
    await send(user, composer, 'draw me a picture');
    await waitFor(() => expect(spies.streamMessage).toHaveBeenCalledTimes(2));
    await emit({ type: 'response.created', response: { id: 'resp_2' }, conversation_id: 'conv-a' });
    expect(screen.getByText(/Streaming…|Thinking…/)).toBeInTheDocument();

    if (timing === 'after') {
      await act(async () => { finishPoll(); });
      await settle();
    }

    // Three spaced polls without it: past the two misses a seen turn is
    // released at. An unseen turn with events should stay live.
    for (let i = 0; i < 3; i += 1) {
      clockOffset += 5000;
      await poll([]);
    }

    expect(streams[1].abort).not.toHaveBeenCalled();
    expect(screen.getByText(/Streaming…|Thinking…/)).toBeInTheDocument();
    expect(screen.getByText('draw me a picture')).toBeInTheDocument();
  });
});
