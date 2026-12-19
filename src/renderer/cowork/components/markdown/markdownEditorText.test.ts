import { describe, expect, it } from 'vitest';
import { EditorState } from '@codemirror/state';

import {
  breaksLinesWith, joinFileText, normalizeLineBreaks, splitFileText, splitLines, utf8ByteLength, wellFormed,
  withoutLastLineBreak, type LineSeparator,
} from './markdownEditorText';

const BOM = '\uFEFF';

describe('splitFileText and joinFileText', () => {
  it.each<[string, string, LineSeparator]>([
    ['LF', '# Title\n\nOne line.\n', '\n'],
    ['CRLF', '# Title\r\n\r\nOne line.\r\n', '\r\n'],
    ['lone CR', '# Title\r\rOne line.\r', '\r'],
    ['CRLF first, then a lone LF and a lone CR', '# Title\r\nOne\nline.\rEnd\r\n', '\r\n'],
    ['LF first, then CRLF', '# Title\nOne\r\nline.\n', '\n'],
    /* A title line an agent wrote with \n over a CRLF file. */
    ['LF first, then mostly CRLF', '# Title\nOne\r\nTwo\r\nThree\r\n', '\r\n'],
    ['CRLF and LF tied, CRLF first', 'One\r\nTwo\nThree', '\r\n'],
    ['no line break', '# Title', '\n'],
    ['empty', '', '\n'],
  ])('round-trips a %s file byte for byte and takes its most common line break', (_name, raw, separator) => {
    for (const file of [raw, BOM + raw]) {
      const split = splitFileText(file);
      expect(split.separator).toBe(separator);
      expect(split.bom).toBe(file.startsWith(BOM));
      expect(split.text).toBe(raw);
      expect(joinFileText(split)).toBe(file);
      expect(new TextEncoder().encode(joinFileText(split))).toEqual(new TextEncoder().encode(file));
    }
  });

  it('keeps the byte order mark as a flag, out of the text', () => {
    const split = splitFileText(`${BOM}# Notes\r\nBody\r\n`);
    expect(split).toEqual({ text: '# Notes\r\nBody\r\n', separator: '\r\n', bom: true });
    expect(split.text.includes(BOM)).toBe(false);
    expect(Array.from(new TextEncoder().encode(joinFileText(split)).slice(0, 3))).toEqual([0xef, 0xbb, 0xbf]);
  });

  it('keeps a second U+FEFF in the text, since only the leading one is the mark', () => {
    const split = splitFileText(`${BOM}${BOM}Body`);
    expect(split).toEqual({ text: `${BOM}Body`, separator: '\n', bom: true });
    expect(joinFileText(split)).toBe(`${BOM}${BOM}Body`);
  });

  it('changes one line of a 200-line CRLF file with a BOM when the editor changes one word', () => {
    const lines = Array.from({ length: 200 }, (_, n) => `Line ${n} says the build reads the plan.`);
    const file = `${BOM}${lines.join('\r\n')}\r\n`;
    const split = splitFileText(file);
    /* The editor's own state, set up as the editor sets it. */
    const state = EditorState.create({ doc: split.text, extensions: EditorState.lineSeparator.of(split.separator) });
    const line = state.doc.line(101);
    const at = line.from + line.text.indexOf('plan');
    const edited = state.update({ changes: { from: at, to: at + 'plan'.length, insert: 'brief' } }).state;

    const saved = joinFileText({ ...split, text: edited.sliceDoc() });
    const before = file.split('\r\n');
    const after = saved.split('\r\n');
    expect(after).toHaveLength(before.length);
    expect(before.flatMap((text, n) => (text === after[n] ? [] : [n]))).toEqual([100]);
    expect(after[100]).toBe('Line 100 says the build reads the brief.');
    expect(saved.startsWith(BOM)).toBe(true);
    expect(utf8ByteLength(saved) - utf8ByteLength(file)).toBe(1);
    /* The document's toString() joins with line feeds, so it would change every line. */
    expect(edited.doc.toString().includes('\r\n')).toBe(false);
  });
});

describe('normalizeLineBreaks', () => {
  it.each<[LineSeparator, string]>([
    ['\r\n', 'a\r\nb\r\nc\r\nd\r\n\r\ne\r\n\r\nf'],
    ['\n', 'a\nb\nc\nd\n\ne\n\nf'],
    ['\r', 'a\rb\rc\rd\r\re\r\rf'],
  ])('turns every CRLF, lone CR and lone LF into %j', (separator, expected) => {
    expect(normalizeLineBreaks('a\r\nb\nc\rd\r\r\ne\n\rf', separator)).toBe(expected);
  });

  it('leaves text with no line break as it is', () => {
    expect(normalizeLineBreaks('One line, no break.', '\r\n')).toBe('One line, no break.');
  });
});

describe('splitLines', () => {
  it.each([
    ['CRLF, lone LF and lone CR together', 'One\r\nTwo\nThree\rFour\r\n\r\nSix'],
    ['a lone CR before a lone LF, which is two breaks', 'a\n\rb\r'],
    ['LF ending', 'a\n\nb\n'],
    ['no line break', 'One line'],
    ['empty', ''],
  ])('splits %s where CodeMirror\'s default split does, keeping each line break', (_name, text) => {
    const lines = splitLines(text);
    expect(lines.join('')).toBe(text);
    /* The editor's default split, as LibraryDiff and the draft's editor set it up. */
    const doc = EditorState.create({ doc: text }).doc;
    const endsWithBreak = withoutLastLineBreak(text) !== text;
    /* CodeMirror also counts the empty line after a final line break, which splitLines leaves out. */
    expect(doc.lines).toBe(lines.length + (text === '' || endsWithBreak ? 1 : 0));
    expect(lines.map(withoutLastLineBreak)).toEqual(lines.map((_line, n) => doc.line(n + 1).text));
  });

  it('counts the lines of a mixed-break text as normalizing its breaks does', () => {
    const text = 'One\r\nTwo\nThree\rFour\r\n\r\nSix';
    for (const separator of ['\r\n', '\n', '\r'] as const) {
      expect(splitLines(normalizeLineBreaks(text, separator))).toHaveLength(splitLines(text).length);
    }
  });
});

describe('withoutLastLineBreak', () => {
  it.each([
    ['a\r\n', 'a'],
    ['a\n', 'a'],
    ['a\r', 'a'],
    ['a\n\r', 'a\n'],
    ['a\r\n\r\n', 'a\r\n'],
    ['a', 'a'],
    ['', ''],
  ])('takes the one line break that ends %j', (text, expected) => {
    expect(withoutLastLineBreak(text)).toBe(expected);
  });
});

describe('breaksLinesWith', () => {
  it.each<[string, LineSeparator, boolean]>([
    ['a\r\nb\r\n', '\r\n', true],
    ['a\r\nb\r\n', '\n', false],
    ['a\r\nb\r\n', '\r', false],
    ['a\nb\r\n', '\n', true],
    ['a\rb', '\r', true],
    ['one line', '\n', false],
  ])('reads %j as breaking a line with %j: %s', (text, separator, expected) => {
    expect(breaksLinesWith(text, separator)).toBe(expected);
  });
});

describe('utf8ByteLength', () => {
  it('counts UTF-8 bytes, not UTF-16 units', () => {
    expect(utf8ByteLength('abc')).toBe(3);
    expect(utf8ByteLength('é')).toBe(2);
    expect('🙂'.length).toBe(2);
    expect(utf8ByteLength('🙂')).toBe(4);
    expect(utf8ByteLength(BOM)).toBe(3);
  });

  it('counts the byte order mark of a joined file', () => {
    const split = splitFileText(`${BOM}# Hi 🙂\r\n`);
    expect(utf8ByteLength(split.text)).toBe(11);
    expect(utf8ByteLength(joinFileText(split))).toBe(14);
  });
});

describe('wellFormed', () => {
  it('replaces each lone surrogate with U+FFFD and keeps whole pairs, on every call', () => {
    const text = 'a \ud83d b \ude00 c \ud83d\ude00 d \ude00\ud83d';
    const repaired = 'a \uFFFD b \uFFFD c \ud83d\ude00 d \uFFFD\uFFFD';
    expect(wellFormed(text)).toBe(repaired);
    /* The shared pattern is global, so a second call must not start where the first stopped. */
    expect(wellFormed(text)).toBe(repaired);
    expect(wellFormed('No surrogates, one 🙂.')).toBe('No surrogates, one 🙂.');
  });
});
