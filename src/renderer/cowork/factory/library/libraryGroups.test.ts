import { describe, expect, it } from 'vitest';
import { LISTED_ORDER, groupLibraryPages } from './libraryGroups';
import type { PageSummary } from './pages';

const WORK_ITEM = '3f9a1c2e-7b4d-4c1a-9e2f-5a6b7c8d9e0f';

/* One listed page of a project's Library folder, read, changed `index`
   seconds after the first. */
function page(index: number, workItemId: string | null): PageSummary {
  return {
    page_id: 'pg_' + String(index).padStart(32, '0'), project_id: 'auth', project_name: 'Auth', kind: 'user_story',
    title: 'Note ' + index, path: 'notes/note-' + index + '.md', work_item_id: workItemId,
    work_item_title: workItemId ? 'Fix login' : null, writer_session_id: null, writer_flow_agent: null,
    read_at: '2026-12-03T12:00:00Z', asked: null, head_version: 1,
    updated_at: new Date(Date.UTC(2026, 11, 3) + index * 1000).toISOString(), trashed_at: null, file_missing: false,
  };
}

describe('groupLibraryPages', () => {
  /* 50,000 is the most Markdown files a project's Library folder lists. The
     test's own timeout sits above the time bound, so a slow grouping fails on
     the bound and not on the timeout. */
  it('groups 50,000 pages without throwing, in a generous time', { timeout: 30_000 }, () => {
    const pages = Array.from({ length: 50_000 }, (_, index) => page(index, index % 2 ? WORK_ITEM : null));
    const started = performance.now();
    const groups = groupLibraryPages(pages, () => true, LISTED_ORDER);
    expect(performance.now() - started).toBeLessThan(10_000);
    expect(groups.map(group => [group.key, group.total, group.pages.length])).toEqual([
      ['item:' + WORK_ITEM, 25_000, 25_000],
      ['project', 25_000, 25_000],
    ]);
    expect(groups[0].pages[0].page_id).toBe(page(49_999, WORK_ITEM).page_id);
  });

  /* A group's top rank comes from no call whose arguments grow with the
     group: a million arguments overflow the call stack even in a test
     worker, whose stack is larger than a window's. */
  it('ranks groups of a million pages each', () => {
    const pages = [
      ...Array<PageSummary>(1_000_000).fill(page(1, WORK_ITEM)),
      ...Array<PageSummary>(1_000_000).fill(page(2, 'item-newer')),
    ];
    const groups = groupLibraryPages(pages, () => true, LISTED_ORDER);
    expect(groups.map(group => [group.key, group.total])).toEqual([
      ['item:item-newer', 1_000_000],
      ['item:' + WORK_ITEM, 1_000_000],
    ]);
  });

  /* The newer item holds both the newest and the oldest page, so ranking a
     group by its oldest page would put it last. */
  it('puts the work item whose top page is newest first', () => {
    const older = 'item-older';
    const newer = 'item-newer';
    const groups = groupLibraryPages(
      [page(3, older), page(5, older), page(1, newer), page(9, newer), page(7, null)], () => true, LISTED_ORDER);
    expect(groups.map(group => group.key)).toEqual(['item:' + newer, 'item:' + older, 'project']);
  });
});
