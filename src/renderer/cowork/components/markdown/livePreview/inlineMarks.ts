import { syntaxTree } from '@codemirror/language';
import type { EditorState, Range } from '@codemirror/state';
import { Decoration, type DecorationSet, type WidgetType } from '@codemirror/view';

import { caretDecorations, caretTouches, type CaretRange } from './caretSpan';
import { mathRanges } from './mathSpans';
import { BulletWidget, CheckboxWidget, InlineImageWidget } from './widgets';

/* Live preview's inline drawing: the marks the reader never shows hide, and
   a bullet, a task's box and an inline image draw as widgets. A span shows
   its marks again while the user's caret touches it (caretSpan.ts), and a
   heading's, a quote's or a list item's marks while the caret is on its
   line. Every range here is a decoration over the text, inside one line,
   and never holds a line break or a carriage return, so CodeMirror can draw
   it from a ViewPlugin and the text stays the file's. Math keeps every
   character, since a backslash or a star there belongs to the formula. */

type TreeNode = ReturnType<typeof syntaxTree>['topNode'];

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
  private math: readonly CaretRange[] = [];

  constructor(private readonly state: EditorState) {}

  build(from: number, to: number): void {
    this.math = mathRanges(this.state, from, to);
    syntaxTree(this.state).iterate({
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
            this.link(ref.node);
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

  private caretOnLine(pos: number): boolean {
    const line = this.state.doc.lineAt(pos);
    return caretTouches(this.state, line.from, line.to);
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
    if (!span || !MARK_SPANS.get(mark.name)?.has(span.name) || caretTouches(this.state, span.from, span.to)) return;
    this.hide({ from: mark.from, to: mark.to });
  }

  /* The backslash of `\*` hides and the character it escapes stays. */
  private escape(escape: TreeNode): void {
    if (!caretTouches(this.state, escape.from, escape.to)) this.hide({ from: escape.from, to: escape.from + 1 });
  }

  /* `[text](url "title")` shows its text: `[` hides, and so does one range
     from `]` to the link's end. `[text][ref]` hides its text's brackets and
     keeps the label, dim. A shortcut `[text]` keeps its brackets, since the
     reader shows them when no definition matches. */
  private link(link: TreeNode): void {
    const marks = link.getChildren('LinkMark');
    if (marks.length < 2 || caretTouches(this.state, link.from, link.to)) return;
    const [open, close] = marks;
    if (marks.length > 2 && this.text(marks[2].from, marks[2].to) === '(') {
      this.hide({ from: open.from, to: open.to }, { from: close.from, to: link.to });
      return;
    }
    const label = link.getChild('LinkLabel');
    if (!label || label.to - label.from <= 2) return;
    this.hide({ from: open.from, to: open.to }, { from: close.from, to: close.to });
    this.mark(label.from, label.to, dimMark, 'dim');
  }

  /* `![alt](src "title")` draws the image. An image alone in its paragraph
     is a block (blocks.ts), and a reference image stays as written. */
  private image(image: TreeNode): void {
    const parent = image.parent;
    if (parent?.name === 'Paragraph' && parent.from === image.from && parent.to === image.to) return;
    if (caretTouches(this.state, image.from, image.to)) return;
    const marks = image.getChildren('LinkMark');
    const url = image.getChild('URL');
    if (marks.length < 3 || !url || this.text(marks[2].from, marks[2].to) !== '(') return;
    const written = this.text(url.from, url.to);
    const src = written.startsWith('<') && written.endsWith('>') ? written.slice(1, -1) : written;
    const title = image.getChild('LinkTitle');
    this.widget(image.from, image.to, new InlineImageWidget(
      src, this.text(marks[0].to, marks[1].from), title ? this.text(title.from + 1, title.to - 1) : null,
    ));
  }

  /* `<https://…>` shows the address without its angle brackets. */
  private autolink(link: TreeNode): void {
    if (caretTouches(this.state, link.from, link.to)) return;
    this.hide(...link.getChildren('LinkMark').map(mark => ({ from: mark.from, to: mark.to })));
  }
}

/* The inline decorations over `ranges`, from the state's syntax tree. Pure:
   tests build it over the whole text. */
export function buildInline(state: EditorState, ranges: readonly CaretRange[]): DecorationSet {
  const builder = new InlineBuilder(state);
  for (const { from, to } of ranges) builder.build(from, to);
  return Decoration.set(builder.ranges, true);
}

export const inlineMarks = /*@__PURE__*/ caretDecorations(buildInline);
