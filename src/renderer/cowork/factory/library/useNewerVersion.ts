import { useEffect, useReducer, useState } from 'react';
import { isAppVisible, subscribeAppVisibility } from '../../code/useAppVisible';
import { listVersions, type PageVersion } from './pages';
import type { VersionList } from './useVersionList';

export interface UseNewerVersionOptions {
  pageId: string;
  /* The version the draft builds on. Only a version above it counts. */
  baseVersion: number;
  /* The versions this window saved, which never count. */
  ownVersions: ReadonlySet<number>;
  /* The page's head as the Library knows it. A change lists at once. */
  headVersion: number;
  /* False while the sidecar is unreachable. Nothing lists until it is back. */
  connected: boolean;
  /* The sidecar refused the draft's save, since a newer version holds text the
     draft lacks. It lists at once, so the line that offers Show diff and Merge
     shows beside the refusal. */
  refused?: boolean;
  /* How often to list while the window is visible. */
  intervalMs?: number;
  /* Activity already loads the list on open, head change and reconnect. */
  history?: Pick<VersionList, 'versions' | 'reload'>;
}

/* What the page's version list says while the user edits. */
export interface NewerVersions {
  /* The newest version above the draft's base that this window didn't save,
     or null when there is none. */
  newer: PageVersion | null;
  reload: () => void;
  /* The page's versions from the last list that answered, each with the
     version it was saved from, which Merge walks to find the version the
     draft and `newer` both build on. Empty before the first list answers. */
  versions: readonly PageVersion[];
}

const INTERVAL_MS = 30_000;

const NO_VERSIONS: readonly PageVersion[] = [];

interface Listing {
  pageId: string;
  /* The page's versions from the last list that answered. */
  versions: PageVersion[] | null;
}

/* The newest version above `baseVersion` that this window didn't save. */
function newestOther(versions: readonly PageVersion[], baseVersion: number, ownVersions: ReadonlySet<number>): PageVersion | null {
  let newest: PageVersion | null = null;
  for (const version of versions) {
    if (version.version <= baseVersion || ownVersions.has(version.version)) continue;
    if (!newest || version.version > newest.version) newest = version;
  }
  return newest;
}

/*
 * Finds a version someone else saved while the user edits: the page's agent
 * or another agent, an edit outside Cowork, or a version by the user that
 * this edit didn't save. Cowork runs one window, so such a user version comes
 * from one of three places: a Restore in this window, in the edit's own
 * Versions panel or in a pane that shows the page in Read; an Inbox answer to
 * one of the page's questions; or the answer that the sidecar writes back
 * right after this edit's own save, when that save was based on a version
 * older than the answer. Listing the versions also runs the sidecar's
 * outside-change check, which keeps an outside edit as its own version before
 * it answers. The hook lists when it mounts, when the head moves, when a save
 * is refused for a newer version (`refused`), when the window gains focus or
 * shows again, and every `intervalMs` while the window is visible. It lists
 * nothing while disconnected. Each list aborts the one before it, and a failed
 * list keeps the last answer.
 */
export function useNewerVersion({
  pageId, baseVersion, ownVersions, headVersion, connected, refused = false, intervalMs = INTERVAL_MS, history,
}: UseNewerVersionOptions): NewerVersions {
  const [attempt, retry] = useReducer((n: number) => n + 1, 0);
  const reloadHistory = history?.reload;
  const [listing, setListing] = useState<Listing>({ pageId, versions: null });
  if (listing.pageId !== pageId) setListing({ pageId, versions: null });
  useEffect(() => {
    if (!connected) return;
    let request: AbortController | null = null;
    function list() {
      if (reloadHistory) return reloadHistory();
      request?.abort();
      const controller = new AbortController();
      request = controller;
      listVersions(pageId, controller.signal).then(versions => {
        if (!controller.signal.aborted) setListing({ pageId, versions });
      }, () => {
        /* The bar keeps the version it named, and the next list asks again. */
      });
    }
    /* isAppVisible, not document.visibilityState alone: on macOS Electron the
       document reads visible while the window is minimized. */
    function listWhenVisible() {
      if (isAppVisible()) list();
    }
    /* Activity's own list misses only a refused save. */
    if (!reloadHistory || refused) list();
    window.addEventListener('focus', list);
    const unsubscribeVisibility = subscribeAppVisibility(listWhenVisible);
    const timer = setInterval(listWhenVisible, intervalMs);
    return () => {
      clearInterval(timer);
      unsubscribeVisibility();
      window.removeEventListener('focus', list);
      request?.abort();
    };
  }, [pageId, headVersion, connected, refused, intervalMs, reloadHistory, attempt]);
  const shown = history ? history.versions : listing.pageId === pageId ? listing.versions : null;
  const versions = shown ?? NO_VERSIONS;
  return { newer: newestOther(versions, baseVersion, ownVersions), versions, reload: reloadHistory ?? retry };
}
