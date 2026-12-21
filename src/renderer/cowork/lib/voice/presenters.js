/*
 * Presenters on the v2 stream (ENG-5836 P4): what each plan-loop event shows, per surface. The speech
 * presenter hands the call's speech arbiter (speechArbiter.js) an item, never GPT-Live directly, so
 * the arbiter's rules (one at a time, priorities, said once) hold for v2 as for v1. The feed presenter
 * is main's (nav `feed`, from the context store).
 *
 * Events: {type: 'round', goal_id, round, actions: [{id, kind}]} before a round's actions run;
 * {type: 'ran', goal_id, round, results: [{id, status, error?}]} after them.
 */
import { P3, P4 } from './speechArbiter';

const KIND_WORDS = { 'element.set': 'filling in', 'element.type': 'typing', 'element.press': 'pressing', 'key.type': 'typing', 'window.tile': 'arranging windows', 'menu.click': 'using the menu', 'tab.switch': 'switching tabs', 'app.open': 'opening the app' };

/** What the person hears, as an arbiter item ({content, priority, event, said?, silent?, stale}), or null. */
export function speechItem(e, { goal = '', live = () => true } = {}) {
  if (!e || !e.goal_id) return null;
  const stale = () => !live();
  if (e.type === 'round') {
    // A short plan is said once when it is done; a longer one says what it starts, as progress.
    if (e.round === 0 && (e.actions || []).length <= 2) return null;
    const words = [...new Set((e.actions || []).map((a) => KIND_WORDS[a.kind]).filter(Boolean))].slice(0, 2).join(' and ');
    if (!words) return null;
    const line = `${words[0].toUpperCase()}${words.slice(1)} now.`;
    return { source: 'v2-plan', priority: P3, content: `Say briefly, in the person's language: "${line}"`, said: line, event: `v2:${e.goal_id}:round:${e.round}`, stale };
  }
  if (e.type === 'ran') {
    const done = (e.results || []).filter((r) => r.status === 'done').length;
    const failed = (e.results || []).find((r) => r.status === 'failed');
    // A silent state update: GPT-Live knows where the goal is without saying it.
    return { source: 'v2-plan', priority: P4, silent: true, content: `Computer task "${goal}": ${done} step(s) done${failed ? `, one failed: ${failed.error || 'it did not go through'}` : ''}. Don't say this; it is for if they ask.`, event: `v2:${e.goal_id}:ran:${e.round}`, stale };
  }
  return null;
}

/** The one "Next: X, or something else?" after a request group finishes (requestGroups.js), as an arbiter item. */
export function nextItem(line, { live = () => true } = {}) {
  if (!line) return null;
  return { source: 'v2-group', priority: P3, content: `Ask once, in the person's language: "${line}" Then wait for their answer; start nothing on your own.`, said: line, event: `v2:next:${line}`, stale: () => !live() };
}
