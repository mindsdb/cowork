import { useEffect, useLayoutEffect, useRef, useState, type FocusEvent as ReactFocusEvent, type KeyboardEvent, type MouseEvent } from 'react';
import { useTranslation } from '../../../lib/i18n';
import { shortWorkItemId } from '../../../../shared/factory-worktree';
import { selectedAmong, toggleId } from '../../components/collection/useSelection';
import { Checkbox } from '../../components/ui/Checkbox';
import { acceptsFactoryShortcut } from '../keys/factoryKeys';
import { useWorkItemActions, type BlockableAction } from '../keys/workItemActions';
import type { WorkItem } from '../workItems';
import { canMoveWorkItem, canRemindWorkItem, type InboxEntry } from './inboxModel';

const ROW = '[data-work-item-id]';
const LIST = '[data-work-item-list]';
const LIST_FOCUS = '[data-work-item-list-focus]';
const UPDATES = '[data-work-item-updates]';

function findRow(container: HTMLElement, id: string) {
  return Array.from(container.querySelectorAll<HTMLElement>(ROW)).find(row => row.dataset.workItemId === id);
}

export interface WorkItemListKeysOptions {
  /* False for a list that only moves and opens, as the side bar does: ⌘-click and
     Shift-click act as plain clicks, ⇧J does nothing, and ⌘A is taken without selecting. */
  select?: boolean;
}

/* `open` opens a row's work item with its type, so a to-do opens as a to-do
   even after it leaves the Inbox. */
export function useWorkItemListKeys(entries: readonly InboxEntry[], open: (id: string, itemType?: WorkItem['item_type']) => void,
  { select = true }: WorkItemListKeysOptions = {}) {
  const actions = useWorkItemActions();
  const ids = entries.map(entry => entry.item.id);
  const [selection, setSelection] = useState<ReadonlySet<string>>(() => new Set());
  const anchor = useRef<string | null>(null);
  const selectedIds = selectedAmong(selection, ids);
  const itemTypeOf = (id: string) => entries.find(entry => entry.item.id === id)?.item.item_type;

  // Trim the stored selection too, so a row which leaves and returns stays deselected.
  if (selectedIds.length < selection.size) setSelection(new Set(selectedIds));
  const listRef = useRef<HTMLElement | null>(null);
  const cursor = useRef<string | null>(null);
  const focusOwner = useRef<Element | null>(null);

  // A row that crosses groups is remounted. A disappearing updates button can
  // also leave focus on the body. Return it to the same item if it still exists.
  useLayoutEffect(() => {
    if (anchor.current && !ids.includes(anchor.current)) anchor.current = null;
    if (cursor.current && !ids.includes(cursor.current)) cursor.current = null;
    if (focusOwner.current && !focusOwner.current.isConnected && document.activeElement === document.body) {
      const list = listRef.current;
      if (list) {
        const row = cursor.current ? findRow(list, cursor.current) : null;
        const target = row ?? list.querySelector<HTMLElement>(LIST_FOCUS) ?? list;
        target.focus();
      }
    }
  });

  // Each list owns its selection. Entering another work item list dismisses
  // this bar, including when a tab or another control was focused in between.
  const hasSelection = selectedIds.length > 0;
  useEffect(() => {
    if (!hasSelection) return;
    function onFocus(event: FocusEvent) {
      if (!(event.target instanceof Element) || event.target.closest(UPDATES)) return;
      const container = event.target.closest(LIST);
      if (container && container !== listRef.current) {
        setSelection(new Set());
        anchor.current = null;
      }
    }
    document.addEventListener('focusin', onFocus);
    return () => document.removeEventListener('focusin', onFocus);
  }, [hasSelection]);

  function onFocusCapture(event: ReactFocusEvent<HTMLElement>) {
    listRef.current = event.currentTarget;
    const target = event.target;
    if (!(target instanceof HTMLElement)) return;
    if (target.closest(UPDATES) && !event.currentTarget.contains(event.relatedTarget as Node | null)) {
      focusOwner.current = null;
      return;
    }
    const row = target.closest<HTMLElement>(ROW);
    if (row?.dataset.workItemId) cursor.current = row.dataset.workItemId;
    focusOwner.current = target;
    if (cursor.current && !event.currentTarget.contains(event.relatedTarget as Node | null) &&
        (target === event.currentTarget || target.matches(LIST_FOCUS))) {
      findRow(event.currentTarget, cursor.current)?.focus();
    }
  }

  function onBlurCapture(event: ReactFocusEvent<HTMLElement>) {
    const next = event.relatedTarget;
    if (next instanceof Element && !event.currentTarget.contains(next)) {
      // The sidebar's updates button also applies changes in the main list.
      focusOwner.current = next.closest(UPDATES);
    }
  }

  function clearSelection() {
    setSelection(new Set());
    anchor.current = null;
  }

  function toggle(id: string) {
    anchor.current = id;
    setSelection(previous => toggleId(previous, id));
  }

  function selectRange(start: string, end: string) {
    const from = ids.indexOf(start);
    const to = ids.indexOf(end);
    setSelection(new Set(ids.slice(Math.min(from, to), Math.max(from, to) + 1)));
    anchor.current = start;
  }

  function rememberAnchor(event: MouseEvent<HTMLElement>) {
    // A pointer press moves DOM focus before click. Keep the row previously
    // reached by Tab as the starting point of the first Shift-click.
    if (event.shiftKey && !anchor.current) {
      const previous = document.activeElement?.closest<HTMLElement>(ROW);
      if (previous?.dataset.workItemId && previous.closest('[data-work-item-list]') === event.currentTarget) {
        anchor.current = previous.dataset.workItemId;
      }
    }
  }

  function onRowClick(event: MouseEvent<HTMLElement>, id: string) {
    const target = event.target;
    if (!(target instanceof Element)) return;
    if (select && (event.shiftKey || event.metaKey)) {
      event.preventDefault();
      event.stopPropagation();
      if (event.shiftKey) selectRange(anchor.current ?? id, id);
      else toggle(id);
      event.currentTarget.focus();
      return;
    }
    if (target.closest('[role="checkbox"], input')) return;
    anchor.current = id;
    if (!target.closest('button, a, select, textarea, [contenteditable]')) event.currentTarget.focus();
  }

  function blockedTitles(idsToMove: readonly string[], action: BlockableAction) {
    const selected = new Set(idsToMove);
    const allowed = (item: InboxEntry['item']) => (action === 'remind' ? canRemindWorkItem(item) : canMoveWorkItem(item, action));
    return entries.filter(({ item }) => selected.has(item.id) && !allowed(item)).map(({ item }) => item.title);
  }

  function onKeyDown(event: KeyboardEvent<HTMLElement>) {
    const target = event.target;
    const key = event.key.toLowerCase();
    const plainMove = !event.shiftKey && !event.metaKey && (key === 'j' || key === 'k');
    if (!(target instanceof Element) || !event.currentTarget.contains(target) || event.altKey || event.ctrlKey ||
      !acceptsFactoryShortcut(event.nativeEvent, plainMove)) return;
    const row = target.closest<HTMLElement>(ROW);
    const id = row?.dataset.workItemId;
    const fromRow = id !== undefined && ids.includes(id);
    const onList = target === event.currentTarget || target.matches(LIST_FOCUS);
    // Leave Enter and all other control keys to tabs, menus, and toolbar buttons.
    // Selection shortcuts also work from the select-all checkbox and bulk bar.
    const selectionControl = target.closest('[data-work-item-selection]');
    if (!fromRow && !onList && !selectionControl) return;

    function take() {
      event.preventDefault();
      event.stopPropagation();
    }

    if (event.metaKey) {
      if (key === 'a' && !event.shiftKey && ids.length) {
        take();
        if (select) setSelection(new Set(ids));
      }
      return;
    }
    if (key === 'j' || (key === 'k' && !event.shiftKey)) {
      if (!entries.length || (event.shiftKey && !select)) return;
      take();
      const currentId = id ?? cursor.current;
      const current = currentId ? ids.indexOf(currentId) : -1;
      const next = current < 0 ? (key === 'j' ? 0 : ids.length - 1)
        : Math.max(0, Math.min(ids.length - 1, current + (key === 'j' ? 1 : -1)));
      const nextId = ids[next];
      if (event.shiftKey) {
        const startId = currentId ?? nextId;
        anchor.current ??= startId;
        setSelection(previous => new Set(previous).add(startId).add(nextId));
      } else {
        anchor.current = nextId;
      }
      findRow(event.currentTarget, nextId)?.focus();
      return;
    }
    if (key === '/' && actions.search) {
      take();
      actions.search();
      return;
    }
    if (event.shiftKey) return;
    if (key === 'escape' && selectedIds.length) {
      take();
      clearSelection();
      return;
    }
    if (key === 'enter' && fromRow && !target.closest('button, a, [role="checkbox"], input')) {
      take();
      open(id, itemTypeOf(id));
      return;
    }

    const targets = selectedIds.length ? selectedIds : fromRow ? [id] : [];
    if (!targets.length) return;
    if (key === 'e' && !selectedIds.length && entries.find(entry => entry.item.id === id)?.item.item_type === 'todo') {
      if (actions.markDone && id) {
        take();
        actions.markDone(id);
      }
      return;
    }
    const act = key === 'e' ? actions.close : key === 'x' ? actions.drop : key === 'z' ? actions.remind : undefined;
    if (act && !blockedTitles(targets, key === 'e' ? 'done' : key === 'x' ? 'drop' : 'remind').length) {
      take();
      act(targets);
    }
  }

  return {
    blockedTitles, selectedIds, total: ids.length, onKeyDown, onRowClick, rememberAnchor, onFocusCapture, onBlurCapture, toggle, clearSelection,
    toggleAll: () => {
      if (selectedIds.length === ids.length) clearSelection();
      else setSelection(new Set(ids));
    },
    isSelected: (id: string) => selection.has(id),
    titleOf: (id: string) => entries.find(entry => entry.item.id === id)?.item.title ?? shortWorkItemId(id),
    itemTypeOf,
  };
}

export type WorkItemListKeys = ReturnType<typeof useWorkItemListKeys>;

export function WorkItemSelectAll({ keys }: { keys: WorkItemListKeys }) {
  const { t } = useTranslation('factoryInbox');
  const { selectedIds, total } = keys;
  if (!total) return null;
  const label = t('selection.all', { selected: selectedIds.length, total });
  return <div data-work-item-selection="" className="inline-flex items-center gap-2 text-xs text-ink-3">
    <Checkbox size="sm" checked={selectedIds.length === total} indeterminate={selectedIds.length > 0 && selectedIds.length < total}
      onCheckedChange={keys.toggleAll} aria-label={label} />
    <span>{label}</span>
  </div>;
}
