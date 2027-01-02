// The side panel's MCP tool context: on the desktop the server requires the
// app secret, which only the main process holds, so the request goes over IPC.
// The web SPA and an older shell call the route directly, in org mode too.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const hostMock = vi.hoisted(() => ({
  isWeb: false,
  isElectron: true,
  getApiOrigin: () => 'http://127.0.0.1:26866',
  getAccessToken: vi.fn(async () => null),
  connectionToolContext: vi.fn(),
}));
vi.mock('../platform/host', async (importOriginal) => ({
  ...(await importOriginal()),
  host: hostMock,
}));
vi.mock('./lib/analytics', () => ({ setAntonInstallId: vi.fn() }));

import { fetchConnectionToolContext } from './api';
import { setOrgMode } from '../lib/orgMode';

const ROW = { engine: 'hubspot', name: 'crm', tools: [], est_tokens: 0, error: null };
const OFF = [{ engine: 'gmail', name: 'Work mail' }, { engine: 'postgres', name: 'Sales', datasource_id: 3 }];

describe('fetchConnectionToolContext', () => {
  let sent;
  beforeEach(() => {
    hostMock.isElectron = true;
    hostMock.isWeb = false;
    hostMock.connectionToolContext.mockReset();
    sent = [];
    vi.stubGlobal('fetch', vi.fn(async (url, init) => {
      sent.push({ url: String(url), method: init?.method, body: init?.body ? JSON.parse(init.body) : null });
      return new Response(JSON.stringify({ connections: [{ ...ROW, name: 'direct' }] }), { status: 200 });
    }));
  });
  afterEach(() => {
    setOrgMode(false);
    vi.unstubAllGlobals();
  });

  it("goes through the main process on the desktop with the chat's turned-off list, and makes no direct request", async () => {
    hostMock.connectionToolContext.mockResolvedValue({ ok: true, data: { connections: [ROW] } });

    await expect(fetchConnectionToolContext(OFF)).resolves.toEqual([ROW]);

    expect(hostMock.connectionToolContext).toHaveBeenCalledWith(OFF);
    expect(sent).toEqual([]);
  });

  it("rejects with the server's refusal passed through main", async () => {
    hostMock.connectionToolContext.mockResolvedValue({ ok: false, status: 403, text: '{"detail":"app_secret_required"}', retryAfter: null });

    await expect(fetchConnectionToolContext([])).rejects.toThrow();
    expect(sent).toEqual([]);
  });

  it("rejects with main's own refusal", async () => {
    hostMock.connectionToolContext.mockResolvedValue({ ok: false, reason: 'The backend is not running.' });

    await expect(fetchConnectionToolContext([])).rejects.toThrow('The backend is not running.');
  });

  it.each([
    ['the web SPA', () => { hostMock.isElectron = false; hostMock.isWeb = true; }],
    ['a desktop shell without the bridge', () => { hostMock.connectionToolContext.mockResolvedValue(null); }],
  ])('posts the turned-off list to the route directly from %s', async (_name, arrange) => {
    arrange();

    await expect(fetchConnectionToolContext(OFF)).resolves.toEqual([{ ...ROW, name: 'direct' }]);

    expect(sent).toHaveLength(1);
    expect(sent[0].url).toMatch(/\/api\/v1\/connectors\/connections\/tool-context$/);
    expect(sent[0].method).toBe('POST');
    expect(sent[0].body).toEqual({ disabled_connections: OFF });
  });

  it('posts to the route from the web SPA in org mode', async () => {
    setOrgMode(true);
    hostMock.isElectron = false;
    hostMock.isWeb = true;

    await expect(fetchConnectionToolContext(OFF)).resolves.toEqual([{ ...ROW, name: 'direct' }]);

    expect(sent).toHaveLength(1);
    expect(sent[0].url).toMatch(/\/api\/v1\/connectors\/connections\/tool-context$/);
    expect(sent[0].body).toEqual({ disabled_connections: OFF });
  });

  it('goes through the main process on the desktop in org mode', async () => {
    setOrgMode(true);
    hostMock.connectionToolContext.mockResolvedValue({ ok: true, data: { connections: [ROW] } });

    await expect(fetchConnectionToolContext(OFF)).resolves.toEqual([ROW]);

    expect(sent).toEqual([]);
  });
});
