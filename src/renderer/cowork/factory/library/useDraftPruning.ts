import { useEffect, useLayoutEffect, useRef } from 'react';
import { draftsMissingFrom, dropDrafts } from './pageDraft';
import { readPage, type PageSummary } from './pages';

/*
 * Drops the stored drafts of the pages the project no longer holds, after
 * each list read (`listRead`). `lists` holds every page that read gave: the
 * main list's listed, archived and reminded pages, and the folder group's
 * loaded pages. While the project's own Library folder holds no note
 * (`partial` false), that is every page with text the project has, so a draft
 * whose page it lacks goes at once, as it always did. Otherwise a page it lacks may
 * sit in a folder the list hasn't opened. Such a page is read on its own,
 * once while the list stays open, and its draft goes only when that read
 * finds no page and the next list read still lacks it, so a page archived
 * between the two keeps its draft.
 */
export function useDraftPruning(
  projectId: string | null, listRead: number | undefined, lists: readonly (readonly PageSummary[])[], partial: boolean,
) {
  const latest = useRef(lists);
  useLayoutEffect(() => { latest.current = lists; });
  /* Pages a read of their own found, which no list read needs to check again. */
  const found = useRef(new Set<string>());
  /* Pages a read of their own found gone, whose drafts the next list read drops. */
  const gone = useRef(new Set<string>());
  const scope = useRef<AbortController | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    scope.current = controller;
    found.current = new Set();
    gone.current = new Set();
    return () => controller.abort();
  }, [projectId]);

  useEffect(() => {
    if (projectId === null || listRead === undefined) return;
    const known = new Set(latest.current.flatMap(rows => rows.map(page => page.page_id)));
    const missing = draftsMissingFrom(projectId, known);
    if (!partial) {
      dropDrafts(projectId, missing);
      return;
    }
    dropDrafts(projectId, missing.filter(pageId => gone.current.has(pageId)));
    gone.current = new Set();
    const signal = scope.current?.signal;
    if (!signal) return;
    for (const pageId of missing) {
      if (found.current.has(pageId)) continue;
      found.current.add(pageId);
      void readPage(pageId, signal, projectId).then(page => {
        if (page || signal.aborted) return;
        found.current.delete(pageId);
        gone.current.add(pageId);
      }, () => { found.current.delete(pageId); });
    }
  }, [projectId, listRead, partial]);
}
