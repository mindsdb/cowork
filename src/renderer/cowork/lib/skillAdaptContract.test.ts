import { describe, expect, expectTypeOf, it } from 'vitest';

import {
  ADAPT_FORM_UNAVAILABLE, ADAPT_FORMS, ADAPT_REFUSAL_STATUSES, ADAPT_TEAM_THIN_HEADER, ADAPT_THIN_HEADER, ADAPTATION_STATES,
  adaptationOrigin, adaptRefusalKey, adaptStartBody, adaptThinHeader, builtinSkillName, canAdaptSkill, FACTORY_PREFIX,
  thinBodyProblem,
} from './skillAdaptContract';
import type { SkillAdaptation, SkillAdaptForm, SkillAdaptRequest, SkillAdaptationState, SkillUpdate } from './skillsStore';

/* src/shared/factory-contract.test.ts checks these values against the paired
   cowork-server checkout; here the desktop types are held to them. */
describe('the adapt contract', () => {
  it("pins each refusal of a team skill's adaptation to its statuses", () => {
    expect(ADAPT_REFUSAL_STATUSES).toEqual({
      adapt_form_unavailable: [422],
      team_skill_mismatch: [422],
      team_name_unusable: [422],
      team_skill_not_found: [404, 409],
      team_skill_unavailable: [409, 503],
      team_skill_invalid: [422],
      team_skill_too_large: [422],
      skill_name_taken: [409],
    });
  });

  it("gives each refusal its own sentence's key, a gone clone and a wait their own, and any other failure none", () => {
    expect(adaptRefusalKey('team_skill_mismatch', 422)).toBe('skills.adapt.refusal.team_skill_mismatch');
    expect(adaptRefusalKey('skill_name_taken', 409)).toBe('skills.adapt.refusal.skill_name_taken');
    expect(adaptRefusalKey('team_skill_unavailable', 409)).toBe('skills.adapt.refusal.team_skill_gone');
    expect(adaptRefusalKey('team_skill_unavailable', 503)).toBe('skills.adapt.refusal.team_skill_busy');
    expect(adaptRefusalKey('skill_file_changed', 409)).toBeNull();
    expect(adaptRefusalKey('toString', 409)).toBeNull();
    expect(adaptRefusalKey(null, 500)).toBeNull();
    expect(adaptRefusalKey(undefined, undefined)).toBeNull();
  });

  // cowork-server's adapt route answers 422 to a thin body that doesn't start with this exact line.
  it("pins the thin form's first line", () => {
    expect(ADAPT_THIN_HEADER).toBe('Follow `replaced/built-in.md`, with these changes:');
  });

  // A thin adaptation of a team's skill follows the team's SKILL.md, which Factory's bundle puts at replaced/team.md.
  it("pins the team thin form's first line and the refusal of a thin form a team skill can't take", () => {
    expect(ADAPT_TEAM_THIN_HEADER).toBe('Follow `replaced/team.md`, with these changes:');
    expect(adaptThinHeader('team')).toBe(ADAPT_TEAM_THIN_HEADER);
    expect(adaptThinHeader('built-in')).toBe(ADAPT_THIN_HEADER);
    expect(ADAPT_FORM_UNAVAILABLE).toBe('adapt_form_unavailable');
  });

  it("reads what an adapted skill follows from its recorded origin", () => {
    expect(adaptationOrigin(`team:src_3f9a1c2e@${'9'.repeat(40)}`)).toBe('team');
    expect(adaptationOrigin(`built-in@${'2'.repeat(64)}`)).toBe('built-in');
    expect(adaptationOrigin(null)).toBe('built-in');
    expect(adaptationOrigin(undefined)).toBe('built-in');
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
    expectTypeOf<keyof SkillAdaptRequest>().toEqualTypeOf<'form' | 'declarative' | 'factoryAgents' | 'factoryRequires' | 'factorySteps'
      | 'factoryStepsStartWork' | 'factoryStepsBuild' | 'factoryStepsReview' | 'teamItemId'>();
  });

  it('starts a thin body on the header line and a blank line, and a copy on the whole text', () => {
    expect(adaptStartBody('thin', { declarative: 'Whole text.' })).toBe(`${ADAPT_THIN_HEADER}\n\n`);
    expect(adaptStartBody('copy', { declarative: 'Whole text.' })).toBe('Whole text.');
    expect(adaptStartBody('copy', {})).toBe('');
    expect(adaptStartBody('thin', { declarative: 'Whole text.' }, 'team')).toBe(`${ADAPT_TEAM_THIN_HEADER}\n\n`);
    expect(adaptStartBody('copy', { declarative: 'Team text.' }, 'team')).toBe('Team text.');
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
  it("holds a team skill's thin body to the team header, and a built-in's to its own", () => {
    expect(thinBodyProblem(`${ADAPT_TEAM_THIN_HEADER}\n- Skip the plan review.`, 'team')).toBeNull();
    expect(thinBodyProblem(`${ADAPT_THIN_HEADER}\n- Skip the plan review.`, 'team')).toBe('missing_header');
    expect(thinBodyProblem(`${ADAPT_TEAM_THIN_HEADER}\n- Skip the plan review.`)).toBe('missing_header');
    expect(thinBodyProblem(`${ADAPT_TEAM_THIN_HEADER}\n  \n`, 'team')).toBe('nothing_after_header');
  });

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

  it("takes the header alone from a version that changes Factory's settings, and still wants the header", () => {
    expect(thinBodyProblem(ADAPT_THIN_HEADER, 'built-in', { changesSettings: true })).toBeNull();
    expect(thinBodyProblem('', 'built-in', { changesSettings: true })).toBe('missing_header');
  });
});
