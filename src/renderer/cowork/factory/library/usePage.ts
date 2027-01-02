import { useCallback, useEffect, useLayoutEffect, useReducer, useRef, useState } from 'react';
import { readFailure, readPage, type PageDetail, type PageSummary, type ReadFailure } from './pages';

/* Reads the page `pageId` names, and again after a newer head, a change of
   its file's state, a new `refreshRead` or a `retry`. */
export function usePage(pageId: string, refreshRead?: number, summary?: PageSummary, opened?: PageDetail, onMissing?: (id: string) => void, visible = true) {
  const missing = useRef(onMissing);
  useLayoutEffect(() => { missing.current = onMissing; }, [onMissing]);
  const projectId = summary?.project_id;
  const headVersion = summary?.head_version;
  const fileLink = summary?.file_link ?? false;
  const fileMissing = summary?.file_missing ?? false;
  const [page, setPage] = useState<PageDetail | null>(opened ?? null);
  /* Why the last read failed, or null after a read that answered the page. */
  const [failure, setFailure] = useState<ReadFailure | null>(null);
  const [loadedAt, setLoadedAt] = useState(() => Date.now());
  const [location, setLocation] = useState({ pageId, opened });
  if (location.pageId !== pageId || location.opened !== opened) {
    setLocation({ pageId, opened });
    setPage(opened ?? null);
    setFailure(null);
  }
  const [attempt, requestAgain] = useReducer(n => n + 1, 0);
  const readSinceOpen = useRef<PageDetail | undefined>(undefined);
  const active = opened?.is_findings_document || page?.is_findings_document ? visible : true;
  useEffect(() => {
    /* Use the linked page's initial read until a newer head or a file state
       invalidates it. A link that later disappears needs a fresh read too.
       A list row of a file Cowork hadn't read says version 0, which the
       read that took version 1 is already newer than. */
    if (!active) return;
    if (opened && !opened.is_findings_document && opened !== readSinceOpen.current && opened.version >= (headVersion ?? 0)
      && (opened.file_state === 'link') === fileLink && (opened.file_state === 'missing') === fileMissing
      && refreshRead === undefined && !attempt) return;
    readSinceOpen.current = opened;
    const controller = new AbortController();
    readPage(pageId, controller.signal, projectId).then(result => {
      if (!controller.signal.aborted) {
        setPage(result);
        if (result) setLoadedAt(Date.now());
        setFailure(result ? null : { kind: 'notFound' });
        if (!result) missing.current?.(pageId);
      }
    }).catch(cause => {
      if (!controller.signal.aborted) setFailure(readFailure(cause));
    });
    return () => controller.abort();
  }, [pageId, projectId, headVersion, fileLink, fileMissing, attempt, opened, refreshRead, active]);
  const retry = useCallback(() => {
    setFailure(null);
    requestAgain();
  }, []);
  return { page, failure, retry, loadedAt };
}
