import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../api', () => ({ BASE: 'http://api.test/api/v1', authFetch: vi.fn() }));

import { authFetch } from '../api';
import {
  artifactSource, clipContentUrl, clipMayHaveStarted, clipMediaLink, clipRequestBody, createClip, listClips, readClip,
  readVideoAvailability, REFERENCE_ACCEPT, referenceRole, referencesBytes, referencesOverLimit, referenceTags,
  saveClipArtifact, uploadClipReference, videoIsConformed, clipAgentPath,
} from './videoGenerationApi';

const ID = '11111111-2222-3333-4444-555555555555';
const HEX = ID.replaceAll('-', '');
const json = (body, status = 200) => ({ ok: status < 400, status, json: async () => body });

afterEach(() => vi.clearAllMocks());

describe('references', () => {
  it('knows a file role by the extensions the server takes, and no other', () => {
    expect(referenceRole({ name: 'still.webp' })).toBe('image');
    expect(referenceRole({ name: 'a.MP4' })).toBe('video');
    expect(referenceRole({ name: 'voice.wav' })).toBe('audio');
    expect(referenceRole({ name: 'notes.txt' })).toBeNull();
    // A container the server can't check stays out, whatever its media type.
    expect(referenceRole({ name: 'film.mkv', type: 'video/x-matroska' })).toBeNull();
    expect(referenceRole({ name: 'pic.gif', type: 'image/gif' })).toBeNull();
    expect(referenceRole({ name: 'clip.webm' })).toBeNull();
    expect(referenceRole({ name: 'voice.aac' })).toBeNull();
  });
  it('offers the picker only those extensions', () => {
    expect(REFERENCE_ACCEPT.split(',')).toEqual([
      '.png', '.jpg', '.jpeg', '.webp', '.mp4', '.mov', '.m4v', '.mp3', '.wav', '.m4a', '.ogg',
    ]);
  });
  it('adds up the bytes of the references it knows the size of', () => {
    expect(referencesBytes([{ bytes: 10 }, { bytes: 5 }, { source: {} }])).toBe(15);
  });
  it('knows a video already at 24 fps at the clip size', () => {
    const sidecar = { fps: 24, size: { width: 720, height: 1280 }, duration: 12 };
    expect(videoIsConformed(sidecar, { ratio: '9:16' })).toBe(true);
    expect(videoIsConformed({ ...sidecar, duration: 31 }, { ratio: '9:16' })).toBe(false);
    expect(videoIsConformed({ ...sidecar, duration: 3 }, { ratio: '9:16' })).toBe(false);
    expect(videoIsConformed(sidecar, { ratio: '16:9' })).toBe(false);
    expect(videoIsConformed({ ...sidecar, fps: 30 }, { ratio: '9:16' })).toBe(false);
    expect(videoIsConformed(null, { ratio: '9:16' })).toBe(false);
  });
  it('names a kept clip as Anton finds it', () => {
    expect(clipAgentPath({ agentPath: '.anton/artifacts/logo/clip.mp4', slug: 'x', path: 'clip.mp4' })).toBe('.anton/artifacts/logo/clip.mp4');
    expect(clipAgentPath({ slug: 'city', path: '/w/.anton/artifacts/city/city.mp4' })).toBe('.anton/artifacts/city/city.mp4');
    expect(clipAgentPath({ path: '/w/.anton/artifacts/reel/reel.mp4' })).toBe('.anton/artifacts/reel/reel.mp4');
    expect(clipAgentPath({})).toBe('');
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
  it('continues from an inference video id, or from a source', () => {
    expect(clipRequestBody({ prompt: 'x', previousVideo: 'vid_1' })).toEqual({ prompt: 'x', previousVideo: 'vid_1', references: [] });
    const range = { type: 'range', projectRef: 'p', artifactId: HEX, path: 'promo.mp4', start: 2, end: 8 };
    expect(clipRequestBody({ prompt: 'x', previousVideo: range })).toEqual({ prompt: 'x', previousVideo: range, references: [] });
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
  it('says a gateway error or a timeout may have started the clip', () => {
    expect(clipMayHaveStarted({ status: 502, detail: { mayHaveStarted: true } })).toBe(true);
    expect(clipMayHaveStarted({ status: 504 })).toBe(true);
    expect(clipMayHaveStarted(new TypeError('Failed to fetch'))).toBe(true);
    expect(clipMayHaveStarted({ status: 403, detail: { code: 'video_disabled' } })).toBe(false);
    expect(clipMayHaveStarted(Object.assign(new Error('x'), { name: 'AbortError' }))).toBe(false);
  });
  it('lists recent clips with limit, after and order', async () => {
    authFetch.mockResolvedValueOnce(json({ data: [{ id: 'vid_2' }], has_more: false }));
    expect((await listClips({ limit: 5, after: 'vid_1' })).data).toEqual([{ id: 'vid_2' }]);
    expect(authFetch.mock.calls[0][0]).toBe('http://api.test/api/v1/videos/?limit=5&order=desc&after=vid_1');
  });
  it('asks for a clip media link and takes only a draft host /_v/ link', async () => {
    authFetch.mockResolvedValueOnce(json({ url: 'https://draft.mindshub.co/_v/tok/clip.mp4', expiresAt: 1700000600 }));
    expect(await clipMediaLink('vid_1')).toEqual({ url: 'https://draft.mindshub.co/_v/tok/clip.mp4', expiresAt: 1700000600 });
    expect(authFetch.mock.calls[0][0]).toBe('http://api.test/api/v1/videos/vid_1/media-link');
    authFetch.mockResolvedValueOnce(json({ url: 'https://elsewhere.example/_v/tok/clip.mp4', expiresAt: 1 }));
    await expect(clipMediaLink('vid_1')).rejects.toThrow();
    authFetch.mockResolvedValueOnce(json({ detail: { code: 'media_links_unavailable', message: 'no' } }, 404));
    await expect(clipMediaLink('vid_1')).rejects.toMatchObject({ status: 404, code: 'media_links_unavailable' });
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
