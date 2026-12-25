import { describe, expect, it } from 'vitest';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { ensureSyntaxTree } from '@codemirror/language';
import { EditorSelection, EditorState, type StateCommand, type Transaction } from '@codemirror/state';

import {
  continueMarkdownBlock, FORMAT_COMMANDS, holdsFormat, insertLink, isWebAddress, linkSelectionTo, nestListItems,
  setTextStyle, textStyle, toggleBold, toggleBulletedList, toggleCode, toggleHeading, toggleItalic, toggleNumberedList,
  toggleQuote, toggleTaskList, unnestListItems, type TextStyle,
} from './markdownCommands';
import type { LineSeparator } from './markdownEditorText';

/* A document is written with "\n" between lines and the selection marked in
   place: "‸" is a caret, and "«" and "»" are a selection's start and end.
   Each test runs on LF, and the CRLF runs check the same edits with the
   file's own line break. */
interface Marked {
  text: string;
  anchor: number;
  head: number;
}

function unmark(marked: string): Marked {
  const caret = marked.indexOf('‸');
  if (caret !== -1) return { text: marked.replace('‸', ''), anchor: caret, head: caret };
  const from = marked.indexOf('«');
  const to = marked.indexOf('»') - 1;
  return { text: marked.replace('«', '').replace('»', ''), anchor: from, head: to };
}

function stateOf(marked: string, separator: LineSeparator = '\n', readOnly = false): EditorState {
  const { text, anchor, head } = unmark(marked);
  const state = EditorState.create({
    doc: text.split('\n').join(separator),
    /* A position counts each line break as one, whatever the separator. */
    selection: EditorSelection.single(anchor, head),
    extensions: [
      EditorState.lineSeparator.of(separator), markdown({ base: markdownLanguage, addKeymap: false }),
      EditorState.readOnly.of(readOnly),
    ],
  });
  ensureSyntaxTree(state, state.doc.length, 5000);
  return state;
}

/* Runs the command, and gives the text back in the same notation, with
   "\n" between lines whatever the separator, or null when it declined. The
   text the command left must break every line with the separator. */
function runOn(command: StateCommand, marked: string, separator: LineSeparator = '\n'): string | null {
  let state = stateOf(marked, separator);
  const handled = command({ state, dispatch: (tr: Transaction) => { state = tr.state; } });
  if (!handled) return null;
  const joined = state.sliceDoc();
  expect(joined.split(separator).join('')).not.toMatch(/[\r\n]/);
  const text = joined.split(separator).join('\n');
  const { from, to } = state.selection.main;
  return from === to ? text.slice(0, from) + '‸' + text.slice(from)
    : text.slice(0, from) + '«' + text.slice(from, to) + '»' + text.slice(to);
}

describe.each<LineSeparator>(['\n', '\r\n'])('Markdown commands with %j line breaks', separator => {
  const run = (command: StateCommand, marked: string) => runOn(command, marked, separator);

  describe('Bold, Italic and Code', () => {
    it('wraps the selected words, keeps them selected, and unwraps them on a second press', () => {
      expect(run(toggleBold, 'The fixture «resets the clock» before each run.'))
        .toBe('The fixture **«resets the clock»** before each run.');
      expect(run(toggleBold, 'The fixture **«resets the clock»** before each run.'))
        .toBe('The fixture «resets the clock» before each run.');
      expect(run(toggleBold, 'The fixture «**resets the clock**» before each run.'))
        .toBe('The fixture «resets the clock» before each run.');
    });

    it('writes _ for italic and a backtick for code', () => {
      expect(run(toggleItalic, '«resets the clock»')).toBe('_«resets the clock»_');
      expect(run(toggleCode, '«resets the clock»')).toBe('`«resets the clock»`');
      expect(run(toggleItalic, '_«resets the clock»_')).toBe('«resets the clock»');
    });

    it('takes off an italic written with stars, and leaves bold in place', () => {
      expect(run(toggleItalic, 'An *«important»* word')).toBe('An «important» word');
      expect(run(toggleItalic, 'An «*important*» word')).toBe('An «important» word');
      expect(run(toggleItalic, 'An ***«important»*** word')).toBe('An **«important»** word');
      expect(run(toggleItalic, 'An **«important»** word')).toBe('An **_«important»_** word');
      expect(run(toggleItalic, 'An *‸* word')).toBe('An *_‸_* word');
    });

    it('leaves spaces at the selection\'s edges outside the marks', () => {
      expect(run(toggleBold, 'a« word »b')).toBe('a **«word»** b');
    });

    it('leaves a line break at the selection\'s edges outside the marks, whatever the file\'s line break', () => {
      /* A triple click selects the line with its break; Shift-Down from a line's start does too. */
      expect(run(toggleBold, '«word\n»next')).toBe('**«word»**\nnext');
      expect(run(toggleBold, 'a«\nword»')).toBe('a\n**«word»**');
      expect(run(toggleItalic, '«one\ntwo\n»three')).toBe('_«one\ntwo»_\nthree');
    });

    it('leaves the underscores of snake_case alone', () => {
      expect(run(toggleItalic, 'call my_«var»_name now')).toBe('call my__«var»__name now');
      expect(run(toggleItalic, 'call my«_var_»name now')).toBe('call my_«_var_»_name now');
      expect(run(toggleItalic, 'my_‸_name')).toBe('my__‸__name');
      expect(run(toggleItalic, 'call _«var»_ now')).toBe('call «var» now');
    });

    it('puts a pair of marks around the caret, and takes an empty pair out again', () => {
      expect(run(toggleBold, 'a ‸b')).toBe('a **‸**b');
      expect(run(toggleBold, 'a **‸**b')).toBe('a ‸b');
    });

    it('writes a fenced block around the lines Code selects, and removes it on a second press', () => {
      expect(run(toggleCode, 'intro\n«one\ntwo»\nend')).toBe('intro\n```\n«one\ntwo»\n```\nend');
      expect(run(toggleCode, 'intro\n```\n«one\ntwo»\n```\nend')).toBe('intro\n«one\ntwo»\nend');
      expect(run(toggleCode, 'intro\n«```\none\n```»\nend')).toBe('intro\n«one»\nend');
    });

    it('fences prose between two code blocks rather than joining the blocks', () => {
      const blocks = (middle: string) => `\`\`\`js\na()\n${middle}\n\`\`\`py\nb()\n\`\`\``;
      expect(run(toggleCode, blocks('```\n«prose one\nprose two»')))
        .toBe(blocks('```\n```\n«prose one\nprose two»\n```'));
      /* A selection from one block's closing fence to the next one's opening fence keeps both. */
      const straddled = run(toggleCode, '```js\na()\n«```\nprose\n```py»\nb()\n```') ?? '';
      expect(straddled.replace(/[«»]/g, '').split('\n'))
        .toEqual(expect.arrayContaining(['```js', 'a()', '```', 'prose', '```py', 'b()']));
    });

    it('changes nothing in a read-only editor', () => {
      const state = stateOf('«word»', separator, true);
      expect(toggleBold({ state, dispatch: () => { throw new Error('dispatched'); } })).toBe(false);
    });
  });

  describe('Link', () => {
    it('writes [words](url) with url selected', () => {
      expect(run(insertLink, 'See «the release notes».')).toBe('See [the release notes](«url»).');
      expect(run(insertLink, '«one\ntwo»')).toBe('[one\ntwo](«url»)');
    });

    it('puts a selected web address in the link with the caret between the brackets', () => {
      expect(run(insertLink, '«https://docs.mindsdb.com»')).toBe('[‸](https://docs.mindsdb.com)');
    });
  });

  describe('Heading, Quote and the lists', () => {
    it('puts each mark at the start of the line, and removes it when the line has it', () => {
      expect(run(toggleHeading, 'What I ‸found')).toBe('## What I ‸found');
      expect(run(toggleHeading, '## What I ‸found')).toBe('What I ‸found');
      expect(run(toggleHeading, '# What I ‸found')).toBe('## What I ‸found');
      expect(run(toggleQuote, 'Keep both ‸parts')).toBe('> Keep both ‸parts');
      expect(run(toggleQuote, '> Keep both ‸parts')).toBe('Keep both ‸parts');
      expect(run(toggleTaskList, 'Ship the ‸fix')).toBe('- [ ] Ship the ‸fix');
      expect(run(toggleBulletedList, '‸')).toBe('- ‸');
    });

    it('numbers each selected line, and leaves the lines outside the selection alone', () => {
      expect(run(toggleNumberedList, 'before\n«one\ntwo\nthree»\nafter'))
        .toBe('before\n1. «one\n2. two\n3. three»\nafter');
    });

    it('swaps another list\'s mark, and a second press removes it', () => {
      expect(run(toggleBulletedList, '2. Read ‸the log')).toBe('- Read ‸the log');
      expect(run(toggleBulletedList, '- Read ‸the log')).toBe('Read ‸the log');
      expect(run(toggleTaskList, '- Read ‸the log')).toBe('- [ ] Read ‸the log');
      expect(run(toggleBulletedList, '- [x] Read ‸the log')).toBe('- Read ‸the log');
      expect(run(toggleNumberedList, '  - Read ‸the log')).toBe('  1. Read ‸the log');
    });

    it('swaps a list\'s mark for a heading\'s, and a second press removes it', () => {
      expect(run(toggleHeading, '- Line ‸42')).toBe('## Line ‸42');
      expect(run(toggleHeading, '3. Line ‸42')).toBe('## Line ‸42');
      expect(run(toggleHeading, '- [ ] Line ‸42')).toBe('## Line ‸42');
      expect(run(toggleHeading, '## Line ‸42')).toBe('Line ‸42');
    });

    it('adds the mark to the lines that lack it, and skips blank lines in a selection', () => {
      expect(run(toggleBulletedList, '«- one\n\ntwo»')).toBe('«- one\n\n- two»');
    });

    it('leaves out a line the selection ends at the start of', () => {
      expect(run(toggleQuote, '«one\n»two')).toBe('> «one\n»two');
    });
  });

  describe('Enter', () => {
    it('starts an empty task after a checked task, and ends the list on an empty one', () => {
      expect(run(continueMarkdownBlock, '- [x] Reproduce with an empty Set-Cookie header‸'))
        .toBe('- [x] Reproduce with an empty Set-Cookie header\n- [ ] ‸');
      expect(run(continueMarkdownBlock, 'a\n- [ ] ‸')).toBe('a\n‸');
    });

    it('writes the next number and leaves the later items\' numbers alone', () => {
      expect(run(continueMarkdownBlock, '1. Run the login test‸\n2. Read the log\n3. Fix the parser'))
        .toBe('1. Run the login test\n2. ‸\n2. Read the log\n3. Fix the parser');
      expect(run(continueMarkdownBlock, '9) nine‸')).toBe('9) nine\n10) ‸');
    });

    it('continues a quote and a nested bullet at the same indent', () => {
      expect(run(continueMarkdownBlock, '> Keep both parts‸')).toBe('> Keep both parts\n> ‸');
      expect(run(continueMarkdownBlock, '> ‸')).toBe('‸');
      expect(run(continueMarkdownBlock, '1. a\n   * nested‸')).toBe('1. a\n   * nested\n   * ‸');
    });

    it('moves the rest of the item into the new one', () => {
      expect(run(continueMarkdownBlock, '- Read ‸the log')).toBe('- Read\n- ‸the log');
    });

    it('declines outside a list, before the item\'s mark and inside a code block', () => {
      expect(run(continueMarkdownBlock, 'plain‸')).toBeNull();
      expect(run(continueMarkdownBlock, '‸- item')).toBeNull();
      expect(run(continueMarkdownBlock, '```\n- item‸\n```')).toBeNull();
    });

    it('keeps a mark with no space after it, which the user is still typing', () => {
      expect(run(continueMarkdownBlock, '-‸')).toBeNull();
      expect(run(continueMarkdownBlock, '2024.‸')).toBeNull();
      expect(run(continueMarkdownBlock, '> -‸')).toBe('> -\n> ‸');
    });
  });

  describe('Tab and Shift-Tab', () => {
    it('nests an item under the item above, to that item\'s text, and moves it back out', () => {
      expect(run(nestListItems, '1. Run the login test\n- Repeat‸')).toBe('1. Run the login test\n   - Repeat‸');
      expect(run(nestListItems, '- one\n- two‸')).toBe('- one\n  - two‸');
      expect(run(unnestListItems, '1. Run the login test\n   - Repeat‸')).toBe('1. Run the login test\n- Repeat‸');
      expect(run(unnestListItems, '- one\n  - a\n  - b‸')).toBe('- one\n  - a\n- b‸');
    });

    it('declines on a first item, a nested item with no sibling, a plain line and a top-level Shift-Tab', () => {
      expect(run(nestListItems, '- only‸')).toBeNull();
      expect(run(nestListItems, '- one\n  - a‸')).toBeNull();
      expect(run(nestListItems, 'plain‸')).toBeNull();
      expect(run(unnestListItems, '- top‸')).toBeNull();
    });
  });

  describe('A pasted address', () => {
    const paste = (marked: string, text: string) => {
      const state = stateOf(marked, separator);
      const spec = linkSelectionTo(state, text);
      return spec ? state.update(spec).state.sliceDoc().split(separator).join('\n') : null;
    };

    it('links the selected words', () => {
      expect(paste('See «the release notes».', 'https://docs.mindsdb.com/releases'))
        .toBe('See [the release notes](https://docs.mindsdb.com/releases).');
    });

    it('declines with nothing selected, over an address, and for text that is not one address', () => {
      expect(paste('See ‸.', 'https://docs.mindsdb.com')).toBeNull();
      expect(paste('«https://example.com»', 'https://docs.mindsdb.com')).toBeNull();
      expect(paste('«words»', 'see https://docs.mindsdb.com')).toBeNull();
      expect(paste('«words»', 'javascript:alert(1)')).toBeNull();
    });
  });
});

describe('isWebAddress', () => {
  it('takes one http or https address only', () => {
    expect(isWebAddress('https://docs.mindsdb.com')).toBe(true);
    expect(isWebAddress('http://localhost:8080/a?b=c')).toBe(true);
    expect(isWebAddress('ftp://example.com')).toBe(false);
    expect(isWebAddress('docs.mindsdb.com')).toBe(false);
    expect(isWebAddress('https://a b')).toBe(false);
  });
});

describe('The exact-text rule on a CRLF page', () => {
  it('changes only the lines each action touches, and keeps every CRLF', () => {
    const lines = Array.from({ length: 200 }, (_, index) => `line ${index + 1} words`);
    let state = EditorState.create({
      doc: lines.join('\r\n'),
      extensions: [EditorState.lineSeparator.of('\r\n'), markdown({ base: markdownLanguage, addKeymap: false })],
    });
    const apply = (command: StateCommand, anchor: number, head = anchor) => {
      state = state.update({ selection: EditorSelection.single(anchor, head) }).state;
      expect(command({ state, dispatch: tr => { state = tr.state; } })).toBe(true);
    };
    const line = (number: number) => state.doc.line(number);
    apply(toggleBulletedList, line(40).from);
    apply(toggleBold, line(41).from + 'line 41 '.length, line(41).from + 'line 41 words'.length);
    apply(toggleHeading, line(42).from);
    apply(toggleNumberedList, line(60).from, line(62).to);
    apply(continueMarkdownBlock, line(62).to);

    const after = state.sliceDoc().split('\r\n');
    expect(after).toHaveLength(201);
    expect(state.sliceDoc().replace(/\r\n/g, '')).not.toMatch(/[\r\n]/);
    const changed = after.map((text, index) => (index < 62 ? text !== lines[index] : text !== lines[index - 1]) ? index + 1 : 0)
      .filter(Boolean);
    expect(changed).toEqual([40, 41, 42, 60, 61, 62, 63]);
    expect(after[39]).toBe('- line 40 words');
    expect(after[40]).toBe('line 41 **words**');
    expect(after[41]).toBe('## line 42 words');
    expect(after.slice(59, 63)).toEqual(['1. line 60 words', '2. line 61 words', '3. line 62 words', '4. ']);
  });
});

describe('what the selection holds', () => {
  const stateOf = (text: string, words: string) => {
    const from = text.indexOf(words);
    return EditorState.create({ doc: text, selection: { anchor: from, head: from + words.length } });
  };

  it.each([
    ['A **bold** word', 'bold', 'bold', true],
    ['A **bold** word', '**bold**', 'bold', true],
    ['A **bold** word', 'bol', 'bold', false],
    ['A **bold** word', 'bold** word', 'bold', false],
    ['An _italic_ word', 'italic', 'italic', true],
    ['snake_case_name', 'case', 'italic', false],
    ['An *italic* word', 'italic', 'italic', true],
    ['An *italic* word', '*italic*', 'italic', true],
    ['An *italic* word', 'ital', 'italic', false],
    ['A **bold** word', 'bold', 'italic', false],
    ['A **bold** word', '*bold*', 'italic', false],
    ['A ***bold italic*** word', 'bold italic', 'italic', true],
    ['A ***bold italic*** word', '**bold italic**', 'italic', true],
    ['*All of it, **most** too*', 'All of it, **most** too', 'italic', true],
    ['An \\*escaped\\* word', 'escaped', 'italic', false],
    ['An \\*escaped* word', 'escaped', 'italic', false],
    ['2 * 3 * 4', ' 3 ', 'italic', false],
    ['Run `it` now', 'it', 'code', true],
    ['- one\n- two', 'one\n- two', 'bulletedList', true],
    ['- one\ntwo', 'one\ntwo', 'bulletedList', false],
  ] as const)('in %j, %j reads %s as %s', (text, words, format, held) => {
    expect(holdsFormat(stateOf(text, words), format)).toBe(held);
  });

  /* The pressed look promises that a press takes the format off. */
  it.each(['bold', 'italic', 'code', 'bulletedList'] as const)('a press takes %s off exactly when it reads as held', format => {
    for (const text of ['A **bold** word', 'An _italic_ one', 'An *italic* and ***both***', 'Run `it` now', '- one\n- two', 'plain words']) {
      for (let from = 0; from < text.length; from += 1) {
        for (let to = from + 1; to <= text.length; to += 1) {
          const state = EditorState.create({ doc: text, selection: { anchor: from, head: to } });
          let next = state;
          FORMAT_COMMANDS[format]({ state, dispatch: tr => { next = tr.state; } });
          const removed = next.doc.length < state.doc.length;
          expect([text.slice(from, to), holdsFormat(state, format)]).toEqual([text.slice(from, to), removed]);
        }
      }
    }
  });

  it.each([
    ['Words', 'text'], ['## Title', 'heading'], ['# Title', 'heading'], ['- one', 'bulletedList'], ['3. one', 'numberedList'],
    ['- [x] one', 'taskList'], ['> said', 'quote'], ['## A\n\nB', null], ['- a\n\n- b', 'bulletedList'],
  ] as const)('reads the style of %j as %s', (text, style) => {
    expect(textStyle(stateOf(text, text))).toBe(style);
  });

  const styled = (text: string, style: TextStyle) => {
    const state = stateOf(text, text);
    let next = state;
    const ran = setTextStyle(style)({ state, dispatch: tr => { next = tr.state; } });
    return ran ? next.doc.toString() : null;
  };

  it('gives lines a style, and changes nothing when they have it', () => {
    expect(styled('One\n\nTwo', 'numberedList')).toBe('1. One\n\n2. Two');
    expect(styled('- One', 'taskList')).toBe('- [ ] One');
    expect(styled('# One', 'heading')).toBeNull();
    expect(styled('> One', 'quote')).toBeNull();
    expect(styled('One', 'text')).toBeNull();
  });

  it('takes every line mark off for Text, and keeps the indent and the words', () => {
    expect(styled('> ## One\n  - [ ] two\n3. three', 'text')).toBe('One\n  two\nthree');
  });
});
