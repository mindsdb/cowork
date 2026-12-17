/*
 * Whether the window's Factory has an account, as desktop main decides it
 * (src/shared/factory-account.ts): the account main uses for Factory, not
 * Cowork's MindsHub sign-in flag, which can read signed out while main still
 * names the account. One store serves every reader. It subscribes to main's
 * pushes while any reader is mounted, reads the state once on the first
 * subscription, and forgets it when the last reader leaves.
 *
 * `unknown` until main answers, and for good on the web and on a shell that
 * predates the read. Unknown never reads as signed out: a surface shows its
 * signed-out state only for `signed_out`.
 */
import { useSyncExternalStore } from 'react';
import type { FactoryAccountState } from '../../../../shared/factory-account';
import { diagnostic } from '../../../../shared/diagnostics';
import { host } from '../../../platform/host';

export type FactoryAccount = FactoryAccountState | 'unknown';

let current: FactoryAccount = 'unknown';
const readers = new Set<() => void>();
let stop: (() => void) | null = null;

function publish(next: FactoryAccount): void {
  if (next === current) return;
  const signedIn = current === 'signed_out' && next === 'signed_in';
  current = next;
  for (const reader of readers) reader();
  if (signedIn) accessReturned();
}

/* Follows main while any reader is mounted. A push that lands before the
   first read answers is newer than that answer, so the answer is dropped. */
function follow(): () => void {
  let live = true;
  let pushed = false;
  const unsubscribe = host.onFactoryAccountChanged(state => {
    pushed = true;
    publish(state);
  });
  host.getFactoryAccountState().then(state => {
    if (live && !pushed && state) publish(state);
  }, (error: unknown) => {
    diagnostic('renderer.factory', 'WARNING', 'factory_account_read_failed', error);
  });
  return () => {
    live = false;
    unsubscribe();
  };
}

function subscribe(reader: () => void): () => void {
  readers.add(reader);
  if (!stop) stop = follow();
  return () => {
    readers.delete(reader);
    if (readers.size > 0 || !stop) return;
    stop();
    stop = null;
    /* No push reaches a store with no reader, so a later reader starts from
       not known and reads again. */
    current = 'unknown';
  };
}

function snapshot(): FactoryAccount {
  return current;
}

/** The window's Factory account state: `unknown` until main's first answer. */
export function useFactoryAccount(): FactoryAccount {
  return useSyncExternalStore(subscribe, snapshot);
}

/* Whether Cowork's service answers, as App's serverOnline says. App runs
   the Inbox's stream above every provider it draws, so the value lives in a
   store rather than a context. It reads as answering until App says
   otherwise, as on the web and in a test of one view. */
let serviceAnswering = true;
const serviceReaders = new Set<() => void>();

/** Tells the signed-out rule below whether Cowork's service answers. */
export function setFactoryServiceAnswering(next: boolean): void {
  if (next === serviceAnswering) return;
  serviceAnswering = next;
  for (const reader of serviceReaders) reader();
  if (next) accessReturned();
}

/* How many times Factory's access came back: Cowork's service answering
   after a gap, or main saying signed in after signed out. A sign-in does
   both, since main restarts the service onto the account. A read that
   failed meanwhile, such as a launch's checks or the Start box's picks,
   reads again when the count moves; nothing else would, until the window
   takes the focus. */
let accessReturns = 0;
const accessReaders = new Set<() => void>();

function accessReturned(): void {
  accessReturns += 1;
  for (const reader of accessReaders) reader();
}

/** Calls `reader` each time Factory's access comes back. */
export function subscribeFactoryAccessReturns(reader: () => void): () => void {
  accessReaders.add(reader);
  return () => { accessReaders.delete(reader); };
}

function accessReturnsSnapshot(): number {
  return accessReturns;
}

/** The count of times Factory's access came back, for a read to key on. */
export function useFactoryAccessReturns(): number {
  return useSyncExternalStore(subscribeFactoryAccessReturns, accessReturnsSnapshot);
}

function subscribeService(reader: () => void): () => void {
  serviceReaders.add(reader);
  return () => { serviceReaders.delete(reader); };
}

function serviceSnapshot(): boolean {
  return serviceAnswering;
}

/** Whether Cowork's service answers, as App last said. */
export function useFactoryServiceAnswering(): boolean {
  return useSyncExternalStore(subscribeService, serviceSnapshot);
}

/** The rule every signed-out surface follows: main says Factory is signed
 *  out and Cowork's service answers. While the service doesn't answer, a
 *  surface shows its Reconnecting state and offers no Sign in, as it does
 *  signed in, and the signed-out state comes back once the service answers. */
export function factorySignedOut(account: FactoryAccount, answering: boolean): boolean {
  return account === 'signed_out' && answering;
}

/** factorySignedOut for the window's account and its service. */
export function useFactorySignedOut(): boolean {
  return factorySignedOut(useFactoryAccount(), useFactoryServiceAnswering());
}

/** Whether the side bar's footer says Cowork is reconnecting: while the
 *  service is down, and while the Inbox's stream is down or its first read
 *  failed. Signed out, the stream's state says nothing about the service,
 *  and the side bar's own line asks the user to sign in. */
export function factoryFooterReconnecting(load: { stale: boolean; failed: boolean }, serverOnline: boolean,
  account: FactoryAccount): boolean {
  return !serverOnline || (!factorySignedOut(account, serverOnline) && (load.stale || load.failed));
}
