// A doc's comments, as the artifact viewer has them: the same threads (one
// `artifact/<uuid>` key across the draft and its shared page), the same
// realtime hook, and the same way of turning them on. On the web an owner's
// draft needs its comments switched on first (an auth rule), and the review entry
// says whether a reviewer may comment; the desktop keeps them in the doc's own
// folder and needs nothing.
import { useEffect, useMemo, useState } from 'react';
import { artifactCommentsKey } from '../../lib/artifactIdentity';
import { enableDraftComments, loadArtifactReview } from '../../lib/artifactWorkspaceApi';
import { draftCommentsNeedProvision, reviewerMayComment } from '../../lib/draftComments';
import { useArtifactComments, useCommentActions } from '../artifact/comments';
import { host } from '../../../platform/host';

/** Whether the doc's comments can be reached: useArtifactWorkspace's commentsReady, without its error states. */
function useCommentsReady(artifact, enabled) {
  const [granted, setGranted] = useState(null);
  // Never subscribe to a new document with the previous document's grant.
  if (granted && (!enabled || granted !== artifact)) setGranted(null);
  useEffect(() => {
    if (!enabled || !host.isWeb) return undefined;
    let live = true;
    (async () => {
      try {
        const review = await loadArtifactReview(artifact);
        if (!live) return;
        if (!draftCommentsNeedProvision(review)) {
          if (reviewerMayComment(review)) setGranted(artifact);
          return;
        }
        const access = await enableDraftComments(artifact);
        if (live && access?.enabled) setGranted(artifact);
      } catch {
        // No grant, comments down, or a model comparison: the doc has no comments.
      }
    })();
    return () => { live = false; };
  }, [artifact, enabled]);
  return enabled && (!host.isWeb || granted === artifact);
}

/**
 * @param {{ projectRef: string, artifactId: string, enabled: boolean, onError?: (message: string) => void }} options
 */
export function useDocComments({ projectRef, artifactId, enabled, onError }) {
  const artifact = useMemo(() => ({ id: artifactId, projectId: projectRef }), [artifactId, projectRef]);
  const key = artifactCommentsKey(artifactId);
  const ready = useCommentsReady(artifact, enabled && !!key);
  const [userDir, ...rest] = key.split('/');
  const on = enabled && ready;
  const comments = useArtifactComments(userDir, rest.join('/'), { enabled: on });
  const actions = useCommentActions(artifact, comments, { onError });
  return { ...comments, ...actions, enabled: on };
}

export default useDocComments;
