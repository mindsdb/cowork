import { describe, expect, it } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { Chunk } from '@codemirror/merge';
import { Text } from '@codemirror/state';

import { LIBRARY_DIFF_CONFIG, LibraryDiff } from './LibraryDiff';

const PARAGRAPHS = [
  'The library keeps every page the agents write, with one version per save.',
  'Each save records who wrote it and which work item asked for the change.',
  'Readers open a page from the list and see the newest version first.',
  'A raced save happens when two writers save the same page at nearly the same time.',
  'The versions panel lists every saved version of the page, newest first.',
];
const SECOND_REWORDED = 'Each save records which agent wrote it and which work item requested the change.';
const FOURTH_REWORDED = 'A raced save happens when two writers save one page within the same second.';

function page(paragraphs: string[]): string {
  return paragraphs.join('\n\n') + '\n';
}

const BEFORE = page(PARAGRAPHS);
const AFTER = page([PARAGRAPHS[0], SECOND_REWORDED, PARAGRAPHS[2], FOURTH_REWORDED, PARAGRAPHS[4]]);

/* The chunks the view shows, diffed with the view's own settings. */
function chunks(before: string, after: string): readonly Chunk[] {
  return Chunk.build(Text.of(before.split('\n')), Text.of(after.split('\n')), LIBRARY_DIFF_CONFIG);
}

/* Each side's text in a chunk, and the text each inner change marks. */
function describeChunk(chunk: Chunk, before: string, after: string) {
  return {
    before: before.slice(chunk.fromA, chunk.toA),
    after: after.slice(chunk.fromB, chunk.toB),
    markedBefore: chunk.changes.map(change => before.slice(chunk.fromA + change.fromA, chunk.fromA + change.toA)),
    markedAfter: chunk.changes.map(change => after.slice(chunk.fromB + change.fromB, chunk.fromB + change.toB)),
  };
}

function outsideEveryChunk(found: readonly Chunk[], fromA: number, toA: number, fromB: number, toB: number): boolean {
  return found.every(chunk => (toA <= chunk.fromA || fromA >= chunk.toA) && (toB <= chunk.fromB || fromB >= chunk.toB));
}

describe('Library diff chunks', () => {
  it('shows two reworded paragraphs as two chunks that mark only the reworded words', () => {
    const found = chunks(BEFORE, AFTER);
    expect(found.map(chunk => describeChunk(chunk, BEFORE, AFTER))).toEqual([
      {
        before: PARAGRAPHS[1] + '\n', after: SECOND_REWORDED + '\n',
        markedBefore: ['who', 'asked for'], markedAfter: ['which agent', 'requested'],
      },
      {
        before: PARAGRAPHS[3] + '\n', after: FOURTH_REWORDED + '\n',
        markedBefore: ['the same', 'at nearly', 'time'], markedAfter: ['one', 'within', 'second'],
      },
    ]);
  });

  it('keeps an unchanged paragraph between two edits out of every chunk', () => {
    const before = page(['The first paragraph names the old plan.', 'Short.', 'The last paragraph names the old owner.']);
    const after = page(['The first paragraph names the new plan.', 'Short.', 'The last paragraph names the new owner.']);
    const found = chunks(before, after);
    expect(found).toHaveLength(2);
    const fromA = before.indexOf('Short.');
    const fromB = after.indexOf('Short.');
    expect(outsideEveryChunk(found, fromA, fromA + 'Short.'.length, fromB, fromB + 'Short.'.length)).toBe(true);
    expect(found.map(chunk => describeChunk(chunk, before, after).markedAfter)).toEqual([['new'], ['new']]);
  });

  it('keeps five edits apart on a page longer than the default scan limit covers', () => {
    const paragraphs = Array.from({ length: 200 }, (_, n) =>
      `Paragraph ${n} describes step ${n} of the build, which reads the plan, writes the code and records what changed.`);
    const edited = [20, 60, 100, 140, 180];
    const changed = paragraphs.map((text, n) => (edited.includes(n) ? text.replace('reads the plan', 'reads the brief') : text));
    const before = page(paragraphs);
    const after = page(changed);
    expect(before.length).toBeGreaterThan(20_000);
    const found = chunks(before, after);
    expect(found.map(chunk => describeChunk(chunk, before, after))).toEqual(edited.map(n => ({
      before: paragraphs[n] + '\n', after: changed[n] + '\n', markedBefore: ['plan'], markedAfter: ['brief'],
    })));
  });
});

const BUILD = 'Version 6 · Build';
const YOURS = 'Version 7 · Yours';

function textbox(name: string): HTMLElement {
  return screen.getByRole('textbox', { name });
}

describe('LibraryDiff', () => {
  it('shows both labels and texts, and marks the changed words on the right', () => {
    render(<LibraryDiff before={{ label: BUILD, text: BEFORE }} after={{ label: YOURS, text: AFTER }} />);
    /* The region takes its name from the two side headers. */
    expect(screen.getByRole('region', { name: `${BUILD} ${YOURS}` })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: BUILD })).toBeVisible();
    expect(screen.getByRole('heading', { name: YOURS })).toBeVisible();
    const left = textbox(BUILD);
    const right = textbox(YOURS);
    expect(left).toHaveAttribute('aria-readonly', 'true');
    expect(left).toHaveAttribute('contenteditable', 'false');
    for (const paragraph of PARAGRAPHS) expect(left).toHaveTextContent(paragraph);
    expect(right).toHaveTextContent(SECOND_REWORDED);
    expect(right).toHaveTextContent(FOURTH_REWORDED);
    expect(Array.from(right.querySelectorAll('.cm-changedText'), mark => mark.textContent))
      .toEqual(['which agent', 'requested', 'one', 'within', 'second']);
    expect(right.querySelectorAll('.cm-changedLine')).toHaveLength(2);
  });

  it('shows a new text given to the same diff, and drops the old one', () => {
    const { rerender } = render(<LibraryDiff before={{ label: BUILD, text: BEFORE }} after={{ label: YOURS, text: AFTER }} />);
    const newer = AFTER.replace(SECOND_REWORDED, 'Each save records the agent and its work item.');
    rerender(<LibraryDiff before={{ label: BUILD, text: BEFORE }} after={{ label: YOURS, text: newer }} />);
    const right = textbox(YOURS);
    expect(right).toHaveTextContent('Each save records the agent and its work item.');
    expect(right).not.toHaveTextContent(SECOND_REWORDED);
    expect(right).toHaveTextContent(FOURTH_REWORDED);
    expect(document.querySelectorAll('.cm-mergeView')).toHaveLength(1);
  });

  it('draws edits to two paragraphs one blank line apart as two changes', () => {
    const before = page(['The clock drifts.', 'The cause is the NTP poll.']);
    const after = page(['The clock drifts by 2 s.', 'The cause is the NTP poll interval.']);
    /* CodeMirror joins them into one chunk, blank line and all. */
    expect(chunks(before, after)).toHaveLength(1);
    render(<LibraryDiff before={{ label: BUILD, text: before }} after={{ label: YOURS, text: after }} />);
    for (const side of [textbox(BUILD), textbox(YOURS)]) {
      expect(Array.from(side.querySelectorAll('.cm-line'), line =>
        line.classList.contains('cm-changedLine') && !line.classList.contains('cm-unchangedLine')))
        .toEqual([true, false, true, false]);
    }
    /* The canvas draws the diff without a gutter. */
    expect(document.querySelectorAll('.cm-gutters')).toHaveLength(0);
    expect(Array.from(textbox(YOURS).querySelectorAll('.cm-changedText'), mark => mark.textContent))
      .toEqual([' by 2 s', ' interval']);
  });

  it('keeps the same view when only the labels change', () => {
    const { container, rerender } = render(<LibraryDiff before={{ label: BUILD, text: BEFORE }} after={{ label: YOURS, text: AFTER }} />);
    const view = container.querySelector('.cm-mergeView');
    rerender(<LibraryDiff before={{ label: 'Version 5 · Scope', text: BEFORE }} after={{ label: 'Version 8 · Yours', text: AFTER }} />);
    expect(container.querySelector('.cm-mergeView')).toBe(view);
    expect(textbox('Version 5 · Scope')).toHaveTextContent(PARAGRAPHS[1]);
    expect(textbox('Version 8 · Yours')).toHaveTextContent(SECOND_REWORDED);
  });
});

/* A findings page of 40 lines: 20 blocks one blank line apart, and the
   empty line after the last one. Block 10 is the heading of block 11. */
const FACTS = Array.from({ length: 20 }, (_, n) => {
  if (n === 0) return '# Login flake';
  if (n === 10) return '## What I recommend';
  return `Fact ${n}: the login test fails once in forty runs on CI.`;
});
const REWRITTEN = 'Fact 11: run the login test 100 times only on PRs that touch login.';

function factsWith(changes: Record<number, string>): string {
  return page(FACTS.map((text, n) => changes[n] ?? text));
}

/* The fold rows on one side, by their names. */
function foldRows(side: string): string[] {
  return within(textbox(side)).queryAllByRole('button').map(row => row.textContent ?? '');
}

describe('LibraryDiff folds the unchanged lines', () => {
  it('shows one changed paragraph with its heading, and folds the lines above and below', () => {
    const before = factsWith({});
    const after = factsWith({ 11: REWRITTEN });
    expect(before.split('\n')).toHaveLength(40);
    render(<LibraryDiff before={{ label: BUILD, text: before }} after={{ label: YOURS, text: after }} />);
    for (const side of [BUILD, YOURS]) {
      expect(foldRows(side)).toEqual(['20 unchanged lines', '15 unchanged lines']);
      expect(textbox(side)).toHaveTextContent('## What I recommend');
      expect(textbox(side)).toHaveTextContent('Fact 12:');
      expect(textbox(side)).not.toHaveTextContent('Fact 9:');
      expect(textbox(side)).not.toHaveTextContent('Fact 13:');
    }
    expect(textbox(BUILD)).toHaveTextContent(FACTS[11]);
    expect(textbox(YOURS)).toHaveTextContent(REWRITTEN);
  });

  it('opens a folded run on both sides when its row is clicked', () => {
    render(<LibraryDiff before={{ label: BUILD, text: factsWith({}) }}
      after={{ label: YOURS, text: factsWith({ 11: REWRITTEN }) }} />);
    const [above] = within(textbox(YOURS)).getAllByRole('button', { name: '20 unchanged lines' });
    fireEvent.click(above);
    for (const side of [BUILD, YOURS]) {
      expect(foldRows(side)).toEqual(['15 unchanged lines']);
      for (const n of [0, 1, 5, 9]) expect(textbox(side)).toHaveTextContent(FACTS[n]);
    }
  });

  it('keeps two separate changes apart, with a folded row between them', () => {
    const after = factsWith({ 11: REWRITTEN, 17: 'Fact 17: the flake started with the cookie parser update.' });
    render(<LibraryDiff before={{ label: BUILD, text: factsWith({}) }} after={{ label: YOURS, text: after }} />);
    for (const side of [BUILD, YOURS]) {
      /* The 3 lines after the second change hold one line of text, so they stay open. */
      expect(foldRows(side)).toEqual(['20 unchanged lines', '7 unchanged lines']);
      expect(textbox(side)).toHaveTextContent(FACTS[19]);
    }
    expect(textbox(YOURS).querySelectorAll('.cm-changedLine')).toHaveLength(2);
  });

  it('never folds a change on the first or the last line, and keeps a line of context beside each', () => {
    const after = factsWith({ 0: '# Login flake, fixed', 19: 'Fact 19: the fix shipped in the cookie parser.' });
    render(<LibraryDiff before={{ label: BUILD, text: factsWith({}) }} after={{ label: YOURS, text: after }} />);
    for (const side of [BUILD, YOURS]) {
      expect(foldRows(side)).toEqual(['33 unchanged lines']);
      expect(textbox(side)).toHaveTextContent(FACTS[1]);
      expect(textbox(side)).toHaveTextContent(FACTS[18]);
      expect(textbox(side)).not.toHaveTextContent('Fact 2:');
    }
    expect(textbox(YOURS)).toHaveTextContent('# Login flake, fixed');
    expect(textbox(YOURS)).toHaveTextContent('Fact 19: the fix shipped in the cookie parser.');
    expect(textbox(YOURS).querySelectorAll('.cm-changedLine')).toHaveLength(2);
  });

  it('keeps focus in the diff after a row opens, and gives each run one Tab stop', () => {
    render(<LibraryDiff before={{ label: BUILD, text: factsWith({}) }}
      after={{ label: YOURS, text: factsWith({ 11: REWRITTEN }) }} />);
    const [left] = within(textbox(BUILD)).getAllByRole('button', { name: '20 unchanged lines' });
    const [right] = within(textbox(YOURS)).getAllByRole('button', { name: '20 unchanged lines' });
    expect(left.tabIndex).toBe(-1);
    expect(right.tabIndex).toBe(0);
    right.focus();
    fireEvent.click(right);
    expect(right.isConnected).toBe(false);
    expect(document.activeElement).toBe(textbox(YOURS).closest('section'));
  });

  it('gives the right side the one Tab stop, so the keyboard can read and scroll the diff', () => {
    render(<LibraryDiff before={{ label: BUILD, text: 'one' }} after={{ label: YOURS, text: 'two' }} />);
    expect(textbox(YOURS)).toHaveAttribute('tabindex', '0');
    expect(textbox(BUILD)).not.toHaveAttribute('tabindex');
    expect(textbox(YOURS).closest('section')).toHaveAttribute('tabindex', '-1');
  });
});

/* A draft and a newer version that both rewrote lines 2 and 3, the newer
   version adding a line after them, and both rewrote the seventh line. */
const DRAFT_LINES = [
  'Login flake', 'Draft line two', 'Draft line three', 'Shared line four', 'Shared line five', 'Shared line six',
  'Draft line seven', 'Shared line eight',
];
const THEIR_LINES = [
  'Login flake', 'Their line two', 'Their line three', 'Their added line', 'Shared line four', 'Shared line five',
  'Shared line six', 'Their line seven', 'Shared line eight',
];
const DRAFT = DRAFT_LINES.join('\n') + '\n';
const THEIRS = THEIR_LINES.join('\n') + '\n';
const DRAFT_LABEL = 'Your draft';
const THEIR_LABEL = 'Version 6 · Build';

/* The text of each line on one side that carries the clash class, without
   the label a screen reader reads, or of each line that starts with that
   label, as a screen reader reads it. */
const CLASH_LABEL = 'Clash: ';
function clashLines(side: string): string[] {
  return Array.from(textbox(side).querySelectorAll('.cm-line.cm-clashLine'),
    line => (line.textContent ?? '').replace(CLASH_LABEL, ''));
}
function labeledLines(side: string): string[] {
  return Array.from(textbox(side).querySelectorAll('.cm-line'), line => line.textContent ?? '')
    .filter(text => text.startsWith(CLASH_LABEL)).map(text => text.slice(CLASH_LABEL.length));
}

describe('LibraryDiff marks clashes', () => {
  it('marks each clash\'s lines on both sides, and labels the first line of each clash', () => {
    render(<LibraryDiff before={{ label: DRAFT_LABEL, text: DRAFT }} after={{ label: THEIR_LABEL, text: THEIRS }}
      marks={{ before: [{ from: 2, to: 3 }, { from: 7, to: 7 }], after: [{ from: 2, to: 4 }, { from: 8, to: 8 }] }} />);
    /* The label is text a screen reader reads, hidden from sight, and no
       line carries a name that a reader of the text box would skip. */
    expect(Array.from(textbox(THEIR_LABEL).querySelectorAll('.cm-line .sr-only'), label => label.textContent))
      .toEqual([CLASH_LABEL, CLASH_LABEL]);
    expect(document.querySelectorAll('.cm-line[aria-label]')).toHaveLength(0);
    expect(clashLines(THEIR_LABEL)).toEqual(['Their line two', 'Their line three', 'Their added line', 'Their line seven']);
    expect(labeledLines(THEIR_LABEL)).toEqual(['Their line two', 'Their line seven']);
    expect(clashLines(DRAFT_LABEL)).toEqual(['Draft line two', 'Draft line three', 'Draft line seven']);
    expect(labeledLines(DRAFT_LABEL)).toEqual(['Draft line two', 'Draft line seven']);
  });

  it('marks one line for an empty range: line `from`, before which the other side\'s lines sit', () => {
    render(<LibraryDiff before={{ label: DRAFT_LABEL, text: DRAFT }} after={{ label: THEIR_LABEL, text: THEIRS }}
      marks={{ before: [{ from: 1, to: 0 }, { from: 4, to: 3 }], after: [] }} />);
    expect(clashLines(DRAFT_LABEL)).toEqual(['Login flake', 'Shared line four']);
    expect(labeledLines(DRAFT_LABEL)).toEqual(['Login flake', 'Shared line four']);
    expect(clashLines(THEIR_LABEL)).toEqual([]);
  });

  it('marks the last line for an empty range past the end of the page', () => {
    const lastLine = 'Shared line eight';
    render(<LibraryDiff before={{ label: DRAFT_LABEL, text: DRAFT_LINES.join('\n') }}
      after={{ label: THEIR_LABEL, text: THEIRS }} marks={{ before: [{ from: 9, to: 8 }], after: [] }} />);
    expect(clashLines(DRAFT_LABEL)).toEqual([lastLine]);
    expect(labeledLines(DRAFT_LABEL)).toEqual([lastLine]);
  });

  it('marks nothing without marks, and drops the marks when they go', () => {
    const { rerender } = render(<LibraryDiff before={{ label: DRAFT_LABEL, text: DRAFT }}
      after={{ label: THEIR_LABEL, text: THEIRS }} marks={{ before: [{ from: 2, to: 3 }], after: [{ from: 2, to: 4 }] }} />);
    expect(document.querySelectorAll('.cm-clashLine')).toHaveLength(5);
    rerender(<LibraryDiff before={{ label: DRAFT_LABEL, text: DRAFT }} after={{ label: THEIR_LABEL, text: THEIRS }} />);
    expect(document.querySelectorAll('.cm-clashLine')).toHaveLength(0);
    expect(document.querySelectorAll('.cm-line .sr-only')).toHaveLength(0);
    expect(document.querySelectorAll('.cm-mergeView')).toHaveLength(1);
  });

  it('keeps a marked line inside a long unchanged run open on both sides, and still folds the other runs', () => {
    const after = factsWith({ 11: REWRITTEN });
    /* Line 7 holds Fact 3, inside the 20 lines above the change. */
    expect(after.split('\n')[6]).toBe(FACTS[3]);
    render(<LibraryDiff before={{ label: BUILD, text: factsWith({}) }} after={{ label: YOURS, text: after }}
      marks={{ before: [], after: [{ from: 7, to: 7 }] }} />);
    for (const side of [BUILD, YOURS]) {
      expect(foldRows(side)).toEqual(['15 unchanged lines']);
      expect(textbox(side)).toHaveTextContent(FACTS[3]);
    }
    expect(clashLines(YOURS)).toEqual([FACTS[3]]);
    expect(clashLines(BUILD)).toEqual([]);
  });

  it('keeps a run open on both sides when only the left side marks a line in it', () => {
    const before = factsWith({});
    /* Line 7 holds Fact 3 on the left too. */
    expect(before.split('\n')[6]).toBe(FACTS[3]);
    render(<LibraryDiff before={{ label: BUILD, text: before }} after={{ label: YOURS, text: factsWith({ 11: REWRITTEN }) }}
      marks={{ before: [{ from: 7, to: 7 }], after: [] }} />);
    for (const side of [BUILD, YOURS]) {
      expect(foldRows(side)).toEqual(['15 unchanged lines']);
      expect(textbox(side)).toHaveTextContent(FACTS[3]);
    }
    expect(clashLines(BUILD)).toEqual([FACTS[3]]);
    expect(clashLines(YOURS)).toEqual([]);
  });
});
