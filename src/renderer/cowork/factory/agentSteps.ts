import type { FactoryAsk } from './asks/types';
import type { WorkItem } from './workItems';
import type { StageStepDefinition, WorkItemEvent, WorkKind } from '../../../shared/factory-contract';

/* Mirrored in cowork-server's cowork/factory/stage_steps.py as
   DEFAULT_STEP_IDS: each flow agent's steps, in order, as its page's step row
   shows them. An agent whose skill declares its own steps carries the whole
   order on its row instead (InboxAgent.stage_steps). */
export const AGENT_STEPS: Readonly<Record<string, readonly string[]>> = {
  start_work: ['draft', 'ticket_draft', 'sign_off', 'create_ticket'],
  build: ['plan', 'code', 'sign_off'],
  review: ['fix_plan', 'push_fixes', 'sign_off'],
  debug: ['reproduce', 'find_cause', 'plan_fix', 'fix', 'sign_off'],
  answer: ['answer'],
  pr_review: ['read_ask', 'review', 'reconcile', 'draft_comments', 'sign_off', 'post'],
};

/* The steps `agent` runs on a work item of `kind`: Plan on a General
   item creates no ticket, and Review on a Debug item verifies the fix first. */
export function stepsFor(agent: string, kind?: WorkKind | null, declared?: readonly StageStepDefinition[] | null): readonly string[] {
  if (declared?.length) {
    // A Review launched before its last step went still holds it, and shownStep reads it as Sign-off.
    const steps = declared.map(step => step.id).filter(step => step !== 'ask_for_reviews');
    // Plan may pick General at sign-off, after its sequence was pinned.
    return agent === 'start_work' && kind === 'general' ? steps.filter(step => step !== 'create_ticket') : steps;
  }
  if (agent === 'start_work' && kind === 'general') return AGENT_STEPS.start_work.filter(step => step !== 'create_ticket');
  if (agent === 'review' && kind === 'debug') return ['verify', ...AGENT_STEPS.review];
  return AGENT_STEPS[agent] ?? [];
}

/* The stored choice completes Plan's create_ticket step even after linking.
   Only its label and the ticketless hand-off depend on the current link. */
export function skippedTicketAt(item: Pick<WorkItem, 'no_ticket_at' | 'sources'>): string | null {
  return item.no_ticket_at && !item.sources.some(source => source.provider === 'linear') ? item.no_ticket_at : null;
}

/** A skill's own display name. Built-in steps use the caller's locale. */
export function declaredLabel(steps: readonly StageStepDefinition[] | null | undefined, id: string): string | null {
  return steps?.find(step => step.id === id)?.label ?? null;
}

/* The declared stops the user approved, each with the time of the approval, or
   null where nothing here holds the time. Answered stops remain done while
   the agent is still on the same step. History is in sequence order. A fresh
   ask for the same step waits again. `earlier` holds the approvals the
   snapshot knows (InboxAgent.approved_stops), those given in the attempts this
   session continues included, whose events name another session. They hold
   while the history is behind, but not over an open ask of this session's own. */
export function answeredSkillStops(events: readonly WorkItemEvent[], sessionId: string,
  asks: readonly FactoryAsk[] = [], earlier: readonly string[] = []): ReadonlyMap<string, string | null> {
  const stepsByAsk = new Map<string, string>();
  const openings = new Map<string, number>();
  const waiting = new Set(asks.filter(ask => ask.session_id === sessionId && ask.kind === 'skill_stop' && ask.state === 'open').map(ask => ask.skill_step_id));
  const known = new Set(earlier.filter(step => !waiting.has(step)));
  const answered = new Map<string, string | null>([...known].map(step => [step, null]));
  for (const event of events) {
    const { ask_id, kind, skill_step_id, decision } = event.data;
    if (event.session_id !== sessionId || typeof ask_id !== 'string') continue;
    if (event.kind === 'ask.opened' && kind === 'skill_stop' && typeof skill_step_id === 'string') {
      stepsByAsk.set(ask_id, skill_step_id);
      openings.set(skill_step_id, event.seq);
      if (!known.has(skill_step_id)) answered.delete(skill_step_id);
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
    if (ask.opened_seq > previous && !known.has(id)) answered.delete(id);
    openings.set(id, ask.opened_seq);
    if (ask.state === 'answered' && ask.decision === 'continue_step' && !answered.get(id)) {
      answered.set(id, ask.answered_at ?? ask.closed_at ?? null);
    }
  }
  return answered;
}

/* The step to show for a stored `step`. A work item stored before a step went
   can still hold it. `picks` shows as the agent's first step, or as no step
   for an agent with none, and Review's `ask_for_reviews` as its Sign-off. */
export function shownStep(agent: string | null | undefined, kind: WorkKind | null | undefined, step: string | null): string | null {
  if (step === 'ask_for_reviews') return 'sign_off';
  if (step !== 'picks') return step;
  return (agent && stepsFor(agent, kind)[0]) || null;
}
