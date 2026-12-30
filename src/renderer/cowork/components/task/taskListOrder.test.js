// Search and sort shared by the Tasks page and a project's task list (ENG-4937).
import { describe, it, expect } from 'vitest';

import { orderTaskRows, selectableTaskId } from './taskListOrder';

const row = (id, title, updatedAt, project = '') => ({ kind: 'task', task: { id, title, updatedAt, project } });
const ROWS = [
  row('1', 'Beta notes', '2026-09-01T00:00:00Z', 'ops'),
  row('2', 'alpha report', '2026-10-01T00:00:00Z', 'metrics'),
  row('3', 'Gamma plan', '2026-08-01T00:00:00Z', 'metrics'),
];
const metaOf = (r) => ({ title: r.task.title, project: r.task.project, updatedAt: r.task.updatedAt });
const ids = (rows) => rows.map((r) => r.task.id);

describe('orderTaskRows', () => {
  it('defaults to most recent first', () => {
    expect(ids(orderTaskRows(ROWS, { metaOf }))).toEqual(['2', '1', '3']);
  });

  it('sorts by name, and falls back to recent for an unknown sort', () => {
    expect(ids(orderTaskRows(ROWS, { metaOf, sort: 'name' }))).toEqual(['2', '1', '3']);
    expect(ids(orderTaskRows(ROWS, { metaOf, sort: 'nope' }))).toEqual(['2', '1', '3']);
  });

  it('sorts by project, then recent within a project', () => {
    expect(ids(orderTaskRows(ROWS, { metaOf, sort: 'project' }))).toEqual(['2', '3', '1']);
  });

  it('searches title and project, ignoring case and surrounding space', () => {
    expect(ids(orderTaskRows(ROWS, { metaOf, query: '  ALPHA ' }))).toEqual(['2']);
    expect(ids(orderTaskRows(ROWS, { metaOf, query: 'metrics' }))).toEqual(['2', '3']);
  });

  it('applies `keep` on top of the search', () => {
    const keep = (_r, meta) => meta.project === 'metrics';
    expect(ids(orderTaskRows(ROWS, { metaOf, keep, query: 'plan' }))).toEqual(['3']);
  });

  it('does not reorder the input array', () => {
    const input = [...ROWS];
    orderTaskRows(input, { metaOf, sort: 'name' });
    expect(ids(input)).toEqual(['1', '2', '3']);
  });
});

describe('selectableTaskId', () => {
  it('selects lone tasks only, never a schedule group', () => {
    expect(selectableTaskId(row('7', 'x'))).toBe('7');
    expect(selectableTaskId({ kind: 'group', scheduledId: 's1', runs: [] })).toBeNull();
    expect(selectableTaskId(null)).toBeNull();
  });
});
