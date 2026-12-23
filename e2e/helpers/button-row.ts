import type { Locator } from '@playwright/test';

/* What a row of action buttons measures, as the shared parts board's Button
   row draws it: at most two buttons, then ⋯, on one line at one height,
   inside `edge`, each label on one line. `buttons` are the row's own, which leaves out any other
   control, and the picks pill joined to a primary counts with it. */
export async function buttonRow(buttons: Locator, edge: Locator) {
  const outer = (await edge.boundingBox())!;
  const found = await buttons.evaluateAll((all, { left, right }) => {
    const shown = all.filter(button => button.checkVisibility());
    const boxes = shown.map(button => button.getBoundingClientRect());
    const wraps = (button: Element) => {
      const words = document.createRange();
      words.selectNodeContents(button);
      return words.getBoundingClientRect().height > button.getBoundingClientRect().height;
    };
    return {
      answers: shown.filter(button => !button.matches('.icon, .factory-ask__next-picks')).length,
      lines: new Set(boxes.map(({ top, height }) => Math.round(top + height / 2))).size,
      heights: [...new Set(boxes.map(({ height }) => Math.round(height)))],
      inside: boxes.every(box => box.left >= left - 0.5 && box.right <= right + 0.5),
      wrapped: shown.filter(wraps).map(button => button.textContent),
    };
  }, { left: outer.x, right: outer.x + outer.width });
  return found;
}
