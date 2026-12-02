import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import { vi } from 'vitest';

// Same isolation pattern as token-store.test.ts: a real temp directory per
// test run, rather than mocking fs, so writeFileSync's mode:0o600 and
// mkdirSync's recursive behavior are exercised for real.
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
const unread = vi.hoisted(() => ({ store: false }));
/* Whether the home is refused (refusalOfHome in private-files.ts), as one
 * that is the top of another account's FUSE mount is on Linux. */
const refused = vi.hoisted(() => ({ home: false }));
vi.mock('./private-files', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./private-files')>();
  const readOwnTextFileSync: typeof actual.readOwnTextFileSync = (file, options) => {
    if (unread.store) throw new actual.OwnerUnread(String(file));
    return actual.readOwnTextFileSync(file, options);
  };
  const throwIfHomeRefused: typeof actual.throwIfHomeRefused = (home) => {
    if (refused.home) throw new actual.PrivateFolderError('another-owner', home);
    actual.throwIfHomeRefused(home);
  };
  return { ...actual, readOwnTextFileSync, throwIfHomeRefused };
});

import { getFallbackPassword, setFallbackPassword, deleteFallbackPassword } from './keychain-fallback';

const STORE_FILE = path.join(h.home, 'keychain-fallback.json');

beforeEach(() => {
  fs.rmSync(path.dirname(h.userData), { recursive: true, force: true });
  fs.mkdirSync(h.userData, { recursive: true });
  fs.mkdirSync(h.home, { recursive: true });
});

afterEach(() => {
  unread.store = false;
  refused.home = false;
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

  /* That account's daemon would serve a store of its own and get every
   * secret written there. */
  it('finds no entry in, and writes none to, a store in a home that is refused', () => {
    setFallbackPassword('cowork-oauth', 'gmail:a@b.com', 'before');
    const before = fs.readFileSync(STORE_FILE, 'utf8');
    refused.home = true;

    expect(getFallbackPassword('cowork-oauth', 'gmail:a@b.com')).toBeNull();
    expect(() => setFallbackPassword('cowork-oauth', 'gmail:a@b.com', 'after')).toThrow(`Another account owns ${h.home}`);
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
