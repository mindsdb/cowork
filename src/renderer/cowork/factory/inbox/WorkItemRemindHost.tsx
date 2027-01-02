/*
 * Remind me later on work items. Z on a focused row in Work items, Z on a
 * work item's page and the selection bar's Remind me later open the shared
 * menu of times (RemindLaterMenu), and a pick puts one reminder per work
 * item. A work item page's Clear reminder takes one off. Each write reads the
 * snapshot again, which moves the work item out of the side bar and the Open
 * tab, or back. Mounted once per account and snapshot epoch, beside
 * WorkItemLifecycleHost, so a store change drops an open menu.
 */
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  isWorkItemSnoozeRefusal, WORK_ITEM_SNOOZE_REFUSAL_STATUS, type WorkItemSnoozeRefusal,
} from '../../../../shared/factory-contract';
import { formatList, useTranslation } from '../../../lib/i18n';
import { useToastManager } from '../../components/ui/Toast';
import { askProjectionKey } from '../asks/types';
import { useWorkItemActions, type ReminderActions } from '../keys/workItemActions';
import { libraryRemindTimes, RemindLaterMenu } from '../RemindLaterMenu';
import { snoozeWorkItem, WorkItemPatchError } from '../workItems';
import { canRemindWorkItem, everyAsk } from './inboxModel';
import type { FactoryInbox, InboxLoad } from './useFactoryInbox';

/* The element a page marks for the menu to open beside when nothing in it
   has focus, as after Z on the page itself. */
export const REMIND_ANCHOR_ATTRIBUTE = 'data-remind-anchor';

/* The menu opens beside what had focus: the row for Z, the selection bar's
   button for its click. An item of another menu, as the work item page's
   More, leaves the page as that menu closes, so the menu opens beside that
   menu's button, which names the closing menu in `aria-controls` (Base UI's
   Menu.Trigger), and a pick puts focus back on it. Z on a page with nothing
   focused opens it beside the shown page's reminder spot. */
function menuAnchor(): HTMLElement | null {
  const focused = document.activeElement;
  if (focused instanceof HTMLElement && focused !== document.body) {
    const menu = focused.closest('[role="menu"]');
    if (!menu) return focused;
    const trigger = menu.id ? document.querySelector<HTMLElement>(`[aria-controls="${CSS.escape(menu.id)}"]`) : null;
    if (trigger) return trigger;
  }
  return document.querySelector<HTMLElement>(`[data-factory-key-view] [${REMIND_ANCHOR_ATTRIBUTE}]`);
}

/* Why one work item's write failed: the sidecar's snooze route refused it
   for good (WORK_ITEM_SNOOZE_REFUSAL_STATUS), or it may succeed when tried
   again. */
type ReminderFailure = WorkItemSnoozeRefusal | 'retryable';

function failureOf(cause: unknown): ReminderFailure {
  return cause instanceof WorkItemPatchError && isWorkItemSnoozeRefusal(cause.code)
    && cause.status === WORK_ITEM_SNOOZE_REFUSAL_STATUS[cause.code] ? cause.code : 'retryable';
}

interface Picker {
  ids: readonly string[];
  anchor: HTMLElement | null;
  /* The selection bar takes the pick, so it reports a failure in its own row. */
  onPick?: (until: string) => void;
}

/* The registered actions, and the menu's pick, which sends or hands the
   time to the caller that asked for it. */
interface RemindCommands extends ReminderActions {
  pick: (chosen: Picker, until: string) => void;
}

type RemindInbox = Pick<FactoryInbox, 'latest' | 'applyUpdates' | 'markAsksSeen'> & { load: Pick<InboxLoad, 'retry' | 'snapshot'> };

export function WorkItemRemindHost({ inbox }: { inbox: RemindInbox }) {
  const { t } = useTranslation('factoryInbox');
  const toast = useToastManager();
  const { registerReminders } = useWorkItemActions();
  const [picker, setPicker] = useState<Picker | null>(null);
  /* Each write's work item, by ID, as the PUT answered it: its `updated_at`. */
  const waitingFor = useRef(new Map<string, string>());

  /* The actions this host registers stay the same functions and read the
     latest inbox, translator and toast manager through this one. */
  const commands = useRef<RemindCommands | null>(null);
  useLayoutEffect(() => {
    const entryOf = (id: string) => inbox.latest.find(({ item }) => item.id === id);
    const titles = (ids: readonly string[]) => formatList(ids.map(id => entryOf(id)?.item.title ?? id));
    /* Puts each reminder and reads the snapshot again. A refusal says why in
       a toast; the IDs of the other failures go back to the caller. */
    const setReminder = async (ids: readonly string[], until: string | null) => {
      const results = await Promise.allSettled(ids.map(id => snoozeWorkItem(id, until)));
      const failed = new Map<ReminderFailure, string[]>();
      results.forEach((result, index) => {
        const id = ids[index];
        if (result.status === 'fulfilled') {
          waitingFor.current.set(id, result.value.updated_at);
          /* A work item reminded later takes its asks with it, which the
             user has seen, so they don't count as new when it comes back. */
          const entry = entryOf(id);
          if (until !== null && entry) inbox.markAsksSeen(everyAsk(entry).map(askProjectionKey));
          return;
        }
        const kind = failureOf(result.reason);
        failed.set(kind, [...(failed.get(kind) ?? []), id]);
      });
      const closed = failed.get('work_item_closed');
      if (closed) toast.add({ type: 'danger', title: t('reminder.closed', { titles: titles(closed), count: closed.length }) });
      if (failed.has('until_out_of_range')) toast.add({ type: 'danger', title: t('reminder.outOfRange') });
      inbox.load.retry();
      return failed.get('retryable') ?? [];
    };
    /* A write no caller reports on says a retryable failure in a toast. */
    const send = async (ids: readonly string[], until: string | null) => {
      if ((await setReminder(ids, until)).length) {
        toast.add({ type: 'danger', title: t(until === null ? 'reminder.clearFailed' : 'reminder.failed') });
      }
    };
    commands.current = {
      /* A closed work item takes no reminder, so the menu opens only when every one is open. */
      remind: (ids, onPick) => {
        if (ids.length && ids.every(id => { const entry = entryOf(id); return entry && canRemindWorkItem(entry.item); })) {
          setPicker({ ids: [...ids], anchor: menuAnchor(), onPick });
        }
      },
      setReminder,
      clearReminder: id => { void send([id], null); },
      pick: (chosen, until) => {
        if (chosen.onPick) chosen.onPick(until);
        else void send(chosen.ids, until);
      },
    };
  });
  useLayoutEffect(() => {
    registerReminders?.({
      remind: (ids, onPick) => commands.current?.remind(ids, onPick),
      setReminder: (ids, until) => commands.current?.setReminder(ids, until) ?? Promise.resolve([...ids]),
      clearReminder: id => commands.current?.clearReminder(id),
    });
    return () => registerReminders?.(undefined);
  }, [registerReminders]);

  /* The menu puts focus back on the row it opened from, and a list that has
     keyboard focus holds what it showed before the write. Advance that hold
     once the snapshot holds each write, or a later change to its work item.
     The check reads the snapshot's own rows: a Close's move, which the
     entries lay over the snapshot (withMoves), gives its work item the
     click's time before the snapshot holds the reminder. */
  useEffect(() => {
    if (!waitingFor.current.size) return;
    let advanced = false;
    for (const item of inbox.load.snapshot?.work_items ?? []) {
      const written = waitingFor.current.get(item.id);
      if (written === undefined || Date.parse(item.updated_at) < Date.parse(written)) continue;
      waitingFor.current.delete(item.id);
      advanced = true;
    }
    if (advanced) inbox.applyUpdates();
  });

  if (!picker) return null;
  return <RemindLaterMenu choices={libraryRemindTimes} anchor={picker.anchor} onClose={() => setPicker(null)}
    onPick={until => {
      setPicker(null);
      commands.current?.pick(picker, until.toISOString());
    }} />;
}
