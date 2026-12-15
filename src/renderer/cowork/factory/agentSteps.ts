import type { WorkKind } from '../../../shared/factory-contract';

/* Mirrored in cowork-server's cowork/factory/handoffs.py as AGENT_STEPS:
   each flow agent's steps, in order, as its page's step row shows them. */
const AGENT_STEPS: Readonly<Record<string, readonly string[]>> = {
  start_work: ['draft', 'ticket_draft', 'sign_off', 'create_ticket'],
  build: ['plan', 'code', 'sign_off'],
  review: ['fix_plan', 'push_fixes', 'sign_off', 'ask_for_reviews'],
  debug: ['reproduce', 'find_cause', 'plan_fix', 'fix', 'sign_off'],
  answer: ['answer'],
  pr_review: ['read_ask', 'review', 'reconcile', 'draft_comments', 'sign_off', 'post'],
};

/* The steps `agent` runs on a work item of `kind`: Start work on a General
   item creates no ticket, and Review on a Debug item verifies the fix first. */
export function stepsFor(agent: string, kind?: WorkKind | null): readonly string[] {
  if (agent === 'start_work' && kind === 'general') return AGENT_STEPS.start_work.filter(step => step !== 'create_ticket');
  if (agent === 'review' && kind === 'debug') return ['verify', ...AGENT_STEPS.review];
  return AGENT_STEPS[agent] ?? [];
}

/* The step to show for a stored `step`. No agent has a Picks step, but a work
   item stored before it went can still hold `picks`, which shows as the
   agent's first step, or as no step for an agent with none. */
export function shownStep(agent: string | null | undefined, kind: WorkKind | null | undefined, step: string | null): string | null {
  if (step !== 'picks') return step;
  return (agent && stepsFor(agent, kind)[0]) || null;
}
