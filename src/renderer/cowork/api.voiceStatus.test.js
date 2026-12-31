/* The voice status read. With no sign-in token yet (at launch, before it is
   restored) the server would answer no for a caller it can't check, and the
   app would keep that no; the read reports it as failed so the app asks again. */
import { afterEach, expect, it, vi } from 'vitest';

vi.mock('../lib/deployment', () => ({ PLATFORM_UI: false }));
const token = vi.hoisted(() => ({ value: 'kc-token' }));
vi.mock('../platform/host', () => ({
  host: { getApiOrigin: () => 'http://127.0.0.1:26866', getAccessToken: vi.fn(async () => token.value), isWeb: false },
}));
import { fetchVoiceStatus, startVoiceSession } from './api';

afterEach(() => {
  vi.restoreAllMocks();
  token.value = 'kc-token';
});

function answering(body, status = 200) {
  return vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(
    JSON.stringify(body),
    { status, headers: { 'Content-Type': 'application/json' } },
  ));
}

it("reads the server's answer with the MindsHub credential", async () => {
  const fetch = answering({ available: true });
  expect(await fetchVoiceStatus()).toEqual({ available: true, elevenlabsVoices: [], elevenlabsDefaultVoice: null });
  const [url, init] = fetch.mock.calls[0];
  expect(String(url)).toMatch(/\/voice\/status$/);
  const headers = Object.fromEntries(Object.entries(init.headers).map(([name, value]) => [name.toLowerCase(), value]));
  expect(headers['x-mindshub-authorization']).toBe('Bearer kc-token');
});

it("keeps a signed-in no as the server's answer", async () => {
  answering({ available: false });
  expect(await fetchVoiceStatus()).toEqual({ available: false, elevenlabsVoices: [], elevenlabsDefaultVoice: null });
});

it('reports a read with no sign-in token as failed, without asking the server', async () => {
  token.value = null;
  const fetch = answering({ available: false });
  expect(await fetchVoiceStatus()).toEqual({ available: false, failed: true });
  expect(fetch).not.toHaveBeenCalled();
});

it('reports a failed request as failed', async () => {
  answering({ detail: 'down' }, 503);
  expect(await fetchVoiceStatus()).toEqual({ available: false, failed: true });
});

// ENG-6109: the ElevenLabs group, and the session that asks for one of its voices.
it('reads the ElevenLabs voices and the remembered one', async () => {
  answering({ available: true, elevenlabsVoices: [{ id: 'v1', name: 'Rachel', hasSample: true }], elevenlabsDefaultVoice: { id: 'v1', name: 'Rachel' } });
  expect(await fetchVoiceStatus()).toEqual({
    available: true,
    elevenlabsVoices: [{ id: 'v1', name: 'Rachel', hasSample: true }],
    elevenlabsDefaultVoice: { id: 'v1', name: 'Rachel' },
  });
});

it('asks a call, never dictation, for the ElevenLabs voice', async () => {
  const fetch = answering({ session: { id: 's' }, transport: { sdp: 'a' } });
  await startVoiceSession('sdp', 'cedar', undefined, {}, { elevenlabsVoice: 'v1' });
  expect(JSON.parse(fetch.mock.calls[0][1].body)).toMatchObject({ sdp: 'sdp', voice: 'cedar', elevenlabsVoice: 'v1' });
  await startVoiceSession('sdp', null, 'dictation', {}, { elevenlabsVoice: 'v1' });
  expect(JSON.parse(fetch.mock.calls[1][1].body).elevenlabsVoice).toBeUndefined();
});
