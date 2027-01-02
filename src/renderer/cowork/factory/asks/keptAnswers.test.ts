import { describe, expect, it } from 'vitest';
import type { KeptAnswerItem } from '../../../../shared/factory-contract';
import { keptAnswerItems, keptAnswersValid, keptTypedChars } from './keptAnswers';
import type { AskQuestion } from './types';

/* A single-select question that takes typed text, a multi-select one that
   doesn't, and one with no options. */
const QUESTIONS: AskQuestion[] = [
  { text: 'Which database?', multi_select: false, is_other: true, options: [{ label: 'Postgres', description: null }, { label: 'SQLite', description: null }] },
  { text: 'Which checks?', multi_select: true, is_other: false, options: [{ label: 'Lint', description: null }, { label: 'Tests', description: null }] },
  { text: 'Anything else?', multi_select: false, is_other: false, options: [] },
];
/* An emoji is two UTF-16 code units and one code point. */
const EMOJI = '\u{1F600}';

describe("the window's check of a kept card's answer", () => {
  it.each<[string, KeptAnswerItem[], number, boolean]>([
    ['one picked option', [{ index: 0, values: ['Postgres'] }], 10, true],
    ['every question answered', [{ index: 0, values: [], text: 'MySQL' }, { index: 1, values: ['Lint', 'Tests'] }, { index: 2, values: [], text: 'No' }], 10, true],
    ['a question left unanswered', [{ index: 1, values: ['Tests'] }], 10, true],
    ['no item', [], 10, false],
    ['an index past the questions', [{ index: 3, values: [], text: 'x' }], 10, false],
    /* At -1, Array.at would read the last question, which takes text. */
    ['a negative index', [{ index: -1, values: [], text: 'x' }], 10, false],
    ['the same question twice', [{ index: 0, values: ['Postgres'] }, { index: 0, values: ['SQLite'] }], 10, false],
    ['a label not among the options', [{ index: 0, values: ['MySQL'] }], 10, false],
    ['both options and text', [{ index: 0, values: ['Postgres'], text: 'and more' }], 10, false],
    ['neither options nor text', [{ index: 0, values: [] }], 10, false],
    ['text of only spaces', [{ index: 2, values: [], text: '   ' }], 10, false],
    ['two options on a single-select question', [{ index: 0, values: ['Postgres', 'SQLite'] }], 10, false],
    ['the same option twice', [{ index: 1, values: ['Lint', 'Lint'] }], 10, false],
    ['text on a question that takes only its options', [{ index: 1, values: [], text: 'Both' }], 10, false],
    ['text at the bound, counted in code points', [{ index: 2, values: [], text: EMOJI.repeat(10) }], 10, true],
    ['text one code point past the bound', [{ index: 2, values: [], text: EMOJI.repeat(11) }], 10, false],
    ['the bound over every answer together', [{ index: 0, values: [], text: '12345' }, { index: 2, values: [], text: '123456' }], 10, false],
  ])('%s', (_name, answers, maxChars, valid) => {
    expect(keptAnswersValid(QUESTIONS, answers, maxChars)).toBe(valid);
  });

  it('counts the typed text in code points', () => {
    const answers: KeptAnswerItem[] = [{ index: 0, values: ['Postgres'] }, { index: 2, values: [], text: `ok ${EMOJI}` }];
    expect(keptTypedChars(answers)).toBe(4);
  });

  it("turns the card's replies into the line's items, in the questions' order, leaving out a question with no answer", () => {
    expect(keptAnswerItems([
      { index: 2, values: [], text: 'No' },
      { index: 1, values: [], text: null },
      { index: 0, values: ['SQLite'], text: null },
    ], QUESTIONS)).toEqual([{ index: 0, values: ['SQLite'] }, { index: 2, values: [], text: 'No' }]);
    expect(keptAnswerItems([{ index: 2, values: [], text: '  ' }], QUESTIONS)).toEqual([]);
  });
});
