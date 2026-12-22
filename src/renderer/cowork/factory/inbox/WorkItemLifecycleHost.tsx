import { useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { formatList, useTranslation } from '../../../lib/i18n';
import { factoryLaunch } from '../../../platform/host';
import { agentNamesTogether } from '../agents/agentNames';
import { useToastManager } from '../../components/ui/Toast';
import { useWorkItemActions, type ConfirmedAsk, type LifecycleActions } from '../keys/workItemActions';
import { requestTodoStart } from '../start/todoStart';
import { initialChoice, WorkItemCloseDialog, type CloseDialogState } from './WorkItemCloseDialog';
import { lifecycleJournal, type LifecycleOperation, type PendingCheck, type SelectedStop } from './workItemLifecycleJournal';
import { canMoveWorkItem, isOpenWorkItem, runningAgents, stopKey } from './inboxModel';
import {
  reopenWorkItem, transition, undoTransition, WorkItemRestoreConflict, WorkItemTransitionRefused, type CloseAction, type CloseCheck,
  type LifecycleRow,
} from './workItemLifecycle';
import type { FactoryInbox, PendingMove, PendingMoves } from './useFactoryInbox';
import type { WorkItem } from '../workItems';

const pendingKey = (id: string, pending: PendingCheck) => JSON.stringify([id, pending.reason, pending.changed_seq]);
const hasLocalChanges = (check: CloseCheck) => Boolean(check.uncommitted_files.length || check.unpushed_branches.length);
/* Whether Close's checks found nothing but the ask whose own confirm asked
   for the close and the agent that asked it, such as a sign-off's Stop here
   on its open sign-off and the agent that waits on it. */
const foundOnly = (check: CloseCheck, confirmed: ConfirmedAsk) => !hasLocalChanges(check) && !check.unavailable.length
  && check.open_asks.every(ask => ask.ask_id === confirmed.ask_id)
  && check.running_agents.every(agent => confirmed.session_ids.includes(agent.session_id));

/* The Undo toast closes this long before the close's undo_until, the time
   the sidecar stops keeping the work items' folders, so an Undo the toast
   offers always finds every folder. */
const UNDO_ENDS_EARLY_MS = 1000;

/* The open state `item` is in, which a Drop keeps as dropped_from; null in
   any other state. */
function openState(item: Pick<WorkItem, 'state'> | undefined): PendingMove['dropped_from'] {
  return item && isOpenWorkItem(item) ? item.state : null;
}

/* What a Close or Drop sets on each of its work items, as `_commit` in
   cowork-server's cowork/factory/work_item_lifecycle.py does, at the click's
   time `at`. A Drop keeps the open state each item leaves, so a Reopen
   before the snapshot moves the item back to it. */
function closeMoves(action: CloseAction, ids: readonly string[], itemOf: (id: string) => Pick<WorkItem, 'state'> | undefined,
  at: string): PendingMoves {
  return new Map(ids.map((id): [string, PendingMove] => [id, action === 'done'
    ? { state: 'done', closed_reason: 'done', dropped_from: null, updated_at: at }
    : { state: 'dropped', closed_reason: 'dropped', dropped_from: openState(itemOf(id)), updated_at: at }]));
}

/* A work item as a Reopen or an Undo reads it: a snapshot's row or an
   answer's row. */
type Reopened = Pick<LifecycleRow, 'id' | 'item_type' | 'state'> & { dropped_from?: PendingMove['dropped_from'] };

/* The state Reopen or Undo gives a done or dropped item, as `_commit` sets
   it: a to-do goes back to Draft, a done work item to In progress, and a
   dropped work item to the state it was dropped from (dropped_from). From a
   sidecar that sends no dropped_from, a dropped work item moves only with
   the snapshot after the answer. */
function reopenMove(item: Reopened, at: string): PendingMove | null {
  const state = item.item_type === 'todo' ? 'draft' : item.state === 'done' ? 'in_progress' : item.dropped_from;
  return state ? { state, closed_reason: null, dropped_from: null, updated_at: at } : null;
}

/* The moves of a Reopen or Undo of `items`, at the click's time. */
function reopenMoves(items: readonly Reopened[]): PendingMoves {
  const at = new Date().toISOString();
  return new Map(items.flatMap((item): [string, PendingMove][] => {
    const move = reopenMove(item, at);
    return move ? [[item.id, move]] : [];
  }));
}

/* What a request shows from the click: its work items' moves, and the
   agents whose Stop it asks for, which keep no closed item under In
   progress. */
interface Shown {
  moves: PendingMoves;
  stopping: readonly string[];
}
const NO_MOVES: PendingMoves = new Map();
const shownMoves = (moves: PendingMoves): Shown => ({ moves, stopping: [] });

/* A request's answer for one work item, and the move the request showed it
   in, which stays until a snapshot carries the answer or a later edit. */
interface Receipt {
  row: LifecycleRow;
  move: PendingMove | undefined;
}

interface RunOptions {
  /* Runs before the failure toast when the request fails. */
  onFailure?: () => void;
  /* The failure toast's id, so a request that fails again shows one toast. */
  failureId?: string;
  /* Sends the request at once, beside any request in flight, rather than
     after every request before it. */
  now?: boolean;
  /* Runs once the request ends and its work items take clicks again. */
  onDone?: () => void;
}

/* Mounted once per account and snapshot epoch. Losing the store cancels dialogs,
   pending fetches, Undo callbacks, and stop dispatches belonging to that store. */
type LifecycleInbox = Pick<FactoryInbox, 'latest' | 'applyUpdates' | 'moveItems' | 'clearMoves'> & {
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
  /* The requests run one after another, each once every request before it
     ends (`run`): `line` is the end of the last one, null once it ends.
     `claimed` holds the work item ids of each request in flight or waiting
     there, and a click on one of them does nothing. */
  const line = useRef<Promise<void> | null>(null);
  const claimed = useRef(new Set<string>());
  const [claimedIds, setClaimedIds] = useState<ReadonlySet<string>>(() => new Set());
  const busy = claimedIds.size > 0;
  /* The confirms the answers asked for, by operation. The first shows; a
     confirm another operation's answer asks for while one shows waits
     behind it. */
  const [dialogs, setDialogs] = useState<readonly CloseDialogState[]>([]);
  const dialog = dialogs[0] ?? null;
  const presented = useRef(new Set<string>());
  const announced = useRef(new Set<string>());
  const waitingFor = useRef(new Map<string, Receipt>());
  /* The ask each Close by its own confirm came from, by operation id (ConfirmedAsk). */
  const confirmedAsks = useRef(new Map<string, ConfirmedAsk>());
  const entryOf = (id: string) => inbox.latest.find(({ item }) => item.id === id);
  const itemOf = (id: string) => entryOf(id)?.item;
  const titleOf = (id: string) => itemOf(id)?.title ?? id;
  const todosOnly = (ids: readonly string[]) => ids.length > 0 && ids.every(item => itemOf(item)?.item_type === 'todo');
  /* Every move and Stop this host shows, so its unmount ends them: an
     answer it no longer waits for must not hold an item in a state the
     sidecar never saved. The next snapshot shows the items as they are. */
  const showing = useRef({ moves: new Map<string, PendingMove>(), stopping: new Set<string>() });
  const clearMovesRef = useRef(inbox.clearMoves);
  useLayoutEffect(() => { clearMovesRef.current = inbox.clearMoves; });
  useLayoutEffect(() => () => {
    clearMovesRef.current(showing.current.moves, [...showing.current.stopping]);
  }, []);
  function show({ moves, stopping }: Shown) {
    for (const [id, move] of moves) showing.current.moves.set(id, move);
    for (const id of stopping) showing.current.stopping.add(id);
    inbox.moveItems(moves, stopping);
  }
  function unshow({ moves, stopping }: Shown) {
    for (const [id, move] of moves) if (showing.current.moves.get(id) === move) showing.current.moves.delete(id);
    for (const id of stopping) showing.current.stopping.delete(id);
    inbox.clearMoves(moves, stopping);
  }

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

  /* Opens `next`'s confirm, in place of the one its operation asked for
     before. */
  function openDialog(next: CloseDialogState) {
    const id = next.operation.operation_id;
    setDialogs(open => (open.some(state => state.operation.operation_id === id)
      ? open.map(state => (state.operation.operation_id === id ? next : state)) : [...open, next]));
  }
  function closeDialog(operation: LifecycleOperation) {
    setDialogs(open => open.filter(state => state.operation.operation_id !== operation.operation_id));
  }
  /* Whether the request of `state`'s operation is in flight or waits. */
  const dialogBusy = (state: CloseDialogState) => state.operation.ids.some(id => claimed.current.has(id));

  /* Ends `moves`, those of a request that changed nothing: each item goes
     back to where the request before it left it while that request's
     snapshot is still on its way, else to where the snapshot shows it. */
  function putBack(shown: Shown) {
    unshow(shown);
    show(shownMoves(new Map([...shown.moves.keys()].flatMap((id): [string, PendingMove][] => {
      const earlier = waitingFor.current.get(id)?.move;
      return earlier ? [[id, earlier]] : [];
    }))));
  }

  /* Why the sidecar refused, in the failure toast's second line: the work
     item it already closed, or an Undo it no longer keeps. */
  function refusal(cause: unknown): string | undefined {
    if (cause instanceof WorkItemRestoreConflict) return cause.message;
    if (!(cause instanceof WorkItemTransitionRefused)) return undefined;
    if (cause.state === 'done') return t('lifecycle.alreadyDone');
    if (cause.state === 'dropped') return t('lifecycle.alreadyDropped');
    if (cause.state === 'undo_expired') return t('lifecycle.undoExpired');
    return undefined;
  }

  /* Puts back each item the failed request moved, and names a to-do as a
     to-do when every item the request moved is one. */
  function failure(cause: unknown, ids: readonly string[], shown: Shown, id?: string) {
    putBack(shown);
    toast.add({ id, title: t(todosOnly(ids) ? 'lifecycle.todoFailure' : 'lifecycle.failure'), description: refusal(cause), type: 'danger' });
    inbox.load.retry();
  }

  function retryLater(key: string) {
    if (delayed.current.has(key)) return;
    delayed.current.set(key, setTimeout(() => {
      delayed.current.delete(key);
      setWake(n => n + 1);
    }, 3000));
  }

  function claim(ids: readonly string[], held: boolean) {
    for (const id of ids) {
      if (held) claimed.current.add(id);
      else claimed.current.delete(id);
    }
    setClaimedIds(new Set(claimed.current));
  }

  /* Whether a request on `ids` can run: the host is mounted and no request
     in flight or waiting holds any of them. */
  function canRun(ids: readonly string[]): boolean {
    const signal = scope.current?.signal;
    return Boolean(signal && !signal.aborted && !ids.some(id => claimed.current.has(id)));
  }

  /* Shows `shown` from the click and runs the request after every request
     before it ends, or at once with `now`. A click on a work item whose
     request is in flight or waits does nothing. */
  function run(runRequest: (signal: AbortSignal) => Promise<void>, ids: readonly string[], shown: Shown,
    { onFailure, failureId, now = false, onDone }: RunOptions = {}) {
    const signal = scope.current?.signal;
    if (!signal || !canRun(ids)) return;
    claim(ids, true);
    show(shown);
    const send = async () => {
      try { if (!signal.aborted) await runRequest(signal); }
      catch (cause) { if (!signal.aborted) { onFailure?.(); failure(cause, ids, shown, failureId); } }
      finally { claim(ids, false); }
      if (!signal.aborted) onDone?.();
    };
    if (now) { void send(); return; }
    const sent = line.current ? line.current.then(send) : send();
    line.current = sent;
    void sent.then(() => { if (line.current === sent) line.current = null; });
  }

  /* A later request, such as an Undo, can answer for a work item before the
     snapshot carries the earlier answer. Its receipt takes the earlier one's
     place, and the move the earlier one showed ends there: the later answer
     is the newer state. */
  function refreshAfterChange(items: readonly LifecycleRow[], moves: PendingMoves) {
    const displaced = new Map(items.flatMap((row): [string, PendingMove][] => {
      const earlier = waitingFor.current.get(row.id)?.move;
      return earlier && earlier !== moves.get(row.id) ? [[row.id, earlier]] : [];
    }));
    if (displaced.size) unshow(shownMoves(displaced));
    for (const row of items) waitingFor.current.set(row.id, { row, move: moves.get(row.id) });
    inbox.load.retry();
  }

  /* Closing a dialog can restore focus and hold the previous list again while
     the GET is in flight. Advance that hold when the snapshot includes this
     mutation or a later edit, and end the move the request showed there, so
     an older snapshot never moves the item back. The check reads the
     snapshot's own rows: a row with a move laid over it would read as the
     answer before the snapshot carries it. */
  useEffect(() => {
    if (!waitingFor.current.size) return;
    let advanced = false;
    const settled = new Map<string, PendingMove>();
    for (const item of inbox.load.snapshot?.work_items ?? []) {
      const receipt = waitingFor.current.get(item.id);
      if (!receipt) continue;
      const delta = Date.parse(item.updated_at) - Date.parse(receipt.row.updated_at);
      if (delta > 0 || (delta === 0 && item.state === receipt.row.state)) {
        waitingFor.current.delete(item.id);
        if (receipt.move) settled.set(item.id, receipt.move);
        advanced = true;
      }
    }
    /* A read that left the dropped items out lists no item this window
       dropped, so its absence there settles the drop. */
    if (inbox.load.snapshot?.left_out.includes('dropped')) {
      for (const [id, receipt] of waitingFor.current) {
        if (receipt.row.state !== 'dropped' || inbox.latest.some(({ item }) => item.id === id)) continue;
        waitingFor.current.delete(id);
        if (receipt.move) settled.set(id, receipt.move);
        advanced = true;
      }
    }
    if (settled.size) unshow(shownMoves(settled));
    if (advanced) inbox.applyUpdates();
  });

  async function restore(id: string, bulk: boolean, signal: AbortSignal, moves: PendingMoves) {
    const items = bulk ? await undoTransition(id, signal) : await reopenWorkItem(id, signal);
    if (!signal.aborted) refreshAfterChange(items, moves);
  }

  function showUndo(operation: LifecycleOperation, check: CloseCheck, signal: AbortSignal) {
    const token = check.undo_token;
    if (!token || !check.undo_until || check.kind !== 'transition' || operation.pending || signal.aborted) return;
    if (announced.current.has(operation.operation_id)) return;
    /* The toast closes on a timer of its own at undo_until less
       UNDO_ENDS_EARLY_MS, whatever the pointer or the focus does: Base UI
       pauses a toast's own timeout while the pointer is over it and while
       the window has no focus. A close that answers past that time, as a
       replay after a reload can, offers no Undo. */
    const endsAt = Date.parse(check.undo_until) - UNDO_ENDS_EARLY_MS;
    const left = endsAt - Date.now();
    if (left <= 0) return;
    /* A to-do's Done is Mark done. Its Undo, like a Drop's, returns the to-do to Draft. */
    const markedDone = operation.action === 'done' && operation.ids.every(id => itemOf(id)?.item_type === 'todo');
    announced.current.add(operation.operation_id);
    const toastId = 'factory-lifecycle-' + operation.operation_id;
    const close = () => toast.close(toastId);
    const timer = setTimeout(close, left);
    toast.add({
      id: toastId,
      title: t(markedDone ? 'lifecycle.markedDone' : operation.action === 'drop' ? 'lifecycle.dropped' : 'lifecycle.closed', {
        titles: formatList(check.results.map(row => row.title)),
      }),
      timeout: 0,
      onRemove: () => {
        clearTimeout(timer);
        signal.removeEventListener('abort', close);
      },
      /* The Undo moves each item back to the state the sidecar gives it,
         from the answer's rows. It goes at once, never behind another
         request, so no wait can carry it past undo_until. The click reads
         the wall clock too, as the sidecar does: the timer's clock stops
         while the Mac sleeps, a busy or hidden window runs it late, and the
         button takes clicks while the toast leaves. */
      actionProps: { children: t('lifecycle.undo'), onClick: () => {
        if (Date.now() >= endsAt) { close(); return; }
        const moves = reopenMoves(check.results);
        run(async undoSignal => {
          await restore(token, true, undoSignal, moves);
          if (!undoSignal.aborted) close();
        }, check.results.map(row => row.id), shownMoves(moves), { now: true });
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

  /* The listed agents the confirm keeps running, by session. */
  function keptRunning(state: CloseDialogState): string[] {
    const stopped = new Set(chosenStops(state).map(stop => stop.session_id));
    return state.check.running_agents.map(agent => agent.session_id).filter(id => !stopped.has(id));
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
    /* Every Close, Drop or Mark done the user asks for moves its work items
       from the click, before any answer, and so does Proceed on a merged
       PR's prompt. When the answer asks for a confirm, the items go back as
       it opens. A pending close's check, Proceed on a cleanup prompt, whose
       item is already closed, and a replay of a saved request move nothing. */
    const moving = !replayOnly && (!operation.pending || (operation.pending.reason === 'merge' && operation.confirmation_token !== null));
    const moves = moving ? closeMoves(operation.action, operation.ids, itemOf, new Date().toISOString()) : NO_MOVES;
    /* The agents that end with the close keep no item under In progress from
       the click: those the confirm stops, and those at rest, which the check
       never lists. Keep running leaves its agent's item there. A first
       click's running agents bring the confirm, so they keep no item under
       In progress until it opens, and its answer puts their Stops back with
       the move. */
    const kept = new Set(accepted ? keptRunning(accepted) : []);
    const stops = operation.confirmation_token && !accepted ? operation.stops : operation.ids.flatMap(id => {
      const entry = entryOf(id);
      return entry ? runningAgents(entry).filter(agent => !kept.has(agent.session_id)) : [];
    });
    const shown: Shown = { moves, stopping: moves.size ? stops.map(stop => stopKey(stop.session_id, stop.launch_seq)) : [] };
    run(signal => journal.exclusively(operation.operation_id, replayOnly, async () => {
      if (signal.aborted) return;
      // A pending notification can only request a preview. Any operation that might commit
      // is saved before the POST so an interrupted reply or Stop can recover in its own store.
      // It is saved as it starts, not while it waits behind another request, so a reload or
      // quit drops a waiting one, and the next snapshot shows its items where they were.
      // Saving it sooner would keep nothing: a replay only finds a request the sidecar
      // received, and another window's replay would mark the waiting one stale before it sends.
      if (journaled && !replayOnly) journal.save(operation);
      const check = await transition(operation, signal, replayOnly);
      if (signal.aborted) return;
      if (check.kind === 'stale') {
        putBack(shown);
        /* The work item changed under the request, as when Start made the
           to-do a work item: the item the click moved says why it went back. */
        if (shown.moves.size) {
          toast.add({ id: 'factory-lifecycle-stale-' + operation.operation_id, type: 'warning',
            title: t(todosOnly(operation.ids) ? 'lifecycle.todoStale' : 'lifecycle.stale') });
        }
        // A replay can also be stale because the original request never committed.
        // Let a still-current notification obtain a fresh preview in that case.
        if (operation.pending && !replayOnly) presented.current.add(pendingKey(operation.ids[0], operation.pending));
        if (journaled) journal.finish(operation.operation_id);
        closeDialog(operation);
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
        /* The item goes back to its group as the confirm opens; its Proceed
           moves it again. A confirm that follows at once leaves it moved,
           so no render between the two requests shows it back, and only
           the agents it keeps running get their Stops back. */
        if (confirmed && !accepted && check.confirmation_token && foundOnly(check, confirmed)) {
          confirmedClose = state;
          const kept = new Set(keptRunning(state));
          unshow({ moves: NO_MOVES, stopping: check.running_agents.filter(agent => kept.has(agent.session_id))
            .map(agent => stopKey(agent.session_id, agent.launch_seq)) });
        } else {
          putBack(shown);
          openDialog(state);
        }
        return;
      }
      closeDialog(operation);
      refreshAfterChange(check.results, moves);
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
        /* An agent the window couldn't stop keeps its item under In progress again. */
        if (!stopped) unshow({ moves: NO_MOVES, stopping: [stopKey(stop.session_id, stop.launch_seq)] });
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
    }, postpone), operation.ids, shown, {
      onFailure: () => {
        postpone();
        if (journaled) closeDialog(operation);
      },
      failureId: 'factory-lifecycle-failure-' + (operation.pending ? pendingKey(operation.ids[0], operation.pending) : operation.operation_id),
      onDone: () => {
        if (confirmedClose?.check.confirmation_token) update({ ...operation, confirmation_token: confirmedClose.check.confirmation_token,
          keep_branches: true, stops: chosenStops(confirmedClose) }, confirmedClose);
      },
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
        if (!allowed(ids, 'done') || (handoff && ids.length !== 1) || !canRun(ids)) return false;
        begin('done', ids, { close_handoff: handoff }, ids.length === 1 ? confirmed : undefined);
        return true;
      },
      drop: ids => { if (allowed(ids, 'drop')) begin('drop', ids); },
      inspect,
      reopen: id => {
        const item = itemOf(id);
        const moves = item ? reopenMoves([item]) : NO_MOVES;
        if (!dialog) run(signal => restore(id, false, signal, moves), [id], shownMoves(moves));
      },
      /* A to-do's Done: the sidecar moves a Draft to-do with no checks, so no dialog opens. */
      markDone: id => { if (itemOf(id)?.item_type === 'todo' && allowed([id], 'done')) begin('done', [id]); },
      start: id => {
        const item = itemOf(id);
        if (item?.item_type === 'todo' && item.state === 'draft') requestTodoStart(item);
      },
    };
  });
  useLayoutEffect(() => {
    registerLifecycle?.({ close: (ids, handoff, confirmed) => commands.current?.close(ids, handoff, confirmed) ?? false, drop: ids => commands.current?.drop(ids),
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
    if (dialog || busy || claimed.current.size || inbox.load.stale || inbox.load.failed || !inbox.load.live) return;
    const outstanding = journal.next(id => delayed.current.has(id));
    if (outstanding) { replay(outstanding); return; }
    const next = showPending && pending.find(row => !presented.current.has(keyOf(row)) && !delayed.current.has(keyOf(row)));
    if (next) commands.current?.inspect(next.item.id);
  }, [journal, inbox.latest, inbox.load.stale, inbox.load.failed, inbox.load.live, showPending, dialog, busy, wake]);

  if (!dialog) return null;
  return <WorkItemCloseDialog key={dialog.operation.operation_id} state={dialog} busy={dialog.operation.ids.some(id => claimedIds.has(id))}
    live={inbox.load.live} snapshot={inbox.load.snapshot} titleOf={titleOf}
    cancel={() => { if (!dialogBusy(dialog)) closeDialog(dialog.operation); }}
    choose={(id, choice) => openDialog({ ...dialog, choices: { ...dialog.choices, [id]: choice } })}
    show={view => { if (!dialogBusy(dialog)) openDialog({ ...dialog, view }); }}
    proceed={() => {
      /* Each of Proceed's requests can commit the Close or Drop. Only the
         delete confirm's Delete gives up the unpushed branches. */
      if (dialogBusy(dialog) || !inbox.load.live) return;
      if (dialog.check.unavailable.length) update({ ...dialog.operation, confirmation_token: null, keep_branches: true, stops: [] }, dialog);
      else if (dialog.view === 'checks' && hasLocalChanges(dialog.check)) openDialog({ ...dialog, view: 'changes' });
      else if (dialog.check.confirmation_token) update({ ...dialog.operation, confirmation_token: dialog.check.confirmation_token,
        keep_branches: dialog.view !== 'delete', stops: chosenStops(dialog) }, dialog);
    }} />;
}
