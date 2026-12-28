/*
 * Which of an answer's stop reasons the person sees. `incompleteReason` is
 * response.completed's incomplete_details.reason, or user_stopped after a
 * Stop. The API keeps carrying every reason; only these reach the screen.
 *
 * A limit the person can act on, a question left open, a refusal, the content filter and
 * their own Stop are shown. The completion check's own endings (stuck, no
 * verdict, continuations spent, repeated failures) and any reason added later
 * are not: the answer's text already explains what happened.
 */

const SHOWN = new Set([
  'spend_ceiling',
  'round_cap',
  'time_limit',
  'question_unanswered',
  'task_refused',
  'partial_refusal',
  'content_filter',
  'user_stopped',
]);

// Hidden endings whose answer says the work isn't done, so offering next
// steps under it would contradict it.
const UNFINISHED = new Set(['handback_stuck', 'handback_budget', 'retry_exhausted']);

/** The reason to show under the answer, or null when it stays internal. */
export function shownStopReason(reason?: string | null) {
  return reason && SHOWN.has(reason) ? reason : null;
}

/** Whether the answer itself says its work isn't done. */
export function stoppedUnfinished(reason?: string | null) {
  return !!reason && (SHOWN.has(reason) || UNFINISHED.has(reason));
}

/**
 * Whether a turn that ended with no answer text still gets its row: it made an
 * artifact, or the person should see why it stopped. A Stop before any work
 * leaves nothing to explain.
 */
export function keepsTurnWithoutText(
  reason: string | null | undefined,
  steps?: readonly { badge?: string }[] | null,
) {
  if (steps?.some((s) => s?.badge === 'Artifact')) return true;
  if (reason === 'user_stopped') return !!steps?.length;
  return !!shownStopReason(reason);
}
