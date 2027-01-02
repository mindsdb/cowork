import { describe, expect, it } from 'vitest';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { ensureSyntaxTree } from '@codemirror/language';
import { EditorSelection, EditorState } from '@codemirror/state';
import type { Decoration, WidgetType } from '@codemirror/view';

import { userCaret, type CaretRange } from './caretSpan';
import { buildInline, mathSpans } from './inlineMarks';
import { mathRanges } from './mathSpans';
import { BulletWidget, CheckboxWidget, InlineImageWidget } from './widgets';

interface Placed {
  from: number;
  to: number;
  value: Decoration;
}

/* The state with its whole text parsed: a transaction that changes nothing
   takes the tree ensureSyntaxTree finished. */
function parsed(state: EditorState): EditorState {
  if (!ensureSyntaxTree(state, state.doc.length, 5_000)) throw new Error('The text did not parse.');
  return state.update({}).state;
}

function stateOf(text: string, separator: '\n' | '\r\n' = '\n'): EditorState {
  return parsed(EditorState.create({
    doc: text,
    extensions: [
      EditorState.lineSeparator.of(separator), markdown({ base: markdownLanguage, addKeymap: false }), userCaret,
    ],
  }));
}

function userSelects(state: EditorState, anchor: number, head = anchor): EditorState {
  return state.update({ selection: EditorSelection.single(anchor, head), userEvent: 'select.pointer' }).state;
}

function placed(state: EditorState): Placed[] {
  const all: Placed[] = [];
  const set = buildInline(state, [{ from: 0, to: state.doc.length }]);
  for (let cursor = set.iter(); cursor.value; cursor.next()) all.push({ from: cursor.from, to: cursor.to, value: cursor.value });
  return all;
}

function replaced(state: EditorState): Placed[] {
  return placed(state).filter(deco => deco.value.point);
}

function widgetText(widget: WidgetType | undefined): string {
  if (!widget) return '';
  if (widget instanceof BulletWidget) return '•';
  if (widget instanceof CheckboxWidget) return widget.checked ? '☑' : '☐';
  if (widget instanceof InlineImageWidget) return `<img ${widget.src}|${widget.alt}|${widget.title ?? ''}>`;
  return '<?>';
}

/* The text as live preview draws it: hidden ranges left out and each widget
   written as a symbol. Lines are joined with "\n", one character per break,
   as positions count them. */
function drawn(state: EditorState): string {
  const text = state.doc.sliceString(0, state.doc.length, '\n');
  let out = '';
  let pos = 0;
  for (const { from, to, value } of replaced(state)) {
    if (from < pos) continue;
    out += text.slice(pos, from) + widgetText(value.spec.widget);
    pos = to;
  }
  return out + text.slice(pos);
}

describe('inline marks away from the caret', () => {
  it('hide emphasis, strong, strikethrough and inline code marks', () => {
    const state = stateOf('Some **bold**, _it_, ***both***, ~~gone~~ and `code` here.');
    expect(drawn(state)).toBe('Some bold, it, both, gone and code here.');
  });

  it('hide a heading\'s hashes with the spaces after them, and a closing run', () => {
    expect(drawn(stateOf('#   Title\n\n## Closed ##\n'))).toBe('Title\n\nClosed\n');
  });

  it('keep a setext underline, drawn dim', () => {
    const state = stateOf('Title\n===\n');
    expect(drawn(state)).toBe('Title\n===\n');
    const underline = state.doc.line(2);
    expect(placed(state).some(deco => deco.from === underline.from && deco.value.spec.class === 'cm-lp-mark')).toBe(true);
  });

  it('hide a quote\'s marks and one space after each', () => {
    expect(drawn(stateOf('> quoted\n> > nested\n'))).toBe('quoted\nnested\n');
  });

  it('hide the backslash of an escape and keep the character', () => {
    expect(drawn(stateOf('Not \\*bold\\* and \\# no heading.'))).toBe('Not *bold* and # no heading.');
  });

  it('leave code blocks, HTML and link definitions as written', () => {
    const text = '```\n**x** \\*\n```\n\n<div>**y**</div>\n\n[r]: https://r.test "R"\n';
    expect(drawn(stateOf(text))).toBe(text);
  });
});

describe('HTML comments', () => {
  const TEXT = '<!-- a **note** -->\n\nText <!-- _inline_ `x` --> here.\n\n<!--\n# not a heading\n> not a quote\n-->\n';

  it('show every character of an inline comment and a comment block, with no range hidden or styled', () => {
    const state = stateOf(TEXT);
    expect(drawn(state)).toBe(TEXT);
    expect(placed(state)).toEqual([]);
  });

  it('show every character while the caret sits in a comment', () => {
    for (const at of [TEXT.indexOf('note'), TEXT.indexOf('inline'), TEXT.indexOf('not a heading')]) {
      expect(drawn(userSelects(stateOf(TEXT), at))).toBe(TEXT);
    }
  });
});

describe('an image alone in a list item', () => {
  it('stays as written beside its bullet, with no image widget', () => {
    const state = stateOf('- ![nested image](images/n.png)\n');
    expect(drawn(state)).toBe('• ![nested image](images/n.png)\n');
    expect(replaced(state).some(deco => deco.value.spec.widget instanceof InlineImageWidget)).toBe(false);
  });
});

describe('inline marks at the caret', () => {
  const TEXT = 'Some **bold** and _it_.\n\n# Head\n';

  it('show again in the span the caret touches, and only there', () => {
    const state = userSelects(stateOf(TEXT), 8);
    expect(drawn(state)).toBe('Some **bold** and it.\n\nHead\n');
  });

  it('show again with the caret just after the closing mark', () => {
    expect(drawn(userSelects(stateOf(TEXT), 13))).toBe('Some **bold** and it.\n\nHead\n');
  });

  it('show again in every span a selection meets', () => {
    expect(drawn(userSelects(stateOf(TEXT), 9, 20))).toBe('Some **bold** and _it_.\n\nHead\n');
  });

  it('show a heading\'s hashes while the caret is anywhere on its line', () => {
    const state = stateOf(TEXT);
    expect(drawn(userSelects(state, state.doc.length - 2))).toBe('Some bold and it.\n\n# Head\n');
  });

  it('stay hidden when code puts the caret there', () => {
    const state = stateOf(TEXT).update({ selection: { anchor: 8 } }).state;
    expect(drawn(state)).toBe('Some bold and it.\n\nHead\n');
  });
});

describe('links', () => {
  const TEXT = 'A [text](https://x.test "T") and [ref text][r] and [short] and <https://a.test>.\n\n[r]: https://r.test\n';

  it('show an inline link\'s text, a reference link\'s text with its label, a shortcut as written and an autolink\'s address', () => {
    expect(drawn(stateOf(TEXT))).toBe('A text and ref text[r] and [short] and https://a.test.\n\n[r]: https://r.test\n');
  });

  it('hide an inline link\'s destination and title in one range from the closing bracket', () => {
    const state = stateOf(TEXT);
    const close = TEXT.indexOf('](');
    const end = TEXT.indexOf(')') + 1;
    expect(replaced(state).some(deco => deco.from === close && deco.to === end)).toBe(true);
  });

  it('show the whole link while the caret is in it', () => {
    const state = userSelects(stateOf(TEXT), TEXT.indexOf('text') + 1);
    expect(drawn(state)).toBe('A [text](https://x.test "T") and ref text[r] and [short] and https://a.test.\n\n[r]: https://r.test\n');
  });

  it('keep a link whose destination runs onto the next line as written', () => {
    const text = 'A [text](\nhttps://x.test) b\n';
    expect(drawn(stateOf(text))).toBe(text);
  });
});

describe('lists', () => {
  const TEXT = '- [ ] open\n- [x] done\n- plain\n* star\n+ plus\n1. one\n';

  it('draw bullets, task boxes without a bullet, and numbers as written', () => {
    expect(drawn(stateOf(TEXT))).toBe('☐ open\n☑ done\n• plain\n• star\n• plus\n1. one\n');
  });

  it('show a task line\'s marks while the caret is on it', () => {
    expect(drawn(userSelects(stateOf(TEXT), 7))).toBe('- [ ] open\n☑ done\n• plain\n• star\n• plus\n1. one\n');
  });
});

describe('images', () => {
  it('draw an inline image as a widget with its source, text and title', () => {
    expect(drawn(stateOf('See ![a cat](cat.png "Cat") here.'))).toBe('See <img cat.png|a cat|Cat> here.');
    expect(drawn(stateOf('See ![dog](<my dog.png>) here.'))).toBe('See <img my dog.png|dog|> here.');
  });

  it('leave an image alone in its paragraph to the block widgets', () => {
    const text = '![a cat](cat.png)\n';
    expect(drawn(stateOf(text))).toBe(text);
  });
});

describe('math', () => {
  const TEXT = [
    '$$', 'a_1 * b_2 * c_3', '$$', '', 'Inline $$a *b* c$$ and \\(\\{x\\} * y *z*\\) math.', '',
    '\\[', '\\sum \\_ \\\\', '\\]', '', 'Prices $5 and *6* \\* are not math.', '',
  ].join('\n');

  it('finds double-dollar, backslash-paren and backslash-bracket math, and no single-dollar math', () => {
    const state = stateOf(TEXT);
    const ranges = mathRanges(state, 0, state.doc.length);
    expect(ranges.map(range => TEXT.slice(range.from, range.to))).toEqual([
      '$$\na_1 * b_2 * c_3\n$$', '$$a *b* c$$', '\\(\\{x\\} * y *z*\\)', '\\[\n\\sum \\_ \\\\\n\\]',
    ]);
  });

  it('hides nothing inside math and hides marks outside it', () => {
    const state = stateOf(TEXT);
    const math: readonly CaretRange[] = mathRanges(state, 0, state.doc.length);
    const inside = replaced(state).filter(deco => math.some(range => deco.from < range.to && deco.to > range.from));
    expect(inside).toEqual([]);
    expect(drawn(state).split('\n').slice(-2)).toEqual(['Prices $5 and 6 * are not math.', '']);
  });

  it('finds no math inside code', () => {
    const state = stateOf('Run `$$x$$` and\n\n```\n\\(y\\)\n```\n');
    expect(mathRanges(state, 0, state.doc.length)).toEqual([]);
  });
});

describe('ranges', () => {
  it('stay inside one line and never take a carriage return, in a CRLF file and beside a stray CR', () => {
    for (const state of [
      stateOf('# Head ##\r\n> **quote**\r\n- [ ] task\r\n', '\r\n'),
      stateOf('# Head ##\r\n> **quote**\r\n- item\r\n'),
    ]) {
      for (const { from, to } of replaced(state)) {
        expect(state.doc.lineAt(from).number).toBe(state.doc.lineAt(to).number);
        expect(state.sliceDoc(from, to)).not.toMatch(/[\r\n]/);
      }
    }
  });

  it('leave the text as it is', () => {
    const text = '# A\r\n\r\n**b** [c](d) - [ ] e\r\n';
    const state = stateOf(text, '\r\n');
    placed(userSelects(state, 3));
    expect(state.sliceDoc()).toBe(text);
  });
});

describe('mathSpans', () => {
  function mathState(doc: string): EditorState {
    return parsed(EditorState.create({
      doc, extensions: [markdown({ base: markdownLanguage, addKeymap: false }), userCaret, mathSpans],
    }));
  }

  function edited(state: EditorState, changes: { from: number; to?: number; insert?: string }): EditorState {
    return state.update({ changes, userEvent: 'input.type' }).state;
  }

  /* What a fresh read of the whole text finds. */
  function scanned(state: EditorState): readonly CaretRange[] {
    return mathRanges(state, 0, state.doc.length);
  }

  it('moves its spans with an edit in a line that holds no math sign', () => {
    const state = mathState('Some text.\n\nInline $$a_1 * b_2$$ math.\n');
    expect(state.field(mathSpans)).toHaveLength(1);
    const next = edited(state, { from: 0, insert: 'More ' });
    expect(next.field(mathSpans)).toEqual(scanned(next));
    expect(next.field(mathSpans)[0].from).toBe(state.field(mathSpans)[0].from + 'More '.length);
  });

  it('reads the text again after an edit that types a math sign', () => {
    const state = mathState('Some text.\n\nNo math here.\n');
    expect(state.field(mathSpans)).toEqual([]);
    const next = edited(state, { from: 'Some text.\n\nNo '.length, insert: '$$x$$' });
    expect(scanned(next)).toHaveLength(1);
    expect(next.field(mathSpans)).toEqual(scanned(next));
  });

  it('reads the text again after an edit that blanks a line inside inline math', () => {
    const doc = 'A $$x\ny\nz$$ b.\n';
    const state = mathState(doc);
    expect(state.field(mathSpans)).toHaveLength(1);
    const next = edited(state, { from: doc.indexOf('y'), to: doc.indexOf('y') + 1 });
    expect(scanned(next)).toEqual([]);
    expect(next.field(mathSpans)).toEqual([]);
  });

  it('reads the text again after an edit that adds a line break inside inline math', () => {
    const doc = 'A $$x\nyy\nz$$ b.\n';
    const state = mathState(doc);
    expect(state.field(mathSpans)).toHaveLength(1);
    const next = edited(state, { from: doc.indexOf('yy') + 1, insert: '\n\n' });
    expect(scanned(next)).toEqual([]);
    expect(next.field(mathSpans)).toEqual([]);
  });
});
