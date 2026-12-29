// Generated video clips (ENG-6075): cowork-server's routes over MindsHub's
// video API, on the person's video model (Settings → Agent → Video model).
// A clip takes one to four minutes: creating one answers at once with the
// inference job, and the app polls it until it is done.
//
//   GET  /api/v1/videos/availability   { available, reason, message?, model, profile, choices }
//   POST /api/v1/videos/               { prompt, model?, duration?, ratio?, resolution?,
//                                        moderation?, previousVideo?, references } → job
//   GET  /api/v1/videos/{id}           the job: { id, status, progress?, error?, ... }
//   GET  /api/v1/videos/{id}/content   the MP4 (Range passes through)
//   POST /api/v1/videos/{id}/artifact  { projectId, title, prompt?, duration?, ratio? }
//                                      → { artifactId, slug, path, sidecar, projectId }
//   POST /api/v1/files/                multipart `file` + `purpose`: an upload, `{ id, filename }`
//
// A reference is `{ role: image | video | audio, source }`, the source one of
//   { type: 'artifact', projectRef, artifactId, path }   a file of an artifact
//   { type: 'file', fileId }                             an uploaded file
//   { type: 'frame', projectRef, artifactId, path, at }  a frame of a video artifact (an image)
//   { type: 'range', projectRef, artifactId, path, start, end }  part of one (a video)
// Frames and ranges are cut on the desktop only; a multi-tenant server answers
// 501 and asks for the whole video instead. The prompt names references
// `@Image1`, `@Video1`, `@Audio1` in the order they were added, per role.

import { authFetch, BASE } from '../api';
import { artifactIdentity } from './artifactIdentity';
import { workspaceRequest, workspaceRequestError } from './artifactWorkspaceApi';
import { urlFileName } from './videoSidecar';

export const CLIP_MODES = ['new', 'continue', 'edit'];
// Inference's job states that end a poll.
export const CLIP_DONE = new Set(['completed', 'failed', 'cancelled', 'expired']);
// The server reads inference each time; this only paces the reads.
export const CLIP_POLL_MS = 5000;
// The provider's limits on references, checked here so a request fails early.
export const MAX_REFERENCES = { image: 20, video: 5, audio: 5 };
// What an upload for a reference is filed under.
const UPLOAD_PURPOSE = 'video_reference';

/** The role a file or artifact plays as a reference, by its media type or extension. */
export function referenceRole({ type = '', name = '' } = {}) {
  const mime = String(type).toLowerCase();
  const ext = String(name).toLowerCase().replace(/^.*(\.[^.]+)$/, '$1');
  if (mime.startsWith('image/') || ['.png', '.jpg', '.jpeg', '.webp'].includes(ext)) return 'image';
  if (mime.startsWith('video/') || ['.mp4', '.webm', '.mov', '.m4v'].includes(ext)) return 'video';
  if (mime.startsWith('audio/') || ['.mp3', '.wav', '.m4a', '.aac', '.ogg'].includes(ext)) return 'audio';
  return null;
}

/** The file of an artifact, as the routes name it: its entry file's name. */
export function artifactFilePath(artifact) {
  return urlFileName(artifact?.draftUrl || artifact?.serveUrl || '')
    || String(artifact?.path || '').split('/').pop() || '';
}

/**
 * `{ projectRef, artifactId, path }` for an artifact card, or null without a
 * full identity or a file.
 */
export function artifactSource(artifact) {
  const artifactId = artifactIdentity(artifact);
  const path = artifactFilePath(artifact);
  return artifactId && path ? { projectRef: String(artifact?.projectId || 'local'), artifactId, path } : null;
}

/**
 * The tag each reference goes by in the prompt: `@Image1`, `@Video1`,
 * `@Audio1`, numbered per role in the order they were added.
 *
 * @param {{ role: string }[]} references
 * @returns {string[]}
 */
export function referenceTags(references) {
  const counts = { image: 0, video: 0, audio: 0 };
  return (references || []).map((ref) => {
    counts[ref.role] = (counts[ref.role] || 0) + 1;
    return `@${ref.role.charAt(0).toUpperCase()}${ref.role.slice(1)}${counts[ref.role]}`;
  });
}

/** Which roles have more references than the provider takes, or []. */
export function referencesOverLimit(references) {
  const counts = {};
  for (const ref of references || []) counts[ref.role] = (counts[ref.role] || 0) + 1;
  return Object.keys(MAX_REFERENCES).filter((role) => (counts[role] || 0) > MAX_REFERENCES[role]);
}

/** The body the create route takes: only the fields it reads, each reference as `{ role, source }`. */
export function clipRequestBody({
  prompt, duration, ratio, resolution, moderation, references = [], previousVideo = null,
}) {
  return {
    prompt: String(prompt || '').trim(),
    ...(Number.isFinite(duration) ? { duration } : {}),
    ...(ratio ? { ratio } : {}),
    ...(resolution ? { resolution } : {}),
    ...(moderation ? { moderation } : {}),
    ...(previousVideo ? { previousVideo } : {}),
    references: references.map(({ role, source }) => ({ role, source })),
  };
}

/** Whether video can be made now, and why not. */
export function readVideoAvailability({ signal } = {}) {
  return workspaceRequest('/videos/availability', { signal });
}

/** Starts a clip. Resolves inference's job, `{ id, status, ... }`. */
export function createClip(body) {
  return workspaceRequest('/videos/', { method: 'POST', body: JSON.stringify(body) });
}

/** The clip's job: `{ id, status, progress?, error? }`. */
export function readClip(id, { signal } = {}) {
  return workspaceRequest(`/videos/${encodeURIComponent(id)}`, { signal });
}

/** Where the finished clip plays from (Range-capable). */
export function clipContentUrl(id) {
  return `${BASE}/videos/${encodeURIComponent(id)}/content`;
}

/** Keeps a finished clip as an artifact of the project, with its sidecar. */
export function saveClipArtifact(id, { projectId, title, prompt = '', duration = null, ratio = null }) {
  return workspaceRequest(`/videos/${encodeURIComponent(id)}/artifact`, {
    method: 'POST',
    body: JSON.stringify({
      projectId, title, prompt,
      ...(Number.isFinite(duration) ? { duration } : {}),
      ...(ratio ? { ratio } : {}),
    }),
  });
}

/** Uploads a file to use as a reference. Resolves `{ id, filename }`. */
export async function uploadClipReference(file, { signal } = {}) {
  const form = new FormData();
  form.append('file', file);
  form.append('purpose', UPLOAD_PURPOSE);
  const response = await authFetch(`${BASE}/files/`, { method: 'POST', body: form, signal });
  if (!response.ok) throw await workspaceRequestError(response);
  return response.json();
}
