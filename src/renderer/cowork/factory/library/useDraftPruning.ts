import { useEffect, useLayoutEffect, useRef } from 'react';
import { draftsMissingFrom, dropDrafts } from './pageDraft';
import { readPage, type PageSummary } from './pages';

/*
 * Drops the stored drafts of the pages the project no longer holds, after
 * each list read (`listRead`). `lists` holds every page that read gave: the
 * main list's listed, archived and reminded pages, and the folder group's
 * loaded pages. `held` protects moves the read may have missed.
 * While the project's own Library folder holds no note
 * (`partial` false), that is every page with text the project has, so a draft
 * whose page it lacks goes at once, as it always did. Otherwise a page it lacks may
 * sit in a folder the list hasn't opened. Such a page is read on its own,
 * once while the list stays open, and its draft goes only when that read
 * finds no page and the next list read still lacks it, so a page archived
 * between the two keeps its draft.
 */
export function useDraftPruning(
  projectId: string | null, listRead: number | undefined, lists: readonly (readonly PageSummary[])[], partial: boolean,
  held: ReadonlyMap<string, unknown>,
) {
  /* Pages a read of their own found, which no list read needs to check again. */
  const found = useRef(new Set<string>());
  const pending = useRef(new Map<string, symbol>());
  /* Pages a read of their own found gone, whose drafts the next list read drops. */
  const gone = useRef(new Set<string>());
  const latest = useRef({ lists, held });
  useLayoutEffect(() => {
    /* A folder can open or a move start between list reads. Seeing the
       page again supersedes even a check whose 404 has yet to arrive. */
    function seen(id: string) {
      pending.current.delete(id);
      gone.current.delete(id);
    }
    if (pending.current.size || gone.current.size) {
      for (const id of held.keys()) seen(id);
      for (const rows of lists) {
        if (latest.current.lists.includes(rows)) continue;
        for (const page of rows) seen(page.page_id);
      }
    }
    latest.current = { lists, held };
  });
  const scope = useRef<AbortController | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    scope.current = controller;
    found.current = new Set();
    pending.current = new Map();
    gone.current = new Set();
    return () => controller.abort();
  }, [projectId]);

  useEffect(() => {
    if (projectId === null || listRead === undefined) return;
    const known = new Set(latest.current.held.keys());
    for (const rows of latest.current.lists) for (const page of rows) known.add(page.page_id);
    const missing = draftsMissingFrom(projectId, known);
    if (!partial) {
      pending.current.clear();
      gone.current.clear();
      dropDrafts(projectId, missing);
      return;
    }
    dropDrafts(projectId, missing.filter(pageId => gone.current.has(pageId)));
    gone.current = new Set();
    const signal = scope.current?.signal;
    if (!signal) return;
    for (const pageId of missing) {
      if (found.current.has(pageId) || pending.current.has(pageId)) continue;
      const check = Symbol();
      pending.current.set(pageId, check);
      void readPage(pageId, signal, projectId).then(page => {
        if (signal.aborted || pending.current.get(pageId) !== check) return;
        pending.current.delete(pageId);
        if (page) found.current.add(pageId);
        else gone.current.add(pageId);
      }, () => {
        if (pending.current.get(pageId) === check) pending.current.delete(pageId);
      });
    }
  }, [projectId, listRead, partial]);
}
