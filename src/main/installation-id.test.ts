/* The device id and the sidecar's owner secret, read or made in the Cowork
 * home. Each is replaced when it is another account's, and left as it is when
 * Windows could not report who owns it, since it may be the user's own. */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

const h = vi.hoisted(() => ({ home: '', unread: '' }));
vi.mock('./cowork-home', () => ({ coworkHome: () => h.home }));

/* The real reader, except for the one file a test names: there it fails as it
 * does where Windows won't run the owner read of a file in a home outside the
 * profile that the walk has not checked, as where AppLocker blocks PowerShell. */
vi.mock('./private-files', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./private-files')>();
  const readOwnTextFileSync: typeof actual.readOwnTextFileSync = (file, options) => {
    if (h.unread !== '' && file === h.unread) throw new actual.OwnerUnread(file);
    return actual.readOwnTextFileSync(file, options);
  };
  return { ...actual, readOwnTextFileSync };
});

const HEX = /^[0-9a-f]{16}$/;

beforeEach(() => {
  h.home = fs.mkdtempSync(path.join(os.tmpdir(), 'cowork-installation-id-'));
  h.unread = '';
  vi.resetModules();
});

afterEach(() => {
  fs.rmSync(h.home, { recursive: true, force: true });
});

describe('getInstallationId', () => {
  it('reads the id the home holds, and makes and keeps one where there is none', async () => {
    const idPath = path.join(h.home, '.installation_id');
    fs.writeFileSync(idPath, '0123456789abcdef\n');
    expect((await import('./installation-id')).getInstallationId()).toBe('0123456789abcdef');

    fs.rmSync(idPath);
    vi.resetModules();
    const made = (await import('./installation-id')).getInstallationId();
    expect(made).toMatch(HEX);
    expect(fs.readFileSync(idPath, 'utf8')).toBe(`${made}\n`);
  });

  it('uses an id of its own for the launch, and leaves the file as it is, where Windows could not report who owns it', async () => {
    const idPath = path.join(h.home, '.installation_id');
    fs.writeFileSync(idPath, '0123456789abcdef\n');
    h.unread = idPath;

    const id = (await import('./installation-id')).getInstallationId();

    expect(id).toMatch(HEX);
    expect(id).not.toBe('0123456789abcdef');
    expect(fs.readFileSync(idPath, 'utf8')).toBe('0123456789abcdef\n');
  });
});

describe('readOrCreateServerOwnerSecret', () => {
  it('uses a secret of its own for the launch, and leaves the file as it is, where Windows could not report who owns it', async () => {
    const secretPath = path.join(h.home, '.server_owner');
    fs.writeFileSync(secretPath, 'the-users-secret\n');
    const { readOrCreateServerOwnerSecret } = await import('./server-owner-secret');
    expect(readOrCreateServerOwnerSecret(h.home)).toBe('the-users-secret');
    h.unread = secretPath;

    const secret = readOrCreateServerOwnerSecret(h.home);

    expect(secret).not.toBe('the-users-secret');
    expect(secret).toMatch(/^[0-9a-f]{32}$/);
    expect(fs.readFileSync(secretPath, 'utf8')).toBe('the-users-secret\n');
  });
});
