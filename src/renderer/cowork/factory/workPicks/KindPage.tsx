import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ChevronLeft, Lock } from 'lucide-react';
import type { FactorySkillLayers, KindStages, WorkKind } from '../../../../shared/factory-contract';
import { useTranslation } from '../../../lib/i18n';
import Badge from '../../components/ui/Badge';
import Button from '../../components/ui/Button';
import { Icon } from '../../components/ui/Icon';
import { flowFor } from '../flow';
import type { StartCatalog } from '../start/StartPicks';
import { removeKindPick, resetKindPick, type KindPickRow } from './api';
import { KindActions, KindPicks } from './KindPicks';
import { resetKindStages } from './kindStagesApi';
import { PickLoadState } from './pickSettings';
import { StageCard } from './StageCard';
import { replacesTeamSteps } from './stepEdits';
import { useStageWrite, type KindStagesView } from './useKindStages';

/* The parts of the page another surface can open it on. */
export type KindPart = 'picks' | 'stages';

/* The kind's row for this scope, or the one it inherits. `error` is the
   failed read's sentence, as a catalog key. */
export type KindPicksLoad =
  | { readonly status: 'loading'; readonly error: string | null }
  | { readonly status: 'ready'; readonly row: KindPickRow | undefined };

export interface KindPageProps extends StartCatalog {
  kind: WorkKind;
  project: { readonly id: string; readonly name: string; readonly slug: string | null } | null;
  picks: KindPicksLoad;
  view: KindStagesView;
  layers: FactorySkillLayers | null;
  /* Null opens the page at its title. */
  focusPart: KindPart | null;
  /* The For menu, which stays beside the title. */
  forMenu: ReactNode;
  onBack: () => void;
  onOpenSkill: (slug: string) => void;
  onStored: (kind: WorkKind, stored: KindPickRow | null) => void;
  /* Reads the kinds' rows again. */
  onReadPicks: () => void;
}

/* The person has a version of the kind's skill that agents don't get here.
   The page shows the steps that apply, so a change would go in unseen. */
function isVersionUnused({ version }: KindStages): boolean {
  return version !== null && version.applies !== 'yes';
}

/* The line over the stages: where the person's changes go, or why the kind
   can't be changed. */
function VersionLine({ stages, projectName }: { stages: KindStages; projectName: string | null }) {
  const { t } = useTranslation('factory');
  const { lock, version, skill } = stages;
  if (lock) {
    return <div className="kind-lock"><Icon of={Lock} size={14} /><span>
      <b>{t('kindPages.lock.' + lock, { skill: skill.name })}</b>{' '}<span>{t('kindPages.lockPicks')}</span></span></div>;
  }
  const applies = !isVersionUnused(stages);
  /* A stage that has the person's steps says this itself. */
  const replacesTeam = applies && skill.layer === 'yours' && skill.replaced.includes('team') && !stages.stages.some(replacesTeamSteps);
  const saved = version === null ? t('kindPages.savesIn', { skill: skill.name })
    : version.applies === 'off' ? t('kindPages.versionOff', { skill: skill.name })
      : version.applies === 'other_projects' ? t('kindPages.versionElsewhere', { skill: skill.name })
        : t(version.form === 'thin' ? 'kindPages.savedInVersion' : 'kindPages.savedInCopy', { skill: skill.name });
  return <p className="kind-note">{saved}{applies && projectName !== null && ' ' + t('kindPages.everyProject', { project: projectName })}
    {replacesTeam && <>{' '}<Badge variant="muted" size="sm">{t('kindPages.versionReplacesTeam')}</Badge></>}</p>;
}

function StageCards({ stages, revision, kindName, project, view, layers, busy, focusFirst, onOpenSkill }: {
  stages: KindStages; revision: number; kindName: string; busy: boolean; focusFirst: boolean;
} & Pick<KindPageProps, 'project' | 'view' | 'layers' | 'onOpenSkill'>) {
  const projectId = project?.id ?? null;
  const { failure, save, clear } = useStageWrite(projectId, stages.work_kind, view);
  return <>
    <VersionLine stages={stages} projectName={project?.name ?? null} />
    {stages.stages.map((stage, index) => <StageCard key={stage.flow_agent} kind={stages.work_kind} kindName={kindName} stage={stage}
      revision={revision} projectId={projectId} projectSlug={project?.slug ?? null} layers={layers} kindLocked={stages.lock !== null}
      locked={stages.lock !== null || isVersionUnused(stages)} busy={busy} focusOnMount={focusFirst && index === 0}
      error={failure?.agent === stage.flow_agent ? failure.error : null}
      onOpenSkill={onOpenSkill} onSave={write => save(stage.flow_agent, write)} onEdit={clear} />)}
  </>;
}

/* One kind of work: what its first stage starts on, then each stage with its
   skill and steps. */
export function KindPage({ kind, project, picks, view, layers, focusPart, forMenu, onBack, onOpenSkill, onStored, onReadPicks, ...catalog }: KindPageProps) {
  const { t } = useTranslation('factory');
  const { t: inbox } = useTranslation('factoryInbox');
  const projectId = project?.id ?? null;
  const name = t('startBox.kindLabels.' + kind);
  const title = useRef<HTMLHeadingElement>(null);
  const [firstAgent] = flowFor(kind);
  const [switching, setSwitching] = useState(false);
  const busy = view.writes.busy || switching;
  /* The page takes the list's place, so a screen reader starts at its title
     unless the person came for its picks. Only as it opens: a later change of
     For keeps the keyboard on that menu. */
  const [startsAtTitle] = useState(focusPart !== 'picks');
  useEffect(() => { if (startsAtTitle) title.current?.focus(); }, [startsAtTitle]);
  const stages = view.load.status === 'ready' ? view.load.stages.kinds.find(item => item.work_kind === kind) : undefined;
  const resetLines = [
    project ? t('kindPages.resetPicksFor', { stage: inbox('agents.' + firstAgent), project: project.name })
      : t('kindPages.resetPicks', { stage: inbox('agents.' + firstAgent) }),
    /* A version that can't be read may hold text too. */
    ...(stages?.reset_deletes ? [t(stages.version?.has_text === false ? 'kindPages.resetVersion' : 'kindPages.resetVersionText',
      { skill: stages.skill.name })] : []),
  ];
  async function reset() {
    if (view.load.status === 'unsupported') onStored(kind, await resetKindPick(kind, projectId));
    else {
      view.accept(await resetKindStages(projectId, kind));
      onReadPicks();
    }
  }
  const row = picks.status === 'ready' ? picks.row : undefined;
  return <>
    <Button variant="link" className="kind-back" onClick={onBack}><Icon of={ChevronLeft} size={14} />{t('workPicks.kindsTitle')}</Button>
    <header><h2 ref={title} tabIndex={-1}>{name}</h2>{forMenu}
      <KindActions key={projectId} name={name} projectId={projectId} hasOwnRow={row?.project_id === projectId}
        focusOnMount={focusPart === 'picks' && picks.status === 'ready' && !row} writes={view.writes} busy={busy}
        canReset={view.load.status === 'unsupported' || stages !== undefined} resetLines={resetLines} onReset={reset}
        onRemove={async () => { await removeKindPick(kind, projectId); onStored(kind, null); }} />
    </header>
    {picks.status === 'ready' ? <KindPicks key={'picks-' + projectId} {...catalog} kind={kind} firstAgent={firstAgent} row={row}
      projectId={projectId} focusHarness={focusPart === 'picks'} writes={view.writes} busy={busy} onStored={stored => onStored(kind, stored)}
      onSwitching={setSwitching} /> : <PickLoadState error={picks.error} retry={onReadPicks} />}
    {view.load.status === 'loading' && picks.status === 'ready' && <PickLoadState error={null} retry={view.reload} />}
    {view.load.status === 'failed' && <PickLoadState error={view.load.error} retry={view.reload} />}
    {view.load.status === 'ready' && stages && <StageCards key={'stages-' + projectId} stages={stages} revision={view.load.revision} kindName={name}
      project={project} view={view} layers={layers} busy={busy} focusFirst={focusPart === 'stages'} onOpenSkill={onOpenSkill} />}
  </>;
}
