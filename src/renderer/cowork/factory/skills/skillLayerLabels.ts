/*
 * What the skill layer read (useSkillLayers) says about a Factory skill, in
 * words: a list's or a cell's label for the skill an agent gets, the Skills
 * library's label for the user's own copy, the built-in row's "Replaced by
 * yours", "Replaced by your organization’s" or "Replaced in auth by
 * factory-skills", the Start box's and the
 * next-agent ask's lines, and the reader's
 * source line. Every message is a whole label or sentence in the factory
 * namespace's skillLayers group, and the agent's name is the one the Start
 * box and the asks show (factoryLibrary's writers map).
 */
import type {
  FactorySkillLayers, FlowAgent, SkillLayer, SkillLayerAnswer, SkillLayerState, StartHarness, WorkKind,
} from '../../../../shared/factory-contract';
import { currentLocale, sharedTranslator } from '../../../lib/i18n';

const t = sharedTranslator('factory');
const writers = sharedTranslator('factoryLibrary');

/* The answer for `projectId`, or the default a new Project gets when
   `projectId` is null. Null when the read holds no answer for the Project. */
export function answerFor(layers: FactorySkillLayers, projectId: string | null): SkillLayerAnswer | null {
  if (projectId === null) return layers.default;
  return layers.projects.find((answer) => answer.project_id === projectId) ?? null;
}

/* The state of `slug` in `answer`, or null when the answer doesn't name it,
   as for a skill that isn't a Factory skill or an answer whose team sources
   can't be read. */
export function skillState(answer: SkillLayerAnswer, slug: string): SkillLayerState | null {
  return Object.hasOwn(answer.skills, slug) ? answer.skills[slug] : null;
}

function resolvedYours(state: SkillLayerState | null): boolean {
  return state?.state === 'resolved' && state.layer === 'yours';
}

/* The label of the skill an agent gets for a Factory name, in a list or a
   cell: "Built-in", "Managed", "Yours · replaces the built-in", "Team ·
   factory-skills · replaces the built-in", or for a skill that can't be read
   "Yours · can't be read". */
export function layerBadge(state: SkillLayerState): string {
  if (state.state === 'unavailable') {
    return t('skillLayers.badge.unavailable', { layer: state.layer, source: state.layer === 'team' ? state.source_name : '' });
  }
  return resolvedLayerBadge(state);
}

export function resolvedLayerBadge(state: { layer: SkillLayer; source_name: string | null; replaced: readonly SkillLayer[] }): string {
  const replacesBuiltIn = state.replaced.includes('built_in');
  switch (state.layer) {
    case 'built_in':
      return t('skillLayers.badge.builtIn');
    case 'managed':
      return t('skillLayers.badge.managed');
    case 'yours':
      return t(replacesBuiltIn ? 'skillLayers.badge.yoursReplacesBuiltIn' : 'skillLayers.badge.yours');
    case 'team':
      return t(replacesBuiltIn ? 'skillLayers.badge.teamReplacesBuiltIn' : 'skillLayers.badge.team', { source: state.source_name });
  }
}

/* The layer alone, where every skill listed is one Factory ships, so any
   layer above the built-in replaces it, as in Kinds of work's Skill column:
   "Built-in", "Managed", "Yours", "Team · factory-skills", or for a skill
   that can't be read "Yours · can't be read". */
export function layerOnlyBadge(state: SkillLayerState): string {
  return layerBadge(state.state === 'resolved' ? { ...state, replaced: [] } : state);
}

/* The Skills library's label for the user's own copy of a Factory skill.
   When a new Project gets the copy, it wins everywhere: "Yours · replaces
   the built-in", or "Yours · can't be read" when the copy can't be read,
   since every launch that needs it is refused. Otherwise, when the copy wins
   only in the Projects its `projects` field names, those Projects' names,
   joined in the active locale: "Yours · auth and billing". A limited copy
   that can't be read in any of them reads "Yours · can't be read" too,
   since a go there is refused. Null when no answer gives the slug to the
   copy. */
export function libraryLabel(slug: string, layers: FactorySkillLayers): string | null {
  const own = skillState(layers.default, slug);
  if (own?.layer === 'yours') return layerBadge(own);
  const states = layers.projects.map((answer) => skillState(answer, slug));
  const projects = layers.projects.flatMap((answer, index) => (
    answer.project_name !== null && resolvedYours(states[index]) ? [answer.project_name] : []
  ));
  if (projects.length === 0) {
    const unreadable = states.find((state) => state?.state === 'unavailable' && state.layer === 'yours');
    return unreadable ? layerBadge(unreadable) : null;
  }
  const joined = new Intl.ListFormat(currentLocale(), { type: 'conjunction' }).format(projects);
  return t('skillLayers.library.yoursInProjects', { projects: joined });
}

/* True only when the user's own copy of `slug` wins for a new Project, so it
   wins everywhere, and the packaged row reads replacedByYoursLabels()'s. */
export function builtInReplacedByYours(slug: string, layers: FactorySkillLayers): boolean {
  return resolvedYours(skillState(layers.default, slug));
}

/* The packaged row's words when builtInReplacedByYours holds: its line and
   the action that opens the user's copy. */
export function replacedByYoursLabels(): { readonly row: string; readonly action: string } {
  return { row: t('skillLayers.library.replacedByYours'), action: t('skillLayers.library.openYours') };
}

/* True only when the organization's managed skill wins `slug` for a new
   Project, so it wins everywhere, over the built-in. The packaged row then
   reads replacedByManagedLabel()'s. A managed skill that can't be read
   doesn't count: the packaged row keeps Built-in. */
export function builtInReplacedByManaged(slug: string, layers: FactorySkillLayers): boolean {
  const state = skillState(layers.default, slug);
  return state?.state === 'resolved' && state.layer === 'managed' && state.replaced.includes('built_in');
}

/* The packaged row's line when builtInReplacedByManaged holds. It has no
   action: the Skills library lists the managed skill beside it. */
export function replacedByManagedLabel(): string {
  return t('skillLayers.library.replacedByManaged');
}

/* The Project, the team source and its id when a team skill wins `slug`
   over the built-in in `projectId`'s answer, so the built-in's row reads
   replacedByTeamLabels()'s. Null when the read holds no answer for the
   Project, or when another layer wins there, as the user's own copy or the
   organization's managed skill does over a team skill. */
export function builtInReplacedByTeam(
  slug: string, layers: FactorySkillLayers, projectId: string,
): { readonly project: string; readonly source: string; readonly sourceId: string } | null {
  const answer = answerFor(layers, projectId);
  const state = answer ? skillState(answer, slug) : null;
  if (answer?.project_name == null || state?.state !== 'resolved' || state.layer !== 'team') return null;
  return state.replaced.includes('built_in')
    ? { project: answer.project_name, source: state.source_name, sourceId: state.source_id } : null;
}

/* Whether the team source `sourceId`'s skill named `slug` claims a Factory
   skill's name in `projectId`'s answer: the answer gives `slug` to that
   source's team skill. Only such a skill can be adapted in the thin form,
   which follows the team's SKILL.md that Factory puts beside yours. False
   when the read holds no answer for the Project, when the name isn't a
   Factory skill's, when another source's team skill or another layer wins
   it, and when the team skill can't be read. */
export function teamSkillClaimsFactoryName(
  slug: string, sourceId: string, layers: FactorySkillLayers, projectId: string,
): boolean {
  const answer = answerFor(layers, projectId);
  const state = answer ? skillState(answer, slug) : null;
  return state?.state === 'resolved' && state.layer === 'team' && state.source_id === sourceId;
}

/* The built-in's row words when builtInReplacedByTeam holds: its line,
   "Replaced in auth by factory-skills", and the action that opens the
   team's skill. */
export function replacedByTeamLabels(project: string, source: string): { readonly row: string; readonly action: string } {
  return {
    row: t('skillLayers.library.replacedByTeam', { project, source }),
    action: t('skillLayers.library.openTeams'),
  };
}

/* The role skills a start line names, kind's skill first and then the
   agent's, without a repeat. A sub-session runs no stage, so it names its own
   alone. Mirrors role_skill_names in cowork-server's
   cowork/factory/starter_skills.py. */
export function roleSkillNames(layers: FactorySkillLayers, agent: FlowAgent, workKind: WorkKind | null): readonly string[] {
  const names = workKind === null || agent === 'sub_session' ? [] : [layers.kinds[workKind]];
  return [...new Set([...names, layers.agents[agent]])];
}

/* Whether an agent's Factory skills reach `harness`: none reaches a Codex
   tab. Mirrors factory_skills_reach in cowork-server's
   cowork/factory/starter_skills.py. */
export function factorySkillsReach(harness: StartHarness | 'anton'): boolean {
  return harness !== 'codex_tab';
}

/* A Start box or next-agent ask line about one role skill an agent runs. */
export interface SkillLine {
  readonly skill: string;
  readonly layer: Exclude<SkillLayer, 'built_in'>;
  /* "Build runs the team's kickoff-ticket (replaces the built-in)." */
  readonly text: string;
}

/* One line for each of the agent's role skills whose winner isn't the
   built-in, in roleSkillNames' order. None on a harness the skills don't
   reach, and none for a skill that can't be read: the go check refuses that
   launch with skill_unavailable, which names the skill in
   ERROR_SKILL_HEADER. */
export function skillLines(
  layers: FactorySkillLayers, projectId: string | null, agent: FlowAgent, workKind: WorkKind | null,
  harness: StartHarness | 'anton',
): readonly SkillLine[] {
  const answer = answerFor(layers, projectId);
  if (!factorySkillsReach(harness) || answer === null) return [];
  const agentName = writers('writers.' + agent);
  return roleSkillNames(layers, agent, workKind).flatMap((skill) => {
    const state = skillState(answer, skill);
    if (state?.state !== 'resolved' || state.layer === 'built_in') return [];
    return [{ skill, layer: state.layer, text: t('skillLayers.startLine', { layer: state.layer, agent: agentName, skill }) }];
  });
}

/* The reader's source line for a Factory skill, in the shape of the line it
   shows today: "kickoff-ticket · Team · factory-skills · replaces the
   built-in", or "start-work · Built-in". For translators: `{label}` in
   skillLayers.readerSource is a whole layer label, already one message of its
   own (layerBadge), so the key only places the name and the label. */
export function readerSourceLine(slug: string, state: SkillLayerState): string {
  return t('skillLayers.readerSource', { skill: slug, label: layerBadge(state) });
}
