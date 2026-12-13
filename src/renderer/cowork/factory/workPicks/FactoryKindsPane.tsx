import { useCallback, useId, useState } from 'react';
import { MoreHorizontal } from 'lucide-react';
import { isServiceHarness, WORK_KINDS, type FactoryStartPick, type WorkKind } from '../../../../shared/factory-contract';
import { useTranslation } from '../../../lib/i18n';
import Button from '../../components/ui/Button';
import Menu from '../../components/ui/Menu';
import Select from '../../components/ui/Select';
import { HarnessMenu } from '../harness/HarnessMenu';
import { pathHarness } from '../harness/harnessOptions';
import { DEFAULT_START_PICK, StartPicks, type StartCatalog } from '../start/StartPicks';
import { AdaptedSkillsCard } from './AdaptedSkillsCard';
import { listKindPicks, removeKindPick, resetKindPick, saveKindPick, type KindPickFields, type KindPickRow } from './api';
import { availablePicks, PickLoadState, storedPath, usePickRows, usePickWrite } from './pickSettings';
import './work-picks.css';

interface KindsProps extends StartCatalog {
  projects: Array<{ id: string; name: string; display_name?: string | null }>;
  initialProjectId?: string | null;
  onOpenSkills: () => void;
}

/* Cowork Project ids are UUIDs. Base Select reserves the empty string for its placeholder. */
const ALL_PROJECTS = 'all-projects';

interface RowProps extends StartCatalog {
  kind: WorkKind;
  row?: KindPickRow;
  projectId: string | null;
  onStored: (kind: WorkKind, stored: KindPickRow | null) => void;
}

function KindRow({ kind, row, projectId, onStored, ...catalog }: RowProps) {
  const { t } = useTranslation('factory');
  const { availability, options } = availablePicks();
  const { busy, error, run } = usePickWrite(projectId);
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
      const { harness, launch_mode, model, effort, ultracode, mode } = next;
      onStored(kind, await saveKindPick(kind, projectId, { harness, launch_mode, model, effort, ultracode, mode }));
    });
  }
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
  const ownRow = row && row.project_id === projectId;
  const engineHint = row?.harness === 'codex_engine' ? t('workPicks.enginePriority') : undefined;
  return <tr>
    <th scope="row">{name}</th>
    <td><code>{kind.replaceAll('_', '-')}</code></td>
    <td title={engineHint}>
      {row ? <div className="work-picks-controls" aria-description={engineHint}>
        <HarnessMenu availability={availability} agent={t('startBox.title')} value={option?.path ?? null} disabled={busy}
          rowLabel={t(option?.label ?? 'harnessMenu.' + (path ?? familyLabel))} onChange={next => {
            if (next === path) return;
            const harness = pathHarness(next);
            const fields = harness === row.harness ? row : DEFAULT_START_PICK;
            save({ ...fields, harness, launch_mode: next === 'claudeMindsHub' ? 'mindshub' : harness === 'claude_code' ? 'own_login' : null, mode: row.mode });
          }} />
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
        trigger={<Button size="xs" variant="subtle" icon disabled={busy} aria-label={t('workPicks.actions', { kind: name })}>
          <MoreHorizontal size={15} aria-hidden /></Button>}
        items={ownRow ? [reset, remove] : [reset]} />
    </td>
  </tr>;
}

function KindTable({ projectId, ...catalog }: StartCatalog & { projectId: string | null }) {
  const { t } = useTranslation('factory');
  const read = useCallback((signal: AbortSignal) => listKindPicks(projectId, signal), [projectId]);
  const { rows, setRows, error, retry } = usePickRows(projectId, read);
  if (!rows) return <PickLoadState error={error} retry={retry} />;
  function onStored(kind: WorkKind, stored: KindPickRow | null) {
    setRows(current => (current ?? []).filter(row => row.work_kind !== kind || row.project_id !== projectId)
      .concat(stored ? [stored] : []));
  }
  return <div className="work-picks-table-wrap"><table aria-label={t('workPicks.kindsTitle')} className="work-picks-table">
    <thead><tr><th scope="col">{t('workPicks.kind')}</th><th scope="col">{t('workPicks.skill')}</th>
      <th scope="col">{t('workPicks.startPicks')}</th><th scope="col">{t('workPicks.startsIn')}</th><th scope="col"><span className="sr-only">{t('workPicks.rowActions')}</span></th></tr></thead>
    <tbody>{WORK_KINDS.map(kind => {
      const row = rows.find(item => item.work_kind === kind && item.project_id === projectId)
        ?? rows.find(item => item.work_kind === kind && item.project_id === null);
      return <KindRow key={kind} {...catalog} kind={kind} row={row} projectId={projectId} onStored={onStored} />;
    })}</tbody>
  </table></div>;
}

function ScopedKindsPane({ projects, initialProjectId, onOpenSkills, ...catalog }: KindsProps) {
  const { t } = useTranslation('factory');
  const [projectId, setProjectId] = useState(initialProjectId ?? null);
  const title = useId();
  return <section className="work-picks-pane" aria-labelledby={title}>
    <header><h2 id={title}>{t('workPicks.kindsTitle')}</h2>
      <Select variant="pill" size="sm" ariaLabel={t('workPicks.for')} label={t('workPicks.for')}
        value={projectId ?? ALL_PROJECTS} onValueChange={id => setProjectId(id === ALL_PROJECTS ? null : id)}
        options={[{ value: ALL_PROJECTS, label: t('workPicks.allProjects') },
          ...projects.map(project => ({ value: project.id, label: project.display_name || project.name }))]} />
      <Button size="xs" onClick={onOpenSkills}>{t('workPicks.editSkills')}</Button>
    </header>
    <p className="work-picks-intro">{t('workPicks.intro')}</p>
    {projectId && <p className="work-picks-intro">{t('workPicks.projectPriority')}</p>}
    <KindTable key={projectId ?? ''} projectId={projectId} {...catalog} />
    <AdaptedSkillsCard />
    <button type="button" className="work-picks-skills" onClick={onOpenSkills}>{t('workPicks.addSkill')}</button>
  </section>;
}

export function FactoryKindsPane(props: KindsProps) {
  return <ScopedKindsPane key={props.initialProjectId ?? ''} {...props} />;
}
