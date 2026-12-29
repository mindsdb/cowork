import { useId, useState } from 'react';
import { ChevronRight } from 'lucide-react';
import type {
  FactorySkillLayers, KindStage, KindStageWrite, StageSkill, WorkKind,
} from '../../../../shared/factory-contract';
import { useTranslation } from '../../../lib/i18n';
import Badge from '../../components/ui/Badge';
import Button from '../../components/ui/Button';
import Collapsible from '../../components/ui/Collapsible';
import { Icon } from '../../components/ui/Icon';
import { SkillRefusal } from '../launch/LaunchChecks';
import { useSkillPreview } from '../skills/skillDependencies';
import { resolvedLayerBadge } from '../skills/skillLayerLabels';
import { StageSkillMenu } from './StageSkillMenu';
import { StageSteps } from './StageSteps';

/* The badge beside a stage's skill: its layer, or why no agent gets it. */
function useSkillBadge() {
  const { t } = useTranslation('factory');
  return ({ state, layer, source_name }: StageSkill): string => {
    if (state === 'ready' && layer) return resolvedLayerBadge({ layer, source_name, replaced: [] });
    if (state === 'unavailable' && layer) {
      return t('skillLayers.badge.unavailable', { layer, source: source_name ?? '' });
    }
    return t(state === 'disabled' ? 'kindPages.skillOff' : 'kindPages.skillMissing');
  };
}

/* The skills an agent of the stage loads beside its own and the kind's, read
   when the line opens. */
function LoadsWithIt({ projectId, kind, stage, name }: { projectId: string | null; kind: WorkKind; stage: KindStage; name: string }) {
  const { t } = useTranslation('factory');
  const { t: skillText } = useTranslation('factorySkills');
  const { read, reload } = useSkillPreview(true, projectId, kind, stage.flow_agent, 'claude_code');
  if (read.status === 'unsupported') return null;
  if (read.status === 'failed') {
    return <p role="alert">{skillText('view.loadFailed')} <Button variant="link" onClick={reload}>{skillText('view.retry')}</Button></p>;
  }
  if (read.status !== 'ready') return <p role="status">{skillText('view.loading')}</p>;
  const { skills, roots, refusal } = read.value;
  const loaded = skills.filter(skill => !roots.includes(skill.name));
  return <>
    {refusal && <SkillRefusal {...refusal} agent={name} />}
    {loaded.length > 0 ? <ul aria-label={t('kindPages.loadsWithIt')}>{loaded.map(skill => <li key={skill.name}>
      <code>{skill.name}</code><Badge variant="muted" size="sm">{resolvedLayerBadge({ ...skill, replaced: [] })}</Badge>
    </li>)}</ul> : !refusal && <p>{t('kindPages.loadsNothing')}</p>}
  </>;
}

export interface StageCardProps {
  kind: WorkKind;
  /* The kind's name, as the page's title shows it. */
  kindName: string;
  stage: KindStage;
  projectId: string | null;
  projectSlug: string | null;
  layers: FactorySkillLayers | null;
  /* The kind's skill can't be changed here. */
  locked: boolean;
  busy: boolean;
  /* The stage's failed save, as a catalog key. */
  error: string | null;
  onOpenSkill: (slug: string) => void;
  onSave: (write: KindStageWrite) => Promise<boolean>;
  onEdit: () => void;
}

/* One stage of a kind: the skill it runs, its steps in order, the stage its
   Send back runs, and the skills that load with it. */
export function StageCard({ kind, kindName, stage, projectId, projectSlug, layers, locked, busy, error, onOpenSkill, onSave, onEdit }: StageCardProps) {
  const { t } = useTranslation('factory');
  const { t: inbox } = useTranslation('factoryInbox');
  const heading = useId();
  const skillBadge = useSkillBadge();
  /* The change in flight or last sent, so its error shows where it was made:
     in the open editor, or on the card. */
  const [sent, setSent] = useState<'skill' | 'steps' | 'inherit' | null>(null);
  const name = inbox('agents.' + stage.flow_agent);
  const { skill } = stage;
  const source = stage.steps_lock === 'factory' ? t('kindPages.factorySetsSteps', { stage: name })
    : stage.steps_lock === 'managed' ? t('kindPages.organizationSetsSteps', { stage: name })
      : !stage.steps_from_kind ? t('kindPages.stepsFromSkill', { skill: skill.name, count: stage.shared_kinds })
        : stage.steps_are_mine || locked ? t('kindPages.kindsOwnSteps', { kind: kindName }) : t('kindPages.teamsSteps', { kind: kindName });
  const replacesTeam = stage.steps_are_mine && stage.steps_below === 'team';
  function send(change: 'skill' | 'steps' | 'inherit', write: KindStageWrite) {
    setSent(change);
    return onSave(write);
  }
  return <section className="kind-card" aria-labelledby={heading}>
    <div className="kind-stage__head">
      <div>
        <h3 id={heading}>{name}</h3>
        <p className="kind-stage__runs">{t('kindPages.runs')}{' '}
          <Button variant="link" onClick={() => onOpenSkill(skill.name)}>{skill.name}</Button>
          <Badge variant="muted" size="sm">{skillBadge(skill)}</Badge></p>
      </div>
      {!locked && stage.skill_lock === null && <StageSkillMenu stage={stage} name={name} projectId={projectId} projectSlug={projectSlug}
        layers={layers} disabled={busy} onPick={next => void send('skill', { skill: next })} />}
    </div>
    {error && sent !== 'steps' && <p className="work-picks-error" role="alert">{t(error)}</p>}
    <div className="kind-stage__source">
      <span>{source}</span>
      {replacesTeam && <Badge variant="muted" size="sm">{t('kindPages.replacesTeam')}</Badge>}
      {stage.steps_are_mine && !locked && <Button variant="link" disabled={busy} onClick={() => void send('inherit', { steps: null })}>
        {replacesTeam ? t('kindPages.useTeamSteps') : t('kindPages.useSkillSteps', { skill: skill.name })}</Button>}
    </div>
    {stage.steps_invalid && <p className="work-picks-error" role="alert">{t('kindPages.stepsInvalid', { stage: name })}</p>}
    <StageSteps stage={stage} name={name} locked={locked} busy={busy} error={sent === 'steps' ? error : null}
      onSave={steps => send('steps', { steps })} onEdit={onEdit} />
    <div className="kind-stage__foot">
      {stage.send_back_to && <p>{t('kindPages.sendBack', { stage: inbox('agents.' + stage.send_back_to) })}</p>}
      <Collapsible variant="inline" hideChevron className="kind-stage__loads" triggerClassName="kind-stage__loads-toggle" title={<>
        <Icon of={ChevronRight} size={12} className="group-data-[panel-open]:rotate-90" />{t('kindPages.loadsWithIt')}</>}>
        <LoadsWithIt projectId={projectId} kind={kind} stage={stage} name={name} />
      </Collapsible>
    </div>
  </section>;
}
