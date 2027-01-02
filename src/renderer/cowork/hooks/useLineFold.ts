import { useLayoutEffect, useRef, useState } from 'react';

export interface LineBox { top: number; bottom: number }

/** The height below `top` that shows the first `maxLines` drawn lines whole,
 *  or null when `boxes`, the text's boxes, make no more lines than that. */
export function foldHeight(boxes: readonly LineBox[], top: number, maxLines: number): number | null {
  const lines: LineBox[] = [];
  for (const box of [...boxes].sort((a, b) => a.top - b.top)) {
    const line = lines.at(-1);
    /* Text on one line can differ in height, such as code beside words. */
    if (line && (box.top + box.bottom) / 2 < line.bottom) line.bottom = Math.max(line.bottom, box.bottom);
    else lines.push({ top: box.top, bottom: box.bottom });
  }
  if (lines.length <= maxLines) return null;
  const last = lines[maxLines - 1];
  return Math.min((last.bottom + lines[maxLines].top) / 2, last.bottom + 3) - top;
}

/* Where each piece of text under `root` is drawn. Text only a screen reader
   gets and a button's label, such as a code block's Copy, are not lines. */
function textBoxes(root: HTMLElement): LineBox[] {
  const boxes: LineBox[] = [];
  const range = document.createRange();
  if (typeof range.getClientRects !== 'function') return boxes;
  const texts = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  while (texts.nextNode()) {
    if (texts.currentNode.parentElement?.closest('.sr-only, button')) continue;
    range.selectNodeContents(texts.currentNode);
    for (const rect of range.getClientRects()) if (rect.width > 0) boxes.push(rect);
  }
  return boxes;
}

/**
 * Folds text after its first `maxLines` drawn lines. Put `ref` on the element
 * that holds the text and clip it at `height` while `folded`. `height` is null
 * for text of `maxLines` lines or fewer, which never folds. The lines are the
 * ones on the screen, so the fold follows the element's width.
 */
export function useLineFold(maxLines: number, content: unknown) {
  const ref = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState<number | null>(null);
  const [open, setOpen] = useState(false);
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return undefined;
    const measure = () => {
      const box = element.getBoundingClientRect();
      /* A popover that scales in draws its text smaller than it lays it out. */
      const scale = element.offsetHeight ? box.height / element.offsetHeight : 1;
      const drawn = foldHeight(textBoxes(element), box.top, maxLines);
      setHeight(drawn === null ? null : Math.round(drawn / (scale || 1)));
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [content, maxLines]);
  return { ref, height, folded: height !== null && !open, setOpen };
}
