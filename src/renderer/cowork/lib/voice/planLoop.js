/*
 * The v2 planner loop (ENG-5836 P3): a goal goes to the server's planner (POST /voice/v2/plan) with
 * the planner's view of the computer (main's plan_given), its actions run in main (run_actions: each
 * checked, asked and confirmed as a decided step is), and what happened goes back with the next view
 * until the planner has nothing left to do, asks, can't, or hands over (escalate). Anything the v2
 * planner can't serve answers {fallback: true}: the call starts the v1 task as before.
 */

/** Rounds of plan → act before the loop gives up (the planner sends up to 12 actions a round). */
export const PLAN_ROUNDS = 6;

export async function runPlan({ goal, app = '', nav, plan, stopped = () => false, log = null, onEvent = null, background = null }) {
  const attempts = [];
  const goalId = `g${Date.now().toString(36)}`;
  void Promise.resolve(nav('store_write', { kind: 'goal', by: 'conversation', text: goal, goal_id: goalId })).catch(() => {});
  for (let round = 0; round < PLAN_ROUNDS; round += 1) {
    if (stopped()) return { stopped: true };
    const view = await Promise.resolve(nav('plan_given', { app })).catch(() => null);
    if (!view?.given) return round ? { done: false, error: view?.error || 'no view' } : { fallback: true };
    const answer = await plan({ say: goal, given: { ...view.given, attempts: attempts.slice(-12) } });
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
