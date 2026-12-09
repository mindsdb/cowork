import type { FlowAgent, WorkKind } from '../../../shared/factory-contract';

/* The agents a kind of work runs, in order: Start work, then Build (Debug for
   a Debug), then Review; Start work then Answer for General; and PR review
   alone. The Start box shows them, and the Inbox draws one bar segment for
   each. */
export function flowFor(kind: WorkKind): readonly FlowAgent[] {
  if (kind === 'general') return ['start_work', 'answer'];
  if (kind === 'pr_review') return ['pr_review'];
  return ['start_work', kind === 'debug' ? 'debug' : 'build', 'review'];
}
