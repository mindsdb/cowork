import type { PageSummary } from './pages';

/* One group of the Library list: a work item's pages, or the project's pages
   that belong to no work item. */
export interface LibraryPageGroup {
  /* `item:<work item id>`, or `project` for the pages with no work item. */
  key: string;
  workItemId: string | null;
  /* The pages the list shows, in the order it shows them. */
  pages: PageSummary[];
  /* Every page of the group in the shown pill, before the filters. */
  total: number;
}

/* How one view orders its pages and groups. */
export interface LibraryOrder {
  /* Whether a page counts as unread, which puts it, and its group, first. */
  unread: (page: PageSummary) => boolean;
  /* A page's place in time; the greatest comes first. */
  rank: (page: PageSummary) => number;
}

function time(stamp: string | null | undefined): number {
  const at = stamp ? Date.parse(stamp) : NaN;
  return Number.isFinite(at) ? at : 0;
}

/* The listed pages: unread first, then the newest change first. */
export const LISTED_ORDER: LibraryOrder = {
  unread: page => !page.read_at,
  rank: page => time(page.updated_at),
};

/* The pages waiting for a reminder: the soonest reminder first. */
export const REMINDED_ORDER: LibraryOrder = {
  unread: () => false,
  rank: page => -time(page.remind_later?.until),
};

/* The archived pages: the newest archive first. A page the sidecar's list
   doesn't show as archived yet was archived just now. */
export const ARCHIVED_ORDER: LibraryOrder = {
  unread: () => false,
  rank: page => (page.trashed_at === null ? Number.MAX_SAFE_INTEGER : time(page.trashed_at)),
};

/* Groups the pages of the shown pill by their work item, and the pages with
   none under the project. A group lists only the pages `shows` lets through,
   and a group with none of them drops out. Groups with an unread page come
   first, then the group whose top page ranks highest, and the project's
   group always comes last. */
export function groupLibraryPages(
  pages: readonly PageSummary[], shows: (page: PageSummary) => boolean, order: LibraryOrder,
): LibraryPageGroup[] {
  const byKey = new Map<string, { workItemId: string | null; pages: PageSummary[] }>();
  for (const page of pages) {
    const key = page.work_item_id ? 'item:' + page.work_item_id : 'project';
    const group = byKey.get(key);
    if (group) group.pages.push(page);
    else byKey.set(key, { workItemId: page.work_item_id || null, pages: [page] });
  }
  const comparePages = (a: PageSummary, b: PageSummary) =>
    Number(order.unread(b)) - Number(order.unread(a)) || order.rank(b) - order.rank(a);
  const groups = [...byKey].map(([key, group]): LibraryPageGroup => ({
    key, workItemId: group.workItemId, total: group.pages.length, pages: group.pages.filter(shows).sort(comparePages),
  })).filter(group => group.pages.length > 0);
  const hasUnread = (group: LibraryPageGroup) => Number(group.pages.some(order.unread));
  /* A loop, not Math.max(...ranks): spreading a group of tens of thousands of
     pages as arguments overflows the call stack. */
  const top = (group: LibraryPageGroup) => {
    let best = -Infinity;
    for (const page of group.pages) best = Math.max(best, order.rank(page));
    return best;
  };
  return groups.sort((a, b) => Number(a.workItemId === null) - Number(b.workItemId === null)
    || hasUnread(b) - hasUnread(a) || top(b) - top(a));
}
