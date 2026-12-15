import type { FlowAgent, WorkKind } from '../../../shared/factory-contract';

/* The agents a kind of work runs, in order: Start work, then Build (Debug for
   a Debug), then Review; Start work then Answer for General; PR review alone;
   and Review alone for Fix my PR. A work item with no kind yet runs Start
   work alone, which picks the kind as it hands off. The Start box shows
   them, and the Inbox draws one bar segment for each. Mirrored as
   flow_agents in cowork-server's cowork/factory/handoffs.py. */
export function flowFor(kind: WorkKind | null): readonly FlowAgent[] {
  if (kind === null) return ['start_work'];
  if (kind === 'general') return ['start_work', 'answer'];
  if (kind === 'pr_review') return ['pr_review'];
  if (kind === 'pr_fix') return ['review'];
  return ['start_work', kind === 'debug' ? 'debug' : 'build', 'review'];
}
