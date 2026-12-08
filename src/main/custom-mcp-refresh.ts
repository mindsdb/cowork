/*
 * Refresh loops of custom MCP connections, keyed by store root and connection
 * id. A loop refreshes the access token from the keychain's refresh token a
 * few minutes before it expires and hands the new one to the server.
 *
 * When a refresh is due is decided from the wall clock, not from a timer per
 * loop: timers stop counting while the computer sleeps, so a timer set for a
 * token's expiry fires late by the length of the sleep. One shared tick checks
 * every loop while any exists, and a wake checks at once and twice more soon
 * after, clearing each loop's wait for a retry first, so a refresh the sleep
 * cut off or a network still coming back is tried again within seconds.
 *
 * A loop belongs to one server run: before every call to the login server it
 * checks that run is still current (no restart, no account switch) and still
 * reports custom MCP, and stops otherwise; the next start's hand-over starts
 * a new one. A connection the server says is missing stops its loop and loses
 * its keychain entries. A refused refresh stops the loop: only reconnecting helps.
 */

import { diagnostic } from '../shared/diagnostics';
import { appSecretGeneration, isCustomMcpAvailable } from './app-secret';
import type { GuardedFetch } from './guarded-fetch';
import { McpOAuthError } from './mcp-oauth';
import { notifyRenderer } from './token-refresh';
import { activeStoreRoot } from './server-process';
import { deleteConnection as deleteKeychainEntries } from './custom-mcp-keychain';
import { CONNECTION_MISSING, CustomMcpRouteError, errorName, putHeld } from './custom-mcp-routes';
import { customMcpFetch, readStoredSettings, refreshedToken } from './custom-mcp-tokens';

// Refresh this long before the token expires.
const LEAD_MS = 5 * 60_000;
// A token with no lifetime is refreshed this often.
const NO_EXPIRY_EVERY_MS = 30 * 60_000;
// Even a long-lived token is refreshed at least this often.
const MAX_AGE_MS = 24 * 60 * 60_000;
const RETRY_DELAYS_MS = [60_000, 5 * 60_000];
const RETRY_STEADY_MS = 15 * 60_000;
const TICK_MS = 30_000;
// After a wake, checked at once and again at these delays.
const WAKE_RECHECKS_MS = [10_000, 30_000];

interface Loop {
  stopped: boolean;
  generation: string | null;
  fetchFn: GuardedFetch;
  /** The held token's expiry in wall-clock milliseconds, if known. */
  expiresAt: number | undefined;
  /** Wall-clock time of the last refresh, or of the start. */
  refreshedAt: number;
  /** No refresh before this wall-clock time, after a failure. */
  nextAttemptAt: number;
  failures: number;
  /** Set from when a refresh is queued on the lock until it ends. */
  busy: boolean;
}

const loops = new Map<string, Loop>();
const chains = new Map<string, Promise<unknown>>();
let ticker: ReturnType<typeof setInterval> | null = null;
const wakeRechecks = new Set<ReturnType<typeof setTimeout>>();

function loopKey(storeRoot: string, id: string): string {
  return `${storeRoot}|${id}`;
}

/** The store root and connection id of a loop key; the id never holds a `|`, the root may. */
function splitKey(key: string): [string, string] {
  return [key.slice(0, key.lastIndexOf('|')), key.slice(key.lastIndexOf('|') + 1)];
}

/**
 * Runs `run` once every earlier holder of this connection's lock is done.
 * Everything that changes a connection's tokens holds it: a loop's refresh,
 * the start-up hand-over, reconnect and disconnect, so none of them writes a
 * refresh token another has replaced or removed.
 */
export function withConnectionLock<T>(storeRoot: string, id: string, run: () => Promise<T>): Promise<T> {
  const key = loopKey(storeRoot, id);
  const previous = chains.get(key) ?? Promise.resolve();
  const next = previous.then(run, run);
  const tail = next.then(() => undefined, () => undefined);
  chains.set(key, tail);
  void tail.then(() => {
    if (chains.get(key) === tail) chains.delete(key);
  });
  return next;
}

/**
 * Starts (or restarts) the refresh loop of one connection for the current
 * server run. `expiresAt` is the held token's expiry in milliseconds, if known;
 * the token was just refreshed or handed over, so its age starts now.
 * Side effects: replaces any loop of the same store and id; starts the tick.
 */
export function startRefreshLoop(storeRoot: string, id: string, expiresAt: number | undefined, fetchFn: GuardedFetch = customMcpFetch()): void {
  stopRefreshLoop(storeRoot, id);
  loops.set(loopKey(storeRoot, id), {
    stopped: false,
    generation: appSecretGeneration(),
    fetchFn,
    expiresAt,
    refreshedAt: Date.now(),
    nextAttemptAt: 0,
    failures: 0,
    busy: false,
  });
  if (!ticker) {
    ticker = setInterval(refreshDueConnections, TICK_MS);
    ticker.unref?.();
  }
}

/** Stops `loop`, and removes it from the map only while it is still the
 *  connection's loop, so a stopped loop never ends a newer one. The tick
 *  ends with the last loop. */
function stopLoop(storeRoot: string, id: string, loop: Loop): void {
  loop.stopped = true;
  const key = loopKey(storeRoot, id);
  if (loops.get(key) === loop) loops.delete(key);
  if (loops.size === 0 && ticker) {
    clearInterval(ticker);
    ticker = null;
  }
}

/** Stops the loop of one connection, so no later refresh runs for it. A
 *  refresh already waiting on the lock sees the stop and does nothing. */
export function stopRefreshLoop(storeRoot: string, id: string): void {
  const loop = loops.get(loopKey(storeRoot, id));
  if (loop) stopLoop(storeRoot, id, loop);
}

/** Stops every loop and the pending checks after a wake, as the app quits. */
export function stopAllCustomRefreshLoops(): void {
  for (const key of [...loops.keys()]) {
    const [storeRoot, id] = splitKey(key);
    stopRefreshLoop(storeRoot, id);
  }
  for (const timer of wakeRechecks) clearTimeout(timer);
  wakeRechecks.clear();
}

export function hasRefreshLoop(storeRoot: string, id: string): boolean {
  return loops.has(loopKey(storeRoot, id));
}

/**
 * Run when the computer wakes: checks every loop at once and again 10 s and
 * 30 s later. Each check first clears every loop's wait for a retry, so a
 * refresh that fails while the network comes back is tried at the next one.
 * Side effects: replaces the pending checks of an earlier wake.
 */
export function checkCustomMcpRefreshesAfterResume(): void {
  for (const timer of wakeRechecks) clearTimeout(timer);
  wakeRechecks.clear();
  checkAfterWake();
  for (const delay of WAKE_RECHECKS_MS) {
    const timer = setTimeout(() => {
      wakeRechecks.delete(timer);
      checkAfterWake();
    }, delay);
    timer.unref?.();
    wakeRechecks.add(timer);
  }
}

/** One check after a wake: clears every loop's wait for a retry, then refreshes what is due. */
function checkAfterWake(): void {
  for (const loop of loops.values()) {
    loop.failures = 0;
    loop.nextAttemptAt = 0;
  }
  refreshDueConnections();
}

/** Whether `loop` should refresh at wall-clock time `now`. */
function isDue(loop: Loop, now: number): boolean {
  if (loop.stopped || loop.busy || now < loop.nextAttemptAt) return false;
  if (now - loop.refreshedAt >= MAX_AGE_MS) return true;
  if (loop.expiresAt === undefined) return now - loop.refreshedAt >= NO_EXPIRY_EVERY_MS;
  return now >= loop.expiresAt - LEAD_MS;
}

/** Queues the refresh of every loop that is due, each under its connection's lock. */
function refreshDueConnections(): void {
  const now = Date.now();
  for (const [key, loop] of loops) {
    if (!isDue(loop, now)) continue;
    const [storeRoot, id] = splitKey(key);
    loop.busy = true;
    void withConnectionLock(storeRoot, id, () => refreshOnce(storeRoot, id, loop)).finally(() => {
      loop.busy = false;
    });
  }
}

/** The "reconnect needed" warning built-in connectors show, named by the server's label. */
export function notifyRefused(id: string, label: string): void {
  notifyRenderer({ engine: label, name: id, accountEmail: '', permanent: true });
}

/** Whether the loop may still call the login server for its store's run. */
function stillOwned(storeRoot: string, loop: Loop): boolean {
  return !loop.stopped && isCustomMcpAvailable() && activeStoreRoot() === storeRoot && appSecretGeneration() === loop.generation;
}

async function refreshOnce(storeRoot: string, id: string, loop: Loop): Promise<void> {
  if (!stillOwned(storeRoot, loop)) {
    stopLoop(storeRoot, id, loop);
    return;
  }
  let label = id;
  try {
    const settings = await readStoredSettings(storeRoot, id);
    if (settings) label = settings.label;
    const tokens = settings ? await refreshedToken(storeRoot, id, settings, loop.fetchFn) : null;
    if (!tokens) {
      stopLoop(storeRoot, id, loop);
      return;
    }
    if (!stillOwned(storeRoot, loop)) return;
    await putHeld(id, {
      access_token: tokens.accessToken,
      ...(tokens.expiresAt ? { expires_at: new Date(tokens.expiresAt).toISOString() } : {}),
    });
    loop.expiresAt = tokens.expiresAt;
    loop.refreshedAt = Date.now();
    loop.failures = 0;
    loop.nextAttemptAt = 0;
  } catch (err) {
    if (err instanceof CustomMcpRouteError && err.status === 404 && err.error === CONNECTION_MISSING) {
      stopLoop(storeRoot, id, loop);
      await deleteKeychainEntries(storeRoot, id).catch((deleteErr) => {
        diagnostic('main.custom-mcp', 'WARNING', 'custom_mcp_cleanup_failed', `[custom-mcp] could not remove keychain entries of ${id}: ${errorName(deleteErr)}`);
      });
      return;
    }
    if (err instanceof McpOAuthError && err.code === 'grant_refused') {
      diagnostic('main.custom-mcp', 'WARNING', 'custom_mcp_refresh_refused', `[custom-mcp] the login server refused the refresh of ${id}; it needs reconnecting`);
      stopLoop(storeRoot, id, loop);
      notifyRefused(id, label);
      return;
    }
    diagnostic('main.custom-mcp', 'WARNING', 'custom_mcp_refresh_failed', `[custom-mcp] refresh of ${id} failed: ${errorName(err)}`);
    loop.nextAttemptAt = Date.now() + (RETRY_DELAYS_MS[loop.failures] ?? RETRY_STEADY_MS);
    loop.failures += 1;
  }
}
