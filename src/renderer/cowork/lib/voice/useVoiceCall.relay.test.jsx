// A call spoken by an ElevenLabs voice (ENG-6109), with WebRTC, the relay's
// socket and the audio graph stood in for: GPT-Live's text goes to the relay,
// the person speaking cancels the reply there, and a failed relay moves the
// call to GPT-Live's own voice with a quiet line.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';

vi.mock('../../api', () => ({ startVoiceSession: vi.fn(), voiceSessionHeaders: vi.fn(async () => ({ 'X-Hub': 'Bearer t' })), authFetch: vi.fn() }));
vi.mock('../../../platform/host', () => ({ host: { keepScreenAwake: () => () => {}, getApiOrigin: () => 'http://127.0.0.1:26866' } }));

import { authFetch, startVoiceSession } from '../../api';
import { useVoiceCall } from './useVoiceCall';
import { resetVoicePrefsForTests, setElevenLabsVoices, setVoicePrefs } from './voicePrefs';

class FakeChannel {
  constructor() { this.readyState = 'open'; this.sent = []; this.listeners = {}; }
  addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
  send(data) { this.sent.push(JSON.parse(data)); }
  close() { this.readyState = 'closed'; }
  emit(event) { (this.listeners.message || []).forEach((fn) => fn({ data: JSON.stringify(event) })); }
}
let peer;
class FakePeer {
  constructor() { peer = this; this.iceGatheringState = 'complete'; }
  addEventListener() {}
  removeEventListener() {}
  addTransceiver() { return { sender: { replaceTrack: async () => {} } }; }
  createDataChannel() { this.channel = new FakeChannel(); return this.channel; }
  async createOffer() { return { type: 'offer', sdp: 'offer-sdp' }; }
  async setLocalDescription(d) { this.localDescription = d; }
  async setRemoteDescription(d) { this.remote = d; }
  close() { this.closed = true; }
}
// cowork-server's relay: each ticket it mints opens one socket; one without is closed with 4403.
const tickets = new Set();
let minted = 0;
let socket;
let sockets = [];
class FakeSocket {
  constructor(url) {
    socket = this; sockets.push(this); this.url = url; this.sent = []; this.listeners = {};
    const ticket = new URL(url).searchParams.get('ticket');
    this.refused = !ticket || !tickets.delete(ticket);
  }
  // The server answers the connect: opened, or refused without a good ticket.
  answer() { this.emit(this.refused ? 'close' : 'open', this.refused ? { code: 4403 } : {}); }
  addEventListener(name, fn) { (this.listeners[name] ||= []).push(fn); }
  emit(name, event = {}) { (this.listeners[name] || []).forEach((fn) => fn(event)); }
  send(data) { this.sent.push(JSON.parse(data)); }
  close() { this.closed = true; }
}
class FakeAudioContext {
  constructor() { this.currentTime = 0; this.destination = {}; }
  createGain() { return { gain: { value: 1 }, connect() {}, disconnect() {} }; }
  createAnalyser() { return { connect() {}, disconnect() {}, fftSize: 0 }; }
  createMediaStreamSource() { return { connect() {} }; }
  createBuffer(_c, n) { const d = new Float32Array(n); return { getChannelData: () => d }; }
  createBufferSource() { return { connect() {}, disconnect() {}, start() {}, stop() {} }; }
  close() { return Promise.resolve(); }
}

const track = { enabled: true, stop: vi.fn() };
const RELAY = { url: '/api/v1/voice/relay', ticketUrl: '/api/v1/voice/relay/tickets', voice: 'v-rachel', voiceName: 'Rachel', model: 'flash', textOnly: true };
let audios = [];

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  globalThis.RTCPeerConnection = FakePeer;
  globalThis.MediaStream = class {};
  globalThis.WebSocket = FakeSocket;
  globalThis.AudioContext = FakeAudioContext;
  Object.defineProperty(globalThis.navigator, 'mediaDevices', {
    configurable: true,
    value: { getUserMedia: vi.fn(async () => ({ getAudioTracks: () => [track], getTracks: () => [track] })) },
  });
  vi.spyOn(globalThis.HTMLMediaElement.prototype, 'play').mockResolvedValue();
  audios = [];
  const RealAudio = globalThis.Audio;
  vi.spyOn(globalThis, 'Audio').mockImplementation(function audio() { const a = new RealAudio(); audios.push(a); return a; });
  sockets = [];
  authFetch.mockReset();
  authFetch.mockImplementation(async () => {
    minted += 1;
    tickets.add(`tk${minted}`);
    return { ok: true, status: 200, json: async () => ({ ticket: `tk${minted}`, expires_in: 30 }) };
  });
  resetVoicePrefsForTests();
  window.localStorage.clear();
  setElevenLabsVoices([{ id: 'v-rachel', name: 'Rachel' }]);
  setVoicePrefs({ voice: 'cedar', elevenlabs: { id: 'v-rachel', name: 'Rachel' } });
  startVoiceSession.mockReset();
  startVoiceSession.mockResolvedValue({ session: { id: 'live_1', output_modalities: ['text'] }, transport: { sdp: 'answer-sdp' }, relay: RELAY });
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  delete globalThis.WebSocket;
  delete globalThis.AudioContext;
});

async function liveCall() {
  const hook = renderHook(() => useVoiceCall({ onAsk: vi.fn(), context: () => '' }));
  await act(() => hook.result.current.start({ voice: 'cedar' }));
  act(() => peer.channel.emit({ type: 'session.started' }));
  await act(() => vi.advanceTimersByTimeAsync(0));
  act(() => socket.answer());
  return hook;
}

describe('a call spoken by an ElevenLabs voice', () => {
  it('asks for the voice, and sends what GPT-Live writes to the relay', async () => {
    await liveCall();
    expect(startVoiceSession).toHaveBeenCalledWith('offer-sdp', 'cedar', undefined, { 'X-Hub': 'Bearer t' }, { elevenlabsVoice: 'v-rachel' });
    expect(authFetch).toHaveBeenCalledWith('http://127.0.0.1:26866/api/v1/voice/relay/tickets', expect.objectContaining({ method: 'POST', body: '{"voice":"v-rachel"}' }));
    expect(socket.url).toMatch(/^ws:\/\/127\.0\.0\.1:26866\/api\/v1\/voice\/relay\?ticket=tk\d+$/);
    expect(socket.refused).toBe(false);
    expect(socket.sent[0]).toEqual({ type: 'start', voice: 'v-rachel', model: 'flash', output_format: 'pcm_24000' });
    act(() => peer.channel.emit({ type: 'response.output_text.delta', delta: 'Hi there.' }));
    expect(socket.sent.at(-1)).toMatchObject({ type: 'text', text: 'Hi there.' });
    // GPT-Live's own spelling is taken too.
    act(() => peer.channel.emit({ type: 'session.output_text.delta', delta: ' Again.' }));
    expect(socket.sent.at(-1)).toMatchObject({ type: 'text', text: ' Again.' });
  });

  it('cancels the reply in the relay as soon as the person speaks', async () => {
    await liveCall();
    act(() => peer.channel.emit({ type: 'session.output_text.delta', delta: 'A long answer' }));
    act(() => peer.channel.emit({ type: 'session.input_transcript.delta', delta: 'wait' }));
    expect(socket.sent.at(-1)).toMatchObject({ type: 'cancel' });
  });

  it('goes on in the GPT-Live voice, with a quiet line, when the relay fails', async () => {
    const { result } = await liveCall();
    const first = peer;
    await act(async () => { socket.emit('message', { data: JSON.stringify({ type: 'error', code: 'relay_down' }) }); await vi.advanceTimersByTimeAsync(0); });
    expect(first.closed).toBe(true);
    expect(startVoiceSession).toHaveBeenLastCalledWith('offer-sdp', 'cedar', undefined, { 'X-Hub': 'Bearer t' });
    expect(result.current.relayNote).toMatch(/continues in a GPT-Live voice/);
  });

  it('says the balance is low when the relay refuses for funds (4402)', async () => {
    const { result } = await liveCall();
    await act(async () => { socket.emit('close', { code: 4402 }); await vi.advanceTimersByTimeAsync(0); });
    expect(result.current.relayNote).toMatch(/balance is low/);
  });

  it('reconnects with a fresh ticket after the relay goes idle, with no fallback and no note', async () => {
    const { result } = await liveCall();
    const first = peer;
    act(() => {
      socket.emit('message', { data: JSON.stringify({ type: 'error', code: 'idle_timeout' }) });
      socket.emit('close', { code: 1000 });
    });
    expect(sockets).toHaveLength(1);
    act(() => peer.channel.emit({ type: 'session.output_text.delta', delta: 'Still here.' }));
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(sockets).toHaveLength(2);
    expect(authFetch).toHaveBeenCalledTimes(2);
    act(() => socket.answer());
    expect(socket.sent.at(-1)).toMatchObject({ type: 'text', text: 'Still here.' });
    expect(first.closed).toBeFalsy();
    expect(result.current.relayNote).toBe('');
  });

  it('drops a reply the relay refuses (no utterance named) and keeps the voice', async () => {
    const { result } = await liveCall();
    act(() => peer.channel.emit({ type: 'session.output_text.delta', delta: 'One' }));
    act(() => socket.emit('message', { data: JSON.stringify({ type: 'error', code: 'too_many_utterances' }) }));
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(peer.closed).toBeFalsy();
    expect(result.current.relayNote).toBe('');
  });

  it('falls back when no ticket is given', async () => {
    authFetch.mockResolvedValue({ ok: false, status: 402, json: async () => ({}) });
    const hook = renderHook(() => useVoiceCall({ onAsk: vi.fn(), context: () => '' }));
    await act(() => hook.result.current.start({ voice: 'cedar' }));
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(hook.result.current.relayNote).toMatch(/balance is low/);
    expect(startVoiceSession).toHaveBeenLastCalledWith('offer-sdp', 'cedar', undefined, { 'X-Hub': 'Bearer t' });
  });

  it('mutes a session that still speaks (textOnly false) while the relay speaks, and unmutes it on fallback', async () => {
    startVoiceSession.mockResolvedValue({ session: { id: 'live_1' }, transport: { sdp: 'answer-sdp' }, relay: { ...RELAY, textOnly: false } });
    const { result } = await liveCall();
    const own = audios.at(-1);
    expect(own.muted).toBe(true);
    act(() => peer.channel.emit({ type: 'session.output_transcript.delta', delta: 'Hello.' }));
    expect(socket.sent.at(-1)).toMatchObject({ type: 'text', text: 'Hello.' });
    const calls = startVoiceSession.mock.calls.length;
    await act(async () => { socket.emit('message', { data: JSON.stringify({ type: 'error', code: 'relay_down' }) }); await vi.advanceTimersByTimeAsync(0); });
    // The same call goes on, heard in its own voice.
    expect(own.muted).toBe(false);
    expect(peer.closed).toBeFalsy();
    expect(startVoiceSession.mock.calls.length).toBe(calls);
    expect(result.current.relayNote).toMatch(/continues in a GPT-Live voice/);
  });

  it('keeps a text-only session as it is (nothing of its own to mute)', async () => {
    await liveCall();
    expect(audios.at(-1).muted).toBe(false);
  });

  it('speaks in GPT-Live\'s voice when the server sends no relay', async () => {
    startVoiceSession.mockResolvedValue({ session: { id: 'live_1' }, transport: { sdp: 'answer-sdp' } });
    socket = null;
    const hook = renderHook(() => useVoiceCall({ onAsk: vi.fn(), context: () => '' }));
    await act(() => hook.result.current.start({ voice: 'cedar' }));
    expect(socket).toBeNull();
  });

  it('asks for no ElevenLabs voice once it is no longer listed', async () => {
    setElevenLabsVoices([]);
    const hook = renderHook(() => useVoiceCall({ onAsk: vi.fn(), context: () => '' }));
    await act(() => hook.result.current.start({ voice: 'cedar' }));
    expect(startVoiceSession).toHaveBeenLastCalledWith('offer-sdp', 'cedar', undefined, { 'X-Hub': 'Bearer t' });
  });
});
