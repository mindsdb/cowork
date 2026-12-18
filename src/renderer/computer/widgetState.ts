/*
 * The floating widget's state, as a pure reducer: what the orb and the pill
 * show. Main's events (computer:widget-state), the talk key
 * (computer:talk), the transcript and the turn's stream all come through it.
 *
 * Phases are the contract's: idle, listening, thinking, working, waiting,
 * done, error and stopped. `waiting` is the confirm pill.
 */

import type { CallState, WidgetConfirm, WidgetEvent, WidgetState } from '../../shared/computer-contract';

export interface WidgetModel {
  phase: WidgetState;
  label: string;
  /** What the person said or typed for the current turn. */
  transcript: string;
  answer: string;
  preview: { x: number; y: number; label: string } | null;
  confirm: WidgetConfirm | null;
  /** The typed field is open. */
  typing: boolean;
  error: string;
  /** Bumped on a stop, so the component aborts its turn once per stop. */
  stops: number;
  /** The app's voice call, as the app's window last reported it; null with none. */
  call: CallState | null;
}

export const INITIAL_WIDGET: WidgetModel = {
  phase: 'idle', label: '', transcript: '', answer: '', preview: null, confirm: null, typing: false, error: '', stops: 0, call: null,
};

const LIVE = new Set(['starting', 'live']);

/* The widget's phase for a call: starting reads as thinking; the open
   microphone as listening; Anton speaking or working as working; an open
   call that is quiet as idle. A call that ends after being up is done. */
function withCall(state: WidgetModel, call: CallState): WidgetModel {
  const was = state.call;
  const next = { ...state, call };
  if (call.phase === 'unavailable') return { ...next, typing: true };
  if (!LIVE.has(call.phase)) {
    if (was && LIVE.has(was.phase)) return { ...next, phase: state.phase === 'error' ? 'error' : 'done', label: call.notice };
    return next;
  }
  if (state.confirm) return next;  // the pill waits; its phase stays
  const answer = call.agent || state.answer;
  if (call.phase === 'starting') return { ...next, phase: 'thinking', label: '' };
  if (call.micOn && !call.agentSpeaking) return { ...next, phase: 'listening', transcript: call.user, label: '', answer };
  if (call.agentSpeaking || call.working) return { ...next, phase: 'working', label: '', answer };
  return { ...next, phase: state.phase === 'listening' || state.phase === 'thinking' ? 'idle' : state.phase, answer };
}

export type WidgetAction =
  | { type: 'event'; event: WidgetEvent }
  | { type: 'talk_down' }
  | { type: 'talk_up' }
  | { type: 'transcript'; text: string }
  | { type: 'submit'; text: string }
  | { type: 'chunk'; text: string }
  | { type: 'done' }
  | { type: 'failed'; message: string }
  | { type: 'type_open' }
  | { type: 'type_close' }
  | { type: 'settle' };

/** Phases that fade back to idle on their own. */
export const SETTLING: ReadonlySet<WidgetState> = new Set(['done', 'error', 'stopped']);

export function widgetReducer(state: WidgetModel, action: WidgetAction): WidgetModel {
  switch (action.type) {
    case 'talk_down':
      if (state.confirm) return state;
      return { ...state, phase: 'listening', label: '', transcript: '', answer: '', error: '', typing: false, preview: null };
    case 'talk_up':
      if (state.phase !== 'listening') return state;
      return state.transcript.trim() ? { ...state, phase: 'thinking' } : { ...state, phase: 'idle' };
    case 'transcript':
      return state.phase === 'listening' ? { ...state, transcript: action.text } : state;
    case 'submit':
      return { ...state, phase: 'thinking', transcript: action.text, answer: '', error: '', typing: false, label: '' };
    case 'chunk':
      return { ...state, answer: state.answer + action.text, phase: state.phase === 'thinking' ? 'working' : state.phase };
    case 'done':
      return state.phase === 'stopped' || state.phase === 'error' ? state : { ...state, phase: 'done', preview: null, label: '' };
    case 'failed':
      return { ...state, phase: 'error', error: action.message, preview: null };
    case 'type_open':
      return state.confirm ? state : { ...state, typing: true };
    case 'type_close':
      return { ...state, typing: false };
    case 'settle':
      return SETTLING.has(state.phase) && !state.confirm
        ? { ...state, phase: 'idle', label: '', preview: null, error: '' }
        : state;
    case 'event': {
      const e = action.event;
      switch (e.kind) {
        case 'state':
          return { ...state, phase: e.state, label: e.label, ...(e.state === 'idle' ? { preview: null } : {}) };
        case 'preview':
          return { ...state, preview: { x: e.x, y: e.y, label: e.label }, phase: state.phase === 'idle' ? 'working' : state.phase };
        case 'cancel_preview':
          return { ...state, preview: null };
        case 'answer':
          return { ...state, answer: e.text };
        case 'confirm':
          return { ...state, confirm: e.confirm, phase: 'waiting', typing: false };
        case 'confirm_closed':
          if (state.confirm?.id !== e.id) return state;
          return { ...state, confirm: null, phase: state.phase === 'waiting' ? 'working' : state.phase };
        case 'stop':
          return { ...state, phase: 'stopped', label: '', preview: null, confirm: null, stops: state.stops + 1 };
        case 'type':
          return state.confirm ? state : { ...state, typing: true };
        case 'call':
          return withCall(state, e.call);
        case 'turn': {
          const t = e.event;
          if (t.type === 'chunk') return widgetReducer(state, { type: 'chunk', text: t.text });
          if (t.type === 'progress') return { ...state, label: t.text, phase: state.phase === 'thinking' ? 'working' : state.phase };
          if (t.type === 'done') return widgetReducer(state, { type: 'done' });
          if (t.type === 'failed') return widgetReducer(state, { type: 'failed', message: t.message });
          return state;
        }
        default:
          return state;
      }
    }
    default:
      return state;
  }
}
