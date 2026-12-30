// Times in a video artifact (ENG-6072): how they read ("0:12", "0:12–0:15"),
// and the time anchor a comment or an "Ask for a change" request carries.
//
// A time anchor rides in the comment's `selector` JSON, as a text or block
// anchor does: `{"kind":"time","start":12.4,"end":15.0}`, with `end` left out
// for a single moment. A comment on a version other than the main file (a
// variant in the video's sidecar) names it in `variant`, and a request about
// one sound track names it in `track` (ENG-6108). The same object goes
// with a quick edit as `anchor`; a request about the whole video has none.

import i18n from '../../lib/i18n';

const tr = (key, vars) => i18n.t(`video.${key}`, { ns: 'artifacts', ...vars });

// Anchors keep a tenth of a second: finer than a person can point, and short in JSON.
const round = (seconds) => Math.round(seconds * 10) / 10;
// A range shorter than this is a moment: a drag that barely moved, or I and O on one frame.
const MIN_RANGE_SECONDS = 0.2;
// The sound tracks a time anchor may name (ENG-6108).
const TRACKS = new Set(['music', 'voice', 'sfx']);

/** `seconds` as a clock: "0:12", "1:05", "1:02:03". Negative or unknown reads as 0:00. */
export function formatVideoTime(seconds) {
  const total = Number.isFinite(seconds) && seconds > 0 ? Math.floor(seconds) : 0;
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = String(total % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
}

/** "0:12" for a moment, "0:12–0:15" for a range. */
export function formatTimeRange(anchor) {
  if (!anchor) return '';
  const start = formatVideoTime(anchor.start);
  return Number.isFinite(anchor.end) ? `${start}–${formatVideoTime(anchor.end)}` : start;
}

/** The same, as a screen reader says it: "at 0:12", "from 0:12 to 0:15". */
export function spokenTimeRange(anchor) {
  if (!anchor) return '';
  return Number.isFinite(anchor.end)
    ? tr('spokenRange', { start: formatVideoTime(anchor.start), end: formatVideoTime(anchor.end) })
    : tr('spokenMoment', { time: formatVideoTime(anchor.start) });
}

/**
 * A time anchor from `start` (and `end`), or null when `start` is no time.
 * Ordered, never negative, rounded to a tenth; a range shorter than a fifth of
 * a second is a moment. `variant` names the version it was made on, if not the main file.
 */
export function makeTimeAnchor(start, end = null, variant = null) {
  if (!Number.isFinite(start)) return null;
  let a = Math.max(0, start);
  let b = Number.isFinite(end) ? Math.max(0, end) : null;
  if (b !== null && b < a) [a, b] = [b, a];
  const anchor = { kind: 'time', start: round(a) };
  if (b !== null && b - a >= MIN_RANGE_SECONDS) anchor.end = round(b);
  if (typeof variant === 'string' && variant) anchor.variant = variant;
  return anchor;
}

/**
 * The time anchor a comment's selector holds, or null for any other selector
 * (a CSS path, a text or block anchor, none). Takes the JSON string or the object.
 */
export function parseTimeAnchor(selector) {
  if (!selector) return null;
  let value = selector;
  if (typeof selector === 'string') {
    if (!selector.trimStart().startsWith('{')) return null;
    try { value = JSON.parse(selector); } catch { return null; }
  }
  if (!value || typeof value !== 'object' || value.kind !== 'time') return null;
  const start = Number(value.start);
  const end = value.end == null ? null : Number(value.end);
  if (!Number.isFinite(start) || start < 0) return null;
  return makeTimeAnchor(start, Number.isFinite(end) ? end : null, value.variant);
}

/** The selector JSON a comment stores for `anchor`. */
export function timeAnchorSelector(anchor) {
  return JSON.stringify(anchor);
}

/** The anchor without what only the viewer uses, as the server takes it. */
export function anchorForRequest(anchor) {
  if (!anchor) return null;
  const out = { kind: 'time', start: anchor.start };
  if (Number.isFinite(anchor.end)) out.end = anchor.end;
  if (anchor.variant) out.variant = anchor.variant;
  if (TRACKS.has(anchor.track)) out.track = anchor.track;
  return out;
}

/** The scenes (from the video's sidecar) a moment or range falls in, in order. */
export function scenesForAnchor(anchor, scenes) {
  if (!anchor || !Array.isArray(scenes)) return [];
  const start = anchor.start;
  const end = Number.isFinite(anchor.end) ? anchor.end : anchor.start;
  return scenes.filter((scene) => (Number.isFinite(anchor.end)
    ? scene.start < end && scene.end > start
    : scene.start <= start && start < scene.end));
}

/** The scene playing at `seconds`, or null. */
export function sceneAt(seconds, scenes) {
  return scenesForAnchor({ start: seconds }, scenes)[0] || null;
}

const MAX_SCOPE_LINE = 400;

/**
 * The human line for a time scope: "At 0:12–0:15 (scene: Features)". It heads
 * a comment sent to Anton and a scoped request from the "Ask for a change" bar.
 */
export function timeScopeLine(anchor, scenes = []) {
  if (!anchor) return '';
  const range = formatTimeRange(anchor);
  // A sound track's scope (ENG-6108) names the track first: "Voice-over, 0:12–0:20";
  // a track anchor with no `end` is the whole track: "Music, whole video".
  const track = TRACKS.has(anchor.track) ? tr(`sound.trackLong.${anchor.track}`) : '';
  const whole = Boolean(track) && anchor.end == null;
  const labels = whole ? [] : scenesForAnchor(anchor, scenes).map((scene) => scene.label).filter(Boolean);
  const line = track
    ? (whole
      ? tr('scopeLineTrackWhole', { track })
      : labels.length
        ? tr('scopeLineTrackScenes', { track, range, count: labels.length, scenes: labels.join(', ') })
        : tr('scopeLineTrack', { track, range }))
    : labels.length
      ? tr('scopeLineScenes', { range, count: labels.length, scenes: labels.join(', ') })
      : tr('scopeLine', { range });
  // One line, as long as the server's (MAX_SCOPE_LINE), so a history entry fits its limit.
  const flat = line.split(/\s+/).filter(Boolean).join(' ');
  return flat.length <= MAX_SCOPE_LINE ? flat : `${flat.slice(0, MAX_SCOPE_LINE - 1)}…`;
}

// "At 0:12:" / "at 1:02–1:10 —" at the head of a request said on a call.
const LEADING_SCOPE_RE = /^\s*(?:at|from)?\s*((?:\d+:)?\d{1,2}:\d{2})(?:\s*(?:[–—-]|to)\s*((?:\d+:)?\d{1,2}:\d{2}))?\b[\s:,.—–-]*/i;

function clockSeconds(text) {
  return text.split(':').reduce((total, part) => total * 60 + Number(part), 0);
}

/**
 * A time anchor from the start of `request` ("At 0:12–0:15: slow the caption
 * down"), as the voice call's operator phrases a change to part of a video,
 * or null when the request names no time first.
 */
export function leadingTimeAnchor(request) {
  const match = LEADING_SCOPE_RE.exec(String(request || ''));
  if (!match) return null;
  return makeTimeAnchor(clockSeconds(match[1]), match[2] ? clockSeconds(match[2]) : null);
}
