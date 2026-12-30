/*
 * A skill layer read's answer for tests: one of each state the sidecar
 * answers, in a new Project's default, two Projects and a Project whose team
 * sources can't be read. factory-contract.test.ts validates these bodies
 * against cowork-server's own models in the paired run, and checks the slug
 * maps against its KIND_SKILLS and AGENT_SKILLS.
 */
import type {
  FactorySkillLayers, FlowAgent, SkillLayerAnswer, SkillLayerState, SkillLayerUnavailable, SkillLayerWinner, WorkKind,
} from '../../../../shared/factory-contract';

export const KIND_SKILLS: Readonly<Record<WorkKind, string>> = {
  feature: 'feature', small_fix: 'small-fix', debug: 'debug', pr_review: 'pr-review', pr_fix: 'pr-fix', refactor: 'refactor',
  tests: 'tests', docs: 'docs', dependency_update: 'dependency-update', security: 'security', ops: 'ops',
  architecture: 'architecture', general: 'general',
};

export const AGENT_SKILLS: Readonly<Record<FlowAgent, string>> = {
  start_work: 'start-work', build: 'kickoff-ticket', review: 'review-own-pr', debug: 'find-and-fix',
  answer: 'answer-question', pr_review: 'pr-review', coordinator: 'coordinator',
  sub_session: 'look-into',
};

/* Every Factory skill's slug: FACTORY_SKILL_SLUGS in cowork-server's
   cowork/factory/starter_skills.py. */
export const FACTORY_SKILL_SLUGS: readonly string[] = [...new Set([
  ...Object.values(KIND_SKILLS), ...Object.values(AGENT_SKILLS), 'cowork-review', 'anton-git-pr', 'findings-format',
  'work-item-format',
])].sort();

export const BUILT_IN: SkillLayerWinner = {
  state: 'resolved', layer: 'built_in', source_id: null, source_name: null, version: '1.4.0', replaced: [],
};
export const YOURS: SkillLayerWinner = {
  state: 'resolved', layer: 'yours', source_id: null, source_name: null, version: '2026-12-10T14:02:00+00:00',
  replaced: ['built_in'],
};
export const TEAM: SkillLayerWinner = {
  state: 'resolved', layer: 'team', source_id: 'src_3f9a1c2e', source_name: 'factory-skills', version: '9f1c2ab4d7e0',
  replaced: ['built_in'],
};
export const MANAGED: SkillLayerWinner = {
  state: 'resolved', layer: 'managed', source_id: null, source_name: null, version: '3.0.0', replaced: ['yours', 'built_in'],
};
export const TEAM_UNAVAILABLE: SkillLayerUnavailable = { state: 'unavailable', layer: 'team', source_name: 'factory-skills' };
export const YOURS_UNAVAILABLE: SkillLayerUnavailable = { state: 'unavailable', layer: 'yours', source_name: null };

export const AUTH_PROJECT_ID = '6f1e2d3c-4b5a-4987-8a6b-5c4d3e2f1a0b';
export const BILLING_PROJECT_ID = '0a1b2c3d-4e5f-4a6b-9c8d-7e6f5a4b3c2d';
export const OPS_PROJECT_ID = 'c2d3e4f5-a6b7-4c8d-9e0f-1a2b3c4d5e6f';

/* Every Factory skill on its built-in, with `winners` in their place. */
function skills(winners: Readonly<Record<string, SkillLayerState>>): Record<string, SkillLayerState> {
  return Object.fromEntries(FACTORY_SKILL_SLUGS.map((slug) => [slug, winners[slug] ?? BUILT_IN]));
}

/* A new Project gets the user's own feature, which no `projects` field
   limits, and the organization's managed security. */
export const DEFAULT_ANSWER: SkillLayerAnswer = {
  project_id: null, project_name: null, error: null, skills: skills({ feature: YOURS, security: MANAGED }),
};

/* auth also switches on the team's kickoff-ticket, and gets the user's own
   review-own-pr, whose `projects` field names auth and billing. */
export const AUTH_ANSWER: SkillLayerAnswer = {
  project_id: AUTH_PROJECT_ID, project_name: 'auth', error: null,
  skills: skills({ feature: YOURS, security: MANAGED, 'kickoff-ticket': TEAM, 'review-own-pr': YOURS }),
};

/* billing's team kickoff-ticket can't be read. */
export const BILLING_ANSWER: SkillLayerAnswer = {
  project_id: BILLING_PROJECT_ID, project_name: 'billing', error: null,
  skills: skills({ feature: YOURS, security: MANAGED, 'kickoff-ticket': TEAM_UNAVAILABLE, 'review-own-pr': YOURS }),
};

export const OPS_ANSWER: SkillLayerAnswer = {
  project_id: OPS_PROJECT_ID, project_name: 'ops-tools', error: 'team_sources_unreadable', skills: {},
};

export const LAYERS: FactorySkillLayers = {
  kinds: KIND_SKILLS, agents: AGENT_SKILLS, default: DEFAULT_ANSWER, projects: [AUTH_ANSWER, BILLING_ANSWER, OPS_ANSWER],
};

/* The answer to a read for one Project. */
export function layersFor(answer: SkillLayerAnswer): FactorySkillLayers {
  return { ...LAYERS, projects: [answer] };
}
