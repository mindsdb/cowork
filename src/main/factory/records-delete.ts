/*
 * Delete all, from Settings › Factory › Records. Desktop main asks the sidecar
 * it started to delete the signed-in user's records in the store it serves,
 * and only once that delete has committed marks the account's other stores,
 * whose sidecars delete them at their next start (pending-records-delete.ts).
 * The delete committed when the sidecar answers 204, or 500 with
 * RECORDS_DELETE_CLEANUP_FAILED, which says a step after the commit failed.
 * Before it asks, main lists the other stores as owed a marker, so a delete
 * that commits with no answer in time, or a quit before the markers, still
 * leaves each of them named in Settings until a later Delete all marks it.
 * The served store keeps its own line from an earlier Delete all until its
 * delete commits.
 *
 * All of it runs under the server lifecycle lock, so no sidecar starts or
 * stops between the delete and the markers. The store that answered is then
 * the only store left unmarked, and no marked store has a sidecar on it whose
 * owed restores the marking finishes or whose backups it discards. A marker
 * the answering store kept from a start whose delete failed is removed, since
 * the served delete covered it. Delete all waits for the lock only so long,
 * since a sidecar start holds it for up to a minute. ipc.ts answers the
 * window with the result.
 */

import { diagnostic } from '../../shared/diagnostics';
import { FACTORY_RECORDS_PATH, RECORDS_DELETE_CLEANUP_FAILED } from '../../shared/factory-contract';
import type { FactoryRecordsDeleteResult, FactoryRecordsPending } from '../../shared/factory-records';
import { FACTORY_SIGNED_IN_HEADER } from '../../shared/server-launch';
import {
  listedAsUnmarked,
  markStoresForRecordsDelete,
  pendingRecordsDeleteStores,
  removeCoveredRecordsDeleteMarker,
  storeServedAgain,
  storesToMarkForRecordsDelete,
  writeUnmarkedStores,
} from '../pending-records-delete';
import type { FactoryEditScope } from '../server-process';
import type { SidecarTarget } from './launch-client';
import { finishInterruptedRestore } from './restore-guard';

const LOGGER = 'main.factory';

/* The sidecar deletes in one transaction and then runs VACUUM, which rewrites
   the whole database file, so a large store takes a while. */
const DELETE_ALL_DEADLINE_MS = 60_000;

/* How long Delete all waits for the server lifecycle lock before it answers
   unavailable. A sidecar start or an update holds the lock far longer than
   the pane should sit on a busy confirm. */
export const DELETE_ALL_LIFECYCLE_WAIT_MS = 15_000;

export interface RecordsDeleteDeps {
  /* Runs `work` with no sidecar start or stop in between (withServerLifecycle). */
  readonly exclusive: <T>(work: () => Promise<T>) => Promise<T>;
  /* The signed-in owner, organization and store (factoryEditScope), or null
     while signed out. `owner` is the COWORK_FACTORY_OWNER_USER_ID the sidecar
     was started with, which it stores as the records' user id. */
  readonly scope: () => FactoryEditScope | null;
  /* Whether the running sidecar serves `scope` (canEditFactoryStore). */
  readonly servesScope: (scope: FactoryEditScope) => boolean;
  /* The sidecar this app started and handed its secret (launchSidecarTarget). */
  readonly sidecar: () => SidecarTarget | null;
  /* The signed-in account's data root (accountDataRoot). */
  readonly accountRoot: () => string;
  /* Whether no server but the running sidecar can hold a store's database
     (noOtherServerLeft), the proof both restores ask for before they put a
     marked store's copy back. */
  readonly noOtherServerLeft: () => Promise<boolean>;
  /* The ids of every organization the person belongs to (listMindsOrgs), or
     null when they couldn't be read in full. A marked store of an
     organization missing from them is one no process serves again. */
  readonly organizationIds: () => Promise<ReadonlySet<string> | null>;
  /* Drops the kept Terminal output of the owner's exited Claude Code tabs in
     every store of the account (forgetOwnersExitedFactoryTerminals), once the
     served delete committed: the served store's records are gone, and the
     markers delete the other stores' at their next start. */
  readonly forgetExitedTerminals: (owner: string) => void;
  /* Drops every session's unsent Chat text in every store of the account
     (dropAccountChatDrafts), running agents' included, once the served
     delete committed. */
  readonly dropChatDrafts: (accountRoot: string) => void;
  readonly fetch: typeof fetch;
  readonly now: () => Date;
}

/* What the sidecar's answer says about its store. */
type ServedDelete = 'deleted' | 'cleanup-failed' | 'refused' | 'unanswered';

/**
 * Deletes the signed-in user's records in the running store, then marks the
 * account's other stores. Never rejects.
 *
 * `documentIsCurrent` says whether the window's document still belongs to the
 * signed-in store (captureFactoryLaunchDocument in launch-wiring.ts), so a
 * click from before an account or organization change deletes nothing. The
 * bearer token and window proof in the sidecar's headers, and the signed-in
 * assertion, are what the route's WindowProof and owner checks read. The
 * document check, the scope, the sidecar and the account root are read
 * together, with no await between them, so they all describe the same moment.
 *
 * Answers unavailable, with nothing asked, when the lifecycle lock stays held
 * for DELETE_ALL_LIFECYCLE_WAIT_MS. The queued work then does nothing once it
 * gets the lock.
 */
export function deleteAllRecords(
  deps: RecordsDeleteDeps,
  documentIsCurrent: () => boolean,
): Promise<FactoryRecordsDeleteResult> {
  let started = false;
  let abandoned = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const lockWait = new Promise<FactoryRecordsDeleteResult>((resolve) => {
    timer = setTimeout(() => {
      if (started) return;
      abandoned = true;
      diagnostic(LOGGER, 'WARNING', 'records_delete_all_lifecycle_busy');
      resolve({ ok: false, failure: 'unavailable' });
    }, DELETE_ALL_LIFECYCLE_WAIT_MS);
  });
  const run = deps.exclusive(async (): Promise<FactoryRecordsDeleteResult> => {
    if (abandoned) return { ok: false, failure: 'unavailable' };
    started = true;
    clearTimeout(timer);
    return deleteUnderLock(deps, documentIsCurrent);
  });
  return Promise.race([run, lockWait]);
}

async function deleteUnderLock(deps: RecordsDeleteDeps, documentIsCurrent: () => boolean): Promise<FactoryRecordsDeleteResult> {
  const scope = documentIsCurrent() ? deps.scope() : null;
  const sidecar = scope && deps.servesScope(scope) ? deps.sidecar() : null;
  if (!scope || !sidecar) return { ok: false, failure: 'unavailable' };
  const accountRoot = deps.accountRoot();
  const stores = storesToMarkForRecordsDelete(accountRoot, scope.storeRoot);
  /* Listed before the ask: a delete can commit without its answer reaching
     main, and main can quit before it marks, and either way the list keeps
     every other store in Settings. The served store keeps the line an
     earlier Delete all left it until its own delete commits, so a delete
     its sidecar refuses or never answers still leaves it in Settings. */
  const owed = listedAsUnmarked(accountRoot, scope.storeRoot) ? [...stores, scope.storeRoot] : stores;
  const listed = await writeUnmarkedStores(accountRoot, owed);
  const organizations = deps.organizationIds().catch(() => null);
  const served = await askSidecar(deps, sidecar);
  if (served === 'refused' || served === 'unanswered') return { ok: false, failure: served };
  deps.forgetExitedTerminals(scope.owner);
  deps.dropChatDrafts(accountRoot);
  const ownMarkerGone = await removeCoveredRecordsDeleteMarker(scope.storeRoot, scope.owner);
  const orgIds = await organizations;
  const marked = await markStoresForRecordsDelete(stores, {
    userId: scope.owner,
    requestedAt: deps.now(),
    servedAgain: (storeRoot) => storeServedAgain(accountRoot, storeRoot, orgIds),
  }, finishInterruptedRestore, deps.noOtherServerLeft);
  const relisted = await writeUnmarkedStores(accountRoot, marked.unmarked);
  if (
    served === 'cleanup-failed' || !ownMarkerGone || !listed || !relisted
    || marked.unmarked.length > 0 || marked.backupsKept.length > 0
  ) {
    return { ok: false, failure: 'incomplete' };
  }
  return { ok: true };
}

/* Sends the delete, and reads whether it committed. Only a 500 whose JSON
   `detail` is RECORDS_DELETE_CLEANUP_FAILED says it did despite the failure. */
async function askSidecar(deps: RecordsDeleteDeps, sidecar: SidecarTarget): Promise<ServedDelete> {
  try {
    const response = await deps.fetch(sidecar.origin + FACTORY_RECORDS_PATH, {
      method: 'DELETE',
      headers: { ...sidecar.headers, [FACTORY_SIGNED_IN_HEADER]: '1' },
      redirect: 'error',
      signal: AbortSignal.timeout(DELETE_ALL_DEADLINE_MS),
    });
    if (response.status === 204) return 'deleted';
    const detail = response.status === 500 ? await errorDetail(response) : null;
    if (detail === RECORDS_DELETE_CLEANUP_FAILED) {
      diagnostic(LOGGER, 'WARNING', 'records_delete_all_cleanup_failed', { status: response.status });
      return 'cleanup-failed';
    }
    diagnostic(LOGGER, 'WARNING', 'records_delete_all_refused', { status: response.status });
    return 'refused';
  } catch (error) {
    diagnostic(LOGGER, 'WARNING', 'records_delete_all_unanswered', error);
    return 'unanswered';
  }
}

/* The `detail` string of an error body, or null when the body isn't JSON
   with one. */
async function errorDetail(response: Response): Promise<string | null> {
  try {
    const body: unknown = await response.json();
    if (typeof body !== 'object' || body === null) return null;
    const detail = (body as { readonly detail?: unknown }).detail;
    return typeof detail === 'string' ? detail : null;
  } catch {
    return null;
  }
}

/* The signed-in account's stores that still hold records Delete all asked to
   delete; none while signed out. Throws when the list of unmarked stores
   can't be read, so the window keeps the list it last showed. */
export function pendingRecords(deps: Pick<RecordsDeleteDeps, 'scope' | 'accountRoot'>): FactoryRecordsPending {
  return { stores: deps.scope() ? pendingRecordsDeleteStores(deps.accountRoot()) : [] };
}
