// The sound lanes (ENG-6108): lanes only for the tracks the video has, a
// switch that mutes a stem at once, Apply for the mix, a voice line's words,
// "+ Music" for a missing track, and the stems kept in step with the picture.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { SoundLanes } from './SoundLanes';
import { syncStemsTo, VideoPreview } from './VideoPreview';
import { normalizeVideoAudio } from '../../../lib/videoSidecar';
import { savedMix } from '../../../lib/videoSound';

const audio = normalizeVideoAudio({
  music: { file: 'music.mp3', source: 'synth', on: true, volume: 1 },
  voiceover: { file: 'voice.mp3', voice: { id: 'v1', name: 'Rachel' }, lines: [{ start: 12, end: 15, text: 'Meet Acme.' }] },
});

function Lanes(props) {
  return <SoundLanes audio={audio} mix={savedMix(audio)} onMix={vi.fn()} duration={30} live onTrack={vi.fn()} {...props} />;
}

describe('SoundLanes', () => {
  it('draws a lane per track the video has, and none for effects', () => {
    render(<Lanes />);
    expect(screen.getByRole('switch', { name: 'Music in the preview' })).toBeInTheDocument();
    expect(screen.getByRole('switch', { name: 'Voice in the preview' })).toBeInTheDocument();
    expect(screen.queryByRole('switch', { name: 'Effects in the preview' })).toBeNull();
  });

  it('mutes a track from its switch, which waits until the stems can play', async () => {
    const user = userEvent.setup();
    const onMix = vi.fn();
    const { rerender } = render(<Lanes onMix={onMix} live={false} />);
    expect(screen.getByRole('switch', { name: 'Voice in the preview' })).toHaveAttribute('data-disabled');
    rerender(<Lanes onMix={onMix} live />);
    await user.click(screen.getByRole('switch', { name: 'Voice in the preview' }));
    expect(onMix).toHaveBeenCalledWith('voice', { on: false });
  });

  it('offers Apply once the mix differs, and sends it as an audio-only change', async () => {
    const user = userEvent.setup();
    const onRequest = vi.fn();
    const mix = { ...savedMix(audio), voice: { ...savedMix(audio).voice, on: false } };
    render(<Lanes mix={mix} onRequest={onRequest} />);
    await user.click(screen.getByRole('button', { name: 'Apply' }));
    expect(onRequest).toHaveBeenCalledWith('apply', { changes: [{ track: 'voice', on: false }] });
  });

  it('narrows the scope to a track from its name', async () => {
    const user = userEvent.setup();
    const onTrack = vi.fn();
    render(<Lanes onTrack={onTrack} />);
    await user.click(screen.getByRole('button', { name: /^Music$/ }));
    expect(onTrack).toHaveBeenCalledWith('music');
  });

  it('opens a voice line with its words, and re-speaks only that line', async () => {
    const user = userEvent.setup();
    const onRequest = vi.fn();
    const onSeek = vi.fn();
    render(<Lanes onRequest={onRequest} onSeek={onSeek} />);
    await user.click(screen.getByRole('button', { name: /Voice-over from 0:12 to 0:15: Meet Acme\./ }));
    expect(onSeek).toHaveBeenCalledWith(12);
    const box = screen.getByRole('textbox', { name: 'Voice-over line, 0:12–0:15' });
    expect(box).toHaveValue('Meet Acme.');
    await user.clear(box);
    await user.type(box, 'Meet the new Acme.');
    await user.click(screen.getByRole('button', { name: 'Re-speak' }));
    expect(onRequest).toHaveBeenCalledWith('line', { start: 12, end: 15, text: 'Meet the new Acme.' });
  });

  it('offers to add a track the video lacks, and sends nothing without a way to', async () => {
    const user = userEvent.setup();
    const onRequest = vi.fn();
    const musicOnly = normalizeVideoAudio({ music: { file: 'music.mp3' } });
    const { rerender } = render(<SoundLanes audio={musicOnly} mix={savedMix(musicOnly)} onMix={vi.fn()} duration={30} offersAdd onRequest={onRequest} />);
    await user.click(screen.getByRole('button', { name: 'Voice-over' }));
    expect(onRequest).toHaveBeenCalledWith('add', { track: 'voice' });
    rerender(<SoundLanes audio={musicOnly} mix={savedMix(musicOnly)} onMix={vi.fn()} duration={30} offersAdd />);
    expect(screen.queryByRole('button', { name: 'Voice-over' })).toBeNull();
  });
});

describe('stems in step with the picture', () => {
  const stem = (currentTime) => ({ currentTime, playbackRate: 1, paused: true, play: vi.fn(function play() { this.paused = false; }), pause: vi.fn() });

  it('puts a drifting stem back, follows a seek, the rate, play and pause', () => {
    const video = { currentTime: 10, playbackRate: 1.5 };
    const near = stem(10.05);
    const far = stem(9);
    syncStemsTo(video, { music: near, voice: far }, 'drift');
    expect(near.currentTime).toBe(10.05);
    expect(far.currentTime).toBe(10);
    expect(near.playbackRate).toBe(1.5);
    syncStemsTo(video, { music: near }, 'seek');
    expect(near.currentTime).toBe(10);
    syncStemsTo(video, { music: near }, 'play');
    expect(near.play).toHaveBeenCalled();
    syncStemsTo(video, { music: near }, 'pause');
    expect(near.pause).toHaveBeenCalled();
  });
});

describe('VideoPreview with stems', () => {
  const made = [];
  beforeEach(() => {
    made.length = 0;
    vi.stubGlobal('Audio', class {
      constructor() { this.listeners = {}; this.paused = true; this.currentTime = 0; this.volume = 1; this.muted = false; made.push(this); }
      addEventListener(name, fn) { this.listeners[name] = fn; }
      removeAttribute() {}
      pause() { this.paused = true; }
      play() { this.paused = false; return Promise.resolve(); }
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  it('plays the video\'s mix until a lane changes, then the stems, with that lane muted at once', async () => {
    const user = userEvent.setup();
    const sound = {
      audio,
      stems: { music: { src: 'blob:music' }, voice: { src: 'blob:voice' }, sfx: { src: '' } },
      track: '', onTrack: vi.fn(), onRequest: null, offersAdd: false,
    };
    const { container } = render(<VideoPreview src="blob:promo" title="Promo" sound={sound} />);
    const video = container.querySelector('video');
    act(() => { fireEvent.loadedMetadata(video); });
    expect(made.map((a) => a.src)).toEqual(['blob:music', 'blob:voice']);
    expect(video.muted).toBe(false);
    act(() => { made.forEach((a) => a.listeners.canplay()); });
    expect(video.muted).toBe(false);
    await user.click(screen.getByRole('switch', { name: 'Voice in the preview' }));
    expect(video.muted).toBe(true);
    expect(made[1].muted).toBe(true);
    expect(made[0].muted).toBe(false);
  });
});
