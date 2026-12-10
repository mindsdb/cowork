import { describe, expect, it } from 'vitest';

import { ADAPT_THIN_HEADER, adaptStartBody, builtinSkillName } from './skillAdaptContract';
import type { CoworkSkill, SkillUpdate } from './skillsStore';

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

  // The bodies cowork-server answers, as its tests/test_skill_adaptation.py::
  // test_the_routes_adapt_compare_keep_and_reset asserts them: a skill's `adaptation`
  // and GET /skills/{label}/update. A renamed or added key on either side fails one of them.
  it("reads cowork-server's adaptation and update bodies", () => {
    const adaptation = {
      form: 'thin',
      state: 'source_changed',
      adaptedFrom: 'built-in@1111111111111111111111111111111111111111111111111111111111111111',
      current: 'built-in@2222222222222222222222222222222222222222222222222222222222222222',
    } satisfies NonNullable<CoworkSkill['adaptation']>;
    const update = { diff: '--- a/SKILL.md\n+++ b/SKILL.md\n', current: '---\nname: kickoff-ticket\n---\n' } satisfies SkillUpdate;
    expect(Object.keys(adaptation).sort()).toEqual(['adaptedFrom', 'current', 'form', 'state']);
    expect(Object.keys(update).sort()).toEqual(['current', 'diff']);
  });
});
