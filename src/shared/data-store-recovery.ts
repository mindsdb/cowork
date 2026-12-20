/*
 * What a person can do after the backend would not open its local data store
 * (ServerStartErrorKind `data-store`), and what desktop main answers. Main
 * does the work (data-store-set-aside.ts, server-process.ts); the window
 * shows the buttons and the answers. Shared so both sides name the actions,
 * the refusals and the set-aside file the same way.
 *
 * Pure: no fs, no electron.
 */

import { DATA_STORE_REFUSALS, type DataStoreRefusal } from './server-launch';

/** What a data-store failure offers, in the order the buttons show. */
export type DataStoreAction = 'start-fresh' | 'upgrade' | 'quit';

/** The actions for a refusal. Main upgrades in place only a store with no
 *  migration version (upgradeDataStoreAndStart in server-process.ts). */
export function dataStoreActions(refusal: DataStoreRefusal): readonly DataStoreAction[] {
  return refusal === DATA_STORE_REFUSALS.UNSTAMPED
    ? ['start-fresh', 'upgrade', 'quit']
    : ['start-fresh', 'quit'];
}

/* A set-aside file keeps its place beside the store: `cowork.db` becomes
   `cowork.db.set-aside-<stamp>`, and each companion keeps its own suffix
   after that name (`cowork.db.set-aside-<stamp>-wal`). */
const SET_ASIDE_INFIX = '.set-aside-';

/** The suffix a set-aside at `now` adds to the database's name: the infix and
 *  the UTC time as yyyymmddThhmmssZ. */
export function setAsideSuffix(now: Date): string {
  const stamp = now.toISOString().replace(/\.\d{3}Z$/, 'Z').replace(/[-:]/g, '');
  return `${SET_ASIDE_INFIX}${stamp}`;
}

/**
 * Why "Back up and start fresh" did not finish.
 *
 *  - `not-a-data-store-failure`: the last start did not fail on a data-store
 *    refusal, so there is no store to set aside.
 *  - `server-active`: a server is running or starting.
 *  - `no-store-file`: the failed start's store is not a SQLite file main can name.
 *  - `store-missing`: the store's database file is not there.
 *  - `not-regular-file`: the database or a file beside it is a link, a folder
 *    or another special file.
 *  - `not-owned`: the database or a file beside it belongs to another user.
 *  - `target-exists`: a file already has one of the set-aside names.
 *  - `inspect-failed`: the store's folder could not be read.
 *  - `rename-failed`: a rename failed, and every file is back under its name.
 *  - `rename-incomplete`: a rename failed, and a file already moved could not
 *    be moved back.
 *  - `start-failed`: the files were set aside, and the start that followed failed.
 *
 * Every reason but the last two means no file changed.
 */
export type DataStoreStartFreshRefusal =
  | 'not-a-data-store-failure'
  | 'server-active'
  | 'no-store-file'
  | 'store-missing'
  | 'not-regular-file'
  | 'not-owned'
  | 'target-exists'
  | 'inspect-failed'
  | 'rename-failed'
  | 'rename-incomplete'
  | 'start-failed';

/** Main's answer to "Back up and start fresh". `setAside` is the file name
 *  the database now has, beside where it was. */
export type DataStoreStartFreshResult =
  | { readonly ok: true; readonly setAside: string }
  | {
    readonly ok: false;
    readonly reason: DataStoreStartFreshRefusal;
    /** The operating system's or the start's own error text, when there is one. */
    readonly detail?: string;
    /** Set when the files were set aside before the failure. */
    readonly setAside?: string;
  };

/** Main's answer to "Upgrade this data": what `server:start` answers. A
 *  request main refuses, because the last refusal was not
 *  DATA_STORE_REFUSALS.UNSTAMPED or a server is active, reads `running: false`
 *  with the reason in `error`. */
export interface DataStoreUpgradeResult {
  readonly running: boolean;
  readonly port?: number;
  readonly error?: string;
}
