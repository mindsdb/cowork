/*
 * The window's Inbox shares a snapshot and event stream with its ask cards.
 * The lists retain their last snapshot while reconnecting and hold their rows
 * in place while the pointer or keyboard focus is inside them; each held row's
 * progress line still changes in place.
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type FocusEvent } from 'react';
import { countOpenFactoryAsks, isActionableCoordinatorAsk, type FactoryNotificationTarget } from '../../../../shared/factory-notifications';

import type { FactoryAsk } from '../asks/types';
import { useFactoryAsks } from '../asks/useFactoryAsks';
import type { WorkItemChanges } from '../asks/workItemChanges';
import {
  agentPageAsks, buildEntries, countUpdates, withLatestProgress, type InboxEntry, type InboxSnapshot, type WorkItemsTab,
} from './inboxModel';
import { matchesNotificationOpening } from './NotificationAsk';
import { useBelowFoldAsks } from './useBelowFoldAsks';
import type { FilterChip } from './workItemFilters';

export interface InboxLoad {
  snapshot: InboxSnapshot | null;
  /* The first read hasn't settled. */
  loading: boolean;
  /* The last read failed and nothing loaded before it. */
  failed: boolean;
  /* The stream is down and the lists show what they last loaded. */
  stale: boolean;
  /* The stream is open and the window has read the store since it opened:
     what an answer, and any other write that opens or closes asks, waits
     on. It is false before the first open too, while `stale` is not. */
  live: boolean;
  /* When the lists last matched the store, in ms since the epoch. */
  syncedAt: number | null;
  /* Last read that may have changed a Library note without a new event. */
  fileRead?: number;
  retry: () => void;
  /* Makes each `usage.request` frame read the snapshot again, for a view that
     shows costs, until the returned release (useFactoryAsks). Absent on a
     fixture load. */
  followUsage?: () => () => void;
  /* How many frames named each work item, for a work item's page
     (useWorkItemChange). Absent on a fixture load. */
  workItemChanges?: WorkItemChanges;
}

export type InboxView =
  | { kind: 'list'; tab: WorkItemsTab; notification?: Extract<FactoryNotificationTarget, { kind: 'inbox' }> }
  | { kind: 'item'; id: string; notification?: Extract<FactoryNotificationTarget, { kind: 'agent' | 'work-item' }> };
const OPEN_LIST: InboxView = { kind: 'list', tab: 'open' };

/* An agent's ask notification, which opens the agent where its page shows
   the ask: an Anton agent's Chat, or a Claude Code agent's Terminal with the
   ask's card above it. It opens in place in its work item's tab, or in its
   own tab (useFactoryWindow). The Inbox's own view stays as it was. */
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
 * Whether a Claude Code agent's ask notification opens the agent rather than
 * its work item's page. Only a hosted Claude Code agent's page shows asks
 * above its Terminal, and only the ones agentPageAsks picks, so any other ask
 * opens the work item's page, which shows it. An ask the store no longer holds
 * still opens the agent. Before the first snapshot the harness is unknown, and
 * the work item's page shows the ask.
 */
export function notificationOpensAgent(target: Extract<FactoryNotificationTarget, { kind: 'agent' }>,
  snapshot: InboxSnapshot | null, asks: readonly FactoryAsk[]): boolean {
  const agent = snapshot?.sessions.find(row => row.session_id === target.sessionId);
  if (!snapshot || agent?.harness !== 'claude_code') return false;
  const ask = asks.find(candidate => matchesNotificationOpening(candidate, target));
  if (!ask) return true;
  const item = snapshot.work_items.find(candidate => candidate.id === agent.work_item_id && candidate.project_id === agent.project_id);
  if (!item) return false;
  return agentPageAsks(asks, {
    projectId: item.project_id, workItemId: item.id, epoch: snapshot.epoch, sessionId: agent.session_id, agent, terminalOnly: true,
  }).cards.includes(ask);
}

/* Handlers a list spreads on its container, so the pointer or the focus
   inside it holds the rows in place. */
export interface HoldHandlers {
  onPointerEnter: () => void;
  onPointerLeave: () => void;
  onFocus: (event: FocusEvent<HTMLElement>) => void;
  onBlur: (event: FocusEvent<HTMLElement>) => void;
}

export interface FactoryInbox {
  load: InboxLoad;
  asks: ReturnType<typeof useFactoryAsks>['asks'];
  answer: ReturnType<typeof useFactoryAsks>['answer'];
  undoRuleSave: ReturnType<typeof useFactoryAsks>['undoRuleSave'];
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
  /* Entries that changed, came or went while the lists held. */
  pendingUpdates: number;
  applyUpdates: () => void;
  holdHandlers: (list: string) => HoldHandlers;
  releaseList: (list: string) => void;
  view: InboxView;
  showTab: (tab: WorkItemsTab) => void;
  showList: () => void;
  showItem: (id: string) => void;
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

/** Mount once per window: the side bar's groups and the main area share it. */
export function useFactoryInbox({ enabled, storeKey, onOpen }: UseFactoryInboxOptions): FactoryInbox {
  const {
    asks, answer, undoRuleSave, snapshot: latestSnapshot, error, loading, syncedAt, fileRead, retry, followUsage, live, epoch,
    workItemChanges,
  } = useFactoryAsks(storeKey, { enabled, followInbox: true });
  const load: InboxLoad = {
    snapshot: latestSnapshot, loading, syncedAt, fileRead, retry, followUsage, live, workItemChanges,
    failed: error && !latestSnapshot, stale: error && latestSnapshot !== null,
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
  const [heldFor, setHeldFor] = useState<{ scope: typeof holdScope; snapshot: InboxSnapshot } | null>(null);
  const held = heldFor?.scope === holdScope ? heldFor.snapshot : null;
  // Keep an active pointer or focus hold, using the restored store's rows.
  if (held && latestSnapshot && held.epoch !== latestSnapshot.epoch) {
    setHeldFor({ scope: holdScope, snapshot: latestSnapshot });
  }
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
    if (staleOpening) {
      view = OPEN_LIST;
    } else if (viewFor.epoch !== undefined && view.kind === 'item') {
      const selected = view.id;
      if (!latestSnapshot.work_items.some(item => item.id === selected)) view = OPEN_LIST;
    }
    setViewFor({ store, epoch, view });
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
      if (!event.currentTarget.contains(event.relatedTarget as Node | null)) release(list + ':focus');
    },
  }), [hold, release]);

  const latest = useMemo(() => (latestSnapshot ? buildEntries(latestSnapshot) : []), [latestSnapshot]);
  const { newAskCount, markAsksSeen } = useBelowFoldAsks(storeKey, latestSnapshot?.epoch, latest);
  const shown = useMemo(() => (held ? withLatestProgress(buildEntries(held), latest) : latest), [held, latest]);
  const pendingUpdates = useMemo(() => (held ? countUpdates(shown, latest) : 0), [held, shown, latest]);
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
      /* A Claude Code agent's page shows its own asks above its Terminal, so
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
        if (known?.open_asks.some(isActionableCoordinatorAsk)) setChipsFor(null);
        holdScope.keys.clear();
        setHeldFor(null);
      }
      show({ kind: 'list', tab: 'open', notification: target });
    }
  }, [show, holdScope]);
  const openAskCount = useMemo(() => countOpenFactoryAsks(latestSnapshot?.open_asks ?? []), [latestSnapshot]);

  return {
    load, asks, answer, undoRuleSave, chips, setChips, openAskCount, newAskCount, markAsksSeen, showNotification, entries: shown, latest, pendingUpdates, applyUpdates,
    holdHandlers, releaseList, view, showList, showTab, showItem,
  };
}

/** A list's hold handlers, released when the list unmounts: a row click that
 * swaps the list for a page never fires the list's pointerleave or blur. */
export function useHoldHandlers(inbox: FactoryInbox, list: string): HoldHandlers {
  const { holdHandlers, releaseList } = inbox;
  useEffect(() => () => releaseList(list), [releaseList, list]);
  return useMemo(() => holdHandlers(list), [holdHandlers, list]);
}
