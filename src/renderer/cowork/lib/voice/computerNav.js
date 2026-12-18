// The computer task executor (ENG-5770, ARCHITECTURE.md section 5): reaches a
// TaskState's objective on the person's Mac one control at a time.
//
//   observe: main asks the computer-control helper for the app's element
//            table (observe {frame: false}, no capture), or reads the
//            browser pane's page as a table of the same shape
//   decide:  POST /decide, purpose "voice_step", with that observe answer:
//            the server ranks the table and cuts it to 25 controls, builds
//            the step tools (click, type, press_key, scroll, done,
//            ask_person) and answers the step's ready /act body (`act`;
//            a typing step names its input, whose text is filled in here)
//   act:     main runs that body on the helper (or as the pane's own steps)
//   verify:  the next observation; a click or typing that changed nothing on
//            screen is marked so, and the decision model sees it.
//
// - The objective can change while it runs (intent.js): each step reads the
//   current version, so a new one takes effect at the next step.
// - Frames (phase 2) only when a step is unclear: no call cleared the
//   model's threshold (the server holds it per model and answers no call
//   below it), or no control on screen has a label. Then main captures that
//   app's window alone (observe {window: true}, or the page beside the chat)
//   as a JPEG, longest side at most 768 px, and the same voice_step is asked
//   again with it in images; the step acts only if that answer clears the
//   threshold. The frame's size and
//   timing go on the recorded step, never the image.
// - At most one confirmation per action, at the moment it would happen, and
//   only for the categories the "Ask before" switches turn on (deleting by
//   default; buying or paying, and sending, posting or calling, if the
//   person turns them on): such a click waits for the person (status
//   waiting_confirm). That one question
//   ("Call Sam Rivera?") is the helper's confirm pill beside the
//   control and the narrator's one spoken ask at once (confirmStep): a yes
//   either way goes on and closes the other; a no, Esc or no answer within
//   CONFIRM_TIMEOUT_S stops it. The objective alone never asks, and nothing
//   asks before the task starts. A dry run (COWORK_COMPUTER_DRY_RUN=1, main)
//   stops before such a click.
// - Stuck (stuck.js: unsure twice, a loop, no progress, a target missing),
//   it climbs a ladder instead of clicking around: (1) a plan from Anton
//   (POST /voice/consult mode "plan", elements only), fed into the next
//   steps' last_steps; (2) still stuck, Anton gets a look at the window
//   (mode "help", with a frame); (3) still stuck, Anton not confident, or no
//   consult on the server (404), it asks the person where it is stuck
//   (status waiting_help) and goes on with their answer. One narrator line a
//   rung.
// - Stops at `done`, at MAX_STEPS, on `ask_person` (blocked), on any error
//   (failed), or when the task is stopped.
// - `record` (dev only) gets each step in the evals/voice_agent step-set form.

import { ASK_BEFORE_DEFAULTS, asksBefore } from '../../../../shared/voice-risky-actions';
import { FINISHED, compactState } from './taskState';
import { HELP_LINE, planLines, stuckQuestion, stuckReason } from './stuck';

export const MAX_STEPS = 15;
export const MAX_NONE = 2;
// After open_app starts the app it was asked for: time for its window.
// An app launched for the task: its window is looked for every APP_POLL_MS, up to APP_READY_MS.
export const APP_READY_MS = 5_000;
export const APP_POLL_MS = 500;
// step/2 (cowork-server evals/voice_agent/datasets.py): the row carries the
// observe answer, which the eval cuts with the server's own ranking, and the
// labelled controls as `candidates` for a person to label against.
export const STEP_FORMAT = 'voice_agent.step/2';
const MAX_RECORDED_CANDIDATES = 25;

/** The labelled controls of a read, as a step/2 row lists them (the recorder's candidateOf). */
export function recordedCandidates(items) {
  return (items || [])
    .filter((i) => i.name || /field|area|combo/i.test(i.role || ''))
    .slice(0, MAX_RECORDED_CANDIDATES)
    .map((i) => ({ id: `c${i.n}`, role: i.role || '', label: String(i.name || ''), value: String(i.value ?? ''), enabled: i.enabled !== false, focused: i.focused === true, path: String(i.path || '') }));
}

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
 * the screen and the task: "Call Sam Rivera?", "Send to Bo?",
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

// The most of each the server takes in a voice_step state.
export const MAX_INPUTS = 8;
export const MAX_LAST_STEPS = 9;

/** The voice_step state for one step: the helper's observe answer, the objective, its inputs' names and the last steps. */
export function stepState(state, observe, plan = null) {
  const compact = compactState(state);
  const steps = compact.earlier_steps ? [compact.earlier_steps, ...compact.steps] : compact.steps;
  // Anton's plan, when the ladder asked for one, leads the steps.
  const planned = plan?.length ? [`Plan: ${plan.join('; ')}`] : [];
  return {
    observe,
    objective: compact.objective,
    inputs: compact.inputs.slice(0, MAX_INPUTS),
    last_steps: [...planned, ...steps.slice(-(MAX_LAST_STEPS - planned.length))],
  };
}

/** The observe answer without its picture: what the consult's plan rung sees. */
const elementsOnly = (observe) => ({ ...observe, frame: observe?.frame ? { ...observe.frame, jpeg_b64: null } : null });

const itemsOf = (observe) => observe?.elements?.items || [];
/** The table item a step's target ("c12") names: the table's own n. */
export const itemFor = (items, target) => {
  const n = /^c(\d+)$/.exec(String(target || ''))?.[1];
  return n ? items.find((i) => i.n === Number(n)) || null : null;
};

/**
 * The /act body /decide answered, with each typed input's text in place of
 * its name; null when an input it names isn't the task's.
 */
export function withText(body, inputs = {}) {
  const commands = [];
  for (const command of body?.commands || []) {
    if (command?.op === 'el_type' && typeof command.input === 'string') {
      if (!(command.input in inputs)) return null;
      const { input, ...rest } = command;
      commands.push({ ...rest, text: String(inputs[input]) });
    } else commands.push(command);
  }
  return { ...body, commands };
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
  let byPill = false;
  const timer = setTimer(() => task.confirm(false, `${question} It didn't go through: no answer.`), (timeoutS + 1) * 1000);
  void Promise.resolve(nav('confirm', { summary: question, target, countdown_s: timeoutS }))
    .then((answer) => {
      pillOpen = false;
      // Closed because the person answered out loud, or never shown: the spoken answer decides.
      if (typeof answer?.approved !== 'boolean' || answer.shown === false || answer.reason === 'cancel') return;
      if (answer.approved) { byPill = true; task.confirm(true); }
      else task.confirm(false, `${question} It didn't go through: ${answer.reason === 'timeout' ? 'no answer' : answer.reason === 'escape' ? 'Esc pressed' : 'the person said no'}.`);
    })
    .catch(() => { pillOpen = false; });
  const yes = await spoken;
  clearTimer(timer);
  if (pillOpen) void Promise.resolve(nav('dismiss_confirm', {})).catch(() => {});
  // Main allows the one click it asked about only on its pill's yes, or on this spoken one, reported.
  if (yes && !byPill) await Promise.resolve(nav('confirm_spoken', {})).catch(() => {});
  return yes;
}

const signature = (items) => items.map((i) => `${i.role}|${i.name}|${i.value}|${i.focused}`).join('\n');

/**
 * Runs `task` (taskState.js) to the end. `nav(op, args)` is host.computerNav,
 * `decide` is api.decide, `openApp(name)` is open_app (used once when the app
 * asked for isn't open), `record(step)` gets each step (dev). Resolves the
 * final state.
 */
export async function runComputerTask(task, {
  nav, decide, openApp = null, resolveApp = null, announced = '', record = null, log = null, frames = true, confirmTimeoutS = CONFIRM_TIMEOUT_S,
  consult = null, consultOutcome = null, say = null, agent = 'Anton', planLine = planLines(),
  askBefore = () => ASK_BEFORE_DEFAULTS,
  wait = (ms) => new Promise((r) => { setTimeout(r, ms); }), maxSteps = MAX_STEPS, now = Date.now,
}) {
  let unsure = 0;
  let opened = false;
  // The app the objective names, resolved once to an installed one: its bundle id to read it by, its name to say.
  const resolved = new Map();
  const targetOf = async (app) => {
    if (!app || /^browser$/i.test(app) || !resolveApp) return { target: app, name: app };
    if (!resolved.has(app)) resolved.set(app, await Promise.resolve(resolveApp(app)).catch(() => null));
    const found = resolved.get(app);
    if (found?.app) return { target: found.app.bundle || found.app.name, name: found.app.name };
    if (found?.none) return { missing: `I couldn't find an app called ${app} on this Mac.` };
    if (found?.ambiguous?.length) return { missing: `More than one app matches ${app}: ${found.ambiguous.join(', ')}. Which one?` };
    // Not on a Mac, or no list: read it as asked.
    return { target: app, name: app };
  };
  // The stuck ladder: the steps seen since the last rung, the rung reached, Anton's plan and where he says it is.
  let seen = [];
  let rung = 0;
  let plan = null;
  let spot = '';
  // Consults whose fix isn't judged yet: it worked if the task gets done, not if it ends otherwise or asks the person.
  let consulted = [];
  const judge = (worked) => {
    consulted.forEach((id) => { void Promise.resolve(consultOutcome?.(id, worked)).catch(() => {}); });
    consulted = [];
  };
  const unjudge = task.subscribe((state, before) => {
    if (state.status === before.status || !FINISHED.has(state.status)) return;
    judge(state.status === 'done');
    unjudge();
  });
  let previous = null;
  const halted = () => task.signal.aborted || FINISHED.has(task.get().status);

  /* One rung up the stuck ladder. Resolves true to go on (with a plan, or
     the person's answer), false when the task ended meanwhile. */
  async function climb({ observe, app, window, source }) {
    rung += 1;
    seen = [];
    unsure = 0;
    const { objective } = task.get();
    const ask = async () => {
      judge(false);
      rung = 0;
      const question = stuckQuestion({ app, window, where: spot, plan: plan || [], objective: objective.text });
      plan = null;
      const answered = await task.waitForHelp(question);
      return answered && !halted();
    };
    if (rung >= 3 || !consult) return ask();
    const { last_steps: lastSteps, inputs } = stepState(task.get(), observe, plan);
    let answer;
    if (rung === 1) {
      say?.(planLine(agent));
      task.update({ doing: { action: 'plan', target: '' } });
      answer = await consult({ mode: 'plan', objective: objective.text, app, last_steps: lastSteps, inputs, observe: elementsOnly(observe) }).catch(() => null);
    } else {
      say?.(HELP_LINE.replace('{agent}', agent));
      task.update({ doing: { action: 'help', target: '' } });
      const shot = await nav('observe', { app: source === 'pane' ? 'browser' : app, window: true, quiet: true });
      const picture = shot?.observation?.frame;
      const images = picture?.jpeg_b64 ? [`data:image/jpeg;base64,${picture.jpeg_b64}`] : [];
      answer = await consult({ mode: 'help', objective: objective.text, app, last_steps: lastSteps, inputs, observe: elementsOnly(observe), images }).catch(() => null);
    }
    if (halted()) return false;
    if (answer?.id) consulted.push(String(answer.id));
    // No consult on this server, no answer, or Anton unsure: the person.
    if (!answer || answer.unavailable || answer.confident === false) return ask();
    plan = Array.isArray(answer.plan) ? answer.plan.map(String).filter(Boolean).slice(0, 8) : plan;
    if (typeof answer.where === 'string' && answer.where.trim()) spot = answer.where.trim().slice(0, 200);
    return true;
  }

  for (let i = 0; i < maxSteps; i += 1) {
    if (halted()) return task.get();
    const { objective } = task.get();
    const asked = objective.app || '';
    const named = await targetOf(asked);
    if (named.missing) return task.finish('failed', named.missing);
    const app = named.target;
    task.update({ doing: { action: 'read', target: task.get().observation.app || named.name } });
    // The task's first read clears a stop from before it; every later one ends the task on the person's stop.
    let read = await nav('observe', { app, ...(i === 0 ? { fresh: true } : {}) });
    // Not running: launch it, say so once, and wait for its window (never "isn't open").
    if (read?.error && app && openApp && !opened && /isn't open/.test(read.error)) {
      opened = true;
      task.update({ doing: { action: 'open', target: named.name } });
      // One speaker: the operator may have said it already ("Let me open Clock.").
      if (!/\bopen/i.test(String(announced || ''))) say?.(`Let me open ${named.name}.`);
      const launched = String((await Promise.resolve(openApp(named.name)).catch(() => '')) || '');
      if (/^I couldn't find|^More than one app|didn't open/.test(launched)) return task.finish('failed', launched);
      const until = now() + APP_READY_MS;
      do {
        await wait(APP_POLL_MS);
        if (halted()) return task.get();
        read = await nav('observe', { app });
      } while (read?.error && /isn't open/.test(read.error) && now() < until);
    }
    if (halted()) return task.get();
    if (read?.stopped) return task.finish('stopped', read.error || 'Stopped by the person.');
    const observe = read?.observation;
    if (read?.error || !observe) return task.finish('failed', read?.error || "I couldn't read the app.");
    const items = itemsOf(observe);
    const where = String(observe.elements?.app || app);
    const source = /^browser$/i.test(app) ? 'pane' : 'app';
    // Verify: the last act changed nothing on screen.
    const last = task.get().steps.at(-1);
    if (previous !== null && last?.result === 'ok' && (last.action === 'click' || last.action === 'type') && signature(items) === previous) {
      task.update((s) => ({ steps: s.steps.map((st) => (st === last ? { ...st, result: 'ok, nothing changed on screen' } : st)) }));
    }
    previous = signature(items);
    task.update({ observation: { app: where, window: read.window_title || '', summary: `${items.length} controls` } });

    const state = stepState(task.get(), observe, plan);
    const started = now();
    let answer;
    // The frame this step used, if any: its size and timing, never the image.
    let frame = null;
    try {
      // A hang-up or a stop aborts the decision at once (task.signal).
      answer = await decide({ state, purpose: 'voice_step', signal: task.signal });
      const first = answer.tool_calls?.[0];
      const labelled = items.some((i) => i.name);
      if (frames && (!first || !labelled)) {
        const why = first ? 'no labelled controls' : 'below threshold';
        if (halted()) return task.get();
        const shot = await nav('observe', { app: source === 'pane' ? 'browser' : where, window: true, quiet: true });
        if (shot?.stopped) return task.finish('stopped', shot.error || 'Stopped by the person.');
        if (halted()) return task.get();
        const picture = shot?.observation?.frame;
        if (picture?.jpeg_b64) {
          const asked = now();
          answer = await decide({ state, images: [`data:image/jpeg;base64,${picture.jpeg_b64}`], purpose: 'voice_step', signal: task.signal });
          frame = {
            width: picture.width, height: picture.height, bytes: Math.floor((picture.jpeg_b64.length * 3) / 4),
            capture_ms: shot.read_ms ?? null, decide_ms: now() - asked, why, cleared: Boolean(answer.tool_calls?.[0]),
          };
        } else {
          frame = { error: shot?.error || 'no frame', why };
        }
      }
    } catch (err) {
      if (halted()) return task.get();
      // A server from before the step loop (no /decide): say so plainly.
      if (err?.status === 404 || err?.status === 405) return task.finish('failed', "This server can't run steps on the computer yet.");
      return task.finish('failed', `The decision failed (${err?.message || 'no answer'}).`);
    }
    if (halted()) return task.get();
    const call = answer.tool_calls?.[0] || null;
    const ms = now() - started;
    log?.({ step: i + 1, app: where, controls: items.length, read_ms: read.read_ms, framed: Boolean(frame?.width), frame, tool: call?.name || 'none', p: call?.p, ms, model: answer.model });
    void record?.({
      format: STEP_FORMAT,
      episode: task.get().id,
      n: i + 1,
      source,
      app: where,
      window: read.window_title || '',
      objective: { text: objective.text, version: objective.version, inputs: Object.keys(objective.inputs || {}) },
      history: state.last_steps,
      observe: { ...observe, frame: observe.frame ? { ...observe.frame, jpeg_b64: null } : null },
      candidates: recordedCandidates(items),
      frame,
      chosen: call ? { name: call.name, arguments: call.arguments, p: call.p } : null,
      act: answer.act ?? null,
      expected: null,
      model: answer.model || null,
      ms,
      recorded_by: 'live',
      recorded_at: new Date(now()).toISOString(),
    });

    const focused = items.find((it) => it.focused);
    const entry = { screen: `${read.window_title || ''}\n${previous}`, window: read.window_title || '', focus: focused ? `${focused.role}|${focused.name}` : '', act: '' };
    if (!call) {
      unsure += 1;
      task.addStep({ action: 'none', target_label: '', result: 'no confident step', ms });
    } else unsure = 0;
    if (call?.name === 'done') return task.finish('done', '');
    if (call?.name === 'ask_person') return task.finish('blocked', `I need you to take over in ${where}.`);
    const target = call?.arguments.target ? itemFor(items, call.arguments.target) : null;
    const missing = Boolean(call) && call.name !== 'press_key' && !target;
    if (call && !missing) entry.act = `${call.name} ${target ? `c${target.n}` : String(call.arguments.key || '')}`;
    seen.push(entry);
    const stuck = stuckReason({ seen, unsure, missing });
    if (stuck) {
      // Before any more clicks: up the ladder.
      log?.({ step: i + 1, stuck, rung: rung + 1 });
      const went = await climb({ reason: stuck, observe, app: where, window: read.window_title || '', source });
      if (!went) return task.get();
      continue;
    }
    if (!call) continue;
    const label = target?.name || String(call.arguments.key || '');
    if (!answer.act) return task.finish('failed', 'The step came back with nothing to do.');
    const body = withText(answer.act, task.get().objective.inputs || {});
    if (!body) return task.finish('failed', 'There was nothing to type.');
    const askFor = (what) => confirmStep(task, nav, confirmQuestion(what, task.get().objective.inputs, where), call.arguments.target || '', { timeoutS: confirmTimeoutS });
    const ask = askBefore();
    // One yes allows this one click (main keeps it): the next risky click asks again.
    if (call.name === 'click' && needsConfirmation({ role: target?.role, label }, ask)) {
      const yes = await askFor(label);
      if (!yes || halted()) return task.get();
    }
    // The widget's legend: "Clicking New Meeting", "Typing the title".
    task.update({ doing: { action: call.name, target: call.name === 'type' && call.arguments.input ? String(call.arguments.input) : label } });
    let done = await nav('act_body', { body });
    if (done?.ask) {
      // Main asks before this one: the yes allows it, on this same table, once.
      const yes = await askFor(done.ask);
      if (!yes || halted()) return task.get();
      done = await nav('act_body', { body });
      if (done?.ask) return task.finish('failed', `"${done.ask}" still wasn't allowed.`);
    }
    if (done?.dryRun) {
      task.addStep({ action: call.name, target_label: label, result: 'dry run: stopped before it', ms });
      return task.finish('stopped', `Dry run: stopped before clicking "${done.label || label}".`);
    }
    if (done?.error) {
      task.addStep({ action: call.name, target_label: label, result: `failed: ${done.error}`, ms });
      return task.finish('failed', done.error);
    }
    task.addStep({ action: call.name, target_label: call.name === 'press_key' ? String(call.arguments.key) : label, result: 'ok', ms });
  }
  return task.finish('blocked', `That took more than ${maxSteps} steps.`);
}
