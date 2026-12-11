// Whether this desktop reaches the person's Cowork Cloud (ENG-4938), for every
// cloud section at once: the Scheduled page, Connect Apps and Data, Artifacts,
// the schedule form and the publish gate.
//
// One probe, `GET cloud/capabilities/datasources`, answers both questions the
// sections ask: is there a cloud (and may I use it), and which database
// connectors it runs. A module store like lib/orgMode, read through
// useSyncExternalStore, so the sections share one answer instead of each
// probing. Nothing is written to disk.
//
// Desktop only. On the web build the state is `unavailable` from the start and
// no request is ever made, so nothing there changes.
import { useSyncExternalStore } from 'react';
import { cloudApi } from '../api';
import { host } from '../../platform/host';
import { CLOUD_STATE, cloudStateFromProbe } from './cloudErrors';

const INITIAL = Object.freeze({
  state: host.isElectron ? CLOUD_STATE.UNKNOWN : CLOUD_STATE.UNAVAILABLE,
  capabilities: null,
});

let snapshot = INITIAL;
let inflight = null;
let authListening = false;
let signInHandler = null;
const listeners = new Set();

function publish(next) {
  if (next.state === snapshot.state && next.capabilities === snapshot.capabilities) return;
  snapshot = next;
  listeners.forEach((fn) => fn());
}

/** The current answer: { state, capabilities }. */
export function getCloudSnapshot() {
  return snapshot;
}

/**
 * Asks the cloud again (once per call, joined while one is in flight).
 * Resolves with the new snapshot.
 */
export function refreshCloud() {
  if (!host.isElectron) return Promise.resolve(snapshot);
  if (inflight) return inflight;
  let probe;
  try {
    probe = cloudApi.fetchDatasourceCapabilities();
  } catch {
    // An API client without the call reaches no cloud.
    probe = null;
  }
  if (!probe) {
    publish({ state: CLOUD_STATE.UNAVAILABLE, capabilities: null });
    return Promise.resolve(snapshot);
  }
  inflight = probe
    .then(
      (capabilities) => ({ state: CLOUD_STATE.READY, capabilities: capabilities || null }),
      (err) => ({ state: cloudStateFromProbe(err), capabilities: null }),
    )
    .then((next) => {
      publish(next);
      return snapshot;
    })
    .finally(() => { inflight = null; });
  return inflight;
}

function listenForAuth() {
  if (authListening || !host.isElectron || typeof host.onMindsHubAuthChanged !== 'function') return;
  authListening = true;
  // Signing in or out changes what the pass-through answers at once.
  host.onMindsHubAuthChanged(() => { void refreshCloud(); });
}

export function subscribeCloud(fn) {
  listeners.add(fn);
  listenForAuth();
  if (snapshot.state === CLOUD_STATE.UNKNOWN && !inflight) void refreshCloud();
  return () => { listeners.delete(fn); };
}

/** { state, capabilities } for the person's cloud, probing it on first use. */
export function useCloud() {
  return useSyncExternalStore(subscribeCloud, getCloudSnapshot, getCloudSnapshot);
}

/** Whether cloud sections should draw at all (anything but no cloud / not known yet). */
export function showsCloud(state) {
  return state === CLOUD_STATE.READY || state === CLOUD_STATE.SIGNED_OUT || state === CLOUD_STATE.UNREACHABLE;
}

/**
 * App hands over its MindsHub sign-in flow (useSso's), so a cloud section's
 * "Sign in" runs the same one the account card does.
 */
export function setCloudSignInHandler(fn) {
  signInHandler = typeof fn === 'function' ? fn : null;
}

export async function signInToCloud() {
  if (signInHandler) await signInHandler();
  else if (host.isElectron) await host.mindshubLogin();
  return refreshCloud();
}

/**
 * Whether the cloud runs `connectorId` as a database connection: some method
 * the capabilities list for it is available. Fails closed: no answer, no
 * entry, or every method off reads as not available.
 */
export function cloudRunsConnector(capabilities, connectorId) {
  const methods = capabilities?.datasources?.[connectorId]?.methods;
  if (!methods || typeof methods !== 'object') return false;
  return Object.values(methods).some((m) => m?.available === true);
}

// Tests only: back to a fresh, unprobed store.
export function resetCloudForTests(next = INITIAL) {
  snapshot = next;
  inflight = null;
  listeners.clear();
}
