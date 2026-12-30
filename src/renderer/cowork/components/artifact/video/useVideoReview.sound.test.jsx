// The change bar's scope on a sound track (ENG-6108): "Music · whole",
// "Voice · 0:12–0:20", and the anchor that names the track.
import { describe, expect, it, vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';

vi.mock('../../../../platform/host', () => ({
  host: { isElectron: true, isWeb: false, isLocalApiOrigin: () => true, getApiOrigin: () => 'http://127.0.0.1:26866' },
}));
vi.mock('../../../lib/videoSidecar', async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    loadVideoSidecar: async () => actual.normalizeVideoSidecar({
      duration: 30,
      audio: { music: { file: 'music.mp3' }, voiceover: { file: 'voice.mp3', lines: [] } },
    }),
  };
});

vi.mock('../../../lib/authenticatedResource', () => ({
  fetchAuthenticatedBlob: vi.fn(async (url) => new Blob([url], { type: url.endsWith('.json') ? 'application/json' : 'audio/mpeg' })),
}));
globalThis.URL.createObjectURL = vi.fn(() => 'blob:stem');
globalThis.URL.revokeObjectURL = vi.fn();

import { fetchAuthenticatedBlob } from '../../../lib/authenticatedResource';
import { useVideoReview } from './useVideoReview';

const artifact = { serveUrl: '/api/v1/artifacts/p/promo/promo.mp4', path: 'promo/promo.mp4' };

describe('a scope on a sound track', () => {
  it('names the track in every choice and in the anchor it sends', async () => {
    const { result } = renderHook(() => useVideoReview(artifact, { enabled: true }));
    await waitFor(() => expect(result.current.audio?.music).toBeTruthy());
    // A stem is a blob read from our own API, never the sidecar's file name as a URL.
    await waitFor(() => expect(result.current.stems.music.src).toBe('blob:stem'));
    expect(fetchAuthenticatedBlob).toHaveBeenCalledWith('http://127.0.0.1:26866/api/v1/artifacts/p/promo/music.mp3');
    act(() => { result.current.onDurationChange(30); });
    expect(result.current.resolveScope()).toBeNull();

    act(() => { result.current.setTrack('music'); });
    expect(result.current.scopeOptions[0].label).toBe('Music · whole');
    // A moment on a track would read as the whole track: only whole and a range are offered.
    expect(result.current.scopeOptions.map((o) => o.value)).toEqual(['whole']);
    expect(result.current.resolveScope()).toEqual({
      anchor: { kind: 'time', start: 0, track: 'music' },
      line: 'Music, whole video',
      label: 'Music · whole',
    });

    act(() => { result.current.setTrack('voice'); result.current.setSelection({ start: 12, end: 20 }); });
    expect(result.current.scopeOptions.at(-1).label).toBe('Voice · 0:12–0:20');
    expect(result.current.resolveScope().anchor).toEqual({ kind: 'time', start: 12, end: 20, track: 'voice' });
    expect(result.current.resolveScope().line).toBe('Voice-over, 0:12–0:20');
  });

  it('narrows nothing to a track the video lacks', async () => {
    const { result } = renderHook(() => useVideoReview(artifact, { enabled: true }));
    await waitFor(() => expect(result.current.audio).toBeTruthy());
    act(() => { result.current.setTrack('sfx'); });
    expect(result.current.track).toBe('');
  });
});
