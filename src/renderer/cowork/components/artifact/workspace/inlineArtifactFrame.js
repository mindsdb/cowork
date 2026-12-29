import { useEffect, useMemo, useState } from 'react';
import { host } from '../../../../platform/host';
import { inlineHtmlFromApi } from '../../../lib/inlineHtmlAssets';
import { withOnlineImages } from '../onlineImageProxy';
import { findOnlineImageUrls } from '../onlineImages';
import {
  canFetchDraftWithCredentials,
  draftDirectoryUrl,
  draftFileName,
  isAbsoluteArtifactPreviewUrl,
} from '../artifactPreviewUtils';

/*
 * The HTML editor and the revision comparison show a draft from `srcdoc`. Its
 * own requests for files beside it carry no credential, and on desktop they
 * resolve against the shell's file:// URL. So those files are read with the
 * viewer's credential and put inside the document, as the web Preview does.
 * The shell's CSP blocks the page's online images there too, so those come
 * through the server's image proxy (onlineImageProxy.js).
 */

/** The draft's URL on the API origin; '' when there is none. */
export function absoluteDraftUrl(draftUrl) {
  if (!draftUrl) return '';
  return isAbsoluteArtifactPreviewUrl(draftUrl) ? draftUrl : `${host.getApiOrigin()}${draftUrl}`;
}

// Only our own API may receive the credential: data:/blob: and other origins
// are left as they are, as Preview leaves them.
function canInline(documentUrl) {
  return !!documentUrl && canFetchDraftWithCredentials(documentUrl, host.getApiOrigin());
}

// `/api/v1/artifacts/drafts/{project_ref}/{artifact_id}/{path}`: the draft
// route names the artifact and where the page sits in its folder.
const DRAFT_ROUTE = /^\/api\/v1\/artifacts\/drafts\/([^/]+)\/([^/]+)\/(.+)$/;

/**
 * Where one saved revision's files are read (ENG-5509): the folder of the
 * page `documentUrl` names, under
 * `/api/v1/artifacts/workspace/{project_ref}/{artifact_id}/revisions/{id}/files/`,
 * so an earlier version shows its own images, styles and data rather than
 * today's. '' when the URL is not this server's draft route.
 * @param {string} documentUrl absolute (`absoluteDraftUrl`)
 * @param {string} revisionId
 * @returns {string}
 */
// A path segment a URL would collapse (`.`, `..`, or their encodings), which
// must never name a project, an artifact or a revision.
function isDotSegment(value) {
  let decoded = String(value ?? '');
  try {
    decoded = decodeURIComponent(decoded);
  } catch { /* a bare % stays as written */ }
  return decoded === '' || decoded === '.' || decoded === '..';
}

export function revisionFilesRootUrl(documentUrl, revisionId) {
  if (!revisionId || isDotSegment(revisionId) || !canInline(documentUrl)) return '';
  let parsed;
  try {
    parsed = new URL(documentUrl);
  } catch {
    return '';
  }
  const match = DRAFT_ROUTE.exec(parsed.pathname);
  if (!match) return '';
  const [, projectRef, artifactId, pagePath] = match;
  if (isDotSegment(projectRef) || isDotSegment(artifactId)) return '';
  const folder = pagePath.replace(/[^/]*$/, '');
  return `${parsed.origin}/api/v1/artifacts/workspace/${projectRef}/${artifactId}`
    + `/revisions/${encodeURIComponent(revisionId)}/files/${folder}`;
}

/**
 * @param {string} html the document to show, already built for the frame
 * @param {string} documentUrl its absolute URL (`absoluteDraftUrl`)
 * @param {{
 *   signal?: AbortSignal,
 *   revisionId?: string,
 *   originals?: Map<string, string>,
 *   base?: string,
 * }} [options]
 *   `revisionId`: the document is that saved revision, so its files come from
 *   the revision (revisionFilesRootUrl), and from the draft where the server
 *   has no copy; `originals` is filled as inlineHtmlAssets fills it; `base`
 *   replaces the document's folder as its `<base>` ('' puts none in)
 * @returns {Promise<string>} the document with its folder files inlined and
 *   its online images swapped in, or `html` unchanged when nothing may or
 *   could be; never rejects
 */
export async function inlineArtifactFrameDocument(
  html,
  documentUrl,
  { signal, revisionId, originals, base } = {},
) {
  let inlined = html;
  if (canInline(documentUrl)) {
    const draftRoot = draftDirectoryUrl(documentUrl);
    const revisionRoot = revisionFilesRootUrl(documentUrl, revisionId);
    try {
      inlined = await inlineHtmlFromApi(html, {
        rootUrl: revisionRoot || draftRoot,
        ...(revisionRoot ? { fallbackRootUrl: draftRoot } : {}),
        filePath: draftFileName(documentUrl),
        signal,
        chatWorkspaces: false,
        ...(originals ? { originals } : {}),
        ...(typeof base === 'string' ? { baseUrl: base } : {}),
      });
    } catch {
      inlined = html;
      originals?.clear();
    }
  }
  return withOnlineImages(inlined, { signal });
}

/**
 * The saved revision whose files each side of a comparison shows, '' for the
 * draft's. History (`revision`) compares a saved revision with the draft; a
 * publish review (`publish`) compares two saved revisions. An agent's
 * suggestion is not saved yet, so both of its sides read the draft's files.
 */
export function comparisonSideRevisions(comparison) {
  const kind = comparison?.kind;
  if (kind !== 'revision' && kind !== 'publish') return { before: '', after: '' };
  return {
    before: String(comparison?.before?.id || ''),
    after: kind === 'publish' ? String(comparison?.after?.id || '') : '',
  };
}

const NO_ORIGINALS = new Map();

/**
 * `content` is null while the run for the current input is in flight. The
 * result is kept with the input it was made for, so no render after an input
 * change hands the frame the previous document. `originals` maps each data:
 * URL the inliner put into the page's markup to the ref it replaced
 * (restoreInlinedRefs), for the document `content` is.
 *
 * @param {string} html
 * @param {string} documentUrl absolute (`absoluteDraftUrl`)
 * @param {{ revisionId?: string, base?: string, enabled?: boolean }} [options]
 *   see inlineArtifactFrameDocument; nothing runs and the result stays
 *   pending while `enabled` is false
 * @returns {{ content: string | null, pending: boolean, originals: Map<string, string> }}
 */
export function useInlinedFrameDocument(html, documentUrl, { revisionId = '', base, enabled = true } = {}) {
  const hasOnlineImages = useMemo(() => findOnlineImageUrls(html, { max: 1 }).length > 0, [html]);
  const inline = canInline(documentUrl) || hasOnlineImages;
  const [result, setResult] = useState(null);

  useEffect(() => {
    if (!enabled || !inline) return undefined;
    const controller = new AbortController();
    const originals = new Map();
    inlineArtifactFrameDocument(html, documentUrl, { signal: controller.signal, revisionId, originals, base })
      .then((content) => {
        if (!controller.signal.aborted) setResult({ html, documentUrl, revisionId, base, content, originals });
      });
    return () => controller.abort();
  }, [html, documentUrl, inline, revisionId, base, enabled]);

  if (!enabled) return { content: null, pending: true, originals: NO_ORIGINALS };
  if (!inline) return { content: html, pending: false, originals: NO_ORIGINALS };
  if (result && result.html === html && result.documentUrl === documentUrl
      && result.revisionId === revisionId && result.base === base) {
    return { content: result.content, pending: false, originals: result.originals };
  }
  return { content: null, pending: true, originals: NO_ORIGINALS };
}
