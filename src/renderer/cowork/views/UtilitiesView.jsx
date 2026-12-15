import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { MemoryChangeCard } from '../factory/asks/MemoryChangeCard';
import { repositoryName } from '../factory/asks/repositoryName';
import { askProjectionKey } from '../factory/asks/types';
import { isOpenSlotChange } from '../factory/inbox/inboxModel';
import { scopeToApi, scopeToLabel } from '../lib/memoryTransform';
import { fetchRepositoryMemory, removeProjectLesson, removeRepositoryFact } from '../lib/repositoryMemory';
import { dayAndTime } from '../lib/formatTime';
import { lessonLines, normalizedLesson } from '../lib/lessonLines';
import { TEXT_SLOT, withTextSlot } from '../lib/textSlot';
import { projectLabel, projectLabelByName } from '../lib/projectLabel';
import Ico from '../components/Icons';
import { CodeChip, InlineCode } from '../components/InlineCode';
import './memory-lines.css';
import { Alert, Button, Card, Field, EmptyState, Select, Input, Textarea } from '../components/ui';
import { PageHeader as CollectionPageHeader } from '../components/collection';
import { MarkdownContent } from '../components/markdown/MarkdownContent';
import { copyText } from '../lib/clipboard';
import { host } from '../../platform/host';
import {
  deleteDatasource,
  deleteMemory,
  fetchDatasources,
  fetchMemory,
  fetchMemoryCapabilities,
  fetchPublishable,
  findMemoryEntry,
  labelCategory,
  publishArtifact,
  resetMemory,
  saveDatasource,
  saveMemory,
  validateDatasource,
} from '../api';
import { ConfirmModal } from '../components/ConfirmModal';
import { trackArtifactPublished } from '../lib/analytics';
import {
  UNKNOWN_SHARE_SNAPSHOT, publishedPageId, reportAccessChangeFailed, reportAccessChanged, reportLinkCopied, shareSnapshot,
} from '../lib/artifactShareAnalytics';
import { publishFailure } from '../components/artifact/publish/publishErrors';
import SharedResourceAttribution from '../components/SharedResourceAttribution';
import { canUseSharedResource } from '../lib/sharedResourceAccess';
import { productName } from '../../lib/deploymentBrand';
import { isWidgetArtifact } from '../lib/artifactKinds';
import { STOCK_SHORT_NAME } from '../../../shared/product-name';
import { shortWorkItemId } from '../../../shared/factory-worktree';
import { useConfirm } from '../components/ConfirmModal';
import i18n, { useTranslation } from '../../lib/i18n';

const tr = (key, vars) => i18n.t(key, { ns: 'library', ...vars });

const EMPTY_MEMORY = { sections: [] };

const TITLES = {
  memory:  ['memory.title', 'memory.subtitle'],
  publish: ['publish.title', 'publish.subtitle'],
};

function credentialTemplate(engineDef) {
  return Object.fromEntries(activeCredentialFields(engineDef).map((field) => [field.name, field.default || '']));
}

function activeAuthMethod(engineDef, authMethod) {
  const methods = engineDef?.authMethods || [];
  if (!methods.length) return null;
  return methods.find((method) => method.name === authMethod) || methods[0];
}

function activeCredentialFields(engineDef, authMethod) {
  const method = activeAuthMethod(engineDef, authMethod);
  return method?.fields || engineDef?.fields || [];
}

function fieldLabel(name) {
  return String(name || '').replace(/_/g, ' ').replace(/\b\w/g, (letter) => letter.toUpperCase());
}

function isLongField(field) {
  return /json|private_key|certificate|token_secret|session_configuration/i.test(field.name || '');
}

function shouldUseTextarea(field) {
  return isLongField(field) && !field.secret;
}

export default function UtilitiesView({ kind, project, onRefreshArtifacts, projects = [], factoryInbox }) {
  const { t } = useTranslation('library');
  const [data, setData] = useState(null);
  const [selected, setSelected] = useState(null);
  const [status, setStatus] = useState('');

  const [listingError, setListingError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [listedRevision, setListedRevision] = useState(null);
  // A standard is no memory slot, so its outside edit stays out of the Memories listing.
  const changes = kind === 'memory' ? (factoryInbox?.asks ?? []).filter(isOpenSlotChange)
    .filter(ask => ask.storeEpoch === factoryInbox.load.snapshot?.epoch) : [];
  // The Factory stays offered after a sign-out. The sidecar, which decides
  // who is signed in, answers the repository facts read then with a refusal
  // that MemoryView takes as nobody signed in (fetchRepositoryMemory).
  const hasFactoryMemory = kind === 'memory' && Boolean(factoryInbox);
  // Memory changes on disk without a new memory change ask too: a card's Save
  // or Undo moves the card into or out of the snapshot's recent saves, and an
  // Autopilot save sends factory-state-changed, which fileRead counts. Either
  // reads the listing again, and a new listing reads the repository facts.
  const revision = JSON.stringify([hasFactoryMemory ? factoryInbox.load.snapshot?.epoch : null,
    changes.map(ask => [ask.ask_id, ask.memory_change.external_version_id]).sort(),
    hasFactoryMemory ? factoryInbox.load.fileRead ?? 0 : null,
    hasFactoryMemory ? (factoryInbox.load.snapshot?.recent_rule_saves ?? []).map(card => card.ask_id).sort() : null]);

  useEffect(() => {
    setData(null);
    setSelected(null);
    setStatus('');
    setListingError('');
    setListedRevision(null);
  }, [kind, project?.path]);

  // Read all projects' slots and keep the editor mounted across new snapshots.
  // Discard late listing responses when a decision starts a fresh read.
  useEffect(() => {
    let current = true;
    const read = kind === 'memory'
      ? fetchMemory(undefined, { forceFresh: hasFactoryMemory || attempt > 0 })
      : fetchPublishable();
    read.then(result => {
      if (!current) return;
      setData(result);
      setListingError('');
      setListedRevision(revision);
    }).catch(err => {
      if (current) setListingError(err?.name === 'AbortError' ? t('memory.listingTimedOut') : err.message);
    });
    return () => { current = false; };
  }, [kind, project?.path, revision, attempt, hasFactoryMemory, t]);

  const [titleKey, subtitleKey] = TITLES[kind] || ['utilities.title', null];
  const title = t(titleKey);
  const subtitle = subtitleKey ? t(subtitleKey) : '';

  // Memory kind owns its own scrolling: the sidebar list and the
  // viewer pane each scroll independently so flipping through a long
  // file doesn't push the file list around. The legacy kinds keep
  // the original "page scrolls" behaviour.
  const isMemoryKind = kind === 'memory';
  const wrapperStyle = isMemoryKind
    ? { flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', overflow: 'hidden' }
    : { flex: 1, overflowY: 'auto' };

  return (
    <div className="scroll-clean" style={wrapperStyle}>
      {/* MemoryView renders its own header. For the legacy kinds we
          keep the plain header here. */}
      {!isMemoryKind && <CollectionPageHeader title={title} subtitle={subtitle} />}
      {status && <Alert variant="danger" role="status" aria-live="polite" className="mx-7 mt-4 max-sm:mx-3.5" style={{ fontSize: 12.5 }}>{status}</Alert>}
      {listingError && <Alert variant="danger" actions={<Button size="sm" onClick={() => setAttempt(n => n + 1)}>
        {t('load.retry', { ns: 'factoryInbox' })}
      </Button>}>{listingError}</Alert>}
      {!data && !listingError && <EmptyState size="sm" title={t('recipients.loading')} />}
      {(data || (listingError && changes.length > 0)) && kind === 'memory' && (
        <MemoryView
          data={data ?? EMPTY_MEMORY}
          changes={changes}
          listingCurrent={listedRevision === revision}
          selected={selected}
          onSelect={setSelected}
          project={project}
          projects={projects}
          setData={setData}
          setStatus={setStatus}
          factoryInbox={factoryInbox}
          hasFactoryMemory={hasFactoryMemory}
        />
      )}
      {/* The legacy 'connect' kind has been retired in favour of the
          Connect Apps and Data page. ConnectView is no longer
          rendered from here. */}
      {data && kind === 'publish' && <PublishView data={data} setData={setData} setStatus={setStatus} onRefreshArtifacts={onRefreshArtifacts} />}
    </div>
  );
}

/* A project tier whose project the caller can't see, such as another
   person's project on a deployment that shares memory, has no name to show. */
function memoryScopeLabel(memory, projects) {
  if (memory.scope === 'Global') return tr('memory.scope.global');
  if (memory.scope === 'Deployment') return tr('memory.scope.deployment');
  if (memory.scope !== 'Project') return memory.scope;
  // An ordinary legacy row can carry a known slug while projects load. When
  // the row has an ID, only a project with that ID may supply a display label.
  const candidates = memory.projectId ? projects.filter(row => row.id === memory.projectId) : projects;
  const label = (memory.projectId && projectLabel(candidates[0])) || projectLabelByName(candidates, memory.projectName);
  return label ? tr('memory.scope.project', { name: label }) : tr('memory.scope.projectMemory');
}

// A deployment's brand names the product on the pages where memory is a
// person's own, so the copy below reads it instead of saying Cowork.
const PRODUCT_NAME = productName(STOCK_SHORT_NAME);

/* Why an entry can't be edited. Memory that is the person's own but only
   deletable is memory their agent saves on its own: the server lets nobody
   hand-write it there. */
function memoryReadOnlyCopy(memory) {
  if (memory.scope === 'Deployment') {
    return {
      note: tr('memory.readOnly.deployment'),
      editTitle: undefined,
    };
  }
  if (canUseSharedResource(memory, 'canDelete')) {
    return {
      note: tr('memory.readOnly.ownAuto', { product: PRODUCT_NAME }),
      editTitle: tr('memory.readOnly.ownAutoEditTitle', { product: PRODUCT_NAME }),
    };
  }
  return {
    note: tr('memory.readOnly.shared'),
    editTitle: tr('memory.noEditPermission'),
  };
}

function matchesChangedSlot(ask, file) {
  const { scope, slot } = ask.memory_change;
  if (scope === 'repository') return false;
  return scope === scopeToApi(file.scope) && slot === file.category &&
    (scope !== 'project' || ask.project_id === file.projectId);
}

// A deleted or empty slot may be missing from the ordinary memory listing.
// Keep its pending decision reachable in the same scope with no file actions.
function includePendingSlots(sections, changes) {
  const result = sections.map(section => ({ ...section, files: [...(section.files || [])] }));
  for (const ask of changes) {
    const { slot, scope } = ask.memory_change;
    // A repository's facts have their own section, which shows its outside edits.
    if (scope === 'repository') continue;
    const projectId = scope === 'project' ? ask.project_id : null;
    const scopeLabel = scopeToLabel(scope);
    let section = result.find(row => row.scope === scopeLabel && (row.projectId ?? null) === projectId);
    if (section?.files.some(file => file.category === slot)) continue;
    if (!section) {
      section = { scope: scopeLabel, projectId, files: [] };
      result.push(section);
    }
    if (section.files.length === 0) section.projectName = null;
    section.files.push({ scope: scopeLabel, projectId, category: slot,
      path: `${scopeLabel}:${projectId || 'global'}:${slot}`, pendingOnly: true });
  }
  return result;
}

function MemoryView({
  data, changes, listingCurrent, selected, onSelect, project, projects, setData, setStatus, factoryInbox, hasFactoryMemory,
}) {
  const { t } = useTranslation('library');
  const [confirm, confirmModal] = useConfirm();
  const sections = includePendingSlots(data?.sections ?? [], changes);
  const projectSections = sections.filter(s => s.scope === 'Project');
  const globalSection = sections.find(s => s.scope === 'Global');
  const deploymentSection = sections.find(s => s.scope === 'Deployment');
  const totalFiles = sections.reduce((acc, s) => acc + s.files.length, 0);

  // A selected slot uses the latest file. With no selection, open a waiting
  // change even when the Factory project has no work item or the file is gone.
  const displayed = findMemoryEntry(sections, selected?.path) || sections.flatMap(section => section.files)
    .find(file => changes.some(ask => matchesChangedSlot(ask, file)));

  // Remember the automatically opened slot so answering its last card leaves
  // the restored or kept file visible. The listing may still replace a placeholder.
  useEffect(() => {
    if (displayed && !selected) onSelect(displayed);
  }, [displayed, selected, onSelect]);

  const [editing, setEditing] = useState(null);
  const [draft, setDraft] = useState({
    path: null, scope: 'Global', category: '', content: '', projectName: null, projectId: null,
  });
  const [saving, setSaving] = useState(false);
  const [canReset, setCanReset] = useState(false);
  const [resetOpen, setResetOpen] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [resetError, setResetError] = useState('');
  const [repositories, setRepositories] = useState([]);
  const [projectLessons, setProjectLessons] = useState([]);
  const [repositoriesFailed, setRepositoriesFailed] = useState(false);
  // The repositories changed outside Cowork whose facts the latest settled
  // read covered: those whose change was open when it started. Null while the
  // facts are unread: before the first read settles, while the sidecar has
  // nobody signed in, and after a failed read.
  const [factsReadFor, setFactsReadFor] = useState(null);
  const [repositoryReads, setRepositoryReads] = useState(0);
  // A repository's Facts entry, selected in place of a memory file: the key
  // of the repository whose facts the main panel shows.
  const [repositoryKey, setRepositoryKey] = useState(null);
  // Repository facts live in the Factory's store, so only the Factory reads
  // them. Without it, as in the web build, the page has no repository
  // sections and no failed read.
  const knownRepositories = hasFactoryMemory ? repositories : [];
  const listedRepositories = withChangedRepositories(knownRepositories, changes, factsReadFor);
  // A change to a repository the last read didn't cover reads the facts again.
  const changedKeys = repositoryChangeKeys(changes).sort().join('\n');
  const repositoryKeys = listedRepositories.map(repository => repository.key);
  const shownRepository = listedRepositories.find(repository => repository.key === repositoryKey) ?? null;
  const shownFile = shownRepository ? null : displayed;
  // With nothing else open, open the first repository whose facts file
  // changed outside Cowork, so its Keep or Revert card is in view, and keep
  // it open once the card is answered.
  const changedRepositoryKey = !displayed && !shownRepository ? listedRepositories.find(repository =>
    changes.some(ask => ask.memory_change.scope === 'repository' && ask.memory_change.repo === repository.key))?.key : undefined;
  if (changedRepositoryKey) setRepositoryKey(changedRepositoryKey);

  // Read what agents learned about each repository again whenever the memory
  // listing is read, which UtilitiesView's revision does after a card's Save
  // or Undo and after an Autopilot save, and whenever a repository's change
  // outside Cowork opens or closes.
  useEffect(() => {
    if (!hasFactoryMemory) return undefined;
    const controller = new AbortController();
    const covered = new Set(changedKeys ? changedKeys.split('\n') : []);
    fetchRepositoryMemory(controller.signal)
      .then((read) => {
        if (controller.signal.aborted) return;
        // With nobody signed in to the sidecar, the facts are unread, which
        // is no failure: the page draws no repository and no lesson's source
        // from the read, and no alert.
        setRepositories(read.kind === 'read' ? read.repositories : []);
        setProjectLessons(read.kind === 'read' ? read.projects : []);
        setFactsReadFor(read.kind === 'read' ? covered : null);
        setRepositoriesFailed(false);
      })
      .catch(() => {
        if (controller.signal.aborted) return;
        setRepositoriesFailed(true);
        setFactsReadFor(null);
      });
    return () => controller.abort();
  }, [data, repositoryReads, hasFactoryMemory, changedKeys]);

  // The reset is offered only where the server carries it out. A failed check
  // leaves it hidden: the page itself still works.
  useEffect(() => {
    let cancelled = false;
    fetchMemoryCapabilities()
      .then((capabilities) => { if (!cancelled) setCanReset(capabilities.canReset); })
      .catch(() => { if (!cancelled) setCanReset(false); });
    return () => { cancelled = true; };
  }, []);

  // The editor writes the slot the draft was seeded from, which is not
  // necessarily whatever the sidebar has selected by the time Save runs.
  // Authorize the entry that actually receives the write.
  const draftTarget = useMemo(
    () => (draft.path ? findMemoryEntry(data.sections, draft.path) : null),
    [data.sections, draft.path],
  );

  const currentText = draftTarget?.content ?? draftTarget?.preview ?? '';
  // A draft with no typing follows the file, so a decision made elsewhere never
  // leaves discarded text in it. Typed text stays until the person reviews it.
  const followsFile = Boolean(editing === 'edit' && draftTarget && draft.content === draft.base);
  const shown = followsFile ? { ...draft, content: currentText, base: currentText } : draft;
  const needsReview = editing === 'edit' && draftTarget && currentText !== shown.base;

  // The Lessons file whose last lesson with a source was just removed. The
  // read after the Remove drops the project's row, so the file draws as
  // Markdown, and the list that held focus goes: the viewer that takes its
  // place takes focus when it mounts.
  const focusViewerOf = useRef(null);
  const focusViewerWhenShown = (node) => {
    if (!node || !displayed || focusViewerOf.current !== displayed.path) return;
    focusViewerOf.current = null;
    node.focus();
  };

  const selectEntry = (file) => {
    // Moving the sidebar off the entry being edited would leave the header
    // naming one memory while the textarea holds another one's draft.
    if (file?.path !== draft.path) setEditing(null);
    focusViewerOf.current = null;
    setRepositoryKey(null);
    onSelect(file);
  };

  const selectRepository = (key) => {
    setEditing(null);
    setRepositoryKey(key);
  };

  const refresh = async ({ forceFresh = false } = {}) => {
    const latest = await fetchMemory(undefined, { forceFresh });
    setData(latest);
    // The person may have opened another slot while the read ran, so the
    // latest listing updates whatever is selected now.
    onSelect(current => findMemoryEntry(latest?.sections, current?.path) ?? current);
    return latest;
  };

  const startEdit = (file) => {
    if (!canUseSharedResource(file, 'canEdit')) return;
    setEditing('edit');
    setDraft({
      path: file.path || null,
      scope: file.scope || 'Global',
      category: file.category,
      content: file.content ?? file.preview ?? '',
      base: file.content ?? file.preview ?? '',
      projectName: file.projectName || null,
      projectId: file.projectId || null,
    });
    onSelect(file);
  };

  const save = async () => {
    if (saving || needsReview || !listingCurrent) return;
    if (!draftTarget || !canUseSharedResource(draftTarget, 'canEdit')) {
      setStatus(t('memory.noEditPermission'));
      return;
    }
    if (!draft.category) {
      setStatus(t('memory.noCategory'));
      return;
    }
    if (draft.scope === 'Project' && !draft.projectId) {
      setStatus(t('memory.pickProject'));
      return;
    }
    setSaving(true);
    try {
      if (factoryInbox) {
        const latest = await fetchMemory(undefined, { forceFresh: true });
        const target = findMemoryEntry(latest.sections, draft.path);
        setData(latest);
        if (!target || !canUseSharedResource(target, 'canEdit')) {
          setStatus(t('memory.noEditPermission'));
          return;
        }
        if ((target.content ?? target.preview ?? '') !== shown.base) return;
      }
      await saveMemory({
        scope: draft.scope,
        category: draft.category,
        content: shown.content,
        projectId: draft.scope === 'Project' ? draft.projectId : null,
      });
      setStatus(t('memory.saved', { name: labelCategory(draft.category) }));
      setEditing(null);
      await refresh({ forceFresh: true });
    } catch (err) {
      setStatus(err.message || t('memory.saveFailed'));
    } finally {
      setSaving(false);
    }
  };

  const remove = async (file) => {
    if (!canUseSharedResource(file, 'canDelete')) return;
    const label = labelCategory(file.category);
    if (!(await confirm({
      title: t('memory.delete.title', { name: label }),
      message: t('memory.delete.message'),
      confirmLabel: t('memory.delete.confirm'),
      destructive: true,
    }))) return;
    try {
      await deleteMemory({
        scope: file.scope || 'Global',
        category: file.category,
        projectId: file.scope === 'Project' ? file.projectId : null,
      });
      setStatus(t('memory.deleted', { name: label }));
      setEditing(null);
      onSelect(null);
      await refresh({ forceFresh: true });
    } catch (err) {
      setStatus(err.message || t('memory.deleteFailed'));
    }
  };

  const reset = async () => {
    setResetting(true);
    setResetError('');
    try {
      await resetMemory();
      setResetOpen(false);
      setEditing(null);
      onSelect(null);
      setStatus(t('memory.resetDone'));
      await refresh({ forceFresh: true });
    } catch (err) {
      setResetError(err.message || t('memory.resetFailed'));
    } finally {
      setResetting(false);
    }
  };

  const displayedCopy = displayed ? memoryReadOnlyCopy(displayed) : null;
  // A Project's Lessons file draws as its lines only where the facts read
  // lists the project, with the sources of the lessons Cowork saved there.
  // Anywhere else, as in the web build, it draws as Markdown, as every other
  // slot does.
  const lessonsProject = hasFactoryMemory && displayed?.scope === 'Project' && displayed.category === 'lessons'
    ? projectLessons.find(row => row.project_id === displayed.projectId) : undefined;

  return (
    <>
      <CollectionPageHeader
        title={t('memory.title')}
        subtitle={t('memory.subtitle')}
        actions={canReset ? (
          <Button variant="subtle" onClick={() => { setResetError(''); setResetOpen(true); }}>
            {t('memory.reset.confirm')}
          </Button>
        ) : null}
      />
      {/* shrink-0: a flex child of the page column — without it the spacer
          collapses when the content below needs the height. */}
      <div className="h-[14px] shrink-0" />
      <div className="util-split flex-1 min-h-0 grid grid-cols-[300px_1fr] px-8 pb-6 gap-6">
        <Card padding="snug" flat className="scroll-clean" style={{
          display: 'flex', flexDirection: 'column', gap: 14,
          overflowY: 'auto', minHeight: 0,
        }}>
          {globalSection && (
            <MemorySectionList
              heading={t('memory.scope.global')}
              files={globalSection.files || []}
              selected={shownFile}
              onSelect={selectEntry}
            />
          )}
          {deploymentSection && (
            <MemorySectionList
              heading={t('memory.scope.deployment')}
              files={deploymentSection.files || []}
              selected={shownFile}
              onSelect={selectEntry}
            />
          )}
          {projectSections.map((section, idx) => (
            <MemorySectionList
              key={section.projectId ?? section.projectName ?? idx}
              heading={memoryScopeLabel(section, projects)}
              files={section.files || []}
              selected={shownFile}
              onSelect={selectEntry}
              isActive={section.projectId && project?.id ? section.projectId === project.id
                : Boolean(section.projectName && section.projectName === project?.name)}
            />
          ))}
          {listedRepositories.map((repository) => (
            <RepositorySectionList
              key={repository.key}
              repository={repository}
              name={repositoryName(repository.key, repositoryKeys)}
              selected={repository.key === shownRepository?.key}
              onSelect={() => selectRepository(repository.key)}
            />
          ))}
          {hasFactoryMemory && repositoriesFailed && (
            <div role="alert" className="px-1 text-[12px] text-danger">
              {t('memory.repository.loadFailed')}{' '}
              <Button size="sm" variant="subtle" onClick={() => setRepositoryReads(n => n + 1)}>
                {t('load.retry', { ns: 'factoryInbox' })}
              </Button>
            </div>
          )}
          {totalFiles === 0 && listedRepositories.length === 0 && <EmptyState size="sm" title={t('memory.empty')} />}
        </Card>
        <div className="scroll-clean overflow-y-auto min-h-0">
          {shownRepository ? (
            <RepositoryFactsPanel
              key={shownRepository.key}
              repository={shownRepository}
              name={repositoryName(shownRepository.key, repositoryKeys)}
              repositoryKeys={repositoryKeys}
              changes={changes.filter(ask => ask.memory_change.repo === shownRepository.key)}
              factoryInbox={factoryInbox}
              onRead={() => setRepositoryReads(n => n + 1)}
            />
          ) : <>
          {displayed && changes.filter(ask => matchesChangedSlot(ask, displayed)).map(ask => (
            <div key={JSON.stringify([ask.storeEpoch, askProjectionKey(ask)])} className="mb-4">
              <MemoryChangeCard ask={ask} onAnswer={factoryInbox.answer} refresh={factoryInbox.load.retry}
                repositoryKeys={repositoryKeys} />
            </div>
          ))}
          {displayed?.pendingOnly ? null : editing === 'edit' && selected ? (
            <>
              <div className="flex items-center gap-[10px] mb-[10px]">
                <div className="flex-1">
                  <div className="text-base font-[650] text-ink">
                    {labelCategory(selected.category)}
                  </div>
                  <div className="text-[12px] text-[var(--frost-600)]">
                    {memoryScopeLabel(selected, projects)}
                  </div>
                  <SharedResourceAttribution resource={displayed || selected} className="mt-1" />
                </div>
                <Button variant="subtle" onClick={() => setEditing(null)}>{t('skillModal.cancel')}</Button>
                <Button variant="primary" disabled={saving || !listingCurrent || needsReview || !draftTarget} onClick={save}>{t('skillModal.save')}</Button>
              </div>
              {needsReview && <Alert variant="warning">
                {t('memory.draftChanged')}
                <pre className="max-h-48 overflow-auto whitespace-pre-wrap">{currentText}</pre>
                <Button size="sm" onClick={() => setDraft(prev => ({ ...prev, base: currentText }))}>{t('memory.reviewed')}</Button>
              </Alert>}
              <textarea
                disabled={saving}
                value={shown.content}
                onChange={(e) => setDraft((prev) => ({ ...prev, content: e.target.value, base: followsFile ? currentText : prev.base }))}
                className={memoryEditorClass}
              />
            </>
          ) : displayed ? (
            <>
              <div className="flex items-center gap-[10px] mb-[10px]">
                <div className="flex-1">
                  <div className="text-base font-[650] text-ink">
                    {labelCategory(displayed.category)}
                  </div>
                  <div className="text-[12px] text-[var(--frost-600)]">
                    {memoryScopeLabel(displayed, projects)}
                  </div>
                  <SharedResourceAttribution resource={displayed} className="mt-1" />
                  {!canUseSharedResource(displayed, 'canEdit') && (
                    <div className="mt-1 text-[12px] text-ink-3" role="note">
                      {displayedCopy.note}
                    </div>
                  )}
                </div>
                {displayed.scope !== 'Deployment' && (
                  <>
                    <Button
                      variant="subtle"
                      disabled={!canUseSharedResource(displayed, 'canEdit')}
                      title={!canUseSharedResource(displayed, 'canEdit') ? displayedCopy.editTitle : undefined}
                      onClick={() => startEdit(displayed)}
                    >{t('skills.menu.edit')}</Button>
                    <Button
                      variant="subtle"
                      disabled={!canUseSharedResource(displayed, 'canDelete')}
                      title={!canUseSharedResource(displayed, 'canDelete') ? t('memory.noDeletePermission') : undefined}
                      onClick={() => remove(displayed)}
                    >{t('memory.delete.confirm')}</Button>
                  </>
                )}
              </div>
              {lessonsProject ? (
                /* Keyed by the file, so a line's failed Remove stays with
                   its own project's file. */
                <ProjectLessonsFile
                  key={displayed.path}
                  markdown={displayed.content || displayed.preview || ''}
                  project={lessonsProject}
                  canRemove={canUseSharedResource(displayed, 'canEdit')}
                  onRemoved={(last) => {
                    if (last) focusViewerOf.current = displayed.path;
                    setRepositoryReads(n => n + 1);
                    void refresh({ forceFresh: true }).catch(() => setStatus(t('memory.reloadFailed')));
                  }}
                />
              ) : (
                <div ref={focusViewerWhenShown} tabIndex={-1} className={memoryViewerClass}>
                  <MarkdownContent
                    text={displayed.content || displayed.preview || ''}
                    id={`mem-${displayed.path || displayed.category || 'doc'}`}
                    complete
                    dense
                  />
                </div>
              )}
            </>
          ) : totalFiles === 0 && listedRepositories.length === 0 ? (
            /* Nothing remembered yet (ENG-5106): what goes here and how it
               gets here, in plain words, instead of a prompt to pick nothing. */
            <div className="h-full flex items-center justify-center">
              <Alert variant="info" title={t('memory.emptyHelp.title')} className="max-w-[520px]">
                <p className="m-0">{t('memory.emptyHelp.body', { product: PRODUCT_NAME })}</p>
                <ul className="my-2 pl-5">
                  <li>{t('memory.emptyHelp.profile')}</li>
                  <li>{t('memory.emptyHelp.rules')}</li>
                  <li>{t('memory.emptyHelp.lessons')}</li>
                </ul>
                <p className="m-0">{t('memory.emptyHelp.howTo', { product: PRODUCT_NAME })}</p>
              </Alert>
            </div>
          ) : (
            <div className="h-full flex items-center justify-center">
              <EmptyState description={t('memory.selectHint')} />
            </div>
          )}
          </>}
        </div>
      </div>
      <ConfirmModal
        open={resetOpen}
        title={t('memory.reset.title')}
        message={t('memory.reset.message', { product: PRODUCT_NAME })}
        confirmLabel={t('memory.reset.confirm')}
        destructive
        busy={resetting}
        busyLabel={t('memory.reset.busy')}
        error={resetError}
        onConfirm={reset}
        onClose={() => setResetOpen(false)}
      />
      {confirmModal}
    </>
  );
}

function MemorySectionList({ heading, files, selected, onSelect, isActive }) {
  const { t } = useTranslation('library');
  return (
    <div className="flex flex-col gap-px">
      <div className="section-label px-1 pb-1 flex items-center gap-[6px]">
        <span>{heading}</span>
        {isActive && <span className="text-accent">{t('memory.active')}</span>}
        <span className="ml-auto text-ink-4 tabular-nums">{files.length}</span>
      </div>
      {files.length === 0 ? (
        <div className="px-[6px] py-[2px] text-ink-4 text-[12px]">—</div>
      ) : files.map((file) => (
        <button
          key={file.path}
          className={`recent-item${selected?.path === file.path ? ' active' : ''}`}
          // These three must beat the unlayered `.recent-item` globals rule
          // (height:26px; padding:0 10px), which wins specificity ties against
          // Tailwind utilities — so they stay inline. Lets multi-line labels grow.
          style={{ height: 'auto', minHeight: 26, padding: '4px 10px' }}
          onClick={() => onSelect(file)}
        >
          <span className="text-[var(--primary-700)] inline-flex">{Ico.doc(14)}</span>
          <span className="flex-1 whitespace-normal">{labelCategory(file.category)}</span>
        </button>
      ))}
    </div>
  );
}

/* The keys of the repositories with an open change outside Cowork, in the
   order their changes come. */
function repositoryChangeKeys(changes) {
  return [...new Set(changes.filter(ask => ask.memory_change.scope === 'repository')
    .map(ask => ask.memory_change.repo).filter(Boolean))];
}

/* A repository edited outside Cowork stays reachable here until its card is
   answered, even when the listing no longer holds its facts file. A read that
   started with its change open and leaves it out says it has no facts. Until
   such a read settles, its facts are null, so the page claims neither a count
   nor "No facts yet." for it. */
function withChangedRepositories(repositories, changes, factsReadFor) {
  const listed = new Set(repositories.map(repository => repository.key));
  return [...repositories, ...repositoryChangeKeys(changes).filter(key => !listed.has(key)).map(key => ({
    key, name: key.split('/').pop(), version: null, facts: factsReadFor?.has(key) ? [] : null, unreadable: false,
  }))];
}

/* A repository's section in the left column, in the style of the memory
   files' sections: its name and fact count, then its one Facts entry, as the
   R12-Memories board draws it. Unread facts show no count. The name carries
   the whole key as its title, and it describes the Facts entry, so each entry
   says whose facts it opens. */
function RepositorySectionList({ repository, name, selected, onSelect }) {
  const { t } = useTranslation('library');
  const labelId = useId();
  return (
    <div className="flex flex-col gap-px">
      <div className="section-label px-1 pb-1 flex items-center gap-[6px]">
        <span id={labelId} title={repository.key}>{t('memory.scope.repository', { name })}</span>
        {repository.facts && !repository.unreadable
          && <span className="ml-auto text-ink-4 tabular-nums">{repository.facts.length}</span>}
      </div>
      <button
        type="button"
        className={`recent-item${selected ? ' active' : ''}`}
        aria-current={selected ? 'page' : undefined}
        aria-describedby={labelId}
        style={{ height: 'auto', minHeight: 26, padding: '4px 10px' }}
        onClick={onSelect}
      >
        <span className="text-[var(--primary-700)] inline-flex">{Ico.doc(14)}</span>
        <span className="flex-1 whitespace-normal">{t('memory.repository.facts')}</span>
      </button>
    </div>
  );
}

/* A Project's lessons file as its lines, as the R12-Lessons board draws it: a
   lesson whose source the sidecar keeps carries it on a row under it, with
   "Saved automatically" when Autopilot saved it, and Remove when the person
   may change the file. Headings, notes and lessons with no recorded source
   stay as the file holds them. After a Remove, focus moves to the nearest
   other Remove, or to the list when none is left, so a keyboard user stays in
   the file. A Remove that ends after the file closed moves no focus. */
function ProjectLessonsFile({ markdown, project, canRemove, onRemoved }) {
  const { t } = useTranslation('library');
  const list = useRef(null);
  const removed = (button) => {
    const neighbor = neighborRemove(button.closest('li'));
    const last = !neighbor && button.isConnected;
    if (neighbor) neighbor.focus();
    else if (last) list.current?.focus();
    onRemoved(last);
  };
  const sources = new Map(project.lessons.map(lesson => [normalizedLesson(lesson.text), lesson]));
  const lines = lessonLines(markdown).filter(({ line }) => line.trim());
  // Each line keys by its text and how often that text came before it, so a
  // line that moves up after a removal keeps its own state, not the removed one's.
  const seen = new Map();
  const keyOf = (line) => {
    const occurrence = seen.get(line) ?? 0;
    seen.set(line, occurrence + 1);
    return `${occurrence}:${line}`;
  };
  return (
    <ul ref={list} tabIndex={-1} className="memory-lines" aria-label={t('memory.repository.lessons')}>
      {lines.map(({ line, lesson: text }) => {
        const key = keyOf(line);
        if (text === null) return <li key={key} className="memory-line memory-line--plain">{line}</li>;
        const lesson = sources.get(normalizedLesson(text));
        return (
          <LearnedItem key={key} text={text} source={lesson?.source ?? null} lesson
            remove={lesson && canRemove ? () => removeProjectLesson(project.project_id, lesson.id) : null} onRemoved={removed} />
        );
      })}
    </ul>
  );
}

/* The Remove of the nearest line after a removed one that has one, or else
   of the nearest before it. */
function neighborRemove(item) {
  for (const step of ['nextElementSibling', 'previousElementSibling']) {
    for (let node = item?.[step]; node; node = node[step]) {
      const button = node.querySelector('.memory-line__remove');
      if (button) return button;
    }
  }
  return null;
}

/* One repository's facts in the main panel, read only: each can be removed,
   never edited here. An outside edit of its facts file opens its Keep or
   Revert card above them. After a Remove, or one that finds the fact gone
   already, focus moves to the next fact's Remove, or to the one before it
   after the last fact, so a keyboard user stays in the list. With no fact
   left, it moves to the empty list's line. Unread facts draw nothing under
   the card. */
function RepositoryFactsPanel({ repository, name, repositoryKeys, changes, factoryInbox, onRead }) {
  const { t } = useTranslation('library');
  const focusEmpty = useRef(false);

  const removed = (button) => {
    const neighbor = neighborRemove(button.closest('li'));
    if (neighbor) neighbor.focus();
    else if (button.isConnected) focusEmpty.current = true;
    onRead();
  };

  // Mounts in place of the list once a read drops its last fact.
  const focusWhenEmptied = (node) => {
    if (!node || !focusEmpty.current) return;
    focusEmpty.current = false;
    node.focus();
  };

  return (
    <>
      {changes.map(ask => (
        <div key={JSON.stringify([ask.storeEpoch, askProjectionKey(ask)])} className="mb-4">
          <MemoryChangeCard ask={ask} onAnswer={factoryInbox.answer} refresh={factoryInbox.load.retry}
            repositoryKeys={repositoryKeys} />
        </div>
      ))}
      {repository.unreadable ? (
        <div className="memory-lines">
          <div role="status" className="memory-lines__empty">
            {t('memory.repository.unreadable', { product: PRODUCT_NAME })}
          </div>
        </div>
      ) : !repository.facts ? null : repository.facts.length === 0 ? (
        <div className="memory-lines">
          <div ref={focusWhenEmptied} tabIndex={-1} className="memory-lines__empty">{t('memory.repository.noFacts')}</div>
        </div>
      ) : (
        <ul className="memory-lines" aria-label={t('memory.scope.repository', { name })}>
          {repository.facts.map(fact => (
            <LearnedItem key={fact.id} text={fact.text} source={fact.source}
              remove={() => removeRepositoryFact(repository.key, fact.id)} onRemoved={removed} />
          ))}
        </ul>
      )}
    </>
  );
}

/* A repository fact or a project lesson, as one line of its file, with its
   source under it on one row as the R12 boards draw it: "Saved automatically"
   when Autopilot saved it, then "<agent> on <work item> · <time> · from
   <command>", then Remove when it can be removed. A line with no recorded
   source has no row. A removed one's Remove stays held until the next read
   drops it, so a second click can't send the removal again. It is held with
   aria-disabled rather than disabled, since a disabled button loses keyboard
   focus and doesn't get it back. */
function LearnedItem({ text, source, lesson = false, remove: removeOne, onRemoved }) {
  const { t } = useTranslation('library');
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);

  const remove = async (event) => {
    if (pending) return;
    const button = event.currentTarget;
    setPending(true);
    setFailed(false);
    try {
      await removeOne();
    } catch (error) {
      // A 404 says the line, or its whole file, is gone already, after a
      // change to the file this page never heard about: the same end as a
      // Remove. Any other failure keeps the line and asks for another try.
      if (error?.message !== '404') {
        setPending(false);
        setFailed(true);
        return;
      }
    }
    onRemoved(button);
  };

  return (
    <li className="memory-line">
      <span className="memory-line__text"><InlineCode text={text} /></span>
      {source && (
        <div className="memory-line__meta">
          {source.saved_by === 'automatically' && (
            <span className="memory-line__tag">{t('memory.repository.savedAutomatically')}</span>
          )}
          <span className="memory-line__source" title={learnedSourceText(t, source)}><LearnedSource source={source} /></span>
          {removeOne && (
            <button
              type="button"
              className="memory-line__remove"
              aria-label={t(lesson ? 'memory.repository.removeLessonLabel' : 'memory.repository.removeLabel', { text })}
              aria-disabled={pending || undefined}
              onClick={remove}
            >{t('memory.repository.remove')}</button>
          )}
        </div>
      )}
      {failed && <span role="alert" className="memory-line__error">
        {t(lesson ? 'memory.repository.removeLessonFailed' : 'memory.repository.removeFailed')}
      </span>}
    </li>
  );
}

/* Where a line came from: "<agent> on <work item>", or "Added outside
   Cowork", then the time and the command it ran. Only the lead truncates, so
   the time and the command stay in view; the title keeps the whole text. */
function learnedSourceParts(t, source) {
  const at = (source.at && dayAndTime(source.at)) || null;
  if (source.saved_by === 'outside') {
    return { lead: t('memory.repository.outside', { product: PRODUCT_NAME }), at, command: null };
  }
  const workItem = source.work_item_title ?? (source.work_item_id && shortWorkItemId(source.work_item_id));
  const lead = source.agent && workItem ? t('memory.repository.origin', { agent: source.agent, workItem })
    : source.agent ?? workItem ?? null;
  return { lead, at, command: source.command ?? null };
}

function learnedSourceText(t, source) {
  const { lead, at, command } = learnedSourceParts(t, source);
  return [lead, at, command && t('memory.repository.fromCommand', { command })].filter(Boolean).join(' · ');
}

function LearnedSource({ source }) {
  const { t } = useTranslation('library');
  const { lead, at, command } = learnedSourceParts(t, source);
  const rest = [at, command].some(Boolean);
  return (
    <>
      {lead && <span className="memory-line__lead">{lead}</span>}
      {rest && (
        <span className="memory-line__rest">
          {lead && ' · '}{at}{at && command && ' · '}
          {command && withTextSlot(t('memory.repository.fromCommand', { command: TEXT_SLOT }),
            <CodeChip>{command}</CodeChip>)}
        </span>
      )}
    </>
  );
}

function ConnectView({ data, setData, setStatus }) {
  const { t } = useTranslation('library');
  const [confirm, confirmModal] = useConfirm();
  const firstEngine = data.engines?.[0]?.engine || '';
  const initialEngine = (data.engines || []).find((item) => item.engine === firstEngine);
  const [engine, setEngine] = useState(firstEngine);
  const [authMethod, setAuthMethod] = useState(activeAuthMethod(initialEngine)?.name || '');
  const [name, setName] = useState('');
  const [credentialValues, setCredentialValues] = useState(credentialTemplate(initialEngine));
  const [validation, setValidation] = useState('');
  const [busy, setBusy] = useState(false);
  const [busyAction, setBusyAction] = useState('');

  const engineDef = (data.engines || []).find((item) => item.engine === engine);
  const fields = activeCredentialFields(engineDef, authMethod);
  const selectedAuth = activeAuthMethod(engineDef, authMethod);

  const setEngineAndTemplate = (value) => {
    setEngine(value);
    const selected = (data.engines || []).find((item) => item.engine === value);
    const nextAuth = activeAuthMethod(selected)?.name || '';
    setAuthMethod(nextAuth);
    setCredentialValues(credentialTemplate(selected));
    setValidation('');
    setStatus('');
  };

  const setAuthAndTemplate = (value) => {
    setAuthMethod(value);
    const method = activeAuthMethod(engineDef, value);
    setCredentialValues(Object.fromEntries((method?.fields || []).map((field) => [field.name, field.default || ''])));
    setValidation('');
    setStatus('');
  };

  const credentialsForSubmit = () => {
    const known = Object.fromEntries(fields.map((field) => [field.name, credentialValues[field.name] ?? '']));
    return known;
  };

  const updateCredential = (field, value) => {
    setCredentialValues((prev) => ({ ...prev, [field.name]: value }));
    setValidation('');
  };

  const validate = async () => {
    const credentials = credentialsForSubmit();
    try {
      setBusy(true);
      setBusyAction('check');
      const result = await validateDatasource({ engine, name, authMethod: authMethod || null, credentials });
      setValidation(result.message || t('legacyConnect.shapeChecked'));
      if (result.missingFields?.length) {
        setStatus(t('legacyConnect.missingFields', { fields: result.missingFields.join(', ') }));
      } else {
        setStatus(t('legacyConnect.fieldsPresent'));
      }
    } catch (err) {
      setValidation('');
      setStatus(err.message || t('legacyConnect.validateFailed'));
    } finally {
      setBusy(false);
      setBusyAction('');
    }
  };

  const save = async (e) => {
    e.preventDefault();
    setStatus('');
    const credentials = credentialsForSubmit();
    try {
      setBusy(true);
      setBusyAction('save');
      await validateDatasource({ engine, name, authMethod: authMethod || null, credentials });
      const saved = await saveDatasource({ engine, name, authMethod: authMethod || null, credentials });
      const latest = await fetchDatasources();
      setData(latest);
      setStatus(t('legacyConnect.saved', { name: saved.slug || `${engine}-${saved.name || name}` }));
      if (!name.trim() && saved.name) setName(saved.name);
    } catch (err) {
      setStatus(err.message || t('legacyConnect.saveFailed'));
    } finally {
      setBusy(false);
      setBusyAction('');
    }
  };

  const remove = async (conn) => {
    if (!(await confirm({
      title: t('legacyConnect.remove.title'),
      message: t('legacyConnect.remove.message', { name: `${conn.engine}/${conn.name}` }),
      confirmLabel: t('recipients.removeTooltip'),
      destructive: true,
    }))) return;
    try {
      await deleteDatasource(conn.engine, conn.name);
      const latest = await fetchDatasources();
      setData(latest);
      setStatus(t('legacyConnect.removed', { name: `${conn.engine}/${conn.name}` }));
      // Project files' Context card holds its own Google Drive file list —
      // see the matching dispatch in CustomizeView.handleDelete.
      window.dispatchEvent(new CustomEvent('anton:connections-changed'));
    } catch (err) {
      setStatus(err.message || t('legacyConnect.removeFailed'));
    }
  };

  return (
    <div className="util-publish p-[28px] grid grid-cols-[1fr_360px] gap-6">
      <div>
        <div className="text-[13px] font-[650] text-strong mb-[10px]">{t('legacyConnect.savedConnections')}</div>
        {(data.connections || []).length ? (data.connections || []).map((conn) => (
          <div key={`${conn.engine}-${conn.name}`} className="flex items-center gap-[10px] py-[10px] border-b border-t-0 border-x-0 border-solid border-[var(--border-0)] text-[13px]">
            <div className="flex-1">
              <strong className="text-strong">{conn.displayName || conn.engine}</strong> / {conn.name}
              <div className="text-[11.5px] text-[var(--frost-600)]">{conn.testAvailable ? t('legacyConnect.ready') : t('legacyConnect.savedInVault')}</div>
            </div>
            <Button variant="subtle" onClick={() => remove(conn)}>{t('recipients.removeTooltip')}</Button>
          </div>
        )) : <EmptyState size="sm" title={t('legacyConnect.empty')} />}
      </div>
      <form onSubmit={save} className="flex flex-col gap-[10px]">
        <Select
          ariaLabel={t('connections.sortEngine')}
          value={engine}
          onValueChange={setEngineAndTemplate}
          style={inputStyle}
          options={(data.engines || []).map((item) => ({ value: item.engine, label: item.displayName }))}
        />
        {(engineDef?.authMethods || []).length > 0 && (
          <Select
            ariaLabel={t('legacyConnect.authMethod')}
            value={selectedAuth?.name || ''}
            onValueChange={setAuthAndTemplate}
            style={inputStyle}
            options={(engineDef.authMethods || []).map((method) => ({ value: method.name, label: method.display }))}
          />
        )}
        <Input aria-label={t('legacyConnect.nameLabel')} value={name} onChange={(v) => setName(v)} placeholder={t('legacyConnect.namePlaceholder')} style={inputStyle} />
        {fields.length > 0 && (
          <div className="text-[11.5px] text-[var(--frost-600)]">
            {t('legacyConnect.required', { fields: fields.filter((field) => field.required).map((field) => field.name).join(', ') || t('legacyConnect.none') })}
          </div>
        )}
        {fields.length ? fields.map((field) => (
          <Field
            key={field.name}
            label={fieldLabel(field.name)}
            required={field.required}
            help={field.description || undefined}
          >
            {shouldUseTextarea(field) ? (
              <Textarea
                value={credentialValues[field.name] ?? ''}
                onChange={(v) => updateCredential(field, v)}
                rows={4}
                placeholder={field.description || field.default || ''}
                spellCheck={false}
                style={{ ...inputStyle, height: 'auto', padding: 10, fontFamily: 'var(--font-mono)', userSelect: 'text' }}
              />
            ) : (
              <Input
                value={credentialValues[field.name] ?? ''}
                onChange={(v) => updateCredential(field, v)}
                type={field.secret ? 'password' : 'text'}
                placeholder={field.description || field.default || ''}
                style={inputStyle}
              />
            )}
          </Field>
        )) : (
          <div className="p-3 border border-solid border-[var(--border-01)] rounded-card-row text-[var(--frost-600)] text-sm">
            {t('legacyConnect.noFields')}
          </div>
        )}
        {validation && <div className="text-[12px] text-[var(--frost-700)]">{validation}</div>}
        <Button variant="subtle" disabled={!engine.trim() || busy} onClick={validate}>
          {busyAction === 'check' ? t('legacyConnect.checking') : t('legacyConnect.checkFields')}
        </Button>
        <Button type="submit" variant="primary" disabled={!engine.trim() || busy}>
          {busyAction === 'save' ? t('legacyConnect.saving') : t('legacyConnect.saveConnection')}
        </Button>
      </form>
      {confirmModal}
    </div>
  );
}

function PublishView({ data, setData, setStatus, onRefreshArtifacts }) {
  const { t } = useTranslation('library');
  const publish = async (artifact) => {
    // This list may not say who a published artifact reaches.
    const knowsAccess = artifact.accessMode != null || artifact.accessProtected != null;
    const before = artifact.publishedUrl && !knowsAccess ? UNKNOWN_SHARE_SNAPSHOT : shareSnapshot(artifact);
    // A throw after the save answered (the list refresh) is not a failed save
    // request, so it must not be classified like one.
    let answered = false;
    try {
      setStatus(t('publish.sharing'));
      const result = await publishArtifact(artifact.path);
      answered = true;
      if (result.url) trackArtifactPublished(result.report_id || artifact.id || '', 'public');
      if (result.url) {
        reportAccessChanged(artifact, {
          entry: 'utilities',
          before,
          after: shareSnapshot({ ...result, publishedUrl: result.url }),
          reportId: publishedPageId(result),
        });
      }
      setStatus(result.url ? t('publish.sharedUrl', { url: result.url }) : t('publish.shared'));
      const latest = await fetchPublishable();
      setData(latest);
      onRefreshArtifacts?.();
    } catch (err) {
      reportAccessChangeFailed(artifact, { entry: 'utilities', ...(answered ? { reason: 'error', status: null } : publishFailure(err)) });
      setStatus(err.message || t('publish.failed'));
    }
  };

  const copyUrl = async (artifact) => {
    const ok = await copyText(artifact.publishedUrl);
    if (ok) reportLinkCopied(artifact, { entry: 'utilities' });
    setStatus(ok ? t('publish.copied') : t('publish.copyFailed'));
  };

  // A widget (ENG-4684) is input collected in the chat, not a deliverable:
  // nothing offers to share it, whatever list the server sends.
  const artifacts = (data.artifacts || []).filter((a) => !isWidgetArtifact(a));

  return (
    <div className="p-[28px] flex flex-col gap-[10px]">
      {!data.publishReady && (
        <Alert variant="warning">
          {t('publish.notReady')}
        </Alert>
      )}
      {artifacts.length ? artifacts.map((artifact) => (
        <div key={artifact.path} className="flex items-center gap-3 p-3 border border-solid border-[var(--border-01)] rounded-[9px]">
          <span className="text-[var(--primary-700)] inline-flex">{Ico.upload(14)}</span>
          <div className="flex-1 min-w-0">
            <div className="text-[13.5px] font-[650] text-strong">{artifact.title}</div>
            <div className="text-[11.5px] text-[var(--frost-600)] whitespace-nowrap overflow-hidden text-ellipsis">{artifact.path}</div>
            {artifact.publishedUrl && <div className="text-[12px] text-[var(--sage-700)] mt-1 select-text">{artifact.publishedUrl}</div>}
          </div>
          {artifact.publishedUrl && <Button variant="subtle" onClick={() => copyUrl(artifact)}>{t('publish.copyUrl')}</Button>}
          {artifact.publishedUrl && <Button variant="subtle" onClick={() => host.openExternal(artifact.publishedUrl)}>{t('publish.open')}</Button>}
          <Button variant="subtle" disabled={!data.publishReady} onClick={() => publish(artifact)}>{t('share.share')}</Button>
        </div>
      )) : <EmptyState size="sm" title={t('publish.empty')} />}
      {(data.history || []).length > 0 && (
        <div className="mt-[18px]">
          <div className="text-[13px] font-[650] text-strong mb-2">{t('publish.history')}</div>
          {(data.history || []).slice(0, 10).map((item) => (
            <div key={`${item.artifact}-${item.publishedAt}`} className="py-2 border-t border-x-0 border-b-0 border-solid border-[var(--border-0)] text-sm">
              <strong>{item.artifactName}</strong>
              {item.url && <span className="ml-2 text-[var(--sage-700)] select-text">{item.url}</span>}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

const inputStyle = {
  width: '100%',
  height: 34,
  border: '1px solid var(--border-01)',
  borderRadius: 7,
  padding: '0 10px',
  fontSize: 13,
  outline: 'none',
  background: 'var(--surface-0)',
  color: 'var(--ink)',
};

// Editor and viewer share the same fixed min-height + typography so
// flipping between read and edit doesn't shift the layout. `--ink`
// keeps the text readable in both light and dark themes (the bug
// before this change was relying on the browser default text color,
// which rendered black-on-dark in dark mode).
const memoryEditorClass = 'w-full min-h-[520px] border border-solid border-[var(--border-01)] rounded-[7px] p-3 font-mono text-sm leading-[1.55] outline-none bg-[var(--surface-0)] text-ink resize-y select-text';

// Container for the MarkdownContent renderer in view mode. Keeps the
// minHeight matched to the editor textarea so flipping between read
// and edit doesn't shift the layout. Body styling (font, line-height,
// colours) is left to MarkdownContent itself so headings, lists, and
// code fences render with the same chat-column rhythm.
const memoryViewerClass = 'min-h-[520px] px-[14px] py-3 border border-solid border-[var(--border-01)] rounded-[7px] bg-[var(--surface-0)] select-text overflow-y-auto';
