import { describe, expect, it } from 'vitest';
import {
  MERGE_MAX_BLOCK_PAIRS, MERGE_MAX_EDITS, clashBlock, sharedText, threeWayMerge,
  type LineRange, type MergeClash, type MergeInput, type MergeResult,
} from './threeWayMerge';

function merged(input: MergeInput): string {
  const result = threeWayMerge(input);
  if (result.clashes.length > 0) throw new Error(`expected a clean merge, got clashes ${JSON.stringify(result.clashes)}`);
  return result.text;
}

function clashes(input: MergeInput): MergeClash[] {
  const result = threeWayMerge(input);
  if (result.clashes.length === 0) throw new Error(`expected clashes, got ${JSON.stringify(result.text)}`);
  return result.clashes;
}

/* Lines [from, to] of a text. */
function lines(from: number, to: number): LineRange {
  return { from, to };
}

/* A page of paragraphs with a blank line between each, as Markdown writes it. */
function page(paragraphs: readonly string[]): string {
  return `${paragraphs.join('\n\n')}\n`;
}

function numbered(count: number): string[] {
  return Array.from({ length: count }, (_, index) => `Paragraph ${index}.`);
}

it('joins a sentence the draft adds at the top with a last paragraph the newer version revises', () => {
  expect(merged({
    separator: '\n',
    base: '# Notes\n\nFirst paragraph.\n\nLast paragraph.\n',
    draft: 'A new opening sentence.\n\n# Notes\n\nFirst paragraph.\n\nLast paragraph.\n',
    theirs: '# Notes\n\nFirst paragraph.\n\nLast paragraph, revised by the agent.\n',
  })).toBe('A new opening sentence.\n\n# Notes\n\nFirst paragraph.\n\nLast paragraph, revised by the agent.\n');
});

it('joins several changes from both sides that each have an unchanged line between them', () => {
  expect(merged({
    separator: '\n',
    base: '1\n2\n3\n4\n5\n6\n7\n8\n9\n',
    draft: '1\nX\n3\n4\n5\nY\n7\n8\n9\n9b\n',
    theirs: '0\n1\n2\n3\nZ\n5\n6\n7\n9\n',
  })).toBe('0\n1\nX\n3\nZ\n5\nY\n7\n9\n9b\n');
});

it('stops on a line both sides changed, and locates the clash on each text', () => {
  /* The draft's two new lines at the top move its clash down by two. */
  expect(clashes({
    separator: '\n',
    base: 'Intro.\n\nThe agent wrote this.\n\nEnd.\n',
    draft: 'Opening.\n\nIntro.\n\nThe user rewrote this.\n\nEnd.\n',
    theirs: 'Intro.\n\nThe agent rewrote this.\nWith a second line.\n\nEnd.\n',
  })).toEqual([{ draft: lines(5, 5), theirs: lines(3, 4), base: 'The agent wrote this.\n' }]);
});

it('lists every clash in order, and keeps the draft\'s lines at each', () => {
  const draft = 'One, mine.\n\nTwo.\n\nThree, mine.\n';
  expect(threeWayMerge({
    separator: '\n',
    base: 'One.\n\nTwo.\n\nThree.\n',
    draft,
    theirs: 'One, theirs.\n\nTwo.\n\nThree, theirs.\n',
  })).toEqual({
    text: draft,
    clashes: [
      { draft: lines(1, 1), theirs: lines(1, 1), base: 'One.\n' },
      { draft: lines(5, 5), theirs: lines(5, 5), base: 'Three.\n' },
    ],
  });
});

it('joins the rest of the page around a clash, and counts the clash\'s lines on the joined text', () => {
  /* The newer version's new top paragraph moves the clash down by two. */
  expect(threeWayMerge({
    separator: '\n',
    base: 'Intro.\n\nMiddle.\n\nEnd.\n',
    draft: 'Intro.\n\nMiddle, mine.\n\nEnd.\n',
    theirs: 'Top.\n\nIntro.\n\nMiddle, theirs.\n\nEnd, revised.\n',
  })).toEqual({
    text: 'Top.\n\nIntro.\n\nMiddle, mine.\n\nEnd, revised.\n',
    clashes: [{ draft: lines(5, 5), theirs: lines(5, 5), base: 'Middle.\n' }],
  });
});

it('clashes on changes to neighboring lines of one paragraph', () => {
  expect(clashes({
    separator: '\n',
    base: 'One.\nTwo.\n',
    draft: 'One, mine.\nTwo.\n',
    theirs: 'One.\nTwo, theirs.\n',
  })).toEqual([{ draft: lines(1, 2), theirs: lines(1, 2), base: 'One.\nTwo.\n' }]);
  /* A number or a dash that starts a line of a paragraph starts no list. */
  for (const second of ['1.5 liters is enough.', '-5 degrees is too cold.']) {
    expect(clashes({
      separator: '\n',
      base: `Add water.\n${second}\n`,
      draft: `Add water first.\n${second}\n`,
      theirs: `Add water.\n${second} Stir.\n`,
    })).toEqual([{ draft: lines(1, 2), theirs: lines(1, 2), base: `Add water.\n${second}\n` }]);
  }
});

interface TouchCase {
  edge: string;
  base: string;
  draft: string;
  theirs: string;
  text: string;
}

const TOUCHES: TouchCase[] = [
  {
    edge: 'below a blank line',
    base: 'One.\n\nTwo.\n', draft: 'One.\n\nTwo, mine.\n', theirs: 'One.\n\nNew.\n\nTwo.\n',
    text: 'One.\n\nNew.\n\nTwo, mine.\n',
  },
  {
    edge: 'above a blank line',
    base: 'Title\n\nBody.\n', draft: 'Title, mine\n\nBody.\n', theirs: 'Title\nBody.\n',
    text: 'Title, mine\nBody.\n',
  },
  {
    edge: 'the start of the text',
    base: 'One.\n', draft: 'One, mine.\n', theirs: 'New.\n\nOne.\n',
    text: 'New.\n\nOne, mine.\n',
  },
  {
    edge: 'the end of the text',
    base: 'One.\n', draft: 'One, mine.\n', theirs: 'One.\nNew.\n',
    text: 'One, mine.\nNew.\n',
  },
  {
    edge: 'a list item',
    base: '- one\n- two\n', draft: '- one, mine\n- two\n', theirs: '- one\n- two, theirs\n',
    text: '- one, mine\n- two, theirs\n',
  },
  {
    edge: 'a nested, numbered list item',
    base: '1. one\n   2) two\n', draft: '1. one, mine\n   2) two\n', theirs: '1. one\n   2) two, theirs\n',
    text: '1. one, mine\n   2) two, theirs\n',
  },
  {
    edge: 'a table row',
    base: '| a | b |\n| c | d |\n', draft: '| a | b, mine |\n| c | d |\n', theirs: '| a | b |\n| c, theirs | d |\n',
    text: '| a | b, mine |\n| c, theirs | d |\n',
  },
  {
    edge: 'the line above a heading',
    base: 'Body.\n## Next\n', draft: 'Body, mine.\n## Next\n', theirs: 'Body.\n## Next, theirs\n',
    text: 'Body, mine.\n## Next, theirs\n',
  },
  {
    edge: 'the line below a heading',
    base: '## Title\nBody.\n', draft: '## Title, mine\nBody.\n', theirs: '## Title\nBody, theirs.\n',
    text: '## Title, mine\nBody, theirs.\n',
  },
];

it.each(TOUCHES)('joins changes that only touch at $edge, whichever side made which', ({ base, draft, theirs, text }) => {
  expect(merged({ separator: '\n', base, draft, theirs })).toBe(text);
  expect(merged({ separator: '\n', base, draft: theirs, theirs: draft })).toBe(text);
});

it('merges a list or a table item by item, and clashes only on the item both sides changed', () => {
  for (const mark of ['- ', '1. ', '| ']) {
    const list = (items: readonly string[]) => items.map(item => `${mark}${item}\n`).join('');
    expect(threeWayMerge({
      separator: '\n',
      base: list(['red one', 'red two', 'red three', 'red four']),
      draft: list(['red one, mine', 'red two', 'red three, mine', 'red four']),
      theirs: list(['red one', 'red two, theirs', 'red three, theirs', 'red four, theirs']),
    })).toEqual({
      text: list(['red one, mine', 'red two, theirs', 'red three, mine', 'red four, theirs']),
      clashes: [{ draft: lines(3, 3), theirs: lines(3, 3), base: list(['red three']) }],
    });
  }
});

it('leaves a neighbor the newer version deleted beside a clash out of the text and out of the clash', () => {
  expect(threeWayMerge({
    separator: '\n',
    base: '- red one\n- blue two\n- gold three\n',
    draft: '- red one\n- blue two, mine\n- gold three\n',
    theirs: '- blue two, theirs\n- gold three\n',
  })).toEqual({
    text: '- blue two, mine\n- gold three\n',
    clashes: [{ draft: lines(1, 1), theirs: lines(1, 1), base: '- blue two\n' }],
  });
  expect(threeWayMerge({
    separator: '\n',
    base: 'Red one.\n\nBlue two.\n\nGold three.\n',
    draft: 'Red one.\n\nBlue two, mine.\n\nGold three.\n',
    theirs: 'Red one.\n\nBlue two, theirs.\n',
  })).toEqual({
    text: 'Red one.\n\nBlue two, mine.\n',
    clashes: [{ draft: lines(3, 3), theirs: lines(3, 3), base: 'Blue two.\n' }],
  });
});

describe('pairing the paragraphs of the two texts', () => {
  const PARSER = 'The parser drops cookies and logs nothing.';
  /* A page with one paragraph that both sides change, and a last one that
     neither does. */
  const around = (paragraph: string) => `${paragraph}\n\nThe end.\n`;
  const clash = (draft: string, theirs: string, base = PARSER) => threeWayMerge({
    separator: '\n', base: around(base), draft: around(draft), theirs: around(theirs),
  });

  it('reads a paragraph added above an edited one as an addition', () => {
    const edited = `A note about headers.\n\n${PARSER} Fixed.`;
    expect(clash(`${PARSER} Mine.`, edited)).toEqual({
      text: around(`A note about headers.\n\n${PARSER} Mine.`),
      clashes: [{ draft: lines(3, 3), theirs: lines(3, 3), base: `${PARSER}\n` }],
    });
    expect(clash(edited, `${PARSER} Theirs.`)).toEqual({
      text: around(edited),
      clashes: [{ draft: lines(3, 3), theirs: lines(1, 1), base: `${PARSER}\n` }],
    });
  });

  it('counts each character of a text that writes no spaces between words', () => {
    expect(clash('設定を自動で保存します。', '新しい見出しです。\n\n設定を毎回保存します。', '設定を保存します。')).toEqual({
      text: around('新しい見出しです。\n\n設定を自動で保存します。'),
      clashes: [{ draft: lines(3, 3), theirs: lines(3, 3), base: '設定を保存します。\n' }],
    });
  });

  it('pairs paragraphs whatever their case, by how often each word occurs, and rules that hold no word', () => {
    const added = 'A note about headers.\n\n';
    expect(clash(`${added}RETRY ONCE`, 'Retry once, then stop', 'Retry once').clashes[0].draft).toEqual(lines(3, 3));
    expect(clash(`${added}no no no no, mine`, 'no no no no, theirs', 'no no no no').clashes[0].draft).toEqual(lines(3, 3));
    expect(clash(`${added}***`, '___', '---').clashes[0].draft).toEqual(lines(3, 3));
  });

  it('pairs no paragraph with one that shares only a word with it', () => {
    /* The second paragraph shares "the" with the old one, and the line diff
       takes the first for the rewrite. */
    expect(clash('A note on headers.\n\nEach value follows the name, in order.', `${PARSER} Fixed.`).clashes)
      .toEqual([{ draft: lines(1, 1), theirs: lines(1, 1), base: `${PARSER}\n` }]);
  });

  it('pairs a paragraph with the first of two that are equally like it', () => {
    expect(clash('Step one.\n\nStep two.', 'Step three.', 'Step.').clashes)
      .toEqual([{ draft: lines(1, 1), theirs: lines(1, 1), base: 'Step.\n' }]);
  });

  interface SplitCase {
    split: string;
    draft: string;
    /* The draft's lines that the old paragraph became. */
    clash: LineRange;
  }
  const SPLITS: SplitCase[] = [
    { split: 'in two, the longer half first', draft: 'The parser drops cookies\n\nand logs nothing.', clash: lines(1, 3) },
    { split: 'in two, the longer half last', draft: 'The parser\n\ndrops cookies and logs nothing.', clash: lines(1, 3) },
    { split: 'in two, the last word on its own', draft: 'The parser drops cookies and logs\n\nnothing.', clash: lines(1, 3) },
    { split: 'in two with a heading between', draft: 'The parser drops cookies\n\n## Later\n\nand logs nothing.', clash: lines(1, 5) },
    { split: 'in two above a new paragraph', draft: 'The parser drops cookies\n\nand logs nothing.\n\nA new note.', clash: lines(1, 3) },
    {
      split: 'in two above a paragraph that says one half again',
      draft: 'The parser drops cookies\n\nand logs nothing.\n\nLogs nothing.', clash: lines(1, 3),
    },
    {
      split: 'in two, with more written on the first half',
      draft: 'The parser drops cookies, though a header may hold several values, one after the other.\n\nand logs nothing.', clash: lines(1, 3),
    },
    {
      split: 'in two, with more written on the second half',
      draft: 'The parser drops cookies\n\nand logs nothing, though a header may hold several values, one after the other.', clash: lines(1, 3),
    },
    {
      split: 'above a new paragraph that uses a word it lost',
      draft: 'The parser drops cookies and logs all.\n\nNothing else is new in these notes.', clash: lines(1, 1),
    },
    { split: 'above a new paragraph that uses its words', draft: `${PARSER} Mine.\n\nThe parser drops cookies.`, clash: lines(1, 1) },
    { split: 'above a new rule', draft: `${PARSER} Mine.\n\n---`, clash: lines(1, 1) },
  ];

  it.each(SPLITS)('keeps a paragraph split $split one change', ({ draft, clash: at }) => {
    expect(clash(draft, `${PARSER} Fixed.`)).toEqual({
      text: around(draft), clashes: [{ draft: at, theirs: lines(1, 1), base: `${PARSER}\n` }],
    });
  });

  it('finds the second half of a split where the first half says one of its words again', () => {
    expect(clash(
      'Open settings and pick one theme, any theme.\n\nTheme, then save twice.', 'Open settings and pick one theme then save once.',
      'Open settings and pick one theme then save twice.',
    ).clashes[0].draft).toEqual(lines(1, 3));
  });

  const STEPS = 'Open the settings page and pick one theme for the team. Save it twice, then wait a day before you lock it.';
  const FIRST = 'Open the settings page and choose any theme for the team.';

  it('keeps a paragraph split in two one change where the side also reworded both halves', () => {
    const edited = STEPS.replace('one theme', 'one dark theme');
    const split = `${FIRST}\n\nKeep it once, then wait an hour until they lock it.`;
    const at = { draft: lines(1, 1), theirs: lines(1, 3), base: `${STEPS}\n` };
    expect(clash(edited, split, STEPS)).toEqual({ text: around(edited), clashes: [at] });
    expect(clash(split, edited, STEPS)).toEqual({ text: around(split), clashes: [{ ...at, draft: lines(1, 3), theirs: lines(1, 1) }] });
  });

  it('leaves a new paragraph out of a clash when it has few of the lost words, or no two of them in a row', () => {
    for (const added of ['They lock the door before the day ends and wait twice.', 'Read each page once, then wait for a day in the queue.']) {
      expect(clash(STEPS.replace('one theme', 'one dark theme'), `${FIRST}\n\n${added}`, STEPS).clashes)
        .toEqual([{ draft: lines(1, 1), theirs: lines(1, 1), base: `${STEPS}\n` }]);
    }
  });

  it('keeps a short line in the clash when one side joined it to its neighbor without a space', () => {
    /* The line has one word, and joined it is part of another word. */
    for (const [joined, was] of [[`## Retry${PARSER}`, ['## Retry', PARSER]], ['Pick a dark themeTwice', ['Pick a dark theme', 'Twice']]] as const) {
      const base = was.join('\n\n');
      const other = base.replace(/drops|dark/, 'keeps');
      expect(clash(joined, other, base)).toEqual({
        text: around(joined), clashes: [{ draft: lines(1, 1), theirs: lines(1, 3), base: `${base}\n` }],
      });
      expect(clash(other, joined, base).clashes).toEqual([{ draft: lines(1, 3), theirs: lines(1, 1), base: `${base}\n` }]);
    }
    /* A neighbor that the side kept is a change of its own, though the other
       paragraph now starts or ends with its text. */
    expect(clash(`Note this\n\nNote${PARSER}`, `Note\n\n${PARSER} Fixed.`, `Note\n\n${PARSER}`).clashes)
      .toEqual([{ draft: lines(3, 3), theirs: lines(3, 3), base: `${PARSER}\n` }]);
    expect(clash('Pick a dark themeTwice\n\nTwice more', 'Pick a black theme\n\nTwice', 'Pick a dark theme\n\nTwice').clashes)
      .toEqual([{ draft: lines(1, 1), theirs: lines(1, 1), base: 'Pick a dark theme\n' }]);
  });

  it('leaves a new paragraph out of a clash when it uses only some of the words that the edited one lost', () => {
    expect(clash(
      'Open settings and pick one theme.\n\nThen it may save other pages, which take a while to load.', 'Open settings and pick a theme, then save it twice and wait.',
      'Open settings and pick one theme, then save it twice and wait.',
    ).clashes[0].draft).toEqual(lines(1, 1));
  });

  it('leaves a neighbor out of a clash when it only holds loose words that the edited one lost', () => {
    const was = 'The parser reads the header in one pass, and it keeps the first value of each name for the caller.';
    const reworded = 'The parser reads the header in one pass and keeps the first value of each name.';
    const other = 'It logs a warning for each name that it drops, so the owner of the page can find the cause in the log.';
    const edited = was.replace('one pass', 'a single pass');
    const at = { draft: lines(1, 1), theirs: lines(1, 1), base: `${was}\n` };
    /* The other paragraph is new. */
    expect(clash(`${reworded}\n\n${other}`, edited, was)).toEqual({ text: around(`${reworded}\n\n${other}`), clashes: [at] });
    expect(clash(edited, `${reworded}\n\n${other}`, was)).toEqual({ text: around(`${edited}\n\n${other}`), clashes: [at] });
    /* It was there, and one side removes it. */
    expect(clash(`${edited}\n\n${other}`, reworded, `${was}\n\n${other}`)).toEqual({ text: around(edited), clashes: [at] });
  });

  it('keeps two paragraphs joined into one a single change', () => {
    expect(clash('The parser drops cookies. It logs nothing.', 'The parser drops cookies.\n\nIt logs nothing at all.',
      'The parser drops cookies.\n\nIt logs nothing.').clashes)
      .toEqual([{ draft: lines(1, 1), theirs: lines(1, 3), base: 'The parser drops cookies.\n\nIt logs nothing.\n' }]);
  });

  interface MoveCase {
    move: string;
    was: string[];
    is: string[];
  }
  const LONG = 'The parser drops cookies and logs nothing, so nobody sees the loss.';
  const OTHER = 'Every header has a name and one or more values, which follow it in order.';
  const MOVES: MoveCase[] = [
    {
      move: 'down',
      was: [`${PARSER} The fix goes in tomorrow.`, 'Every header has a name.'],
      is: [PARSER, 'The fix goes in tomorrow. Every header has a name.'],
    },
    {
      move: 'up',
      was: [PARSER, 'The fix goes in tomorrow. Every header has a name.'],
      is: [`${PARSER} The fix goes in tomorrow.`, 'Every header has a name.'],
    },
    /* The two words left behind match nothing on their own. */
    { move: 'down, which was most of its paragraph', was: [`Read this. ${LONG}`, OTHER], is: ['Read this.', `${LONG} ${OTHER}`] },
    { move: 'up, which leaves most of its paragraph', was: ['Read this.', `${LONG} ${OTHER}`], is: [`Read this. ${LONG}`, OTHER] },
    {
      move: 'down, with a new sentence below it',
      was: ['The build takes ten minutes. Most of that is the test run.', 'We cache the packages between runs.'],
      is: [
        'The build takes ten minutes.',
        'Most of that is the test run. We cache the packages between runs. The cache saves about three minutes on a normal day.',
      ],
    },
    {
      move: 'up, with a new sentence below it',
      was: ['We cache the packages between runs.', 'Most of that is the test run. The build takes ten minutes.'],
      is: [
        'We cache the packages between runs. Most of that is the test run. The cache saves about three minutes on a normal day.',
        'The build takes ten minutes.',
      ],
    },
    {
      move: 'down, only three words long, with a word written into it and a new sentence below it',
      was: ['Open settings and pick one theme. Then save it.', 'Close the window.'],
      is: ['Open settings and pick one theme.', 'Then quickly save it. Close the window. A new name each day keeps the old one.'],
    },
  ];

  it.each(MOVES)('keeps a sentence moved $move, and both paragraphs, in one clash', ({ was, is }) => {
    for (const edited of was) {
      const other = was.map(text => (text === edited ? text.replace('.', ', mine.') : text)).join('\n\n');
      const at = { draft: lines(1, 3), theirs: lines(1, 3), base: page(was) };
      expect(clash(other, is.join('\n\n'), was.join('\n\n'))).toEqual({ text: around(other), clashes: [at] });
      expect(clash(is.join('\n\n'), other, was.join('\n\n'))).toEqual({ text: around(is.join('\n\n')), clashes: [at] });
    }
  });

  it('keeps neighbors apart where one gains no phrase that the other lost', () => {
    const PAIRS = [
      /* One gains the three words that the other lost, which stood apart. */
      [
        ['Open the settings and pick one theme, then save it for the team.', 'Close the window.'],
        ['Open settings and pick one theme, save it for team.', 'Close the window, then the menu and the page.'],
      ],
      /* One gains four words in a row that the other lost, and few of the rest. */
      [
        ['Open settings and pick one theme, then save it for the team, tell everyone, wait a day and lock it.', 'Close the window.'],
        ['Open settings and pick one theme.', 'Close the window, then save it for later use on any day that suits you.'],
      ],
      /* One gains three words in a row, of the five that the other lost. */
      [
        ['Open settings and pick one theme, then save it twice today.', 'Close the window.'],
        ['Open settings and pick one theme.', 'Close the window, then save it again.'],
      ],
      /* The first of the four words that one gains only ends like the word that stood before the rest. */
      [
        ['Open settings and pick one theme. Art is fun now, start here.', 'Close the window.'],
        ['Open settings and pick one theme.', 'Close the window, start is fun now.'],
      ],
      /* One repeats words that the other keeps. */
      [
        [PARSER, 'Close the window.'],
        [`${PARSER} Fixed.`, 'Close the window. The parser drops cookies.'],
      ],
    ];
    for (const [was, is] of PAIRS.flatMap(([one, two]) => [[one, two], [two, one]])) {
      expect(clash(was.join('\n\n').replace('window', 'window now'), is.join('\n\n'), was.join('\n\n')).clashes)
        .toEqual([{ draft: lines(3, 3), theirs: lines(3, 3), base: `${was[1]}\n` }]);
    }
    /* Two words that a table's row takes over from the next one. */
    expect(clash('| red, mine | not started |\n| blue | in progress |', '| red | in progress |\n| blue | done |',
      '| red | not started |\n| blue | in progress |').clashes)
      .toEqual([{ draft: lines(1, 1), theirs: lines(1, 1), base: '| red | not started |\n' }]);
  });

  it('keeps the line diff where a rewrite leaves too many paragraphs to compare', () => {
    const most = Math.sqrt(MERGE_MAX_BLOCK_PAIRS);
    for (const [count, first] of [[most - 1, lines(3, 3)], [most, lines(1, 1)]] as const) {
      const base = numbered(count);
      const found = clashes({
        separator: '\n', base: page(base), draft: page(base.map(text => `${text} Mine.`)),
        theirs: page(['New from the agent.', ...base.map(text => `${text} Theirs.`)]),
      });
      expect(found[0].theirs).toEqual(first);
      expect(found).toHaveLength(count);
    }
  });
});

describe('writing nothing twice that both sides added', () => {
  it('clashes where one side puts a paragraph above an edited one and the other puts it below', () => {
    expect(clashes({ separator: '\n', base: 'One.\n', draft: 'Note.\n\nOne, mine.\n', theirs: 'One.\n\nNote.\n' }))
      .toEqual([{ draft: lines(1, 3), theirs: lines(1, 3), base: 'One.\n' }]);
  });

  it('clashes where one side adds the paragraph that the other puts in place of the next one', () => {
    const base = 'One.\n\nOld text.\n';
    const added = 'One.\n\nNote.\n\nOld text.\n';
    const replaced = 'One.\n\nNote.\n';
    expect(threeWayMerge({ separator: '\n', base, draft: added, theirs: replaced })).toMatchObject({
      text: added, clashes: [{ draft: lines(3, 5), theirs: lines(3, 3) }],
    });
    expect(threeWayMerge({ separator: '\n', base, draft: replaced, theirs: added })).toMatchObject({
      text: replaced, clashes: [{ draft: lines(3, 3), theirs: lines(3, 5) }],
    });
  });

  it('clashes where one side adds a line that the other makes of an older one', () => {
    expect(clashes({ separator: '\n', base: 'One.\n', draft: 'Note.\n', theirs: 'One, theirs.\n\nNote.\n' }))
      .toEqual([{ draft: lines(1, 1), theirs: lines(1, 3), base: 'One.\n' }]);
    /* The two make the same line of different old ones, and the draft adds
       it once more below. */
    expect(clashes({ separator: '\n', base: 'red blue\ngreen\n', draft: 'new\ngreen\nnew\n', theirs: 'new\n' }))
      .toEqual([{ draft: lines(1, 3), theirs: lines(1, 1), base: 'red blue\ngreen\n' }]);
    expect(clashes({ separator: '\n', base: 'red blue\ngreen\n', draft: 'new\ngreen\nnew\n', theirs: 'red blue\nnew\n' }))
      .toEqual([{ draft: lines(1, 3), theirs: lines(1, 2), base: 'red blue\ngreen\n' }]);
  });

  it('writes a blank line that both sides add at one place once', () => {
    expect(merged({ separator: '\n', base: '- one\n- two\n', draft: '- one\n\n- two\n', theirs: '- one\n\n- two\n' }))
      .toBe('- one\n\n- two\n');
  });

  it('joins blocks apart from each other that share only their code fences or a rule', () => {
    for (const [open, close] of [['```sh', '```'], ['~~~sh', '~~~'], ['  ```sh', '  ```'], ['---', '***']]) {
      expect(merged({
        separator: '\n',
        base: 'Intro.\n\nSetup.\n',
        draft: `Intro, mine.\n\n${open}\nmake\n${close}\n\nSetup.\n`,
        theirs: `Intro.\n\nSetup, theirs.\n\n${open}\nnpm test\n${close}\n`,
      })).toBe(`Intro, mine.\n\n${open}\nmake\n${close}\n\nSetup, theirs.\n\n${open}\nnpm test\n${close}\n`);
    }
  });

  it('clashes where both sides add a line that holds only a number, one above an edited paragraph and one below it', () => {
    expect(clashes({ separator: '\n', base: 'One.\n', draft: '2026\n\nMine.\n\nOne, mine.\n', theirs: 'One.\n\n2026\n\nTheirs.\n' }))
      .toEqual([{ draft: lines(1, 5), theirs: lines(1, 5), base: 'One.\n' }]);
  });

  it('clashes where both sides insert at one place and share a fence or a rule', () => {
    /* Both close the open code block. A second fence would open a new one. */
    const open = 'One.\n\n```sh\nmake\n';
    const close = '```\n';
    expect(clashes({ separator: '\n', base: open, draft: `${open}${close}`, theirs: `${open}${close}\nTheirs.\n` }))
      .toEqual([{ draft: lines(5, 5), theirs: lines(5, 7), base: '' }]);
    /* Both give the page properties, and a page holds one block of them. */
    expect(clashes({
      separator: '\n', base: 'One.\n', draft: '---\ntitle: Mine\n---\n\nOne.\n', theirs: '---\nstatus: draft\n---\n\nOne.\n',
    })).toEqual([{ draft: lines(1, 4), theirs: lines(1, 4), base: '' }]);
  });

  it('joins where one side writes the shared paragraph a second time on its own', () => {
    const draft = 'Note.\n\nOne, mine.\n\nNote.\n\nTwo.\n';
    expect(merged({ separator: '\n', base: 'One.\n\nTwo.\n', draft, theirs: 'Note.\n\nOne.\n\nTwo.\n' })).toBe(draft);
  });
});

describe('a paragraph added above the last one, which the other side removes', () => {
  const base = 'One.\n\nLast.\n';
  const removed = 'One.\n';

  it('joins, whichever side added it', () => {
    const added = 'One.\n\nAdded.\n\nLast.\n';
    expect(merged({ separator: '\n', base, draft: added, theirs: removed })).toBe('One.\n\nAdded.\n');
    expect(merged({ separator: '\n', base, draft: removed, theirs: added })).toBe('One.\n\nAdded.\n');
  });

  it('clashes where the addition has no blank line of its own, or repeats the line above it', () => {
    expect(clashes({ separator: '\n', base, draft: 'One.\n\nAdded.\nLast.\n', theirs: removed }))
      .toEqual([{ draft: lines(2, 4), theirs: lines(2, 1), base: '\nLast.\n' }]);
    expect(clashes({ separator: '\n', base: '- one\n- two\n', draft: '- one\n- new\n- one\n- two\n', theirs: '' }))
      .toEqual([{ draft: lines(1, 4), theirs: lines(1, 0), base: '- one\n- two\n' }]);
  });

  it('clashes where the draft moved lines rather than added them', () => {
    const draft = 'Two.\nOne.\n';
    expect(threeWayMerge({ separator: '\n', base: '\nOne.\nTwo.\n', draft, theirs: '\n\n' }))
      .toEqual({ text: draft, clashes: [{ draft: lines(1, 1), theirs: lines(1, 2), base: '\nOne.\nTwo.\n' }] });
  });
});

it('makes one clash of two in a paragraph broken over lines, with the lines between them', () => {
  expect(clashes({
    separator: '\n',
    base: 'one\ntwo\nthree\n', draft: 'one, mine\ntwo\nthree, mine\n', theirs: 'one, theirs\ntwo\nthree, theirs\n',
  })).toEqual([{ draft: lines(1, 3), theirs: lines(1, 3), base: 'one\ntwo\nthree\n' }]);
  /* Repeated lines can make the two blocks overlap on one side only. */
  expect(clashes({ separator: '\n', base: 'x y\na\nb\na\na\n', draft: 'b\n\nb\nb\na\nm\n', theirs: 'n\nb\na\n' }))
    .toEqual([{ draft: lines(1, 6), theirs: lines(1, 3), base: 'x y\na\nb\na\na\n' }]);
  expect(clashes({ separator: '\n', base: 'b\nb\na\na\nb\na\n', draft: 'n\na\nb\n', theirs: 'm\nb\nm\na\na\nb\nn\n' }))
    .toEqual([{ draft: lines(2, 4), theirs: lines(2, 7), base: 'b\nb\na\na\nb\na\n' }]);
});

it('merges again until its answer stays the same', () => {
  /* The first run ends with the clash on a blank line, and the second with
     it on the last paragraph. */
  expect(threeWayMerge({
    separator: '\n',
    base: 'blue gray blue\n\nblue', draft: 'blue gray blue \n', theirs: 'blue gray blue\nred\nblue gold\n\ngray\ngold\n',
  })).toEqual({
    text: 'blue gray blue \ngray\ngold\n',
    clashes: [{ draft: lines(1, 1), theirs: lines(1, 3), base: 'blue gray blue\nblue\n' }],
  });
});

it('ends the text as the draft does where the last paragraph clashes', () => {
  const ends = { separator: '\n', base: 'End.\n', theirs: 'End, theirs.' } as const;
  expect(threeWayMerge({ ...ends, draft: 'End, mine.\n' }).text).toBe('End, mine.\n');
  expect(threeWayMerge({ ...ends, theirs: 'End, theirs.\n', draft: 'End, mine.' }).text).toBe('End, mine.');
  /* The base's own ending goes with the clash. */
  expect(clashes({ separator: '\n', base: 'End.', draft: 'End, mine.\n', theirs: 'End, theirs.\n' })[0].base).toBe('End.');
  expect(clashes({ separator: '\n', base: 'Top.\n\nEnd.', draft: 'Top, mine.\n\nEnd.', theirs: 'Top, theirs.\n\nEnd.' })[0].base)
    .toBe('Top.\n');
  /* A paragraph that the newer version adds after the clash ends the text. */
  expect(threeWayMerge({ separator: '\n', base: 'End.', draft: 'End, mine.', theirs: 'End, theirs.\n\nMore.\n' }))
    .toEqual({ text: 'End, mine.\n\nMore.\n', clashes: [{ draft: lines(1, 1), theirs: lines(1, 1), base: 'End.\n' }] });
});

it('keeps a blank line under a line that ends with \\r', () => {
  /* Written as \n, the blank line would read as one line break with the \r. */
  expect(merged({
    separator: '\n',
    base: 'One.\n\nTwo.\n\nThree.\n',
    draft: 'One.\n\nTwo.\n\nThree, mine.\n',
    theirs: 'One, theirs.\r\rTwo.\n\nThree.\n',
  })).toBe('One, theirs.\r\r\nTwo.\n\nThree, mine.\n');
});

describe('sharedText', () => {
  it('gives the same text and the same clashes when the draft merges from it again', () => {
    const input: MergeInput = {
      separator: '\n',
      base: '| pink\n| gray\n\nMiddle.\n\nEnd.\n',
      draft: '| PINK\n\nMiddle.\n\nEnd, mine.\n',
      theirs: '|\ngray\n\nMiddle, revised.\n\nEnd, theirs.\n\nMore.\n',
    };
    const result = threeWayMerge(input);
    expect(result.clashes.length).toBeGreaterThan(1);
    expect(threeWayMerge({ ...input, base: sharedText(input.theirs, result.clashes), draft: result.text })).toEqual(result);
  });

  it('puts each clash back to its base, also where that changes the line count', () => {
    expect(sharedText('A.\nB1.\nB2.\nC.\nD.\n', [
      { theirs: lines(2, 3), base: 'B.\n' }, { theirs: lines(4, 4), base: '' }, { theirs: lines(6, 5), base: 'E.\nF.\n' },
    ])).toBe('A.\nB.\nD.\nE.\nF.\n');
  });

  it('starts a base below an open last line on a line of its own, and keeps an open last line at the end', () => {
    expect(sharedText('A.\nB.', [{ theirs: lines(3, 2), base: 'C.\n' }])).toBe('A.\nB.\nC.\n');
    expect(sharedText('A.\nB.', [{ theirs: lines(1, 1), base: 'A, old.\n' }])).toBe('A, old.\nB.');
  });

  it('leaves out the byte order mark and breaks every line as the version does', () => {
    expect(sharedText('\uFEFFA.\rB.\r', [{ theirs: lines(2, 2), base: 'Old.\n\nB.\n' }])).toBe('A.\rOld.\r\rB.\r');
  });
});

describe('clashBlock', () => {
  const BROKEN = 'one\ntwo\nthree\n';
  const at = (draft: LineRange, theirs = draft): MergeClash => ({ draft, theirs, base: 'two\n' });

  it('grows over the lines of a paragraph that both sides hold', () => {
    expect(clashBlock(BROKEN.replace('two', 'mine'), BROKEN.replace('two', 'theirs'), at(lines(2, 2))))
      .toEqual({ draft: lines(1, 3), theirs: lines(1, 3) });
  });

  it('stops at a blank line, at a line that starts its own block and at a line only one side holds', () => {
    const texts = (page: string) => [page.replace('X', 'mine'), page.replace('X', 'theirs')] as const;
    expect(clashBlock(...texts('one\n\nX\n\nthree\n'), at(lines(3, 3)))).toEqual({ draft: lines(3, 3), theirs: lines(3, 3) });
    expect(clashBlock(...texts('- one\n- X\n- three\n'), at(lines(2, 2)))).toEqual({ draft: lines(2, 2), theirs: lines(2, 2) });
    expect(clashBlock('own\nmine\nown\n', 'its\ntheirs\nits\n', at(lines(2, 2)))).toEqual({ draft: lines(2, 2), theirs: lines(2, 2) });
  });

  it('grows around a side that deleted its lines, as far as the other side\'s paragraph goes', () => {
    expect(clashBlock('one\nthree\n\nfour\n', 'one\ntheirs\nthree\n\nfour\n', at(lines(2, 1), lines(2, 2))))
      .toEqual({ draft: lines(1, 2), theirs: lines(1, 3) });
  });

  it('never leaves the texts', () => {
    expect(clashBlock('', '', at(lines(1, 0)))).toEqual({ draft: lines(1, 0), theirs: lines(1, 0) });
    expect(clashBlock('mine', 'theirs', at(lines(1, 1)))).toEqual({ draft: lines(1, 1), theirs: lines(1, 1) });
  });

  it('compares lines without their line breaks and without the byte order mark', () => {
    expect(clashBlock('one\r\nmine\r\nthree', '\uFEFFone\ntheirs\nthree\n', at(lines(2, 2))))
      .toEqual({ draft: lines(1, 3), theirs: lines(1, 3) });
  });
});

it('joins a change both sides made the same way once', () => {
  expect(merged({ separator: '\n', base: 'a\n\nb\n', draft: 'a\n\nB\n', theirs: 'a\n\nB\n' })).toBe('a\n\nB\n');
  expect(merged({
    separator: '\n',
    base: 'a\n\nb\n\nc\n',
    draft: 'A\n\nb\n\nC\n',
    theirs: 'a\n\nb\n\nC\n',
  })).toBe('A\n\nb\n\nC\n');
});

it('joins a paragraph both sides added once, when one side also edited the paragraph before it', () => {
  /* The user copies the agent's new paragraph into the draft and fixes the
     paragraph above it. Both diffs must place the new paragraph on the same
     side of the blank line between them. */
  const base = 'P1.\n\nP2.\n';
  const added = 'P1.\n\nShared paragraph.\n\nP2.\n';
  expect(merged({ separator: '\n', base, draft: 'P1, mine.\n\nShared paragraph.\n\nP2.\n', theirs: added }))
    .toBe('P1, mine.\n\nShared paragraph.\n\nP2.\n');
  expect(merged({ separator: '\n', base, draft: added, theirs: 'P1, theirs.\n\nShared paragraph.\n\nP2.\n' }))
    .toBe('P1, theirs.\n\nShared paragraph.\n\nP2.\n');
});

/* mulberry32, as in anchorResolver.replay.test.tsx: a small seeded generator,
   so every run builds the same pages. */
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

interface SidePageInput {
  paragraphs: readonly string[];
  /* The shared paragraph goes before this base paragraph, or last. */
  sharedAt: number;
  name: string;
  random: () => number;
}

interface SidePage {
  paragraphs: string[];
  /* The lines only this side wrote. */
  own: string[];
  /* The base paragraphs this side edited. */
  edited: string[];
}

/* One side's page: each base paragraph kept or edited, a paragraph of the
   side's own added after some, and the shared paragraph added before
   paragraph `sharedAt`. No side removes a paragraph: where one side removes
   the paragraph beside the spot where the other adds the same one, diff3
   writes that one twice, node-diff3 included. */
function sidePage(args: SidePageInput): SidePage {
  const side: SidePage = { paragraphs: [], own: [], edited: [] };
  args.paragraphs.forEach((text, index) => {
    if (index === args.sharedAt) side.paragraphs.push('Shared paragraph.');
    if (args.random() < 0.3) {
      const edited = `${text} Edited by ${args.name}.`;
      side.paragraphs.push(edited);
      side.own.push(edited);
      side.edited.push(text);
    } else {
      side.paragraphs.push(text);
    }
    if (args.random() < 0.15) {
      const added = `Added by ${args.name} after ${index}.`;
      side.paragraphs.push(added);
      side.own.push(added);
    }
  });
  if (args.sharedAt === args.paragraphs.length) side.paragraphs.push('Shared paragraph.');
  return side;
}

function count(lines: readonly string[], line: string): number {
  return lines.filter((each) => each === line).length;
}

it('writes every line of a clean merge as often as the two sides call for, across seeded pages', () => {
  /* Both sides add the same paragraph at the same place, and each may edit
     or add other paragraphs. A clean merge must hold the shared paragraph
     once, each side's own lines once, the base paragraphs neither side
     edited once, and none that a side edited. */
  const random = seeded(4815);
  let clean = 0;
  const cases = 2_000;
  for (let run = 0; run < cases; run += 1) {
    const paragraphs = numbered(2 + Math.floor(random() * 6));
    const sharedAt = Math.floor(random() * (paragraphs.length + 1));
    const mine = sidePage({ paragraphs, sharedAt, name: 'mine', random });
    const yours = sidePage({ paragraphs, sharedAt, name: 'theirs', random });
    const input: MergeInput = { separator: '\n', base: page(paragraphs), draft: page(mine.paragraphs), theirs: page(yours.paragraphs) };
    const result = threeWayMerge(input);
    if (result.clashes.length > 0) continue;
    clean += 1;
    const written = result.text.split('\n').filter((line) => line !== '');
    const context = JSON.stringify(input);
    expect(count(written, 'Shared paragraph.'), context).toBe(1);
    for (const line of [...mine.own, ...yours.own]) expect(count(written, line), context).toBe(1);
    const edited = new Set([...mine.edited, ...yours.edited]);
    for (const text of paragraphs) expect(count(written, text), context).toBe(edited.has(text) ? 0 : 1);
    expect(written.length, context).toBe(1 + mine.own.length + yours.own.length + paragraphs.length - edited.size);
  }
  /* Enough of the pages merge clean for the checks above to mean something:
     about half of the 2,000 do. */
  expect(clean).toBeGreaterThan(cases / 3);
});

/* Makes a page's words: most with a number of their own, so a test can tell
   where each went, and some that come again and again, as in prose. */
function wordMaker(random: () => number): (count: number) => string {
  let made = 0;
  const word = () => {
    if (random() < 0.3) return ['and', 'the', 'of', 'a'][Math.floor(random() * 4)];
    made += 1;
    return `base${made}`;
  };
  return count => Array.from({ length: count }, word).join(' ');
}

/* One paragraph of 6 to 13 words, in one line or broken over two, or a list. */
function randomBlock(random: () => number, words: (count: number) => string): string {
  const some = () => words(6 + Math.floor(random() * 8));
  const kind = random();
  if (kind < 0.7) return `${some()}.`;
  if (kind < 0.85) return `${some()}\n${some()}.`;
  return `- ${some()}\n- ${some()}\n- ${some()}`;
}

/* The page with one paragraph split in two, two joined into one, or a run of
   words moved from one to the next, up or down. */
function reshaped(blocks: readonly string[], random: () => number): string[] {
  const at = Math.floor(random() * blocks.length);
  const picked = blocks.slice(at, at + 2);
  if (picked.some(block => block.includes('\n'))) return [...blocks];
  const [first, second = []] = picked.map(block => block.split(' '));
  const cut = 3 + Math.floor(random() * (first.length - 5));
  const shapes = [[first.slice(0, cut), first.slice(cut), second]];
  if (second.length > 0) {
    shapes.push(
      [[...first, ...second]],
      [first.slice(0, cut), [...first.slice(cut), ...second]],
      [[...first, ...second.slice(0, 3)], second.slice(3)],
    );
  }
  const shape = shapes[Math.floor(random() * shapes.length)].map(words => words.join(' ')).filter(text => text !== '');
  return [...blocks.slice(0, at), ...shape, ...blocks.slice(at + 2)];
}

interface RandomSideInput {
  blocks: readonly string[];
  name: string;
  removes: boolean;
  random: () => number;
}

/* One side's page: words added to some blocks, some blocks added, and some
   removed where the side `removes`. Every word the side adds is its own. */
function randomSide({ blocks, name, removes, random }: RandomSideInput): string {
  let added = 0;
  const own = () => { added += 1; return `${name}${added}`; };
  return page(blocks.flatMap(block => {
    const kind = random();
    const kept = removes && kind < 0.1 ? [] : [block];
    if (kind > 0.6) {
      const words = block.split(' ');
      words.splice(1 + Math.floor(random() * (words.length - 1)), 0, own());
      kept[0] = words.join(' ');
    }
    if (random() < 0.12) kept.push(`${own()} ${own()} ${own()}.`);
    return kept;
  }));
}

function wordsOf(text: string, pattern: RegExp): string[] {
  return [...text.matchAll(pattern)].map(([word]) => word).sort();
}

/* The merge's text with the newer version's lines at every clash. */
function withTheirs({ text, clashes: found }: MergeResult, theirs: string): string {
  const taken = text.split('\n');
  for (const clash of [...found].reverse()) {
    taken.splice(clash.draft.from - 1, clash.draft.to - clash.draft.from + 1, ...theirs.split('\n').slice(clash.theirs.from - 1, clash.theirs.to));
  }
  return taken.join('\n');
}

it('loses and doubles no word that a side added or both sides kept, across seeded pages', () => {
  /* Each numbered word is in a page once. So a word that both sides kept must
     be in the text once, whichever side each clash ends with, and so must a
     word of the draft's own as merged, and one of the newer version's own once
     its lines are taken. One side also splits a paragraph, joins two or moves
     words between two. That side removes nothing: a removed paragraph beside
     one that it splits can match one of the halves by their common words. */
  const random = seeded(5921);
  let clashing = 0;
  for (let run = 0; run < 1_500; run += 1) {
    const words = wordMaker(random);
    const blocks = Array.from({ length: 2 + Math.floor(random() * 5) }, () => randomBlock(random, words));
    const shaped = reshaped(blocks, random);
    const draftShapes = random() < 0.5;
    const input: MergeInput = {
      separator: '\n',
      base: page(blocks),
      draft: randomSide({ blocks: draftShapes ? shaped : blocks, name: 'mine', removes: !draftShapes, random }),
      theirs: randomSide({ blocks: draftShapes ? blocks : shaped, name: 'their', removes: draftShapes, random }),
    };
    const result = threeWayMerge(input);
    const context = JSON.stringify(input);
    const taken = withTheirs(result, input.theirs);
    expect(wordsOf(result.text, /mine\d+/g), context).toEqual(wordsOf(input.draft, /mine\d+/g));
    expect(wordsOf(taken, /their\d+/g), context).toEqual(wordsOf(input.theirs, /their\d+/g));
    const theirBase = new Set(wordsOf(input.theirs, /base\d+/g));
    const kept = wordsOf(input.draft, /base\d+/g).filter(word => theirBase.has(word));
    for (const text of [result.text, taken]) {
      expect(wordsOf(text, /base\d+/g).filter(word => kept.includes(word)), context).toEqual(kept);
    }
    /* Each clash covers the same lines of the draft on the merge's text. */
    const textLines = result.text.split('\n');
    const theirLines = input.theirs.split('\n');
    for (const { draft, theirs } of result.clashes) {
      expect(textLines.slice(draft.from - 1, draft.to), context).not.toEqual(theirLines.slice(theirs.from - 1, theirs.to));
    }
    expect(threeWayMerge({ ...input, base: sharedText(input.theirs, result.clashes), draft: result.text }), context).toEqual(result);
    if (result.clashes.length > 0) clashing += 1;
  }
  expect(clashing).toBeGreaterThan(300);
});

it('merges a CRLF page with a byte order mark, whose draft holds the text without it', () => {
  /* Stored versions keep the file's U+FEFF. The editor keeps it as a flag
     beside the text, so the draft never starts with it, and neither does the
     merged text. */
  expect(merged({
    separator: '\r\n',
    base: '﻿# Title\r\n\r\nBody.\r\n',
    draft: '# Title\r\n\r\nBody.\r\n',
    theirs: '﻿# New title\r\n\r\nBody.\r\n',
  })).toBe('# New title\r\n\r\nBody.\r\n');
  expect(merged({
    separator: '\r\n',
    base: '﻿# Title\r\n\r\nOne.\r\n\r\nEnd.\r\n',
    draft: '# Title\r\n\r\nOne.\r\n\r\nEnd, mine.\r\n',
    theirs: '﻿# New title\r\n\r\nOne.\r\n\r\nEnd.\r\n',
  })).toBe('# New title\r\n\r\nOne.\r\n\r\nEnd, mine.\r\n');
  expect(merged({
    separator: '\r\n',
    base: '﻿# Title\r\nLine two.\r\n\r\nEnd.\r\n',
    draft: '# Title\r\nLine two.\r\n\r\nEnd, mine.\r\n',
    theirs: '﻿# Title\r\nLine two, theirs.\r\n\r\nEnd.\r\n',
  })).toBe('# Title\r\nLine two, theirs.\r\n\r\nEnd, mine.\r\n');
});

it('keeps CRLF and CR text byte for byte, with and without a last line break', () => {
  const crlf = '# Title\r\n\r\nOne line.\r\n\r\n- item\r\n';
  expect(merged({ separator: '\r\n', base: crlf, draft: crlf, theirs: crlf })).toBe(crlf);
  expect(merged({ separator: '\r\n', base: 'a\r\n\r\nb', draft: 'a\r\n\r\nb', theirs: 'a\r\n\r\nb' })).toBe('a\r\n\r\nb');
  expect(merged({
    separator: '\r\n',
    base: 'Top.\r\n\r\nMiddle.\r\n\r\nEnd.\r\n',
    draft: 'Top, mine.\r\n\r\nMiddle.\r\n\r\nEnd.\r\n',
    theirs: 'Top.\r\n\r\nMiddle.\r\n\r\nEnd, theirs.\r\n',
  })).toBe('Top, mine.\r\n\r\nMiddle.\r\n\r\nEnd, theirs.\r\n');
  expect(merged({ separator: '\r', base: 'a\r\rb\r', draft: 'A\r\rb\r', theirs: 'a\r\rB\r' })).toBe('A\r\rB\r');
});

it('merges a newer version saved with LF into a CRLF draft as CRLF', () => {
  const text = merged({
    separator: '\r\n',
    base: 'Title\r\n\r\nOne.\r\n\r\nTwo.\r\n',
    draft: 'Title\r\n\r\nOne, edited.\r\n\r\nTwo.\r\n',
    theirs: 'Title\n\nOne.\n\nTwo.\n\nThree.\n',
  });
  expect(text).toBe('Title\r\n\r\nOne, edited.\r\n\r\nTwo.\r\n\r\nThree.\r\n');
  expect(text).not.toMatch(/[^\r]\n|^\n/);
  /* A version that changed only its line breaks changes nothing. */
  expect(merged({
    separator: '\r\n',
    base: 'Title\r\n\r\nOne.\r\n',
    draft: 'Title, mine\r\n\r\nOne.\r\n',
    theirs: 'Title\n\nOne.\n',
  })).toBe('Title, mine\r\n\r\nOne.\r\n');
  expect(merged({ separator: '\r', base: 'a\r\rb\r', draft: 'A\r\rb\r', theirs: 'a\n\nB\n' })).toBe('A\r\rB\r');
});

it('merges a file with mixed line breaks, whose draft keeps each lone \\n where the file had it', () => {
  /* The editor splits a \r\n file only on \r\n, so its draft keeps the
     file's lone \n inside a line. The user changed nothing on that line. */
  const base = 'Title\r\nOne.\nTwo.\r\n\r\nEnd.\r\n';
  expect(merged({
    separator: '\r\n',
    base,
    draft: 'Title\r\nOne.\nTwo.\r\n\r\nEnd, mine.\r\n',
    theirs: 'Title\r\nOne, theirs.\nTwo.\r\n\r\nEnd.\r\n',
  })).toBe('Title\r\nOne, theirs.\nTwo.\r\n\r\nEnd, mine.\r\n');
  /* A newer version that breaks its lines as the file does keeps each line
     it changed as it wrote it: the \r\n on the line it changed in a \n file. */
  expect(merged({
    separator: '\n', base: 'a\nb\r\nc\n\nd\n', draft: 'a\nb\r\nc\n\nD\n', theirs: 'a\nB\r\nc\n\nd\n',
  })).toBe('a\nB\r\nc\n\nD\n');
  /* A line that neither side changed keeps the draft's lone \n. */
  expect(merged({ separator: '\r\n', base, draft: base, theirs: 'Title\nOne.\nTwo, theirs.\n\nEnd.\n' }))
    .toBe('Title\r\nOne.\nTwo, theirs.\r\n\r\nEnd.\r\n');
  expect(merged({
    separator: '\r\n',
    base: 'A\r\nB\nC\r\n\r\nD\r\n',
    draft: 'A\r\nB\nC\r\n\r\nD, mine\r\n',
    theirs: 'A, theirs\r\nB\nC\r\n\r\nD\r\n',
  })).toBe('A, theirs\r\nB\nC\r\n\r\nD, mine\r\n');
  /* A change the merge takes from the draft keeps its lone \n too. */
  expect(merged({
    separator: '\r\n',
    base,
    draft: 'Title\r\nOne, mine.\nTwo.\r\n\r\nEnd.\r\n',
    theirs: 'Title\r\nOne.\nTwo.\r\n\r\nEnd, theirs.\r\n',
  })).toBe('Title\r\nOne, mine.\nTwo.\r\n\r\nEnd, theirs.\r\n');
  /* A clash counts the lone \n as a line break on every text, as LibraryDiff does. */
  expect(clashes({
    separator: '\r\n',
    base,
    draft: 'Title\r\nOne, mine.\nTwo.\r\n\r\nEnd.\r\n',
    theirs: 'Title\r\nOne, theirs.\nTwo.\r\n\r\nEnd.\r\n',
  })).toEqual([{ draft: lines(2, 2), theirs: lines(2, 2), base: 'One.\r\n' }]);
});

it('merges where one side has a last line without a line break', () => {
  /* The newer version adds a line after the base's unterminated last line. */
  expect(merged({
    separator: '\n',
    base: 'Top.\n\nMiddle.\n\nEnd.',
    draft: 'Top, edited.\n\nMiddle.\n\nEnd.',
    theirs: 'Top.\n\nMiddle.\n\nEnd.\nAfter end.\n',
  })).toBe('Top, edited.\n\nMiddle.\n\nEnd.\nAfter end.\n');
  /* The draft removed the last line break, and the merge keeps that. */
  expect(merged({
    separator: '\n',
    base: 'Top.\n\nEnd.\n',
    draft: 'Top.\n\nEnd.',
    theirs: 'Top, by the agent.\n\nEnd.\n',
  })).toBe('Top, by the agent.\n\nEnd.');
  /* Both add a line after it, which only inserts lines, so both join with a
     blank line between them, and no side changed the missing last line break. */
  expect(merged({ separator: '\n', base: 'End.', draft: 'End.\nMine.', theirs: 'End.\nTheirs.' }))
    .toBe('End.\nMine.\n\nTheirs.');
});

it('merges onto an empty base, joining what both sides add, and clashes when the two share a line of text', () => {
  expect(merged({ separator: '\n', base: '', draft: 'Mine.\n', theirs: 'Theirs.\nTwo lines.\n' }))
    .toBe('Mine.\n\nTheirs.\nTwo lines.\n');
  expect(clashes({ separator: '\n', base: '', draft: 'Mine.\n\nShared.\n', theirs: 'Shared.\n' }))
    .toEqual([{ draft: lines(1, 3), theirs: lines(1, 1), base: '' }]);
  expect(merged({ separator: '\n', base: '', draft: 'Same.\n', theirs: 'Same.\n' })).toBe('Same.\n');
  expect(merged({ separator: '\r\n', base: '', draft: '', theirs: 'New.\nPage.\n' })).toBe('New.\r\nPage.\r\n');
  expect(merged({ separator: '\n', base: '', draft: '', theirs: '' })).toBe('');
});

/* A work item's description as the server writes it: a title with no final
   line break. */
const DESCRIPTION = 'Do the thing';

it('joins a line the draft adds at the end with the newer version\'s append there, the draft\'s first', () => {
  expect(merged({
    separator: '\n',
    base: DESCRIPTION,
    draft: 'Do the thing\nChecked the CI log.',
    theirs: 'Do the thing\n\nThe fixture resets the clock.\n',
  })).toBe('Do the thing\nChecked the CI log.\n\nThe fixture resets the clock.\n');
  /* The same in the middle of a page: both add a paragraph before B. */
  expect(merged({ separator: '\n', base: 'A\n\nB\n', draft: 'A\n\nMine.\n\nB\n', theirs: 'A\n\nTheirs.\n\nB\n' }))
    .toBe('A\n\nMine.\n\nTheirs.\n\nB\n');
});

it('parts the blank line that a draft ends with from the newer version\'s append', () => {
  /* The user pressed Enter twice, so the next words go below the last line. */
  expect(merged({ separator: '\n', base: 'A\n', draft: 'A\n\n', theirs: 'A\n\nTheirs.\n' })).toBe('A\n\n\n\nTheirs.\n');
  expect(merged({ separator: '\n', base: 'A\n\nB\n', draft: 'A\n\n\nB\n', theirs: 'A\n\nTheirs.\n\nB\n' }))
    .toBe('A\n\n\nTheirs.\n\nB\n');
});

describe('where both sides write among the same blank lines', () => {
  interface JoinCase {
    place: string;
    base: string;
    draft: string;
    theirs: string;
    text: string;
  }
  const LAST = 'The last line.';
  const NEXT = '## Next\n\nMore.\n';
  /* The page saved itself after the user pressed Enter twice, and the user
     types on while the newer version goes on from that save. */
  const CASES: JoinCase[] = [
    {
      place: 'at the page\'s end, where the newer version adds a paragraph under the blank lines',
      base: `${LAST}\n\n\n`, draft: `${LAST}\n\nMine.\n`, theirs: `${LAST}\n\n\nTheirs.\n`,
      text: `${LAST}\n\nMine.\n\nTheirs.\n`,
    },
    {
      place: 'at the page\'s end, where it adds a paragraph in their place',
      base: `${LAST}\n\n\n`, draft: `${LAST}\n\nMine.\n`, theirs: `${LAST}\n\nTheirs.\n`,
      text: `${LAST}\n\nMine.\n\nTheirs.\n`,
    },
    {
      place: 'at the page\'s end, where it adds a section in their place',
      base: `${LAST}\n\n\n`, draft: `${LAST}\n\nMine.\n\nMine too.\n`, theirs: `${LAST}\n\n${NEXT}`,
      text: `${LAST}\n\nMine.\n\nMine too.\n\n${NEXT}`,
    },
    {
      place: 'at the end of a page without a last line break, where it adds a paragraph',
      base: `${LAST}\n\n`, draft: `${LAST}\n\nMine.`, theirs: `${LAST}\n\nTheirs.\n`,
      text: `${LAST}\n\nMine.\n\nTheirs.`,
    },
    {
      place: 'at the end of a page without a last line break, where it rewords the last line and removes them',
      base: `${LAST}\n\n`, draft: `${LAST}\n\nMine.`, theirs: 'The very last line.\n',
      text: 'The very last line.\n\nMine.',
    },
    {
      place: 'at the page\'s end, where it rewrites the last paragraph and removes them',
      base: `${LAST}\n\n\n`, draft: `${LAST}\n\nMine.\n`, theirs: 'Something else.\n',
      text: 'Something else.\n\nMine.\n',
    },
    {
      place: 'at the page\'s end, where it removes the last paragraph with them',
      base: `Top.\n\n${LAST}\n\n\n`, draft: `Top.\n\n${LAST}\n\nMine.\n`, theirs: 'Top.\n',
      text: 'Top.\n\nMine.\n',
    },
    {
      place: 'at the page\'s end, where the user pressed Enter twice more',
      base: `${LAST}\n\n`, draft: `${LAST}\n\nMine.\n\n`, theirs: `${LAST}\n\nTheirs.\n`,
      text: `${LAST}\n\nMine.\n\n\n\nTheirs.\n`,
    },
    {
      place: 'at the page\'s start',
      base: LAST, draft: `Mine.\n\nMine too.\n\n${LAST}`, theirs: `Theirs.\n\n${LAST}`,
      text: `Mine.\n\nMine too.\n\nTheirs.\n\n${LAST}`,
    },
    {
      place: 'in the middle, where it adds a paragraph and removes the extra ones',
      base: 'One.\n\n\n\nTwo.\n', draft: 'One.\n\nMine.\n\nTwo.\n', theirs: 'One.\n\nTheirs.\n\nTwo.\n',
      text: 'One.\n\nMine.\n\nTheirs.\n\nTwo.\n',
    },
    {
      place: 'in the middle, where it adds a section and the user writes two paragraphs',
      base: 'One.\n\n\n\nTwo.\n', draft: 'One.\n\nMine.\n\nMine too.\n\nTwo.\n', theirs: `One.\n\n${NEXT}\nTwo.\n`,
      text: `One.\n\nMine.\n\nMine too.\n\n${NEXT}\nTwo.\n`,
    },
    {
      place: 'in the middle, where it removes the only one',
      base: 'One.\n\nTwo.\n', draft: 'One.\n\nMine.\n\nTwo.\n', theirs: 'One.\nTwo.\n',
      text: 'One.\n\nMine.\n\nTwo.\n',
    },
    {
      place: 'in the middle, where the user removes the only one',
      base: 'One.\n\nTwo.\n', draft: 'One.\nTwo.\n', theirs: 'One.\n\nTheirs.\n\nTwo.\n',
      text: 'One.\n\nTheirs.\n\nTwo.\n',
    },
  ];

  it.each(CASES)('keeps each side\'s paragraphs whole and together $place', ({ base, draft, theirs, text }) => {
    expect(merged({ separator: '\n', base, draft, theirs })).toBe(text);
    const crlf = (page: string) => page.replaceAll('\n', '\r\n');
    expect(merged({ separator: '\r\n', base: crlf(base), draft: crlf(draft), theirs })).toBe(crlf(text));
  });

  const LIST = '- one\n';
  const TABLE = '| a |\n| - |\n| one |\n';
  const BLOCKS: JoinCase[] = [
    { place: 'items line under line', base: LIST, draft: `${LIST}- mine\n  more\n`, theirs: `${LIST}- theirs\n`, text: `${LIST}- mine\n  more\n- theirs\n` },
    ...[LIST, `${LIST}  Its second line.\n`].map(base => ({
      place: `an item right under a line that the user adds to the item above, which has ${base === LIST ? 'one line' : 'two'}`,
      base, draft: `${base}  mine\n`, theirs: `${base}- theirs\n`, text: `${base}  mine\n- theirs\n`,
    })),
    {
      place: 'a line that goes on in the paragraph above with it, above the user\'s paragraph',
      base: 'One.\n', draft: 'One.\n\nMine.\n', theirs: 'One.\ntheirs\n', text: 'One.\ntheirs\n\nMine.\n',
    },
    { place: 'rows line under line', base: TABLE, draft: `${TABLE}| mine |\n`, theirs: `${TABLE}| theirs |\n`, text: `${TABLE}| mine |\n| theirs |\n` },
    { place: 'lines of one paragraph line under line', base: 'a\nb\n', draft: 'a\nmine\nb\n', theirs: 'a\ntheirs\nb\n', text: 'a\nmine\ntheirs\nb\n' },
    { place: 'headings with a blank line between', base: 'One.\n', draft: 'One.\n## Mine\n', theirs: 'One.\n## Theirs\n', text: 'One.\n## Mine\n\n## Theirs\n' },
    {
      place: 'a new row in its table, above the user\'s paragraph',
      base: TABLE, draft: `${TABLE}\nMine.\n`, theirs: `${TABLE}| theirs |\n`, text: `${TABLE}| theirs |\n\nMine.\n`,
    },
    {
      place: 'both new rows in their table, above the user\'s paragraph and the newer version\'s section',
      base: TABLE, draft: `${TABLE}| mine |\n\nMine.\n`, theirs: `${TABLE}| theirs |\n\n${NEXT}`,
      text: `${TABLE}| mine |\n| theirs |\n\nMine.\n\n${NEXT}`,
    },
    {
      place: 'new lines in the paragraph above, and the user\'s paragraph below them',
      base: 'One.\n', draft: 'One.\nmine\n\nMine.\n', theirs: 'One.\ntheirs\n', text: 'One.\nmine\n\ntheirs\n\nMine.\n',
    },
    {
      place: 'a new item in a list in the middle of the page',
      base: `${LIST}\nEnd.\n`, draft: `${LIST}\nMine.\n\nEnd.\n`, theirs: `${LIST}- theirs\n\nEnd.\n`,
      text: `${LIST}- theirs\n\nMine.\n\nEnd.\n`,
    },
    {
      place: 'a new list below the user\'s paragraph',
      base: 'One.\n', draft: 'One.\n\nMine.\n', theirs: 'One.\n\n- theirs\n', text: 'One.\n\nMine.\n\n- theirs\n',
    },
    { place: 'a list apart from a paragraph above it', base: '', draft: 'Mine.\n', theirs: LIST, text: `Mine.\n\n${LIST}` },
    { place: 'a list apart from a paragraph below it', base: '', draft: LIST, theirs: 'Theirs.\n', text: `${LIST}\nTheirs.\n` },
    {
      place: 'a new item with its own paragraphs and the item below it in the list',
      base: LIST, draft: `${LIST}\nMine.\n`, theirs: `${LIST}- theirs\n\n  Its detail.\n\n- two\n\nTheirs.\n`,
      text: `${LIST}- theirs\n\n  Its detail.\n\n- two\n\nMine.\n\nTheirs.\n`,
    },
    {
      place: 'a section that starts right under the paragraph below the user\'s',
      base: 'One.\n', draft: 'One.\n\nMine.\n', theirs: 'One.\n## Next\nMore.\n', text: 'One.\n\nMine.\n\n## Next\nMore.\n',
    },
    ...['```', '~~~'].map(fence => ({
      place: `a code block between ${fence} whole`,
      base: 'One.\n', draft: 'One.\n\nMine.\n', theirs: `One.\n${fence}\na\n\nb\n${fence}\n`, text: `One.\n\nMine.\n\n${fence}\na\n\nb\n${fence}\n`,
    })),
    ...[
      { block: 'list', mine: '- mine\n', first: '- one\n- two\n' },
      { block: 'paragraph', mine: 'Mine first.\n', first: 'The next line.\nIt goes on.\n' },
      { block: 'quote', mine: '> Mine first.\n', first: '> A quote.\n' },
    ].flatMap(({ block, mine, first }) => [
      {
        place: `the user's new first line of a ${block} on it, below a line added to the paragraph above`,
        base: `Top.\n\n${first}`, draft: `Top.\n\n${mine}${first}`, theirs: `Top.\ntheirs\n\n${first}`, text: `Top.\ntheirs\n\n${mine}${first}`,
      },
      {
        place: `the user's new first line of a ${block} on it, below a paragraph added above`,
        base: `Top.\n\n${first}`, draft: `Top.\n\n${mine}${first}`, theirs: `Top.\n\nTheirs.\n\n${first}`, text: `Top.\n\nTheirs.\n\n${mine}${first}`,
      },
    ]),
    {
      place: 'the user\'s new paragraph above the newer version\'s, and the user\'s new first item on its list',
      base: `Top.\n\n${LIST}`, draft: `Top.\n\nMine.\n\n- mine\n${LIST}`, theirs: `Top.\n\nTheirs.\n\n${LIST}`,
      text: `Top.\n\nMine.\n\nTheirs.\n\n- mine\n${LIST}`,
    },
    {
      place: 'a blank line that only one side adds',
      base: 'a\nb\n', draft: 'a\nmine\nb\n', theirs: 'a\n\nb\n', text: 'a\nmine\n\nb\n',
    },
    {
      place: 'the user\'s blank lines where the newer version changes only blank lines',
      base: 'One.\n\n\nTwo.\n', draft: 'One.\n\nMine.\n\n\nTwo.\n', theirs: 'One.\n\n\n\nTwo.\n', text: 'One.\n\nMine.\n\n\nTwo.\n',
    },
  ];

  it.each(BLOCKS)('keeps $place', ({ base, draft, theirs, text }) => {
    expect(merged({ separator: '\n', base, draft, theirs })).toBe(text);
  });
});

it('joins the same insertions on a CRLF page, also when the newer version breaks its lines with LF', () => {
  const expected = 'Do the thing\r\nChecked the CI log.\r\n\r\nThe fixture resets the clock.\r\n';
  const draft = 'Do the thing\r\nChecked the CI log.';
  for (const theirs of ['Do the thing\r\n\r\nThe fixture resets the clock.\r\n', 'Do the thing\n\nThe fixture resets the clock.\n']) {
    expect(merged({ separator: '\r\n', base: DESCRIPTION, draft, theirs })).toBe(expected);
  }
});

it('joins an edit to the line before the last with an append after a last line that has no line break', () => {
  expect(merged({ separator: '\n', base: 'L1\nL2', draft: 'L1 edited\nL2', theirs: 'L1\nL2\n\nAgent.\n' }))
    .toBe('L1 edited\nL2\n\nAgent.\n');
});

it('joins the same append from both sides once, whichever side ends it with a line break', () => {
  const theirs = 'Do the thing\n\nThe fixture resets the clock.\n';
  expect(merged({ separator: '\n', base: DESCRIPTION, draft: theirs, theirs })).toBe(theirs);
  expect(merged({ separator: '\n', base: DESCRIPTION, draft: 'Do the thing\n\nThe fixture resets the clock.', theirs }))
    .toBe(theirs);
});

it('joins an append with a draft edit of the last line, which the append only touches', () => {
  for (const ending of ['', '\n']) {
    expect(merged({
      separator: '\n',
      base: `Do the thing${ending}`,
      draft: `Do the thing, now${ending}`,
      theirs: 'Do the thing\n\nAgent note.\n',
    })).toBe('Do the thing, now\n\nAgent note.\n');
  }
});

it('clashes on a base line both sides changed, and joins the paragraph one of them adds after it', () => {
  expect(threeWayMerge({
    separator: '\n',
    base: 'Intro.\nEnd.',
    draft: 'Intro.\nEnd, mine.\nMine.',
    theirs: 'Intro.\nEnd, theirs.\n\nTheirs.\n',
  })).toEqual({
    text: 'Intro.\nEnd, mine.\nMine.\n\nTheirs.\n',
    clashes: [{ draft: lines(2, 3), theirs: lines(2, 2), base: 'End.\n' }],
  });
});

it('clashes on two appends at one point that share a line of text, which joining would write twice', () => {
  /* The user copied the agent's paragraph and wrote another before it. */
  expect(clashes({
    separator: '\n',
    base: DESCRIPTION,
    draft: 'Do the thing\n\nChecked the CI log.\n\nThe fixture resets the clock.\n',
    theirs: 'Do the thing\n\nThe fixture resets the clock.\n',
  })).toEqual([{ draft: lines(2, 5), theirs: lines(2, 3), base: '' }]);
});

it('merges the final line break as a flag, apart from the last line\'s text', () => {
  /* The newer version only adds the final line break, and the draft edits a middle line. */
  expect(merged({
    separator: '\n',
    base: 'Top.\nMiddle.\nEnd.',
    draft: 'Top.\nMiddle, mine.\nEnd.',
    theirs: 'Top.\nMiddle.\nEnd.\n',
  })).toBe('Top.\nMiddle, mine.\nEnd.\n');
  /* The draft only adds it, and the newer version edits a middle line. */
  expect(merged({
    separator: '\r\n',
    base: 'Top.\r\nMiddle.\r\nEnd.',
    draft: 'Top.\r\nMiddle.\r\nEnd.\r\n',
    theirs: 'Top.\r\nMiddle, theirs.\r\nEnd.',
  })).toBe('Top.\r\nMiddle, theirs.\r\nEnd.\r\n');
  /* The newer version only removes it, and the draft edits the last line itself. */
  expect(merged({
    separator: '\n',
    base: 'Top.\nMiddle.\nEnd.\n',
    draft: 'Top.\nMiddle.\nEnd, mine.\n',
    theirs: 'Top.\nMiddle.\nEnd.',
  })).toBe('Top.\nMiddle.\nEnd, mine.');
  /* Both remove it, and agree. */
  expect(merged({ separator: '\n', base: 'A\nB\nC\n', draft: 'A, mine\nB\nC', theirs: 'A\nB\nC' })).toBe('A, mine\nB\nC');
});

it('clashes when one side deletes a line the other edits, with an empty range on the deleting side', () => {
  const base = 'a\n\nb\n\nc\n';
  expect(clashes({ separator: '\n', base, draft: 'a\n\n\nc\n', theirs: 'a\n\nB\n\nc\n' }))
    .toEqual([{ draft: lines(3, 2), theirs: lines(3, 3), base: 'b\n' }]);
  expect(clashes({ separator: '\n', base, draft: 'a\n\nB\n\nc\n', theirs: 'a\n\n\nc\n' }))
    .toEqual([{ draft: lines(3, 3), theirs: lines(3, 2), base: 'b\n' }]);
});

it('merges a long page with a blank line between every paragraph quickly', () => {
  /* A diff whose cost grows with each repeated line, as node-diff3's does,
     took 24 to 28 seconds on this page. */
  const paragraphs = numbered(2_000);
  const base = page(paragraphs);
  const theirs = base.replace('Paragraph 1995.', 'Paragraph 1995, revised.');
  const started = performance.now();
  expect(merged({ separator: '\n', base, draft: `Top line.\n\n${base}`, theirs })).toBe(`Top line.\n\n${theirs}`);
  expect(performance.now() - started).toBeLessThan(2_000);
});

it('treats a newer version past the edit bound as one change from its first changed line to its last', () => {
  /* The newer version rewrites every even paragraph but the first and last
     ten. Each rewritten line counts two edits, which passes the bound. */
  const paragraphs = numbered(MERGE_MAX_EDITS + 100);
  const rewritten = paragraphs.map((text, index) => (index >= 10 && index < paragraphs.length - 10 && index % 2 === 0
    ? `${text} Rewritten.`
    : text));
  const changed = rewritten.flatMap((text, index) => (text === paragraphs[index] ? [] : [index]));
  expect(2 * changed.length).toBeGreaterThan(MERGE_MAX_EDITS);
  const base = page(paragraphs);
  const theirs = page(rewritten);
  /* A draft change before the first rewritten paragraph still joins. */
  expect(merged({ separator: '\n', base, draft: base.replace('Paragraph 3.', 'Paragraph 3, mine.'), theirs }))
    .toBe(theirs.replace('Paragraph 3.', 'Paragraph 3, mine.'));
  /* A draft change to an odd paragraph between the rewritten ones clashes
     over the whole span. Paragraph i is line 2i + 1. */
  const inside = changed[Math.floor(changed.length / 2)] + 1;
  const span = lines(2 * changed[0] + 1, 2 * changed[changed.length - 1] + 1);
  const draft = base.replace(`Paragraph ${inside}.`, `Paragraph ${inside}, mine.`);
  const spanned = base.split('\n').slice(span.from - 1, span.to).map(line => `${line}\n`).join('');
  expect(clashes({ separator: '\n', base, draft, theirs })).toEqual([{ draft: span, theirs: span, base: spanned }]);
}, 15_000);
