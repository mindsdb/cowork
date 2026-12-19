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

import { FINISHED, compactState } from './taskState';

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
    const name = pair.slice(0, at).trim().replace(/[^\w-]/g, '_').slice(0, 40);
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
// "*cough*", a cut-off "[tongue click"), and fillers that answer nothing.
const NON_SPEECH = /\[[^\]]*(?:\]|$)|\([^)]*(?:\)|$)|\*[^*]*(?:\*|$)|<[^>]*(?:>|$)/g;
const FILLERS = new Set(['um', 'uh', 'uhm', 'umm', 'hmm', 'hm', 'mm', 'mhm', 'ah', 'oh', 'er', 'erm', 'eh']);
export const MIN_HELP_CHARS = 4;

/**
 * The person's help for a stuck task, as words worth adding to its objective,
 * or '' when it isn't help: noise the transcription marked ("[tongue click]"),
 * fillers ("um"), or too little to be an answer.
 */
export function helpAnswer(utterance) {
  const words = String(utterance || '').replace(NON_SPEECH, ' ').replace(/\s+/g, ' ').trim();
  const real = words.toLowerCase().split(/[^\p{L}\p{N}']+/u).filter((w) => w && !FILLERS.has(w));
  if (!real.length || real.join('').length < MIN_HELP_CHARS) return '';
  return words.slice(0, 500);
}

// Giving up when asked for help ("stop", "never mind").
const GIVE_UP = /^(?:no,?\s+)?(?:stop|cancel|never ?mind|forget (?:it|about it)|leave it)\b/i;

/** Whether a task is still going, so what the person says may be about it. */
export const isActive = (task) => !!task && !FINISHED.has(task.get().status);

/**
 * Routes one final utterance segment for `task`. `recent` is the last few
 * utterances before it. Resolves {tool, p} (tool null when nothing cleared
 * the threshold). A rewrite is applied when it comes back, without holding
 * this up; `rewritten` resolves when it has.
 */
export async function routeIntent({ utterance, recent = [], task }, { decide, endCall = null, log = null }) {
  const said = String(utterance || '').trim();
  if (!said || !isActive(task)) return { tool: null };
  if (task.get().status === 'waiting_help') {
    // Stuck, it asked where to go: the answer joins the objective as said, and it goes on.
    if (GIVE_UP.test(said)) {
      task.stop(undefined, { heard: true });
      return { tool: 'stop_task', p: 1, rewritten: null };
    }
    // Only real words for it: noise or a filler leaves the question waiting.
    const help = helpAnswer(said);
    if (!help) {
      log?.({ intent: 'help_ignored', local: true });
      return { tool: null };
    }
    log?.({ intent: 'help_answer', local: true });
    task.setObjective({ text: `(The person's help: ${help})`, append: true, heard: true });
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
  // As voice_tools.intent_state shapes it.
  const state = {
    utterance: said.slice(0, 500),
    recent_utterances: recent.slice(-RECENT_UTTERANCES).map((u) => String(u).slice(0, 500)),
    task: JSON.stringify(compactState(task.get())).slice(0, 8000),
  };
  let answer;
  try {
    answer = await decide({ state, purpose: 'voice_intent' });
  } catch {
    return { tool: null };
  }
  const call = answer?.tool_calls?.[0];
  log?.({ intent: call?.name || 'none', p: call?.p, ms: answer?.ms, model: answer?.model });
  if (!call) return { tool: null };
  const args = call.arguments || {};
  let rewritten = null;
  switch (call.name) {
    case 'append_to_objective':
      if (String(args.text || '').trim()) task.setObjective({ text: args.text, append: true, heard: true });
      break;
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
      }).then((r) => {
        const set = r?.tool_calls?.find((c) => c.name === 'set_objective');
        if (!set || !isActive(task)) return false;
        const text = String(set.arguments.text || args.text || '').trim();
        if (!text) return false;
        task.setObjective({ text, inputs: parseInputs(set.arguments.inputs), heard: true });
        return true;
      }).catch(() => false);
      break;
    }
    case 'stop_task':
      task.stop(undefined, { heard: true });
      break;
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
