import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_VOICE, VOICES, getVoicePrefs, llmViaMindsHub, resetVoicePrefsForTests, setVoicePrefs, subscribeVoicePrefs } from './voicePrefs';

beforeEach(() => {
  window.localStorage.clear();
  resetVoicePrefsForTests();
});

describe('voice preferences', () => {
  it('start on, in the default voice: Marin, the one marked default', () => {
    expect(DEFAULT_VOICE).toBe('marin');
    expect(getVoicePrefs()).toEqual({ enabled: true, floatingWidgets: true, voice: 'marin' });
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
    expect(getVoicePrefs()).toEqual({ enabled: false, floatingWidgets: true, voice: 'willow' });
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
