import {
  forwardRef, useCallback, useEffect, useId, useImperativeHandle, useLayoutEffect, useRef, useState, type ForwardedRef,
} from 'react';
import { createPortal } from 'react-dom';
import { history, historyKeymap, indentMore, isolateHistory, standardKeymap } from '@codemirror/commands';
import { html } from '@codemirror/lang-html';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { getIndentUnit, Language, LanguageSupport } from '@codemirror/language';
import {
  Compartment, EditorSelection, EditorState, Prec, Transaction, type ChangeSpec, type Extension, type StateCommand,
  type Text, type TransactionSpec,
} from '@codemirror/state';
import { drawSelection, EditorView, keymap, showPanel, type KeyBinding } from '@codemirror/view';
import { TreeFragment, type Input, type Parser, type PartialParse } from '@lezer/common';

import {
  compositionWait, dispatchJoin, joinedText, joinsVersion, paragraphAfterJoined, withJoinedWords, type EditorJoin,
} from './editorJoin';
import { readingPlace, restoreReadingPlace, type ReadingPlace } from './editorReadingPlace';
import MarkdownToolbar from './MarkdownToolbar';
import {
  continueMarkdownBlock, FORMAT_COMMANDS, FORMAT_KEYS, isWebAddress, linkSelectionTo, nestListItems, selectionInCode,
  unnestListItems, type MarkdownFormat,
} from './markdownCommands';
import { htmlToMarkdown } from './htmlToMarkdown';
import { flashLine, lineMarker } from './markdownEditorFlash';
import { specialCharPlaceholders } from './markdownEditorSpecialChars';
import { headingLines, markdownEditorStyleTags, markdownEditorTheme } from './markdownEditorTheme';
import {
  frontmatterExtent, FRONTMATTER_OPEN, LONE_SURROGATES, normalizeLineBreaks, wellFormed, type EditorText, type LineSeparator,
} from './markdownEditorText';
import { createWidgetHost, WidgetPortals, type LivePreview, type PreviewExtensions, type PreviewLinks } from './livePreview/widgetHost';

/* One Markdown editor for text the user owns, such as a Library page. The
   file's text is the document, and the editor changes only what the user
   types, so a one-word edit is a one-word diff:

   - Lines split and join on the file's own line break, and the text is read
     with sliceDoc(), which joins with that break; doc.toString() would join
     with line feeds. Pasted and dropped text takes that break too.
   - lang-markdown's own edits are off: its Enter that continues and
     renumbers lists, its Backspace that removes list marks, a pasted URL
     turned into a link, and HTML tags that close or complete themselves.
   - The keymap is CodeMirror's standard one with undo, redo and Tab to
     indent, with its own Enter and Shift-Tab: CodeMirror's take every
     whitespace character, a stray carriage return among them, as indent to
     rebuild. Enter adds one line break and copies the spaces and tabs that
     start the line, or clears a line that holds only spaces and tabs, and
     Shift-Tab removes one tab or one indent of spaces.
     The keymap leaves Cmd-[ and Cmd-] to the window's Back and Forward, and
     binds no letter on its own, so a Factory shortcut never fires while the
     user types. Escape, then Tab, moves focus out, which `hint` tells a
     screen reader.
   - A control character or invisible mark inside a line, such as a stray
     carriage return in a file that breaks lines with line feeds, or a U+FEFF
     after the first character, draws as a placeholder that its title and
     aria-label name in the words of `phrases`. It stays in the text, so a
     save keeps it, and deleting it takes a keypress on a mark the user can
     see. The file's leading byte order mark never enters the document:
     splitFileText keeps it as a flag. In a file that breaks lines with line
     feeds, a CRLF line's carriage return ends its editor line: text typed,
     pasted or dropped at that line's end goes before it, a deletion of the
     line break after it takes it too, and Ctrl-T that would part it from
     its line feed, on either side of the pair, changes nothing, so the pair
     stays whole or goes whole. Enter there keeps the pair on the line.
   - The text holds no lone surrogate: one in the opening text, in
     replaceText's text or left by an edit or a join becomes U+FFFD.
   - join() merges another writer's version into the open text and is no act
     of the user's: the undo history, the selection and the row on screen
     stay with the user's text, and `onChange` tells it from an edit. An undo
     that takes out the text around words it put in takes them along. Where it
     put text right above the caret's blank line, or on it, the text that the
     user enters next takes a blank line along, so it is a paragraph of its own.
   - Spellcheck is on, since Library pages are prose.
   - drawSelection draws the board's 2px caret, which a native caret can't.
   - A toolbar above the text formats the selection, as do Cmd-B, Cmd-I,
     Cmd-E and Cmd-K (Ctrl off macOS). Enter continues a list or a quote, and
     Tab and Shift-Tab nest a list item. A paste of a web page's formatting
     arrives as Markdown, and a pasted address over selected words links
     them. markdownCommands holds each edit, and each keeps the exact-text
     rule above. A read-only editor shows no toolbar and runs none of them.
   - Live preview, with `livePreview`, only draws: it hides marks, sizes
     lines and draws blocks as widgets with CodeMirror's decorations, and it
     never changes the text. A click on a widget moves the caret into the
     widget's source. A caret that code puts down, such as initialLine's,
     revealLine's or replaceText's, moves past each closed block that holds
     it, its edges included: to the start of the line after the block, or
     to the block's end when the block ends the text, and on past each
     closed block that starts there. Then a caret in or just after a
     heading's hidden closing `##` moves before it, a caret strictly inside
     any other hidden mark moves to the mark's end, and a caret before the
     hidden marks that start its line moves past them. A selection that
     code sets only keeps its ends out of closed blocks, and a click before
     the hidden marks that start a line moves past them (caretRules'
     caretFilter). Each move changes the selection only, so the text stays
     the file's text byte for byte, and a save writes what the file held
     plus what the user typed. */

export interface MarkdownEditorProps extends PreviewLinks {
  /* The text to open, without the file's byte order mark (splitFileText's
     `text`). Read when the editor mounts and again only when docKey changes. */
  initialText: string;
  /* The line break the editor joins lines with. Read with initialText, so a
     new separator takes a new docKey, or join(), which brings its own. */
  separator: LineSeparator;
  /* Names the open document. A new key opens initialText in a new view with
     an empty undo history. */
  docKey: string;
  /* The line to open at, counted from 1 on the separator: the caret starts
     at that line's start, and the line scrolls to the editor's top. A line
     before the first or past the last opens at that end. Read with
     initialText, so it applies again only when docKey changes. */
  initialLine?: number;
  initialPlace?: ReadingPlace;
  /* A link or a return to this page. A new visit can target the same place
     again. Scrolling here never moves the selection or takes focus. */
  navigationTarget?: { line?: number; top?: number; visit?: object };
  onScrollPosition?: (top: number) => void;
  /* Called with the whole text after each change, its lines joined with the
     separator. `cause` is 'join' when join() made the change, and 'edit' for
     any other, replaceText's included. A join that changes only the separator
     counts, since a save then writes other line breaks. */
  onChange: (text: string, cause: 'edit' | 'join') => void;
  /* Called on Cmd-S, or Ctrl-S off macOS. The browser never sees the key. */
  onSave: () => void;
  /* The text box's accessible name. */
  ariaLabel: string;
  /* A sentence a screen reader reads after the name, such as how to leave
     the editor by keyboard. */
  hint?: string;
  /* CodeMirror's own words, keyed by their English text: "Control character"
     and a character's name, such as "carriage return" (each name in
     markdownEditorSpecialChars' SPECIAL_CHARACTER_NAMES), name a
     placeholder, and "Selection deleted" is read aloud. */
  phrases?: Record<string, string>;
  /* Focus the editor once, when it mounts. */
  focusOnOpen?: boolean;
  readOnly?: boolean;
  /* Classes for the element that holds the editor. The editor fills its height. */
  className?: string;
  /* Reads a YAML frontmatter block that opens the text, from a first line
     of `---` to the next line of `---` or `...`, as plain text rather than
     Markdown, as in a skill's SKILL.md. Without it, the block's last line
     makes the lines above it a heading. A block that doesn't close, or that
     holds a line that isn't YAML, is plain text only up to that line
     (frontmatterBlock). Reparsed when this setting changes. */
  frontmatter?: boolean;
  /* Draws the text the way the Library's reader shows it: marks such as
     `**` and a heading's `#` hide away from the user's caret, lines take the
     reader's sizes, and a closed table, Mermaid diagram, image on its own
     line, Needs your word section, or frontmatter block with `frontmatter`,
     draws as a widget until the user moves the caret into it. It changes no
     character of the text. Off by default. Read with initialText. The
     caller passes `livePreview` from `./livePreview`, as LazyLivePreviewEditor
     does, so the widgets and what they draw with load only for an editor
     that shows them. */
  livePreview?: LivePreview;
  /* Show this live preview's underlying text, keeping the same document. */
  sourceMode?: boolean;
  /* More CodeMirror extensions for the view, after the editor's own, such as
     a paste handler of the caller's, which takes a paste before the editor's
     own handler only at a higher precedence. Read with initialText. */
  extensions?: readonly Extension[];
  /* Called with the lines the reading band spans, as the user reads: once
     the document opens, as the editor scrolls, and after the text, the
     document's height or the editor's size changes, at most once a frame. */
  onReadingBand?: (band: ReadingBand) => void;
}

/* The lines the editor's reading band spans, counted from 1: the top 30% of
   its view, as Read's outline reads the top 30% of its pane. `top` is the
   line at the view's top edge, and `end` the line at the band's lower edge. */
export interface ReadingBand {
  top: number;
  end: number;
}

export interface ReplaceTextOptions {
  /* Starts a new undo history after the replacement, so undo stops at the
     new text, as after a merge that moves the version the text builds on. */
  resetHistory?: boolean;
  place?: ReadingPlace;
}

export interface MarkdownEditorHandle {
  /* The whole text, its lines joined with the separator. */
  getText(): string;
  readingPlace(next: EditorText): ReadingPlace | undefined;
  /* Replaces the whole text in one change that one undo reverts, unless
     `resetHistory` starts a new history. The text keeps its own line breaks,
     as initialText does: the editor splits lines on the separator only, so a
     stray line break stays inside its line. */
  replaceText(text: string, options?: ReplaceTextOptions): void;
  /* The open document, or null before the view exists and after it closes. */
  document(): Text | null;
  /* Merges another writer's changes into the open text in one transaction
     outside the undo history, so the caret stays with its text and undo takes
     back only the user's edits. An undo or a redo that takes out the text on
     both sides of words that a join put inside a line, or all the text that
     such words replaced, takes the words along, and the one that brings the
     text back brings them back too. So it is with the line breaks and the list
     marks that a join split that text with. A line or a paragraph that a join
     added always stays. The caret's row, or the first row on screen when the
     caret is off screen, stays where it is. An editor that `display: none`
     hides has no row on screen to keep, so the caller waits until the editor
     shows. False when no view is open yet, and then nothing changes.

     Text that a join put right above the caret's blank line, or on it, gets a
     blank line after it with the text that the user enters next, unless the
     user has moved the caret or clicked since. That line is part of the user's
     edit and of its undo step. Text from an input method gets it once the
     input method has finished, as an edit of its own for `onChange`. */
  join(change: EditorJoin): boolean;
  /* Resolves once no input method is composing and what it composed is in
     document(), or when the editor closes. */
  settled(): Promise<void>;
  /* Puts the caret at the start of line `line`, counted from 1 on the
     separator, scrolls that line to the top of the editor's view, as
     initialLine does, and focuses the editor. */
  revealLine(line: number): void;
  focus(): void;
}

/* Every module-level call is marked pure, so a bundle that imports the ui
   barrel but never renders the editor drops this module and its languages. */
const markdownSupport = /*@__PURE__*/ markdown({
  base: markdownLanguage,
  addKeymap: false,
  completeHTMLTags: false,
  pasteURLAsLink: false,
  htmlTagLanguage: /*@__PURE__*/ html({ autoCloseTags: false, matchClosingTags: false }),
  extensions: markdownEditorStyleTags,
});

/* @lezer/markdown's MarkdownConfig, which lang-markdown takes but doesn't export. */
type MarkdownConfig = Exclude<NonNullable<NonNullable<Parameters<typeof markdown>[0]>['extensions']>, readonly unknown[]>;

/* @lezer/markdown's MarkdownParser, which lang-markdown uses but doesn't export. */
type MarkdownParser = Parameters<NonNullable<NonNullable<MarkdownConfig['parseBlock']>[number]['parse']>>[0]['parser'];

/* The text each parse reads. A block parser sees one line at a time, and
   where a frontmatter block ends depends on the lines after it. The
   frontmatter wrapper files each parse's input here, keyed by the parse it
   is handed, which must be the block context the block parser gets
   (withFrontmatter). */
const parseInputs = /*@__PURE__*/ new WeakMap<PartialParse, Input>();

/* How much of the input one read takes while looking for a line's end. */
const INPUT_CHUNK = 1024;

/* How far a read of the input's lines got: the end of the last line it
   read, before that line's line feed. */
interface InputReach {
  end: number;
}

/* The input's lines from its start, each read only when asked for, with
   `reach` kept at the end of the last line handed out. The parse's input
   joins lines with a line feed. */
function* inputLines(input: Input, reach: InputReach): Generator<string> {
  for (let start = 0; ;) {
    let line = '';
    let end = -1;
    for (let from = start; end < 0 && from < input.length; from += INPUT_CHUNK) {
      const chunk = input.read(from, Math.min(input.length, from + INPUT_CHUNK));
      const at = chunk.indexOf('\n');
      if (at >= 0) end = from + at;
      line += at >= 0 ? chunk.slice(0, at) : chunk;
    }
    reach.end = end < 0 ? input.length : end;
    yield line;
    if (end < 0) return;
    start = end + 1;
  }
}

/* The block parser of the `frontmatter` option: a line of `---` that is the
   text's first line opens a Frontmatter node, which takes no style and no
   inline parse, so its lines draw as plain text. frontmatterExtent decides
   where it ends. A closed block whose lines read as YAML ends on its
   closing `---` or `...` line. Any other block, such as one whose closing
   line the user deleted, ends after its YAML lines, so the page's Markdown
   below it parses as Markdown and doesn't vanish into the block. A block
   with no YAML key is no front matter, and its `---` is a rule. It parses
   before HorizontalRule, which would otherwise read the opening `---` as a
   rule. */
const frontmatterBlock: MarkdownConfig = {
  defineNodes: [{ name: 'Frontmatter', block: true }],
  wrap: (parse, input) => {
    parseInputs.set(parse, input);
    return parse;
  },
  parseBlock: [{
    name: 'Frontmatter',
    before: 'HorizontalRule',
    parse(cx, line) {
      if (cx.lineStart !== 0 || !FRONTMATTER_OPEN.test(line.text)) return false;
      const input = parseInputs.get(cx);
      const lines = input ? frontmatterExtent(inputLines(input, { end: 0 })).lines : 0;
      if (lines === 0) return false;
      let end = line.text.length;
      for (let read = 1; read < lines && cx.nextLine(); read += 1) end = cx.lineStart + line.text.length;
      cx.nextLine();
      cx.addElement(cx.elt('Frontmatter', 0, end));
      return true;
    },
  }],
};

/* The fragments of an old tree that a parse of `input` may reuse. Where
   a Frontmatter node ends depends on the lines frontmatterExtent reads,
   through the block's close or its first line that isn't YAML, and those
   can run past the node. lezer reuses a node whose own lines an edit
   leaves alone, so a close typed below an unclosed block would leave the
   old, shorter node in place. An edit can change the extent only at or
   before the end of the last line frontmatterExtent reads in the new
   text. The node starts at 0, the only node that does, and
   @lezer/markdown's FragmentCursor.moveTo takes a node at 0 only from a
   fragment that starts at 0. That fragment ends at the first edit, so when
   it ends by that line, its start moves to 1, marked open: the block
   parser derives the node again, and the parse after it still reuses each
   later block the fragment holds. A fragment that starts at 0 with an offset
   holds text that stood further down until an edit deleted everything above
   it. A `---` there was a rule, and it can open front matter now, so that
   fragment's start moves too. Every other fragment stays as it is.
   Dropping the fragment instead would make each keystroke parse the whole
   text again on a page whose block, unclosed or with no key, reads
   YAML-looking lines, such as list items and `#` headings, to the end. */
function frontmatterFragments(input: Input, fragments: readonly TreeFragment[]): readonly TreeFragment[] {
  const reach: InputReach = { end: 0 };
  frontmatterExtent(inputLines(input, reach));
  return fragments.flatMap((fragment) => {
    if (fragment.from > 0 || (fragment.offset === 0 && fragment.to > reach.end)) return [fragment];
    return fragment.to > 1 ? [new TreeFragment(1, fragment.to, fragment.tree, fragment.offset, true, fragment.openEnd)] : [];
  });
}

/* `inner`, handing each parse frontmatterFragments' fragments. The parser
   inherits from `inner`, the MarkdownParser markdown() configured, so
   lezer's own startParse() and parse() call this createParse() and every
   other method is `inner`'s. */
function withFrontmatterFragments(inner: Parser): Parser {
  const parser = Object.create(inner) as Parser;
  parser.createParse = (input, fragments, ranges) => inner.createParse(input, frontmatterFragments(input, fragments), ranges);
  return parser;
}

/* `base` with frontmatterBlock configured into its own parser. lezer
   applies a parser's own wrappers first and composes the wrappers of one
   configure call outside in, so frontmatterBlock passed in markdown()'s
   `extensions`, beside lang-markdown's code wrapper, would be handed the
   code wrapper's parse. Here its wrapper is handed the block context.
   lang-markdown's languages hold a MarkdownParser, as markdown() checks. */
function withFrontmatter(base: Language): Language {
  const parser = base.parser as MarkdownParser;
  return new Language(base.data, parser.configure(frontmatterBlock), [], base.name);
}

/* markdown() configures the base parser again with its own extensions, so
   the fragment check wraps the language it returns. */
function withFrontmatterReparse(support: LanguageSupport): LanguageSupport {
  const { language } = support;
  return new LanguageSupport(
    new Language(language.data, withFrontmatterFragments(language.parser), [], language.name), support.support,
  );
}

const markdownWithFrontmatter = /*@__PURE__*/ withFrontmatterReparse(/*@__PURE__*/ markdown({
  base: /*@__PURE__*/ withFrontmatter(markdownLanguage),
  addKeymap: false,
  completeHTMLTags: false,
  pasteURLAsLink: false,
  htmlTagLanguage: /*@__PURE__*/ html({ autoCloseTags: false, matchClosingTags: false }),
  extensions: markdownEditorStyleTags,
}));

const parserMode = /*@__PURE__*/ new Compartment();
const previewMode = /*@__PURE__*/ new Compartment();
const readOnlyMode = /*@__PURE__*/ new Compartment();
const accessibleName = /*@__PURE__*/ new Compartment();
const localPhrases = /*@__PURE__*/ new Compartment();
const undoHistory = /*@__PURE__*/ new Compartment();
const lineBreaks = /*@__PURE__*/ new Compartment();
const toolbarPanel = /*@__PURE__*/ new Compartment();

/* The start of the text's line `number`, counted from 1, with a number
   before the first line or past the last taken as that line. */
function lineStart(doc: Text, number: number): number {
  const clamped = Number.isFinite(number) ? Math.min(Math.max(1, Math.trunc(number)), doc.lines) : 1;
  return doc.line(clamped).from;
}

/* Puts the caret at the start of line `number`, as lineStart() takes it,
   and scrolls that line to the top of the view once the view measures. */
function caretToLine(view: EditorView, number: number) {
  const anchor = lineStart(view.state.doc, number);
  view.dispatch({ selection: { anchor }, effects: EditorView.scrollIntoView(anchor, { y: 'start' }) });
}

/* How far down the editor's view the reading band reaches. */
const READING_BAND_SHARE = 0.3;

/* The lines at the view's top edge and at the reading band's lower edge.
   lineBlockAtHeight() takes a height from the document's top. documentTop,
   the document's top on screen, moves up as the scroll area's scrollTop
   grows, so the view's top edge sits at the scroll area's top less
   documentTop. A height above the document or past its end reads as its
   first or last line. */
function readingBand(view: EditorView): ReadingBand {
  const scroller = view.scrollDOM;
  const top = scroller.getBoundingClientRect().top + scroller.clientTop - view.documentTop;
  const lineAt = (height: number) => view.state.doc.lineAt(view.lineBlockAtHeight(height).from).number;
  return { top: lineAt(top), end: lineAt(top + scroller.clientHeight * READING_BAND_SHARE) };
}

/* Enter and Shift-Enter. The selection becomes one line break, followed by
   the spaces and tabs that start the caret's line before the caret, so a
   nested list item's next line starts at its depth. A line that holds only
   spaces and tabs is cleared instead, and the new line starts empty, so
   Enter after Enter leaves blank lines with no trailing whitespace. Nothing
   else changes: whitespace after the caret stays, and so do a stray carriage
   return, a U+FEFF and a no-break space, and Enter between brackets adds one
   line. */
const insertLineBreak: StateCommand = ({ state, dispatch }) => {
  if (state.readOnly) return false;
  dispatch(state.update(state.changeByRange(range => {
    const line = state.doc.lineAt(range.from);
    if (range.to <= line.to && /^[ \t]+$/.test(line.text)) {
      return {
        changes: { from: line.from, to: line.to, insert: state.lineBreak },
        range: EditorSelection.cursor(line.from + 1),
      };
    }
    const indent = /^[ \t]*/.exec(line.text.slice(0, range.from - line.from))?.[0] ?? '';
    return {
      changes: { from: range.from, to: range.to, insert: state.lineBreak + indent },
      range: EditorSelection.cursor(range.from + 1 + indent.length),
    };
  }), { scrollIntoView: true, userEvent: 'input' }));
  return true;
};

/* What one Shift-Tab removes from the start of a line: its first tab, or up
   to `unit` spaces. */
function dedentWidth(text: string, unit: number): number {
  if (text.startsWith('\t')) return 1;
  let width = 0;
  while (width < unit && text[width] === ' ') width += 1;
  return width;
}

/* Shift-Tab. Each selected line loses one leading tab, or up to one indent
   unit of leading spaces, so Shift-Tab undoes what Tab added. The rest of the
   line stays as it was. */
const dedentLines: StateCommand = ({ state, dispatch }) => {
  if (state.readOnly) return false;
  const unit = getIndentUnit(state);
  let doneLine = 0;
  dispatch(state.update(state.changeByRange(range => {
    const changes: ChangeSpec[] = [];
    for (let pos = range.from; pos <= range.to;) {
      const line = state.doc.lineAt(pos);
      /* A selection that ends at a line's start leaves that line alone. */
      if (line.number > doneLine && (range.empty || range.to > line.from)) {
        const width = dedentWidth(line.text, unit);
        if (width > 0) changes.push({ from: line.from, to: line.from + width });
        doneLine = line.number;
      }
      pos = line.to + 1;
    }
    return { changes, range: range.map(state.changes(changes), 1) };
  }), { userEvent: 'delete.dedent' }));
  return true;
};

/* The character at `pos`, a line break read as a line feed, or '' outside the text. */
function charAt(doc: Text, pos: number): string {
  return pos >= 0 && pos < doc.length ? doc.sliceString(pos, pos + 1) : '';
}

/* Whether the text holds a carriage return at `pos` with no line feed right
   after it, which every reader of the file takes as a line break. */
function loneReturnAt(doc: Text, pos: number): boolean {
  return charAt(doc, pos) === '\r' && charAt(doc, pos + 1) !== '\n';
}

/* How many lone carriage returns start in [from, to) of the text. */
function loneReturnsIn(doc: Text, from: number, to: number): number {
  const text = doc.sliceString(from, Math.min(doc.length, to + 1));
  let count = 0;
  for (let at = text.indexOf('\r'); at !== -1 && at < to - from; at = text.indexOf('\r', at + 1)) {
    if (text[at + 1] !== '\n') count += 1;
  }
  return count;
}

/* In a file that breaks lines with line feeds, a CRLF line keeps its
   carriage return at the end of its editor line. The filter reads each
   edit's result, whatever its user event, so the return never ends up alone,
   where every reader of the file would take it as a line break:

   - Text that lands between the return and its line feed, typed, pasted or
     dropped, moves before the return. The return itself stays in place, so
     an undo takes the text alone. Text that starts with a line break, as
     Enter's does, stays after it: the line keeps its CRLF, and the new line
     starts after it.
   - A deletion or a replacement of the line feed after the return, by
     Delete, Backspace, Ctrl-K or a cut, takes the return too.
   - A move that would carry a CRLF's return away from its line feed, as
     Ctrl-T beside it does, changes nothing. So does Ctrl-T at the next
     line's start, which would carry the line feed away from its return. A
     drag carries no return: the clipboard input filter turns the dropped
     text's breaks into line feeds.

   Undo and redo bring back a text the editor held, and a change with no
   user event is the caller's own text, such as replaceText's merged page,
   which keeps its stray returns as given. */
function keepCrlfWhole(separator: LineSeparator): Extension {
  if (separator !== '\n') return [];
  return EditorState.transactionFilter.of((tr): TransactionSpec | readonly TransactionSpec[] => {
    if (!tr.docChanged || tr.annotation(Transaction.userEvent) === undefined || tr.isUserEvent('undo')
      || tr.isUserEvent('redo')) return tr;
    const start = tr.startState.doc;
    const end = tr.newDoc;
    /* Lone returns the edit's inserted text adds, less the ones its deleted text held. */
    let carriedReturns = 0;
    /* Ctrl-T swapped a CRLF's line feed with the next line's first character. */
    let movedLineFeed = false;
    /* Repairs on the edit's result, in its positions. */
    const repairs: ChangeSpec[] = [];
    /* The inserted texts that move one character back, before their return. */
    const moved: { from: number; to: number }[] = [];
    tr.changes.iterChanges((fromA, toA, fromB, toB, inserted) => {
      carriedReturns += loneReturnsIn(end, fromB, toB) - loneReturnsIn(start, fromA, toA);
      /* The return just before the edit ended a CRLF line, and the edit left it alone. */
      if (charAt(start, fromA - 1) !== '\r' || charAt(start, fromA) !== '\n' || !loneReturnAt(end, fromB - 1)) return;
      if (tr.isUserEvent('move.character')) movedLineFeed = true;
      if (toA > fromA) {
        repairs.push({ from: fromB - 1, to: fromB });
      } else {
        repairs.push({ from: fromB - 1, insert: inserted }, { from: fromB, to: toB });
        moved.push({ from: fromB, to: toB });
      }
    });
    /* The edit carried a CRLF's return away from its line feed, or its line
       feed away from its return: nothing changes. */
    if (carriedReturns > 0 || movedLineFeed) return {};
    if (repairs.length === 0) return tr;
    /* A caret in the moved text, or at either end of it, goes along. */
    const placed = (pos: number) => (moved.some(({ from, to }) => pos >= from && pos <= to) ? pos - 1 : pos);
    const { anchor, head } = tr.newSelection.main;
    const selection = moved.length > 0 ? { anchor: placed(anchor), head: placed(head) } : undefined;
    return [tr, { changes: repairs, selection, sequential: true }];
  });
}

/* The text never holds a lone surrogate, such as the half of an emoji that a
   clipboard cut in two can paste: the Library refuses a body that holds one,
   so every save would fail. A change that leaves one, by typing, pasting,
   dropping or deleting beside its other half, swaps it for U+FFFD in the
   same transaction. The swap keeps the text's length, so the selection
   stays where the change put it. */
const keepWellFormed = /*@__PURE__*/ EditorState.transactionFilter.of(tr => {
  if (!tr.docChanged) return tr;
  const doc = tr.newDoc;
  const lone = new Set<number>();
  tr.changes.iterChangedRanges((_fromA, _toA, fromB, toB) => {
    /* A surrogate just outside the change may have lost its other half, and
       each one checked needs its neighbors in the slice. */
    const from = Math.max(0, fromB - 2);
    const text = doc.sliceString(from, Math.min(doc.length, toB + 2));
    for (const found of text.matchAll(LONE_SURROGATES)) {
      const pos = from + found.index;
      if (pos >= fromB - 1 && pos <= toB) lone.add(pos);
    }
  });
  if (lone.size === 0) return tr;
  const repairs = [...lone].map((pos): ChangeSpec => ({ from: pos, to: pos + 1, insert: '\uFFFD' }));
  return [tr, { changes: repairs, sequential: true }];
});

/* Cmd-B, Cmd-I, Cmd-E and Cmd-K, or Ctrl off macOS. Each key that reaches
   the editor stays the editor's even when its command changes nothing, so
   the browser's own bold never runs from the text. The Factory's window
   handler reads the keys first, and it leaves them to an editable editor
   alone (factoryEditorOwnsFormatKey). */
const formatKeys: readonly KeyBinding[] = (Object.entries(FORMAT_KEYS) as [MarkdownFormat, string][])
  .map(([format, letter]) => ({ key: `Mod-${letter}`, run: FORMAT_COMMANDS[format], preventDefault: true }));

/* A paste of one web address over selected words links them. A paste that
   carries a web page's, a doc's or an email's formatting arrives as
   Markdown with the file's line break; htmlToMarkdown parses the HTML in a
   document that never joins the page, so nothing in it loads or runs. Text
   with no formatting, a copy from a code editor, any paste into code, and
   any other paste of one web address go in as plain text through
   CodeMirror's own handler. */
function pasteAsMarkdown(separator: LineSeparator): Extension {
  return EditorView.domEventHandlers({
    paste(event, view) {
      const data = event.clipboardData;
      if (!data || view.state.readOnly || selectionInCode(view.state)) return false;
      const plain = data.getData('text/plain');
      const linked = linkSelectionTo(view.state, plain);
      if (!linked && isWebAddress(plain.trim())) return false;
      const html = data.getData('text/html');
      const fromCodeEditor = data.types ? Array.from(data.types).includes('vscode-editor-data') : false;
      const markdown = linked || !html || fromCodeEditor ? null : htmlToMarkdown(html, separator);
      if (!linked && markdown === null) return false;
      event.preventDefault();
      view.dispatch(linked ?? { ...view.state.replaceSelection(markdown ?? ''), scrollIntoView: true, userEvent: 'input.paste' });
      return true;
    },
  });
}

/* Everything that depends on the line break the text joins its lines with.
   It sits in one compartment, so a join can bring another line break and
   keep the document, the caret and the undo history. */
function lineBreakRules(separator: LineSeparator): Extension {
  return [
    EditorState.lineSeparator.of(separator),
    EditorView.clipboardInputFilter.of(text => normalizeLineBreaks(text, separator)),
    pasteAsMarkdown(separator),
    keepCrlfWhole(separator),
  ];
}

interface EditorEvents {
  changed: MarkdownEditorProps['onChange'];
  save(): void;
  /* The text, the document's height or the editor's size changed. */
  geometryChanged(): void;
}

/* CodeMirror's phrases, and the placeholders that name characters with
   them. CodeMirror redraws the whole view when its phrases change, so every
   placeholder draws again in the new words. */
function localWords(phrases: Record<string, string> | undefined): Extension {
  return phrases ? [EditorState.phrases.of(phrases), specialCharPlaceholders(phrases)] : specialCharPlaceholders();
}

/* `preview` holds a live preview's extensions and is absent for the plain editor. */
function editorExtensions(
  separator: LineSeparator, phrases: Record<string, string> | undefined, events: EditorEvents,
  extensions: readonly Extension[], frontmatter: boolean, preview: PreviewExtensions | undefined, sourceMode: boolean,
): Extension {
  return [
    parserMode.of(frontmatter ? markdownWithFrontmatter : markdownSupport),
    lineMarker,
    undoHistory.of(history()),
    joinedText,
    paragraphAfterJoined,
    Prec.highest(keymap.of([{
      key: 'Mod-s',
      preventDefault: true,
      run: () => {
        events.save();
        return true;
      },
    }])),
    keymap.of([
      ...formatKeys,
      { key: 'Enter', run: target => continueMarkdownBlock(target) || insertLineBreak(target), shift: insertLineBreak },
      {
        key: 'Tab',
        run: target => nestListItems(target) || indentMore(target),
        shift: target => unnestListItems(target) || dedentLines(target),
      },
      ...standardKeymap.filter(binding => binding.key !== 'Enter'),
      ...historyKeymap,
    ]),
    EditorView.lineWrapping,
    EditorView.contentAttributes.of({ spellcheck: 'true' }),
    /* Transaction filters run last to first, so keepWellFormed sees the
       change keepCrlfWhole, one of the lineBreakRules, leaves. */
    keepWellFormed,
    lineBreaks.of(lineBreakRules(separator)),
    compositionWait,
    localPhrases.of(localWords(phrases)),
    drawSelection(),
    /* CodeMirror mounts an earlier extension's styles after a later one's,
       so live preview's theme comes before the editor's own and wins where
       both set one property with one specificity. Live preview sizes every
       heading level itself, so the plain editor's heading sizes stay out. */
    preview?.base ?? [],
    previewMode.of(preview && !sourceMode ? preview.drawing : headingLines),
    markdownEditorTheme,
    readOnlyMode.of([]),
    toolbarPanel.of([]),
    accessibleName.of([]),
    EditorView.updateListener.of(update => {
      if (update.docChanged || update.startState.lineBreak !== update.state.lineBreak) {
        events.changed(update.state.sliceDoc(), update.transactions.some(tr => tr.annotation(joinsVersion)) ? 'join' : 'edit');
      }
      if (update.geometryChanged) events.geometryChanged();
    }),
    extensions,
  ];
}

interface MarkdownEditorBodyProps extends Omit<MarkdownEditorProps, 'docKey'> {
  handle: ForwardedRef<MarkdownEditorHandle>;
}

/* Starts the view's undo history over: the history leaves the state, which
   drops every step, and comes back empty. */
function resetUndoHistory(view: EditorView) {
  view.dispatch({ effects: undoHistory.reconfigure([]) });
  view.dispatch({ effects: undoHistory.reconfigure(history()) });
}

function MarkdownEditorBody({
  handle, initialText, separator, initialLine, initialPlace, onChange, onSave, ariaLabel, hint, phrases, focusOnOpen = false,
  readOnly = false, className, extensions = [], onReadingBand, frontmatter = false, livePreview,
  sourceMode = false, readerPageId, onLibraryLink, navigationTarget, onScrollPosition,
}: MarkdownEditorBodyProps) {
  const hintId = useId();
  const parentRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const stopFollowing = useRef<(() => void) | undefined>(undefined);
  /* What this body opened with. MarkdownEditor keys its body by docKey, so a
     new document mounts a new body, which reads these again. The view opens
     with its phrases: a change of phrases redraws the whole view, which
     would drop the scroll to initialLine on its way. */
  const [opened] = useState(() => ({
    text: wellFormed(initialText), separator, initialLine, initialPlace, focusOnOpen, phrases, extensions, frontmatter, livePreview, readerPageId, sourceMode,
  }));
  /* The text while no view holds it: the opening text before the view
     mounts, which replaceText() may change, so the view opens on it, and the
     last text after the view closes. */
  const detachedTextRef = useRef(opened.text);
  /* The toolbar's element, which CodeMirror holds as a top panel inside the
     editor's border while the editor is editable. */
  const [toolbarElement] = useState(() => {
    const element = document.createElement('div');
    element.className = 'cm-markdown-toolbar-panel';
    return element;
  });
  /* Live preview reads as the page does, with no bar over it: the page puts
     its formats at the selection. */
  const hasToolbar = !readOnly && !opened.livePreview;
  /* The store live preview's widgets render their content through, which
     WidgetPortals renders inside this component, so the contexts around the
     editor reach every widget. */
  const [widgets] = useState(createWidgetHost);
  /* The view reads the newest callbacks here, so a new one never rebuilds it. */
  const callbacksRef = useRef({ onChange, onSave, onReadingBand, onLibraryLink, onScrollPosition });
  /* The phrases the view holds, which join() hands it again. Other ones would
     redraw the whole view, and CodeMirror then calls no update listener, so
     onChange would miss the join. */
  const phrasesRef = useRef(opened.phrases);
  const previewRef = useRef<PreviewExtensions | undefined>(undefined);
  useLayoutEffect(() => {
    callbacksRef.current = { onChange, onSave, onReadingBand, onLibraryLink, onScrollPosition };
  });

  useEffect(() => {
    const parent = parentRef.current;
    if (!parent) return;
    /* The reading band goes out in the next frame, once the view has laid
       out what changed, and a frame that many scroll events or changes ask
       for reports once. */
    let frame = 0;
    const reportReadingBand = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        callbacksRef.current.onReadingBand?.(readingBand(view));
      });
    };
    const preview = opened.livePreview?.(widgets, {
      readerPageId: opened.readerPageId,
      onLibraryLink: callbacksRef.current.onLibraryLink ? href => callbacksRef.current.onLibraryLink?.(href) : undefined,
    });
    previewRef.current = preview;
    const view = new EditorView({
      parent,
      state: EditorState.create({
        doc: detachedTextRef.current,
        extensions: editorExtensions(opened.separator, opened.phrases, {
          changed: (text, cause) => callbacksRef.current.onChange(text, cause),
          save: () => callbacksRef.current.onSave(),
          geometryChanged: reportReadingBand,
        }, opened.extensions, opened.frontmatter, preview, opened.sourceMode),
      }),
      /* An undo and a redo always come alone. */
      dispatchTransactions: (transactions, target) => target.update(transactions.map(withJoinedWords)),
    });
    viewRef.current = view;
    if (opened.initialLine !== undefined) caretToLine(view, opened.initialLine);
    /* A view opens with its caret at 0, which no transaction set, so live
       preview's filter never saw it: one that sits in a closed block, such
       as the Properties block that opens a page, moves out of it now. */
    else if (opened.livePreview) view.dispatch({ selection: view.state.selection });
    if (opened.focusOnOpen) view.focus();
    const onScroll = () => {
      callbacksRef.current.onScrollPosition?.(view.scrollDOM.scrollTop);
      reportReadingBand();
    };
    view.scrollDOM.addEventListener('scroll', onScroll, { passive: true });
    reportReadingBand();
    return () => {
      stopFollowing.current?.();
      cancelAnimationFrame(frame);
      view.scrollDOM.removeEventListener('scroll', onScroll);
      detachedTextRef.current = view.state.sliceDoc();
      viewRef.current = null;
      view.destroy();
    };
  }, [opened, widgets]);

  // A followed version can add or remove a YAML header without changing the document key.
  useEffect(() => {
    const view = viewRef.current;
    const parser = frontmatter ? markdownWithFrontmatter : markdownSupport;
    if (view && parserMode.get(view.state) !== parser) view.dispatch({ effects: parserMode.reconfigure(parser) });
  }, [frontmatter]);

  /* Reconfigure drawing alone. A remount or a text replacement would
     discard the user's selection and history, or count as a change. */
  useEffect(() => {
    const view = viewRef.current;
    const preview = previewRef.current;
    if (!view || !preview) return;
    const drawing = sourceMode ? headingLines : preview.drawing;
    if (previewMode.get(view.state) !== drawing) {
      view.dispatch({ effects: [previewMode.reconfigure(drawing), view.scrollSnapshot()] });
    }
  }, [sourceMode]);

  const { line, top, visit } = navigationTarget ?? {};
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    stopFollowing.current?.();
    if (opened.initialPlace && opened.initialPlace === initialPlace) {
      stopFollowing.current = restoreReadingPlace(view, opened.initialPlace);
      return;
    }
    if (line !== undefined) {
      view.dispatch({ effects: [
        EditorView.scrollIntoView(lineStart(view.state.doc, line), { y: 'start' }), flashLine.of(line),
      ] });
      const clear = () => { if (viewRef.current === view) view.dispatch({ effects: flashLine.of(null) }); };
      const timer = setTimeout(clear, 2000);
      return () => { clearTimeout(timer); clear(); };
    } else if (top !== undefined) {
      let cancelled = false;
      view.requestMeasure({
        key: view.scrollDOM,
        read: () => top,
        write: offset => { if (!cancelled) view.scrollDOM.scrollTop = offset; },
      });
      return () => { cancelled = true; };
    }
  }, [line, top, visit, initialPlace, opened]);

  /* Declared after the view's effect, so each one fills its compartment right
     after the view is built, and again whenever its prop changes, keeping the
     text and the undo history. */
  useEffect(() => {
    viewRef.current?.dispatch({
      effects: [
        readOnlyMode.reconfigure([EditorState.readOnly.of(readOnly), EditorView.editable.of(!readOnly)]),
        toolbarPanel.reconfigure(hasToolbar ? showPanel.of(() => ({ dom: toolbarElement, top: true })) : []),
      ],
    });
  }, [readOnly, hasToolbar, toolbarElement]);
  useEffect(() => {
    viewRef.current?.dispatch({
      effects: accessibleName.reconfigure(EditorView.contentAttributes.of({
        'aria-label': ariaLabel, ...(hint ? { 'aria-describedby': hintId } : {}),
      })),
    });
  }, [ariaLabel, hint, hintId]);
  /* The view opened with the first render's phrases, which CodeMirror finds
     equal, so the view redraws only when they change. */
  useEffect(() => {
    phrasesRef.current = phrases;
    viewRef.current?.dispatch({ effects: localPhrases.reconfigure(localWords(phrases)) });
  }, [phrases]);

  useImperativeHandle(handle, () => ({
    getText: () => viewRef.current?.state.sliceDoc() ?? detachedTextRef.current,
    readingPlace: next => viewRef.current ? readingPlace(viewRef.current, next) : undefined,
    replaceText: (text: string, options?: ReplaceTextOptions) => {
      const view = viewRef.current;
      /* The handle exists from the layout phase, and the view only once its
         effect runs, so a text replaced between them is the one it opens,
         with a new history. */
      if (!view) {
        detachedTextRef.current = wellFormed(text);
        return;
      }
      const insert = view.state.toText(wellFormed(text));
      const { anchor, head } = view.state.selection.main;
      const snapshot = view.scrollSnapshot();
      view.dispatch({
        changes: { from: 0, to: view.state.doc.length, insert },
        /* A newer version can be shorter. Keep both ends and the direction
           of the selection as far as the new text allows. */
        selection: { anchor: Math.min(anchor, insert.length), head: Math.min(head, insert.length) },
        /* So does the scroll place. The change maps every position to the
           start, which would scroll the view to the first line. A row past
           the new text's end gives way to that end, since CodeMirror throws
           on a snapshot of it. */
        effects: snapshot.value.range.head <= insert.length ? snapshot : EditorView.scrollIntoView(insert.length),
        /* Typing just before or after stays a separate undo step. */
        annotations: isolateHistory.of('full'),
      });
      if (options?.resetHistory) resetUndoHistory(view);
      stopFollowing.current?.();
      if (options?.place) stopFollowing.current = restoreReadingPlace(view, options.place);
    },
    document: () => viewRef.current?.state.doc ?? null,
    join: ({ changes, separator, effects = [] }: EditorJoin) => {
      const view = viewRef.current;
      if (!view) return false;
      dispatchJoin(view, changes, [
        lineBreaks.reconfigure(lineBreakRules(separator)),
        /* CodeMirror leaves its special character placeholders where they are
           when every change lies outside the text it draws, so one would
           cover another character, or a line break, which throws. A new
           configuration makes it find those characters again, and with the
           same phrases it redraws no line. */
        localPhrases.reconfigure(localWords(phrasesRef.current)),
        ...effects,
      ]);
      return true;
    },
    settled: () => viewRef.current?.plugin(compositionWait)?.settled() ?? Promise.resolve(),
    revealLine: (line: number) => {
      stopFollowing.current?.();
      const view = viewRef.current;
      if (!view) return;
      caretToLine(view, line);
      view.focus();
    },
    focus: () => viewRef.current?.focus(),
  }), []);

  const runFormat = useCallback((format: MarkdownFormat) => {
    const view = viewRef.current;
    if (!view) return;
    FORMAT_COMMANDS[format](view);
    view.focus();
  }, []);

  return <>
    <div ref={parentRef} className={className} />
    {hasToolbar && createPortal(<MarkdownToolbar onFormat={runFormat} />, toolbarElement)}
    {opened.livePreview && <WidgetPortals host={widgets} />}
    {hint && <span id={hintId} hidden>{hint}</span>}
  </>;
}

/* The editor. A new docKey mounts a new body, so the view, its text and its
   undo history start over from initialText. */
const MarkdownEditor = /*@__PURE__*/ forwardRef<MarkdownEditorHandle, MarkdownEditorProps>(function MarkdownEditor(
  { docKey, ...props }, ref,
) {
  return <MarkdownEditorBody key={docKey} handle={ref} {...props} />;
});

export default MarkdownEditor;
