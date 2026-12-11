/*
 * Claude Code's memory folder as a settings row reads and writes it: the
 * user's default with no project, or one project's own. Settings ›
 * Standards and learning and Project settings share it.
 */
import { useCallback, useEffect, useRef, useState } from 'react';

import { host } from '../../../platform/host';
import { clearMemoryFolder, readMemoryFolders, setMemoryFolder, type MemoryFolders } from './standardsApi';

export interface MemoryFolderRow {
  /* The folders, or null until the first read answers. */
  readonly folders: MemoryFolders | null;
  /* The last read or change failed. A change that fails keeps the folders shown. */
  readonly failed: 'read' | 'change' | null;
  readonly busy: boolean;
  /* Opens the folder dialog under `title` and saves the folder picked. A cancel changes nothing. */
  choose(title: string): Promise<void>;
  /* Clears the project's own folder, or with no project the default. */
  clear(): Promise<void>;
  retry(): void;
}

export function useMemoryFolder(projectId: string | null): MemoryFolderRow {
  const [folders, setFolders] = useState<MemoryFolders | null>(null);
  const [failed, setFailed] = useState<'read' | 'change' | null>(null);
  const [busy, setBusy] = useState(false);
  const [reads, setReads] = useState(0);
  const changing = useRef(false);

  useEffect(() => {
    const controller = new AbortController();
    readMemoryFolders(projectId, controller.signal).then((next) => {
      setFolders(next);
      setFailed(null);
    }, () => {
      if (!controller.signal.aborted) setFailed('read');
    });
    return () => controller.abort();
  }, [projectId, reads]);

  /* One change at a time. `write` answers null when the user cancelled. */
  const change = useCallback(async (write: () => Promise<MemoryFolders | null>) => {
    if (changing.current) return;
    changing.current = true;
    setBusy(true);
    try {
      const next = await write();
      if (next) {
        setFolders(next);
        setFailed(null);
      }
    } catch {
      setFailed('change');
    } finally {
      changing.current = false;
      setBusy(false);
    }
  }, []);

  const choose = useCallback((title: string) => change(async () => {
    const picked = await host.pickCodeFolder({ title });
    if (picked.cancelled) return null;
    if (!picked.ok || !picked.path) throw new Error(picked.reason ?? 'no folder');
    return setMemoryFolder({ path: picked.path, project_id: projectId });
  }), [change, projectId]);

  const clear = useCallback(() => change(() => clearMemoryFolder(projectId)), [change, projectId]);
  const retry = useCallback(() => setReads((count) => count + 1), []);

  return { folders, failed, busy, choose, clear, retry };
}
