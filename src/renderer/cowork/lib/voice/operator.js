// The voice call's operator (ENG-4138, prototype). GPT-Live hands each request
// back with no tool calls of its own, so a request goes to the server's
// operator model (POST /voice/operate) with what is on screen; the model picks
// the app's actions, this runs them as the person (`actions`, from App.jsx),
// sends their results back, and repeats until the model answers in words.
//
// `history` is the call's own: it lives for one call, so "move it to Sales"
// after "start a task about Q3" knows what "it" is. Requests overlap (a "stop
// it" comes while Anton is still on the last one), so each runs on its own
// copy and adds its whole exchange to the history when it is done: the model
// never sees a request land between a tool call and its result.

import { voiceOperate } from '../../api';
import { describeArtifacts } from './screenArtifacts';
import { describeWaiting } from './callNeeds';
import { describeCallProjects } from './callProjects';
import { projectLabel, projectLabelByName } from '../projectLabel';

export const MAX_ROUNDS = 6;
const MAX_HISTORY = 40;
const MAX_RESULT_CHARS = 4000;
// The server refuses a message longer than this (MAX_MESSAGE_CHARS in
// cowork-server's voice operator). A request is everything heard since the
// last one, so a long one keeps its end: what the person said last.
export const MAX_REQUEST_CHARS = 8000;

function fitRequest(request) {
  const text = String(request ?? '');
  return text.length > MAX_REQUEST_CHARS ? `…${text.slice(-(MAX_REQUEST_CHARS - 1))}` : text;
}

function asCall(call) {
  return { id: call.id, type: 'function', function: { name: call.name, arguments: JSON.stringify(call.arguments || {}) } };
}

/**
 * Resolves with what to say. `snapshot()` describes the screen now; it is read
 * every round, so it sees what the previous round's actions changed. So is
 * `widgets()`, when given: the inline artifacts and widgets live on screen
 * (screenWidgets.js), sent beside the snapshot. And `taskState()`, when
 * given: the running computer task, compact (taskState.js), or null, for
 * the operator's context (ENG-5770).
 *
 * A turn's tool calls may come from the model or from the server's quick
 * router (ids `jev_…`: `hang_up`, or `ask_anton` with a task id or "new"); both
 * run the same way. A turn the decisions model chose (`route` "decision")
 * comes with no words: its calls run, and the next round, the LLM's, speaks.
 * A decided `hang_up` has no goodbye to wait for: `actions.hang_up` gets
 * `{ now: true }` and the request ends there, with nothing to say.
 */
/* The owner's 22:40 call (made-up names here): "In Slack, find the channel / Acme daily / stats" came in three pieces
   while "Slack's up." was being said; nothing was handed over, and the voice said "I'm showing the Acme daily stats
   channel". A line of the voice's that says it did something on the screen is backed only by a hand-over: with words
   of the person's heard since the last one, the claim is unbacked, and those words are handed over now. */
const SCREEN_CLAIM = /\b(?:i(?:'|\u2019)?m|i am|i(?:'|\u2019)?ve|i have|i)\s+(?:now\s+|just\s+)?(?:showing|opened|opening|clicked|clicking|switched|switching|moved|moving|went|going\s+to|gone\s+to|brought|bringing|pulled|pulling|navigat\w+|search(?:ed|ing)|found|finding|typed|typing|selected|selecting|created|creating|scrolled|scrolling|closed|closing)\b|\b(?:is|are)\s+(?:now\s+)?(?:open|opened|up|showing|on (?:the )?screen)\b|^(?:opened|showing|switched to|here(?:'|\u2019)s)\b|^(?:(?:okay|ok|alright|all right|sure|great)[\s,.!]+)?(?:refresh|reload|open|click|press|send|switch|scroll|typ|clos|navigat|search|select|mov|bring|pull|submit|post|launch|play|paus)ing\b|^(?:(?:okay|ok|alright|all right|great)[\s,.!]+)?(?:(?:it(?:'|\u2019)?s|message|it was|that(?:'|\u2019)?s)\s+)?(?:sent|done|pressed|submitted|entered|posted|all done|all set)[\s.!]*$|\bi(?:'|\u2019)?ve\s+(?:sent|pressed|submitted|entered|posted|hit)\b|\bi\s+(?:just\s+)?(?:sent|pressed|submitted|entered|posted|hit)\b/i;
/** Whether a line of the voice's says it did something on the screen. */
export const claimsScreenAction = (line) => SCREEN_CLAIM.test(String(line || '').trim());
/* The owner's smoke test 3: "Can you refresh this page" got look_at_screen and "Refreshing the … page", and nothing
   was refreshed. Only the voice loop (COWORK_VOICE_LOOP; canOperate) acts on it, and only on the operator's own action
   in the first person ("I'm opening", "I clicked", "Refreshing the page") or a send ("It's sent."): "Here's…",
   "X is open", "I found two emails", "Done." describe, they never start a task. With no action called this exchange, the request goes to the
   computer as a goal; after a look (look_at_screen) nothing is started and the claim isn't said. */
const OWN_VERB = '(?:showing|open(?:ed|ing)|click(?:ed|ing)|switch(?:ed|ing)|mov(?:ed|ing)|brought|bringing|pull(?:ed|ing)|navigat(?:ed|ing)|typ(?:ed|ing)|select(?:ed|ing)|creat(?:ed|ing)|scroll(?:ed|ing)|clos(?:ed|ing)|refresh(?:ed|ing)|reload(?:ed|ing)|sent|sending|press(?:ed|ing)|submitt(?:ed|ing)|post(?:ed|ing)|hit|launch(?:ed|ing))';
const OWN_ACTION = new RegExp(`\\b(?:i(?:'|\u2019)?m|i am|i(?:'|\u2019)?ve|i have|i)\\s+(?:now\\s+|just\\s+)?${OWN_VERB}\\b|^(?:(?:okay|ok|alright|all right|sure|great)[\\s,.!]+)?(?:refresh|reload|open|click|press|send|switch|scroll|typ|clos|navigat|select|mov|bring|pull|submit|post|launch)ing\\b|^(?:(?:okay|ok|alright|all right|great)[\\s,.!]+)?(?:(?:it(?:'|\u2019)?s|it was|message|that(?:'|\u2019)?s)\\s+)?(?:sent|submitted|posted)[\\s.!]*$`, 'i');
/** Whether a line of the voice's says, in the first person, that it is doing or did something on the screen. */
export const claimsOwnAction = (line) => OWN_ACTION.test(String(line || '').trim());
const LOOKED = new Set(['look_at_screen', 'task_steps']);
/* The owner's 06:37 call: "go to Terminal… open the tab… second to last" got look_at_screen, and the look's reply
   said "You're in Terminal now, and I took that as the second-to-last tab…" with nothing switched. A request that
   asks for an action on the screen goes to operate_computer even when a look was picked; a look's reply that
   describes doing something (or being somewhere now) is never said as it is. */
const ACTION_REQUEST = /(?:^|[.?!,;]\s*|\b(?:(?:can|could|would|will)\s+you|please|go\s+ahead\s+and|i\s+(?:want|need)\s+you\s+to)\s+(?:please\s+|just\s+|also\s+)*)(?:open|switch|go\s+to|click|type|send|press|close|select)\b/i;
/** Whether the person's request asks for an action on the screen ("can you open the tab", "switch to Slack"). */
export const asksAction = (request) => ACTION_REQUEST.test(String(request || '').trim());
const LOOK_CLAIM = /\byou(?:'|\u2019)?re\s+(?:now\s+)?(?:in|on|at)\b|\byou\s+are\s+(?:now\s+)?(?:in|on|at)\b|\bi\s+(?:took|picked|chose|went\s+with)\s+(?:that|it|this)\b/i;
/** Whether a look's reply describes doing something on the screen, or being somewhere now. */
export const lookClaims = (line) => claimsOwnAction(line) || claimsScreenAction(line) || LOOK_CLAIM.test(String(line || ''));
const BARE_CONFIRM = /^(?:(?:yes|yeah|yep|sure|ok(?:ay)?|alright|go ahead|do it|send(?: it)?|sent|submit(?: it)?|confirm(?:ed)?|press enter|hit enter|please|now|that|it)[\s,.!]*){1,4}$/i;
const LOOKS_ONLY = new Set(['look_at_screen', 'task_steps', 'show_cowork']);
/* The computer handed a request back as not screen work (the simple decider's not_screen, or Cowork named): the
   operator routes it, told so once (the server's guard reads "not screen work"). Called again in the same exchange,
   operate_computer isn't run: the person is asked which. */
export const NOT_SCREEN_ASK = 'Should Anton do that, or should I do it on your screen?';
const isNotScreen = (result) => Boolean(result && typeof result === 'object' && result.notScreen === true);
/** The tool result the operator reads for a request handed back. */
function notScreenNote(result) {
  const why = String(result?.text || '').trim();
  const said = why === 'cowork_app' ? "that's Cowork itself (open it with show_cowork)" : why.replace(/[.\s]+$/, '');
  return `Not screen work${said ? `: ${said}` : ''}. Use ask_anton for Cowork's own work (connectors, widgets, Anton's tasks) or show_cowork to open Cowork; don't call operate_computer for it again.`;
}
/** Whether a tool's answer is a question for the person ("Should I keep going?", "… Say yes to go ahead."). */
export const asksPerson = (result) => /\?["'”’)\s]*$|\bSay yes to go ahead\.?\s*$/i.test(String(result || '').trim());

export async function runOperator({
  request, history, snapshot, widgets = null, taskState = null, context = null, onDetail = null, actions, operate = voiceOperate, maxRounds = MAX_ROUNDS,
  filler = '', say = null, onRound = null, onCall = null, owns = null, antonAsking = null, canOperate = null, asIs = null,
}) {
  // GPT-Live's own line as it handed the request over ("One moment"): the
  // operator sees it as said, so its answer doesn't say it again. It goes
  // before the request, which the server reads as the last message. The
  // history gets it once, as heard (noteSpoken), never from here.
  const said = String(filler || '').trim().slice(0, 400);
  const heardAlready = said && history.some((m) => m.role === 'assistant' && m.name === 'spoken' && m.content === said);
  const lead = said && !heardAlready ? [{ role: 'assistant', content: said }] : [];
  const exchange = [{ role: 'user', content: fitRequest(request) }];
  // The heard lines this request is made of (recent ones it holds) give way to it: the request says them once.
  const whole = squashed(request);
  for (let i = history.length - 1; i >= Math.max(0, history.length - 12); i -= 1) {
    if (history[i]?.role === 'user' && history[i].name === 'heard' && squashed(history[i].content) && whole.includes(squashed(history[i].content))) history.splice(i, 1);
  }
  // The history keeps the request and its tool calls; the answer joins it as heard (noteSpoken), once, and only if said.
  const settle = (answer) => {
    // A picture is for the round that asked for it: the history keeps its words.
    history.push(...exchange.map(withoutImages));
    return answer;
  };
  // A computer task started (or took the request) in this exchange: its narrator says how it goes, so nothing more is said.
  let narrated = false;
  // The last tool result: a round that ends with no words says it, never a bare "Done." it may contradict
  // (the owner's smoke test: "Done." after "Stopped" and after "It didn't finish").
  let lastResult = '';
  // A tool that answered with a question this exchange: called again, the question is said instead (the owner's
  // simple-mode call: operate_computer called five times in one turn, each answered "Should I keep going?").
  const asked = new Map();
  // Whether a call this exchange acted (anything but a look).
  let acted = false;
  // Words that belong to the computer run open now (a yes, "send it", "press enter"; smoke test 4: "Send it" went to
  // ask_anton on an old task, which asked whom to email): the run takes them, no model picks a tool for them.
  // Whether the computer handed this request back as not screen work.
  let handedBack = false;
  if (owns?.(request) && actions.operate_computer) {
    let result;
    try { result = await actions.operate_computer({ goal: fitRequest(request) }, { said: '' }); } catch (err) { result = `That failed: ${err?.message || err}`; }
    try { onCall?.({ round: 0, name: 'operate_computer', args: { goal: fitRequest(request), why: 'open_run' }, result }); } catch { /* a log never breaks the call */ }
    if (isNotScreen(result)) {
      // Handed back: the rounds below route it, the note in their exchange.
      handedBack = true;
      exchange.push({ role: 'assistant', content: '', tool_calls: [asCall({ id: 'open-run', name: 'operate_computer', arguments: { goal: fitRequest(request) } })] });
      exchange.push({ role: 'tool', tool_call_id: 'open-run', content: notScreenNote(result) });
    } else {
      if (result && typeof result === 'object' && result.narrated === true) return settle('');
      return settle(String(result || '').trim());
    }
  }
  // What acted this exchange, by name.
  const ran = [];
  for (let round = 0; round < maxRounds; round += 1) {
    const messages = [...history, ...lead, ...exchange].slice(-MAX_HISTORY);
    let turn;
    // The screen and Anton's work (Computer control on), read once a round; never waited on long.
    const extra = context ? await context() : null;
    if (extra) turn = await operate(messages, snapshot(), widgets ? widgets() : undefined, taskState ? taskState() || undefined : undefined, extra);
    else if (taskState) turn = await operate(messages, snapshot(), widgets ? widgets() : undefined, taskState() || undefined);
    else turn = await (widgets ? operate(messages, snapshot(), widgets()) : operate(messages, snapshot()));
    let calls = turn?.tool_calls || [];
    // A request for an action, answered with only a look: the computer does it instead (the look tells nothing done).
    if (calls.length && calls.every((c) => LOOKED.has(c.name)) && !acted && !handedBack && canOperate?.() === true && actions.operate_computer && asksAction(request)) {
      calls = [{ id: `act-${round}`, name: 'operate_computer', arguments: { goal: fitRequest(request) }, why: 'action_request' }];
    }
    // How the server routed this round and what it called (the dev log: a decided call vs a text answer).
    onRound?.({ round, route: String(turn?.route || ''), calls: calls.map((c) => c.name), words: Boolean(String(turn?.content || '').trim()) });
    if (!calls.length) {
      // The server's longer answer (a look at the screen), for showing, not saying.
      if (turn?.detail) onDetail?.(String(turn.detail));
      const words = String(turn?.content || '').trim();
      // A claim is backed only by its own kind of action: what went to Anton went to Anton, and a question the
      // computer asked (its send waits on a yes) is said as that question, never as done.
      if (words && claimsScreenAction(words) && ran.length && ran.every((n) => n === 'ask_anton' || n === 'queue_for_anton')) return settle('I passed that to Anton.');
      if (words && claimsScreenAction(words) && asked.has('operate_computer')) return settle(asked.get('operate_computer'));
      // Only in the voice loop where the computer can be used (canOperate; unset or false: the words stand, as
      // they always did on the web, with Computer control off and with the loop off).
      const looked = ran.some((n) => LOOKED.has(n));
      if (words && !acted && !narrated && canOperate?.() === true && (claimsOwnAction(words) || (looked && asksAction(request) && lookClaims(words)))) {
        if (handedBack) return settle(NOT_SCREEN_ASK);
        // After a look, with no action asked for: never a task started from it ("what's on my screen?"), and never the
        // claim said.
        if (ran.some((n) => LOOKED.has(n)) && !asksAction(request)) return settle("I haven't done that yet.");
        const run = actions.operate_computer;
        if (!run) return settle("I haven't done that yet.");
        let result;
        try { result = await run({ goal: fitRequest(request) }, { said: '' }); } catch (err) { result = `That failed: ${err?.message || err}`; }
        try { onCall?.({ round, name: 'operate_computer', args: { goal: fitRequest(request), why: 'unbacked_claim' }, result }); } catch { /* a log never breaks the call */ }
        if (isNotScreen(result)) return settle(NOT_SCREEN_ASK);
        if (result && typeof result === 'object' && result.narrated === true) return settle('');
        return settle(String(result || '').trim() || "I haven't done that yet.");
      }
      return settle(words || (narrated ? '' : lastResult || 'Done.'));
    }
    const decided = turn.route === 'decision';
    // A decided turn's line ("Let me open Clock."), said now, before its calls run.
    const line = decided ? String(turn.content || '').trim() : '';
    if (line) say?.(line);
    exchange.push({ role: 'assistant', content: turn.content || '', tool_calls: calls.map(asCall) });
    // One at a time: an action can depend on the one before (create, then move).
    for (const call of calls) {
      if (asked.has(call.name)) {
        try { onCall?.({ round, name: call.name, args: call.arguments || {}, result: 'held: it asked already' }); } catch { /* a log never breaks the call */ }
        return settle(asked.get(call.name));
      }
      let result;
      // Handed back once already: never bounced to the screen again; the person says which.
      if (call.name === 'operate_computer' && handedBack) {
        try { onCall?.({ round, name: call.name, args: call.arguments || {}, result: 'held: handed back as not screen work' }); } catch { /* a log never breaks the call */ }
        return settle(NOT_SCREEN_ASK);
      }
      // A bare yes is never Anton's unless Anton asked something (smoke test 4).
      if (call.name === 'ask_anton' && BARE_CONFIRM.test(String(request || '').trim()) && !antonAsking?.()) {
        result = "Not passed to Anton: nothing there is waiting on a yes. Ask what it's for, in a few words.";
        try { onCall?.({ round, name: call.name, args: call.arguments || {}, result }); } catch { /* a log never breaks the call */ }
        exchange.push({ role: 'tool', tool_call_id: call.id, content: result });
        continue;
      }
      ran.push(call.name);
      if (!LOOKS_ONLY.has(call.name)) acted = true;
      const hangUpNow = decided && call.name === 'hang_up';
      try {
        const run = actions[call.name];
        // `said`: what was just said for it, so the action doesn't say it again.
        // `produces` (draft.14): the server says this call will make a widget ({kind, title}): its window opens now.
        const produces = call.produces && typeof call.produces === 'object' ? call.produces : null;
        result = run ? await run(call.arguments || {}, { now: hangUpNow, said: line, ...(produces ? { produces } : {}) }) : `There is no action called ${call.name}.`;
      } catch (err) {
        result = `That failed: ${err?.message || err}`;
      }
      // The dev call log: each call and what it answered (onCall redacts what was typed).
      try { onCall?.({ round, name: call.name, args: call.why ? { ...(call.arguments || {}), why: call.why } : call.arguments || {}, result }); } catch { /* a log never breaks the call */ }
      if (isNotScreen(result)) {
        handedBack = true;
        result = notScreenNote(result);
      }
      // A result the computer task speaks for ({text, narrated: true}): no round after it, so nothing more is said.
      if (result && typeof result === 'object' && result.narrated === true) {
        narrated = true;
        result = result.text;
      }
      exchange.push({ role: 'tool', tool_call_id: call.id, content: toolContent(result) });
      if (typeof result === 'string' && result.trim()) lastResult = result.trim();
      if (typeof result === 'string' && asksPerson(result)) asked.set(call.name, result.trim());
      if (hangUpNow) return settle('');
      // A line the action says as it is ("Done. Want me to send it?", the computer run's answer): said now, with no
      // round after it to compose it again (the owner: ~2.6 s between the typing and the question).
      if (typeof result === 'string' && result.trim() && asIs?.(call.name, result)) return settle(result.trim());
    }
    // A call the server made by rule ("srv-<n>", draft.13): a compound request's computer part, whose result the
    // server's next round hands to Anton. That round still comes, narrated or not.
    if (narrated && !calls.some((c) => String(c.id || '').startsWith('srv-'))) return settle('');
  }
  return settle('That took more steps than I can take on a call. Have a look at the screen.');
}

/**
 * A computer task ended (ENG-5770): its outcome joins the call's history as
 * operate_computer's own exchange, finished, so the next /voice/operate
 * carries what was done ({objective, app, status, outcome, steps}) for the
 * server to remember, and the operator knows it. operate_computer itself
 * answers at the start, before any outcome.
 */
export function noteComputerResult(history, result, id) {
  const callId = `ct_done_${id}`;
  history.push(
    { role: 'assistant', content: '', tool_calls: [asCall({ id: callId, name: 'operate_computer', arguments: { goal: result.objective, app: result.app } })] },
    { role: 'tool', tool_call_id: callId, content: JSON.stringify({ finished: true, ...result }).slice(0, MAX_RESULT_CHARS) },
  );
}

/**
 * A line the person heard (the speech arbiter's `onSaid`: GPT-Live's words,
 * whoever prompted them), into the call's history as the server takes it
 * (cowork-server #1449: `name: "spoken"`), so "what did you just say?" and
 * the repeat guard know everything said. The only way a said line joins the
 * history: each once, never empty.
 */
export function noteSpoken(history, line) {
  const text = String(line || '').replace(/\s+/g, ' ').trim().slice(0, MAX_SPOKEN_LINE);
  if (!text) return;
  const last = [...history].reverse().find((m) => m.role === 'assistant' && m.name === 'spoken');
  if (last && last.content === text) return;
  history.push({ role: 'assistant', name: 'spoken', content: text });
}
// A spoken line in the history, at most.
export const MAX_SPOKEN_LINE = 600;

/**
 * A line the person said (each finished utterance), into the call's history as a user message named "heard", so the
 * operator knows what was asked even when nothing was handed over (the owner's 22:40 call: "No, you're not" came
 * after three pieces of a request the voice never handed over). A request handed over replaces the heard lines it
 * is made of (runOperator), so nothing is there twice.
 */
export function noteHeard(history, line) {
  const text = String(line || '').replace(/\s+/g, ' ').trim().slice(0, MAX_SPOKEN_LINE);
  if (!text) return;
  history.push({ role: 'user', name: 'heard', content: text });
}
const squashed = (x) => String(x || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

/**
 * What the computer did on earlier calls, kept by main for 30 minutes
 * (ENG-5770 owner retest): each joins a new call's history as a finished
 * operate_computer, so the operator knows it ("fill it in again", "what was
 * her email?").
 */
export function seedComputerResults(history, results) {
  (Array.isArray(results) ? results : []).forEach((result, i) => {
    if (result?.objective) noteComputerResult(history, { ...result, earlier_call: true }, `earlier_${i}`);
  });
}

/** One line for the call's model at its start: what the computer did on earlier calls; '' for nothing. */
export function computerRecap(results) {
  const done = (Array.isArray(results) ? results : []).filter((r) => r?.objective).slice(-4);
  if (!done.length) return '';
  const said = done.map((r) => {
    const when = Number.isFinite(r.minutes_ago) ? `, ${r.minutes_ago} min ago` : '';
    const found = r.found && Object.keys(r.found).length ? `, found ${Object.keys(r.found).join(', ')}` : '';
    return `"${String(r.objective).slice(0, 120)}"${r.app ? ` in ${r.app}` : ''} (${r.status}${found}${when})`;
  });
  // Said as a rule, not a note (ENG-5770 overnight: "What did you just do?" got "I just said hi" in every set):
  // GPT-Live answered from its greeting and never handed the question over. The rule is kept whole under the cap.
  const rule = ' "What did you do?", "what did you just do?", "do the same again" or "do it again" mean this, not your greeting: hand them to the agent, never answer them yourself.';
  return `${`What you did on this computer for the user on a past call: ${said.join('; ')}.`.slice(0, 600 - rule.length)}${rule}`;
}

/**
 * A tool's result as its message content: its words, or, for a result with a
 * picture ({text, image: data URL}, look_at_screen), the words and the image
 * as OpenAI content parts.
 */
export function toolContent(result) {
  if (result && typeof result === 'object' && typeof result.image === 'string') {
    return [
      { type: 'text', text: String(result.text || 'The window.').slice(0, MAX_RESULT_CHARS) },
      { type: 'image_url', image_url: { url: result.image } },
    ];
  }
  return String(result ?? 'Done.').slice(0, MAX_RESULT_CHARS);
}

/** A message with its pictures replaced by a note, for the history. */
function withoutImages(message) {
  if (!Array.isArray(message.content)) return message;
  const text = message.content.filter((p) => p.type === 'text').map((p) => p.text).join(' ');
  return { ...message, content: `${text} (The picture was shown then.)`.trim() };
}

export const isRunning = (task) => (task.messages || []).some((m) => m.role === '_streaming');

/**
 * What the operator is told about the screen: where the person is, an open
 * artifact (`artifacts`, from screenArtifacts.js: its title, type and the
 * start of its text), the call's work still running (`working`, a list),
 * projects, recent tasks and any older task still running.
 */
export function describeScreen({
  route, currentTask, selectedProject, projects, tasks, callTaskId = null, working = null, browserPage = '', artifacts = [], waiting = [], maxTasks = 30,
  orgName = null,
}) {
  const lines = [];
  // A task's project by the name people see, never its slug (ENG-5823).
  const projectOf = (task) => (task?.projectName ? projectLabelByName(projects, task.projectName) : 'no project');
  if (route === 'task' && currentTask) {
    // Each id comes before the text around it: the server cuts every snapshot
    // line to a fixed length, and a long title must not cut off the id.
    lines.push(`On screen: the task (id ${currentTask.id}) "${currentTask.title || 'Untitled'}" in project "${projectOf(currentTask)}".`);
  } else if (route === 'projects' && selectedProject) {
    lines.push(`On screen: the project "${projectLabel(selectedProject)}".`);
  } else {
    lines.push('On screen: Home. A request for work starts a new task.');
  }
  // The browser beside Home or a project: a new task from here takes its page
  // along. Only the site's origin, never text the site chose.
  if (browserPage) lines.push(`The browser beside the page is open on a page from ${browserPage}; a new task from here opens it too.`);
  // Before the task list, so the server's cut of a long snapshot keeps it.
  lines.push(...describeArtifacts(artifacts));
  // What Anton waits on the person for, which they can answer on the call.
  lines.push(...describeWaiting(waiting));
  const callTask = callTaskId && (tasks || []).find((t) => t.id === callTaskId);
  if (callTask) lines.push(`The task this call last gave Anton work in (id ${callTask.id})${isRunning(callTask) ? ', running now' : ''}: "${callTask.title || 'Untitled'}".`);
  // The call's own work still running, each in its task (ENG-4631): more work
  // in one of those tasks queues behind it; work for a new task or another
  // task starts beside it.
  const works = (Array.isArray(working) ? working : [working]).filter(Boolean);
  if (works.length) {
    lines.push("Anton is working on the call's requests:");
    works.forEach((work) => {
      const where = (tasks || []).find((t) => t.id === work.taskId);
      lines.push(where ? `- in task ${where.id} ("${where.title || 'Untitled'}"): "${work.request}"` : `- "${work.request}" (starting)`);
    });
    lines.push('More work in one of those tasks queues behind it there. Work for a new task or another task starts at once, beside it.');
  }
  lines.push(describeCallProjects(projects, { orgName }));
  const recent = (tasks || []).slice(0, maxTasks);
  if (recent.length) {
    lines.push('Recent tasks, newest first:');
    recent.forEach((t) => {
      lines.push(`- id ${t.id}: "${t.title || 'Untitled'}" in "${projectOf(t)}"${isRunning(t) ? ', running now' : ''}`);
    });
  }
  // A running task past that list still counts: the person can ask for it.
  const older = (tasks || []).slice(maxTasks).filter(isRunning);
  if (older.length) {
    lines.push('Also running, older:');
    older.forEach((t) => lines.push(`- id ${t.id}: "${t.title || 'Untitled'}" in "${projectOf(t)}", running now`));
  }
  return lines.join('\n');
}

function stepLine(step) {
  const status = step.status === 'in_progress' ? ' (running)' : step.status === 'failed' || step.status === 'error' ? ' (failed)' : '';
  return `- ${step.label || step.badge || 'Step'}${status}`;
}

/** A task's steps and latest answer, for the operator to talk about. */
export function describeSteps(task, { maxSteps = 25 } = {}) {
  const messages = task?.messages || [];
  const live = messages.find((m) => m.role === '_streaming');
  const last = [...messages].reverse().find((m) => m.role === 'assistant');
  const turn = live || last;
  if (!turn) return `"${task?.title || 'This task'}" has no steps yet.`;
  const steps = (turn.steps || []).filter((s) => s.label || s.badge);
  const lines = [live ? 'Running now. Its steps so far:' : 'Its last turn finished. Its steps:'];
  if (steps.length > maxSteps) lines.push(`(${steps.length - maxSteps} earlier steps left out)`);
  steps.slice(-maxSteps).forEach((s) => lines.push(stepLine(s)));
  if (!steps.length) lines.push('- no steps');
  if (live?.currentThought) lines.push(`Thinking: ${String(live.currentThought).slice(0, 300)}`);
  const answer = String(turn.content || '').trim();
  if (answer) lines.push(`${live ? 'Its answer so far' : 'Its answer'}: ${answer.slice(0, 1200)}`);
  return lines.join('\n');
}

// Words in how people name a task ("the one where we talked about pricing")
// that say nothing about which.
const NOT_A_NAME = new Set([
  'the', 'one', 'ones', 'an', 'task', 'tasks', 'chat', 'my', 'our', 'that', 'this', 'about', 'with', 'on', 'of',
  'for', 'in', 'where', 'we', 'talked', 'discussed', 'was', 'were', 'is', 'and', 'it', 'from', 'to', 'you',
]);
const searchTerms = (text) => String(text ?? '').toLowerCase().split(/[^\p{L}\p{N}]+/u)
  .filter((w) => w.length > 1 && !NOT_A_NAME.has(w));

/**
 * search_tasks (ENG-4631): the tasks that match `query`, best first, from the
 * app's search (`hits`, `/search` results: every task's title, beyond the
 * recent ones the snapshot lists) and the tasks loaded here (`tasks`), which
 * also know which are running. At most `max`, as `{id, title, project, running}`.
 */
export function findTasks({ query, tasks = [], hits = [], projects = [], max = 8 }) {
  const terms = searchTerms(query);
  if (!terms.length) return [];
  const loaded = new Map((tasks || []).map((t) => [String(t.id), t]));
  const found = new Map();
  const add = (id, title, project, score) => {
    const key = String(id);
    const task = loaded.get(key);
    const prior = found.get(key);
    if (prior && prior.score >= score) return;
    found.set(key, {
      id: key,
      title: task?.title || title || 'Untitled',
      // The name people see (ENG-5823): a slug resolves to its label.
      project: projectLabelByName(projects, task?.projectName || project) || 'no project',
      running: task ? isRunning(task) : false,
      score,
    });
  };
  (hits || []).forEach((hit, i) => {
    if (hit?.type !== 'task' || !hit.id) return;
    // The server's order first: it scored every task's title. Loaded tasks it
    // didn't return come after.
    add(hit.id, hit.title, hit.subtitle && hit.subtitle !== 'Task' ? hit.subtitle : '', 10_000 - i);
  });
  (tasks || []).forEach((t, i) => {
    const words = new Set(searchTerms(`${t.title || ''} ${t.projectName || ''}`));
    const matched = terms.filter((term) => [...words].some((w) => w.startsWith(term))).length;
    // Every word, or most of a longer query; newest first among equals.
    if (!matched || matched < Math.ceil(terms.length / 2)) return;
    add(t.id, t.title, t.projectName, matched * 100 - i / 1000 + (matched === terms.length ? 2000 : 0));
  });
  return [...found.values()].sort((a, b) => b.score - a.score).slice(0, max).map(({ score, ...task }) => task);
}

/** What search_tasks tells the operator about what it found. */
export function describeFound(query, found) {
  if (!found.length) return `No task matches "${query}". Ask the user to say it another way, or which project it is in.`;
  return [
    `Tasks matching "${query}", best first:`,
    ...found.map((t) => `- id ${t.id}: "${t.title}" in "${t.project}"${t.running ? ', running now' : ''}`),
  ].join('\n');
}
