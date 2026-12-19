import { useState } from 'react';
import { useTranslation } from '../../../lib/i18n';
import Button from '../../components/ui/Button';
import { builtinSkillName } from '../../lib/skillAdaptContract';
import { useSkills, type CoworkSkill } from '../../lib/skillsStore';
import { useSkillDependenciesSupported } from '../skills/skillDependencies';
/* The library link's own look, in Factory's link ink from parts.css. */
import '../parts/parts.css';
import './team-sources.css';

/* The general Skills library uses project names. Older entries keep their one project in 'project'. */
export function projectSkillNames(skills: readonly CoworkSkill[], projectName: string): string[] {
  const names = new Set<string>();
  for (const skill of skills) {
    if (skill.enabled === false || skill.enabledForMe === false) continue;
    const projects = skill.projects ?? (skill.project ? [skill.project] : []);
    const ownGeneral = projectName.startsWith('_general-') && projects.includes('general');
    if (projects.length && !projects.includes(projectName) && !ownGeneral) continue;
    names.add(skill.isBuiltin ? builtinSkillName(skill.label) : skill.label);
  }
  return [...names].sort();
}

interface Props {
  projectName: string; onOpen: (slug: string) => void; openLibrary: () => void;
}

function ProjectSkills({ projectName, onOpen, openLibrary }: Props) {
  const { t } = useTranslation('factorySkills');
  const { skills, catalogueStatus, reload } = useSkills();
  const [expanded, setExpanded] = useState(false);
  const names = projectSkillNames(skills ?? [], projectName);
  const visible = expanded ? names : names.slice(0, 4);
  return <div className="mb-1.5">
    {catalogueStatus === 'error' && <span role="status">{t('view.loadFailed')} <button type="button" onClick={() => void reload()}>{t('view.retry')}</button></span>}
    <div className="mb-1.5 flex flex-wrap items-baseline gap-1">
      {visible.map(name => <Button type="button" size="xxs" key={name} onClick={() => onOpen(name)}><code>{name}</code></Button>)}
      {visible.length < names.length && <Button type="button" size="xxs" onClick={() => setExpanded(true)}>{t('dependencies.more', { count: names.length - visible.length })}</Button>}
    </div>
    <button type="button" className="factory-project-skills__library-link" onClick={openLibrary}>{t('view.edit')}</button>
  </div>;
}

export function FactoryProjectSkillList(props: Props) {
  return useSkillDependenciesSupported() ? <ProjectSkills {...props} /> : null;
}
