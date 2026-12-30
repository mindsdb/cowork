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
  it('plays only from our own API', async () => {
    expect(ownApiUrl('/api/v1/audio/voices/r/preview')).toBe('http://127.0.0.1:26866/api/v1/audio/voices/r/preview');
    expect(ownApiUrl('https://cdn.example/r.mp3')).toBe('');
    expect(ownApiUrl('http://127.0.0.1:26866/other/r.mp3')).toBe('');
    expect(await togglePreview('x', 'https://cdn.example/r.mp3')).toBe(false);
    expect(fetchAuthenticatedBlob).not.toHaveBeenCalled();
  });

  it('never hands the player a clip that is not audio', async () => {
    fetchAuthenticatedBlob.mockResolvedValueOnce(new Blob(['<p>x</p>'], { type: 'text/html' }));
    expect(await togglePreview('h', '/api/v1/audio/voices/h/sample')).toBe(false);
    expect(played).toHaveLength(0);
  });

  it('plays one at a time, reads each clip once, and stops on a second press', async () => {
    expect(await togglePreview('a', '/api/v1/audio/voices/a/preview')).toBe(true);
    expect(await togglePreview('b', '/api/v1/audio/voices/b/preview')).toBe(true);
    expect(await togglePreview('a', '/api/v1/audio/voices/a/preview')).toBe(true);
    expect(fetchAuthenticatedBlob).toHaveBeenCalledTimes(2);
    expect(played).toHaveLength(3);
    // The same key again stops it.
    expect(await togglePreview('a', '/api/v1/audio/voices/a/preview')).toBe(true);
    expect(played).toHaveLength(3);
  });
});
