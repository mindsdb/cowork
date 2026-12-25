// What the person meant, for a running computer task (ENG-5770,
// ARCHITECTURE.md section 4). Each final segment of what they said goes to
// POST /decide as purpose "voice_intent" (the server holds the intent tools,
// voice_tools.py), beside everything else the call does: GPT-Live still
// hears it and the operator still gets its delegations. This is the one
// place intent is decided:
//
//   answer_question  nothing to do: GPT-Live has the task's state and answers
//   append_to_objective {text}   added to the objective as is, no model
//   update_objective / new_objective {text}   a quick rewrite of the objective
//                    (the router's free-text fill), applied when it comes
//                    back: the executor takes it at its next step
//   stop_task        stops the task
//   confirm {yes}    answers a waiting confirmation: only a plain yes or no
//                    answers it (confirmAnswer, decided here with no call);
//                    anything else leaves it waiting
//   end_call         hangs up
//   (none)           chit-chat, which GPT-Live handles
//
// No call back (nothing cleared the router's threshold) means nothing more
// here: GPT-Live's own delegation to the operator handles what needs action. Only a task that is still going is routed: with
// none, the operator starts one (operate_computer).

import { FINISHED, beyondObjective, compactState, inputName } from './taskState';

export const RECENT_UTTERANCES = 4;

const fn = (name, description, properties = {}) => ({
  type: 'function',
  function: { name, description, parameters: { type: 'object', properties, required: Object.keys(properties), additionalProperties: false } },
});

export const REWRITE_TOOL = fn('set_objective', 'The task\'s objective rewritten with the person\'s change.', {
  text: { type: 'string', description: 'The whole new objective, one sentence.' },
  inputs: { type: 'string', description: 'Text the task must type, as name=value pairs separated by semicolons; empty if none.' },
});

/** "contact=Ana; date=Friday" as {contact: 'Ana', date: 'Friday'}. */
export function parseInputs(text) {
  const inputs = {};
  String(text || '').split(';').forEach((pair) => {
    const at = pair.indexOf('=');
    if (at <= 0) return;
    const name = inputName(pair.slice(0, at));
    const value = pair.slice(at + 1).trim();
    if (name && value) inputs[name] = value.slice(0, 500);
  });
  return inputs;
}

// Natural answers to the one waiting question ("Call Sam Rivera?"). Only a
// short answer made of these words and nothing else counts: "yes", "go
// ahead", "yeah, do it", "no", "definitely not", "yes, wait". A no wins over
// a yes in the same breath. Anything else ("I am not sure", "are you sure?",
// "is that the right file?") is no answer, and a question mark never is one.
const NO_WORDS = ['no', 'nope', 'nah', 'not', 'wait', 'hold on', 'hang on', 'stop', 'cancel', "don't", 'dont', 'do not', 'never mind', 'nevermind', 'not now', 'not yet', 'no thanks'];
const YES_WORDS = [
  'yes', 'yeah', 'yea', 'yep', 'yup', 'sure', 'ok', 'okay', 'alright', 'all right', 'correct', 'confirm', 'confirmed',
  'absolutely', 'definitely', 'of course', 'please do', 'do it', 'go ahead', 'go for it', 'go on', 'proceed', 'right',
  "that's right", 'affirmative', 'call him', 'call her', 'call them', 'send it', 'buy it', 'pay it', 'delete it', 'post it',
];
// Words that change nothing: "yes please", "ok, thanks", "sure, go ahead then".
const FILLER_WORDS = ['please', 'thanks', 'thank you', 'then', 'just', 'and', 'it', 'now', 'anton'];
const phrases = (words) => words.slice().sort((a, b) => b.length - a.length).map((w) => w.replace(/ /g, '\\s+')).join('|');
const ANSWER_WORD = new RegExp(`^(?:(${phrases(NO_WORDS)})|(${phrases(YES_WORDS)})|(?:${phrases(FILLER_WORDS)}))(?=\\s|$)\\s*`, 'i');

/**
 * The person's answer to a waiting confirmation: true for a whole, short yes
 * ("yeah", "do it", "go ahead", "call him"), false for a no ("no", "wait",
 * "definitely not"), null for anything else (it stays waiting).
 */
export function confirmAnswer(utterance) {
  const said = String(utterance || '').trim();
  if (!said || said.length > 60 || said.includes('?')) return null;
  let rest = said.toLowerCase().replace(/[\u2019]/g, "'").replace(/[.,!;:]+/g, ' ').replace(/\s+/g, ' ').trim();
  let no = false;
  let yes = false;
  while (rest) {
    const m = ANSWER_WORD.exec(rest);
    if (!m) return null;
    if (m[1]) no = true;
    if (m[2]) yes = true;
    rest = rest.slice(m[0].length);
  }
  if (no) return false;
  return yes ? true : null;
}

// Sounds the transcription marks rather than words ("[tongue click]", "(noise)",
// "*cough*", a cut-off "[tongue click").
const NON_SPEECH = /\[[^\]]*(?:\]|$)|\([^)]*(?:\)|$)|\*[^*]*(?:\*|$)|<[^>]*(?:>|$)/g;
// Words that answer nothing on their own: fillers, yes and no, and vague
// pointers ("window", "that one", "there") with nothing to point at.
const EMPTY_WORDS = new Set([
  'um', 'uh', 'uhm', 'umm', 'hmm', 'hm', 'mm', 'mhm', 'ah', 'oh', 'er', 'erm', 'eh',
  'yes', 'yeah', 'yea', 'yep', 'yup', 'sure', 'ok', 'okay', 'right', 'no', 'nope', 'nah', 'not',
  'but', 'and', 'so', 'or', 'well', 'like', 'just', 'maybe', 'then', 'now', 'please', 'thanks', 'anton',
  'the', 'a', 'an', 'it', 'this', 'that', 'these', 'those', 'here', 'there', 'one', 'thing', 'stuff',
  'window', 'screen', 'app', 'page', 'i', 'you', 'is', 'it\'s', 'its',
  // Asking for a moment: the question keeps waiting.
  'wait', 'hold', 'hang', 'on', 'yet', 'sec', 'second', 'moment', 'minute', 'let', 'me', 'see', 'think',
]);
export const MIN_HELP_CHARS = 4;
const bare = (text) => String(text || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

/**
 * The person's help for a stuck task, as words worth adding to its objective,
 * or '' when it isn't help. Help carries content: two words that say
 * something, or one that names something in the window (`names`, its
 * controls: "acme_daily_stats"). Never noise the transcription marked,
 * fillers, a yes or a no, or a vague word alone ("Yeah", "window", "No, but").
 */
export function helpAnswer(utterance, { names = [] } = {}) {
  if (forOperator(utterance)) return '';
  const words = String(utterance || '').replace(NON_SPEECH, ' ').replace(/\s+/g, ' ').trim();
  const content = words.toLowerCase().split(/[^\p{L}\p{N}'_-]+/u).filter((w) => w && !EMPTY_WORDS.has(w));
  if (!content.length || content.join('').length < MIN_HELP_CHARS) return '';
  if (content.length === 1) {
    const one = bare(content[0]);
    const named = one.length >= 3 && names.some((name) => bare(name).includes(one));
    if (!named) return '';
  }
  return words.slice(0, 500);
}

/** What was said as a value to type: its words, without the sounds the transcription marked; '' for none. */
export function spokenValue(utterance) {
  const words = String(utterance || '').replace(NON_SPEECH, ' ').replace(/\s+/g, ' ').trim().replace(/^(?:it'?s|it is|that'?s|the \w+ is)\s+/i, '').replace(/[.!]+$/, '');
  return /[\p{L}\p{N}]/u.test(words) ? words.slice(0, 500) : '';
}

// A plain no to "can you point me to it?", and nothing more. Not "wait", "hold on" or
// "not yet": those keep the question waiting.
const PLAIN_NO = /^(?:no|nope|nah|no thanks|no thank you|stop|cancel|never ?mind)[\s.!]*$/i;
/** Whether what was said is a plain no to the question: it ends the wait. */
export const saysNo = (utterance) => PLAIN_NO.test(String(utterance || '').replace(NON_SPEECH, ' ').replace(/[,]/g, ' ').replace(/\s+/g, ' ').trim());

/* The owner's 04:52 call: "Did you send it" got GPT-Live's own "Yep." while nothing was sent, and "no, you didn't" became
   a computer goal of its own. A question about what was done, and a correction of what was said about it, are
   answered from what was actually done; neither is ever a request. */
const DONE_LEAD = String.raw`^\W*(?:(?:so|and|wait|hey|okay|ok|um+|uh+|well|but)[\s,.!]+)*`;
const ASKS_DONE = new RegExp(`${DONE_LEAD}(?:(?:did|have|has)\\s+(?:you|it|that|this)\\s+(?:already\\s+|actually\\s+|really\\s+|just\\s+)?(?:send|sent|do|done|finish(?:ed)?|type|typed|go|gone|work|worked|press|pressed|submit|submitted|post|posted|get\\s+sent|go\\s+through|went\\s+through)|(?:is|was)\\s+(?:it|that|this)\\s+(?:already\\s+|actually\\s+|really\\s+)?(?:done|sent|finished|typed|posted|submitted)|are\\s+you\\s+done|what\\s+did\\s+you\\s+(?:do|send|type))\\b`, 'i');
/** Whether the words ask what was done ("did you send it?", "is it done?"): a status question, never a request. */
export const asksWhatWasDone = (said) => ASKS_DONE.test(String(said || '').replace(NON_SPEECH, ' ').replace(/[\u2019]/g, "'").trim());
const CONTRADICTS = /^(?:you\s+(?:didn'?t|did\s+not|haven'?t|have\s+not|never)(?:\s+(?:send|sent|do|done|type|typed|press|pressed|post|posted|go|finish|finished|it|that|anything))*|it\s+(?:didn'?t|did\s+not|hasn'?t|has\s+not)(?:\s+(?:been|get|gotten))?\s+(?:send|sent|go|gone|work|worked|done|typed|posted|through)|that'?s\s+(?:wrong|not\s+(?:right|true|what\s+happened))|(?:that\s+)?(?:wasn'?t|isn'?t)\s+done|(?:that'?s\s+)?wrong)(?:\s+(?:it|that|this|yet|at\s+all))*$/i;
// "It's not sent" is no correction of what was said: it asks for the send (computerTasks' RUN_WORDS).
const BARE_NO_PART = /^(?:no|nope|nah|wait|but|um+|uh+|hmm+|mm+|what)$/i;
/** Whether the words only contradict what was said about the work ("no, you didn't", "that's wrong"): a correction,
 * answered with what was actually done; never a goal. Anything asked with it ("…send it now") makes it a request. */
export function contradictsDone(said) {
  const parts = String(said || '').replace(NON_SPEECH, ' ').replace(/[\u2019]/g, "'").split(/[.!?;,]+/).map((p) => p.trim()).filter(Boolean)
    .map((p) => p.replace(/^(?:(?:no|nope|nah|wait|but|um+|uh+|mm+)\s+)+/i, '').trim()).filter((p) => p && !BARE_NO_PART.test(p));
  return parts.length === 1 && CONTRADICTS.test(parts[0]);
}

// A question back, or not knowing: for the operator to answer, never help for the task. The transcript
// often drops the "?", so a line that opens with a question word is one too ("What's in the Finder sidebar").
const NOT_HELP = /\?|^\W*(?:what|what's|whats|which|who|why|when|how(?!\s+about\b))\b|\b(?:i\s+don'?t\s+know|no\s+idea|not\s+sure|i'?m\s+not\s+sure|dunno)\b/i;
/** Whether what was said asks something or says they don't know: the operator's to answer. */
export const forOperator = (utterance) => NOT_HELP.test(String(utterance || ''));

// "Go to the web browser", "switch to Chrome", "now in Slack", "open the browser instead":
// the person moves the task to another app (ENG-5770 owner retest).
// A polite lead ("hey, can you open Slack") is still the request (the owner's 15:25 call: GPT-Live said "On it" and
// handed nothing over, and nothing here took it either).
const GO_TO_APP = /^(?:(?:no|ok(?:ay)?|now|actually|and|then|so|please|hey|hi|can\s+you|could\s+you|would\s+you|will\s+you|can\s+we)[,\s]+)*(?:(?:go|switch|move|head|jump|come|get)\s+(?:over\s+|back\s+)*(?:to|into)|(?:back\s+)?to|open(?:\s+up)?|bring\s+up|use|try|(?:do\s+it\s+)?(?:in|on))\s+(?:the\s+|my\s+)?(.+?)(?:\s+(?:app|application|window))?(?:\s+(?:instead|now|please|then))*[.!]*$/i;
export const BROWSER_WORDS = /^(?:web\s+|internet\s+)?browser$|^(?:the\s+)?(?:web|internet)$/i;
// Places inside an app, never an app to go to ("go to settings" in Chrome is its settings).
const IN_APP_PLACES = new Set(['settings', 'preferences', 'home', 'search', 'help', 'top', 'bottom', 'start', 'end', 'next', 'previous', 'back', 'tab', 'page', 'form', 'field', 'menu', 'sidebar', 'inbox', 'folder', 'file', 'channel', 'chat', 'message', 'email', 'link', 'button']);

// "Open the Terminal app", "the Slack app": an app named as one, anywhere in what was said.
const NAMED_APP = /\b(?:the|my)\s+([\p{L}\p{N}][\p{L}\p{N}.+-]*(?:\s+[\p{L}\p{N}][\p{L}\p{N}.+-]*){0,2}?)\s+(?:app|application)\b/iu;
// "…, my terminal": what they call theirs, at the end of a clause.
const MY_THING = /\bmy\s+([\p{L}\p{N}][\p{L}\p{N}.+-]*(?:\s+[\p{L}\p{N}][\p{L}\p{N}.+-]*)?)$/iu;
// "… on my computer": where, not which.
const ON_THIS_COMPUTER = /\s+(?:on|in)\s+(?:my|this|the)\s+(?:computer|mac|pc|laptop|desktop|screen)\b.*$/i;
// "Not in Chrome", "don't use Safari": an app they turn away from, never one to go to.
const NEGATED = /^(?:no\s+)?(?:not|never|don'?t|do\s+not)\b|\bnot\s+(?:in|on|to|into|with|from|the)\b/i;
// Words after "my" that are no app.
const NOT_APPS = new Set(['computer', 'mac', 'pc', 'laptop', 'desktop', 'screen', 'phone', 'info', 'information', 'details', 'name', 'address', 'number', 'account', 'password', 'card', 'work', 'stuff', 'things', 'files', 'documents', 'downloads', 'photos', 'own']);

/**
 * The apps the person tells a task to move to, in the order said:
 * {browser: true} for "the browser", {name} for an app named (resolved by the
 * caller, which checks it is one). "Go to / switch to / open / in X", "the X
 * app", "my X"; never one they turn away from ("not in Chrome"). [] for none.
 */
export function appsAsked(utterance) {
  const said = String(utterance || '').replace(NON_SPEECH, ' ').replace(/\s+/g, ' ').trim();
  if (!said || said.length > 200 || said.includes('?')) return [];
  const out = [];
  const add = (raw) => {
    const target = String(raw || '').replace(/[.,!]+$/, '').replace(/^(?:the|my)\s+/i, '').trim();
    if (!target) return;
    if (BROWSER_WORDS.test(target)) {
      if (!out.some((a) => a.browser)) out.push({ browser: true });
      return;
    }
    // "my Chrome tabs", "the Slack window": the app whose tabs or window they mean.
    const words = target.split(/\s+/);
    if (words.length > 1 && /^(?:tabs?|windows?)$/i.test(words.at(-1))) words.pop();
    const last = words.at(-1).toLowerCase();
    if (words.length > 3 || IN_APP_PLACES.has(last) || NOT_APPS.has(last)) return;
    const name = words.join(' ');
    if (!out.some((a) => a.name?.toLowerCase() === name.toLowerCase())) out.push({ name });
  };
  for (const clause of said.split(/[,;.!]+|\s+but\s+/i)) {
    const words = clause.trim().replace(ON_THIS_COMPUTER, '').trim();
    if (!words || NEGATED.test(words)) continue;
    add(GO_TO_APP.exec(words)?.[1]);
    add(NAMED_APP.exec(words)?.[1]);
    add(MY_THING.exec(words)?.[1]);
  }
  return out;
}

/** The first app the person tells a task to move to, or null (appsAsked). */
export function appAsked(utterance) {
  return appsAsked(utterance)[0] || null;
}

// Giving up when asked for help ("stop", "never mind").
const GIVE_UP = /^(?:no,?\s+)?(?:stop|cancel|never ?mind|forget (?:it|about it)|leave it)\b/i;

// "Stop", "cancel that", "never mind", "no, stop it", in a few languages: the whole of the last sentence, never
// "stop the timer" (a goal). The transcript may run lines together ("fill the form. Stop."): the last one counts.
const STOP_WORDS = String.raw`(?:stop|cancel|never ?mind|forget (?:it|about it)|leave it|that'?s enough|enough|para|párale|detente|alto|cancela|basta|déjalo|arrête|arrêtez|annule|laisse tomber|stopp|halt|hör auf|abbrechen|fermati|ferma|annulla|pare|cancele|deixa|やめて|止めて|止め|やめ|ストップ|キャンセル|멈춰|그만|취소|停|停止|别做了|取消|算了)`;
// A stop said twice ("para, para ya", "stop stop") is one stop; so is a Japanese one after ちょっと.
const STOP_TAIL = String.raw`(?:it|that|this|now|there|please|everything|the task|ya|já|jetzt|tout)`;
const STOP_LINE = new RegExp(String.raw`^(?:(?:no|nope|okay|ok|wait|hey|please|actually|oh|ahora|non|nein|nee)[,\s]+|(?:ちょっと|ちょ|ねえ)[,\s、]*)*${STOP_WORDS}(?:[,\s]+(?:${STOP_WORDS}|${STOP_TAIL}))*$`, 'iu');
/** Whether the last sentence said is a plain stop: a running task ends on it, whatever it is doing. */
export function saysStop(utterance) {
  const sentences = String(utterance || '').replace(NON_SPEECH, ' ').split(/[.!?。！？]+/u).map((x) => x.replace(/[\s,、，]+/gu, ' ').trim()).filter(Boolean);
  return sentences.length > 0 && STOP_LINE.test(sentences.at(-1));
}

// The longest line that is taken as a move on its own.
export const MOVE_SAID_MAX = 60;

/** Whether a task is still going, so what the person says may be about it. */
export const isActive = (task) => !!task && !FINISHED.has(task.get().status);

/**
 * Routes one final utterance segment for `task`. `recent` is the last few
 * utterances before it. Resolves {tool, p} (tool null when nothing cleared
 * the threshold). A rewrite is applied when it comes back, without holding
 * this up; `rewritten` resolves when it has.
 */
export async function routeIntent({ utterance, recent = [], task }, { decide, endCall = null, log = null, findApp = null, apps = null, back = null }) {
  const said = String(utterance || '').trim();
  if (!said || !isActive(task)) return { tool: null };
  // The server's verdict moves a task (switch_to); with none (an older server, nothing clear, no answer),
  // "go to the web browser", "no, not in Chrome, my terminal" said on its own still does. Only a short
  // line: a longer one is an amendment, which moves the task once it is folded in (applyIntent).
  const moveSaid = () => (said.length <= MOVE_SAID_MAX ? moveToApp(task, said, { findApp, log }) : null);
  // The running apps, read once for this utterance: the router's `apps`.
  const running = apps ? await Promise.resolve(apps()).catch(() => []) : [];
  if (task.get().status === 'waiting_help') {
    // Stuck, it asked where to go: the answer joins the objective as said, and it goes on.
    // "Stop", or a plain "no" to "can you point me to it?": the wait ends, and the task with it.
    if (GIVE_UP.test(said) || saysNo(said)) {
      task.stop(saysNo(said) ? 'Stopped: you said no.' : undefined, { heard: true });
      return { tool: 'stop_task', p: 1, rewritten: null };
    }
    // A question back or "I don't know": the operator answers it (it hears them too); the question keeps waiting.
    if (forOperator(said)) {
      log?.({ intent: 'help_question', local: true });
      return { tool: null, operator: true };
    }
    // Only help with content: noise, a filler, a yes, or a vague word alone leaves the question waiting.
    // A value it asked for ("What is the company?") is any words: "Acme".
    const help = task.wants?.() ? spokenValue(said) : helpAnswer(said, { names: task.seen?.() || [] });
    if (!help) {
      log?.({ intent: 'help_ignored', local: true });
      return { tool: null };
    }
    // A change of goal, a stop or a move said while it waits is that, never help (ENG-5770 overnight: amendments
    // joined the objective as "the person's help"). The router decides, unless a value was asked for.
    if (!task.wants?.()) {
      const verdict = await intentOf(said, recent, task, { decide, running, log });
      if (verdict && TAKES_OVER_HELP.has(verdict.name)) return applyIntent(verdict, said, task, { decide, endCall, log, findApp, back });
      if (!isActive(task) || task.get().status !== 'waiting_help') return { tool: null };
      const moved = verdict ? null : await moveSaid();
      if (moved) return moved;
    }
    // The objective said again is no answer: it is never joined to itself.
    if (!task.answerHelp(help, { heard: true })) {
      log?.({ intent: 'help_ignored', local: true });
      return { tool: null };
    }
    log?.({ intent: 'help_answer', local: true });
    return { tool: 'append_to_objective', p: 1, rewritten: null };
  }
  if (task.get().status === 'waiting_confirm') {
    // The one waiting question takes a plain yes or no, at once.
    const yes = confirmAnswer(said);
    if (yes !== null) {
      log?.({ intent: 'confirm', yes, local: true });
      task.confirm(yes, '', { heard: true });
      return { tool: 'confirm', p: 1, rewritten: null };
    }
  }
  const call = await intentOf(said, recent, task, { decide, running, log });
  if (!call) return (await moveSaid()) || { tool: null };
  return applyIntent(call, said, task, { decide, endCall, log, findApp, back });
}

// Verdicts that take over from help while a task waits on the person.
const TAKES_OVER_HELP = new Set(['new_objective', 'update_objective', 'stop_task', 'switch_to', 'end_call']);

/* The intent router's one verdict on an utterance (POST /decide, voice_intent): its call, or null. */
async function intentOf(said, recent, task, { decide, running = [], log }) {
  // As voice_tools.intent_state shapes it; `apps` (running, front first) offers switch_to (cowork-server #1449).
  const state = {
    utterance: said.slice(0, 500),
    recent_utterances: recent.slice(-RECENT_UTTERANCES).map((u) => String(u).slice(0, 500)),
    task: JSON.stringify(compactState(task.get())).slice(0, 8000),
    ...(running?.length ? { apps: running.slice(0, 40) } : {}),
  };
  let answer;
  try {
    answer = await decide({ state, purpose: 'voice_intent' });
  } catch {
    return null;
  }
  const call = answer?.tool_calls?.[0];
  log?.({ intent: call?.name || 'none', p: call?.p, ms: answer?.ms, model: answer?.model });
  return call || null;
}

/* What a verdict does to the task. Resolves {tool, p, rewritten}. */
async function applyIntent(call, said, task, { decide, endCall, log, findApp, back }) {
  const args = call.arguments || {};
  let rewritten = null;
  switch (call.name) {
    case 'append_to_objective': {
      const more = beyondObjective(args.text, task.get().objective.text);
      if (more) task.setObjective({ text: more, append: true, heard: true });
      // An amendment naming another app moves the task there before its next step.
      if (more) rewritten = moveToApp(task, more, { findApp, log }).then(Boolean);
      break;
    }
    case 'update_objective':
    case 'new_objective': {
      const before = task.get().objective;
      // Free text the decisions model can't pick: the router's LLM fills it
      // (threshold 0, so its one tool is always called).
      rewritten = decide({
        tools: [REWRITE_TOOL],
        threshold: 0,
        purpose: 'objective_rewrite',
        state: {
          instruction: call.name === 'new_objective'
            ? 'The person wants this done instead. Write the new objective and the text it must type.'
            : 'Rewrite the objective with the person\'s change. Keep what they did not change.',
          objective: before.text,
          inputs: before.inputs,
          utterance: said,
        },
      }).then(async (r) => {
        const set = r?.tool_calls?.find((c) => c.name === 'set_objective');
        if (!set || !isActive(task)) return false;
        const text = String(set.arguments.text || args.text || '').trim();
        if (!text) return false;
        task.setObjective({ text, inputs: parseInputs(set.arguments.inputs), heard: true, reread: true });
        // The new objective names another app ("Open the Terminal app."): the task moves there before its next step.
        await moveToApp(task, text, { findApp, log });
        return true;
      }).catch(() => false);
      break;
    }
    case 'stop_task':
      task.stop(undefined, { heard: true });
      break;
    case 'switch_to': {
      // "Go back to what I had before" (back): main's focus history; else the app they named.
      let name = '';
      if (args.back === true || args.back === 'yes') name = String((await Promise.resolve(back?.()).catch(() => null))?.name || '');
      else if (findApp && String(args.app || '').trim()) name = String((await Promise.resolve(findApp(BROWSER_WORDS.test(String(args.app).trim()) ? { browser: true } : { name: String(args.app).trim() })).catch(() => null))?.name || '');
      if (!switchTask(task, name)) return { tool: null };
      break;
    }
    case 'confirm':
      // Not a plain yes or no (confirmAnswer above): the question stays.
      break;
    case 'end_call':
      endCall?.();
      break;
    default:
  }
  return { tool: call.name, p: call.p, rewritten };
}

/**
 * Moves a running task to the app the person named ("go to the web
 * browser"): `findApp(asked)` resolves it ({name} or null: "the browser" is
 * the one in front or the default one). Resolves the routing, or null when
 * they named no app this computer has, or the one it is in.
 */
export async function moveToApp(task, utterance, { findApp = null, log = null } = {}) {
  if (!findApp) return null;
  for (const asked of appsAsked(utterance)) {
    const found = await Promise.resolve(findApp(asked)).catch(() => null);
    const name = String(found?.name || '').trim();
    if (!isActive(task)) return null;
    // The app it is in already, or none: the next one said, if any.
    if (!name || name.toLowerCase() === String(task.get().objective.app || '').toLowerCase()) continue;
    log?.({ intent: 'move_app', local: true });
    switchTask(task, name);
    return { tool: 'update_objective', p: 1, rewritten: null, app: name };
  }
  return null;
}

/**
 * The one way a task moves to an app (the server's switch_to, "go back", and
 * an app said or folded into the objective): the executor brings it to the
 * front at its next step, never in the middle of one. Waiting on the person,
 * a move is their answer, and it goes on there. Whether it moved (or, in the
 * app already, went on).
 */
export function switchTask(task, name) {
  const app = String(name || '').trim();
  if (!app || !isActive(task)) return false;
  const here = app.toLowerCase() === String(task.get().objective.app || '').toLowerCase();
  if (!here) task.setObjective({ text: '', app, heard: true });
  else if (task.get().status === 'waiting_help') task.answerHelp?.(`Go on in ${app}.`, { heard: true });
  else task.update({ heard: true });
  return true;
}
