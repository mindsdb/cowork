// The chat cards, the rail and open viewers read the shared artifacts store, so
// a turn that renames an artifact must refresh it. Only a turn end does: App's
// own list reloads (startup, a route change) leave the store alone.
//
// Mounting pattern copied from App.incompleteReason.test.jsx.
import { it, expect, vi, beforeEach } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const spies = vi.hoisted(() => ({
  revalidate: vi.fn(),
  fetchSessions: vi.fn(),
  fetchSession: vi.fn(),
  fetchSessionResult: vi.fn(),
}));

vi.mock('./lib/artifactsStore', async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    revalidate: (...args) => {
      spies.revalidate(...args);
      return actual.revalidate(...args);
    },
  };
});

const streams = [];

vi.mock('./api', async (importOriginal) => ({
  ...(await importOriginal()),
  fetchHealth: vi.fn(async () => ({ status: 'ok', config_ready: true })),
  fetchSessions: (...args) => spies.fetchSessions(...args),
  fetchSession: (...args) => spies.fetchSession(...args),
  fetchSessionResult: (...args) => spies.fetchSessionResult(...args),
  fetchOlderMessages: vi.fn(async () => ({ messages: [] })),
  fetchConversationList: vi.fn(async () => []),
  fetchProjects: vi.fn(async () => [{ name: 'general', path: '/tmp/general' }]),
  fetchArtifacts: vi.fn(async () => []),
  fetchArtifactsStrict: vi.fn(async () => []),
  fetchSettings: vi.fn(async () => ({})),
  fetchPins: vi.fn(async () => ({ pins: [] })),
  fetchSchedules: vi.fn(async () => []),
  fetchDatasources: vi.fn(async () => ({ connections: [] })),
  fetchInFlightList: vi.fn(async () => []),
  fetchInFlightStatus: vi.fn(async () => ({ in_flight: false })),
  fetchRecommendedModels: vi.fn(async () => []),
  fetchConnector: vi.fn(async () => ({})),
  fetchSavedConnection: vi.fn(async () => ({})),
  updateSettings: vi.fn(async () => ({})),
  recordTaskVisit: vi.fn(async () => ({})),
  cancelResponse: vi.fn(async () => ({})),
  streamMessage: (...args) => {
    const handle = { kind: 'reply', opts: args[args.length - 1], abort: vi.fn() };
    streams.push(handle);
    return handle;
  },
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

const baseTask = {
  id: 'conv-a', title: 'Alpha task', status: 'idle', projectName: 'general',
  hasMoreMessages: false, messagesCursor: null, messages: [],
};

beforeEach(() => {
  window.history.replaceState(null, '', '/');
  __resetDraftsForTests();
  streams.length = 0;
  spies.revalidate.mockClear();
  spies.fetchSessions.mockReset().mockResolvedValue([
    { id: 'conv-a', title: 'Alpha task', messages: [], status: 'idle', projectName: 'general' },
  ]);
  spies.fetchSession.mockReset().mockResolvedValue({ id: 'conv-a', messages: [], hasMoreMessages: false, messagesCursor: null });
  spies.fetchSessionResult.mockReset().mockResolvedValue({ status: 'ok', task: baseTask });
});

it('refreshes the shared store with a fresh load when a turn ends', async () => {
  const user = userEvent.setup();
  render(<App />);
  await user.click(await screen.findByText('Alpha task'));
  const composer = await waitFor(() => {
    const ta = document.querySelector('textarea');
    if (!ta) throw new Error('composer not mounted');
    return ta;
  });
  await user.click(composer);
  await user.keyboard('Rename the deck');
  await user.keyboard('{Enter}');
  const stream = await waitFor(() => {
    if (!streams.length) throw new Error('stream not started yet');
    return streams[streams.length - 1];
  });
  expect(spies.revalidate).not.toHaveBeenCalled();

  await act(async () => {
    stream.opts.onEvent({ type: 'response.output_text.delta', delta: 'Renamed it.' });
    stream.opts.onEvent({ type: 'response.completed', response: { status: 'completed' } });
    stream.opts.onDone();
    await Promise.resolve();
  });

  expect(spies.revalidate).toHaveBeenCalledTimes(1);
  expect(spies.revalidate).toHaveBeenCalledWith({ fresh: true });
});
