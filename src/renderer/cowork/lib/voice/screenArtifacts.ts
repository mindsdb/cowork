type VideoSnapshot = {
  time: number;
  duration: number;
  paused: boolean;
  selection?: { start: number; end?: number } | null;
  scene?: string | null;
};
type VisibleArtifact = { video?: VideoSnapshot | null; title?: string; type?: string; text?: string; reading?: boolean; changeable?: boolean };
type Reader = {
  read: () => VisibleArtifact | null;
  change: ((request: string) => Promise<string | null> | string | null) | null;
};

// The artifacts open on screen, for the voice call's operator (operator.js
// describeScreen), so "what's in that document?" can be answered. An open
// artifact viewer registers a reader while it shows one; the operator reads
// each artifact's title, type and the start of its visible text when it
// describes the screen. The text is the artifact's, written by anyone, so the
// server keeps it as data like the rest of the snapshot.

import { formatTimeRange, formatVideoTime } from '../videoTime';

export const MAX_ARTIFACT_EXCERPT_CHARS = 2000;
// Lines short enough that the server's per-line cap never cuts the excerpt.
const EXCERPT_LINE_CHARS = 200;
const MAX_ARTIFACTS = 2;

const readers = new Map<number, Reader>();
let nextKey = 0;

/**
 * Registers `read`, which returns `{ title, type, text }` for an artifact on
 * screen now (or null), until the returned function is called. `reading`
 * says its text is still being read, when it has none yet.
 *
 * `change`, when given, asks for a change to it the way its "Ask for a
 * change" box does: called with the request, it resolves with what to tell
 * the call, or throws why it can't. It returns null when the artifact takes
 * no changes right now.
 *
 * @param {() => ({ title?: string, type?: string, text?: string, reading?: boolean } | null)} read
 * @param {((request: string) => (Promise<string> | string | null)) | null} [change]
 * @returns {() => void}
 */
export function showArtifactOnScreen(read: Reader['read'], change: Reader['change'] = null) {
  nextKey += 1;
  const key = nextKey;
  readers.set(key, { read, change });
  return () => { readers.delete(key); };
}

/** The artifacts on screen now, the latest opened first. */
export function artifactsOnScreen() {
  const out: VisibleArtifact[] = [];
  [...readers.values()].reverse().forEach(({ read, change }) => {
    let artifact;
    try { artifact = read(); } catch { artifact = null; }
    if (artifact) out.push(change ? { ...artifact, changeable: true } : artifact);
  });
  return out.slice(0, MAX_ARTIFACTS);
}

/**
 * Asks for `request` as a change to the artifact on screen that takes
 * changes, the latest opened. Resolves with what to tell the call.
 */
export async function changeArtifactOnScreen(request: string) {
  const text = String(request || '').trim();
  if (!text) throw new Error('Say what to change.');
  for (const { change } of [...readers.values()].reverse()) {
    if (!change) continue;
    const said = await change(text);
    if (said != null) return said;
  }
  throw new Error('No artifact on screen takes changes right now.');
}

/** The start of `text` as one run of words, at most `max` characters. */
export function artifactExcerpt(text: string | undefined, max = MAX_ARTIFACT_EXCERPT_CHARS) {
  const flat = String(text || '').replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

/** The visible text of an HTML document, without its scripts and styles. */
export function htmlText(html: string) {
  if (!html || typeof DOMParser !== 'function') return '';
  const doc = new DOMParser().parseFromString(String(html), 'text/html');
  doc.querySelectorAll('script, style, noscript, template').forEach((el) => el.remove());
  // A space after each element, so a heading and the paragraph after it stay two words.
  doc.body?.querySelectorAll('*').forEach((el) => el.append(' '));
  return doc.body?.textContent || '';
}

/* What the heading says of an artifact with no text yet: one whose text is
   still being read can be asked about again in a moment. */
const noText = (a: VisibleArtifact) => (a.reading ? 'Its text is still being read: ask again in a moment.' : 'No text of it can be read.');

/*
 * A video on screen (ENG-6072): where it is, what is selected on its
 * timeline, and how to ask for a change to that part. `video` is
 * `{ time, duration, paused, selection, scene }` (useVideoReview's snapshot).
 */
function describeVideo(a: VisibleArtifact, v: VideoSnapshot) {
  const at = `${v.paused ? 'paused at' : 'playing at'} ${formatVideoTime(v.time)} of ${formatVideoTime(v.duration)}`;
  const scene = v.scene ? `, in the scene "${v.scene}"` : '';
  const selected = v.selection ? ` The person selected ${formatTimeRange(v.selection)} on its timeline.` : '';
  const part = v.selection ? formatTimeRange(v.selection) : formatVideoTime(v.time);
  const lines = [`Open artifact: "${a.title || 'Untitled'}" (video), ${at}${scene}.${selected}`];
  // A line of its own, so the server's cut of a long title never drops it.
  if (a.changeable) {
    lines.push(`It takes changes: for "this part" or "here", start change_artifact's request with "At ${part}:"; for the whole video, name no time.`);
  }
  return lines;
}

/** The snapshot's lines for the artifacts on screen: a heading and the excerpt, in short lines. */
export function describeArtifacts(artifacts: VisibleArtifact[]) {
  const lines: string[] = [];
  (artifacts || []).forEach((a) => {
    if (a.video) {
      lines.push(...describeVideo(a, a.video));
      return;
    }
    const excerpt = artifactExcerpt(a.text);
    const type = a.type ? ` (${a.type})` : '';
    const takes = a.changeable ? ' It takes changes: change_artifact asks for one.' : '';
    lines.push(`Open artifact: "${a.title || 'Untitled'}"${type}.${takes} ${excerpt ? 'The start of its visible text:' : noText(a)}`);
    for (let i = 0; i < excerpt.length; i += EXCERPT_LINE_CHARS) lines.push(`| ${excerpt.slice(i, i + EXCERPT_LINE_CHARS)}`);
  });
  return lines;
}
