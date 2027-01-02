// Memories: what the agent has learned, one row per memory grouped by where it
// applies, then a page for the one opened. Laid out like Skills.
//
// The server decides who may change what. An action the caller can't take is
// left out, and the memory's page says why in a note.
//
// With the Factory, the page also lists what agents learned about each
// repository, marks the lessons Cowork saved in a Project's Lessons file, and
// carries the Keep or Revert card of each memory file changed outside Cowork,
// under the file's row and on its page.

import { useEffect, useRef, useState } from 'react';
import Ico from '../components/Icons';
import { Alert, Button } from '../components/ui';
import { useToastManager } from '../components/ui/Toast';
import {
  CollectionState, Fact, Facts, FilterRow, ListGroup, ListItem, ListNotice, Page, PageHeader, SearchInput,
  useCollectionShortcut,
} from '../components/collection';
import { ConfirmModal, useConfirm } from '../components/ConfirmModal';
import ContextFileModal from '../components/project/ContextFileModal';
import { RetryAlert } from '../components/LoadStatus';
import OverflowMenu from '../components/OverflowMenu';
import PromptBlock from '../components/PromptBlock';
import SharedResourceAttribution from '../components/SharedResourceAttribution';
import {
  deleteMemory, fetchMemory, fetchMemoryCapabilities, findMemoryEntry, labelCategory, resetMemory, saveMemory,
} from '../api';
import { memorySummary, scopeToApi, scopeToLabel } from '../lib/memoryTransform';
import { projectLabel, projectLabelByName } from '../lib/projectLabel';
import { canUseSharedResource } from '../lib/sharedResourceAccess';
import { fetchRepositoryMemory } from '../lib/repositoryMemory';
import { MemoryChangeCard } from '../factory/asks/MemoryChangeCard';
import { repositoryName } from '../factory/asks/repositoryName';
import { askProjectionKey } from '../factory/asks/types';
import { isOpenSlotChange } from '../factory/inbox/inboxModel';
import { useFactoryAccount } from '../factory/account/useFactoryAccount';
import { ProjectLessonsFile, RepositoryFacts } from './MemoryLines';
import { productName } from '../../lib/deploymentBrand';
import { STOCK_SHORT_NAME } from '../../../shared/product-name';
import { useTranslation } from '../../lib/i18n';

// A deployment's brand names the product on the pages where memory is a
// person's own, so the copy below reads it instead of saying Cowork.
const PRODUCT_NAME = productName(STOCK_SHORT_NAME);
// A list that fits on one screen has nothing to search for.
const SEARCH_FROM = 9;

// A slot listed only for its pending outside edit has no file to act on.
const canEdit = (memory) => !memory.pendingOnly && memory.scope !== 'Deployment' && canUseSharedResource(memory, 'canEdit');
const canDelete = (memory) => !memory.pendingOnly && memory.scope !== 'Deployment' && canUseSharedResource(memory, 'canDelete');
const slotOf = (memory) => ({
  scope: memory.scope,
  category: memory.category,
  projectId: memory.scope === 'Project' ? memory.projectId : null,
});

/* A project tier's display name. An ordinary legacy row can carry a known
   slug while projects load. When the row has an ID, only a project with that
   ID may supply a display label. */
function projectNameOf(memory, projects) {
  if (memory.scope !== 'Project') return null;
  const candidates = memory.projectId ? projects.filter((row) => row.id === memory.projectId) : projects;
  return (memory.projectId && projectLabel(candidates[0])) || projectLabelByName(candidates, memory.projectName);
}

/* A project tier whose project the caller can't see, such as another
   person's project on a deployment that shares memory, has no name to show. */
function scopeName(memory, projects, t) {
  if (memory.scope === 'Global') return t('memory.scope.global');
  if (memory.scope === 'Deployment') return t('memory.scope.deployment');
  return projectNameOf(memory, projects) || t('memory.scope.projectMemory');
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
  const result = sections.map((section) => ({ ...section, files: [...(section.files || [])] }));
  for (const ask of changes) {
    const { slot, scope } = ask.memory_change;
    // A repository's facts have their own group, which shows its outside edits.
    if (scope === 'repository') continue;
    const projectId = scope === 'project' ? ask.project_id : null;
    const scopeLabel = scopeToLabel(scope);
    let section = result.find((row) => row.scope === scopeLabel && (row.projectId ?? null) === projectId);
    if (section?.files.some((file) => file.category === slot)) continue;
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

/* The keys of the repositories with an open change outside Cowork, in the
   order their changes come. */
function repositoryChangeKeys(changes) {
  return [...new Set(changes.filter((ask) => ask.memory_change.scope === 'repository')
    .map((ask) => ask.memory_change.repo).filter(Boolean))];
}

/* A repository edited outside Cowork stays reachable here until its card is
   answered, even when the listing no longer holds its facts file. A read that
   started with its change open and leaves it out says it has no facts. Until
   such a read settles, its facts are null, so the page claims neither a count
   nor "No facts yet." for it. */
function withChangedRepositories(repositories, changes, factsReadFor) {
  const listed = new Set(repositories.map((repository) => repository.key));
  return [...repositories, ...repositoryChangeKeys(changes).filter((key) => !listed.has(key)).map((key) => ({
    key, name: key.split('/').pop(), version: null, facts: factsReadFor?.has(key) ? [] : null, unreadable: false,
  }))];
}

/* What a repository's row previews: its facts, or why there are none. Unread
   facts preview nothing. */
function repositorySummary(repository, t) {
  if (repository.unreadable) return t('memory.repository.unreadable', { product: PRODUCT_NAME });
  if (!repository.facts) return null;
  if (repository.facts.length === 0) return t('memory.repository.noFacts');
  return memorySummary(repository.facts.map((fact) => fact.text).join(' '));
}

/* Why a memory can't be edited. One that is the person's own but only
   deletable is memory their agent saves on its own: the server lets nobody
   hand-write it there. */
function readOnlyNote(memory, t) {
  if (memory.scope === 'Deployment') return t('memory.readOnly.deployment');
  if (canDelete(memory)) return t('memory.readOnly.ownAuto', { product: PRODUCT_NAME });
  return t('memory.readOnly.shared');
}

function NothingRemembered() {
  const { t } = useTranslation('library');
  return (
    <Alert variant="info" title={t('memory.emptyHelp.title')}>
      <p className="m-0">{t('memory.emptyHelp.body', { product: PRODUCT_NAME })}</p>
      <ul className="my-2 pl-5">
        <li>{t('memory.emptyHelp.profile')}</li>
        <li>{t('memory.emptyHelp.rules')}</li>
        <li>{t('memory.emptyHelp.lessons')}</li>
      </ul>
      <p className="m-0">{t('memory.emptyHelp.howTo', { product: PRODUCT_NAME })}</p>
    </Alert>
  );
}

export default function MemoriesView({ projects = [], factoryInbox }) {
  const { t } = useTranslation('library');
  const { t: tShell } = useTranslation('shell');
  const toastManager = useToastManager();
  const toast = (title, type = 'success') => toastManager.add({ title, type });
  const [confirm, confirmModal] = useConfirm();
  const [sections, setSections] = useState(null);
  const [loadError, setLoadError] = useState('');
  const [selectedPath, setSelectedPath] = useState(null);
  // A repository's Facts row, opened in place of a memory: its key.
  const [repositoryKey, setRepositoryKey] = useState(null);
  const [editing, setEditing] = useState(null);
  const [search, setSearch] = useState('');
  const searchRef = useRef(null);
  useCollectionShortcut(searchRef);
  const [canReset, setCanReset] = useState(false);
  const [resetOpen, setResetOpen] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [resetError, setResetError] = useState('');

  // A standard is no memory slot, so its outside edit stays out of Memories.
  const changes = (factoryInbox?.asks ?? []).filter(isOpenSlotChange)
    .filter((ask) => ask.storeEpoch === factoryInbox.load.snapshot?.epoch);
  // The Factory stays offered after a sign-out. Desktop main decides whether
  // Factory has an account, and while it names none the repository facts
  // read sends nothing and the page takes it as nobody signed in
  // (fetchRepositoryMemory).
  const hasFactoryMemory = Boolean(factoryInbox);
  // Memory changes on disk without a new memory change ask too: a card's Save
  // or Undo moves the card into or out of the snapshot's recent saves, and an
  // Autopilot save sends factory-state-changed, which fileRead counts. Either
  // reads the listing again, and a new listing reads the repository facts.
  const revision = JSON.stringify([hasFactoryMemory ? factoryInbox.load.snapshot?.epoch : null,
    changes.map((ask) => [ask.ask_id, ask.memory_change.external_version_id]).sort(),
    hasFactoryMemory ? factoryInbox.load.fileRead ?? 0 : null,
    hasFactoryMemory ? (factoryInbox.load.snapshot?.recent_rule_saves ?? []).map((card) => card.ask_id).sort() : null]);
  // The revision the shown listing was read at. Save waits for a listing read
  // at the current one.
  const [listedRevision, setListedRevision] = useState(null);
  // Each read after the first, from Retry or after a change made here, asks
  // the server afresh.
  const [reads, setReads] = useState(0);
  const reload = () => setReads((n) => n + 1);

  useEffect(() => {
    let cancelled = false;
    // The reset is offered only where the server carries it out. A failed
    // check leaves it hidden: the page itself still works.
    fetchMemoryCapabilities()
      .then((capabilities) => { if (!cancelled) setCanReset(capabilities.canReset); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, []);

  // Read again whenever the Factory reports a memory change, fresh from the
  // server since the change is on disk already. A newer read drops the
  // answer of an older one.
  useEffect(() => {
    let current = true;
    fetchMemory(undefined, hasFactoryMemory || reads > 0 ? { forceFresh: true } : undefined)
      .then((data) => {
        if (!current) return;
        setSections(data?.sections || []);
        setLoadError('');
        setListedRevision(revision);
      })
      .catch((err) => {
        if (current) setLoadError(err?.name === 'AbortError' ? t('memory.listingTimedOut') : err.message);
      });
    return () => { current = false; };
  }, [revision, reads, hasFactoryMemory, t]);

  // While the listing fails, a slot with a pending change is still listed, so
  // its card can be answered.
  const listing = sections ?? (loadError && changes.length > 0 ? [] : null);
  const memorySections = listing && includePendingSlots(listing, changes);

  // What agents learned about each repository, and the sources of the lessons
  // Cowork saved in each project, from the Factory's store. Without the
  // Factory, as in the web build, the page has no repositories and no failed
  // read.
  const factoryAccount = useFactoryAccount();
  const [repositories, setRepositories] = useState([]);
  const [projectLessons, setProjectLessons] = useState([]);
  const [repositoriesFailed, setRepositoriesFailed] = useState(false);
  const [repositoryReads, setRepositoryReads] = useState(0);
  // The repositories changed outside Cowork whose facts the latest settled
  // read covered: those whose change was open when it started. Null while the
  // facts are unread: before the first read settles, while the sidecar has
  // nobody signed in, and after a failed read.
  const [factsReadFor, setFactsReadFor] = useState(null);
  const knownRepositories = withChangedRepositories(hasFactoryMemory ? repositories : [], changes, factsReadFor);
  const repositoryKeys = knownRepositories.map((repository) => repository.key);
  const listedRepositories = knownRepositories.map((repository) => ({
    ...repository, label: t('memory.scope.repository', { name: repositoryName(repository.key, repositoryKeys) }),
  }));
  // A change to a repository the last read didn't cover reads the facts again.
  const changedKeys = repositoryChangeKeys(changes).sort().join('\n');

  // Read the facts once the page draws, and again whenever the memory listing
  // is read, which the revision does after a card's Save or Undo and after an
  // Autopilot save, and whenever a repository's change outside Cowork opens or
  // closes.
  const listingShown = memorySections !== null;
  useEffect(() => {
    if (!hasFactoryMemory || !listingShown) return undefined;
    const controller = new AbortController();
    const covered = new Set(changedKeys ? changedKeys.split('\n') : []);
    fetchRepositoryMemory(controller.signal, factoryAccount)
      .then((read) => {
        if (controller.signal.aborted) return;
        // With Factory signed out, the facts are unread, which is no
        // failure: the page draws no repository and no lesson's source from
        // the read, and no alert.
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
  }, [sections, listingShown, repositoryReads, hasFactoryMemory, changedKeys, factoryAccount]);

  const selectedRepository = listedRepositories.find((repository) => repository.key === repositoryKey) ?? null;
  const selected = selectedRepository ? null : findMemoryEntry(memorySections, selectedPath);
  const inNamedProject = !!(selected && projectNameOf(selected, projects));
  const total = (memorySections || []).reduce((count, section) => count + section.files.length, 0)
    + listedRepositories.length;
  const searchable = total >= SEARCH_FROM;
  // A list that shrank past the search box is no longer filtered by it.
  const query = searchable ? search.trim().toLowerCase() : '';
  const shown = (memorySections || [])
    .map((section) => {
      const name = scopeName(section, projects, t);
      return {
        ...section,
        name,
        files: section.files.filter((file) => (
          `${name}\n${labelCategory(file.category)}\n${file.content || ''}`.toLowerCase().includes(query)
        )),
      };
    })
    .filter((section) => section.files.length > 0);
  const shownRepositories = listedRepositories
    .filter((repository) => [repository.label, t('memory.repository.facts'), ...(repository.facts ?? []).map((fact) => fact.text)]
      .join('\n').toLowerCase().includes(query));

  // The Lessons file whose last lesson with a source was just removed. The
  // read after the Remove drops the project's row, so the file draws as
  // Markdown, and the list that held focus goes: the viewer that takes its
  // place takes focus when it mounts.
  const [focusViewerOf, setFocusViewerOf] = useState(null);

  const openMemory = (path) => {
    setFocusViewerOf(null);
    setRepositoryKey(null);
    setSelectedPath(path);
  };
  const openRepository = (key) => {
    setSelectedPath(null);
    setRepositoryKey(key);
  };
  const backToList = () => {
    setSelectedPath(null);
    setRepositoryKey(null);
  };

  /* The Keep or Revert card of each outside edit: under the changed file's
     row in the list, and above the file on its page. */
  const changeCards = (asks) => asks.map((ask) => (
    <MemoryChangeCard key={JSON.stringify([ask.storeEpoch, askProjectionKey(ask)])} ask={ask}
      onAnswer={factoryInbox.answer} refresh={factoryInbox.load.retry} repositoryKeys={repositoryKeys} />
  ));
  const slotChanges = (memory) => changes.filter((ask) => matchesChangedSlot(ask, memory));
  const repositoryChanges = (key) => changes.filter((ask) => ask.memory_change.scope === 'repository'
    && ask.memory_change.repo === key);

  const focusViewerWhenShown = (node) => {
    if (!node || !selected || focusViewerOf !== selected.path) return;
    setFocusViewerOf(null);
    node.focus();
  };
  // A Project's Lessons file draws as its lines only where the facts read
  // lists the project, with the sources of the lessons Cowork saved there.
  // Anywhere else, as in the web build, it draws as Markdown, as every other
  // memory does.
  const lessonsProject = hasFactoryMemory && selected?.scope === 'Project' && selected.category === 'lessons'
    ? projectLessons.find((row) => row.project_id === selected.projectId) : undefined;

  // The editor writes the file it opened on, as the latest listing holds it.
  const editTarget = editing && findMemoryEntry(sections, editing.path);

  const remove = async (memory) => {
    const name = labelCategory(memory.category);
    if (!(await confirm({
      title: t('memory.delete.title', { name }),
      message: t('memory.delete.message'),
      confirmLabel: t('memory.delete.confirm'),
      destructive: true,
    }))) return;
    try {
      await deleteMemory(slotOf(memory));
      backToList();
      toast(t('memory.deleted', { name }));
      reload();
    } catch (err) {
      toast(err.message || t('memory.deleteFailed'), 'danger');
    }
  };

  const reset = async () => {
    setResetting(true);
    setResetError('');
    try {
      await resetMemory();
      setResetOpen(false);
      toast(t('memory.resetDone'));
      reload();
    } catch (err) {
      setResetError(err.message || t('memory.resetFailed'));
    } finally {
      setResetting(false);
    }
  };

  const deleteItem = (memory) => ({
    id: 'delete', label: t('memory.delete.confirm'), icon: Ico.trash(14), danger: true, onClick: () => remove(memory),
  });
  const rowMenu = (memory) => {
    const items = [
      ...(canEdit(memory) ? [{ id: 'edit', label: t('skills.menu.edit'), icon: Ico.edit(14), onClick: () => setEditing(memory) }] : []),
      ...(canDelete(memory) ? [deleteItem(memory)] : []),
    ];
    return items.length > 0 && (
      <OverflowMenu label={t('skills.moreActionsFor', { name: labelCategory(memory.category) })} items={items} />
    );
  };

  const loadFailed = loadError && (
    <RetryAlert message={loadError} onRetry={reload} className="mb-4" />
  );
  const repositoriesFailedAlert = hasFactoryMemory && repositoriesFailed && (
    <RetryAlert message={t('memory.repository.loadFailed')} onRetry={() => setRepositoryReads((n) => n + 1)} className="mb-4" />
  );

  return (
    <>
      {/* Keyed by page, so a memory opens at its top. */}
      <Page key={selected?.path || (selectedRepository && `repository:${selectedRepository.key}`) || 'list'}>
        {selectedRepository ? (
          <>
            <PageHeader
              crumbs={[{ label: t('memory.title'), onClick: backToList }]}
              title={t('memory.repository.facts')}
              subtitle={(
                <Facts label={t('skillDetail.details')}>
                  <Fact><span title={selectedRepository.key}>{selectedRepository.label}</span></Fact>
                </Facts>
              )}
            />
            {repositoriesFailedAlert}
            <div className="flex flex-col gap-6 max-sm:gap-4">
              {changeCards(repositoryChanges(selectedRepository.key))}
              <RepositoryFacts
                key={selectedRepository.key}
                repository={selectedRepository}
                name={repositoryName(selectedRepository.key, repositoryKeys)}
                onRead={() => setRepositoryReads((n) => n + 1)}
              />
            </div>
          </>
        ) : selected ? (
          <>
            <PageHeader
              crumbs={[{ label: t('memory.title'), onClick: backToList }]}
              title={labelCategory(selected.category)}
              subtitle={(
                <Facts label={t('skillDetail.details')}>
                  <Fact label={inNamedProject ? t('skillDetail.project') : undefined}>
                    {scopeName(selected, projects, t)}
                  </Fact>
                </Facts>
              )}
              actions={(
                <>
                  {canEdit(selected) && <Button onClick={() => setEditing(selected)}>{t('skills.menu.edit')}</Button>}
                  {canDelete(selected) && <OverflowMenu icon={Ico.moreVert(16)} size="md" triggerClassName="-mr-2" items={[deleteItem(selected)]} />}
                </>
              )}
            />
            {loadFailed}
            <div className="flex flex-col gap-6 max-sm:gap-4">
              {changeCards(slotChanges(selected))}
              {!selected.pendingOnly && (
                <>
                  <div className="flex flex-col gap-2 empty:hidden">
                    <SharedResourceAttribution resource={selected} />
                    {!canEdit(selected) && <p className="m-0 text-sm text-ink-3" role="note">{readOnlyNote(selected, t)}</p>}
                  </div>
                  {lessonsProject ? (
                    /* Keyed by the file, so a line's failed Remove stays with
                       its own project's file. */
                    <ProjectLessonsFile
                      key={selected.path}
                      markdown={selected.content || selected.preview || ''}
                      project={lessonsProject}
                      canRemove={canUseSharedResource(selected, 'canEdit')}
                      onRemoved={(last) => {
                        if (last) setFocusViewerOf(selected.path);
                        setRepositoryReads((n) => n + 1);
                        reload();
                      }}
                    />
                  ) : (
                    <div ref={focusViewerWhenShown} tabIndex={-1} className="outline-none">
                      <PromptBlock title={t('memory.content')} text={selected.content} empty={t('memory.nothingSaved')} />
                    </div>
                  )}
                </>
              )}
            </div>
          </>
        ) : (
          <>
            <PageHeader
              title={t('memory.title')}
              actions={canReset ? (
                <OverflowMenu
                  icon={Ico.moreVert(16)}
                  size="md"
                  triggerClassName="-mr-2"
                  items={[{
                    id: 'reset', label: t('memory.reset.confirm'), icon: Ico.trash(14), danger: true,
                    onClick: () => { setResetError(''); setResetOpen(true); },
                  }]}
                />
              ) : null}
            />
            {searchable && (
              <FilterRow
                search={<SearchInput inputRef={searchRef} value={search} onChange={setSearch} placeholder={t('memory.searchPlaceholder')} />}
              />
            )}
            {loadFailed}
            {repositoriesFailedAlert}
            {memorySections && total === 0 && <NothingRemembered />}
            {(total > 0 || (!memorySections && !loadError)) && (
              <CollectionState
                loading={!memorySections}
                total={total}
                shown={shown.length + shownRepositories.length}
                query={search}
                onClear={() => setSearch('')}
                skeleton="group"
                skeletonCount={3}
                empty={{}}
              >
                <div className="flex flex-col gap-6">
                  {shown.map((section) => (
                    <ListGroup key={section.files[0].path} title={<h2>{section.name}</h2>}>
                      {section.files.flatMap((memory) => {
                        const asks = slotChanges(memory);
                        return [
                          <ListItem
                            key={memory.path}
                            leading={Ico.doc(16)}
                            title={labelCategory(memory.category)}
                            description={memorySummary(memory.content) || t('memory.nothingSaved')}
                            onActivate={() => openMemory(memory.path)}
                            actions={rowMenu(memory)}
                          />,
                          ...(asks.length > 0
                            ? [<ListNotice key={`${memory.path}:changes`} className="flex flex-col gap-3">{changeCards(asks)}</ListNotice>]
                            : []),
                        ];
                      })}
                    </ListGroup>
                  ))}
                  {shownRepositories.map((repository) => {
                    const asks = repositoryChanges(repository.key);
                    return (
                      <ListGroup
                        key={repository.key}
                        title={<h2 title={repository.key}>{repository.label}</h2>}
                        meta={repository.facts && !repository.unreadable
                          && <span className="tabular-nums">{repository.facts.length}</span>}
                      >
                        <ListItem
                          leading={Ico.doc(16)}
                          title={t('memory.repository.facts')}
                          description={repositorySummary(repository, t)}
                          onActivate={() => openRepository(repository.key)}
                        />
                        {asks.length > 0 && <ListNotice className="flex flex-col gap-3">{changeCards(asks)}</ListNotice>}
                      </ListGroup>
                    );
                  })}
                </div>
              </CollectionState>
            )}
          </>
        )}
      </Page>
      <ContextFileModal
        open={!!editing}
        startInEditMode
        title={editing ? labelCategory(editing.category) : ''}
        subtitle={editing ? scopeName(editing, projects, t) : ''}
        initialContent={editing?.content || ''}
        currentContent={editTarget ? (editTarget.content ?? editTarget.preview ?? '') : undefined}
        changedNotice={(current, markReviewed) => (
          <Alert variant="warning" className="shrink-0">
            {t('memory.draftChanged')}
            <pre className="max-h-48 overflow-auto whitespace-pre-wrap">{current}</pre>
            <Button size="sm" onClick={markReviewed}>{t('memory.reviewed')}</Button>
          </Alert>
        )}
        saveDisabled={!editTarget || listedRevision !== revision}
        placeholder={tShell('rail.context.memoryPlaceholder')}
        saver={async (content, base) => {
          // With the Factory, a decision or an agent can rewrite the file at
          // any moment, so Save reads it first and writes only over the text
          // the draft started from.
          if (factoryInbox) {
            const latest = await fetchMemory(undefined, { forceFresh: true });
            setSections(latest?.sections || []);
            setListedRevision(revision);
            const target = findMemoryEntry(latest?.sections, editing.path);
            if (!target || !canEdit(target)) throw new Error(t('memory.noEditPermission'));
            if ((target.content ?? target.preview ?? '') !== base) throw new Error(t('memory.draftChanged'));
          }
          await saveMemory({ ...slotOf(editing), content });
        }}
        remover={null}
        onChanged={() => {
          toast(t('memory.saved', { name: labelCategory(editing.category) }));
          setEditing(null);
          reload();
        }}
        onClose={() => setEditing(null)}
      />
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
