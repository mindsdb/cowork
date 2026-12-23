/**
 * Step-by-step mode in a call (ENG-5770), behind COWORK_VOICE_STEP_MODE (off unless set). One instruction the
 * person says goes to the server's macro picker (POST /voice/step) with the call's step memory and what is on
 * screen, and the macro it picks runs here (stepMacros.runStep) through main's computer code: plan_given to see,
 * run_actions to act in front of the person, widget_op for our widgets. A pick of `anton` (more than one step), or
 * no answer from the server, hands the turn back to today's path (null).
 */
import { actionableElements, createStepMemory, nameJoined, nameKey, namesApp, placeShown, runStep, screenFromGiven, scrollContinuation } from './stepMacros.js';

/**
 * deps: {nav(op, args), step(body) -> pick | {unavailable}, os: 'mac' | 'win', callSince() -> number, log?}; the live
 * eval also passes newMemory() (a call's memory, primed with its start) and observe(result) (the step's record).
 * Returns stepTurn(text, app) -> Promise<string | null>: the line for the voice to say, or null for today's path.
 */
/* A step stuck (its check failed, its target wasn't found, or it errored): the person's reasoning model is consulted
   once (POST /voice/consult, kind "step"), and its one recovery pick runs in front, checked like any step. Never for
   a refusal, a confirm, or a question asked on purpose; never twice for one instruction. */
const CONSULT_SLOW_MS = 1000;
const CONSULT_MOST_MS = 8000;
const NEVER_RECOVERY = new Set(['anton', 'refuse', 'none', 'stop', 'yes', 'no']);
// A consult's ask (the precise question) is said, and its confirm (a recovery that sends or deletes) asks for a yes:
// neither runs anything.
const ASKS = new Set(['ask', 'confirm']);
// A request that does something (with what it is done to pointed at).
const ACTS = /\b(?:open|click|press|create|add|make|start|go|select|pick|show|use|tap|abre|crea|pulsa|haz)\b/i;
// Steps whose goal is a place: a recovery is checked by that place showing.
const NAVIGATION = new Set(['open_place', 'open_conversation', 'name_lookup', 'open_view']);
/** Whether a step's result is stuck (worth one consult): failed or not found, never refused, confirmed or asked on purpose. */
export function stepStuck(res) {
  if (!res) return false;
  const macro = res.record?.macro || res.macro || '';
  if (['refuse', 'confirm', 'ask', 'scope', 'none'].includes(macro) || res.unsafe) return false;
  if (macro === 'name_lookup') return true;
  // Keys went out (the owner's 05:33 call typed "ship it" twice): a type is never tried again, only one that never ran.
  if (['type_text', 'replace_text'].includes(macro) && res.checked !== 'failed') return false;
  return res.ok === false && !res.asks;
}

/** A text the voice model composed, among operate_computer's inputs (a message, a body, a reply). */
export function composedInput(inputs) {
  if (!inputs || typeof inputs !== 'object') return '';
  const key = ['message', 'text', 'body', 'reply', 'content', 'draft'].find((k) => typeof inputs[k] === 'string' && inputs[k].trim());
  return key ? inputs[key].trim() : '';
}

const REFERS = /\b(?:that|this|it|that one|this one|there)\b/i;
/** The control a line of the voice's named, for a request that refers back to it ("click that"): the one named
 *  first in the line, by the shared name key (null when the request names its own, or the line names none). */
export function namedBefore(text, line, screen = {}) {
  const said = String(text || '');
  if (!line || !REFERS.test(said) || !ACTS.test(said)) return null;
  // The request's own words name a control: that's no reference back.
  const own = said.replace(REFERS, ' ').replace(ACTS, ' ').replace(/\b(?:on|the|please|now|it|to|in)\b/gi, ' ');
  const lineKey = ` ${nameKey(line)} `;
  const joinedLine = nameJoined(line);
  let best = null;
  for (const e of screen.elements || []) {
    const name = String(e.name || '').trim();
    if (!name || !/button|link|menu|row|tab|cell|item|option/i.test(e.role || '')) continue;
    const key = nameKey(name);
    if (key.length < 4) continue;
    const at = lineKey.indexOf(` ${key} `);
    const pos = at >= 0 ? at : (key.includes(' ') ? -1 : joinedLine.indexOf(nameJoined(name)));
    if (pos < 0) continue;
    if (!best || pos < best.pos || (pos === best.pos && key.length > best.key.length)) best = { pos, key, name, role: e.role || '' };
  }
  if (!best || nameKey(own).length > 3) return null;
  return { name: best.name.slice(0, 120), role: String(best.role).slice(0, 40), app: String(screen.app || '').slice(0, 80) };
}

export function createStepTurns({ nav, step, os = 'mac', callSince = () => 0, log = null, newMemory = createStepMemory, observe = null, consult = null, consultOutcome = null, say = null }) {
  let memory = newMemory();
  let since = null;
  // This instruction's id: the server consults once per instruction.
  let instructionId = '';
  const see = async (app = '') => screenFromGiven(await Promise.resolve(nav('plan_given', { app })).catch(() => null));
  /* An app the person had brought up outside a step (open_app, a switch said plainly): the step memory follows them
     (the owner's 04:35 call: Chrome brought up by open_app, the memory still on Slack). */
  const fresh = () => { const call = callSince(); if (call !== since) { memory = newMemory(); since = call; } };
  stepTurn.broughtUp = (app) => {
    if (!app) return;
    fresh();
    const was = memory.get().last_place?.app;
    if (was && nameJoined(was) !== nameJoined(app)) memory.left(was);
    memory.place({ app: String(app) });
  };
  return stepTurn;

  async function stepTurn(text, app = '', { inputs = null, pointed: pointedAt = null, lastLine = '', heard = '' } = {}) {
    // One memory per call.
    fresh();
    // What is in front, as main sees it now: the operator's app is a hint only, read only when the person named it
    // (stepApp); never a remembered app's window in place of the one in front.
    const hinted = app && namesApp(heard || text, app) ? app : '';
    const view = await Promise.resolve(nav('plan_given', { app: hinted })).catch(() => null);
    if (!view?.given) return null;
    const shown = screenFromGiven(view);
    // Nothing pointed at, and "that" refers to what the voice just named ("I see it: acmehub_daily_stats is in your
    // sidebar"): the control it named, as seen.
    const pointed = pointedAt || namedBefore(text, lastLine, shown);
    const asked = memory.request(String(text || '').slice(0, 1000), shown);
    // What they pointed at as they said it ("this one"): the picker acts on it.
    if (pointed) asked.context = { ...asked.context, pointed };
    // "More", "too far", "go back a little" right after a scroll: that scroll carried on, here, by its own words.
    let pick = scrollContinuation(text, memory.get().last_macro) || scrollContinuation(heard, memory.get().last_macro) || await Promise.resolve(step(asked)).catch(() => null);
    // A pointing request the picker only asked about, or looked at: the control pointed at is pressed (a press main
    // holds for a yes still asks first).
    // A click on the word itself ("that") is the same.
    const onlyWord = pick?.macro === 'click' && /^(?:that|this|it|that one|this one|there)$/.test(nameKey(pick.params?.label));
    if (pointed && ACTS.test(String(text || '')) && (!pick || ['ask', 'none', 'look', 'anton'].includes(pick.macro) || pick.unavailable || onlyWord)
      && /button|link|menu|row|tab|cell/i.test(pointed.role || '')) pick = { macro: 'click', params: { label: pointed.name }, by: 'pointed' };
    if (!pick || pick.unavailable || pick.error || !pick.macro || pick.macro === 'anton') {
      log?.({ intent: 'step_mode', handed: true, macro: pick?.macro ?? null });
      return null;
    }
    const goalId = `step-${Date.now().toString(36)}`;
    instructionId = goalId;
    const deps = {
      memory, os, said: String(text || ''),
      // The person's own words of this request (the operator's goal when there are none): an app is named only there.
      heard: String(heard || text || ''),
      ...(log ? { log } : {}),
      see: () => see(''),
      // Every step in front of the person (run_actions' visible lane), never in the background.
      act: (actions) => Promise.resolve(nav('run_actions', { actions, goal_id: goalId })).catch(() => ({ results: [], error: "The step didn't run." })),
      widget: (_op, args) => Promise.resolve(nav('widget_op', args)).catch(() => ({ handled: false })),
      stop: () => Promise.resolve(nav('stop_actions', {})).catch(() => null),
      // A send is asked once, out loud: main holds that question for the Send control, and the spoken yes is its
      // approval (no second pill). Typed and other paths keep main's pill.
      voiceAsk: (target) => Promise.resolve(nav('voice_ask', { target })).catch(() => null),
      permit: () => Promise.resolve(nav('confirm_spoken', {})).catch(() => null),
      // Text to write for the person: their model, through the consult route (kind "compose"); a text the voice model
      // composed already (operate_computer's inputs) goes along as a candidate.
      ...(consult ? { compose: async ({ context, candidate }) => {
        const answer = await Promise.resolve(consult({ kind: 'compose', instruction: instructionId, say: String(text || '').slice(0, 1000), context, ...(candidate ? { candidate } : {}) })).catch(() => null);
        log?.({ intent: 'step_compose', model: answer?.model || null, ok: Boolean(answer?.text) });
        return answer?.text ? { text: String(answer.text) } : null;
      } } : {}),
      ...(say ? { say } : {}),
      ...(composedInput(inputs) ? { candidate: composedInput(inputs) } : {}),
    };
    let res = await runStep(pick, deps).catch(() => null);
    if (!res) return null;
    // Stuck: one consult, its one recovery pick run in front and checked; else today's line or question.
    if (consult && stepStuck(res)) res = (await consultOnce(text, hinted, pick, res, deps)) || res;
    observe?.(res);
    log?.({ intent: 'step_mode', macro: res.record?.macro ?? pick.macro, ok: Boolean(res.ok), asks: Boolean(res.asks) });
    if (!res.line) return 'Nothing to do yet. Say nothing, or a few words at most.';
    // A step that didn't work is said as it is: the voice adds nothing (16:34: "I can't click for you" was said).
    if (!res.asks && res.ok === false) return `${res.line} Say that in a few words, and claim nothing beyond this.`;
    return res.asks ? `Ask exactly this: ${res.line}` : `${res.line} Say that in a few words.`;
  }

  async function consultOnce(text, app, pick, res, deps) {
    const started = Date.now();
    const tried = res.record || { macro: pick.macro, params: pick.params || {} };
    const view = await Promise.resolve(nav('plan_given', { app })).catch(() => null);
    const fresh = screenFromGiven(view);
    const asked = memory.request(String(text || '').slice(0, 1000), fresh);
    // The window's controls whole (role and label): the model picks from what is there (16:34: it never saw the chips).
    asked.context = { ...asked.context, elements: actionableElements(fresh) };
    const body = { kind: 'step', instruction: instructionId, say: asked.say, context: asked.context, tried, check: { ok: false, line: String(res.line || '').slice(0, 300), checked: res.checked || null }, error: res.error || null };
    let slow = null;
    if (say) slow = setTimeout(() => { say('One moment.'); }, CONSULT_SLOW_MS);
    // An older server rejects kind "step" (422), and one without voice v2 has no route (404): unavailable either way.
    const answer = await Promise.race([Promise.resolve(consult(body)).catch(() => ({ unavailable: true })), new Promise((r) => { setTimeout(() => r({ timeout: true }), CONSULT_MOST_MS); })]);
    clearTimeout(slow);
    const row = { intent: 'step_consult', tried: tried.macro, model: answer?.model || null, ms: Date.now() - started };
    const recovery = answer?.pick && answer.pick.macro && !NEVER_RECOVERY.has(answer.pick.macro) ? answer.pick : null;
    if (!recovery) {
      log?.({ ...row, pick: null, outcome: answer?.timeout ? 'timeout' : answer?.unavailable ? 'unavailable' : 'cant' });
      return null;
    }
    const again = await runStep(recovery, deps).catch(() => null);
    if (ASKS.has(recovery.macro)) {
      log?.({ ...row, pick: recovery.macro, outcome: 'asked' });
      return again?.line ? again : null;
    }
    // A way to a place (the owner's 22:40 call: a click that only closed the switcher was logged as recovered and said
    // as "The dialog closed."): it worked only when the place now shows; otherwise the first honest line stands.
    const goal = NAVIGATION.has(tried.macro) ? String(tried.params?.heard || tried.params?.name || pick.params?.name || '') : '';
    // The place the recovery itself names counts too (the consult heard "mint hop payment" as acmehub-payments).
    const shownNow = goal ? screenFromGiven(await Promise.resolve(nav('plan_given', { app })).catch(() => null)) : null;
    const arrived = goal ? [goal, recovery.params?.name, recovery.params?.label].some((n) => n && placeShown(shownNow, n)) : true;
    const worked = Boolean(again?.ok && !again.asks && arrived);
    log?.({ ...row, pick: recovery.macro, outcome: worked ? 'recovered' : 'still_stuck' });
    if (answer.id) void Promise.resolve(consultOutcome?.(answer.id, worked)).catch(() => {});
    // The recovery's own check says how it went; when it is stuck too, the first honest line or question stands.
    return worked ? again : null;
  }
}
