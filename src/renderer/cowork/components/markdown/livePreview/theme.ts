import type { Extension } from '@codemirror/state';
import { EditorView } from '@codemirror/view';

/* Live preview's look, the Library reader's (reader-contents.css under
   .library-reader-column, and the classes MarkdownContent.jsx gives each
   block): 14px body text in the body font at a 1.65 line height, with no
   box around it. h1 takes .s-h2's 22px, h2 the reader's own 16px on a 24px
   line, and h3 15px; a quote has a 2px bar in the line color, and a code
   block's lines draw as one .anton-code-block. A blank line between two
   blocks draws as the reader's 12px gap between blocks, and the text runs
   over the reader's whole column, with no inset of its own. Every rule sits
   under .cm-live-preview, which only this extension puts on the editor, so the
   default editor never draws these classes. The selectors carry one class
   more than markdownEditorTheme.ts's, so these win where both set a
   property. Colors come from the app's theme variables, each with the dark
   value as its fallback, as that theme does. */

const INK = 'var(--ink, #F2F6FF)';
const LINE = 'var(--line, #1E2A44)';
const MARK = 'var(--markdown-editor-mark)';
/* The reader's inline code color, from .anton-inline-code (globals.css),
   which has no theme variable: coral in dark, and a darker terracotta in
   light, which keeps 4.5:1 on white. */
const CODE_DARK = 'rgb(232, 132, 110)';
const CODE_LIGHT = 'rgb(168, 76, 60)';

const theme = /*@__PURE__*/ EditorView.theme({
  '&.cm-live-preview': {
    border: '0',
    borderRadius: '0',
    backgroundColor: 'transparent',
    fontSize: 'var(--text-base, 14px)',
  },
  '&.cm-live-preview .cm-scroller': {
    fontFamily: 'var(--font-body, Inter, ui-sans-serif, system-ui, sans-serif)',
    lineHeight: '1.65',
  },
  /* The text starts on the column's edge and runs to its end, as Read's
     text does, 14px under the top as the reader's column starts it. */
  '&.cm-live-preview .cm-content': { padding: '14px 0 24px' },
  /* A blank line between blocks is the reader's 12px gap between blocks
     (lineStyles.ts marks it), and a heading adds the reader's 6px over
     itself, so a heading sits 18px under the block above it and 12px over
     the block under it. lineStyles.ts leaves the class off a blank line
     that holds an end of the user's caret, so the 19px caret, and text
     typed or composed there, sit on a full line. */
  '&.cm-live-preview .cm-lp-gap': { lineHeight: '12px' },
  '&.cm-live-preview .cm-lp-h1': {
    fontSize: 'var(--text-xl, 22px)', lineHeight: '1.2', letterSpacing: '-0.004em', fontWeight: '600', color: INK,
  },
  '&.cm-live-preview .cm-lp-h2': { fontSize: '16px', lineHeight: '24px', fontWeight: '600', color: INK, paddingTop: '6px' },
  '&.cm-live-preview .cm-lp-h3': {
    fontFamily: 'var(--font-display, Inter, ui-sans-serif, system-ui, sans-serif)',
    fontSize: 'var(--text-md, 15px)', fontWeight: '600', color: INK,
  },
  '&.cm-live-preview :is(.cm-lp-h4, .cm-lp-h5, .cm-lp-h6)': { fontWeight: '600', color: INK },
  /* Marks that stay in view, such as a setext heading's underline, in the
     editor's mark color. */
  '&.cm-live-preview .cm-lp-mark': { color: MARK, fontWeight: '400' },
  '&.cm-live-preview .cm-lp-link': { color: 'var(--accent)', cursor: 'pointer', textUnderlineOffset: '2px' },
  '&.cm-live-preview .cm-lp-link:is(:hover, :focus-visible)': { textDecoration: 'underline' },
  '&.cm-live-preview .cm-lp-strike': { textDecoration: 'line-through' },
  /* Inline code as the reader's .anton-inline-code chip: coral mono text
     on a faint ink chip. The line height of 1 keeps a line that holds a chip
     as tall as the lines around it. The editor's own code color sits on a
     span inside the chip, so that span takes the chip's color. */
  '&.cm-live-preview .cm-lp-inline-code': {
    fontFamily: 'var(--font-mono, ui-monospace, Menlo, monospace)',
    fontSize: 'var(--text-sm, 12.5px)',
    lineHeight: '1',
    color: CODE_DARK,
    backgroundColor: `color-mix(in srgb, ${INK} 6%, transparent)`,
    borderRadius: 'var(--r-sm, 4px)',
    padding: '1px 5px',
  },
  'body[data-theme="light"] &.cm-live-preview .cm-lp-inline-code': { color: CODE_LIGHT },
  '&.cm-live-preview .cm-lp-inline-code *': { color: 'inherit' },
  /* The reader's blockquote: border-l-2 border-line pl-3 italic text-ink-3. */
  '&.cm-live-preview .cm-lp-quote': {
    borderLeft: `2px solid ${LINE}`,
    paddingLeft: '12px',
    fontStyle: 'italic',
    color: 'var(--ink-3, #7E8DAB)',
  },
  /* A list item's text sits 22px in from the text's edge, wrapped rows
     too, and its first line pulls its bullet and the space after it, 12px
     in the body font, back into that room. Tight items sit 4px apart. A
     nested item adds its own leading spaces. */
  '&.cm-live-preview .cm-lp-li': { paddingLeft: '22px' },
  '&.cm-live-preview .cm-lp-li-start': { textIndent: '-12px' },
  '&.cm-live-preview .cm-lp-li-gap': { paddingBottom: '4px' },
  /* The bullet draws the reader's 5px disc in the reader's marker color,
     centered 8px from the list's edge and 5px over the baseline. The glyph
     keeps its width but shows no ink, and the disc moves without taking
     room, so the text stays where the revealed `- ` puts it. */
  '&.cm-live-preview .cm-lp-bullet': { position: 'relative', left: '-5.5px', color: 'transparent' },
  '&.cm-live-preview .cm-lp-bullet::before': {
    content: '""',
    position: 'absolute',
    left: '1.25px',
    top: '6px',
    width: '5px',
    height: '5px',
    borderRadius: '50%',
    backgroundColor: 'var(--ink-4, #5C6B85)',
  },
  /* A code block's lines as one .anton-code-block: the surface-2 fill and a
     line-colored border, rounded at the first and last line. */
  '&.cm-live-preview .cm-lp-code': {
    fontFamily: 'var(--font-mono, ui-monospace, Menlo, monospace)',
    fontSize: 'var(--text-sm, 12.5px)',
    lineHeight: '1.55',
    color: INK,
    backgroundColor: 'var(--surface-2, #131D31)',
    borderLeft: `1px solid ${LINE}`,
    borderRight: `1px solid ${LINE}`,
    padding: '0 14px',
  },
  '&.cm-live-preview .cm-lp-code-first': {
    borderTop: `1px solid ${LINE}`,
    borderTopLeftRadius: 'var(--r-lg, 10px)',
    borderTopRightRadius: 'var(--r-lg, 10px)',
    paddingTop: '12px',
  },
  '&.cm-live-preview .cm-lp-code-last': {
    borderBottom: `1px solid ${LINE}`,
    borderBottomLeftRadius: 'var(--r-lg, 10px)',
    borderBottomRightRadius: 'var(--r-lg, 10px)',
    paddingBottom: '12px',
  },
  /* A block widget lays its content out as the reader does. It sits inside
     .cm-content, whose line wrapping sets white-space: break-spaces, which
     draws each line break between the reader's blocks as an empty line,
     and word-break: break-word with overflow-wrap: anywhere, which squeeze
     a table's columns and break its words. */
  /* flow-root keeps the margins of the block's first and last child, such
     as the table's wrapper and the section's heading, inside the block, so
     the height CodeMirror measures is the height the block takes and the
     lines under it sit where a click finds them. */
  '&.cm-live-preview .cm-lp-block': { display: 'flow-root', whiteSpace: 'normal', overflowWrap: 'normal', wordBreak: 'normal' },
  /* The caret runs from 15px over the baseline to 4px under it, one pixel
     past the glyph before it, as the board draws it. CodeMirror sizes it to
     the glyph box, which the 1px padding over and under it stretches to
     19px, outside the height CodeMirror sets on it; the plain editor's clip
     and its pull to the left stay there. */
  '&.cm-live-preview .cm-cursor': {
    boxSizing: 'content-box', marginLeft: '1px', marginTop: '-1px', padding: '1px 0', clipPath: 'none',
  },
  /* A rule keeps its characters, dim, over the reader's faint line. */
  '&.cm-live-preview .cm-lp-hr': {
    color: MARK,
    backgroundImage: `linear-gradient(color-mix(in srgb, ${LINE} 25%, transparent), color-mix(in srgb, ${LINE} 25%, transparent))`,
    backgroundSize: '100% 1px',
    backgroundPosition: 'center',
    backgroundRepeat: 'no-repeat',
  },
});

export const livePreviewTheme: Extension = [
  /*@__PURE__*/ EditorView.editorAttributes.of({ class: 'cm-live-preview' }),
  theme,
];
