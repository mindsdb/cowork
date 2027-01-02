import { useCallback, useLayoutEffect, useRef } from 'react';
import { parseLibraryHref, parseRelativeLibraryHref } from '../../components/markdown/markdownReader';
import type { LibraryPageText, LibraryReaderProps, LinkPlace } from './LibraryReader';
import { refusedLinkPageId } from './pages';

export type LinkNotice = { kind: 'pageNotFound' | 'pageLoadFailed' | 'sectionNotFound'; address: string } | null;

export type PageLinks<T extends LibraryPageText> = Pick<LibraryReaderProps<T>,
  'loadPage' | 'loadRelativePage' | 'onOpenPage' | 'onOpenRefusedPage' | 'onOpenThread' | 'onDisplayPage' |
  'onScrollPosition' | 'navigationActive' | 'navigation' | 'line' | 'heading' | 'fallbackHeading'>;

/** Both surfaces use the same file checks, history and destination. Keep the
    click handler stable so updating the host doesn't rebuild the Markdown. */
export function useLibraryLinks<T extends LibraryPageText>(pageId: string, options: PageLinks<T> & {
  scrollTop: () => number;
  jump: (place: LinkPlace) => void;
  setNotice: (notice: LinkNotice) => void;
}) {
  const host = useRef(options);
  useLayoutEffect(() => { host.current = options; });
  const { line, heading, fallbackHeading, navigation, navigationActive } = options;
  const loadSeq = useRef(0);
  // A page or line the host chose drops the answer to an earlier link click.
  useLayoutEffect(() => {
    loadSeq.current += 1;
    return () => { loadSeq.current += 1; };
  }, [pageId, line, heading, fallbackHeading, navigation, navigationActive]);

  return useCallback((href: string) => {
    const absolute = parseLibraryHref(href, pageId);
    const relative = absolute ? null : parseRelativeLibraryHref(href);
    const parsed = absolute ?? relative;
    if (!parsed) return;
    const seq = ++loadSeq.current;
    const place: LinkPlace = {
      line: parsed.line ?? undefined, heading: parsed.heading, fallbackHeading: parsed.fallbackHeading,
      ...(parsed.sendId && { sendId: parsed.sendId }),
    };
    if (absolute?.pageId === pageId) {
      host.current.setNotice(null);
      if (parsed.sendId) host.current.onOpenThread?.(parsed.sendId);
      else host.current.jump(place);
      return;
    }
    const request = absolute ? host.current.loadPage(absolute.pageId)
      : relative && host.current.loadRelativePage?.(relative.path, pageId);
    if (!request) {
      host.current.setNotice({ kind: 'pageNotFound', address: href });
      return;
    }
    request.then((loaded) => {
      if (seq !== loadSeq.current) return;
      if (!loaded) {
        host.current.setNotice({ kind: 'pageNotFound', address: href });
        return;
      }
      const previousScrollTop = host.current.scrollTop();
      host.current.setNotice(null);
      if (host.current.onOpenPage) {
        host.current.onScrollPosition?.(previousScrollTop);
        host.current.onOpenPage(loaded, place);
        return;
      }
      host.current.onDisplayPage?.(loaded, previousScrollTop, place);
    }, (error: unknown) => {
      if (seq !== loadSeq.current) return;
      const openRefused = host.current.onOpenRefusedPage;
      const refusedId = refusedLinkPageId(error, absolute?.pageId);
      if (refusedId && openRefused) {
        host.current.setNotice(null);
        host.current.onScrollPosition?.(host.current.scrollTop());
        openRefused(refusedId, place);
        return;
      }
      host.current.setNotice({ kind: 'pageLoadFailed', address: href });
    });
  }, [pageId]);
}
