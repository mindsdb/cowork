// How many times App loads its data on mount. refreshData reads health,
// conversations, projects, pins, schedules, connectors, settings, artifacts and
// voice status; a second effect re-runs it whenever serverOnline turns true, so
// a slow desktop server start still fills the app once the server is up. That
// re-run must not fire for the flip the mount refresh itself causes, or every
// web load sends each of those reads twice.

import { describe, it, expect, vi, afterEach } from 'vitest';
import { act, render, waitFor } from '@testing-library/react';

vi.mock('./api');

vi.mock('../platform/host');

vi.mock('./code/codeModeAccess', async (importOriginal) => ({
  ...(await importOriginal()),
  useCodeModeAccess: () => ({ available: false, enabled: false, state: 'disabled', setEnabled: () => {} }),
}));
vi.mock('./code/CodeView', () => ({ default: () => null }));
vi.mock('./code/useCodeModeLifecycle', () => ({ useCodeModeLifecycle: () => {} }));

import App from './App';
import { fetchHealth, fetchPins, fetchProjects, fetchSessions } from './api';
import { host } from '../platform/host';

const realIsWeb = host.isWeb;
const realServerInfo = host.serverInfo;

afterEach(() => {
  host.isWeb = realIsWeb;
  host.serverInfo = realServerInfo;
  fetchHealth.mockResolvedValue({ status: 'ok', config_ready: true });
  vi.clearAllMocks();
});

async function settle() {
  await act(async () => {});
  await act(async () => {});
}

describe('loading the App module', () => {
  it('sends no health check of its own', async () => {
    // On web the module loads before sign-in, so such a request always 401s.
    vi.resetModules();
    const api = await import('./api');
    await import('./App');

    expect(api.fetchHealth).not.toHaveBeenCalled();
  });
});

describe('App data on mount', () => {
  it('loads once on web, where the server starts online', async () => {
    host.isWeb = true;

    render(<App />);
    await waitFor(() => expect(fetchProjects).toHaveBeenCalled());
    await settle();

    expect(fetchProjects).toHaveBeenCalledTimes(1);
    expect(fetchPins).toHaveBeenCalledTimes(1);
    expect(fetchSessions).toHaveBeenCalledTimes(1);
  });

  it('loads once on desktop when its own health check finds the server up', async () => {
    host.isWeb = false;
    // Main has not answered yet, so only refreshData's health check flips it.
    host.serverInfo = vi.fn(async () => null);

    render(<App />);
    await waitFor(() => expect(fetchProjects).toHaveBeenCalled());
    await settle();

    expect(fetchProjects).toHaveBeenCalledTimes(1);
    expect(fetchSessions).toHaveBeenCalledTimes(1);
  });

  it('loads again on desktop once a server that was still starting comes up', async () => {
    host.isWeb = false;
    fetchHealth.mockResolvedValue({ status: 'starting' });
    let running = false;
    host.serverInfo = vi.fn(async () => ({ running, starting: !running }));

    render(<App />);
    await waitFor(() => expect(fetchProjects).toHaveBeenCalledTimes(1));
    await settle();
    expect(fetchProjects).toHaveBeenCalledTimes(1);

    // Main's next status poll reports the server up.
    running = true;
    await waitFor(() => expect(fetchProjects).toHaveBeenCalledTimes(2), { timeout: 3000 });
  });
});
