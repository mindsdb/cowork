// When an Anton turn ends, for a voice call waiting on its answer (prototype).
//
// The app's send paths start a turn and return; its answer arrives in the
// stream's onDone or onError. Those report here, by every id the task had
// during the turn (a new task is renamed to the server's id), and a call that
// sent the turn waits for the report that names its task.

// The error a turn ends with when it was stopped.
export const TURN_STOPPED = 'The task was stopped.';

type TurnEnd = { content: string; error: string | null; finalId: string };
type Waiter = { taskId: string; resolve: (end: TurnEnd) => void };

const waiters = new Set<Waiter>();

/**
 * Resolves with `{ content, error, finalId }` at the next end of a turn of
 * `taskId`. `cancel()` stops waiting.
 */
export function waitForTurnEnd(taskId: string) {
  let waiter: Waiter;
  const promise = new Promise<TurnEnd>((resolve) => {
    waiter = { taskId, resolve };
    waiters.add(waiter);
  });
  return { promise, cancel: () => waiters.delete(waiter) };
}

type TurnListener = (ids: string[], end: Pick<TurnEnd, 'content' | 'error'>) => void;
const listeners = new Set<TurnListener>();
/** Every turn's end, in any task: `listener(ids, {content, error})`. Returns the unsubscribe. */
export function onAnyTurnEnd(listener: TurnListener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Called by the send paths' onDone and onError with each id the task had. */
export function reportTurnEnd(
  ids: readonly (string | null | undefined)[],
  { content = '', error = null, finalId = null }: { content?: string; error?: string | null; finalId?: string | null } = {},
) {
  const named = new Set((ids || []).filter((id): id is string => Boolean(id)));
  for (const listener of [...listeners]) { try { listener([...named], { content, error }); } catch { /* a listener never stops the others */ } }
  for (const waiter of [...waiters]) {
    if (!named.has(waiter.taskId)) continue;
    waiters.delete(waiter);
    waiter.resolve({ content, error, finalId: finalId || waiter.taskId });
  }
}
