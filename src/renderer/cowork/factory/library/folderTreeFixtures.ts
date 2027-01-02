/* The sidecar's answers for the Library list's folder group, for tests whose
   sidecar serves a list of pages: the folder group's level reads, and which
   pages a main list read with `folder_tree=true` leaves out. Names compare
   exactly, as a case-sensitive volume's do. */
import { FACTORY_LIBRARY_FOLDER_TREE_PATH, LIBRARY_FOLDER_LEVEL_MAX } from '../../../../shared/factory-contract';
import { isFolderTreePage, type FolderLevel, type FolderNode, type ListedFileKind, type PageSummary } from './pages';

/* Whether a main list read leaves the page out: it asked with
   `folder_tree=true` and the page shows in the folder group. */
export function leftForFolderTree(page: PageSummary, params: URLSearchParams): boolean {
  return params.get('folder_tree') === 'true' && isFolderTreePage(page);
}

/* A level's own files in the sidecar's order: unread first, then the newest
   change, then the page id, each descending. */
function levelOrder(a: PageSummary, b: PageSummary): number {
  return Number(!b.read_at) - Number(!a.read_at) || b.updated_at.localeCompare(a.updated_at) || b.page_id.localeCompare(a.page_id);
}

/* Each folder of the Library folder by its path, '' for its root: how many
   notes and images of the folder group it holds at any depth and how many
   notes are unread, its folders, and its own files of each kind in the
   sidecar's order. */
interface Levels {
  counts: Map<string, Pick<FolderNode, 'total' | 'unread' | 'images'>>;
  folders: Map<string, Map<string, FolderNode>>;
  own: Record<ListedFileKind, Map<string, PageSummary[]>>;
}

function indexLevels(pages: readonly PageSummary[], projectId: string): Levels {
  const levels: Levels = { counts: new Map(), folders: new Map(), own: { source: new Map(), image: new Map() } };
  for (const page of pages) {
    if (page.project_id !== projectId || !isFolderTreePage(page)) continue;
    const parts = page.path.split('/');
    const image = page.kind === 'image';
    const count = (held: Pick<FolderNode, 'total' | 'unread' | 'images'>) => {
      held.images += image ? 1 : 0;
      held.total += image ? 0 : 1;
      held.unread += image || page.read_at ? 0 : 1;
    };
    const ownOfKind = levels.own[image ? 'image' : 'source'];
    for (let depth = 0; depth < parts.length; depth += 1) {
      const dir = parts.slice(0, depth).join('/');
      const counts = levels.counts.get(dir) ?? { total: 0, unread: 0, images: 0 };
      count(counts);
      levels.counts.set(dir, counts);
      if (depth === parts.length - 1) {
        const own = ownOfKind.get(dir) ?? [];
        own.push(page);
        ownOfKind.set(dir, own);
        continue;
      }
      const name = parts[depth];
      const folders = levels.folders.get(dir) ?? new Map<string, FolderNode>();
      const node = folders.get(name) ?? { name, path: parts.slice(0, depth + 1).join('/'), total: 0, unread: 0, images: 0 };
      count(node);
      folders.set(name, node);
      levels.folders.set(dir, folders);
    }
  }
  for (const own of [...levels.own.source.values(), ...levels.own.image.values()]) own.sort(levelOrder);
  return levels;
}

/* The last index of each pages list, so a harness that answers thousands of
   level reads indexes its pages once. A list that grows, or another list,
   indexes again. */
const indexed = new WeakMap<readonly PageSummary[], { length: number; projectId: string; levels: Levels }>();

/* The level `url` reads from `pages`, or null for any other route. The
   cursor is the index of the next file in the level's order, as text.
   `folderName` names the project's Library folder, and `away` says the
   folder is missing on disk. */
export function folderLevelAnswer(
  pages: readonly PageSummary[], url: string, { folderName = 'notes', away = false } = {},
): Response | null {
  const { pathname, searchParams } = new URL(url);
  if (!pathname.endsWith(FACTORY_LIBRARY_FOLDER_TREE_PATH.replace(/^\/api\/v1/, ''))) return null;
  const projectId = searchParams.get('project_id') ?? '';
  let cached = indexed.get(pages);
  if (!cached || cached.length !== pages.length || cached.projectId !== projectId) {
    cached = { length: pages.length, projectId, levels: indexLevels(pages, projectId) };
    indexed.set(pages, cached);
  }
  const { counts, folders, own } = cached.levels;
  const dir = searchParams.get('dir') ?? '';
  const limit = Math.min(Number(searchParams.get('limit') ?? 200), LIBRARY_FOLDER_LEVEL_MAX);
  const start = Number(searchParams.get('after') ?? 0);
  const kind: ListedFileKind = searchParams.get('kind') === 'image' ? 'image' : 'source';
  const files = own[kind].get(dir) ?? [];
  const level: FolderLevel = {
    dir, folder_name: folderName, ...counts.get(dir) ?? { total: 0, unread: 0, images: 0 }, away,
    folders: [...folders.get(dir)?.values() ?? []].filter(node => (kind === 'image' ? node.images : node.total) > 0)
      .map(node => ({ ...node })).sort((a, b) => a.name.localeCompare(b.name)),
    pages: files.slice(start, start + limit), next: start + limit < files.length ? String(start + limit) : null,
  };
  return Response.json(level);
}
