// Regression coverage (ENG-5094): the Drive and Notion pickers connect on the
// web through this helper rather than the connect form, so it has to record
// data_source_connected itself, once, and only when sign-in succeeds.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { connectViaWebRedirect } from './connectViaWebRedirect';

const analytics = vi.hoisted(() => ({ trackDataSourceConnected: vi.fn() }));
vi.mock('./analytics', () => analytics);

const apiMock = vi.hoisted(() => ({
  fetchConnector: vi.fn(),
  startConnectorOAuth: vi.fn(),
  pollConnectorOAuth: vi.fn(),
}));
vi.mock('../api', () => apiMock);

vi.mock('../../platform/host', () => ({ host: { openExternal: vi.fn() } }));

describe('connectViaWebRedirect', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    apiMock.fetchConnector.mockResolvedValue({
      form: { methods: [{ id: 'browser_oauth_builtin', oauth: { service_id: 'google-drive' } }] },
    });
    apiMock.startConnectorOAuth.mockResolvedValue({ authUrl: 'https://accounts.google.com/x', state: 's1' });
    vi.spyOn(window, 'open').mockImplementation(() => ({ location: {}, close: vi.fn() }));
    vi.spyOn(window, 'focus').mockImplementation(() => {});
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('closes the popup without starting OAuth when the service ID is numeric', async () => {
    const close = vi.fn();
    window.open.mockReturnValueOnce({ location: {}, close });
    apiMock.fetchConnector.mockResolvedValueOnce({
      form: { methods: [{ id: 'mcp', oauth: { service_id: 42 } }] },
    });
    apiMock.startConnectorOAuth.mockResolvedValue(null);

    await expect(connectViaWebRedirect('notion', 'Notion')).rejects.toThrow('No OAuth configuration for Notion.');

    expect(close).toHaveBeenCalledTimes(1);
    expect(apiMock.startConnectorOAuth).not.toHaveBeenCalled();
  });

  it('records the connection once with the connector id on success', async () => {
    apiMock.pollConnectorOAuth.mockResolvedValueOnce({ status: 'pending' }).mockResolvedValue({ status: 'success' });

    const done = connectViaWebRedirect('google_drive', 'Google Drive');
    await vi.advanceTimersByTimeAsync(6000);
    await done;

    expect(analytics.trackDataSourceConnected).toHaveBeenCalledTimes(1);
    expect(analytics.trackDataSourceConnected).toHaveBeenCalledWith('google_drive');
  });

  it.each([
    ['fails', { status: 'error', error: 'denied' }],
    ['expires', { status: 'expired' }],
  ])('records nothing when sign-in %s', async (_label, status) => {
    apiMock.pollConnectorOAuth.mockResolvedValue(status);

    const done = connectViaWebRedirect('notion', 'Notion');
    const settled = expect(done).rejects.toThrow();
    await vi.advanceTimersByTimeAsync(3000);
    await settled;

    expect(analytics.trackDataSourceConnected).not.toHaveBeenCalled();
  });

  it('records nothing when sign-in times out', async () => {
    apiMock.pollConnectorOAuth.mockResolvedValue({ status: 'pending' });

    const done = connectViaWebRedirect('notion', 'Notion');
    const settled = expect(done).rejects.toThrow(/Timed out/);
    await vi.advanceTimersByTimeAsync(40 * 3000);
    await settled;

    expect(analytics.trackDataSourceConnected).not.toHaveBeenCalled();
  });
});
