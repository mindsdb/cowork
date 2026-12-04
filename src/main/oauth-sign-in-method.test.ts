import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { pickSignInMethod, signInMethodForSpec } from './oauth-sign-in-method';

const rest = { id: 'browser_oauth_builtin', hidden: false, oauth: { scopes: ['search:read'] } };
const mcp = { id: 'mcp', hidden: true, oauth: { scopes: ['search:read.public'] } };
const botToken = { id: 'bot-token', hidden: false };

describe('pickSignInMethod', () => {
  it('takes the sign-in the server shows for a new connection', () => {
    expect(pickSignInMethod([{ ...mcp }, botToken, rest])?.id).toBe('browser_oauth_builtin');
    expect(pickSignInMethod([{ ...mcp, hidden: false }, { ...rest, hidden: true }])?.id).toBe('mcp');
  });

  it('takes the method a refresh names, even when it is hidden', () => {
    expect(pickSignInMethod([rest, mcp], 'mcp')?.id).toBe('mcp');
  });

  it('never picks a method that is not a built-in sign-in', () => {
    expect(pickSignInMethod([botToken], 'bot-token')).toBeUndefined();
    expect(pickSignInMethod(undefined)).toBeUndefined();
  });

  it('falls back to the first sign-in when every one is hidden', () => {
    expect(pickSignInMethod([{ ...rest, hidden: true }, mcp])?.id).toBe('browser_oauth_builtin');
  });
});

// Slack's spec as cowork-server serves it while Slack's MCP version is off:
// the REST sign-in shown, `mcp` and the bring-your-own-app `oauth` hidden.
const slackAuth = 'https://slack.com/oauth/v2_user/authorize';
const slackToken = 'https://slack.com/api/oauth.v2.user.access';
const servedSlackSpec = {
  id: 'slack',
  form: {
    methods: [
      { id: 'browser_oauth_builtin', hidden: false, recommended: true,
        oauth: { auth_url: slackAuth, token_url: slackToken, scopes: ['channels:history', 'search:read', 'chat:write'] } },
      { id: 'mcp', hidden: true, recommended: false,
        oauth: { auth_url: slackAuth, token_url: slackToken, scopes: ['search:read.public', 'chat:write'] } },
      { id: 'bot-token', recommended: false, fields: [{ name: 'bot_token' }] },
      { id: 'oauth', hidden: true, recommended: false,
        oauth: { auth_url: 'https://slack.com/oauth/v2/authorize', token_url: 'https://slack.com/api/oauth.v2.access', scopes: ['channels:history'] } },
    ],
  },
};

describe("signInMethodForSpec with Slack's served spec", () => {
  it('signs a new Slack connection in for REST', () => {
    const method = signInMethodForSpec(servedSlackSpec);
    expect(method?.id).toBe('browser_oauth_builtin');
    expect(method?.oauth?.scopes).toContain('search:read');
  });

  it("refreshes a connection with the method it was made with", () => {
    expect(signInMethodForSpec(servedSlackSpec, 'mcp')?.oauth?.scopes).toContain('search:read.public');
    expect(signInMethodForSpec(servedSlackSpec, 'browser_oauth_builtin')?.id).toBe('browser_oauth_builtin');
  });

  it('finds nothing in a spec without a form', () => {
    expect(signInMethodForSpec(null)).toBeUndefined();
    expect(signInMethodForSpec({ id: 'x' })).toBeUndefined();
  });
});

describe('the OAuth wiring in app.ts', () => {
  // Read from source rather than run: app.ts registers the whole app at import.
  // A slice whose anchors go missing is empty, so the checks on it fail.
  const source = readFileSync(resolve(__dirname, 'app.ts'), 'utf-8');
  const slice = (from: string, to: string) => {
    const start = source.indexOf(from);
    const end = start < 0 ? -1 : source.indexOf(to, start);
    return end > start ? source.slice(start, end) : '';
  };
  const connect = slice('ipcMain.handle(IPC.OAUTH_CONNECT,', 'const pkceResult = await oauthConnect(');
  const refresh = slice('async function startOrphanRefreshLoops()', 'startRefreshLoop(engine, name');

  it('finds the connect handler and the refresh loop', () => {
    expect(connect).not.toBe('');
    expect(refresh).not.toBe('');
  });

  it('connects with the sign-in the served spec shows', () => {
    expect(connect).toContain('signInMethodForSpec(spec)');
    expect(connect).not.toMatch(/methods\??\.find\(/);
  });

  it("signs in through the spec's relay on this environment's auth host", () => {
    const call = slice('const pkceResult = await oauthConnect(', '});');
    expect(connect).toContain('relayRedirectUri(MINDS_AUTH_HOST, oauthBlock.redirect_relay_path)');
    expect(call).toMatch(/\n\s*redirectUri,\n/);
  });

  it("refreshes with the connection's own method", () => {
    expect(refresh).toContain('signInMethodForSpec(spec, detail.method)');
    expect(refresh).not.toMatch(/methods\??\.find\(/);
  });
});
