import { authFetch, BASE } from '../api';
import { iterateSSE } from './responseStreamAdapter';
import { host } from '../../platform/host';
import { artifactIdentity } from './artifactIdentity';
import { trackingSettingsBody } from './trackingSettings';
import { draftLinkUrl } from './draftLinkRules';
import i18n from '../../lib/i18n';

const tr = (key, vars) => i18n.t(`messages.artifactWorkspaceApi.${key}`, { ns: 'projects', ...vars });

function artifactRef(artifact) {
  const artifactId = artifactIdentity(artifact);
  if (!artifactId) return null;
  const projectRef = artifact?.projectId || 'local';
  return {
    artifactId,
    projectRef: String(projectRef),
    base: `/artifacts/workspace/${encodeURIComponent(projectRef)}/${encodeURIComponent(artifactId)}`,
  };
}

async function request(path, options = {}) {
  const response = await authFetch(`${BASE}${path}`, {
    ...options,
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
  });
  if (!response.ok) throw await failure(response);
  if (response.status === 204) return { ok: true };
  return response.json();
}

async function failure(response) {
  let payload = null;
  try { payload = await response.json(); } catch { /* response may be empty */ }
  const detail = payload?.detail;
  const message = typeof detail === 'string'
    ? detail
    : (detail?.message || payload?.message || tr('requestFailed', { status: response.status }));
  const error = new Error(message);
  error.status = response.status;
  error.detail = detail;
  // Same field `responseError` in api.js sets, so callers branch on one shape.
  error.code = payload?.code || detail?.code || null;
  return error;
}

export function canUseArtifactWorkspace(artifact) {
  return !!artifactRef(artifact);
}

/*
 * Same ceiling the desktop preview endpoint applies (cowork-server
 * `preview_artifact`). The draft endpoint streams whatever the file is, so the
 * cut has to happen on this side, and it has to be reported: the viewer's
 * "Preview is truncated" strip reads `truncated`, and a hardcoded `false` sent
 * a multi-MB log or dataset whole into one text render with nothing on screen
 * to say the rest existed. That mattered once a click, on every surface, was
 * what opened this.
 */
const DRAFT_TEXT_MAX = 200_000;

/*
 * Both draft loaders below attach the web Keycloak bearer via `authFetch`,
 * which sends it to whatever URL it is given regardless of origin. The viewer
 * already gates on this before calling either function (`canFetchDraftWithCredentials`
 * in artifactPreviewUtils.js — data:/blob: and cross-origin draft URLs never
 * reach here), but the credential attachment happens in this file, so the
 * invariant has to be enforced here too, not just at the one call site that
 * currently respects it.
 */
const EMBEDDED_DRAFT_URL_RE = /^(?:blob|data):/i;

function resolveSameOriginDraftUrl(draftUrl) {
  if (!draftUrl) throw new Error('Artifact has no private draft URL');
  /*
   * Embedded content is refused by name rather than by accident. A data: or
   * blob: URL used to fail here only because it was concatenated onto the
   * origin and the result would not parse, so the reader was told the URL was
   * invalid when the real answer is that it carries its own payload and needs
   * no credential. `data:1234/x,hi` even parsed, and was reported as
   * cross-origin instead.
   */
  if (EMBEDDED_DRAFT_URL_RE.test(draftUrl)) {
    throw new Error('Refusing to send credentials to an embedded draft URL');
  }
  /*
   * The same origin `BASE` is built from — asking the host beats stripping the
   * path back off with a regex, and it is what ArtifactViewer already uses to
   * absolutize this very URL for the preview iframe.
   */
  const apiOrigin = host.getApiOrigin();
  let origin;
  let url;
  try {
    /*
     * Resolve against the origin rather than concatenating onto it, so this
     * agrees with `canFetchDraftWithCredentials`, the gate the viewer applies
     * before calling either loader. Concatenation read a protocol-relative
     * `//other.example/x` as same-origin; the two now answer alike.
     */
    const resolved = new URL(draftUrl, apiOrigin);
    url = resolved.toString();
    origin = resolved.origin;
  } catch {
    throw new Error('Artifact draft URL is invalid');
  }
  if (origin !== new URL(apiOrigin).origin) {
    throw new Error('Refusing to send credentials to a cross-origin draft URL');
  }
  return url;
}

/*
 * `withCredentials: false` is the text path's equivalent of the draft-HTML
 * branch's plain `src=` navigation: embedded (data:/blob:) and cross-origin
 * draft URLs carry their own payload or origin and must not receive the web
 * Keycloak bearer, but they can still be read without one. Fetching them
 * bare is what makes a data: CSV render instead of erroring where the same
 * URL renders fine as HTML. The viewer decides which mode applies
 * with `canFetchDraftWithCredentials`; the credentialed path keeps its
 * same-origin backstop below.
 *
 * `countRows` lets the caller count records over the whole body: the result
 * only carries the cut `content`, and a count of that understates the file.
 */
export async function loadArtifactDraftText(draftUrl, { withCredentials = true, countRows } = {}) {
  if (!draftUrl) throw new Error('Artifact has no private draft URL');
  const url = withCredentials ? resolveSameOriginDraftUrl(draftUrl) : draftUrl;
  const response = withCredentials ? await authFetch(url) : await fetch(url);
  if (!response.ok) {
    // The status has to travel on the error, not only inside its message: the
    // viewer maps 401 and 403 to their own copy and cannot read a number back
    // out of a sentence.
    const error = new Error(tr('draftLoadFailed', { status: response.status }));
    error.status = response.status;
    throw error;
  }
  const body = await response.text();
  const truncated = body.length > DRAFT_TEXT_MAX;
  const preview = {
    content: body.slice(0, DRAFT_TEXT_MAX),
    truncated,
    mime: response.headers.get('Content-Type') || '',
  };
  if (truncated && countRows) {
    preview.total_rows = Math.max(0, countRows(body) - 1);
  }
  return preview;
}

/*
 * Same fetch as loadArtifactDraftText, uncapped: this one feeds an iframe's
 * `srcdoc` (ArtifactViewer's draft-HTML preview branch), and DRAFT_TEXT_MAX
 * above would silently truncate any HTML document over 200KB before it ever
 * reached the DOM. `isHtml` lets the caller fall back to the old direct-`src`
 * behavior for a non-HTML draft content type — org mode's draft preview only
 * ever offers .html here (md/txt/csv take the text-preview branch), so that
 * fallback is Desktop-only and effectively theoretical.
 */
export async function loadArtifactDraftDocument(draftUrl) {
  const url = resolveSameOriginDraftUrl(draftUrl);
  const response = await authFetch(url);
  if (!response.ok) {
    const error = new Error(tr('draftLoadFailed', { status: response.status }));
    error.status = response.status;
    throw error;
  }
  const contentType = response.headers.get('Content-Type') || '';
  return {
    content: await response.text(),
    contentType,
    isHtml: contentType.toLowerCase().startsWith('text/html'),
  };
}

/*
 * A card's draft URL, `/api/v1/artifacts/drafts/{project_ref}/{artifact_id}/{path}`,
 * names the project and the artifact the export route takes. Reading both from
 * the URL addresses exactly the artifact whose file the card links to.
 */
const DRAFT_PATH_RE = /^\/api\/v1\/artifacts\/drafts\/([^/]+)\/([^/]+)\/[^/]/;

function draftArtifactRef(draftUrl) {
  const match = DRAFT_PATH_RE.exec(new URL(resolveSameOriginDraftUrl(draftUrl)).pathname);
  if (!match) throw new Error('Artifact draft URL names no artifact');
  return { projectRef: decodeURIComponent(match[1]), artifactId: decodeURIComponent(match[2]) };
}

/**
 * Exports the artifact's primary file to `format`, written beside it. The body
 * names the format and nothing else: the route always exports the primary
 * file, and answers 422 to any other field.
 *
 * @param {string} draftUrl
 * @param {import('../components/artifact').ArtifactExportFormat} format
 * @returns {Promise<import('../components/artifact').ArtifactExportResult>}
 */
export async function requestArtifactExport(draftUrl, format) {
  const { projectRef, artifactId } = draftArtifactRef(draftUrl);
  return request(
    `/artifacts/workspace/${encodeURIComponent(projectRef)}/${encodeURIComponent(artifactId)}/export`,
    { method: 'POST', body: JSON.stringify({ format }) },
  );
}

/*
 * A signed link to the draft on the draft host. Org web only: /health's
 * `draft_links` (lib/draftLinks.ts) says whether the server hands them out.
 * The link expires in 30 minutes, so the viewer asks for a new one on every
 * open, reload and "open in a browser tab" and never stores it.
 */
export function createDraftLink(projectRef, artifactId, { revision, path } = {}) {
  if (!projectRef || !artifactId) return Promise.reject(new Error('Artifact has no full identity'));
  const body = revision ? { revision } : path ? { path } : {};
  return request(
    `/artifacts/drafts/${encodeURIComponent(projectRef)}/${encodeURIComponent(artifactId)}/link`,
    { method: 'POST', body: JSON.stringify(body) },
  );
}

const DRAFT_FILE_RE = /^\/api\/v1\/artifacts\/drafts\/[^/]+\/[^/]+\/(.+)$/;

/*
 * A signed link to one file of a draft, named by its draft URL: a video, one
 * of its versions or its poster, for a <video> or <img> on the web, which
 * can't send the bearer (ENG-6072). Same expiry and checks as the draft's own
 * link. Resolves to `{ url, expiresAt }`, the url checked by draftLinkUrl.
 */
export async function createDraftFileLink(fileUrl) {
  const { projectRef, artifactId } = draftArtifactRef(fileUrl);
  const match = DRAFT_FILE_RE.exec(new URL(resolveSameOriginDraftUrl(fileUrl)).pathname);
  const path = match[1].split('/').map(decodeURIComponent).join('/');
  const link = await createDraftLink(projectRef, artifactId, { path });
  return { url: draftLinkUrl(link), expiresAt: Number(link?.expiresAt) || 0 };
}

export function loadArtifactSource(artifact, path = null) {
  const ref = artifactRef(artifact);
  if (!ref) return Promise.reject(new Error('Artifact has no full identity'));
  const query = path ? `?path=${encodeURIComponent(path)}` : '';
  return request(`${ref.base}${query}`);
}

export function saveArtifactSource(artifact, { content, expectedRevisionId, path, summary }) {
  const ref = artifactRef(artifact);
  if (!ref) return Promise.reject(new Error('Artifact has no full identity'));
  return request(ref.base, {
    method: 'PUT',
    body: JSON.stringify({ content, expectedRevisionId, path, summary }),
  });
}

/** Rename the artifact (its name, never its slug). Resolves to `{ name, linkTitle }`. */
export function renameArtifact(artifact, name) {
  const ref = artifactRef(artifact);
  if (!ref) return Promise.reject(new Error('Artifact has no full identity'));
  return request(ref.base, { method: 'PATCH', body: JSON.stringify({ name }) });
}

export function loadArtifactRevisions(artifact, path = null) {
  const ref = artifactRef(artifact);
  if (!ref) return Promise.reject(new Error('Artifact has no full identity'));
  const query = path ? `?path=${encodeURIComponent(path)}` : '';
  return request(`${ref.base}/revisions${query}`);
}

export function loadArtifactRevision(artifact, revisionId) {
  const ref = artifactRef(artifact);
  if (!ref) return Promise.reject(new Error('Artifact has no full identity'));
  return request(`${ref.base}/revisions/${encodeURIComponent(revisionId)}`);
}

/*
 * A quick edit from the viewer's chat bar (ENG-4227). The server routes the
 * request, runs the artifact editor directly when the change only needs the
 * artifact's own files, and streams `route`, `progress`, `check_request`,
 * `done` and `error` events. Each parsed event is handed to `onEvent` with its
 * SSE event name as `type`. A refused request (409 busy or stale, 403, ...)
 * throws before any event, in the same error shape as every request here.
 * Resolves when the stream ends; aborting `signal` ends it early.
 *
 * body: { message, history, expectedRevisionId, conversationId, forceRoute,
 *         images?: [{ name, data (base64) }] }
 */
export async function streamQuickEdit(artifact, body, { signal, onEvent } = {}) {
  const ref = artifactRef(artifact);
  if (!ref) throw new Error('Artifact has no full identity');
  const response = await authFetch(`${BASE}${ref.base}/quick-edits`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
    body: JSON.stringify(body),
    signal,
  });
  if (!response.ok) throw await failure(response);
  for await (const event of iterateSSE(response)) {
    if (signal?.aborted) return;
    onEvent?.(event);
  }
}

/*
 * Undo one applied quick edit (ENG-4227): the server puts back every file it
 * changed and removes those it created, all or nothing, and answers
 * `{ editId, restored, removed, revision | null }`. `expectedRevisionId` is
 * the edit's `done.revisionId`, or null. 409s carry a `reason`
 * (files_changed with `paths`, already_undone, quick_edit_running) or, when
 * stale, `currentRevision`; 404 means the undo is no longer kept.
 */
export function undoQuickEdit(artifact, editId, { expectedRevisionId = null } = {}) {
  const ref = artifactRef(artifact);
  if (!ref) return Promise.reject(new Error('Artifact has no full identity'));
  return request(`${ref.base}/quick-edits/${encodeURIComponent(editId)}/undo`, {
    method: 'POST',
    body: JSON.stringify({ expectedRevisionId }),
  });
}

/*
 * Images in comments (ENG-4410): one image stored with the artifact, answered
 * as `{ id, mediaType, size }`; its id goes in the comment's text
 * (lib/commentImages). Whoever may review the artifact may add one.
 */
export async function uploadCommentImage(artifact, file) {
  const ref = artifactRef(artifact);
  if (!ref) throw new Error('Artifact has no full identity');
  const form = new FormData();
  form.append('file', file);
  const response = await authFetch(`${BASE}${ref.base}/comment-images`, { method: 'POST', body: form });
  if (!response.ok) throw await failure(response);
  return response.json();
}

/** Where a comment's image is read, or null. Fetch it with authentication. */
export function commentImageUrl(artifact, imageId) {
  const ref = artifactRef(artifact);
  if (!ref || !imageId) return null;
  return `${BASE}${ref.base}/comment-images/${encodeURIComponent(imageId)}`;
}

/** A comment's image as a Blob, read with the viewer's credential. */
export async function loadCommentImage(artifact, imageId, { signal } = {}) {
  const url = commentImageUrl(artifact, imageId);
  if (!url) throw new Error('Artifact has no full identity');
  const response = await authFetch(url, { signal });
  if (!response.ok) throw await failure(response);
  return response.blob();
}

export function restoreArtifactRevision(artifact, revisionId, expectedRevisionId) {
  const ref = artifactRef(artifact);
  if (!ref) return Promise.reject(new Error('Artifact has no full identity'));
  return request(`${ref.base}/revisions/${encodeURIComponent(revisionId)}/restore`, {
    method: 'POST',
    body: JSON.stringify({ expectedRevisionId }),
  });
}

// The read-only way in: capabilities plus the revision to anchor comments to,
// and nothing that reveals the source. Safe for a reviewer to call, unlike the
// provisioning POST below — 404 means this draft was never shared with us (a
// private draft is deliberately indistinguishable from a missing one).
export function loadArtifactReview(artifact) {
  const ref = artifactRef(artifact);
  if (!ref) return Promise.reject(new Error('Artifact has no full identity'));
  return request(`${ref.base}/review`);
}

// Owner-only: this mints the auth rule that lets co-members comment on the
// draft, so it is the owner's decision to make and answers 403 to anyone else.
export function enableDraftComments(artifact) {
  const ref = artifactRef(artifact);
  if (!ref) return Promise.reject(new Error('Artifact has no full identity'));
  return request(`${ref.base}/comments-access`, { method: 'POST', body: '{}' });
}

// Owner-only, like enableDraftComments above.
//
// On Cloud an artifact autopublishes to its owner alone; these two are how the
// owner then chooses an audience. The read exists because the artifact CARD
// withholds `accessEmails`/`accessPassword` in org mode — one artifacts root is
// shared by the whole organization, so a card cannot tell owner from co-member
// and must assume the worst. This route can, so the Share dialog pre-fills from
// here rather than from the card (ENG-2316).
export function loadArtifactAccess(artifact) {
  const ref = artifactRef(artifact);
  if (!ref) return Promise.reject(new Error('Artifact has no full identity'));
  return request(`${ref.base}/access`);
}

// Who a published artifact reaches, for anyone who may preview it, not only
// its owner (ENG-4455): `{ accessMode, ownerOnly, orgAllowed, allowedTeamIds,
// allowedUserIds, accessEmails, names }`. Never the password. `names` false
// means the caller is outside the artifact's org and is told only how it is
// shared: the lists come back empty.
export function loadArtifactAudience(artifact) {
  const ref = artifactRef(artifact);
  if (!ref) return Promise.reject(new Error('Artifact has no full identity'));
  return request(`${ref.base}/audience`);
}

// Setting an audience is a re-publish server-side: the target stores access
// alongside the bundle and reuses the existing report_id, so the shared URL
// survives the change and nothing has to be unpublished first. `access` goes
// as given, `notify` included: the people this change newly adds whom
// MindsHub emails.
export function setArtifactAccess(artifact, access) {
  const ref = artifactRef(artifact);
  if (!ref) return Promise.reject(new Error('Artifact has no full identity'));
  return request(`${ref.base}/access`, {
    method: 'PUT',
    body: JSON.stringify({ access }),
  });
}

// Publish changes (ENG-4595): the draft goes live at the same link with the
// access it already has. Owner-only; 404 when nothing is published.
export function republishArtifact(artifact) {
  const ref = artifactRef(artifact);
  if (!ref) return Promise.reject(new Error('Artifact has no full identity'));
  return request(`${ref.base}/republish`, { method: 'POST' });
}

// Owner-only, like loadArtifactAccess above: view counts of the published
// artifact and, on a restricted link, who opened it.
export function loadArtifactStats(artifact) {
  const ref = artifactRef(artifact);
  if (!ref) return Promise.reject(new Error('Artifact has no full identity'));
  return request(`${ref.base}/stats`);
}

// `settings`: the analytics switch as a boolean, or `{ tracking,
// require_email }` with omitted fields left unchanged (trackingSettingsBody).
export function setArtifactTracking(artifact, settings) {
  const ref = artifactRef(artifact);
  if (!ref) return Promise.reject(new Error('Artifact has no full identity'));
  return request(`${ref.base}/stats/tracking`, {
    method: 'PUT',
    body: JSON.stringify(trackingSettingsBody(settings)),
  });
}

// One viewer's visits, each with its time per section. Owner-only.
export function loadArtifactStatsViewer(artifact, viewerId) {
  const ref = artifactRef(artifact);
  if (!ref) return Promise.reject(new Error('Artifact has no full identity'));
  if (!viewerId) return Promise.reject(new Error('No viewer'));
  return request(`${ref.base}/stats/viewers/${encodeURIComponent(viewerId)}`);
}

// Deletes every view, visit and viewer recorded for the artifact. Owner-only.
export function deleteArtifactStats(artifact) {
  const ref = artifactRef(artifact);
  if (!ref) return Promise.reject(new Error('Artifact has no full identity'));
  return request(`${ref.base}/stats`, { method: 'DELETE' });
}

export function requestAgentRepair(artifact, payload) {
  const ref = artifactRef(artifact);
  if (!ref) return Promise.reject(new Error('Artifact has no full identity'));
  return request(`${ref.base}/agent-repairs`, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function loadAgentRepair(artifact, repairId) {
  const ref = artifactRef(artifact);
  if (!ref) return Promise.reject(new Error('Artifact has no full identity'));
  return request(`${ref.base}/agent-repairs/${encodeURIComponent(repairId)}`);
}

export function cancelAgentRepair(artifact, repairId, { discardReady = false } = {}) {
  const ref = artifactRef(artifact);
  if (!ref) return Promise.reject(new Error('Artifact has no full identity'));
  // Discarding a ready repair throws away real agent work, so the server only
  // does it when this says so; a queued one is released without the flag.
  return request(`${ref.base}/agent-repairs/${encodeURIComponent(repairId)}/cancel`, {
    method: 'POST',
    body: JSON.stringify({ discardReady }),
  });
}

export function decideAgentRepair(artifact, repairId, status, { expectedHeadRevisionId = null } = {}) {
  const ref = artifactRef(artifact);
  if (!ref) return Promise.reject(new Error('Artifact has no full identity'));
  // Rejecting restores over whatever is head now, so the server needs the head
  // the user was actually shown, not the one the repair was computed against.
  return request(`${ref.base}/agent-repairs/${encodeURIComponent(repairId)}/decision`, {
    method: 'POST',
    body: JSON.stringify({ status, expectedHeadRevisionId }),
  });
}

export function releaseAgentRepairs(artifact, commentThreadId) {
  const ref = artifactRef(artifact);
  if (!ref) return Promise.reject(new Error('Artifact has no full identity'));
  return request(`${ref.base}/agent-repairs/release`, {
    method: 'POST',
    body: JSON.stringify({ commentThreadId }),
  });
}

export { artifactRef };

// The JSON request and its error shape, for the routes beside the workspace's
// that read the same way (lib/videoGenerationApi).
export { request as workspaceRequest, failure as workspaceRequestError };
