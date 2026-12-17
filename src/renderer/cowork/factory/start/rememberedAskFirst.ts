import { useEffect, useSyncExternalStore } from 'react';
import { FACTORY_CLAUDE_ASK_FIRST_PATH, type FactoryClaudeAskFirst } from '../../../../shared/factory-contract';
import { authFetch, BASE } from '../../api';
import { MalformedBody, record } from '../health/parseHelpers';

/*
 * The user's "Ask in the Inbox for this agent" for Claude Code, remembered
 * in the sidecar's user settings (cowork-server's work_settings.py) and
 * shared by every Claude Code start card and the Start box through this
 * module's store. A click on one card saves it, so the next card opens on
 * it, after a restart too.
 *
 * `on` is null until a read answers, and stays null when the read fails or
 * the sidecar predates the route. Readers take null as on, today's default,
 * so an unread setting never starts an agent without its Inbox asks.
 * `saveFailed` says the last click wasn't kept for new agents; the card that
 * took it still starts its agent on the click.
 */

export interface RememberedAskFirst {
  readonly on: boolean | null;
  readonly saveFailed: boolean;
}

/* Read at request time, as the other Factory requests do, so the store
   keeps one answer for each sidecar address. */
const url = () => new URL(FACTORY_CLAUDE_ASK_FIRST_PATH, new URL(BASE, window.location.href)).href;

const UNREAD: RememberedAskFirst = { on: null, saveFailed: false };

interface Store {
  /* The sidecar address the answer came from. */
  url: string | null;
  state: RememberedAskFirst;
  inFlight: Promise<void> | null;
  /* Bumped by each save and the test reset, so an older read can't publish
     over a newer save. */
  generation: number;
}

const store: Store = { url: null, state: UNREAD, inFlight: null, generation: 0 };
const listeners = new Set<() => void>();

function publish(state: RememberedAskFirst): void {
  store.state = state;
  listeners.forEach(listener => listener());
}

/* The setting in a GET's or a PUT's answer. Any other body throws MalformedBody. */
export function parseClaudeAskFirst(body: unknown): FactoryClaudeAskFirst {
  const row = record(body);
  if (typeof row.on !== 'boolean') throw new MalformedBody();
  return { on: row.on };
}

/* Reads once per sidecar address. A failed read reads again on the next
   reader's mount. */
function startRead(): void {
  const address = url();
  if (store.url !== address) {
    store.url = address;
    store.inFlight = null;
    store.generation += 1;
    if (store.state !== UNREAD) publish(UNREAD);
  }
  if (store.inFlight || store.state.on !== null) return;
  const generation = store.generation;
  store.inFlight = authFetch(address)
    .then(async response => (response.ok ? parseClaudeAskFirst(await response.json()).on : null))
    .catch(() => null)
    .then(on => {
      if (generation !== store.generation) return;
      store.inFlight = null;
      if (on !== null) publish({ ...store.state, on });
    });
}

/* Saves `on` for every new Claude Code agent, and answers whether it was
   kept. Every reader shows the saved value at once. The window's proof rides
   on the request, as on every Factory write from the main window
   (server-token-listener.ts in desktop main adds it). */
export async function saveRememberedAskFirst(on: boolean): Promise<boolean> {
  store.generation += 1;
  const generation = store.generation;
  store.inFlight = null;
  let saved: boolean | null;
  try {
    const response = await authFetch(url(), {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ on } satisfies FactoryClaudeAskFirst),
    });
    saved = response.ok ? parseClaudeAskFirst(await response.json()).on : null;
  } catch {
    saved = null;
  }
  if (generation !== store.generation) return saved === on;
  publish(saved === null ? { ...store.state, saveFailed: true } : { on: saved, saveFailed: false });
  return saved === on;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

const snapshot = () => store.state;

/* The setting for a Start no card shows, such as a Send back's redo the
   window starts by itself: one read, as a card's mount makes, then the value.
   Null when the read failed, which the caller takes as on. */
export async function readRememberedAskFirst(): Promise<boolean | null> {
  startRead();
  await store.inFlight;
  return store.state.on;
}

export function useRememberedAskFirst(): RememberedAskFirst {
  useEffect(() => { startRead(); }, []);
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}

/* Tests start each case from an unread store. */
export function resetRememberedAskFirstForTests(): void {
  store.url = null;
  store.inFlight = null;
  store.generation += 1;
  store.state = UNREAD;
}
