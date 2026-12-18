/*
 * The folder status of each folder source the Skills page shows. Each
 * source's folder is read when the page first shows it, again when the
 * window takes the focus, since the user edits and commits in other apps,
 * and again after a save into that folder (writeTeamSkillFile).
 */
import { useCallback, useEffect, useRef, useState } from 'react';

import { codingApi, type SkillSourceFolderStatus } from '../code/api';
import {
  onTeamSkillFolderWritten, reasonText, teamSkillFolderFailure, type TeamSkillFolderFailure,
} from './teamSkillFolder';

export interface SourceFolderRead {
  /* The last status read; null until one answers. A failed read again keeps it. */
  readonly status: SkillSourceFolderStatus | null;
  /* Why the last read failed; null once a read answers. */
  readonly error: FolderReadFailure | null;
}

export interface FolderReadFailure {
  /* The sidecar's folder refusal, or `other` for any other failure. */
  readonly failure: TeamSkillFolderFailure;
  /* The failure's own reason, which `other` shows. */
  readonly reason: string;
}

export interface SourceFolderStatus {
  /* Each source's read, by its id; a source not yet read has none. */
  readonly reads: ReadonlyMap<string, SourceFolderRead>;
  /* Reads every source's folder again. */
  readonly refresh: () => void;
}

/* `sourceIds` are the folder sources to read. */
export function useSourceFolderStatus(sourceIds: readonly string[]): SourceFolderStatus {
  const [reads, setReads] = useState<ReadonlyMap<string, SourceFolderRead>>(() => new Map());
  /* Each source's newest read, so an older answer that lands later is dropped. */
  const newest = useRef(new Map<string, number>());
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const read = useCallback((sourceId: string) => {
    const ticket = (newest.current.get(sourceId) ?? 0) + 1;
    newest.current.set(sourceId, ticket);
    const settle = (next: (held: SourceFolderRead | undefined) => SourceFolderRead) => {
      if (!mounted.current || newest.current.get(sourceId) !== ticket) return;
      setReads((current) => new Map(current).set(sourceId, next(current.get(sourceId))));
    };
    return codingApi.skillSourceFolder(sourceId).then(
      (status) => settle(() => ({ status, error: null })),
      (reason: unknown) => settle((held) => ({
        status: held?.status ?? null,
        error: { failure: teamSkillFolderFailure(reason), reason: reasonText(reason) },
      })),
    );
  }, []);

  /* The ids as one string, so a new array of the same ids reads nothing again. */
  const key = sourceIds.join('\n');
  const ids = useRef<readonly string[]>([]);
  /* Each read settles into `reads`, and neither rejects. */
  const refresh = useCallback(() => {
    for (const sourceId of ids.current) void read(sourceId);
  }, [read]);

  useEffect(() => {
    ids.current = key === '' ? [] : key.split('\n');
    if (key === '') return undefined;
    refresh();
    const onFocus = () => refresh();
    window.addEventListener('focus', onFocus);
    const stop = onTeamSkillFolderWritten((sourceId) => {
      if (ids.current.includes(sourceId)) void read(sourceId);
    });
    return () => {
      window.removeEventListener('focus', onFocus);
      stop();
    };
  }, [key, read, refresh]);

  return { reads, refresh };
}
