import { describe, expect, it } from 'vitest';

import { ADAPT_THIN_HEADER, adaptStartBody, builtinSkillName } from './skillAdaptContract';

describe('the adapt contract', () => {
  // cowork-server's adapt route answers 422 to a thin body that doesn't start with this exact line.
  it('pins the thin form\'s first line', () => {
    expect(ADAPT_THIN_HEADER).toBe('Follow `replaced/built-in.md`, with these changes:');
  });

  it('starts a thin body on the header line and a blank line, and a copy on the whole text', () => {
    expect(adaptStartBody('thin', { declarative: 'Whole text.' })).toBe(`${ADAPT_THIN_HEADER}\n\n`);
    expect(adaptStartBody('copy', { declarative: 'Whole text.' })).toBe('Whole text.');
    expect(adaptStartBody('copy', {})).toBe('');
  });

  it("names a packaged built-in without Factory's prefix, and leaves other labels alone", () => {
    expect(builtinSkillName('cowork-factory:kickoff-ticket')).toBe('kickoff-ticket');
    expect(builtinSkillName('kickoff-ticket')).toBe('kickoff-ticket');
    expect(builtinSkillName('team:cowork-factory:x')).toBe('team:cowork-factory:x');
  });
});
