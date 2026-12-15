/*
 * The two reads a work item's page makes beyond the Inbox's snapshot: the
 * Library pages on the work item, which nest under their writers, and the
 * description's versions that agents saved, with the first line of each
 * block each added, for Activity and the description's labels. Each reads again when the Inbox reports a Library file
 * change that may touch the work item (workItemFileRead), and the page list
 * also when a version names a page it shows, so a finding an agent saves, or
 * a note it appends to the description, shows with no reload.
 * A saved version never changes, so the page reads each version's body once
 * and then reads only the version list. It keeps only the bodies the
 * description still shows, so an open page holds no more of them as agents
 * keep appending. A failed read keeps the last answer it had, says it failed
 * only when it has none, and reads again on `retry`.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { listVersions, listWorkItemPages, readVersion, type PageSummary } from '../library/pages';
import { addedBlocks, type DescriptionChange } from './workItemView';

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

/* How many of the newest versions agents saved the page reads. */
export const DESCRIPTION_VERSIONS = 20;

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
      pages => setRead({ key, pages, failed: false }),
      () => { if (!controller.signal.aborted) setRead(previous => ({ key, pages: previous.key === key ? previous.pages : [], failed: true })); },
    );
    return () => controller.abort();
  }, [projectId, workItemId, key, fileRead, attempt, listed.moved]);
  return { value: current ? read.pages : [], failed: current && read.failed && read.pages.length === 0, retry };
}

/* The key of a version's body in the bodies a description read keeps. */
const bodyKey = (pageId: string, version: number) => pageId + '\n' + version;

/* The newest versions an agent saved, newest first, each with the first
   line of each block it added to the version before it. The user's own
   versions never count toward the cap. `saved` holds the bodies earlier
   reads got, by page and version. A read that settles leaves in it only the
   bodies its versions take, each version's own and the one before it, so
   it drops the bodies of versions that left the newest DESCRIPTION_VERSIONS
   and of another page that the hook read before. Exported for its tests. */
export async function descriptionChanges(pageId: string, signal: AbortSignal, saved: Map<string, string>): Promise<DescriptionChange[]> {
  const versions = (await listVersions(pageId, signal))
    .filter(version => version.actor.kind === 'session')
    .sort((a, b) => b.version - a.version)
    .slice(0, DESCRIPTION_VERSIONS);
  const reads = new Map<number, Promise<string>>();
  const body = (version: number) => {
    const key = bodyKey(pageId, version);
    const known = saved.get(key);
    if (known !== undefined) return Promise.resolve(known);
    if (!reads.has(version)) {
      reads.set(version, readVersion(pageId, version, signal).then(detail => {
        saved.set(key, detail.body_markdown);
        return detail.body_markdown;
      }));
    }
    return reads.get(version)!;
  };
  const changes = await Promise.all(versions.map(async version => {
    const after = await body(version.version);
    const before = version.version > 1 ? await body(version.version - 1).catch(() => '') : '';
    return { version, blocks: addedBlocks(before, after) };
  }));
  /* A read the hook abandoned leaves the bodies to the read that replaced it. */
  if (signal.aborted) return changes;
  const shown = new Set(versions.flatMap(version => [bodyKey(pageId, version.version), bodyKey(pageId, version.version - 1)]));
  for (const key of saved.keys()) if (!shown.has(key)) saved.delete(key);
  return changes;
}

export function useDescriptionChanges(pageId: string | null, fileRead: number | undefined): Read<DescriptionChange[]> {
  const [read, setRead] = useState<{ key: string | null; changes: DescriptionChange[]; failed: boolean }>({ key: null, changes: [], failed: false });
  const [attempt, retry] = useRetry();
  const saved = useRef(new Map<string, string>());
  useEffect(() => {
    if (!pageId) return undefined;
    const controller = new AbortController();
    descriptionChanges(pageId, controller.signal, saved.current).then(
      changes => setRead({ key: pageId, changes, failed: false }),
      () => { if (!controller.signal.aborted) setRead(previous => ({ key: pageId, changes: previous.key === pageId ? previous.changes : [], failed: true })); },
    );
    return () => controller.abort();
  }, [pageId, fileRead, attempt]);
  const current = pageId !== null && read.key === pageId;
  return { value: current ? read.changes : [], failed: current && read.failed && read.changes.length === 0, retry };
}
