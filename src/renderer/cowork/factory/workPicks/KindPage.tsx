import { useEffect, useRef, type ReactNode } from 'react';
import { ChevronLeft, Lock } from 'lucide-react';
import type { FactorySkillLayers, KindStages, WorkKind } from '../../../../shared/factory-contract';
import { useTranslation } from '../../../lib/i18n';
import Button from '../../components/ui/Button';
import { Icon } from '../../components/ui/Icon';
import { flowFor } from '../flow';
import type { StartCatalog } from '../start/StartPicks';
import { removeKindPick, resetKindPick, type KindPickRow } from './api';
import { KindActions, KindPicks } from './KindPicks';
import { resetKindStages } from './kindStagesApi';
import { PickLoadState } from './pickSettings';
import { StageCard } from './StageCard';
import { useStageWrite, type KindStagesView } from './useKindStages';

export interface KindPageProps extends StartCatalog {
  kind: WorkKind;
  project: { readonly id: string; readonly name: string; readonly slug: string | null } | null;
  /* The kind's row for this scope, or the one it inherits. */
  row: KindPickRow | undefined;
  view: KindStagesView;
  layers: FactorySkillLayers | null;
  focusHarness: boolean;
  /* The For menu, which stays beside the title. */
  forMenu: ReactNode;
  onBack: () => void;
  onOpenSkill: (slug: string) => void;
  onStored: (kind: WorkKind, stored: KindPickRow | null) => void;
  /* Reads the kinds' rows again. */
  onRowsChanged: () => void;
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
  /* A version that is off or limited to other projects changes nothing here. */
  const applies = version === null || version.applies === 'yes';
  const saved = version === null ? t('kindPages.savesIn', { skill: skill.name })
    : version.applies === 'off' ? t('kindPages.versionOff', { skill: skill.name })
      : version.applies === 'other_projects' ? t('kindPages.versionElsewhere', { skill: skill.name })
        : t(version.form === 'thin' ? 'kindPages.savedInVersion' : 'kindPages.savedInCopy', { skill: skill.name });
  return <p className="kind-note">{saved}{applies && projectName !== null && ' ' + t('kindPages.everyProject', { project: projectName })}</p>;
}

function StageCards({ stages, kindName, project, view, layers, onOpenSkill }: {
  stages: KindStages; kindName: string;
} & Pick<KindPageProps, 'project' | 'view' | 'layers' | 'onOpenSkill'>) {
  const projectId = project?.id ?? null;
  const { busy, failure, save, clear } = useStageWrite(projectId, stages.work_kind, view);
  return <>
    <VersionLine stages={stages} projectName={project?.name ?? null} />
    {stages.stages.map(stage => <StageCard key={stage.flow_agent} kind={stages.work_kind} kindName={kindName} stage={stage}
      projectId={projectId} projectSlug={project?.slug ?? null} layers={layers} locked={stages.lock !== null} busy={busy}
      error={failure?.agent === stage.flow_agent ? failure.error : null}
      onOpenSkill={onOpenSkill} onSave={write => save(stage.flow_agent, write)} onEdit={clear} />)}
  </>;
}

/* One kind of work: what its first stage starts on, then each stage with its
   skill and steps. */
export function KindPage({ kind, project, row, view, layers, focusHarness, forMenu, onBack, onOpenSkill, onStored, onRowsChanged, ...catalog }: KindPageProps) {
  const { t } = useTranslation('factory');
  const { t: inbox } = useTranslation('factoryInbox');
  const projectId = project?.id ?? null;
  const name = t('startBox.kindLabels.' + kind);
  const title = useRef<HTMLHeadingElement>(null);
  const [firstAgent] = flowFor(kind);
  /* The page takes the list's place, so a screen reader starts at its title
     unless the person came for one of its controls. */
  useEffect(() => { if (!focusHarness) title.current?.focus(); }, [focusHarness]);
  const stages = view.load.status === 'ready' ? view.load.stages.kinds.find(item => item.work_kind === kind) : undefined;
  const version = stages && stages.lock === null ? stages.version : null;
  const resetLines = [
    project ? t('kindPages.resetPicksFor', { stage: inbox('agents.' + firstAgent), project: project.name })
      : t('kindPages.resetPicks', { stage: inbox('agents.' + firstAgent) }),
    ...(version && stages ? [t(version.has_text ? 'kindPages.resetVersionText' : 'kindPages.resetVersion', { skill: stages.skill.name })] : []),
  ];
  async function reset() {
    if (view.load.status === 'unsupported') onStored(kind, await resetKindPick(kind, projectId));
    else {
      view.accept(await resetKindStages(projectId, kind));
      onRowsChanged();
    }
  }
  const ownRow = row !== undefined && row.project_id === projectId;
  return <>
    <Button variant="link" className="kind-back" onClick={onBack}><Icon of={ChevronLeft} size={14} />{t('workPicks.kindsTitle')}</Button>
    <header><h2 ref={title} tabIndex={-1}>{name}</h2>{forMenu}
      <KindActions key={projectId} name={name} projectId={projectId} hasOwnRow={ownRow} focusOnMount={focusHarness && !row}
        resetLines={resetLines} onReset={reset}
        onRemove={async () => { await removeKindPick(kind, projectId); onStored(kind, null); }} />
    </header>
    <KindPicks key={'picks-' + projectId} {...catalog} kind={kind} firstAgent={firstAgent} row={row} projectId={projectId}
      focusHarness={focusHarness} onStored={stored => onStored(kind, stored)} />
    {view.load.status === 'loading' && <PickLoadState error={null} retry={view.reload} />}
    {view.load.status === 'failed' && <PickLoadState error={view.load.error} retry={view.reload} />}
    {stages && <StageCards key={'stages-' + projectId} stages={stages} kindName={name} project={project} view={view} layers={layers} onOpenSkill={onOpenSkill} />}
  </>;
}
