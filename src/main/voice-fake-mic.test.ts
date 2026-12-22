import { describe, expect, it } from 'vitest';
import { fakeMicSwitches } from './voice-fake-mic';

describe('fakeMicSwitches', () => {
  it('gives the fake capture switches for an unpackaged run with a wav', () => {
    expect(fakeMicSwitches({ COWORK_VOICE_FAKE_MIC: '/tmp/run/a.wav' }, false)).toEqual([
      ['use-fake-device-for-media-stream'],
      ['use-fake-ui-for-media-stream'],
      ['use-file-for-fake-audio-capture', '/tmp/run/a.wav%noloop'],
    ]);
  });

  it('loops the file when asked', () => {
    expect(fakeMicSwitches({ COWORK_VOICE_FAKE_MIC: '/tmp/a.wav', COWORK_VOICE_FAKE_MIC_LOOP: '1' }, false)[2]).toEqual(['use-file-for-fake-audio-capture', '/tmp/a.wav']);
  });

  it('gives nothing when packaged or unset', () => {
    expect(fakeMicSwitches({ COWORK_VOICE_FAKE_MIC: '/tmp/a.wav' }, true)).toEqual([]);
    expect(fakeMicSwitches({}, false)).toEqual([]);
    expect(fakeMicSwitches({ COWORK_VOICE_FAKE_MIC: '  ' }, false)).toEqual([]);
  });
});
