/*
 * Factory health's reads: the state snapshot's `sessions` and `work_items`
 * parts and the coverage route, read when the pane opens and again every 30
 * seconds while it stays open and Cowork is connected. Every request is a
 * GET, and nothing here writes.
 *
 * A failed read keeps the last answer on screen, marked stale: the pane
 * reports a failure only while it holds no answer at all.
 */
import { useCallback, useEffect, useRef, useState } from 'react';

import { FactoryReadFailed, isSignedOutRefusal, readFactoryRoute, type FactoryRead } from '../factoryRead';
import { FACTORY_COVERAGE_PATH, parseFactoryCoverage, type FactoryCoverage } from './coverage';
import { FACTORY_STATE_PATH, parseHealthSnapshot, type HealthSnapshot } from './snapshot';

export const HEALTH_REFRESH_MS = 30_000;

export interface HealthReading {
  snapshot: HealthSnapshot;
  /* null when the sidecar has no coverage route (a 404), or refuses it
     while the window is signed out (a 401 signed_in_account_required). */
  coverage: FactoryCoverage | null;
  /* When this answer was read. */
  asOf: Date;
}

export type HealthLoad =
  | { kind: 'loading' }
  | { kind: 'failed' }
  /* `stale` once a later read failed: `reading` is then the last one that
     loaded, and the pane says how old it is. */
  | { kind: 'ready'; reading: HealthReading; stale: boolean };

/* The coverage route's read. Its 401 while the window is signed out reads
   as no coverage, as its 404 does, since only signing in would change it;
   the snapshot still shows. */
async function readCoverage(signal: AbortSignal): Promise<FactoryRead> {
  try {
    return await readFactoryRoute(FACTORY_COVERAGE_PATH, signal);
  } catch (error) {
    if (isSignedOutRefusal(error)) return { kind: 'missing' };
    throw error;
  }
}

/** One reading, or a thrown error when either read fails or doesn't match
 * its contract. A 404 from the coverage route is no failure: that route comes
 * with a later build. Nor is its 401 while the window is signed out. */
export async function readFactoryHealth(signal: AbortSignal): Promise<HealthReading> {
  const [state, coverage] = await Promise.all([
    readFactoryRoute(FACTORY_STATE_PATH, signal),
    readCoverage(signal),
  ]);
  if (state.kind !== 'body') throw new FactoryReadFailed('state route missing');
  const snapshot = parseHealthSnapshot(state.body);
  if (!snapshot) throw new FactoryReadFailed('malformed state');
  let parsedCoverage: FactoryCoverage | null = null;
  if (coverage.kind === 'body') {
    parsedCoverage = parseFactoryCoverage(coverage.body);
    if (!parsedCoverage) throw new FactoryReadFailed('malformed coverage');
  }
  return { snapshot, coverage: parsedCoverage, asOf: new Date() };
}

/**
 * The pane's load. `connected` is whether Cowork's service answers now:
 * while it doesn't, nothing is read and the last answer stays.
 */
export function useFactoryHealth(connected: boolean): { load: HealthLoad; retry: () => void } {
  const [load, setLoad] = useState<HealthLoad>({ kind: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const latest = useRef<HealthReading | null>(null);

  useEffect(() => {
    if (!connected) return undefined;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tick = async () => {
      try {
        const reading = await readFactoryHealth(controller.signal);
        if (controller.signal.aborted) return;
        latest.current = reading;
        setLoad({ kind: 'ready', reading, stale: false });
      } catch {
        if (controller.signal.aborted) return;
        /* Keep what loaded last, marked stale; report a failure only without it. */
        setLoad(latest.current ? { kind: 'ready', reading: latest.current, stale: true } : { kind: 'failed' });
      }
      if (!controller.signal.aborted) timer = setTimeout(tick, HEALTH_REFRESH_MS);
    };
    if (!latest.current) setLoad({ kind: 'loading' });
    void tick();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [connected, attempt]);

  const retry = useCallback(() => setAttempt((n) => n + 1), []);
  return { load, retry };
}
