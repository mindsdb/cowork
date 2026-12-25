import { useSyncExternalStore } from 'react';

/* The pages with an edit whose text has focus, each with how many views hold
   it. The user may be typing there, in any pane, and text half changed can
   lose a thread's words for a moment, so nothing records a thread as
   orphaned meanwhile. */
const focused = new Map<string, number>();
const listeners = new Set<() => void>();

/* Counts an edit's text as focused until the call it returns. */
export function holdPageEditFocus(pageId: string): () => void {
  const change = (by: number) => {
    const count = (focused.get(pageId) ?? 0) + by;
    if (count > 0) focused.set(pageId, count);
    else focused.delete(pageId);
    for (const listener of [...listeners]) listener();
  };
  change(1);
  let held = true;
  return () => {
    if (held) change(-1);
    held = false;
  };
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/* Whether the text of an edit of the page has focus, in any pane. */
export function usePageEditFocus(pageId: string): boolean {
  return useSyncExternalStore(subscribe, () => focused.has(pageId));
}
