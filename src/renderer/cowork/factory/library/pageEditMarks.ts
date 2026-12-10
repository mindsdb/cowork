import { useSyncExternalStore } from 'react';

/*
 * What a workspace tab's page edit holds that isn't saved yet, which the tab
 * shows as a dot after its label. The mark belongs to the tab that holds the
 * edit, so another tab that shows the page, such as one in Read in the other
 * pane, shows none. `unsaved`: the draft holds a change no save carried, a
 * failed save's included. `saving`: a save of the text on screen is on its
 * way. An edit that holds nothing to save, or one outside the workspace, has
 * no mark.
 */
export type PageEditMark = 'unsaved' | 'saving';

/* A tab's mark, and the edit that set it. */
interface MarkEntry {
  owner: object;
  mark: PageEditMark;
}

const entries = new Map<string, MarkEntry>();
/* Each tab's mark, rebuilt on every change, so a reader can tell a change by
   the map it gets. */
let snapshot: ReadonlyMap<string, PageEditMark> = new Map();
const listeners = new Set<() => void>();

/* Records the mark `owner`, one page edit, sets on the tab `tabKey` names, or
   clears it with null. An edit that finished, while the tab's next edit
   opened, clears only a mark it set itself. */
export function setTabEditMark(tabKey: string, owner: object, mark: PageEditMark | null): void {
  const entry = entries.get(tabKey);
  if (mark === null) {
    if (entry?.owner !== owner) return;
    entries.delete(tabKey);
  } else {
    if (entry?.owner === owner && entry.mark === mark) return;
    entries.set(tabKey, { owner, mark });
  }
  snapshot = new Map([...entries].map(([key, { mark: tabMark }]) => [key, tabMark]));
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/* Every workspace tab's mark, keyed by the tab. */
export function useTabEditMarks(): ReadonlyMap<string, PageEditMark> {
  return useSyncExternalStore(subscribe, () => snapshot);
}
