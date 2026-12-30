// Short audio previews (ENG-6108): a voice's ▶ on an ask_user card, in the
// voice library and in Settings. One plays at a time, app-wide: starting one
// stops the one before. Each clip is read once through the authenticated API
// (a blob), so nothing but our own server is ever asked for audio and the
// page's media-src needs no new host.
//
// State is a module store read through useSyncExternalStore, like the other
// small shared stores here (lib/browserPrefs, lib/artifactsStore).

import { useSyncExternalStore } from 'react';
import { fetchAuthenticatedBlob } from './authenticatedResource';
import { BASE } from '../api';
import { voiceSampleUrl } from './voiceLibrary';

// Clips kept as blob URLs; the oldest goes past this.
const MAX_CACHED = 24;

const _blobs = new Map();
const _subscribers = new Set();
let _audio = null;
let _state = { key: '', status: 'idle' };
let _attempt = 0;
// Previews that failed to play, until one plays: their rows say so.
let _failed = new Set();

function _set(next) {
  _state = next;
  for (const notify of _subscribers) notify();
}

function _subscribe(notify) {
  _subscribers.add(notify);
  return () => _subscribers.delete(notify);
}

// An API path this module will read: /api/v1/ and then only these characters,
// with no "." or ".." segment.
const API_PATH = /^\/api\/v1\/[A-Za-z0-9._~%/-]+$/;
// The one query parameter a stem's URL carries (withArtifactVersion's `v`).
const VERSION = /^[A-Za-z0-9._-]{1,64}$/;

/**
 * A file on our own API, rebuilt from parts: `url` is our API's address (BASE)
 * or a path starting /api/v1/; the path must match API_PATH and the query
 * keeps only a well-formed `v`. '' for anything else (another host, a scheme,
 * a climbing path). The origin is always the API's own (BASE), never one read
 * from `url` or the page's location.
 */
export function ownApiUrl(url) {
  if (typeof url !== 'string' || !url || url.length > 2000) return '';
  const origin = BASE.slice(0, -'/api/v1'.length);
  const rest = url.startsWith(`${origin}/`) ? url.slice(origin.length) : url;
  const [pathPart, queryPart = ''] = rest.split('#')[0].split('?');
  if (!API_PATH.test(pathPart) || pathPart.split('/').some((seg) => seg === '.' || seg === '..')) return '';
  const version = new URLSearchParams(queryPart).get('v');
  const query = version && VERSION.test(version) ? `?${new URLSearchParams({ v: version })}` : '';
  return `${BASE}${pathPart.slice('/api/v1'.length)}${query}`;
}

// Types a server gives a file it can't name (an .m4a or .wav it has no type for): the player decides.
const UNNAMED_TYPES = new Set(['', 'application/octet-stream', 'binary/octet-stream']);

/** Whether `blob` is audio by its type (an untyped or octet-stream one is let through: the player decides). */
export function isAudioBlob(blob) {
  const type = String(blob?.type || '').toLowerCase().split(';')[0].trim();
  return UNNAMED_TYPES.has(type) || type.startsWith('audio/');
}

async function _blobUrl(url) {
  const cached = _blobs.get(url);
  if (cached) return cached;
  const blob = await fetchAuthenticatedBlob(url);
  // Audio only: anything else the server sent is never handed to the player.
  if (!isAudioBlob(blob)) throw new Error('not audio');
  const objectUrl = URL.createObjectURL(blob);
  _blobs.set(url, objectUrl);
  if (_blobs.size > MAX_CACHED) {
    const [oldest, oldestUrl] = _blobs.entries().next().value;
    _blobs.delete(oldest);
    URL.revokeObjectURL(oldestUrl);
  }
  return objectUrl;
}

/** Stops whatever preview is playing. */
export function stopPreview() {
  _attempt += 1;
  if (_audio) {
    _audio.pause();
    _audio.removeAttribute('src');
  }
  if (_state.status !== 'idle') _set({ key: '', status: 'idle' });
}

/**
 * Plays voice `voiceId`'s sample (its URL built from the id alone) as
 * preview `key`, stopping any other; a second press on the playing key stops
 * it. Resolves false when it can't play (not a voice id, a failed read, the
 * browser refused).
 */
export async function togglePreview(key, voiceId) {
  // A press on the one playing (or loading) stops it; one that failed tries again.
  if (_state.key === key && (_state.status === 'playing' || _state.status === 'loading')) {
    stopPreview();
    return true;
  }
  stopPreview();
  const safe = voiceSampleUrl(voiceId);
  if (!safe) {
    _failed = new Set(_failed).add(key);
    _set({ key, status: 'failed' });
    return false;
  }
  const attempt = _attempt;
  _set({ key, status: 'loading' });
  try {
    const src = await _blobUrl(safe);
    if (attempt !== _attempt) return false;
    if (!_audio) {
      _audio = new Audio();
      _audio.addEventListener('ended', () => _set({ key: '', status: 'idle' }));
    }
    _audio.src = src;
    await _audio.play();
    if (attempt !== _attempt) return false;
    if (_failed.delete(key)) _failed = new Set(_failed);
    _set({ key, status: 'playing' });
    return true;
  } catch {
    if (attempt === _attempt) {
      _failed = new Set(_failed).add(key);
      _set({ key, status: 'failed' });
    }
    return false;
  }
}

/** Plays preview `key` (voice `voiceId`), or leaves it playing when it already is: never stops it. */
export function playPreview(key, voiceId) {
  if (_state.key === key && (_state.status === 'playing' || _state.status === 'loading')) return Promise.resolve(true);
  return togglePreview(key, voiceId);
}

/** Whether preview `key` failed the last time it was tried (until it plays). */
export function usePreviewFailed(key) {
  return useSyncExternalStore(_subscribe, () => _failed.has(key), () => false);
}

/** 'idle' | 'loading' | 'playing' | 'failed' for preview `key`. */
export function usePreviewStatus(key) {
  return useSyncExternalStore(
    _subscribe,
    () => (_state.key === key ? _state.status : 'idle'),
    () => 'idle',
  );
}

export function __resetAudioPreviewForTests() {
  stopPreview();
  for (const objectUrl of _blobs.values()) URL.revokeObjectURL(objectUrl);
  _blobs.clear();
  _audio = null;
  _attempt = 0;
  _failed = new Set();
  _state = { key: '', status: 'idle' };
}
