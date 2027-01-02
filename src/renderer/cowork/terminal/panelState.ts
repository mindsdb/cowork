import { useSyncExternalStore } from 'react';

/*
 * Whether the Terminal panel shows, shared by the side bar's button, the
 * panel, View › Terminal and Cmd+J, and kept across launches. Showing it on
 * a key or a click also asks the panel to move focus into the active tab.
 * The panel's height, which the resize handle above it sets, is kept the
 * same way, and is one height in Cowork, Code and Factory's Terminal slot.
 */

const STORAGE_KEY = 'cowork.userTerminal.shown';
const HEIGHT_KEY = 'cowork.userTerminal.height';

/* The panel's height in pixels: Factory's bounds for its Terminal slot, the
   height a first launch draws, and how far an arrow key on the resize handle
   moves it. */
export const TERMINAL_HEIGHT = { min: 160, max: 520, initial: 300, step: 16 } as const;

/* Whether the Terminal exists at all: the factory route answers and the host
   has a Terminal bridge. The side bar's button, the panel and Factory's
   Terminal slot read it. */
export function terminalAvailable(factoryAvailable: boolean, bridge: unknown): boolean {
  return factoryAvailable && bridge !== null && bridge !== undefined;
}

interface PanelState {
  readonly shown: boolean;
  /* Counts the requests to move focus into the terminal. */
  readonly focusRequest: number;
}

function readShown(): boolean {
  try { return window.localStorage.getItem(STORAGE_KEY) === '1'; } catch { return false; }
}

function writeShown(shown: boolean) {
  try { window.localStorage.setItem(STORAGE_KEY, shown ? '1' : '0'); } catch { /* Storage can be unavailable. */ }
}

let state: PanelState = { shown: readShown(), focusRequest: 0 };
const listeners = new Set<() => void>();

function set(next: PanelState) {
  state = next;
  writeShown(next.shown);
  for (const listener of listeners) listener();
}

export const terminalPanel = {
  get: () => state,
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  },
  show: () => set({ shown: true, focusRequest: state.focusRequest + 1 }),
  /* Shows the panel and leaves focus to the caller. */
  reveal: () => set({ ...state, shown: true }),
  hide: () => set({ ...state, shown: false }),
  toggle: () => (state.shown ? terminalPanel.hide() : terminalPanel.show()),
};

export function useTerminalPanel(): PanelState {
  return useSyncExternalStore(terminalPanel.subscribe, terminalPanel.get, terminalPanel.get);
}

function clampHeight(value: number): number {
  return Math.round(Math.max(TERMINAL_HEIGHT.min, Math.min(TERMINAL_HEIGHT.max, value)));
}

/* A saved height that is missing or not a number reads as the first height. */
function readHeight(): number {
  try {
    const saved = Number(window.localStorage.getItem(HEIGHT_KEY));
    return saved > 0 ? clampHeight(saved) : TERMINAL_HEIGHT.initial;
  } catch {
    return TERMINAL_HEIGHT.initial;
  }
}

let height = readHeight();
const heightListeners = new Set<() => void>();

/* The panel's height, kept apart from whether it shows, so a drag on the
   resize handle redraws only the panel and the slot it sizes. */
export const terminalHeight = {
  get: () => height,
  subscribe(listener: () => void) {
    heightListeners.add(listener);
    return () => { heightListeners.delete(listener); };
  },
  set(next: number) {
    const clamped = clampHeight(next);
    if (clamped === height) return;
    height = clamped;
    try { window.localStorage.setItem(HEIGHT_KEY, String(clamped)); } catch { /* Storage can be unavailable. */ }
    for (const listener of heightListeners) listener();
  },
};

export function useTerminalHeight(): number {
  return useSyncExternalStore(terminalHeight.subscribe, terminalHeight.get, terminalHeight.get);
}
