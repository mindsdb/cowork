/* The text of `?editor=preview`, Live preview, a findings page that holds
   every construct the editor's live preview draws or hides: YAML front
   matter, headings, bold, italic, inline code and a link, a bullet list and
   a task list, a padded table, a Mermaid fence, a standalone image, a math
   line and a "Needs your word" section. Its file starts with a byte order
   mark and ends every line with CRLF. editor-pages.ts serves it, and
   library-live-preview.spec.ts reads its lines to work out what a save
   should hold. */

const FENCE = '`'.repeat(3);

/* The page's lines, without their line breaks. Each index is the line's
   number less one. */
export const PREVIEW_LINES: readonly string[] = [
  '---',
  'title: Retry plan',
  'tags:',
  '  - sync',
  '---',
  '',
  '# Live preview',
  '',
  'Some **bold** text, *italic* words, `inline code` and a [link](https://example.test/docs).',
  '',
  '## Lists',
  '',
  '- First bullet',
  '- Second bullet',
  '',
  '- [ ] Open task',
  '- [x] Done task',
  '',
  '## Timings',
  '',
  '| Attempt | Wait  | Result  |',
  '|:--------|:-----:|--------:|',
  '| 1       |  1 s  |     503 |',
  '| 2       |  2 s  | timeout |',
  '',
  `${FENCE}mermaid`,
  'flowchart LR',
  '  fetch --> retry',
  FENCE,
  '',
  '![CI trace](../images/small.png)',
  '',
  'The cost is $$a_1 * b_2$$ per retry.',
  '',
  '## Needs your word',
  '',
  '- [q1] Is 3 retries enough?',
  '',
  'Each of these waits on you in the Inbox, and your answer is written back here.',
  '',
  '## After',
  '',
  'Last line.',
];

/* The file's text from its lines: a byte order mark, then each line and a CRLF. */
export function previewFile(lines: readonly string[]): string {
  return '\uFEFF' + lines.map(line => line + '\r\n').join('');
}

export const PREVIEW_FILE = previewFile(PREVIEW_LINES);
