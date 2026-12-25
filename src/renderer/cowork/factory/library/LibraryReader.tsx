import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';

import { MarkdownContent, type ReaderAnnotation } from '../../components/markdown/MarkdownContent';
import { ProjectFileCard } from './ProjectFileCard';
import { parseLibraryHref, parseRelativeLibraryHref, ProjectFileLinkContext } from '../../components/markdown/markdownReader';
import { useTranslation } from '../../../lib/i18n';
import { anchorFromRange, readRenderedText, resolveAnchor, type RenderedBlock, type RenderedText } from './anchorResolver';
import { useReaderContents } from './useReaderContents';
import { PageOutline } from './PageOutline';
import { ReaderSurface } from './readerSurface';
import { usePageTray, type ReaderTray } from './trayReader';
import { ImageZoomProvider } from './ImageZoom';
import { LibraryImageContext } from './pageImages';
import { usePageImages } from './usePageImages';
import { refusedLinkPageId } from './pages';
import './reader-contents.css';

/* How long a block a link opened stays highlighted. */
export const LINE_FLASH_MS = 2000;
const FLASH_CLASS = 'library-reader-flash';

export interface LibraryPageText {
  pageId: string;
  text: string;
  attachmentName?: string;
  /* The page's stored path, `<kind>/<file>.md`, which its image paths are
     relative to. Without one, its images show as alt text. */
  path?: string;
  /* The stored version this text is, which every anchor on it names. A new
     version asks again for the page's images, though its text is the same,
     since a save can rewrite an image file in place. */
  version?: number;
}

/* The place on a page a link names, which a workspace opens the page at. */
export interface LinkPlace {
  line?: number;
  heading?: string;
  fallbackHeading?: string;
  sendId?: string;
}

export interface LibraryReaderProps<TPage extends LibraryPageText = LibraryPageText> extends LibraryPageText {
  /* The line to open at, as a `library:<page_id>#L<n>` link names it; null opens at the top. */
  line?: number | null;
  heading?: string | null;
  /* The heading id to open when the page has no `heading`, as a Markdown
     link's `doc-…` fragment names it. */
  fallbackHeading?: string | null;
  /* Loads another page a link names, through the host's page route. Resolves
     null when the page doesn't exist, and rejects when it couldn't be read. */
  loadPage: (pageId: string) => Promise<TPage | null>;
  loadRelativePage?: (path: string, fromPageId: string) => Promise<TPage | null>;
  /* A workspace opens the resolved page in a tab and leaves this reader in place. */
  onOpenPage?: (page: TPage, fragment: LinkPlace) => void;
  /* A workspace opens a page whose first read the sidecar refused
     (firstReadRefusal), by its id: the one a `library:` link names, or the
     one a relative link's path led to (RefusedLinkPage). The tab reads the
     page and says why. Without it, the reader says it couldn't open the
     page. */
  onOpenRefusedPage?: (pageId: string, fragment: LinkPlace) => void;
  /* A thread address on the shown page, `library:<page_id>#snd_<id>`: the
     host brings that send's thread into view. */
  onOpenThread?: (sendId: string) => void;
  navigationActive?: boolean;
  navigation?: object;
  visible?: boolean;
  /** Back restores the position saved when this visit was left. */
  initialScrollTop?: number;
  onScrollPosition?: (top: number) => void;
  onDisplayPage?: (page: TPage, previousScrollTop: number) => void;
  /* Names the displayed page on mount and whenever the reader changes pages. */
  onShowPage?: ((pageId: string) => void) | null;
  /* The page's tray, for a page record with a version. The reader marks its
     notes and takes the tray's keys only while it shows that page. */
  tray?: ReaderTray | null;
  /* The host's page header, drawn at the top of the text column, so it
     scrolls away with the page. */
  header?: ReactNode;
  annotations?: readonly ReaderAnnotation[];
}

interface Target {
  scrollTop?: number;
  line: number | null;
  heading?: string | null;
  fallbackHeading?: string | null;
  /* Counts every open, so a second click on the same link scrolls again. */
  seq: number;
}

type Notice = { kind: 'pageNotFound' | 'pageLoadFailed' | 'sectionNotFound'; address: string } | null;

/* The number of lines in the file, as `library_read` numbers them: a
   trailing newline ends the last line rather than starting a new one. */
function lineCount(text: string): number {
  if (!text) return 0;
  const lines = text.split(/\r\n|[\r\n]/);
  return lines.at(-1) === '' ? lines.length - 1 : lines.length;
}

/* The block a line falls in: the element with the greatest `data-line` at or
   before it, the first in document order on a tie (a list item before its
   paragraph). Only the page's Markdown body supplies source lines. */
function blockAtLine(body: HTMLElement, line: number): HTMLElement | null {
  let best: HTMLElement | null = null;
  let bestLine = 0;
  body.querySelectorAll<HTMLElement>('[data-line]').forEach((el) => {
    const at = Number(el.getAttribute('data-line'));
    if (at <= line && at > bestLine) {
      best = el;
      bestLine = at;
    }
  });
  return best;
}

/* The source line of the block at the top of the reader's view, as the
   reader finds its place: the last block, in document order, that starts at
   or above the view's top edge. A reader at its top answers nothing, so Edit
   opens at the page's top. An image repeats its fence's data-line inside a
   diagram's wrapper, which owns the line. */
export function readerTopLine(article: HTMLElement | null): number | undefined {
  const reader = article?.querySelector<HTMLElement>('.library-reader');
  if (!reader || reader.scrollTop <= 0) return undefined;
  const edge = reader.getBoundingClientRect().top + 1;
  let line: number | undefined;
  for (const block of reader.querySelectorAll<HTMLElement>('[data-reader-body] [data-line]')) {
    if (block.parentElement?.closest('[data-mermaid-source]')) continue;
    if (block.getBoundingClientRect().top > edge) break;
    line = Number(block.getAttribute('data-line'));
  }
  return line;
}

/* A block in the reader's view, as the last scroll left it. */
interface PlacedBlock {
  line: number;
  diagramSource: string | null;
  /* How far the block's top sat below the view's top edge; negative when
     the block started above it. */
  offset: number;
}

function viewOffset(container: HTMLElement, block: HTMLElement): number {
  return block.getBoundingClientRect().top - container.getBoundingClientRect().top;
}

/* A diagram can replace its source card after a line link has scrolled, and
   an image can load, either one moving the target or increasing how far the
   browser can scroll to a target near the end. Follow their sizes until the
   reader chooses another place or the page changes. */
function followDiagramLayout(container: HTMLElement, body: HTMLElement, align: () => void): (() => void) | undefined {
  return followLayout(container, [...body.querySelectorAll<HTMLElement>('[data-mermaid-source], [data-image-alt]')], align);
}

/* Calls `align` each time one of `elements` changes size, until the reader
   scrolls on its own. Returns the call that stops it. */
function followLayout(container: HTMLElement, elements: readonly HTMLElement[], align: () => void): (() => void) | undefined {
  if (!elements.length || typeof ResizeObserver === 'undefined') return;
  const observer = new ResizeObserver(align);
  elements.forEach(element => observer.observe(element));
  const stop = () => {
    observer.disconnect();
    container.removeEventListener('wheel', stop);
    container.removeEventListener('pointerdown', stop);
    container.removeEventListener('keydown', onKey);
  };
  function onKey(event: KeyboardEvent) {
    if (['ArrowDown', 'ArrowUp', 'PageDown', 'PageUp', 'Home', 'End', ' ', 'Tab'].includes(event.key)) stop();
  }
  container.addEventListener('wheel', stop, { passive: true });
  container.addEventListener('pointerdown', stop);
  container.addEventListener('keydown', onKey);
  return stop;
}

/* The blocks in view, top down: from the innermost block at the top of the
   view (the last block, in document order, that starts at or above the
   view's top edge, or the first block when the edge is above them all) to
   the last block that starts above the view's bottom edge. A block never
   starts above one before it in document order, so a binary search finds
   the first in a few measurements. Of the blocks on one line, the last in
   document order, the innermost, gives the line its offset, as lastBlockOn
   finds it on the new version. */
function readingPlace(container: HTMLElement, blocks: HTMLElement[]): PlacedBlock[] {
  if (blocks.length === 0) return [];
  const view = container.getBoundingClientRect();
  let at = 0;
  for (let low = 0, high = blocks.length - 1; low <= high;) {
    const mid = (low + high) >> 1;
    if (blocks[mid].getBoundingClientRect().top <= view.top + 1) {
      at = mid;
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }
  const placed: PlacedBlock[] = [];
  for (let next = at; next < blocks.length; next += 1) {
    const element = blocks[next];
    const top = element.getBoundingClientRect().top;
    if (next > at && top >= view.bottom) break;
    const block = {
      line: Number(element.getAttribute('data-line')), offset: top - view.top,
      diagramSource: element.getAttribute('data-mermaid-source'),
    };
    if (placed.at(-1)?.line === block.line) placed[placed.length - 1] = block;
    else placed.push(block);
  }
  return placed;
}

/* The span of the innermost block on `line`: the shortest with any text. */
function blockSpan(blocks: readonly RenderedBlock[], line: number): RenderedBlock | null {
  let best: RenderedBlock | null = null;
  for (const block of blocks) {
    if (block.line === line && block.end > block.start && (!best || block.end - block.start < best.end - best.start)) {
      best = block;
    }
  }
  return best;
}

/* The innermost element on `line`: the last in document order. */
function lastBlockOn(blocks: HTMLElement[], line: number): HTMLElement | null {
  for (let at = blocks.length - 1; at >= 0; at -= 1) {
    if (Number(blocks[at].getAttribute('data-line')) === line) return blocks[at];
  }
  return null;
}

/* After a new version of the page renders, puts a block the reader had in
   view back where it sat. Each block's text on the old version is an anchor,
   which the resolver finds on the new one only where its whole prefix and
   suffix still surround it, so a short heading that a renumbering gave to
   another section never matches. A Mermaid fence with unique source on both
   versions can also be found after an edit changes the text around it. The
   first block in view, top down, that resolves sets the view. An image or a
   diagram above it can still change size once it loads, as can the
   header's status lines about the new version, and the browser's own
   scroll anchoring keeps only whole pixels of that change. So the block is
   followed while anything in the reader changes size. Returns the call
   that stops it. */
function keepReadingPlace(container: HTMLElement, column: HTMLElement, place: PlacedBlock[], before: RenderedText, after: RenderedText,
  previousBlocks: HTMLElement[], blocks: HTMLElement[], page: { pageId: string; version: number },
): (() => void) | undefined {
  for (const placed of place) {
    const span = blockSpan(before.blocks, placed.line);
    if (!span) continue;
    const anchor = anchorFromRange(before, span, { page_id: page.pageId, version: page.version });
    const found = resolveAnchor(anchor, after, { requireContext: true });
    let block = found.outcome === 'found' || found.outcome === 'moved' ? lastBlockOn(blocks, found.line) : null;
    if (block && block.getAttribute('data-mermaid-source') !== placed.diagramSource) block = null;
    if (!block && placed.diagramSource !== null) {
      // The renderer keys each diagram wrapper by its source, so a retained
      // reference to an old wrapper still identifies the original diagram.
      const sameDiagram = (el: HTMLElement) => el.getAttribute('data-mermaid-source') === placed.diagramSource;
      const matches = blocks.filter(sameDiagram);
      if (matches.length === 1 && previousBlocks.filter(sameDiagram).length === 1) block = matches[0];
    }
    if (!block) continue;
    /* Scroll by where the block is now, not by the old scroll offset: the
       browser's own scroll anchoring may already have moved the view when
       React reused the old version's elements for the new one. */
    const kept = block;
    const align = () => { container.scrollTop += viewOffset(container, kept) - placed.offset; };
    align();
    // The thread layout wraps the text column; its wrapper may have no box.
    // A growing header or Markdown block changes the column itself.
    return followLayout(container, [column, ...Array.from(container.children) as HTMLElement[]], align);
  }
  return undefined;
}

/* The Library reader: a page's Markdown with each block's file line, opened
   at the line a `library:` link names. Links to this page scroll in place;
   links to another page load it through `loadPage` and name it to the host
   through `onShowPage`. */
export function LibraryReader<TPage extends LibraryPageText = LibraryPageText>({
  pageId, text, attachmentName, path, version, line = null, heading = null, fallbackHeading = null, loadPage, loadRelativePage, initialScrollTop, onScrollPosition, onOpenPage,
  onOpenRefusedPage, onOpenThread, navigation, navigationActive = true, visible = true, onDisplayPage, onShowPage = null, header, annotations, tray = null,
}: LibraryReaderProps<TPage>) {
  const { t } = useTranslation('factory');
  const scrollRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const [page, setPage] = useState<LibraryPageText>({ pageId, text, attachmentName, path, version });
  const [target, setTarget] = useState<Target>({ line, heading, fallbackHeading, scrollTop: initialScrollTop, seq: 0 });
  const [linkNotice, setNotice] = useState<Notice>(null);
  const { headings, ready, findHeading, active, jump, tailRef, contentsRef } = useReaderContents(scrollRef, bodyRef, page.pageId, page.text);
  const notice = linkNotice ?? (visible && ready && target.heading && !findHeading(target.heading, target.fallbackHeading)
    ? { kind: 'sectionNotFound', address: `library:${page.pageId}#${target.heading}` } : null);
  const pageImages = usePageImages(page.pageId, page.path, page.text, page.version);
  const loadSeq = useRef(0);
  // The target last scrolled to, so a new version of the page keeps the place.
  const appliedSeq = useRef(-1);
  const flash = useRef<{ el: HTMLElement; timer: ReturnType<typeof setTimeout> } | null>(null);
  // Read at click time, so a host passing fresh callbacks every render doesn't
  // make the page parse again.
  const host = useRef({ loadPage, loadRelativePage, onOpenPage, onOpenRefusedPage, onOpenThread, onScrollPosition, onDisplayPage, onShowPage });
  useLayoutEffect(() => {
    host.current = { loadPage, loadRelativePage, onOpenPage, onOpenRefusedPage, onOpenThread, onScrollPosition, onDisplayPage, onShowPage };
  });

  // The host showing another page or line replaces whatever a link opened
  // (React's "adjust state when a prop changes"). A new version of the page
  // on screen keeps the reader's place.
  const [shown, setShown] = useState({ pageId, text, attachmentName, path, version, line, heading, fallbackHeading, navigation });
  const addressedAgain = shown.navigation !== navigation && (line !== null || heading !== null || initialScrollTop !== undefined);
  if (addressedAgain || shown.pageId !== pageId || shown.text !== text || shown.attachmentName !== attachmentName || shown.path !== path
    || shown.version !== version || shown.line !== line || shown.heading !== heading || shown.fallbackHeading !== fallbackHeading) {
    const targetChanged = addressedAgain || shown.line !== line || shown.heading !== heading || shown.fallbackHeading !== fallbackHeading;
    setShown({ pageId, text, attachmentName, path, version, line, heading, fallbackHeading, navigation });
    if (targetChanged || (shown.pageId !== pageId && page.pageId !== pageId)) {
      setPage({ pageId, text, attachmentName, path, version });
      setTarget({ line, heading, fallbackHeading, scrollTop: initialScrollTop, seq: target.seq + 1 });
      setNotice(null);
    } else if (page.pageId === pageId) {
      // The host may adopt the page a link just opened, including its fragment.
      setPage({ pageId, text, attachmentName, path, version });
    }
  }
  const [surface] = useState(() => new ReaderSurface());
  useLayoutEffect(() => surface.show(bodyRef.current, scrollRef.current, page.version));
  const readerTray = usePageTray({
    tray: tray?.pageId === page.pageId ? tray : null, pageId: page.pageId, version: page.version, text: page.text, ready, surface,
  });

  /* The host names the page in its header from here, before the browser
     paints, so the header always names the page the reader shows, however
     that page came to show. */
  useLayoutEffect(() => {
    host.current.onShowPage?.(page.pageId);
  }, [page.pageId]);

  // A page or line the host chose drops the answer to an earlier link click.
  useLayoutEffect(() => {
    loadSeq.current += 1;
    return () => { loadSeq.current += 1; };
  }, [pageId, line, heading, fallbackHeading, navigation, navigationActive]);

  const clearFlash = () => {
    if (!flash.current) return;
    clearTimeout(flash.current.timer);
    flash.current.el.classList.remove(FLASH_CLASS);
    flash.current = null;
  };
  useEffect(() => () => {
    clearFlash();
    appliedSeq.current = -1;
  }, []);

  useLayoutEffect(() => {
    const container = scrollRef.current;
    const body = bodyRef.current;
    if (!visible || !container || !body || !ready || appliedSeq.current === target.seq) return;
    appliedSeq.current = target.seq;
    clearFlash();
    if (target.heading) {
      const heading = findHeading(target.heading, target.fallbackHeading);
      if (heading && jump(heading)) return followDiagramLayout(container, body, () => { jump(heading); });
      container.scrollTop = 0;
      return;
    }
    if (target.line === null) {
      const top = target.scrollTop ?? 0;
      const restore = () => { container.scrollTop = top; };
      restore();
      // A source card can be shorter than the diagram seen on the previous visit.
      if (top > 0) return followDiagramLayout(container, body, restore);
      return;
    }
    if (target.line > lineCount(page.text)) {
      const alignEnd = () => { container.scrollTop = container.scrollHeight; };
      alignEnd();
      return followDiagramLayout(container, body, alignEnd);
    }
    const block = blockAtLine(body, target.line);
    if (!block) {
      container.scrollTop = 0;
      return;
    }
    const align = () => { container.scrollTop += viewOffset(container, block); };
    align();
    block.classList.add(FLASH_CLASS);
    flash.current = {
      el: block,
      timer: setTimeout(() => {
        block.classList.remove(FLASH_CLASS);
        flash.current = null;
      }, LINE_FLASH_MS),
    };
    return followDiagramLayout(container, body, align);
  }, [target, page, jump, findHeading, ready, visible]);

  /* The page's blocks and text as last rendered, the reader's place in them,
     and the page and target they were rendered for. */
  const blocks = useRef<HTMLElement[]>([]);
  const rendered = useRef<RenderedText | null>(null);
  const place = useRef<PlacedBlock[]>([]);
  const renderedFor = useRef<{ pageId: string; seq: number } | null>(null);
  const stopKeepingPlace = useRef<(() => void) | undefined>(undefined);
  useEffect(() => () => stopKeepingPlace.current?.(), []);
  useLayoutEffect(() => {
    const container = scrollRef.current;
    const body = bodyRef.current;
    const column = body?.parentElement;
    if (!visible || !container || !body || !column || !ready) {
      /* A hidden reader has no place to follow. */
      stopKeepingPlace.current?.();
      stopKeepingPlace.current = undefined;
      return;
    }
    const before = rendered.current;
    const was = renderedFor.current;
    const previousBlocks = blocks.current;
    /* The image repeats its fence's data-line for line links. The stable
       wrapper owns the reading position through all render states. */
    blocks.current = Array.from(body.querySelectorAll<HTMLElement>('[data-line]'))
      .filter(block => !block.parentElement?.closest('[data-mermaid-source]'));
    rendered.current = readRenderedText(body);
    renderedFor.current = { pageId: page.pageId, seq: target.seq };
    /* Only a new version of the page on screen keeps the place: another page
       or a line the host or a link chose opens where the effect above put it. */
    if (before && was?.pageId === page.pageId && was.seq === target.seq
      && before.text !== rendered.current.text) {
      stopKeepingPlace.current?.();
      stopKeepingPlace.current = keepReadingPlace(container, column, place.current, before, rendered.current, previousBlocks,
        blocks.current, { pageId: page.pageId, version: page.version ?? 1 });
    } else if (was?.pageId !== page.pageId || was.seq !== target.seq) {
      /* Another page or a chosen line ends the old version's place. */
      stopKeepingPlace.current?.();
      stopKeepingPlace.current = undefined;
    }
    place.current = readingPlace(container, blocks.current);
  }, [target, page, ready, visible]);
  const onScroll = () => {
    if (scrollRef.current) {
      place.current = readingPlace(scrollRef.current, blocks.current);
      onScrollPosition?.(scrollRef.current.scrollTop);
    }
  };

  const openLink = useCallback((href: string) => {
    const absolute = parseLibraryHref(href, page.pageId);
    const relative = absolute ? null : parseRelativeLibraryHref(href);
    const parsed = absolute ?? relative;
    if (!parsed) return;
    const seq = ++loadSeq.current;
    const place: LinkPlace = {
      line: parsed.line ?? undefined, heading: parsed.heading, fallbackHeading: parsed.fallbackHeading,
      ...(parsed.sendId && { sendId: parsed.sendId }),
    };
    const openTarget = () => setTarget(prev => ({
      line: parsed.line, heading: parsed.heading, fallbackHeading: parsed.fallbackHeading, seq: prev.seq + 1,
    }));
    if (absolute?.pageId === page.pageId) {
      setNotice(null);
      if (parsed.sendId) host.current.onOpenThread?.(parsed.sendId);
      else openTarget();
      return;
    }
    const request = absolute ? host.current.loadPage(absolute.pageId)
      : relative && host.current.loadRelativePage?.(relative.path, page.pageId);
    if (!request) {
      setNotice({ kind: 'pageNotFound', address: href });
      return;
    }
    request.then((loaded) => {
      if (seq !== loadSeq.current) return;
      if (!loaded) {
        setNotice({ kind: 'pageNotFound', address: href });
        return;
      }
      const previousScrollTop = scrollRef.current?.scrollTop ?? 0;
      setNotice(null);
      if (host.current.onOpenPage) {
        host.current.onScrollPosition?.(previousScrollTop);
        host.current.onOpenPage(loaded, place);
        return;
      }
      setPage(loaded);
      openTarget();
      host.current.onDisplayPage?.(loaded, previousScrollTop);
    }, (error: unknown) => {
      if (seq !== loadSeq.current) return;
      const openRefused = host.current.onOpenRefusedPage;
      const refusedId = refusedLinkPageId(error, absolute?.pageId);
      if (refusedId && openRefused) {
        setNotice(null);
        host.current.onScrollPosition?.(scrollRef.current?.scrollTop ?? 0);
        openRefused(refusedId, place);
        return;
      }
      setNotice({ kind: 'pageLoadFailed', address: href });
    });
  }, [page.pageId]);

  const renderFile = useCallback(({ name }: { name: string }) => (
    name === page.attachmentName ? <ProjectFileCard key={page.pageId} pageId={page.pageId} name={name} /> : null
  ), [page.pageId, page.attachmentName]);

  /* The contents list follows the text in the page's order, as it sits to
     the text's right, so Tab goes from the title row into the text. */
  return (
    <div className="library-reader-layout">
      <div className="library-reader-main">
        {notice && (
          <div role="alert" className="library-reader-notice">
            <span>{t(`reader.${notice.kind}`)}</span>{' '}
            <code>{notice.address}</code>
          </div>
        )}
        <div ref={scrollRef} className="library-reader" data-page-id={page.pageId} onScroll={onScroll} {...readerTray.containerProps}>
          <div className={readerTray.threads ? 'library-reader-thread-layout' : 'contents'}>
            <div className="library-reader-column">
              {header}
              <div ref={bodyRef} data-reader-body="">
                <ProjectFileLinkContext.Provider value={renderFile}>
                  <LibraryImageContext.Provider value={pageImages}>
                    <ImageZoomProvider pageId={page.pageId} container={scrollRef}>
                      <MarkdownContent text={page.text} reader readerPageId={page.pageId} onLibraryLink={openLink}
                        annotations={page.pageId === pageId && annotations?.length ? annotations : undefined} />
                    </ImageZoomProvider>
                  </LibraryImageContext.Provider>
                </ProjectFileLinkContext.Provider>
              </div>
            </div>
            {readerTray.threads}
          </div>
          <div ref={tailRef} aria-hidden="true" />
          {readerTray.overlay}
        </div>
      </div>
      <PageOutline navRef={contentsRef} current={active}
        entries={headings.map(entry => ({ key: entry.id, level: Number(entry.tagName[1]), label: entry.dataset.headingLabel ?? '' }))}
        onJump={entry => openLink(`library:${page.pageId}#${entry.key}`)} />
    </div>
  );
}
