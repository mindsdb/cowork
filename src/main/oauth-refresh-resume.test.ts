import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// keychain-service loads the native keytar module, which CI's Linux runner lacks.
vi.mock('./keychain-service', () => ({
  getRefreshToken: vi.fn(async () => 'rt-1'),
  setRefreshToken: vi.fn(),
}));

let storeRoot: string | null = null;
vi.mock('./server-process', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./server-process')>()),
  activeStoreRoot: () => storeRoot,
}));

import { clearAppSecret, newAppSecret, setServerTrust } from './app-secret';
import { __resetOAuthRefreshResumeForTests, resumeOAuthRefreshLoops } from './oauth-refresh-resume';
import { hasRefreshLoop, refreshLoopKey, revokedConnections, startRefreshLoop, stopAllRefreshLoops } from './token-refresh';

const A = '/home/user/.cowork/orgs/a';
const B = '/home/user/.cowork/orgs/b';
const REST_TOKEN_URL = 'https://slack.example.com/rest-token';
const MCP_TOKEN_URL = 'https://slack.example.com/mcp-token';
const later = () => new Date(Date.now() + 2 * 60 * 60_000).toISOString();

interface Connection { engine: string; name: string; method?: string; accountEmail: string; expiresAt?: string }

/** A sidecar that lists `connections` and serves Slack's spec, with one
 *  sign-in for REST and one for MCP, each with its own token URL. */
function sidecar(connections: Connection[], listStatus = 200) {
  const urls: string[] = [];
  globalThis.fetch = vi.fn(async (url: string | URL | Request) => {
    const href = typeof url === 'string' ? url : url.toString();
    urls.push(href);
    if (href.endsWith('/connectors/connections/')) {
      return new Response(JSON.stringify(connections.map(({ engine, name }) => ({ engine, name }))), { status: listStatus });
    }
    const detail = connections.find((c) => href.endsWith(`/connectors/connections/${c.engine}/${c.name}`));
    if (detail) {
      return new Response(JSON.stringify({
        method: detail.method ?? 'browser_oauth_builtin',
        fields: { account_email: detail.accountEmail, expires_at: detail.expiresAt ?? later() },
      }), { status: 200 });
    }
    if (href.includes('/connectors/specs/')) {
      return new Response(JSON.stringify({ form: { methods: [
        { id: 'browser_oauth_builtin', oauth: { token_url: REST_TOKEN_URL } },
        { id: 'mcp', hidden: true, oauth: { token_url: MCP_TOKEN_URL } },
      ] } }), { status: 200 });
    }
    if (href.includes('/credentials')) {
      return new Response(JSON.stringify({ client_id: 'cid', client_secret: 'cs' }), { status: 200 });
    }
    if (href === REST_TOKEN_URL || href === MCP_TOKEN_URL) return new Response('{}', { status: 599 });
    throw new Error(`unexpected fetch: ${href}`);
  }) as unknown as typeof fetch;
  return { urls, lists: () => urls.filter((u) => u.endsWith('/connectors/connections/')).length };
}

beforeEach(() => {
  newAppSecret();
  setServerTrust('protected');
  storeRoot = A;
});

afterEach(() => {
  stopAllRefreshLoops();
  revokedConnections.clear();
  __resetOAuthRefreshResumeForTests();
  clearAppSecret();
  storeRoot = null;
  vi.restoreAllMocks();
});

describe('resumeOAuthRefreshLoops', () => {
  it("starts a loop for each OAuth connection on the sidecar's store", async () => {
    sidecar([{ engine: 'slack', name: 'work', accountEmail: 'ann@acme.com' }]);

    await resumeOAuthRefreshLoops();

    expect(hasRefreshLoop('slack', 'ann@acme.com', 'work')).toBe(true);
  });

  it('covers each sidecar run once, so a start that finds the sidecar up sends nothing', async () => {
    const { lists } = sidecar([{ engine: 'slack', name: 'work', accountEmail: 'ann@acme.com' }]);

    await resumeOAuthRefreshLoops();
    await resumeOAuthRefreshLoops();
    expect(lists()).toBe(1);

    newAppSecret(); // the next sidecar run
    setServerTrust('protected');
    await resumeOAuthRefreshLoops();
    expect(lists()).toBe(2);
  });

  it("covers a run again when that run's list could not be read", async () => {
    const { lists } = sidecar([], 503);

    await resumeOAuthRefreshLoops();
    await resumeOAuthRefreshLoops();

    expect(lists()).toBe(2);
  });

  it('starts nothing for a sidecar that has not proved its secret', async () => {
    const { urls } = sidecar([{ engine: 'slack', name: 'work', accountEmail: 'ann@acme.com' }]);
    clearAppSecret();

    await resumeOAuthRefreshLoops();

    expect(urls).toEqual([]);
  });

  it("replaces another store's loop for the same account with this store's own connection", async () => {
    sidecar([{ engine: 'slack', name: 'personal', accountEmail: 'ann@acme.com' }]);
    startRefreshLoop('slack', 'work', 'ann@acme.com', later(), REST_TOKEN_URL);

    storeRoot = B;
    await resumeOAuthRefreshLoops();

    expect(hasRefreshLoop('slack', 'ann@acme.com', 'personal')).toBe(true);
  });

  it('leaves a loop this store already runs alone', async () => {
    const { urls } = sidecar([{ engine: 'slack', name: 'work', accountEmail: 'ann@acme.com' }]);
    startRefreshLoop('slack', 'work', 'ann@acme.com', later(), REST_TOKEN_URL);

    await resumeOAuthRefreshLoops();

    expect(urls.some((u) => u.includes('/connectors/specs/'))).toBe(false);
  });

  it("starts no loop for an account whose disconnect is running", async () => {
    const { urls } = sidecar([{ engine: 'slack', name: 'work', accountEmail: 'ann@acme.com' }]);
    revokedConnections.add(refreshLoopKey('slack', 'ann@acme.com'));

    await resumeOAuthRefreshLoops();

    expect(hasRefreshLoop('slack', 'ann@acme.com', 'work')).toBe(false);
    expect(urls.some((u) => u.includes('/connectors/specs/'))).toBe(false);
  });

  it.each([
    ['browser_oauth_builtin', REST_TOKEN_URL],
    ['mcp', MCP_TOKEN_URL],
  ])("refreshes a %s connection through that sign-in's token URL", async (method, tokenUrl) => {
    const { urls } = sidecar([{ engine: 'slack', name: 'work', method, accountEmail: 'ann@acme.com', expiresAt: new Date().toISOString() }]);

    await resumeOAuthRefreshLoops();

    await vi.waitFor(() => expect(urls).toContain(tokenUrl));
    expect(urls).not.toContain(tokenUrl === REST_TOKEN_URL ? MCP_TOKEN_URL : REST_TOKEN_URL);
  });
});
