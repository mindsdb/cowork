import { describe, expect, it } from 'vitest';
import { readNeedsYourWord } from './needsYourWord';

const itemLines = (markdown: string) => [...readNeedsYourWord(markdown)?.items ?? []];

describe('readNeedsYourWord', () => {
  it('reads the items of the first section, outside fenced code', () => {
    const page = [
      '## Needs your word', // 1
      '- [q1] One.', // 2
      '~~~~', // 3
      '- [q2] In a tilde fence.', // 4
      '~~~', // 5: too short to close
      '````', // 6: another character never closes it
      '   ~~~~~  ', // 7: closes
      '- [q3] Three.', // 8
      ' - [q4] Not at column 0.', // 9
      '- [q5]No space.', // 10
      '- [q6] Six.\r', // 11
      '# Next', // 12
      '- [q7] Seven.', // 13
    ].join('\n');
    expect(itemLines(page)).toEqual([2, 8, 11]);
    expect(readNeedsYourWord(page)?.end).toBe(12);
  });

  it('starts only at the exact heading and ends at a level-1 or level-2 heading', () => {
    expect(readNeedsYourWord('## Needs your word \n- [q1] One.')).toBeNull();
    expect(itemLines('## Needs your word\n### Sub\n- [q1] One.\n  ## End\n- [q2] Two.')).toEqual([3]);
  });

  it('stays linear on a large page with thousands of unclosed fences', () => {
    const page = '## Needs your word\n````\n' + '```\n- [q1] x\n'.repeat(4_000) + 'a'.repeat(2_000_000);
    const started = performance.now();
    expect(itemLines(page)).toEqual([]);
    const unclosed = '## Needs your word\n' + Array.from({ length: 20_000 }, (_, n) => '`'.repeat(3 + (n % 5)) + 'x').join('\n');
    expect(itemLines(unclosed)).toEqual([]);
    expect(performance.now() - started).toBeLessThan(1_000);
  });

  it('counts an item open until an answer line under it, and a repeated or empty key never', () => {
    const page = [
      '## Needs your word', // 1
      '- [q1] Answered.', // 2
      '  More of the item.', // 3
      '  **Answer (user):** Yes.', // 4
      '- [q2] Open.', // 5
      '- [q1] A repeat of q1.', // 6
      '  **Answer (user):** Not for the repeat.', // 7
      '- [q3] ', // 8
      '- [q4] Open too.', // 9
    ].join('\n');
    const section = readNeedsYourWord(page);
    /* A repeated or empty key is no item, so the reader draws it as written. */
    expect([...section?.items ?? []]).toEqual([2, 5, 9]);
    expect([...section?.open ?? []]).toEqual([5, 9]);
  });

  it('reads a long line of spaces inside an open fence in linear time', () => {
    const page = '## Needs your word\n```\n' + ' '.repeat(1_000_000) + 'x\n```\n- [q1] One.';
    const started = performance.now();
    expect(itemLines(page)).toEqual([5]);
    expect(performance.now() - started).toBeLessThan(1_000);
  });

  it('opens a backtick fence only when the rest of its line holds no backtick, and a tilde fence whatever follows', () => {
    const page = [
      '## Needs your word', // 1
      '```code``` is inline.', // 2: inline code, no fence
      '- [q1] One.', // 3
      '~~~ `info` with backticks', // 4: opens
      '- [q2] In the tilde fence.', // 5
      '~~~', // 6
      '```js title', // 7: opens
      '- [q3] In the backtick fence.', // 8
      '```', // 9
      '- [q4] Four.', // 10
    ].join('\n');
    expect(itemLines(page)).toEqual([3, 10]);
  });

  it('counts nothing inside an HTML comment outside a fence, and runs an unclosed comment to the end', () => {
    const page = [
      '<!-- ## Needs your word -->', // 1: opens and closes on one line
      '<!--', // 2
      '## Needs your word', // 3: in the comment
      '-->', // 4
      '## Needs your word', // 5
      '- [q1] One.', // 6
      '   <!-- a note', // 7: three spaces still open a comment
      '- [q2] In the comment.', // 8
      '  **Answer (user):** In the comment, so q1 stays open.', // 9
      '## Not an end', // 10
      'still in it --> after', // 11: closes
      '    <!-- four spaces open none', // 12
      '- [q3] Three.', // 13
      '```', // 14
      '<!--', // 15: means nothing in a fence
      '```', // 16
      '- [q4] Four.', // 17
      '<!-->', // 18: the close must come after the opening <!--
      '- [q5] In the comment.', // 19
      '-->', // 20
      '<!-- never closed', // 21
      '# In the comment', // 22
      '- [q6] In the comment.', // 23
    ].join('\n');
    const section = readNeedsYourWord(page);
    expect(section?.heading).toBe(5);
    expect(section?.end).toBe(Infinity);
    expect([...section?.items ?? []]).toEqual([6, 13, 17]);
    expect([...section?.open ?? []]).toEqual([6, 13, 17]);
  });

  it('finds a comment\'s close in linear time on a long line', () => {
    const page = '## Needs your word\n<!--' + '-'.repeat(1_000_000) + '\n- [q1] One.';
    const started = performance.now();
    expect(itemLines(page)).toEqual([]);
    expect(performance.now() - started).toBeLessThan(1_000);
  });

  const itemTexts = (page: string) => itemLines(page).map(line => page.split('\n')[line - 1]);

  it.each([
    ['a bullet', '- ```sh\n  {}\n  ```'],
    ['tildes', '* ~~~\n  {}\n\n  {}\n  ~~~~'],
    ['a number', '1. ```\n   {}\n   ```'],
    ['a long number', '10) ```\n    {}\n    ```'],
    ['a nested item', '- One\n  - ```\n    {}\n    ```'],
    ['a nested item’s later line', '- One\n  - Two\n\n    ```\n    {}\n    ```'],
    ['two marks', '- - ```\n    {}\n    ```'],
    ['a tab', '-\t```\n\t{}\n\t```'],
    ['a tab before the fence', '- Ran:\n\t```sh\n  {}\n\t```'],
    ['a longer fence', '- ````\n  ```\n  {}\n  ````'],
    ['a fence that never closes', '- ```sh\n  {}'],
    ['a fence the next item ends', '- ```sh\n  {}\n- Passed'],
  ])('ends a fence right after a list mark with its item, and hides nothing below it: %s', (_name, example) => {
    const code = example.replaceAll('{}', '# A comment');
    const page = ['## Build', '', code, '', '## Needs your word', '', '- [q1] Before?', code, '- [q2] After?', '',
      '```', '- [q8] In a block of its own?', '```', '', '## Change log', ''].join('\n');
    expect(itemTexts(page)).toEqual(['- [q1] Before?', '- [q2] After?']);
    const lines = page.split('\n');
    expect(readNeedsYourWord(page)).toMatchObject({ heading: lines.indexOf('## Needs your word') + 1, end: lines.indexOf('## Change log') + 1 });
  });

  it.each([
    ['its first line', '- [q1] Before?', '  '],
    ['a nested item', '- [q1] Before?\n  - One', '    '],
    ['a nested number', '- [q1] Before?\n\n  Text.\n  1. One', '     '],
  ])('ends a fence left open below %s with that item', (_name, item, indent) => {
    const page = ['## Needs your word', '', item, '', `${indent}\`\`\`sh`, `${indent}pytest`, '', '- [q2] After?', '',
      '```', '- [q8] In a block of its own?', '```'].join('\n');
    expect(itemTexts(page)).toEqual(['- [q1] Before?', '- [q2] After?']);
  });

  it('keeps a fence whose line is indented four or more past its item’s text as text', () => {
    expect(itemLines('- One\n\n      ```\n\n## Needs your word\n\n- [q1] One?')).toEqual([7]);
    expect(itemLines('-     ```\n\n## Needs your word\n\n- [q1] One?')).toEqual([5]);
  });

  it('reads a two-megabyte page of lists in linear time', () => {
    for (const line of ['- '.repeat(1_000) + '\n', '- '.repeat(1_000_000), '- [q1] One?\n  - ```sh\n    x\n', '\t- a\n', '1. ```\n']) {
      const page = line.repeat(Math.floor(2 * 1024 * 1024 / line.length)) + '\n\n## Needs your word\n\n- [q1] Below?';
      const started = performance.now();
      expect(itemTexts(page)).toEqual(['- [q1] Below?']);
      expect(performance.now() - started).toBeLessThan(1_000);
    }
  });

  it('numbers lines split at CRLF, a lone CR or LF, as the reader numbers them', () => {
    const page = '## Needs your word\r- [q1] One.\r\n- [q2] Two.\n- [q3] Three.\r\r- [q4] Five.';
    expect(itemLines(page)).toEqual([2, 3, 4, 6]);
  });

  it('trims an item\'s text of spaces and tabs only, so other whitespace counts as text', () => {
    const page = ['## Needs your word', '- [q1] \t ', '- [q2] \uFEFF', '- [q3] \u0085', '- [q4]  \u3000'].join('\n');
    expect(itemLines(page)).toEqual([3, 4, 5]);
  });
});
