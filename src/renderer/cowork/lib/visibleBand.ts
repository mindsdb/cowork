/*
 * The band of the window an element's content can show in: what the element
 * itself and each box around it that clips or scrolls its overflow leave of
 * it, in the window's coordinates. A Library page's text scrolls in its own
 * box, and a work item's in the side column around it. Infinite edges say
 * that nothing clips it.
 */
export function visibleBand(element: HTMLElement): { top: number; bottom: number } {
  let top = -Infinity;
  let bottom = Infinity;
  for (let box: HTMLElement | null = element; box; box = box.parentElement) {
    if (!/^(auto|scroll|hidden|clip)$/.test(getComputedStyle(box).overflowY)) continue;
    const edge = box.getBoundingClientRect().top + box.clientTop;
    top = Math.max(top, edge);
    bottom = Math.min(bottom, edge + box.clientHeight);
  }
  return { top, bottom: Math.max(top, bottom) };
}
