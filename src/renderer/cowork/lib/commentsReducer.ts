// Pure realtime-merge logic for artifact comment threads.
//
// A thread is the inference row: { id, selector, status, version, updated_at,
// payload: { author:{email}, text, replies:[{author:{email}, text, created_at}] } }.
// SSE events carry the whole updated thread + a `type`; clients upsert by id and
// ignore any event whose version is <= the one they already hold (idempotent,
// reorder-safe). Kept pure so it's trivially testable.

import { isSharedArtifactRole } from './artifactAuthorship';

type Person = { user_id?: string | number; email?: string };
type Entry = { author?: Person; text?: string; created_at?: string };
export type CommentThread = {
  id: string;
  type?: string;
  selector?: string | null;
  status?: string;
  version?: number;
  updated_at?: string;
  payload?: Entry & { replies?: Entry[] };
};

export function upsertThread(threads: CommentThread[] | null, event?: CommentThread | null) {
  const list = threads || [];
  const id = event && event.id;
  if (!id) return list;
  const idx = list.findIndex((t) => t.id === id);
  if (event.type === 'thread.deleted') {
    if (idx === -1) return list;
    const next = list.slice();
    next.splice(idx, 1);
    return next;
  }
  if (idx === -1) return [...list, event];
  if ((event.version || 0) <= (list[idx].version || 0)) return list; // stale/dup
  const next = list.slice();
  next[idx] = event;
  return next;
}

// Max updated_at (ISO string) across the loaded threads — the `since` cursor for
// the SSE replay that closes the load→subscribe gap.
export function maxUpdatedAt(threads: CommentThread[] | null) {
  let m = '';
  (threads || []).forEach((t) => {
    if (t.updated_at && t.updated_at > m) m = t.updated_at;
  });
  return m;
}

// View helpers so the UI reads a stable shape regardless of payload nesting.
export function threadText(t?: CommentThread | null) {
  return (t && t.payload && t.payload.text) || '';
}
export function threadAuthorEmail(t?: CommentThread | null) {
  return (t && t.payload && t.payload.author && t.payload.author.email) || '';
}
export function threadReplies(t?: CommentThread | null) {
  return (t && t.payload && t.payload.replies) || [];
}
export function replyAuthorEmail(r?: Entry | null) {
  return (r && r.author && r.author.email) || '';
}

// Authorship for UI gating only (the server re-checks on every write). `entry` is
// a thread payload or a reply; both carry author.user_id (a keycloak sub). `viewer`
// is the server-echoed identity from GET /threads.
export function viewerCanEdit(entry: Entry | null, viewer: Person | null) {
  const uid = viewer && viewer.user_id;
  const aid = entry && entry.author && entry.author.user_id;
  return !!uid && !!aid && String(aid) === String(uid);
}
// Still to review: resolved and dismissed threads are done with.
export function isOpenThread(t: Pick<CommentThread, 'status'>) {
  return t.status !== 'resolved' && t.status !== 'dismissed';
}
// What a new thread from this viewer is: anyone but the owner (a commenter)
// reports issues; the owner leaves review notes.
export function commentKindFor(viewer?: { role?: string } | null) {
  return isSharedArtifactRole(viewer?.role) ? 'issue' : 'review';
}

// ISO8601 (inference) -> epoch seconds; numbers pass through.
export function isoToEpoch(s: string | number) {
  if (typeof s === 'number') return s;
  const t = Date.parse(s);
  return Number.isFinite(t) ? Math.floor(t / 1000) : 0;
}
