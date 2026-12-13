/*
 * The two reads a work item's page makes beyond the Inbox's snapshot: the
 * Library pages on the work item, which nest under their writers, and the
 * description's versions that agents saved, with the first line each added,
 * for Activity. Each reads again when the Inbox reports a Library file
 * change (`fileRead`), so a finding an agent saves shows with no reload.
 * A failed read keeps the last answer it had, and says it failed only when
 * it has none.
 */
import { useEffect, useState } from 'react';
import { listVersions, listWorkItemPages, readVersion, type PageSummary } from '../library/pages';
import { firstAddedLine, type DescriptionChange } from './workItemView';

export interface Read<T> {
  value: T;
  failed: boolean;
}

/* How many of the description's newest versions Activity reads. */
export const DESCRIPTION_VERSIONS = 20;

export function useWorkItemPages(projectId: string, workItemId: string, fileRead: number | undefined): Read<PageSummary[]> {
  const [read, setRead] = useState<{ key: string; pages: PageSummary[]; failed: boolean }>({ key: '', pages: [], failed: false });
  const key = projectId + '\n' + workItemId;
  useEffect(() => {
    const controller = new AbortController();
    listWorkItemPages(projectId, workItemId, controller.signal).then(
      pages => setRead({ key, pages, failed: false }),
      () => { if (!controller.signal.aborted) setRead(previous => ({ key, pages: previous.key === key ? previous.pages : [], failed: true })); },
    );
    return () => controller.abort();
  }, [projectId, workItemId, key, fileRead]);
  const current = read.key === key;
  return { value: current ? read.pages : [], failed: current && read.failed && read.pages.length === 0 };
}

/* The versions an agent saved, newest first, each with the first line it
   added to the version before it. */
async function descriptionChanges(pageId: string, signal: AbortSignal): Promise<DescriptionChange[]> {
  const versions = (await listVersions(pageId, signal)).slice(0, DESCRIPTION_VERSIONS);
  const bodies = new Map<number, Promise<string>>();
  const body = (version: number) => {
    if (!bodies.has(version)) bodies.set(version, readVersion(pageId, version, signal).then(detail => detail.body_markdown));
    return bodies.get(version)!;
  };
  return Promise.all(versions.filter(version => version.actor.kind === 'session').map(async version => {
    const after = await body(version.version);
    const before = version.version > 1 ? await body(version.version - 1).catch(() => '') : '';
    return { version, added: firstAddedLine(before, after) };
  }));
}

export function useDescriptionChanges(pageId: string | null, fileRead: number | undefined): Read<DescriptionChange[]> {
  const [read, setRead] = useState<{ key: string | null; changes: DescriptionChange[]; failed: boolean }>({ key: null, changes: [], failed: false });
  useEffect(() => {
    if (!pageId) return undefined;
    const controller = new AbortController();
    descriptionChanges(pageId, controller.signal).then(
      changes => setRead({ key: pageId, changes, failed: false }),
      () => { if (!controller.signal.aborted) setRead(previous => ({ key: pageId, changes: previous.key === pageId ? previous.changes : [], failed: true })); },
    );
    return () => controller.abort();
  }, [pageId, fileRead]);
  const current = pageId !== null && read.key === pageId;
  return { value: current ? read.changes : [], failed: current && read.failed && read.changes.length === 0 };
}
