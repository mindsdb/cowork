// A computer task's state (ENG-5770, ARCHITECTURE.md section 3): the one
// object the executor (computerNav.js), the intent router (intent.js) and the
// narrator (narrator.js) share.
//
//   {id, objective: {text, version, inputs}, status, steps, observation, doing, heard, updated_at}
//
// `doing`: what the executor is doing right now ({action, target}: read,
// open, click, type, scroll, press_key), for the widget's legend; null when
// nothing. `heard`: this change came from what the person just said (a stop,
// a yes or no, a new objective), so GPT-Live is already answering it and the
// narrator says nothing more. Each update clears it unless it sets it.
//
// status: running | waiting_confirm | waiting_help | blocked | done | failed | stopped.
// waiting_help: stuck, it asked the person where to go (stuck.js); their
// answer joins the objective and the task goes on.
// Whoever changes it calls `update`, and every listener hears the new state
// with the old one, so the narrator can tell what changed.

export const STATUSES = ['running', 'waiting_confirm', 'waiting_help', 'blocked', 'done', 'failed', 'stopped'];
export const FINISHED = new Set(['blocked', 'done', 'failed', 'stopped']);
// Steps kept whole in a decision's state; older ones are counted.
export const COMPACT_STEPS = 8;

let seq = 0;

export function createTaskState({ text, inputs = {}, app = '', now = Date.now } = {}) {
  seq += 1;
  let state = {
    id: `ct_${now().toString(36)}_${seq}`,
    objective: { text: String(text || '').trim(), version: 1, inputs: { ...inputs }, app: String(app || '') },
    status: 'running',
    steps: [],
    observation: { app: '', window: '', summary: '' },
    doing: null,
    heard: false,
    note: '',
    updated_at: now(),
  };
  const listeners = new Set();
  // Wakes whoever waits on the person (a confirmation), with their answer.
  let answerConfirm = null;
  // Wakes the executor stuck on the person's help, once they answer (a new objective).
  let answerHelp = null;
  // Set once the task is stopped: the executor checks it at each step boundary.
  const controller = new AbortController();

  const update = (change) => {
    const before = state;
    const patch = typeof change === 'function' ? change(state) : change;
    state = { ...state, heard: false, ...patch, updated_at: now() };
    listeners.forEach((fn) => fn(state, before));
    return state;
  };

  return {
    get: () => state,
    get signal() { return controller.signal; },
    update,
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    addStep(step) {
      return update((s) => ({ steps: [...s.steps, { n: s.steps.length + 1, ...step }] }));
    },
    /** A new version of the objective: the executor takes it at its next step. */
    setObjective({ text, inputs, append = false, heard = false }) {
      const helped = state.status === 'waiting_help';
      const next = update((s) => ({
        heard,
        ...(helped ? { status: 'running', note: '' } : {}),
        objective: {
          ...s.objective,
          text: append ? `${s.objective.text} ${String(text || '').trim()}`.trim() : String(text || '').trim() || s.objective.text,
          inputs: inputs ? { ...s.objective.inputs, ...inputs } : s.objective.inputs,
          version: s.objective.version + 1,
        },
      }));
      if (helped) answerHelp?.(true);
      return next;
    },
    /** Stuck: asks the person `question`; resolves true once they answer (setObjective), false if the task stops. */
    waitForHelp(question) {
      update({ status: 'waiting_help', note: String(question || ''), doing: null });
      return new Promise((resolve) => {
        answerHelp = (yes) => { answerHelp = null; resolve(yes); };
        controller.signal.addEventListener('abort', () => answerHelp?.(false), { once: true });
      });
    },
    /** Resolves true or false once the person answers (`confirm`), or false if the task stops. */
    waitForConfirm(what) {
      update({ status: 'waiting_confirm', note: String(what || '') });
      return new Promise((resolve) => {
        answerConfirm = (yes) => { answerConfirm = null; resolve(yes); };
        controller.signal.addEventListener('abort', () => answerConfirm?.(false), { once: true });
      });
    },
    /** Answers the waiting confirmation; a no stops the task with `note` (what didn't go through, and why). */
    confirm(yes, note = '', { heard = false } = {}) {
      if (!answerConfirm) return false;
      const asked = state.note;
      update({ heard, status: yes ? 'running' : 'stopped', ...(yes ? {} : { doing: null }), note: yes ? '' : note || `${asked ? `${asked} ` : ''}It didn't go through: the person said no.` });
      answerConfirm(Boolean(yes));
      return true;
    },
    stop(note = 'Stopped by the person.', { heard = false } = {}) {
      if (FINISHED.has(state.status)) return false;
      update({ status: 'stopped', note, doing: null, heard });
      controller.abort();
      return true;
    },
    finish(status, note = '') {
      if (FINISHED.has(state.status)) return state;
      return update({ status, note, doing: null });
    },
  };
}

const stepLine = (s) => `${s.n}. ${s.action}${s.target_label ? ` "${s.target_label}"` : ''}: ${s.result}`;

/**
 * The state as a decision model or GPT-Live gets it: the objective, the
 * status, where it is, and the latest COMPACT_STEPS steps (older ones only
 * counted). Input values stay out: only their names.
 */
export function compactState(state, { maxSteps = COMPACT_STEPS } = {}) {
  if (!state) return null;
  const steps = state.steps || [];
  const recent = steps.slice(-maxSteps);
  const older = steps.length - recent.length;
  return {
    objective: state.objective.text,
    objective_version: state.objective.version,
    inputs: Object.keys(state.objective.inputs || {}),
    status: state.status,
    ...(state.note ? { note: state.note } : {}),
    where: [state.observation?.app, state.observation?.window].filter(Boolean).join(' - '),
    ...(older > 0 ? { earlier_steps: `${older} earlier steps` } : {}),
    steps: recent.map(stepLine),
  };
}

/** One line of the state, for a person to hear or read. */
export function describeTask(state) {
  if (!state) return '';
  const last = state.steps.at(-1);
  const where = state.observation?.app ? ` in ${state.observation.app}` : '';
  const doing = last ? ` Last step: ${last.action}${last.target_label ? ` "${last.target_label}"` : ''} (${last.result}).` : '';
  const note = state.note ? ` ${state.note}` : '';
  return `Computer task "${state.objective.text}"${where}: ${state.status.replace('_', ' ')}, ${state.steps.length} steps.${doing}${note}`;
}
