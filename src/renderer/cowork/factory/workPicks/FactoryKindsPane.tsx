import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { MoreHorizontal } from 'lucide-react';
import {
  isServiceHarness, WORK_KINDS, type FactorySkillLayers, type FactoryStartPick, type SkillLayerState, type WorkKind,
} from '../../../../shared/factory-contract';
import { useTranslation } from '../../../lib/i18n';
import Badge from '../../components/ui/Badge';
import Button from '../../components/ui/Button';
import Menu from '../../components/ui/Menu';
import Select from '../../components/ui/Select';
import { HarnessMenu } from '../harness/HarnessMenu';
import { pathHarness } from '../harness/harnessOptions';
import { useOpenFactoryProjectSettingsIfMounted, useOpenFactorySkill } from '../projectSettings/FactoryProjectSettings';
import { answerFor, layerOnlyBadge, skillState } from '../skills/skillLayerLabels';
import { useSkillLayers } from '../skills/useSkillLayers';
import { subscribeStoredModelMenu } from '../start/modelMenuSync';
import { DEFAULT_START_PICK, keepClaudeAlias, StartPicks, useHarnessSwitch, type StartCatalog } from '../start/StartPicks';
import { KindSkillTree } from './KindSkillTree';
import { AdaptedSkillsCard } from './AdaptedSkillsCard';
import { listKindPicks, removeKindPick, resetKindPick, saveKindPick, type KindPickFields, type KindPickRow } from './api';
import { availablePicks, PickLoadState, storedPath, usePickRows, usePickWrite } from './pickSettings';
import './work-picks.css';

interface KindsProps extends StartCatalog {
  projects: Array<{ id: string; name: string; display_name?: string | null }>;
  initialProjectId?: string | null;
  initialFocusKind?: WorkKind;
  onOpenSkills: () => void;
}

/* Cowork Project ids are UUIDs. Base Select reserves the empty string for its placeholder. */
const ALL_PROJECTS = 'all-projects';

/* A kind's skill as the skill layer read names it for the For project: the
   slug of the skill an agent gets and the layer it comes from. */
interface KindSkill {
  slug: string;
  state: SkillLayerState;
}

/* The Skill cell: the winning skill, which opens in Factory's reader, and its
   layer in Cowork's muted Badge. Without the read's answer it shows the
   kind's slug as plain text, as it did before the read existed. */
function SkillCell({ kind, skill, onOpenSkill }: { kind: WorkKind; skill: KindSkill | null; onOpenSkill: (slug: string) => void }) {
  if (!skill) return <td><code>{kind.replaceAll('_', '-')}</code></td>;
  return <td>
    <span className="work-picks-skill">
      <Button variant="link" onClick={() => onOpenSkill(skill.slug)}>{skill.slug}</Button>
      <Badge variant="muted" size="sm">{layerOnlyBadge(skill.state)}</Badge>
    </span>
  </td>;
}

interface RowProps extends StartCatalog {
  focusHarness: boolean;
  kind: WorkKind;
  row?: KindPickRow;
  projectId: string | null;
  skill: KindSkill | null;
  onOpenSkill: (slug: string) => void;
  onStored: (kind: WorkKind, stored: KindPickRow | null) => void;
}

function KindRow({ kind, row, projectId, skill, onOpenSkill, onStored, focusHarness, ...catalog }: RowProps) {
  const { t } = useTranslation('factory');
  const { availability, options } = availablePicks();
  const { busy: writing, error, run } = usePickWrite(projectId);
  const name = t('startBox.kindLabels.' + kind);
  const path = row && storedPath(row);
  const option = options.find(item => item.path === path);
  const familyLabel = row?.harness === 'claude_code' ? 'claude' : row?.harness === 'anton' ? 'anton' : 'codex';
  const service = isServiceHarness(option && pathHarness(option.path));
  const pick: FactoryStartPick | null = row && option ? {
    harness: pathHarness(option.path), launch_mode: row.launch_mode, model: row.model, effort: row.effort, ultracode: row.ultracode,
  } : null;
  function save(next: KindPickFields) {
    void run(async () => {
      const { harness, launch_mode, effort, ultracode, mode } = next;
      /* The menu can already have moved on from the release this row
         shows. A sign-in change can also display a different release. */
      const selected = row?.model_alias ? { ...row, model: row.model_alias } : row;
      const { model } = row ? keepClaudeAlias(selected, row, next) : next;
      onStored(kind, await saveKindPick(kind, projectId, { harness, launch_mode, model, effort, ultracode, mode }));
    });
  }
  const harnessSwitch = useHarnessSwitch(row ?? DEFAULT_START_PICK, catalog, 'settings', ({ harness = 'claude_code', launch_mode, model, effort, ultracode }) => {
    if (row) save({ harness, launch_mode: harness === 'claude_code' ? launch_mode ?? 'own_login' : null, model, effort, ultracode, mode: row.mode });
  });
  /* A change of harness that waits for Codex's models holds the row, as its write does. */
  const busy = writing || harnessSwitch.waiting;
  const reset = {
    id: 'reset', label: <span className="work-picks-action">{t('workPicks.reset')}<small>{t('workPicks.resetHint', { kind: name })}</small></span>,
    onClick: () => { void run(async () => onStored(kind, await resetKindPick(kind, projectId))); },
  };
  const remove = {
    id: 'remove', danger: true,
    label: <span className="work-picks-action">{projectId ? t('workPicks.removeOverride') : t('workPicks.remove', { kind: name })}
      <small>{projectId ? t('workPicks.removeOverrideHint') : t('workPicks.removeHint', { kind: name })}</small></span>,
    onClick: () => { void run(async () => { await removeKindPick(kind, projectId); onStored(kind, null); }); },
  };
  const focusActions = focusHarness && !row;
  const actionsRef = useCallback((button: HTMLButtonElement | null) => {
    if (button && focusActions) button.focus();
  }, [focusActions]);
  const ownRow = row && row.project_id === projectId;
  const engineHint = row?.harness === 'codex_engine' ? t('workPicks.enginePriority') : undefined;
  return <tr>
    <th scope="row">{name}</th>
    <SkillCell kind={kind} skill={skill} onOpenSkill={onOpenSkill} />
    <td title={engineHint}>
      {row ? <div className="work-picks-controls" aria-description={engineHint}>
        <HarnessMenu availability={availability} agent={t('agents.start_work', { ns: 'factoryInbox' })} value={option?.path ?? null} disabled={busy}
          focusOnMount={focusHarness} rowLabel={t(option?.label ?? 'harnessMenu.' + (path ?? familyLabel))} onChange={next => {
            if (next !== path) harnessSwitch.change(next);
          }} onOpenChange={harnessSwitch.onOpenChange} />
        {pick ? <StartPicks {...catalog} fixedHarness settings="kind" flexibleUltracode
          supported={!service} engineSupported={service} disabled={busy} pick={pick}
          onChange={({ model, effort, ultracode }) => save({ ...row, model, effort, ultracode })} />
          : <span className="work-picks-muted">{t('workPicks.skipped')}</span>}
      </div> : <span className="work-picks-muted">{t('workPicks.yourDefaults')}</span>}
      {engineHint && <small className="work-picks-engine-hint">{engineHint}</small>}
      {error && <p className="work-picks-error" role="alert">{t(error)}</p>}
    </td>
    <td>{row && <Select value={row.mode} size="sm" variant="pill" showLabel={false}
      disabled={busy} ariaLabel={t('workPicks.startsIn')} onValueChange={mode => {
        if (mode === 'manual' || mode === 'auto') save({ ...row, mode });
      }} options={[{ value: 'manual', label: t('workPicks.manual') }, { value: 'auto', label: t('workPicks.auto') }]} />}</td>
    <td className="work-picks-actions">
      <Menu ariaLabel={t('workPicks.actions', { kind: name })} width={264} align="end" side="top"
        trigger={<Button ref={actionsRef} size="xs" variant="subtle" icon disabled={busy} aria-label={t('workPicks.actions', { kind: name })}>
          <MoreHorizontal size={15} aria-hidden /></Button>}
        items={ownRow ? [reset, remove] : [reset]} />
    </td>
  </tr>;
}

interface TableProps extends StartCatalog {
  focusKind?: WorkKind;
  projectId: string | null;
  /* The skill layer read's answer, or null while it loads or can't be read. */
  layers: FactorySkillLayers | null;
  onOpenSkill: (slug: string) => void;
}

/* The kind's skill and its winner for `projectId`, or null when the read
   holds no answer that names it, as for a Project whose team sources can't
   be read. */
function kindSkill(layers: FactorySkillLayers | null, projectId: string | null, kind: WorkKind): KindSkill | null {
  if (!layers) return null;
  const answer = answerFor(layers, projectId);
  const slug = layers.kinds[kind];
  const state = answer && skillState(answer, slug);
  return state ? { slug, state } : null;
}

function KindTable({ projectId, layers, onOpenSkill, focusKind, ...catalog }: TableProps) {
  const { t } = useTranslation('factory');
  const writes = useRef(0);
  const read = useCallback(async (signal: AbortSignal) => {
    /* A refresh waits for pending writes in usePickRows. If a new edit
       finishes during the read, its answer may already be out of date. */
    let before: number;
    let rows: KindPickRow[];
    do {
      before = writes.current;
      rows = await listKindPicks(projectId, signal);
    } while (!signal.aborted && before !== writes.current);
    return rows;
  }, [projectId]);
  const { rows, setRows, error, retry } = usePickRows(projectId, read);
  useEffect(() => subscribeStoredModelMenu(retry), [retry]);
  if (!rows) return <PickLoadState error={error} retry={retry} />;
  function onStored(kind: WorkKind, stored: KindPickRow | null) {
    writes.current += 1;
    setRows(current => (current ?? []).filter(row => row.work_kind !== kind || row.project_id !== projectId)
      .concat(stored ? [stored] : []));
  }
  return <div className="work-picks-table-wrap"><table aria-label={t('workPicks.kindsTitle')} className="work-picks-table">
    <thead><tr><th scope="col">{t('workPicks.kind')}</th><th scope="col">{t('workPicks.skill')}</th>
      <th scope="col">{t('workPicks.startPicks')}</th><th scope="col">{t('workPicks.startsIn')}</th><th scope="col"><span className="sr-only">{t('workPicks.rowActions')}</span></th></tr></thead>
    <tbody>{WORK_KINDS.map(kind => {
      const row = rows.find(item => item.work_kind === kind && item.project_id === projectId)
        ?? rows.find(item => item.work_kind === kind && item.project_id === null);
      return <KindRow key={kind} {...catalog} kind={kind} row={row} projectId={projectId} focusHarness={focusKind === kind}
        skill={kindSkill(layers, projectId, kind)} onOpenSkill={onOpenSkill} onStored={onStored} />;
    })}</tbody>
  </table></div>;
}

function ScopedKindsPane({ projects, initialProjectId, initialFocusKind, onOpenSkills, ...catalog }: KindsProps) {
  const { t } = useTranslation('factory');
  const [projectId, setProjectId] = useState(initialProjectId ?? null);
  const [focusKind, setFocusKind] = useState(initialFocusKind);
  const title = useId();
  const [treeRevision, setTreeRevision] = useState(0);
  /* Null reads the answer a new Project gets, which "all your projects" means. */
  const { load, reload: reloadLayers } = useSkillLayers({ projectId, enabled: true });
  const openSkill = useOpenFactorySkill();
  /* Project settings at Skills, where the person reconnects a team source
     whose clone is gone. Every Project's settings list every team source, so
     with all projects picked the first Project's settings open. Settings
     covers them, so it closes and Factory comes forward first. */
  const openProjectSettings = useOpenFactoryProjectSettingsIfMounted();
  const settingsProjectId = projectId ?? projects[0]?.id ?? null;
  const openSkillSettings = openProjectSettings && settingsProjectId
    ? () => openProjectSettings(settingsProjectId, { section: 'skills', showFactory: true }) : null;
  return <section className="work-picks-pane" aria-labelledby={title}>
    <header><h2 id={title}>{t('workPicks.kindsTitle')}</h2>
      <Select variant="pill" size="sm" ariaLabel={t('workPicks.for')} label={t('workPicks.for')}
        value={projectId ?? ALL_PROJECTS} onValueChange={id => {
          setFocusKind(undefined);
          setProjectId(id === ALL_PROJECTS ? null : id);
        }}
        options={[{ value: ALL_PROJECTS, label: t('workPicks.allProjects') },
          ...projects.map(project => ({ value: project.id, label: project.display_name || project.name }))]} />
      <Button size="xs" onClick={onOpenSkills}>{t('workPicks.editSkills')}</Button>
    </header>
    <p className="work-picks-intro">{t('workPicks.intro')}</p>
    {projectId && <p className="work-picks-intro">{t('workPicks.projectPriority')}</p>}
    <KindTable key={projectId ?? ''} projectId={projectId} focusKind={focusKind} {...catalog}
      layers={load.status === 'ready' ? load.layers : null} onOpenSkill={slug => openSkill(slug, { projectId })} />
    {/* A Reset hands the kind's skill back to the built-in, so the column
        reads the layers again after each saved write. */}
    <KindSkillTree projectId={projectId} revision={treeRevision} />
    <AdaptedSkillsCard onChanged={() => { reloadLayers(); setTreeRevision(n => n + 1); }}
      onOpenProjectSettings={openSkillSettings} />
  </section>;
}

export function FactoryKindsPane(props: KindsProps) {
  return <ScopedKindsPane key={props.initialProjectId ?? ''} {...props} />;
}
