import { expect, it } from 'vitest';
import { folderCount, folderTreeRows, type FolderTreeRow } from './libraryFolderTree';
import type { FolderLevel, PageSummary } from './pages';
import type { LoadedLevel } from './useLibraryPages';

const page = (page_id: string, path: string, read = true) =>
  ({ page_id, path, read_at: read ? '2026-12-01T00:00:00Z' : null }) as PageSummary;
function loaded(dir: string, level: Partial<FolderLevel>, pages: PageSummary[] = [], next: string | null = null): [string, LoadedLevel] {
  const full: FolderLevel = { dir, folder_name: 'notes', total: 0, unread: 0, images: 0, away: false, folders: [], pages, next, ...level };
  return [dir, { kind: 'source', level: full, pages, next, read: 1 }];
}
const keys = (rows: FolderTreeRow[]) => rows.map(row => `${row.depth}:${row.key}`);
const root = loaded('', {
  total: 6, unread: 2,
  folders: [{ name: 'design', path: 'design', total: 2, unread: 0, images: 0 }, { name: 'reports', path: 'reports', total: 3, unread: 2, images: 0 }],
}, [page('top', 'top.md')]);

it('draws each level\'s folders, then each open folder\'s rows under it, then the level\'s own files', () => {
  const levels = new Map([root, loaded('reports', {
    total: 3, unread: 2, folders: [{ name: '2026', path: 'reports/2026', total: 1, unread: 1, images: 0 }],
  }, [page('r1', 'reports/one.md', false), page('r2', 'reports/two.md')], 'next-1')]);
  const rows = folderTreeRows({ kind: 'source', levels, open: new Set(['reports']), shows: () => true, unreadOnly: false });
  expect(keys(rows)).toEqual([
    '0:folder:design', '0:folder:reports', '1:folder:reports/2026', '1:r1', '1:r2', '1:more:reports', '0:top',
  ]);
  expect(rows.find(row => row.key === 'folder:reports')).toMatchObject({ open: true });
});

it('stands in for an opened folder whose first part hasn\'t landed', () => {
  const rows = folderTreeRows({ kind: 'source', levels: new Map([root]), open: new Set(['design']), shows: () => true, unreadOnly: false });
  expect(keys(rows)).toEqual(['0:folder:design', '1:opening:design', '0:folder:reports', '0:top']);
});

it('leaves out a page the list doesn\'t show, as one whose archive runs', () => {
  const rows = folderTreeRows({ kind: 'source', levels: new Map([root]), open: new Set(), shows: shown => shown.page_id !== 'top', unreadOnly: false });
  expect(keys(rows)).toEqual(['0:folder:design', '0:folder:reports']);
});

it('shows only unread folders and files under Show: unread only, and reads no part past the last unread file', () => {
  const levels = new Map([root, loaded('reports', { total: 3, unread: 2 },
    [page('r1', 'reports/one.md', false), page('r2', 'reports/two.md')], 'next-1')]);
  const rows = folderTreeRows({ kind: 'source', levels, open: new Set(['reports']), shows: () => true, unreadOnly: true });
  expect(keys(rows)).toEqual(['0:folder:reports', '1:r1']);
  // Every file loaded so far is unread, so the next part may hold more.
  const unreadOnly = new Map([root, loaded('reports', { total: 3, unread: 2 }, [page('r1', 'reports/one.md', false)], 'next-1')]);
  expect(keys(folderTreeRows({ kind: 'source', levels: unreadOnly, open: new Set(['reports']), shows: () => true, unreadOnly: true })))
    .toEqual(['0:folder:reports', '1:r1', '1:more:reports']);
});

it('counts a folder\'s pages, or its unread ones under Show: unread only', () => {
  expect(folderCount({ total: 5, unread: 2, images: 3 }, 'source', false)).toBe(5);
  expect(folderCount({ total: 5, unread: 2, images: 3 }, 'source', true)).toBe(2);
});

it('counts a folder\'s images, which are never unread, and shows a folder that holds only images', () => {
  expect(folderCount({ total: 5, unread: 2, images: 3 }, 'image', false)).toBe(3);
  expect(folderCount({ total: 5, unread: 2, images: 3 }, 'image', true)).toBe(3);
  const levels = new Map([loaded('', {
    total: 2, images: 4,
    folders: [{ name: 'design', path: 'design', total: 2, unread: 0, images: 0 }, { name: 'shots', path: 'shots', total: 0, unread: 0, images: 3 }],
  }, [page('image', 'overview.png')])]);
  const view = { levels, open: new Set<string>(), shows: () => true, unreadOnly: false };
  expect(keys(folderTreeRows({ ...view, kind: 'image' }))).toEqual(['0:folder:shots', '0:image']);
  expect(keys(folderTreeRows({ ...view, kind: 'source' }))).toEqual(['0:folder:design', '0:image']);
});

it('stands in for the root while no level of the shown kind has landed', () => {
  expect(keys(folderTreeRows({ kind: 'image', levels: new Map(), open: new Set(), shows: () => true, unreadOnly: false })))
    .toEqual(['0:opening:']);
});
