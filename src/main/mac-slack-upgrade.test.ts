import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { get } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { ipcMain, net, shell, type IpcMainInvokeEvent } from 'electron';
import { fetchBuiltinOAuthCredentials } from './builtin-oauth-credentials';
import { IPC } from '../shared/ipc-channels';
import { registerOAuthConnectHandler } from './oauth-connect-handler';
import { getRefreshToken } from './keychain-service';
import { refreshAccessTokenNow, stopAllRefreshLoops } from './token-refresh';
import { cancelCurrentOAuth } from './oauth-service';

vi.mock('electron', () => ({ ipcMain: { handle: vi.fn() }, net: { fetch: vi.fn() }, shell: { openExternal: vi.fn() } }));
vi.mock('./server-process', () => ({ getServerPort: () => 9999 }));
vi.mock('./server-auth', () => ({ authHeader: () => ({}) }));

vi.mock('./app-secret', () => ({ serverMayReceiveTokens: () => true, appSecretHeader: () => ({}) }));
vi.mock('./mcp-app-held', () => ({ handOverAfterConnect: vi.fn() }));
vi.mock('./keychain-service', () => {
  const tokens = new Map<string, string>();
  return {
    setRefreshToken: async (engine: string, account: string, token: string) => tokens.set(engine + ':' + account, token),
    getRefreshToken: async (engine: string, account: string) => tokens.get(engine + ':' + account) ?? null,
    deleteRefreshToken: async (engine: string, account: string) => tokens.delete(engine + ':' + account),
  };
});

afterEach(() => {
  stopAllRefreshLoops();
  cancelCurrentOAuth();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it.skipIf(process.platform !== 'darwin')('saves and refreshes Slack after a ZIP update of a pre-Slack profile', async () => {
  const root = mkdtempSync(join(tmpdir(), 'slack-upgrade-'));
  const bundle = 'Cowork.app/Contents/Resources';
  const installed = join(root, 'installed', bundle);
  const release = join(root, 'release', bundle);
  const archive = join(root, 'update.zip');
  const publicId = '123.456';
  try {
    mkdirSync(installed, { recursive: true });
    mkdirSync(release, { recursive: true });
    writeFileSync(join(installed, 'build-config.json'), '{"buildKind":"stable"}');
    vi.stubGlobal('process', Object.assign(Object.create(process), { resourcesPath: installed }));
    const missing = () => Response.json({ detail: 'OAuth credentials not configured for Slack' }, { status: 422 });
    const sidecar = vi.fn(async (_url: string, _init?: RequestInit) => missing());
    vi.stubGlobal('fetch', sidecar);
    registerOAuthConnectHandler(() => {});
    const handler = vi.mocked(ipcMain.handle).mock.calls.find(([channel]) => channel === IPC.OAUTH_CONNECT)![1];
    const connect = () => handler({} as IpcMainInvokeEvent, { engine: 'slack', name: '' });
    expect(await connect()).toMatchObject({ ok: false, code: 'oauth_credentials_missing' });

    // Run the release config step and replace the app resources from a ZIP.
    // No installer script runs and the sidecar still reports missing credentials.
    execFileSync(process.execPath, [resolve(__dirname, '../../scripts/write-macos-build-config.mjs')], {
      cwd: release, env: { BUILD_KIND: 'stable', SLACK_CLIENT_ID: publicId, SLACK_CLIENT_SECRET: 'fixture-secret' },
    });
    execFileSync('/usr/bin/ditto', ['-c', '-k', '--keepParent', join(root, 'release/Cowork.app'), archive]);
    execFileSync('/usr/bin/ditto', ['-x', '-k', archive, join(root, 'installed')]);
    expect(JSON.parse(readFileSync(join(installed, 'build-config.json'), 'utf8'))).toEqual({
      buildKind: 'stable', slackClientId: publicId,
    });

    expect((await fetchBuiltinOAuthCredentials('linear')).status).toBe(422);
    sidecar.mockResolvedValueOnce(new Response(null, { status: 403 }));
    expect((await fetchBuiltinOAuthCredentials('slack')).status).toBe(403);
    sidecar.mockResolvedValueOnce(Response.json({ client_id: publicId, client_secret: 'provisioned' }));
    expect((await (await fetchBuiltinOAuthCredentials('slack')).json()).client_secret).toBe('provisioned');

    const authUrl = 'https://slack.com/oauth/v2_user/authorize';
    const tokenUrl = 'https://slack.com/api/oauth.v2.user.access';
    const connectors = 'http://127.0.0.1:9999/api/v1/connectors';
    const account = 'qa@example.com:T1';
    const vaultFile = join(root, 'qa-slack.json');
    const readConnection = () => JSON.parse(readFileSync(vaultFile, 'utf8'));
    sidecar.mockImplementation(async (url, init) => {
      switch (url) {
        case connectors + '/oauth/slack/credentials':
          return missing();
        case connectors + '/specs/slack':
          return Response.json({ form: { methods: [{ id: 'browser_oauth_builtin', oauth: {
            auth_url: authUrl, token_url: tokenUrl,
            scopes: ['chat:write'], supports_refresh: true,
          } }] } });
        case 'https://slack.com/api/auth.test':
          return Response.json({ ok: true, user_id: 'U1', team_id: 'T1', team: 'QA' });
        case 'https://slack.com/api/users.info?user=U1':
          return Response.json({ ok: true, user: { profile: { email: 'qa@example.com' } } });
        case connectors + '/connections/save':
          expect(init?.method).toBe('POST');
          writeFileSync(vaultFile, String(init?.body));
          return Response.json({ ok: true, name: 'qa-slack' });
        case tokenUrl:
          expect(init?.method).toBe('POST');
          expect(Object.fromEntries(new URLSearchParams(String(init?.body)))).toEqual({
            client_id: publicId, grant_type: 'refresh_token', refresh_token: 'first-refresh',
          });
          return Response.json({ ok: true, access_token: 'second-access', refresh_token: 'second-refresh', expires_in: 7200 });
        case connectors + '/connections/slack/qa-slack/token': {
          expect(init?.method).toBe('PATCH');
          const connection = readConnection();
          Object.assign(connection.values, JSON.parse(String(init?.body)));
          writeFileSync(vaultFile, JSON.stringify(connection));
          return Response.json({ ok: true });
        }
        default:
          throw new Error('Unexpected URL ' + url);
      }
    });
    let challenge: string | null = null;
    vi.mocked(shell.openExternal).mockImplementation(async url => {
      const authorization = new URL(url);
      expect(authorization.origin + authorization.pathname).toBe(authUrl);
      expect(authorization.searchParams.get('client_id')).toBe(publicId);
      expect(authorization.searchParams.get('code_challenge_method')).toBe('S256');
      challenge = authorization.searchParams.get('code_challenge');
      const callback = new URL(authorization.searchParams.get('redirect_uri')!);
      callback.searchParams.set('state', authorization.searchParams.get('state')!);
      callback.searchParams.set('code', 'fixture-code');
      get(callback, res => res.resume());
    });
    vi.mocked(net.fetch).mockImplementation(async (url, init) => {
      expect(url).toBe(tokenUrl);
      const body = new URLSearchParams(String(init?.body));
      expect(body.get('client_id')).toBe(publicId);
      expect(body.has('client_secret')).toBe(false);
      expect(createHash('sha256').update(body.get('code_verifier')!).digest('base64url')).toBe(challenge);
      return Response.json({ ok: true, access_token: 'first-access', refresh_token: 'first-refresh', expires_in: 3600 });
    });
    // The previous fixture returned only an access token. Connect must reject
    // that response before it writes a record or starts a refresh loop.
    vi.mocked(net.fetch).mockResolvedValueOnce(Response.json({ ok: true, access_token: 'access-only' }));
    expect(await connect()).toMatchObject({ ok: false });
    expect(existsSync(vaultFile)).toBe(false);
    expect(await refreshAccessTokenNow('slack', account)).toBeNull();

    expect(await connect()).toEqual({ ok: true, name: 'qa-slack', account_email: account });
    const saved = readConnection();
    expect(saved).toMatchObject({
      connector_id: 'slack', method: 'browser_oauth_builtin',
      values: { account_email: account, account_name: 'QA', access_token: 'first-access', token_url: tokenUrl },
    });
    expect(JSON.stringify(saved)).not.toContain('first-refresh');
    expect(await getRefreshToken('slack', account)).toBe('first-refresh');

    const refreshed = await refreshAccessTokenNow('slack', account);
    expect(refreshed).toMatchObject({ access_token: 'second-access' });
    expect(readConnection().values).toEqual({ ...saved.values, ...refreshed });
    expect(await getRefreshToken('slack', account)).toBe('second-refresh');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
