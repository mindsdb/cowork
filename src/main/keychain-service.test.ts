import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// keychain-service computes SERVICE_NAME at MODULE LOAD from buildKind(): prod
// keeps the historical unnamespaced 'cowork-oauth' (existing users' refresh
// tokens live there — changing it would orphan them), and every non-prod kind
// gets 'cowork-oauth-<kind>' so build kinds on one machine can't share tokens.
// That prod-vs-non-prod ternary is a safety-critical branch with no other test,
// so pin it directly: a flipped condition would either orphan prod tokens or
// leak tokens across channels.

const keytar = {
  getPassword: vi.fn().mockResolvedValue(null),
  setPassword: vi.fn().mockResolvedValue(undefined),
  deletePassword: vi.fn().mockResolvedValue(undefined),
};
// How many imports of keytar fail before one succeeds, as when its native binding cannot load.
const keytarImport = { failuresLeft: 0 };
vi.mock('keytar', () => ({
  get default() {
    if (keytarImport.failuresLeft > 0) {
      keytarImport.failuresLeft -= 1;
      throw new Error('native binding failed to load');
    }
    return keytar;
  },
}));

const buildKindMock = vi.fn();
vi.mock('./cowork-home', () => ({ buildKind: () => buildKindMock() }));

// keychain-fallback.ts has its own dedicated test file (keychain-fallback.test.ts)
// covering the real file-store behavior. Here it's mocked so these tests exercise
// only keychain-service's routing logic — whether it reaches for the fallback and
// with which (service, account) — without touching the filesystem or requiring a
// real `electron` module in this node-env test.
const fallback = {
  getFallbackPassword: vi.fn().mockReturnValue(null),
  setFallbackPassword: vi.fn(),
  deleteFallbackPassword: vi.fn(),
};
vi.mock('./keychain-fallback', () => fallback);

async function loadForKind(kind: string) {
  buildKindMock.mockReturnValue(kind);
  vi.resetModules(); // SERVICE_NAME is fixed at load, so re-import per kind
  return import('./keychain-service');
}

describe('keychain-service — per-channel service namespacing', () => {
  beforeEach(() => {
    keytarImport.failuresLeft = 0;
    keytar.getPassword.mockClear();
    keytar.setPassword.mockClear();
    keytar.deletePassword.mockClear();
    keytar.getPassword.mockResolvedValue(null);
    keytar.setPassword.mockResolvedValue(undefined);
    keytar.deletePassword.mockResolvedValue(undefined);
    fallback.getFallbackPassword.mockClear().mockReturnValue(null);
    fallback.setFallbackPassword.mockClear();
    fallback.deleteFallbackPassword.mockClear();
  });

  it('prod: keeps the historical unnamespaced "cowork-oauth" service', async () => {
    const svc = await loadForKind('prod');
    await svc.getRefreshToken('gmail', 'a@b.com');
    expect(keytar.getPassword).toHaveBeenCalledWith('cowork-oauth', 'gmail:a@b.com');
  });

  it.each(['dev', 'preview', 'stable'])(
    'non-prod %s: namespaces the service as cowork-oauth-<kind>',
    async (kind) => {
      const svc = await loadForKind(kind);
      await svc.setRefreshToken('gmail', 'a@b.com', 'tok');
      expect(keytar.setPassword).toHaveBeenCalledWith(`cowork-oauth-${kind}`, 'gmail:a@b.com', 'tok');
    },
  );

  describe('a named dev run (make dev RUN=<name>)', () => {
    afterEach(() => {
      vi.unstubAllEnvs();
    });

    async function loadForRun(name: string) {
      vi.stubEnv('COWORK_DEV_RUN', name);
      vi.stubEnv('COWORK_SERVER_PORT', '26867');
      vi.stubEnv('COWORK_DEV_HOME', `/Users/dev/.cowork-factory-${name}`);
      return loadForKind('dev');
    }

    it('keeps its refresh tokens in cowork-oauth-dev-<name>', async () => {
      const svc = await loadForRun('devruns');
      await svc.setRefreshToken('gmail', 'a@b.com', 'tok');
      expect(keytar.setPassword).toHaveBeenCalledWith('cowork-oauth-dev-devruns', 'gmail:a@b.com', 'tok');
    });

    it('keeps its MCP access modes in cowork-mcp-access-mode-dev-<name>', async () => {
      const svc = await loadForRun('devruns');
      await svc.setMcpAccessMode('/root', 'notion', 'Work', 'read');
      expect(keytar.setPassword).toHaveBeenCalledWith('cowork-mcp-access-mode-dev-devruns', expect.stringContaining('|notion:Work'), 'read');
    });

    it('a plain dev run keeps cowork-oauth-dev and cowork-mcp-access-mode-dev', async () => {
      vi.stubEnv('COWORK_DEV_RUN', '');
      const svc = await loadForKind('dev');
      await svc.setRefreshToken('gmail', 'a@b.com', 'tok');
      await svc.setMcpAccessMode('/root', 'notion', 'Work', 'read');
      expect(keytar.setPassword.mock.calls.map((call) => call[0])).toEqual(['cowork-oauth-dev', 'cowork-mcp-access-mode-dev']);
    });
  });

  it('delete routes through the same namespaced service', async () => {
    const svc = await loadForKind('preview');
    await svc.deleteRefreshToken('slack', 'x@y.com');
    expect(keytar.deletePassword).toHaveBeenCalledWith('cowork-oauth-preview', 'slack:x@y.com');
  });

  /** A stand-in keychain that stores what is written, per (service, account). */
  function storingKeytar(): Map<string, string> {
    const entries = new Map<string, string>();
    keytar.getPassword.mockImplementation(async (svc: string, acct: string) => entries.get(`${svc}/${acct}`) ?? null);
    keytar.setPassword.mockImplementation(async (svc: string, acct: string, v: string) => { entries.set(`${svc}/${acct}`, v); });
    keytar.deletePassword.mockImplementation(async (svc: string, acct: string) => { entries.delete(`${svc}/${acct}`); });
    return entries;
  }

  it('keeps an MCP access mode per store root, in a service of its own', async () => {
    const entries = storingKeytar();
    const svc = await loadForKind('prod');
    await svc.setMcpAccessMode('/home/.cowork', 'notion', 'ws', 'write');
    await svc.setMcpAccessMode('/home/.cowork/accounts/b', 'notion', 'ws', 'read');

    await expect(svc.getMcpAccessMode('/home/.cowork', 'notion', 'ws')).resolves.toBe('write');
    await expect(svc.getMcpAccessMode('/home/.cowork/accounts/b', 'notion', 'ws')).resolves.toBe('read');
    for (const key of entries.keys()) {
      expect(key).toMatch(/^cowork-mcp-access-mode\/[0-9a-f]{32}\|notion:ws$/);
      expect(key).not.toContain('/home');
    }

    await svc.deleteMcpAccessMode('/home/.cowork/accounts/b', 'notion', 'ws');
    await expect(svc.getMcpAccessMode('/home/.cowork', 'notion', 'ws')).resolves.toBe('write');
    await expect(svc.getMcpAccessMode('/home/.cowork/accounts/b', 'notion', 'ws')).resolves.toBeNull();
  });

  it('keeps the migration marker per store root', async () => {
    storingKeytar();
    const svc = await loadForKind('preview');

    await svc.markMcpAccessModeMigrated('/home/.cowork');

    await expect(svc.isMcpAccessModeMigrated('/home/.cowork')).resolves.toBe(true);
    await expect(svc.isMcpAccessModeMigrated('/home/.cowork/accounts/b')).resolves.toBe(false);
    expect(keytar.setPassword).toHaveBeenCalledWith('cowork-mcp-access-mode-preview', expect.stringMatching(/^__migration_done__\|[0-9a-f]{32}$/), '1');
  });

  it('reads that start together all reach the same keychain', async () => {
    storingKeytar();
    const svc = await loadForKind('dev');
    // Accounts no real keychain holds, so a read that misses this mock finds nothing anywhere.
    await svc.setRefreshToken('probe-engine', 'first@probe.invalid', 'one');
    await svc.setRefreshToken('probe-engine', 'second@probe.invalid', 'two');

    const tokens = await Promise.all([
      svc.getRefreshToken('probe-engine', 'first@probe.invalid'),
      svc.getRefreshToken('probe-engine', 'second@probe.invalid'),
    ]);

    expect(tokens).toEqual(['one', 'two']);
  });

  it('tries the keychain again after keytar failed to load once', async () => {
    storingKeytar();
    const svc = await loadForKind('dev');
    keytarImport.failuresLeft = 1;

    await svc.setRefreshToken('probe-engine', 'third@probe.invalid', 'kept-in-file');
    await svc.setRefreshToken('probe-engine', 'third@probe.invalid', 'three');

    expect(fallback.setFallbackPassword).toHaveBeenCalledTimes(1);
    expect(keytar.setPassword).toHaveBeenCalledWith('cowork-oauth-dev', 'probe-engine:third@probe.invalid', 'three');
  });
});

// keytar throws (rather than returning null) when the OS secure-store
// backend itself is unreachable — most commonly a Linux desktop with no
// Secret Service provider running. These pin the file-fallback behavior
// that covers that case for every export, refresh tokens and the ENG-1241
// static credentials/generation marker alike, since they all share the
// same getPassword/setPassword/deletePassword seam.
describe('keychain-service — file fallback when keytar is unavailable', () => {
  beforeEach(() => {
    // mockClear() alone would leave a mockRejectedValue set by a prior test
    // in place (it only clears call history, not the implementation), so
    // each mock's default resolution is restated explicitly here too.
    keytar.getPassword.mockClear().mockResolvedValue(null);
    keytar.setPassword.mockClear().mockResolvedValue(undefined);
    keytar.deletePassword.mockClear().mockResolvedValue(undefined);
    fallback.getFallbackPassword.mockClear().mockReturnValue(null);
    fallback.setFallbackPassword.mockClear();
    fallback.deleteFallbackPassword.mockClear();
  });

  it('getRefreshToken reads from the fallback when keytar.getPassword throws', async () => {
    keytar.getPassword.mockRejectedValue(new Error('no Secret Service provider'));
    fallback.getFallbackPassword.mockReturnValue('fallback-token');
    const svc = await loadForKind('prod');
    await expect(svc.getRefreshToken('gmail', 'a@b.com')).resolves.toBe('fallback-token');
    expect(fallback.getFallbackPassword).toHaveBeenCalledWith('cowork-oauth', 'gmail:a@b.com');
  });

  it('getRefreshToken checks the fallback when keytar succeeds but finds nothing', async () => {
    // Covers continuity across an outage: a token written to the fallback
    // while keytar was throwing must still be found once keytar recovers
    // and starts answering (with null, since it never received the write).
    keytar.getPassword.mockResolvedValue(null);
    fallback.getFallbackPassword.mockReturnValue('written-during-outage');
    const svc = await loadForKind('prod');
    await expect(svc.getRefreshToken('gmail', 'a@b.com')).resolves.toBe('written-during-outage');
  });

  it('setRefreshToken writes to the fallback when keytar.setPassword throws', async () => {
    keytar.setPassword.mockRejectedValue(new Error('no Secret Service provider'));
    const svc = await loadForKind('prod');
    await svc.setRefreshToken('gmail', 'a@b.com', 'tok');
    expect(fallback.setFallbackPassword).toHaveBeenCalledWith('cowork-oauth', 'gmail:a@b.com', 'tok');
  });

  it('setRefreshToken clears a stale fallback entry once a real keytar write succeeds', async () => {
    const svc = await loadForKind('prod');
    await svc.setRefreshToken('gmail', 'a@b.com', 'tok');
    expect(fallback.deleteFallbackPassword).toHaveBeenCalledWith('cowork-oauth', 'gmail:a@b.com');
    expect(fallback.setFallbackPassword).not.toHaveBeenCalled();
  });

  it('deleteRefreshToken clears the fallback even when keytar.deletePassword throws', async () => {
    keytar.deletePassword.mockRejectedValue(new Error('no Secret Service provider'));
    const svc = await loadForKind('prod');
    await expect(svc.deleteRefreshToken('gmail', 'a@b.com')).resolves.toBeUndefined();
    expect(fallback.deleteFallbackPassword).toHaveBeenCalledWith('cowork-oauth', 'gmail:a@b.com');
  });

  it('the ENG-1241 static-credential exports share the same fallback plumbing', async () => {
    keytar.getPassword.mockRejectedValue(new Error('no Secret Service provider'));
    fallback.getFallbackPassword.mockReturnValue('client-secret-value');
    const svc = await loadForKind('prod');
    await expect(svc.getStaticCredential('GITHUB_CLIENT_SECRET')).resolves.toBe('client-secret-value');
    expect(fallback.getFallbackPassword).toHaveBeenCalledWith('cowork-oauth', 'GITHUB_CLIENT_SECRET');
  });

  it('getGenerationMarker falls back the same way as any other entry', async () => {
    keytar.getPassword.mockRejectedValue(new Error('no Secret Service provider'));
    fallback.getFallbackPassword.mockReturnValue('generation-hash');
    const svc = await loadForKind('prod');
    await expect(svc.getGenerationMarker()).resolves.toBe('generation-hash');
    expect(fallback.getFallbackPassword).toHaveBeenCalledWith('cowork-oauth', '__generation__');
  });
});

describe('keychain-service — pending sign-outs', () => {
  it('never loses a token added while another is being removed', async () => {
    const entries = new Map<string, string>();
    // Every keychain call yields, and the remove's index write ('[]') is the
    // slowest, so without ordering it lands after the add's and drops rt-b.
    keytar.getPassword.mockImplementation(async (_s: string, a: string) => { await new Promise((r) => setTimeout(r, 1)); return entries.get(a) ?? null; });
    keytar.setPassword.mockImplementation(async (_s: string, a: string, v: string) => { await new Promise((r) => setTimeout(r, v === '[]' ? 10 : 1)); entries.set(a, v); });
    keytar.deletePassword.mockImplementation(async (_s: string, a: string) => { await new Promise((r) => setTimeout(r, 1)); return entries.delete(a); });
    const svc = await loadForKind('prod');
    await svc.addPendingLogout('rt-a');

    await Promise.all([svc.removePendingLogout('rt-a'), svc.addPendingLogout('rt-b')]);

    expect(await svc.listPendingLogouts()).toEqual(['rt-b']);
  });

  it('holds several tokens, lists them, and forgets each one on its own', async () => {
    const entries = new Map<string, string>();
    keytar.getPassword.mockImplementation(async (_s: string, a: string) => entries.get(a) ?? null);
    keytar.setPassword.mockImplementation(async (_s: string, a: string, v: string) => { entries.set(a, v); });
    keytar.deletePassword.mockImplementation(async (_s: string, a: string) => entries.delete(a));
    const svc = await loadForKind('prod');

    await svc.addPendingLogout('rt-one');
    await svc.addPendingLogout('rt-two');
    await svc.addPendingLogout('rt-one');
    expect(await svc.listPendingLogouts()).toEqual(['rt-one', 'rt-two']);

    await svc.removePendingLogout('rt-one');
    expect(await svc.listPendingLogouts()).toEqual(['rt-two']);
    // Each token under its own entry, so no single value grows past the
    // Windows credential size limit; none of the account names holds a token.
    expect([...entries.keys()].every((account) => account.startsWith('pending-logout:'))).toBe(true);
    expect([...entries.keys()].some((account) => account.includes('rt-'))).toBe(false);
  });
});

describe('keychain-service — a Linux password store that asks the user', () => {
  const realPlatform = process.platform;
  const on = (platform: NodeJS.Platform) => Object.defineProperty(process, 'platform', { value: platform, configurable: true });
  /* The store's own answer to each write, in the order the writes reach it. */
  let asks: { resolve: () => void; reject: (err: Error) => void }[];
  const settled = () => new Promise((resolve) => setTimeout(resolve, 0));

  beforeEach(() => {
    asks = [];
    keytarImport.failuresLeft = 0;
    keytar.getPassword.mockReset().mockResolvedValue(null);
    keytar.deletePassword.mockReset().mockResolvedValue(undefined);
    keytar.setPassword.mockReset().mockImplementation(() => new Promise<void>((resolve, reject) => { asks.push({ resolve, reject }); }));
    fallback.getFallbackPassword.mockReset().mockReturnValue(null);
    fallback.setFallbackPassword.mockReset();
    fallback.deleteFallbackPassword.mockReset();
  });
  afterEach(() => {
    on(realPlatform);
    keytar.setPassword.mockReset().mockResolvedValue(undefined);
  });

  it('gives the store one write at a time, and a read waits its turn', async () => {
    on('linux');
    const svc = await loadForKind('preview');
    const writes = ['a', 'b'].map((name) => svc.setRefreshToken('gmail', name, `token-${name}`));
    const read = svc.getRefreshToken('gmail', 'c');
    await settled();
    expect(asks).toHaveLength(1);
    expect(keytar.getPassword).not.toHaveBeenCalled();

    asks[0].resolve();
    await settled();
    expect(asks).toHaveLength(2);
    asks[1].resolve();
    await Promise.all([...writes, read]);

    expect(keytar.setPassword.mock.calls.map((call) => call[2])).toEqual(['token-a', 'token-b']);
    expect(keytar.getPassword).toHaveBeenCalledTimes(1);
    expect(fallback.setFallbackPassword).not.toHaveBeenCalled();
  });

  it('asks once: after a cancel, the writes that wait and later ones go to the fallback', async () => {
    on('linux');
    const svc = await loadForKind('preview');
    const writes = ['a', 'b', 'c'].map((name) => svc.setRefreshToken('gmail', name, `token-${name}`));
    await settled();
    asks[0].reject(new Error('Cancelled'));
    await Promise.all(writes);
    await svc.setRefreshToken('gmail', 'd', 'token-d');

    expect(keytar.setPassword).toHaveBeenCalledTimes(1);
    expect(fallback.setFallbackPassword.mock.calls.map((call) => call[2])).toEqual(['token-a', 'token-b', 'token-c', 'token-d']);
  });

  it('reads the fallback before an older value in the store', async () => {
    on('linux');
    keytar.getPassword.mockResolvedValue('older');
    fallback.getFallbackPassword.mockReturnValue('newer');
    const svc = await loadForKind('preview');
    await expect(svc.getRefreshToken('gmail', 'a')).resolves.toBe('newer');
  });

  it.each(['darwin', 'win32'] as const)('leaves %s as it was: calls go together, and each write tries the store', async (platform) => {
    on(platform);
    const svc = await loadForKind('preview');
    const writes = ['a', 'b'].map((name) => svc.setRefreshToken('gmail', name, `token-${name}`));
    await settled();
    expect(asks).toHaveLength(2);
    asks.forEach((ask) => ask.reject(new Error('locked')));
    await Promise.all(writes);
    const later = svc.setRefreshToken('gmail', 'c', 'token-c');
    await settled();
    expect(asks).toHaveLength(3);
    asks[2].resolve();
    await later;
  });
});
