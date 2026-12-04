import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

/* The real reader, except for the one file a test names: there it fails as it
 * does where Windows won't run the owner read of a file in a home outside the
 * profile that the walk has not checked, as where AppLocker blocks PowerShell. */
const unread = vi.hoisted(() => ({ file: '' }));
vi.mock('./private-files', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./private-files')>();
  const readOwnTextFileSync: typeof actual.readOwnTextFileSync = (file, options) => {
    if (unread.file !== '' && file === unread.file) throw new actual.OwnerUnread(file);
    return actual.readOwnTextFileSync(file, options);
  };
  return { ...actual, readOwnTextFileSync };
});

// Which stores a sign-out marks for the sidecar to clear on its next start, run
// against a real directory tree so the partition resolution is the shipped one.
import {
  ACCOUNTS_DIR,
  ORGS_DIR,
  accountDataHome,
  claimDefaultRoot,
  claimForRecordedIncumbent,
  observePreExistingData,
  writeActiveOrgSync,
} from './account-data';
import {
  PENDING_CLEAR_MARKER,
  credentialClearState,
  hasPendingCredentialClear,
  forgetServerClearsPendingCredentials,
  holdUnconfirmedClears,
  installedServerClearsPendingCredentials,
  markStoresForCredentialClear,
  markStoresForSignOut,
  recordServerClearsPendingCredentials,
  settleUnconfirmedClears,
  storesToClearAtSignOut,
} from './pending-credential-clear';

let home: string;

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'cowork-pending-clear-'));
});

afterEach(() => {
  unread.file = '';
  fs.rmSync(home, { recursive: true, force: true });
});

/** The default root claimed by another account, so `acct-b` gets its own root. */
function defaultRootOwnedByAnother(): void {
  fs.writeFileSync(path.join(home, '.pre-existing-data'), JSON.stringify({ hadData: false, incumbent: null }));
  expect(claimDefaultRoot(home, 'acct-a').kind).toBe('claimed');
}

function store(...segments: string[]): string {
  const dir = path.join(home, ...segments);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'cowork.db'), '');
  return dir;
}

describe('storesToClearAtSignOut', () => {
  it('takes the account root and its organizations, never a sibling account', () => {
    defaultRootOwnedByAnother();
    const own = store(ACCOUNTS_DIR, 'acct-b');
    const ownOrg = store(ACCOUNTS_DIR, 'acct-b', ORGS_DIR, 'org-1');
    store(ACCOUNTS_DIR, 'acct-c');
    store(ACCOUNTS_DIR, 'acct-c', ORGS_DIR, 'org-1');

    const stores = storesToClearAtSignOut(home, { kind: 'signed-in', accountId: 'acct-b' }, null, true);

    expect(stores.sort()).toEqual([own, ownOrg].sort());
  });

  it('takes the default root and its organizations for the account that owns it, not the accounts beside it', () => {
    fs.writeFileSync(path.join(home, '.pre-existing-data'), JSON.stringify({ hadData: false, incumbent: null }));
    expect(claimDefaultRoot(home, 'acct-a').kind).toBe('claimed');
    store();
    const org = store(ORGS_DIR, 'org-1');
    store(ACCOUNTS_DIR, 'acct-b');

    const stores = storesToClearAtSignOut(home, { kind: 'signed-out', lastAccountId: 'acct-a' }, null, true);

    expect(stores.sort()).toEqual([home, org].sort());
  });

  it('skips a store with no database, since it holds no keys', () => {
    defaultRootOwnedByAnother();
    const own = store(ACCOUNTS_DIR, 'acct-b');
    fs.mkdirSync(path.join(own, ORGS_DIR, 'never-started'), { recursive: true });

    const stores = storesToClearAtSignOut(home, { kind: 'signed-in', accountId: 'acct-b' }, null, true);

    expect(stores).toEqual([own]);
  });

  /* By its own lstat, so a link there, one that leads nowhere included, is
   * never followed, and the store is marked, the direction that clears more. */
  it('takes a store with a link at its database’s name', () => {
    defaultRootOwnedByAnother();
    const own = store(ACCOUNTS_DIR, 'acct-b');
    const linked = path.join(own, ORGS_DIR, 'org-linked');
    fs.mkdirSync(linked, { recursive: true });
    fs.symlinkSync(path.join(home, 'gone'), path.join(linked, 'cowork.db'));

    expect(storesToClearAtSignOut(home, { kind: 'signed-in', accountId: 'acct-b' }, null, true).sort()).toEqual([own, linked].sort());
  });

  it('keeps the store a sidecar is starting on even before its database exists', () => {
    defaultRootOwnedByAnother();
    store(ACCOUNTS_DIR, 'acct-b');
    const starting = path.join(home, ACCOUNTS_DIR, 'acct-b', ORGS_DIR, 'org-new');

    const stores = storesToClearAtSignOut(home, { kind: 'signed-in', accountId: 'acct-b' }, starting, true);

    expect(stores).toContain(starting);
  });

  it('ignores an active store outside the account being signed out', () => {
    defaultRootOwnedByAnother();
    const own = store(ACCOUNTS_DIR, 'acct-b');
    const elsewhere = path.join(home, ACCOUNTS_DIR, 'acct-c');

    const stores = storesToClearAtSignOut(home, { kind: 'signed-in', accountId: 'acct-b' }, elsewhere, true);

    expect(stores).toEqual([own]);
  });

  it('takes the quarantine root for a session that cannot be named', () => {
    observePreExistingData(home);
    const quarantine = accountDataHome(home, { kind: 'unresolved' });
    fs.mkdirSync(quarantine, { recursive: true });
    fs.writeFileSync(path.join(quarantine, 'cowork.db'), '');
    store(ACCOUNTS_DIR, 'acct-b');

    const stores = storesToClearAtSignOut(home, { kind: 'unresolved' }, null, true);

    expect(stores).toEqual([quarantine]);
  });

  it('takes every organization of the recorded incumbent before its session is re-established', () => {
    store();
    observePreExistingData(home, 'acct-a');
    expect(claimForRecordedIncumbent(home)).toBe('acct-a');
    const org = store(ORGS_DIR, 'org-1');

    const stores = storesToClearAtSignOut(home, { kind: 'unknown' }, null, true);

    expect(stores.sort()).toEqual([home, org].sort());
  });

  it('takes only the resolved store for an unnamed session on a root nobody is recorded as owning', () => {
    observePreExistingData(home);
    store();
    const resolved = store(ORGS_DIR, 'org-1');
    store(ORGS_DIR, 'org-2');
    writeActiveOrgSync(home, 'org-1');

    const stores = storesToClearAtSignOut(home, { kind: 'unknown' }, null, true);

    expect(stores).toEqual([resolved]);
  });
});

describe('marking only for a server that reads the marker', () => {
  /*
   * A server that ignores the marker leaves it for a later upgrade, which would
   * then clear keys entered in between.
   */
  it('marks nothing when the installed server does not clear a pending store', () => {
    defaultRootOwnedByAnother();
    store(ACCOUNTS_DIR, 'acct-b');

    expect(storesToClearAtSignOut(home, { kind: 'signed-in', accountId: 'acct-b' }, null, false)).toEqual([]);
  });

  it('marks the stores when no server has said whether it reads markers', () => {
    defaultRootOwnedByAnother();
    const root = store(ACCOUNTS_DIR, 'acct-b');

    expect(storesToClearAtSignOut(home, { kind: 'signed-in', accountId: 'acct-b' }, null, null)).toEqual([root]);
  });

  /* A link another account planted at a record's name, while an older
   * build left the home open, is never followed, so it can't make a sign-out
   * mark nothing. */
  it('reads a link at either record’s name as unknown, so a sign-out still marks the stores', () => {
    const elsewhere = path.join(home, 'elsewhere');
    fs.writeFileSync(elsewhere, '');
    fs.symlinkSync(elsewhere, path.join(home, '.server-ignores-pending-credentials'));
    expect(installedServerClearsPendingCredentials(home)).toBeNull();

    fs.symlinkSync(elsewhere, path.join(home, '.server-clears-pending-credentials'));
    expect(installedServerClearsPendingCredentials(home)).toBeNull();
  });

  it('remembers across runs what the installed server can do', () => {
    expect(installedServerClearsPendingCredentials(home)).toBeNull();

    recordServerClearsPendingCredentials(home, true);
    expect(installedServerClearsPendingCredentials(home)).toBe(true);

    recordServerClearsPendingCredentials(home, false);
    expect(installedServerClearsPendingCredentials(home)).toBe(false);
  });
});

describe('markStoresForCredentialClear', () => {
  /* A link at the marker's name, one that leads nowhere included, is never
   * followed, and counts as a clear pending, so no running sidecar is adopted. */
  it('counts a link at a store’s marker name as a clear pending', () => {
    const a = store('a');
    fs.symlinkSync(path.join(home, 'gone'), path.join(a, PENDING_CLEAR_MARKER));

    expect(hasPendingCredentialClear(a)).toBe(true);
  });

  it('drops a marker in each store', () => {
    const a = store('a');
    const b = store('b');

    markStoresForCredentialClear([a, b], null);

    expect(hasPendingCredentialClear(a)).toBe(true);
    expect(hasPendingCredentialClear(b)).toBe(true);
    expect(fs.existsSync(path.join(a, PENDING_CLEAR_MARKER))).toBe(true);
  });

  it('creates the directory only for the store a sidecar is starting on', () => {
    const starting = path.join(home, ORGS_DIR, 'org-new');
    const vanished = path.join(home, ORGS_DIR, 'org-gone');

    markStoresForCredentialClear([starting, vanished], starting);

    expect(hasPendingCredentialClear(starting)).toBe(true);
    expect(fs.existsSync(vanished)).toBe(false);
  });

  it('marks the rest when one store cannot be written', () => {
    const missing = path.join(home, 'missing');
    const present = store('present');

    expect(() => markStoresForCredentialClear([missing, present], null)).not.toThrow();

    expect(hasPendingCredentialClear(present)).toBe(true);
  });
});

describe('markers written before any server answered', () => {
  it('takes them back when the first server to answer ignores them', () => {
    const held = store('held');
    const other = store('other');
    markStoresForCredentialClear([held, other], null);
    holdUnconfirmedClears(home, [held]);

    settleUnconfirmedClears(home, false);

    expect(hasPendingCredentialClear(held)).toBe(false);
    expect(hasPendingCredentialClear(other)).toBe(true);
  });

  it('leaves them for a server that reads them', () => {
    const held = store('held');
    markStoresForCredentialClear([held], null);
    holdUnconfirmedClears(home, [held]);

    settleUnconfirmedClears(home, true);

    expect(hasPendingCredentialClear(held)).toBe(true);
  });

  /* The list may be the user's own: read as empty, the next sign-out would
   * replace it with its own stores, and an answer would then settle none of
   * the earlier ones. */
  it('keeps the list and its markers when Windows could not report who owns the list', () => {
    const earlier = store('earlier');
    const next = store('next');
    markStoresForCredentialClear([earlier], null);
    holdUnconfirmedClears(home, [earlier]);
    const list = path.join(home, '.pending-credential-clear-unconfirmed');
    unread.file = list;

    expect(holdUnconfirmedClears(home, [next])).toBe(false);
    settleUnconfirmedClears(home, false);

    expect(fs.readFileSync(list, 'utf-8')).toBe(`${earlier}\n`);
    expect(hasPendingCredentialClear(earlier)).toBe(true);
    unread.file = '';
    settleUnconfirmedClears(home, false);
    expect(hasPendingCredentialClear(earlier)).toBe(false);
  });

  it('settles each list once, so a later answer cannot take back a newer sign-out', () => {
    const first = store('first');
    markStoresForCredentialClear([first], null);
    holdUnconfirmedClears(home, [first]);
    settleUnconfirmedClears(home, true);

    settleUnconfirmedClears(home, false);

    expect(hasPendingCredentialClear(first)).toBe(true);
  });
});

describe('markStoresForSignOut', () => {
  const listFile = () => path.join(home, '.pending-credential-clear-unconfirmed');

  it('holds the stores, then marks them, while no server has said', () => {
    const a = store('a');

    markStoresForSignOut(home, [a], null, null);

    expect(hasPendingCredentialClear(a)).toBe(true);
    expect(fs.readFileSync(listFile(), 'utf-8')).toBe(`${a}\n`);
  });

  it('marks nothing when the list cannot be written, so no marker is left that nobody can take back', () => {
    const a = store('a');
    fs.mkdirSync(listFile());

    markStoresForSignOut(home, [a], null, null);

    expect(hasPendingCredentialClear(a)).toBe(false);
  });

  it('marks without a list for a server known to read markers', () => {
    const a = store('a');

    markStoresForSignOut(home, [a], null, true);

    expect(hasPendingCredentialClear(a)).toBe(true);
    expect(fs.existsSync(listFile())).toBe(false);
  });
});

describe('forgetServerClearsPendingCredentials', () => {
  it('returns the capability to unknown and leaves held markers and their list', () => {
    const a = store('a');
    markStoresForSignOut(home, [a], null, null);
    recordServerClearsPendingCredentials(home, false);

    forgetServerClearsPendingCredentials(home);

    expect(installedServerClearsPendingCredentials(home)).toBeNull();
    expect(hasPendingCredentialClear(a)).toBe(true);
    expect(fs.existsSync(path.join(home, '.pending-credential-clear-unconfirmed'))).toBe(true);
  });
});

describe('sign-out and the pre-migration backup', () => {
  it('deletes the backup and its temp beside each marked store\'s database', () => {
    const a = store('a');
    fs.writeFileSync(path.join(a, 'cowork.db.pre-migration'), 'keys from before the sign-out');
    fs.writeFileSync(path.join(a, 'cowork.db.pre-migration.tmp'), 'partial copy');

    markStoresForCredentialClear([a], null);

    expect(hasPendingCredentialClear(a)).toBe(true);
    expect(fs.existsSync(path.join(a, 'cowork.db.pre-migration'))).toBe(false);
    expect(fs.existsSync(path.join(a, 'cowork.db.pre-migration.tmp'))).toBe(false);
    expect(fs.existsSync(path.join(a, 'cowork.db'))).toBe(true);
  });

  it('keeps a backup an unfinished restore needs, and the marker clears what it puts back', () => {
    const a = store('a');
    fs.writeFileSync(path.join(a, 'cowork.db.pre-migration'), 'keys from before the sign-out');
    fs.writeFileSync(path.join(a, 'cowork.db.pre-migration.restoring'), 'intent');

    markStoresForCredentialClear([a], null);

    expect(fs.existsSync(path.join(a, 'cowork.db.pre-migration'))).toBe(true);
    expect(hasPendingCredentialClear(a)).toBe(true);
  });
});

describe('credentialClearState', () => {
  it('names the marker, whether it exists, and how many times this run marked the store', () => {
    const a = store('a');
    expect(credentialClearState(a)).toEqual({ markerPath: path.join(a, PENDING_CLEAR_MARKER), marked: false, markSequence: 0 });

    markStoresForCredentialClear([a], null);
    expect(credentialClearState(a)).toMatchObject({ marked: true, markSequence: 1 });

    // The server consumes the marker; the count of marks stays.
    fs.rmSync(path.join(a, PENDING_CLEAR_MARKER));
    expect(credentialClearState(a)).toMatchObject({ marked: false, markSequence: 1 });

    markStoresForCredentialClear([a], null);
    expect(credentialClearState(a).markSequence).toBe(2);
  });

  it('counts a store by its resolved path, and each store on its own', () => {
    const a = store('a');
    const b = store('b');
    markStoresForCredentialClear([path.join(a, '.')], null);

    expect(credentialClearState(a).markSequence).toBe(1);
    expect(credentialClearState(b).markSequence).toBe(0);
  });

  it('counts a mark whose marker could not be written', () => {
    const missing = path.join(home, 'never-created');

    markStoresForCredentialClear([missing], null);

    expect(credentialClearState(missing)).toMatchObject({ marked: false, markSequence: 1 });
  });
});
