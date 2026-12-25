import { useCallback, useEffect, useLayoutEffect, useReducer, useRef, useState, useSyncExternalStore } from 'react';
import { defaultPreferences, type LibraryPreferences } from './pages';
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
