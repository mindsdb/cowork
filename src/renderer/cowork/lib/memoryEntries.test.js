import { describe, expect, it } from 'vitest';

import { memoryEntries, plainMemory, replaceMemoryEntry } from './memoryEntries';

const RULES = [
  '# Rules', '',
  '## Always', '- Write **short** answers. <!-- confidence:high source:user ts:2026-12-18 -->', '',
  '## Never', '- Send an email. <!-- confidence:high source:user ts:2026-12-11 -->', '',
].join('\n');

describe('memoryEntries', () => {
  it('reads each line as a memory, with its heading and date', () => {
    expect(memoryEntries(RULES).map(({ text, heading, learnedOn }) => [text, heading, learnedOn])).toEqual([
      ['Write **short** answers.', 'always', '2026-12-18'],
      ['Send an email.', 'never', '2026-12-11'],
    ]);
  });

  it('keeps a paragraph, and lines indented under a bullet, as one memory', () => {
    expect(memoryEntries('Works in\nmarketing.\n\n- Regions:\n  - North\n- Likes tables.').map((e) => e.text))
      .toEqual(['Works in\nmarketing.', 'Regions:\n- North', 'Likes tables.']);
  });

  it('finds nothing in a file with only headings or notes', () => {
    expect(memoryEntries('# Rules\n\n## Always\n<!-- none yet -->\n')).toEqual([]);
    expect(memoryEntries(null)).toEqual([]);
  });
});

describe('replaceMemoryEntry', () => {
  const [short, email] = memoryEntries(RULES);

  it('changes one memory and nothing else, keeping its notes', () => {
    expect(replaceMemoryEntry(RULES, short, 'Write long\nanswers. <!-- ts:1 -->'))
      .toBe(RULES.replace('Write **short** answers.', 'Write long answers. <!- ts:1 ->'));
  });

  it('removes one memory', () => {
    expect(memoryEntries(replaceMemoryEntry(RULES, email, null)).map((e) => e.text)).toEqual(['Write **short** answers.']);
  });

  it('finds the memory after the agent added others above it', () => {
    const grown = RULES.replace('## Always\n', '## Always\n- Use tables.\n');
    expect(replaceMemoryEntry(grown, email, 'Call.')).toBe(grown.replace('Send an email.', 'Call.'));
  });

  it('changes nothing when the memory is gone or now under another heading', () => {
    expect(replaceMemoryEntry('# Rules\n', short, 'x')).toBeNull();
    expect(replaceMemoryEntry(RULES.replace('## Never', '## When'), email, 'x')).toBeNull();
  });

  it('keeps the lines of a memory that spans several', () => {
    const content = '- Regions: <!-- ts:2026-12-01 -->\n  - North\n- Other';
    expect(replaceMemoryEntry(content, memoryEntries(content)[0], 'Regions:\n- South\n- East'))
      .toBe('- Regions: <!-- ts:2026-12-01 -->\n  - South\n  - East\n- Other');
  });
});

it('shows a memory without emphasis marks', () => {
  expect(plainMemory('Run `make` **first**.')).toBe('Run make first.');
});
