/*
 * Presenters on the v2 stream (ENG-5836 P4): what each plan-loop event shows, per surface. The speech
 * presenter hands the call's speech arbiter (speechArbiter.js) an item, never GPT-Live directly, so
 * the arbiter's rules (one at a time, priorities, said once) hold for the plan loop as for every other line. The feed presenter
 * is main's (nav `feed`, from the context store).
 *
 * Events: {type: 'round', goal_id, round, actions: [{id, kind}]} before a round's actions run;
 * {type: 'ran', goal_id, round, results: [{id, status, error?}]} after them.
 */
import { P3, P4 } from './speechArbiter';
import { inCallLanguage } from './callLanguage';

export const KIND_WORDS = { 'element.set': 'filling in', 'element.type': 'typing', 'element.press': 'pressing', 'key.type': 'typing', 'window.tile': 'arranging windows', 'menu.click': 'using the menu', 'tab.switch': 'switching tabs', 'app.open': 'opening the app' };

/** What the person hears, as an arbiter item ({content, priority, event, said?, silent?, stale}), or null. */
export function speechItem(e, { goal = '', live = () => true } = {}) {
  if (!e || !e.goal_id) return null;
  const stale = () => !live();
  // A round about to run says nothing (ENG-5836, the owner's 18:33 call: "Typing now." before anything ran, then
  // nothing typed). What is said is the questions, the result and the heads-up; what ran is a silent update.
  if (e.type === 'round') return null;
  if (e.type === 'ran') {
    const done = (e.results || []).filter((r) => r.status === 'done').length;
    const failed = (e.results || []).find((r) => r.status === 'failed' || r.status === 'unsupported');
    // A silent state update: GPT-Live knows where the goal is without saying it.
    return { source: 'v2-plan', priority: P4, silent: true, content: `Computer task "${goal}": ${done} step(s) done${failed ? (failed.status === 'unsupported' ? `, one can't be done on this computer (unsupported): ${failed.error || 'that step'}` : `, one failed: ${failed.error || 'it did not go through'}`) : ''}. Don't say this; it is for if they ask.`, event: `v2:${e.goal_id}:ran:${e.round}`, stale };
  }
  return null;
}

/** The one "Next: X, or something else?" after a request group finishes (requestGroups.js), as an arbiter item. */
export function nextItem(line, { live = () => true } = {}) {
  if (!line) return null;
  return { source: 'v2-group', priority: P3, content: `Ask once, ${inCallLanguage()}: "${line}" Then wait for their answer; start nothing on your own.`, said: line, event: `v2:next:${line}`, stale: () => !live() };
}
