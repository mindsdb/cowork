import { Facet } from '@codemirror/state';
import type { DecorationSet } from '@codemirror/view';

import type { CaretRange } from './caretSpan';

/* What live preview and an extension beside it tell each other. It sits in a
   module of its own, so an extension that loads with the page doesn't bring
   live preview's code along. */

/* Text that an extension needs to see as written, such as the two sides of a
   clash: a block that touches one of these ranges shows its source
   (showsSource in blocks.ts). An empty range is a place between two lines, and
   only a block that it lies inside shows its source for it. */
export const sourceRanges = /*@__PURE__*/ Facet.define<readonly CaretRange[], readonly CaretRange[]>({
  combine: values => values.flat(),
});

/* The blocks live preview draws in place of their source now, or null in an
   editor that draws no preview, as in View Markdown. */
export const drawnBlocks = /*@__PURE__*/ Facet.define<DecorationSet, DecorationSet | null>({
  combine: values => values[0] ?? null,
});

/* The class of a line that offers no button to copy its address, because
   something else is drawn beside it (passageControls.tsx). */
export const NO_PASSAGE = 'cm-lp-no-passage';
