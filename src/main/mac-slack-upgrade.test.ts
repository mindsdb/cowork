import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { get } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { net, shell } from 'electron';
import { fetchBuiltinOAuthCredentials } from './builtin-oauth-credentials';
import { cancelCurrentOAuth, oauthConnect } from './oauth-service';

vi.mock('electron', () => ({ net: { fetch: vi.fn() }, shell: { openExternal: vi.fn() } }));
vi.mock('./server-process', () => ({ getServerPort: () => 9999 }));
vi.mock('./server-auth', () => ({ authHeader: () => ({}) }));

afterEach(() => {
  cancelCurrentOAuth();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it.skipIf(process.platform !== 'darwin')('connects from an updated Mac bundle with a pre-Slack profile', async () => {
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
    const sidecar = vi.fn(async () => missing());
    vi.stubGlobal('fetch', sidecar);
    expect((await fetchBuiltinOAuthCredentials('slack')).status).toBe(422);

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

    const credentials = await (await fetchBuiltinOAuthCredentials('slack')).json();
    let challenge: string | null = null;
    vi.mocked(shell.openExternal).mockImplementation(async url => {
      const authorization = new URL(url);
      expect(authorization.searchParams.get('client_id')).toBe(publicId);
      expect(authorization.searchParams.get('code_challenge_method')).toBe('S256');
      challenge = authorization.searchParams.get('code_challenge');
      const callback = new URL(authorization.searchParams.get('redirect_uri')!);
      callback.searchParams.set('state', authorization.searchParams.get('state')!);
      callback.searchParams.set('code', 'fixture-code');
      get(callback, res => res.resume());
    });
    vi.mocked(net.fetch).mockImplementation(async (_url, init) => {
      const body = new URLSearchParams(String(init?.body));
      expect(body.get('client_id')).toBe(publicId);
      expect(body.has('client_secret')).toBe(false);
      expect(createHash('sha256').update(body.get('code_verifier')!).digest('base64url')).toBe(challenge);
      return Response.json({ ok: true, access_token: 'fixture-token' });
    });
    const result = await oauthConnect({
      authUrl: 'https://slack.com/oauth/v2_user/authorize', tokenUrl: 'https://slack.com/api/oauth.v2.user.access',
      clientId: credentials.client_id, clientSecret: credentials.client_secret, scopes: ['chat:write'],
    });
    expect(result, result.reason).toMatchObject({ ok: true, access_token: 'fixture-token' });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
