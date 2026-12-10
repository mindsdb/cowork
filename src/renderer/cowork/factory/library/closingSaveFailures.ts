/*
 * The closing saves that failed once their page's editor was gone. Nothing
 * on the page is left to say so: the draft stays in the window, and the page
 * restores it when it opens again. The workspace, which outlives its pages,
 * listens and shows a toast for each.
 */

/* One failed closing save. `id` names the failure, so its toast shows once. */
export interface ClosingSaveFailure {
  id: string;
  pageId: string;
  /* The page's title, which the toast names. */
  title: string;
}

const listeners = new Set<(failure: ClosingSaveFailure) => void>();

export function reportClosingSaveFailure(failure: ClosingSaveFailure): void {
  for (const listener of listeners) listener(failure);
}

/* Calls `listener` with each failure reported from now on. Answers the call
   that stops it. */
export function onClosingSaveFailure(listener: (failure: ClosingSaveFailure) => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
