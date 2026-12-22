/**
 * Step-by-step mode in a call (ENG-5770), behind COWORK_VOICE_STEP_MODE (off unless set). One instruction the
 * person says goes to the server's macro picker (POST /voice/step) with the call's step memory and what is on
 * screen, and the macro it picks runs here (stepMacros.runStep) through main's computer code: plan_given to see,
 * run_actions to act in front of the person, widget_op for our widgets. A pick of `anton` (more than one step), or
 * no answer from the server, hands the turn back to today's path (null).
 */
import { createStepMemory, runStep, screenFromGiven } from './stepMacros.js';

/**
 * deps: {nav(op, args), step(body) -> pick | {unavailable}, os: 'mac' | 'win', callSince() -> number, log?}; the live
 * eval also passes newMemory() (a call's memory, primed with its start) and observe(result) (the step's record).
 * Returns stepTurn(text, app) -> Promise<string | null>: the line for the voice to say, or null for today's path.
 */
export function createStepTurns({ nav, step, os = 'mac', callSince = () => 0, log = null, newMemory = createStepMemory, observe = null }) {
  let memory = newMemory();
  let since = null;
  const see = async (app = '') => screenFromGiven(await Promise.resolve(nav('plan_given', { app })).catch(() => null));
  return async function stepTurn(text, app = '') {
    // One memory per call.
    const call = callSince();
    if (call !== since) { memory = newMemory(); since = call; }
    const view = await Promise.resolve(nav('plan_given', { app })).catch(() => null);
    if (!view?.given) return null;
    const pick = await Promise.resolve(step(memory.request(String(text || '').slice(0, 1000), screenFromGiven(view)))).catch(() => null);
    if (!pick || pick.unavailable || pick.error || !pick.macro || pick.macro === 'anton') {
      log?.({ intent: 'step_mode', handed: true, macro: pick?.macro ?? null });
      return null;
    }
    const goalId = `step-${Date.now().toString(36)}`;
    const res = await runStep(pick, {
      memory, os,
      see: () => see(''),
      // Every step in front of the person (run_actions' visible lane), never in the background.
      act: (actions) => Promise.resolve(nav('run_actions', { actions, goal_id: goalId })).catch(() => ({ results: [], error: "The step didn't run." })),
      widget: (_op, args) => Promise.resolve(nav('widget_op', args)).catch(() => ({ handled: false })),
      stop: () => Promise.resolve(nav('stop_actions', {})).catch(() => null),
      // A send is asked once, out loud: main holds that question for the Send control, and the spoken yes is its
      // approval (no second pill). Typed and other paths keep main's pill.
      voiceAsk: (target) => Promise.resolve(nav('voice_ask', { target })).catch(() => null),
      permit: () => Promise.resolve(nav('confirm_spoken', {})).catch(() => null),
    }).catch(() => null);
    if (!res) return null;
    observe?.(res);
    log?.({ intent: 'step_mode', macro: res.record?.macro ?? pick.macro, ok: Boolean(res.ok), asks: Boolean(res.asks) });
    if (!res.line) return 'Nothing to do yet. Say nothing, or a few words at most.';
    return res.asks ? `Ask exactly this: ${res.line}` : `${res.line} Say that in a few words.`;
  };
}
