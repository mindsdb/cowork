import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import { vi } from 'vitest';

// Same isolation pattern as token-store.test.ts: a real temp directory per
// test run, rather than mocking fs, so writeFileSync's mode:0o600 and
// mkdirSync's recursive behavior are exercised for real. Only the read of the
// Linux mount table is faked, where a case says it fails.
const h = vi.hoisted(() => {
  const base = `${process.env.TMPDIR || '/tmp'}/keychain-fallback-test-${process.pid}`;
  // `refusedHome`: a second home, for the one case that records a refusal, which outlives the case.
  return { userData: `${base}/userData`, home: `${base}/cowork-home`, refusedHome: `${base}/refused-home`, homeIsRefused: { value: false } };
});

vi.mock('electron', () => ({ app: { getPath: () => h.userData } }));
vi.mock('./cowork-home', () => ({ coworkHome: () => (h.homeIsRefused.value ? h.refusedHome : h.home) }));

/* The real reader, except where a test says Windows won't run the owner read
 * of the store, as where AppLocker blocks PowerShell in a home outside the
 * profile that the walk has not checked. */
const unread = vi.hoisted(() => ({ store: false, io: false }));
/* Whether the home is refused (refusalOfHome in private-files.ts), as one
 * that is the top of another account's FUSE mount is on Linux. */
const refused = vi.hoisted(() => ({ home: false }));
/* How many of the next reads of the store, and of the next checks of its
 * home, run as on Linux while each read of the mount table fails, as one read
 * fails with EMFILE where the process runs out of descriptors; every other
 * check, the write's own included, reads the table as the host does. */
const tableUnread = vi.hoisted(() => ({ reads: 0, homeChecks: 0, failing: false }));
vi.mock('fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('fs')>();
  const readFileSync = ((...args: Parameters<typeof actual.readFileSync>) => {
    if (tableUnread.failing && args[0] === '/proc/self/mountinfo') throw Object.assign(new Error("EMFILE: too many open files, open '/proc/self/mountinfo'"), { code: 'EMFILE' });
    return actual.readFileSync(...args);
  }) as typeof actual.readFileSync;
  const mocked = { ...actual, readFileSync };
  return { ...mocked, default: mocked };
});
vi.mock('./private-files', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./private-files')>();
  const whileTableUnread = <T>(run: () => T): T => {
    tableUnread.failing = true;
    try {
      return run();
    } finally {
      tableUnread.failing = false;
    }
  };
  const readOwnTextFileSync: typeof actual.readOwnTextFileSync = (file, options) => {
    if (unread.io) throw Object.assign(new Error("read failed"), { code: "EIO" });
    if (unread.store) throw new actual.OwnerUnread(String(file));
    if (tableUnread.reads === 0) return actual.readOwnTextFileSync(file, options);
    tableUnread.reads -= 1;
    return whileTableUnread(() => actual.readOwnTextFileSync(file, { ...options, platform: 'linux' }));
  };
  const throwIfHomeRefused: typeof actual.throwIfHomeRefused = (home) => {
    if (refused.home) throw new actual.PrivateFolderError('another-owner', home);
    if (tableUnread.homeChecks === 0) return actual.throwIfHomeRefused(home);
    tableUnread.homeChecks -= 1;
    const refusal = whileTableUnread(() => actual.refusalOfHome(home, { platform: 'linux' }));
    if (refusal !== null) throw refusal;
  };
  return { ...actual, readOwnTextFileSync, throwIfHomeRefused };
});

import { getFallbackPassword, setFallbackPassword, setFallbackDeleted, deleteFallbackPassword, waitingAccounts, waitingChange } from './keychain-fallback';

const STORE_FILE = path.join(h.home, 'keychain-fallback.json');

beforeEach(() => {
  fs.rmSync(path.dirname(h.userData), { recursive: true, force: true });
  fs.mkdirSync(h.userData, { recursive: true });
  fs.mkdirSync(h.home, { recursive: true });
});

afterEach(() => {
  unread.store = false;
  unread.io = false;
  refused.home = false;
  tableUnread.reads = 0;
  tableUnread.homeChecks = 0;
  h.homeIsRefused.value = false;
  fs.rmSync(path.dirname(h.userData), { recursive: true, force: true });
});

describe('keychain-fallback', () => {
  it('returns null for an entry that was never set', () => {
    expect(getFallbackPassword('cowork-oauth', 'gmail:a@b.com')).toBeNull();
  });

  it('round-trips a value through set/get', () => {
    setFallbackPassword('cowork-oauth', 'gmail:a@b.com', 'refresh-token-value');
    expect(getFallbackPassword('cowork-oauth', 'gmail:a@b.com')).toBe('refresh-token-value');
  });

  it('tells a delete that waits from no change and from a value it can’t read', () => {
    setFallbackPassword('cowork-oauth', 'a', 'one');
    setFallbackDeleted('cowork-oauth', 'b');
    expect(['a', 'b', 'c'].map((account) => waitingChange('cowork-oauth', account))).toEqual(['one', null, undefined]);
    expect(getFallbackPassword('cowork-oauth', 'b')).toBeNull();
    fs.writeFileSync(STORE_FILE, JSON.stringify({ [JSON.stringify(['cowork-oauth', 'a'])]: 'broken' }));
    expect(waitingChange('cowork-oauth', 'a')).toBeUndefined();
  });

  it('lists the accounts of one service, past a key it never wrote', () => {
    setFallbackPassword('cowork-oauth', 'a', 'one');
    setFallbackDeleted('cowork-oauth', 'b');
    setFallbackPassword('cowork-oauth-dev', 'c', 'three');
    const store = JSON.parse(fs.readFileSync(STORE_FILE, 'utf8'));
    fs.writeFileSync(STORE_FILE, JSON.stringify({ ...store, '["cowork-oauth",': 'x', '["cowork-oauth",7]': 'x', other: 'x' }));
    expect(waitingAccounts('cowork-oauth')).toEqual(['a', 'b']);
  });

  it('never stores the plaintext value on disk', () => {
    setFallbackPassword('cowork-oauth', 'gmail:a@b.com', 'super-secret-refresh-token');
    const onDisk = fs.readFileSync(STORE_FILE, 'utf8');
    expect(onDisk).not.toContain('super-secret-refresh-token');
  });

  it('writes the store file as 0600', () => {
    setFallbackPassword('cowork-oauth', 'gmail:a@b.com', 'tok');
    const mode = fs.statSync(STORE_FILE).mode & 0o777;
    expect(mode).toBe(0o600);
  });

  it('keeps distinct (service, account) pairs from colliding', () => {
    setFallbackPassword('cowork-oauth', 'gmail:a@b.com', 'value-1');
    setFallbackPassword('cowork-oauth-preview', 'gmail:a@b.com', 'value-2');
    setFallbackPassword('cowork-oauth', 'GITHUB_CLIENT_SECRET', 'value-3');
    expect(getFallbackPassword('cowork-oauth', 'gmail:a@b.com')).toBe('value-1');
    expect(getFallbackPassword('cowork-oauth-preview', 'gmail:a@b.com')).toBe('value-2');
    expect(getFallbackPassword('cowork-oauth', 'GITHUB_CLIENT_SECRET')).toBe('value-3');
  });

  it('deletes an entry without disturbing others in the same store', () => {
    setFallbackPassword('cowork-oauth', 'gmail:a@b.com', 'keep-me');
    setFallbackPassword('cowork-oauth', 'linear:x@y.com', 'delete-me');
    deleteFallbackPassword('cowork-oauth', 'linear:x@y.com');
    expect(getFallbackPassword('cowork-oauth', 'linear:x@y.com')).toBeNull();
    expect(getFallbackPassword('cowork-oauth', 'gmail:a@b.com')).toBe('keep-me');
  });

  it('deleting an entry that never existed is a no-op, not an error', () => {
    expect(() => deleteFallbackPassword('cowork-oauth', 'never:set')).not.toThrow();
  });

  /* The store may be the user's own. Read as empty, a set would replace every
   * other entry with its own. */
  it('leaves all accounts intact after a transient read failure', () => {
    setFallbackPassword('service', 'a', 'first');
    setFallbackPassword('service', 'b', 'second');
    unread.io = true;
    expect(() => setFallbackPassword('service', 'a', 'replacement')).toThrow('read failed');
    unread.io = false;
    expect(getFallbackPassword('service', 'a')).toBe('first');
    expect(getFallbackPassword('service', 'b')).toBe('second');
  });

  it('finds no entry, writes nothing and deletes nothing in a store whose owner Windows could not report', async () => {
    setFallbackPassword('cowork-oauth', 'gmail:a@b.com', 'keep-me');
    setFallbackPassword('cowork-oauth', 'linear:x@y.com', 'keep-me-too');
    const before = fs.readFileSync(STORE_FILE, 'utf8');
    unread.store = true;

    expect(getFallbackPassword('cowork-oauth', 'gmail:a@b.com')).toBeNull();
    expect(() => setFallbackPassword('cowork-oauth', 'github:c@d.com', 'new')).toThrow((await import('./private-files')).OwnerUnread);
    expect(() => deleteFallbackPassword('cowork-oauth', 'linear:x@y.com')).not.toThrow();

    expect(fs.readFileSync(STORE_FILE, 'utf8')).toBe(before);
    unread.store = false;
    expect(getFallbackPassword('cowork-oauth', 'linear:x@y.com')).toBe('keep-me-too');
  });

  it('lists no change and records no delete in a store it can’t read, without an error', () => {
    setFallbackPassword('cowork-oauth', 'gmail:a@b.com', 'keep-me');
    const before = fs.readFileSync(STORE_FILE, 'utf8');
    unread.store = true;
    expect(waitingAccounts('cowork-oauth')).toEqual([]);
    expect(waitingChange('cowork-oauth', 'gmail:a@b.com')).toBeUndefined();
    expect(() => setFallbackDeleted('cowork-oauth', 'gmail:a@b.com')).not.toThrow();
    unread.store = false;
    expect(fs.readFileSync(STORE_FILE, 'utf8')).toBe(before);
  });

  /* On Linux, a check that can't read the mount table can't tell whether
   * another account's FUSE mount serves the store, so the store is left
   * unread, as one whose owner Windows could not report. The write reads the
   * table again a moment later, and that read may work: read as empty, the
   * store would be replaced by the one entry being set. */
  it.each([
    ['its reader', () => { tableUnread.reads = 1; }],
    ['the check of its home', () => { tableUnread.homeChecks = 1; }],
  ])('finds no entry, writes nothing and deletes nothing in a store where %s could not read the Linux mount table', async (_case, failNext) => {
    setFallbackPassword('cowork-oauth', 'gmail:a@b.com', 'keep-me');
    setFallbackPassword('cowork-oauth', 'linear:x@y.com', 'keep-me-too');
    const before = fs.readFileSync(STORE_FILE, 'utf8');
    const { OwnerUnread } = await import('./private-files');

    failNext();
    expect(getFallbackPassword('cowork-oauth', 'gmail:a@b.com')).toBeNull();
    failNext();
    expect(() => setFallbackPassword('cowork-oauth', 'github:c@d.com', 'new')).toThrow(OwnerUnread);
    failNext();
    expect(() => deleteFallbackPassword('cowork-oauth', 'linear:x@y.com')).not.toThrow();

    expect([tableUnread.reads, tableUnread.homeChecks]).toEqual([0, 0]);
    expect(fs.readFileSync(STORE_FILE, 'utf8')).toBe(before);
    expect(['gmail:a@b.com', 'linear:x@y.com', 'github:c@d.com'].map((account) => getFallbackPassword('cowork-oauth', account))).toEqual(['keep-me', 'keep-me-too', null]);
  });

  /* That account's daemon would serve a store of its own and get every
   * secret written there. */
  it('finds no entry in, and writes none to, a store in a home that is refused', () => {
    setFallbackPassword('cowork-oauth', 'gmail:a@b.com', 'before');
    const before = fs.readFileSync(STORE_FILE, 'utf8');
    refused.home = true;

    expect(getFallbackPassword('cowork-oauth', 'gmail:a@b.com')).toBeNull();
    expect(() => setFallbackPassword('cowork-oauth', 'gmail:a@b.com', 'after')).toThrow(`Another account owns ${path.dirname(STORE_FILE)}`);
    expect(fs.readFileSync(STORE_FILE, 'utf8')).toBe(before);
  });

  /* On Windows the boot step records a home outside the profile that another
   * account owns (`recordRefusedHome` in private-files.ts), and every later
   * check of the home reads that record for the rest of the process, so
   * this case's home is one no other case uses, and a fresh import puts the
   * store there. */
  it('finds no entry in, and writes none to, a store in a home outside the profile that the boot step found another account owns', async () => {
    h.homeIsRefused.value = true;
    vi.resetModules();
    const files = await import('./private-files');
    const fallback = await import('./keychain-fallback');
    fallback.setFallbackPassword('cowork-oauth', 'gmail:a@b.com', 'before');
    const store = path.join(h.refusedHome, 'keychain-fallback.json');
    const before = fs.readFileSync(store, 'utf8');
    files.recordRefusedHome(h.refusedHome, new files.PrivateFolderError('another-owner', h.refusedHome));

    expect(fallback.getFallbackPassword('cowork-oauth', 'gmail:a@b.com')).toBeNull();
    expect(() => fallback.setFallbackPassword('cowork-oauth', 'gmail:a@b.com', 'after')).toThrow(`Another account owns ${h.refusedHome}`);
    expect(fs.readFileSync(store, 'utf8')).toBe(before);
  });

  it('treats a corrupt store file as empty rather than throwing', () => {
    fs.mkdirSync(h.home, { recursive: true });
    fs.writeFileSync(STORE_FILE, 'not valid json{{{', { mode: 0o600 });
    expect(getFallbackPassword('cowork-oauth', 'gmail:a@b.com')).toBeNull();
    // A subsequent write should still succeed and overwrite the corrupt file.
    setFallbackPassword('cowork-oauth', 'gmail:a@b.com', 'recovered');
    expect(getFallbackPassword('cowork-oauth', 'gmail:a@b.com')).toBe('recovered');
  });
});
