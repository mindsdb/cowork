// The artifact open beside a conversation, in the chat's right-hand column.
//
// Opening the artifact already shown keeps the pane's copy: it carries the
// publish and access fields the pane reported, which the chat card lacks.
// Another artifact goes through the shown pane's unsaved-text guard first.
import { useCallback, useInsertionEffect, useRef, useState } from 'react';
import { artifactIdentity } from '../../lib/artifactIdentity';
import { isSameArtifact } from './artifactSameness';
import { nextOpenSeq } from './openSeq';

// The workspace and a running quick edit reset on these, which would drop
// unsaved text without a prompt.
const FIXED_FIELDS = ['id', 'stableId', 'projectId', 'path'];

/** @typedef {{ taskId: string, artifact: any, viewRequest: any, shareRequest: any, shareEntry: string, openSeq: number }} Item */

/** `renamedFrom`: the id this chat had before the server gave it its own. */
export function useArtifactBesideChat({ taskId, renamedFrom = null, enabled = true }) {
  const [state, setState] = useState(/** @type {Item | null} */ (null));
  // Reset while rendering, not in an effect: a stale item must not reappear
  // when the person returns to this chat.
  const [stateTaskId, setStateTaskId] = useState(taskId);
  if (stateTaskId !== taskId) {
    setStateTaskId(taskId);
    const renamed = renamedFrom != null && renamedFrom === stateTaskId;
    setState((s) => (renamed && s ? { ...s, taskId } : null));
  }
  const item = state?.taskId === taskId ? state : null;
  const itemRef = useRef(/** @type {Item | null} */ (item));
  useInsertionEffect(() => {
    itemRef.current = item;
  });
  const guardRef = useRef(/** @type {((then: () => void) => void) | null} */ (null));
  const registerLeave = useCallback((fn) => { guardRef.current = fn; }, []);

  const close = useCallback(() => setState(null), []);
  const leave = useCallback((then) => {
    if (itemRef.current && guardRef.current) guardRef.current(then);
    else then?.();
  }, []);

  const open = (artifact, { view = null, share = false, shareEntry = 'chat_card', onLeft } = {}) => {
    if (!enabled || !artifact) return;
    const current = itemRef.current;
    if (current && isSameArtifact(current.artifact, artifact) && artifactIdentity(current.artifact)) {
      if (share) setState((s) => (s?.taskId === taskId ? { ...s, shareRequest: {}, shareEntry } : s));
      return;
    }
    leave(() => {
      onLeft?.();
      setState({
        taskId,
        artifact,
        viewRequest: view ? { view } : null,
        shareRequest: share ? {} : null,
        shareEntry,
        openSeq: nextOpenSeq(),
      });
    });
  };

  const update = useCallback((next) => {
    setState((s) => {
      if (!s || !isSameArtifact(s.artifact, next)) return s;
      const merged = { ...s.artifact, ...next };
      for (const key of FIXED_FIELDS) {
        if (key in s.artifact) merged[key] = s.artifact[key];
        else delete merged[key];
      }
      return { ...s, artifact: merged };
    });
  }, []);

  return { item, openSeq: item?.openSeq ?? 0, open, update, close, leave, registerLeave };
}
