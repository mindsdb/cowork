import { useMemo } from 'react';
import { type FactorySkillLayers, type KindStage } from '../../../../shared/factory-contract';
import { useTranslation } from '../../../lib/i18n';
import { useSkillLibrary } from '../../code/useSkillLibrary';
import Badge from '../../components/ui/Badge';
import Combobox, { type ComboboxGroup, type ComboboxItem } from '../../components/ui/Combobox';
import { builtinSkillName } from '../../lib/skillAdaptContract';
import { useSkills } from '../../lib/skillsStore';
import { answerFor, layerOnlyBadge, skillState } from '../skills/skillLayerLabels';

export interface StageSkillMenuProps {
  stage: KindStage;
  name: string;
  projectId: string | null;
  /* The name a skill's `projects` lists the Project under, or null for a
     new Project, which gets only the skills that reach every Project. */
  projectSlug: string | null;
  layers: FactorySkillLayers | null;
  disabled: boolean;
  onPick: (skill: string) => void;
}

/* "Change" beside a stage's skill: a searchable menu of the skills an agent
   in this Project can run, Factory's first, then the person's, then the
   team's. */
export function StageSkillMenu({ stage, name, projectId, projectSlug, layers, disabled, onPick }: StageSkillMenuProps) {
  const { t } = useTranslation('factory');
  const { skills } = useSkills();
  const { page } = useSkillLibrary(projectId, { enabled: projectId !== null });
  const groups = useMemo((): ComboboxGroup[] => {
    const badge = (text: string) => <Badge variant="muted" size="sm">{text}</Badge>;
    const answer = layers && answerFor(layers, projectId);
    const factoryState = answer && skillState(answer, stage.factory_skill);
    /* Factory gives these names to the kinds and to the other stages, so a
       skill of one isn't this stage's to run. */
    const taken = new Set([...Object.values(layers?.kinds ?? {}), ...Object.values(layers?.agents ?? {})]);
    const listed = new Set([stage.factory_skill]);
    function items(names: readonly { name: string; action?: ComboboxItem['action']; detail?: string }[]): ComboboxItem[] {
      return names.filter(({ name: slug }) => !listed.has(slug) && (!taken.has(slug) || slug === stage.skill.name) && listed.add(slug))
        .map(({ name: slug, ...rest }) => ({ value: slug, label: slug, ...rest }))
        .sort((a, b) => a.label.localeCompare(b.label));
    }
    /* The skill the stage runs now stays in the menu when neither list has
       it, as one that was switched off since. */
    const current = items([{ name: stage.skill.name, ...(stage.skill.layer === 'yours' && { action: badge(t('skillLayers.badge.yours')) }),
      ...(stage.skill.layer === 'team' && stage.skill.source_name && { detail: stage.skill.source_name }) }]);
    const mine = items((skills ?? [])
      .filter(skill => !skill.isBuiltin && skill.enabled !== false
        && (!skill.projects?.length || (projectSlug !== null && skill.projects.includes(projectSlug))))
      .map(skill => ({ name: builtinSkillName(skill.label) })));
    const team = items(page.items
      .filter(item => item.kind === 'skill' && item.origin === 'team' && item.enabled
        && projectId !== null && item.enabled_project_ids.includes(projectId))
      .map(item => ({ name: item.name, detail: item.source_name })));
    return [
      { key: 'factory', name: t('kindPages.factorySkill', { stage: name }), items: [{
        value: stage.factory_skill, label: stage.factory_skill,
        action: badge(factoryState ? layerOnlyBadge(factoryState) : t('skillLayers.badge.builtIn')),
      }] },
      { key: 'mine', name: t('kindPages.yourSkills'), items: stage.skill.layer === 'team' ? mine : [...current, ...mine] },
      { key: 'team', name: t('kindPages.teamSkills'), items: stage.skill.layer === 'team' ? [...current, ...team] : team },
    ].filter(group => group.items.length > 0);
  }, [layers, name, page.items, projectId, projectSlug, skills, stage.factory_skill, stage.skill, t]);
  return <Combobox variant="unstyled" className="btn default xs" caret="none" align="end" sideOffset={24}
    value={stage.skill.name} groups={groups} disabled={disabled}
    ariaLabel={t('kindPages.changeSkill', { stage: name })} renderValue={() => t('kindPages.change')}
    searchPlaceholder={t('kindPages.searchSkills')} searchAriaLabel={t('kindPages.searchSkills')}
    onValueChange={skill => { if (skill && skill !== stage.skill.name) onPick(skill); }} />;
}
