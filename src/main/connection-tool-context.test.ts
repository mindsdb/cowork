import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('./server-process', () => ({ getServerPort: () => 4000 }));
vi.mock('./server-auth', () => ({ authHeader: () => ({ Authorization: 'Bearer bearer' }) }));

import { fetchConnectionToolContext, MAX_TURNED_OFF_CONNECTIONS } from './connection-tool-context';
import { APP_SECRET_HEADER, clearAppSecret, newAppSecret, setServerTrust } from './app-secret';

type Sent = { url: string; headers: Record<string, string>; body: unknown };

const ANSWER = { connections: [{ engine: 'slack', name: 'Team', tools: [], est_tokens: 0, error: null }] };

/** The local server: answers every request with `status` and `body`. */
function fakeServer(status = 200, body: unknown = ANSWER): Sent[] {
  const sent: Sent[] = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
    sent.push({ url, headers: init.headers as Record<string, string>, body: JSON.parse(init.body as string) });
    return new Response(JSON.stringify(body), { status });
  }));
  return sent;
}

function turnedOff(count: number) {
  return Array.from({ length: count }, (_, i) => ({ engine: 'postgres', name: `db-${i}` }));
}

beforeEach(() => {
  clearAppSecret();
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe('the connection tool context from main', () => {
  it("sends the app secret, the bearer and the chat's turned-off list, and returns the server's JSON", async () => {
    const secret = newAppSecret();
    setServerTrust('protected');
    const sent = fakeServer();

    await expect(fetchConnectionToolContext([{ engine: 'gmail', name: 'Work mail' }, { engine: 'postgres', name: 'Sales', datasource_id: 3 }]))
      .resolves.toEqual({ ok: true, data: ANSWER });

    expect(sent).toHaveLength(1);
    expect(sent[0].url).toBe('http://127.0.0.1:4000/api/v1/connectors/connections/tool-context');
    expect(sent[0].body).toEqual({
      disabled_connections: [{ engine: 'gmail', name: 'Work mail' }, { engine: 'postgres', name: 'Sales', datasource_id: 3 }],
    });
    expect(sent[0].headers[APP_SECRET_HEADER]).toBe(secret);
    expect(sent[0].headers.Authorization).toBe('Bearer bearer');
  });

  it('sends the most turned-off connections the server takes, and refuses one more without a request', async () => {
    newAppSecret();
    setServerTrust('protected');
    const sent = fakeServer();

    await expect(fetchConnectionToolContext(turnedOff(MAX_TURNED_OFF_CONNECTIONS))).resolves.toMatchObject({ ok: true });
    expect((sent[0].body as { disabled_connections: unknown[] }).disabled_connections).toHaveLength(200);

    await expect(fetchConnectionToolContext(turnedOff(MAX_TURNED_OFF_CONNECTIONS + 1))).resolves.toMatchObject({ ok: false });
    expect(sent).toHaveLength(1);
  });

  it.each([
    ['not a list', { engine: 'gmail', name: 'Work mail' }],
    ['an entry without a name', [{ engine: 'gmail' }]],
    ['an entry that is not an object', ['gmail']],
    ['a datasource id that is not a positive whole number', [{ engine: 'postgres', name: 'Sales', datasource_id: 0 }]],
  ])('refuses %s without a request', async (_name, value) => {
    newAppSecret();
    setServerTrust('protected');
    const sent = fakeServer();

    await expect(fetchConnectionToolContext(value)).resolves.toMatchObject({ ok: false });
    expect(sent).toHaveLength(0);
  });

  it("passes the server's refusal through as it was sent", async () => {
    newAppSecret();
    setServerTrust('protected');
    fakeServer(403, { detail: 'app_secret_required' });

    await expect(fetchConnectionToolContext([])).resolves.toEqual({
      ok: false, status: 403, text: JSON.stringify({ detail: 'app_secret_required' }), retryAfter: null,
    });
  });

  it('makes no request when the server is not running or not trusted', async () => {
    const sent = fakeServer();

    await expect(fetchConnectionToolContext([])).resolves.toMatchObject({ ok: false, reason: expect.any(String) });
    expect(sent).toHaveLength(0);
  });
});
