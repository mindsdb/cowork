/*
 * Remind me later on work items. Z on a focused row in Work items, Z on a
 * work item's page and the selection bar's Remind me later open the shared
 * menu of times (RemindLaterMenu), and a pick puts one reminder per work
 * item. A work item page's Clear reminder takes one off. Each write reads the
 * snapshot again, which moves the work item out of the side bar and the Open
 * tab, or back. Mounted once per account and snapshot epoch, beside
 * WorkItemLifecycleHost, so a store change drops an open menu.
 */
import { useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from '../../../lib/i18n';
import { useToastManager } from '../../components/ui/Toast';
import { useWorkItemActions } from '../keys/workItemActions';
import { libraryRemindTimes, RemindLaterMenu } from '../RemindLaterMenu';
import { snoozeWorkItem } from '../workItems';
import type { InboxLoad } from './useFactoryInbox';

/* The element a page marks for the menu to open beside when nothing in it
   has focus, as after Z on the page itself. */
export const REMIND_ANCHOR_ATTRIBUTE = 'data-remind-anchor';

/* The menu opens beside what had focus: the row for Z, the selection bar's
   button for its click. Z on a page with nothing focused opens it beside the
   shown page's reminder spot. */
function menuAnchor(): HTMLElement | null {
  const focused = document.activeElement;
  if (focused instanceof HTMLElement && focused !== document.body) return focused;
  return document.querySelector<HTMLElement>(`[data-factory-key-view] [${REMIND_ANCHOR_ATTRIBUTE}]`);
}

export function WorkItemRemindHost({ load }: { load: Pick<InboxLoad, 'retry'> }) {
  const { t } = useTranslation('factoryInbox');
  const toast = useToastManager();
  const { registerReminders } = useWorkItemActions();
  const [picker, setPicker] = useState<{ ids: readonly string[]; anchor: HTMLElement | null } | null>(null);

  /* The writes read the latest translator, toast manager and retry, while the
     actions this host registers stay the same functions. */
  const send = useRef<(ids: readonly string[], until: string | null) => Promise<void>>(async () => {});
  useLayoutEffect(() => {
    send.current = async (ids, until) => {
      const results = await Promise.allSettled(ids.map(id => snoozeWorkItem(id, until)));
      if (results.some(result => result.status === 'rejected')) {
        toast.add({ type: 'danger', title: t(until === null ? 'reminder.clearFailed' : 'reminder.failed') });
      }
      load.retry();
    };
  });
  useLayoutEffect(() => {
    registerReminders?.({
      remind: ids => { if (ids.length) setPicker({ ids: [...ids], anchor: menuAnchor() }); },
      clearReminder: id => { void send.current([id], null); },
    });
    return () => registerReminders?.(undefined);
  }, [registerReminders]);

  if (!picker) return null;
  return <RemindLaterMenu choices={libraryRemindTimes} anchor={picker.anchor} onClose={() => setPicker(null)}
    onPick={until => {
      /* Focus goes back where it was, as a close without a pick leaves it. */
      if (picker.anchor?.isConnected) picker.anchor.focus({ preventScroll: true });
      setPicker(null);
      void send.current(picker.ids, until.toISOString());
    }} />;
}
