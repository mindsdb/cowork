// Search and sort for task lists: the Tasks page and a project's task list
// (ENG-4937). Rows are groupScheduleRuns' output; `metaOf(row)` gives the
// `{ title, project, updatedAt }` each list reads from its rows, since only
// the Tasks page knows a schedule's project.

import { ts } from './TaskRows';

type Meta = { title?: string; project?: string; updatedAt?: string | number | null };
type Compare = (a: Meta, b: Meta) => number;

export const TASK_SORTS: Record<string, Compare> = {
  recent: (a, b) => ts(b.updatedAt) - ts(a.updatedAt),
  name: (a, b) => (a.title || '').localeCompare(b.title || ''),
  project: (a, b) => {
    const pa = (a.project || '').toLowerCase();
    const pb = (b.project || '').toLowerCase();
    if (pa !== pb) return pa.localeCompare(pb);
    return ts(b.updatedAt) - ts(a.updatedAt);
  },
};

/** Rows whose title or project holds `query`, in `sort` order (`recent` when
 *  the sort is unknown). `keep(row, meta)` narrows further (a project filter). */
export function orderTaskRows<T>(rows: readonly T[], { query = '', sort = 'recent', metaOf, keep }: {
  query?: string;
  sort?: string;
  metaOf: (row: T) => Meta;
  keep?: (row: T, meta: Meta) => boolean;
}) {
  const q = (query || '').trim().toLowerCase();
  const withMeta = (rows || []).map((row) => ({ row, meta: metaOf(row) }));
  const matching = withMeta.filter(({ row, meta }) => {
    if (q) {
      const haystack = [meta.title, meta.project].filter(Boolean).join(' ').toLowerCase();
      if (!haystack.includes(q)) return false;
    }
    return keep ? keep(row, meta) : true;
  });
  const cmp = TASK_SORTS[sort] || TASK_SORTS.recent;
  return matching.sort((a, b) => cmp(a.meta, b.meta)).map(({ row }) => row);
}

/** A row's selection id: lone tasks only. A schedule's runs open the schedule
 *  and aren't selected from a list. */
export function selectableTaskId(row: { kind: string; task?: { id?: string | number } } | null) {
  return row?.kind === 'task' && row.task?.id ? String(row.task.id) : null;
}
