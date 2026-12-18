import { useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { formatList, useTranslation } from '../../../lib/i18n';
import { factoryLaunch } from '../../../platform/host';
import { agentNamesTogether } from '../agents/agentNames';
import { useToastManager } from '../../components/ui/Toast';
import { useWorkItemActions, type ConfirmedAsk, type LifecycleActions } from '../keys/workItemActions';
import { requestTodoStart } from '../start/todoStart';
import { initialChoice, WorkItemCloseDialog, type CloseDialogState } from './WorkItemCloseDialog';
import { lifecycleJournal, type LifecycleOperation, type PendingCheck, type SelectedStop } from './workItemLifecycleJournal';
import { canMoveWorkItem } from './inboxModel';
import { reopenWorkItem, transition, undoTransition, WorkItemRestoreConflict, type CloseAction, type CloseCheck } from './workItemLifecycle';
import type { FactoryInbox } from './useFactoryInbox';

const pendingKey = (id: string, pending: PendingCheck) => JSON.stringify([id, pending.reason, pending.changed_seq]);
const hasLocalChanges = (check: CloseCheck) => Boolean(check.uncommitted_files.length || check.unpushed_branches.length);
/* Whether Close's checks found nothing but the ask whose own confirm asked
   for the close and the agent that asked it, such as a sign-off's Stop here
   on its open sign-off and the agent that waits on it. */
const foundOnly = (check: CloseCheck, confirmed: ConfirmedAsk) => !hasLocalChanges(check) && !check.unavailable.length
  && check.open_asks.every(ask => ask.ask_id === confirmed.ask_id)
  && check.running_agents.every(agent => confirmed.session_ids.includes(agent.session_id));

/* Mounted once per account and snapshot epoch. Losing the store cancels dialogs,
   pending fetches, Undo callbacks, and stop dispatches belonging to that store. */
type LifecycleInbox = Pick<FactoryInbox, 'latest' | 'applyUpdates'> & {
  load: Pick<FactoryInbox['load'], 'retry' | 'stale' | 'failed' | 'live' | 'snapshot'>;
};
export function WorkItemLifecycleHost({ inbox, showPending, storeKey }: {
  inbox: LifecycleInbox; showPending: boolean; storeKey: string;
}) {
  const { t } = useTranslation('factoryInbox');
  const toast = useToastManager();
  const { registerLifecycle } = useWorkItemActions();
  const journal = useMemo(() => lifecycleJournal(storeKey), [storeKey]);
  const [wake, setWake] = useState(0);
  const delayed = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const scope = useRef<AbortController | null>(null);
  const inFlight = useRef(false);
  const [busy, setBusy] = useState(false);
  const [dialog, setDialog] = useState<CloseDialogState | null>(null);
  const presented = useRef(new Set<string>());
  const announced = useRef(new Set<string>());
  const waitingFor = useRef(new Map<string, CloseCheck['results'][number]>());
  /* The ask each Close by its own confirm came from, by operation id (ConfirmedAsk). */
  const confirmedAsks = useRef(new Map<string, ConfirmedAsk>());
  const itemOf = (id: string) => inbox.latest.find(({ item }) => item.id === id)?.item;
  const titleOf = (id: string) => itemOf(id)?.title ?? id;

  useLayoutEffect(() => {
    const controller = new AbortController();
    scope.current = controller;
    const timers = delayed.current;
    return () => {
      controller.abort();
      for (const timer of timers.values()) clearTimeout(timer);
      timers.clear();
    };
  }, []);

  useEffect(() => journal.listen(() => setWake(value => value + 1)), [journal]);

  /* Names a to-do as a to-do when every item the failed request moved is one. */
  function failure(cause: unknown, ids: readonly string[], id?: string) {
    const todos = ids.length > 0 && ids.every(item => itemOf(item)?.item_type === 'todo');
    toast.add({ id, title: t(todos ? 'lifecycle.todoFailure' : 'lifecycle.failure'), description: cause instanceof WorkItemRestoreConflict ? cause.message : undefined, type: 'danger' });
    inbox.load.retry();
  }

  function retryLater(key: string) {
    if (delayed.current.has(key)) return;
    delayed.current.set(key, setTimeout(() => {
      delayed.current.delete(key);
      setWake(n => n + 1);
    }, 3000));
  }

  async function run(runRequest: (signal: AbortSignal) => Promise<void>, ids: readonly string[], onFailure?: () => void, failureId?: string) {
    const signal = scope.current?.signal;
    if (!signal || signal.aborted || inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    try { await runRequest(signal); }
    catch (cause) { if (!signal.aborted) { onFailure?.(); failure(cause, ids, failureId); } }
    finally {
      if (scope.current?.signal === signal) {
        inFlight.current = false;
        if (!signal.aborted) setBusy(false);
      }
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
    const items = bulk ? await undoTransition(id, signal) : await reopenWorkItem(id, signal);
    if (!signal.aborted) refreshAfterChange(items);
  }

  function showUndo(operation: LifecycleOperation, check: CloseCheck, signal: AbortSignal) {
    const token = check.undo_token;
    if (!token || check.kind !== 'transition' || operation.pending || signal.aborted) return;
    if (announced.current.has(operation.operation_id)) return;
    /* A to-do's Done is Mark done. Its Undo, like a Drop's, returns the to-do to Draft. */
    const markedDone = operation.action === 'done' && operation.ids.every(id => itemOf(id)?.item_type === 'todo');
    announced.current.add(operation.operation_id);
    const close = () => toast.close(toastId);
    let restoring = false;
    const toastId = toast.add({
      id: 'factory-lifecycle-' + operation.operation_id,
      title: t(markedDone ? 'lifecycle.markedDone' : operation.action === 'drop' ? 'lifecycle.dropped' : 'lifecycle.closed', {
        titles: formatList(check.results.map(row => row.title)),
      }),
      timeout: 10000,
      onRemove: () => signal.removeEventListener('abort', close),
      actionProps: { children: t('lifecycle.undo'), onClick: async () => {
        if (restoring || signal.aborted) return;
        restoring = true;
        try {
          await restore(token, true, signal);
          if (!signal.aborted) close();
        } catch (cause) { if (!signal.aborted) failure(cause, operation.ids); }
        finally { restoring = false; }
      } },
    });
    signal.addEventListener('abort', close, { once: true });
  }

  function chosenStops(state: CloseDialogState): SelectedStop[] {
    return state.check.running_agents.flatMap(agent => {
      const choice = state.choices[agent.session_id] ?? initialChoice(agent);
      if (choice === 'keep' || !agent.launch_seq || !agent.stop_capability) return [];
      const { session_id, work_item_id, launch_seq, harness, name } = agent;
      return [{ session_id, work_item_id, launch_seq, harness, name, choice }];
    });
  }

  function update(operation: LifecycleOperation, accepted?: CloseDialogState, replayOnly = false) {
    const journaled = !operation.pending || Boolean(operation.confirmation_token);
    /* A Close whose ask already asked for it confirms on its first check,
       with no dialog, when it found nothing else; each running agent then
       takes the choice the dialog opens on (initialChoice). A second check
       that still wants a confirm shows the dialog. */
    const confirmed = confirmedAsks.current.get(operation.operation_id);
    confirmedAsks.current.delete(operation.operation_id);
    let confirmedClose: CloseDialogState | null = null;
    const postpone = () => {
      retryLater(operation.operation_id);
      if (operation.pending) retryLater(pendingKey(operation.ids[0], operation.pending));
    };
    void run(signal => journal.exclusively(operation.operation_id, replayOnly, async () => {
      if (signal.aborted) return;
      // A pending notification can only request a preview. Any operation that might commit
      // is saved before the POST so an interrupted reply or Stop can recover in its own store.
      if (journaled && !replayOnly) journal.save(operation);
      const check = await transition(operation, signal, replayOnly);
      if (signal.aborted) return;
      if (check.kind === 'stale') {
        // A replay can also be stale because the original request never committed.
        // Let a still-current notification obtain a fresh preview in that case.
        if (operation.pending && !replayOnly) presented.current.add(pendingKey(operation.ids[0], operation.pending));
        if (journaled) journal.finish(operation.operation_id);
        setDialog(null);
        inbox.load.retry();
        return;
      }
      if (check.needs_confirm) {
        if (journaled) journal.finish(operation.operation_id);
        const choices: CloseDialogState['choices'] = {};
        for (const agent of check.running_agents) {
          const before = accepted?.check.running_agents.find(previous => previous.session_id === agent.session_id &&
            previous.work_item_id === agent.work_item_id && previous.launch_seq === agent.launch_seq &&
            previous.harness === agent.harness && previous.stop_capability === agent.stop_capability);
          const choice = before && accepted?.choices[agent.session_id];
          if (choice) choices[agent.session_id] = choice;
        }
        if (operation.pending) presented.current.add(pendingKey(operation.ids[0], operation.pending));
        const state: CloseDialogState = {
          operation, check, choices, changed: Boolean(accepted),
          view: hasLocalChanges(check) && !check.open_asks.length && !check.running_agents.length ? 'changes' : 'checks',
        };
        if (confirmed && !accepted && check.confirmation_token && foundOnly(check, confirmed)) confirmedClose = state;
        else setDialog(state);
        return;
      }
      setDialog(null);
      refreshAfterChange(check.results);
      // Keep the user's original choices until the window acknowledges its last dispatch.
      // Server replay checks the exact operation and launch, even after Undo or relaunch.
      const remaining = new Set(operation.stops);
      /* The dialog names a work item's running agents together, so each stop
         keeps the name its choice had there. */
      const stopNames = operation.stops.map(stop => agentNamesTogether(t, inbox.load.snapshot, [stop, ...check.running_agents.filter(agent =>
        agent.work_item_id === stop.work_item_id && agent.session_id !== stop.session_id)]
        .map(agent => ({ sessionId: agent.session_id, name: agent.name })))[0]);
      await Promise.all(operation.stops.map(async stop => {
        const eligible = check.running_agents.some(agent => agent.session_id === stop.session_id &&
          agent.work_item_id === stop.work_item_id && agent.launch_seq === stop.launch_seq && agent.harness === stop.harness &&
          agent.stop_capability === 'graceful');
        const stopped = eligible && await factoryLaunch.stop(stop.session_id, stop.launch_seq, stop.work_item_id, operation.operation_id)
          .catch(() => false);
        if (signal.aborted) return;
        if (!stopped && !replayOnly) toast.add({ type: 'danger', title: t('lifecycle.stopFailed', {
          name: stopNames[operation.stops.indexOf(stop)] }) });
        if (stopped || !eligible) {
          remaining.delete(stop);
          journal.save({ ...operation, stops: [...remaining] });
        }
      }));
      if (signal.aborted) return;
      if (remaining.size) postpone();
      else if (journaled) journal.finish(operation.operation_id);
      showUndo(operation, check, signal);
    }, postpone), operation.ids, () => {
      postpone();
      if (journaled) setDialog(null);
    }, 'factory-lifecycle-failure-' + (operation.pending ? pendingKey(operation.ids[0], operation.pending) : operation.operation_id))
      .then(() => {
        if (confirmedClose?.check.confirmation_token) update({ ...operation, confirmation_token: confirmedClose.check.confirmation_token,
          keep_branches: true, stops: chosenStops(confirmedClose) }, confirmedClose);
      });
  }

  function begin(action: CloseAction, ids: readonly string[], options: Pick<LifecycleOperation, 'pending' | 'close_handoff'> = {},
    confirmed?: ConfirmedAsk) {
    const operation_id = crypto.randomUUID();
    if (confirmed) confirmedAsks.current.set(operation_id, confirmed);
    update({ operation_id, action, ids, ...options, confirmation_token: null, keep_branches: true, stops: [] });
  }

  const commands = useRef<LifecycleActions | null>(null);
  useLayoutEffect(() => {
    /* Close and Drop wait for the live stream, as an answer does, so the
       checks read a store the window follows. */
    const allowed = (ids: readonly string[], action: CloseAction) => !dialog && inbox.load.live && ids.length > 0 &&
      ids.every(id => {
        const item = itemOf(id);
        return item && canMoveWorkItem(item, action);
      });
    const inspect = (id: string) => {
      const item = itemOf(id);
      if (!dialog && item?.pending_close) begin(item.state === 'dropped' ? 'drop' : 'done', [id],
        { pending: { reason: item.pending_close, changed_seq: item.changed_seq } });
    };
    commands.current = {
      close: (ids, handoff, confirmed) => {
        if (allowed(ids, 'done') && (!handoff || ids.length === 1)) begin('done', ids, { close_handoff: handoff },
          ids.length === 1 ? confirmed : undefined);
      },
      drop: ids => { if (allowed(ids, 'drop')) begin('drop', ids); },
      inspect,
      reopen: id => { if (!dialog) void run(signal => restore(id, false, signal), [id]); },
      /* A to-do's Done: the sidecar moves a Draft to-do with no checks, so no dialog opens. */
      markDone: id => { if (itemOf(id)?.item_type === 'todo' && allowed([id], 'done')) begin('done', [id]); },
      start: id => {
        const item = itemOf(id);
        if (item?.item_type === 'todo' && item.state === 'draft') requestTodoStart(item);
      },
    };
  });
  useLayoutEffect(() => {
    registerLifecycle?.({ close: (ids, handoff, confirmed) => commands.current?.close(ids, handoff, confirmed), drop: ids => commands.current?.drop(ids),
      reopen: id => commands.current?.reopen(id), inspect: id => commands.current?.inspect(id),
      markDone: id => commands.current?.markDone(id), start: id => commands.current?.start(id) });
    return () => registerLifecycle?.(undefined);
  }, [registerLifecycle]);

  const replay = useEffectEvent((operation: LifecycleOperation) => update(operation, undefined, true));
  useEffect(() => {
    const pending = inbox.latest.filter(({ item }) => item.pending_close);
    const keyOf = ({ item }: typeof pending[number]) => pendingKey(item.id, { reason: item.pending_close!, changed_seq: item.changed_seq });
    const active = new Set(pending.map(keyOf));
    for (const seen of presented.current) if (!active.has(seen)) presented.current.delete(seen);
    /* A replay can commit, so it waits for the live stream too. */
    if (dialog || busy || inFlight.current || inbox.load.stale || inbox.load.failed || !inbox.load.live) return;
    const outstanding = journal.next(id => delayed.current.has(id));
    if (outstanding) { replay(outstanding); return; }
    const next = showPending && pending.find(row => !presented.current.has(keyOf(row)) && !delayed.current.has(keyOf(row)));
    if (next) commands.current?.inspect(next.item.id);
  }, [journal, inbox.latest, inbox.load.stale, inbox.load.failed, inbox.load.live, showPending, dialog, busy, wake]);

  if (!dialog) return null;
  return <WorkItemCloseDialog state={dialog} busy={busy} live={inbox.load.live} snapshot={inbox.load.snapshot} titleOf={titleOf}
    cancel={() => { if (!inFlight.current) setDialog(null); }}
    choose={(id, choice) => setDialog({ ...dialog, choices: { ...dialog.choices, [id]: choice } })}
    show={view => { if (!inFlight.current) setDialog({ ...dialog, view }); }}
    proceed={() => {
      /* Each of Proceed's requests can commit the Close or Drop. Only the
         delete confirm's Delete gives up the unpushed branches. */
      if (inFlight.current || !inbox.load.live) return;
      if (dialog.check.unavailable.length) update({ ...dialog.operation, confirmation_token: null, keep_branches: true, stops: [] }, dialog);
      else if (dialog.view === 'checks' && hasLocalChanges(dialog.check)) setDialog({ ...dialog, view: 'changes' });
      else if (dialog.check.confirmation_token) update({ ...dialog.operation, confirmation_token: dialog.check.confirmation_token,
        keep_branches: dialog.view !== 'delete', stops: chosenStops(dialog) }, dialog);
    }} />;
}
