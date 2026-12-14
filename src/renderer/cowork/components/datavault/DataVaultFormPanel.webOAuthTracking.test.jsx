// Regression coverage (ENG-5094): a connector connected through the web
// app's one-click hosted sign-in records data_source_connected once, with the
// same source_type desktop sends (the engine), and a sign-in that fails or
// times out records nothing. Both web entry points are covered: Submit
// (handleAction) and the one-click Authorize hero (onMethodChange).
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { DataVaultFormPanel } from './DataVaultFormPanel';
import { clearForm, setForm } from './formStore';
import { startConnectorOAuth, pollConnectorOAuth } from '../../api';

const analytics = vi.hoisted(() => ({ trackDataSourceConnected: vi.fn() }));
vi.mock('../../lib/analytics', () => analytics);

vi.mock('../../api', async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    startConnectorOAuth: vi.fn(),
    pollConnectorOAuth: vi.fn(),
    fetchDatasources: vi.fn(async () => ({})),
  };
});

vi.mock('../../../platform/host', async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, host: { ...actual.host, isElectron: false, isWeb: true, openExternal: vi.fn() } };
});

const CID = 'conv-datavault-web-oauth-tracking';

const MCP_METHOD = {
  id: 'mcp',
  label: 'In-Browser Connect',
  fields: [],
  oauth: { service_id: 'hubspot' },
};

const spec = (method) => ({
  form_id: 'hubspot-connector',
  _connector_id: 'hubspot',
  engine: 'hubspot',
  title: 'Connect HubSpot',
  methods: [method],
});

// Submit path: a non-recommended method renders the fields form.
const SUBMIT = { method: MCP_METHOD, button: /submit|connect/i };
// Hero path: a recommended sole method renders "Authorize with HubSpot".
const HERO = { method: { ...MCP_METHOD, recommended: true }, button: /Authorize with HubSpot/i };

async function startSignIn({ method, button }) {
  setForm(CID, spec(method));
  render(<DataVaultFormPanel conversationId={CID} />);
  fireEvent.click(screen.getByRole('button', { name: button }));
  await vi.waitFor(() => expect(startConnectorOAuth).toHaveBeenCalled());
}

describe('DataVaultFormPanel — web hosted sign-in records the connection', () => {
  beforeEach(() => {
    clearForm(CID);
    analytics.trackDataSourceConnected.mockReset();
    startConnectorOAuth.mockReset().mockResolvedValue({ authUrl: 'https://mcp.hubspot.com/oauth/authorize/user?x', state: 's1' });
    pollConnectorOAuth.mockReset();
    vi.spyOn(window, 'open').mockImplementation(() => null);
    vi.spyOn(window, 'focus').mockImplementation(() => {});
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it.each([['Submit', SUBMIT], ['Authorize hero', HERO]])('records it once with the engine on success (%s)', async (_label, path) => {
    pollConnectorOAuth.mockResolvedValue({ status: 'success', label: 'HubSpot' });
    await startSignIn(path);

    await vi.advanceTimersByTimeAsync(3000); // BROWSER_OAUTH_POLL_MS
    await vi.waitFor(() => expect(analytics.trackDataSourceConnected).toHaveBeenCalled());
    // Later ticks must not record it again: the poll stops on success.
    await vi.advanceTimersByTimeAsync(9000);

    expect(analytics.trackDataSourceConnected).toHaveBeenCalledTimes(1);
    expect(analytics.trackDataSourceConnected).toHaveBeenCalledWith('hubspot');
  });

  it('records it once when a slow poll overlaps the next tick', async () => {
    // Each check takes longer than the poll interval, so two are in flight
    // when the first one reports success.
    pollConnectorOAuth.mockImplementation(() => new Promise((resolve) => {
      setTimeout(() => resolve({ status: 'success', label: 'HubSpot' }), 4000);
    }));
    await startSignIn(SUBMIT);

    await vi.advanceTimersByTimeAsync(12000);

    expect(pollConnectorOAuth.mock.calls.length).toBeGreaterThan(1);
    expect(analytics.trackDataSourceConnected).toHaveBeenCalledTimes(1);
  });

  it.each([['Submit', SUBMIT], ['Authorize hero', HERO]])('records nothing when sign-in fails (%s)', async (_label, path) => {
    pollConnectorOAuth.mockResolvedValue({ status: 'error', error: 'denied' });
    await startSignIn(path);

    await vi.advanceTimersByTimeAsync(3000);
    await vi.waitFor(() => expect(pollConnectorOAuth).toHaveBeenCalledWith('s1'));
    await vi.advanceTimersByTimeAsync(3000);

    expect(analytics.trackDataSourceConnected).not.toHaveBeenCalled();
  });

  it('records nothing when sign-in times out', async () => {
    pollConnectorOAuth.mockResolvedValue({ status: 'pending' });
    await startSignIn(SUBMIT);

    await vi.advanceTimersByTimeAsync(2 * 60 * 1000 + 6000); // past BROWSER_OAUTH_TIMEOUT_MS
    await vi.waitFor(() => expect(screen.getByText(/Sign-in timed out/i)).toBeTruthy());

    expect(analytics.trackDataSourceConnected).not.toHaveBeenCalled();
  });
});
