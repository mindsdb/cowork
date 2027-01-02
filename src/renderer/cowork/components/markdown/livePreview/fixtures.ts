/* Library page texts for the live preview's round-trip tests. Each `text` is
   the file's text as it sits on disk, before splitFileText takes off a byte
   order mark and picks the separator, so a test that opens a fixture and
   saves it back compares the file's own characters. Together they hold every
   Markdown construct the preview draws or hides, the line breaks and
   characters that sit next to its ranges, and the look-alikes it must leave
   as source. */

export interface PreviewFixture {
  name: string;
  /* The file's text as on disk. It may start with U+FEFF. */
  text: string;
}

/* The one fixture that does not read back byte for byte: the editor opens a
   lone surrogate as U+FFFD (wellFormed in markdownEditorText.ts), because the
   Library refuses a body that holds one. */
export const LONE_SURROGATE_FIXTURE = 'lone surrogate';

const FENCE = '\u0060'.repeat(3);
const TILDES = '~~~';
const BOM = '\uFEFF';
const NBSP = '\u00A0';
const ZERO_WIDTH_SPACE = '\u200B';
const SOFT_HYPHEN = '\u00AD';
const BELL = '\u0007';

/* The lines joined with a line feed. End with '' for a final line break. */
function lf(...lines: string[]): string {
  return lines.join('\n');
}

const MERMAID = lf(
  `${FENCE}mermaid`,
  'graph TD',
  '  A[Start] --> B{Ready?}',
  '  B -->|yes| C[Ship]',
  FENCE,
);

const NEEDS_YOUR_WORD = lf(
  '## Needs your word',
  '',
  '- [q1] Is 100 runs too slow for the nightly check?',
  '- [q2] Should the cache be shared across workers?',
  '  **Answer (user):** Yes, share it.',
  '',
  'Each of these waits on you in the Inbox, and your answer is written back here.',
);

const TABLE = lf(
  '| Name   | Runs | Share |',
  '|:-------|:----:|------:|',
  '| alpha  |  12  |  40%  |',
  '| beta   |   3  |   5%  |',
);

const FIXTURES: PreviewFixture[] = [
  { name: 'byte order mark', text: `${BOM}# Title\n\nOne line of **body** text.\n` },
  {
    name: 'CRLF',
    text: [
      '# Title', '', '- one', '- two', '', TABLE.split('\n').join('\r\n'), '', `${FENCE}js`, 'const a = 1;', FENCE, '',
    ].join('\r\n'),
  },
  { name: 'CR only', text: ['# Title', '', 'A *short* line.', '', '> quoted', ''].join('\r') },
  {
    name: 'stray CR in an LF page',
    text: '# Title\n\nA line that ends in CRLF.\r\nA lone\rreturn inside a line.\n\n**bold**\r\n',
  },
  { name: 'stray LF in a CRLF page', text: '# Title\r\n\r\nfirst\nsecond\r\n\r\n- *item*\r\n' },
  { name: 'mixed breaks', text: '# One\r\nA line\nB line\rC line\r\n\r\n## Two\n\nEnd\r' },
  { name: LONE_SURROGATE_FIXTURE, text: '# Broken \uD83D half\n\nText with a lone **\uDE00** low half.\n' },
  {
    name: 'front matter closed with dashes',
    text: lf('---', 'name: kickoff', 'tags:', '  - plan', '  - build', '---', '', '# Body', ''),
  },
  { name: 'front matter closed with dots', text: lf('---', 'name: kickoff', 'description: Plan it.', '...', '', 'Body', '') },
  { name: 'unclosed front matter', text: lf('---', 'name: kickoff', '', '# Not a heading', '', 'Body text.', '') },
  { name: 'a rule above a setext heading', text: lf('---', 'Intro', '---', '', 'Body', '') },
  { name: 'a rule that opens the page', text: lf('---', '', 'Text after a rule.', '') },
  {
    name: 'lists',
    text: lf(
      '* star one', '* star two', '', '- dash one', '  - nested dash', '    - deeper', '- dash two', '', '+ plus',
      '', '1. first', '2. second', '   1. nested ordered', '', '- [ ] open task', '- [x] done task',
      '  - [ ] nested task', '',
    ),
  },
  {
    name: 'emphasis',
    text: lf(
      'Some _underscore_ and *star* emphasis.', 'Some __underscore__ and **star** strong.',
      'All three: ***both*** and ___both___.', 'Struck ~~out~~ and `code` and **nested *inner* marks**.', '',
    ),
  },
  { name: 'padded table with alignment', text: lf('Before.', '', TABLE, '', 'After.', '') },
  {
    name: 'table with escaped pipe and code pipe',
    text: lf('| Expr | Means |', '| --- | --- |', '| a \\| b | either |', '| `x | y` | code pipe |', ''),
  },
  {
    name: 'escapes',
    text: lf('\\*not emphasis\\*', '\\_not\\_ either', '\\# not a heading', '\\[not a link\\](x)', 'A \\\\ backslash.', ''),
  },
  {
    name: 'fences',
    text: lf(
      `${FENCE}python`, 'print("**not bold**")', FENCE, '', `${TILDES}sh`, 'echo `ls`', TILDES, '',
      `${TILDES}mermaid`, 'graph LR', '  A --> B', TILDES, '', `${FENCE}${FENCE}`, `${FENCE}`, 'inner', `${FENCE}`,
      `${FENCE}${FENCE}`, '',
    ),
  },
  { name: 'unclosed backtick fence', text: lf('Intro.', '', `${FENCE}js`, 'const a = 1;', '', '# Inside the fence', '') },
  { name: 'unclosed mermaid fence', text: lf('Intro.', '', `${FENCE}mermaid`, 'graph TD', '  A --> B', '', 'Still inside.', '') },
  { name: 'unclosed tilde mermaid fence', text: lf('Intro.', '', `${TILDES}mermaid`, 'graph TD', '  A --> B', '') },
  { name: 'indented code block', text: lf('Text.', '', '    const a = 1;', '    **not bold**', '', 'More.', '') },
  { name: 'setext headings', text: lf('Title', '=====', '', 'Subtitle', '--------', '', 'Body.', '') },
  {
    name: 'reference links',
    text: lf(
      'A [full][ref] link, a [collapsed][] one and a [shortcut].', 'An [inline](https://example.test "Title") link.',
      '', '[ref]: https://example.test/ref', '[collapsed]: https://example.test/c "Collapsed"',
      '[shortcut]: <https://example.test/s>', '',
    ),
  },
  { name: 'autolinks', text: lf('See <https://example.test/a> and <me@example.test>.', 'Bare https://example.test/b too.', '') },
  { name: 'hard breaks', text: lf('Two trailing spaces  ', 'then a backslash\\', 'then the end.', '') },
  {
    name: 'tabs and invisible characters',
    text: lf(
      '-\tTabbed *item*', '\t**bold** after a tab', `A${NBSP}**non-breaking**${NBSP}space`,
      `Zero${ZERO_WIDTH_SPACE}**width**${ZERO_WIDTH_SPACE}space`, `Soft${SOFT_HYPHEN}hyphen and a bell${BELL}*here*`,
      `#${NBSP}Not a heading`, '',
    ),
  },
  {
    name: 'emoji next to marks',
    text: lf('# 🚀 Launch', '', '**😀**, *🎉x*, 😀`code`😀 and ~~👍🏽~~.', '', '- 🍕 item', '- [x] ✅ done', ''),
  },
  { name: 'blank-line runs', text: lf('# Title', '', '', '', '', 'Paragraph.', '', '', '', '- item', '', '', '', '') },
  { name: 'no final newline', text: lf('# Title', '', 'Last line with **bold**') },
  {
    name: 'HTML comments',
    text: lf('<!-- a note -->', '', 'Text <!-- inline --> here.', '', '<!-- key:value -->', '', '<!--', 'multi', 'line', '-->', ''),
  },
  {
    name: 'details element',
    text: lf('<details>', '<summary>More</summary>', '', 'Hidden **body**.', '', '</details>', ''),
  },
  {
    name: 'math',
    text: lf(
      '$$', 'a_1 * b_2 * c_3', '$$', '', 'Inline $$a_1 * b_2$$ math.', '', 'Paren \\(x_1 * y_1\\) math.', '',
      '\\[', '\\sum_{i} x_i \\{ \\_ \\\\', '\\]', '', '\\[e = mc^2\\]', '', 'Prices $5 and $6 are not math.', '',
    ),
  },
  { name: 'mermaid fence', text: lf('# Flow', '', MERMAID, '', 'After the diagram.', '') },
  { name: 'needs your word', text: lf('# Findings', '', 'Summary.', '', NEEDS_YOUR_WORD, '', '## Next', '', 'More.', '') },
  {
    name: 'needs your word heading on a CRLF line in an LF page',
    text: `# Findings\n\n## Needs your word\r\n\n- [q1] Open question?\n\n## Next\n`,
  },
  {
    name: 'headings and quotes',
    text: lf(
      '# One', '## Two', '### Three', '#### Four', '##### Five', '###### Six', '#######  Seven is text', '#Not a heading',
      '', '> A quote with **bold**.', '> > A nested quote.', '', '***', '', 'After a rule.', '',
    ),
  },
  {
    name: 'images and links',
    text: lf(
      '![A diagram](images/diagram.png "The diagram")', '', 'Inline ![icon](images/icon.png) in text.', '',
      'A [link](https://example.test) and a [library link](library:pg_1).', '',
    ),
  },
  {
    name: 'blocks nested in a list and a quote',
    text: lf(
      '- An item with a table:', '', '  | a | b |', '  | - | - |', '  | 1 | 2 |', '', '> A quote with a diagram:', '>',
      `> ${FENCE}mermaid`, '> graph TD', '>   A --> B', `> ${FENCE}`, '', '- ![nested image](images/n.png)', '',
    ),
  },
];

/* One page with every block kind the preview draws, among the marks it hides. */
const COMBINED = lf(
  '---', 'title: Findings', 'tags:', '  - nightly', '---', '', '# Findings', '', 'Intro with **bold**, _italic_, `code`,',
  'a [link](https://example.test) and ![icon](images/icon.png).', '', '## Lists', '', '- one', '  - nested', '- [ ] task',
  '- [x] done', '', '1. first', '2. second', '', '> A quote.', '', '## Table', '', TABLE, '', '## Diagram', '', MERMAID,
  '', '![A chart](images/chart.png)', '', '## Code', '', `${TILDES}ts`, 'const x = 1;', TILDES, '', '$$', 'a_1 * b_2', '$$',
  '', '<!-- key:value -->', '', NEEDS_YOUR_WORD, '', '## After', '', 'Setext', '------', '', 'The end.', '',
);

FIXTURES.push(
  { name: 'combined page', text: COMBINED },
  { name: 'combined page with BOM and CRLF', text: BOM + COMBINED.replaceAll('\n', '\r\n') },
);

export const PREVIEW_FIXTURES: readonly PreviewFixture[] = FIXTURES;
