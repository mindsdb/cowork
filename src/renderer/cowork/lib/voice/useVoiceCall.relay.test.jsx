// A call spoken by an ElevenLabs voice (ENG-6109), with WebRTC, the relay's
// socket and the audio graph stood in for: GPT-Live's text goes to the relay,
// the person speaking cancels the reply there, and a failed relay moves the
// call to GPT-Live's own voice with a quiet line.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';

vi.mock('../../api', () => ({ startVoiceSession: vi.fn(), voiceSessionHeaders: vi.fn(async () => ({ 'X-Hub': 'Bearer t' })) }));
vi.mock('../../../platform/host', () => ({ host: { keepScreenAwake: () => () => {}, getApiOrigin: () => 'http://127.0.0.1:26866' } }));

import { startVoiceSession } from '../../api';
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
let socket;
class FakeSocket {
  constructor(url) { socket = this; this.url = url; this.sent = []; this.listeners = {}; }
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
const RELAY = { url: '/api/v1/voice/relay', voice: 'v-rachel', voiceName: 'Rachel', model: 'flash' };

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
  act(() => socket.emit('open'));
  return hook;
}

describe('a call spoken by an ElevenLabs voice', () => {
  it('asks for the voice, and sends what GPT-Live writes to the relay', async () => {
    await liveCall();
    expect(startVoiceSession).toHaveBeenCalledWith('offer-sdp', 'cedar', undefined, { 'X-Hub': 'Bearer t' }, { elevenlabsVoice: 'v-rachel' });
    expect(socket.url).toBe('ws://127.0.0.1:26866/api/v1/voice/relay');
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
