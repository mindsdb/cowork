/* The device id and the sidecar's owner secret, read or made in the Cowork
 * home. Each is replaced when it is another account's, and left as it is when
 * Cowork could not check who owns it, as where Windows could not report it or
 * the Linux mount table could not be read, since it may be the user's own. */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

const h = vi.hoisted(() => ({ home: '', unread: '', tableUnread: '', mountInfoFails: false, mountInfo: null as string | null, made: [] as string[] }));
vi.mock('./cowork-home', () => ({ coworkHome: () => h.home }));

/* Real fs, with Linux's mount table as `mountInfo` gives it, or failing as
 * `mountInfoFails` says, and each folder mkdirSync is asked to make. */
vi.mock('fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('fs')>();
  const readFileSync = ((...args: Parameters<typeof actual.readFileSync>) => {
    if (args[0] === '/proc/self/mountinfo' && h.mountInfoFails) throw Object.assign(new Error("EMFILE: too many open files, open '/proc/self/mountinfo'"), { code: 'EMFILE' });
    if (args[0] === '/proc/self/mountinfo' && h.mountInfo !== null) return args[1] === undefined ? Buffer.from(h.mountInfo) : h.mountInfo;
    return actual.readFileSync(...args);
  }) as typeof actual.readFileSync;
  const mkdirSync = ((...args: Parameters<typeof actual.mkdirSync>) => {
    h.made.push(String(args[0]));
    return actual.mkdirSync(...args);
  }) as typeof actual.mkdirSync;
  const mocked = { ...actual, readFileSync, mkdirSync };
  return { ...mocked, default: mocked };
});

/* The real reader, except for the one file a test names: there it fails as it
 * does where Windows won't run the owner read of a file in a home outside the
 * profile that the walk has not checked, as where AppLocker blocks PowerShell.
 * And for `tableUnread`, it runs as on Linux while each read of the mount
 * table fails, as one read fails with EMFILE where the process runs out of
 * descriptors, while the writer's own check reads the table as the host
 * does. */
vi.mock('./private-files', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./private-files')>();
  const readOwnTextFileSync: typeof actual.readOwnTextFileSync = (file, options) => {
    if (h.unread !== '' && file === h.unread) throw new actual.OwnerUnread(file);
    if (file !== h.tableUnread) return actual.readOwnTextFileSync(file, options);
    h.mountInfoFails = true;
    try {
      return actual.readOwnTextFileSync(file, { ...options, platform: 'linux' });
    } finally {
      h.mountInfoFails = false;
    }
  };
  return { ...actual, readOwnTextFileSync };
});

const HEX = /^[0-9a-f]{16}$/;

beforeEach(() => {
  h.home = fs.mkdtempSync(path.join(os.tmpdir(), 'cowork-installation-id-'));
  h.unread = '';
  h.tableUnread = '';
  h.mountInfoFails = false;
  h.mountInfo = null;
  h.made = [];
  vi.resetModules();
});

/* Runs `body` while process.platform reads linux, as the readers and writers
 * take it from the process. */
async function asLinuxProcess<T>(body: () => T | Promise<T>): Promise<T> {
  const before = Object.getOwnPropertyDescriptor(process, 'platform')!;
  Object.defineProperty(process, 'platform', { value: 'linux' });
  try {
    return await body();
  } finally {
    Object.defineProperty(process, 'platform', before);
  }
}

/* The top of a FUSE mount another account made, at the home, by the mount
 * table: that account's daemon would answer a lookup there as it likes, or
 * never, which would hang the main process. */
const othersFuseAtHome = () =>
  `36 25 0:50 / ${fs.realpathSync(h.home)} rw,nosuid,nodev,relatime shared:1 - fuse.sshfs mallory@host:/ rw,user_id=${process.getuid!() + 1},group_id=0,allow_other\n`;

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

  /* The writer reads the table again a moment later, and that read may work,
   * so an id read as none here would replace the user's own. */
  it('uses an id of its own for the launch, and leaves the file as it is, where its reader could not read the Linux mount table', async () => {
    const idPath = path.join(h.home, '.installation_id');
    fs.writeFileSync(idPath, '0123456789abcdef\n');
    h.tableUnread = idPath;

    const id = (await import('./installation-id')).getInstallationId();

    expect(id).toMatch(HEX);
    expect(id).not.toBe('0123456789abcdef');
    expect(fs.readFileSync(idPath, 'utf8')).toBe('0123456789abcdef\n');
  });

  it.runIf(process.platform !== 'win32')('uses an id of its own for the launch, and makes no folder, in a home that is the top of another account’s FUSE mount', async () => {
    h.mountInfo = othersFuseAtHome();

    const id = await asLinuxProcess(async () => (await import('./installation-id')).getInstallationId());

    expect(id).toMatch(HEX);
    expect(h.made).toEqual([]);
    expect(fs.readdirSync(h.home)).toEqual([]);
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

  it('uses a secret of its own for the launch, and leaves the file as it is, where its reader could not read the Linux mount table', async () => {
    const secretPath = path.join(h.home, '.server_owner');
    fs.writeFileSync(secretPath, 'the-users-secret\n');
    const { readOrCreateServerOwnerSecret } = await import('./server-owner-secret');
    h.tableUnread = secretPath;

    const secret = readOrCreateServerOwnerSecret(h.home);

    expect(secret).not.toBe('the-users-secret');
    expect(secret).toMatch(/^[0-9a-f]{32}$/);
    expect(fs.readFileSync(secretPath, 'utf8')).toBe('the-users-secret\n');
  });

  it.runIf(process.platform !== 'win32')('uses a secret of its own for the launch, and makes no folder, in a home that is the top of another account’s FUSE mount', async () => {
    h.mountInfo = othersFuseAtHome();
    const { readOrCreateServerOwnerSecret } = await import('./server-owner-secret');

    const secret = await asLinuxProcess(() => readOrCreateServerOwnerSecret(h.home));

    expect(secret).toMatch(/^[0-9a-f]{32}$/);
    expect(h.made).toEqual([]);
    expect(fs.readdirSync(h.home)).toEqual([]);
  });
});
