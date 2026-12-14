import { useCallback, useEffect, useState } from 'react';

import { useAppVisible } from '../code/useAppVisible';


/**
 * When the person last had each task open, on this device, so a finished
 * task can read as unread until they have seen it since its last change.
 * Code's sidebar (code/taskSeen) and Home's finished tasks (lib/finishedTasks)
 * keep one each, under their own key, so one never marks the other's read.
 *
 * `baseline` stands in for every task without its own entry, so the first run
 * after an upgrade does not mark the whole history unread.
 */
export interface SeenState { baseline: string; seen: Record<string, string> }


export function readSeen(key: string): SeenState {
  try {
    const stored = JSON.parse(window.localStorage.getItem(key) || 'null');
    if (stored && typeof stored.baseline === 'string' && stored.seen && typeof stored.seen === 'object') return stored;
  } catch { /* A fresh baseline below is the safe fallback. */ }
  const fresh = { baseline: new Date().toISOString(), seen: {} };
  writeSeen(key, fresh);
  return fresh;
}


function writeSeen(key: string, state: SeenState): void {
  try {
    window.localStorage.setItem(key, JSON.stringify(state));
  } catch {
    // Unread markers stay correct for this window when storage is unavailable.
  }
}


function later(left: string, right: string): string {
  return Date.parse(right) > Date.parse(left) ? right : left;
}


/** Whether the task changed since the person last had it open. */
export function changedSinceSeen(state: SeenState, id: string, updatedAt: string | null | undefined): boolean {
  if (!updatedAt) return false;
  return Date.parse(updatedAt) > Date.parse(state.seen[id] || state.baseline);
}


/** `state` with each `[id, updatedAt]` marked seen up to that time, or
 *  `state` itself when that changes nothing. Every stamp is kept: pruning
 *  either resurfaces a viewed task or, if the baseline rises to cover it,
 *  hides one that was never opened. */
export function withSeen(state: SeenState, entries: Array<[string, string]>): SeenState {
  let seen = state.seen;
  for (const [id, updatedAt] of entries) {
    if (!id || !updatedAt) continue;
    const previous = seen[id];
    const seenAt = previous ? later(previous, updatedAt) : updatedAt;
    if (seenAt === previous) continue;
    if (seen === state.seen) seen = { ...seen };
    seen[id] = seenAt;
  }
  return seen === state.seen ? state : { ...state, seen };
}


/**
 * The seen marks stored under `key`. The selected task is marked seen, up to
 * its last change, while the app is visible; `markSeen` marks others (a Clear).
 */
export function useSeenMarks(key: string, selectedId: string | null, selectedUpdatedAt: string | null | undefined) {
  const [state, setState] = useState(() => readSeen(key));
  const visible = useAppVisible();

  // The selected task is marked while rendering, when it changes, rather
  // than in an effect: withSeen hands back the same state once it is marked,
  // so this settles in one extra render.
  if (selectedId && selectedUpdatedAt && visible) {
    const marked = withSeen(state, [[selectedId, selectedUpdatedAt]]);
    if (marked !== state) setState(marked);
  }

  // Storage follows the state; the effect only writes it out.
  useEffect(() => { writeSeen(key, state); }, [key, state]);

  const markSeen = useCallback((entries: Array<[string, string]>) => {
    setState((current) => withSeen(current, entries));
  }, []);

  return { state, markSeen };
}
