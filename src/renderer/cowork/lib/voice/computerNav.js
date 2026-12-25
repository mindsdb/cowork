// The computer task executor (ENG-5770, ARCHITECTURE.md section 5): reaches a
// TaskState's objective on the person's computer one control at a time.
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
// - Stuck (stuck.js: unsure twice, a loop, no progress, a target missing;
//   or a done while a text field is empty and an input is still untyped;
//   or the v2 planner handed the goal over, in any round: `escalated`, with
//   what it tried, climbs at the first read, before any decision),
//   it asks the person's own reasoning model before clicking around
//   (POST /voice/consult mode "help": the steps tried, why it is stuck, the
//   running apps, the other windows and terminal lines, the elements and the
//   window's picture, with the last one before it). Its `next` is a step
//   call over the same table, run at once through the same checks as a
//   decided step; else its plan leads the next steps. Up to RESCUES looks per
//   stuck point; then, or with Anton not confident, or no consult on the
//   server (404), it asks the person where it is stuck (status waiting_help)
//   and goes on with their answer. One line at most on the way, and only when
//   the look takes a while: "Let me look more closely.".
// - Reading: every read asks for what the windows say (observe `text`). A
//   `done` carries what it found (`answer`), or, for an objective that reads
//   (READS), the screen's text goes to the narrator for the call to sum up.
// - A browser (TAB_BROWSER): each step lists its tabs (main's `tabs`, the
//   browser's own scripting) into the step's state; `switch_tab` shows one
//   without a click. Its titles and addresses are never recorded.
// - Look, then act (ENG-5770 owner retest): a task with `read_first` ({app,
//   what}) first reads that app (Terminal: its output's last lines, v1.7)
//   with no act, has POST /voice/extract pull out the values the goal needs
//   (`found`, which become its inputs), asks the person one short question
//   for any it didn't find, and then acts in its own app ("Reading
//   Terminal…", then "Filling the form in Chrome…").
// - The app can change mid-task: the person says "go to the browser"
//   (intent.js moveToApp), or brings up an app the objective names. The
//   next step brings it to the front and reads it there.
// - Stops at `done`, at MAX_STEPS, on `ask_person` (blocked), on any error
//   (failed), or when the task is stopped.
// - `record` (dev only) gets each step in the evals/voice_agent step-set form.

import { ASK_BEFORE_DEFAULTS, asksBefore } from '../../../../shared/voice-risky-actions';
import { FINISHED, MAX_INPUTS, compactState, taskInputs } from './taskState';
import { KEY_STEPS, goalPlace, stuckQuestion, stuckReason } from './stuck';
import { arrived, bare, jumpFor, stillOpen, switcherField } from './quickSwitch';
// A goal about the browser's tabs: the one that needs them listed.
const TABS_GOAL = /\btabs?\b/i;


export const MAX_STEPS = 15;
/** How many looks by the person's reasoning model one stuck point gets before the person is asked. */
export const RESCUES = 3;
// Steps that act on a control of the table read (their act is built from it); the rest need no table.
const TABLE_CALLS = new Set(['click', 'type', 'press_key', 'scroll']);
/** A look slower than this says so, once a task. */
export const LOOK_CLOSER_MS = 2_000;
export const LOOK_CLOSER = 'Let me look more closely.';
/** What the person hears when the server refused a step state this app built wrong (bad_state). */
export const CLIENT_SLIP = 'Something went wrong on my side, so I stopped. Please try again.';
// Why it is stuck, in the consult's words.
const STUCK_WHY = {
  unsure: 'the step model had no confident step, twice in a row',
  loop: 'the steps are going round in a loop',
  no_progress: 'nothing on screen changed over the last steps',
  missing: 'the step named a control that is not on screen',
  empty_fields: 'the step model said done, but a text field is still empty and an input was never typed',
  escalated: 'the planner handed the goal over: its actions failed, or it could not plan the next one',
};

/** One thing the v2 planner tried, in a few words: "element.click (failed: not_found)". */
const triedLine = (a) => `${String(a?.action?.kind || 'unknown')} (${String(a?.status || '?')}${a?.error ? `: ${String(a.error).slice(0, 60)}` : ''})`;

/** What the consult is told besides the steps: why it is stuck, the running apps, the other windows, the terminal's last lines;
 * after a v2 hand-over (`tried`: {attempts, reason}), what the planner tried and why it stopped. */
export function stuckContext(reason, observe, apps = [], tried = null) {
  const attempts = Array.isArray(tried?.attempts) ? tried.attempts.slice(-12) : [];
  const others = Array.isArray(observe?.elements?.other_windows) ? observe.elements.other_windows.map(String).filter(Boolean) : [];
  const lines = readLines(observe, { most: 20, chars: 200 });
  return [
    `Why it is stuck: ${STUCK_WHY[reason] || reason}.`,
    tried?.reason ? `The planner said: ${String(tried.reason).slice(0, 200)}.` : '',
    attempts.length ? `What the planner tried: ${attempts.map(triedLine).join('; ')}.` : '',
    apps.length ? `Running apps: ${apps.slice(0, 20).join(', ')}.` : '',
    others.length ? `The app's other windows: ${others.slice(0, 10).join('; ')}.` : '',
    lines.length ? `The window's last lines:\n${lines.join('\n')}` : '',
  ].filter(Boolean).join('\n').slice(0, 2000);
}

/** A done that leaves work: an empty text field on screen while fewer type steps ran than the task has inputs. */
export function leavesFieldsEmpty(state, items) {
  const inputs = Object.keys(state?.objective?.inputs || {}).length;
  if (!inputs) return false;
  const typed = (state.steps || []).filter((st) => st.action === 'type' && st.result?.startsWith('ok')).length;
  const empty = (items || []).some((it) => /^(?:textfield|textarea|searchfield|combobox)$/.test(String(it.role || '')) && it.enabled !== false && !String(it.value || '').trim());
  return empty && typed < inputs;
}
export const MAX_NONE = 2;
// After open_app starts the app it was asked for: time for its window.
// An app launched for the task: its window is looked for every APP_POLL_MS, up to APP_READY_MS.
export const APP_READY_MS = 5_000;
export const APP_POLL_MS = 500;
// The most apps voice_step's state offers switch_app (main caps them too).
export const STEP_APPS_MAX = 40;
// After open_app brings a running app up (a main without bring_to_front): time for it to be in front.
export const FRONT_WAIT_MS = 700;
// step/2 (cowork-server evals/voice_agent/datasets.py): the row carries the
// observe answer, which the eval cuts with the server's own ranking, and the
// labelled controls as `candidates` for a person to label against.
export const STEP_FORMAT = 'voice_agent.step/2';
const MAX_RECORDED_CANDIDATES = 25;

// A read for another app's values: at most these many of its lines, each this long, go to POST /voice/extract.
export const READ_FIRST_LINES = 400;
export const READ_FIRST_LINE_CHARS = 1000;
// An objective that fills something in: its act phase says so ("Filling the form in Chrome…").
const FILLS = /\b(?:fill|form|fields?|sign ?up|register|enter|paste|put)\b/i;
const plainName = (name) => String(name || '').toLowerCase().replace(/\.(?:app|exe)$/, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/**
 * What a read says, as /voice/extract takes it: a terminal's lines first, its
 * newest kept (its last ones), then the window's other lines from the top,
 * at most READ_FIRST_LINES in all, each at most READ_FIRST_LINE_CHARS.
 */
export function readLines(observe, { most = READ_FIRST_LINES, chars = READ_FIRST_LINE_CHARS } = {}) {
  const all = (observe?.elements?.text?.lines || [])
    .map((l) => ({ terminal: l?.path === 'terminal', text: String(l?.text ?? '').slice(0, chars) }))
    .filter((l) => l.text.trim());
  const terminal = all.filter((l) => l.terminal).slice(-most);
  const rest = all.filter((l) => !l.terminal).slice(0, most - terminal.length);
  return [...terminal, ...rest].map((l) => l.text);
}

/** POST /voice/extract's found values as a task's inputs (taskInputs: clean names, text values only). */
export function foundInputs(found) {
  return taskInputs(found);
}

/** The one short question for the values a read didn't find, and the input its answer is. */
export function missingQuestion(missing, { app = '', unavailable = false } = {}) {
  const names = (missing || []).map((m) => String(m).replace(/_/g, ' ').trim()).filter(Boolean).slice(0, 4);
  if (unavailable && !names.length) return { question: `I can't pull the details out of ${app || 'that app'} myself. What should I fill in?`, wants: 'details' };
  if (names.length === 1) return { question: `I didn't find the ${names[0]}${app ? ` in ${app}` : ''}. What is it?`, wants: String(missing[0]) };
  const list = `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
  return { question: `I didn't find the ${list}${app ? ` in ${app}` : ''}. What are they?`, wants: 'details' };
}

/** Whether the objective names `app` ("chrome" for Google Chrome; "browser" for any browser): a task follows the person there. */
export function objectiveNames(text, app) {
  const said = ` ${plainName(text)} `;
  const name = plainName(app);
  if (!name) return false;
  if (said.includes(` ${name} `)) return true;
  const last = name.split(' ').at(-1);
  if (last.length >= 4 && said.includes(` ${last} `)) return true;
  return TAB_BROWSER.test(String(app).replace(/\.(?:app|exe)$/i, '')) && /\b(?:browser|web|website|site|page)\b/i.test(said);
}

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

// The most of each the server takes in a voice_step state (inputs: taskState's MAX_INPUTS).
export { MAX_INPUTS };
export const MAX_LAST_STEPS = 9;

// A browser whose tabs main lists and switches (browser-tabs.ts TAB_BROWSERS).
export const TAB_BROWSER = /^(google chrome( (beta|dev|canary|for testing))?|chromium|microsoft edge|brave browser|safari( technology preview)?|arc)$/i;
// The most tabs a step sees: the front window's first.
export const MAX_STEP_TABS = 60;
// An objective that asks to read, check or find out (its answer is what the screen says).
export const READS = /\b(read|check|what'?s|what is|what are|tell me|summari[sz]e|new|latest|unread|recent|any (new|messages?|emails?)|how many|who (wrote|sent)|look (at|for|through)|review|find out|report)\b/i;

/** A browser's tabs as a step reads them (voice_step `tabs`): window and tab, 1-based, the title, whether it shows, and the address's host. */
export function stepTabs(tabs, most = MAX_STEP_TABS) {
  const host = (url) => { try { return new URL(url).host; } catch { return ''; } };
  return (tabs || []).slice(0, most).map((t) => ({ window: t.window, tab: t.tab, title: String(t.title || ''), active: t.active === true, host: host(t.url) }));
}

/** A switch_tab's tab: `{window, tab}` as the server finishes it, or its id ("t1.2"). Null when neither. */
export function tabAsked(args) {
  const m = /^t(\d+)\.(\d+)$/.exec(String(args?.tab ?? ''));
  if (m) return { window: Number(m[1]), tab: Number(m[2]) };
  const window = Number(args?.window);
  const tab = Number(args?.tab);
  return Number.isInteger(window) && Number.isInteger(tab) ? { window, tab } : null;
}

/** A read's result (the server's `result`): its spoken summary, and at most 5 items, each who it is from and the gist. */
export function readResult(result) {
  const summary = typeof result?.summary === 'string' ? result.summary.trim().slice(0, 600) : '';
  const items = (Array.isArray(result?.items) ? result.items : [])
    .filter((i) => i && typeof i === 'object')
    .map((i) => ({ from: String(i.from || '').trim().slice(0, 80), gist: String(i.gist || '').trim().slice(0, 240) }))
    .filter((i) => i.from || i.gist)
    .slice(0, 5);
  return { summary, items };
}

/** What the screen says (observe `elements.text`), as lines under their places, at most `most` characters. */
export function readText(observe, most = 6000) {
  const lines = observe?.elements?.text?.lines || [];
  let out = '';
  let place = null;
  for (const l of lines) {
    const next = `${l.path !== place && l.path ? `[${l.path}]\n` : ''}${l.text}\n`;
    if (out.length + next.length > most) break;
    out += next;
    place = l.path;
  }
  return out.trim();
}

/** The observe answer as a step's row records it: what the screen says left out (it is the person's), only its size kept. */
export function recordedObserve(observe) {
  const elements = observe?.elements;
  const text = elements?.text;
  return {
    ...observe,
    frame: observe?.frame ? { ...observe.frame, jpeg_b64: null } : null,
    // The app's other windows (contract v1.7) by title may be anything the person has open: only how many.
    ...(elements ? { elements: { ...elements, text: text ? { lines: [], cut: Boolean(text.cut), count: (text.lines || []).length } : undefined, ...(elements.other_windows ? { other_windows: elements.other_windows.map(() => '[window]') } : {}) } } : {}),
  };
}

/** The voice_step state for one step: the helper's observe answer, the objective, its inputs' names and the last steps. */
export function stepState(state, observe, plan = null) {
  const compact = compactState(state);
  const steps = compact.earlier_steps ? [compact.earlier_steps, ...compact.steps] : compact.steps;
  // Anton's plan, when the ladder asked for one, leads the steps.
  const planned = [
    // Where the person was looking as they asked (main's attention take), and what they showed.
    ...(state.attention ? [`Attention: ${String(state.attention).slice(0, 1200)}`] : []),
    ...(plan?.length ? [`Plan: ${plan.join('; ')}`] : []),
  ];
  return {
    observe,
    objective: compact.objective,
    inputs: compact.inputs.slice(0, MAX_INPUTS),
    last_steps: [...planned, ...steps.slice(-(MAX_LAST_STEPS - planned.length))],
    // What this client does beyond the controls (server #1449's step_can): type at a terminal's
    // prompt with no control, and copy, paste and read the clipboard. An older server ignores it.
    can: STEP_CAN,
  };
}
export const STEP_CAN = ['keyboard', 'clipboard'];

/* Whether `text` is on screen as the step read it: a line of the window's text, or a control's
   name or (unless secret) value. Copy copies only what is there, never words the model made up. */
export function onScreen(observe, text) {
  const want = String(text || '').replace(/\s+/g, ' ').trim();
  if (!want) return false;
  const seen = [
    ...(observe?.elements?.text?.lines || []).map((l) => l?.text),
    ...itemsOf(observe).flatMap((i) => [i.name, i.secure ? '' : i.value]),
  ].map((s) => String(s || '').replace(/\s+/g, ' '));
  return seen.some((s) => s.includes(want)) || seen.join(' ').includes(want);
}

/** The observe answer without its picture: what the consult's plan rung sees. */
const elementsOnly = (observe) => ({ ...observe, frame: observe?.frame ? { ...observe.frame, jpeg_b64: null } : null });

const itemsOf = (observe) => observe?.elements?.items || [];

/* Reading until it settles (ENG-5770 owner retest). Right after a switch an app
   reads thin: Chrome 300 ms after coming up showed 62 elements and no lines
   (107 and 22 from behind), Slack 3 elements until a few seconds in front
   (Electron builds its tree only once asked), Notes nothing. */
export const SETTLE_EVERY_MS = 250;
export const SETTLE_TRIES = 8;
// A Chromium or Electron app this thin is still building its tree, switched to or not.
export const THIN_ITEMS = 3;
export const LAZY_TREE_APPS = /\b(?:google chrome|chrome|chromium|microsoft edge|msedge|brave|arc|opera|vivaldi|slack|discord|visual studio code|cursor|notion|figma|microsoft teams|teams|whatsapp|signal|obsidian|spotify|postman|linear|claude|chatgpt|1password|electron)\b/i;
const countsOf = (observe) => ({ items: itemsOf(observe).length, lines: (observe?.elements?.text?.lines || []).length });
const thin = (c, app) => c.items <= THIN_ITEMS && c.lines === 0 && LAZY_TREE_APPS.test(String(app || ''));

/**
 * Whether a read needs another: right after a switch (`switched`) until two
 * reads in a row show as many elements and lines, or it shows text; a thin
 * read of a Chromium or Electron app (THIN_ITEMS or fewer elements, no text)
 * until it isn't. `before` is the
 * read before this one, null for the first.
 */
export function readsAgain(observe, before, { switched = false } = {}) {
  const now = countsOf(observe);
  if (thin(now, observe?.elements?.app)) return true;
  if (!switched || now.lines > 0) return false;
  return !before || now.items !== before.items || now.lines !== before.lines;
}
// The quick switcher's waits: for it to open, for its list to follow the name, for the place to show.
export const JUMP_OPEN_MS = 600;
export const JUMP_TYPE_MS = 800;
export const JUMP_ARRIVE_MS = 900;
// How often each of those is read again before giving up.
export const JUMP_TRIES = 3;
/** How an act ran, per command (the helper's `via`: ax-press, hid-events, ax-insert…), or null. */
const ranOf = (done) => (Array.isArray(done?.results) ? done.results.map((r) => r?.via || (r?.ok ? 'ok' : r?.error || 'failed')) : null);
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
    if ((command?.op === 'el_type' || command?.op === 'type') && typeof command.input === 'string') {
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
  nav, decide, openApp = null, resolveApp = null, announced = '', record = null, log = null, frames = true, confirmTimeoutS = CONFIRM_TIMEOUT_S, lookFirst = null,
  consult = null, consultOutcome = null, say = null, extract = null, recent = () => [], escalated = null,
  askBefore = () => ASK_BEFORE_DEFAULTS,
  wait = (ms) => new Promise((r) => { setTimeout(r, ms); }), maxSteps = MAX_STEPS, now = Date.now,
}) {
  let unsure = 0;
  let opened = false;
  // The quick switcher's jump, tried once per task; and what the last act ran (the helper's `via`), for the record.
  let jumpTried = false;
  let lastRan = null;
  // The app the objective names, resolved once to an installed one: its bundle id to read it by, its name to say.
  const resolved = new Map();
  const targetOf = async (app) => {
    if (!app || /^browser$/i.test(app) || !resolveApp) return { target: app, name: app };
    if (!resolved.has(app)) resolved.set(app, await Promise.resolve(resolveApp(app)).catch(() => null));
    const found = resolved.get(app);
    if (found?.app) return { target: found.app.bundle || found.app.name, name: found.app.name };
    if (found?.none) return { missing: `I couldn't find an app called ${app} on this computer.` };
    if (found?.ambiguous?.length) return { missing: `More than one app matches ${app}: ${found.ambiguous.join(', ')}. Which one?` };
    // No app list: read it as asked.
    return { target: app, name: app };
  };
  // The stuck ladder: the steps seen since the last rung, the rung reached and Anton's plan (never said out loud).
  let seen = [];
  let rung = 0;
  let plan = null;
  // The window's picture at the last look, sent with the next one; the look-closer line, once a task.
  let lastPicture = null;
  let lookedCloser = false;
  // A rescue's step ({call, act?}): taken at the next decision instead of asking the step model.
  let forced = null;
  // The v2 planner handed this goal over ({attempts, reason}): the first read climbs the ladder with it, before any decision.
  let handedOver = escalated && typeof escalated === 'object' ? escalated : null;
  // The planner's plain words for the goal's target (draft.9 escalate.target), kept for any question later.
  const handedTarget = typeof handedOver?.target === 'string' ? handedOver.target : '';
  // The objective version a done with empty fields last got a look for.
  let emptyLookedFor = 0;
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
  let tabsDenied = false;
  const sourceOf = (app) => (/^browser$/i.test(app) ? 'pane' : 'app');
  /* Every read of the app goes through here: `args` as nav's observe takes them,
     read again every SETTLE_EVERY_MS (SETTLE_TRIES at most) while readsAgain
     says so; `switched` right after the app came to the front. A read with an
     error or a stop ends it; the last good read is the answer. */
  const readApp = async (args, { switched = false } = {}) => settle(await nav('observe', args), args, { switched });
  const settle = async (first, args, { switched = false } = {}) => {
    let read = first;
    let before = null;
    for (let tries = 0; tries < SETTLE_TRIES; tries += 1) {
      if (!read?.observation || read.error || read.stopped || !readsAgain(read.observation, before, { switched })) break;
      before = countsOf(read.observation);
      await wait(SETTLE_EVERY_MS);
      if (halted()) break;
      // A stop from before was cleared by the first read: never again.
      const again = { ...args };
      delete again.fresh;
      const next = await nav('observe', again);
      if (next?.stopped) return next;
      if (!next?.observation || next.error) break;
      read = next;
    }
    if (read !== first) log?.({ settled: countsOf(read.observation) });
    return read;
  };
  /* The apps to offer switch_app: running first, then installed, by the names
     open_app uses (main's apps op). Names only, STEP_APPS_MAX at most; [] when
     main has none to give. */
  const appsToSwitchTo = async () => {
    const answer = await Promise.resolve(nav('apps', { running: true })).catch(() => null);
    if (!Array.isArray(answer?.apps)) return [];
    return [...new Set(answer.apps.map((a) => String(a || '').trim().slice(0, 120)).filter(Boolean))].slice(0, STEP_APPS_MAX);
  };
  /* switch_app and a moved task: main brings the app to the front and waits
     until it is (bring_to_front); a main from before it, open_app and a moment. */
  const toFront = async (name) => {
    const went = await Promise.resolve(nav('bring_to_front', { name, words: task.get().objective.text })).catch((err) => ({ error: err?.message || 'no answer' }));
    if (went?.error && /no operation/i.test(went.error)) {
      if (!openApp) return { error: went.error };
      await Promise.resolve(openApp(name)).catch(() => '');
      await wait(FRONT_WAIT_MS);
      return { app: { name } };
    }
    return went || { error: 'no answer' };
  };
  const halted = () => task.signal.aborted || FINISHED.has(task.get().status);
  /* The app's window the objective means, when it is on another desktop
     (ENG-5822 owner retest: Terminal read the stray window on this desktop,
     theirs was on another): main goes there (go_to_window). The desktop it
     came from is kept on the task, for the way back (computerTasks). True
     once it moved. */
  const toItsDesktop = async (name) => {
    const went = await Promise.resolve(nav('go_to_window', { name, words: task.get().objective.text })).catch(() => null);
    if (!went?.went) return false;
    // The Space's id when main gives it: a desktop's number moves as macOS rearranges Spaces.
    const from = typeof went.from_space === 'number' ? { space: went.from_space } : typeof went.from === 'number' ? { to: went.from } : null;
    if (from && task.get().came_from_desktop == null) task.update({ came_from_desktop: from });
    log?.({ desktop: 'moved', ms: went.ms ?? null, via: went.via ?? null });
    return true;
  };

  /* Look, then act: reads `read_first.app` with no act, has /voice/extract
     find the values the goal needs (its inputs from then on), and asks the
     person for what it didn't find. Resolves true to go on to the act. */
  async function readFirst({ app: from, what }, { again = false } = {}) {
    const named = await targetOf(from);
    if (named.missing) { task.finish('failed', named.missing); return false; }
    task.update({ doing: { action: 'read_from', target: named.name } });
    // Its window on another desktop: there first.
    const moved = !again && sourceOf(named.target) === 'app' && await toItsDesktop(named.name);
    if (halted()) return false;
    // The task's first read clears a stop from before it; a read again after a rewrite never does.
    let read = await readApp({ app: named.target, text: true, ...(again ? {} : { fresh: true }) }, { switched: moved });
    if (halted()) return false;
    // Nothing to read: its window may be on another Space or full screen, which
    // Accessibility can't see from behind (owner retest: Terminal read as no
    // window at all). It comes to the front for the read; the act's app comes
    // back to the front after.
    if (!read?.error && read?.observation && !readLines(read.observation).length && sourceOf(named.target) === 'app') {
      const went = await toFront(named.name);
      if (halted()) return false;
      if (!went?.error) read = await readApp({ app: named.target, text: true }, { switched: true });
      if (halted()) return false;
    }
    if (read?.stopped) { task.finish('stopped', read.error || 'Stopped by the person.'); return false; }
    if (read?.error || !read?.observation) { task.finish('failed', read?.error || `I couldn't read ${named.name}.`); return false; }
    const lines = readLines(read.observation);
    task.update({ observation: { app: String(read.observation.elements?.app || named.name), window: read.window_title || '', summary: `${lines.length} lines` } });
    const goal = `${task.get().objective.text}${what ? ` (what to read in ${named.name}: ${what})` : ''}`;
    const answer = extract
      ? await Promise.resolve(extract({ goal, read: { app: named.name, lines }, recent: (recent() || []).slice(-12).map(String) })).catch(() => null)
      : null;
    if (halted()) return false;
    const found = foundInputs(answer?.found);
    const unavailable = !answer || answer.note === 'unavailable';
    const missing = (Array.isArray(answer?.missing) ? answer.missing : []).map(String).filter((m) => m && !(m in found));
    log?.({ read_first: named.name, lines: lines.length, found: Object.keys(found).length, missing: missing.length, unavailable });
    task.update((s) => ({ found, objective: { ...s.objective, inputs: taskInputs({ ...s.objective.inputs, ...found }) } }));
    // Only the names of what it found: the values are the person's.
    task.addStep({ action: 'read', target_label: named.name, result: Object.keys(found).length ? `found ${Object.keys(found).join(', ')}` : 'found nothing' });
    if (!missing.length && !(unavailable && !Object.keys(found).length)) return true;
    const { question, wants } = missingQuestion(missing, { app: named.name, unavailable });
    const answered = await task.waitForHelp(question, { wants });
    return answered && !halted();
  }

  /* One look up the stuck ladder. Resolves false when the task ended meanwhile;
     {call, act} for a rescue step to run now on this same read; true to go on
     (with a plan, or the person's answer). */
  async function climb({ reason, observe, app, source, tried = null }) {
    rung += 1;
    seen = [];
    unsure = 0;
    const { objective } = task.get();
    const ask = async () => {
      judge(false);
      rung = 0;
      lastPicture = null;
      // The goal's place ("the daily stats channel"), else what it last tried to reach, named as on screen:
      // the question's one detail. Never a key or what it typed ("return", ENG-5836).
      const tried = [...task.get().steps].reverse().find((s) => s.target_label && !KEY_STEPS.has(s.action))?.target_label || '';
      const question = stuckQuestion({ app, tried, place: goalPlace(task.get().objective) || String(handedTarget || '') });
      plan = null;
      const answered = await task.waitForHelp(question);
      return answered && !halted();
    };
    if (rung > RESCUES || !consult) return ask();
    const { last_steps: lastSteps, inputs } = stepState(task.get(), observe, plan);
    task.update({ doing: { action: 'help', target: '' } });
    const shot = await nav('observe', { app: source === 'pane' ? 'browser' : app, window: true, quiet: true });
    if (halted()) return false;
    const picture = shot?.observation?.frame?.jpeg_b64 ? `data:image/jpeg;base64,${shot.observation.frame.jpeg_b64}` : null;
    // The window now, then as it was at the last look (a server takes 2 at most).
    const images = [picture, lastPicture].filter(Boolean).slice(0, 2);
    lastPicture = picture || lastPicture;
    const started = now();
    const slow = say && !lookedCloser ? setTimeout(() => { lookedCloser = true; say(LOOK_CLOSER); }, LOOK_CLOSER_MS) : null;
    const answer = await consult({
      mode: 'help', objective: objective.text, app, last_steps: lastSteps, inputs, observe: elementsOnly(observe), images,
      stuck: stuckContext(reason, observe, stepApps || [], tried),
    }).catch(() => null);
    clearTimeout(slow);
    log?.({ rescue: rung, reason, ms: now() - started, next: answer?.next?.name || null, confident: answer?.confident ?? null, images: images.length });
    if (halted()) return false;
    if (answer?.id) consulted.push(String(answer.id));
    // No consult on this server, no answer, or Anton unsure: the person.
    if (!answer || answer.unavailable || answer.confident === false) return ask();
    plan = Array.isArray(answer.plan) ? answer.plan.map(String).filter(Boolean).slice(0, 8) : plan;
    const next = answer.next?.name ? { name: String(answer.next.name), arguments: answer.next.arguments || {}, p: 1 } : null;
    if (next && answer.act) return { call: next, act: answer.act };
    if (next && !TABLE_CALLS.has(next.name)) forced = { call: next };
    return true;
  }

  /* The switcher's jump: key, name, Return, then the window's title says whether it got there.
     Each act brings the app to the front first (the helper). Resolves {arrived} or {error}. */
  async function quickJump({ key, input, value }, { read, app, where }) {
    const bodyOn = (observed, commands) => ({ frame_seq: observed?.frame?.seq, table_id: observed?.elements?.table_id, commands });
    const step = async (action, label, observed, commands) => {
      task.update({ doing: { action, target: label } });
      const done = await nav('act_body', { body: bodyOn(observed, commands) });
      lastRan = ranOf(done);
      log?.({ jump: action, ran: lastRan, error: done?.error || null });
      task.addStep({ action, target_label: label, result: done?.error ? `failed: ${done.error}` : 'ok' });
      return done;
    };
    // The switcher's own polls: each look is one read, never settled (the loop below waits on it).
    const look = async () => (halted() ? null : nav('observe', { app, text: true }));
    const before = itemsOf(read.observation);
    const titleBefore = read.window_title || '';
    const opened = await step('press_key', key, read.observation, [{ op: 'press', keys: key.split('+') }]);
    if (opened?.error) return opened.notFront ? { error: opened.error } : { arrived: false };
    // The switcher's field, read again while it opens (an app just brought to the front draws it late).
    let switcher = null;
    let field = null;
    for (let tries = 0; tries < JUMP_TRIES && !field; tries += 1) {
      await wait(JUMP_OPEN_MS);
      switcher = await look();
      field = switcherField(itemsOf(switcher?.observation), before);
    }
    if (!field) {
      if (switcher?.observation) await step('press_key', 'escape', switcher.observation, [{ op: 'press', keys: ['escape'] }]);
      return { arrived: false };
    }
    const typed = await step('type', input, switcher.observation, [{ op: 'el_type', n: field.n, text: value }]);
    if (typed?.error) return { arrived: false };
    await wait(JUMP_TYPE_MS);
    const listed = await look();
    if (!listed?.observation) return { arrived: false };
    // Return only into the switcher: closed, it would send whatever the message box holds.
    if (!stillOpen(itemsOf(listed.observation), field)) return { arrived: false };
    await step('press_key', 'return', listed.observation, [{ op: 'press', keys: ['return'] }]);
    // There: read again while the place opens.
    let there = null;
    let ok = false;
    for (let tries = 0; tries < JUMP_TRIES && !ok; tries += 1) {
      await wait(JUMP_ARRIVE_MS);
      there = await look();
      ok = arrived({ title: there?.window_title || '', titleBefore, items: itemsOf(there?.observation), before, field, value });
    }
    log?.({ jump: 'arrived', ok, app: where });
    if (!ok && there?.observation) await step('press_key', 'escape', there.observation, [{ op: 'press', keys: ['escape'] }]);
    // Arrived: what the window shows is the place (its header, read from the app), whatever the title says.
    const title = there?.window_title || '';
    task.update({ observation: { app: where, window: ok && !bare(title).includes(bare(value)) ? value : title, summary: '' } });
    return { arrived: ok };
  }

  const first = task.get().objective.read_first;
  if (first?.app && !(await readFirst(first))) return task.get();
  // The objective version the values were read for: a rewrite after it ("use the work email instead") reads again.
  let readFor = task.get().objective.version;
  // The app the last step worked in: a new one (the person moved the task, or the act after a read) is brought to the front.
  let workedIn = first?.app ? String(first.app) : null;
  // voice_step's `apps`: null until read for this task, and after a switch.
  let stepApps = null;
  // The app came to the front since the last read: the next one reads until it settles.
  let switched = false;

  for (let i = 0; i < maxSteps; i += 1) {
    if (halted()) return task.get();
    // The person brought up an app the objective names: the task follows them there.
    if (i > 0 && !/^browser$/i.test(task.get().objective.app || '')) {
      const front = await Promise.resolve(nav('front_app', {})).catch(() => null);
      const shown = String(front?.app || '');
      const here = plainName(task.get().observation.app || task.get().objective.app);
      // Never back to the app it read first: the objective names it as where the values come from.
      const readApp = plainName(first?.app);
      if (shown && !front.own && plainName(shown) !== here && plainName(shown) !== readApp && objectiveNames(task.get().objective.text, shown)) {
        log?.({ step: i + 1, follows: 'front' });
        task.update((s) => ({ objective: { ...s.objective, app: shown } }));
        workedIn = shown;
      }
    }
    // The person rewrote the objective: what it types may be a value the first read wasn't asked for (overnight S4).
    if (first?.app && (task.get().objective.reread || 0) > readFor) {
      readFor = task.get().objective.version;
      log?.({ step: i + 1, reread: String(first.app) });
      if (!(await readFirst(first, { again: true }))) return task.get();
      // The act's app comes back to the front after the read, as after the first one.
      workedIn = String(first.app);
      stepApps = null;
    }
    const { objective } = task.get();
    const asked = objective.app || '';
    const named = await targetOf(asked);
    if (named.missing) return task.finish('failed', named.missing);
    const app = named.target;
    if (workedIn !== null && asked !== workedIn) {
      // Moved to another app: to the front, read there, and a fresh start on the ladder.
      previous = null;
      seen = [];
      unsure = 0;
      rung = 0;
      plan = null;
      jumpTried = false;
      if (sourceOf(app) === 'app') {
        task.update({ doing: { action: 'switch_app', target: named.name } });
        const went = await toFront(named.name);
        stepApps = null;
        switched = true;
        log?.({ step: i + 1, front: went?.error ? 'not_front' : 'ok' });
      }
      if (halted()) return task.get();
    }
    workedIn = asked;
    // Filling in what a read found: said so, for each step there.
    const filling = Object.keys(task.get().found || {}).length > 0 && FILLS.test(objective.text);
    task.update({ doing: filling ? { action: 'fill', target: named.name } : { action: 'read', target: task.get().observation.app || named.name } });
    // The task's first read clears a stop from before it; every later one ends the task on the person's stop.
    // `text`: what the windows say, for a task that reads (and for the decision's done).
    // After a read first, that read was the task's first: a stop since then stands.
    const reading = { app, text: true, ...(i === 0 && !first?.app ? { fresh: true } : {}) };
    // The first read of the app: its window on another desktop, there first.
    if (i === 0 && !first?.app && app && sourceOf(app) === 'app' && await toItsDesktop(named.name)) switched = true;
    if (halted()) return task.get();
    let read = await readApp(reading, { switched });
    switched = false;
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
        read = await nav('observe', { app, text: true });
      } while (read?.error && /isn't open/.test(read.error) && now() < until);
      // Just launched: its window fills in after it shows.
      read = await settle(read, { app, text: true }, { switched: true });
    }
    if (halted()) return task.get();
    if (read?.stopped) return task.finish('stopped', read.error || 'Stopped by the person.');
    const observe = read?.observation;
    if (read?.error || !observe) return task.finish('failed', read?.error || "I couldn't read the app.");
    const items = itemsOf(observe);
    const where = String(observe.elements?.app || app);
    const source = sourceOf(app);
    // Verify: the last act changed nothing on screen.
    const last = task.get().steps.at(-1);
    if (previous !== null && last?.result === 'ok' && (last.action === 'click' || last.action === 'type') && signature(items) === previous) {
      task.update((s) => ({ steps: s.steps.map((st) => (st === last ? { ...st, result: 'ok, nothing changed on screen' } : st)) }));
    }
    previous = signature(items);
    // What a one-word answer to "can you point me to it?" may name.
    task.setSeen?.(items.map((it) => it.name).filter(Boolean));
    // `from`: the window's title when the task first read this app, so its result can say what changed.
    const before = task.get().observation;
    const from = before.app === where && typeof before.from === 'string' ? before.from : read.window_title || '';
    task.update({ observation: { app: where, window: read.window_title || '', summary: `${items.length} controls`, from } });

    // "Go to <place>" in an app with a quick switcher: its switcher, no model guess.
    const jump = !jumpTried && source === 'app' ? jumpFor({ app: where, objective: task.get().objective }) : null;
    if (jump) {
      jumpTried = true;
      const went = await quickJump(jump, { read, app, where });
      if (halted()) return task.get();
      if (went.error) return task.finish('failed', went.error);
      if (went.arrived && jump.only) return task.finish('done', `${jump.value} is open.`);
      // Arrived with more to do: the planner's hand-over was about the screen before the jump, so the ladder
      // doesn't climb for it (ENG-5836, the owner's 17:03 call: it asked the person, from "return").
      if (went.arrived) { handedOver = null; rung = 0; }
      // Arrived with more to do, or not: the screen changed either way, so it is read again.
      continue;
    }

    // A browser: its tabs, listed by the browser itself (every window, with addresses), to switch to one without a click.
    const listTabs = async () => {
      const listed = await Promise.resolve(nav('tabs', { op: 'list', app: where })).catch(() => null);
      if (Array.isArray(listed?.tabs)) return listed.tabs;
      // Not allowed to (Automation): said once, and only for a goal about tabs (ENG-5836: it was said for
      // "pick Team in the Plan menu"); the tab strip in the table is the fallback.
      if (listed?.denied && !tabsDenied && TABS_GOAL.test(task.get().objective.text || '')) { tabsDenied = true; say?.(`I can't see all of ${where}'s tabs until you allow it in System Settings, Privacy & Security, Automation.`); }
      return null;
    };
    let tabs = null;
    if (source === 'app' && TAB_BROWSER.test(where)) {
      tabs = await listTabs();
      if (halted()) return task.get();
    }
    // The apps switch_app can go to (server #1449 offers it only with them): read once
    // for the task, and again after each switch.
    if (stepApps === null) stepApps = await appsToSwitchTo();
    if (halted()) return task.get();
    // Handed over by the v2 planner: the ladder's look (and, if it's unsure, the person) before any decision.
    if (handedOver) {
      const tried = handedOver;
      handedOver = null;
      log?.({ step: i + 1, stuck: 'escalated', rung: rung + 1, tried: Array.isArray(tried.attempts) ? tried.attempts.length : 0 });
      const went = await climb({ reason: 'escalated', observe, app: where, source, tried });
      if (!went) return task.get();
      // Its step runs on this same read; else read again, with its plan (or the person's answer) leading the steps.
      if (went.call) forced = { call: went.call, act: went.act };
      else continue;
    }
    const state = { ...stepState(task.get(), observe, plan), ...(tabs ? { tabs: stepTabs(tabs) } : {}), ...(stepApps.length ? { apps: stepApps } : {}) };
    const started = now();
    let answer;
    // The frame this step used, if any: its size and timing, never the image.
    let frame = null;
    // A hang-up or a stop aborts the decision at once (task.signal); so does the person moving the
    // task to another app: a decision for the app it was in is never acted on, and the next step
    // switches now instead of after it (ENG-5770 overnight: a switch waited a median 3.8 s).
    const deciding = new AbortController();
    const appWas = String(objective.app || '');
    const moved = () => String(task.get().objective.app || '') !== appWas;
    const stopDeciding = () => deciding.abort();
    const unwatch = task.subscribe(() => { if (moved()) stopDeciding(); });
    task.signal.addEventListener('abort', stopDeciding, { once: true });
    const signal = deciding.signal;
    // Moved while it read: no decision for the app it left.
    if (moved()) stopDeciding();
    try {
      if (signal.aborted) throw new Error('moved');
      // A rescue's step that needed no table: taken now, with no decision.
      // The words pointed ("this", "here") and the attention read said too little: the frame from when
      // they spoke goes with the first decision, once.
      const shown = lookFirst && !forced ? lookFirst : null;
      lookFirst = null;
      answer = forced ? { tool_calls: [forced.call], ...(forced.act ? { act: forced.act } : {}), model: 'rescue' } : await decide({ state, purpose: 'voice_step', signal, ...(shown ? { images: [shown] } : {}) });
      forced = null;
      const first = answer.tool_calls?.[0];
      const labelled = items.some((i) => i.name);
      // A rescue's step was chosen by the reasoning model over this table: no frame second-guesses it.
      if (frames && answer.model !== 'rescue' && (!first || !labelled)) {
        const why = first ? 'no labelled controls' : 'below threshold';
        if (halted()) return task.get();
        const shot = await nav('observe', { app: source === 'pane' ? 'browser' : where, window: true, quiet: true });
        if (shot?.stopped) return task.finish('stopped', shot.error || 'Stopped by the person.');
        if (halted()) return task.get();
        const picture = shot?.observation?.frame;
        if (picture?.jpeg_b64) {
          const asked = now();
          answer = await decide({ state, images: [`data:image/jpeg;base64,${picture.jpeg_b64}`], purpose: 'voice_step', signal });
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
      if (moved()) { log?.({ step: i + 1, moved: 'decision dropped' }); continue; }
      // A server from before the step loop (no /decide): say so plainly.
      if (err?.status === 404 || err?.status === 405) return task.finish('failed', "This server can't run steps on the computer yet.");
      // A step state the server refused (400 bad_state) is this app's bug,
      // never the person's: logged loudly, and said plainly without its schema words.
      if (err?.status === 400 && err?.code === 'bad_state') {
        console.error('[computer-nav] the server refused a step state (client bug):', err.message);
        log?.({ step: i + 1, error: 'bad_state', message: String(err.message || '').slice(0, 300) });
        return task.finish('failed', CLIENT_SLIP);
      }
      return task.finish('failed', `The decision failed (${err?.message || 'no answer'}).`);
    } finally {
      unwatch();
      task.signal.removeEventListener('abort', stopDeciding);
    }
    if (halted()) return task.get();
    // Moved while it decided (the answer came first): that decision was for the app it left.
    if (moved()) { log?.({ step: i + 1, moved: 'decision dropped' }); continue; }
    let call = answer.tool_calls?.[0] || null;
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
      // A tab's title may be anything the person has open: never recorded.
      history: state.last_steps.map((l) => l.replace(/(\d+\. switch_tab) "[^"]*"/, '$1 "[tab]"')),
      observe: recordedObserve(observe),
      ...(tabs ? { tabs: stepTabs(tabs).map((t) => ({ ...t, title: '', host: '' })) } : {}),
      // A read's result is the person's content: only its size.
      ...(answer.result ? { result: { summary_chars: String(answer.result.summary || '').length, items: Array.isArray(answer.result.items) ? answer.result.items.length : 0 } } : {}),
      candidates: recordedCandidates(items),
      frame,
      // Copy's text is what was on screen for the clipboard: never recorded.
      chosen: call ? { name: call.name, arguments: call.name === 'copy' && call.arguments.text ? { ...call.arguments, text: '[redacted]' } : call.arguments, p: call.p } : null,
      act: answer.act ?? null,
      // How the previous step's act ran (the helper's route per command: ax-press, hid-events, ...).
      ran_before: lastRan,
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
    // Done with a field still empty and an input never typed (S4): a look, not the end.
    // Once per objective (amended, it may look again): the model's own done after the look stands.
    if (call?.name === 'done' && consult && rung < RESCUES && emptyLookedFor !== objective.version && leavesFieldsEmpty(task.get(), items)) {
      emptyLookedFor = objective.version;
      log?.({ step: i + 1, stuck: 'empty_fields', rung: rung + 1 });
      const went = await climb({ reason: 'empty_fields', observe, app: where, source });
      if (!went) return task.get();
      if (!went.call) continue;
      call = went.call;
      answer = { ...answer, act: went.act };
    }
    if (call?.name === 'done' || call?.name === 'read') {
      // A read: what it found (the server's result: a summary and the latest items),
      // or, from a server without one, what the screen says for the call to sum up.
      const { summary, items } = readResult(answer.result);
      const text = !summary && (call.name === 'read' || READS.test(objective.text)) ? readText(observe) : '';
      return task.finish('done', summary, { read: text, ...(items.length ? { items } : {}) });
    }
    if (call?.name === 'switch_tab' || call?.name === 'list_tabs') {
      if (call.name === 'list_tabs') {
        // Listed for the next step (the state carries them from then on).
        const listed = tabs || (TAB_BROWSER.test(where) ? await listTabs() : null);
        task.addStep({ action: 'list_tabs', target_label: '', result: listed ? `${listed.length} tabs` : "couldn't list the tabs", ms });
        if (!listed) unsure += 1;
        continue;
      }
      const asked = tabAsked(call.arguments);
      const window = asked?.window;
      const tabN = asked?.tab;
      const chosen = (tabs || []).find((t) => t.window === window && t.tab === tabN);
      if (!chosen) {
        unsure += 1;
        task.addStep({ action: 'switch_tab', target_label: '', result: 'that tab is not open', ms });
        continue;
      }
      task.update({ doing: { action: 'switch_tab', target: chosen.title } });
      const switched = await Promise.resolve(nav('tabs', { op: 'switch', app: where, window, tab: tabN })).catch((err) => ({ error: err?.message || 'no answer' }));
      if (switched?.error) {
        task.addStep({ action: 'switch_tab', target_label: chosen.title, result: `failed: ${switched.error}`, ms });
        return task.finish('failed', String(switched.error));
      }
      task.addStep({ action: 'switch_tab', target_label: chosen.title, result: 'ok', ms });
      continue;
    }
    if (call?.name === 'switch_app') {
      // The step model's own move (server #1449): that app to the front, and the task's app from here on.
      const to = String(call.arguments.app || '').trim();
      task.update({ doing: { action: 'switch_app', target: to } });
      const went = to ? await toFront(to) : { error: 'Which app?' };
      if (halted()) return task.get();
      if (went?.error || !went?.app?.name) {
        unsure += 1;
        task.addStep({ action: 'switch_app', target_label: to, result: `failed: ${went?.error || 'no answer'}`, ms });
        continue;
      }
      task.update((s) => ({ objective: { ...s.objective, app: went.app.name } }));
      // Already in front: the next step reads it there with no second switch.
      workedIn = went.app.name;
      stepApps = null;
      switched = true;
      task.addStep({ action: 'switch_app', target_label: went.app.name, result: 'ok', ms });
      continue;
    }
    if (call?.name === 'copy' || call?.name === 'paste' || call?.name === 'clipboard_text') {
      // The clipboard (owner live test): through main, which never logs its text; nor does the step.
      const at = call.arguments.target ? itemFor(items, call.arguments.target) : null;
      const text = call.name === 'copy' ? String(call.arguments.text || '').trim() : '';
      let asked;
      if (call.arguments.target && !at) asked = null;
      else if (call.name === 'clipboard_text') asked = { op: 'read' };
      else if (call.name === 'paste') asked = { op: 'paste', ...(at ? { n: at.n } : {}) };
      else if (text) asked = onScreen(observe, text) ? { op: 'write', text } : null;
      else asked = { op: 'copy', ...(at ? { n: at.n } : {}) };
      const label = at?.name || (call.name === 'copy' && text ? 'text on screen' : '');
      if (!asked) {
        unsure += 1;
        task.addStep({ action: call.name, target_label: label, result: text ? 'that text is not on screen' : 'that control is gone', ms });
        continue;
      }
      task.update({ doing: { action: call.name, target: label } });
      const done = await Promise.resolve(nav('clipboard', asked)).catch((err) => ({ error: err?.message || 'no answer' }));
      if (halted()) return task.get();
      if (done?.error) {
        task.addStep({ action: call.name, target_label: label, result: `failed: ${done.error}`, ms });
        unsure += 1;
        continue;
      }
      if (call.name === 'clipboard_text') {
        // What they copied, as the input "clipboard" for the steps after (never shown to the model).
        const copied = String(done?.text || '');
        task.update((s) => ({ objective: { ...s.objective, inputs: taskInputs({ ...s.objective.inputs, clipboard: copied }) } }));
        task.addStep({ action: call.name, target_label: '', result: copied ? `ok, ${copied.length} characters` : 'the clipboard is empty', ms });
        continue;
      }
      log?.({ step: i + 1, ran: call.name });
      task.addStep({ action: call.name, target_label: label, result: 'ok', ms });
      continue;
    }
    if (call?.name === 'ask_person') return task.finish('blocked', `I need you to take over in ${where}.`);
    let target = call?.arguments.target ? itemFor(items, call.arguments.target) : null;
    // Type with no target goes where the keyboard is (a terminal's prompt): only a target named and gone is missing.
    const missing = Boolean(call) && call.name !== 'press_key' && !target && !(call.name === 'type' && !call.arguments.target);
    if (call && !missing) entry.act = `${call.name} ${target ? `c${target.n}` : String(call.arguments.key || '')}`;
    seen.push(entry);
    const stuck = stuckReason({ seen, unsure, missing });
    if (stuck) {
      // Before any more clicks: up the ladder.
      log?.({ step: i + 1, stuck, rung: rung + 1 });
      const went = await climb({ reason: stuck, observe, app: where, source });
      if (!went) return task.get();
      if (!went.call) continue;
      // The reasoning model's step, on this same read: through the same checks as a decided one.
      call = went.call;
      answer = { ...answer, act: went.act };
      target = call.arguments.target ? itemFor(items, call.arguments.target) : null;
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
      // Main asks before this one: the yes allows it, on this same table, once. A key that would post a message
      // (Return in a chat's box) names the box main asked about.
      const yes = done.target ? await confirmStep(task, nav, confirmQuestion(done.ask, task.get().objective.inputs, where), done.target, { timeoutS: confirmTimeoutS }) : await askFor(done.ask);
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
    lastRan = ranOf(done);
    log?.({ step: i + 1, ran: lastRan });
    task.addStep({ action: call.name, target_label: call.name === 'press_key' ? String(call.arguments.key) : label, result: 'ok', ms });
  }
  return task.finish('blocked', `That took more than ${maxSteps} steps.`);
}
