// Generated video clips (ENG-6075): cowork-server's routes over MindsHub's
// video API, on the person's video model (Settings → Agent models → Video
// model). A clip takes one to four minutes, so creating one answers at once
// with its id, and the app polls it until it is done.
//
//   POST /api/v1/video/clips             create: the request below, 202 { id, status }
//   GET  /api/v1/video/clips/{id}        { id, status, error?, artifact? }
//                                        status: queued | in_progress | completed | failed
//                                        artifact: the finished clip's artifact card
//   POST /api/v1/video/references        multipart `file`: { id, kind, name }
//
// A reference is one of
//   { kind, upload: id }                         a file uploaded with the route above
//   { kind, artifact: { projectRef, artifactId } } an artifact (an Anton output included)
//   { kind: 'image', artifact, at }              a video artifact's frame at `at` seconds
//   { kind: 'video', artifact, start, end }      a video artifact's range
// and the prompt names them `@Image1`, `@Video1`, `@Audio1` in the order they
// were added, numbered per kind.

import { authFetch, BASE } from '../api';
import { artifactIdentity } from './artifactIdentity';
import { workspaceRequest, workspaceRequestError } from './artifactWorkspaceApi';

export const CLIP_MODES = ['new', 'continue', 'edit'];
export const CLIP_DONE = new Set(['completed', 'failed']);
// Server polls the provider; this only reads the server's own record.
export const CLIP_POLL_MS = 5000;
// The provider's limits on references, checked here so a request fails early.
export const MAX_REFERENCES = { image: 20, video: 5, audio: 5 };

/** The kind of reference a file or artifact makes, by its media type or extension. */
export function referenceKind({ type = '', name = '' } = {}) {
  const mime = String(type).toLowerCase();
  const ext = String(name).toLowerCase().replace(/^.*(\.[^.]+)$/, '$1');
  if (mime.startsWith('image/') || ['.png', '.jpg', '.jpeg', '.webp', '.gif'].includes(ext)) return 'image';
  if (mime.startsWith('video/') || ['.mp4', '.m4v', '.webm', '.mov'].includes(ext)) return 'video';
  if (mime.startsWith('audio/') || ['.mp3', '.wav', '.m4a', '.aac', '.ogg'].includes(ext)) return 'audio';
  return null;
}

/** `{ projectRef, artifactId }` for an artifact card, or null without a full identity. */
export function artifactReference(artifact) {
  const artifactId = artifactIdentity(artifact);
  return artifactId ? { projectRef: String(artifact?.projectId || 'local'), artifactId } : null;
}

/**
 * The tag each reference goes by in the prompt: `@Image1`, `@Video1`,
 * `@Audio1`, numbered per kind in the order they were added.
 *
 * @param {{ kind: string }[]} references
 * @returns {string[]}
 */
export function referenceTags(references) {
  const counts = { image: 0, video: 0, audio: 0 };
  return (references || []).map((ref) => {
    counts[ref.kind] = (counts[ref.kind] || 0) + 1;
    return `@${ref.kind.charAt(0).toUpperCase()}${ref.kind.slice(1)}${counts[ref.kind]}`;
  });
}

/** Which kinds have more references than the provider takes, or []. */
export function referencesOverLimit(references) {
  const counts = {};
  for (const ref of references || []) counts[ref.kind] = (counts[ref.kind] || 0) + 1;
  return Object.keys(MAX_REFERENCES).filter((kind) => (counts[kind] || 0) > MAX_REFERENCES[kind]);
}

/** The body the create route takes: only the fields it reads, references as sent. */
export function clipRequestBody({
  prompt, mode = 'new', duration, ratio, resolution, moderation, references = [], previousVideo = null,
  projectRef = null, conversationId = null,
}) {
  return {
    prompt: String(prompt || '').trim(),
    mode: CLIP_MODES.includes(mode) ? mode : 'new',
    duration,
    ratio,
    resolution,
    moderation,
    references: references.map(({ kind, upload, artifact, at, start, end }) => ({
      kind,
      ...(upload ? { upload } : {}),
      ...(artifact ? { artifact } : {}),
      ...(Number.isFinite(at) ? { at } : {}),
      ...(Number.isFinite(start) ? { start } : {}),
      ...(Number.isFinite(end) ? { end } : {}),
    })),
    ...(previousVideo ? { previousVideo } : {}),
    ...(projectRef ? { projectRef } : {}),
    ...(conversationId ? { conversationId } : {}),
  };
}

/** Starts a clip. Resolves `{ id, status }`. */
export function createClip(body) {
  return workspaceRequest('/video/clips', { method: 'POST', body: JSON.stringify(body) });
}

/** The clip's record: `{ id, status, error?, artifact? }`. */
export function readClip(id, { signal } = {}) {
  return workspaceRequest(`/video/clips/${encodeURIComponent(id)}`, { signal });
}

/** Uploads a file to use as a reference. Resolves `{ id, kind, name }`. */
export async function uploadClipReference(file, { signal } = {}) {
  const form = new FormData();
  form.append('file', file);
  const response = await authFetch(`${BASE}/video/references`, { method: 'POST', body: form, signal });
  if (!response.ok) throw await workspaceRequestError(response);
  return response.json();
}
