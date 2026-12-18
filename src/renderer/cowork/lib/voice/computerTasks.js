// The voice call's computer task (ENG-5770): one at a time, held here with
// its narrator, so the operator's tools (operate_computer, call_contact), the
// intent router and the call all reach the same TaskState.
//
// operate_computer starts the executor and answers at once ("Started: ..."):
// the narrator says how it goes, and what the person says next goes through
// the intent router. A new operate_computer while one runs takes its place.

import { compactState, createTaskState } from './taskState';
import { runComputerTask } from './computerNav';
import { isActive, routeIntent } from './intent';
import { createNarrator } from './narrator';

/**
 * `nav`, `decide`, `openApp`: as runComputerTask takes them. `tell(content)`
 * appends GPT-Live instructions, `personSpeaking()` says whether the person
 * talks now, `endCall()` hangs up. `askBefore()`: the "Ask before" switches
 * now (computerAskPrefs.js). `record`: dev only.
 */
export function createComputerTasks({ nav, decide, openApp, tell, personSpeaking, endCall, askBefore = undefined, record = null, log = null }) {
  let task = null;
  let narrator = null;
  let unsubscribe = null;
  const recent = [];

  const release = () => {
    unsubscribe?.();
    narrator?.stop();
    unsubscribe = null;
    narrator = null;
  };

  function start({ goal, app = '', inputs = {} }) {
    const text = String(goal || '').trim();
    if (!text) return 'Say what to do on the computer.';
    if (task && isActive(task)) task.stop('Replaced by a new request.');
    release();
    const values = {};
    Object.entries(inputs && typeof inputs === 'object' ? inputs : {}).forEach(([k, v]) => {
      if (typeof v === 'string' || typeof v === 'number') values[k] = String(v);
    });
    const current = createTaskState({ text, inputs: values, app });
    task = current;
    narrator = createNarrator({ send: (content) => tell(content), personSpeaking });
    const seen = narrator;
    unsubscribe = current.subscribe((state, before) => seen.observe(state, before));
    seen.observe(current.get(), null);
    void runComputerTask(current, { nav, decide, openApp, record, log, ...(askBefore ? { askBefore } : {}) })
      .catch((err) => current.finish('failed', `It stopped on an error (${err?.message || err}).`));
    return `Started on the computer: ${text}. Don't describe the steps; updates come as the task goes, and it may ask the person to confirm before anything is sent or called.`;
  }

  return {
    /**
     * operate_computer: the answer to the confirmation that waits, or a new
     * task. A `confirmed` given at the start confirms nothing: the risky
     * click itself asks, once (computerNav.js).
     */
    operate({ goal, app, inputs, confirmed }) {
      if (confirmed === true && task?.get().status === 'waiting_confirm') {
        task.confirm(true);
        return 'Confirmed: going ahead.';
      }
      return start({ goal, app, inputs });
    },
    /** call_contact, kept for the operator's tool: the executor starts the call. */
    callContact({ app = 'zoom', name, confirmed }) {
      const who = String(name || '').trim();
      if (!who) return 'Say who to call.';
      const appName = String(app || 'zoom').toLowerCase() === 'zoom' ? 'zoom.us' : String(app);
      return this.operate({ goal: `start a Zoom video call with ${who}`, app: appName, inputs: { contact: who }, confirmed });
    },
    /** One final segment of what the person said: routed only while a task runs. */
    heard(utterance) {
      const said = String(utterance || '').trim();
      if (!said) return Promise.resolve({ tool: null });
      const before = recent.slice();
      recent.push(said);
      if (recent.length > 8) recent.shift();
      if (!isActive(task)) return Promise.resolve({ tool: null });
      return routeIntent({ utterance: said, recent: before, task }, { decide, endCall, log });
    },
    /** The running task, compact, for the operator's request (task_state), or null. */
    state: () => (isActive(task) ? compactState(task.get()) : null),
    current: () => task,
    /** The call ended: the task stops with it. */
    end() {
      if (task && isActive(task)) task.stop('The call ended.');
      release();
    },
  };
}
