// The Continue card reads its task's transcript. The startup warm-up only
// reads the newest conversations, and scheduled runs count among them, so an
// account with a busy schedule had its last own task past the warm-up and
// never got a card. Home now reads that one transcript itself.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';

const spies = vi.hoisted(() => ({
  fetchSessions: vi.fn(),
  fetchSession: vi.fn(),
}));

vi.mock('./api', async (importOriginal) => ({
  ...(await importOriginal()),
  fetchHealth: vi.fn(async () => ({ status: 'ok', config_ready: true })),
  fetchSessions: (...args) => spies.fetchSessions(...args),
  fetchSession: (...args) => spies.fetchSession(...args),
  fetchConversationList: vi.fn(async () => []),
  fetchProjects: vi.fn(async () => [{ name: 'general', path: '/tmp/general' }]),
  fetchArtifacts: vi.fn(async () => []),
  fetchSettings: vi.fn(async () => ({})),
  fetchPins: vi.fn(async () => ({ pins: [] })),
  fetchSchedules: vi.fn(async () => []),
  fetchDatasources: vi.fn(async () => ({ connections: [] })),
  fetchInFlightList: vi.fn(async () => []),
  fetchInFlightStatus: vi.fn(async () => ({ in_flight: false })),
  fetchRecommendedModels: vi.fn(async () => []),
  fetchConnector: vi.fn(async () => ({})),
  fetchSavedConnection: vi.fn(async () => ({})),
  fetchSkills: vi.fn(async () => []),
  updateSettings: vi.fn(async () => ({})),
  recordTaskVisit: vi.fn(async () => ({})),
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

const HOUR = 60 * 60 * 1000;
const iso = (msAgo) => new Date(Date.now() - msAgo).toISOString();

// What fetchSessions hands back: list rows, transcripts not read yet.
const row = (id, msAgo, extra = {}) => ({
  id, title: `Task ${id}`, updatedAt: iso(msAgo), messages: [], messagesStatus: 'loading', projectName: 'general', ...extra,
});
const ownTask = row('own', 3 * HOUR, { title: 'Quarterly budget review' });
const scheduledRuns = Array.from({ length: 60 }, (_, i) => row(`run-${i}`, 2 * HOUR - i * 60_000, { scheduledId: 'sched-1' }));

beforeEach(() => {
  window.history.replaceState(null, '', '/');
  window.localStorage.clear();
  __resetDraftsForTests();
  spies.fetchSessions.mockReset().mockResolvedValue([...scheduledRuns, ownTask]);
  spies.fetchSession.mockReset().mockImplementation(async (id) => (id === 'own' ? {
    ...ownTask,
    messagesStatus: 'loaded',
    messages: [
      { role: 'user', id: 'u1', content: 'Review my budget' },
      { role: 'assistant', id: 'a1', content: 'Your spending is on track for the quarter.' },
    ],
    hasMoreMessages: false,
    messagesCursor: null,
  } : null));
});

describe('Continue card for a task the warm-up never read', () => {
  it('reads the task itself and shows the card', async () => {
    render(<App />);
    const card = await screen.findByTestId('continue-card', {}, { timeout: 5000 });
    expect(card).toHaveTextContent('Quarterly budget review');
    expect(card).toHaveTextContent('Your spending is on track for the quarter.');
    expect(spies.fetchSession).toHaveBeenCalledWith('own');
  });

  it('shows no card when that read fails', async () => {
    spies.fetchSession.mockReset().mockResolvedValue(null);
    render(<App />);
    await waitFor(() => expect(spies.fetchSession).toHaveBeenCalledWith('own'));
    await new Promise((r) => { setTimeout(r, 300); });
    expect(spies.fetchSession).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('continue-card')).toBeNull();
    expect(screen.getByText('Quarterly budget review')).toBeInTheDocument();
  });

  it('keeps a transcript that arrived while its read was pending', async () => {
    let finishRead;
    spies.fetchSession.mockReset().mockImplementation((id) => (id === 'own'
      ? new Promise((resolve) => { finishRead = resolve; })
      : Promise.resolve(null)));
    let onItems;
    spies.fetchSessions.mockReset().mockImplementation(async (opts = {}) => {
      if (opts.onItems) onItems = opts.onItems;
      return [...scheduledRuns, ownTask];
    });
    render(<App />);
    await waitFor(() => expect(spies.fetchSession).toHaveBeenCalledWith('own'));
    // The task fills by another path (here the warm-up's callback) first.
    act(() => {
      onItems('own', [
        { role: 'user', id: 'u1', content: 'Review my budget' },
        { role: 'assistant', id: 'a1', content: 'Rent is your largest cost this quarter.' },
      ], { hasMoreMessages: false, messagesCursor: null });
    });
    const card = await screen.findByTestId('continue-card', {}, { timeout: 5000 });
    expect(card).toHaveTextContent('Rent is your largest cost this quarter.');
    await act(async () => {
      finishRead({
        ...ownTask,
        messagesStatus: 'loaded',
        messages: [{ role: 'assistant', id: 'a0', content: 'An older page that must not replace it.' }],
        hasMoreMessages: false,
        messagesCursor: null,
      });
    });
    expect(screen.getByTestId('continue-card')).toHaveTextContent('Rent is your largest cost this quarter.');
    expect(screen.getByTestId('continue-card')).not.toHaveTextContent('An older page');
  });

  it('reads the task once, not again after it loads', async () => {
    render(<App />);
    await screen.findByTestId('continue-card', {}, { timeout: 5000 });
    await new Promise((r) => { setTimeout(r, 300); });
    expect(spies.fetchSession.mock.calls.filter(([id]) => id === 'own')).toHaveLength(1);
  });

  it('leaves a task the warm-up reads to the warm-up', async () => {
    spies.fetchSessions.mockReset().mockResolvedValue([ownTask, ...scheduledRuns.slice(0, 5)]);
    render(<App />);
    await screen.findByText('Quarterly budget review');
    await new Promise((r) => { setTimeout(r, 300); });
    expect(spies.fetchSession).not.toHaveBeenCalledWith('own');
  });
});
