import { execFileSync } from 'node:child_process';
import { afterEach, describe, expect, it } from 'vitest';
import { FLOW_AGENTS, START_HARNESSES, WORK_KINDS, type SkillLayerState } from '../../../../shared/factory-contract';
import { changeLocale } from '../../../lib/i18n';
import {
  AUTH_ANSWER, AUTH_PROJECT_ID, BILLING_ANSWER, BILLING_PROJECT_ID, BUILT_IN, DEFAULT_ANSWER, LAYERS, MANAGED, OPS_ANSWER,
  OPS_PROJECT_ID, TEAM, TEAM_UNAVAILABLE, YOURS, YOURS_UNAVAILABLE, layersFor,
} from './skillLayerFixtures';
import {
  answerFor, builtInReplacedByManaged, builtInReplacedByTeam, builtInReplacedByYours, factorySkillsReach, layerBadge,
  layerOnlyBadge, libraryLabel, readerSourceLine, replacedByManagedLabel, replacedByTeamLabels, replacedByYoursLabels,
  roleSkillNames, skillLines, skillState, teamSkillClaimsFactoryName,
} from './skillLayerLabels';

/* The read with `answers` in place of every Project's, and `own` as the
   default's state of review-own-pr, the skill these tests copy. */
function libraryRead(own: SkillLayerState, ...answers: (typeof AUTH_ANSWER)[]) {
  return { ...LAYERS, default: { ...DEFAULT_ANSWER, skills: { ...DEFAULT_ANSWER.skills, 'review-own-pr': own } }, projects: answers };
}

afterEach(async () => { await changeLocale('en'); });

describe('answerFor and skillState', () => {
  it("answers the default for no Project, the Project's own answer, and null for a Project the read doesn't hold", () => {
    expect(answerFor(LAYERS, null)).toBe(DEFAULT_ANSWER);
    expect(answerFor(LAYERS, BILLING_PROJECT_ID)).toBe(BILLING_ANSWER);
    expect(answerFor(layersFor(AUTH_ANSWER), BILLING_PROJECT_ID)).toBeNull();
  });

  it("reads a slug's own entry only, never a name the object inherits", () => {
    expect(skillState(AUTH_ANSWER, 'kickoff-ticket')).toBe(TEAM);
    expect(skillState(AUTH_ANSWER, 'constructor')).toBeNull();
    expect(skillState(AUTH_ANSWER, 'my-notes')).toBeNull();
    expect(skillState(OPS_ANSWER, 'kickoff-ticket')).toBeNull();
  });
});

describe('teamSkillClaimsFactoryName', () => {
  const TEAM_SOURCE = TEAM.source_id ?? '';

  it("is true only where the Project's answer gives the Factory name to that source's team skill", () => {
    expect(TEAM_SOURCE).toBe('src_3f9a1c2e');
    expect(teamSkillClaimsFactoryName('kickoff-ticket', TEAM_SOURCE, LAYERS, AUTH_PROJECT_ID)).toBe(true);
  });

  it.each<[string, string, string, string]>([
    ["another source's team skill wins the name", 'kickoff-ticket', 'src_other', AUTH_PROJECT_ID],
    ['the team skill can\'t be read there', 'kickoff-ticket', TEAM_SOURCE, BILLING_PROJECT_ID],
    ['your own skill wins the name', 'feature', TEAM_SOURCE, AUTH_PROJECT_ID],
    ['the managed skill wins the name', 'security', TEAM_SOURCE, AUTH_PROJECT_ID],
    ['the built-in keeps the name', 'debug', TEAM_SOURCE, AUTH_PROJECT_ID],
    ["the name isn't a Factory skill's", 'standup-notes', TEAM_SOURCE, AUTH_PROJECT_ID],
    ["the Project's team sources can't be read", 'kickoff-ticket', TEAM_SOURCE, OPS_PROJECT_ID],
    ['the read holds no answer for the Project', 'kickoff-ticket', TEAM_SOURCE, 'prj_missing'],
  ])('is false when %s', (_case, slug, sourceId, projectId) => {
    expect(teamSkillClaimsFactoryName(slug, sourceId, LAYERS, projectId)).toBe(false);
  });
});

describe('builtInReplacedByTeam', () => {
  it("names the Project, the source and the source's id where a team skill wins over the built-in", () => {
    expect(builtInReplacedByTeam('kickoff-ticket', LAYERS, AUTH_PROJECT_ID))
      .toEqual({ project: 'auth', source: 'factory-skills', sourceId: TEAM.source_id });
    expect(replacedByTeamLabels('auth', 'factory-skills'))
      .toEqual({ row: 'Replaced in auth by factory-skills', action: 'Open the team’s' });
  });
});

describe('layerBadge', () => {
  it.each<[string, SkillLayerState, string]>([
    ['the built-in', BUILT_IN, 'Built-in'],
    ['a managed skill', MANAGED, 'Managed'],
    ['your own skill over the built-in', YOURS, 'Yours · replaces the built-in'],
    ['your own skill with no built-in below', { ...YOURS, replaced: [] }, 'Yours'],
    ['a team skill over the built-in', TEAM, 'Team · factory-skills · replaces the built-in'],
    ['a team skill with no built-in below', { ...TEAM, replaced: [] }, 'Team · factory-skills'],
    ['your own skill that can\'t be read', YOURS_UNAVAILABLE, 'Yours · can’t be read'],
    ['a team skill that can\'t be read', TEAM_UNAVAILABLE, 'Team · factory-skills · can’t be read'],
    ['a managed skill that can\'t be read', { state: 'unavailable', layer: 'managed', source_name: null }, 'Managed · can’t be read'],
    ['a built-in that can\'t be read', { state: 'unavailable', layer: 'built_in', source_name: null }, 'Built-in · can’t be read'],
  ])('labels %s', (_label, state, text) => {
    expect(layerBadge(state)).toBe(text);
  });

  it('labels in the active locale', async () => {
    await changeLocale('de');
    expect(layerBadge(TEAM)).toBe('Team · factory-skills · ersetzt die integrierte Version');
  });
});

describe('layerOnlyBadge', () => {
  it.each<[string, SkillLayerState, string]>([
    ['the built-in', BUILT_IN, 'Built-in'],
    ['a managed skill', MANAGED, 'Managed'],
    ['your own skill over the built-in', YOURS, 'Yours'],
    ['a team skill over the built-in', TEAM, 'Team · factory-skills'],
    ['your own skill that can\'t be read', YOURS_UNAVAILABLE, 'Yours · can’t be read'],
  ])('names only the layer of %s', (_label, state, text) => {
    expect(layerOnlyBadge(state)).toBe(text);
  });
});

describe("the Skills library's labels", () => {
  it('labels your copy that a new Project gets as replacing the built-in everywhere', () => {
    expect(libraryLabel('feature', LAYERS)).toBe('Yours · replaces the built-in');
    expect(builtInReplacedByYours('feature', LAYERS)).toBe(true);
  });

  it("names the Projects your copy wins in when its projects field limits it, in the active locale's list", async () => {
    expect(libraryLabel('review-own-pr', LAYERS)).toBe('Yours · auth and billing');
    expect(libraryLabel('review-own-pr', layersFor(BILLING_ANSWER))).toBe('Yours · billing');
    await changeLocale('es');
    expect(libraryLabel('review-own-pr', LAYERS)).toBe('Tuya · auth y billing');
  });

  it("says your copy can't be read when a new Project's read of it fails", () => {
    expect(libraryLabel('review-own-pr', libraryRead(YOURS_UNAVAILABLE, AUTH_ANSWER))).toBe('Yours · can’t be read');
    expect(builtInReplacedByYours('review-own-pr', libraryRead(YOURS_UNAVAILABLE, AUTH_ANSWER))).toBe(false);
  });

  it("says a copy limited to some Projects can't be read when it can't be read in any of them", () => {
    const unreadable = { ...AUTH_ANSWER, skills: { ...AUTH_ANSWER.skills, 'review-own-pr': YOURS_UNAVAILABLE } };
    expect(libraryLabel('review-own-pr', libraryRead(BUILT_IN, unreadable, OPS_ANSWER))).toBe('Yours · can’t be read');
    expect(builtInReplacedByYours('review-own-pr', libraryRead(BUILT_IN, unreadable))).toBe(false);
    /* A Project whose team catalog can't be read says nothing about the copy. */
    expect(libraryLabel('review-own-pr', libraryRead(BUILT_IN, { ...AUTH_ANSWER, error: 'team_sources_unreadable', skills: {} })))
      .toBeNull();
  });

  it("gives no label from the read when no answer resolves the slug to your copy", () => {
    expect(libraryLabel('kickoff-ticket', LAYERS)).toBeNull();
    expect(libraryLabel('security', LAYERS)).toBeNull();
    expect(libraryLabel('my-notes', LAYERS)).toBeNull();
    expect(libraryLabel('review-own-pr', libraryRead(BUILT_IN, OPS_ANSWER))).toBeNull();
  });

  it('marks the packaged row replaced only when your copy wins for a new Project', () => {
    expect(builtInReplacedByYours('review-own-pr', LAYERS)).toBe(false);
    expect(builtInReplacedByYours('kickoff-ticket', LAYERS)).toBe(false);
    expect(builtInReplacedByYours('security', LAYERS)).toBe(false);
    expect(builtInReplacedByYours('my-notes', LAYERS)).toBe(false);
    expect(replacedByYoursLabels()).toEqual({ row: 'Replaced by yours', action: 'Open yours' });
  });

  it("marks the packaged row replaced by the organization's only when its managed skill wins over the built-in for a new Project", async () => {
    expect(builtInReplacedByManaged('security', LAYERS)).toBe(true);
    expect(builtInReplacedByManaged('feature', LAYERS)).toBe(false);
    expect(builtInReplacedByManaged('debug', LAYERS)).toBe(false);
    expect(builtInReplacedByManaged('my-notes', LAYERS)).toBe(false);
    const managed = (state: SkillLayerState) => ({ ...LAYERS, default: { ...DEFAULT_ANSWER, skills: { ...DEFAULT_ANSWER.skills, security: state } } });
    expect(builtInReplacedByManaged('security', managed({ state: 'unavailable', layer: 'managed', source_name: null }))).toBe(false);
    expect(builtInReplacedByManaged('security', managed({ ...MANAGED, replaced: ['yours'] }))).toBe(false);
    expect(replacedByManagedLabel()).toBe('Replaced by your organization’s');
    await changeLocale('fr');
    expect(replacedByManagedLabel()).toBe('Remplacée par celle de votre organisation');
  });
});

describe('skillLines', () => {
  it("names the kind's skill, then the agent's, for each winner above the built-in, with the agent's name the Start box shows", () => {
    const lines = skillLines(layersFor(AUTH_ANSWER), AUTH_PROJECT_ID, 'build', 'feature', 'claude_code');
    expect(lines).toEqual([
      { skill: 'feature', layer: 'yours', text: 'Build runs your feature (replaces the built-in).' },
      { skill: 'kickoff-ticket', layer: 'team', text: 'Build runs the team’s kickoff-ticket (replaces the built-in).' },
    ]);
    expect(skillLines(LAYERS, AUTH_PROJECT_ID, 'start_work', 'security', 'codex_engine')).toEqual([
      { skill: 'security', layer: 'managed', text: 'Plan runs your organization’s security (replaces the built-in).' },
    ]);
  });

  it("reads a new Project's default with no Project, and names no skill for a Project the read doesn't hold", () => {
    expect(skillLines(LAYERS, null, 'build', 'feature', 'anton').map((line) => line.skill)).toEqual(['feature']);
    expect(skillLines(layersFor(AUTH_ANSWER), BILLING_PROJECT_ID, 'build', 'feature', 'claude_code')).toEqual([]);
  });

  it("names nothing on a Codex tab, which the skills don't reach", () => {
    expect(skillLines(layersFor(AUTH_ANSWER), AUTH_PROJECT_ID, 'build', 'feature', 'codex_tab')).toEqual([]);
  });

  it("names no built-in winner, no skill that can't be read and nothing for a Project whose team sources can't be read", () => {
    expect(skillLines(LAYERS, BILLING_PROJECT_ID, 'build', 'small_fix', 'claude_code')).toEqual([]);
    expect(skillLines(LAYERS, OPS_PROJECT_ID, 'build', 'feature', 'claude_code')).toEqual([]);
  });

  it("names a skill the kind and the agent share once, and only the agent's with no kind", () => {
    expect(roleSkillNames(LAYERS, 'pr_review', 'pr_review')).toEqual(['pr-review']);
    expect(roleSkillNames(LAYERS, 'review', null)).toEqual(['review-own-pr']);
    expect(roleSkillNames(LAYERS, 'debug', 'debug')).toEqual(['debug', 'find-and-fix']);
  });

  it("names a sub-session's own skill alone, whatever the kind", () => {
    expect(roleSkillNames(LAYERS, 'sub_session', 'feature')).toEqual(['look-into']);
    expect(roleSkillNames(LAYERS, 'sub_session', null)).toEqual(['look-into']);
  });

  /* Every kind, no kind, every agent and every harness, against
     cowork-server's own role_skill_names and factory_skills_reach. */
  it.skipIf(!process.env.FACTORY_SIDECAR_CHECKOUT)("names the skills in the paired sidecar's order, on the harnesses its skills reach", () => {
    const kinds = [...WORK_KINDS, null];
    const harnesses = [...START_HARNESSES, 'anton' as const];
    const output = execFileSync('uv', ['run', '--locked', '--inexact', '--directory', process.env.FACTORY_SIDECAR_CHECKOUT!, 'python', '-c', [
      'import json, sys',
      'from cowork.factory.starter_skills import factory_skills_reach, role_skill_names',
      'kinds, agents, harnesses = json.load(sys.stdin)',
      'print(json.dumps([',
      '    [list(role_skill_names(kind, agent)) for kind in kinds for agent in agents],',
      '    [factory_skills_reach(harness) for harness in harnesses],',
      ']))',
    ].join('\n')], { input: JSON.stringify([kinds, FLOW_AGENTS, harnesses]), encoding: 'utf8', timeout: 25_000 });
    const [names, reach] = JSON.parse(output);
    expect(kinds.flatMap((kind) => FLOW_AGENTS.map((agent) => roleSkillNames(LAYERS, agent, kind)))).toEqual(names);
    expect(harnesses.map((harness) => factorySkillsReach(harness))).toEqual(reach);
  }, 30_000);
});

describe('readerSourceLine', () => {
  it.each<[string, SkillLayerState, string]>([
    ['kickoff-ticket', TEAM, 'kickoff-ticket · Team · factory-skills · replaces the built-in'],
    ['feature', YOURS, 'feature · Yours · replaces the built-in'],
    ['security', MANAGED, 'security · Managed'],
    ['start-work', BUILT_IN, 'start-work · Built-in'],
    ['kickoff-ticket', TEAM_UNAVAILABLE, 'kickoff-ticket · Team · factory-skills · can’t be read'],
  ])('reads %s as its layer says', (slug, state, line) => {
    expect(readerSourceLine(slug, state)).toBe(line);
  });
});
