/*
 * The window's one record of the send queue: desktop main's latest snapshot,
 * followed through the bridge's pushes, and what the window's own actions on
 * the queued items came to. Every view of a queue (an Agents row, an agent's
 * Terminal, the tray's Sent tab and the coordinator's panel) reads this one
 * store, so an action pressed in one view shows in every other, and in a view
 * that mounts later.
 */
import { createContext, useContext, useSyncExternalStore } from 'react';
import type {
  FactorySendQueueBridge,
  QueuedItem,
  ReturnedText,
  SendQueueAction,
  SendQueueActionOutcome,
  SendQueueSnapshot,
  SendQueueView,
  SendRefusal,
  SendTypeOutcome,
  SendTypeRequest,
} from '../../../../shared/factory-send-queue';
import type { SendBox } from '../../../../shared/factory-contract';
import { factorySendQueue } from '../../../platform/host';

/* What the window's latest action on a waiting item came to, when the item
   still waits: desktop main refused it or couldn't take it, or Copy as
   Markdown copied the item or couldn't. `notes_unread` is a tray send whose
   notes the window couldn't read for Copy as Markdown or Edit. */
export type QueueNotice =
  | { readonly kind: 'refused'; readonly refusal: SendRefusal }
  | { readonly kind: 'failed'; readonly failure: 'not_main_frame' | 'unavailable' }
  | { readonly kind: 'copied' }
  | { readonly kind: 'copy_failed' }
  | { readonly kind: 'notes_unread' };

export interface SendQueueState {
  snapshot: SendQueueSnapshot;
  /* The items with an action in flight, whose buttons wait for its answer. */
  busy: ReadonlySet<string>;
  /* Each waiting item's notice. It goes with the item's next action, and
     with the item once it leaves the queue. */
  notices: ReadonlyMap<string, QueueNotice>;
  /* How many of the window's edits desktop main took for each waiting item,
     so every view of a tray send reads its notes again after one. The count
     goes with the item once it leaves the queue. */
  edits: ReadonlyMap<string, number>;
  /* Text sends the window's Remove took out of the queue, while desktop
     main's returned list doesn't hold them yet, so their words reach their
     box even before main pushes. */
  removed: readonly ReturnedText[];
  /* The returned texts a box took, which no box takes again. */
  taken: ReadonlySet<string>;
}

export interface SendQueueStore {
  subscribe: (listener: () => void) => () => void;
  getState: () => SendQueueState;
  /* A text send through desktop main's type IPC. */
  type: (request: SendTypeRequest) => Promise<SendTypeOutcome>;
  /* An action on a queued item. Its buttons wait while it runs in every
     view, and a refusal or failure shows as the item's notice in every
     view. */
  act: (action: SendQueueAction) => Promise<SendQueueActionOutcome>;
  /* Sets or clears an item's notice. */
  notice: (id: string, notice: QueueNotice | null) => void;
  /* A box took returned text: no box takes it again, and desktop main drops
     it from its returned list. */
  take: (id: string) => Promise<SendQueueActionOutcome>;
  /* The user's editor for an item opened (`open` true) or closed. Desktop
     main types nothing of the item's session while the editor is open, so
     the words the user is changing don't go first. Its answer changes no
     view: Save answers for itself. */
  editing: (id: string, open: boolean) => void;
}

const EMPTY_SNAPSHOT: SendQueueSnapshot = { queues: [], returned: [] };

function withId<T>(set: ReadonlySet<T>, value: T): ReadonlySet<T> {
  return new Set(set).add(value);
}

function withoutId<T>(set: ReadonlySet<T>, value: T): ReadonlySet<T> {
  const next = new Set(set);
  next.delete(value);
  return next;
}

/* The map's entries for the waiting items alone, or the map itself when it
   holds no other. */
function waitingOnly<T>(map: ReadonlyMap<string, T>, waiting: ReadonlySet<string>): ReadonlyMap<string, T> {
  return [...map.keys()].some(id => !waiting.has(id)) ? new Map([...map].filter(([id]) => waiting.has(id))) : map;
}

function noticesWithout(notices: ReadonlyMap<string, QueueNotice>, id: string): ReadonlyMap<string, QueueNotice> {
  if (!notices.has(id)) return notices;
  const next = new Map(notices);
  next.delete(id);
  return next;
}

export function findItem(snapshot: SendQueueSnapshot, id: string): QueuedItem | null {
  for (const queue of snapshot.queues) {
    const item = queue.items.find(candidate => candidate.id === id);
    if (item) return item;
  }
  return null;
}

/* The hosted tab's queue, or null while it holds nothing. */
export function queueOf(state: SendQueueState, sessionId: string): SendQueueView | null {
  const queue = state.snapshot.queues.find(candidate => candidate.sessionId === sessionId);
  return queue && queue.items.length > 0 ? queue : null;
}

/* The text on its way back to `box` that no box took yet: desktop main's
   returned list, then the texts the window's Remove took that the list
   doesn't hold yet, each once. */
export function returnedTo(state: SendQueueState, box: SendBox): ReturnedText[] {
  const listed = new Set(state.snapshot.returned.map(text => text.id));
  return [...state.snapshot.returned, ...state.removed.filter(text => !listed.has(text.id))]
    .filter(text => text.box === box && !state.taken.has(text.id));
}

/* The store over one bridge. It follows the bridge while any view
   subscribes, and reads the snapshot again when the first view subscribes
   after none did. A read that fails keeps the snapshot the store holds,
   and a read that answers after a push keeps the push, which is newer. */
export function createSendQueueStore(bridge: FactorySendQueueBridge): SendQueueStore {
  let state: SendQueueState = {
    snapshot: EMPTY_SNAPSHOT, busy: new Set(), notices: new Map(), edits: new Map(), removed: [], taken: new Set(),
  };
  const listeners = new Set<() => void>();
  let stopFollowing: (() => void) | null = null;

  function set(change: Partial<SendQueueState>) {
    state = { ...state, ...change };
    for (const listener of [...listeners]) listener();
  }

  /* A new snapshot drops the notices and edit counts of items that left the
     queue, and the removed texts its returned list now holds. */
  function follow(snapshot: SendQueueSnapshot) {
    const waiting = new Set(snapshot.queues.flatMap(queue => queue.items.map(item => item.id)));
    const listed = new Set(snapshot.returned.map(text => text.id));
    const removed = state.removed.some(text => listed.has(text.id)) ? state.removed.filter(text => !listed.has(text.id)) : state.removed;
    set({ snapshot, notices: waitingOnly(state.notices, waiting), edits: waitingOnly(state.edits, waiting), removed });
  }

  function start() {
    let pushed = false;
    const stop = bridge.onChanged(snapshot => {
      pushed = true;
      follow(snapshot);
    });
    stopFollowing = stop;
    bridge.snapshot().then(snapshot => {
      if (!pushed && stopFollowing === stop) follow(snapshot);
    }, () => {
      /* An unanswered read keeps the snapshot the store holds; the next push
         brings the queue. */
    });
  }

  function subscribe(listener: () => void) {
    listeners.add(listener);
    if (listeners.size === 1) start();
    return () => {
      listeners.delete(listener);
      if (listeners.size === 0 && stopFollowing) {
        stopFollowing();
        stopFollowing = null;
      }
    };
  }

  async function act(action: SendQueueAction): Promise<SendQueueActionOutcome> {
    const { id } = action;
    const item = findItem(state.snapshot, id);
    set({ busy: withId(state.busy, id), notices: noticesWithout(state.notices, id) });
    let outcome: SendQueueActionOutcome;
    try {
      outcome = await bridge.act(action);
    } catch {
      outcome = { kind: 'failed', failure: 'unavailable' };
    }
    const change: Partial<SendQueueState> = { busy: withoutId(state.busy, id) };
    if (outcome.kind === 'refused' || outcome.kind === 'failed') {
      change.notices = new Map(state.notices).set(id, outcome);
    }
    if (outcome.kind === 'edited') change.edits = new Map(state.edits).set(id, (state.edits.get(id) ?? 0) + 1);
    if (outcome.kind === 'removed' && outcome.text !== null && item?.kind === 'text'
      && !state.snapshot.returned.some(text => text.id === id)) {
      change.removed = [...state.removed, {
        id, sessionId: item.sessionId, agentName: item.agentName, box: item.box, text: outcome.text, cause: 'removed_by_user',
        returnedAt: new Date().toISOString(),
      }];
    }
    set(change);
    return outcome;
  }

  async function take(id: string): Promise<SendQueueActionOutcome> {
    set({ taken: withId(state.taken, id), removed: state.removed.filter(text => text.id !== id) });
    try {
      return await bridge.act({ action: 'take_returned', id });
    } catch {
      return { kind: 'failed', failure: 'unavailable' };
    }
  }

  async function editing(id: string, open: boolean): Promise<void> {
    try {
      await bridge.act({ action: open ? 'edit_begin' : 'edit_end', id });
    } catch {
      /* An unanswered hold leaves the item to desktop main's own bound on
         holds, and Save still answers for the edit. */
    }
  }

  return {
    subscribe,
    getState: () => state,
    type: request => bridge.type(request),
    act,
    notice: (id, notice) => set({ notices: notice ? new Map(state.notices).set(id, notice) : noticesWithout(state.notices, id) }),
    take,
    editing: (id, open) => { void editing(id, open); },
  };
}

/* The window's store, over host.ts's bridge, made on first use. */
let windowStore: SendQueueStore | null = null;
function windowSendQueueStore(): SendQueueStore {
  windowStore ??= createSendQueueStore(factorySendQueue);
  return windowStore;
}

const SendQueueStoreContext = createContext<SendQueueStore | null>(null);
/* Hands views a store of their own, as a test does; without it every view
   reads the window's store. */
export const SendQueueStoreProvider = SendQueueStoreContext.Provider;

export function useSendQueueStore(): SendQueueStore {
  return useContext(SendQueueStoreContext) ?? windowSendQueueStore();
}

export function useSendQueue(): { store: SendQueueStore; state: SendQueueState } {
  const store = useSendQueueStore();
  const state = useSyncExternalStore(store.subscribe, store.getState);
  return { store, state };
}
