/*
 * The two reads a work item's page makes beyond the Inbox's snapshot: the
 * Library pages on the work item, which nest under their writers, and the
 * description's versions that agents saved, with each block each added, for
 * Activity and the description's labels. The page list reads again when the
 * Inbox reports a Library file change that may touch it (workItemPagesRead)
 * and when a version names a page it shows, and the description's versions
 * when the Inbox reports one that may touch them (workItemFileRead), so a
 * finding an agent saves, or a note it appends to the description, shows
 * with no reload.
 * A saved version never changes, so the page compares each version with the
 * one before it once, keeps the blocks it found, and then reads only the
 * version list and the versions saved since. It keeps the blocks of the
 * versions the description shows and one body, so an open page holds no
 * more as agents keep appending. A failed read keeps the last answer it had,
 * says it failed only when it has none, and reads again on `retry`.
 */
import { useCallback, useEffect, useState } from 'react';
import { listVersions, listWorkItemPages, readVersion, type PageSummary } from '../library/pages';
import { addedBlocks, type AddedBlock, type DescriptionChange } from './workItemView';

export interface Read<T> {
  value: T;
  failed: boolean;
  retry: () => void;
}

/* A read's own retry: a count the read's effect also waits on. */
function useRetry(): [number, () => void] {
  const [attempt, setAttempt] = useState(0);
  return [attempt, useCallback(() => setAttempt(previous => previous + 1), [])];
}

/* How many of the newest versions agents saved the page reads, each once.
   An older agent version keeps no label in the description and no row in
   Activity, and the Versions panel still names its writer. */
export const DESCRIPTION_VERSIONS = 50;

const NO_WRITES: ReadonlyMap<string, number> = new Map();

/* The Library pages on a work item. The list reads again when `fileRead`
   moves, and when `writtenPages`, the Inbox's count of the versions saved to
   each page (LibraryWrites), moves for a page the list shows: an agent
   started to update one of the work item's pages saves under its own work
   item, so only the page's id ties its save to this list. */
export function useWorkItemPages(projectId: string, workItemId: string, fileRead: number | undefined,
  writtenPages: ReadonlyMap<string, number> = NO_WRITES): Read<PageSummary[]> {
  const [read, setRead] = useState<{ key: string; pages: PageSummary[]; failed: boolean }>({ key: '', pages: [], failed: false });
  const [attempt, retry] = useRetry();
  const key = projectId + '\n' + workItemId;
  const current = read.key === key;
  /* How many changes of `writtenPages` moved the count of a page the list
     shows. It follows the prop during render, React's pattern for state that
     follows a prop, so a version saved to a page the list doesn't show, or a
     page the list comes to show after its save, reads nothing. */
  const [listed, setListed] = useState({ writes: writtenPages, moved: 0 });
  if (listed.writes !== writtenPages) {
    const moved = (current ? read.pages : []).some(page => (writtenPages.get(page.page_id) ?? 0) !== (listed.writes.get(page.page_id) ?? 0));
    setListed({ writes: writtenPages, moved: listed.moved + (moved ? 1 : 0) });
  }
  useEffect(() => {
    const controller = new AbortController();
    listWorkItemPages(projectId, workItemId, controller.signal).then(
      pages => { if (!controller.signal.aborted) setRead({ key, pages, failed: false }); },
      () => { if (!controller.signal.aborted) setRead(previous => ({ key, pages: previous.key === key ? previous.pages : [], failed: true })); },
    );
    return () => controller.abort();
  }, [projectId, workItemId, key, fileRead, attempt, listed.moved]);
  return { value: current ? read.pages : [], failed: current && read.failed && read.pages.length === 0, retry };
}

/* The key of a version in what a description read keeps. */
const versionKey = (pageId: string, version: number) => pageId + '\n' + version;

/* What the description reads keep between reads, by page and version: the
   blocks each version an agent saved added (addedBlocks), and the body of
   the newest version read, the one the next append adds to. */
export interface DescriptionCache {
  blocks: Map<string, AddedBlock[]>;
  bodies: Map<string, string>;
}

export function emptyDescriptionCache(): DescriptionCache {
  return { blocks: new Map(), bodies: new Map() };
}

/* The newest versions an agent saved, newest first, each with the blocks it
   added to the version before it. The user's own versions never count
   toward the cap. A read compares only the versions `cache` holds no blocks
   for, so after the first read it reads the bodies of the versions saved
   since and of the one before each. When that earlier body can't be read,
   the version shows no blocks and keeps none, so the user's own lines never
   take the agent's label, and the next read tries again. A read that
   settles leaves in `cache` only the blocks of the versions it shows and
   the body of the newest version, which drops those of versions that left
   the newest DESCRIPTION_VERSIONS and of another page that the hook read
   before. Exported for its tests. */
export async function descriptionChanges(pageId: string, signal: AbortSignal, cache: DescriptionCache): Promise<DescriptionChange[]> {
  const listed = await listVersions(pageId, signal);
  const versions = listed
    .filter(version => version.actor.kind === 'session')
    .sort((a, b) => b.version - a.version)
    .slice(0, DESCRIPTION_VERSIONS);
  const reads = new Map<number, Promise<string>>();
  const got = new Map<number, string>();
  const body = (version: number) => {
    const known = cache.bodies.get(versionKey(pageId, version));
    if (known !== undefined) return Promise.resolve(known);
    if (!reads.has(version)) {
      reads.set(version, readVersion(pageId, version, signal).then(detail => {
        got.set(version, detail.body_markdown);
        return detail.body_markdown;
      }));
    }
    return reads.get(version)!;
  };
  const changes = await Promise.all(versions.map(async (version): Promise<DescriptionChange> => {
    const key = versionKey(pageId, version.version);
    const known = cache.blocks.get(key);
    if (known) return { version, blocks: known };
    const after = await body(version.version);
    const before = version.version > 1 ? await body(version.version - 1).catch(() => null) : '';
    if (before === null) return { version, blocks: [] };
    const blocks = addedBlocks(before, after);
    if (!signal.aborted) cache.blocks.set(key, blocks);
    return { version, blocks };
  }));
  /* A read the hook abandoned leaves the cache to the read that replaced it. */
  if (signal.aborted) return changes;
  const shown = new Set(versions.map(version => versionKey(pageId, version.version)));
  for (const key of cache.blocks.keys()) if (!shown.has(key)) cache.blocks.delete(key);
  const head = listed.reduce((newest, version) => Math.max(newest, version.version), 0);
  const headBody = got.get(head) ?? cache.bodies.get(versionKey(pageId, head));
  cache.bodies.clear();
  if (headBody !== undefined) cache.bodies.set(versionKey(pageId, head), headBody);
  return changes;
}

export function useDescriptionChanges(pageId: string | null, fileRead: number | undefined): Read<DescriptionChange[]> {
  const [read, setRead] = useState<{ key: string | null; changes: DescriptionChange[]; failed: boolean }>({ key: null, changes: [], failed: false });
  const [attempt, retry] = useRetry();
  const [cache] = useState(emptyDescriptionCache);
  useEffect(() => {
    if (!pageId) return undefined;
    const controller = new AbortController();
    descriptionChanges(pageId, controller.signal, cache).then(
      changes => { if (!controller.signal.aborted) setRead({ key: pageId, changes, failed: false }); },
      () => { if (!controller.signal.aborted) setRead(previous => ({ key: pageId, changes: previous.key === pageId ? previous.changes : [], failed: true })); },
    );
    return () => controller.abort();
  }, [pageId, fileRead, attempt, cache]);
  const current = pageId !== null && read.key === pageId;
  return { value: current ? read.changes : [], failed: current && read.failed && read.changes.length === 0, retry };
}
