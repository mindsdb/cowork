// The voice call as the "Talk to your Mac" widget shows it (ENG-5748): its
// phase, the microphone, who is speaking, the computer task's status and
// what it is doing (the widget's legend), and each voice's level (0..1) for
// the widget's wave and rings. What the person said is not sent: the widget
// shows what is being done, not a transcript.

const buffer = new Uint8Array(128);

/** A voice's level from its AnalyserNode, 0..1; 0 without one. */
export function levelOf(analyser?: Pick<AnalyserNode, 'getByteFrequencyData'> | null) {
  if (!analyser?.getByteFrequencyData) return 0;
  analyser.getByteFrequencyData(buffer);
  let sum = 0;
  for (let i = 0; i < buffer.length; i += 1) sum += buffer[i];
  return Math.min(1, (sum / buffer.length / 255) * 2.6);
}

const PHASES = new Set(['idle', 'starting', 'live', 'ending', 'ended']);
// How long an ended task's status ("Done", "Couldn't finish") stays up.
export const TASK_SHOWN_MS = 6_000;
const ENDED = new Set(['blocked', 'done', 'failed', 'stopped']);

/** A computer task's state (taskState.js) as the widget's `task`; null with none, or one that ended a while ago. */
export function taskSnapshot(state: {
  status: string;
  updated_at?: number;
  doing?: { action?: string; target?: string } | null;
  note?: string;
} | null, now = Date.now()) {
  if (!state) return null;
  if (ENDED.has(state.status) && now - (state.updated_at || 0) > TASK_SHOWN_MS) return null;
  const doing = state.status === 'running' ? state.doing : null;
  return {
    status: state.status,
    action: doing?.action || '',
    target: String(doing?.target || '').slice(0, 80),
    note: String(state.note || '').slice(0, 200),
  };
}

/** The widget's legend while look_at_screen runs: the app it was asked to look at, when one was named. */
export const LOOKING_TASK = { status: 'running', action: 'look', target: '', note: '' };
export const lookingTask = (app?: string) => (typeof app === 'string' && app ? { ...LOOKING_TASK, target: app.slice(0, 80) } : LOOKING_TASK);

type Meter = Parameters<typeof levelOf>[0];
type Call = {
  phase: string;
  meters?: { current: { user?: Meter; agent?: Meter } | null };
  micOn?: boolean;
  agentSpeaking?: boolean;
  working?: boolean;
  captions?: { agent?: string };
  notice?: string;
};

export function callSnapshot(call: Call, handsFree = false, task: ReturnType<typeof taskSnapshot> = null, agentName = '', detail = '') {
  const meters = call?.meters?.current || {};
  return {
    phase: PHASES.has(call?.phase) ? call.phase : 'idle',
    micOn: Boolean(call?.micOn),
    handsFree: Boolean(handsFree),
    agentSpeaking: Boolean(call?.agentSpeaking),
    working: Boolean(call?.working),
    user: '',
    agent: String(call?.captions?.agent || ''),
    userLevel: call?.micOn ? levelOf(meters.user) : 0,
    agentLevel: levelOf(meters.agent),
    notice: String(call?.notice || ''),
    task,
    agentName: String(agentName || ''),
    // A long answer, shown whole while it was said in short.
    detail: String(detail || '').slice(0, 2000),
  };
}
