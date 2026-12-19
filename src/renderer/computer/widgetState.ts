/*
 * The floating widget's state, as a pure reducer: what the orb and the pill
 * show. Main's events (computer:widget-state), the talk key
 * (computer:talk), the transcript and the turn's stream all come through it.
 *
 * Phases are the contract's: idle, listening, thinking, working, waiting,
 * done, error and stopped. `waiting` is the confirm pill.
 */

import type { CallState, CallTask, WidgetConfirm, WidgetEvent, WidgetState } from '../../shared/computer-contract';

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
  /** A call was asked for and its microphone isn't live yet: "Connecting", the orb opening. */
  connecting: boolean;
  /** Bumped at each new turn (spoken or typed), so a turn's answer is its own card. */
  turns: number;
}

export const INITIAL_WIDGET: WidgetModel = {
  phase: 'idle', label: '', transcript: '', answer: '', preview: null, confirm: null, typing: false, error: '', stops: 0, call: null, connecting: false, turns: 0,
};

const LIVE = new Set(['starting', 'live']);

/* The widget's phase for a call: starting reads as thinking; the open
   microphone as listening; Anton speaking or working as working; an open
   call that is quiet as idle. A call that ends after being up is done. */
function withCall(state: WidgetModel, call: CallState): WidgetModel {
  const was = state.call;
  // Connecting until the call is live (its microphone open) or over.
  const connecting = call.phase === 'starting' || (state.connecting && !(call.phase === 'live' || call.phase === 'ended' || call.phase === 'unavailable' || (was !== null && LIVE.has(was.phase) && !LIVE.has(call.phase))));
  const next = { ...state, call, connecting };
  if (call.phase === 'unavailable') return { ...next, typing: true };
  if (!LIVE.has(call.phase)) {
    if (was && LIVE.has(was.phase)) return { ...next, phase: state.phase === 'error' ? 'error' : 'done', label: call.notice };
    return next;
  }
  if (state.confirm) return next;  // the pill waits; its phase stays
  // The call's words are heard, not shown: the pill shows what is being done,
  // never what Anton says (nor a long answer's whole, nor what a read found).
  if (call.phase === 'starting') return { ...next, phase: 'thinking', label: '' };
  if (call.micOn && !call.agentSpeaking) return { ...next, phase: 'listening', label: '' };
  if (call.agentSpeaking || call.working) return { ...next, phase: 'working', label: '' };
  return { ...next, phase: state.phase === 'listening' || state.phase === 'thinking' ? 'idle' : state.phase };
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
  | { type: 'settle' }
  | { type: 'connecting' }
  | { type: 'connecting_off' };

/** Phases that fade back to idle on their own. */
export const SETTLING: ReadonlySet<WidgetState> = new Set(['done', 'error', 'stopped']);

export function widgetReducer(state: WidgetModel, action: WidgetAction): WidgetModel {
  switch (action.type) {
    case 'connecting_off':
      return state.connecting ? { ...state, connecting: false, phase: state.phase === 'thinking' ? 'idle' : state.phase } : state;
    case 'connecting':
      return { ...state, connecting: true, phase: 'thinking', label: '', answer: '', error: '', typing: false, preview: null };
    case 'talk_down':
      if (state.confirm) return state;
      return { ...state, phase: 'listening', label: '', transcript: '', answer: '', error: '', typing: false, preview: null, turns: state.turns + 1 };
    case 'talk_up':
      if (state.phase !== 'listening') return state;
      return state.transcript.trim() ? { ...state, phase: 'thinking' } : { ...state, phase: 'idle' };
    case 'transcript':
      return state.phase === 'listening' ? { ...state, transcript: action.text } : state;
    case 'submit':
      return { ...state, phase: 'thinking', transcript: action.text, answer: '', error: '', typing: false, label: '', turns: state.turns + 1 };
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

/** The pill's status word: what the widget is doing, short. */
export type LineStatus = 'connecting' | 'listening' | 'thinking' | 'acting' | 'speaking' | 'waiting' | 'needHelp' | 'done' | 'failed' | 'blocked' | 'stopped';

export interface WidgetLine {
  status: LineStatus | null;
  /** What it is doing this instant ("Clicking New Meeting"): an action on a target, or main's own label. */
  doing: { action: CallTask['action']; target: string } | null;
  label: string;
  /** Why it stopped, or what it needs (a failure's message, the stuck question). */
  detail: string;
}

const ENDED_TASK = new Set<CallTask['status']>(['done', 'failed', 'blocked', 'stopped']);

/** A call's finished computer task, as a key that changes with what it says; '' while none or one runs. */
export function endedTaskKey(model: WidgetModel): string {
  const task = model.call && (model.call.phase === 'live' || model.call.phase === 'starting') ? model.call.task : null;
  return task && ENDED_TASK.has(task.status) ? `${task.status}|${task.note}` : '';
}

/** The model without its call's computer task: once a finished task's news fades, the pill shows the call. */
export function withoutTask(model: WidgetModel): WidgetModel {
  return model.call ? { ...model, call: { ...model.call, task: null } } : model;
}

/* The status and legend for the pill, from the call's computer task first,
   then the widget's phase. Never what the person said. */
export function widgetLine(model: WidgetModel): WidgetLine {
  const task = model.call && (model.call.phase === 'live' || model.call.phase === 'starting') ? model.call.task : null;
  const line = (status: LineStatus | null, detail = '', doing: WidgetLine['doing'] = null): WidgetLine => ({ status, doing, label: doing ? '' : model.label, detail });
  if (model.phase === 'error') return line('failed', model.error);
  // Asked for, not yet listening: "Connecting", never "Thinking" before anything was said.
  if (model.connecting) return line('connecting');
  if (task) {
    const doing = task.action ? { action: task.action, target: task.target } : null;
    switch (task.status) {
      case 'waiting_confirm': return line('waiting', task.note);
      case 'waiting_help': return line('needHelp', task.note);
      case 'done': return line('done');
      case 'failed': return line('failed', task.note);
      case 'blocked': return line('blocked', task.note);
      case 'stopped': return line('stopped', task.note);
      default:
        if (model.phase === 'listening') return line('listening', '', doing);
        return line(doing && !['read', 'look', 'plan', 'help', 'read_from'].includes(doing.action) ? 'acting' : 'thinking', '', doing);
    }
  }
  // It asked a question and waits, the microphone open: the answer goes straight in.
  const call = model.call;
  if (call?.phase === 'live' && call.micOn && !call.agentSpeaking && !call.working && /\?\s*$/.test(call.agent || '')) return line('waiting');
  switch (model.phase) {
    case 'listening': return line('listening');
    case 'thinking': return line('thinking');
    case 'working': return line(model.call?.agentSpeaking ? 'speaking' : model.preview || model.label ? 'acting' : 'thinking');
    case 'waiting': return line('waiting');
    case 'done': return line('done');
    case 'stopped': return line('stopped');
    default: return line(null);
  }
}

/** The widget's one line of news (ENG-5770 owner retest): what shows in the caption slot beside the orb and its bubble. */
export interface WidgetCaption {
  text: string;
  /** Its dot's colour: a failure's, a question's, or the accent. */
  status: LineStatus | null;
  /** How long it shows, in ms; 0 while it waits on the person (it stays until answered). */
  ms: number;
}

/*
 * The caption: one short line, never two. Nothing while the agent speaks (its
 * wave says so) or while the confirm card asks. A failure says what failed; a
 * question waiting on the person says so and stays; otherwise what it is
 * doing ("Reading Terminal"), else its status word, for a few seconds. The
 * typed field's notice takes it while the field is open.
 */
export function widgetCaption({ model, shown, statusText, legend, notice = '', fade }: {
  model: WidgetModel;
  shown: WidgetLine;
  statusText: string;
  legend: string;
  notice?: string;
  fade: { status: number; notice: number };
}): WidgetCaption | null {
  if (model.confirm) return null;
  if (model.typing) return notice ? { text: notice, status: null, ms: fade.notice } : null;
  if (model.call?.agentSpeaking && LIVE.has(model.call.phase)) return null;
  const status = shown.status;
  if (status === 'failed' || status === 'blocked') return { text: shown.detail || statusText, status, ms: fade.notice };
  if (status === 'waiting' || status === 'needHelp') return { text: statusText, status, ms: 0 };
  if (status === 'done' || status === 'stopped') return { text: shown.detail || statusText, status, ms: fade.notice };
  const text = legend || statusText;
  return text ? { text, status, ms: fade.status } : null;
}
