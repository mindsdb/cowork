import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  __resetVoiceLibraryForTests, fetchVoices, filterVoices, normalizeVoice,
  saveDefaultVoice, setVoiceoverSaver, voiceFilterChoices, voiceSampleUrl, voiceTraits,
} from './voiceLibrary';

afterEach(() => {
  __resetVoiceLibraryForTests();
  vi.unstubAllGlobals();
});

const voices = [
  normalizeVoice({ voice_id: 'r', name: 'Rachel', description: 'warm', labels: { language: 'en', accent: 'American', gender: 'female' }, hasSample: true }),
  normalizeVoice({ id: 'a', name: 'Adam', description: 'calm', labels: { language: 'en', accent: 'british', gender: 'male' } }),
  normalizeVoice({ id: 'm', name: 'Mateo', labels: { language: 'es', accent: 'mexican', gender: 'male' } }),
];

describe('voices (ENG-6108)', () => {
  it('reads the catalog shape, and drops an entry with no id', () => {
    expect(voices[0]).toMatchObject({ id: 'r', name: 'Rachel', language: 'en', accent: 'american', gender: 'female', description: 'warm', });
    expect(voices[0].hasSample).toBe(true);
    expect(voices[1].hasSample).toBe(false);
    // A sample's URL is built from a voice id alone; anything else gets none.
    expect(voiceSampleUrl('r')).toMatch(/\/api\/v1\/audio\/voices\/r\/sample$/);
    expect(voiceSampleUrl('../x')).toBe('');
    expect(voiceSampleUrl('a/b')).toBe('');
    expect(voiceSampleUrl(null)).toBe('');
    expect(normalizeVoice({ name: 'nobody' })).toBeNull();
    expect(voiceTraits(voices[0])).toBe('warm · american · female');
  });

  it('offers the filters the list has, and filters and searches it', () => {
    expect(voiceFilterChoices(voices)).toEqual({ language: ['en', 'es'], accent: ['american', 'british', 'mexican'], gender: ['female', 'male'] });
    expect(filterVoices(voices, { language: 'en', gender: 'male' }).map((v) => v.id)).toEqual(['a']);
    expect(filterVoices(voices, { query: 'CALM' }).map((v) => v.id)).toEqual(['a']);
    expect(filterVoices(voices, { query: 'male mex' }).map((v) => v.id)).toEqual(['m']);
  });

  it('reads the list once from the server', async () => {
    const fetch = vi.fn(async () => ({ ok: true, json: async () => ({ voices: [{ id: 'x', name: 'X' }] }) }));
    vi.stubGlobal('fetch', fetch);
    expect((await fetchVoices()).map((v) => v.id)).toEqual(['x']);
    await fetchVoices();
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(String(fetch.mock.calls[0][0])).toMatch(/\/api\/v1\/audio\/voices$/);
  });

  it('saves the default voice through the app, and says when it could not', async () => {
    expect(await saveDefaultVoice({ id: 'r', name: 'Rachel' })).toBe(false);
    const save = vi.fn(async () => {});
    setVoiceoverSaver(save);
    expect(await saveDefaultVoice({ id: 'r', name: 'Rachel' })).toBe(true);
    expect(save).toHaveBeenCalledWith({ voiceoverVoiceId: 'r', voiceoverVoiceName: 'Rachel' });
  });
});
