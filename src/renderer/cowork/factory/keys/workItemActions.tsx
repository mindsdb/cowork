import { createContext, useContext, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { ChevronDown } from 'lucide-react';
import { formatList, useTranslation } from '../../../lib/i18n';
import Button from '../../components/ui/Button';
import Input from '../../components/ui/Input';
import Menu from '../../components/ui/Menu';
import type { CloseHandoff } from '../../../../shared/factory-contract';
import type { FactoryAsk } from '../asks/types';
import { patchWorkItem, type WorkItem } from '../workItems';
import { PriorityMark } from '../inbox/PriorityMark';

/* The action owner supplies its existing dialog or command when it is available.
   Bulk lifecycle commands receive the whole selection so they can confirm and undo it once. */
type PageAction = 'rename' | 'priority' | 'due';

/* An ask whose own confirm already asked to close its work item, such as a
   sign-off's Stop here, and the sessions of the stage that asked it: the
   asking agent and its earlier attempts, which a Revise leaves open. Close's
   checks show for anything else they find, and pass over this ask and those
   sessions alone (WorkItemLifecycleHost). */
export interface ConfirmedAsk {
  ask_id: string;
  session_ids: readonly string[];
}

export interface LifecycleActions {
  inspect: (id: string) => void;
  /* Answers whether the close began. It doesn't while another Close dialog
     is open, while the Inbox's stream isn't live, while another lifecycle
     request runs, and for a work item Close can't move. */
  close: (ids: readonly string[], handoff?: CloseHandoff, confirmed?: ConfirmedAsk) => boolean;
  drop: (ids: readonly string[]) => void;
  reopen: (id: string) => void;
  /* A Draft to-do's Mark done, which moves it to Done with no checks. */
  markDone: (id: string) => void;
  /* A Draft to-do's Start work, which opens the Start box on it. */
  start: (id: string) => void;
}

/* Remind me later and its clear, which WorkItemRemindHost supplies. */
export interface ReminderActions {
  /* Opens the menu of times for open work items. A pick sends the reminders,
     or goes to `onPick`, as the selection bar takes it to report a failure in
     its own row. */
  remind: (ids: readonly string[], onPick?: (until: string) => void) => void;
  /* Puts one reminder per work item, and answers the IDs whose write failed
     and may succeed when sent again. A refusal says why in a toast. */
  setReminder: (ids: readonly string[], until: string) => Promise<string[]>;
  clearReminder: (id: string) => void;
}

export interface WorkItemActions {
  registerLifecycle?: (actions: LifecycleActions | undefined) => void;
  registerReminders?: (actions: ReminderActions | undefined) => void;
  reopen?: LifecycleActions['reopen'];
  inspect?: LifecycleActions['inspect'];
  registerPageAction?: (action: PageAction, id: string, open: () => void) => () => void;
  close?: LifecycleActions['close'];
  drop?: (ids: readonly string[]) => void;
  remind?: ReminderActions['remind'];
  setReminder?: ReminderActions['setReminder'];
  clearReminder?: ReminderActions['clearReminder'];
  combine?: (ids: readonly string[]) => void;
  markDone?: LifecycleActions['markDone'];
  start?: LifecycleActions['start'];
  rename?: (id: string) => void;
  priority?: (id: string) => void;
  due?: (id: string) => void;
  search?: () => void;
  openAsk?: (ask: FactoryAsk) => void;
}

const Actions = createContext<WorkItemActions>({});
export const WorkItemActionsProvider = Actions.Provider;
export function useWorkItemActions() {
  return useContext(Actions);
}

/* The workspace keeps hidden tabs mounted. Only the active work item's controls
   register, and every shortcut also checks the id selected by the key host. */
export function FactoryWorkItemActions({ children }: { children: ReactNode }) {
  const [lifecycle, registerLifecycle] = useState<LifecycleActions>();
  const [reminders, registerReminders] = useState<ReminderActions>();
  const [actions] = useState<WorkItemActions>(() => {
    const controls = new Map<PageAction, { id: string; open: () => void }>();
    function run(action: PageAction, id: string) {
      const control = controls.get(action);
      if (control?.id === id) control.open();
    }
    return {
      rename: id => run('rename', id),
      priority: id => run('priority', id),
      due: id => run('due', id),
      registerPageAction(action, id, open) {
        const control = { id, open };
        controls.set(action, control);
        return () => { if (controls.get(action) === control) controls.delete(action); };
      },
    };
  });
  return <WorkItemActionsProvider value={{ ...actions, ...lifecycle, ...reminders, registerLifecycle, registerReminders }}>
    {children}
  </WorkItemActionsProvider>;
}

export function usePageAction(action: PageAction, id: string, active: boolean | undefined, open: () => void) {
  const { registerPageAction } = useWorkItemActions();
  useLayoutEffect(() => {
    if (active) return registerPageAction?.(action, id, open);
  }, [action, id, active, open, registerPageAction]);
}

export const PRIORITIES: WorkItem['priority'][] = [1, 2, 3, 4, 0];

/* A selection bar edit: a field the bar writes itself, or a reminder it
   sends through WorkItemRemindHost. */
type BulkPatch = { priority: WorkItem['priority'] } | { due: string | null } | { until: string };
type BulkEdit = 'priority' | 'due' | 'remind';

function editOf(patch: BulkPatch): BulkEdit {
  return 'priority' in patch ? 'priority' : 'due' in patch ? 'due' : 'remind';
}

/* The failure row's name for each edit. */
const EDIT_LABELS: Record<BulkEdit, string> = { priority: 'selection.priority', due: 'selection.due', remind: 'keys.remind' };

interface FailedEdit {
  ids: string[];
  patch: BulkPatch;
}

/* The bar's actions that some work items can't take: Close, Drop, and
   Remind me later. */
export type BlockableAction = 'done' | 'drop' | 'remind';

interface BulkBarProps {
  ids: readonly string[];
  onClear: () => void;
  titleOf?: (id: string) => string;
  blockedTitles?: (ids: readonly string[], action: BlockableAction) => string[];
  /* Every selected item is a to-do, which Close marks done, so the bar
     names it Mark done, as the to-do's page does. */
  todos?: boolean;
}

/* The IDs whose field edit failed. */
async function patchEach(targets: readonly string[], patch: Exclude<BulkPatch, { until: string }>): Promise<string[]> {
  const results = await Promise.allSettled(targets.map(id => patchWorkItem(id, patch)));
  return targets.filter((_, index) => results[index].status === 'rejected');
}

export function WorkItemBulkBar({ ids, onClear, titleOf, blockedTitles, todos = false }: BulkBarProps) {
  const { t } = useTranslation('factoryInbox');
  const actions = useWorkItemActions();
  const [dateOpen, setDateOpen] = useState(false);
  const [date, setDate] = useState('');
  const [busy, setBusy] = useState(false);
  const running = useRef(false);
  const [failures, setFailures] = useState<FailedEdit[]>([]);

  async function apply(targets: readonly string[], patch: BulkPatch) {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setDateOpen(false);
    try {
      const failedIds = 'until' in patch
        ? await (actions.setReminder?.(targets, patch.until) ?? [...targets])
        : await patchEach(targets, patch);
      const edited = new Set(targets);
      setFailures(previous => {
        const remaining: FailedEdit[] = [];
        for (const failure of previous) {
          if (editOf(failure.patch) !== editOf(patch)) {
            remaining.push(failure);
            continue;
          }
          const unresolved = failure.ids.filter(id => !edited.has(id));
          if (unresolved.length) remaining.push({ ids: unresolved, patch: failure.patch });
        }
        if (failedIds.length) remaining.push({ ids: failedIds, patch });
        return remaining;
      });
    } finally {
      running.current = false;
      setBusy(false);
    }
  }

  /* Clearing the selection dismisses its editor. An outstanding write can still
     report a failure here after the user clears the list. */
  if (ids.length === 0 && dateOpen) setDateOpen(false);
  if (ids.length === 0 && !failures.length) return null;
  const closeTitles = actions.close && formatList(blockedTitles?.(ids, 'done') ?? []);
  const dropTitles = actions.drop && formatList(blockedTitles?.(ids, 'drop') ?? []);
  const remindTitles = actions.remind && formatList(blockedTitles?.(ids, 'remind') ?? []);
  const closeReason = closeTitles && t(todos ? 'selection.cannotMarkDone' : 'selection.cannotClose', { titles: closeTitles });
  const dropReason = dropTitles && t('selection.cannotDrop', { titles: dropTitles });
  const remindReason = remindTitles && t('selection.cannotRemind', { titles: remindTitles });
  const moveBlocked = closeTitles && closeTitles === dropTitles
    ? t(todos ? 'selection.cannotMarkDoneOrDrop' : 'selection.cannotCloseOrDrop', { titles: closeTitles })
    : [closeReason, dropReason].filter(Boolean).join(' ');
  const blocked = [moveBlocked, remindReason].filter(Boolean).join(' ');
  const count = t('selection.count', { count: ids.length });
  /* 20px under the last row, and pinned to the pane's foot only while the list runs past it. */
  return <div data-work-item-selection="" className="sticky bottom-1 z-10 mx-auto mt-5 flex max-w-full flex-col items-center gap-1.5 pb-1">
    {ids.length > 0 && <div role="group" aria-label={count} aria-busy={busy || undefined}
      className="flex flex-wrap items-center gap-1.5 rounded-xl border border-solid border-[var(--line-2)] bg-surface-2 py-2 ps-3.5 pe-2 shadow-lg">
      <button type="button" disabled={busy} aria-label={t('selection.clear')} title={t('selection.clear')}
        aria-keyshortcuts="Escape" onClick={onClear}
        className="me-1 cursor-pointer rounded border-0 bg-transparent p-0 text-[13px] font-medium text-ink focus-visible:outline-accent">{count}</button>
      <Menu trigger={<Button size="sm" disabled={busy} title={t('selection.setPriority')}>{t('selection.priority')}<ChevronDown aria-hidden size={14} /></Button>}
        ariaLabel={t('selection.priority')} items={PRIORITIES.map(priority => ({
          id: String(priority),
          icon: <PriorityMark priority={priority} />,
          label: priority === 0 ? t('selection.noPriority') : t('priority.' + priority),
          onClick: () => { void apply(ids, { priority }); },
        }))} />
      <Button size="sm" disabled={busy} title={t('selection.setDue')} aria-expanded={dateOpen}
        onClick={() => { setDate(''); setDateOpen(!dateOpen); }}>{t('selection.due')}<ChevronDown aria-hidden size={14} /></Button>
      {actions.remind && <Button size="sm" disabled={busy || Boolean(remindReason)} title={remindReason || t('selection.remind')}
        onClick={() => actions.remind?.(ids, until => { void apply(ids, { until }); })}>{t('selection.remind')}</Button>}
      {(actions.combine || actions.close || actions.drop) && <span aria-hidden className="mx-0.5 h-5 w-px bg-line" />}
      {actions.combine && <Button size="sm" disabled={busy || ids.length < 2} onClick={() => actions.combine?.(ids)}>{t('selection.combine')}</Button>}
      {actions.close && <Button size="sm" disabled={busy || Boolean(closeReason)} title={closeReason || t(todos ? 'selection.markDone' : 'selection.close')}
        aria-label={t(todos ? 'todoPage.markDone' : 'keys.close')} aria-keyshortcuts="E" onClick={() => actions.close?.(ids)}>
        {t(todos ? 'selection.markDone' : 'selection.close')}</Button>}
      {actions.drop && <Button size="sm" variant="danger" disabled={busy || Boolean(dropReason)} title={dropReason || t('selection.drop')} aria-label={t('keys.drop')} aria-keyshortcuts="X" onClick={() => actions.drop?.(ids)}>{t('selection.drop')}</Button>}
    </div>}
    {ids.length > 0 && (blocked
      ? <span role="status" className="max-h-16 max-w-full overflow-y-auto break-words px-2 text-center text-xs text-ink">{blocked}</span>
      : <span className="text-center text-xs text-ink-3">{t('selection.hint')}</span>)}
    {ids.length > 0 && dateOpen && <form className="flex flex-wrap items-center gap-2" onSubmit={event => {
      event.preventDefault();
      if (date) void apply(ids, { due: date });
    }}>
      <Input type="date" size="sm" value={date} onChange={setDate} aria-label={t('selection.due')} />
      <Button type="submit" size="sm" disabled={!date}>{t('selection.apply')}</Button>
      <Button size="sm" variant="subtle" onClick={() => { void apply(ids, { due: null }); }}>{t('selection.clearDue')}</Button>
    </form>}
    {failures.map(failed => <div key={editOf(failed.patch) + ':' + failed.ids[0]} role="alert" className="flex flex-wrap items-center gap-2 text-sm">
      {t(EDIT_LABELS[editOf(failed.patch)])} · {t('selection.failed', { titles: formatList(failed.ids.map(id => titleOf?.(id) ?? id)) })}
      <Button size="sm" disabled={busy} onClick={() => { void apply(failed.ids, failed.patch); }}>{t('selection.retry')}</Button>
    </div>)}
  </div>;
}
