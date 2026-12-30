// Voice-over voices (ENG-6108): cowork-server's list over MindsHub's voice
// catalog (ElevenLabs), the filters the library offers, and the person's
// default voice.
//
//   GET /api/v1/audio/voices            { voices: [{ id, name, description?,
//                                         labels: { language?, accent?, gender?, age? },
//                                         hasSample }], voice: { id, name } | null }
//   GET /api/v1/audio/voices/{id}/sample the voice's free sample clip, fetched by
//                                         the server from the provider's bucket
//
// A sample's URL is built here from the voice id alone (voiceSampleUrl),
// never taken from a list or a card, so it is always the server's copy.
//
// The default voice is the person's `voiceover_voice_id` and
// `voiceover_voice_name` settings. The ask_user voice card and the library
// save it the way a held browser step's card saves Skip approvals: App hands
// in its settings saver.

import { BASE, authFetch } from '../api';

const MAX_VOICES = 500;
const MAX_TEXT = 120;

const text = (value, max = MAX_TEXT) => (typeof value === 'string' ? value.trim().slice(0, max) : '');

/** A voice as the app uses it, or null when `raw` names none. */
export function normalizeVoice(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const id = text(raw.id || raw.voice_id, 80);
  if (!id) return null;
  const labels = raw.labels && typeof raw.labels === 'object' ? raw.labels : {};
  return {
    id,
    name: text(raw.name) || id,
    description: text(raw.description || labels.description),
    language: text(labels.language || raw.language, 40).toLowerCase(),
    accent: text(labels.accent || raw.accent, 40).toLowerCase(),
    gender: text(labels.gender || raw.gender, 20).toLowerCase(),
    age: text(labels.age || raw.age, 20).toLowerCase(),
    hasSample: raw.hasSample === true && VOICE_ID.test(id),
  };
}

/** A voice id as the server spells one (ElevenLabs' ids). */
export const VOICE_ID = /^[A-Za-z0-9_-]{1,64}$/;

/** Where the server serves voice `id`'s free sample clip; '' for anything that isn't a voice id. */
export const voiceSampleUrl = (id) => (typeof id === 'string' && VOICE_ID.test(id)
  ? `${BASE}/audio/voices/${encodeURIComponent(id)}/sample`
  : '');

let _voices = null;

/** The voice catalog, read once per session (the server caches it too). */
export async function fetchVoices({ signal } = {}) {
  if (_voices) return _voices;
  const response = await authFetch(`${BASE}/audio/voices`, { signal });
  if (!response.ok) throw Object.assign(new Error(`voices ${response.status}`), { status: response.status });
  const body = await response.json();
  const list = Array.isArray(body) ? body : Array.isArray(body?.voices) ? body.voices : [];
  _voices = list.slice(0, MAX_VOICES).map(normalizeVoice).filter(Boolean);
  return _voices;
}

/** The values each filter offers, from the voices themselves, sorted. */
export function voiceFilterChoices(voices) {
  const collect = (key) => [...new Set((voices || []).map((v) => v[key]).filter(Boolean))].sort();
  return { language: collect('language'), accent: collect('accent'), gender: collect('gender') };
}

/** The voices that match `query` (name, description, traits) and every set filter. */
export function filterVoices(voices, { query = '', language = '', accent = '', gender = '' } = {}) {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return (voices || []).filter((voice) => {
    if (language && voice.language !== language) return false;
    if (accent && voice.accent !== accent) return false;
    if (gender && voice.gender !== gender) return false;
    if (!words.length) return true;
    const haystack = [voice.name, voice.description, voice.language, voice.accent, voice.gender, voice.age]
      .join(' ').toLowerCase();
    return words.every((word) => haystack.includes(word));
  });
}

/** "warm · confident": what a voice sounds like, in a few words. */
export function voiceTraits(voice) {
  return [voice?.description, voice?.accent, voice?.gender].filter(Boolean).join(' · ');
}

let _saver = null;

/** App.jsx hands in how settings are saved; returns how to take it back. */
export function setVoiceoverSaver(save) {
  _saver = save;
  return () => { if (_saver === save) _saver = null; };
}

/** Saves `{id, name}` as the person's default voice-over voice. Resolves whether it saved. */
export async function saveDefaultVoice(voice) {
  if (!_saver || !voice?.id) return false;
  try {
    await _saver({ voiceoverVoiceId: voice.id, voiceoverVoiceName: voice.name || '' });
    return true;
  } catch {
    return false;
  }
}

export function __resetVoiceLibraryForTests() {
  _voices = null;
  _saver = null;
}
