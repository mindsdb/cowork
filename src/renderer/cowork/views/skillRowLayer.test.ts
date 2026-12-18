import { describe, expect, it } from 'vitest';
import type { FactorySkillLayers } from '../../../shared/factory-contract';
import {
  AUTH_PROJECT_ID, BILLING_PROJECT_ID, LAYERS, MANAGED, OPS_PROJECT_ID, TEAM,
} from '../factory/skills/skillLayerFixtures';
import { skillRowLayer, skillRowTitle, type SkillRowFields, type SkillRowLayer } from './skillRowLayer';

/* LAYERS: a new Project gets the user's own feature and the organization's
   managed security; the user's own review-own-pr reaches auth and billing
   only; auth runs the team's kickoff-ticket, which billing can't read. */
const own = (label: string): SkillRowFields => ({ label, isBuiltin: false });
const builtIn = (label: string): SkillRowFields => ({ label, isBuiltin: true });
const asBefore: SkillRowLayer = { kind: 'asBefore' };
const label = (text: string): SkillRowLayer => ({ kind: 'label', label: text });

describe('skillRowLayer once the read has answered', () => {
  it.each<[string, SkillRowFields, SkillRowLayer]>([
    ['your copy that a new Project gets', own('feature'), label('Yours · replaces the built-in')],
    ['your copy limited to some Projects', own('review-own-pr'), label('Yours · auth and billing')],
    ['your copy that no Project runs, since the team wins', own('kickoff-ticket'), asBefore],
    ['your skill that is no Factory skill', own('weekly-report'), asBefore],
    ['the packaged built-in your copy replaces everywhere', builtIn('cowork-factory:feature'), { kind: 'replaced', by: 'yours' }],
    ['the packaged built-in your limited copy leaves in place', builtIn('cowork-factory:review-own-pr'), label('Built-in')],
    ['a seeded built-in', builtIn('debug'), label('Built-in')],
    ['a managed skill, under its bare name', builtIn('security'), label('Managed')],
    ['the packaged built-in a managed skill replaces', builtIn('cowork-factory:security'), { kind: 'replaced', by: 'managed' }],
    ['a built-in that is no Factory skill', builtIn('pdf'), asBefore],
  ])('labels %s', (_, skill, expected) => {
    expect(skillRowLayer(skill, LAYERS)).toEqual(expected);
  });

  it("says a built-in can't be read when the read says so", () => {
    const layers: FactorySkillLayers = {
      ...LAYERS,
      default: { ...LAYERS.default, skills: { ...LAYERS.default.skills, debug: { state: 'unavailable', layer: 'built_in', source_name: null } } },
    };
    expect(skillRowLayer(builtIn('debug'), layers)).toEqual(label('Built-in · can’t be read'));
  });

  it("keeps Built-in on the packaged row when the user's copy can't be read", () => {
    const layers: FactorySkillLayers = {
      ...LAYERS,
      default: { ...LAYERS.default, skills: { ...LAYERS.default.skills, feature: { state: 'unavailable', layer: 'yours', source_name: null } } },
    };
    expect(skillRowLayer(own('feature'), layers)).toEqual(label('Yours · can’t be read'));
    expect(skillRowLayer(builtIn('cowork-factory:feature'), layers)).toEqual(asBefore);
  });

  it("keeps Built-in on the packaged row when the managed skill can't be read, and Managed on the managed row", () => {
    const layers: FactorySkillLayers = {
      ...LAYERS,
      default: { ...LAYERS.default, skills: { ...LAYERS.default.skills, security: { state: 'unavailable', layer: 'managed', source_name: null } } },
    };
    expect(skillRowLayer(builtIn('cowork-factory:security'), layers)).toEqual(asBefore);
    expect(skillRowLayer(builtIn('security'), layers)).toEqual(label('Managed · can’t be read'));
  });

  it('shows a built-in by its bare name and every other skill by its label', () => {
    expect(skillRowTitle(builtIn('cowork-factory:feature'), LAYERS)).toBe('feature');
    expect(skillRowTitle(builtIn('pdf'), LAYERS)).toBe('pdf');
    expect(skillRowTitle(own('feature'), LAYERS)).toBe('feature');
  });
});

describe('skillRowLayer with no answer, as while the read loads or when it is unavailable', () => {
  it.each([own('feature'), builtIn('cowork-factory:feature'), builtIn('security'), builtIn('debug')])('keeps $label as before', (skill) => {
    expect(skillRowLayer(skill, null)).toEqual(asBefore);
    expect(skillRowTitle(skill, null)).toBe(skill.label);
  });
});

describe("skillRowLayer for Factory's picked Project", () => {
  const replacedByTeam: SkillRowLayer = { kind: 'team', project: 'auth', source: 'factory-skills', sourceId: 'src_3f9a1c2e' };

  it.each<[string, SkillRowFields, string | null, SkillRowLayer]>([
    ['the packaged built-in a team skill wins in auth', builtIn('cowork-factory:kickoff-ticket'), AUTH_PROJECT_ID, replacedByTeam],
    ['the seeded built-in a team skill wins in auth', builtIn('kickoff-ticket'), AUTH_PROJECT_ID, replacedByTeam],
    ["the built-in whose team skill billing can't read", builtIn('cowork-factory:kickoff-ticket'), BILLING_PROJECT_ID, label('Built-in')],
    ["the built-in in a Project whose team sources can't be read", builtIn('cowork-factory:kickoff-ticket'), OPS_PROJECT_ID, label('Built-in')],
    ['the built-in in a Project the read holds no answer for', builtIn('cowork-factory:kickoff-ticket'), 'no-such-project', label('Built-in')],
    ['the built-in with no picked Project', builtIn('cowork-factory:kickoff-ticket'), null, label('Built-in')],
    ['the built-in your limited copy wins in auth', builtIn('cowork-factory:review-own-pr'), AUTH_PROJECT_ID, label('Built-in')],
    ['the packaged built-in your copy replaces everywhere', builtIn('cowork-factory:feature'), AUTH_PROJECT_ID, { kind: 'replaced', by: 'yours' }],
    ["your own skill, which keeps its library label", own('review-own-pr'), AUTH_PROJECT_ID, label('Yours · auth and billing')],
  ])('labels %s', (_, skill, projectId, expected) => {
    expect(skillRowLayer(skill, LAYERS, projectId)).toEqual(expected);
  });

  it('gives no team line where the managed skill wins over the team skill', () => {
    const auth = LAYERS.projects[0];
    const layers: FactorySkillLayers = {
      ...LAYERS,
      projects: [{ ...auth, skills: { ...auth.skills, 'kickoff-ticket': { ...MANAGED, replaced: ['team', 'built_in'] } } }],
    };
    expect(skillRowLayer(builtIn('cowork-factory:kickoff-ticket'), layers, AUTH_PROJECT_ID)).toEqual(label('Built-in'));
  });

  it('gives no team line where the team skill wins a name no built-in holds', () => {
    const auth = LAYERS.projects[0];
    const layers: FactorySkillLayers = {
      ...LAYERS,
      projects: [{ ...auth, skills: { ...auth.skills, 'kickoff-ticket': { ...TEAM, replaced: [] } } }],
    };
    expect(skillRowLayer(builtIn('cowork-factory:kickoff-ticket'), layers, AUTH_PROJECT_ID)).toEqual(label('Built-in'));
  });
});
