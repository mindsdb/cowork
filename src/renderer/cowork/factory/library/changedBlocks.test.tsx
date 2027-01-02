import { act, cleanup, render } from '@testing-library/react';
import { redo, undo } from '@codemirror/commands';
import { ensureSyntaxTree } from '@codemirror/language';
import { EditorState, StateEffect, Text, Transaction, type ChangeSpec } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { flushSync } from 'react-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { joinsVersion } from '../../components/markdown/editorJoin';
import MarkdownEditor from '../../components/markdown/MarkdownEditor';
import { livePreview } from '../../components/markdown/livePreview';
import { readRenderedText } from './anchorResolver';
import { changedBlocks, changedRanges, markChanged } from './changedBlocks';
import { ClashActionsContext, clashView, setClashes, type ClashActions, type ShownClash } from './clashView';
import type { PageVersion } from './pages';
import { readRenderedSource } from './renderedSource';
import { textEdits } from './savedText';

vi.mock('./renderedSource', { spy: true });

const actions: ClashActions = { agent: 'Build', writerSessionId: 'build-1', showDiff: vi.fn(), keepYours: vi.fn(), takeTheirs: vi.fn() };

const YOU: PageVersion['actor'] = { kind: 'user', id: null };

function versionOf(version: number, actor: PageVersion['actor'] = { kind: 'session', id: 'build-1' }): PageVersion {
  return {
    page_id: 'pg_1', version, sha256: '', base_version: version - 1, actor, summary: null, restored_from: null,
    created_at: new Date().toISOString(),
  };
}

/* happy-dom fires selectionchange inside CodeMirror's own update while the
   editor holds the real focus, which CodeMirror refuses. */
beforeEach(() => { vi.spyOn(EditorView.prototype, 'focus').mockImplementation(() => {}); });
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

interface Given { sourceMode?: boolean; separator?: '\n' | '\r\n' }

function open(doc: string, { sourceMode = false, separator = '\n' }: Given = {}) {
  const extensions = [clashView, changedBlocks];
  const editor = (source: boolean) => <ClashActionsContext.Provider value={actions}>
    <MarkdownEditor initialText={doc} separator={separator} docKey="pg_1" onChange={() => {}} onSave={() => {}} ariaLabel="Markdown"
      frontmatter readerPageId="pg_1" livePreview={livePreview} sourceMode={source} extensions={extensions} />
  </ClashActionsContext.Provider>;
  const { rerender } = render(editor(sourceMode));
  const view = EditorView.findFromDOM(document.querySelector<HTMLElement>('.cm-editor')!)!;
  parse(view);
  return { view, showSource: (source: boolean) => rerender(editor(source)) };
}

function parse(view: EditorView) {
  expect(ensureSyntaxTree(view.state, view.state.doc.length, 5_000)).not.toBeNull();
}

/* Runs `change`, and lets React and the labels' observers finish. */
async function settled(change: () => void) {
  await act(async () => { change(); });
}

/* Joins a version whose text is `next`, as the page's join does. */
async function join(view: EditorView, next: string, version = versionOf(6), effects: readonly StateEffect<unknown>[] = []) {
  const edits = textEdits(view.state.doc, Text.of(next.split('\n')));
  await settled(() => view.dispatch({
    changes: edits,
    effects: [markChanged.of({ version, ranges: changedRanges(edits) }), ...effects],
    annotations: [joinsVersion.of(true), Transaction.addToHistory.of(false)],
  }));
  parse(view);
}

async function edit(view: EditorView, changes: ChangeSpec, userEvent = 'input.type') {
  await settled(() => view.dispatch({ changes, userEvent }));
}

const at = (view: EditorView, words: string) => {
  const place = view.state.doc.toString().indexOf(words);
  expect(place).toBeGreaterThanOrEqual(0);
  return place;
};

/* The text of each block with a label, with the label in brackets. */
function labeled(view: EditorView): string[] {
  return [...view.contentDOM.querySelectorAll('.library-changed__label')].map((label) => {
    const block = label.closest('li, td, th, p, pre, h2, .cm-line, .cm-lp-block')!;
    const words = [...block.querySelectorAll('.library-changed__label')].map(({ textContent }) => textContent ?? '');
    return words.reduce((text, word) => text.replace(word, `[${word.trim()}] `), block.textContent ?? '').trim();
  });
}

/* Each line or drawn block beside a rule: its kind or its text, with the ends of the rule. */
function ruled(view: EditorView): string[] {
  return [...view.contentDOM.querySelectorAll<HTMLElement>('.library-changed')].map((el) => {
    const ends = ['first', 'last'].filter(end => el.classList.contains(`library-changed--${end}`)).join(' ');
    const line = view.state.doc.lineAt(view.posAtDOM(el)).text;
    return `${el.dataset.lpKind ?? line}: ${ends}`;
  });
}

const NEW = '[Build, just now:]';

describe('changedRanges', () => {
  it('gives each edit’s place in the new text, and an empty range for a deletion', () => {
    const before = Text.of(['One two three.', '', 'Gone.', '', 'Four five.']);
    const after = Text.of(['One 2 three.', '', 'Four five and six.']);
    const edits = textEdits(before, after);
    const ranges = changedRanges(edits);
    expect(edits.some(({ insert }) => insert.length === 0)).toBe(true);
    expect(ranges.map(({ from, to }) => after.sliceString(from, to))).toEqual(edits.map(({ insert }) => insert.toString()));
  });
});

describe('markChanged', () => {
  it('moves with changes that come after it', () => {
    const changes = EditorState.create({ doc: 'Hello there.' }).changes({ from: 0, insert: 'So: ' });
    const [moved] = StateEffect.mapEffects([markChanged.of({ version: versionOf(6), ranges: [{ from: 6, to: 11 }] })], changes);
    expect(moved.is(markChanged) && moved.value.ranges).toEqual([{ from: 10, to: 15 }]);
  });
});

describe('the blocks a version changed', () => {
  it.each([
    ['a paragraph', 'Wait for two seconds.\nThen go.', 'two', 'four', [`Wait for ${NEW} four seconds.`],
      ['Wait for four seconds.: first', 'Then go.: last']],
    ['a heading', '## What I recommend', 'recommend', 'advise', [`What I ${NEW} advise`], ['## What I advise: first last']],
    ['a list item', '- one\n- two\n- three', 'two', '2', [`\u2022 ${NEW} 2`], ['- 2: first last']],
    ['an item over a nested one', '- one\n  - two', 'one', '1', [`\u2022 ${NEW} 1`], ['- 1: first last']],
    ['a task', '- [ ] do it', '[ ]', '[x]', [`${NEW} do it`], ['- [x] do it: first last']],
    ['a quote', '> A retry\n> hides it.', 'hides', 'shows', [`${NEW} shows it.`], ['> A retry: first', '> shows it.: last']],
    ['a quote’s first line', '> A retry\n> hides it.', 'A', 'One', [`${NEW} One retry`], ['> One retry: first', '> hides it.: last']],
    ['a paragraph of a quote', '> One.\n>\n> Two.', 'Two', 'Both', [`${NEW} Both.`], ['> Both.: first last']],
    ['a numbered item', '1. one\n2. two', 'one', '1', [`1. ${NEW} 1`], ['1. 1: first last']],
    ['code', '```js\nlet a = 1;\n\ngo();\n```', 'go', 'stop', [`${NEW} stop();`],
      ['```js: first', 'let a = 1;: ', ': ', 'stop();: ', '```: last']],
  ])('have a rule beside them and one label: %s', async (_name, block, word, by, labels, rules) => {
    const doc = `Before.\n\n${block}\n\nAfter.`;
    const { view } = open(doc);
    await join(view, doc.replace(word, by));
    expect(labeled(view)).toEqual(labels);
    expect(ruled(view)).toEqual(rules);
  });

  it('have one each where a version adds several, and none for the text around them', async () => {
    const { view } = open('Before.\n\nAfter.');
    await join(view, 'Before.\n\nOne.\n\n- two\n- three\n\n```js\nfour();\n```\n\nAfter.');
    expect(labeled(view)).toEqual([`${NEW} One.`, `\u2022 ${NEW} two`, `\u2022 ${NEW} three`, `${NEW} four();`]);
    expect(ruled(view)).toEqual(['One.: first last', '- two: first last', '- three: first last', '```js: first', 'four();: ', '```: last']);
  });

  it('have one label where a version changes two places in one, before the first', async () => {
    const { view } = open('One two three four.');
    await join(view, 'One 2 three 4.');
    expect(labeled(view)).toEqual([`One ${NEW} 2 three 4.`]);
  });

  it('have none where a version only takes words out or adds blank lines', async () => {
    const { view } = open('One two three.\n\n```\nFour.\nFive.\n```');
    await join(view, 'One three.\n\n\n```\nFour.\n\nFive.\n```');
    expect(ruled(view)).toEqual([]);
    expect(labeled(view)).toEqual([]);
  });

  it('show as lines of Markdown where the editor shows it', async () => {
    const doc = '| a | b |\n| - | - |\n| c | d |\n\nAfter.';
    const { view } = open(doc, { sourceMode: true });
    await join(view, doc.replace('| d |', '| e |'));
    expect(labeled(view)).toEqual([`| c | ${NEW} e |`]);
    expect(ruled(view)).toEqual(['| a | b |: first', '| - | - |: ', '| c | e |: last']);
    await join(view, doc.replace('\n\n', '\n| f | g |\n\n'), versionOf(7));
    expect(labeled(view)).toEqual([`| c | ${NEW} d |`]);
    await join(view, view.state.sliceDoc().replace('\n\n', '\n| h | i |\n\n'), versionOf(8, YOU));
    expect(labeled(view)).toEqual(['| [You, just now:] h | i |']);
  });
});

describe('the label’s place', () => {
  it.each([
    ['a changed ending', 'The cat sat.', 'The cats sat.', `The ${NEW} cats sat.`],
    ['a changed full stop', 'Wait two seconds.', 'Wait two seconds!', `Wait two ${NEW} seconds!`],
    ['words added after a comma', 'Wait two.', 'Wait two, then four.', `Wait two, ${NEW} then four.`],
    ['a sentence added after another', 'Retry it?', 'Retry it? I suggest no.', `Retry it? ${NEW} I suggest no.`],
    ['a link’s address', 'See [the page](https://e.com/a) now.', 'See [the page](https://e.com/b) now.', `See ${NEW} the page now.`],
    ['words of a link', 'See [the page](https://e.com) now.', 'See [the new page](https://e.com) now.', `See ${NEW} the new page now.`],
    ['inline code', 'Run `make all` now.', 'Run `make some` now.', `Run ${NEW} make some now.`],
    ['struck words', 'Do ~~one thing~~ now.', 'Do ~~one more thing~~ now.', `Do ${NEW} one more thing now.`],
    ['a bare address', 'See https://e.com/a now.', 'See https://e.com/b now.', `See ${NEW} https://e.com/b now.`],
    ['the address of an image in a line', 'See ![a shot](images/a.png) now.', 'See ![a shot](images/b.png) now.', `See ${NEW} a shot now.`],
    ['an HTML tag', 'Press <kbd class="a">K</kbd> now.', 'Press <kbd class="b">K</kbd> now.', `Press ${NEW} <kbd class="b">K</kbd> now.`],
    ['an entity', 'One &amp; two.', 'One &lt; two.', `One ${NEW} &lt; two.`],
    ['a line added to a quote', '> One.', '> One.\n> Two.', `${NEW} Two.`],
    ['a quote mark before the word', 'He said.', 'He said “go” twice.', `He said ${NEW} “go” twice.`],
    ['a heading’s level', '## Plan', '### Plan', `${NEW} Plan`],
  ])('is before the first changed word: %s', async (_name, before, after, label) => {
    const { view } = open(`Top.\n\n${before}`);
    await join(view, `Top.\n\n${after}`);
    expect(labeled(view)).toEqual([label]);
  });

  it('is before the brackets of an address where the editor shows the Markdown', async () => {
    const { view } = open('See <https://e.com/a> now.', { sourceMode: true });
    await join(view, 'See <https://e.com/b> now.');
    expect(labeled(view)).toEqual([`See ${NEW} <https://e.com/b> now.`]);
  });

  it('is the same in a file whose lines end in \\r\\n', async () => {
    const { view } = open('One.\r\n\r\nTwo.', { separator: '\r\n' });
    await join(view, 'One.\n\nAdded here.\n\nTwo.');
    expect(labeled(view)).toEqual([`${NEW} Added here.`]);
  });
});

const PAGE = `Before.

| Answer | Retry |
| --- | --- |
| 404 | [see][r] |

## Needs your word

- How many? I use \`two\` here.
- Should a 404 retry too?

## End

[r]: https://e.com
`;

/* The blocks that live preview draws, without their labels. */
const shownText = (view: EditorView) => [...view.contentDOM.querySelectorAll('.cm-lp-block')].map(block => readRenderedText(block as HTMLElement).text);

describe('a block that live preview draws', () => {
  it('has no label of its own while its lines show', async () => {
    const { view } = open(PAGE);
    await join(view, PAGE.replace('Answer', 'Code'));
    expect(labeled(view)).toEqual([`${NEW} Code`]);
    await settled(() => view.dispatch({ selection: { anchor: at(view, '404') }, userEvent: 'select' }));
    expect(labeled(view)).toEqual([`| ${NEW} Code | Retry |`]);
    expect(ruled(view)).toHaveLength(3);
  });

  it('has one rule and one label, before its first changed word', async () => {
    const { view } = open(PAGE);
    await join(view, PAGE.replace('retry too?', 'retry too? I suggest no.').replace('[see]', '[now see]'));
    expect(ruled(view)).toEqual(['table: first last', 'needsWord: first last']);
    expect(labeled(view)).toEqual([expect.stringMatching(/^\[Build, just now:\] now see/), `Should a 404 retry too? ${NEW} I suggest no.`]);
  });

  it.each([
    ['inline code', '`one two`', '`one 2`', 'one 2'],
    ['a link', '[one two](https://e.com)', '[one 2](https://e.com)', 'one 2'],
    ['struck words', '~~one two~~', '~~one 2~~', 'one 2'],
    ['a formula', '\\\\(a + b\\\\)', '\\\\(a + c\\\\)', 'a+c'],
    ['a link with code in it', '[`one two`](https://e.com)', '[`one 2`](https://e.com)', 'one 2'],
  ])('has the label before all of %s', async (_name, before, after, shown) => {
    const page = PAGE.replace('`two`', before.replaceAll('\\\\', '\\'));
    const { view } = open(page);
    await join(view, page.replace(before.replaceAll('\\\\', '\\'), after.replaceAll('\\\\', '\\')));
    const label = view.contentDOM.querySelector('.library-changed__label')!;
    expect(label.previousSibling?.textContent).toBe('How many? I use ');
    expect(label.nextSibling).toBeInstanceOf(Element);
    expect(label.nextSibling?.textContent).toContain(shown);
  });

  it('has the label within a code block’s lines', async () => {
    const page = PAGE.replace('\n## End', '\n```\nlet a = 1;\n```\n\n## End');
    const { view } = open(page);
    await join(view, page.replace('a = 1', 'a = 2'));
    expect(labeled(view)).toEqual([expect.stringContaining(`let a = ${NEW} 2;`)]);
  });

  it.each([
    ['a diagram', '```mermaid\ngraph LR\nA --> B\n```', 'B', 'C', false],
    ['an image', '![a shot](images/a.png)', 'a.png', 'b.png', true],
    ['Properties', '---\ntitle: One\n---', 'One', 'Two', true],
  ])('has the label over it: %s', async (_name, block, word, by, asLine) => {
    const { view } = open(`${block}\n\nAfter.`);
    await join(view, `${block.replace(word, by)}\n\nAfter.`);
    const drawn = view.contentDOM.querySelector('.cm-lp-block')!;
    const label = drawn.querySelector('.library-changed__label')!;
    expect(drawn.textContent?.startsWith(label.textContent!)).toBe(true);
    expect(label.closest('[data-mermaid-source], [role="img"], .cm-lp-properties')).toBeNull();
    expect(label.classList.contains('library-changed__label--over')).toBe(asLine);
    expect(ruled(view)).toHaveLength(1);
  });

  it('keeps its text whole when a later version draws it again', async () => {
    const { view } = open(PAGE);
    let next = PAGE.replace('retry too?', 'retry too? I suggest no.');
    await join(view, next);
    next = next.replace('Should a 404 retry too? I suggest no.', 'Should a 500 retry too? I suggest one.');
    await join(view, next, versionOf(7, YOU));
    expect(labeled(view)).toEqual(['Should a [You, just now:] 500 retry too? I suggest one.']);
    next = `First.\n\n${next.replace('How many?', 'How often?')}`;
    await join(view, next, versionOf(8));
    expect(labeled(view)).toEqual([`${NEW} First.`, `How ${NEW} often? I use two here.`]);
    expect(shownText(view)[1]).toBe('Needs your word How often? I use two here. Should a 500 retry too? I suggest one.');
  });

  it('is read again only when its text or its mark changes', async () => {
    const { view } = open(PAGE);
    await join(view, PAGE.replace('retry too?', 'retry too? I suggest no.'));
    vi.mocked(readRenderedSource).mockClear();
    await edit(view, { from: 0, insert: 'x' });
    expect(readRenderedSource).not.toHaveBeenCalled();
    expect(labeled(view)).toEqual([`Should a 404 retry too? ${NEW} I suggest no.`]);
  });

  it('keeps its text whole when versions join right after each other', async () => {
    const { view } = open(PAGE);
    await join(view, PAGE.replace('retry too?', 'retry too? I suggest no.'));
    const texts = ['Should a 500 retry too? I suggest no.', 'Should a 503 retry too? I suggest no.'];
    await act(async () => {
      for (const [index, text] of texts.entries()) {
        act(() => {
          const from = at(view, 'Should');
          view.dispatch({
            changes: { from, to: view.state.doc.lineAt(from).to, insert: text },
            effects: markChanged.of({ version: versionOf(7 + index, YOU), ranges: [{ from: from + 9, to: from + 12 }] }),
            annotations: joinsVersion.of(true),
          });
        });
      }
    });
    expect(labeled(view)).toEqual(['Should a [You, just now:] 503 retry too? I suggest no.']);
  });

  it('says who changed it last when a version writes the same text again', async () => {
    const { view } = open(PAGE);
    await join(view, PAGE.replace('404 |', '500 |'));
    const from = at(view, '| Answer');
    const to = at(view, '\n\n## Needs');
    await settled(() => view.dispatch({
      changes: { from, to, insert: view.state.sliceDoc(from, to) },
      effects: markChanged.of({ version: versionOf(7, YOU), ranges: [{ from, to }] }),
      annotations: joinsVersion.of(true),
    }));
    expect(labeled(view)).toEqual(['[You, just now:] Answer']);
  });

  it('keeps its label in place when a newer version takes words out after it', async () => {
    const { view } = open(PAGE);
    await join(view, PAGE.replace('many', 'often'));
    await join(view, view.state.sliceDoc().replace(' retry too', ' too'), versionOf(7, YOU));
    expect(labeled(view)).toEqual([`How ${NEW} often? I use two here.`]);
  });

  it('is as before when a newer version takes out the words of its mark', async () => {
    const { view } = open(PAGE);
    await join(view, PAGE.replace('I use', 'I gladly use'));
    expect(labeled(view)).toEqual([`How many? I ${NEW} gladly use two here.`]);
    await join(view, PAGE, versionOf(7));
    expect(ruled(view)).toEqual([]);
    expect(view.contentDOM.querySelector('.library-changed__label')).toBeNull();
    expect(shownText(view)[1]).toBe('Needs your word How many? I use two here. Should a 404 retry too?');
  });

  /* React writes the text node again that the label cut in two. */
  describe('whose text React writes again', () => {
    const taken = PAGE.replace('I use', 'I take');
    const bold = taken.replace('take', '**take**');
    const whole = 'Needs your word How many? I take two here. Should a 404 retry too?';

    it('keeps it whole', async () => {
      const { view } = open(PAGE);
      await join(view, taken);
      await join(view, bold, versionOf(7));
      expect(labeled(view)).toEqual([`How many? I ${NEW} take two here.`]);
      expect(shownText(view)[1]).toBe(whole);
    });

    it.each([
      ['goes to another item', bold.replace('too?', 'again?'), whole.replace('too?', 'again?'), 1],
      ['goes', bold.replace('**take** ', ''), whole.replace('take ', ''), 0],
    ])('keeps it whole when the label %s before its observer runs', async (_name, next, text, labels) => {
      const { view } = open(PAGE);
      await join(view, taken);
      await act(async () => {
        for (const [index, to] of [bold, next].entries()) {
          const edits = textEdits(view.state.doc, Text.of(to.split('\n')));
          view.dispatch({
            changes: edits,
            effects: markChanged.of({ version: versionOf(7 + index), ranges: changedRanges(edits) }),
            annotations: joinsVersion.of(true),
          });
          flushSync(() => {});
        }
      });
      expect(shownText(view)[1]).toBe(text);
      expect(labeled(view)).toHaveLength(labels);
    });
  });

  it('is as before once its mark goes', async () => {
    const { view } = open(PAGE);
    await join(view, PAGE.replace('retry too?', 'retry too? I suggest no.'));
    await edit(view, { from: at(view, 'I suggest no.'), insert: 'Well, ' });
    expect(ruled(view)).toEqual([]);
    const items = view.contentDOM.querySelectorAll('[data-needs-word-section] li');
    expect(items[1].textContent).toBe('Should a 404 retry too? Well, I suggest no.');
    expect(items[1].childNodes).toHaveLength(1);
  });

  it('keeps the marks of its items apart while it shows as source', async () => {
    const { view } = open(PAGE);
    await join(view, PAGE.replace('many', 'often').replace('retry too?', 'retry again?'));
    await edit(view, { from: at(view, 'often'), insert: 'very ' });
    expect(labeled(view)).toEqual([`Should a 404 retry ${NEW} again?`]);
  });
});

describe('a mark', () => {
  const doc = 'One two.\n\nThree four\nfive six.\n\nSeven eight.\n\nLast.';
  const joined = 'One 2.\n\nThree 4\nfive six.\n\nSeven 8.\n\nLast.';
  const all = [`One ${NEW} 2.`, `Three ${NEW} 4`, `Seven ${NEW} 8.`];

  async function marked(given?: Given) {
    const { view } = open(doc, given);
    await join(view, joined);
    expect(labeled(view)).toEqual(all);
    return view;
  }

  it.each([
    ['types in it', { word: 'Three', insert: 'x' }],
    ['types on its other line', { word: 'five six.', insert: 'x', end: true }],
    ['takes a word out of it', { word: 'hree', remove: 4 }],
    ['types a line right under it', { word: 'five six.', insert: '\nMore.', end: true }],
    ['splits it', { word: 'five', insert: '\n' }],
  ])('goes when the user %s, and the others stay', async (_name, { word, insert, remove = 0, end }: {
    word: string; insert?: string; remove?: number; end?: boolean;
  }) => {
    const view = await marked();
    const from = at(view, word) + (end ? word.length : 0);
    await edit(view, { from, to: from + remove, insert });
    expect(labeled(view)).toEqual([all[0], all[2]]);
  });

  it('goes only from the block that the user edits among those a version added at once', async () => {
    const { view } = open('Before.');
    await join(view, 'Before.\n\nOne.\n\nTwo.\n\nThree.');
    await edit(view, { from: at(view, 'Two') + 1, insert: 'x' });
    expect(labeled(view)).toEqual([`${NEW} One.`, `${NEW} Three.`]);
  });

  /* Each key cuts the marks around the block, and a cut leaves no empty ones. */
  it('costs no more with every key the user types', async () => {
    const view = await marked();
    await settled(() => {
      for (let key = 0; key < 24; key += 1) view.dispatch({ changes: { from: at(view, 'five'), insert: 'x' }, userEvent: 'input.type' });
    });
    expect(labeled(view)).toEqual([all[0], all[2]]);
  });

  it('goes from both paragraphs that the user joins', async () => {
    const view = await marked();
    await edit(view, { from: at(view, '\nSeven'), to: at(view, 'Seven') }, 'delete.backward');
    expect(labeled(view)).toEqual([all[0]]);
  });

  it('goes from the paragraphs over and under a line that the user fills between them', async () => {
    const view = await marked();
    await edit(view, { from: at(view, '\nThree'), insert: 'More.' });
    expect(labeled(view)).toEqual([all[2]]);
  });

  it('stays when the user opens a new line over or under its block', async () => {
    const view = await marked();
    await edit(view, { from: at(view, 'Three'), insert: '\n' });
    await edit(view, { from: at(view, 'six.') + 4, insert: '\n' });
    expect(labeled(view)).toEqual(all);
    expect(ruled(view)).toHaveLength(4);
  });

  it('doesn’t spread to paragraphs that the user types over or under its block', async () => {
    const { view } = open('One.\n\nTwo.');
    await join(view, 'One.\n\nNew.\n\nTwo.');
    await edit(view, { from: at(view, 'New.') + 4, insert: '\n\n' });
    await edit(view, { from: at(view, 'New.') + 6, insert: 'Under.' });
    await edit(view, { from: at(view, 'New.'), insert: '\n\n' });
    await edit(view, { from: at(view, 'New.') - 2, insert: 'Over.' });
    expect(view.state.sliceDoc()).toBe('One.\n\nOver.\n\nNew.\n\nUnder.\n\nTwo.');
    expect(labeled(view)).toEqual([`${NEW} New.`]);
  });

  it('moves with the text around it', async () => {
    const view = await marked();
    const labels = [...view.contentDOM.querySelectorAll('.library-changed__label')];
    await edit(view, { from: 0, insert: 'New.\n\n' });
    expect(labeled(view)).toEqual(all);
    expect([...view.contentDOM.querySelectorAll('.library-changed__label')]).toEqual(labels);
  });

  it('never comes back by an undo or a redo', async () => {
    const view = await marked();
    await edit(view, { from: at(view, 'Three'), insert: 'x' });
    await settled(() => { undo(view); });
    expect(view.state.sliceDoc()).toBe(joined);
    expect(labeled(view)).toEqual([all[0], all[2]]);
    await settled(() => { redo(view); });
    await settled(() => { undo(view); });
    expect(labeled(view)).toEqual([all[0], all[2]]);
  });

  it('goes when an undo changes its block', async () => {
    const { view } = open(doc);
    await edit(view, { from: at(view, 'Seven'), insert: 'x' });
    await join(view, joined.replace('Seven', 'xSeven'));
    await settled(() => { undo(view); });
    expect(view.state.sliceDoc()).toBe(joined);
    expect(labeled(view)).toEqual([all[0], all[1]]);
  });

  it('gives way to a newer version’s in its block, and stays in the others', async () => {
    const view = await marked();
    await join(view, joined.replace('Three', 'Now three'), versionOf(7, YOU));
    expect(labeled(view)).toEqual([all[0], '[You, just now:] Now three 4', all[2]]);
  });

  it('stays when a newer version only takes other words out of its block', async () => {
    const view = await marked();
    await join(view, joined.replace('\nfive six', '\nsix'), versionOf(7, YOU));
    expect(labeled(view)).toEqual(all);
  });

  it('goes with words that a newer version takes out', async () => {
    const view = await marked();
    await join(view, joined.replace(' 8', ''), versionOf(7));
    expect(labeled(view)).toEqual([all[0], all[1]]);
  });

  it('doesn’t show in an open clash', async () => {
    const { view } = open(doc);
    const from = joined.indexOf('Three');
    const clash: ShownClash = {
      id: 'c1', from, to: joined.indexOf('\n\nSeven'), empty: false, theirs: ['Theirs.'], version: versionOf(6), merged: { kind: 'none' },
    };
    await join(view, joined, versionOf(6), [setClashes.of([clash])]);
    expect(labeled(view)).toEqual([all[0], all[2]]);
    expect(ruled(view)).toHaveLength(2);
  });

  /* In live preview the caret's own marks draw the editor again after a
     composition (caretSpan.ts), so this shows the Markdown. */
  it('stays through a composition in its block, and goes after it', async () => {
    const view = await marked({ sourceMode: true });
    const composing = vi.spyOn(view, 'composing', 'get').mockReturnValue(true);
    await edit(view, { from: at(view, 'Three'), insert: 'k' }, 'input.type.compose');
    await settled(() => view.dispatch({}));
    expect(labeled(view)).toEqual([all[0], `k${all[1]}`, all[2]]);
    composing.mockReturnValue(false);
    vi.useFakeTimers();
    view.contentDOM.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }));
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(labeled(view)).toEqual([all[0], all[2]]);
  });
});

/* Every key draws the marks again, so a long page would slow down if each
   changed block read every change. */
it('reads the text of each change once', async () => {
  const blocks = Array.from({ length: 15 }, (_, index) => `Line ${index}.`);
  const { view } = open(blocks.join('\n\n'));
  await join(view, blocks.map(block => block.replace('Line', 'Row')).join('\n\n'));
  expect(labeled(view)).toHaveLength(15);
  const read = vi.spyOn(view.state.doc, 'sliceString');
  view.dispatch({});
  expect(read.mock.calls.length).toBeLessThan(100);
});

describe('the label', () => {
  it('stands before the caret at its place', async () => {
    const { view } = open('One two.');
    await join(view, 'One 2.');
    const { node, offset } = view.domAtPos(at(view, '2.'));
    const caret = document.createRange();
    caret.setStart(node, offset);
    expect(caret.comparePoint(view.contentDOM.querySelector('.library-changed__label')!, 0)).toBe(-1);
  });

  it('tells its age anew without a change to the editor', async () => {
    vi.useFakeTimers();
    const { view } = open('One two.');
    const dispatch = vi.spyOn(view, 'dispatch');
    await join(view, 'One 2.');
    const { state } = view;
    dispatch.mockClear();
    await act(async () => { await vi.advanceTimersByTimeAsync(4 * 60_000); });
    expect(labeled(view)).toEqual(['One [Build, 4 min ago:] 2.']);
    expect(view.state).toBe(state);
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('leaves no clock running once it goes', async () => {
    vi.useFakeTimers();
    const { view, showSource } = open(PAGE);
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
    const running = vi.getTimerCount();
    await join(view, PAGE.replace('Before', 'Now').replace('retry too?', 'retry too? I suggest no.'));
    expect(vi.getTimerCount()).toBeGreaterThan(running);
    await act(async () => { showSource(true); });
    await edit(view, { from: 0, insert: 'x' });
    await edit(view, { from: at(view, 'I suggest no'), insert: 'x' });
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
    expect(vi.getTimerCount()).toBe(running);
  });

  it('lets a press through to the editor', async () => {
    const { view } = open('One two.');
    await join(view, 'One 2.');
    const pressed = vi.fn(() => true);
    view.dispatch({ effects: StateEffect.appendConfig.of(EditorView.domEventHandlers({ mousedown: pressed })) });
    const label = view.contentDOM.querySelector('.library-changed__label')!;
    label.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
    expect(pressed).toHaveBeenCalled();
  });

  it('is no text of the page', async () => {
    const { view } = open(PAGE);
    const next = PAGE.replace('Before', 'Now').replace('retry too?', 'retry too? I suggest no.');
    await join(view, next);
    expect(labeled(view)).toHaveLength(2);
    const { text } = readRenderedText(view.contentDOM);
    expect(text).toContain('Should a 404 retry too? I suggest no.');
    expect(text).not.toContain('Build');
  });

  /* happy-dom does no layout, so these read the stylesheet. */
  it('can’t be selected, and the rule’s room leaves the text in its place', () => {
    const css = readFileSync(resolve(process.cwd(), 'src/renderer/cowork/factory/library/changed-blocks.css'), 'utf8');
    const ruleOf = (selector: string) => css.split('}').find(rule => rule.includes(`${selector} {`)) ?? '';
    expect(ruleOf('\n.library-changed__label')).toContain('user-select: none;');
    const room = ruleOf('.cm-live-preview .cm-scroller');
    expect(room).toContain('margin-inline-start: -12px;');
    expect(room).toContain('padding-inline-start: 12px;');
  });
});
