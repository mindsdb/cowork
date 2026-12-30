// The voice call's preferences on this device (ENG-4138, prototype): whether
// the voice agent is on, and the voice it speaks in: one of GPT-Live's
// (`voice`), or an ElevenLabs voice (`elevenlabs: {id, name}`, ENG-6109) that
// speaks GPT-Live's text, with `voice` as the fallback. Saved in localStorage and
// applied at once, not with the settings form: a voice change is heard right
// away (App previews it, or moves a live call to it).

import { useSyncExternalStore } from 'react';
import { providerValueToType } from '../settingsTransform';

/* Voice calls run on MindsHub (GPT-Live through MindsHub Inference), so they
   are offered only where MindsHub is the LLM provider (the planning
   provider, MindsHub when none is set). */
export function llmViaMindsHub(settings?: { planningProvider?: string | null } | null) {
  return (providerValueToType(settings?.planningProvider) || 'minds-cloud') === 'minds-cloud';
}

const KEY = 'cowork.voiceCall';

// GPT-Live's voices (the server keeps the same list, cowork.services.voice).
export const VOICES = [
  { value: 'cinder', label: 'Cinder', accent: 'Southern U.S.' },
  { value: 'marin', label: 'Marin', accent: 'North American · default' },
  { value: 'cedar', label: 'Cedar', accent: 'North American' },
  { value: 'gleam', label: 'Gleam', accent: 'North American' },
  { value: 'meridian', label: 'Meridian', accent: 'North American' },
  { value: 'vesper', label: 'Vesper', accent: 'British' },
  { value: 'willow', label: 'Willow', accent: 'Irish' },
  { value: 'stone', label: 'Stone', accent: 'Irish' },
  { value: 'quartz', label: 'Quartz', accent: 'Australian' },
  { value: 'ripple', label: 'Ripple', accent: 'Australian' },
  { value: 'delta', label: 'Delta', accent: 'Southern U.S.' },
  { value: 'beacon', label: 'Beacon', accent: 'Filipino' },
  { value: 'bossa', label: 'Bossa', accent: 'Portuguese' },
  { value: 'tempo', label: 'Tempo', accent: 'Portuguese' },
  { value: 'brise', label: 'Brise', accent: 'French' },
  { value: 'sillage', label: 'Sillage', accent: 'French' },
  { value: 'nuri', label: 'Nuri', accent: 'German' },
  { value: 'juni', label: 'Juni', accent: 'German' },
  { value: 'flitz', label: 'Flitz', accent: 'German' },
  { value: 'nira', label: 'Nira', accent: 'Hindi' },
  { value: 'harema', label: 'Harema', accent: 'Japanese' },
  { value: 'shida', label: 'Shida', accent: 'Japanese' },
  { value: 'noeul', label: 'Noeul', accent: 'Korean' },
];
export const DEFAULT_VOICE = 'marin';

// floatingWidgets (ENG-5836, the owner's feedback): a call's widgets open in their own window on the desktop; off,
// they show in the app only, as before.
const DEFAULTS = { enabled: true, voice: DEFAULT_VOICE, floatingWidgets: true, elevenlabs: null as { id: string; name: string } | null };
type VoicePrefs = typeof DEFAULTS;
type Listener = (prefs: VoicePrefs, change: { voiceChanged: boolean }) => void;
const listeners = new Set<Listener>();
let current: VoicePrefs | null = null;

const VOICE_ID = /^[A-Za-z0-9_-]{1,64}$/;
function savedElevenLabs(value: unknown) {
  if (!value || typeof value !== 'object' || !('id' in value) || !VOICE_ID.test(String(value.id || ''))) return null;
  return { id: String(value.id), name: String(('name' in value && value.name) || '').slice(0, 100) };
}

function read(): VoicePrefs {
  try {
    const saved = JSON.parse(window.localStorage.getItem(KEY) || '{}');
    return {
      enabled: saved.enabled !== false,
      floatingWidgets: saved.floatingWidgets !== false,
      voice: VOICES.some((v) => v.value === saved.voice) ? saved.voice : DEFAULT_VOICE,
      elevenlabs: savedElevenLabs(saved.elevenlabs),
    };
  } catch {
    return DEFAULTS;
  }
}

export function getVoicePrefs() {
  if (!current) current = read();
  return current;
}

/**
 * Saves a change. `change.voice` reaches every listener with `{ voiceChanged:
 * true }`, so App can say something in the new voice.
 */
export function setVoicePrefs(change: Partial<VoicePrefs>) {
  const before = getVoicePrefs();
  const next = { ...before, ...change };
  current = next;
  try { window.localStorage.setItem(KEY, JSON.stringify(current)); } catch { /* private window */ }
  const voiceChanged = (Boolean(change.voice) && change.voice !== before.voice)
    || ('elevenlabs' in change && (change.elevenlabs?.id || null) !== (before.elevenlabs?.id || null));
  listeners.forEach((fn) => fn(next, { voiceChanged }));
}

export function subscribeVoicePrefs(fn: Listener) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function useVoicePrefs() {
  return useSyncExternalStore(subscribeVoicePrefs, getVoicePrefs, getVoicePrefs);
}

export function voiceLabel(value: string) {
  return VOICES.find((v) => v.value === value)?.label || 'Marin';
}

// The ElevenLabs voices a call can speak in (ENG-6109): /voice/status's
// `elevenlabsVoices`, listed only while MindsHub audio is available, and the
// person's remembered voice-over voice. None listed: calls speak in GPT-Live's voices.
type ElevenLabsVoice = NonNullable<VoicePrefs['elevenlabs']>;
let elevenlabs: { voices: ElevenLabsVoice[]; remembered: ElevenLabsVoice | null } = { voices: [], remembered: null };
const elevenlabsListeners = new Set<() => void>();

export function setElevenLabsVoices(voices: ElevenLabsVoice[], remembered: unknown = null) {
  elevenlabs = { voices: Array.isArray(voices) ? voices : [], remembered: savedElevenLabs(remembered) };
  elevenlabsListeners.forEach((fn) => fn());
}

const subscribeElevenLabs = (fn: () => void) => {
  elevenlabsListeners.add(fn);
  return () => elevenlabsListeners.delete(fn);
};
const getElevenLabs = () => elevenlabs;

export function useElevenLabsVoices() {
  return useSyncExternalStore(subscribeElevenLabs, getElevenLabs, getElevenLabs);
}

/** The ElevenLabs voice a call should speak in now: the one picked, while it is listed; else null. */
export function activeElevenLabsVoice(prefs = getVoicePrefs()) {
  const picked = prefs?.elevenlabs;
  if (!picked) return null;
  return elevenlabs.voices.some((v) => v.id === picked.id) ? picked : null;
}

/** The name of the voice a call speaks in. */
export function callVoiceLabel(prefs = getVoicePrefs()) {
  return activeElevenLabsVoice(prefs)?.name || voiceLabel(prefs?.voice);
}

// For tests: forget the cached read.
export function resetVoicePrefsForTests() {
  current = null;
  elevenlabs = { voices: [], remembered: null };
}
