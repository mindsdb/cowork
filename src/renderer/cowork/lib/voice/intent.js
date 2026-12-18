// What the person meant, for a running computer task (ENG-5770,
// ARCHITECTURE.md section 4). Each final segment of what they said goes to
// POST /decide with the intent tools, beside everything else the call does
// (GPT-Live still hears it and the operator still gets its delegations):
//
//   answer_question  nothing to do: GPT-Live has the task's state and answers
//   append_to_objective {text}   added to the objective as is, no model
//   update_objective / new_objective {text}   a quick rewrite of the objective
//                    (the router's free-text fill), applied when it comes
//                    back: the executor takes it at its next step
//   stop_task        stops the task
//   confirm {yes}    answers a waiting confirmation
//   end_call         hangs up
//   (none)           chit-chat, which GPT-Live handles
//
// No call back (nothing cleared the router's threshold) means the operator
// path decides, as before. Only a task that is still going is routed: with
// none, the operator starts one (operate_computer).

import { FINISHED, compactState } from './taskState';

export const RECENT_UTTERANCES = 4;

const fn = (name, description, properties = {}) => ({
  type: 'function',
  function: { name, description, parameters: { type: 'object', properties, required: Object.keys(properties), additionalProperties: false } },
});

// The same as cowork-server's voice_tools.INTENT_TOOLS; the router adds its
// own "none" (chit-chat, which GPT-Live answers itself).
export const INTENT_TOOLS = [
  fn('answer_question', 'The person asks about the task or what is happening (how it is going, what you are doing, what you found); nothing about the task changes.'),
  fn('append_to_objective', 'The person adds a detail to what the running task is doing without changing its aim: an extra thing to include, a preference, a detail it needs.', { text: { type: 'string', description: "The detail to add, in the person's words." } }),
  fn('update_objective', 'The person changes what the running task should achieve: a different person, app, date, place or result than they asked for before.'),
  fn('new_objective', 'The person asks for something to be done on the computer that no running task is doing: open, find, start, write or set up something in an app.', { text: { type: 'string', description: "What to achieve, in the person's words." } }),
  fn('stop_task', 'The person wants the running task stopped, cancelled or left alone.'),
  fn('confirm', "The task is waiting for the person to confirm a step, and they answer it: yes, go ahead, or no, don't.", { yes: { type: 'boolean', description: 'Whether they said yes, go ahead.' } }),
  fn('end_call', "The person wants to end the call or stop listening: goodbye, that's all, stop listening."),
];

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
  // As voice_tools.intent_state shapes it.
  const state = {
    utterance: said.slice(0, 500),
    recent_utterances: recent.slice(-RECENT_UTTERANCES).map((u) => String(u).slice(0, 500)),
    task: JSON.stringify(compactState(task.get())).slice(0, 4000),
  };
  let answer;
  try {
    answer = await decide({ tools: INTENT_TOOLS, state, purpose: 'intent' });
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
      if (String(args.text || '').trim()) task.setObjective({ text: args.text, append: true });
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
        task.setObjective({ text, inputs: parseInputs(set.arguments.inputs) });
        return true;
      }).catch(() => false);
      break;
    }
    case 'stop_task':
      task.stop();
      break;
    case 'confirm':
      task.confirm(args.yes === true);
      break;
    case 'end_call':
      endCall?.();
      break;
    default:
  }
  return { tool: call.name, p: call.p, rewritten };
}
