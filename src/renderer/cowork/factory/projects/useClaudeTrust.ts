import { useEffect, useState, useSyncExternalStore } from 'react';
import type { ClaudeTrustAnswer } from '../../../../shared/factory-contract';
import { factoryLaunch, host } from '../../../platform/host';
import { servesFactoryApiMarker } from '../factoryVersion';
import { useFactoryVersion } from '../useFactoryVersion';
import {
  CLAUDE_TRUST_CHANGED_EVENT, CLAUDE_TRUST_MARKER, claudeTrustDismissals, claudeTrustFailure, claudeTrustRows,
  readClaudeTrustAnswers, saveClaudeTrustAnswers, subscribeClaudeTrustDismissals, type ClaudeTrustDismissals,
  type ClaudeTrustFailure, type ClaudeTrustRow,
} from './claudeTrust';

/* What a reader of a Project's Claude Code trust has:
   - off: no question and no line. The web build and an older shell have no
     launcher, Windows records no lasting trust (desktop main skips the
     write), and an older sidecar doesn't serve the route.
   - loading, then ready with each listed folder's row, or failed. */
export type ClaudeTrustLoad =
  | { readonly kind: 'off' }
  | { readonly kind: 'loading' }
  | { readonly kind: 'failed'; readonly failure: ClaudeTrustFailure }
  | { readonly kind: 'ready'; readonly rows: readonly ClaudeTrustRow[] };

interface Read {
  readonly projectId: string;
  readonly load: Exclude<ClaudeTrustLoad, { kind: 'off' | 'loading' }>;
}

/* Whether this window's answers reach Claude Code: a desktop window off
   Windows, where desktop main records no lasting trust (recordClaudeTrust in
   src/main/factory/claude-trust.ts skips it). */
export function recordsClaudeTrust(): boolean {
  return host.isElectron && host.getPlatform() !== 'win32';
}

/*
 * A Project's folders with what each one's row says, for the question, the
 * Repositories card and the Extra folders row. `active` is the caller's own
 * condition, such as Factory being on for the Project. Each read asks the
 * sidecar for the folders and answers, then desktop main for whether Claude
 * Code already trusts each folder. Every reader of the Project reads again
 * after any save (CLAUDE_TRUST_CHANGED_EVENT), and when `revision` changes,
 * and keeps the last answer until the new one lands.
 */
export function useClaudeTrust(projectId: string, { active, revision = 0, sessionId }: {
  active: boolean;
  revision?: number | string;
  /* An agent waiting to trust folders: the read lists only those its
     question answers (readClaudeTrustAnswers). */
  sessionId?: string;
}): {
  load: ClaudeTrustLoad;
  save: (answers: readonly ClaudeTrustAnswer[]) => Promise<void>;
  reread: () => void;
} {
  const runs = active && host.isElectron;
  const version = useFactoryVersion({ enabled: runs });
  const on = runs && servesFactoryApiMarker(version.result, CLAUDE_TRUST_MARKER) && recordsClaudeTrust();
  const [changes, setChanges] = useState(0);
  const [read, setRead] = useState<Read | null>(null);

  useEffect(() => {
    if (!on) return undefined;
    const reread = (event: Event) => {
      if (event instanceof CustomEvent && event.detail === projectId) setChanges((value) => value + 1);
    };
    window.addEventListener(CLAUDE_TRUST_CHANGED_EVENT, reread);
    return () => window.removeEventListener(CLAUDE_TRUST_CHANGED_EVENT, reread);
  }, [on, projectId]);

  useEffect(() => {
    if (!on) return undefined;
    const controller = new AbortController();
    void (async () => {
      let load: Read['load'];
      try {
        const answers = await readClaudeTrustAnswers({ projectId, sessionId, signal: controller.signal });
        const folders = answers.targets.map((target) => target.folder);
        /* A failed read of Claude Code's own trust asks about every folder. */
        const readings = folders.length === 0 ? [] : await factoryLaunch.readClaudeTrust?.(folders).catch(() => null) ?? null;
        load = { kind: 'ready', rows: claudeTrustRows(answers, readings) };
      } catch (error) {
        if (controller.signal.aborted) return;
        load = { kind: 'failed', failure: claudeTrustFailure(error) };
      }
      if (!controller.signal.aborted) setRead({ projectId, load });
    })();
    return () => controller.abort();
  }, [on, projectId, sessionId, revision, changes]);

  const load: ClaudeTrustLoad = !on ? { kind: 'off' } : read?.projectId === projectId ? read.load : { kind: 'loading' };
  const save = async (answers: readonly ClaudeTrustAnswer[]) => {
    await saveClaudeTrustAnswers({ projectId, answers });
  };
  const reread = () => setChanges((value) => value + 1);
  return { load, save, reread };
}

/* The folders each Project's question was dismissed with
   (dismissClaudeTrustQuestion), for claudeTrustQuestionDue. */
export function useClaudeTrustDismissals(): ClaudeTrustDismissals {
  return useSyncExternalStore(subscribeClaudeTrustDismissals, claudeTrustDismissals, claudeTrustDismissals);
}
