import { useEffect, type RefObject } from 'react';

// Composers grow with their text up to this height; past it they scroll.
export const COMPOSER_MAX_HEIGHT = 220;

export function fitTextarea(ta: HTMLTextAreaElement | null) {
  if (!ta) return;
  ta.style.height = 'auto';
  const measured = ta.scrollHeight;
  if (measured > 0) ta.style.height = Math.min(COMPOSER_MAX_HEIGHT, measured) + 'px';
}

/* Fits the textarea to its text whenever the text changes. `rows` still sets
   the resting height, since scrollHeight never reports less than it. */
export function useFitTextarea(ref: RefObject<HTMLTextAreaElement | null>, value: string) {
  useEffect(() => { fitTextarea(ref.current); }, [ref, value]);
  // Measured again when its width changes. Measured once at mount, a box
  // that first laid out narrow (a phone while the page settles) wrapped the
  // placeholder onto many lines and kept that height, up to the cap, until
  // something was typed.
  useEffect(() => {
    const ta = ref.current;
    if (!ta || typeof ResizeObserver === 'undefined') return undefined;
    let width = ta.clientWidth;
    const observer = new ResizeObserver(() => {
      if (ta.clientWidth === width) return;
      width = ta.clientWidth;
      fitTextarea(ta);
    });
    observer.observe(ta);
    return () => observer.disconnect();
  }, [ref]);
}
