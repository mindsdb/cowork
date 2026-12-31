/* The text of `?editor=steps`, a findings page, and `?editor=story`, a User
   story: more sections than a view shows, one paragraph each. A test changes
   the text above a row, or beside it, and measures whether the row stays
   where it is on screen. editor-pages.ts serves both. */

/* The paragraph of a section, counted from 1. It takes one row beside the
   page's outline, and more in a clash's column or a narrow pane. */
export const step = (number: number) => `Step ${number} took longer than the step before it, and nobody knows why.`;

export const STEPS_BODY = [
  '# Where the time goes', ...Array.from({ length: 16 }, (_, index) => `## Step ${index + 1}\n\n${step(index + 1)}`),
].join('\n\n') + '\n';
