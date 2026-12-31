import * as fs from 'fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/* The password store and the fallback file together, across restarts: on
   Linux a store that stays locked for one run keeps its older values. */

const home = vi.hoisted(() => `${process.env.TMPDIR || '/tmp'}/keychain-waiting-test-${process.pid}`);
vi.mock('electron', () => ({ app: { getPath: () => home } }));
vi.mock('./cowork-home', () => ({ buildKind: () => 'preview', coworkHome: () => home }));

const store = new Map<string, string>();
let locked = false;
const answer = <T>(run: () => T) => async () => {
  if (locked) throw new Error('Cancelled');
  return run();
};
const keytar = {
  getPassword: (service: string, account: string) => answer(() => store.get(`${service}/${account}`) ?? null)(),
  setPassword: (service: string, account: string, value: string) => answer(() => { store.set(`${service}/${account}`, value); })(),
  deletePassword: (service: string, account: string) => answer(() => store.delete(`${service}/${account}`))(),
};
vi.mock('keytar', () => ({ default: keytar }));

/* The server that mcp-app-held.ts hands each connection's mode to. */
let refuses = false;
let handedOver: unknown = null;
vi.mock('./server-process', () => ({ getServerPort: () => 4000, activeStoreRoot: () => '/home' }));
vi.mock('./server-auth', () => ({ authHeader: () => ({}) }));
vi.mock('./app-secret', () => ({ isAppSecretProtected: () => true, appSecretGeneration: () => 1, appSecretHeader: () => ({}) }));
vi.mock('./token-refresh', () => ({ hasRefreshLoop: () => true, startRefreshLoop: vi.fn(), refreshAccessTokenNow: async () => null }));
vi.mock('./custom-mcp-held', () => ({ syncCustomMcpConnections: async () => {} }));

const realPlatform = process.platform;
const on = (platform: NodeJS.Platform) => Object.defineProperty(process, 'platform', { value: platform, configurable: true });

/* A start of the app: the user opens the password store, or cancels. */
async function start(opens: boolean) {
  locked = !opens;
  vi.resetModules();
  return import('./keychain-service');
}
const waits = () => Object.keys(JSON.parse(fs.readFileSync(`${home}/keychain-fallback.json`, 'utf8')));

beforeEach(() => {
  on('linux');
  refuses = false;
  vi.stubGlobal('fetch', async (_url: string, init?: RequestInit) => {
    if (init?.method === 'PUT') handedOver = JSON.parse(String(init.body)).access_mode;
    return new Response('{}', { status: init?.method === 'PATCH' && refuses ? 500 : 200 });
  });
  store.clear();
  fs.rmSync(home, { recursive: true, force: true });
});
afterEach(() => {
  on(realPlatform);
  vi.unstubAllGlobals();
  fs.rmSync(home, { recursive: true, force: true });
});

describe('changes a locked Linux password store did not take', () => {
  it('reads the newer token at the next start, and moves it into the store', async () => {
    await (await start(true)).setRefreshToken('gmail', 'a', 'old');
    await (await start(false)).setRefreshToken('gmail', 'a', 'new');
    const next = await start(true);
    await expect(next.getRefreshToken('gmail', 'a')).resolves.toBe('new');
    expect(store.get('cowork-oauth-preview/gmail:a')).toBe('new');
    expect(waits()).toEqual([]);
  });

  it('keeps a deleted token deleted, in the same run and from the next one on', async () => {
    await (await start(true)).setRefreshToken('gmail', 'a', 'old');
    const cancelled = await start(false);
    await cancelled.deleteRefreshToken('gmail', 'a');
    await expect(cancelled.getRefreshToken('gmail', 'a')).resolves.toBeNull();
    await expect((await start(true)).getRefreshToken('gmail', 'a')).resolves.toBeNull();
    expect(store.has('cowork-oauth-preview/gmail:a')).toBe(false);
    expect(waits()).toEqual([]);
  });

  it('reads the newer value when a store that was open stops taking changes', async () => {
    const svc = await start(true);
    await svc.setRefreshToken('gmail', 'a', 'old');
    locked = true;
    await svc.setRefreshToken('gmail', 'a', 'new');
    locked = false;
    await expect(svc.getRefreshToken('gmail', 'a')).resolves.toBe('new');
  });

  it.each([
    ['write', 'none', 'none'], ['write', 'read', 'read'], ['read', 'none', 'none'],
    /* Agent code can write the file, so it never raises the store's access. */
    ['none', 'write', 'none'], ['read', 'write', 'read'],
  ])('reads an MCP connection stored as %s with %s waiting as %s', async (stored, waiting, read) => {
    await (await start(true)).setMcpAccessMode('/home', 'notion', 'ws', stored);
    await (await start(false)).setMcpAccessMode('/home', 'notion', 'ws', waiting);
    await expect((await start(true)).getMcpAccessMode('/home', 'notion', 'ws')).resolves.toBe(read);
  });

  it.each([['write', 'read'], ['none', 'none']])('reads a deleted MCP access mode of %s as %s', async (stored, read) => {
    await (await start(true)).setMcpAccessMode('/home', 'notion', 'ws', stored);
    await (await start(false)).deleteMcpAccessMode('/home', 'notion', 'ws');
    await expect((await start(true)).getMcpAccessMode('/home', 'notion', 'ws')).resolves.toBe(read);
  });

  it('hands over read while the store is locked, and the user’s own mode from the next start on', async () => {
    await (await start(true)).setMcpAccessMode('/home', 'notion', 'ws', 'write');
    await start(false);
    await (await import('./mcp-app-held')).handOverAfterConnect('notion', 'ws', 'token', '');
    expect(handedOver).toBe('read');
    await expect((await start(true)).getMcpAccessMode('/home', 'notion', 'ws')).resolves.toBe('write');
  });

  it('keeps a deleted connection’s new start at read when it is connected again in a locked run', async () => {
    await (await start(true)).setMcpAccessMode('/home', 'notion', 'ws', 'write');
    await start(false);
    const held = await import('./mcp-app-held');
    await held.forgetAccessMode('notion', 'ws');
    await held.handOverAfterConnect('notion', 'ws', 'token', '');
    await expect((await start(true)).getMcpAccessMode('/home', 'notion', 'ws')).resolves.toBe('read');
  });

  it.each([[true, 'write'], [false, 'none']])('reads the mode after a change to none in a locked run, refused %s, as %s', async (refused, read) => {
    await (await start(true)).setMcpAccessMode('/home', 'notion', 'ws', 'write');
    await start(false);
    refuses = refused;
    const change = await (await import('./mcp-app-held')).setConnectionAccessMode('notion', 'ws', 'none');
    expect(change.ok).toBe(!refused);
    await expect((await start(true)).getMcpAccessMode('/home', 'notion', 'ws')).resolves.toBe(read);
  });

  it.each([[true, ['A']], [false, ['A', 'B']]])('keeps the store’s pending sign-outs beside a locked run’s own, confirmed %s', async (confirmed, pending) => {
    await (await start(true)).addPendingLogout('A');
    const cancelled = await start(false);
    await cancelled.addPendingLogout('B');
    if (confirmed) await cancelled.removePendingLogout('B');
    await expect((await start(true)).listPendingLogouts()).resolves.toEqual(pending);
  });

  it('reads the store’s newer token over a copy the file could not drop', async () => {
    await (await start(false)).setRefreshToken('gmail', 'a', 'waiting');
    const next = await start(true);
    fs.chmodSync(home, 0o500);
    await next.setRefreshToken('gmail', 'a', 'newest').catch(() => {});
    await expect(next.getRefreshToken('gmail', 'a')).resolves.toBe('newest');
    fs.chmodSync(home, 0o700);
  });

  it('keeps the migration marker whatever the file says', async () => {
    await (await start(true)).markMcpAccessModeMigrated('/home');
    const [key] = [...store.keys()].filter((name) => name.includes('__migration_done__'));
    fs.mkdirSync(home, { recursive: true });
    fs.writeFileSync(`${home}/keychain-fallback.json`, JSON.stringify({ [JSON.stringify(key.split(/\/(.*)/s).slice(0, 2))]: null }));
    await expect((await start(true)).isMcpAccessModeMigrated('/home')).resolves.toBe(true);
  });
});

it('keeps the store’s own value over the file on macOS', async () => {
  on('darwin');
  await (await start(true)).setRefreshToken('gmail', 'a', 'old');
  await (await start(false)).setRefreshToken('gmail', 'a', 'new');
  await expect((await start(true)).getRefreshToken('gmail', 'a')).resolves.toBe('old');
});
