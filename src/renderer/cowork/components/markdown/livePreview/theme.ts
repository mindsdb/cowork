import type { Extension } from '@codemirror/state';
import { EditorView } from '@codemirror/view';

/* Live preview's look, the Library reader's (reader-contents.css under
   .library-reader-column, and the classes MarkdownContent.jsx gives each
   block): 14px body text in the body font at a 1.65 line height, with no
   box around it. h1 takes .s-h2's 22px, h2 the reader's own 16px on a 24px
   line, and h3 15px; a quote has a 2px bar in the line color, and a code
   block's lines draw as one .anton-code-block. Every rule sits under
   .cm-live-preview, which only this extension puts on the editor, so the
   default editor never draws these classes. The selectors carry one class
   more than markdownEditorTheme.ts's, so these win where both set a
   property. Colors come from the app's theme variables, each with the dark
   value as its fallback, as that theme does. */

const INK = 'var(--ink, #F2F6FF)';
const LINE = 'var(--line, #1E2A44)';
const MARK = 'var(--markdown-editor-mark)';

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
  '&.cm-live-preview .cm-lp-h1': {
    fontSize: 'var(--text-xl, 22px)', lineHeight: '1.2', letterSpacing: '-0.004em', fontWeight: '600', color: INK,
  },
  '&.cm-live-preview .cm-lp-h2': { fontSize: '16px', lineHeight: '24px', fontWeight: '600', color: INK },
  '&.cm-live-preview .cm-lp-h3': {
    fontFamily: 'var(--font-display, Inter, ui-sans-serif, system-ui, sans-serif)',
    fontSize: 'var(--text-md, 15px)', fontWeight: '600', color: INK,
  },
  '&.cm-live-preview :is(.cm-lp-h4, .cm-lp-h5, .cm-lp-h6)': { fontWeight: '600', color: INK },
  /* Marks that stay in view, such as a setext heading's underline, in the
     editor's mark color. */
  '&.cm-live-preview .cm-lp-mark': { color: MARK, fontWeight: '400' },
  '&.cm-live-preview .cm-lp-strike': { textDecoration: 'line-through' },
  /* Inline code as the reader's .anton-inline-code chip. */
  '&.cm-live-preview .cm-lp-inline-code': {
    fontFamily: 'var(--font-mono, ui-monospace, Menlo, monospace)',
    fontSize: 'var(--text-sm, 12.5px)',
    backgroundColor: `color-mix(in srgb, ${INK} 6%, transparent)`,
    borderRadius: 'var(--r-sm, 4px)',
    padding: '1px 0',
  },
  /* The reader's blockquote: border-l-2 border-line pl-3 italic text-ink-3. */
  '&.cm-live-preview .cm-lp-quote': {
    borderLeft: `2px solid ${LINE}`,
    paddingLeft: '12px',
    fontStyle: 'italic',
    color: 'var(--ink-3, #7E8DAB)',
  },
  /* A list item's lines sit in from the text's edge, as the reader's pl-5
     list does; a nested item adds its own leading spaces. */
  '&.cm-live-preview .cm-lp-li': { paddingLeft: '20px' },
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
