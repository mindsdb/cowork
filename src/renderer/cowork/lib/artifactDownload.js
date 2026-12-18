// Trigger a browser save-as dialog for an artifact file.
//
// Two URLs can carry the bytes, and they need DIFFERENT transports:
//
//   - `serveUrl`: the server's stateless `/api/v1/artifacts/serve/...`, which
//     only a server outside org mode sets. Desktop saves it through a plain
//     anchor navigation: the native `<a download>` flow streams, no Blob in
//     memory, no size cap.
//   - `draftUrl` — the authenticated `/api/v1/artifacts/drafts/...` route, set
//     on every card with a primary file. On an org deployment it is the ONLY
//     route to the bytes (ENG-2044) — and it cannot be a navigation: the
//     browser attaches no Authorization header to one, so a bare anchor saves
//     nginx's 401 page under the artifact's filename. It goes through
//     `downloadAuthenticatedResource`, which fetches with the same bearer +
//     organization boundary as JSON APIs and saves the Blob. The tradeoff is
//     buffering: a very large .zip/.xlsm is held in memory before the save.
//
// Web saves every file through `downloadAuthenticatedResource`, `draftUrl`
// first and `serveUrl` when the card has no draft URL, because only the fetch
// sees the HTTP status: a true result means the server answered 2xx, which is
// what lets a caller say "downloaded" afterwards. An anchor navigation never
// reports its status, so web never saves through one. The server sets both
// URLs under /api/v1, and on web the API origin is the page origin, which is
// what `assertPrivateApiUrl` requires. Desktop keeps the streaming anchor on
// `serveUrl` and uses the authenticated Blob path only without one.
//
// `?download=1` is appended to both, but only the drafts route honours it
// (Content-Disposition: attachment) — and only a direct HTTP client such as
// `curl -OJ` ever reads that header: this module's Blob transport names the
// file from `downloadFilename` client-side, and `response.blob()` discards
// headers. The serve route ignores the param entirely; desktop's anchor save
// works regardless because the Electron shell disables webSecurity, which
// lets the cross-origin `download` attribute apply. Resolves false — with no
// side effects beyond a failed fetch — when the artifact has neither URL or
// the authenticated fetch fails or answers outside 2xx; caller surfaces a
// friendly message.
//
// An HTML artifact can be a folder (ENG-5509): the page plus the images,
// styles, scripts and data beside it. Its Download asks the server's
// `GET /artifacts/workspace/{project}/{artifact}/download?format=auto`, a
// .zip of the folder when it holds more than one file and the page
// otherwise, through the same authenticated fetch on desktop and web. When
// that route can't answer (a server without it, a network error or abort,
// any 4xx but 413) the save falls back to today's page download, so nothing
// that downloaded before stops downloading. Only a refusal of the folder
// itself (413 over the size cap, or a 5xx while building the zip) fails the
// save rather than handing over the page alone in silence. A fullstack app
// is not a page folder and keeps today's download. "Download page only"
// (`pageOnly`) is today's download, for a multi-file page.

import { host } from '../../platform/host';
import { contentDispositionFilename, downloadBlob, downloadFilename, downloadUrl } from './browserDownload';
import { downloadAuthenticatedResource, fetchAuthenticatedResponse } from './authenticatedResource';
import { reportDownloaded } from './artifactShareAnalytics';
import { artifactBundleDownloadUrl } from './artifactBundle';
import { BACKEND_ARTIFACT_TYPES } from './artifactKinds';

function withDownloadParam(rel) {
  const base = rel.startsWith('http') ? rel : `${host.getApiOrigin()}${rel}`;
  return base + (base.includes('?') ? '&' : '?') + 'download=1';
}

/**
 * The absolute URL that saves this artifact's primary file, or '' when there
 * is none. Exposed for presence checks; `downloadArtifactFile` decides the
 * transport, so do not feed this to an anchor yourself — for a draft URL that
 * navigation is exactly the 401 this module exists to avoid.
 */
export function artifactDownloadUrl(artifact) {
  const rel = artifact?.serveUrl || artifact?.draftUrl || '';
  return rel ? withDownloadParam(rel) : '';
}

/**
 * Saves the artifact: a multi-file HTML artifact as a .zip, anything else as
 * its primary file; resolves true when it was saved. `pageOnly` saves an HTML
 * artifact's page alone. A saved file is reported as a download, with `entry`
 * saying where it was asked for.
 */
export async function downloadArtifactFile(artifact, { actionPath, entry = 'other', pageOnly = false, exportFrom = '' } = {}) {
  const saved = pageOnly
    ? await saveArtifactFile(artifact, { actionPath })
    : await saveArtifactBundle(artifact, { actionPath });
  if (saved) reportDownloaded(artifact, { entry, kind: 'file', ...(exportFrom ? { exportFrom } : {}) });
  return saved;
}

function isHtmlPath(path) {
  return /\.html?$/i.test(String(path || ''));
}

/**
 * The name to save a bundle download under: the server's, else the page's
 * own, with `.zip` for a zip.
 */
export function bundleDownloadFilename(response, fallbackName) {
  const type = String(response?.headers?.get('Content-Type') || '').toLowerCase();
  const isZip = type.startsWith('application/zip') || type.startsWith('application/x-zip');
  const fallback = isZip ? `${fallbackName.replace(/\.[^.]+$/, '') || 'artifact'}.zip` : fallbackName;
  return contentDispositionFilename(response?.headers?.get('Content-Disposition'), fallback);
}

/**
 * Whether a failed bundle download refused the folder itself (over the cap,
 * or the server failed building it), rather than the route being missing or
 * unreachable. Only then is the page-alone fallback skipped.
 */
export function bundleRefusedFolder(error) {
  const status = Number(error?.status) || 0;
  return status === 413 || status >= 500;
}

/**
 * The artifact's download route (`format=auto`) for an HTML artifact, which
 * answers a .zip or the page; today's file download for anything else, and
 * whenever the route can't answer. A refusal of the folder itself
 * (bundleRefusedFolder) resolves false.
 */
async function saveArtifactBundle(artifact, { actionPath } = {}) {
  if (host.isMobileShell) return false;
  const rawPath = actionPath || artifact?.canonicalPath || artifact?.path || '';
  const isHtml = isHtmlPath(rawPath) || isHtmlPath(artifact?.path) || /^\.html?$/i.test(artifact?.ext || '');
  const isApp = BACKEND_ARTIFACT_TYPES.has(artifact?.type);
  const url = isHtml && !isApp ? artifactBundleDownloadUrl(artifact, 'auto') : '';
  if (!url) return saveArtifactFile(artifact, { actionPath });
  let response;
  try {
    response = await fetchAuthenticatedResponse(url);
  } catch (error) {
    if (bundleRefusedFolder(error)) return false;
    return saveArtifactFile(artifact, { actionPath });
  }
  try {
    const filename = bundleDownloadFilename(response, downloadFilename(rawPath, artifact?.title || 'artifact'));
    return downloadBlob(await response.blob(), filename);
  } catch {
    return false;
  }
}

/**
 * Saves the file like downloadArtifactFile but reports nothing, for a caller
 * that reports the save as something else (an export).
 */
export async function saveArtifactFile(artifact, { actionPath } = {}) {
  if (host.isMobileShell) return false;
  const rawPath = actionPath || artifact?.canonicalPath || artifact?.path || '';
  const filename = downloadFilename(rawPath, artifact?.title || 'artifact');
  const serveRel = artifact?.serveUrl || '';
  const draftRel = artifact?.draftUrl || '';
  // Desktop streams the serve URL; web fetches either URL; see the header.
  if (serveRel && !host.isWeb) return downloadUrl(withDownloadParam(serveRel), filename);
  const fetchRel = draftRel || serveRel;
  if (!fetchRel) return false;
  try {
    return await downloadAuthenticatedResource(withDownloadParam(fetchRel), filename);
  } catch {
    // A non-2xx answer, a URL assertPrivateApiUrl refuses, or a network
    // error: resolve false so every caller's existing "no downloadable file"
    // messaging fires instead of an unhandled rejection.
    return false;
  }
}
