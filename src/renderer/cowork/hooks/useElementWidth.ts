import { type RefObject, useLayoutEffect, useState } from 'react';

function contentWidth(el: Element) {
  const style = getComputedStyle(el);
  const padding = (parseFloat(style.paddingLeft) || 0) + (parseFloat(style.paddingRight) || 0);
  return Math.max(0, el.clientWidth - padding);
}

/* Measures `el` now and as it resizes, and hands each width to `setWidth`.
   Returns the cleanup that stops watching it. */
function watchWidth(el: Element, setWidth: (width: number) => void) {
  setWidth(contentWidth(el));
  if (typeof ResizeObserver === 'undefined') return undefined;
  const observer = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width));
  observer.observe(el);
  return () => observer.disconnect();
}

/**
 * The content-box width of the element in `ref`, kept current as it resizes.
 * 0 until the first measurement, and wherever there is no layout to measure,
 * so callers should treat 0 as "unknown", not "narrow".
 */
export function useElementWidth(ref: RefObject<Element | null>) {
  const [width, setWidth] = useState(0);
  // Measured in a layout effect so the first width re-renders before the
  // browser paints: an observer's first report comes a frame too late, and a
  // layout chosen by width would show the wrong one for that frame.
  useLayoutEffect(() => {
    const el = ref.current;
    return el ? watchWidth(el, setWidth) : undefined;
  }, [ref]);
  return width;
}

/**
 * The same width for an element a callback ref keeps in state, so a new
 * element in its place is measured and watched in turn. 0 while there is no
 * element.
 */
export function useElementWidthOf(element: Element | null) {
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => (element ? watchWidth(element, setWidth) : undefined), [element]);
  return element ? width : 0;
}
