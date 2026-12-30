/*
 * The `<base>` of a srcdoc preview on desktop: the page's folder on the
 * server's preview listener, under a signed link capability, so what the
 * page loads at runtime needs no bearer.
 */
import { useEffect, useState } from 'react';
import { host } from '../../../platform/host';
import { previewListenerPossible, previewListenerUsable } from '../../../lib/previewListener';
import { createDraftLink } from '../../lib/artifactWorkspaceApi';
import { draftRouteParts, previewListenerPage, previewListenerUrl } from '../../lib/draftLinkRules';
import { canFetchDraftWithCredentials, draftDirectoryUrl } from './artifactPreviewUtils';
import { absoluteDraftUrl } from './workspace/inlineArtifactFrame';

// A link is asked for only with the identity of a draft on our own API.
function onThisApi(draftUrl) {
  return !!draftUrl
    && !!draftRouteParts(draftUrl)
    && canFetchDraftWithCredentials(absoluteDraftUrl(draftUrl), host.getApiOrigin());
}

/**
 * @param {string} draftUrl the page on the drafts route, absolute or not
 * @param {{ revisionId?: string }} [options] base on that saved revision
 * @returns {Promise<{ usable: false } | { usable: true, baseUrl: string }>}
 *   `usable: false` where the listener does not apply; an empty `baseUrl`
 *   where it may but gave no link, or the server could not be asked
 */
export async function listenerBaseFor(draftUrl, { revisionId = '' } = {}) {
  if (!previewListenerPossible() || !onThisApi(draftUrl)) return { usable: false };
  const { projectRef, artifactId } = draftRouteParts(draftUrl);
  try {
    // A failed check is no answer: like a failed link, it gives no base.
    if (!(await previewListenerUsable())) return { usable: false };
    let page;
    if (revisionId) {
      // The server points a revision's link at its page by its manifest.
      const link = await createDraftLink(projectRef, artifactId, { revision: revisionId });
      page = previewListenerUrl(link?.url);
    } else {
      const link = await createDraftLink(projectRef, artifactId);
      page = previewListenerUrl(previewListenerPage(previewListenerUrl(link?.url), draftUrl));
    }
    return { usable: true, baseUrl: draftDirectoryUrl(page) };
  } catch {
    host.forgetPreviewListener();
    return { usable: true, baseUrl: '' };
  }
}

const OFF = { ready: true, usable: false, baseUrl: '' };
const WAITING = { ready: false, usable: false, baseUrl: '' };

/**
 * `listenerBaseFor` for a render. An answer is only ever returned for the
 * input it was asked for.
 * @param {string} draftUrl
 * @param {{ revisionId?: string, enabled?: boolean }} [options]
 * @returns {{ ready: boolean, usable: boolean, baseUrl: string }}
 */
export function useListenerBase(draftUrl, { revisionId = '', enabled = true } = {}) {
  const on = enabled && previewListenerPossible() && onThisApi(draftUrl);
  const [answer, setAnswer] = useState(null);

  useEffect(() => {
    if (!on) return undefined;
    let dropped = false;
    listenerBaseFor(draftUrl, { revisionId }).then(({ usable, baseUrl = '' }) => {
      if (!dropped) setAnswer({ draftUrl, revisionId, result: { ready: true, usable, baseUrl } });
    });
    return () => {
      dropped = true;
      // A link can stop working after a server restart, so an input that
      // comes back is asked for again.
      setAnswer(null);
    };
  }, [draftUrl, revisionId, on]);

  if (!on) return OFF;
  if (answer && answer.draftUrl === draftUrl && answer.revisionId === revisionId) return answer.result;
  return WAITING;
}
