/*
 * The v2 planner loop (ENG-5836 P3): a goal goes to the server's planner (POST /voice/v2/plan) with
 * the planner's view of the computer (main's plan_given), its actions run in main (run_actions: each
 * checked, asked and confirmed as a decided step is), and what happened goes back with the next view
 * until the planner has nothing left to do, asks, can't, or hands over (escalate). Anything the v2
 * planner can't serve answers {fallback: true}: the call starts the v1 task as before.
 */

/** Rounds of plan → act before the loop gives up (the planner sends up to 12 actions a round). */
export const PLAN_ROUNDS = 6;

/** A step that ran, or was rightly left alone: the one-step ask is done. */
const RAN_OK = new Set(['done', 'skipped']);

/**
 * Single step first (the owner's rule): an ask the server routes as one command goes to the
 * resolver (POST /voice/v2/resolve), never the planner. Only when the resolver can't place it, or
 * its step fails, does the ask go to the planner, once, with what was tried. Resolves
 * {done} | {escalate: attempts} | {stopped} | {ask} | {cannot} | null (not a single step: plan it).
 */
async function singleStep({ goal, app, nav, route, resolve, stopped, log, goalId, onEvent }) {
  if (!route || !resolve) return null;
  const routed = await Promise.resolve(route({ say: goal, task: null })).catch(() => null);
  // The server's slow signal (the planning model, consult, the background lane, an Anton task): the heads-up's cue.
  if (routed?.slow || routed?.route === 'goal') onEvent?.({ type: 'slow', goal_id: goalId, kind: routed?.slow_kind || 'plan', ms: routed?.expected_ms ?? null });
  if (routed?.route !== 'command') return null;
  const view = await Promise.resolve(nav('plan_given', { app })).catch(() => null);
  if (!view?.given) return null;
  const answer = await Promise.resolve(resolve({ say: goal, given: view.given })).catch(() => null);
  const actions = Array.isArray(answer?.actions) ? answer.actions : [];
  log?.({ intent: 'v2_resolve', by: answer?.by || null, actions: actions.length, ask: Boolean(answer?.ask), cannot: Boolean(answer?.cannot) });
  if (answer?.ask) return { ask: answer.ask };
  if (!actions.length) return { escalate: [] };
  if (stopped()) return { stopped: true };
  const ran = await Promise.resolve(nav('run_actions', { actions, goal_id: goalId })).catch(() => null);
  if (ran?.stopped || stopped()) return { stopped: true };
  if (ran?.ask) return { ask: ran.ask, confirm: true };
  const results = ran?.results || [];
  const tried = results.map((r) => {
    const action = actions.find((x) => x.id === r.id);
    return { action: action ? { kind: action.kind, target: action.target ?? null } : { kind: 'unknown' }, status: r.status, ...(r.error ? { error: r.error } : {}) };
  });
  if (ran && !ran.error && results.length === actions.length && results.every((r) => RAN_OK.has(r.status))) return { done: true, rounds: 0, single: true };
  return { escalate: tried };
}

export async function runPlan({ goal, app = '', nav, plan, route = null, resolve = null, stopped = () => false, log = null, onEvent = null, background = null }) {
  const attempts = [];
  const goalId = `g${Date.now().toString(36)}`;
  void Promise.resolve(nav('store_write', { kind: 'goal', by: 'conversation', text: goal, goal_id: goalId })).catch(() => {});
  // Background work keeps its own route (the lane and the screen gate): only a foreground ask is tried as one step.
  const one = background?.background ? null : await singleStep({ goal, app, nav, route, resolve, stopped, log, goalId, onEvent });
  if (one && !one.escalate) return one;
  if (one?.escalate) {
    attempts.push(...one.escalate);
    log?.({ intent: 'v2_escalate', tried: one.escalate.length });
  }
  for (let round = 0; round < PLAN_ROUNDS; round += 1) {
    if (stopped()) return { stopped: true };
    const view = await Promise.resolve(nav('plan_given', { app })).catch(() => null);
    if (!view?.given) return round ? { done: false, error: view?.error || 'no view' } : { fallback: true };
    // A replan is the slow way too (the first round's cue came from the route, or the local rule).
    if (round > 0 || one?.escalate) onEvent?.({ type: 'slow', goal_id: goalId, kind: 'replan' });
    const answer = await plan({ say: goal, given: { ...view.given, attempts: attempts.slice(-12) } });
    if (answer?.slow) onEvent?.({ type: 'slow', goal_id: goalId, kind: answer.slow_kind || 'plan', ms: answer.expected_ms ?? null });
    log?.({ intent: 'v2_plan', round, by: answer?.by || null, actions: answer?.actions?.length || 0, ask: Boolean(answer?.ask), cannot: Boolean(answer?.cannot), escalate: Boolean(answer?.escalate) });
    if (!answer || answer.unavailable || answer.error || answer.escalate) return round ? { done: false, error: answer?.error || 'escalated' } : { fallback: true };
    if (answer.ask) return { ask: answer.ask };
    if (answer.cannot) return { cannot: answer.cannot };
    const actions = Array.isArray(answer.actions) ? answer.actions : [];
    if (!actions.length) return { done: true, rounds: round };
    void Promise.resolve(nav('store_write', { kind: 'plan', by: 'planner', goal_id: goalId, plan: { actions: actions.map((a) => ({ id: a.id, kind: a.kind })) } })).catch(() => {});
    if (stopped()) return { stopped: true };
    onEvent?.({ type: 'round', goal_id: goalId, round, actions: actions.map((a) => ({ id: a.id, kind: a.kind })) });
    const ran = await Promise.resolve(nav('run_actions', { actions, goal_id: goalId, ...(background?.background ? { background: true, consented: Boolean(background.consented) } : {}) })).catch(() => null);
    if (!ran || ran.error) return round ? { done: false, error: ran?.error || 'no answer' } : { fallback: true };
    for (const r of ran.results || []) {
      const action = actions.find((a) => a.id === r.id);
      attempts.push({ action: action ? { kind: action.kind, target: action.target ?? null } : { kind: 'unknown' }, status: r.status, ...(r.error ? { error: r.error } : {}) });
    }
    onEvent?.({ type: 'ran', goal_id: goalId, round, results: ran.results || [] });
    // Main ended the rest on a spoken stop.
    if (ran.stopped || stopped()) return { stopped: true };
    if (ran.ask) return { ask: ran.ask, confirm: true };
    // Background work that needed the screen, and the person stayed busy the whole time.
    if (ran.waiting) return { waiting: true };
  }
  return { done: false, error: 'too many rounds' };
}

// The planner's ask and cannot are catalog actions ({kind, args: {question | reason}}); a step's ask is a line.
const said = (v, key) => (typeof v === 'string' ? v : v?.args?.[key] || v?.[key] || v?.text || '');

/** What GPT-Live says after a plan loop. */
export function planLine(out, goal) {
  if (out?.done) return `Done: ${goal}. Say so in a few words.`;
  if (out?.stopped) return 'Stopped, as they asked.';
  if (out?.waiting) return `It needs the screen and they've been busy, so it hasn't touched anything: "${goal}" is waiting. Tell them in a few words to ask again when they're free.`;
  if (out?.ask) return `${said(out.ask, 'question') || 'Ask the person what they mean.'} Ask the person that, in their words, and wait.`;
  if (out?.cannot) return `That can't be done: ${String(said(out.cannot, 'reason') || 'not possible here').replace(/\.$/, '')}. Say so in a few words.`;
  return `It didn't finish: ${out?.error || 'something went wrong'}. Say so in a few words.`;
}
