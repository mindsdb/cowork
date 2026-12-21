import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  authFetch: vi.fn(),
  host: { getApiOrigin: () => 'https://cowork.example' },
}));

vi.mock('../cowork/api', () => ({ authFetch: mocks.authFetch }));
vi.mock('../platform/host', () => ({ host: mocks.host }));
vi.mock('../cowork/lib/organizationChanges', () => ({ subscribeOrganizationChanges: vi.fn() }));

class StubSocket {
  static instances: StubSocket[] = [];
  binaryType = 'blob';
  readyState = 0;
  onopen: unknown = null;
  onmessage: unknown = null;
  onclose: unknown = null;
  onerror: unknown = null;
  constructor(public url: string) {
    StubSocket.instances.push(this);
  }
  send(): void {}
  close(): void {}
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

describe('getRealtimeConnection', () => {
  beforeEach(() => {
    vi.resetModules();
    mocks.authFetch.mockReset();
    StubSocket.instances = [];
    vi.stubGlobal('WebSocket', StubSocket);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('mints a ticket against the API origin and opens a wss URL', async () => {
    mocks.authFetch.mockImplementation(async (url: string) =>
      url.endsWith('/health/') ? json({ capabilities: ['websocket'] }) : json({ ticket: 'a b/c' }),
    );
    const { getRealtimeConnection } = await import('./realtimeConnection');
    getRealtimeConnection().onMessage(() => {});
    await vi.waitFor(() => expect(StubSocket.instances).toHaveLength(1));
    expect(mocks.authFetch).toHaveBeenCalledWith('https://cowork.example/api/v1/ws/tickets', { method: 'POST' });
    expect(StubSocket.instances[0].url).toBe('wss://cowork.example/api/v1/ws?ticket=a%20b%2Fc');
  });

  it('reports reconnecting when the health check fails', async () => {
    mocks.authFetch.mockResolvedValue(json({}, 503));
    const { getRealtimeConnection } = await import('./realtimeConnection');
    const connection = getRealtimeConnection();
    const stop = connection.onMessage(() => {});
    await vi.waitFor(() => expect(connection.status()).toBe('reconnecting'));
    expect(StubSocket.instances).toHaveLength(0);
    stop();
  });
});
