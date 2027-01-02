import { syntaxTree } from '@codemirror/language';
import { StateField, type EditorState, type Extension, type Range, type Transaction } from '@codemirror/state';
import { Decoration, type DecorationSet, type WidgetType } from '@codemirror/view';

import { parseProjectFileHref, readerLinkKind } from '../markdownReader';
import { caretDecorations, rangesTouch, userCaret, type CaretRange } from './caretSpan';
import { referenceUrl } from './linkDefinitions';
import { mathRanges } from './mathSpans';
import { previewLinks } from './widgetHost';
import { BulletWidget, CheckboxWidget, InlineImageWidget, ProjectFileWidget, readerSource } from './widgets';

/* Live preview's inline drawing: the marks the reader never shows hide, and
   a bullet, a task's box and an inline image draw as widgets. A span shows
   its marks again while the user's caret touches it (caretSpan.ts), and a
   heading's, a quote's or a list item's marks while the caret is on its
   line. Every range here is a decoration over the text, inside one line,
   and never holds a line break or a carriage return, so CodeMirror can draw
   it from a ViewPlugin and the text stays the file's. Math keeps every
   character, since a backslash or a star there belongs to the formula. */

type Tree = ReturnType<typeof syntaxTree>;
type TreeNode = Tree['topNode'];

/* What can open, close or fence math, or make code that holds none
   (mathSpans.ts): a dollar, a backslash, a backtick or a tilde. */
const MATH_SIGNS = /[$\\`~]/;
/* A line that ends a paragraph, and so any inline math in it (mathSpans.ts' PARAGRAPH_BREAK). */
const PARAGRAPH_BREAK_LINE = /^[ \t>]*$/;

/* Whether a change leaves every math span where it was, give or take the
   change's own shift: it adds and removes no line break, no line it touches
   holds a MATH_SIGNS character before or after the change, and no such line
   starts or stops ending a paragraph. */
function keepsMath(tr: Transaction): boolean {
  let keeps = true;
  tr.changes.iterChanges((fromA, toA, fromB, _toB, inserted) => {
    if (!keeps) return;
    const before = tr.startState.doc.lineAt(fromA).text;
    const after = tr.newDoc.lineAt(fromB).text;
    keeps = inserted.lines === 1 && toA <= tr.startState.doc.lineAt(fromA).to
      && !MATH_SIGNS.test(before) && !MATH_SIGNS.test(after)
      && PARAGRAPH_BREAK_LINE.test(before) === PARAGRAPH_BREAK_LINE.test(after);
  });
  return keeps;
}

/* The text's math spans (mathRanges), mapped through a change that leaves
   them where they were and read again after any other, so typing in a
   paragraph of a long page doesn't read the whole text on every key. */
export const mathSpans = /*@__PURE__*/ StateField.define<readonly CaretRange[]>({
  create: state => mathRanges(state, 0, state.doc.length),
  update(spans, tr) {
    if (!tr.docChanged) return spans;
    if (!keepsMath(tr)) return mathRanges(tr.state, 0, tr.state.doc.length);
    return spans.map(span => ({ from: tr.changes.mapPos(span.from, 1), to: tr.changes.mapPos(span.to, 1) }));
  },
});

/* The math spans that meet [from, to], from the field, or read from the
   text in a state without it. */
export function mathIn(state: EditorState, from: number, to: number): readonly CaretRange[] {
  const spans = state.field(mathSpans, false);
  return spans === undefined ? mathRanges(state, from, to) : spans.filter(span => span.from <= to && span.to >= from);
}

/* Blocks drawn as written: code, HTML, comments, link definitions and front
   matter, and the blocks live preview draws as a widget (blocks.ts), which
   show their source as typed once the caret opens them. */
const AS_WRITTEN: ReadonlySet<string> = /*@__PURE__*/ new Set([
  'FencedCode', 'CodeBlock', 'HTMLBlock', 'CommentBlock', 'ProcessingInstructionBlock', 'LinkReference',
  'Frontmatter', 'Table', 'HTMLTag', 'Comment', 'ProcessingInstruction',
]);

const ATX_HEADINGS: ReadonlySet<string> = /*@__PURE__*/ new Set([
  'ATXHeading1', 'ATXHeading2', 'ATXHeading3', 'ATXHeading4', 'ATXHeading5', 'ATXHeading6',
]);

/* The span each kind of inline mark belongs to. */
const MARK_SPANS: ReadonlyMap<string, ReadonlySet<string>> = /*@__PURE__*/ new Map([
  ['EmphasisMark', new Set(['Emphasis', 'StrongEmphasis'])],
  ['StrikethroughMark', new Set(['Strikethrough'])],
  /* A code fence's backticks are CodeMarks too, and stay. */
  ['CodeMark', new Set(['InlineCode'])],
]);

const hidden = /*@__PURE__*/ Decoration.replace({});
/* A mark that stays, drawn dim: a setext heading's underline and a reference link's label. */
const dimMark = /*@__PURE__*/ Decoration.mark({ class: 'cm-lp-mark' });
const strikeMark = /*@__PURE__*/ Decoration.mark({ class: 'cm-lp-strike' });
const inlineCodeMark = /*@__PURE__*/ Decoration.mark({ class: 'cm-lp-inline-code' });

function isBlank(char: string): boolean {
  return char === ' ' || char === '\t';
}

/* Collects one visible range's decorations. */
class InlineBuilder {
  readonly ranges: Range<Decoration>[] = [];
  private readonly seen = new Set<string>();
  private readonly linkedImages = new Set<number>();
  private math: readonly CaretRange[] = [];

  /* `caret` is where the user's caret sits, or null while code put it, and
     `tree` the parse to read. */
  constructor(
    private readonly state: EditorState, private readonly caret: readonly CaretRange[] | null, private readonly tree: Tree,
  ) {}

  build(from: number, to: number): void {
    this.math = mathIn(this.state, from, to);
    this.tree.iterate({
      from,
      to,
      enter: ref => {
        if (AS_WRITTEN.has(ref.name)) return false;
        if (ATX_HEADINGS.has(ref.name)) this.atxHeading(ref.node);
        else if (MARK_SPANS.has(ref.name)) this.spanMark(ref.node);
        switch (ref.name) {
          case 'SetextHeading1':
          case 'SetextHeading2':
            this.setextHeading(ref.node);
            break;
          case 'QuoteMark':
            this.quoteMark(ref.node);
            break;
          case 'ListMark':
            this.listMark(ref.node);
            break;
          case 'TaskMarker':
            this.taskMarker(ref.node);
            break;
          case 'Escape':
            this.escape(ref.node);
            break;
          case 'Strikethrough':
            this.mark(ref.from, ref.to, strikeMark, 'strike');
            break;
          case 'InlineCode':
            this.mark(ref.from, ref.to, inlineCodeMark, 'code');
            break;
          case 'Link':
            if (this.link(ref.node)) return false;
            break;
          case 'URL':
            /* A bare GFM address. A link's own URL belongs to its label. */
            if (ref.node.parent?.name !== 'Link' && !this.touches(ref.from, ref.to)) this.address(ref.node);
            break;
          case 'Image':
            this.image(ref.node);
            return false;
          case 'Autolink':
            this.autolink(ref.node);
            return false;
        }
        return undefined;
      },
    });
  }

  private text(from: number, to: number): string {
    return this.state.sliceDoc(from, to);
  }

  /* Whether a replace may cover [from, to]: inside one line, with no
     carriage return in it, and clear of math. */
  private replaceable(from: number, to: number): boolean {
    if (from >= to || to > this.state.doc.lineAt(from).to) return false;
    if (this.text(from, to).includes('\r')) return false;
    return !this.math.some(range => range.from < to && range.to > from);
  }

  private add(from: number, to: number, decoration: Decoration, key: string): void {
    const id = `${key}:${from}:${to}`;
    if (this.seen.has(id)) return;
    this.seen.add(id);
    this.ranges.push(decoration.range(from, to));
  }

  /* Hides every range, or none of them when any can't be hidden, so a link
     never shows half its marks. */
  private hide(...spans: readonly CaretRange[]): void {
    if (!spans.every(span => this.replaceable(span.from, span.to))) return;
    for (const span of spans) this.add(span.from, span.to, hidden, 'hide');
  }

  private widget(from: number, to: number, widget: WidgetType): void {
    if (this.replaceable(from, to)) this.add(from, to, Decoration.replace({ widget }), 'widget');
  }

  /* Styles [from, to] one line at a time, as a span over a soft break would
     otherwise cross a line. */
  private mark(from: number, to: number, decoration: Decoration, key: string): void {
    for (let start = from; start < to;) {
      const line = this.state.doc.lineAt(start);
      const end = Math.min(line.to, to);
      if (end > start) this.add(start, end, decoration, key);
      start = line.to + 1;
    }
  }

  private touches(from: number, to: number): boolean {
    return rangesTouch(this.caret, from, to);
  }

  private caretOnLine(pos: number): boolean {
    const line = this.state.doc.lineAt(pos);
    return this.touches(line.from, line.to);
  }

  /* `# ` and the spaces after it, and a closing `##` with the spaces before it. */
  private atxHeading(heading: TreeNode): void {
    if (this.caretOnLine(heading.from)) return;
    const marks = heading.getChildren('HeaderMark');
    if (marks.length === 0 || marks[0].from !== heading.from) return;
    const opening = marks[0];
    let openEnd = opening.to;
    while (isBlank(this.text(openEnd, openEnd + 1))) openEnd++;
    this.hide({ from: opening.from, to: openEnd });
    const closing = marks.length > 1 ? marks[marks.length - 1] : null;
    if (!closing) return;
    let closeStart = closing.from;
    while (closeStart > openEnd && isBlank(this.text(closeStart - 1, closeStart))) closeStart--;
    this.hide({ from: Math.max(closeStart, openEnd), to: closing.to });
  }

  /* The underline stays, drawn dim: hiding it would leave an empty line, and
     removing that line would take a range over a line break. */
  private setextHeading(heading: TreeNode): void {
    const underline = heading.getChild('HeaderMark');
    if (underline) this.mark(underline.from, underline.to, dimMark, 'dim');
  }

  /* `>` and the one space after it; lineStyles draws the quote's bar. */
  private quoteMark(mark: TreeNode): void {
    if (this.caretOnLine(mark.from)) return;
    this.hide({ from: mark.from, to: isBlank(this.text(mark.to, mark.to + 1)) ? mark.to + 1 : mark.to });
  }

  /* A `-`, `*` or `+` draws as a bullet, and a numbered item keeps its
     number. A task item draws only its box, as the reader does, so its
     bullet hides with the space before the box. */
  private listMark(mark: TreeNode): void {
    if (mark.parent?.parent?.name !== 'BulletList' || this.caretOnLine(mark.from)) return;
    const next = mark.nextSibling;
    const marker = next?.name === 'Task' ? next.firstChild : null;
    if (marker?.name === 'TaskMarker') this.hide({ from: mark.from, to: marker.from });
    else this.widget(mark.from, mark.to, new BulletWidget());
  }

  /* `[ ]` or `[x]` draws as a disabled box; a click on it changes nothing. */
  private taskMarker(marker: TreeNode): void {
    if (this.caretOnLine(marker.from)) return;
    const state = this.text(marker.from + 1, marker.from + 2);
    this.widget(marker.from, marker.to, new CheckboxWidget(state === 'x' || state === 'X'));
  }

  private spanMark(mark: TreeNode): void {
    const span = mark.parent;
    if (!span || !MARK_SPANS.get(mark.name)?.has(span.name) || this.touches(span.from, span.to)) return;
    this.hide({ from: mark.from, to: mark.to });
  }

  /* The backslash of `\*` hides and the character it escapes stays. */
  private escape(escape: TreeNode): void {
    if (!this.touches(escape.from, escape.to)) this.hide({ from: escape.from, to: escape.from + 1 });
  }

  /* Keep the label as selectable text. Only a recognized address gets
     a link, and the destination never becomes a browser href. */
  private markLink(from: number, to: number, href: string, images: readonly TreeNode[] = []): void {
    const links = this.state.facet(previewLinks);
    const kind = readerLinkKind(href, links.readerPageId, images.length > 0);
    if (!kind || (kind === 'library' && !links.onLibraryLink)) return;
    // Math can be part of a link label. Only suppress links parsed inside a formula.
    if (this.math.some(span => span.from <= from && to <= span.to)) return;
    for (const image of images) this.linkedImages.add(image.from);
    this.mark(from, to, Decoration.mark({
      class: 'cm-lp-link',
      /* A mark with the exact extent of an image must wrap its widget. */
      inclusive: images.length > 0,
      attributes: { 'data-lp-href': href, role: 'link', tabindex: '0', title: href },
    }), 'link');
  }

  /* Only a file card replaces the whole link and stops drawing its
     children. A plain label can contain emphasis, code or an image. */
  private link(link: TreeNode): boolean {
    const marks = link.getChildren('LinkMark');
    if (marks.length < 2 || this.touches(link.from, link.to)) return false;
    const [open, close] = marks;
    const inline = marks.length > 2 && this.text(marks[2].from, marks[2].to) === '(';
    const label = link.getChild('LinkLabel');
    const url = inline ? marks[2].nextSibling : null;
    const written = inline
      ? url?.name === 'URL' && this.text(url.from, url.to)
      : referenceUrl(this.state, this.tree, label && label.to - label.from > 2
        ? this.text(label.from, label.to) : this.text(open.from, close.to));
    if (written) {
      const href = readerSource(written.startsWith('<') && written.endsWith('>') ? written.slice(1, -1) : written);
      if (parseProjectFileHref(href) && this.replaceable(link.from, link.to)) {
        this.widget(link.from, link.to, new ProjectFileWidget(href, this.text(open.to, close.from)));
        return true;
      }
      this.markLink(open.to, close.from, href, link.getChildren('Image'));
    }
    if (inline) {
      this.hide({ from: open.from, to: open.to }, { from: close.from, to: link.to });
    } else if (label && label.to - label.from > 2) {
      this.hide({ from: open.from, to: open.to }, { from: close.from, to: close.to });
      this.mark(label.from, label.to, dimMark, 'dim');
    }
    return false;
  }

  private address(url: TreeNode): void {
    const text = this.text(url.from, url.to);
    const href = text.startsWith('www.') ? 'http://' + text
      : text.includes('@') && !text.includes(':') ? 'mailto:' + text : text;
    this.markLink(url.from, url.to, readerSource(href));
  }

  /* `![alt](src "title")` draws the image. An image alone in its paragraph
     is a block (blocks.ts), and a reference image stays as written. */
  private image(image: TreeNode): void {
    const parent = image.parent;
    if (parent?.name === 'Paragraph' && parent.from === image.from && parent.to === image.to) return;
    if (this.touches(image.from, image.to)) return;
    const marks = image.getChildren('LinkMark');
    const url = image.getChild('URL');
    if (marks.length < 3 || !url || this.text(marks[2].from, marks[2].to) !== '(') return;
    const written = this.text(url.from, url.to);
    const src = written.startsWith('<') && written.endsWith('>') ? written.slice(1, -1) : written;
    const title = image.getChild('LinkTitle');
    this.widget(image.from, image.to, new InlineImageWidget(
      src, this.text(marks[0].to, marks[1].from), title ? this.text(title.from + 1, title.to - 1) : null,
      this.linkedImages.has(image.from),
    ));
  }

  /* `<https://…>` shows the address without its angle brackets. */
  private autolink(link: TreeNode): void {
    if (this.touches(link.from, link.to)) return;
    const url = link.getChild('URL');
    if (url) this.address(url);
    this.hide(...link.getChildren('LinkMark').map(mark => ({ from: mark.from, to: mark.to })));
  }
}

/* The inline decorations over `ranges`, from the state's syntax tree. Pure:
   tests build it over the whole text. */
export function buildInline(state: EditorState, ranges: readonly CaretRange[]): DecorationSet {
  const builder = new InlineBuilder(state, state.field(userCaret, false) ?? null, syntaxTree(state));
  for (const { from, to } of ranges) builder.build(from, to);
  return Decoration.set(builder.ranges, true);
}

/* A range buildInline hides, or draws a widget in place of. */
export interface ReplacedRange extends CaretRange {
  widget: boolean;
}

/* The ranges over [from, to] that buildInline would hide or draw a widget
   over with the user's caret at `caret`, or with none while code put the
   caret, read from `tree`, in text order: where a typed key would land in
   text that doesn't show. */
export function replacedRanges(
  state: EditorState, from: number, to: number, caret: readonly CaretRange[] | null, tree: Tree = syntaxTree(state),
): ReplacedRange[] {
  const builder = new InlineBuilder(state, caret, tree);
  builder.build(from, to);
  return builder.ranges.filter(range => range.value.point)
    .map(range => ({ from: range.from, to: range.to, widget: Boolean(range.value.spec.widget) }))
    .sort((a, b) => a.from - b.from);
}

export const inlineMarks: Extension = [mathSpans, caretDecorations(buildInline)];
