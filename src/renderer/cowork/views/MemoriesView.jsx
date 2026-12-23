// Memories: what the agent has learned, one row per memory grouped by where it
// applies, then a page for the one opened. Laid out like Skills.
//
// The server decides who may change what. An action the caller can't take is
// left out, and the memory's page says why in a note.

import { useEffect, useMemo, useRef, useState } from 'react';
import Ico from '../components/Icons';
import { Alert, Button } from '../components/ui';
import { useToastManager } from '../components/ui/Toast';
import {
  CollectionState, Fact, Facts, FilterRow, ListGroup, ListItem, PageHeader, SearchInput, useCollectionShortcut,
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
import { memorySummary } from '../lib/memoryTransform';
import { projectLabelByName } from '../lib/projectLabel';
import { canUseSharedResource } from '../lib/sharedResourceAccess';
import { productName } from '../../lib/deploymentBrand';
import { STOCK_SHORT_NAME } from '../../../shared/product-name';
import { useTranslation } from '../../lib/i18n';

// A deployment's brand names the product on the pages where memory is a
// person's own, so the copy below reads it instead of saying Cowork.
const PRODUCT_NAME = productName(STOCK_SHORT_NAME);
const PAGE = 'mx-8 max-sm:mx-3.5';
// A list that fits on one screen has nothing to search for.
const SEARCH_FROM = 9;

const canEdit = (memory) => memory.scope !== 'Deployment' && canUseSharedResource(memory, 'canEdit');
const canDelete = (memory) => memory.scope !== 'Deployment' && canUseSharedResource(memory, 'canDelete');
const slotOf = (memory) => ({
  scope: memory.scope,
  category: memory.category,
  projectId: memory.scope === 'Project' ? memory.projectId : null,
});

/* A project tier whose project the caller can't see, such as another
   person's project on a deployment that shares memory, has no name to show. */
function scopeName(memory, projects, t) {
  if (memory.scope === 'Global') return t('memory.scope.global');
  if (memory.scope === 'Deployment') return t('memory.scope.deployment');
  return projectLabelByName(projects, memory.projectName) || t('memory.scope.projectMemory');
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
    <Alert variant="info" title={t('memory.emptyHelp.title')} className={PAGE}>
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

export default function MemoriesView({ projects = [] }) {
  const { t } = useTranslation('library');
  const { t: tShell } = useTranslation('shell');
  const toastManager = useToastManager();
  const toast = (title, type = 'success') => toastManager.add({ title, type });
  const [confirm, confirmModal] = useConfirm();
  const [sections, setSections] = useState(null);
  const [loadError, setLoadError] = useState('');
  const [selectedPath, setSelectedPath] = useState(null);
  const [editing, setEditing] = useState(null);
  const [search, setSearch] = useState('');
  const searchRef = useRef(null);
  useCollectionShortcut(searchRef);
  const [canReset, setCanReset] = useState(false);
  const [resetOpen, setResetOpen] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [resetError, setResetError] = useState('');

  const load = (options) => fetchMemory(undefined, options)
    .then((data) => { setSections(data?.sections || []); setLoadError(''); })
    .catch((err) => setLoadError(err.message));

  useEffect(() => {
    let cancelled = false;
    load();
    // The reset is offered only where the server carries it out. A failed
    // check leaves it hidden: the page itself still works.
    fetchMemoryCapabilities()
      .then((capabilities) => { if (!cancelled) setCanReset(capabilities.canReset); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, []);

  const selected = findMemoryEntry(sections, selectedPath);
  const inNamedProject = selected?.scope === 'Project' && !!selected.projectName;
  const total = (sections || []).reduce((count, section) => count + section.files.length, 0);
  const searchable = total >= SEARCH_FROM;
  const shown = useMemo(() => {
    // A list that shrank past the search box is no longer filtered by it.
    const query = searchable ? search.trim().toLowerCase() : '';
    return (sections || [])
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
  }, [sections, search, searchable, projects, t]);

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
      setSelectedPath(null);
      toast(t('memory.deleted', { name }));
      await load({ forceFresh: true });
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
      await load({ forceFresh: true });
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
    <RetryAlert message={loadError} onRetry={() => load({ forceFresh: true })} className={`${PAGE} mb-4`} />
  );

  return (
    <>
      {/* Keyed by page, so a memory opens at its top. */}
      <div key={selected?.path || 'list'} className="scroll-clean titlebar-fade titlebar-fade--page flex-1 overflow-y-auto pb-10">
        {selected ? (
          <>
            <PageHeader
              crumbs={[{ label: t('memory.title'), onClick: () => setSelectedPath(null) }]}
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
            <div className={`${PAGE} flex flex-col gap-6 max-sm:gap-4`}>
              <div className="flex flex-col gap-2 empty:hidden">
                <SharedResourceAttribution resource={selected} />
                {!canEdit(selected) && <p className="m-0 text-sm text-ink-3" role="note">{readOnlyNote(selected, t)}</p>}
              </div>
              <PromptBlock title={t('memory.content')} text={selected.content} empty={t('memory.nothingSaved')} />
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
            {sections && total === 0 && <NothingRemembered />}
            {(total > 0 || (!sections && !loadError)) && (
              <CollectionState
                loading={!sections}
                total={total}
                shown={shown.length}
                query={search}
                onClear={() => setSearch('')}
                skeleton="group"
                skeletonCount={3}
                skeletonClassName={PAGE}
                empty={{ className: PAGE }}
              >
                <div className={`${PAGE} flex flex-col gap-6`}>
                  {shown.map((section) => (
                    <ListGroup key={section.files[0].path} title={<h2>{section.name}</h2>}>
                      {section.files.map((memory) => (
                        <ListItem
                          key={memory.path}
                          leading={Ico.doc(16)}
                          title={labelCategory(memory.category)}
                          description={memorySummary(memory.content) || t('memory.nothingSaved')}
                          onActivate={() => setSelectedPath(memory.path)}
                          actions={rowMenu(memory)}
                        />
                      ))}
                    </ListGroup>
                  ))}
                </div>
              </CollectionState>
            )}
          </>
        )}
      </div>
      <ContextFileModal
        open={!!editing}
        startInEditMode
        title={editing ? labelCategory(editing.category) : ''}
        subtitle={editing ? scopeName(editing, projects, t) : ''}
        initialContent={editing?.content || ''}
        placeholder={tShell('rail.context.memoryPlaceholder')}
        saver={async (content) => { await saveMemory({ ...slotOf(editing), content }); }}
        remover={null}
        onChanged={() => {
          toast(t('memory.saved', { name: labelCategory(editing.category) }));
          setEditing(null);
          load({ forceFresh: true });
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
