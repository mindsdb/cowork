// The preview's sound with real stems (ENG-6108): a sidecar with music and a
// voice-over, their files read through useStemSrc as the server sends them
// (an .mp3 typed audio/mpeg, a .wav the server can't type), into the player.
// The video plays its own mix until a lane is changed, and only then the
// stems, every one of them: a stem that can't be read or played puts the
// video's mix back, so the voice-over is never silently lost.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { VideoPreview } from './VideoPreview';
import { useStemSrc } from './useVideoReview';
import { normalizeVideoAudio } from '../../../lib/videoSidecar';

const FIXTURES = resolve(__dirname, '../../../__fixtures__/video-stems');
const bytes = (name) => readFileSync(resolve(FIXTURES, name));

const fetchAuthenticatedBlob = vi.fn();
vi.mock('../../../lib/authenticatedResource', async (importOriginal) => ({
  ...(await importOriginal()),
  fetchAuthenticatedBlob: (...args) => fetchAuthenticatedBlob(...args),
}));

const STEM_URL = (file) => `/api/v1/artifacts/promo/files/${file}`;
const SIDECAR = {
  music: { file: 'acme.music.mp3', source: 'generated', on: true, volume: 0.8 },
  voiceover: { file: 'acme.voice.wav', voice: { id: 'v1', name: 'Rachel' }, on: true, volume: 1, lines: [{ start: 1, end: 3, text: 'Meet Acme.' }] },
};

// The server: each stem's file as it serves it, or a refusal.
let served;
const serve = () => fetchAuthenticatedBlob.mockImplementation(async (url) => {
  const file = decodeURIComponent(url.split('/').pop().split('?')[0]);
  const answer = served[file];
  if (!answer) throw Object.assign(new Error('Not Found'), { status: 404 });
  return new Blob([answer.bytes], { type: answer.type });
});

function Harness({ sidecar = SIDECAR }) {
  const audio = normalizeVideoAudio(sidecar);
  const music = useStemSrc(audio.music ? STEM_URL(audio.music.file) : '');
  const voice = useStemSrc(audio.voice ? STEM_URL(audio.voice.file) : '');
  const sound = { audio, stems: { music, voice, sfx: { src: '', failed: false } }, track: '', onTrack: vi.fn(), onRequest: null, offersAdd: false };
  return <VideoPreview src="blob:promo" title="Promo" sound={sound} />;
}

// Each stem's player, by the blob it plays (its file's name).
let players;
let refusePlay;
let paused;
beforeEach(() => {
  served = {
    'acme.music.mp3': { bytes: bytes('music.mp3'), type: 'audio/mpeg' },
    // Python's mimetypes may not name it: the server falls back to octet-stream.
    'acme.voice.wav': { bytes: bytes('voice.wav'), type: 'application/octet-stream' },
  };
  serve();
  players = {};
  refusePlay = new Set();
  let n = 0;
  const names = new Map();
  vi.spyOn(URL, 'createObjectURL').mockImplementation((blob) => {
    n += 1;
    const url = `blob:stem-${n}`;
    names.set(url, blob.size === bytes('music.mp3').length ? 'music' : 'voice');
    return url;
  });
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
  vi.stubGlobal('Audio', class {
    constructor() { this.listeners = {}; this.paused = true; this.currentTime = 0; this.volume = 1; this.muted = false; this.playbackRate = 1; this.played = 0; }
    set src(value) { this._src = value; players[names.get(value)] = this; }
    get src() { return this._src; }
    addEventListener(name, fn) { this.listeners[name] = fn; }
    removeAttribute() {}
    pause() { this.paused = true; }
    play() {
      const name = names.get(this._src);
      if (refusePlay.has(name)) return Promise.reject(new Error('NotAllowedError'));
      this.paused = false;
      this.played += 1;
      return Promise.resolve();
    }
  });
  paused = true;
  vi.spyOn(HTMLMediaElement.prototype, 'paused', 'get').mockImplementation(() => paused);
  vi.spyOn(HTMLMediaElement.prototype, 'duration', 'get').mockReturnValue(10);
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(function play() {
    paused = false;
    this.dispatchEvent(new Event('play'));
    return Promise.resolve();
  });
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(function pause() {
    paused = true;
    this.dispatchEvent(new Event('pause'));
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function open(props) {
  const view = render(<Harness {...props} />);
  await act(async () => { await Promise.resolve(); await Promise.resolve(); });
  const video = view.container.querySelector('video');
  act(() => { fireEvent.loadedMetadata(video); });
  return { ...view, video };
}
const canPlay = (...names) => act(() => { names.forEach((name) => players[name]?.listeners.canplay?.()); });
const flush = () => act(async () => { await Promise.resolve(); await Promise.resolve(); });

describe('the preview with music and a voice-over', () => {
  it('reads both stems, plays the video\'s own mix until a lane changes, then both stems with the voice playing', async () => {
    const user = userEvent.setup();
    const { video } = await open();
    expect(Object.keys(players).sort()).toEqual(['music', 'voice']);
    canPlay('music', 'voice');
    act(() => { video.play(); });
    // Nothing changed: the MP4's mix is what plays.
    expect(video.muted).toBe(false);
    expect(players.voice.played).toBe(0);

    await user.click(screen.getByRole('switch', { name: 'Music in the preview' }));
    expect(video.muted).toBe(true);
    expect(players.voice.paused).toBe(false);
    expect(players.voice.played).toBeGreaterThan(0);
    expect(players.voice.muted).toBe(false);
    expect(players.voice.volume).toBe(1);
    expect(players.music.muted).toBe(true);
    // Waiting on the picture pauses the stems; playing again resumes the voice.
    act(() => { video.dispatchEvent(new Event('waiting')); });
    expect(players.voice.paused).toBe(true);
    act(() => { video.dispatchEvent(new Event('playing')); });
    expect(players.voice.paused).toBe(false);

    // Back as it was: the video's mix again.
    await user.click(screen.getByRole('switch', { name: 'Music in the preview' }));
    expect(video.muted).toBe(false);
  });

  it('keeps the video\'s mix, with a quiet line, when the voice stem can\'t be read', async () => {
    delete served['acme.voice.wav'];
    const { video } = await open();
    canPlay('music');
    act(() => { video.play(); });
    expect(video.muted).toBe(false);
    expect(screen.getByRole('status')).toHaveTextContent("A sound track didn't load");
    // The switches stay off: muting music now would lose the voice.
    expect(screen.getByRole('switch', { name: 'Music in the preview' })).toHaveAttribute('data-disabled');
  });

  it('puts the video\'s mix back when the browser won\'t play the voice stem', async () => {
    const user = userEvent.setup();
    refusePlay.add('voice');
    const { video } = await open();
    canPlay('music', 'voice');
    act(() => { video.play(); });
    await user.click(screen.getByRole('switch', { name: 'Music in the preview' }));
    await flush();
    expect(video.muted).toBe(false);
    expect(screen.getByRole('status')).toHaveTextContent("A sound track didn't load");
  });

  it('keeps the video\'s mix when the sidecar names a voice-over it can\'t read (a path)', async () => {
    const { video } = await open({ sidecar: { ...SIDECAR, voiceover: { ...SIDECAR.voiceover, file: 'audio/voice.wav' } } });
    canPlay('music');
    expect(video.muted).toBe(false);
    expect(screen.getByRole('status')).toHaveTextContent("A sound track didn't load");
    expect(screen.getByRole('switch', { name: 'Music in the preview' })).toHaveAttribute('data-disabled');
  });

  it('reads a lane at the sidecar\'s volume, on by default', async () => {
    await open({ sidecar: { music: { file: 'acme.music.mp3' }, voiceover: { file: 'acme.voice.wav', volume: 100 } } });
    canPlay('music', 'voice');
    expect(screen.getByRole('switch', { name: 'Voice in the preview' })).toBeChecked();
    expect(screen.getByRole('switch', { name: 'Music in the preview' })).toBeChecked();
    expect(players.voice.volume).toBe(1);
  });
});
