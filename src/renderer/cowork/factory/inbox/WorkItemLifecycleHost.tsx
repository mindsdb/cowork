import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { formatList, useTranslation } from '../../../lib/i18n';
import { factoryLaunch } from '../../../platform/host';
import { useToastManager } from '../../components/ui/Toast';
import { useWorkItemActions, type LifecycleActions } from '../keys/workItemActions';
import { initialChoice, WorkItemCloseDialog, type CloseDialogState } from './WorkItemCloseDialog';
import { reopenWorkItem, transition, undoDrop, WorkItemRestoreConflict, type CloseAction, type CloseCheck } from './workItemLifecycle';
import type { FactoryInbox } from './useFactoryInbox';

const hasLocalChanges = (check: CloseCheck) => Boolean(check.uncommitted_files.length || check.unpushed_branches.length);

/* Mounted once per account and snapshot epoch. Losing the store cancels dialogs,
   pending fetches, Undo callbacks, and stop dispatches belonging to that store. */
type LifecycleInbox = Pick<FactoryInbox, 'latest' | 'applyUpdates'> & {
  load: Pick<FactoryInbox['load'], 'retry' | 'stale' | 'failed'>;
};
export function WorkItemLifecycleHost({ inbox, showPending }: { inbox: LifecycleInbox; showPending: boolean }) {
  const { t } = useTranslation('factoryInbox');
  const toast = useToastManager();
  const { registerLifecycle } = useWorkItemActions();
  const scope = useRef<AbortController | null>(null);
  const inFlight = useRef(false);
  const [busy, setBusy] = useState(false);
  const [dialog, setDialog] = useState<CloseDialogState | null>(null);
  const presented = useRef(new Set<string>());
  const waitingFor = useRef(new Map<string, CloseCheck['results'][number]>());
  const titleOf = (id: string) => inbox.latest.find(({ item }) => item.id === id)?.item.title ?? id;

  useLayoutEffect(() => {
    const controller = new AbortController();
    scope.current = controller;
    return () => controller.abort();
  }, []);

  function failure(cause: unknown) {
    toast.add({ title: t('lifecycle.failure'), description: cause instanceof WorkItemRestoreConflict ? cause.message : undefined, type: 'danger' });
    inbox.load.retry();
  }

  async function run(runRequest: (signal: AbortSignal) => Promise<void>) {
    const signal = scope.current?.signal;
    if (!signal || signal.aborted || inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    try { await runRequest(signal); }
    catch (cause) { if (!signal.aborted) failure(cause); }
    finally {
      inFlight.current = false;
      if (!signal.aborted) setBusy(false);
    }
  }

  function refreshAfterChange(items: CloseCheck['results']) {
    // A second action (especially Undo) can supersede a receipt before its snapshot arrives.
    for (const row of items) waitingFor.current.set(row.id, row);
    inbox.load.retry();
  }

  // Closing a dialog can restore focus and hold the previous list again while the GET
  // is in flight. Advance that hold when the snapshot includes this mutation or a later edit.
  useEffect(() => {
    if (!waitingFor.current.size) return;
    let advanced = false;
    for (const { item } of inbox.latest) {
      const receipt = waitingFor.current.get(item.id);
      if (!receipt) continue;
      const delta = Date.parse(item.updated_at) - Date.parse(receipt.updated_at);
      if (delta > 0 || (delta === 0 && item.state === receipt.state)) {
        waitingFor.current.delete(item.id);
        advanced = true;
      }
    }
    if (advanced) inbox.applyUpdates();
  });

  async function restore(id: string, bulk: boolean, signal: AbortSignal) {
    const items = bulk ? await undoDrop(id, signal) : await reopenWorkItem(id, signal);
    if (!signal.aborted) refreshAfterChange(items);
  }

  function dropped(check: CloseCheck, signal: AbortSignal) {
    const token = check.undo_token;
    if (!token || signal.aborted) return;
    const close = () => toast.close(toastId);
    const toastId = toast.add({
      title: t('lifecycle.dropped', { titles: formatList(check.results.map(row => row.title)) }),
      timeout: 10000,
      onRemove: () => signal.removeEventListener('abort', close),
      actionProps: { children: t('lifecycle.undo'), onClick: () => {
        if (inFlight.current || signal.aborted) return;
        void run(async current => {
          await restore(token, true, current);
          if (!current.aborted) close();
        });
      } },
    });
    signal.addEventListener('abort', close, { once: true });
  }

  function update(action: CloseAction, ids: readonly string[], accepted: CloseDialogState | null = null) {
    void run(async signal => {
      const check = await transition(action, ids, accepted?.check.confirmation_token ?? null, signal);
      if (signal.aborted) return;
      if (check.needs_confirm) {
        setDialog({
          ids, action, check, choices: {}, changed: accepted !== null,
          changes: hasLocalChanges(check) && !check.open_asks.length && !check.running_agents.length,
        });
        return;
      }
      setDialog(null);
      refreshAfterChange(check.results);
      if (action === 'drop') dropped(check, signal);
      /* A successful Done releases its asks before Stop. Drop preserves ordinary permission
         asks, which the user can answer from the retained agent while a graceful Stop waits. */
      if (accepted) await Promise.all(accepted.check.running_agents.map(async agent => {
        const choice = accepted.choices[agent.session_id] ?? initialChoice(agent);
        if (choice === 'keep' || signal.aborted) return;
        const committed = check.running_agents.find(row => row.work_item_id === agent.work_item_id && row.session_id === agent.session_id);
        if (!committed) return;
        let stopped = false;
        if (agent.launch_seq !== null && committed.launch_seq === agent.launch_seq && committed.harness === agent.harness) {
          stopped = await (choice === 'now'
            ? factoryLaunch.stopNow(agent.session_id, false, false, agent.launch_seq, agent.work_item_id)
            : factoryLaunch.stop(agent.session_id, agent.launch_seq, agent.work_item_id)).catch(() => false);
        }
        if (!stopped && !signal.aborted) toast.add({ type: 'danger', title: t('lifecycle.stopFailed', { name: agent.name }) });
      }));
    });
  }

  const commands = useRef<LifecycleActions | null>(null);
  useLayoutEffect(() => {
    const allowed = (ids: readonly string[]) => !dialog && ids.length > 0;
    commands.current = {
      close: ids => { if (allowed(ids)) update('done', ids); },
      drop: ids => { if (allowed(ids)) update('drop', ids); },
      reopen: id => { if (!dialog) void run(signal => restore(id, false, signal)); },
    };
  });
  useLayoutEffect(() => {
    registerLifecycle?.({ close: ids => commands.current?.close(ids), drop: ids => commands.current?.drop(ids),
      reopen: id => commands.current?.reopen(id) });
    return () => registerLifecycle?.(undefined);
  }, [registerLifecycle]);

  useEffect(() => {
    const pending = inbox.latest.filter(({ item }) => item.pending_close);
    const keyOf = ({ item }: typeof pending[number]) => JSON.stringify([item.id, item.pending_close]);
    const active = new Set(pending.map(keyOf));
    for (const seen of presented.current) if (!active.has(seen)) presented.current.delete(seen);
    if (!showPending || dialog || busy || inFlight.current || inbox.load.stale || inbox.load.failed) return;
    const next = pending.find(row => !presented.current.has(keyOf(row)));
    if (!next) return;
    presented.current.add(keyOf(next));
    const act = next.item.state === 'dropped' ? 'drop' : 'close';
    commands.current?.[act]([next.item.id]);
  }, [inbox.latest, inbox.load.stale, inbox.load.failed, showPending, dialog, busy]);

  if (!dialog) return null;
  return <WorkItemCloseDialog state={dialog} busy={busy} titleOf={titleOf}
    cancel={() => { if (!inFlight.current) setDialog(null); }}
    choose={(id, choice) => setDialog({ ...dialog, choices: { ...dialog.choices, [id]: choice } })}
    proceed={() => {
      if (inFlight.current) return;
      if (dialog.check.unavailable.length) update(dialog.action, dialog.ids);
      else if (!dialog.changes && hasLocalChanges(dialog.check)) setDialog({ ...dialog, changes: true });
      else if (dialog.check.confirmation_token) update(dialog.action, dialog.ids, dialog);
    }} />;
}
