import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../api', () => ({ BASE: 'http://api.test/api/v1', authFetch: vi.fn() }));

import { authFetch } from '../api';
import {
  artifactReference, clipRequestBody, createClip, readClip, referenceKind, referencesOverLimit, referenceTags,
  uploadClipReference,
} from './videoGenerationApi';

const ID = '11111111-2222-3333-4444-555555555555';
const HEX = ID.replaceAll('-', '');
const json = (body, status = 200) => ({ ok: status < 400, status, json: async () => body });

afterEach(() => vi.clearAllMocks());

describe('references', () => {
  it('knows a file kind by type or extension', () => {
    expect(referenceKind({ type: 'image/png' })).toBe('image');
    expect(referenceKind({ name: 'a.MP4' })).toBe('video');
    expect(referenceKind({ name: 'voice.wav' })).toBe('audio');
    expect(referenceKind({ name: 'notes.txt' })).toBeNull();
  });
  it('tags each reference per kind, in order', () => {
    expect(referenceTags([{ kind: 'image' }, { kind: 'video' }, { kind: 'image' }, { kind: 'audio' }]))
      .toEqual(['@Image1', '@Video1', '@Image2', '@Audio1']);
  });
  it('flags kinds over the provider limit', () => {
    expect(referencesOverLimit(Array.from({ length: 6 }, () => ({ kind: 'video' })))).toEqual(['video']);
    expect(referencesOverLimit([{ kind: 'image' }])).toEqual([]);
  });
  it('names an artifact by project and id', () => {
    expect(artifactReference({ id: ID, projectId: 'p1' })).toEqual({ projectRef: 'p1', artifactId: HEX });
    expect(artifactReference({ id: ID })).toEqual({ projectRef: 'local', artifactId: HEX });
    expect(artifactReference({ id: 'short' })).toBeNull();
  });
});

describe('clipRequestBody', () => {
  it('sends only the fields the route reads', () => {
    const body = clipRequestBody({
      prompt: '  a city at dusk ', mode: 'bogus', duration: 10, ratio: '16:9', resolution: '720p', moderation: 'auto',
      references: [{ id: 'ref-1', kind: 'image', artifact: { projectRef: 'p', artifactId: ID }, at: 3, name: 'Frame' }],
      projectRef: 'p',
    });
    expect(body).toEqual({
      prompt: 'a city at dusk', mode: 'new', duration: 10, ratio: '16:9', resolution: '720p', moderation: 'auto',
      references: [{ kind: 'image', artifact: { projectRef: 'p', artifactId: ID }, at: 3 }],
      projectRef: 'p',
    });
  });
  it('carries the video to continue', () => {
    const body = clipRequestBody({ prompt: 'x', mode: 'continue', previousVideo: { upload: 'u1' } });
    expect(body.mode).toBe('continue');
    expect(body.previousVideo).toEqual({ upload: 'u1' });
  });
});

describe('routes', () => {
  it('creates and reads a clip', async () => {
    authFetch.mockResolvedValueOnce(json({ id: 'c1', status: 'queued' }, 202));
    expect(await createClip({ prompt: 'x' })).toEqual({ id: 'c1', status: 'queued' });
    expect(authFetch).toHaveBeenLastCalledWith('http://api.test/api/v1/video/clips', expect.objectContaining({ method: 'POST' }));
    authFetch.mockResolvedValueOnce(json({ id: 'c1', status: 'in_progress' }));
    expect((await readClip('c1')).status).toBe('in_progress');
    expect(authFetch).toHaveBeenLastCalledWith('http://api.test/api/v1/video/clips/c1', expect.anything());
  });
  it('reports a failure with its code', async () => {
    authFetch.mockResolvedValueOnce(json({ detail: { message: 'nope', code: 'no_video_model' } }, 409));
    await expect(createClip({})).rejects.toMatchObject({ message: 'nope', code: 'no_video_model', status: 409 });
  });
  it('uploads a reference as multipart', async () => {
    authFetch.mockResolvedValueOnce(json({ id: 'u1', kind: 'image', name: 'a.png' }));
    const file = new File(['x'], 'a.png', { type: 'image/png' });
    expect(await uploadClipReference(file)).toEqual({ id: 'u1', kind: 'image', name: 'a.png' });
    const [, options] = authFetch.mock.calls[0];
    expect(options.body).toBeInstanceOf(FormData);
  });
});
