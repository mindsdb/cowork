/*
 * The background lane (ENG-5836 Phase 6): work that never takes the person's screen.
 *
 * - takesScreen: whether an action needs the focus, the pointer or the keyboard (or brings a window
 *   up). The runtime refuses such an action on the bg lane (voice-runtime.ts), whatever planned it.
 * - What the bg lane may do: read (windows, the screen), wait, connectors and Anton's own tasks, and
 *   set a field's value by Accessibility alone (helper `el_set`, contract v1.11: no focus, no click,
 *   no keys; it fails rather than falls back to the screen).
 * - Connectors first: a background goal Anton can do with a connector (mail, calendar, Slack, files)
 *   goes to Anton's task path, not to the screen (connectorFirst).
 * - The screen gate: a background goal that does need the screen asks once, when the person has
 *   stopped typing and moving for IDLE_MS; while they are busy it waits; "not now" holds it until
 *   they ask again; "yes" moves it to the fg lane.
 */
import type { RuntimeAction } from './voice-runtime';

/** Kinds the bg lane may run: nothing here takes the focus, the pointer or the keyboard. */
const BACKGROUND_KINDS = new Set(['read.window', 'read.element', 'read.elements', 'read.screen', 'see.screenshot', 'tab.list', 'desktop.list', 'desktop.scan', 'system.wait', 'clip.read', 'task.anton', 'connector.call']);

/** Whether an action takes the person's screen: the focus, the pointer, the keyboard, or a window brought up. */
export function takesScreen(action: Pick<RuntimeAction, 'kind' | 'args'>): boolean {
  if (BACKGROUND_KINDS.has(action.kind) || action.kind.startsWith('connector.')) return false;
  // A field's value set by Accessibility alone (el_set) leaves the screen as it is.
  if (action.kind === 'element.set' && action.args?.background === true) return false;
  return true;
}

/** Goals Anton does with a connector rather than on the screen: mail, calendar, chat, files and summaries of them. */
const CONNECTOR_GOAL = /\b(?:inbox|e-?mails?|mail|invoice|thread|calendar|meetings?|events?|slack|channel|messages?|docs?|drive|files?|design review|who(?:'s| is) in)\b/i;
const SCREEN_VERB = /\b(?:open|click|press|send|submit|fill|type|go to|bring up|switch|show me)\b/i;

/** Whether a background goal goes to Anton's task path (a connector can do it) rather than the screen. */
export function connectorFirst(goal: string): boolean {
  const g = String(goal || '');
  return CONNECTOR_GOAL.test(g) && !SCREEN_VERB.test(g);
}

/** Words that ask for background work ("in the background", "without switching", "when I'm done"). */
export const BACKGROUND_WORDS = /\b(?:in the background|without switching|behind the scenes|while I (?:work|type)|when I'?m done|when you can)\b/i;

export const IDLE_MS = 2_000;
export type GateState = 'waiting' | 'asking' | 'granted' | 'held';

/**
 * The screen gate for one background goal that needs the screen. `input(t)`: the person typed or moved
 * (the helper's input watch). `tick()` asks once when they've been idle IDLE_MS. Asks at most once:
 * after "not now" it holds until `again()` (they asked for it again).
 */
export function createScreenGate({ now, ask, idleMs = IDLE_MS }: { now: () => number; ask: () => void; idleMs?: number }) {
  let state: GateState = 'waiting';
  let lastInput = -Infinity;
  let asks = 0;
  return {
    input(t = now()) { lastInput = Math.max(lastInput, t); },
    tick(): GateState {
      if (state === 'waiting' && asks === 0 && now() - lastInput >= idleMs) { state = 'asking'; asks += 1; ask(); }
      return state;
    },
    answer(yes: boolean): GateState { if (state === 'asking') state = yes ? 'granted' : 'held'; return state; },
    again() { if (state === 'held') { state = 'waiting'; asks = 0; } },
    state: () => state,
    asks: () => asks,
    idleFor: () => now() - lastInput,
  };
}
