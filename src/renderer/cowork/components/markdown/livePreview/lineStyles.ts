import { syntaxTree } from '@codemirror/language';
import type { EditorState, Range } from '@codemirror/state';
import { Decoration, type DecorationSet } from '@codemirror/view';

import { caretDecorations, type CaretRange } from './caretSpan';

/* Live preview's line classes, which theme.ts sizes and draws as the reader
   does: cm-lp-h1 to cm-lp-h6 on a heading's lines, cm-lp-quote on a quote's,
   cm-lp-li with cm-lp-li-1 to cm-lp-li-6 for its depth on a list item's,
   cm-lp-code with cm-lp-code-first and cm-lp-code-last on a code block's, and
   cm-lp-hr on a rule. They come from the syntax tree each time it changes,
   with nothing kept between builds, so a line that stops being a heading
   loses its class in the same update. */

const HEADING_LEVELS: ReadonlyMap<string, number> = /*@__PURE__*/ new Map([
  ['ATXHeading1', 1], ['ATXHeading2', 2], ['ATXHeading3', 3],
  ['ATXHeading4', 4], ['ATXHeading5', 5], ['ATXHeading6', 6],
  ['SetextHeading1', 1], ['SetextHeading2', 2],
]);

/* Blocks whose lines take no class: front matter, HTML and comments stay as
   written, and a table draws as a widget (blocks.ts). */
const UNSTYLED: ReadonlySet<string> = /*@__PURE__*/ new Set([
  'Frontmatter', 'HTMLBlock', 'CommentBlock', 'ProcessingInstructionBlock', 'Table',
]);

const MAX_LIST_DEPTH = 6;

/* The classes of each line start, gathered over one build. */
class LineClasses {
  private readonly classes = new Map<number, Set<string>>();
  private readonly listDepths = new Map<number, number>();

  constructor(private readonly state: EditorState) {}

  /* Calls `each` with the start of every line from `from`'s to `to`'s,
     kept within [clipFrom, clipTo]. */
  private lines(from: number, to: number, clipFrom: number, clipTo: number, each: (start: number) => void): void {
    const { doc } = this.state;
    const last = doc.lineAt(Math.min(to, clipTo)).number;
    for (let number = doc.lineAt(Math.max(from, clipFrom)).number; number <= last; number++) each(doc.line(number).from);
  }

  add(start: number, name: string): void {
    const set = this.classes.get(start);
    if (set) set.add(name);
    else this.classes.set(start, new Set([name]));
  }

  addLines(from: number, to: number, clipFrom: number, clipTo: number, name: string): void {
    this.lines(from, to, clipFrom, clipTo, start => this.add(start, name));
  }

  /* A line inside nested list items takes the innermost item's depth. */
  addListLines(from: number, to: number, clipFrom: number, clipTo: number, depth: number): void {
    this.lines(from, to, clipFrom, clipTo, start => {
      this.listDepths.set(start, Math.max(depth, this.listDepths.get(start) ?? 0));
    });
  }

  finish(): DecorationSet {
    for (const [start, depth] of this.listDepths) {
      this.add(start, 'cm-lp-li');
      this.add(start, `cm-lp-li-${Math.min(depth, MAX_LIST_DEPTH)}`);
    }
    const ranges: Range<Decoration>[] = [];
    for (const [start, names] of this.classes) ranges.push(Decoration.line({ class: [...names].join(' ') }).range(start));
    return Decoration.set(ranges, true);
  }
}

function listDepth(item: ReturnType<typeof syntaxTree>['topNode']): number {
  let depth = 0;
  for (let node: typeof item | null = item; node; node = node.parent) if (node.name === 'ListItem') depth++;
  return depth;
}

/* The line decorations over `ranges`, from the state's syntax tree. Pure:
   tests build it over the whole text. */
export function buildLines(state: EditorState, ranges: readonly CaretRange[]): DecorationSet {
  const { doc } = state;
  const lines = new LineClasses(state);
  for (const { from, to } of ranges) {
    syntaxTree(state).iterate({
      from,
      to,
      enter: ref => {
        if (UNSTYLED.has(ref.name)) return false;
        const level = HEADING_LEVELS.get(ref.name);
        if (level !== undefined) {
          /* A setext heading's text lines take the size; its underline keeps the body's. */
          const underline = ref.name.startsWith('Setext') ? ref.node.getChild('HeaderMark') : null;
          const textEnd = underline ? doc.lineAt(underline.from).from - 1 : ref.from;
          if (textEnd >= ref.from) lines.addLines(ref.from, textEnd, from, to, `cm-lp-h${level}`);
          return false;
        }
        switch (ref.name) {
          case 'Blockquote':
            lines.addLines(ref.from, ref.to, from, to, 'cm-lp-quote');
            break;
          case 'ListItem':
            lines.addListLines(ref.from, ref.to, from, to, listDepth(ref.node));
            break;
          case 'FencedCode':
          case 'CodeBlock': {
            lines.addLines(ref.from, ref.to, from, to, 'cm-lp-code');
            lines.add(doc.lineAt(ref.from).from, 'cm-lp-code-first');
            lines.add(doc.lineAt(ref.to).from, 'cm-lp-code-last');
            return false;
          }
          case 'HorizontalRule':
            lines.add(doc.lineAt(ref.from).from, 'cm-lp-hr');
            return false;
        }
        return undefined;
      },
    });
  }
  return lines.finish();
}

export const lineStyles = /*@__PURE__*/ caretDecorations(buildLines);
