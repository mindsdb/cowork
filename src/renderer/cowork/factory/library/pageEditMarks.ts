import { useSyncExternalStore } from 'react';

/*
 * What a workspace view's page edit holds that isn't saved yet, which the
 * active tab's breadcrumb shows as a dot after the view's name. The mark belongs to
 * the view that holds the edit. `unsaved`: the draft holds a change no save
 * carried, a failed save's included. `saving`: a save of the text on screen
 * is on its way. An edit that holds nothing to save, or one outside the
 * workspace, has no mark.
 */
export type PageEditMark = 'unsaved' | 'saving';

/* A view's mark, and the edit that set it. */
interface MarkEntry {
  owner: object;
  mark: PageEditMark;
}

const entries = new Map<string, MarkEntry>();
/* Each view's mark, rebuilt on every change, so a reader can tell a change by
   the map it gets. */
let snapshot: ReadonlyMap<string, PageEditMark> = new Map();
const listeners = new Set<() => void>();

/* Records the mark `owner`, one page edit, sets on the view `viewKey` names,
   or clears it with null. An edit that finished, while the view's next edit
   opened, clears only a mark it set itself. */
export function setViewEditMark(viewKey: string, owner: object, mark: PageEditMark | null): void {
  const entry = entries.get(viewKey);
  if (mark === null) {
    if (entry?.owner !== owner) return;
    entries.delete(viewKey);
  } else {
    if (entry?.owner === owner && entry.mark === mark) return;
    entries.set(viewKey, { owner, mark });
  }
  snapshot = new Map([...entries].map(([key, { mark: viewMark }]) => [key, viewMark]));
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/* Every workspace view's mark, keyed by the view. */
export function useViewEditMarks(): ReadonlyMap<string, PageEditMark> {
  return useSyncExternalStore(subscribe, () => snapshot);
}
