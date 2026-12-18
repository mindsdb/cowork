// The computer task executor (ENG-5770, ARCHITECTURE.md section 5): reaches a
// TaskState's objective on the person's Mac one control at a time.
//
//   observe: the app's controls (main asks the computer-control helper for
//            the app's element table, no capture, or reads the browser
//            pane's page), cut to at most 25 candidates
//   decide:  POST /decide, purpose "voice_step": the server builds the step
//            tools (click, type, press_key, scroll, done, ask_person) over
//            the state's controls and input names (voice_tools.py)
//   act:     through the helper's element actions (or the pane's own steps)
//   verify:  the next observation; a click or typing that changed nothing on
//            screen is marked so, and the decision model sees it.
//
// - The objective can change while it runs (intent.js): each step reads the
//   current version, so a new one takes effect at the next step.
// - Frames (phase 2) only when a step is unclear: no call cleared the
//   model's threshold (the server holds it per model and answers no call
//   below it), or no control on screen has a label. Then main captures that
//   app's window (or the page beside the chat) as a JPEG, longest side at
//   most 768 px, and the same voice_step is asked again with it; the step
//   acts only if that answer clears the threshold. The frame's size and
//   timing go on the recorded step, never the image.
// - At most one confirmation per action, at the moment it would happen, and
//   only for the categories the "Ask before" switches turn on (deleting by
//   default; buying or paying, and sending, posting or calling, if the
//   person turns them on): such a click waits for the person (status
//   waiting_confirm). That one question
//   ("Call Alejandro Torres?") is the helper's confirm pill beside the
//   control and the narrator's one spoken ask at once (confirmStep): a yes
//   either way goes on and closes the other; a no, Esc or no answer within
//   CONFIRM_TIMEOUT_S stops it. The objective alone never asks, and nothing
//   asks before the task starts. A dry run (COWORK_COMPUTER_DRY_RUN=1, main)
//   stops before such a click.
// - Stops at `done`, at MAX_STEPS, after MAX_NONE answers in a row with no
//   tool (blocked), on `ask_person` (blocked), on any error (failed), or when
//   the task is stopped.
// - `record` (dev only) gets each step in the evals/voice_agent step-set form.

import { ASK_BEFORE_DEFAULTS, asksBefore } from '../../../../shared/voice-risky-actions';
import { FINISHED, compactState } from './taskState';

export const MAX_STEPS = 15;
export const MAX_NONE = 2;
// After open_app starts the app it was asked for: time for its window.
export const APP_START_MS = 2_500;
export const STEP_FORMAT = 'voice_agent.step/1';

/**
 * Whether a click on `control` waits for the person's yes: a button, link or
 * menu item whose own label is a category the "Ask before" switches (`ask`,
 * Settings › Agent › Computer control) turn on: deleting, by default;
 * buying or paying, and sending, posting or calling, when the person turns
 * them on. Everything else is clicked with no question.
 */
export function needsConfirmation(control, ask = ASK_BEFORE_DEFAULTS) {
  return asksBefore(control?.role || '', control?.label || '', ask) !== null;
}

// How long a voice call waits for the yes (the pill's countdown too): people
// answer out loud more slowly than they click. No answer is a no.
export const CONFIRM_TIMEOUT_S = 20;

// The inputs that name who or what a risky click acts on, in that order.
const TARGET_INPUTS = ['contact', 'name', 'person', 'recipient', 'to', 'item', 'product'];

/**
 * The one question for a risky click, naming the action and its target from
 * the screen and the task: "Call Alejandro Torres?", "Send to Bo?",
 * "Delete in Notes?".
 */
export function confirmQuestion(label, inputs = {}, app = '') {
  const action = String(label || '').replace(/\s+/g, ' ').trim().replace(/[.?!…:]+$/, '') || 'Go ahead';
  const verb = action.charAt(0).toUpperCase() + action.slice(1);
  const key = TARGET_INPUTS.find((k) => String(inputs?.[k] || '').trim());
  const who = key ? String(inputs[key]).trim().slice(0, 60) : '';
  if (who && !verb.toLowerCase().includes(who.toLowerCase())) {
    return `${verb}${/^(send|reply|forward|pay)\b/i.test(verb) && !/\b(to|for)\b/i.test(verb) ? ' to' : ''} ${who}?`;
  }
  return app ? `${verb} in ${app}?` : `${verb}?`;
}

/** A control as its value's description, as cowork-server's voice_tools.candidate_line words it. */
export function candidateLine(c) {
  let line = `${c.role || 'control'} '${c.label || ''}'`;
  if (c.value) line += ` (${c.value})`;
  if (c.path) line += ` in ${c.path}`;
  if (c.enabled === false) line += ', disabled';
  if (c.focused) line += ', focused';
  return line;
}

// The most of each the server takes in a voice_step state.
export const MAX_CONTROLS = 25;
export const MAX_INPUTS = 8;
export const MAX_LAST_STEPS = 9;

/** The decision state for one step, as voice_tools.step_state shapes it. */
export function stepState(state, observation) {
  const compact = compactState(state);
  return {
    objective: compact.objective,
    app: observation.app,
    window: observation.window_title,
    controls: observation.candidates.slice(0, MAX_CONTROLS).map((c) => `${c.id}: ${candidateLine(c)}`),
    inputs: compact.inputs.slice(0, MAX_INPUTS),
    last_steps: (compact.earlier_steps ? [compact.earlier_steps, ...compact.steps] : compact.steps).slice(-MAX_LAST_STEPS),
  };
}

/**
 * The person's yes for a risky step: one pending confirmation answered out
 * loud (task.waitForConfirm, through intent.js) or on the helper's confirm
 * pill (nav "confirm"), whichever comes first; the other is then closed. A
 * no, Esc on the pill, or no answer within CONFIRM_TIMEOUT_S is a no, and the
 * task stops saying it didn't go through. With no pill to show, the spoken
 * answer alone decides (within the same time).
 */
export async function confirmStep(task, nav, question, target = '', { timeoutS = CONFIRM_TIMEOUT_S, setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
  const spoken = task.waitForConfirm(question);
  let pillOpen = true;
  const timer = setTimer(() => task.confirm(false, `${question} It didn't go through: no answer.`), (timeoutS + 1) * 1000);
  void Promise.resolve(nav('confirm', { summary: question, target, countdown_s: timeoutS }))
    .then((answer) => {
      pillOpen = false;
      // Closed because the person answered out loud, or never shown: the spoken answer decides.
      if (typeof answer?.approved !== 'boolean' || answer.shown === false || answer.reason === 'cancel') return;
      if (answer.approved) task.confirm(true);
      else task.confirm(false, `${question} It didn't go through: ${answer.reason === 'timeout' ? 'no answer' : answer.reason === 'escape' ? 'Esc pressed' : 'the person said no'}.`);
    })
    .catch(() => { pillOpen = false; });
  const yes = await spoken;
  clearTimer(timer);
  if (pillOpen) void Promise.resolve(nav('dismiss_confirm', {})).catch(() => {});
  return yes;
}

const signature = (observation) => observation.candidates.map((c) => `${c.role}|${c.label}|${c.value}|${c.focused}`).join('\n');

/**
 * Runs `task` (taskState.js) to the end. `nav(op, args)` is host.computerNav,
 * `decide` is api.decide, `openApp(name)` is open_app (used once when the app
 * asked for isn't open), `record(step)` gets each step (dev). Resolves the
 * final state.
 */
export async function runComputerTask(task, {
  nav, decide, openApp = null, record = null, log = null, frames = true, confirmTimeoutS = CONFIRM_TIMEOUT_S,
  askBefore = () => ASK_BEFORE_DEFAULTS,
  wait = (ms) => new Promise((r) => { setTimeout(r, ms); }), maxSteps = MAX_STEPS, now = Date.now,
}) {
  let none = 0;
  let opened = false;
  let previous = null;
  // The objective version the person confirmed at a risky click: one yes
  // covers it, so the same action is never asked twice.
  let confirmedVersion = 0;
  const halted = () => task.signal.aborted || FINISHED.has(task.get().status);

  for (let i = 0; i < maxSteps; i += 1) {
    if (halted()) return task.get();
    const { objective } = task.get();
    const app = objective.app || '';
    // The objective and its inputs' names, whose words keep the controls they name in the cut.
    const hint = [objective.text, ...Object.keys(objective.inputs || {})].join(' ');
    let read = await nav('read', { app, hint });
    if (read?.error && app && openApp && !opened && /isn't open/.test(read.error)) {
      opened = true;
      await openApp(app);
      await wait(APP_START_MS);
      read = await nav('read', { app, hint });
    }
    if (halted()) return task.get();
    const observation = read?.observation;
    if (read?.error || !observation) return task.finish('failed', read?.error || "I couldn't read the app.");
    // Verify: the last act changed nothing on screen.
    const last = task.get().steps.at(-1);
    if (previous !== null && last?.result === 'ok' && (last.action === 'click' || last.action === 'type') && signature(observation) === previous) {
      task.update((s) => ({ steps: s.steps.map((st) => (st === last ? { ...st, result: 'ok, nothing changed on screen' } : st)) }));
    }
    previous = signature(observation);
    task.update({ observation: { app: observation.app, window: observation.window_title, summary: `${observation.candidates.length} controls` } });

    const state = stepState(task.get(), observation);
    const started = now();
    let answer;
    // The frame this step used, if any: its size and timing, never the image.
    let frame = null;
    try {
      answer = await decide({ state, purpose: 'voice_step' });
      const first = answer.tool_calls?.[0];
      const labelled = observation.candidates.some((c) => c.label);
      if (frames && (!first || !labelled)) {
        const shot = await nav('capture', { quiet: true });
        if (shot?.frame) {
          const asked = now();
          answer = await decide({ state, images: [`data:image/jpeg;base64,${shot.frame}`], purpose: 'voice_step' });
          const again = answer.tool_calls?.[0];
          frame = {
            width: shot.width, height: shot.height, bytes: shot.bytes, capture_ms: shot.ms ?? null, decide_ms: now() - asked,
            why: first ? 'no labelled controls' : 'below threshold', cleared: Boolean(again),
          };
        } else {
          frame = { error: shot?.error || 'no frame', why: first ? 'no labelled controls' : 'below threshold' };
        }
      }
    } catch (err) {
      return task.finish('failed', `The decision failed (${err?.message || 'no answer'}).`);
    }
    if (halted()) return task.get();
    const call = answer.tool_calls?.[0] || null;
    const ms = now() - started;
    log?.({ step: i + 1, app: observation.app, candidates: observation.candidates.length, read_ms: observation.read_ms, framed: Boolean(frame?.width), frame, tool: call?.name || 'none', p: call?.p, ms, model: answer.model });
    void record?.({
      format: STEP_FORMAT,
      episode: task.get().id,
      n: i + 1,
      source: observation.source,
      app: observation.app,
      window: observation.window_title,
      objective: { text: objective.text, version: objective.version, inputs: Object.keys(objective.inputs || {}) },
      history: state.last_steps,
      candidates: observation.candidates,
      frame,
      chosen: call ? { name: call.name, arguments: call.arguments, p: call.p } : null,
      expected: null,
      model: answer.model || null,
      ms,
      recorded_at: new Date(now()).toISOString(),
    });

    if (!call) {
      none += 1;
      task.addStep({ action: 'none', target_label: '', result: 'no confident step', ms });
      if (none >= MAX_NONE) return task.finish('blocked', `I couldn't tell what to do next in ${observation.app}.`);
      continue;
    }
    none = 0;
    if (call.name === 'done') return task.finish('done', '');
    if (call.name === 'ask_person') return task.finish('blocked', `I need you to take over in ${observation.app}.`);
    const target = call.arguments.target ? observation.candidates.find((c) => c.id === call.arguments.target) : null;
    if (call.name !== 'press_key' && !target) return task.finish('failed', `The step named a control that isn't there (${call.arguments.target || 'none'}).`);
    const label = target?.label || String(call.arguments.key || '');

    let text = '';
    if (call.name === 'type') {
      const inputs = task.get().objective.inputs || {};
      if (!(call.arguments.input in inputs)) return task.finish('failed', 'There was nothing to type.');
      text = String(inputs[call.arguments.input]);
    }
    const { version } = task.get().objective;
    const askFor = (what) => confirmStep(task, nav, confirmQuestion(what, task.get().objective.inputs, observation.app), target?.id || '', { timeoutS: confirmTimeoutS });
    const ask = askBefore();
    if (call.name === 'click' && confirmedVersion !== version && needsConfirmation(target, ask)) {
      const yes = await askFor(label);
      if (!yes || halted()) return task.get();
      confirmedVersion = version;
    }
    const done = await nav('act', {
      action: call.name, target: call.arguments.target, text, key: call.arguments.key, direction: call.arguments.direction,
      confirmed: confirmedVersion === version, ask,
    });
    if (done?.dryRun) {
      task.addStep({ action: call.name, target_label: label, result: 'dry run: stopped before it', ms });
      return task.finish('stopped', `Dry run: stopped before clicking "${done.label || label}".`);
    }
    if (done?.ask) {
      const yes = await askFor(done.ask);
      if (!yes || halted()) return task.get();
      confirmedVersion = version;
      i -= 1;
      continue;
    }
    if (done?.error) {
      task.addStep({ action: call.name, target_label: label, result: `failed: ${done.error}`, ms });
      return task.finish('failed', done.error);
    }
    task.addStep({ action: call.name, target_label: call.name === 'press_key' ? String(call.arguments.key) : label, result: 'ok', ms });
  }
  return task.finish('blocked', `That took more than ${maxSteps} steps.`);
}
