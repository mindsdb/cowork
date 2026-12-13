/*
 * The Work items list's filters and groups. The user adds filter chips, one
 * per property, and a work item shows when it matches every chip. A value
 * chip matches a work item that has any of its values. The list groups the
 * picked pill's work items by where they stand, and each group counts its
 * work items before and after the chips. Everything here is pure and reads
 * only the entries it is given, so a count moves with its row.
 */
import { WORK_KINDS, type FlowAgent } from '../../../../shared/factory-contract';
import type { WorkItem, WorkKind } from '../workItems';
import { daysUntil } from './inboxLabels';
import {
  comparePriorityThenDue, inWorkItemsTab, matchesRulesFilter, WORK_ITEMS_TABS, type EntryStanding, type InboxEntry, type InboxWorkItem,
  type WorkItemsTab,
} from './inboxModel';
import { progressAgent } from './progress';

/* A step the Step chip offers: every flow agent but the coordinator, which
   is never a work item's step. */
export type StepValue = Exclude<FlowAgent, 'coordinator'>;
export type Priority = WorkItem['priority'];
/* Where a due date falls from today: before it, on it, within the next six
   days from today on, or no due date at all. */
export type DueWindow = 'overdue' | 'today' | 'thisWeek' | 'none';

export type ValueChip =
  | { property: 'kind'; values: readonly WorkKind[] }
  | { property: 'step'; values: readonly StepValue[] }
  | { property: 'project'; values: readonly string[] }
  | { property: 'priority'; values: readonly Priority[] }
  | { property: 'due'; values: readonly DueWindow[] };
export type ValueProperty = ValueChip['property'];

/* A chip with no value: Has PR, or Rules to review. */
export type FlagProperty = 'hasPr' | 'rules';
export interface FlagChip {
  property: FlagProperty;
}

export type FilterChip = ValueChip | FlagChip;
export type FilterProperty = FilterChip['property'];

/* One value of one property: what a click in a value menu toggles. */
export type ChipValue =
  | { property: 'kind'; value: WorkKind }
  | { property: 'step'; value: StepValue }
  | { property: 'project'; value: string }
  | { property: 'priority'; value: Priority }
  | { property: 'due'; value: DueWindow };

/* The properties in the order the filter menu lists them. */
export const FILTER_PROPERTIES: readonly FilterProperty[] = ['kind', 'step', 'project', 'priority', 'due', 'hasPr', 'rules'];

/* Each fixed property's values in the order its value menu lists them, which
   is also the order a chip lists the values it holds. */
export const KIND_VALUES: readonly WorkKind[] = WORK_KINDS;
export const STEP_VALUES: readonly StepValue[] = ['start_work', 'build', 'review', 'debug', 'answer', 'pr_review'];
/* Urgent, High, Medium, Low, then No priority. */
export const PRIORITY_VALUES: readonly Priority[] = [1, 2, 3, 4, 0];
export const DUE_WINDOWS: readonly DueWindow[] = ['overdue', 'today', 'thisWeek', 'none'];

/* The step a work item stands at for the Step chip: the label's agent. A
   to-do runs no agent, so it stands at no step. */
function currentStep(item: InboxWorkItem): FlowAgent | null {
  return item.item_type === 'todo' ? null : progressAgent(item);
}

/* Today falls in both Today and This week. */
function inDueWindow(due: string | null, window: DueWindow, now: number): boolean {
  if (due === null) return window === 'none';
  const ahead = daysUntil(due, now);
  switch (window) {
    case 'overdue': return ahead < 0;
    case 'today': return ahead === 0;
    case 'thisWeek': return ahead >= 0 && ahead <= 6;
    case 'none': return false;
  }
}

function matchesChip(entry: InboxEntry, chip: FilterChip, now: number): boolean {
  const { item } = entry;
  switch (chip.property) {
    case 'kind': return chip.values.some(kind => kind === item.work_kind);
    case 'step': {
      const step = currentStep(item);
      return chip.values.some(value => value === step);
    }
    case 'project': return chip.values.includes(item.project_id);
    case 'priority': return chip.values.includes(item.priority);
    case 'due': return chip.values.some(window => inDueWindow(item.due, window, now));
    case 'hasPr': return item.prs.length > 0;
    case 'rules': return matchesRulesFilter(entry);
  }
}

/* A work item shows when it matches every chip. With no chips, every work
   item shows. */
export function matchesChips(entry: InboxEntry, chips: readonly FilterChip[], now: number): boolean {
  return chips.every(chip => matchesChip(entry, chip, now));
}

/* Whether the list shows a project's coordinator questions under the chips.
   A question belongs to its project, not to a work item, so only the Rules
   chip hides it, and a Project chip keeps only its own projects' questions. */
export function showsProjectQuestions(chips: readonly FilterChip[], projectId: string): boolean {
  return chips.every(chip => chip.property !== 'rules' && (chip.property !== 'project' || chip.values.includes(projectId)));
}

/* `values` with `value` taken out when it is there, else put in. With an
   `order`, the values keep its order; without one, the newest goes last. */
function toggled<T>(values: readonly T[], value: T, order: readonly T[] | null): T[] {
  if (values.includes(value)) return values.filter(held => held !== value);
  return order ? order.filter(held => held === value || values.includes(held)) : [...values, value];
}

/* `chip` with `pick` toggled, or a chip that holds `pick` alone when `chip`
   is of another property or there is none. A project has no fixed list, so
   a Project chip keeps its values in the order they were added. */
function toggledChip(chip: FilterChip | undefined, pick: ChipValue): ValueChip {
  switch (pick.property) {
    case 'kind': return { property: 'kind', values: toggled(chip?.property === 'kind' ? chip.values : [], pick.value, KIND_VALUES) };
    case 'step': return { property: 'step', values: toggled(chip?.property === 'step' ? chip.values : [], pick.value, STEP_VALUES) };
    case 'project': return { property: 'project', values: toggled(chip?.property === 'project' ? chip.values : [], pick.value, null) };
    case 'priority': return { property: 'priority', values: toggled(chip?.property === 'priority' ? chip.values : [], pick.value, PRIORITY_VALUES) };
    case 'due': return { property: 'due', values: toggled(chip?.property === 'due' ? chip.values : [], pick.value, DUE_WINDOWS) };
  }
}

/* Toggles one value of a property. A property with no chip gets one at the
   end. A chip whose last value goes is removed. Any other chip keeps its
   place. */
export function toggleChipValue(chips: readonly FilterChip[], pick: ChipValue): FilterChip[] {
  const index = chips.findIndex(chip => chip.property === pick.property);
  const next = toggledChip(index < 0 ? undefined : chips[index], pick);
  if (next.values.length === 0) return chips.filter((_, at) => at !== index);
  if (index < 0) return [...chips, next];
  return chips.map((chip, at) => (at === index ? next : chip));
}

/* Turns a flag on: its chip goes at the end, once. */
export function setFlagChip(chips: readonly FilterChip[], property: FlagProperty): FilterChip[] {
  return chips.some(chip => chip.property === property) ? [...chips] : [...chips, { property }];
}

export function removeChip(chips: readonly FilterChip[], property: FilterProperty): FilterChip[] {
  return chips.filter(chip => chip.property !== property);
}

export function clearChips(): FilterChip[] {
  return [];
}

/* A value menu's line: one value and the work items that have it. */
export interface ValueCount {
  pick: ChipValue;
  count: number;
}

/* The values a property's menu lists. Project lists each project the pill's
   work items belong to, in the order the entries name them, and then any
   project its chip holds that none of them belongs to, so the user can take
   it off. */
function menuValues(property: ValueProperty, pill: readonly InboxEntry[], chips: readonly FilterChip[]): ChipValue[] {
  switch (property) {
    case 'kind': return KIND_VALUES.map((value): ChipValue => ({ property: 'kind', value }));
    case 'step': return STEP_VALUES.map((value): ChipValue => ({ property: 'step', value }));
    case 'priority': return PRIORITY_VALUES.map((value): ChipValue => ({ property: 'priority', value }));
    case 'due': return DUE_WINDOWS.map((value): ChipValue => ({ property: 'due', value }));
    case 'project': {
      const held = chips.flatMap(chip => (chip.property === 'project' ? chip.values : []));
      const projects = new Set([...pill.map(entry => entry.item.project_id), ...held]);
      return [...projects].map((value): ChipValue => ({ property: 'project', value }));
    }
  }
}

/* For each value of `property`, the pill's work items that have it and match
   every other chip. The property's own chip is left out, so the counts say
   what each value would add. Every value is listed, a zero count included. */
export function valueCounts(
  entries: readonly InboxEntry[], tab: WorkItemsTab, chips: readonly FilterChip[], property: ValueProperty, now: number,
): ValueCount[] {
  const pill = entries.filter(entry => inWorkItemsTab(entry, tab));
  const others = chips.filter(chip => chip.property !== property);
  const candidates = pill.filter(entry => matchesChips(entry, others, now));
  return menuValues(property, pill, chips).map(pick => {
    const only = toggledChip(undefined, pick);
    return { pick, count: candidates.filter(entry => matchesChip(entry, only, now)).length };
  });
}

/* Each pill's number of work items, before any chip. */
export function pillCounts(entries: readonly InboxEntry[]): Record<WorkItemsTab, number> {
  const counts: Record<WorkItemsTab, number> = { open: 0, done: 0, dropped: 0, all: 0 };
  for (const tab of WORK_ITEMS_TABS) counts[tab] = entries.filter(entry => inWorkItemsTab(entry, tab)).length;
  return counts;
}

/* The list's groups in the order it shows them. Each pill shows the ones
   its work items stand in: Open the first four, Done one, Dropped or
   combined the last two, and All every one. */
export const LIST_GROUPS: readonly EntryStanding[] = ['needs_you', 'in_progress', 'idle', 'todos', 'done', 'dropped', 'combined'];

export interface ListGroup {
  key: EntryStanding;
  /* The pill's work items in this group, before the chips. */
  total: number;
  /* The ones that match every chip, in "Priority, then due" order. */
  rows: InboxEntry[];
}

export interface WorkItemsList {
  /* Only the groups with a row to show. */
  groups: ListGroup[];
  /* The pill's work items the chips hide. */
  hidden: number;
  pillTotal: number;
}

/* The picked pill's groups under the chips. Every count comes from
   `entries`, the rows the list shows, so a row that moves group while the
   list is filtered moves its count with it. */
export function workItemsList(entries: readonly InboxEntry[], tab: WorkItemsTab, chips: readonly FilterChip[], now: number): WorkItemsList {
  const pill = entries.filter(entry => inWorkItemsTab(entry, tab));
  const shown = pill.filter(entry => matchesChips(entry, chips, now));
  // A terminal item with a running agent stays in Open's In progress group as well as its terminal tab.
  const groupOf = (entry: InboxEntry) => tab === 'done' || tab === 'dropped' ? entry.item.state : entry.standing;
  const groups = LIST_GROUPS.flatMap((key): ListGroup[] => {
    const rows = shown.filter(entry => groupOf(entry) === key).sort(comparePriorityThenDue);
    return rows.length ? [{ key, total: pill.filter(entry => groupOf(entry) === key).length, rows }] : [];
  });
  return { groups, hidden: pill.length - shown.length, pillTotal: pill.length };
}
