// A doc's comments, as the artifact viewer has them: the same threads (one
// `artifact/<uuid>` key across the draft and its shared page), the same
// realtime hook, and the same way of turning them on. On the web the owner
// switches their own comments on first, and a co-member's GET of the review
// entry (allowed by the sharing rule) is enough; the desktop needs nothing.
import { useEffect, useMemo, useState } from 'react';
import { artifactCommentsKey } from '../../lib/artifactIdentity';
import { enableDraftComments, loadArtifactReview } from '../../lib/artifactWorkspaceApi';
import { draftCommentsNeedProvision, reviewerCanComment } from '../../lib/draftComments';
import { useArtifactComments, useCommentActions } from '../artifact/comments';
import { host } from '../../../platform/host';

/** Whether the doc's comments can be reached: useArtifactWorkspace's commentsReady, without its error states. */
function useCommentsReady(artifact, enabled) {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    setReady(false);
    if (!enabled) return undefined;
    if (!host.isWeb) {
      setReady(true);
      return undefined;
    }
    let live = true;
    (async () => {
      try {
        const review = await loadArtifactReview(artifact);
        if (!draftCommentsNeedProvision(review)) {
          if (live) setReady(reviewerCanComment(review));
          return;
        }
        const access = await enableDraftComments(artifact);
        if (live) setReady(!!access?.enabled);
      } catch {
        // No grant, comments down, or a model comparison: the doc has no comments.
        if (live) setReady(false);
      }
    })();
    return () => { live = false; };
  }, [artifact, enabled]);
  return ready;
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
