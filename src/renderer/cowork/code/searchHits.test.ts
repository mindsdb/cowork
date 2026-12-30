import { describe, expect, it } from 'vitest';
import type { CodingSession } from './api';
import { codeTaskHits } from './searchHits';

const task = (id: string, title: string, updatedAt: string, extra: Partial<CodingSession> = {}): CodingSession => ({
  schema_version: 1,
  id,
  title,
  engine_id: 'codex',
  engine_adapter_version: '1',
  model: 'fable',
  permission_mode: 'supervised',
  status: 'completed',
  source_path: `/work/${id}`,
  workspace_path: `/work/${id}-cowork`,
  workspace_kind: 'git_worktree',
  repository_root: '/work/billing',
  source_dirty: false,
  event_count: 0,
  created_at: updatedAt,
  updated_at: updatedAt,
  ...extra,
});
const labels = { untitled: 'Untitled task', archivedLabel: 'Archived' };

describe('codeTaskHits', () => {
  const sessions = [
    task('a', 'Fix invoice rounding', '2026-12-01T00:00:00Z', { archived: true }),
    task('b', 'Invoice export', '2026-11-01T00:00:00Z'),
    task('c', 'Refactor login', '2026-12-10T00:00:00Z'),
    task('d', '', '2026-12-05T00:00:00Z', { repository_root: '/work/invoices' }),
  ];

  it('finds nothing until something is typed', () => {
    expect(codeTaskHits(sessions, '  ', labels)).toEqual([]);
  });

  it('matches title or project, current work first, archived last and marked', () => {
    const hits = codeTaskHits(sessions, 'INVOICE', labels);
    expect(hits.map((h) => h.id)).toEqual(['d', 'b', 'a']);
    expect(hits[0]).toMatchObject({ type: 'code-task', title: 'Untitled task', subtitle: 'invoices', archived: false });
    expect(hits[2]).toMatchObject({ subtitle: 'billing · Archived', archived: true });
  });

  it('caps the list', () => {
    expect(codeTaskHits(sessions, 'i', { ...labels, limit: 2 })).toHaveLength(2);
  });
});
