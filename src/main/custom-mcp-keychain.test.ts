import { describe, it, expect, vi, beforeEach } from 'vitest';

/* On Linux, opening the store writes an entry of its own, which password-store.test.ts covers. */
Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true });

/** The OS keychain as keytar sees it: service -> account -> password. */
const os = vi.hoisted(() => ({ entries: new Map<string, Map<string, string>>(), fail: null as null | 'get' | 'set' | 'delete' | 'find', importFailuresLeft: 0 }));
function service(name: string): Map<string, string> {
  if (!os.entries.has(name)) os.entries.set(name, new Map());
  return os.entries.get(name)!;
}
vi.mock('keytar', () => {
  const calls = {
    getPassword: async (svc: string, account: string) => {
      if (os.fail === 'get') throw new Error('locked');
      return service(svc).get(account) ?? null;
    },
    setPassword: async (svc: string, account: string, password: string) => {
      if (os.fail === 'set') throw new Error('locked');
      service(svc).set(account, password);
    },
    deletePassword: async (svc: string, account: string) => {
      if (os.fail === 'delete') throw new Error('locked');
      return service(svc).delete(account);
    },
    findCredentials: async (svc: string) => {
      if (os.fail === 'find') throw new Error('no secret service');
      return [...service(svc).entries()].map(([account, password]) => ({ account, password }));
    },
  };
  return {
    // An import fails while importFailuresLeft lasts, as when keytar's native binding cannot load.
    get default() {
      if (os.importFailuresLeft > 0) {
        os.importFailuresLeft -= 1;
        throw new Error('native binding failed to load');
      }
      return calls;
    },
  };
});
vi.mock('./cowork-home', () => ({ buildKind: () => 'dev' }));
const fallback = vi.hoisted(() => ({ getFallbackPassword: vi.fn(), setFallbackPassword: vi.fn(), deleteFallbackPassword: vi.fn() }));
vi.mock('./keychain-fallback', () => fallback);

import {
  checkKeychain, CustomMcpKeychainError, deleteConnection, deletePart, listConnectionIds, readPart, writePart,
} from './custom-mcp-keychain';

const SERVICE = 'cowork-custom-mcp-dev';
const ROOT = '/home/user/.cowork';
const OTHER_ROOT = '/home/user/.cowork/orgs/acme';
const ID = `cm-${'0'.repeat(32)}`;
const OTHER_ID = `cm-${'1'.repeat(32)}`;

function accounts(): string[] {
  return [...service(SERVICE).keys()];
}

beforeEach(() => {
  os.entries.clear();
  os.fail = null;
  os.importFailuresLeft = 0;
  vi.clearAllMocks();
});

describe('custom MCP keychain entries', () => {
  it('reads back a short value and a value longer than one piece', async () => {
    const long = 'x'.repeat(4000);
    await writePart(ROOT, ID, 'settings', '{"a":1}');
    await writePart(ROOT, ID, 'tools', long);

    expect(await readPart(ROOT, ID, 'settings')).toBe('{"a":1}');
    expect(await readPart(ROOT, ID, 'tools')).toBe(long);
    expect(accounts().filter((account) => account.includes('|tools#'))).toHaveLength(3);
  });

  it('keeps every piece under the Windows limit in bytes, and multibyte text whole across pieces', async () => {
    // Three- and four-byte characters, so piece boundaries fall inside them.
    const text = '中'.repeat(1500) + '😀'.repeat(700);
    await writePart(ROOT, ID, 'tools', text);

    expect(await readPart(ROOT, ID, 'tools')).toBe(text);
    const pieces = accounts().filter((account) => account.includes('|tools#')).map((account) => service(SERVICE).get(account)!);
    expect(pieces.every((piece) => /^[A-Za-z0-9+/=]*$/.test(piece))).toBe(true);
    expect(Math.max(...pieces.map((piece) => Buffer.byteLength(piece, 'utf8')))).toBeLessThanOrEqual(2560);
  });

  it('reads an empty value as empty, not as absent', async () => {
    await writePart(ROOT, ID, 'tools', '');
    expect(await readPart(ROOT, ID, 'tools')).toBe('');
  });

  it('reads a missing piece as unusable, never as a shorter value', async () => {
    await writePart(ROOT, ID, 'tools', 'y'.repeat(4000));
    service(SERVICE).delete(accounts().find((account) => account.endsWith('#2'))!);

    expect(await readPart(ROOT, ID, 'tools')).toBeNull();
  });

  it('reads a piece that is not base64 as unusable', async () => {
    await writePart(ROOT, ID, 'settings', '{"a":1}');
    service(SERVICE).set(accounts().find((account) => account.includes('|settings#'))!, 'not base64!');

    expect(await readPart(ROOT, ID, 'settings')).toBeNull();
  });

  it('reads pieces of another generation as unusable', async () => {
    await writePart(ROOT, ID, 'tools', 'first');
    const count = accounts().find((account) => account.endsWith('|tools'))!;
    const firstCount = service(SERVICE).get(count)!;
    await writePart(ROOT, ID, 'tools', 'second');
    // The count entry put back to the first generation, whose pieces are gone.
    service(SERVICE).set(count, firstCount);

    expect(await readPart(ROOT, ID, 'tools')).toBeNull();
  });

  it('removes the previous generation once a rewrite is complete', async () => {
    await writePart(ROOT, ID, 'tools', 'z'.repeat(4000));
    await writePart(ROOT, ID, 'tools', 'short');

    expect(accounts().filter((account) => account.includes('|tools#'))).toHaveLength(1);
    expect(await readPart(ROOT, ID, 'tools')).toBe('short');
  });

  it('keeps two store roots apart', async () => {
    await writePart(ROOT, ID, 'settings', 'mine');
    await writePart(OTHER_ROOT, ID, 'settings', 'theirs');

    expect(await readPart(ROOT, ID, 'settings')).toBe('mine');
    expect(await readPart(OTHER_ROOT, ID, 'settings')).toBe('theirs');
    expect(await listConnectionIds(ROOT)).toEqual([ID]);
  });

  it('deletes every entry of one connection and nothing of another', async () => {
    await writePart(ROOT, ID, 'settings', 's');
    await writePart(ROOT, ID, 'refresh', 'r'.repeat(1500));
    await writePart(ROOT, OTHER_ID, 'settings', 'other');
    await writePart(OTHER_ROOT, ID, 'settings', 'other root');

    await deleteConnection(ROOT, ID);

    expect(await listConnectionIds(ROOT)).toEqual([OTHER_ID]);
    expect(await readPart(OTHER_ROOT, ID, 'settings')).toBe('other root');
  });

  it.each(['get', 'set', 'find'] as const)('raises its own error when keytar fails to %s, never using the fallback file', async (step) => {
    await writePart(ROOT, ID, 'settings', 's');
    os.fail = step;

    const run = step === 'set' ? writePart(ROOT, ID, 'settings', 't') : step === 'get' ? readPart(ROOT, ID, 'settings') : checkKeychain();

    await expect(run).rejects.toBeInstanceOf(CustomMcpKeychainError);
    expect(fallback.getFallbackPassword).not.toHaveBeenCalled();
    expect(fallback.setFallbackPassword).not.toHaveBeenCalled();
  });

  it('deletes pieces before count entries, so a delete that stops part-way leaves an unusable set', async () => {
    await writePart(ROOT, ID, 'settings', 's'.repeat(4000));
    await writePart(ROOT, ID, 'tools', '[]');
    const keytar = (await import('keytar')).default;
    const order: string[] = [];
    const original = keytar.deletePassword;
    keytar.deletePassword = async (svc: string, account: string) => {
      order.push(account);
      return original(svc, account);
    };
    try {
      await deleteConnection(ROOT, ID);
    } finally {
      keytar.deletePassword = original;
    }

    const firstCount = order.findIndex((account) => !account.includes('#'));
    expect(firstCount).toBe(order.filter((account) => account.includes('#')).length);
  });

  it('removes one part entirely and leaves the others', async () => {
    await writePart(ROOT, ID, 'refresh', 'r'.repeat(4000));
    await writePart(ROOT, ID, 'settings', 's');

    await deletePart(ROOT, ID, 'refresh');

    expect(accounts().filter((account) => account.includes('|refresh'))).toEqual([]);
    expect(await readPart(ROOT, ID, 'settings')).toBe('s');
  });

  it('reports a delete that fails', async () => {
    await writePart(ROOT, ID, 'settings', 's');
    os.fail = 'delete';

    await expect(deleteConnection(ROOT, ID)).rejects.toBeInstanceOf(CustomMcpKeychainError);
  });

  it('uses a service of its own per build kind', async () => {
    await writePart(ROOT, ID, 'settings', 's');
    expect([...os.entries.keys()]).toEqual([SERVICE]);
  });
});

describe('keychain calls that start together', () => {
  it('all reach the same keychain', async () => {
    // An id no real keychain holds, so a call that misses this mock finds nothing anywhere.
    const fresh = `cm-${'d'.repeat(32)}`;
    await writePart(ROOT, fresh, 'tools', '["search"]');
    await writePart(ROOT, fresh, 'settings', '{"label":"Tracker"}');

    const [tools, settings] = await Promise.all([readPart(ROOT, fresh, 'tools'), readPart(ROOT, fresh, 'settings')]);

    expect([tools, settings]).toEqual(['["search"]', '{"label":"Tracker"}']);
  });

  it('tries keytar again after it failed to load once', async () => {
    vi.resetModules();
    const fresh = await import('./custom-mcp-keychain');
    os.importFailuresLeft = 1;

    await expect(fresh.writePart(ROOT, ID, 'settings', 'first')).rejects.toThrow('the keychain could not be opened');
    await fresh.writePart(ROOT, ID, 'settings', 'second');

    expect(await fresh.readPart(ROOT, ID, 'settings')).toBe('second');
  });
});

describe('a named dev run (make dev RUN=<name>)', () => {
  it('keeps its custom MCP entries in cowork-custom-mcp-dev-<name>', async () => {
    vi.stubEnv('COWORK_DEV_RUN', 'devruns');
    vi.stubEnv('COWORK_SERVER_PORT', '26867');
    vi.stubEnv('COWORK_DEV_HOME', '/Users/dev/.cowork-factory-devruns');
    try {
      vi.resetModules(); // SERVICE_NAME is fixed at load
      const named = await import('./custom-mcp-keychain');
      await named.writePart(ROOT, ID, 'settings', '{"a":1}');
      expect([...os.entries.keys()]).toEqual(['cowork-custom-mcp-dev-devruns']);
    } finally {
      vi.unstubAllEnvs();
      vi.resetModules();
    }
  });
});
