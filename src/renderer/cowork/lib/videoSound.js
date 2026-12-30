// A video's sound tracks in the preview (ENG-6108): what a lane's switches
// changed against the sidecar, and the change requests the lanes send. A
// request is the "Ask for a change" bar's own: a message and, scoped to a
// track, a time anchor that names it (`track: "music" | "voice" | "sfx"`).
// Pure, so the wording and the anchors are tested directly.

import i18n from '../../lib/i18n';
import { MIN_LINE_S } from './videoSidecar';
import { formatTimeRange, timeScopeLine } from './videoTime';

const tr = (key, vars) => i18n.t(`video.sound.${key}`, { ns: 'artifacts', ...vars });

/** The tracks a video can have, in the order the lanes show them. */
export const SOUND_TRACKS = ['music', 'voice', 'sfx'];

/** Each present track's mix as the sidecar has it: `{ [track]: { on, volume, speed? } }`. */
export function savedMix(audio) {
  const mix = {};
  for (const track of SOUND_TRACKS) {
    const stem = audio?.[track];
    if (!stem) continue;
    mix[track] = { on: stem.on, volume: stem.volume, ...(track === 'voice' ? { speed: stem.speed } : {}) };
  }
  return mix;
}

const sameVolume = (a, b) => Math.abs((a ?? 1) - (b ?? 1)) < 0.005;

/** What `mix` changes against the sidecar's: `[{ track, on?, volume?, speed? }]`, only what differs. */
export function mixChanges(audio, mix) {
  const saved = savedMix(audio);
  const changes = [];
  for (const track of SOUND_TRACKS) {
    const before = saved[track];
    const now = mix?.[track];
    if (!before || !now) continue;
    const change = { track };
    if (before.on !== now.on) change.on = now.on;
    if (!sameVolume(before.volume, now.volume)) change.volume = now.volume;
    if (track === 'voice' && !sameVolume(before.speed, now.speed)) change.speed = now.speed;
    if (Object.keys(change).length > 1) changes.push(change);
  }
  return changes;
}

const trackName = (track) => tr(`trackNames.${track}`);

function changePhrase(change) {
  const name = trackName(change.track);
  const parts = [];
  if (change.on === false) parts.push(tr('phrase.off', { track: name }));
  if (change.on === true) parts.push(tr('phrase.on', { track: name }));
  if (change.volume !== undefined && change.on !== false) {
    parts.push(tr('phrase.volume', { track: name, percent: Math.round(change.volume * 100) }));
  }
  if (change.speed !== undefined && change.on !== false) {
    parts.push(tr('phrase.speed', { track: name, speed: change.speed }));
  }
  return parts.join(', ');
}

/** The whole of `track`: a track anchor with no `end`, as the server reads one. */
const wholeTrack = (track) => ({ kind: 'time', start: 0, track });

/** The options a scoped request carries: its anchor, and the line and label the bar shows for it. */
export function trackScope(anchor, scenes = []) {
  const whole = anchor.end == null;
  return {
    anchor,
    scopeLine: timeScopeLine(anchor, scenes),
    scopeLabel: whole
      ? tr('scopeWhole', { track: trackName(anchor.track) })
      : `${trackName(anchor.track)} · ${formatTimeRange(anchor)}`,
  };
}

/**
 * The change request for a lane action, `{ message, options }`, or null.
 *   apply      { changes }            the switches and volumes, as an audio-only remix
 *   newMusic   { mood }               a new music track
 *   musicSource{ source }             generated ↔ the simple tune
 *   voice      { id, name }           another voice for the voice-over
 *   line       { start, end, text }   one voice-over line, re-spoken with new words
 *   add        { track }              a track the video doesn't have
 */
export function soundRequest(kind, data = {}, { scenes = [] } = {}) {
  switch (kind) {
    case 'apply': {
      const phrases = (data.changes || []).map(changePhrase).filter(Boolean);
      if (!phrases.length) return null;
      return { message: tr('request.apply', { changes: phrases.join('; ') }), options: {} };
    }
    case 'newMusic': {
      const mood = String(data.mood || '').trim();
      return {
        message: mood ? tr('request.newMusicMood', { mood }) : tr('request.newMusic'),
        options: trackScope(wholeTrack('music')),
      };
    }
    case 'musicSource':
      return {
        message: data.source === 'generated' ? tr('request.musicGenerated') : tr('request.musicSimple'),
        options: trackScope(wholeTrack('music')),
      };
    case 'voice':
      if (!data.id) return null;
      return {
        message: tr('request.voice', { name: data.name || data.id, id: data.id }),
        options: trackScope(wholeTrack('voice')),
      };
    case 'line': {
      const text = String(data.text || '').trim();
      if (!text || !Number.isFinite(data.start) || !Number.isFinite(data.end)) return null;
      const start = Math.round(data.start * 10) / 10;
      // A line said in an instant still names a span: MIN_LINE_S at least.
      const end = Math.max(Math.round(data.end * 10) / 10, Math.round((start + MIN_LINE_S) * 10) / 10);
      const anchor = { kind: 'time', start, end, track: 'voice' };
      return { message: tr('request.line', { text }), options: trackScope(anchor, scenes) };
    }
    case 'add':
      return { message: data.track === 'voice' ? tr('request.addVoice') : tr('request.addMusic'), options: {} };
    default:
      return null;
  }
}
