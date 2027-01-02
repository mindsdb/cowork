import { useLayoutEffect, useState } from 'react';
import { macHint, usesMacShortcuts } from '../../lib/shortcutLabel';

/* A row's key hint gives way to its words. Off a Mac "Ctrl+↵" is wider than
   "⌘↵", so a row that shows whole words on a Mac could cut or wrap them
   there. The row leaves the hint out instead ([data-keys-out] in
   globals.css), and its words stay as a Mac shows them. */

/** Reads the row with its key hints shown, each written as `write` puts it,
 * then puts back what React drew. */
function readWithKeys<T>(row: HTMLElement, write: (hint: string) => string, read: () => T): T {
  const hints = [...row.querySelectorAll('kbd')].flatMap(keys => keys.firstChild instanceof Text ? [keys.firstChild] : []);
  const words = hints.map(hint => hint.data);
  const out = row.hasAttribute('data-keys-out');
  row.removeAttribute('data-keys-out');
  for (const hint of hints) hint.data = write(hint.data);
  const seen = read();
  hints.forEach((hint, index) => { hint.data = words[index]; });
  row.toggleAttribute('data-keys-out', out);
  return seen;
}

/** What `read` sees in the row as a Mac draws it, whether the row shows its own hints or not. */
export function readAsOnMac<T>(row: HTMLElement, read: () => T): T {
  return usesMacShortcuts() ? read() : readWithKeys(row, macHint, read);
}

/* The box whose words share the row's line, and whose width the row doesn't
   set: the line around a stage's buttons, or the card whose buttons go under
   its text where both don't fit, else the box right around the row. */
const lineOf = (row: Element) => row.closest('.factory-stage-row__line, .code-decision-tray') ?? row.parentElement;

const cutsWords = (words: Element) => words.scrollWidth > words.clientWidth;

/* The words an ask's row and a stage's line cut where they have no room. */
const LINE_WORDS = '.factory-ask-row__text, .factory-ask-row__description, .factory-ask-row__note, .factory-stage-row__words, .factory-stage-row__words > *';

/* How the row and its line lay out: their heights, how far down each button
   sits, and which of the line's own words are cut. A button that wraps to
   another line can leave both as tall as they were. */
function layoutOf(row: Element, line: Element): string {
  const words = line.querySelectorAll(LINE_WORDS);
  const top = line.getBoundingClientRect().top;
  const down = [...row.querySelectorAll('button')].map(button => Math.round(button.getBoundingClientRect().top - top));
  return [row.clientHeight, line.clientHeight, ...down, ...[...words].map(cutsWords)].join();
}

/* Whether the row's key hints take room that its words need: a button cuts
   its words, or the row or its line wraps or cuts words that a Mac's shorter
   hints would leave as they are. */
function keysCrowd(row: HTMLElement, line: Element): boolean {
  const { cuts, own } = readWithKeys(row, hint => hint, () => ({
    cuts: [...row.querySelectorAll('.btn .truncate, .factory-ask__next-picks-text')].some(cutsWords), own: layoutOf(row, line),
  }));
  return cuts || own !== readAsOnMac(row, () => layoutOf(row, line));
}

/** Whether a row leaves out its key hints, which it does off a Mac while they
 * crowd its words. The chord still works, and aria-keyshortcuts still names
 * it. The caller sets `data-keys-out` on the row. */
export function useKeysGiveWay(row: HTMLElement | null): boolean {
  const [out, setOut] = useState(false);
  /* It measures again after every render, since a render can change the
     row's buttons or their words. */
  useLayoutEffect(() => {
    const line = row && lineOf(row);
    if (!line || usesMacShortcuts() || !row.querySelector('kbd')) return;
    const measure = () => setOut(keysCrowd(row, line));
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(line);
    for (const button of row.querySelectorAll('button')) observer.observe(button);
    return () => observer.disconnect();
  });
  return row !== null && out;
}
