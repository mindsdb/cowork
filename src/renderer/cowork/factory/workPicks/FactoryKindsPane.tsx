import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { ArrowRight, ChevronRight } from 'lucide-react';
import { WORK_KINDS, type WorkKind } from '../../../../shared/factory-contract';
import { useTranslation } from '../../../lib/i18n';
import Badge from '../../components/ui/Badge';
import { Icon } from '../../components/ui/Icon';
import Select from '../../components/ui/Select';
import { flowFor } from '../flow';
import { useOpenFactoryProjectSettingsIfMounted, useOpenFactorySkill } from '../projectSettings/FactoryProjectSettings';
import { useSkillLayers } from '../skills/useSkillLayers';
import { subscribeStoredModelMenu } from '../start/modelMenuSync';
import type { StartCatalog } from '../start/StartPicks';
import { AdaptedSkillsCard } from './AdaptedSkillsCard';
import { listKindPicks, type KindPickRow } from './api';
import { KindPage, type KindPart } from './KindPage';
import { PickLoadState, usePickRows } from './pickSettings';
import { useKindStages, type KindStagesLoad } from './useKindStages';
import './work-picks.css';

interface KindsProject {
  id: string;
  name: string;
  display_name?: string | null;
  /* The name a skill's `projects` lists the Project under. */
  slug?: string | null;
}

interface KindsProps extends StartCatalog {
  projects: KindsProject[];
  initialProjectId?: string | null;
  initialFocusKind?: WorkKind;
  /* The part of that kind's page the caller came for. */
  initialFocusPart?: KindPart;
}

/* Cowork Project ids are UUIDs. Base Select reserves the empty string for its placeholder. */
const ALL_PROJECTS = 'all-projects';

/* The kind's row for this scope: the Project's own, else the person's. */
function rowFor(rows: readonly KindPickRow[], projectId: string | null, kind: WorkKind): KindPickRow | undefined {
  return rows.find(row => row.work_kind === kind && row.project_id === projectId)
    ?? rows.find(row => row.work_kind === kind && row.project_id === null);
}

/* Whether the person's own version of the kind's skill changes the kind here. */
function isChanged(load: KindStagesLoad, kind: WorkKind): boolean {
  return load.status === 'ready' && load.stages.kinds.some(item => item.work_kind === kind && item.version?.applies === 'yes');
}

function KindList({ rows, load, returnTo, onOpen }: {
  rows: readonly (KindPickRow | undefined)[]; load: KindStagesLoad;
  /* The kind whose page the person came back from. */
  returnTo: WorkKind | null;
  onOpen: (kind: WorkKind) => void;
}) {
  const { t } = useTranslation('factory');
  const { t: inbox } = useTranslation('factoryInbox');
  const focusRow = useCallback((button: HTMLButtonElement | null) => button?.focus(), []);
  return <>
    <p className="kind-list-caption" aria-hidden><span>{t('workPicks.startsIn')}</span></p>
    <ul className="kind-list" aria-label={t('workPicks.kindsTitle')}>{WORK_KINDS.map((kind, index) => {
      const mode = rows[index]?.mode;
      return <li key={kind}>
        <button type="button" className="kind-row" ref={kind === returnTo ? focusRow : undefined} onClick={() => onOpen(kind)}>
          <b>{t('startBox.kindLabels.' + kind)}</b>
          <span className="kind-row__flow">{flowFor(kind).map((agent, at) => <span key={agent}>
            {at > 0 && <Icon of={ArrowRight} size={12} aria-hidden />}{inbox('agents.' + agent)}</span>)}</span>
          <span className="kind-row__tag">{isChanged(load, kind) && <Badge variant="muted" size="sm">{t('kindPages.changed')}</Badge>}</span>
          <span className="kind-row__mode">{mode && <><span className="sr-only">{t('workPicks.startsIn')} </span>{t('workPicks.' + mode)}</>}</span>
          <Icon of={ChevronRight} size={14} aria-hidden />
        </button>
      </li>;
    })}</ul>
  </>;
}

interface ScopeProps extends StartCatalog {
  project: { readonly id: string; readonly name: string; readonly slug: string | null } | null;
  /* The Project whose settings hold the team sources to reconnect. */
  settingsProjectId: string | null;
  openKind: WorkKind | null;
  focusPart: KindPart | null;
  returnTo: WorkKind | null;
  forMenu: ReactNode;
  onOpenKind: (kind: WorkKind | null) => void;
}

/* The list or one kind's page, for one Project or for all of them. */
function KindsScope({ project, settingsProjectId, openKind, focusPart, returnTo, forMenu, onOpenKind, ...catalog }: ScopeProps) {
  const { t } = useTranslation('factory');
  const projectId = project?.id ?? null;
  const title = useId();
  const stored = useRef(0);
  const read = useCallback(async (signal: AbortSignal) => {
    /* A refresh waits for pending writes in usePickRows. If a new edit
       finishes during the read, its answer may already be out of date. */
    let before: number;
    let rows: KindPickRow[];
    do {
      before = stored.current;
      rows = await listKindPicks(projectId, signal);
    } while (!signal.aborted && before !== stored.current);
    return rows;
  }, [projectId]);
  const { rows, setRows, error, retry } = usePickRows(projectId, read);
  useEffect(() => subscribeStoredModelMenu(retry), [retry]);
  const view = useKindStages(projectId);
  const { reload: reloadStages } = view;
  const { load: layerLoad, reload: reloadLayers } = useSkillLayers({ projectId, enabled: true });
  const openSkill = useOpenFactorySkill();
  /* Project settings at Skills, where the person reconnects a team source
     whose clone is gone. Every Project's settings list every team source, so
     with all projects picked the first Project's settings open. Settings
     covers them, so it closes and Factory comes forward first. */
  const openProjectSettings = useOpenFactoryProjectSettingsIfMounted();
  const openSkillSettings = openProjectSettings && settingsProjectId
    ? () => openProjectSettings(settingsProjectId, { section: 'skills', showFactory: true }) : null;
  function onStored(kind: WorkKind, row: KindPickRow | null) {
    stored.current += 1;
    setRows(current => current.filter(item => item.work_kind !== kind || item.project_id !== projectId)
      .concat(row ? [row] : []));
  }
  if (openKind) {
    return <section className="work-picks-pane" aria-label={t('startBox.kindLabels.' + openKind)}>
      <KindPage key={openKind} {...catalog} kind={openKind} project={project} view={view}
        picks={rows ? { status: 'ready', row: rowFor(rows, projectId, openKind) } : { status: 'loading', error }}
        layers={layerLoad.status === 'ready' ? layerLoad.layers : null} focusPart={focusPart} forMenu={forMenu}
        onBack={() => onOpenKind(null)} onOpenSkill={slug => openSkill(slug, { projectId })} onStored={onStored} onReadPicks={retry} />
    </section>;
  }
  return <section className="work-picks-pane" aria-labelledby={title}>
    <header><h2 id={title}>{t('workPicks.kindsTitle')}</h2>{forMenu}</header>
    {rows ? <KindList rows={WORK_KINDS.map(kind => rowFor(rows, projectId, kind))} load={view.load} returnTo={returnTo} onOpen={onOpenKind} />
      : <PickLoadState error={error} retry={retry} />}
    {/* A Reset hands the kind's skill back to the built-in, so the list reads
        the stages again after each saved write. */}
    <AdaptedSkillsCard onChanged={() => { reloadLayers(); reloadStages(); }} onOpenProjectSettings={openSkillSettings} />
  </section>;
}

function KindsPane({ projects, initialProjectId, initialFocusKind, initialFocusPart = 'picks', ...catalog }: KindsProps) {
  const { t } = useTranslation('factory');
  const [projectId, setProjectId] = useState(initialProjectId ?? null);
  const [openKind, setOpenKind] = useState<WorkKind | null>(initialFocusKind ?? null);
  /* The caller asked for a part of the kind's page, until the person moves on. */
  const [focusPart, setFocusPart] = useState<KindPart | null>(initialFocusKind ? initialFocusPart : null);
  const [returnTo, setReturnTo] = useState<WorkKind | null>(null);
  const picked = projects.find(project => project.id === projectId);
  const project = projectId === null ? null
    : { id: projectId, name: picked ? picked.display_name || picked.name : projectId, slug: picked?.slug ?? picked?.name ?? null };
  const forMenu = <Select variant="pill" size="sm" ariaLabel={t('workPicks.for')} label={t('workPicks.for')}
    value={projectId ?? ALL_PROJECTS} onValueChange={id => {
      setFocusPart(null);
      setReturnTo(null);
      setProjectId(id === ALL_PROJECTS ? null : id);
    }}
    options={[{ value: ALL_PROJECTS, label: t('workPicks.allProjects') },
      ...projects.map(item => ({ value: item.id, label: item.display_name || item.name }))]} />;
  return <KindsScope {...catalog} project={project} settingsProjectId={projectId ?? projects[0]?.id ?? null}
    openKind={openKind} focusPart={focusPart} returnTo={returnTo} forMenu={forMenu}
    onOpenKind={kind => {
      setFocusPart(null);
      setReturnTo(kind === null ? openKind : null);
      setOpenKind(kind);
    }} />;
}

export function FactoryKindsPane(props: KindsProps) {
  return <KindsPane key={props.initialProjectId ?? ''} {...props} />;
}
