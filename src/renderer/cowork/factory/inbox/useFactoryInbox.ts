/*
 * The window's Inbox shares a snapshot and event stream with its ask cards.
 * The lists retain their last snapshot while reconnecting and hold their rows
 * in place while the pointer or keyboard focus is inside them; each held row's
 * progress line still changes in place.
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type FocusEvent } from 'react';
import { HOSTED_HARNESSES, isOneOf, type FactoryStateInclude } from '../../../../shared/factory-contract';
import {
  countOpenFactoryAsks, isCoordinatorRequest, remindedWorkItemIds, type FactoryNotificationTarget,
} from '../../../../shared/factory-notifications';

import { useSignOffStarts } from '../asks/signOffStarts';
import type { FactoryAsk } from '../asks/types';
import { useAutoAnswers, type AutoStarts } from '../asks/useAutoAnswers';
import { useReplies, withoutSentReplies, type Replies } from '../asks/replies';
import { useFactoryAsks, useFollowPart, type LibraryWrites, type WindowAsks } from '../asks/useFactoryAsks';
import { useFactorySignedOut } from '../account/useFactoryAccount';
import type { WorkItemFrameCounter } from '../asks/workItemChanges';
import { handoffStarts, NO_HANDOFF_STARTS, type HandoffStarts } from '../start/handoffStart';
import { useStartRecords } from '../start/startRecord';
import { useStartsElsewhere } from '../start/useStartsElsewhere';
import type { WorkItem } from '../workItems';
import {
  agentPageAsks, buildEntries, countRequestUpdates, heldStops, isOpenSlotChange, withReadParts, countUpdates, withLatestProgress, type InboxAgent, type InboxEntry, type InboxSnapshot,
  type WorkItemsTab,
} from './inboxModel';
import { matchesNotificationOpening } from './NotificationAsk';
import { useBelowFoldAsks } from './useBelowFoldAsks';
import { usePicksRestarts } from './usePicksRestarts';
import { usePlanRestarts } from './usePlanRestarts';
import { useReportThenEnd } from '../subSessions/reportThenEnd';
import type { FilterChip } from './workItemFilters';
import { markWorkItemRead } from '../workItems';

export interface InboxLoad {
  snapshot: InboxSnapshot | null;
  /* The first read hasn't settled. */
  loading: boolean;
  /* The last read failed and nothing loaded before it. */
  failed: boolean;
  /* The stream is down and the lists show what they last loaded. Signed out
     (useFactorySignedOut), the drop says nothing of Cowork's service, so the
     lists say no Reconnecting while the stream tries again. */
  stale: boolean;
  /* The stream is open and the window has read the store since it opened:
     what an answer, and any other write that opens or closes asks, waits
     on. It is false before the first open too, while `stale` is not. */
  live: boolean;
  /* When the lists last matched the store, in ms since the epoch. */
  syncedAt: number | null;
  /* Counts the reads after which any Library file may differ: one that
     follows a change with no event (useFactoryAsks). */
  fileRead?: number;
  /* Counts the reads after a `report.written` event, such as an agent's
     append to a work item's description, by the work item it named for a
     page other than a note, and by the Library page it named
     (workItemPagesRead, workItemFileRead). Absent on a fixture load. */
  libraryWrites?: LibraryWrites;
  retry: () => void;
  /* Makes each `usage.request` frame read the snapshot again, for a view that
     shows costs, until the returned release (useFactoryAsks). Absent on a
     fixture load. */
  followUsage?: () => () => void;
  /* Makes each read ask for a part the state leaves out unless asked, such as
     the work items' repositories, for a view that shows it (followPart in
     useFactoryAsks). Absent on a fixture load. */
  followPart?: (part: FactoryStateInclude) => () => void;
  /* How many frames named each work item, for a work item's page
     (useWorkItemFrameCounts). Absent on a fixture load. */
  workItemChanges?: WorkItemFrameCounter;
  /* How many times the event stream opened, each perhaps to a sidecar that
     restarted and forgot what the window told it (useFactoryAsks). Absent on
     a fixture load. */
  streamOpens?: number;
}

/* The count a work item's page list reads again on. It moves with each read
   after which any Library file may differ (`fileRead`), and with each read
   after a `report.written` event that named `workItemId` for a page other
   than a note (`libraryWrites`), such as an agent's new finding. An append
   to the work item's note moves no count here, since the list leaves notes
   out. Undefined when the load counts no reads, as a fixture's doesn't. */
export function workItemPagesRead(load: Pick<InboxLoad, 'fileRead' | 'libraryWrites'> | undefined,
  workItemId: string): number | undefined {
  if (load?.fileRead === undefined) return undefined;
  return load.fileRead + (load.libraryWrites?.workItems.get(workItemId) ?? 0);
}

/* The count a work item's page, a to-do's included, reads its description
   and the description's versions again on: the page list's count
   (workItemPagesRead), moved also with each read after a `report.written`
   event that named the note page `notesPageId` (`libraryWrites`), such as
   an agent's append to the description, and with no other. Undefined when
   the load counts no reads, as a fixture's doesn't. */
export function workItemFileRead(load: Pick<InboxLoad, 'fileRead' | 'libraryWrites'> | undefined, workItemId: string,
  notesPageId: string | null): number | undefined {
  const pagesRead = workItemPagesRead(load, workItemId);
  if (pagesRead === undefined) return undefined;
  return pagesRead + (notesPageId === null ? 0 : load?.libraryWrites?.pages.get(notesPageId) ?? 0);
}

export type InboxView =
  | { kind: 'list'; tab: WorkItemsTab; notification?: Extract<FactoryNotificationTarget, { kind: 'inbox' }> }
  | {
    kind: 'item'; id: string; notification?: Extract<FactoryNotificationTarget, { kind: 'agent' | 'work-item' }>;
    /* Capture just added the to-do, so the snapshot may not list it yet. */
    justAdded?: boolean;
    /* Its title, for a tab that opens before the snapshot lists it. */
    title?: string;
  };
const OPEN_LIST: InboxView = { kind: 'list', tab: 'open' };

/* An agent's ask notification, which opens the agent where its page shows
   the ask: an Anton agent's Chat, or a Claude Code agent's Terminal with the
   ask's card above it. It opens in its work item's tab (useFactoryWindow).
   The Inbox's own view stays as it was. */
export interface AgentOpening {
  kind: 'agent';
  sessionId: string;
  workItemId: string | null;
  notification: Extract<FactoryNotificationTarget, { kind: 'agent' | 'coordinator' }>;
}

/* A coordinator's ask notification, which opens its project's coordinator
   page (useFactoryWindow). The Inbox's own view stays as it was. */
export interface CoordinatorOpening {
  kind: 'coordinator';
  notification: Extract<FactoryNotificationTarget, { kind: 'coordinator' }>;
}

/* An answered-notes notification, which opens its Library page with the
   send's thread in view (useFactoryWindow). The Inbox's own view stays as it was. */
export interface LibraryThreadOpening {
  kind: 'library-thread';
  notification: Extract<FactoryNotificationTarget, { kind: 'library-thread' }>;
}

/*
 * Whether a hosted agent's ask notification, a Claude Code or Codex tab's,
 * opens the agent rather than its work item's page. Only a hosted agent's
 * page shows its terminal asks above its sections, which the notification
 * opens on its Terminal, and only the ones agentPageAsks picks, so any other
 * ask opens the work item's page, which shows it. An ask the store no longer
 * holds still opens the agent. Before the first snapshot the harness is
 * unknown, and the work item's page shows the ask.
 */
export function notificationOpensAgent(target: Extract<FactoryNotificationTarget, { kind: 'agent' }>,
  snapshot: InboxSnapshot | null, asks: readonly FactoryAsk[]): boolean {
  const agent = snapshot?.sessions.find(row => row.session_id === target.sessionId);
  if (!snapshot || !agent || !isOneOf(HOSTED_HARNESSES, agent.harness)) return false;
  const ask = asks.find(candidate => matchesNotificationOpening(candidate, target));
  if (!ask) return true;
  const item = snapshot.work_items.find(candidate => candidate.id === agent.work_item_id && candidate.project_id === agent.project_id);
  if (!item) return false;
  return agentPageAsks(asks, {
    projectId: item.project_id, workItemId: item.id, epoch: snapshot.epoch, sessionId: agent.session_id, agent, showsPrompts: true,
    hostedClaude: agent.harness === 'claude_code',
  }).cards.includes(ask);
}

/* Handlers a list spreads on its container, so the pointer or the focus
   inside it holds the rows in place. */
export interface HoldHandlers {
  onPointerEnter: () => void;
  onPointerLeave: () => void;
  onFocus: (event: FocusEvent<HTMLElement>) => void;
  onBlur: (event: FocusEvent<HTMLElement>) => void;
  /* Names the list, whose rows keep the focus when a focused button turns off (rowKeepsFocus). */
  'data-factory-hold': string;
}

export interface FactoryInbox {
  load: InboxLoad;
  asks: ReturnType<typeof useFactoryAsks>['asks'];
  answer: ReturnType<typeof useFactoryAsks>['answer'];
  /* The Starts the window's Auto sender keeps for the Work items list
     (useAutoAnswers). Absent on a fixture inbox. */
  autoStarts?: AutoStarts;
  undoRuleSave: ReturnType<typeof useFactoryAsks>['undoRuleSave'];
  /* The window's one asks store, for a view beside the Inbox that reads it,
     such as the coordinator's chat. */
  windowAsks: WindowAsks;
  /* The Work items list's filter chips. They belong to the store and reset
     when Cowork relaunches. */
  chips: FilterChip[];
  setChips: (chips: FilterChip[]) => void;
  openAskCount: number;
  newAskCount: number;
  markAsksSeen: (keys: string[]) => void;
  showNotification: (target: FactoryNotificationTarget) => void;
  /* What the lists show: the latest entries, or the held ones with the
     latest progress lines. */
  entries: InboxEntry[];
  /* The latest entries, held or not, for the work item's page. */
  latest: InboxEntry[];
  /* The snapshot the lists show: the held one while they hold, else the
     latest. The coordinators' requests in the Needs you group take their
     places from it, as `entries` take theirs (CoordinatorRequests). */
  listSnapshot: InboxSnapshot | null;
  /* The held snapshot is a restored store's, which the hold took in place of
     the one the user read: its requests' buttons stay off until the hold ends. */
  listRestored: boolean;
  /* Entries that changed, came or went while the lists held. */
  pendingUpdates: number;
  applyUpdates: () => void;
  holdHandlers: (list: string) => HoldHandlers;
  releaseList: (list: string) => void;
  view: InboxView;
  showTab: (tab: WorkItemsTab) => void;
  showList: () => void;
  showItem: (id: string) => void;
  /* Opens the to-do Capture just added, which the snapshot may not list yet. */
  showAdded: (id: string, title: string) => void;
  /* Clears the work item's New mark when it has one: the entry stops showing
     New at once, and the next snapshot confirms it. The workspace calls it on
     every open of the work item's page (useFactoryWindow). */
  markRead: (workItemId: string) => void;
  /* The moves and Stops the window shows, for a view that builds its own
     entries from `load.snapshot`, such as the Agents list (movedEntries). */
  pendingMoves: PendingMoveView;
  /* Shows each work item in `moves` in its new state at once, in the side
     bar, every list and its page, until clearMoves drops the move
     (WorkItemLifecycleHost). The agent launches `stopping` names (stopKey)
     keep no closed item under In progress. */
  moveItems: (moves: PendingMoves, stopping?: readonly string[]) => void;
  /* Drops each of `moves` the window still shows, and each Stop
     `stopping` names. A later move of the same work item stays. */
  clearMoves: (moves: PendingMoves, stopping?: readonly string[]) => void;
}

/* The longest delay setTimeout keeps: a reminder further out waits in steps. */
const MAX_TIMER_MS = 2_147_483_647;

/* The agent rows before the first snapshot. */
const NO_AGENTS: readonly InboxAgent[] = [];

/* The snapshot without the New marks this window cleared: each entry it
   opened, through the seq it posted. A mark above that seq is newer than the
   open and still shows. */
function withReads(snapshot: InboxSnapshot, reads: ReadonlyMap<string, number>): InboxSnapshot {
  if (!reads.size) return snapshot;
  return { ...snapshot, unread: snapshot.unread.filter(row => row.marked_seq > (reads.get(row.entry_key) ?? -1)) };
}

/* The fields a Close, Drop, Mark done, Undo or Reopen that the window asked
   for gives a work item, as `_commit` in cowork-server's
   cowork/factory/work_item_lifecycle.py sets them: Close sets closed_reason
   to "done", Drop sets it to "dropped" and keeps the open state the item
   leaves in dropped_from, and a reopen clears both. updated_at is the
   click's time, which a done or dropped row shows as its day. Of the item's
   own fields, its state and its type decide its group (buildEntries), and
   no move changes its type. */
export type PendingMove = Required<Pick<WorkItem, 'state' | 'closed_reason' | 'dropped_from' | 'updated_at'>>;
/* The pending moves by work item id. */
export type PendingMoves = ReadonlyMap<string, PendingMove>;
const NO_MOVES: PendingMoves = new Map();

/* The snapshot with each pending move laid over its work item. */
export function withMoves(snapshot: InboxSnapshot, moves: PendingMoves): InboxSnapshot {
  if (!moves.size) return snapshot;
  return {
    ...snapshot, work_items: snapshot.work_items.map(item => {
      const move = moves.get(item.id);
      return move ? { ...item, ...move } : item;
    }),
  };
}

const NO_STOPS: ReadonlySet<string> = new Set();

/* The moves and Stops the window shows over the snapshot. */
export interface PendingMoveView {
  moves: PendingMoves;
  /* The agent launches whose Stop the window asked for and that still hold
     (heldStops), by stopKey. */
  stopping: ReadonlySet<string>;
  /* The starts of next agents this window runs, or that ended without the
     agent, by work item id. */
  starts?: HandoffStarts;
  /* The questions this window's replies answered, by session (replies.ts). */
  sentReplies?: Replies['sent'];
}

/* The entries of `snapshot` with the window's moves, Stops, starts and replies laid over it,
   as the side bar, every list, the work item's page and the Agents list show
   them. */
export function movedEntries(snapshot: InboxSnapshot, pending: PendingMoveView, now: number): InboxEntry[] {
  const moved = withMoves(snapshot, pending.moves);
  return buildEntries(pending.sentReplies ? withoutSentReplies(moved, pending.sentReplies) : moved, now, pending.stopping, pending.starts);
}

/* The starts of `snapshot`'s work items, as this window's clicks and its
   sender left them. */
function useHandoffStarts(snapshot: InboxSnapshot | null): HandoffStarts {
  const records = useStartRecords();
  const signOffs = useSignOffStarts();
  return useMemo(() => (snapshot ? handoffStarts(snapshot.open_asks, snapshot.epoch, records, signOffs) : NO_HANDOFF_STARTS),
    [snapshot, records, signOffs]);
}

export interface PendingMoveLayer extends PendingMoveView {
  moveItems: FactoryInbox['moveItems'];
  clearMoves: FactoryInbox['clearMoves'];
}

interface PendingLayer {
  store: object;
  epoch: number;
  moves: PendingMoves;
  stopping: ReadonlySet<string>;
}

/* The window's pending moves over `snapshot`, the store's latest, kept for
   one store and epoch as the reads are: a restore can bring a work item back
   in another state. A clear drops only the very move it names, so a request
   that ends never drops the move of a later request on the same work item.
   A Stop names one launch, so it stays until the store or epoch changes, or
   until the snapshot says it no longer holds (heldStops): a launch that
   ended never runs again. */
export function usePendingMoves(store: object, snapshot: InboxSnapshot | null): PendingMoveLayer {
  const epoch = snapshot?.epoch;
  const [layer, setLayer] = useState<PendingLayer | null>(null);
  const current = layer?.store === store && layer.epoch === epoch ? layer : null;
  const moves = current?.moves ?? NO_MOVES;
  const asked = current?.stopping ?? NO_STOPS;
  const stopping = useMemo(() => (snapshot && asked.size ? heldStops(snapshot, asked, moves) : asked),
    [snapshot, moves, asked]);
  /* A Stop that no longer holds goes for good, so a later close of its work
     item counts its launch as running again unless that close stops it too. */
  if (current && stopping !== asked) setLayer({ ...current, stopping });
  const moveItems = useCallback((next: PendingMoves, stops: readonly string[] = []) => {
    if (epoch === undefined || (!next.size && !stops.length)) return;
    setLayer(previous => {
      const kept = previous?.store === store && previous.epoch === epoch ? previous : null;
      return { store, epoch, moves: new Map([...kept?.moves ?? NO_MOVES, ...next]),
        stopping: new Set([...kept?.stopping ?? NO_STOPS, ...stops]) };
    });
  }, [store, epoch]);
  const clearMoves = useCallback((settled: PendingMoves, stops: readonly string[] = []) => {
    setLayer(previous => {
      if (!previous) return previous;
      const dropsMove = [...settled].some(([id, move]) => previous.moves.get(id) === move);
      const dropsStop = stops.some(id => previous.stopping.has(id));
      if (!dropsMove && !dropsStop) return previous;
      return { ...previous,
        moves: dropsMove ? new Map([...previous.moves].filter(([id, move]) => settled.get(id) !== move)) : previous.moves,
        stopping: dropsStop ? new Set([...previous.stopping].filter(id => !stops.includes(id))) : previous.stopping };
    });
  }, []);
  return { moves, stopping, moveItems, clearMoves };
}

interface UseFactoryInboxOptions {
  enabled: boolean;
  storeKey: string;
  /* Brings the Inbox, or an agent's ask, into the main area. */
  onOpen: (view: InboxView | AgentOpening | CoordinatorOpening | LibraryThreadOpening) => void;
}

function keyboardFocus(target: EventTarget): boolean {
  return target instanceof Element && target.matches(':focus-visible');
}

/* A button that turns off while it has the focus, as Allow once or Replace
   does once it is pressed, or a held request's once it closes, drops the
   focus to the page (relatedTarget null). The row around it, which takes
   the focus (tabindex -1), takes it instead, so the list goes on holding and
   Tab goes on from there. Returns that row when the focus that leaves is
   such a drop, else null. */
function rowKeepsFocus(list: HTMLElement, target: EventTarget | null, relatedTarget: EventTarget | null): HTMLElement | null {
  if (relatedTarget !== null || !(target instanceof HTMLElement) || !target.isConnected || !target.matches(':disabled')) return null;
  const row = target.parentElement?.closest<HTMLElement>('[tabindex="-1"]');
  return row && list.contains(row) ? row : null;
}

/** Mount once per window: the side bar's groups and the main area share it. */
export function useFactoryInbox({ enabled, storeKey, onOpen }: UseFactoryInboxOptions): FactoryInbox {
  const {
    asks, answer, undoRuleSave, snapshot: latestSnapshot, error, loading, syncedAt, fileRead, libraryWrites, streamOpens, retry, followUsage, followPart, live, epoch,
    workItemChanges, subscribeStoreMoved,
  } = useFactoryAsks(storeKey, { enabled, followInbox: true });
  const windowAsks: WindowAsks = useMemo(() => ({ asks, answer, undoRuleSave, error, snapshot: latestSnapshot, subscribeStoreMoved, followPart }),
    [asks, answer, undoRuleSave, error, latestSnapshot, subscribeStoreMoved, followPart]);
  const signedOut = useFactorySignedOut();
  /* The one Auto sender of the window, over the open asks the window holds. */
  const autoStarts = useAutoAnswers(asks, answer, live);
  useStartsElsewhere(asks);
  /* The window's one asker for the agents the sidecar says to start again. */
  usePlanRestarts(latestSnapshot?.sessions ?? NO_AGENTS, live);
  usePicksRestarts(latestSnapshot?.sessions ?? NO_AGENTS, live);
  useReportThenEnd(latestSnapshot?.sessions ?? NO_AGENTS, live);
  /* The side bar marks a work item that a repository's outside edit names,
     so the store reads the repositories while such an edit waits. */
  useFollowPart(followPart, 'repositories', asks.some(ask => isOpenSlotChange(ask) && ask.memory_change.scope === 'repository'));
  const load: InboxLoad = {
    snapshot: latestSnapshot, loading, syncedAt, fileRead, libraryWrites, streamOpens, retry, followUsage, followPart, live, workItemChanges,
    failed: error && !latestSnapshot, stale: error && latestSnapshot !== null && !signedOut,
  };
  const latestRef = useRef(latestSnapshot);
  useLayoutEffect(() => { latestRef.current = latestSnapshot; }, [latestSnapshot]);
  const asksRef = useRef(asks);
  useLayoutEffect(() => { asksRef.current = asks; }, [asks]);
  /* The hold and the view belong to one store; a store change drops both. */
  const store = useMemo(() => ({ storeKey, enabled }), [storeKey, enabled]);
  const [chipsFor, setChipsFor] = useState<{ store: typeof store; chips: FilterChip[] } | null>(null);
  const chips = useMemo(() => (chipsFor?.store === store ? chipsFor.chips : []), [chipsFor, store]);
  const setChips = (next: FilterChip[]) => setChipsFor({ store, chips: next });
  const holdScope = useMemo(() => ({ store, keys: new Set<string>() }), [store]);
  const [heldFor, setHeldFor] = useState<{ scope: typeof holdScope; snapshot: InboxSnapshot; restored?: boolean } | null>(null);
  const held = heldFor?.scope === holdScope ? heldFor.snapshot : null;
  // Keep an active pointer or focus hold, using the restored store's rows.
  if (held && latestSnapshot && held.epoch !== latestSnapshot.epoch) {
    setHeldFor({ scope: holdScope, snapshot: latestSnapshot, restored: true });
  } else if (heldFor && held && latestSnapshot && withReadParts(held, latestSnapshot) !== held) {
    /* A part a view asked for since the hold (followPart) shows at once. */
    setHeldFor({ ...heldFor, snapshot: withReadParts(held, latestSnapshot) });
  }
  const listRestored = held !== null && heldFor?.restored === true;
  const freeze = useCallback(() => {
    if (latestRef.current) setHeldFor({ scope: holdScope, snapshot: latestRef.current });
  }, [holdScope]);
  const [viewFor, setViewFor] = useState<{ store: typeof store; epoch?: number; view: InboxView } | null>(null);
  let view = viewFor?.store === store ? viewFor.view : OPEN_LIST;
  const openingEpoch = view.notification?.kind === 'inbox' ? undefined : view.notification?.storeEpoch;
  const staleOpening = openingEpoch !== undefined && openingEpoch !== epoch;
  if (viewFor?.store === store && latestSnapshot && (viewFor.epoch !== epoch || staleOpening)) {
    // A deep link can arrive before the first read. On restore, reopen only
    // an item that still exists in this store.
    let unsure = false;
    if (staleOpening) {
      view = OPEN_LIST;
    } else if (viewFor.epoch !== undefined && view.kind === 'item') {
      const selected = view.id;
      if (!latestSnapshot.work_items.some(item => item.id === selected)) {
        /* A read that left the dropped items out can't say the item is gone,
           so the check waits for the read the item's page asks for. */
        if (latestSnapshot.left_out.includes('dropped')) unsure = true;
        else view = OPEN_LIST;
      }
    }
    if (!unsure) setViewFor({ store, epoch, view });
  }
  const openRef = useRef(onOpen);
  useLayoutEffect(() => {
    openRef.current = onOpen;
  }, [onOpen]);

  const hold = useCallback((key: string) => {
    if (!holdScope.keys.size) freeze();
    holdScope.keys.add(key);
  }, [holdScope, freeze]);
  const release = useCallback((key: string) => {
    if (holdScope.keys.delete(key) && !holdScope.keys.size) {
      setHeldFor(current => current?.scope === holdScope ? null : current);
    }
  }, [holdScope]);
  const releaseList = useCallback((list: string) => {
    release(list + ':pointer');
    release(list + ':focus');
  }, [release]);
  const holdHandlers = useCallback((list: string): HoldHandlers => ({
    onPointerEnter: () => hold(list + ':pointer'),
    onPointerLeave: () => release(list + ':pointer'),
    onFocus: event => { if (keyboardFocus(event.target)) hold(list + ':focus'); },
    onBlur: event => {
      const listElement = event.currentTarget;
      if (listElement.contains(event.relatedTarget as Node | null)) return;
      if (!rowKeepsFocus(listElement, event.target, event.relatedTarget)) release(list + ':focus');
    },
    'data-factory-hold': list,
  }), [hold, release]);
  /* A button turns off in a React commit, which hears no focus event, so
     onBlur misses the focus it drops: the window's own listener moves it.
     The window takes no focus while it drops one, so the row takes it right
     after, unless something else took it first; when the focus went out of
     the list instead, the hold ends. */
  useEffect(() => {
    function onFocusOut(event: globalThis.FocusEvent) {
      const listElement = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-factory-hold]') : null;
      const row = listElement && rowKeepsFocus(listElement, event.target, event.relatedTarget);
      if (!listElement || !row) return;
      const list = listElement.dataset.factoryHold!;
      window.setTimeout(() => {
        const active = document.activeElement;
        if (row.isConnected && (!active || active === document.body)) row.focus();
        else if (!listElement.contains(active)) release(list + ':focus');
      });
    }
    document.addEventListener('focusout', onFocusOut, true);
    return () => document.removeEventListener('focusout', onFocusOut, true);
  }, [release]);

  /* The reads this window posted, by work item: the store's and the epoch's,
     until either changes. A restore can bring the seq back, so a read through
     a seq of the epoch before would hide a newer mark. */
  const [readsFor, setReadsFor] = useState<{ store: typeof store; epoch: number; reads: ReadonlyMap<string, number> } | null>(null);
  const reads = useMemo(() => (readsFor?.store === store && readsFor.epoch === epoch ? readsFor.reads : new Map<string, number>()),
    [readsFor, store, epoch]);
  const readsRef = useRef(reads);
  useLayoutEffect(() => { readsRef.current = reads; }, [reads]);
  /* The moves this window asked for, over the latest snapshot and the held one alike. */
  const { moves, stopping, moveItems, clearMoves } = usePendingMoves(store, latestSnapshot);
  const starts = useHandoffStarts(latestSnapshot);
  const { sent: sentReplies } = useReplies();
  const pendingMoves: PendingMoveView = useMemo(() => ({ moves, stopping, starts, sentReplies }), [moves, stopping, starts, sentReplies]);
  /* The time a reminder counts against: it moves when the nearest reminder comes due. */
  const [clock, setClock] = useState(() => Date.now());
  const latest = useMemo(() => (latestSnapshot ? movedEntries(withReads(latestSnapshot, reads), pendingMoves, clock) : []),
    [latestSnapshot, reads, pendingMoves, clock]);
  const { newAskCount, markAsksSeen } = useBelowFoldAsks(storeKey, latestSnapshot?.epoch, latest);
  const shown = useMemo(() => (held ? withLatestProgress(movedEntries(withReads(held, reads), pendingMoves, clock), latest) : latest),
    [held, reads, pendingMoves, clock, latest]);
  const retryRef = useRef(retry);
  useLayoutEffect(() => { retryRef.current = retry; }, [retry]);
  /* A reminder that comes due brings its work item back into the side bar
     and the Open tab, and reads the snapshot again, beside the sidecar's own
     release of it. */
  useEffect(() => {
    const due = (latestSnapshot?.work_items ?? []).flatMap(item => (item.snoozed_until ? [Date.parse(item.snoozed_until)] : []))
      .filter(at => at > clock);
    if (!due.length) return;
    const next = Math.min(...due);
    const timer = setTimeout(() => {
      setClock(Date.now());
      if (Date.now() >= next) retryRef.current();
    }, Math.min(MAX_TIMER_MS, Math.max(0, next - Date.now()) + 1));
    return () => clearTimeout(timer);
  }, [latestSnapshot, clock]);
  /* Opens that came before the store's first snapshot, which names no mark to
     clear yet. They belong to that store: a store change before the snapshot
     drops them. A store's snapshot is never absent again until the store
     changes, so they can't outlive an epoch. */
  const pendingReads = useRef<{ store: typeof store; ids: Set<string> } | null>(null);
  const markRead = useCallback((workItemId: string) => {
    const known = latestRef.current;
    if (!known) {
      if (pendingReads.current?.store !== store) pendingReads.current = { store, ids: new Set() };
      pendingReads.current.ids.add(workItemId);
      return;
    }
    const row = known.unread.find(entry => entry.entry_key === workItemId);
    if (!row || row.marked_seq <= (readsRef.current.get(workItemId) ?? -1)) return;
    const through = Math.max(known.as_of_seq, row.marked_seq);
    const scope = store;
    const { epoch: readEpoch } = known;
    const holds = (current: typeof readsFor): current is NonNullable<typeof readsFor> =>
      current?.store === scope && current.epoch === readEpoch;
    const forget = () => setReadsFor(current => {
      if (!holds(current) || current.reads.get(workItemId) !== through) return current;
      const next = new Map(current.reads);
      next.delete(workItemId);
      return { store: scope, epoch: readEpoch, reads: next };
    });
    setReadsFor(current => ({
      store: scope, epoch: readEpoch, reads: new Map(holds(current) ? current.reads : []).set(workItemId, through),
    }));
    /* A read that fails shows the mark again, so the next open posts it again. */
    markWorkItemRead(workItemId, through).catch(forget);
  }, [store]);
  useEffect(() => {
    const pending = pendingReads.current;
    if (!latestSnapshot || !pending) return;
    pendingReads.current = null;
    if (pending.store === store) for (const id of pending.ids) markRead(id);
  }, [latestSnapshot, markRead, store]);
  /* The coordinators' requests hold with the rows (CoordinatorRequestSections), so a change to them is an update too. */
  const pendingUpdates = useMemo(() => (held ? countUpdates(shown, latest) + (latestSnapshot ? countRequestUpdates(held, latestSnapshot) : 0) : 0),
    [held, shown, latest, latestSnapshot]);
  const applyUpdates = useCallback(() => {
    if (holdScope.keys.size) freeze();
  }, [holdScope, freeze]);
  const showTab = useCallback((tab: WorkItemsTab) => {
    setViewFor({ store, epoch: latestRef.current?.epoch, view: { kind: 'list', tab } });
  }, [store]);
  const show = useCallback((next: InboxView | AgentOpening | CoordinatorOpening | LibraryThreadOpening) => {
    if (next.kind === 'list' || next.kind === 'item') setViewFor({ store, epoch: latestRef.current?.epoch, view: next });
    openRef.current(next);
  }, [store]);
  const showList = useCallback(() => show(OPEN_LIST), [show]);
  const showItem = useCallback((id: string) => show({ kind: 'item', id }), [show]);
  const showAdded = useCallback((id: string, title: string) => show({ kind: 'item', id, title, justAdded: true }), [show]);

  const showNotification = useCallback((target: FactoryNotificationTarget) => {
    const known = latestRef.current;
    if (known && target.kind !== 'inbox' && target.storeEpoch !== undefined && target.storeEpoch !== known.epoch) {
      show(OPEN_LIST);
      return;
    }
    /* Desktop main marks an Anton agent's ask from its row (ask-notifier.ts),
       so the click needs no snapshot: it opens the agent, whose Chat shows
       the ask, rather than its work item's page or the coordinator's view. */
    if ((target.kind === 'agent' || target.kind === 'coordinator') && target.anton && target.sessionId) {
      show({ kind: 'agent', sessionId: target.sessionId, workItemId: target.kind === 'agent' ? target.workItemId : null,
        notification: target });
    } else if (target.kind === 'agent' && notificationOpensAgent(target, known, asksRef.current)) {
      /* A hosted agent's page shows its own asks above its Terminal, so
         the click opens the agent when that page shows this ask. */
      show({ kind: 'agent', sessionId: target.sessionId, workItemId: target.workItemId, notification: target });
    } else if (target.kind === 'agent' || target.kind === 'work-item') {
      show({ kind: 'item', id: target.workItemId, notification: target });
    } else if (target.kind === 'coordinator') {
      show({ kind: 'coordinator', notification: target });
    } else if (target.kind === 'library-thread') {
      show({ kind: 'library-thread', notification: target });
    } else {
      if (target.needsYou) {
        /* The chips can hide a project's coordinator requests, which wait under no work item's row. */
        if (known?.open_asks.some(ask => isCoordinatorRequest(ask, known.sessions))) setChipsFor(null);
        holdScope.keys.clear();
        setHeldFor(null);
      }
      show({ kind: 'list', tab: 'open', notification: target });
    }
  }, [show, holdScope]);
  /* The count leaves out the asks the rows leave out, against the same clock,
     and those that a running start answers. */
  const openAskCount = useMemo(() => {
    const answered = new Set([...starts.values()].flatMap(start => (start.end ? [] : start.answers)));
    return countOpenFactoryAsks((latestSnapshot?.open_asks ?? []).filter(ask => !answered.has(ask.ask_id)), latestSnapshot?.sessions ?? [],
      remindedWorkItemIds(latestSnapshot?.work_items ?? [], clock));
  }, [latestSnapshot, starts, clock]);

  return {
    load, asks, answer, autoStarts, undoRuleSave, chips, setChips, openAskCount, newAskCount, markAsksSeen, showNotification, entries: shown, latest,
    listSnapshot: held ?? latestSnapshot, listRestored, pendingUpdates, applyUpdates, holdHandlers, releaseList, view, showList, showTab, showItem, showAdded, markRead,
    pendingMoves, moveItems, clearMoves, windowAsks,
  };
}

/** A list's hold handlers, released when the list unmounts: a row click that
 * swaps the list for a page never fires the list's pointerleave or blur. */
export function useHoldHandlers(inbox: FactoryInbox, list: string): HoldHandlers {
  const { holdHandlers, releaseList } = inbox;
  useEffect(() => () => releaseList(list), [releaseList, list]);
  return useMemo(() => holdHandlers(list), [holdHandlers, list]);
}
