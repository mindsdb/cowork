import { useEffect, useLayoutEffect, useReducer, useRef, useState } from 'react';
import { defaultAgentsPreferences, type AgentsPreferences } from './agentsModel';
import { readAgentsPreferences, saveAgentsPreferences } from './agentsRequests';

type PreferencePatch = Partial<AgentsPreferences>;

export interface AgentsPreferencesState {
  /* What the view shows: the saved view with any change still saving. */
  picks: AgentsPreferences;
  /* The saved view has loaded. */
  ready: boolean;
  /* The saved view's read is in flight with nothing loaded yet, so the list
     waits for its filters. Never true while Cowork's service is offline, and
     false again once the read fails. */
  loading: boolean;
  /* The first read failed, or a change didn't save. */
  error: boolean;
  change: (changes: PreferencePatch) => void;
  retry: () => void;
}

/* What the hook holds for one store's saved view. */
interface SavedView {
  /* The route's last answer; null before the first one. */
  saved: AgentsPreferences | null;
  /* Changes still saving, oldest first. */
  pending: PreferencePatch[];
  loadFailed: boolean;
  /* The fields whose save failed, for Retry. */
  failedChanges: PreferencePatch | null;
}

const NOTHING_READ: SavedView = { saved: null, pending: [], loadFailed: false, failedChanges: null };

function withView(views: Record<string, SavedView>, key: string, change: (view: SavedView) => SavedView) {
  return { ...views, [key]: change(views[key] ?? NOTHING_READ) };
}

/* A save that waited behind another while the window switched stores. Sent
   now, it would land in the other account's view, so it never goes out and
   counts as not saved. */
class StoreChanged extends Error {}

/*
 * The Agents list's saved view, read from the route each time the list
 * mounts, and again whenever the window's store changes, while Cowork's
 * service is online. Each store keeps its own answer, so a switch never shows
 * one account's filters to another. A change shows at once and saves only
 * the fields it changed. Saves go one at a time, in order, so the last answer
 * holds every change. A save still queued when the store changes never goes
 * out (StoreChanged).
 * The Library's preferences (library/useLibraryView.ts) differ: they send
 * each save at once, so two quick changes can answer out of order.
 */
export function useAgentsPreferences(storeKey: string, online: boolean): AgentsPreferencesState {
  const [views, setViews] = useState<Record<string, SavedView>>({});
  const [attempt, reload] = useReducer((n: number) => n + 1, 0);
  const tail = useRef<Promise<unknown>>(Promise.resolve());
  const currentStore = useRef(storeKey);
  useLayoutEffect(() => { currentStore.current = storeKey; }, [storeKey]);
  const view = views[storeKey] ?? NOTHING_READ;

  useEffect(() => {
    if (!online) return undefined;
    const controller = new AbortController();
    readAgentsPreferences(controller.signal).then(prefs => {
      if (!controller.signal.aborted) setViews(all => withView(all, storeKey, read => ({ ...read, saved: prefs, loadFailed: false })));
    }, () => {
      if (!controller.signal.aborted) setViews(all => withView(all, storeKey, read => ({ ...read, loadFailed: true })));
    });
    return () => controller.abort();
  }, [storeKey, online, attempt]);

  function change(changes: PreferencePatch) {
    if (!online || !view.saved) return;
    const store = storeKey;
    const patch = { ...changes };
    setViews(all => withView(all, store, read => ({ ...read, pending: [...read.pending, patch] })));
    const request = tail.current.then(() => {
      if (currentStore.current !== store) throw new StoreChanged();
      return saveAgentsPreferences(patch);
    });
    tail.current = request.catch(() => undefined);
    void request.then(result => {
      setViews(all => withView(all, store, read => {
        if (!read.failedChanges) return { ...read, saved: result };
        const rest = { ...read.failedChanges };
        for (const field of Object.keys(patch) as (keyof AgentsPreferences)[]) delete rest[field];
        return { ...read, saved: result, failedChanges: Object.keys(rest).length ? rest : null };
      }));
    }, () => {
      setViews(all => withView(all, store, read => ({ ...read, failedChanges: { ...read.failedChanges, ...patch } })));
    }).finally(() => {
      setViews(all => withView(all, store, read => ({ ...read, pending: read.pending.filter(update => update !== patch) })));
    });
  }

  const picks = view.pending.reduce<AgentsPreferences>(
    (shown, update) => ({ ...shown, ...update }), view.saved ?? defaultAgentsPreferences);
  return {
    picks,
    ready: Boolean(view.saved),
    loading: online && !view.saved && !view.loadFailed,
    error: (view.loadFailed && !view.saved) || Boolean(view.failedChanges),
    change,
    retry: () => { if (view.failedChanges) change(view.failedChanges); else reload(); },
  };
}
