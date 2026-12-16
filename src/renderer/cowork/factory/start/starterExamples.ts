import type { WorkKind } from '../workItems';

/** A starter example: what the Start box gets when the user picks it. */
export interface StarterExample {
  kind: WorkKind;
  /** The keys of its row's label and of its sentence, in the factory catalog. */
  label: string;
  task: string;
}

/** Try it's own example, the sample's small fix. */
export const SMALL_FIX_EXAMPLE: StarterExample = { kind: 'small_fix', label: 'trySample.examples.smallFix', task: 'trySample.task' };

/** The sample project's examples, in the order the Start page lists them.
 *  Each sentence names files, or the pull request, that
 *  mindsdb/factory-sample keeps for it. */
export const STARTER_EXAMPLES: readonly StarterExample[] = [
  SMALL_FIX_EXAMPLE,
  { kind: 'feature', label: 'trySample.examples.feature', task: 'trySample.tasks.feature' },
  { kind: 'general', label: 'trySample.examples.general', task: 'trySample.tasks.general' },
  { kind: 'pr_review', label: 'trySample.examples.prReview', task: 'trySample.tasks.prReview' },
  { kind: 'debug', label: 'trySample.examples.debug', task: 'trySample.tasks.debug' },
];
