import { useLayoutEffect, useRef, useState } from 'react';

/**
 * Cuts long content to `maxPx` behind a Show more toggle. Put `ref` and
 * `clampProps` on the element holding the content, and show the toggle only
 * while `overflowing`. A null `maxPx` never cuts.
 */
export function useClamp(maxPx: number | null, content: unknown) {
  const ref = useRef<HTMLDivElement>(null);
  const [collapsed, setCollapsed] = useState(true);
  const [overflowing, setOverflowing] = useState(false);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || maxPx == null) return undefined;
    // scrollHeight reports full content height even while max-height clamps
    // the box, so overflow is measurable without expanding first. Re-runs on
    // width changes (sidebar toggle, window resize) via the ResizeObserver.
    const measure = () => setOverflowing(el.scrollHeight > maxPx + 8);
    measure();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [content, maxPx]);
  const clamped = collapsed && overflowing && maxPx != null;
  return {
    ref,
    collapsed,
    overflowing: overflowing && maxPx != null,
    toggle: () => setCollapsed((c) => !c),
    clampProps: clamped
      ? { className: 'text-clamp text-clamp--faded', style: { maxHeight: maxPx } }
      : {},
  };
}
