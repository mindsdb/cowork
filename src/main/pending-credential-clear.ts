import { diagnostic } from '../shared/diagnostics';
// Which stores a sign-out asks the sidecar to clear before they serve again.
//
// Sign-out can only clear the provider keys of the store a sidecar is serving,
// and only if it answers in time. Every other store of the account, each
// organization's own `cowork.db`, would keep its keys. So sign-out drops a
// marker beside each of them, and cowork-server clears that store's credentials
// at startup, before it binds, whenever it finds one
// (`cowork/services/pending_credential_clear.py`, same marker name).
//
// Main only writes markers. It reads them for two things: the message when a
// start can't stop the server an earlier launch left running, which says the
// store's saved keys could not be cleared; and writing a store's marker again
// when a database restore puts back a copy taken before the server consumed it
// (migration-backup.ts). For the second it also counts, per store, the marks
// this app run made, so a restore sees a sign-out that marked the store while
// its server was starting.

import * as fs from 'fs';
import * as path from 'path';
import { readOwnTextFileSync, throwIfFileRefused, writePrivateFileSync } from './private-files';
import {
  ORGS_DIR,
  accountDataHome,
  isReachedThroughAnotherAccountsLink,
  listOrgSegments,
  orgStoreRoot,
  readAccountClaim,
  readActiveOrg,
  recordedIncumbent,
  type ActiveAccount,
} from './account-data';
import { STORE_DATABASE_FILE, discardMigrationBackupAtSignOut, type CredentialClearState } from './migration-backup';

export const PENDING_CLEAR_MARKER = '.pending-credential-clear';

/** The start of the line cowork-server logs when it cannot finish a clear,
 *  which is how a start that died on it is told apart from any other exit. */
export const PENDING_CLEAR_FAILURE_LOG = 'pending credential clear failed';

/** The `/health` capability of a sidecar that consumes the marker. */
export const PENDING_CLEAR_CAPABILITY = 'pending-credential-clear';

// Whether the last server to answer reads markers, kept for a run whose server
// never comes up. Neither file means unknown: none has answered since install.
const SERVER_CLEARS_FILE = '.server-clears-pending-credentials';
const SERVER_IGNORES_FILE = '.server-ignores-pending-credentials';

// The markers a sign-out wrote before any server had said whether it reads
// them, one store root per line, kept until the next server answers.
const UNCONFIRMED_CLEARS_FILE = '.pending-credential-clear-unconfirmed';

/* What is at `entry`, by its own lstat, which follows no link at that name,
 * or undefined where nothing is there or it can't be looked at, as existsSync
 * answers false then. A link another account planted at one of these names,
 * while an older build left the home open, leads where that account decides,
 * as into its FUSE mount, whose daemon would answer a look through the link as
 * it likes, or never, and so hang the main process at sign-out. */
function entryAt(entry: string): fs.Stats | undefined {
  try {
    return fs.lstatSync(entry, { throwIfNoEntry: false });
  } catch {
    return undefined;
  }
}

/** An account root and every organization store under it, quarantine buckets
 *  included. pending-records-delete.ts marks the same stores. */
export function accountStores(accountRoot: string): string[] {
  return [
    accountRoot,
    ...listOrgSegments(accountRoot).map((segment) => path.join(accountRoot, ORGS_DIR, segment)),
  ];
}

/** Whether the default root belongs to the account recorded as its incumbent,
 *  so its organizations are that account's own. */
function incumbentOwnsDefaultRoot(home: string): boolean {
  const claim = readAccountClaim(home);
  return claim.kind === 'claimed' && claim.accountId === recordedIncumbent(home);
}

/**
 * The stores a sign-out marks, read before the token clear lifts the in-memory
 * quarantine, so a session that cannot be named marks its quarantine root and
 * never the account a stale record names.
 *
 * An `unknown` session takes only the store it resolves to, unless the default
 * root is the recorded incumbent's: a session with no record can sit there for
 * an account that is not the incumbent, and those organizations are not its.
 *
 * Args: `home` is the shared Cowork home, `active` the session read at
 * sign-out entry, `activeStore` the store a sidecar is running or starting
 * on, or null, and `serverClears` whether the installed server reads markers,
 * null when no server has said.
 * Returns the store roots to mark: none for a server that ignores markers,
 * since a later upgrade would consume them and clear keys entered in between.
 * An unknown server is marked anyway, through `markStoresForSignOut`, which
 * keeps the list so the first answer can take the markers back.
 * A store with no database is left out, as it holds no keys, except the
 * active one, whose sidecar may not have created it yet. Any entry at the
 * database's name counts, by its own lstat (`entryAt`), a link included, which
 * is never followed: such a store is marked, the direction that clears more.
 * None for an account root reached through a link another account owns, at
 * `accounts` or at the root's own name (`isReachedThroughAnotherAccountsLink`):
 * that account decides where it leads, so no store below it is the user's,
 * and each look there would follow it.
 */
export function storesToClearAtSignOut(
  home: string,
  active: ActiveAccount,
  activeStore: string | null,
  serverClears: boolean | null,
): string[] {
  if (serverClears === false) return [];
  const accountRoot = accountDataHome(home, active);
  if (isReachedThroughAnotherAccountsLink(home, accountRoot)) return [];
  let candidates: string[];
  if (active.kind !== 'unknown') {
    candidates = accountStores(accountRoot);
  } else if (accountRoot === home && incumbentOwnsDefaultRoot(home)) {
    candidates = accountStores(home);
  } else {
    candidates = [orgStoreRoot(accountRoot, readActiveOrg(accountRoot))];
  }

  const stores = candidates.filter((root) => entryAt(path.join(root, STORE_DATABASE_FILE)) !== undefined);
  const activeIsCandidate = activeStore !== null
    && (activeStore === accountRoot || path.dirname(activeStore) === path.join(accountRoot, ORGS_DIR));
  if (activeIsCandidate && !stores.includes(activeStore)) stores.push(activeStore);
  return stores;
}

/* How many times this app run has marked each store, by resolved store root.
   A count, not a time, so no clock can make a later mark read as earlier. */
const markSequences = new Map<string, number>();

/**
 * Drop a marker in each store. Best effort per store, so one that cannot be
 * written never stops the rest or the sign-out.
 *
 * Args: `stores` from `storesToClearAtSignOut`; `activeStore` is the only one
 * whose directory may be created, because its sidecar is about to create it
 * anyway. Creating any other would read as a new partition.
 * Side effects: counts the mark, writes the marker files, and deletes the
 * pre-migration backup beside each store's database, which holds the keys
 * from before the clear. Each marker is a new 0600 file renamed over its name
 * (`writePrivateFileSync`), so a link or a file another account planted at
 * that name, while an older build left the store open, is replaced rather
 * than written through.
 */
export function markStoresForCredentialClear(stores: string[], activeStore: string | null): void {
  for (const root of stores) {
    const key = path.resolve(root);
    markSequences.set(key, (markSequences.get(key) ?? 0) + 1);
    try {
      // Before the store is made, which would look it up in a refused home, as another account's FUSE mount.
      throwIfFileRefused(path.join(root, PENDING_CLEAR_MARKER));
      if (root === activeStore) fs.mkdirSync(root, { recursive: true });
      writePrivateFileSync(path.join(root, PENDING_CLEAR_MARKER), '');
    } catch (err) {
      diagnostic("main.pending-credential-clear", "WARNING", "logout_could_not_mark_a_store_for_its_credential_clear_s", '[logout] could not mark a store for its credential clear: %s', root, err);
    }
    discardMigrationBackupAtSignOut(root);
  }
}

/** Whether a store still has a clear pending: any entry at the marker's
 *  name, by its own lstat (`entryAt`), a link included, which is never
 *  followed. */
export function hasPendingCredentialClear(storeRoot: string): boolean {
  return entryAt(path.join(storeRoot, PENDING_CLEAR_MARKER)) !== undefined;
}

/** A store's marker, whether it exists, and how many times this app run has
 *  marked the store. A database restore reads it at spawn and again when it
 *  restores, to decide whether to write the marker again. */
export function credentialClearState(storeRoot: string): CredentialClearState {
  return {
    markerPath: path.join(storeRoot, PENDING_CLEAR_MARKER),
    marked: hasPendingCredentialClear(storeRoot),
    markSequence: markSequences.get(path.resolve(storeRoot)) ?? 0,
  };
}

/**
 * Record whether the server this install just started reads markers.
 *
 * Args: `home` is the shared Cowork home; `clears` what its /health said.
 * Side effects: writes one of two files in `home`, as a new 0600 file renamed
 * over its name (`writePrivateFileSync`), which never writes through a link
 * another account planted there, and removes the other. Best effort: a lost
 * write only means one sign-out falls back to the previous answer.
 */
export function recordServerClearsPendingCredentials(home: string, clears: boolean): void {
  const [keep, drop] = clears ? [SERVER_CLEARS_FILE, SERVER_IGNORES_FILE] : [SERVER_IGNORES_FILE, SERVER_CLEARS_FILE];
  try {
    writePrivateFileSync(path.join(home, keep), '');
    fs.rmSync(path.join(home, drop), { force: true });
  } catch (err) {
    diagnostic("main.pending-credential-clear", "WARNING", "server_could_not_record_whether_the_backend_clears_a_pending_store", '[server] could not record whether the backend clears a pending store', err);
  }
}

/** Whether the server this install last started reads markers, as recorded on
 *  disk, or null when no server has ever answered. A record counts only as a
 *  regular file, by its own lstat (`entryAt`), as `recordServerClearsPendingCredentials`
 *  writes it: a link at either name is never followed, and reads as unknown,
 *  so a sign-out still marks the stores and keeps their list. */
export function installedServerClearsPendingCredentials(home: string): boolean | null {
  if (entryAt(path.join(home, SERVER_CLEARS_FILE))?.isFile()) return true;
  if (entryAt(path.join(home, SERVER_IGNORES_FILE))?.isFile()) return false;
  return null;
}

/**
 * Keep the stores a sign-out is about to mark before any server has said
 * whether it reads markers, so the first answer can settle them.
 *
 * Args: `home` is the shared Cowork home; `stores` the roots to be marked.
 * Returns whether the list now holds them.
 * Side effects: adds them to a file in `home`. The user's own list is read
 * (`readOwnTextFileSync`, which reads one another account wrote, or a link to
 * one, as none), and the merged list is a new 0600 file renamed over the name
 * (`writePrivateFileSync`), so nothing is written through a link or into a
 * file another account planted there. A list whose owner Cowork could not
 * check (`OwnerUnread`) may be the user's own, so it stays as it is, and this
 * returns false.
 */
export function holdUnconfirmedClears(home: string, stores: string[]): boolean {
  if (stores.length === 0) return true;
  try {
    const file = path.join(home, UNCONFIRMED_CLEARS_FILE);
    const held = readOwnTextFileSync(file) ?? '';
    const separator = held === '' || held.endsWith('\n') ? '' : '\n';
    writePrivateFileSync(file, `${held}${separator}${stores.map((s) => `${s}\n`).join('')}`);
    return true;
  } catch (err) {
    diagnostic("main.pending-credential-clear", "WARNING", "logout_could_not_record_the_stores_marked_before_the_backend_answered", '[logout] could not record the stores marked before the backend answered', err);
    return false;
  }
}

/**
 * Mark the stores a sign-out clears. While no server has said whether it reads
 * markers, the list is written first and the markers only if it held: a marker
 * nobody can take back would wait for a later upgrade and clear keys entered
 * in between.
 *
 * Args: `home` is the shared Cowork home; `stores` from `storesToClearAtSignOut`;
 * `activeStore` as for `markStoresForCredentialClear`; `serverClears` the
 * capability read with the stores, null when unknown.
 * Side effects: writes the list when unknown, then the markers.
 */
export function markStoresForSignOut(
  home: string,
  stores: string[],
  activeStore: string | null,
  serverClears: boolean | null,
): void {
  if (serverClears === null && !holdUnconfirmedClears(home, stores)) return;
  markStoresForCredentialClear(stores, activeStore);
}

/**
 * Forget what the last server said about markers, because the install it
 * described is about to be replaced.
 *
 * Args: `home` is the shared Cowork home.
 * Side effects: removes both record files. Held markers and their list stay.
 */
export function forgetServerClearsPendingCredentials(home: string): void {
  for (const name of [SERVER_CLEARS_FILE, SERVER_IGNORES_FILE]) {
    try {
      fs.rmSync(path.join(home, name), { force: true });
    } catch (err) {
      diagnostic("main.pending-credential-clear", "WARNING", "server_could_not_forget_what_the_replaced_backend_said_about_pending_stores", '[server] could not forget what the replaced backend said about pending stores', err);
    }
  }
}

/**
 * Settle the markers held by `holdUnconfirmedClears` once a server answers.
 * A server that reads them has already cleared the store it started on and
 * will clear the rest on their next start. One that ignores them would leave
 * them for a later upgrade to consume, after new keys were entered, so they
 * are taken back here, before this server can be handed any.
 *
 * Args: `home` is the shared Cowork home; `clears` what the server's /health said.
 * Side effects: removes the held markers when `clears` is false, then the list.
 */
export function settleUnconfirmedClears(home: string, clears: boolean): void {
  const file = path.join(home, UNCONFIRMED_CLEARS_FILE);
  // By its own lstat, which never follows a link at that name (`entryAt`).
  if (entryAt(file) === undefined) return;
  try {
    if (!clears) {
      /* A list another account wrote while an older build left the home open
       * names no store of the user's (readOwnTextFileSync). One whose owner
       * Cowork could not check throws, and stays, with its markers, for later. */
      const stores = (readOwnTextFileSync(file) ?? '').split('\n').filter(Boolean);
      for (const root of stores) fs.rmSync(path.join(root, PENDING_CLEAR_MARKER), { force: true });
    }
    fs.rmSync(file, { force: true });
  } catch (err) {
    diagnostic("main.pending-credential-clear", "WARNING", "server_could_not_settle_the_stores_marked_before_the_backend_answered", '[server] could not settle the stores marked before the backend answered', err);
  }
}
