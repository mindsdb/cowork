/*
 * What a Skills library row shows of its Factory skill's layer, from the
 * skill layer read's answer for every Project (useSkillLayers with a null
 * Project), and for a built-in, from Factory's picked Project's answer in
 * that read. The words come from skillLayerLabels. With no answer, as while
 * the read loads or when it is unavailable, every row keeps the look it had
 * before the read existed, and so does a row whose name isn't a Factory
 * skill's, since no answer names it.
 */
import type { FactorySkillLayers } from '../../../shared/factory-contract';
import {
  builtInReplacedByManaged, builtInReplacedByTeam, builtInReplacedByYours, layerBadge, libraryLabel, skillState,
} from '../factory/skills/skillLayerLabels';
import { builtinSkillName } from '../lib/skillAdaptContract';
import type { CoworkSkill } from '../lib/skillsStore';

export type SkillRowLayer =
  /* The badges the row had before the read: Built-in on a built-in, none on another skill. */
  | { readonly kind: 'asBefore' }
  /* A layer label in the row's badges, in place of Built-in on a built-in:
     "Yours · replaces the built-in" or "Yours · billing" on the user's own
     copy, "Built-in" or "Managed" on a built-in row. */
  | { readonly kind: 'label'; readonly label: string }
  /* The packaged built-in when the user's own copy (`yours`) or the
     organization's managed skill (`managed`) wins for a new Project, so in
     every Project: the row shows muted, with "Replaced by yours" or
     "Replaced by your organization’s". */
  | { readonly kind: 'replaced'; readonly by: 'yours' | 'managed' }
  /* A built-in that a team skill wins in Factory's picked Project, named
     with the Project's and the team source's names: the row shows muted,
     with "Replaced in auth by factory-skills" and "Open the team’s", which
     opens the team skill of the source `sourceId`. */
  | { readonly kind: 'team'; readonly project: string; readonly source: string; readonly sourceId: string };

export type SkillRowFields = Pick<CoworkSkill, 'label' | 'isBuiltin'>;

const AS_BEFORE: SkillRowLayer = { kind: 'asBefore' };

/* The row's title: once the read has answered, a built-in's bare name, as
   the Factory's reader shows it, without the packaged entry's Factory
   prefix. Other rows, and every row before the answer, show the label. */
export function skillRowTitle(skill: SkillRowFields, layers: FactorySkillLayers | null): string {
  return layers !== null && skill.isBuiltin === true ? builtinSkillName(skill.label) : skill.label;
}

/* `projectId` is Factory's picked Project, or null for none, which leaves
   out the team case. */
export function skillRowLayer(
  skill: SkillRowFields, layers: FactorySkillLayers | null, projectId: string | null = null,
): SkillRowLayer {
  if (layers === null) return AS_BEFORE;
  if (skill.isBuiltin !== true) {
    const label = libraryLabel(skill.label, layers);
    return label === null ? AS_BEFORE : { kind: 'label', label };
  }
  const name = builtinSkillName(skill.label);
  if (builtInReplacedByYours(name, layers)) return { kind: 'replaced', by: 'yours' };
  /* A managed skill is listed under its bare name. The packaged built-in it
     replaces is listed beside it under the Factory prefix (list_visible_skills
     in cowork-server's cowork/services/skills.py). */
  const packaged = name !== skill.label;
  if (packaged && builtInReplacedByManaged(name, layers)) return { kind: 'replaced', by: 'managed' };
  /* The picked Project's answer names its winner, so a team skill that
     loses there to the user's own copy or the managed skill gives no line. */
  const team = projectId === null ? null : builtInReplacedByTeam(name, layers, projectId);
  if (team) return { kind: 'team', ...team };
  const state = skillState(layers.default, name);
  if (state?.layer === 'built_in') return { kind: 'label', label: layerBadge(state) };
  if (state?.layer === 'managed' && !packaged) return { kind: 'label', label: layerBadge(state) };
  return AS_BEFORE;
}
