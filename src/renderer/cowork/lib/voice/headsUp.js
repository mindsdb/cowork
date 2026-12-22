/* ENG-5836, the owner's ask: when a request is going the slow way and the person has had nothing back
   for it yet, one short line keeps them posted ("On it.", "Planning that out."), without getting chatty.

   - Slow: the server says so (`slow: true`: the planning model, a replan, consult, the background lane, an
     Anton task; a route to `goal` counts), or locally, no result 1.2 s after the request began.
   - Once per request group, only if nothing was said or shown for it yet (an ack, a result or a card all
     count), about 700 ms after the slow signal and never before 1.2 s; a result first means nothing is said.
   - 2 to 4 words, matching the work, varied; never the same line within 20 s; never a progress claim.
   - Each line has a TTL (2 s) and the group's epoch: a stop, a change or an interrupt drops it unsaid.
   - A second line for the same group only past 8 s, and only a real status from the store. */

import { inCallLanguage } from './callLanguage';

export const LOCAL_SLOW_MS = 1200;
export const HEADS_UP_WAIT_MS = 700;
export const HEADS_UP_TTL_MS = 2000;
export const NO_REPEAT_MS = 20_000;
export const STILL_AFTER_MS = 8000;

const LINES = {
  plan: ['Planning that out.', 'Working out the steps.', 'Thinking it through.', 'Mapping that out.'],
  replan: ['Trying another way.', 'Rethinking that.', 'Another approach.'],
  consult: ['Taking a closer look.', 'Checking that.', 'Looking into it.'],
  // The person's model writing the words to type (catalog draft.8).
  compose: ['Writing that.', 'Drafting the words.', 'Putting it into words.'],
  background: ['On it in the background.', 'Starting that quietly.', 'Working on it.'],
  anton: ['Handing that off.', 'On it.', 'Getting that going.'],
  inbox: ['Looking at your inbox.', 'Checking your mail.'],
  step: ['On it.', 'One moment.', 'Working on it.', 'Give me a second.'],
};

/** The kind of work a slow signal names, for its line. */
export function workKind(signal = {}, goal = '') {
  if (/\b(inbox|e-?mails?|mail)\b/i.test(goal) && (signal.kind === 'plan' || signal.kind === 'step' || !signal.kind)) return 'inbox';
  return LINES[signal.kind] ? signal.kind : 'step';
}

/**
 * deps: now(), setTimer(fn, ms) → handle, clearTimer(handle), say(item) where item is a speech-arbiter
 * item {source, priority, content, said, event, stale, until}.
 */
export function createHeadsUp({ now = () => Date.now(), setTimer = setTimeout, clearTimer = clearTimeout, say, priority = 3 }) {
  const groups = new Map();
  const spoken = [];
  const recentlySaid = (line) => spoken.some((s) => s.line === line && now() - s.at < NO_REPEAT_MS);
  const pick = (kind, seed) => {
    const options = LINES[kind] || LINES.step;
    for (let i = 0; i < options.length; i += 1) {
      const line = options[(seed + i) % options.length];
      if (!recentlySaid(line)) return line;
    }
    return '';
  };
  let seed = 0;
  const cancel = (g) => { if (g?.timer) { clearTimer(g.timer); g.timer = null; } if (g?.local) { clearTimer(g.local); g.local = null; } };

  const api = {
    /** A request group began (or began again at a new epoch): the local 1.2 s rule starts. */
    begin(id, { epoch = 0, goal = '' } = {}) {
      cancel(groups.get(id));
      const g = { id, epoch, goal, fed: false, said: 0, saidAt: 0, beganAt: now(), timer: null, local: null };
      groups.set(id, g);
      g.local = setTimer(() => { g.local = null; api.slow(id, { kind: 'step' }); }, LOCAL_SLOW_MS);
      return g;
    },
    /** A slow signal for the group (the server's `slow`, or the local rule). */
    slow(id, signal = {}) {
      const g = groups.get(id);
      if (!g || g.fed || g.said || g.timer) return;
      g.timer = setTimer(() => {
        g.timer = null;
        if (g.fed || g.said || groups.get(id) !== g) return;
        const line = pick(workKind(signal, g.goal), (seed += 1));
        if (!line) return;
        const epoch = g.epoch;
        const until = now() + HEADS_UP_TTL_MS;
        g.said = 1;
        g.saidAt = now();
        spoken.push({ line, at: now() });
        say?.({
          source: 'v2-heads-up', priority, said: line, event: `v2:heads-up:${id}:${epoch}`, until,
          content: `Say only this, ${inCallLanguage()}: "${line}"`,
          // Dropped unsaid past its TTL, or once the group moved on (a stop, a change, an interrupt, a result).
          stale: () => now() > until || g.epoch !== epoch || g.fed || groups.get(id) !== g,
        });
        // Never before 1.2 s from the request: a fast turn (C6) gets no line, whatever its cue said.
      }, Math.max(HEADS_UP_WAIT_MS, LOCAL_SLOW_MS - (now() - g.beganAt)));
    },
    /** Something reached the person for the group (an ack, a result, a card): no heads-up from now on. */
    fed(id) { const g = groups.get(id); if (g) { g.fed = true; cancel(g); } },
    /** A stop, a change or an interrupt: the group's pending line is dropped. */
    epoch(id, epoch) { const g = groups.get(id); if (g) { g.epoch = epoch; cancel(g); } },
    /** Past 8 s with no result: one more line, only a real status from the store ("Still on the second email."). */
    still(id, status) {
      const g = groups.get(id);
      const line = String(status || '').trim();
      if (!g || g.fed || !line || g.said >= 2 || recentlySaid(line)) return false;
      if (now() - (g.said ? g.saidAt : g.beganAt) < STILL_AFTER_MS) return false;
      const epoch = g.epoch;
      const until = now() + HEADS_UP_TTL_MS;
      g.said = 2;
      g.saidAt = now();
      spoken.push({ line, at: now() });
      say?.({ source: 'v2-heads-up', priority, said: line, event: `v2:still:${id}:${epoch}`, until, content: `Say only this, ${inCallLanguage()}: "${line}"`, stale: () => now() > until || g.epoch !== epoch || g.fed });
      return true;
    },
    end(id) { cancel(groups.get(id)); groups.delete(id); },
  };
  return api;
}
