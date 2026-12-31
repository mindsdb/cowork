import { useEffect, useId, useRef, useState } from 'react';
import { ChevronRight } from 'lucide-react';
import type {
  FactorySkillLayers, KindStage, KindStageWrite, StageSkill, StageStepWrite, WorkKind,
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
import { placeKey, StageSteps, type NextPlace } from './StageSteps';
import { placeNow, replacesTeamSteps, type StepPlace } from './stepEdits';
import { STALE_ERROR } from './useKindStages';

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
   when the line opens and again after each change to the stages. */
function LoadsWithIt({ projectId, kind, stage, revision, name }: {
  projectId: string | null; kind: WorkKind; stage: KindStage; revision: number; name: string;
}) {
  const { t } = useTranslation('factory');
  const { t: skillText } = useTranslation('factorySkills');
  const { read, reload } = useSkillPreview(true, projectId, kind, stage.flow_agent, 'claude_code', revision);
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
  /* Counts the answers `stage` came from, which "Loads with it" follows. */
  revision: number;
  projectId: string | null;
  projectSlug: string | null;
  layers: FactorySkillLayers | null;
  /* The kind's own skill is locked, so its steps are neither the person's nor
     a team's. */
  kindLocked: boolean;
  /* Nothing of the kind can be changed here: its skill is locked, or agents
     don't get the person's version in this Project. */
  locked: boolean;
  busy: boolean;
  focusOnMount: boolean;
  /* The stage's failed save, as a catalog key. */
  error: string | null;
  onOpenSkill: (slug: string) => void;
  onSave: (write: KindStageWrite) => Promise<boolean>;
  onEdit: () => void;
}

/* One stage of a kind: the skill it runs, its steps in order, the stage its
   Send back runs, and the skills that load with it. */
export function StageCard({ kind, kindName, stage, revision, projectId, projectSlug, layers, kindLocked, locked, busy, focusOnMount, error, onOpenSkill, onSave, onEdit }: StageCardProps) {
  const { t } = useTranslation('factory');
  const { t: inbox } = useTranslation('factoryInbox');
  const title = useId();
  const card = useRef<HTMLElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const skillBadge = useSkillBadge();
  /* The change in flight or last sent, so its error shows where it was made:
     in the open editor, or on the card. */
  const [sent, setSent] = useState<'skill' | 'steps' | 'inherit' | null>(null);
  const [editing, setEditing] = useState<StepPlace | null>(null);
  const open = editing && !locked ? placeNow(stage, editing) : null;
  /* A lock, or a step that went, closes the editor for good. */
  if (editing && !open) setEditing(null);
  const isOpen = open !== null;
  const name = inbox('agents.' + stage.flow_agent);
  const { skill } = stage;
  const source = stage.steps_lock === 'factory' ? t('kindPages.factorySetsSteps', { stage: name })
    : stage.steps_lock === 'managed' ? t('kindPages.organizationSetsSteps', { stage: name })
      : !stage.steps_from_kind ? t('kindPages.stepsFromSkill', { skill: skill.name, count: stage.shared_kinds })
        : stage.steps_are_mine || kindLocked ? t('kindPages.kindsOwnSteps', { kind: kindName }) : t('kindPages.teamsSteps', { kind: kindName });
  const replacesTeam = replacesTeamSteps(stage);
  /* The stages read again after a refusal can show that a lock was the
     reason, so there's nothing left to save once more. */
  const lockedNow = locked || (sent === 'skill' ? stage.skill_lock : stage.steps_lock) !== null;
  const shownError = error === STALE_ERROR && lockedNow ? 'kindPages.lockedError' : error;
  const errorInEditor = sent === 'steps' && isOpen;

  useEffect(() => { if (focusOnMount) heading.current?.focus(); }, [focusOnMount]);
  /* The keyboard goes on from where the editor was: to the button that opened
     it, to the step it made, or to the title where neither is left. */
  const next = useRef<NextPlace>(() => null);
  const wasOpen = useRef(false);
  useEffect(() => {
    if (isOpen) wasOpen.current = true;
    if (isOpen || busy || !wasOpen.current) return;
    wasOpen.current = false;
    const place = next.current(stage);
    const button = place && card.current?.querySelector<HTMLElement>(`[data-place="${placeKey(place)}"]`);
    (button ?? heading.current)?.focus();
  }, [isOpen, busy, stage]);

  function send(change: 'skill' | 'steps' | 'inherit', write: KindStageWrite) {
    setSent(change);
    return onSave(write);
  }
  /* Null closes the editor, back to the button that opened it. */
  function openEditor(place: StepPlace | null) {
    const opener = place ?? editing;
    next.current = () => opener;
    setEditing(place);
    onEdit();
  }
  async function saveSteps(steps: readonly StageStepWrite[], after: NextPlace) {
    next.current = after;
    if (await send('steps', { steps, shown: stage.steps })) setEditing(null);
  }
  /* The button goes with the person's steps, so the keyboard moves up. */
  async function inheritSteps() {
    if (await send('inherit', { steps: null, shown: stage.steps })) heading.current?.focus();
  }
  return <section ref={card} className="kind-card" aria-labelledby={title}>
    <div className="kind-stage__head">
      <div>
        <h3 ref={heading} id={title} tabIndex={-1}>{name}</h3>
        <p className="kind-stage__runs">{t('kindPages.runs')}{' '}
          <Button variant="link" onClick={() => onOpenSkill(skill.name)}>{skill.name}</Button>
          <Badge variant="muted" size="sm">{skillBadge(skill)}</Badge></p>
      </div>
      {!locked && stage.skill_lock === null && <StageSkillMenu stage={stage} name={name} projectId={projectId} projectSlug={projectSlug}
        layers={layers} disabled={busy || isOpen} onPick={next => void send('skill', { skill: next })} />}
    </div>
    {shownError && !errorInEditor && <p className="work-picks-error" role="alert">{t(shownError)}</p>}
    <div className="kind-stage__source">
      <span>{source}</span>
      {replacesTeam && <Badge variant="muted" size="sm">{t('kindPages.replacesTeam')}</Badge>}
      {stage.steps_are_mine && !locked && <Button variant="link" disabled={busy || isOpen} onClick={() => void inheritSteps()}>
        {replacesTeam ? t('kindPages.useTeamSteps') : t('kindPages.useSkillSteps', { skill: skill.name })}</Button>}
    </div>
    {stage.steps_invalid && <p className="work-picks-error" role="alert">{t('kindPages.stepsInvalid', { stage: name })}</p>}
    <StageSteps stage={stage} name={name} locked={locked} busy={busy} open={open} error={errorInEditor ? shownError : null}
      onOpen={openEditor} onSave={(steps, after) => void saveSteps(steps, after)} />
    <div className="kind-stage__foot">
      {stage.send_back_to && <p>{t('kindPages.sendBack', { stage: inbox('agents.' + stage.send_back_to) })}</p>}
      <Collapsible variant="inline" hideChevron className="kind-stage__loads" triggerClassName="kind-stage__loads-toggle" title={<>
        <Icon of={ChevronRight} size={12} className="group-data-[panel-open]:rotate-90" />{t('kindPages.loadsWithIt')}</>}>
        <LoadsWithIt projectId={projectId} kind={kind} stage={stage} revision={revision} name={name} />
      </Collapsible>
    </div>
  </section>;
}
