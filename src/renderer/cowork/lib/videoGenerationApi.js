// Generated video clips (ENG-6075): cowork-server's routes over MindsHub's
// video API, on the person's video model (Settings → Agent → Video model).
// A clip takes one to four minutes: creating one answers at once with the
// inference job, and the app polls it until it is done.
//
//   GET  /api/v1/videos/availability   { available, reason, message?, model, profile, choices }
//   POST /api/v1/videos/               { prompt, model?, duration?, ratio?, resolution?,
//                                        moderation?, previousVideo?, references } → job
//                                      previousVideo: an inference id, or an artifact,
//                                      range or file source (never a frame)
//   GET  /api/v1/videos/{id}           the job: { id, status, progress?, error?, ... }
//   GET  /api/v1/videos/               { data: [job], has_more } (`limit`, `after`, `order`)
//   GET  /api/v1/videos/{id}/content   the MP4 (Range passes through)
//   POST /api/v1/videos/{id}/media-link  { url, expiresAt }: a 10-minute link to the MP4
//                                      on the draft host, for a web <video>; 404
//                                      `media_links_unavailable` where there are none
//   POST /api/v1/videos/{id}/artifact  { projectId, title, prompt?, duration?, ratio? }
//                                      → { artifactId, slug, path, sidecar, projectId, agentPath }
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
//
// A create that fails at a gateway (502/503/504) or times out says
// `mayHaveStarted`: the job may exist anyway, so the recent clips are read
// before the person is offered to send it again.

import { authFetch, BASE } from '../api';
import { artifactIdentity } from './artifactIdentity';
import { workspaceRequest, workspaceRequestError } from './artifactWorkspaceApi';
import { draftLinkUrl } from './draftLinkRules';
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

// What a reference may be, by extension: the server checks the bytes are that
// container's: mp4/mov/m4v video, mp3/wav/m4a/ogg audio, png/jpeg/webp images.
const REFERENCE_EXTS = {
  image: ['.png', '.jpg', '.jpeg', '.webp'],
  video: ['.mp4', '.mov', '.m4v'],
  audio: ['.mp3', '.wav', '.m4a', '.ogg'],
};
// The server's ceiling on one request's references together (422 `references_too_large`).
export const MAX_REFERENCE_TOTAL_MB = 45;
export const MAX_REFERENCE_TOTAL_BYTES = MAX_REFERENCE_TOTAL_MB * 1024 * 1024;

/** The bytes of the references whose size is known here (uploads). */
export function referencesBytes(references) {
  return (references || []).reduce((total, ref) => total + (Number(ref?.bytes) || 0), 0);
}

// A 720p clip's frame per ratio (cowork-server OUTPUT_SIZES_720P), and the
// rate references and clips come at.
const OUTPUT_SIZES_720P = {
  '16:9': [1280, 720], '9:16': [720, 1280], '4:3': [960, 720], '3:4': [720, 960], '1:1': [720, 720], '21:9': [1680, 720],
};
const CLIP_FPS = 24;
// How long a video to continue or edit may be (422 `reference_too_short` / `reference_too_long`).
const REFERENCE_SECONDS_MIN = 4;
const REFERENCE_SECONDS_MAX = 30;

/**
 * Whether a video, by its sidecar, is already what a clip of `ratio` at
 * `resolution` is made from: 24 fps at the output size, 4 to 30 seconds long. A cloud server
 * doesn't conform a video (422 `reference_needs_conform`), so continuing or
 * editing one there needs it.
 */
export function videoIsConformed(sidecar, { ratio, resolution = '720p' } = {}) {
  const size = resolution === '720p' ? OUTPUT_SIZES_720P[ratio] : null;
  const seconds = Number(sidecar?.duration);
  return !!size && sidecar?.fps === CLIP_FPS
    && sidecar?.size?.width === size[0] && sidecar?.size?.height === size[1]
    && seconds >= REFERENCE_SECONDS_MIN && seconds <= REFERENCE_SECONDS_MAX;
}

/**
 * Where Anton finds a clip kept as an artifact: the save's `agentPath`, else
 * `.anton/artifacts/<slug>/<file>` from the artifact's slug (or its folder)
 * and its file. Empty when neither is known.
 */
export function clipAgentPath(clip) {
  if (clip?.agentPath) return String(clip.agentPath);
  const lastSegment = (value) => String(value || '').split(/[\\/]/).filter(Boolean).pop() || '';
  const parent = String(clip?.path || '').replace(/[\\/][^\\/]*$/, '');
  const slug = clip?.slug || lastSegment(clip?.folder) || lastSegment(parent);
  const file = artifactFilePath(clip);
  return slug && file ? `.anton/artifacts/${slug}/${file}` : '';
}
/** The file picker's `accept`: only what the server takes as a reference. */
export const REFERENCE_ACCEPT = Object.values(REFERENCE_EXTS).flat().join(',');

/** The role a file or artifact plays as a reference, by its extension; null for any other file. */
export function referenceRole({ name = '' } = {}) {
  const ext = String(name).toLowerCase().replace(/^.*(\.[^.]+)$/, '$1');
  return Object.keys(REFERENCE_EXTS).find((role) => REFERENCE_EXTS[role].includes(ext)) || null;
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

/** Whether a failed create may have started the job anyway (a gateway error or a timeout). */
export function clipMayHaveStarted(error) {
  if (error?.name === 'AbortError') return false;
  if (error?.detail?.mayHaveStarted === true) return true;
  return [502, 503, 504].includes(Number(error?.status)) || (error instanceof TypeError && !error.status);
}

/** The person's recent clips, newest first unless `order` says otherwise: `{ data, has_more }`. */
export function listClips({ limit = 20, after = '', order = 'desc', signal } = {}) {
  const query = new URLSearchParams({ limit: String(limit), order });
  if (after) query.set('after', after);
  return workspaceRequest(`/videos/?${query}`, { signal });
}

/** A 10-minute link to the finished clip on the draft host, for a web <video>: `{ url, expiresAt }`. */
export async function clipMediaLink(id) {
  const link = await workspaceRequest(`/videos/${encodeURIComponent(id)}/media-link`, { method: 'POST', body: '{}' });
  return { url: draftLinkUrl(link, '/_v/'), expiresAt: Number(link?.expiresAt) || 0 };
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
