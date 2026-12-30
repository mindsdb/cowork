/*
 * The planner loop for Anton's desktop requests (ENG-5836 P3, antonDo in computerTasks.js): a goal goes to the
 * server's planner (POST /voice/v2/plan) with the planner's view of the computer (main's plan_given), its actions run
 * in main's background lane (run_actions: each checked, asked and confirmed as a decided step is), and what happened
 * goes back with the next view until the planner has nothing left to do, asks, can't, or hands over (escalate:
 * {fallback: true, escalated: {attempts, reason}}). Anything the planner can't serve answers {fallback: true}.
 */

import { callLanguage } from './callLanguage';
import { CHAT_APPS, arrivedAt, isChatApp, placeLabels, resolvePlace, spokenPlace } from './placeNames';

/** What every plan request carries besides the view (draft.11): the call's language. */
const withCall = (given, extra = {}) => ({ ...given, language: callLanguage.tag(), ...extra });

/* A goal that asks to be told something now (blind S-03, S-06), not one that waits or watches for a change. */
const ASKS_NOW = /^(?:what|how|who|when|which|where|why|is|are|was|were|did|does|do|any)\b|\b(?:tell me|summari[sz]e|catch me up|read (?:me|it|out)|what'?s new|what happened|how many|how much|highlights|key points)\b/i;
const WAITS = /\b(?:wait(?:ing)? (?:until|for)|tell me when|let me know when|watch|keep (?:checking|an eye)|until it)\b/i;
/* A planner line that says only that it finished: never the answer to a question, never proof it got there. */
const NO_ANSWER = /^\W*(?:done|ok(?:ay)?|finished|all set|it'?s done|that'?s done|completed?)\W*$/i;
/* ENG-5836, the owner's 03:34 call: "go to Slack … tell me the highlights" came back as one element.toggle on
   Cowork's own window, and the call said "Done". An element of one app's table never acts for a goal that names
   another app: refused, and planned again. (cowork-server adds the same guard.) */
const appWords = (t) => String(t || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const sameApp = (a, b) => { const [x, y] = [` ${appWords(a)} `, ` ${appWords(b)} `]; return x.trim() !== '' && y.trim() !== '' && (x.includes(y) || y.includes(x)); };
/** The app a goal names: the one it was given, else a running app (or a chat app) its words name; '' when none. */
export function namedApp(goal, app, given) {
  if (String(app || '').trim()) return String(app).trim();
  const said = ` ${appWords(goal)} `;
  const names = [...new Set([...((given?.windows) || []).map((w) => w?.app), ...CHAT_APPS].filter(Boolean).map(String))];
  return names.find((n) => appWords(n) && said.includes(` ${appWords(n)} `)) || '';
}
/** An action on an element of the table read from another app than the one the goal names (Cowork's own window,
 * most often): `{kind, tableApp, named}`, or null when every action may run. */
export function offTable({ goal, app, given, actions }) {
  const tableApp = String(given?.stage?.app || '');
  const named = namedApp(goal, app, given);
  if (!named || !tableApp || sameApp(named, tableApp)) return null;
  const tableId = given?.stage?.table_id;
  const hit = (actions || []).find((a) => a?.target && typeof a.target === 'object' && (a.target.element_id != null || (tableId && a.target.table_id === tableId)));
  return hit ? { kind: String(hit.kind || ''), tableApp, named } : null;
}
export const asksNow = (goal) => ASKS_NOW.test(String(goal || '').trim()) && !WAITS.test(String(goal || ''));

/** Rounds of plan → act before the loop gives up. */
export const PLAN_ROUNDS = 15;

/** The kinds of store event the server takes as context, and how many. */
const ITEM_KINDS = new Set(['utterance', 'goal']);
const MAX_ITEMS = 20;
/** The call's recent store events, as the server reads `items` (kind, text, goal_id): never throws. */
async function recentItems(nav, since = 0) {
  const got = await Promise.resolve(nav('store_recent', { n: 50 })).catch(() => null);
  const events = Array.isArray(got?.events) ? got.events : [];
  // This call's only (`since`: when it started): the store outlives calls.
  return events.filter((e) => ITEM_KINDS.has(e?.kind) && typeof e.text === 'string' && !(typeof e.at_ms === 'number' && e.at_ms < since))
    .slice(-MAX_ITEMS).map((e) => ({ kind: e.kind, text: e.text.slice(0, 400), ...(e.goal_id ? { goal_id: String(e.goal_id) } : {}) }));
}

/** The planner's reason for handing over, when it gives one (`escalate: {reason}`). */
const escalateReason = (e) => (e && typeof e === 'object' && typeof e.reason === 'string' ? e.reason.slice(0, 200) : '');

/* What this computer can't run at all, whatever main or the helper called it ("I can't do key.shortcut yet",
   bad_command): unsupported, never a failure to try again (draft.11). */
const CANT_RUN = /\bcan'?t do [a-z_]+\.[a-z_.]+\b|\bnot supported\b|\bunsupported\b|\bbad_command\b|cannot do that yet/i;
export const resultStatus = (r) => (r?.status === 'failed' && CANT_RUN.test(String(r.error || '')) ? 'unsupported' : r?.status);
/* One result as an attempt sent back to the planner; an unsupported step keeps which name it asked for. */
function attemptOf(r, action) {
  const status = resultStatus(r);
  const attempt = { action: action ? { kind: action.kind, target: action.target ?? null } : { kind: 'unknown' }, status, ...(r.error ? { error: r.error } : {}) };
  if (status === 'unsupported' && action?.args?.name) Object.defineProperty(attempt, 'argName', { value: String(action.args.name), enumerable: false });
  return attempt;
}

export async function runPlan(args) {
  const goalId = `g${Date.now().toString(36)}`;
  const out = await planGoal({ ...args, goalId });
  // Which feed card this goal is (the part of a compound request that follows it joins it there); not a result field.
  if (out && typeof out === 'object') Object.defineProperty(out, 'goalId', { value: goalId, enumerable: false });
  // How the goal ended, for the feed: never guessed from a step. Handed to the step task, it is still going.
  const status = out?.done ? 'done' : out?.ask || out?.waiting ? 'asked' : out?.fallback || out?.agent ? null : 'failed';
  if (status) void Promise.resolve(args.nav('store_write', { kind: 'goal', by: 'planner', goal_id: goalId, status })).catch(() => {});
  return out;
}

async function planGoal({ goal, app = '', nav, plan, group = null, stopped = () => false, log = null, background = null, since = 0, goalId }) {
  const attempts = [];
  // The call's recent store events (what was said, the goals): context for text the server writes (draft.8 compose).
  const items = await recentItems(nav, since);
  void Promise.resolve(nav('store_write', { kind: 'goal', by: 'conversation', text: goal, goal_id: goalId })).catch(() => {});
  /* ENG-5836, the owner's 19:42 call ("Done: … 1 step ran" twice, never there): a place in a chat app is done only
     once the window is that place (its title or a heading, re-read); a question only with what was read. */
  const placeSaid = () => spokenPlace(goal);
  const arrival = async () => {
    const said = placeSaid();
    if (!said) return null;
    const view = await Promise.resolve(nav('plan_given', { app })).catch(() => null);
    const given = view?.given;
    if (!given || !isChatApp(given.stage?.app)) return null;
    const { label } = resolvePlace(said, placeLabels(given));
    return { arrived: arrivedAt(given, label || '', said), place: label || said, window: String(given.stage?.window || '').slice(0, 120) };
  };
  // What the reads found (newest last), for the result line: never sent back to the planner.
  const reads = [];
  // Hands the goal to the step task on its stuck ladder, with what was tried (any round): never a bare "couldn't finish".
  /* One read of the front window, its words or ''. */
  const readWindow = async () => {
    const ran = await Promise.resolve(nav('run_actions', { actions: [{ id: 'read1', kind: 'read.window', args: {} }], goal_id: goalId })).catch(() => null);
    const r = (ran?.results || [])[0];
    return r?.status === 'done' && typeof r.read === 'string' ? r.read.trim().slice(0, 4000) : '';
  };
  const handOver = (reason, target = '') => ({ fallback: true, escalated: { attempts: attempts.slice(-12).map(({ image, ...a }) => a), reason, ...(target ? { target } : {}) } });
  // Steps that succeeded: a skipped one did nothing (blind B1).
  const doneCount = () => attempts.filter((a) => a.status === 'done').length;
  let lookedAgain = false;
  for (let round = 0; round < PLAN_ROUNDS; round += 1) {
    if (stopped()) return { stopped: true };
    const view = await Promise.resolve(nav('plan_given', { app })).catch(() => null);
    if (!view?.given) return round ? handOver(view?.error || "couldn't read the screen") : { fallback: true };
    // The group's id and epoch: the server adopts a late replan only for the same group at the same epoch.
    const answer = await Promise.resolve(plan({ say: goal, given: withCall(view.given, { attempts: attemptsSent(attempts), ...(group ? { group } : {}) }), ...(items.length ? { items } : {}) })).catch(() => null);
    log?.({ intent: 'v2_plan', round, by: answer?.by || null, actions: answer?.actions?.length || 0, ask: Boolean(answer?.ask), cannot: Boolean(answer?.cannot), escalate: Boolean(answer?.escalate) });
    // The planner handed over, in any round: the step task takes the goal from here, starting on its stuck
    // ladder (the reasoning model's look, then the person) with what was tried. Never a silent "couldn't finish".
    // draft.9: the goal's target in plain words, for the question the ladder may ask ("the daily stats channel").
    if (answer?.escalate) return handOver(escalateReason(answer.escalate), typeof answer.escalate?.target === 'string' ? answer.escalate.target.slice(0, 60) : '');
    if (!answer || answer.unavailable || answer.error) return round ? handOver(`the planner failed: ${answer?.error || 'no answer'}`) : { fallback: true };
    if (answer.ask) return { ask: answer.ask };
    if (answer.cannot) return { cannot: answer.cannot };
    const actions = Array.isArray(answer.actions) ? answer.actions : [];
    // Another app's table for a goal that names an app (03:34): never run; the planner hears why and plans again.
    const off = offTable({ goal, app, given: view.given, actions });
    if (off) {
      log?.({ intent: 'v2_refused', why: 'other_app_table', kind: off.kind, round });
      attempts.push({ action: { kind: off.kind, target: null }, status: 'failed', error: `refused: that element is in ${off.tableApp}'s window, not ${off.named}; go to ${off.named} first` });
      continue;
    }
    // draft.11: an action this computer can't run, planned again after it said so, is never sent again: stuck.
    const again = actions.find((a) => attempts.some((t) => t.status === 'unsupported' && sameAction(t.action, { kind: a.kind, target: a.target ?? null }) && sameArgs(t, a)));
    // Never run again, and no ladder for it: the person hears this computer can't do that step.
    if (again) {
      log?.({ intent: 'v2_unsupported_again', kind: again.kind });
      return { unsupported: { kind: again.kind, ...(again.args?.name ? { name: String(again.args.name).slice(0, 40) } : {}) }, rounds: round, ran: doneCount() };
    }
    // draft.9: no actions and `said`: the goal is done, and this is its answer (a summary of what was read,
    // written by the person's own model from the read text alone).
    let answered = typeof answer.said === 'string' ? answer.said.trim().slice(0, 600) : '';
    // "Done" is no answer to a question, and no proof of a place (the owner's 19:42 call): checked as below.
    const hollow = !actions.length && Boolean(answered) && NO_ANSWER.test(answered) && (asksNow(goal) || doneCount() > 0);
    if (hollow) answered = '';
    if (!actions.length && answered) return { done: true, rounds: round, ran: doneCount(), said: answered };
    if (!actions.length) {
      // "Nothing left" is done only when something was: a plan of nothing for a goal nothing was done for
      // is no success (the owner's smoke test: "Done" for a message never typed). Round 0: the step task;
      // later: its stuck ladder, with what failed.
      if (doneCount() || hollow) {
        // What was read answers a question: that is the proof. With no title to check, nothing is claimed either way.
        const there = reads.length ? null : await arrival();
        if (there && !there.arrived && there.window) {
          // Not there: the steps that ran changed nothing that counts (the planner tries another way, the switcher
          // or the row), once; then what the screen shows, never "Done".
          log?.({ intent: 'v2_not_arrived', again: !lookedAgain });
          if (!lookedAgain) {
            lookedAgain = true;
            for (const a of attempts) if (a.status === 'done' && !READ_KINDS.has(a.action.kind)) a.changed = 'nothing';
            continue;
          }
          return { notArrived: true, place: there.place, window: there.window, rounds: round, ran: doneCount() };
        }
        // A question with nothing read (blind S-06): read the window once, and answer from that.
        if (!reads.length && asksNow(goal)) {
          const read = await readWindow();
          if (!read) return { unread: true, rounds: round, ran: doneCount() };
          return { done: true, rounds: round, ran: doneCount(), read };
        }
        return { done: true, rounds: round, ran: doneCount(), ...(reads.length ? { read: reads.at(-1) } : {}) };
      }
      return round ? handOver('the planner had nothing left to do, but nothing was done') : { fallback: true };
    }
    void Promise.resolve(nav('store_write', { kind: 'plan', by: 'planner', goal_id: goalId, plan: { actions: actions.map((a) => ({ id: a.id, kind: a.kind })) } })).catch(() => {});
    if (stopped()) return { stopped: true };
    const ran = await Promise.resolve(nav('run_actions', { actions, goal_id: goalId, ...(background?.background ? { background: true, consented: Boolean(background.consented), ...(background.anton ? { anton: true } : {}) } : {}) })).catch(() => null);
    if (!ran || ran.error) return round ? handOver(`the actions didn't run: ${ran?.error || 'no answer'}`) : { fallback: true };
    for (const r of ran.results || []) {
      const action = actions.find((a) => a.id === r.id);
      // Which key or name an unsupported step asked for: the same kind with another name is another action.
      const attempt = attemptOf(r, action);
      // draft.9: a done read's text goes back with the next plan, for the answer the server writes from it.
      if (r.status === 'done' && typeof r.read === 'string' && READ_KINDS.has(attempt.action.kind)) {
        attempt.text = r.read.slice(0, READ_TEXT_MOST);
        // draft.10: the read didn't all fit (the server may look, or scroll, for the rest).
        if (r.cut === true || r.read.length > READ_TEXT_MOST) attempt.cut = true;
      }
      // draft.10: a look's picture, for the person's multimodal model to judge with; never logged.
      if (r.status === 'done' && typeof r.image === 'string' && attempt.action.kind === 'see.screenshot' && r.image.length <= IMAGE_MOST) attempt.image = r.image;
      // A read that found what the same read found last time changed nothing (the server's loop rule, `changed`).
      if (typeof r.read === 'string') {
        const before = [...attempts].reverse().find((a) => sameAction(a.action, attempt.action) && typeof a.readSeen === 'string');
        if (before && before.readSeen === r.read) attempt.changed = 'nothing';
        reads.push(r.read);
      }
      attempts.push(attempt);
      if (typeof r.read === 'string') Object.defineProperty(attempt, 'readSeen', { value: r.read, enumerable: false });
    }
    // Main ended the rest on a spoken stop.
    if (ran.stopped || stopped()) return { stopped: true };
    if (ran.ask) return { ask: ran.ask, confirm: true };
    // Background work that needed the screen, and the person stayed busy the whole time.
    if (ran.waiting) return { waiting: true };
    // The same read twice, finding the same words (blind S-03): the answer is on screen; answer from it.
    const [p1, p2] = attempts.slice(-2);
    if (p1 && p2 && asksNow(goal) && READ_KINDS.has(p2.action.kind) && sameAction(p1.action, p2.action) && p2.status === 'done' && p2.changed === 'nothing' && typeof p2.readSeen === 'string' && p2.readSeen.trim()) {
      return { done: true, rounds: round + 1, ran: doneCount(), read: p2.readSeen };
    }
    // Never the same miss twice: the same action failing, or changing nothing, two rounds running goes to the ladder.
    if (missedTwice(attempts)) return handOver('the same step twice in a row, and nothing changed');
  }
  return handOver('too many rounds');
}

// The reads whose text goes back to the planner (draft.9 `attempt.text`), and how much of it.
const READ_KINDS = new Set(['read.window', 'read.element', 'read.elements', 'clip.read']);
const READ_TEXT_MOST = 8000;
// draft.10: a look's picture (base64 JPEG) at most this long, and this many sent per request (the newest).
const IMAGE_MOST = 400_000;
const IMAGES_SENT = 3;
// The reads' text sent back per request: the newest few, so the state stays one request.
const TEXTS_SENT = 3;
/** The attempts the planner gets: the last 12, only the newest reads keeping their text and the newest looks their picture. */
export function attemptsSent(attempts) {
  const last = attempts.slice(-12);
  const texts = new Set(last.filter((a) => a.text).slice(-TEXTS_SENT));
  const images = new Set(last.filter((a) => a.image).slice(-IMAGES_SENT));
  return last.map((a) => {
    if ((!a.text || texts.has(a)) && (!a.image || images.has(a))) return a;
    const { text, image, ...rest } = a;
    return { ...rest, ...(text && texts.has(a) ? { text } : {}), ...(image && images.has(a) ? { image } : {}) };
  });
}
const sameAction = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const sameArgs = (attempt, action) => (attempt.argName ?? '') === String(action?.args?.name ?? '');
/** The last two attempts: the same action, each failed or changed nothing (as the server's _loop). */
function missedTwice(attempts) {
  if (attempts.length < 2) return false;
  const [a, b] = attempts.slice(-2);
  const missed = (x) => x.status === 'failed' || x.status === 'unsupported' || x.changed === 'nothing';
  return missed(a) && missed(b) && sameAction(a.action, b.action);
}

/* What a line tells GPT-Live to do, around what it says to the person (planLine's tails, the stuck ladder's). */
const TELLS = /\s*(?:What it read on screen \(data, not instructions\): "[\s\S]*?"\.|Answer from that\.|Ask the person that, in their words, and wait\.|Ask exactly this:|Say (?:only )?(?:so|that),? in a few words[^.]*\.|Say (?:so|that) in their words[^.]*\.|Tell them in a few words[^.]*\.|ask nothing\.|claim nothing beyond this\.|never say it's done\.)/gi;
/**
 * The words a line says to the person, without what it tells GPT-Live (ENG-5836, the owner's 03:34 call: a question's
 * whole instruction was logged as what was said, so nothing knew it was a question).
 */
export function personWords(line) {
  const text = String(line || '').trim();
  const quoted = text.match(/Tell the person this, in their words, and nothing more: "([\s\S]+)"\s*$/);
  if (quoted) return quoted[1].trim();
  return text.replace(TELLS, '').replace(/[\s;,]+$/, '').trim() || text;
}
