/*
 * The window's open tray sends, across pages: one list for every view that
 * asks about a writer's sends outside the send's own Library page, such as
 * an Agents row's "Working on your notes, from the tray" line. The store
 * reads the sends list with no page (listOpenTraySends) while any view
 * subscribes, and reads it again on each `tray_send.changed` frame of the
 * window's shared stream. A read that fails keeps the list the store holds.
 */
import { createContext, useContext, useSyncExternalStore } from 'react';
import type { TraySendRow } from '../../../../shared/factory-contract';
import { followFactoryEvents, type FollowFactoryEvents } from '../followFactoryEvents';
import { listOpenTraySends } from './trayRequests';

export const TRAY_SEND_CHANGED = 'tray_send.changed';

export interface OpenTraySendsStore {
  subscribe: (listener: () => void) => () => void;
  getState: () => readonly TraySendRow[];
}

/* Where the store reads the list and hears its changes; a test hands its own. */
export interface OpenTraySendsSource {
  list: (signal: AbortSignal) => Promise<TraySendRow[]>;
  follow: (follow: FollowFactoryEvents) => () => void;
}

const WINDOW_SOURCE: OpenTraySendsSource = { list: listOpenTraySends, follow: followFactoryEvents };
const NONE: readonly TraySendRow[] = [];

export function createOpenTraySendsStore(source: OpenTraySendsSource = WINDOW_SOURCE): OpenTraySendsStore {
  let sends = NONE;
  const listeners = new Set<() => void>();
  let stop: (() => void) | null = null;

  function start() {
    const controller = new AbortController();
    let reading = false;
    let dirty = false;
    /* Reads run one at a time, so an older answer never lands after a newer
       one; a change during a read reads again once it ends. */
    async function read() {
      if (reading) { dirty = true; return; }
      reading = true;
      try {
        do {
          dirty = false;
          try {
            const next = await source.list(controller.signal);
            if (controller.signal.aborted) return;
            sends = next;
            for (const listener of [...listeners]) listener();
          } catch {
            /* The list the store holds stays until a read answers. */
            if (controller.signal.aborted) return;
          }
        } while (dirty);
      } finally {
        reading = false;
      }
    }
    const unfollow = source.follow({ kinds: new Set([TRAY_SEND_CHANGED]), read: () => { void read(); }, onFrame: () => { void read(); } });
    stop = () => {
      controller.abort();
      unfollow();
    };
  }

  return {
    subscribe(listener) {
      listeners.add(listener);
      if (listeners.size === 1) start();
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0 && stop) {
          stop();
          stop = null;
        }
      };
    },
    getState: () => sends,
  };
}

/* The window's store, made on first use. */
let windowStore: OpenTraySendsStore | null = null;
function windowOpenTraySends(): OpenTraySendsStore {
  windowStore ??= createOpenTraySendsStore();
  return windowStore;
}

const OpenTraySendsContext = createContext<OpenTraySendsStore | null>(null);
/* Hands views a store of their own, as a test does; without it every view
   reads the window's store. */
export const OpenTraySendsProvider = OpenTraySendsContext.Provider;

export function useOpenTraySends(): readonly TraySendRow[] {
  const store = useContext(OpenTraySendsContext) ?? windowOpenTraySends();
  return useSyncExternalStore(store.subscribe, store.getState);
}

/* When the newest of the writer's sends in `read` was read, or null when
   none of its sends is in `read`. A send leaves `read` once its reading
   turn answers or stalls, so this follows the send alone, never the
   writer's own state: the user's own turn in the writer's tab reads no
   send. */
export function trayReadingSince(sends: readonly TraySendRow[], sessionId: string): string | null {
  let newest: string | null = null;
  for (const send of sends) {
    if (send.session_id !== sessionId || send.state !== 'read') continue;
    const at = send.read_at ?? send.updated_at;
    if (newest === null || Date.parse(at) > Date.parse(newest)) newest = at;
  }
  return newest;
}
