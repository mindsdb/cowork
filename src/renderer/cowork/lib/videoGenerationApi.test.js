import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../api', () => ({ BASE: 'http://api.test/api/v1', authFetch: vi.fn() }));

import { authFetch } from '../api';
import {
  artifactSource, clipContentUrl, clipRequestBody, createClip, readClip, readVideoAvailability, referenceRole,
  referencesOverLimit, referenceTags, saveClipArtifact, uploadClipReference,
} from './videoGenerationApi';

const ID = '11111111-2222-3333-4444-555555555555';
const HEX = ID.replaceAll('-', '');
const json = (body, status = 200) => ({ ok: status < 400, status, json: async () => body });

afterEach(() => vi.clearAllMocks());

describe('references', () => {
  it('knows a file role by type or extension', () => {
    expect(referenceRole({ type: 'image/png' })).toBe('image');
    expect(referenceRole({ name: 'a.MP4' })).toBe('video');
    expect(referenceRole({ name: 'voice.wav' })).toBe('audio');
    expect(referenceRole({ name: 'notes.txt' })).toBeNull();
  });
  it('tags each reference per role, in order', () => {
    expect(referenceTags([{ role: 'image' }, { role: 'video' }, { role: 'image' }, { role: 'audio' }]))
      .toEqual(['@Image1', '@Video1', '@Image2', '@Audio1']);
  });
  it('flags roles over the provider limit', () => {
    expect(referencesOverLimit(Array.from({ length: 6 }, () => ({ role: 'video' })))).toEqual(['video']);
    expect(referencesOverLimit([{ role: 'image' }])).toEqual([]);
  });
  it('names an artifact file by project, id and path', () => {
    const card = { id: ID, projectId: 'p1', draftUrl: `/api/v1/artifacts/drafts/p1/${HEX}/promo.mp4?v=2` };
    expect(artifactSource(card)).toEqual({ projectRef: 'p1', artifactId: HEX, path: 'promo.mp4' });
    expect(artifactSource({ id: ID, path: '/x/clip.mp4' })).toEqual({ projectRef: 'local', artifactId: HEX, path: 'clip.mp4' });
    expect(artifactSource({ id: 'short', path: '/x/a.mp4' })).toBeNull();
  });
});

describe('clipRequestBody', () => {
  it('sends the fields the route reads, references as { role, source }', () => {
    const source = { type: 'frame', projectRef: 'p', artifactId: HEX, path: 'promo.mp4', at: 3 };
    const body = clipRequestBody({
      prompt: '  a city at dusk ', duration: 10, ratio: '16:9', resolution: '720p', moderation: 'auto',
      references: [{ id: 'ref-1', role: 'image', source, name: 'Frame' }],
    });
    expect(body).toEqual({
      prompt: 'a city at dusk', duration: 10, ratio: '16:9', resolution: '720p', moderation: 'auto',
      references: [{ role: 'image', source }],
    });
  });
  it('continues from an inference video id', () => {
    expect(clipRequestBody({ prompt: 'x', previousVideo: 'vid_1' })).toEqual({ prompt: 'x', previousVideo: 'vid_1', references: [] });
  });
});

describe('routes', () => {
  it('reads availability, creates and polls a clip', async () => {
    authFetch.mockResolvedValueOnce(json({ available: false, reason: 'zdr_restricted' }));
    expect((await readVideoAvailability()).reason).toBe('zdr_restricted');
    expect(authFetch).toHaveBeenLastCalledWith('http://api.test/api/v1/videos/availability', expect.anything());
    authFetch.mockResolvedValueOnce(json({ id: 'vid_1', status: 'queued' }));
    expect(await createClip({ prompt: 'x' })).toEqual({ id: 'vid_1', status: 'queued' });
    expect(authFetch).toHaveBeenLastCalledWith('http://api.test/api/v1/videos/', expect.objectContaining({ method: 'POST' }));
    authFetch.mockResolvedValueOnce(json({ id: 'vid_1', status: 'in_progress' }));
    expect((await readClip('vid_1')).status).toBe('in_progress');
    expect(authFetch).toHaveBeenLastCalledWith('http://api.test/api/v1/videos/vid_1', expect.anything());
    expect(clipContentUrl('vid_1')).toBe('http://api.test/api/v1/videos/vid_1/content');
  });
  it('keeps a clip as an artifact', async () => {
    authFetch.mockResolvedValueOnce(json({ artifactId: HEX, slug: 's', path: 'clip.mp4', projectId: ID }));
    await saveClipArtifact('vid_1', { projectId: ID, title: 'City', prompt: 'a city', duration: 10, ratio: '9:16' });
    const [url, options] = authFetch.mock.calls[0];
    expect(url).toBe('http://api.test/api/v1/videos/vid_1/artifact');
    expect(JSON.parse(options.body)).toEqual({ projectId: ID, title: 'City', prompt: 'a city', duration: 10, ratio: '9:16' });
  });
  it('reports a refusal with its code', async () => {
    authFetch.mockResolvedValueOnce(json({ detail: { message: 'off', code: 'video_disabled' } }, 403));
    await expect(createClip({})).rejects.toMatchObject({ message: 'off', code: 'video_disabled', status: 403 });
  });
  it('uploads a reference to /files with a purpose', async () => {
    authFetch.mockResolvedValueOnce(json({ id: 'f1', filename: 'a.png' }));
    const file = new File(['x'], 'a.png', { type: 'image/png' });
    expect(await uploadClipReference(file)).toEqual({ id: 'f1', filename: 'a.png' });
    const [url, options] = authFetch.mock.calls[0];
    expect(url).toBe('http://api.test/api/v1/files/');
    expect(options.body.get('purpose')).toBe('video_reference');
  });
});
