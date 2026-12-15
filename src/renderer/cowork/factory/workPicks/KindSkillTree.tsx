import { useId, useState, type ReactNode } from 'react';
import { WORK_KINDS, type FactorySkillPreview, type WorkKind } from '../../../../shared/factory-contract';
import { useTranslation } from '../../../lib/i18n';
import Select from '../../components/ui/Select';
import { resolvedLayerBadge } from '../skills/skillLayerLabels';
import { useKindSkillTree } from '../skills/skillDependencies';

export function KindSkillTree({ projectId, revision }: { projectId: string | null; revision: number }) {
  const { t } = useTranslation('factorySkills');
  const { t: factory } = useTranslation('factory');
  const { t: writer } = useTranslation('factoryLibrary');
  const titleId = useId();
  const [kind, setKind] = useState<WorkKind>('feature');
  const { read, reload } = useKindSkillTree(projectId, kind, revision);
  if (read.status === 'unsupported') return null;
  const seen = new Set<string>();
  function badge(node: FactorySkillPreview['skills'][number]) {
    const winner = resolvedLayerBadge(node);
    return node.replaced.includes('team') ? t('dependencies.replacesTeam', { winner }) : winner;
  }
  function branch(preview: FactorySkillPreview, name: string, depth: number, role?: string): ReactNode {
    const node = preview.skills.find(s => s.name === name);
    if (!node) return null;
    const shared = seen.has(name);
    seen.add(name);
    return <li key={role ?? name}>
      <code>{name}</code> {role && <span>{role} </span>}
      <span>{badge(node)} </span>
      {shared && <span>{t('dependencies.shared')}</span>}
      {!shared && depth < 4 && node.requires.length > 0 && <ul>{node.requires.map(child => branch(preview, child, depth + 1))}</ul>}
    </li>;
  }
  const first = read.status === 'ready' ? read.value[0]?.preview : undefined;
  const rootName = first?.roots[0] ?? kind.replaceAll('_', '-');
  const root = first?.skills.find(skill => skill.name === rootName);
  seen.add(rootName);
  return <section aria-labelledby={titleId} className="work-picks-copies factory-kind-skills">
    <h3 id={titleId}>{t('dependencies.tree', { kind: factory('startBox.kindLabels.' + kind) })}</h3>
    <Select variant="pill" size="sm" ariaLabel={factory('startBox.kind')} value={kind}
      options={WORK_KINDS.map(value => ({ value, label: factory('startBox.kindLabels.' + value) }))}
      onValueChange={next => { if (WORK_KINDS.some(value => value === next)) setKind(next as WorkKind); }} />
    {read.status === 'loading' && <p role="status">{t('view.loading')}</p>}
    {read.status === 'failed' && <p role="alert">{t('view.loadFailed')} <button type="button" onClick={reload}>{t('view.retry')}</button></p>}
    {read.status === 'ready' && <ul><li><code>{rootName}</code> {root && <span>{badge(root)}</span>}
      <ul>
        {read.value.map(({ agent, preview }) => {
          const role = writer('writers.' + agent);
          const roleName = preview.roots[1] ?? preview.roots[0];
          return roleName ? branch(preview, roleName, 0, role) : null;
        })}
        {first && root?.requires.map(child => branch(first, child, 1))}
      </ul>
    </li></ul>}
  </section>;
}
