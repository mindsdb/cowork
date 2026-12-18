// The computer task executor (ENG-5770, ARCHITECTURE.md section 5): reaches a
// TaskState's objective on the person's Mac one control at a time.
//
//   observe: the app's controls (Electron main reads its accessibility tree,
//            or the browser pane's page), cut to at most 25 candidates
//   decide:  POST /decide with the step tools (click, type, press_key,
//            scroll, done, ask_person) over those candidates
//   act:     through the accessibility API (or the pane's own steps)
//   verify:  the next observation; a click or typing that changed nothing on
//            screen is marked so, and the decision model sees it.
//
// - The objective can change while it runs (intent.js): each step reads the
//   current version, so a new one takes effect at the next step.
// - Frames only when unclear (no call, p < UNCLEAR_P, or no labelled
//   candidates), and only once the server takes them (`frames`, phase 2).
// - A click that calls, sends, buys, pays, deletes or posts (by the objective
//   or the control's label) waits for the person: status waiting_confirm, the
//   narrator asks, and `confirm` (intent.js) resumes or stops it. A dry run
//   (COWORK_COMPUTER_DRY_RUN=1, main) stops before such a click.
// - Stops at `done`, at MAX_STEPS, after MAX_NONE answers in a row with no
//   tool (blocked), on `ask_person` (blocked), on any error (failed), or when
//   the task is stopped.
// - `record` (dev only) gets each step in the evals/voice_agent step-set form.

import { FINISHED, compactState } from './taskState';

export const MAX_STEPS = 15;
export const MAX_NONE = 2;
export const UNCLEAR_P = 0.6;
// After open_app starts the app it was asked for: time for its window.
export const APP_START_MS = 2_500;
export const STEP_FORMAT = 'voice_agent.step/1';

const KEYS = ['return', 'escape', 'tab', 'down', 'up'];
const RISKY = /\b(call|calls|calling|dial|meet|meeting|join|video|phone|send|sends|sending|submit|post|publish|share|buy|purchase|order|checkout|pay|payment|delete|remove|erase|trash)\b/i;

/** Whether an objective or a control's label implies calling, sending, buying, paying, deleting or posting. */
export function needsConfirmation(text) {
  return RISKY.test(String(text ?? ''));
}

const fn = (name, description, properties = {}, required = Object.keys(properties)) => ({
  type: 'function',
  function: { name, description, parameters: { type: 'object', properties, required, additionalProperties: false } },
});

/** A control as its value's description, as cowork-server's voice_tools.candidate_line words it. */
export function candidateLine(c) {
  let line = `${c.role || 'control'} '${c.label || ''}'`;
  if (c.value) line += ` (${c.value})`;
  if (c.path) line += ` in ${c.path}`;
  if (c.enabled === false) line += ', disabled';
  if (c.focused) line += ', focused';
  return line;
}

/**
 * The step tools over one observation, the same as cowork-server's
 * voice_tools.step_tools (the eval asks them the same way): targets are the
 * candidate ids, typing comes only with inputs.
 */
export function stepTools(observation, inputNames = []) {
  const { candidates } = observation;
  const target = { description: 'The control to act on.', oneOf: candidates.map((c) => ({ const: c.id, description: candidateLine(c) })) };
  const tools = [];
  if (candidates.length) tools.push(fn('click', 'Press a button, link, menu item, tab, checkbox or list row.', { target }));
  if (candidates.length && inputNames.length) {
    tools.push(fn('type', "Type one of the named inputs into a text field, when the objective needs that text there and the field doesn't hold it yet.", {
      target, input: { type: 'string', enum: inputNames, description: 'Which named input to type.' },
    }));
  }
  tools.push(fn('press_key', 'Press a key: return to submit or open, escape to close, tab to move on, down or up in a list.', { key: { type: 'string', enum: KEYS, description: 'The key.' } }));
  if (candidates.length) {
    tools.push(fn('scroll', "Scroll a list or area, when what the objective needs isn't visible yet.", {
      target, direction: { type: 'string', enum: ['up', 'down'], description: 'Which way.' },
    }));
  }
  tools.push(fn('done', 'The objective is reached: the last steps and the screen show it happened.'));
  tools.push(fn('ask_person', "Stuck: the screen doesn't show how to go on, or the objective needs something only the person can give or decide."));
  return tools;
}

/** The decision state for one step, as voice_tools.step_state shapes it. */
export function stepState(state, observation) {
  const compact = compactState(state);
  return {
    objective: compact.objective,
    app: observation.app,
    window: observation.window_title,
    controls: observation.candidates.map((c) => `${c.id}: ${candidateLine(c)}`),
    inputs: compact.inputs,
    last_steps: compact.earlier_steps ? [compact.earlier_steps, ...compact.steps] : compact.steps,
  };
}

const signature = (observation) => observation.candidates.map((c) => `${c.role}|${c.label}|${c.value}|${c.focused}`).join('\n');

/**
 * Runs `task` (taskState.js) to the end. `nav(op, args)` is host.computerNav,
 * `decide` is api.decide, `openApp(name)` is open_app (used once when the app
 * asked for isn't open), `record(step)` gets each step (dev). Resolves the
 * final state.
 */
export async function runComputerTask(task, {
  nav, decide, openApp = null, record = null, log = null, frames = false, confirmed = false,
  wait = (ms) => new Promise((r) => { setTimeout(r, ms); }), maxSteps = MAX_STEPS, now = Date.now,
}) {
  let none = 0;
  let opened = false;
  let previous = null;
  // The objective version the person confirmed (or that came confirmed).
  let confirmedVersion = confirmed ? task.get().objective.version : 0;
  const halted = () => task.signal.aborted || FINISHED.has(task.get().status);

  for (let i = 0; i < maxSteps; i += 1) {
    if (halted()) return task.get();
    const { objective } = task.get();
    const app = objective.app || '';
    let read = await nav('read', { app });
    if (read?.error && app && openApp && !opened && /isn't open/.test(read.error)) {
      opened = true;
      await openApp(app);
      await wait(APP_START_MS);
      read = await nav('read', { app });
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

    const tools = stepTools(observation, Object.keys(objective.inputs || {}));
    const state = stepState(task.get(), observation);
    const started = now();
    let answer;
    let framed = false;
    try {
      answer = await decide({ tools, state, purpose: 'computer_step' });
      const call = answer.tool_calls?.[0];
      const labelled = observation.candidates.some((c) => c.label);
      if (frames && (!call || call.p < UNCLEAR_P || !labelled)) {
        const shot = await nav('capture', {});
        if (shot?.frame) {
          framed = true;
          answer = await decide({ tools, state, images: [`data:image/jpeg;base64,${shot.frame}`], purpose: 'computer_step' });
        }
      }
    } catch (err) {
      return task.finish('failed', `The decision failed (${err?.message || 'no answer'}).`);
    }
    if (halted()) return task.get();
    const call = answer.tool_calls?.[0] || null;
    const ms = now() - started;
    log?.({ step: i + 1, app: observation.app, candidates: observation.candidates.length, read_ms: observation.read_ms, framed, tool: call?.name || 'none', p: call?.p, ms, model: answer.model });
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
      tools: tools.map((t) => t.function.name),
      frame: null,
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
    if (call.name === 'click' && confirmedVersion !== version && (needsConfirmation(task.get().objective.text) || needsConfirmation(label))) {
      const yes = await task.waitForConfirm(`click "${label}" in ${observation.app}`);
      if (!yes || halted()) return task.get();
      confirmedVersion = version;
    }
    const done = await nav('act', {
      action: call.name, target: call.arguments.target, text, key: call.arguments.key, direction: call.arguments.direction,
      confirmed: confirmedVersion === version,
    });
    if (done?.dryRun) {
      task.addStep({ action: call.name, target_label: label, result: 'dry run: stopped before it', ms });
      return task.finish('stopped', `Dry run: stopped before clicking "${done.label || label}".`);
    }
    if (done?.ask) {
      const yes = await task.waitForConfirm(`click "${done.ask}" in ${observation.app}`);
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
