import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

/* Delete all against a real account tree: the sidecar call, and the markers
   written only once its delete committed. */
const diagnostic = vi.hoisted(() => vi.fn());
vi.mock('../../shared/diagnostics', () => ({ diagnostic }));

import {
  FACTORY_RECORDS_PATH, PENDING_RECORDS_DELETE_MARKER, RECORDS_DELETE_CLEANUP_FAILED, pendingRecordsDeleteJson,
} from '../../shared/factory-contract';
import type { FactoryRecordsDeleteResult } from '../../shared/factory-records';
import { FACTORY_SIGNED_IN_HEADER } from '../../shared/server-launch';
import { ORGS_DIR, claimOrgRoot } from '../account-data';
import { migrationSpawnOf, migrationTargetFromEnv, restoreMigrationBackup } from '../migration-backup';
import { credentialClearState } from '../pending-credential-clear';
import { recordsDeleteState } from '../pending-records-delete';
import type { FactoryEditScope } from '../server-process';
import { DELETE_ALL_LIFECYCLE_WAIT_MS, deleteAllRecords, pendingRecords, type RecordsDeleteDeps } from './records-delete';

const NOW = new Date('2026-12-06T12:00:00.000Z');
const SIDECAR = { origin: 'http://127.0.0.1:41234', headers: { Authorization: 'Bearer token', 'X-Cowork-Window-Proof': 'proof' }, generation: 'g1' };

let accountRoot: string;
let active: string;
let other: string;

beforeEach(() => {
  accountRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'cowork-records-delete-all-'));
  active = accountRoot;
  other = path.join(accountRoot, ORGS_DIR, 'org-b');
  for (const dir of [active, other]) {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'cowork.db'), 'records');
    fs.writeFileSync(path.join(dir, 'cowork.db.factory-backup'), 'copy');
  }
});

afterEach(() => {
  vi.useRealTimers();
  diagnostic.mockReset();
  fs.rmSync(accountRoot, { recursive: true, force: true });
});

const scope = (): FactoryEditScope => ({ owner: 'user-1', orgId: 'org-a', storeRoot: active });
const marked = (dir: string) => fs.existsSync(path.join(dir, PENDING_RECORDS_DELETE_MARKER));
const markerBody = (dir: string) => JSON.parse(fs.readFileSync(path.join(dir, PENDING_RECORDS_DELETE_MARKER), 'utf-8')) as unknown;
const answer = (status: number, body?: unknown) => vi.fn(async () => new Response(
  body === undefined ? null : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } },
)) as unknown as typeof fetch;

/* What a failed start of `dir` leaves while its server may still hold the
   database: the app's copy from before the migration, the migrated database,
   and the restore intent, which holds the copy's identity. */
async function oweMigrationRestore(dir: string): Promise<void> {
  const spawn = migrationSpawnOf(migrationTargetFromEnv({ COWORK_HOME: dir }, credentialClearState, recordsDeleteState)!)!;
  fs.writeFileSync(path.join(dir, 'cowork.db.pre-migration'), 'records before the migration');
  fs.writeFileSync(path.join(dir, 'cowork.db'), 'migrated records');
  await expect(restoreMigrationBackup(spawn, 'start-failed', false, credentialClearState))
    .resolves.toEqual({ status: 'failed', reason: 'server-not-stopped' });
}

/* Each step of a Delete all in order, with whether the other store holds a
   marker as the lock is released. */
function deps(overrides: Partial<RecordsDeleteDeps> = {}) {
  const order: string[] = [];
  const fetch = vi.fn(async () => {
    order.push('fetch');
    return new Response(null, { status: 204 });
  });
  const forgetExitedTerminals = vi.fn(() => { order.push('forget'); });
  const dropChatDrafts = vi.fn(() => { order.push('drop drafts'); });
  const base: RecordsDeleteDeps = {
    exclusive: vi.fn(async (work) => {
      order.push('lock');
      try {
        return await work();
      } finally {
        order.push(marked(other) ? 'other marked' : 'other unmarked', 'unlock');
      }
    }) as RecordsDeleteDeps['exclusive'],
    scope,
    servesScope: () => true,
    sidecar: () => SIDECAR,
    accountRoot: () => accountRoot,
    noOtherServerLeft: async () => true,
    organizationIds: async () => null,
    forgetExitedTerminals,
    dropChatDrafts,
    fetch: fetch as unknown as typeof globalThis.fetch,
    now: () => NOW,
  };
  return { deps: { ...base, ...overrides }, fetch, order, forgetExitedTerminals, dropChatDrafts };
}

describe('deleteAllRecords', () => {
  it('asks the sidecar to delete, then marks the other store and discards its backup, all under the lock', async () => {
    const { deps: records, fetch, order } = deps();

    expect(await deleteAllRecords(records, () => true)).toEqual({ ok: true });

    expect(fetch).toHaveBeenCalledTimes(1);
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(SIDECAR.origin + FACTORY_RECORDS_PATH);
    expect(init.method).toBe('DELETE');
    expect(init.redirect).toBe('error');
    expect(init.headers).toEqual({ ...SIDECAR.headers, [FACTORY_SIGNED_IN_HEADER]: '1' });
    expect(order).toEqual(['lock', 'fetch', 'forget', 'drop drafts', 'other marked', 'unlock']);

    expect(fs.readFileSync(path.join(other, PENDING_RECORDS_DELETE_MARKER), 'utf-8')).toBe(pendingRecordsDeleteJson('user-1', NOW, true));
    expect(fs.existsSync(path.join(other, 'cowork.db.factory-backup'))).toBe(false);
    expect(marked(active)).toBe(false);
    expect(fs.existsSync(path.join(active, 'cowork.db.factory-backup'))).toBe(true);
  });

  it('removes the marker the serving store kept from a failed start, so its next start deletes nothing made since', async () => {
    const earlier = pendingRecordsDeleteJson('user-1', new Date('2026-12-01T00:00:00.000Z'), true);
    fs.writeFileSync(path.join(active, PENDING_RECORDS_DELETE_MARKER), earlier);
    expect(claimOrgRoot(accountRoot, 'org-a').kind).toBe('claimed');
    expect(pendingRecords({ scope, accountRoot: () => accountRoot })).toEqual({ stores: [{ orgId: 'org-a', state: 'marked' }] });
    const { deps: records } = deps();

    expect(await deleteAllRecords(records, () => true)).toEqual({ ok: true });

    expect(marked(active)).toBe(false);
    expect(pendingRecords({ scope, accountRoot: () => accountRoot })).toEqual({ stores: [{ orgId: 'org-b', state: 'marked' }] });
  });

  it('keeps a serving store’s marker that names another user, or no user', async () => {
    for (const body of [pendingRecordsDeleteJson('user-2', NOW, true), 'not json', '{"requested_at":"2026-12-01T00:00:00.000Z"}']) {
      fs.writeFileSync(path.join(active, PENDING_RECORDS_DELETE_MARKER), body);
      const { deps: records } = deps();

      expect(await deleteAllRecords(records, () => true)).toEqual({ ok: true });

      expect(fs.readFileSync(path.join(active, PENDING_RECORDS_DELETE_MARKER), 'utf-8')).toBe(body);
    }
  });

  /* POSIX reads the refused removal as EACCES, which the removal retries as
     it would a transient Windows lock, so fake timers run out its waits. */
  it.skipIf(process.platform === 'win32')('says incomplete when the serving store’s covered marker can’t be removed', async () => {
    fs.writeFileSync(path.join(active, PENDING_RECORDS_DELETE_MARKER), pendingRecordsDeleteJson('user-1', NOW, true));
    fs.chmodSync(active, 0o555);
    try {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const { deps: records } = deps();
      let result: FactoryRecordsDeleteResult | undefined;
      void deleteAllRecords(records, () => true).then((answer) => { result = answer; });
      while (result === undefined) await vi.advanceTimersByTimeAsync(1_000);
      expect(result).toEqual({ ok: false, failure: 'incomplete' });
    } finally {
      fs.chmodSync(active, 0o755);
    }
    expect(marked(active)).toBe(true);
    expect(marked(other)).toBe(true);
  });

  it('writes no marker, keeps every backup and the serving store’s marker when the delete didn’t commit', async () => {
    const earlier = pendingRecordsDeleteJson('user-1', new Date('2026-12-01T00:00:00.000Z'), true);
    fs.writeFileSync(path.join(active, PENDING_RECORDS_DELETE_MARKER), earlier);
    const answers: Array<[number, unknown]> = [
      [200, undefined], [401, undefined], [403, undefined], [409, { detail: RECORDS_DELETE_CLEANUP_FAILED }],
      [500, undefined], [500, { detail: 'internal_error' }], [500, 'not an object'],
    ];
    for (const [status, body] of answers) {
      diagnostic.mockClear();
      const { deps: records, forgetExitedTerminals } = deps({ fetch: answer(status, body) });
      expect(await deleteAllRecords(records, () => true)).toEqual({ ok: false, failure: 'refused' });
      expect(marked(other)).toBe(false);
      expect(fs.existsSync(path.join(other, 'cowork.db.factory-backup'))).toBe(true);
      expect(fs.readFileSync(path.join(active, PENDING_RECORDS_DELETE_MARKER), 'utf-8')).toBe(earlier);
      expect(forgetExitedTerminals).not.toHaveBeenCalled();
      expect(diagnostic).toHaveBeenCalledWith('main.factory', 'WARNING', 'records_delete_all_refused', { status });
    }
  });

  /* The rows are gone once the delete commits, so a step after it that
     failed still leaves the other stores to mark, and a retry finishes the
     served store's cleanup. */
  it('marks the other stores and says incomplete when the delete committed and a later step failed', async () => {
    fs.writeFileSync(path.join(active, PENDING_RECORDS_DELETE_MARKER), pendingRecordsDeleteJson('user-1', NOW, true));
    const { deps: records, forgetExitedTerminals } = deps({ fetch: answer(500, { detail: RECORDS_DELETE_CLEANUP_FAILED }) });

    expect(await deleteAllRecords(records, () => true)).toEqual({ ok: false, failure: 'incomplete' });

    expect(marked(other)).toBe(true);
    expect(fs.existsSync(path.join(other, 'cowork.db.factory-backup'))).toBe(false);
    expect(marked(active)).toBe(false);
    expect(forgetExitedTerminals).toHaveBeenCalledOnce();
    expect(diagnostic).toHaveBeenCalledWith('main.factory', 'WARNING', 'records_delete_all_cleanup_failed', { status: 500 });
  });

  it('writes no marker and keeps the serving store’s marker when the call fails', async () => {
    fs.writeFileSync(path.join(active, PENDING_RECORDS_DELETE_MARKER), pendingRecordsDeleteJson('user-1', NOW, true));
    const { deps: records } = deps({ fetch: vi.fn(async () => { throw new TypeError('fetch failed'); }) as unknown as typeof fetch });
    expect(await deleteAllRecords(records, () => true)).toEqual({ ok: false, failure: 'unanswered' });
    expect(marked(other)).toBe(false);
    expect(marked(active)).toBe(true);
  });

  /* The sidecar runs its delete, VACUUM and cleanup before it answers, so a
     large store can commit after main stopped waiting. Main lists every other
     store before it asks, so Settings names each one until a later Delete all
     marks it, whether or not the served delete committed. */
  it('lists every other store before it asks, so a delete that answers too late or not at all leaves them in Settings', async () => {
    const answers = [
      vi.fn(async () => { throw new DOMException('The operation was aborted due to timeout', 'TimeoutError'); }),
      vi.fn(async () => { throw new TypeError('fetch failed'); }),
      answer(403),
    ];
    for (const fetch of answers) {
      const { deps: records } = deps({ fetch: fetch as unknown as typeof globalThis.fetch });
      expect((await deleteAllRecords(records, () => true)).ok).toBe(false);
      expect(marked(other)).toBe(false);
      expect(pendingRecords({ scope, accountRoot: () => accountRoot })).toEqual({ stores: [{ orgId: 'org-b', state: 'unmarked' }] });
    }
  });

  /* A quit between the sidecar's answer and the markers leaves only the list
     naming the stores still owed one. */
  it('keeps every other store listed from the sidecar’s answer until its marker is on disk', async () => {
    let readOrganizations!: (ids: ReadonlySet<string> | null) => void;
    const organizationIds = vi.fn(() => new Promise<ReadonlySet<string> | null>((resolve) => { readOrganizations = resolve; }));
    const { deps: records, forgetExitedTerminals } = deps({ organizationIds });

    const answered = deleteAllRecords(records, () => true);
    await vi.waitFor(() => expect(forgetExitedTerminals).toHaveBeenCalledOnce());

    expect(marked(other)).toBe(false);
    expect(pendingRecords({ scope, accountRoot: () => accountRoot })).toEqual({ stores: [{ orgId: 'org-b', state: 'unmarked' }] });
    readOrganizations(null);
    await expect(answered).resolves.toEqual({ ok: true });
    expect(pendingRecords({ scope, accountRoot: () => accountRoot })).toEqual({ stores: [{ orgId: 'org-b', state: 'marked' }] });
    expect(fs.existsSync(path.join(accountRoot, '.pending-records-delete-unmarked'))).toBe(false);
  });

  it('answers unavailable and asks nothing when the lifecycle lock stays held past its wait', async () => {
    vi.useFakeTimers();
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    const ran = vi.fn();
    const { deps: records, fetch } = deps({
      exclusive: (async <T>(work: () => Promise<T>) => {
        await held;
        ran();
        return work();
      }) as RecordsDeleteDeps['exclusive'],
    });

    const answered = deleteAllRecords(records, () => true);
    await vi.advanceTimersByTimeAsync(DELETE_ALL_LIFECYCLE_WAIT_MS);

    await expect(answered).resolves.toEqual({ ok: false, failure: 'unavailable' });
    expect(diagnostic).toHaveBeenCalledWith('main.factory', 'WARNING', 'records_delete_all_lifecycle_busy');
    release();
    await vi.waitFor(() => expect(ran).toHaveBeenCalledOnce());
    await vi.advanceTimersByTimeAsync(0);
    expect(fetch).not.toHaveBeenCalled();
    expect(marked(other)).toBe(false);
  });

  it('waits out a slow delete once it holds the lock', async () => {
    vi.useFakeTimers();
    let respond!: (response: Response) => void;
    const slow = vi.fn(() => new Promise<Response>((resolve) => { respond = resolve; }));
    const { deps: records } = deps({ fetch: slow as unknown as typeof fetch });

    const answered = deleteAllRecords(records, () => true);
    await vi.waitFor(() => expect(slow).toHaveBeenCalledOnce());
    await vi.advanceTimersByTimeAsync(DELETE_ALL_LIFECYCLE_WAIT_MS * 2);
    respond(new Response(null, { status: 204 }));

    await expect(answered).resolves.toEqual({ ok: true });
    expect(marked(other)).toBe(true);
  });

  it('marks the store of an organization the person left as never served again, once their organizations are read in full', async () => {
    const left = path.join(accountRoot, ORGS_DIR, 'org-left');
    fs.mkdirSync(left, { recursive: true });
    fs.writeFileSync(path.join(left, 'cowork.db'), 'records');
    const { deps: records } = deps({ organizationIds: async () => new Set(['org-a', 'org-b']) });

    expect(await deleteAllRecords(records, () => true)).toEqual({ ok: true });

    expect(markerBody(left)).toMatchObject({ served_again: false });
    expect(markerBody(other)).toMatchObject({ served_again: true });
    expect(pendingRecords({ scope, accountRoot: () => accountRoot })).toEqual({ stores: [
      { orgId: 'org-b', state: 'marked' }, { orgId: 'org-left', state: 'not-served-again' },
    ] });
  });

  it('marks every store as one a process may serve again when the organization read fails', async () => {
    for (const organizationIds of [async () => null, async () => { throw new Error('offline'); }]) {
      const { deps: records } = deps({ organizationIds });
      expect(await deleteAllRecords(records, () => true)).toEqual({ ok: true });
      expect(markerBody(other)).toMatchObject({ served_again: true });
    }
  });

  it('calls nothing for a stale document, while signed out, or without the sidecar serving the store', async () => {
    const cases: Array<[Partial<RecordsDeleteDeps>, () => boolean]> = [
      [{}, () => false],
      [{ scope: () => null }, () => true],
      [{ servesScope: () => false }, () => true],
      [{ sidecar: () => null }, () => true],
    ];
    for (const [overrides, documentIsCurrent] of cases) {
      const { deps: records, fetch } = deps(overrides);
      expect(await deleteAllRecords(records, documentIsCurrent)).toEqual({ ok: false, failure: 'unavailable' });
      expect(fetch).not.toHaveBeenCalled();
      expect(marked(other)).toBe(false);
    }
  });

  it('reads the document check inside the lock', async () => {
    const seen: string[] = [];
    const { deps: records, fetch } = deps({
      exclusive: (async (work: () => Promise<unknown>) => {
        seen.push('lock');
        return work();
      }) as RecordsDeleteDeps['exclusive'],
    });
    await deleteAllRecords(records, () => {
      seen.push('document');
      return false;
    });
    expect(seen).toEqual(['lock', 'document']);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('says incomplete when a store can’t be marked', async () => {
    fs.mkdirSync(path.join(other, PENDING_RECORDS_DELETE_MARKER, 'in-the-way'), { recursive: true });
    const { deps: records } = deps();
    expect(await deleteAllRecords(records, () => true)).toEqual({ ok: false, failure: 'incomplete' });
  });

  /* A failed write leaves no marker and no temp file, so only the list of
     unmarked stores keeps the store in Settings until a later Delete all. */
  it.skipIf(process.platform === 'win32')('keeps listing a store whose marker write failed until a later Delete all marks it', async () => {
    fs.chmodSync(other, 0o555);
    try {
      const { deps: records } = deps();
      expect(await deleteAllRecords(records, () => true)).toEqual({ ok: false, failure: 'incomplete' });
    } finally {
      fs.chmodSync(other, 0o755);
    }
    expect(fs.readdirSync(other).sort()).toEqual(['cowork.db', 'cowork.db.factory-backup']);
    expect(pendingRecords({ scope, accountRoot: () => accountRoot })).toEqual({ stores: [{ orgId: 'org-b', state: 'unmarked' }] });

    const { deps: records } = deps();
    expect(await deleteAllRecords(records, () => true)).toEqual({ ok: true });

    expect(pendingRecords({ scope, accountRoot: () => accountRoot })).toEqual({ stores: [{ orgId: 'org-b', state: 'marked' }] });
    expect(fs.existsSync(path.join(accountRoot, '.pending-records-delete-unmarked'))).toBe(false);
  });

  /* An earlier Delete all left org-b listed; the person then runs Delete all
     from org-b itself. */
  it('keeps the served store listed from an earlier Delete all until its own delete commits', async () => {
    const fromOrgB = (): FactoryEditScope => ({ owner: 'user-1', orgId: 'org-b', storeRoot: other });
    const listed = () => pendingRecords({ scope: fromOrgB, accountRoot: () => accountRoot });
    const { deps: earlier } = deps({ fetch: vi.fn(async () => { throw new TypeError('fetch failed'); }) as unknown as typeof fetch });
    expect(await deleteAllRecords(earlier, () => true)).toEqual({ ok: false, failure: 'unanswered' });
    expect(listed()).toEqual({ stores: [{ orgId: 'org-b', state: 'unmarked' }] });

    const refusedOrUnanswered = [answer(403), vi.fn(async () => { throw new TypeError('fetch failed'); }) as unknown as typeof fetch];
    for (const fetch of refusedOrUnanswered) {
      const { deps: records } = deps({ scope: fromOrgB, fetch });
      expect((await deleteAllRecords(records, () => true)).ok).toBe(false);
      expect(listed()).toEqual({ stores: [{ orgId: null, state: 'unmarked' }, { orgId: 'org-b', state: 'unmarked' }] });
    }

    const { deps: committed } = deps({ scope: fromOrgB });
    expect(await deleteAllRecords(committed, () => true)).toEqual({ ok: true });
    expect(listed()).toEqual({ stores: [{ orgId: null, state: 'marked' }] });
    expect(fs.existsSync(path.join(accountRoot, '.pending-records-delete-unmarked'))).toBe(false);
  });

  /* A list it can't read may name the served store, so the rewrite before the
     ask keeps that store's line, and its committed delete drops it. */
  it('keeps the served store listed when the earlier list can’t be read', async () => {
    const fromOrgB = (): FactoryEditScope => ({ owner: 'user-1', orgId: 'org-b', storeRoot: other });
    fs.writeFileSync(path.join(accountRoot, '.pending-records-delete-unmarked'), 'orgs/org-b\n'.repeat(7000));
    const { deps: records } = deps({ scope: fromOrgB, fetch: answer(403) });
    expect((await deleteAllRecords(records, () => true)).ok).toBe(false);
    expect(pendingRecords({ scope: fromOrgB, accountRoot: () => accountRoot }))
      .toEqual({ stores: [{ orgId: null, state: 'unmarked' }, { orgId: 'org-b', state: 'unmarked' }] });
    expect(diagnostic).toHaveBeenCalledWith(
      'main.pending-records-delete', 'WARNING', 'records_delete_could_not_read_the_unmarked_stores', expect.any(Error),
    );
  });

  it('drops the Terminal output of the owner’s exited tabs and the account’s unsent Chat text only once the delete committed', async () => {
    const { deps: committed, forgetExitedTerminals, dropChatDrafts } = deps();
    await deleteAllRecords(committed, () => true);
    expect(forgetExitedTerminals).toHaveBeenCalledExactlyOnceWith('user-1');
    expect(dropChatDrafts).toHaveBeenCalledExactlyOnceWith(accountRoot);

    for (const overrides of [
      { fetch: answer(409) }, { fetch: vi.fn(async () => { throw new TypeError('fetch failed'); }) as unknown as typeof fetch },
      { sidecar: () => null },
    ]) {
      const { deps: records, forgetExitedTerminals: forget, dropChatDrafts: drop } = deps(overrides);
      await deleteAllRecords(records, () => true);
      expect(forget).not.toHaveBeenCalled();
      expect(drop).not.toHaveBeenCalled();
    }
  });

  it('finishes another store’s cut-off factory restore before it answers', async () => {
    fs.writeFileSync(path.join(other, 'cowork.db.factory-restore.tmp'), 'restored copy');
    fs.writeFileSync(path.join(other, 'cowork.db-wal.factory-restore-old'), 'wal of the migrated records');
    const { deps: records } = deps();

    expect(await deleteAllRecords(records, () => true)).toEqual({ ok: true });

    expect(fs.readFileSync(path.join(other, 'cowork.db'), 'utf-8')).toBe('restored copy');
    expect(fs.readdirSync(other).sort()).toEqual([PENDING_RECORDS_DELETE_MARKER, 'cowork.db'].sort());
  });

  it('keeps another store’s owed migration restore while a server left unchecked could hold its database, and says incomplete', async () => {
    await oweMigrationRestore(other);
    const noOtherServerLeft = vi.fn(async () => false);
    const { deps: records } = deps({ noOtherServerLeft });

    expect(await deleteAllRecords(records, () => true)).toEqual({ ok: false, failure: 'incomplete' });

    expect(noOtherServerLeft).toHaveBeenCalledOnce();
    expect(marked(other)).toBe(true);
    expect(fs.readFileSync(path.join(other, 'cowork.db'), 'utf-8')).toBe('migrated records');
    expect(fs.readFileSync(path.join(other, 'cowork.db.pre-migration'), 'utf-8')).toBe('records before the migration');
    expect(fs.existsSync(path.join(other, 'cowork.db.pre-migration.restoring'))).toBe(true);
  });

  it('keeps another store’s begun factory swap while a server left unchecked could hold its database, and says incomplete', async () => {
    fs.writeFileSync(path.join(other, 'cowork.db.factory-restore.tmp'), 'restored copy');
    fs.writeFileSync(path.join(other, 'cowork.db-wal.factory-restore-old'), 'wal of the migrated records');
    const noOtherServerLeft = vi.fn(async () => false);
    const { deps: records } = deps({ noOtherServerLeft });

    expect(await deleteAllRecords(records, () => true)).toEqual({ ok: false, failure: 'incomplete' });

    expect(noOtherServerLeft).toHaveBeenCalled();
    expect(marked(other)).toBe(true);
    expect(fs.readFileSync(path.join(other, 'cowork.db'), 'utf-8')).toBe('records');
    expect(fs.readFileSync(path.join(other, 'cowork.db.factory-restore.tmp'), 'utf-8')).toBe('restored copy');
  });

  /* The migration restore finished its rename, so the database carries the
     identity the intent recorded, but the intent is still there. Delete all
     drops it under the lock, after the marker is on disk, so no start reads
     a marker over an intent it would then refuse for good. */
  it('drops another store’s restore intent whose copy already took the database’s place, and marks the store', async () => {
    await oweMigrationRestore(other);
    fs.renameSync(path.join(other, 'cowork.db.pre-migration'), path.join(other, 'cowork.db'));
    const { deps: records } = deps();

    expect(await deleteAllRecords(records, () => true)).toEqual({ ok: true });

    expect(fs.readFileSync(path.join(other, 'cowork.db'), 'utf-8')).toBe('records before the migration');
    expect(fs.existsSync(path.join(other, 'cowork.db.pre-migration.restoring'))).toBe(false);
    expect(marked(other)).toBe(true);
  });

  it('answers ok when another store’s restore intent lost its copy and its database isn’t that copy, since no copy is left', async () => {
    await oweMigrationRestore(other);
    fs.rmSync(path.join(other, 'cowork.db.pre-migration'));
    const { deps: records } = deps();

    expect(await deleteAllRecords(records, () => true)).toEqual({ ok: true });

    expect(marked(other)).toBe(true);
    expect(fs.existsSync(path.join(other, 'cowork.db.pre-migration.restoring'))).toBe(true);
  });

  it('says incomplete when another store’s owed restore can’t be finished, and keeps its copy', async () => {
    /* The intent holds no identity, so nothing may be put back. */
    fs.writeFileSync(path.join(other, 'cowork.db.pre-migration'), 'copy');
    fs.writeFileSync(path.join(other, 'cowork.db.pre-migration.restoring'), 'no identity');
    const { deps: records } = deps();

    expect(await deleteAllRecords(records, () => true)).toEqual({ ok: false, failure: 'incomplete' });

    expect(marked(other)).toBe(true);
    expect(fs.readFileSync(path.join(other, 'cowork.db.pre-migration'), 'utf-8')).toBe('copy');
  });
});

describe('pendingRecords', () => {
  it('lists the marked stores by organization while signed in, and nothing while signed out', () => {
    expect(claimOrgRoot(accountRoot, 'org-a').kind).toBe('claimed');
    fs.writeFileSync(path.join(other, PENDING_RECORDS_DELETE_MARKER), '{}');
    expect(pendingRecords({ scope, accountRoot: () => accountRoot })).toEqual({ stores: [{ orgId: 'org-b', state: 'marked' }] });
    expect(pendingRecords({ scope: () => null, accountRoot: () => accountRoot })).toEqual({ stores: [] });
  });
});
