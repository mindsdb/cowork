import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('./authenticatedResource', () => ({ fetchAuthenticatedResponse: vi.fn() }));

import { fetchAuthenticatedResponse } from './authenticatedResource';
import {
  loadVideoSidecar, normalizeVideoSidecar, siblingFileUrl, urlFileName, videoSidecarUrl, videoVersions,
} from './videoSidecar';

const DRAFT = 'http://127.0.0.1:26866/api/v1/artifacts/drafts/local/abc/promo.mp4?v=3';

afterEach(() => vi.clearAllMocks());

describe('sibling files', () => {
  it('swaps the last path segment and drops the query', () => {
    expect(siblingFileUrl(DRAFT, 'promo-9x16.mp4')).toBe('http://127.0.0.1:26866/api/v1/artifacts/drafts/local/abc/promo-9x16.mp4');
    expect(siblingFileUrl('/api/v1/artifacts/serve/p/promo.mp4', 'a b.mp4')).toBe('/api/v1/artifacts/serve/p/a%20b.mp4');
  });
  it('refuses paths and unusable URLs', () => {
    expect(siblingFileUrl(DRAFT, '../secret.mp4')).toBe('');
    expect(siblingFileUrl(DRAFT, '..')).toBe('');
    expect(siblingFileUrl('blob:abc', 'x.mp4')).toBe('');
    expect(siblingFileUrl('', 'x.mp4')).toBe('');
  });
  it('names the sidecar and the file', () => {
    expect(urlFileName(DRAFT)).toBe('promo.mp4');
    expect(videoSidecarUrl(DRAFT)).toBe('http://127.0.0.1:26866/api/v1/artifacts/drafts/local/abc/promo.video.json');
  });
});

describe('normalizeVideoSidecar', () => {
  it('keeps what it can read, ordered', () => {
    const out = normalizeVideoSidecar({
      version: 1, duration: 30, fps: 24, aspect: '16:9', languages: ['en', 'es'],
      scenes: [
        { id: 's2', start: 10, end: 40, label: 'Features', source: 'screenshot' },
        { id: 's1', start: 0, end: 10, label: 'Intro', source: 'nonsense' },
        { start: 5, end: 2 },
        { start: 'x', end: 3 },
      ],
      variants: [{ name: 'Vertical', file: 'promo-9x16.mp4', aspect: '9:16' }, { file: '../evil.mp4' }, {}],
    });
    expect(out.scenes.map((s) => s.id)).toEqual(['s1', 's2']);
    expect(out.scenes[1].end).toBe(30);
    expect(out.scenes[0].source).toBeNull();
    expect(out.variants).toEqual([{ name: 'Vertical', file: 'promo-9x16.mp4', aspect: '9:16', language: '' }]);
    expect(out.fps).toBe(24);
  });
  it('takes the frame size in pixels, or none', () => {
    expect(normalizeVideoSidecar({ fps: 24, size: { width: 1280, height: 720 } }).size).toEqual({ width: 1280, height: 720 });
    expect(normalizeVideoSidecar({ fps: 24, size: { width: '1280', height: -1 } }).size).toBeNull();
  });
  it('takes a poster beside the video, never a path', () => {
    expect(normalizeVideoSidecar({ poster: 'promo.poster.jpg' }).poster).toBe('promo.poster.jpg');
    expect(normalizeVideoSidecar({ poster: '../x.jpg' }).poster).toBe('');
    expect(normalizeVideoSidecar({}).poster).toBe('');
  });
  it('is null for anything else', () => {
    expect(normalizeVideoSidecar(null)).toBeNull();
    expect(normalizeVideoSidecar([])).toBeNull();
  });
});

describe('loadVideoSidecar', () => {
  it('reads the sidecar beside the video', async () => {
    fetchAuthenticatedResponse.mockResolvedValue({ json: async () => ({ scenes: [{ start: 0, end: 4, label: 'A' }] }) });
    const out = await loadVideoSidecar(DRAFT);
    expect(fetchAuthenticatedResponse).toHaveBeenCalledWith(videoSidecarUrl(DRAFT), expect.anything());
    expect(out.scenes).toHaveLength(1);
  });
  it('is null with no sidecar or bad JSON', async () => {
    fetchAuthenticatedResponse.mockRejectedValueOnce(Object.assign(new Error('nf'), { status: 404 }));
    expect(await loadVideoSidecar(DRAFT)).toBeNull();
    fetchAuthenticatedResponse.mockResolvedValueOnce({ json: async () => { throw new Error('bad'); } });
    expect(await loadVideoSidecar(DRAFT)).toBeNull();
  });
  it('rejects other failures', async () => {
    fetchAuthenticatedResponse.mockRejectedValueOnce(Object.assign(new Error('boom'), { status: 500 }));
    await expect(loadVideoSidecar(DRAFT)).rejects.toThrow('boom');
  });
});

describe('videoVersions', () => {
  it('lists the main file first, then the other variants', () => {
    const sidecar = normalizeVideoSidecar({
      aspect: '16:9', languages: ['en'],
      variants: [{ name: 'Main', file: 'promo.mp4' }, { name: 'Spanish', file: 'promo-es.mp4', language: 'es' }],
    });
    const versions = videoVersions(sidecar, 'promo.mp4');
    expect(versions.map((v) => [v.name, v.main])).toEqual([['Main', true], ['Spanish', false]]);
    expect(versions[0].aspect).toBe('16:9');
  });
  it('is empty with nothing to switch between', () => {
    expect(videoVersions(null, 'promo.mp4')).toEqual([]);
    expect(videoVersions(normalizeVideoSidecar({ variants: [{ file: 'promo.mp4' }] }), 'promo.mp4')).toEqual([]);
  });
});
