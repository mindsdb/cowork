import { describe, expect, expectTypeOf, it } from 'vitest';

import {
  ADAPT_FORMS, ADAPT_THIN_HEADER, ADAPTATION_STATES, adaptStartBody, builtinSkillName, canAdaptSkill, FACTORY_PREFIX, thinBodyProblem,
} from './skillAdaptContract';
import type { SkillAdaptation, SkillAdaptForm, SkillAdaptRequest, SkillAdaptationState, SkillUpdate } from './skillsStore';

/* src/shared/factory-contract.test.ts checks these values against the paired
   cowork-server checkout; here the desktop types are held to them. */
describe('the adapt contract', () => {
  // cowork-server's adapt route answers 422 to a thin body that doesn't start with this exact line.
  it("pins the thin form's first line", () => {
    expect(ADAPT_THIN_HEADER).toBe('Follow `replaced/built-in.md`, with these changes:');
  });

  it('derives the form and state types from the lists the contract test compares', () => {
    expectTypeOf<SkillAdaptForm>().toEqualTypeOf<(typeof ADAPT_FORMS)[number]>();
    expectTypeOf<SkillAdaptationState>().toEqualTypeOf<(typeof ADAPTATION_STATES)[number]>();
    expectTypeOf<SkillAdaptation['form']>().toEqualTypeOf<(typeof ADAPT_FORMS)[number]>();
    expectTypeOf<SkillAdaptation['state']>().toEqualTypeOf<(typeof ADAPTATION_STATES)[number]>();
    expectTypeOf<SkillAdaptRequest['form']>().toEqualTypeOf<(typeof ADAPT_FORMS)[number]>();
    // A renamed or added field fails here before it fails the paired test.
    expectTypeOf<keyof SkillAdaptation>().toEqualTypeOf<'form' | 'state' | 'adaptedFrom' | 'current'>();
    expectTypeOf<keyof SkillUpdate>().toEqualTypeOf<'diff' | 'current'>();
    expectTypeOf<keyof SkillAdaptRequest>().toEqualTypeOf<'form' | 'declarative' | 'factoryAgents' | 'factoryRequires'>();
  });

  it('starts a thin body on the header line and a blank line, and a copy on the whole text', () => {
    expect(adaptStartBody('thin', { declarative: 'Whole text.' })).toBe(`${ADAPT_THIN_HEADER}\n\n`);
    expect(adaptStartBody('copy', { declarative: 'Whole text.' })).toBe('Whole text.');
    expect(adaptStartBody('copy', {})).toBe('');
  });

  it("names a packaged built-in without Factory's prefix, and leaves other labels alone", () => {
    expect(builtinSkillName(`${FACTORY_PREFIX}kickoff-ticket`)).toBe('kickoff-ticket');
    expect(builtinSkillName('kickoff-ticket')).toBe('kickoff-ticket');
    expect(builtinSkillName(`team:${FACTORY_PREFIX}x`)).toBe(`team:${FACTORY_PREFIX}x`);
  });

  it('offers Adapt only on a skill the server marks adaptable', () => {
    expect(canAdaptSkill({ canAdapt: true })).toBe(true);
    expect(canAdaptSkill({})).toBe(false);
    expect(canAdaptSkill(null)).toBe(false);
    expect(canAdaptSkill(undefined)).toBe(false);
  });
});

describe("cowork-server's thin rule", () => {
  it('takes a body that starts with the header and holds a change under it', () => {
    expect(thinBodyProblem(`${ADAPT_THIN_HEADER}\n\n- Skip the plan review.`)).toBeNull();
    expect(thinBodyProblem(`${ADAPT_THIN_HEADER}\n- Skip the plan review.\n`)).toBeNull();
  });

  it('reads the header after a byte-order mark and leading whitespace, and without trailing spaces or a CR', () => {
    expect(thinBodyProblem(`\ufeff${ADAPT_THIN_HEADER}\nChange.`)).toBeNull();
    expect(thinBodyProblem(`\n  \t${ADAPT_THIN_HEADER}  \r\nChange.`)).toBeNull();
    // Python's str.strip() counts U+001C and U+0085 as whitespace; JavaScript's trim() does not.
    expect(thinBodyProblem(`\u001c\u0085${ADAPT_THIN_HEADER}\u001f\nChange.`)).toBeNull();
  });

  it('refuses a body whose first line is not the header', () => {
    expect(thinBodyProblem('- Skip the plan review.')).toBe('missing_header');
    expect(thinBodyProblem(`- Skip the plan review.\n${ADAPT_THIN_HEADER}\nChange.`)).toBe('missing_header');
    expect(thinBodyProblem(`${ADAPT_THIN_HEADER.slice(0, -1)}\nChange.`)).toBe('missing_header');
    expect(thinBodyProblem(`${ADAPT_THIN_HEADER} Change.`)).toBe('missing_header');
    expect(thinBodyProblem('')).toBe('missing_header');
    // The server strips one leading mark, and Python doesn't count U+FEFF as whitespace.
    expect(thinBodyProblem(`\ufeff\ufeff${ADAPT_THIN_HEADER}\nChange.`)).toBe('missing_header');
  });

  it('refuses the header with nothing but whitespace under it', () => {
    expect(thinBodyProblem(ADAPT_THIN_HEADER)).toBe('nothing_after_header');
    expect(thinBodyProblem(`${ADAPT_THIN_HEADER}\n\n`)).toBe('nothing_after_header');
    expect(thinBodyProblem(`${ADAPT_THIN_HEADER}\r\n \t\r\n\u3000\n`)).toBe('nothing_after_header');
  });
});
