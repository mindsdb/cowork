import { HighlightStyle, syntaxHighlighting, syntaxTree } from '@codemirror/language';
import { RangeSetBuilder, type Extension } from '@codemirror/state';
import { Decoration, EditorView, ViewPlugin, type DecorationSet, type ViewUpdate } from '@codemirror/view';
import { styleTags, tags } from '@lezer/highlight';

/* The Markdown editor's look, from the Library's editor board: a bordered box
   on the page's surface, monospace text, and Markdown styled in place with
   every mark left visible. With live preview on, livePreview/theme.ts draws
   the reader's look over this one, and live preview hides the marks away
   from the caret. Colors come from the app's theme variables, so
   light mode follows, and each fallback is the board's dark value. The
   board's colors for code and links, and dark mode's for marks, have no
   theme variable, so the editor sets them here, each at 4.5:1 or more as
   text needs. Light mode draws marks in the label ink, --ink-3, at 5.06:1
   on white. In the default skin, it draws code and links in a dark teal,
   #167C8E, at 4.87:1 on white. Every other skin draws them in its own
   accent, which reads on that skin's surface where the teal may not: the
   8-Bit skin's accent reads at 4.58:1 on its surface (skin-8bit.css),
   where the teal reads at 4.43:1, and the custom skin's accentTokens() in
   lib/customTheme.ts fits its accent to 4.5:1 or more on every surface.
   Dark mode draws code and links in cyan, #67E8F9, at 12.47:1 on the dark
   surface #0E1626, and marks in slate, #7E8DAB, at 5.41:1.

   Every module-level call is marked pure, so a bundle that imports the ui
   barrel but never renders the editor drops this module. */

const MARK = 'var(--markdown-editor-mark)';
const BRIGHT = 'var(--ink, #F2F6FF)';
const CODE = 'var(--markdown-editor-code)';
const ACCENT = 'var(--accent, #22D3EE)';

const editorTheme = /*@__PURE__*/ EditorView.theme({
  '&': {
    '--markdown-editor-code': ACCENT,
    '--markdown-editor-mark': 'var(--ink-3, #7E8DAB)',
    height: '100%',
    border: '1px solid var(--line, #1E2A44)',
    borderRadius: 'var(--r-12, 12px)',
    backgroundColor: 'var(--surface, #0E1626)',
    color: 'var(--ink-2, #C7D2E5)',
    fontSize: '13.5px',
  },
  /* The default skin, which a page with no skin set shows too. The dark rule
     comes after it, so it wins in dark mode. */
  'body:not([data-skin]) &, body[data-skin="normal"] &': { '--markdown-editor-code': '#167C8E' },
  'body[data-theme="dark"] &': { '--markdown-editor-code': '#67E8F9', '--markdown-editor-mark': '#7E8DAB' },
  /* The board draws the focused editor with its plain border; the caret shows focus. */
  '&.cm-focused': { outline: 'none' },
  /* The mono font's ligatures would draw `-->` as an arrow: the editor shows
     the file's characters as typed. */
  '.cm-scroller': {
    fontFamily: 'var(--font-mono, ui-monospace, Menlo, monospace)', fontVariantLigatures: 'none', lineHeight: '1.75',
  },
  '.cm-content': { padding: '18px 22px' },
  /* The format toolbar sits inside the border, above the source, with a
     divider line under it. The selectors match CodeMirror's base theme for
     panels, which this theme follows, so these win. */
  '&.cm-editor .cm-panels': { backgroundColor: 'transparent', color: 'inherit' },
  '&.cm-editor .cm-panels-top': { borderBottom: '1px solid var(--line, #1E2A44)' },
  '.cm-markdown-toolbar': { display: 'flex', alignItems: 'center', gap: '2px', padding: '6px 15px' },
  '.cm-line': { padding: '0' },
  /* A heading sets only its size: the file's blank line between blocks
     spaces it from the line above. */
  '.cm-md-h1': { fontSize: '17px' },
  '.cm-md-h2': { fontSize: '15px' },
  /* CodeMirror sizes the caret to the glyph box of the text beside it, which
     reaches 4px under the baseline in the mono font. The board's caret stops
     3px under it, so the caret's last pixel is clipped. */
  '.cm-cursor, .cm-dropCursor': { borderLeft: `2px solid ${ACCENT}`, marginLeft: '-1px', clipPath: 'inset(0 0 1px 0)' },
  /* The app's own selection color (globals.css ::selection), on the layer
     drawSelection draws in place of the native selection. */
  '&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground': {
    backgroundColor: `color-mix(in srgb, ${ACCENT} 28%, transparent)`,
  },
});

/* Rules later in the list win where two set one property, so the marks come
   last: a heading's `#`, a link's brackets and its URL take the mark color. */
const markdownHighlightStyle = /*@__PURE__*/ HighlightStyle.define([
  { tag: tags.heading, color: BRIGHT, fontWeight: '600' },
  { tag: tags.strong, color: BRIGHT, fontWeight: '700' },
  { tag: tags.emphasis, fontStyle: 'italic' },
  { tag: tags.link, color: CODE },
  { tag: tags.monospace, color: CODE },
  { tag: tags.url, color: MARK },
  { tag: tags.processingInstruction, color: MARK },
]);

const h1Line = /*@__PURE__*/ Decoration.line({ class: 'cm-md-h1' });
const h2Line = /*@__PURE__*/ Decoration.line({ class: 'cm-md-h2' });
const HEADING_LINES: ReadonlyMap<string, Decoration> = /*@__PURE__*/ new Map([
  ['ATXHeading1', h1Line], ['SetextHeading1', h1Line],
  ['ATXHeading2', h2Line], ['SetextHeading2', h2Line],
]);

/* Sizes the line where each level 1 or level 2 heading in view starts. A
   setext heading's underline keeps the body size, as the other marks do. */
function headingLineDecorations(view: EditorView): DecorationSet {
  const lines = new RangeSetBuilder<Decoration>();
  const { from, to } = view.viewport;
  syntaxTree(view.state).iterate({
    from,
    to,
    enter: node => {
      const line = HEADING_LINES.get(node.name);
      if (!line) return;
      const start = view.state.doc.lineAt(node.from).from;
      lines.add(start, start, line);
      return false;
    },
  });
  return lines.finish();
}

/* Sizes level 1 and level 2 headings as headingLineDecorations() does. The
   editor adds it with markdownEditorTheme, and leaves it out under live
   preview, which sizes every heading level itself. */
export const headingLines = /*@__PURE__*/ ViewPlugin.fromClass(class {
  decorations: DecorationSet;

  constructor(view: EditorView) {
    this.decorations = headingLineDecorations(view);
  }

  update(update: ViewUpdate) {
    if (update.docChanged || update.viewportChanged || syntaxTree(update.startState) !== syntaxTree(update.state)) {
      this.decorations = headingLineDecorations(update.view);
    }
  }
}, { decorations: plugin => plugin.decorations });

export const markdownEditorTheme: Extension = [
  editorTheme,
  /*@__PURE__*/ syntaxHighlighting(markdownHighlightStyle),
];

/* lang-markdown tags inline code's backticks as marks, like a heading's `#`.
   The board draws them in the code's color, so a backtick inside inline code
   takes the code's tag instead; a code fence's backticks stay marks. Give it
   to markdown()'s `extensions`. */
export const markdownEditorStyleTags = {
  props: [/*@__PURE__*/ styleTags({ 'InlineCode/CodeMark': tags.monospace })],
};
