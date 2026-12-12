import { useCallback, useEffect, useLayoutEffect, useReducer, useRef, useState, useSyncExternalStore } from 'react';
import { defaultPreferences, listPages, type LibraryPreferences, type PageSummary } from './pages';
import type { LibraryRequests, PageMark } from './libraryRequests';

type PreferencePatch = Partial<LibraryPreferences>;

export function useLibraryPreferences(
  project: string | null, online: boolean, request: LibraryRequests['preferences'],
) {
  const [saved, setSaved] = useState<LibraryPreferences | null>(null);
  const [pending, setPending] = useState<PreferencePatch[]>([]);
  const [loadFailed, setLoadFailed] = useState(false);
  const [failedChanges, setFailedChanges] = useState<PreferencePatch | null>(null);
  const [attempt, reload] = useReducer(n => n + 1, 0);
  useEffect(() => {
    if (!project || !online) return;
    let active = true;
    request(project).then(prefs => {
      if (active) { setSaved(prefs); setLoadFailed(false); }
    }).catch(() => { if (active) setLoadFailed(true); });
    return () => { active = false; };
  }, [project, online, attempt, request]);

  function change(changes: PreferencePatch) {
    if (!project || !online || !saved) return;
    const patch = { ...changes };
    setPending(updates => [...updates, patch]);
    request(project, patch).then(result => {
      setSaved(result);
      setLoadFailed(false);
      setFailedChanges(failed => {
        if (!failed) return null;
        const rest = { ...failed };
        for (const field of Object.keys(patch) as (keyof LibraryPreferences)[]) delete rest[field];
        return Object.keys(rest).length ? rest : null;
      });
    }).catch(() => setFailedChanges(failed => ({ ...failed, ...patch }))).finally(() => {
      setPending(updates => updates.filter(update => update !== patch));
    });
  }
  const picks = pending.reduce<LibraryPreferences>((view, update) => ({ ...view, ...update }), saved ?? defaultPreferences);
  return { picks, change, ready: Boolean(saved), error: loadFailed || Boolean(failedChanges),
    retry: () => { if (failedChanges) change(failedChanges); else reload(); } };
}

export function useLibrarySearch(
  project: string | null, query: string, pages: PageSummary[], online: boolean, picks: LibraryPreferences, includeReminded = false,
) {
  const { kind_tab, work_item_id, unread_only } = picks;
  const key = JSON.stringify([project, query, kind_tab, work_item_id, unread_only, includeReminded]);
  const hasPages = pages.length > 0;
  const [result, setResult] = useState<{ key: string; ids: Set<string> } | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [attempt, retry] = useReducer(n => n + 1, 0);
  const refresh = useRef<(() => void) | null>(null);

  useEffect(() => {
    if (!project || !query || !online || !hasPages) return;
    const controller = new AbortController();
    const { signal } = controller;
    const projectId = project;
    const filters = { kind_tab, work_item_id, unread_only };
    let reading = false;
    let dirty = false;
    async function search() {
      if (reading) { dirty = true; return; }
      reading = true;
      do {
        dirty = false;
        try {
          const rows = await listPages(projectId, signal, query, filters, includeReminded);
          if (signal.aborted) return;
          setResult({ key, ids: new Set(rows.map(row => row.page_id)) });
          setFailed(null);
        } catch {
          if (signal.aborted) return;
          setFailed(key);
        }
      } while (dirty);
      reading = false;
    }
    /* Only new input is debounced. Once searching, coalesce list events that
     * arrive during a request and publish its result before the follow-up. */
    const timer = setTimeout(() => {
      refresh.current = () => { void search(); };
      void search();
    }, 150);
    return () => { refresh.current = null; clearTimeout(timer); controller.abort(); };
  }, [project, query, online, hasPages, kind_tab, work_item_id, unread_only, includeReminded, key, attempt]);
  useEffect(() => { refresh.current?.(); }, [pages]);

  const matches = result?.key === key ? result.ids : null;
  const active = Boolean(project && query && hasPages);
  return {
    ids: matches,
    loading: active && online && !matches && failed !== key,
    error: active && online && failed === key,
    offline: active && !online && !matches,
    retry,
  };
}

export function useLibraryMarks(requests: LibraryRequests, invalidate: () => void, epoch?: number) {
  const state = useSyncExternalStore(requests.subscribe, requests.snapshot);
  const view = useRef<AbortController | null>(null);
  useLayoutEffect(() => {
    requests.observeEpoch(epoch);
  }, [requests, epoch]);
  useLayoutEffect(() => {
    const controller = new AbortController();
    view.current = controller;
    return () => controller.abort();
  }, [requests]);
  const mark = useCallback((action: PageMark) => {
    const signal = view.current!.signal;
    const scope = requests.signal;
    void requests.mark(action).then(() => { if (!signal.aborted && !scope.aborted) invalidate(); }, () => {});
  }, [requests, invalidate]);
  return { ...state, mark };
}
