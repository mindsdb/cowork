/*
 * The coordinator's change card's rules, which the card in the coordinator's
 * panel and the Undo line on a work item's page share: each row's words, its
 * line on what the change does, the reason a refused row gives, and what Undo
 * sends back. Every string here is in the factoryInbox namespace, beside the
 * priority, kind and group labels it names.
 */
import { shortWorkItemId } from '../../../../shared/factory-worktree';
import type { WorkItemChangeRefusal } from '../../../../shared/factory-contract';
import { comparePriorityThenDue, type EntryStanding, type InboxEntry, type InboxWorkItem } from '../inbox/inboxModel';
import { duration, type Translate } from '../inbox/inboxLabels';
import type { WorkItemPatch } from '../workItems';
import type { FactoryAsk, WorkItemChange, WorkItemPriority } from './types';

/* A row's words: as the card proposes it, once it applied, or once it was refused. */
export type ChangeLineForm = 'propose' | 'made' | 'couldnt';

const MINUTE = 60_000;

/* The word each priority takes inside a row's sentence. */
const PRIORITY_WORDS: Readonly<Record<WorkItemPriority, string>> = {
  0: 'none', 1: 'urgent', 2: 'high', 3: 'medium', 4: 'low',
};

/* A group's name, as the side bar and Work items show it. */
const GROUP_KEYS: Readonly<Record<EntryStanding, string>> = {
  needs_you: 'groups.needsYou', in_progress: 'groups.inProgress', idle: 'groups.idle', todos: 'groups.todos',
  done: 'groups.done', dropped: 'groups.dropped', combined: 'groups.combined',
};

/** The reason a refused row gives, by its code. A 409 to Undo that fixed the
 * kind shows the same reason as a kind row the apply refused. */
export const CHANGE_REFUSAL_KEYS: Readonly<Record<WorkItemChangeRefusal, string>> = {
  work_kind_fixed: 'kind.fixed',
  combine_unavailable: 'changes.refusals.combine_unavailable',
  split_unavailable: 'changes.refusals.split_unavailable',
};

/** A refused row's reason, or the plain one for a code this build doesn't know. */
export function changeRefusalText(t: Translate, refusal: WorkItemChangeRefusal | null): string {
  return t(refusal ? CHANGE_REFUSAL_KEYS[refusal] : 'changes.refusals.unknown');
}

/** A work item's title for a row: the snapshot's, then the one the
 * coordinator named at the call, then its short ID. */
export type ChangeTitle = (workItemId: string, named: string | null) => string;

export function changeTitles(items: readonly Pick<InboxWorkItem, 'id' | 'title'>[]): ChangeTitle {
  const titles = new Map(items.map(item => [item.id, item.title]));
  return (workItemId, named) => titles.get(workItemId) || named || shortWorkItemId(workItemId);
}

/** A row's sentence, such as "Make Fix the flaky login test high priority". */
export function changeLine(t: Translate, row: WorkItemChange, form: ChangeLineForm, titleOf: ChangeTitle): string {
  const title = titleOf(row.work_item_id, row.title);
  switch (row.action) {
    case 'set_priority': return t(`changes.${form}.set_priority`, { title, priority: PRIORITY_WORDS[row.value] });
    case 'set_kind': return t(`changes.${form}.set_kind`, { title, kind: t('workKinds.' + row.value) });
    case 'combine': return t(`changes.${form}.combine`, { title, target: titleOf(row.target_id, row.target_title) });
    case 'split': return t(`changes.${form}.split`, { title, count: row.value });
  }
}

export type PriorityMove = 'top' | 'up' | 'down' | 'same';

/** Where a new priority puts a work item in its group, in the "Priority, then
 * due" order Work items lists each group in: first, higher or lower than now,
 * or where it is. Null for a work item the snapshot doesn't list. */
export function priorityMove(entries: readonly InboxEntry[], workItemId: string, priority: WorkItemPriority):
  { move: PriorityMove; standing: EntryStanding } | null {
  const entry = entries.find(candidate => candidate.item.id === workItemId);
  if (!entry) return null;
  const group = entries.filter(candidate => candidate.standing === entry.standing);
  const moved = { ...entry, item: { ...entry.item, priority } };
  const before = [...group].sort(comparePriorityThenDue).indexOf(entry);
  const after = [...group.filter(candidate => candidate !== entry), moved].sort(comparePriorityThenDue).indexOf(moved);
  const move: PriorityMove = after === 0 ? 'top' : after < before ? 'up' : after > before ? 'down' : 'same';
  return { move, standing: entry.standing };
}

/** The line under a proposed row on what the change does, such as "It moves
 * to the top of In progress.", or null when the snapshot doesn't list the
 * work item a priority row names. */
export function changeEffect(t: Translate, row: WorkItemChange, entries: readonly InboxEntry[]): string | null {
  switch (row.action) {
    case 'set_priority': {
      const placed = priorityMove(entries, row.work_item_id, row.value);
      return placed && t('changes.effect.' + placed.move, { group: t(GROUP_KEYS[placed.standing]) });
    }
    case 'set_kind': return t('changes.effect.set_kind', { kind: t('workKinds.' + row.value) });
    case 'combine': return t('changes.effect.combine');
    case 'split': return t('changes.effect.split', { count: row.value });
  }
}

/** A row Undo can send back: an applied priority, with the priority it had,
 * or an applied kind, whose earlier null is "no kind". */
export type UndoableChange = (Extract<WorkItemChange, { action: 'set_priority' }> & { before: WorkItemPriority })
  | Extract<WorkItemChange, { action: 'set_kind' }>;

export function undoableRow(row: WorkItemChange): row is UndoableChange {
  if (row.outcome !== 'applied' || !row.undo) return false;
  return (row.action === 'set_priority' && row.before !== null) || row.action === 'set_kind';
}

/** What Undo sends back through the work item PATCH for an applied row that
 * offers it, or null for any other row. */
export function undoPatch(row: WorkItemChange): WorkItemPatch | null {
  if (!undoableRow(row)) return null;
  return row.action === 'set_priority' ? { priority: row.before } : { work_kind: row.before };
}

/** An undone row's second line: when the Undo went through, and what the
 * field holds again, such as "Undone just now. It's medium priority again." */
export function undoneLine(t: Translate, row: UndoableChange, at: number, now: number): string {
  const when = { ago: now - at < MINUTE ? 'now' : 'later', time: duration(t, new Date(at).toISOString(), now) };
  if (row.action === 'set_priority') return t('changes.undoneLine.set_priority', { ...when, priority: PRIORITY_WORDS[row.before] });
  return row.before === null ? t('changes.undoneLine.no_kind', when)
    : t('changes.undoneLine.set_kind', { ...when, kind: t('workKinds.' + row.before) });
}

/** The work item page's own words for a row on that work item, which names
 * itself "this": "The coordinator made this high priority". */
export function receiptLine(t: Translate, row: UndoableChange): string {
  return row.action === 'set_priority' ? t('changes.receipt.set_priority', { priority: PRIORITY_WORDS[row.value] })
    : t('changes.receipt.set_kind', { kind: t('workKinds.' + row.value) });
}

/** Whether an applied row's Undo shows: the row offers it, and the snapshot
 * says its field still holds the applied value. */
export function undoOffered(card: Pick<FactoryAsk, 'undo_available'>, index: number, row: WorkItemChange): boolean {
  return undoPatch(row) !== null && (card.undo_available ?? []).includes(index);
}

/** Whether an answered card has a row to report: an applied or a refused one. */
export function hasChangeResults(card: Pick<FactoryAsk, 'changes'>): boolean {
  return (card.changes ?? []).some(row => row.outcome === 'applied' || row.outcome === 'refused');
}

/** When the card applied, as an applied row says it: "Applied just now", or
 * "Applied 5 min ago". */
export function appliedWhen(t: Translate, card: Pick<FactoryAsk, 'answered_at' | 'closed_at' | 'opened_at'>, now: number): string {
  const at = card.answered_at ?? card.closed_at ?? card.opened_at;
  return now - Date.parse(at) < MINUTE ? t('changes.appliedJustNow') : t('changes.appliedAgo', { time: duration(t, at, now) });
}
