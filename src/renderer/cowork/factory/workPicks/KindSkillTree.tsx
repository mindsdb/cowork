import { useId, useState, type ReactNode } from 'react';
import { WORK_KINDS, type FactorySkillPreview, type WorkKind } from '../../../../shared/factory-contract';
import { useTranslation } from '../../../lib/i18n';
import Button from '../../components/ui/Button';
import Select from '../../components/ui/Select';
import { SkillRefusal } from '../launch/LaunchChecks';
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
  const sharedDepth = new Map<string, number>();
  function badge(node: FactorySkillPreview['skills'][number]) {
    const winner = resolvedLayerBadge(node);
    return node.replaced.includes('team') ? t('dependencies.replacesTeam', { winner }) : winner;
  }
  function branch(preview: FactorySkillPreview, name: string, path: readonly string[],
    expandedDepth: Map<string, number>, role?: string): ReactNode {
    const node = preview.skills.find(s => s.name === name);
    if (path.includes(name) || (!node && !(role && preview.refusal))) return null;
    const depth = path.length;
    const previousDepth = expandedDepth.get(name);
    const shared = previousDepth !== undefined && !preview.refusal;
    // A shorter path can expose children beyond the earlier occurrence's depth limit.
    const expand = depth < 4 && (previousDepth === undefined || depth < previousDepth);
    if (node) expandedDepth.set(name, Math.min(depth, previousDepth ?? depth));
    return <li key={role ?? name}>
      <code>{name}</code> {role && <span>{role} </span>}
      {node && <span>{badge(node)} </span>}
      {shared && <span>{t('dependencies.shared')}</span>}
      {role && preview.refusal && <SkillRefusal {...preview.refusal} agent={role} />}
      {expand && node && node.requires.length > 0 && <ul>{node.requires.map(child => branch(preview, child, [...path, name], expandedDepth))}</ul>}
    </li>;
  }
  const first = read.status === 'ready' ? read.value[0]?.preview : undefined;
  const rootName = first?.roots[0] ?? kind.replaceAll('_', '-');
  const root = first?.skills.find(skill => skill.name === rootName);
  sharedDepth.set(rootName, 0);
  return <section aria-labelledby={titleId} className="work-picks-copies factory-kind-skills">
    <h3 id={titleId}>{t('dependencies.tree', { kind: factory('startBox.kindLabels.' + kind) })}</h3>
    <Select variant="pill" size="sm" ariaLabel={factory('startBox.kind')} value={kind}
      options={WORK_KINDS.map(value => ({ value, label: factory('startBox.kindLabels.' + value) }))}
      onValueChange={next => { if (WORK_KINDS.some(value => value === next)) setKind(next as WorkKind); }} />
    {read.status === 'loading' && <p role="status">{t('view.loading')}</p>}
    {read.status === 'failed' && <p role="alert">{t('view.loadFailed')} <Button variant="link" onClick={reload}>{t('view.retry')}</Button></p>}
    {read.status === 'ready' && <ul><li><code>{rootName}</code> {root && <span>{badge(root)}</span>}
      <ul>
        {read.value.map(({ agent, preview }) => {
          const role = writer('writers.' + agent);
          const roleName = preview.roots[1] ?? preview.roots[0];
          return roleName ? branch(preview, roleName, [], preview.refusal ? new Map() : sharedDepth, role) : null;
        })}
        {first && root?.requires.map(child => branch(first, child, [rootName], sharedDepth))}
      </ul>
    </li></ul>}
  </section>;
}
