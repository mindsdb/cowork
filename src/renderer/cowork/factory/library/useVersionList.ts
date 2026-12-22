import { useEffect, useReducer, useState } from 'react';
import { listVersions, readVersion, type PageVersion, type PageVersionDetail } from './pages';

interface ListState {
  pageId: string;
  versions: PageVersion[] | null;
  loadedAt: number | null;
  failed: boolean;
}

export interface VersionList {
  /* The page's versions, newest first, from the last load that succeeded. */
  versions: PageVersion[] | null;
  /* When that load answered, in milliseconds since the epoch. */
  loadedAt: number | null;
  /* The load failed and no earlier list stands in for it. */
  failed: boolean;
  /* Loads the list again, as after a failure or a restore. */
  reload: () => void;
}

/* Loads the page's versions, and loads them again whenever the page's head
   moves or the connection comes back. A failed reload keeps the list it has. */
export function useVersionList(pageId: string, headVersion: number, connected: boolean): VersionList {
  const [state, setState] = useState<ListState>({ pageId, versions: null, loadedAt: null, failed: false });
  if (state.pageId !== pageId) setState({ pageId, versions: null, loadedAt: null, failed: false });
  const [attempt, requestAgain] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    const controller = new AbortController();
    listVersions(pageId, controller.signal).then(versions => {
      if (!controller.signal.aborted) setState({ pageId, versions, loadedAt: Date.now(), failed: false });
    }).catch(() => {
      if (controller.signal.aborted) return;
      setState(current => current.pageId === pageId && current.versions
        ? current : { pageId, versions: null, loadedAt: null, failed: true });
    });
    return () => controller.abort();
  }, [pageId, headVersion, connected, attempt]);
  function reload() {
    setState(current => ({ ...current, failed: false }));
    requestAgain();
  }
  return { versions: state.versions, loadedAt: state.loadedAt, failed: state.failed, reload };
}

interface PairState {
  key: string;
  pair: [PageVersionDetail, PageVersionDetail] | null;
  failed: boolean;
}

export interface VersionPair {
  /* The two versions with their bodies, `before` first. */
  pair: [PageVersionDetail, PageVersionDetail] | null;
  failed: boolean;
  retry: () => void;
}

/* Reads two stored versions of a page for the diff. */
export function useVersionPair(pageId: string, before: number, after: number, enabled = true): VersionPair {
  const key = pageId + '\u0000' + before + '\u0000' + after;
  const [state, setState] = useState<PairState>({ key, pair: null, failed: false });
  if (state.key !== key) setState({ key, pair: null, failed: false });
  const [attempt, requestAgain] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    const controller = new AbortController();
    if (!enabled) return;
    Promise.all([readVersion(pageId, before, controller.signal), readVersion(pageId, after, controller.signal)])
      .then(pair => { if (!controller.signal.aborted) setState({ key, pair, failed: false }); })
      .catch(() => { if (!controller.signal.aborted) setState({ key, pair: null, failed: true }); });
    return () => controller.abort();
  }, [key, pageId, before, after, attempt, enabled]);
  function retry() {
    setState({ key, pair: null, failed: false });
    requestAgain();
  }
  return { pair: state.pair, failed: state.failed, retry };
}
