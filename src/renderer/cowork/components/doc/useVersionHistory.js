// useVersionHistory — a doc's version history as its pane shows it: the list
// (asked for each time the menu opens, so it is never stale), the version
// being looked at (read-only, stepped through with ‹ ›), restoring it after a
// confirmation, and the Undo offered after that. A restore is the server's:
// the restored doc reaches the pane on its stream like any other write.
//
// Every answer belongs to the doc it was asked for: one that lands after the
// pane has moved to another doc, or after a later version was picked, is let go.
import { useCallback, useEffect, useRef, useState } from 'react';
import { fetchDocHistory, fetchDocVersion, restoreDocVersion } from './docApi';
import { stepFrom } from './versionHistory';
import { useKnownPeople } from '../../hooks/useOrgSharing';
import { unknownPerson } from '../../lib/orgSharing';
import { sharedTranslator } from '../../../lib/i18n';

const tr = sharedTranslator('docs');

// How long "Restored", with its Undo, stays in view: long enough to look the doc over first.
export const RESTORED_SHOWN_MS = 20_000;

/** @typedef {import('./versionHistory').DocVersion} DocVersion */
/** @typedef {import('./docModel').Doc} Doc */

export function useVersionHistory({ projectRef, artifactId, onError }) {
  const [list, setList] = useState(/** @type {{ current?: DocVersion, versions?: DocVersion[], failed?: boolean } | null} */ (null));
  const [preview, setPreview] = useState(/** @type {{ entry: DocVersion, doc: Doc } | null} */ (null));
  const [confirming, setConfirming] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const [restored, setRestored] = useState(/** @type {{ entry: DocVersion, replacedRev: number } | null} */ (null));
  const docRun = useRef(0);
  const picked = useRef(0);
  // The newest list asked for: one that answers after a later ask is let go.
  const asked = useRef(0);
  // While Undo's request is out, "Restored" stays: it can't expire under it.
  const [undoBusy, setUndoBusy] = useState(false);

  useEffect(() => {
    docRun.current += 1;
    setList(null);
    setPreview(null);
    setConfirming(false);
    setRestoring(false);
    setRestored(null);
  }, [projectRef, artifactId]);

  const load = useCallback(async () => {
    const run = docRun.current;
    const ask = ++asked.current;
    const current = () => run === docRun.current && ask === asked.current;
    try {
      const got = await fetchDocHistory(projectRef, artifactId);
      if (current()) setList(got);
    } catch {
      if (current()) setList({ failed: true });
    }
  }, [projectRef, artifactId]);

  const open = useCallback(async (entry) => {
    const run = docRun.current;
    const pick = ++picked.current;
    try {
      const doc = await fetchDocVersion(projectRef, artifactId, entry.rev);
      if (run === docRun.current && pick === picked.current) setPreview({ entry, doc });
    } catch (e) {
      if (run === docRun.current && pick === picked.current) onError?.(e?.message || tr('versions.openFailed'));
    }
  }, [projectRef, artifactId, onError]);

  const close = useCallback(() => {
    picked.current += 1;
    setPreview(null);
    setConfirming(false);
  }, []);

  const versions = list?.versions || [];
  const older = preview ? stepFrom(versions, preview.entry.rev, 'older') : null;
  const newer = preview ? stepFrom(versions, preview.entry.rev, 'newer') : null;
  const step = useCallback((direction) => {
    const next = direction === 'older' ? older : newer;
    if (next) open(next);
  }, [older, newer, open]);

  const restore = useCallback(async () => {
    if (!preview || restoring) return;
    const run = docRun.current;
    const { entry } = preview;
    setRestoring(true);
    try {
      const { replacedRev } = await restoreDocVersion(projectRef, artifactId, entry.rev);
      if (run !== docRun.current) return;
      picked.current += 1;
      asked.current += 1; // a list asked for before the restore is out of date
      setPreview(null);
      setList(null);
      setRestored({ entry, replacedRev });
    } catch (e) {
      if (run === docRun.current) onError?.(e?.message || tr('versions.restoreFailed'));
    } finally {
      if (run === docRun.current) {
        setRestoring(false);
        setConfirming(false);
      }
    }
  }, [preview, restoring, projectRef, artifactId, onError]);

  // Undo goes once it has worked: a request that failed leaves the doc restored,
  // so Undo stays (for another stretch) to try again.
  const undoing = useRef(false);
  const undo = useCallback(async () => {
    if (!restored || undoing.current) return;
    const run = docRun.current;
    undoing.current = true;
    setUndoBusy(true);
    try {
      await restoreDocVersion(projectRef, artifactId, restored.replacedRev);
      if (run === docRun.current) setRestored(null);
    } catch (e) {
      if (run === docRun.current) {
        onError?.(e?.message || tr('versions.undoFailed'));
        setRestored((cur) => cur && { ...cur });
      }
    } finally {
      undoing.current = false;
      if (run === docRun.current) setUndoBusy(false);
    }
  }, [restored, projectRef, artifactId, onError]);

  useEffect(() => {
    if (!restored || undoBusy) return undefined;
    const t = setTimeout(() => setRestored(null), RESTORED_SHOWN_MS);
    return () => clearTimeout(t);
  }, [restored, undoBusy]);

  const others = [list?.current, ...versions].flatMap((v) => v?.people || []).filter((p) => !p.own).map((p) => p.id);
  const { people } = useKnownPeople([...new Set(others)]);
  const names = new Map(people.map((p) => [p.id, p.pending ? '' : p.name || p.email || unknownPerson()]));

  return {
    list,
    names,
    load,
    preview,
    open,
    close,
    step,
    canStep: { older: !!older, newer: !!newer },
    confirming,
    askToRestore: useCallback(() => setConfirming(true), []),
    cancelRestore: useCallback(() => setConfirming(false), []),
    restore,
    restoring,
    restored,
    dismissRestored: useCallback(() => setRestored(null), []),
    undo,
  };
}
