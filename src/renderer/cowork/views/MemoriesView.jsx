// Memories: what the agent has learned, one row per memory, grouped by where it
// applies and edited in a modal. The server keeps a file per kind (profile,
// rules, lessons) and saves whole files; lib/memoryEntries splits them into rows.
//
// The server decides who may change what. An action the caller can't take is
// left out, and a note under the group says why.

import { useEffect, useMemo, useRef, useState } from 'react';
import Ico from '../components/Icons';
import { Alert, Button, Textarea } from '../components/ui';
import { Modal, ModalBody, ModalFooter, ModalHeader } from '../components/ui/Modal';
import { useToastManager } from '../components/ui/Toast';
import {
  CollectionState, FilterChips, FilterMenu, FilterRow, ListGroup, ListItem, PageHeader, SearchInput, useCollectionShortcut,
} from '../components/collection';
import { ConfirmModal, useConfirm } from '../components/ConfirmModal';
import { useFitTextarea } from '../components/chat/useFitTextarea';
import { RetryAlert } from '../components/LoadStatus';
import OverflowMenu from '../components/OverflowMenu';
import SharedResourceAttribution from '../components/SharedResourceAttribution';
import {
  deleteMemory, fetchMemory, fetchMemoryCapabilities, findMemoryEntry, labelCategory, resetMemory, saveMemory,
} from '../api';
import { localDate } from '../lib/formatTime';
import { memoryEntries, plainMemory, replaceMemoryEntry } from '../lib/memoryEntries';
import { projectLabelByName } from '../lib/projectLabel';
import { canUseSharedResource, sharedResourceAttribution } from '../lib/sharedResourceAccess';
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

// A kind the page doesn't know, from a newer server, goes by its own name.
const KINDS = ['profile', 'rules', 'lessons'];
const kindName = (category, t) => (KINDS.includes(category) ? t(`memory.kind.${category}`) : labelCategory(category));
const kindsName = (category, t) => (KINDS.includes(category) ? t(`memory.kinds.${category}`) : labelCategory(category));

/* The agent notes a day, not a time, so it is read as local midnight. */
function learnedDay(day) {
  if (!day) return null;
  const thisYear = day.startsWith(String(new Date().getFullYear()));
  return localDate(`${day}T00:00`, { month: 'short', day: 'numeric', ...(thisYear ? {} : { year: 'numeric' }) });
}

/* A rule under "Never" may not say so itself: "Send an email without asking". */
const needsNever = (entry) => entry.heading === 'never' && !/^(never|don['’]t|do not|avoid|no)\b/i.test(entry.text);

/* Its own component because a modal draws its body after the modal mounts, and
   the box is measured when it appears. */
function MemoryTextarea({ boxRef, ...props }) {
  useFitTextarea(boxRef, props.value);
  return <Textarea ref={boxRef} className="resize-none" {...props} />;
}

function EditMemoryModal({ row, onSave, onClose }) {
  const { t } = useTranslation('library');
  const { t: tShell } = useTranslation('shell');
  const [text, setText] = useState(row.text);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const ref = useRef(null);

  const changed = text.trim() !== row.text;
  const ready = changed && !!text.trim() && !busy;
  const save = async () => {
    if (!ready) return;
    setBusy(true);
    setError('');
    try {
      await onSave(text);
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  };
  // A memory is one line, so Enter saves; one that already spans lines keeps it.
  const onKeyDown = (e) => {
    if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing || row.text.includes('\n')) return;
    e.preventDefault();
    save();
  };

  return (
    <Modal
      open onClose={onClose} size="sm" labelledBy="edit-memory-title" initialFocus={ref}
      dismissible={!busy} closeOnBackdrop={!changed}
    >
      <ModalHeader
        id="edit-memory-title" title={t('memory.edit')} onClose={onClose}
        subtitle={`${row.groupName} · ${kindName(row.file.category, t)}`}
      />
      <ModalBody>
        <div className="grid gap-2">
          {needsNever(row) && <span className="text-sm text-ink-3">{t('memory.never')}</span>}
          <MemoryTextarea
            boxRef={ref} value={text} onChange={setText} onKeyDown={onKeyDown} readOnly={busy}
            aria-label={t('memory.content')}
          />
          {error && <Alert variant="danger">{error}</Alert>}
        </div>
      </ModalBody>
      <ModalFooter cancel={<Button variant="subtle" onClick={onClose} disabled={busy}>{tShell('common.cancel')}</Button>}>
        <Button variant="primary" onClick={save} disabled={!ready}>
          {busy ? t('skillCard.saving') : t('skillModal.save')}
        </Button>
      </ModalFooter>
    </Modal>
  );
}

/* What a row can't say: who wrote a shared file, and why one can't be edited. */
function GroupNotes({ files }) {
  const { t } = useTranslation('library');
  const fixed = files.filter((file) => !canEdit(file));
  const reasons = [...new Set(fixed.map((file) => readOnlyNote(file, t)))];
  const named = (kinds, note) => t('memory.noteFor', { kinds: kinds.map((f) => kindsName(f.category, t)).join(', '), note });
  return (
    <div className="flex flex-col gap-1 pt-2 text-sm text-ink-3 empty:hidden">
      {reasons.map((reason) => {
        const about = fixed.filter((file) => readOnlyNote(file, t) === reason);
        return (
          <p key={reason} className="m-0" role="note">
            {about.length === files.length ? reason : named(about, reason)}
          </p>
        );
      })}
      {files.filter(sharedResourceAttribution).map((file) => (
        <div key={file.path} className="flex flex-wrap items-baseline gap-x-2">
          {files.length > 1 && <span>{kindsName(file.category, t)}</span>}
          <SharedResourceAttribution resource={file} leadingSeparator={files.length > 1} />
        </div>
      ))}
    </div>
  );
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
  const toastManager = useToastManager();
  const toast = (title, type = 'success') => toastManager.add({ title, type });
  const [confirm, confirmModal] = useConfirm();
  const [sections, setSections] = useState(null);
  const [loadError, setLoadError] = useState('');
  const [editing, setEditing] = useState(null);
  const [search, setSearch] = useState('');
  const [kind, setKind] = useState('all');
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

  const groups = useMemo(() => (sections || []).map((section) => ({
    key: section.files[0]?.path,
    name: scopeName(section, projects, t),
    files: section.files.filter((file) => memoryEntries(file.content).length > 0),
    rows: section.files.flatMap((file) => (
      memoryEntries(file.content)
        .map((entry) => ({ ...entry, file, groupName: scopeName(section, projects, t), key: `${file.path}:${entry.index}` }))
        .sort((a, b) => (b.learnedOn || '').localeCompare(a.learnedOn || ''))
    )),
  })).filter((group) => group.rows.length > 0), [sections, projects, t]);
  const total = groups.reduce((count, group) => count + group.rows.length, 0);
  const searchable = total >= SEARCH_FROM;
  // A list that shrank past the toolbar is no longer filtered by it.
  const query = searchable ? search.trim().toLowerCase() : '';
  const onlyKind = searchable ? kind : 'all';
  const shown = groups.map((group) => ({
    ...group,
    rows: group.rows.filter((row) => (
      (onlyKind === 'all' || row.file.category === onlyKind)
      && `${group.name}\n${kindName(row.file.category, t)}\n${plainMemory(row.text)}`.toLowerCase().includes(query)
    )),
  })).filter((group) => group.rows.length > 0);
  const clearFilters = () => { setSearch(''); setKind('all'); };
  const filters = [{
    id: 'kind',
    label: t('memory.filterKind'),
    value: kind,
    allValue: 'all',
    options: [
      { value: 'all', label: t('memory.filterAll') },
      ...[...new Set(groups.flatMap((group) => group.files.map((file) => file.category)))]
        .map((category) => ({ value: category, label: kindsName(category, t) })),
    ],
    onChange: setKind,
  }];

  /* Saves are whole files, so the change goes into the file as it is now: the
     agent may have saved something since the page loaded. */
  const change = async (row, text) => {
    const fresh = await fetchMemory(undefined, { forceFresh: true });
    const file = findMemoryEntry(fresh?.sections, row.file.path);
    const content = file ? replaceMemoryEntry(file.content, row, text) : null;
    if (content === null) {
      setSections(fresh?.sections || []);
      throw new Error(t('memory.changed'));
    }
    if (memoryEntries(content).length === 0 && canDelete(file)) await deleteMemory(slotOf(file));
    else await saveMemory({ ...slotOf(file), content });
    await load({ forceFresh: true });
  };

  const removeRow = async (row) => {
    if (!(await confirm({
      title: t('memory.deleteOne.title'),
      message: t('memory.deleteOne.message', { product: PRODUCT_NAME, text: plainMemory(row.text) }),
      confirmLabel: t('memory.delete.confirm'),
      destructive: true,
    }))) return;
    try {
      await change(row, null);
      toast(t('memory.deleteOne.done'));
    } catch (err) {
      toast(err.message || t('memory.deleteFailed'), 'danger');
    }
  };

  const removeFile = async (file) => {
    const name = kindsName(file.category, t);
    if (!(await confirm({
      title: t('memory.delete.title', { name }),
      message: t('memory.delete.message'),
      confirmLabel: t('memory.delete.confirm'),
      destructive: true,
    }))) return;
    try {
      await deleteMemory(slotOf(file));
      toast(t('memory.deleted', { name }));
      await load({ forceFresh: true });
    } catch (err) {
      toast(err.message || t('memory.deleteFailed'), 'danger');
    }
  };

  const rowMenu = (row) => canEdit(row.file) && (
    <OverflowMenu
      label={t('skills.moreActionsFor', { name: plainMemory(row.text) })}
      items={[
        { id: 'edit', label: t('skills.menu.edit'), icon: Ico.edit(14), onClick: () => setEditing(row) },
        { id: 'delete', label: t('memory.delete.confirm'), icon: Ico.trash(14), danger: true, onClick: () => removeRow(row) },
      ]}
    />
  );
  /* Memory the agent saves on its own can't be edited, so not a line of it can
     be taken out either; the server only deletes the whole kind. */
  const groupMenu = (group) => {
    const files = group.files.filter((file) => canDelete(file) && !canEdit(file));
    return files.length > 0 && (
      <OverflowMenu
        label={t('skills.moreActionsFor', { name: group.name })}
        items={files.map((file) => ({
          id: file.category,
          label: t('memory.deleteKind', { name: kindsName(file.category, t) }),
          icon: Ico.trash(14),
          danger: true,
          onClick: () => removeFile(file),
        }))}
      />
    );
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

  const loadFailed = loadError && (
    <RetryAlert message={loadError} onRetry={() => load({ forceFresh: true })} className={`${PAGE} mb-4`} />
  );

  return (
    <>
      <div className="scroll-clean titlebar-fade titlebar-fade--page flex-1 overflow-y-auto pb-10">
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
            filter={<FilterMenu filters={filters} />}
            chips={kind !== 'all' && <FilterChips filters={filters} onClear={clearFilters} />}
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
            onClear={clearFilters}
            skeleton="group"
            skeletonCount={3}
            skeletonClassName={PAGE}
            empty={{ className: PAGE }}
          >
            <div className={`${PAGE} flex flex-col gap-6`}>
              {shown.map((group) => (
                <div key={group.key}>
                  <ListGroup title={<h2>{group.name}</h2>} actions={groupMenu(group)}>
                    {group.rows.map((row) => (
                      <ListItem
                        key={row.key}
                        data-memory={row.key}
                        // A memory is read here, so it wraps instead of truncating.
                        title={(
                          <span className="block whitespace-pre-line font-normal leading-normal [overflow-wrap:anywhere]">
                            {needsNever(row) && <span className="text-ink-3">{t('memory.never')} </span>}
                            {plainMemory(row.text)}
                          </span>
                        )}
                        // One width, so kinds line up from group to group.
                        context={<span className="block min-w-16">{kindName(row.file.category, t)}</span>}
                        time={<span className="block min-w-11">{learnedDay(row.learnedOn)}</span>}
                        onActivate={canEdit(row.file) ? () => setEditing(row) : undefined}
                        actions={rowMenu(row)}
                      />
                    ))}
                  </ListGroup>
                  <GroupNotes files={group.files} />
                </div>
              ))}
            </div>
          </CollectionState>
        )}
      </div>
      {editing && (
        <EditMemoryModal
          row={editing}
          onSave={async (text) => { await change(editing, text); setEditing(null); }}
          onClose={() => setEditing(null)}
        />
      )}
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
