import { history, redo, undo, undoDepth } from '@codemirror/commands';
import { EditorState, Text, Transaction, type StateCommand } from '@codemirror/state';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import { mapSavedText, textEdits } from './savedText';

const at = (text: string, words: string) => {
  const from = text.indexOf(words);
  if (from < 0) throw new Error(`no "${words}"`);
  return { from, to: from + words.length };
};

const PAGE = 'One two three.\n\nFour five six.\n\nSeven eight nine.\n';

describe('mapSavedText', () => {
  it('keeps every place while nothing changed', () => {
    const map = mapSavedText(PAGE, PAGE);
    expect(map.toSaved(at(PAGE, 'five'))).toEqual(at(PAGE, 'five'));
    expect(map.toDraft(at(PAGE, 'five'))).toEqual(at(PAGE, 'five'));
  });

  it('finds saved words around, before and after an edit', () => {
    const draft = PAGE.replace('five', 'brand new five and').replace('One ', 'Zero\n\nOne ');
    const map = mapSavedText(PAGE, draft);
    for (const words of ['two three', 'Four', 'six', 'Seven eight nine']) {
      expect(map.toSaved(at(draft, words))).toEqual(at(PAGE, words));
      expect(map.toDraft(at(PAGE, words))).toEqual(at(draft, words));
    }
  });

  it('answers null for words the draft typed, changed, or cut text out of', () => {
    const typed = PAGE.replace('five', 'five extra');
    expect(mapSavedText(PAGE, typed).toSaved(at(typed, 'extra'))).toBeNull();
    expect(mapSavedText(PAGE, typed).toSaved(at(typed, 'five extra six'))).toBeNull();
    const cut = PAGE.replace('five ', '');
    expect(mapSavedText(PAGE, cut).toSaved(at(cut, 'Four six'))).toBeNull();
    expect(mapSavedText(PAGE, cut).toSaved(at(cut, 'Four'))).toEqual(at(PAGE, 'Four'));
    const whole = PAGE.replace('Four five six.\n\n', '');
    expect(mapSavedText(PAGE, whole).toSaved(at(whole, 'three.\n\nSeven'))).toBeNull();
  });

  it('keeps the part of a passage the draft still holds, and none of one it deleted', () => {
    const draft = PAGE.replace('Four five', 'Four');
    const map = mapSavedText(PAGE, draft);
    expect(map.toDraft(at(PAGE, 'five'))).toBeNull();
    const rest = map.toDraft(at(PAGE, 'Four five'));
    expect(rest && draft.slice(rest.from, rest.to).trim()).toBe('Four');
  });

  it('keeps a passage on its words when marks go around them', () => {
    const draft = PAGE.replace('five', '**five**');
    const map = mapSavedText(PAGE, draft);
    expect(map.toDraft(at(PAGE, 'five'))).toEqual(at(draft, 'five'));
    expect(map.toSaved(at(draft, 'five'))).toEqual(at(PAGE, 'five'));
  });

  it('stays inside both texts where the draft changes the last line\'s end', () => {
    /* The draft typed a final line break, which the saved text doesn't hold. */
    const typed = mapSavedText('One two.', 'One two.\n');
    expect(typed.toSaved({ from: 4, to: 9 })).toBeNull();
    expect(typed.toSaved({ from: 4, to: 8 })).toEqual({ from: 4, to: 8 });
    expect(typed.placeInDraft(8)).toBeLessThanOrEqual(9);
    const longer = 'One two.\n\nThree.\n';
    const cut = mapSavedText(longer, 'One two.');
    expect(cut.toDraft({ from: 4, to: longer.length })).toEqual({ from: 4, to: 8 });
    expect(cut.placeInDraft(longer.length)).toBe(8);
  });

  it('finds an edited paragraph\'s words when another paragraph goes in above it', () => {
    const draft = PAGE.replace('Four five six.', 'Brand new text.\n\nFour five and six.');
    const map = mapSavedText(PAGE, draft);
    expect(map.toDraft(at(PAGE, 'Four five'))).toEqual(at(draft, 'Four five'));
    expect(map.toSaved(at(draft, 'Brand new text.'))).toBeNull();
  });

  /* A 100 KB page with single words replaced far apart, as a user's pass
     over it leaves. A word diff of the whole page read 67% of it as changed
     after three. */
  const guide = readFileSync('docs/factory/getting-started.md', 'utf8').replaceAll('\r', '');
  const long = guide.repeat(Math.ceil(100_000 / guide.length)).slice(0, 100_000);
  const edited = (count: number) => {
    const words = [...long.matchAll(/[A-Za-z]{4,}/g)];
    const step = Math.floor(words.length / count);
    const picked = words.filter((_, index) => index % step === 0).slice(0, count);
    let draft = '';
    let from = 0;
    for (const word of picked) {
      draft += long.slice(from, word.index) + 'rewritten';
      from = word.index + word[0].length;
    }
    return { draft: draft + long.slice(from), kept: words.filter(word => !picked.includes(word)) };
  };

  it.each([[3, 0.001], [20, 0.001], [100, 0.01]])('finds nearly every untouched word after %i edits', (count, missed) => {
    const { draft, kept } = edited(count);
    const map = mapSavedText(long, draft);
    let lost = 0;
    for (const word of kept) {
      const range = { from: word.index, to: word.index + word[0].length };
      const shown = map.toDraft(range);
      if (!shown || shown.to - shown.from !== word[0].length || map.toSaved(shown)?.from !== range.from) lost += 1;
    }
    expect(lost / kept.length).toBeLessThanOrEqual(missed);
  });

  it('never maps to other words, however many edits', () => {
    const { draft } = edited(1_000);
    const map = mapSavedText(long, draft);
    for (const word of draft.matchAll(/\S+/g)) {
      const saved = map.toSaved({ from: word.index, to: word.index + word[0].length });
      if (saved) expect(long.slice(saved.from, saved.to)).toBe(word[0]);
    }
  });
});

describe('textEdits', () => {
  const doc = (text: string) => Text.of(text.split('\n'));
  /* The document after the edits, with a caret that stood at `caret`. */
  const edited = (from: Text, to: Text, caret = 0) => {
    const state = EditorState.create({ doc: from, selection: { anchor: caret } });
    return state.update({ changes: textEdits(from, to) }).state;
  };

  it('changes only the words that differ, and nothing on equal texts', () => {
    expect(textEdits(doc(PAGE), doc(PAGE))).toEqual([]);
    expect(textEdits(doc(PAGE), doc(PAGE.replace('five', 'fifty').replace('nine', 'ten')))).toEqual([
      { ...at(PAGE, 'five'), insert: doc('fifty') },
      { ...at(PAGE, 'nine'), insert: doc('ten') },
    ]);
  });

  it('keeps a paragraph\'s words in place when another goes in above it', () => {
    const to = PAGE.replace('Four five six.', 'Brand new text.\n\nFour five six, revised.');
    expect(textEdits(doc(PAGE), doc(to))).toEqual([
      { from: 15, to: 15, insert: doc('\nBrand new text.\n') },
      { from: at(PAGE, 'six').to, to: at(PAGE, 'six').to, insert: doc(', revised') },
    ]);
  });

  interface ShapeCase {
    change: string;
    from: string[];
    to: string[];
  }
  const SHAPES: ShapeCase[] = [
    { change: 'a paragraph above the first', from: ['One.'], to: ['New.', '', 'One.'] },
    { change: 'a paragraph below the last', from: ['One.'], to: ['One.', '', 'New.'] },
    { change: 'a paragraph below a final line break', from: ['One.', ''], to: ['One.', '', 'New.', ''] },
    { change: 'the first text of an empty page', from: [''], to: ['One.', '', 'Two.', ''] },
    { change: 'the end of all text', from: ['One.', '', 'Two.', ''], to: [''] },
    { change: 'an added final line break', from: ['One.'], to: ['One.', ''] },
    { change: 'a removed final line break', from: ['One.', ''], to: ['One.'] },
    { change: 'a rewritten first line and a removed last one', from: ['One.', 'Two.', 'Three.'], to: ['Other words.', 'Two.'] },
    { change: 'a word at the very start and the very end', from: ['two three'], to: ['one two three four'] },
    { change: 'a removed first paragraph', from: ['One.', '', 'Two.'], to: ['Two.'] },
    { change: 'a new last line under a removed one', from: ['b', ''], to: ['', ''] },
    { change: 'new last lines after a removed first one', from: ['x', '', ''], to: ['', 'new', '', ''] },
    { change: 'a rewritten last line that ends the page anew', from: ['ba'], to: ['a', ''] },
    { change: 'lines that all give way to one with a stray line feed', from: ['', '\ra'], to: ['\na'] },
    { change: 'a line break that turns into a stray line feed', from: ['One.', 'Two.'], to: ['One.\nTwo.'] },
    { change: 'a stray line feed that turns into a line break', from: ['One.\nTwo.', ''], to: ['One.', 'Two.', ''] },
    { change: 'a stray line feed that turns into a character of two UTF-16 units', from: ['old\nname'], to: ['old\u{10330}name'] },
    { change: 'words beside stray line breaks', from: ['a\rb\nc d', 'e'], to: ['a\rb\nc new d', '\n', 'e\r'] },
  ];

  it.each(SHAPES)('gives exactly the other text for $change', ({ from, to }) => {
    expect(edited(Text.of(from), Text.of(to)).doc.toJSON()).toEqual(to);
    expect(edited(Text.of(to), Text.of(from)).doc.toJSON()).toEqual(from);
  });

  it('keeps the caret on its line when a paragraph goes in above or below it, or goes away', () => {
    const paragraphs = ['One.', 'Two.', 'Three.'];
    const from = doc(paragraphs.join('\n\n'));
    for (let place = 0; place <= paragraphs.length; place += 1) {
      const to = doc([...paragraphs.slice(0, place), 'New.', ...paragraphs.slice(place)].join('\n\n'));
      for (const text of paragraphs) {
        const { from: start, to: end } = at(from.toString(), text);
        const ends = { from: at(to.toString(), text).from, to: at(to.toString(), text).to };
        expect(edited(from, to, end).selection.main.head).toBe(ends.to);
        expect(edited(to, from, ends.to).selection.main.head).toBe(end);
        /* No line stands above the first one, so a caret at the very start
           of the text stays there, unless the editor's join() moves it. */
        expect(edited(from, to, start).selection.main.head).toBe(start === 0 ? 0 : ends.from);
        expect(edited(to, from, ends.from).selection.main.head).toBe(start);
      }
    }
  });

  it('keeps the caret on an empty last line when lines go in below it', () => {
    for (const from of ['One.\n', 'One.\n\n', '- one\n\n']) {
      expect(edited(doc(from), doc(`${from}\nNew.\n`), from.length).selection.main.head).toBe(from.length);
    }
    /* With no line break of its own above it, the new line goes in above. */
    expect(edited(doc('- one\n'), doc('- one\n- new\n'), 6).selection.main.head).toBe(12);
  });

  it('takes the caret on an empty last line below a section that takes that line\'s place', () => {
    const section = '## Next\n\nMore.\n\n- one\n';
    /* The section goes in above that line, in one change. */
    expect(textEdits(doc('One.\n\n'), doc(`One.\n\n${section}`))).toEqual([{ from: 5, to: 5, insert: doc(`\n${section.trimEnd()}`) }]);
    for (const from of ['One.\n\n', 'One.\n\n\n']) {
      for (const to of [`One.\n\n${section}`, `One, new.\n\n${section}`, `One.\n\n${section}\n`]) {
        const { doc: after, selection } = edited(doc(from), doc(to), from.length);
        expect(after.toString()).toBe(to);
        expect(selection.main.head).toBe(to.length);
      }
    }
    /* A caret on the blank line above that one stays on a blank line. */
    const above = edited(doc('One.\n\n\n'), doc(`One.\n\n${section}`), 6);
    expect(above.doc.lineAt(above.selection.main.head).text).toBe('');
    /* With no line break after the section, its last line is the new last line. */
    const open = section.trimEnd();
    expect(edited(doc('One.\n\n'), doc(`One.\n\n${open}`), 6).selection.main.head).toBe(6 + open.indexOf('- one'));
  });

  it('keeps the caret on an empty last line that is still in its place above a new section', () => {
    const section = '\n## Next\n\nMore.\n';
    expect(edited(doc('One.\n\n'), doc(`One.\n\n\n${section}`), 6).selection.main.head).toBe(6);
    expect(edited(doc('One.\n'), doc(`One, new.\n${section}`), 5).selection.main.head).toBe(10);
  });

  it('keeps the caret at the start of a line when a blank line goes in above it', () => {
    expect(edited(doc('One.\nTwo.'), doc('One.\n\nTwo.'), 5).selection.main.head).toBe(6);
  });

  it('keeps the caret at the start of a line that the edits rewrite', () => {
    const from = Text.of(['', '.', 'x', '']);
    expect(edited(from, Text.of(['', '', 'x']), 1).selection.main.head).toBe(1);
  });

  /* mulberry32, as in threeWayMerge.test.ts. */
  function seeded(seed: number): () => number {
    let state = seed >>> 0;
    return () => {
      state = (state + 0x6d2b79f5) >>> 0;
      let t = state;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  it('gives the exact text and keeps every undo step outside the undo history, across seeded pages', () => {
    const random = seeded(5921);
    const pick = <T,>(values: readonly T[]) => values[Math.floor(random() * values.length)];
    for (let run = 0; run < 400; run += 1) {
      const page = Array.from({ length: 1 + Math.floor(random() * 6) }, (_, index) => pick([
        '', `Line ${index} holds a few words.`, `- item ${index}`, `Stray\nbreak ${index}\rhere.`,
      ]));
      let state = EditorState.create({ doc: Text.of(page), extensions: [history({ newGroupDelay: 0 })] });
      const apply: Parameters<StateCommand>[0]['dispatch'] = transaction => { state = transaction.state; };
      /* The user types a word at the end of up to three lines. */
      const typed = 1 + Math.floor(random() * 3);
      for (let step = 0; step < typed; step += 1) {
        const line = state.doc.line(1 + Math.floor(random() * state.doc.lines));
        apply(state.update({ changes: { from: line.to, insert: ` mine${step}` }, userEvent: 'input.type' }));
      }
      const mine = state.doc.toJSON();
      const steps = undoDepth(state);
      /* The other side adds, removes and rewrites lines the user left alone. */
      const joined = mine.flatMap(line => {
        const kind = random();
        const kept = line.includes('mine') || kind > 0.4 ? [line] : kind > 0.2 ? [`${line} theirs`] : [];
        return random() < 0.2 ? [...kept, pick(['', 'theirs', '- their\nitem'])] : kept;
      });
      const target = Text.of(joined.length > 0 ? joined : ['']);
      const context = JSON.stringify({ mine, joined });
      apply(state.update({ changes: textEdits(state.doc, target), annotations: Transaction.addToHistory.of(false) }));
      expect(state.doc.eq(target), context).toBe(true);
      expect(undoDepth(state), context).toBe(steps);
      while (undo({ state, dispatch: apply }));
      const words = (text: Text, side: string) => text.toString().match(new RegExp(side, 'g'))?.length ?? 0;
      expect(words(state.doc, 'mine'), context).toBe(0);
      expect(words(state.doc, 'their'), context).toBe(words(target, 'their'));
      while (redo({ state, dispatch: apply }));
      expect(state.doc.eq(target), context).toBe(true);
    }
  });
});
