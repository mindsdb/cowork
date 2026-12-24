import type { FolderNode, ListedFileKind, PageSummary } from './pages';
import type { LoadedLevel } from './useLibraryPages';

/* One row of the Library list's folder group, which draws the project's own
   Library folder as one flat list: a folder, folded or open, a page, the row
   that reads a level's next part as it comes into view, or the row that
   stands in for a level until its first part lands: an opened folder's, or
   the root's while the group changes its kind. `depth` is how
   many folders the row sits inside, 0 for the Library folder's own root. */
export type FolderTreeRow =
  | { kind: 'folder'; key: string; depth: number; node: FolderNode; open: boolean }
  | { kind: 'page'; key: string; depth: number; page: PageSummary }
  | { kind: 'more'; key: string; depth: number; dir: string; level: LoadedLevel }
  | { kind: 'opening'; key: string; depth: number; dir: string };

/* What the folder group shows of the loaded levels. */
export interface FolderTreeView {
  /* The kind of file the group shows: the folder's notes, or its images. */
  kind: ListedFileKind;
  /* Each loaded level by its path, '' for the Library folder's root. */
  levels: ReadonlyMap<string, LoadedLevel>;
  open: ReadonlySet<string>;
  /* Whether the list shows a loaded page, as an archive the window shows
     first takes it away. */
  shows: (page: PageSummary) => boolean;
  /* "Show: unread only": a folder shows only while it holds an unread page,
     and a level only its unread files. Always false for images, which are
     never unread. */
  unreadOnly: boolean;
}

/* How many files of the shown kind a folder holds: its images, or its notes
   in the shown read state. */
export function folderCount(node: Pick<FolderNode, 'total' | 'unread' | 'images'>, kind: ListedFileKind, unreadOnly: boolean): number {
  if (kind === 'image') return node.images;
  return unreadOnly ? node.unread : node.total;
}

/* The folder group's rows, in the order the list draws them: each level's
   folders by name, each open folder's rows under it, then the level's own
   files, unread first and then the newest change first, as the sidecar
   orders them, and last a row that reads the level's next part. Under
   "Show: unread only" a level's unread files come first, so once a read one
   loads, no unread file follows, and the level reads no further part. */
export function folderTreeRows({ kind, levels, open, shows, unreadOnly }: FolderTreeView): FolderTreeRow[] {
  const rows: FolderTreeRow[] = [];
  function addLevel(dir: string, depth: number) {
    const loaded = levels.get(dir);
    if (!loaded) {
      rows.push({ kind: 'opening', key: 'opening:' + dir, depth, dir });
      return;
    }
    for (const node of loaded.level.folders) {
      if (folderCount(node, kind, unreadOnly) === 0) continue;
      const isOpen = open.has(node.path);
      rows.push({ kind: 'folder', key: 'folder:' + node.path, depth, node, open: isOpen });
      if (isOpen) addLevel(node.path, depth + 1);
    }
    let lastRead = false;
    for (const page of loaded.pages) {
      lastRead = Boolean(page.read_at);
      if (!shows(page) || (unreadOnly && page.read_at)) continue;
      rows.push({ kind: 'page', key: page.page_id, depth, page });
    }
    if (loaded.next && !(unreadOnly && lastRead)) rows.push({ kind: 'more', key: 'more:' + dir, depth, dir, level: loaded });
  }
  addLevel('', 0);
  return rows;
}
