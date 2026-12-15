/*
 * A multi-file artifact (ENG-5509): an HTML page and the files beside it in
 * its folder (assets/, data/, styles/). cowork-server lists the folder at
 * `GET /api/v1/artifacts/workspace/{project_ref}/{artifact_id}/files` and
 * downloads it at `.../download?format=auto|zip|page`.
 *
 * The routes are addressed by the artifact the card's draft URL names, as the
 * export is (artifactWorkspaceApi's requestArtifactExport), and by the card's
 * identity when it has no draft URL. Every read goes through the same
 * authenticated fetch as the app's other private files, and an older server
 * that has neither route answers 404, which callers read as "one file, as
 * before" (isMissingRoute).
 */

import { host } from '../../platform/host';
import { artifactIdentity } from './artifactIdentity';
import { fetchAuthenticatedResponse } from './authenticatedResource';

const DRAFT_ROUTE = /^\/api\/v1\/artifacts\/drafts\/([^/]+)\/([^/]+)\/[^/]/;

function draftRef(draftUrl) {
  if (!draftUrl || /^(?:blob|data):/i.test(draftUrl)) return null;
  try {
    const apiOrigin = new URL(host.getApiOrigin()).origin;
    const url = new URL(draftUrl, apiOrigin);
    // Only this server's own drafts route names an artifact here.
    if (url.origin !== apiOrigin) return null;
    const match = DRAFT_ROUTE.exec(url.pathname);
    return match ? { projectRef: decodeURIComponent(match[1]), artifactId: decodeURIComponent(match[2]) } : null;
  } catch {
    return null;
  }
}

/**
 * The artifact's `/api/v1/artifacts/workspace/{project}/{artifact}` URL, or ''
 * when the card names no artifact this server can resolve.
 * @param {object | null | undefined} artifact
 * @returns {string}
 */
export function artifactWorkspaceUrl(artifact) {
  const fromDraft = draftRef(artifact?.draftUrl || '');
  const artifactId = fromDraft?.artifactId || artifactIdentity(artifact);
  const projectRef = fromDraft?.projectRef || String(artifact?.projectId || 'local');
  // `.` and `..` would collapse the URL onto another route once it is fetched.
  if (!artifactId || [artifactId, projectRef].some((part) => part === '.' || part === '..')) return '';
  return `${host.getApiOrigin()}/api/v1/artifacts/workspace/${encodeURIComponent(projectRef)}/${encodeURIComponent(artifactId)}`;
}

/** A route an older server doesn't have answers 404 (or 405 for the method). */
export function isMissingRoute(error) {
  return [404, 405].includes(Number(error?.status));
}

/**
 * The URL that downloads the artifact: `auto` is a .zip when it has more than
 * one file and the page otherwise, `page` the page alone, `zip` always a zip.
 * '' when the card names no artifact.
 * @param {object} artifact
 * @param {'auto' | 'zip' | 'page'} [format]
 * @returns {string}
 */
export function artifactBundleDownloadUrl(artifact, format = 'auto') {
  const base = artifactWorkspaceUrl(artifact);
  return base ? `${base}/download?format=${encodeURIComponent(format)}` : '';
}

/**
 * The artifact's files, as the server lists them:
 * `{ multi_file, files: [{ path, size, sha256, media_type }], total_bytes }`.
 * Resolves null when the server predates the route (404/405) or the card
 * names no artifact, so a caller keeps today's one-file behaviour. Any other
 * failure rejects.
 * @param {object} artifact
 * @param {{ signal?: AbortSignal }} [options]
 */
export async function loadArtifactFiles(artifact, { signal } = {}) {
  const base = artifactWorkspaceUrl(artifact);
  if (!base) return null;
  let response;
  try {
    response = await fetchAuthenticatedResponse(`${base}/files`, { signal });
  } catch (error) {
    if (isMissingRoute(error)) return null;
    throw error;
  }
  return response.json();
}
