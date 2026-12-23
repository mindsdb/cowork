import type { FactorySkillPreview } from '../../../../shared/factory-contract';
import { useTranslation } from '../../../lib/i18n';
import { LaunchRefusalNote, RefusalCard, SkillRefusal, type LaunchGate } from '../launch/LaunchChecks';
import { resolvedLayerBadge } from './skillLayerLabels';
import type { useSkillPreview } from './skillDependencies';

type PreviewRead = ReturnType<typeof useSkillPreview>['read'];

export function needsSkillWarningConfirmation(warning: FactorySkillPreview['warnings'][number]): boolean {
  return warning.code !== 'skill_disabled' && warning.code !== 'skill_step_invalid' && warning.code !== 'skill_step_reserved';
}

export function skillPreviewGate(gate: LaunchGate, read: PreviewRead): LaunchGate {
  if (read.status === 'unsupported' || gate === 'refused') return gate;
  if (read.status === 'failed' || (read.status === 'ready' && read.value.refusal)) return 'refused';
  if (read.status !== 'ready' || gate === 'waiting') return 'waiting';
  return read.value.warnings.some(needsSkillWarningConfirmation) ? 'warned' : gate;
}

/* Only the two roots name role overrides on a Start card. Required helpers appear in the tree and the pinned list. */
function RoleLines({ preview, agent }: { preview: FactorySkillPreview; agent: string }) {
  const { t } = useTranslation('factory');
  const { t: skills } = useTranslation('factorySkills');
  return <>{preview.roots.map(root => {
    const node = preview.skills.find(skill => skill.name === root);
    if (!node || node.layer === 'built_in') return null;
    const line = node.replaced.includes('built_in')
      ? t('skillLayers.startLine', { agent, skill: root, layer: node.layer })
      : skills('dependencies.roleLayer', { agent, skill: root, layer: resolvedLayerBadge(node) });
    return <p className="factory-launch-checks__check" key={root}>{line}</p>;
  })}</>;
}

export function DependencyChecks({ read, agent, showRoleLines, retry }: { read: PreviewRead; agent: string; showRoleLines: boolean; retry: () => void }) {
  const { t } = useTranslation('factorySkills');
  if (read.status === 'failed' && read.unavailable !== undefined) return <LaunchRefusalNote agent={agent} harness="claude_code" onRetry={retry}
    refusal={read.unavailable ? { code: 'skill_unavailable', skill: read.unavailable } : { code: 'go_refused', go: 'skill_unavailable' }} />;
  if (read.status === 'failed') return <RefusalCard title={t('dependencies.checkFailed')} body={t('view.loadFailed')}
    action={{ label: t('view.retry'), onClick: retry }} />;
  if (read.status !== 'ready') return null;
  const { refusal, warnings } = read.value;
  return <>
    {showRoleLines && <RoleLines preview={read.value} agent={agent} />}
    {refusal && <SkillRefusal {...refusal} agent={agent} />}
    {warnings.map(warning => <p key={JSON.stringify(warning)} className="factory-launch-checks__check" role="note">
      {t('dependencies.' + warning.code, { name: warning.name, parent: warning.parent || agent })}
    </p>)}
  </>;
}
