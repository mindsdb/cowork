import type { FactorySkillPreview } from '../../../../shared/factory-contract';
import { useTranslation } from '../../../lib/i18n';
import { LaunchRefusalNote, RefusalCard, SkillRefusal, type LaunchGate } from '../launch/LaunchChecks';
import { resolvedLayerBadge } from './skillLayerLabels';
import { stepsReasonKey, type SkillPreview, type useSkillPreview } from './skillDependencies';

type PreviewRead = ReturnType<typeof useSkillPreview>['read'];

type SkillWarning = FactorySkillPreview['warnings'][number];

/* Three warnings only inform, the same three as _INFORMATIONAL_WARNINGS in cowork-server's
   cowork/coding/skill_runtime.py. Every other one needs the person's confirmation, such as a step declaration that
   can't be read, since the agent would run past the stops it asks for. */
function needsSkillWarningConfirmation(warning: SkillWarning): boolean {
  return warning.code !== 'skill_disabled' && warning.code !== 'skill_step_reserved' && warning.code !== 'skill_steps_unused';
}

/* Whether a start on `preview` waits for the person's confirmation. The sidecar sends a `warning_revision` only when a
   warning holds the start, so one that no known warning explains stands for a warning this build doesn't know. */
export function holdsStart(preview: SkillPreview): boolean {
  return preview.warning_revision != null || preview.warnings.some(needsSkillWarningConfirmation);
}

/* Whether `fresh` holds the start for something the person didn't see in `shown`. */
export function holdsUnseenWarning(shown: SkillPreview, fresh: SkillPreview): boolean {
  const seen = new Set(shown.warnings.map(warning => JSON.stringify(warning)));
  const holding = fresh.warnings.filter(needsSkillWarningConfirmation);
  if (holding.some(warning => !seen.has(JSON.stringify(warning)))) return true;
  /* A new revision that the known warnings don't fully explain can stand for one this build doesn't know. */
  return fresh.warning_revision != null && fresh.warning_revision !== shown.warning_revision
    && (holding.length === 0 || fresh.unknown_warnings !== undefined);
}

export function skillPreviewGate(gate: LaunchGate, read: PreviewRead): LaunchGate {
  if (read.status === 'unsupported' || gate === 'refused') return gate;
  if (read.status === 'failed' || (read.status === 'ready' && read.value.refusal)) return 'refused';
  if (read.status !== 'ready' || gate === 'waiting') return 'waiting';
  return holdsStart(read.value) ? 'warned' : gate;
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

/* `data-confirm` marks a warning that waits for the person's confirmation.
   A step declaration that can't be read also says why, where the sidecar names a reason this build knows. */
function WarningLine({ warning, agent }: { warning: SkillWarning; agent: string }) {
  const { t } = useTranslation('factorySkills');
  const reason = stepsReasonKey(warning.reason);
  return <p className="factory-launch-checks__check" role="note" data-confirm={needsSkillWarningConfirmation(warning) ? '' : undefined}>
    {t('dependencies.' + warning.code, { name: warning.name, parent: warning.parent || agent, agent })}
    {reason && ' ' + t(reason)}
  </p>;
}

export function DependencyChecks({ read, agent, showRoleLines, retry }: { read: PreviewRead; agent: string; showRoleLines: boolean; retry: () => void }) {
  const { t } = useTranslation('factorySkills');
  if (read.status === 'failed' && read.unavailable !== undefined) return <LaunchRefusalNote agent={agent} harness="claude_code" onRetry={retry}
    refusal={read.unavailable ? { code: 'skill_unavailable', skill: read.unavailable } : { code: 'go_refused', go: 'skill_unavailable' }} />;
  if (read.status === 'failed') return <RefusalCard title={t('dependencies.checkFailed')} body={t('view.loadFailed')}
    action={{ label: t('view.retry'), onClick: retry }} />;
  if (read.status !== 'ready') return null;
  const { refusal, warnings, unknown_warnings: unknownWarnings = [] } = read.value;
  return <>
    {showRoleLines && <RoleLines preview={read.value} agent={agent} />}
    {refusal && <SkillRefusal {...refusal} agent={agent} />}
    {warnings.map(warning => <WarningLine key={JSON.stringify(warning)} warning={warning} agent={agent} />)}
    {unknownWarnings.map(warning => <p key={JSON.stringify(warning)} className="factory-launch-checks__check" role="note" data-confirm={read.value.warning_revision != null ? '' : undefined}>
      {t('dependencies.unknownWarning', { name: warning.name })}
    </p>)}
  </>;
}
