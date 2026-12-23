import { useEffect, useId, useState, type ReactNode } from 'react';

import type { SkillLayerAnswer, SkillSourceUpdate, SkillSourceUpdateRefusal } from '../../../../shared/factory-contract';
import { useTranslation } from '../../../lib/i18n';
import { host } from '../../../platform/host';
import { codingApi, type ProjectSkillSource, type SkillLibraryItem, type SkillLibrarySource } from '../../code/api';
import { DiffPatchView } from '../../code/DiffPatchView';
import { includesPath, setSourceSkills, sourceSkillsState, toggleProjectSkill } from '../../code/ProjectSkillSelector';
import { kindLabel } from '../../code/skillKind';
import { useSkillLibrary } from '../../code/useSkillLibrary';
import Ico from '../../components/Icons';
import Button from '../../components/ui/Button';
import Switch from '../../components/ui/Switch';
import { shortRevision } from '../../lib/gitRevision';
import { TEXT_SLOT, withTextSlot } from '../../lib/textSlot';
import { displayFolder } from '../../terminal/userTerminalLabels';
import { answerFor, layerBadge, skillState } from '../skills/skillLayerLabels';
import { readSkillSourceUpdate, type SkillSourceUpdateRead } from '../skills/skillLayersApi';
import { useSkillLayers } from '../skills/useSkillLayers';
import { holdsText, listStandards, type StandardKind } from '../standards/standardsApi';
import { AddTeamSourceDialog } from './AddTeamSourceDialog';
import { filesOfPatch } from './teamSourcePatch';
/* The list takes the dialog's Repositories list look and the review file box,
   whose rules live in code.css, and Factory's update tag (work-picks.css). */
import '../../code/code.css';
import '../workPicks/work-picks.css';
import './team-sources.css';

/* What Factory's Project settings hands its Team sources, through
   ProjectSettingsModal's `teamSources`. */
export interface TeamSourcesOptions {
  /* Opens a team skill in Factory's reader by its slug, from the settings of
     `projectId`. Without it, a skill's name is plain text. */
  readonly onOpenSkill?: (slug: string, projectId: string) => void;
}

interface FactoryTeamSourcesProps extends TeamSourcesOptions {
  readonly projectId: string;
  readonly projectName: string;
  /* The dialog's draft of the project's switched-on team items, which its
     Save changes sends as `skill_sources`. A switch edits the draft only. */
  readonly selected: ProjectSkillSource[];
  readonly onChange: (sources: ProjectSkillSource[]) => void;
  readonly disabled?: boolean;
  /* The ids of the sources already checked for an update while the settings
     show. The dialog holds the set, because a skill opened in the reader
     unmounts this list, and its return checks nothing again. */
  readonly checked: Set<string>;
}

function reasonText(reason: unknown): string {
  return reason instanceof Error ? reason.message : String(reason);
}

/* The Show changes read's outcome: still on its way, the update read's
   answer, or a read that failed (no answer, a timeout or another refusal),
   which a later try can fix. */
type ChangesRead = { readonly kind: 'loading' } | SkillSourceUpdateRead | { readonly kind: 'failed' };

function SourceFiles({ update }: { update: SkillSourceUpdate }) {
  const { t } = useTranslation('factory');
  const files = filesOfPatch(update.patch);
  const revisions = t('projectSettings.teamSources.revisionChange', {
    from: shortRevision(update.applied_revision), to: shortRevision(update.available_revision),
  });
  if (files.length === 0) return <p>{t('projectSettings.teamSources.noChanges')}</p>;
  return <>
    {files.map((file, index) => (
      <div key={index} className="code-diff-file" role="group" aria-label={t('projectSettings.teamSources.changesIn', { path: file.path })}>
        <div className="factory-team-source__file-header">
          <span className="factory-team-source__file-path" title={file.path}>{file.path}</span>
          <span className="code-diff-add">+{file.additions}</span>
          <span className="code-diff-del">−{file.deletions}</span>
          <span className="factory-team-source__revisions">{revisions}</span>
        </div>
        {file.hunks
          ? <DiffPatchView patch={file.hunks} />
          : <div className="code-diff-file__empty">{t('code:reviewFileCard.noTextualDiff')}</div>}
      </div>
    ))}
    {update.truncated && <p>{t('projectSettings.teamSources.truncated')}</p>}
  </>;
}

/* What each refusal of the update read tells the user. */
const REFUSAL_LINES = {
  skill_source_not_found: 'projectSettings.teamSources.refusals.skill_source_not_found',
  skill_source_unavailable: 'projectSettings.teamSources.refusals.skill_source_unavailable',
  team_sources_unreadable: 'projectSettings.teamSources.refusals.team_sources_unreadable',
} as const satisfies Record<SkillSourceUpdateRefusal, string>;

/* What a source's fetched update changes, read when Show changes opens it,
   and again on each opening, so a closed and reopened panel retries. */
function SourceChanges({ id, sourceId }: { id: string; sourceId: string }) {
  const { t } = useTranslation('factory');
  const [read, setRead] = useState<ChangesRead>({ kind: 'loading' });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    readSkillSourceUpdate(sourceId, controller.signal).then(
      (answer) => { if (!controller.signal.aborted) setRead(answer); },
      () => { if (!controller.signal.aborted) setRead({ kind: 'failed' }); },
    );
    return () => controller.abort();
  }, [sourceId, attempt]);

  let body: ReactNode;
  if (read.kind === 'loading') body = <p role="status">{t('projectSettings.teamSources.changesLoading')}</p>;
  else if (read.kind === 'failed') {
    body = <p role="alert">
      {t('projectSettings.teamSources.changesFailed')}{' '}
      <Button size="xs" onClick={() => { setRead({ kind: 'loading' }); setAttempt((count) => count + 1); }}>{t('startBox.retry')}</Button>
    </p>;
  } else if (read.kind === 'refused') body = <p role="alert">{t(REFUSAL_LINES[read.refusal])}</p>;
  else body = <SourceFiles update={read.update} />;
  return <div id={id} className="factory-team-source__changes">{body}</div>;
}

/* The kinds whose standard of the user's own holds text, which agents load in
   place of a team source's, or a read that failed. */
type OwnStandards = { readonly kind: 'read'; readonly held: ReadonlySet<StandardKind> } | { readonly kind: 'failed' };

/* Reads the user's own standards once, when `needed` first holds. Null until
   the read answers. */
function useOwnStandards(needed: boolean): OwnStandards | null {
  const [own, setOwn] = useState<OwnStandards | null>(null);
  useEffect(() => {
    if (!needed) return undefined;
    const controller = new AbortController();
    listStandards(controller.signal).then(
      (standards) => {
        if (controller.signal.aborted) return;
        setOwn({ kind: 'read', held: new Set(standards.filter(({ text }) => holdsText(text)).map(({ kind }) => kind)) });
      },
      () => { if (!controller.signal.aborted) setOwn({ kind: 'failed' }); },
    );
    return () => controller.abort();
  }, [needed]);
  return own;
}

/* The key of the line under a switched-on team standard, or null for none. */
function ownCopyKey(item: SkillLibraryItem, own: OwnStandards | null): string | null {
  if (!item.standard || own === null) return null;
  if (own.kind === 'failed') return 'projectSettings.teamSources.ownCopyMayWin';
  return own.held.has(item.standard) ? 'projectSettings.teamSources.ownCopyUsed' : null;
}

interface SourceRowsProps extends TeamSourcesOptions {
  readonly source: SkillLibrarySource;
  readonly items: readonly SkillLibraryItem[];
  readonly projectId: string;
  readonly projectName: string;
  readonly selected: ProjectSkillSource[];
  readonly onChange: (sources: ProjectSkillSource[]) => void;
  readonly disabled: boolean;
  /* What the check for updates on open says went wrong, if it did. */
  readonly checkProblem: string | null;
  /* This project's skill layer answer; null while it is unread. */
  readonly answer: SkillLayerAnswer | null;
  /* The user's own standards; null while they are unread. */
  readonly ownStandards: OwnStandards | null;
  /* The sidecar answers the Factory's skill source reads, so Show changes can read the update. */
  readonly changesReadable: boolean;
  readonly onApplied: () => void;
}

/* One source's row, with this project's switch for all of its items, its
   changes when they show, and one row for each of its items, named with its
   kind, with this project's switch. The source's switch reads the same draft
   as the item switches, so it shows mixed while only some of them are on. */
function SourceRows({
  source, items, projectId, projectName, selected, onChange, disabled, checkProblem, answer, ownStandards, changesReadable, onApplied,
  onOpenSkill,
}: SourceRowsProps) {
  const { t } = useTranslation('factory');
  const changesId = useId();
  const ownCopyIds = useId();
  const [showChanges, setShowChanges] = useState(false);
  const [applying, setApplying] = useState(false);
  const [applyProblem, setApplyProblem] = useState<string | null>(null);

  /* Apply moves the source to its fetched revision for every project and
     every Code task that uses it, not only this one, so its row says so. */
  const apply = async () => {
    setApplying(true);
    setApplyProblem(null);
    try {
      const applied = await codingApi.applySkillSource(source.id);
      /* With no fetched revision, the route checks for one instead and
         answers a failed fetch in `error`. */
      if (applied.error) {
        setApplyProblem(applied.error);
        return;
      }
      setShowChanges(false);
      onApplied();
    } catch (reason) {
      setApplyProblem(reasonText(reason));
    } finally {
      setApplying(false);
    }
  };

  const revision = source.current_revision
    ? withTextSlot(t('projectSettings.teamSources.revision', { revision: TEXT_SLOT }), <code>{shortRevision(source.current_revision)}</code>)
    : t('projectSettings.teamSources.unversioned');
  const paths = items.map((item) => item.path);
  const allState = sourceSkillsState(selected, source.id, paths);
  const problem = applyProblem !== null ? t('projectSettings.teamSources.applyFailed', { reason: applyProblem })
    : checkProblem !== null ? t('projectSettings.teamSources.checkFailed', { reason: checkProblem }) : null;

  return <>
    <div className="code-project-resource" role="group" aria-label={source.name}>
      <div className="factory-team-source__row">
        <span className="factory-team-source__icon" aria-hidden="true">{Ico.link(16)}</span>
        <span className="factory-team-source__identity">
          <span className="factory-team-source__name">
            <strong>{source.name}</strong>
            {source.update_available && <span className="work-picks-copy-badge">{t('workPicks.copies.updateAvailable')}</span>}
          </span>
          {/* A folder under the home folder shows as ~/…, as Factory's other
              folder rows show it; the title keeps the whole path. A Git URL
              shows as it is. */}
          <code title={source.repository}>{displayFolder(source.repository, host.homeDir)}</code>
          <span className="factory-team-source__revision">{revision}</span>
        </span>
        {source.update_available && <span className="factory-team-source__actions">
          <span className="factory-team-source__buttons">
            {changesReadable && <Button size="sm" className="aria-expanded:!bg-surface-2 aria-expanded:!text-ink"
              aria-expanded={showChanges} aria-controls={showChanges ? changesId : undefined}
              onClick={() => setShowChanges((shown) => !shown)}>
              {t('projectSettings.teamSources.showChanges')}
            </Button>}
            <Button size="sm" variant="primary" disabled={disabled || applying} onClick={() => void apply()}>
              {applying ? t('projectSettings.teamSources.applying') : t('projectSettings.teamSources.apply')}
            </Button>
          </span>
          <span className="factory-team-source__note">{t('projectSettings.teamSources.appliesEverywhere', { source: source.name })}</span>
        </span>}
        {/* On turns every listed item on, so mixed turns them all on too.
            Off leaves alone a saved item the list doesn't show. */}
        <Switch size="sm" className="factory-team-source__all" checked={allState === 'on'} mixed={allState === 'mixed'}
          disabled={disabled || paths.length === 0}
          aria-label={t('projectSettings.teamSources.allInProject', { source: source.name, project: projectName })}
          onCheckedChange={() => onChange(setSourceSkills(selected, source.id, paths, allState !== 'on'))} />
      </div>
      {problem && <p className="factory-team-source__problem" role="alert">{problem}</p>}
      {showChanges && changesReadable && <SourceChanges key={source.available_revision} id={changesId} sourceId={source.id} />}
    </div>
    {items.map((item) => {
      const on = includesPath(selected, source.id, item.path);
      const state = on && answer ? skillState(answer, item.name) : null;
      /* The team's copy wins for this project only once a saved switch
         reaches the layer read, so an unsaved switch shows no layer. */
      const layer = state?.state === 'resolved' && state.layer === 'team' && state.source_id === source.id ? layerBadge(state) : null;
      const ownCopy = on ? ownCopyKey(item, ownStandards) : null;
      const ownCopyId = `${ownCopyIds}-${item.id}`;
      /* Instruction files in different folders share one name, so one below
         the top level shows its path, as a refusal names it. */
      const name = item.kind === 'instructions' ? item.path : item.name;
      return <div key={item.id} className="code-project-resource factory-team-source__skill">
        <span className="factory-team-source__skill-text">
          <span className="factory-team-source__skill-title">
            {onOpenSkill && item.kind === 'skill'
              ? <button type="button" className="factory-team-source__skill-name" onClick={() => onOpenSkill(item.name, projectId)}>{item.name}</button>
              : <strong className="factory-team-source__skill-name" title={name === item.name ? undefined : name}>{name}</strong>}
            <span className="factory-team-source__kind">{kindLabel(item, t)}</span>
          </span>
          {layer && <small>{layer}</small>}
          {ownCopy && <small id={ownCopyId}>{t(ownCopy)}</small>}
        </span>
        <Switch size="sm" checked={on} disabled={disabled}
          aria-label={t('projectSettings.teamSources.skillInProject', { skill: name, project: projectName })}
          aria-describedby={ownCopy ? ownCopyId : undefined}
          onCheckedChange={(checked) => onChange(toggleProjectSkill(selected, source.id, item.path, checked))} />
      </div>;
    })}
  </>;
}

/*
 * Team sources in Factory's Project settings: each team Git skill source in
 * the desktop's catalog (Code mode's Skills Library reads the same one), its
 * revision, Update available with Show changes and Apply, this project's
 * switch for all of its items, and under it this project's switch for each
 * of its skills, standards and instructions, where a switched-on standard
 * says when the user's own copy is used instead. Opening the settings checks
 * every source for updates through the refresh route; a failed check shows on
 * its row only. Apply moves a source for every project that uses it, then
 * reads the sources and this project's skill layers again. The switches edit
 * the dialog's draft, which Save changes sends, because a write of its own
 * would change the project's settings revision under the open draft.
 */
export function FactoryTeamSources({
  projectId, projectName, selected, onChange, disabled = false, onOpenSkill, checked,
}: FactoryTeamSourcesProps) {
  const { t } = useTranslation('factory');
  const labelId = useId();
  const library = useSkillLibrary(undefined);
  const { load, reload: reloadLayers } = useSkillLayers({ projectId, enabled: true });
  const reloadLibrary = library.reload;
  const sources = library.page.sources;
  const [checkProblems, setCheckProblems] = useState<Readonly<Record<string, string>>>({});
  const [adding, setAdding] = useState(false);

  /* Each source is checked once while the settings show, including one added here. */
  useEffect(() => {
    const unchecked = sources.filter((source) => !checked.has(source.id));
    if (unchecked.length === 0) return;
    for (const source of unchecked) checked.add(source.id);
    const fail = (sourceId: string, reason: string) => setCheckProblems((problems) => ({ ...problems, [sourceId]: reason }));
    void Promise.all(unchecked.map(async (source) => {
      try {
        const answer = await codingApi.refreshSkillSource(source.id);
        /* A fetch that failed answers 200 with its reason in `error`, and
           records nothing. */
        if (answer.error) fail(source.id, answer.error);
        return !answer.error;
      } catch (reason) {
        fail(source.id, reasonText(reason));
        return false;
      }
    })).then((recorded) => {
      if (recorded.some(Boolean)) void reloadLibrary();
    });
  }, [sources, reloadLibrary, checked]);

  /* Show changes reads the Factory's skill source route, which a sidecar
     serves when it answers the skill layer read (skill_layer_routes.py
     serves both). */
  const changesReadable = load.status === 'ready';
  const answer = load.status === 'ready' ? answerFor(load.layers, projectId) : null;
  /* A source's workflows (such as .github/workflows/lint.yml) are Code
     mode's alone: Factory's agents don't receive them, so they don't list. */
  const itemsOf = (sourceId: string) => library.page.items.filter((item) => (
    item.origin === 'team' && item.source_id === sourceId && item.kind !== 'workflow'
  ));

  const ownStandards = useOwnStandards(sources.some((source) => itemsOf(source.id).some((item) => item.kind === 'standard')));

  let message: ReactNode = null;
  if (library.error) message = <p className="factory-team-sources__message" role="alert">{library.error}</p>;
  else if (library.loading && sources.length === 0) message = <p className="factory-team-sources__message" role="status">{t('projectSettings.teamSources.loading')}</p>;
  else if (sources.length === 0) message = <p className="factory-team-sources__message">{t('projectSettings.teamSources.none')}</p>;

  return <div role="group" aria-labelledby={labelId}>
    <p id={labelId} className="m-0 mb-1.5 text-sm font-medium text-ink-2">{t('projectSettings.teamSources.title')}</p>
    <div className="code-project-list">
      {message}
      {sources.map((source) => (
        <SourceRows key={source.id} source={source} items={itemsOf(source.id)} projectId={projectId} projectName={projectName}
          selected={selected} onChange={onChange} disabled={disabled} checkProblem={checkProblems[source.id] ?? null}
          answer={answer} ownStandards={ownStandards} changesReadable={changesReadable} onOpenSkill={onOpenSkill}
          onApplied={() => {
            void reloadLibrary();
            reloadLayers();
          }} />
      ))}
      <div className="code-project-list__actions">
        <Button size="sm" variant="subtle" disabled={disabled} onClick={() => setAdding(true)}>
          {Ico.plus(14)} {t('projectSettings.teamSources.add')}
        </Button>
      </div>
    </div>
    {adding && <AddTeamSourceDialog onClose={() => setAdding(false)} onAdded={(source) => {
      /* A new clone sits at its branch's latest revision, so it needs no check. */
      checked.add(source.id);
      setAdding(false);
      void reloadLibrary();
    }} />}
  </div>;
}
