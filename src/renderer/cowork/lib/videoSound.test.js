import { describe, it, expect } from 'vitest';
import { mixChanges, savedMix, soundRequest } from './videoSound';
import { normalizeVideoAudio, stemFileName } from './videoSidecar';
import { anchorForRequest, timeScopeLine } from './videoTime';

const audio = normalizeVideoAudio({
  music: { file: 'music.mp3', source: 'generated', prompt: 'upbeat', on: true, volume: 0.8 },
  voiceover: {
    file: 'voice.mp3', voice: { id: 'v1', name: 'Rachel' }, on: true, volume: 1, speed: 1,
    lines: [{ start: 12, end: 15, text: 'Meet Acme.' }, { start: 2, end: 4, text: 'Hi.' }, { start: 6, end: 5, text: 'bad' }, { start: 5, end: 5, text: 'Go.' }],
  },
  sfx: { file: '../escape.mp3' },
});
const noFiles = normalizeVideoAudio({ music: { source: 'generated', volume: 0.5 }, voiceover: { file: '', lines: [] }, sfx: {} });

describe('a sidecar\'s sound tracks (ENG-6108)', () => {
  it('reads each stem, its mix and its lines, and drops a stem outside the folder', () => {
    expect(audio.music).toEqual({ file: 'music.mp3', on: true, volume: 0.8, source: 'generated', prompt: 'upbeat' });
    expect(audio.voice.voice).toEqual({ id: 'v1', name: 'Rachel' });
    // One ending before it starts goes; one said in an instant takes 0.1 s.
    expect(audio.voice.lines.map((l) => l.text)).toEqual(['Hi.', 'Go.', 'Meet Acme.']);
    expect(audio.voice.lines[1]).toMatchObject({ start: 5, end: 5.1 });
    expect(audio.sfx).toBeNull();
    // A track listed but unreadable leaves the stems incomplete: the preview keeps the video's own mix.
    expect(audio.incomplete).toBe(true);
    expect(normalizeVideoAudio({ music: { file: 'm.mp3' } }).incomplete).toBeUndefined();
    // A track with no file is no track, whatever else it says.
    expect(noFiles).toEqual({ music: null, voice: null, sfx: null, incomplete: true });
    expect(normalizeVideoAudio({ music: { file: 'm.mp3', volume: 7 } }).music.volume).toBe(1);
    expect(normalizeVideoAudio({ music: { file: 'm.mp3', volume: -1 } }).music.volume).toBe(0);
    expect(normalizeVideoAudio(null)).toEqual({ music: null, voice: null, sfx: null });
    // A stem is a plain audio file beside the video: no path, scheme, dot name or other type.
    for (const file of ['../music.mp3', 'a/b.mp3', 'https://x.example/m.mp3', 'javascript:x.mp3', '.mp3', '..mp3', 'music.html', 'mu..sic.mp3']) {
      expect(stemFileName(file)).toBe('');
    }
    expect(stemFileName('Music 1.M4A')).toBe('Music 1.M4A');
  });

  it('says only what a lane changed against the sidecar', () => {
    const mix = savedMix(audio);
    expect(mixChanges(audio, mix)).toEqual([]);
    expect(mixChanges(audio, { ...mix, voice: { ...mix.voice, on: false } })).toEqual([{ track: 'voice', on: false }]);
    expect(mixChanges(audio, { ...mix, music: { ...mix.music, volume: 0.5 } })).toEqual([{ track: 'music', volume: 0.5 }]);
  });
});

describe('the lanes\' change requests', () => {
  it('asks for an audio-only remix of the changed mix', () => {
    const request = soundRequest('apply', { changes: [{ track: 'voice', on: false }, { track: 'music', volume: 0.5 }] });
    expect(request.message).toBe('Remix only the sound, keeping the picture: Voice off; Music at 50% volume.');
    expect(soundRequest('apply', { changes: [] })).toBeNull();
  });

  it('scopes a new music track to the whole music track', () => {
    const request = soundRequest('newMusic', { mood: 'calmer' });
    expect(request.message).toBe('Make a new music track for this video: calmer');
    expect(request.options.anchor).toEqual({ kind: 'time', start: 0, track: 'music' });
    expect(request.options.scopeLabel).toBe('Music · whole');
    expect(request.options.scopeLine).toBe('Music, whole video');
  });

  it('re-speaks one line, scoped to its time on the voice track', () => {
    const request = soundRequest('line', { start: 12, end: 15, text: ' Meet the new Acme. ' }, {
      scenes: [{ id: 's', start: 10, end: 20, label: 'Features' }],
    });
    expect(request.message).toBe('Re-speak this voice-over line as: "Meet the new Acme."');
    expect(request.options.anchor).toEqual({ kind: 'time', start: 12, end: 15, track: 'voice' });
    expect(request.options.scopeLine).toBe('Voice-over, 0:12–0:15 (scene: Features)');
    expect(soundRequest('line', { start: 1, end: 2, text: '  ' })).toBeNull();
    // A line said in an instant still names 0.1 s.
    expect(soundRequest('line', { start: 5, end: 5, text: 'Go.' }).options.anchor).toEqual({ kind: 'time', start: 5, end: 5.1, track: 'voice' });
    expect(soundRequest('line', { start: 5.04, end: 5.06, text: 'Go.' }).options.anchor).toMatchObject({ start: 5, end: 5.1 });
  });

  it('names the new voice by name and id, and adds a missing track', () => {
    expect(soundRequest('voice', { id: 'v2', name: 'Adam' }).message).toBe('Change the voice-over voice to Adam (voice id v2).');
    expect(soundRequest('add', { track: 'voice' }).message).toBe('Add a voice-over to this video.');
    expect(soundRequest('add', { track: 'music' }).message).toBe('Add music to this video.');
  });
});

describe('a time anchor on a track', () => {
  it('keeps a known track for the server and reads it in the scope line', () => {
    expect(anchorForRequest({ kind: 'time', start: 1, end: 2, track: 'voice' })).toEqual({ kind: 'time', start: 1, end: 2, track: 'voice' });
    expect(anchorForRequest({ kind: 'time', start: 1, track: 'drums' })).toEqual({ kind: 'time', start: 1 });
    expect(timeScopeLine({ kind: 'time', start: 12, end: 20, track: 'voice' })).toBe('Voice-over, 0:12–0:20');
    expect(timeScopeLine({ kind: 'time', start: 12, end: 20 })).toBe('At 0:12–0:20');
    // A track anchor with no end is the whole track, as the server reads it.
    expect(timeScopeLine({ kind: 'time', start: 0, track: 'music' })).toBe('Music, whole video');
  });
});
