import { useCallback, useLayoutEffect, useRef, useState, type RefObject } from 'react';

interface Outline {
  pageId: string;
  text: string;
  headings: HTMLElement[];
  listed: HTMLElement[];
}

function isListed(heading: HTMLElement) {
  return ['H1', 'H2', 'H3'].includes(heading.tagName);
}

/** The first heading intersecting the reading band, or its preceding heading in document order. */
export function activeHeading(headings: HTMLElement[], top: number, bottom: number) {
  let first = 0;
  let end = headings.length;
  while (first < end) {
    const middle = Math.floor((first + end) / 2);
    if (headings[middle].getBoundingClientRect().bottom <= top) first = middle + 1;
    else end = middle;
  }
  const next = headings[first];
  return next && next.getBoundingClientRect().top < bottom ? next : headings[first - 1];
}

/** Scrolls a contents rail the least distance that shows its entry marked `aria-current="location"`, if it has one. */
export function revealCurrent(panel: HTMLElement) {
  const button = panel.querySelector<HTMLElement>('[aria-current="location"]');
  if (!button) return;
  const top = panel.getBoundingClientRect().top + panel.clientTop;
  const bottom = top + panel.clientHeight;
  const entry = button.getBoundingClientRect();
  if (entry.top < top) panel.scrollTop += entry.top - top;
  else if (entry.bottom > bottom) panel.scrollTop += Math.min(entry.top - top, entry.bottom - bottom);
}

function alignHeading(pane: HTMLElement, heading: HTMLElement) {
  pane.scrollTop += heading.getBoundingClientRect().top - pane.getBoundingClientRect().top - pane.clientTop;
}

export function useReaderContents(
  paneRef: RefObject<HTMLDivElement | null>,
  bodyRef: RefObject<HTMLDivElement | null>,
  pageId: string,
  text: string,
) {
  const [outline, setOutline] = useState<Outline | null>(null);
  const current = outline?.pageId === pageId && outline.text === text ? outline : null;
  const [active, setActive] = useState<string | null>(null);
  const pinned = useRef<{ top: number; id: string | null; heading: HTMLElement } | null>(null);
  const contentsRef = useRef<HTMLElement>(null);
  const tailRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const body = bodyRef.current;
    if (!body) return;
    // GFM also renders a hidden heading for footnotes. Only source headings receive this label.
    const headings = Array.from(body.querySelectorAll<HTMLElement>('[data-heading-label][id^="doc-"]'));
    const listed = headings.filter(isListed);
    setOutline({ pageId, text, headings, listed });
  }, [bodyRef, pageId, text]);

  // Measure at the width the document actually occupies once its outline is rendered.
  useLayoutEffect(() => {
    const pane = paneRef.current;
    const body = bodyRef.current;
    if (!current || !pane || !body) return;
    const { headings, listed } = current;
    pinned.current = null;
    function update() {
      if (!pane) return;
      if (pinned.current && Math.abs(pane.scrollTop - pinned.current.top) < 1) {
        setActive(pinned.current.id);
      } else {
        pinned.current = null;
        const top = pane.getBoundingClientRect().top + pane.clientTop;
        /* Above the first heading, as while the page's header fills the band,
           the first entry stays current. */
        setActive((activeHeading(listed, top, top + pane.clientHeight * 0.3) ?? listed[0])?.id ?? null);
      }
    }
    let observer: IntersectionObserver | undefined;
    let height = -1;
    function measure() {
      if (!pane || !body) return;
      const last = headings.at(-1);
      // Leave just enough space below the final section for a link to align it at the top. The
      // section runs to the tail, past the body's end: the column's bottom padding and any thread
      // beside the text sit between them. A pane laid out at no height, as while the Activity view
      // or a diff hides the reader, has nothing to measure: a tail measured there would collapse
      // and clamp the reader's scroll, so the tail keeps its height until the pane shows again.
      const tail = tailRef.current;
      if (tail && pane.clientHeight > 0) {
        const remaining = last ? tail.getBoundingClientRect().top - last.getBoundingClientRect().top : 0;
        tail.style.height = (last ? Math.max(0, pane.clientHeight - remaining) : 0) + 'px';
      }
      // Resizing the pane can rewrap the text above a heading that was just opened.
      const pin = pinned.current;
      if (pin && Math.abs(pane.scrollTop - pin.top) < 1) {
        alignHeading(pane, pin.heading);
        pin.top = pane.scrollTop;
      }
      if (height !== pane.clientHeight && listed.length && typeof IntersectionObserver !== 'undefined') {
        height = pane.clientHeight;
        observer?.disconnect();
        // Percentage root margins resolve against width. The band follows the pane's height.
        observer = new IntersectionObserver(update, { root: pane, rootMargin: `0px 0px ${-height * 0.7}px 0px` });
        for (const heading of listed) observer.observe(heading);
      }
      update();
    }
    measure();
    const resize = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(measure);
    resize?.observe(pane);
    resize?.observe(body);
    // A large scrollbar jump can skip several headings without changing their intersection state.
    let frame = 0;
    const onScroll = () => {
      if (!frame) frame = requestAnimationFrame(() => { frame = 0; update(); });
    };
    pane.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      observer?.disconnect();
      resize?.disconnect();
      cancelAnimationFrame(frame);
      pane.removeEventListener('scroll', onScroll);
    };
  }, [paneRef, bodyRef, current]);

  const jump = useCallback((id: string) => {
    const pane = paneRef.current;
    if (!pane || !current) return false;
    const index = current.headings.findIndex(el => el.id === id);
    if (index < 0) return false;
    const heading = current.headings[index];
    alignHeading(pane, heading);
    const parent = current.headings.slice(0, index + 1).reverse().find(isListed);
    pinned.current = { top: pane.scrollTop, id: parent?.id ?? null, heading };
    setActive(parent?.id ?? null);
    return true;
  }, [current, paneRef]);

  useLayoutEffect(() => {
    const panel = contentsRef.current;
    if (current && panel) revealCurrent(panel);
  }, [current, active]);

  /* The id of the heading a link opens: `id` when the page has a heading
     with that id, else `fallback` when the page has a heading with that id.
     Null when the page has neither, or before its outline is read. */
  const findHeading = useCallback((id: string, fallback?: string | null) => {
    const has = (candidate: string) => current?.headings.some(heading => heading.id === candidate);
    if (has(id)) return id;
    return fallback && has(fallback) ? fallback : null;
  }, [current]);
  return { headings: outline?.listed ?? [], ready: Boolean(current), findHeading, active, jump, tailRef, contentsRef };
}
