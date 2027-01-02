import { useEffect, useState, useSyncExternalStore } from 'react';
import { CLAUDE_TRUST_MARKER, type ClaudeTrustAnswer } from '../../../../shared/factory-contract';
import { factoryLaunch, host } from '../../../platform/host';
import { servesFactoryApiMarker } from '../factoryVersion';
import { useFactoryVersion } from '../useFactoryVersion';
import {
  CLAUDE_TRUST_CHANGED_EVENT, claudeTrustDismissals, claudeTrustFailure, claudeTrustRows,
  readClaudeTrustAnswers, saveClaudeTrustAnswers, subscribeClaudeTrustDismissals, type ClaudeTrustDismissals,
  type ClaudeTrustFailure, type ClaudeTrustRow,
} from './claudeTrust';

/* What a reader of a Project's Claude Code trust has:
   - off: no question and no line. The web build has no launcher, an older
     shell records no trust (recordsClaudeTrust), Windows records no lasting
     trust (desktop main skips the write), and an older sidecar doesn't
     serve the route, or its version couldn't be read.
   - loading, while the sidecar's version or the Project's folders are
     read, then ready with each listed folder's row, or failed. */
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
   src/main/factory/claude-trust.ts skips it), on a shell whose launcher
   reads Claude Code's trust. A shell from before the read writes no trust
   at a launch and passes a declined folder to Claude Code
   (factoryLaunchHost). */
export function recordsClaudeTrust(): boolean {
  if (!host.isElectron || host.getPlatform() === 'win32') return false;
  return typeof factoryLaunch.readClaudeTrust === 'function';
}

/* Whether a reader of the Project's trust reads it: pending while a desktop
   window reads the sidecar's version, on once the sidecar serves the trust
   route and this window's answers reach Claude Code (recordsClaudeTrust),
   and off otherwise. `active` is the caller's own condition. */
export function useClaudeTrustGate(active: boolean): 'off' | 'pending' | 'on' {
  const runs = active && host.isElectron;
  const version = useFactoryVersion({ enabled: runs });
  if (!runs) return 'off';
  if (version.result === null) return 'pending';
  return servesFactoryApiMarker(version.result, CLAUDE_TRUST_MARKER) && recordsClaudeTrust() ? 'on' : 'off';
}

/*
 * A Project's folders with what each one's row says, for the question, the
 * Repositories card, the Extra folders row and the Library folder row.
 * `active` is the caller's own condition, such as Factory being on for the
 * Project. Each read asks the sidecar for the folders and answers, then
 * desktop main for whether Claude Code already trusts each folder. Every
 * reader of the Project reads again after any save
 * (CLAUDE_TRUST_CHANGED_EVENT), and when `revision` changes, and keeps the
 * last answer until the new one lands. A failed read again keeps a ready
 * answer for the same Project, so a row's line and an open question's
 * picks stay.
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
  const gate = useClaudeTrustGate(active);
  const on = gate === 'on';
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
      if (controller.signal.aborted) return;
      setRead((held) => (load.kind === 'failed' && held?.projectId === projectId && held.load.kind === 'ready' ? held : { projectId, load }));
    })();
    return () => controller.abort();
  }, [on, projectId, sessionId, revision, changes]);

  const load: ClaudeTrustLoad = gate === 'off' ? { kind: 'off' }
    : gate === 'on' && read?.projectId === projectId ? read.load : { kind: 'loading' };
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
