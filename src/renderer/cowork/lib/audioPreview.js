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
import { host } from '../../platform/host';

// Clips kept as blob URLs; the oldest goes past this.
const MAX_CACHED = 24;

const _blobs = new Map();
const _subscribers = new Set();
let _audio = null;
let _state = { key: '', status: 'idle' };
let _attempt = 0;

function _set(next) {
  _state = next;
  for (const notify of _subscribers) notify();
}

function _subscribe(notify) {
  _subscribers.add(notify);
  return () => _subscribers.delete(notify);
}

/**
 * `url` when it names a file on our own API (`/api/v1/…` on the API's
 * origin), else ''. A preview never plays from anywhere else, whatever a
 * card or a list says.
 */
export function ownApiUrl(url) {
  if (typeof url !== 'string' || !url) return '';
  try {
    const api = new URL(host.getApiOrigin(), window.location.href);
    const target = new URL(url, api);
    if (target.origin !== api.origin) return '';
    if (target.pathname !== '/api/v1' && !target.pathname.startsWith('/api/v1/')) return '';
    return target.href;
  } catch {
    return '';
  }
}

/** Whether `blob` is audio by its type (an untyped one is let through: the player decides). */
export function isAudioBlob(blob) {
  const type = String(blob?.type || '').toLowerCase();
  return !type || type.startsWith('audio/');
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
 * Plays the clip at `url` (our API only) as preview `key`, stopping any
 * other; a second press on the playing key stops it. Resolves false when it
 * can't play (not our API, a failed read, the browser refused).
 */
export async function togglePreview(key, url) {
  if (_state.key === key && _state.status !== 'idle') {
    stopPreview();
    return true;
  }
  stopPreview();
  const safe = ownApiUrl(url);
  if (!safe) return false;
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
    _set({ key, status: 'playing' });
    return true;
  } catch {
    if (attempt === _attempt) _set({ key, status: 'failed' });
    return false;
  }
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
  _state = { key: '', status: 'idle' };
}
