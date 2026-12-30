import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('../../platform/host', () => ({ host: { isWeb: false, getApiOrigin: () => 'http://127.0.0.1:26866' } }));
const fetchAuthenticatedBlob = vi.fn(async () => new Blob(['x'], { type: 'audio/mpeg' }));
vi.mock('./authenticatedResource', () => ({ fetchAuthenticatedBlob: (...args) => fetchAuthenticatedBlob(...args) }));

const { __resetAudioPreviewForTests, ownApiUrl, togglePreview } = await import('./audioPreview');

const played = [];
beforeEach(() => {
  played.length = 0;
  fetchAuthenticatedBlob.mockClear();
  vi.stubGlobal('Audio', class {
    constructor() { this.paused = true; this.listeners = {}; }
    addEventListener(name, fn) { this.listeners[name] = fn; }
    removeAttribute() { this.src = ''; }
    pause() { this.paused = true; }
    async play() { this.paused = false; played.push(this.src); }
  });
  vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: vi.fn(() => `blob:${played.length}`), revokeObjectURL: vi.fn() }));
});
afterEach(() => {
  __resetAudioPreviewForTests();
  vi.unstubAllGlobals();
});

describe('audio previews (ENG-6108)', () => {
  it('rebuilds a file on our own API from its parts, and refuses anything else', () => {
    const api = 'http://127.0.0.1:26866/api/v1';
    expect(ownApiUrl(`${api}/artifacts/p/promo/music.mp3?v=3&x=1`)).toBe(`${api}/artifacts/p/promo/music.mp3?v=3`);
    expect(ownApiUrl('/api/v1/artifacts/p/promo/music.mp3')).toBe(`${api}/artifacts/p/promo/music.mp3`);
    expect(ownApiUrl('https://cdn.example/api/v1/r.mp3')).toBe('');
    expect(ownApiUrl('http://127.0.0.1:26866/other/r.mp3')).toBe('');
    expect(ownApiUrl('/api/v1/../../etc/passwd')).toBe('');
    expect(ownApiUrl('/api/v1/a/./b.mp3')).toBe('');
    expect(ownApiUrl('/api/v1/a b.mp3')).toBe('');
    expect(ownApiUrl('//evil.example/api/v1/x')).toBe('');
    expect(ownApiUrl(`${api}/x.mp3?v=<script>`)).toBe(`${api}/x.mp3`);
  });

  it('plays only a voice id\'s sample, built from the id', async () => {
    expect(await togglePreview('x', 'https://cdn.example/r.mp3')).toBe(false);
    expect(await togglePreview('x', '../r')).toBe(false);
    expect(fetchAuthenticatedBlob).not.toHaveBeenCalled();
    expect(await togglePreview('a', 'v-a')).toBe(true);
    expect(fetchAuthenticatedBlob).toHaveBeenCalledWith('http://127.0.0.1:26866/api/v1/audio/voices/v-a/sample');
  });

  it('remembers a preview that failed until it plays, and tries it again on the next press', async () => {
    const { playPreview, usePreviewFailed } = await import('./audioPreview');
    const { renderHook } = await import('@testing-library/react');
    const failed = renderHook(() => usePreviewFailed('a'));
    fetchAuthenticatedBlob.mockRejectedValueOnce(Object.assign(new Error('Forbidden'), { status: 403 }));
    expect(await togglePreview('a', 'v-a')).toBe(false);
    expect(failed.result.current).toBe(true);
    expect(await playPreview('a', 'v-a')).toBe(true);
    expect(failed.result.current).toBe(false);
    // Playing already: a pick leaves it playing.
    const calls = fetchAuthenticatedBlob.mock.calls.length;
    expect(await playPreview('a', 'v-a')).toBe(true);
    expect(fetchAuthenticatedBlob.mock.calls.length).toBe(calls);
  });

  it('never hands the player a clip that is not audio', async () => {
    fetchAuthenticatedBlob.mockResolvedValueOnce(new Blob(['<p>x</p>'], { type: 'text/html' }));
    expect(await togglePreview('h', 'v-h')).toBe(false);
    expect(played).toHaveLength(0);
  });

  it('plays one at a time, reads each clip once, and stops on a second press', async () => {
    expect(await togglePreview('a', 'v-a')).toBe(true);
    expect(await togglePreview('b', 'v-b')).toBe(true);
    expect(await togglePreview('a', 'v-a')).toBe(true);
    expect(fetchAuthenticatedBlob).toHaveBeenCalledTimes(2);
    expect(played).toHaveLength(3);
    // The same key again stops it.
    expect(await togglePreview('a', 'v-a')).toBe(true);
    expect(played).toHaveLength(3);
  });
});
