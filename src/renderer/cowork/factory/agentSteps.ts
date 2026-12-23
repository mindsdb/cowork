import type { FactoryAsk } from './asks/types';
import type { StageStepDefinition, WorkItemEvent, WorkKind } from '../../../shared/factory-contract';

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

/* The steps `agent` runs on a work item of `kind`: Plan on a General
   item creates no ticket, and Review on a Debug item verifies the fix first. */
export function stepsFor(agent: string, kind?: WorkKind | null, declared?: readonly StageStepDefinition[] | null): readonly string[] {
  if (declared?.length) {
    const steps = declared.map(step => step.id);
    // Plan may pick General at sign-off, after its sequence was pinned.
    return agent === 'start_work' && kind === 'general' ? steps.filter(step => step !== 'create_ticket') : steps;
  }
  if (agent === 'start_work' && kind === 'general') return AGENT_STEPS.start_work.filter(step => step !== 'create_ticket');
  if (agent === 'review' && kind === 'debug') return ['verify', ...AGENT_STEPS.review];
  return AGENT_STEPS[agent] ?? [];
}

/** A skill's own display name. Built-in steps use the caller's locale. */
export function declaredLabel(steps: readonly StageStepDefinition[] | null | undefined, id: string): string | null {
  return steps?.find(step => step.id === id)?.label ?? null;
}

/* Answered stops remain done while the agent is still on the same step.
   History is in sequence order. A fresh ask for the same step waits again. */
export function answeredSkillStops(events: readonly WorkItemEvent[], sessionId: string,
  asks: readonly FactoryAsk[] = []): ReadonlyMap<string, string | null> {
  const stepsByAsk = new Map<string, string>();
  const openings = new Map<string, number>();
  const answered = new Map<string, string | null>();
  for (const event of events) {
    const { ask_id, kind, skill_step_id, decision } = event.data;
    if (event.session_id !== sessionId || typeof ask_id !== 'string') continue;
    if (event.kind === 'ask.opened' && kind === 'skill_stop' && typeof skill_step_id === 'string') {
      stepsByAsk.set(ask_id, skill_step_id);
      openings.set(skill_step_id, event.seq);
      answered.delete(skill_step_id);
    } else if (event.kind === 'ask.answered' && decision === 'continue_step') {
      const step = stepsByAsk.get(ask_id);
      if (step) answered.set(step, event.at);
    }
  }
  // The window records the accepted answer before work-item history refreshes.
  // An older opening may still be in the snapshot until that read finishes.
  for (const ask of asks) {
    const id = ask.skill_step_id;
    if (ask.session_id !== sessionId || ask.kind !== 'skill_stop' || !id || ask.opened_seq == null) continue;
    const previous = openings.get(id) ?? -1;
    if (ask.opened_seq < previous) continue;
    if (ask.opened_seq > previous) answered.delete(id);
    openings.set(id, ask.opened_seq);
    if (ask.state === 'answered' && ask.decision === 'continue_step' && !answered.has(id)) {
      answered.set(id, ask.answered_at ?? ask.closed_at ?? null);
    }
  }
  return answered;
}

/* The step to show for a stored `step`. No agent has a Picks step, but a work
   item stored before it went can still hold `picks`, which shows as the
   agent's first step, or as no step for an agent with none. */
export function shownStep(agent: string | null | undefined, kind: WorkKind | null | undefined, step: string | null): string | null {
  if (step !== 'picks') return step;
  return (agent && stepsFor(agent, kind)[0]) || null;
}
