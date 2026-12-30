// A video artifact's sidecar (ENG-6072): Anton writes `<name>.video.json`
// beside each MP4 it makes, with
//   version, duration, fps, size, aspect,
//   scenes: [{ id, start, end, label, source: filmed|asset|generated }],
//   style, languages,
//   variants: [{ name, file, aspect, language }],
//   audio: { music: { file, source: generated|synth, prompt, on, volume },
//            voiceover: { file, voice: { id, name }, lines: [{ start, end, text, file }],
//                         on, volume, speed },
//            sfx: { file, on, volume } }   (ENG-6108; each track optional)
// The preview reads it for the timeline's scene marks and the variants
// switcher. A video without one, or with one this reads as nothing, plays in
// a plain player.
//
// The sidecar and every variant sit in the video's folder, so each is read
// from the video's own URL with its last segment swapped: the drafts route
// and the serve route both name the file by its path in the artifact.

import { fetchAuthenticatedResponse } from './authenticatedResource';

const SCENE_SOURCES = new Set(['filmed', 'asset', 'generated']);
// More than a promo video ever has, and few enough to draw.
const MAX_SCENES = 200;
const MAX_VARIANTS = 24;
const MAX_LABEL_CHARS = 120;

const text = (value, max = MAX_LABEL_CHARS) => (typeof value === 'string' ? value.trim().slice(0, max) : '');
// A file beside the video: a plain name only, never a path.
const plainName = (value) => { const name = text(value, 300); return name && !/[\\/]/.test(name) ? name : ''; };
const seconds = (value) => (Number.isFinite(Number(value)) && Number(value) >= 0 ? Number(value) : null);

/** The URL of `file`, a name in the same folder as the file at `url`. '' when either is unusable. */
export function siblingFileUrl(url, file) {
  const name = text(file, 300);
  // A plain name only: a path could climb out of the folder.
  if (!url || !name || /[\\/]/.test(name) || name === '.' || name === '..' || /^(?:blob|data):/i.test(url)) return '';
  try {
    const parsed = new URL(url, 'http://placeholder.invalid');
    parsed.pathname = parsed.pathname.replace(/[^/]*$/, encodeURIComponent(name));
    parsed.search = '';
    parsed.hash = '';
    return /^[a-z][a-z0-9+.-]*:/i.test(url) ? parsed.href : `${parsed.pathname}`;
  } catch {
    return '';
  }
}

/** The file name at the end of `url`, decoded ('' when none). */
export function urlFileName(url) {
  try {
    const path = new URL(url, 'http://placeholder.invalid').pathname;
    return decodeURIComponent(path.slice(path.lastIndexOf('/') + 1));
  } catch {
    return '';
  }
}

/** `<name>.video.json` for the video at `url`: promo.mp4 → promo.video.json. */
export function videoSidecarUrl(url) {
  const name = urlFileName(url);
  if (!name) return '';
  const stem = name.replace(/\.[^.]+$/, '');
  return stem ? siblingFileUrl(url, `${stem}.video.json`) : '';
}

const MAX_LINES = 400;
const MAX_LINE_CHARS = 1000;
// The shortest span a voice-over line takes, in seconds: the precision a request names a time to.
export const MIN_LINE_S = 0.1;
// A sound stem's file: a plain audio file name beside the video (mp3, wav or
// m4a, the types the server streams), never a path, a URL or a dot name.
const STEM_FILE = /^(?!\.)[^\\/:]{1,200}\.(?:mp3|wav|m4a)$/i;
export const stemFileName = (value) => {
  const name = text(value, 300);
  return STEM_FILE.test(name) && !name.includes('..') && !/\p{Cc}/u.test(name) ? name : '';
};
const volumeOf = (value) => (Number.isFinite(Number(value)) ? Math.min(1, Math.max(0, Number(value))) : 1);

/**
 * The sound tracks of a sidecar's `audio` (ENG-6108), `{ music, voice, sfx }`,
 * each null when the video has no such stem. A track is a file beside the
 * video (a plain name only), whether it is on in the mix, and its volume;
 * music says what made it, and the voice-over its voice, speed and lines.
 */
export function normalizeVideoAudio(raw) {
  const empty = { music: null, voice: null, sfx: null };
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return empty;
  const track = (value) => {
    if (!value || typeof value !== 'object') return null;
    const file = stemFileName(value.file);
    if (!file) return null;
    return { file, on: value.on !== false, volume: volumeOf(value.volume) };
  };
  const music = track(raw.music);
  if (music) {
    music.source = raw.music.source === 'generated' ? 'generated' : 'synth';
    music.prompt = text(raw.music.prompt, 300);
  }
  const voice = track(raw.voiceover);
  if (voice) {
    const named = raw.voiceover.voice && typeof raw.voiceover.voice === 'object' ? raw.voiceover.voice : {};
    voice.voice = { id: text(named.id, 80), name: text(named.name) };
    const speed = Number(raw.voiceover.speed);
    voice.speed = Number.isFinite(speed) && speed >= 0.5 && speed <= 2 ? speed : 1;
    voice.lines = (Array.isArray(raw.voiceover.lines) ? raw.voiceover.lines : [])
      .slice(0, MAX_LINES)
      .map((line) => {
        const start = seconds(line?.start);
        const end = seconds(line?.end);
        if (start === null || end === null || end < start) return null;
        // A line said in an instant (start == end) still takes MIN_LINE_S, so it can be shown and asked about.
        return { start, end: Math.max(end, start + MIN_LINE_S), text: text(line.text, MAX_LINE_CHARS) };
      })
      .filter(Boolean)
      .sort((a, b) => a.start - b.start);
  }
  const sfx = track(raw.sfx);
  const audio = { music, voice, sfx };
  // A track the sidecar lists that couldn't be read (no file, a path, another type): the stems can't stand in for the video's mix.
  const listed = [['music', raw.music], ['voice', raw.voiceover], ['sfx', raw.sfx]];
  if (listed.some(([name, value]) => value && typeof value === 'object' && !audio[name])) audio.incomplete = true;
  return audio;
}

/**
 * The sidecar as the preview uses it, or null when `raw` is not one. Fields
 * it can't read are dropped rather than failing the whole file: a scene with
 * no usable time goes, an unknown `source` reads as none, and scenes come
 * out ordered by start.
 */
export function normalizeVideoSidecar(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const duration = seconds(raw.duration);
  const scenes = (Array.isArray(raw.scenes) ? raw.scenes : [])
    .slice(0, MAX_SCENES)
    .map((scene, index) => {
      const start = seconds(scene?.start);
      const end = seconds(scene?.end);
      if (start === null || end === null || end <= start) return null;
      return {
        id: text(scene.id) || `scene-${index + 1}`,
        start,
        end: duration ? Math.min(end, duration) : end,
        label: text(scene.label),
        source: SCENE_SOURCES.has(scene.source) ? scene.source : null,
      };
    })
    .filter(Boolean)
    .sort((a, b) => a.start - b.start);
  const variants = (Array.isArray(raw.variants) ? raw.variants : [])
    .slice(0, MAX_VARIANTS)
    .map((variant) => {
      const file = text(variant?.file, 300);
      if (!file || /[\\/]/.test(file)) return null;
      return {
        name: text(variant.name) || file,
        file,
        aspect: text(variant.aspect, 20),
        language: text(variant.language, 35),
      };
    })
    .filter(Boolean);
  const fps = Number(raw.fps);
  const width = Number(raw.size?.width);
  const height = Number(raw.size?.height);
  const size = Number.isInteger(width) && Number.isInteger(height) && width > 0 && height > 0 ? { width, height } : null;
  return {
    version: raw.version ?? null,
    duration,
    fps: Number.isFinite(fps) && fps > 0 && fps <= 240 ? fps : null,
    // The frame size in pixels, `{ width, height }`, or null.
    size,
    aspect: text(raw.aspect, 20),
    style: text(raw.style),
    // A still to show before the video plays, a file beside it (a plain name only).
    poster: plainName(raw.poster),
    languages: (Array.isArray(raw.languages) ? raw.languages : []).map((l) => text(l, 35)).filter(Boolean),
    scenes,
    variants,
    audio: normalizeVideoAudio(raw.audio),
    // Whether the sidecar speaks of sound at all (a video made before sound lanes doesn't).
    hasAudio: !!raw.audio && typeof raw.audio === 'object',
  };
}

/**
 * Reads the sidecar of the video at `videoUrl`. Resolves null when it has
 * none (404), when it is not JSON, or when it reads as nothing; any other
 * failure rejects.
 */
export async function loadVideoSidecar(videoUrl, { signal } = {}) {
  const url = videoSidecarUrl(videoUrl);
  if (!url) return null;
  let response;
  try {
    response = await fetchAuthenticatedResponse(url, { signal });
  } catch (error) {
    if (Number(error?.status) === 404) return null;
    throw error;
  }
  let raw;
  try { raw = await response.json(); } catch { return null; }
  return normalizeVideoSidecar(raw);
}

/**
 * The versions the switcher offers: the main file first, then each variant
 * that is not the main file. The main file takes the sidecar's own aspect and
 * first language unless a variant names it. Empty when there is nothing to
 * switch between.
 */
export function videoVersions(sidecar, mainFile) {
  const variants = sidecar?.variants || [];
  if (!variants.length) return [];
  const listed = variants.find((v) => v.file === mainFile);
  const main = {
    name: listed?.name || '',
    file: mainFile,
    aspect: listed?.aspect || sidecar.aspect || '',
    language: listed?.language || sidecar.languages?.[0] || '',
    main: true,
  };
  const others = variants.filter((v) => v.file !== mainFile).map((v) => ({ ...v, main: false }));
  return others.length ? [main, ...others] : [];
}
