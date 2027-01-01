import { useCallback, useRef, useState } from 'react';


/**
 * Whether the pending decision's answers have scrolled out of the
 * conversation's view, so the composer lip can say so. The composer floats
 * over the end of the view, so answers behind it count as out of view.
 */
export function useOffscreenDecision() {
  const [offscreen, setOffscreen] = useState(false);
  const card = useRef<HTMLElement | null>(null);
  const observer = useRef<IntersectionObserver | null>(null);
  const ref = useCallback((element: HTMLElement | null) => {
    observer.current?.disconnect();
    observer.current = null;
    card.current = element;
    setOffscreen(false);
    const scroller = element?.closest('.chat-scroller__box');
    const strip = element?.querySelector('[data-decision-strip]');
    if (!strip || !scroller || typeof IntersectionObserver === 'undefined') return;
    const dock = parseFloat(getComputedStyle(scroller).getPropertyValue('--chat-dock-height')) || 0;
    observer.current = new IntersectionObserver(
      (entries) => setOffscreen(!entries.at(-1)?.isIntersecting),
      { root: scroller, rootMargin: `0px 0px -${dock}px 0px` },
    );
    observer.current.observe(strip);
  }, []);
  const show = useCallback(() => {
    card.current?.scrollIntoView({ block: 'center' });
    card.current?.querySelector('section')?.focus({ preventScroll: true });
  }, []);
  return { ref, offscreen, show };
}
