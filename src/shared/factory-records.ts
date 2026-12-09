/*
 * Settings › Factory › Records, between the window and desktop main. Delete
 * all deletes the signed-in user's records in the store the sidecar serves
 * and marks the account's other stores, whose sidecars delete them at their
 * next start. A row's Delete records… also tells desktop main when its delete
 * committed but its cleanup failed. The handlers are in
 * src/main/factory/ipc.ts; the preload bridge is `factoryRecords`.
 */

/* Why Delete all didn't finish.
   `unavailable`: nothing was asked, because no signed-in sidecar serves the
   window's store (signed out, the sidecar is down, or a switch is moving it),
   or a sidecar start, stop or update held the server lifecycle for longer
   than Delete all waits for it.
   `refused`: the sidecar refused or failed before its delete committed,
   answering something other than 204 or a 500 with
   RECORDS_DELETE_CLEANUP_FAILED. No other store was marked, each stays
   listed as `unmarked`, and a retry runs the delete again.
   `unanswered`: the sidecar didn't answer in time, so its store may or may
   not be deleted. No other store was marked, and each stays listed as
   `unmarked`.
   `incomplete`: the running store's records are gone, but a step after its
   commit failed (RECORDS_DELETE_CLEANUP_FAILED), its own earlier marker
   couldn't be removed, or another store couldn't be marked or still keeps a
   backup copy. */
export type FactoryRecordsDeleteFailure = 'unavailable' | 'refused' | 'unanswered' | 'incomplete';

export type FactoryRecordsDeleteResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly failure: FactoryRecordsDeleteFailure };

/* Where a store that still holds records stands.
   `marked`: it holds the records marker, which a start applies.
   `not-served-again`: its marker says no process serves the store again,
   because Delete all found its organization missing from the person's
   organizations; a start applies it as it does a quarantine bucket's.
   `unmarked`: Delete all lists every other store before it asks the sidecar
   and drops each once its marker is written, so this store's marker write
   failed, a quit cut it off, or the sidecar's answer didn't say its delete
   committed. Nothing deletes its records until a later Delete all marks it. */
export type FactoryRecordsPendingState = 'marked' | 'not-served-again' | 'unmarked';

/* One of the account's stores that still holds records Delete all asked to
   delete. `orgId` is the store's organization, or null when desktop main
   can't tell which organization it belongs to (an account root with no
   organization claim, or a quarantine bucket). */
export interface FactoryRecordsPendingStore {
  readonly orgId: string | null;
  readonly state: FactoryRecordsPendingState;
}

/* The account's stores that still hold records, one entry each, in the order
   desktop main lists the account's stores. */
export interface FactoryRecordsPending {
  readonly stores: readonly FactoryRecordsPendingStore[];
}

/* The preload's `factoryRecords` member. */
export interface FactoryRecordsBridge {
  deleteAll(): Promise<FactoryRecordsDeleteResult>;
  pending(): Promise<FactoryRecordsPending>;
}
