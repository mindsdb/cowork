type Sides = { top?: number; right?: number; bottom?: number; left?: number };

/** How far a popup stays from the window's edges, for a Base UI Positioner's
    `collisionPadding`. Where the desktop draws its window buttons over the
    page (Linux), the top edge is the bottom of that strip, since a click there
    never reaches the page. `base` is the caller's own padding; Base UI's is 5. */
export function popupPadding(base: number | Sides = 5): number | Sides {
  const overlay = (navigator as Navigator & {
    windowControlsOverlay?: { visible: boolean; getTitlebarAreaRect(): DOMRect };
  }).windowControlsOverlay;
  if (!overlay?.visible) return base;
  /* Base UI reads a side left out of an object as 0. */
  const sides = typeof base === 'number' ? { top: base, right: base, bottom: base, left: base } : base;
  return { ...sides, top: (sides.top ?? 0) + overlay.getTitlebarAreaRect().height };
}
