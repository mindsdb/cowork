import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_VOICE, VOICES, activeElevenLabsVoice, callVoiceLabel, getVoicePrefs, llmViaMindsHub, resetVoicePrefsForTests, setElevenLabsVoices, setVoicePrefs, subscribeVoicePrefs } from './voicePrefs';

beforeEach(() => {
  window.localStorage.clear();
  resetVoicePrefsForTests();
});

describe('voice preferences', () => {
  it('start on, in the default voice: Marin, the one marked default', () => {
    expect(DEFAULT_VOICE).toBe('marin');
    expect(getVoicePrefs()).toEqual({ enabled: true, floatingWidgets: true, voice: 'marin', elevenlabs: null });
    expect(VOICES.filter((v) => /default/.test(v.accent)).map((v) => v.value)).toEqual(['marin']);
  });

  it('keep a voice the person saved, Cinder included', () => {
    window.localStorage.setItem('cowork.voiceCall', JSON.stringify({ enabled: true, voice: 'cinder' }));
    expect(getVoicePrefs().voice).toBe('cinder');
  });

  it('keep a change on this device and tell listeners when the voice changed', () => {
    const heard = vi.fn();
    const stop = subscribeVoicePrefs(heard);
    setVoicePrefs({ voice: 'willow' });
    setVoicePrefs({ enabled: false });
    stop();
    expect(heard.mock.calls.map(([, info]) => info.voiceChanged)).toEqual([true, false]);
    resetVoicePrefsForTests();
    expect(getVoicePrefs()).toEqual({ enabled: false, floatingWidgets: true, voice: 'willow', elevenlabs: null });
  });

  it('fall back to the default for a voice that is no longer offered', () => {
    window.localStorage.setItem('cowork.voiceCall', JSON.stringify({ voice: 'gone' }));
    expect(getVoicePrefs().voice).toBe(DEFAULT_VOICE);
  });
});

describe('llmViaMindsHub', () => {
  it('is MindsHub as the planning provider, or no provider set', () => {
    expect(llmViaMindsHub({ planningProvider: 'minds-cloud' })).toBe(true);
    expect(llmViaMindsHub({ planningProvider: 'minds_cloud' })).toBe(true);
    expect(llmViaMindsHub({})).toBe(true);
    expect(llmViaMindsHub(null)).toBe(true);
    expect(llmViaMindsHub({ planningProvider: 'anthropic' })).toBe(false);
    expect(llmViaMindsHub({ planningProvider: 'openai_compatible' })).toBe(false);
  });
});

describe('ElevenLabs voices in voice mode (ENG-6109)', () => {
  it('speaks in the picked voice only while it is listed, and names it', () => {
    resetVoicePrefsForTests();
    window.localStorage.clear();
    setVoicePrefs({ voice: 'cedar', elevenlabs: { id: 'v1', name: 'Rachel' } });
    expect(activeElevenLabsVoice()).toBeNull();
    expect(callVoiceLabel()).toBe('Cedar');
    setElevenLabsVoices([{ id: 'v1', name: 'Rachel' }]);
    expect(activeElevenLabsVoice()).toEqual({ id: 'v1', name: 'Rachel' });
    expect(callVoiceLabel()).toBe('Rachel');
  });

  it('tells listeners a voice changed when the ElevenLabs pick changes, and keeps it over a reload', () => {
    resetVoicePrefsForTests();
    window.localStorage.clear();
    const seen = [];
    const stop = subscribeVoicePrefs((_p, { voiceChanged }) => seen.push(voiceChanged));
    setVoicePrefs({ elevenlabs: { id: 'v1', name: 'Rachel' } });
    setVoicePrefs({ elevenlabs: { id: 'v1', name: 'Rachel' } });
    setVoicePrefs({ elevenlabs: null });
    stop();
    expect(seen).toEqual([true, false, true]);
    setVoicePrefs({ elevenlabs: { id: 'v2', name: 'Adam' } });
    resetVoicePrefsForTests();
    expect(getVoicePrefs().elevenlabs).toEqual({ id: 'v2', name: 'Adam' });
    // A saved id that isn't a voice id is dropped.
    window.localStorage.setItem('cowork.voiceCall', JSON.stringify({ elevenlabs: { id: '../x' } }));
    resetVoicePrefsForTests();
    expect(getVoicePrefs().elevenlabs).toBeNull();
  });
});
