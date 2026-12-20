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
// waiting_help: stuck, it asked the person where to go (stuck.js), or for a
// value a read didn't find; their answer joins the objective (or fills that
// value) and the task goes on (answerHelp).
// objective.app: the app it works in, which the person may change mid-task
// ("go to the browser"); objective.read_first: {app, what}, an app it reads
// first for what it then types (computerNav.js readFirst). `found`: what that
// read found, by name; its values are the task's inputs.
// Whoever changes it calls `update`, and every listener hears the new state
// with the old one, so the narrator can tell what changed.

export const STATUSES = ['running', 'waiting_confirm', 'waiting_help', 'blocked', 'done', 'failed', 'stopped'];
export const FINISHED = new Set(['blocked', 'done', 'failed', 'stopped']);
// Steps kept whole in a decision's state; older ones are counted.
export const COMPACT_STEPS = 8;

let seq = 0;

// How long a stuck task waits for the person's help, and what it says when it gives up.
export const HELP_WAIT_MS = 60_000;
export const HELP_GAVE_UP = "I'll stop here; tell me when you want to continue.";

// The objective's own words, and the help already joined to it.
const HELP_MARK = " (The person's help: ";
const plain = (text) => String(text || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/**
 * What the person's help adds to the objective (ENG-5770 owner retest): '' when
 * it is the objective again, or help already given; for help that repeats the
 * objective with more, only the more. Never the objective joined to itself.
 */
export function beyondObjective(help, objective) {
  const said = plain(help);
  if (!said) return '';
  const whole = plain(objective);
  const own = plain(String(objective || '').split(HELP_MARK)[0]);
  if (whole.includes(said)) return '';
  if (own && said.includes(own)) {
    const rest = said.replace(own, ' ').replace(/\s+/g, ' ').trim();
    return rest.length >= 4 ? rest : '';
  }
  return String(help).trim();
}

// The most inputs a task keeps: the most a voice_step state takes.
export const MAX_INPUTS = 8;

/** An input's name as the server takes it: letters, digits, _ or -, at most 40 ("log.file" is log_file). */
export function inputName(key) {
  return String(key ?? '').trim().replace(/[^\w-]/g, '_').slice(0, 40);
}

/**
 * Inputs as a task keeps them, wherever they come from (GPT-Live's
 * operate_computer, a rewrite, a read, an answer): text values under
 * distinct names (inputName), at most MAX_INPUTS. Names that clean to the
 * same one keep the later value.
 */
export function taskInputs(inputs) {
  const kept = {};
  Object.entries(inputs && typeof inputs === 'object' ? inputs : {}).forEach(([key, value]) => {
    const name = inputName(key);
    const text = typeof value === 'string' || typeof value === 'number' ? String(value).trim().slice(0, 500) : '';
    if (!name || !text || (!(name in kept) && Object.keys(kept).length >= MAX_INPUTS)) return;
    kept[name] = text;
  });
  return kept;
}

export function createTaskState({ text, inputs = {}, app = '', readFirst = null, now = Date.now } = {}) {
  seq += 1;
  let state = {
    id: `ct_${now().toString(36)}_${seq}`,
    objective: {
      text: String(text || '').trim(), version: 1, inputs: taskInputs(inputs), app: String(app || ''),
      ...(readFirst?.app ? { read_first: { app: String(readFirst.app), what: String(readFirst.what || '') } } : {}),
    },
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
  let wakeHelp = null;
  // The value the waiting question asks for (a read didn't find it): the answer is it.
  let wanted = '';
  // The window's control names at the last read: what a one-word answer may name. Never in the state.
  let seenNames = [];
  // Set once the task is stopped: the executor checks it at each step boundary.
  const controller = new AbortController();

  const update = (change) => {
    const before = state;
    const patch = typeof change === 'function' ? change(state) : change;
    state = { ...state, heard: false, ...patch, updated_at: now() };
    listeners.forEach((fn) => fn(state, before));
    return state;
  };

  const task = {
    get: () => state,
    get signal() { return controller.signal; },
    update,
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    /** The value the waiting question asks for ('' when it asks where to go): any answer with words is it. */
    wants: () => wanted,
    /** The controls the last read saw, by name (kept out of the state, so never said or sent). */
    setSeen(names) { seenNames = (Array.isArray(names) ? names : []).map(String).filter(Boolean).slice(0, 500); },
    seen: () => seenNames,
    addStep(step) {
      return update((s) => ({ steps: [...s.steps, { n: s.steps.length + 1, ...step }] }));
    },
    /** A new version of the objective (its words, inputs, or app): the executor takes it at its next step. */
    setObjective({ text, inputs, app, append = false, heard = false, reread = false }) {
      const helped = state.status === 'waiting_help';
      const next = update((s) => ({
        heard,
        ...(helped ? { status: 'running', note: '' } : {}),
        objective: {
          ...s.objective,
          text: append ? `${s.objective.text} ${String(text || '').trim()}`.trim() : String(text || '').trim() || s.objective.text,
          inputs: inputs ? taskInputs({ ...s.objective.inputs, ...inputs }) : s.objective.inputs,
          ...(app ? { app: String(app) } : {}),
          // A rewrite the person asked for: a task that read its values first reads again (computerNav).
          ...(reread ? { reread: s.objective.version + 1 } : {}),
          version: s.objective.version + 1,
        },
      }));
      if (helped) {
        wanted = '';
        wakeHelp?.(true);
      }
      return next;
    },
    /**
     * The person's answer to the waiting question: the value it asked for,
     * or help joined to the objective (never the objective again). False when
     * it adds nothing: the question keeps waiting.
     */
    answerHelp(help, { heard = false } = {}) {
      if (state.status !== 'waiting_help') return false;
      const said = String(help || '').trim();
      if (!said) return false;
      if (wanted) {
        task.setObjective({ text: '', inputs: { [wanted]: said.slice(0, 500) }, heard });
        return true;
      }
      const more = beyondObjective(said, state.objective.text);
      if (!more) return false;
      task.setObjective({ text: `(The person's help: ${more})`, append: true, heard });
      return true;
    },
    /**
     * Stuck: asks the person `question`; resolves true once they answer
     * (setObjective), false if the task stops. `wants`: the input the answer
     * is (a value a read didn't find).
     */
    waitForHelp(question, { wants = '', timeoutMs = HELP_WAIT_MS, setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
      wanted = String(wants || '');
      update({ status: 'waiting_help', note: String(question || ''), doing: null });
      return new Promise((resolve) => {
        // No answer in time: it stops, and says how to go on.
        const timer = setTimer(() => { if (wakeHelp) task.stop(HELP_GAVE_UP); }, timeoutMs);
        wakeHelp = (yes) => { wakeHelp = null; wanted = ''; clearTimer(timer); resolve(yes); };
        controller.signal.addEventListener('abort', () => wakeHelp?.(false), { once: true });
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
    /** Ends the task; `read`: what a read task's screen says, for the narrator to sum up; `items`: what a read found (who, the gist). Both kept out of the compact state. */
    finish(status, note = '', { read = '', items = null } = {}) {
      if (FINISHED.has(state.status)) return state;
      return update({ status, note, doing: null, ...(read ? { read } : {}), ...(items?.length ? { items } : {}) });
    },
  };
  return task;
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
