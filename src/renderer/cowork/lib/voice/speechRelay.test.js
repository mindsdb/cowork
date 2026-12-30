// The ElevenLabs speech relay (ENG-6109), with the socket and the audio graph mocked.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../platform/host', () => ({ host: { getApiOrigin: () => 'http://127.0.0.1:26866' } }));
const { createPcmPlayer, createSpeechRelay, decodePcm16, relaySocketUrl, SAMPLE_RATE } = await import('./speechRelay');

class FakeContext {
  constructor() { this.currentTime = 0; this.started = []; this.destination = {}; }
  createGain() { return { gain: { value: 1 }, connect() {}, disconnect() {} }; }
  createAnalyser() { return { connect() {}, disconnect() {} }; }
  createBuffer(_c, length) { const data = new Float32Array(length); return { length, getChannelData: () => data }; }
  createBufferSource() {
    const ctx = this;
    const source = { connect() {}, disconnect() {}, stopped: false, start(at) { this.at = at; ctx.started.push(this); }, stop() { this.stopped = true; } };
    return source;
  }
}

class FakeSocket {
  static last = null;
  constructor(url) { this.url = url; this.sent = []; this.listeners = {}; FakeSocket.last = this; }
  addEventListener(name, fn) { (this.listeners[name] ||= []).push(fn); }
  emit(name, event = {}) { (this.listeners[name] || []).forEach((fn) => fn(event)); }
  send(data) { this.sent.push(JSON.parse(data)); }
  close() { this.closed = true; }
}

// 50 ms of PCM16 silence, base64.
const pcm = (ms) => btoa(String.fromCharCode(...new Uint8Array(Math.round((SAMPLE_RATE * ms) / 1000) * 2)));

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('relay URLs and audio', () => {
  it("reaches only cowork-server's relay on our own API", () => {
    expect(relaySocketUrl('/api/v1/voice/relay')).toBe('ws://127.0.0.1:26866/api/v1/voice/relay');
    expect(relaySocketUrl('wss://relay.example/v1/audio/speech/stream')).toBe('');
    expect(relaySocketUrl('//relay.example/api/v1/x')).toBe('');
    expect(relaySocketUrl('/api/v1/../../x')).toBe('');
    expect(relaySocketUrl('/other')).toBe('');
    expect(relaySocketUrl(null)).toBe('');
  });

  it('decodes PCM16 little-endian', () => {
    expect(Array.from(decodePcm16(btoa('\x00\x40\x00\xc0')))).toEqual([0.5, -0.5]);
    expect(decodePcm16('!!!')).toHaveLength(0);
    // Not base64, cut short, or too long: nothing to play.
    expect(decodePcm16('AAA')).toHaveLength(0);
    expect(decodePcm16('A'.repeat(1_500_004))).toHaveLength(0);
    expect(decodePcm16(42)).toHaveLength(0);
  });
});

describe('the jitter buffer', () => {
  it('holds a short start, then plays the pieces back to back', () => {
    const ctx = new FakeContext();
    const onPlaying = vi.fn();
    const player = createPcmPlayer(ctx, { onPlaying });
    player.push(new Float32Array(SAMPLE_RATE * 0.05));
    expect(ctx.started).toHaveLength(0);
    player.push(new Float32Array(SAMPLE_RATE * 0.1));
    expect(ctx.started).toHaveLength(2);
    expect(ctx.started[1].at).toBeCloseTo(ctx.started[0].at + 0.05);
    expect(onPlaying).toHaveBeenCalledWith(true);
  });

  it('starts what it holds after a short wait, and stops everything on cancel', () => {
    const ctx = new FakeContext();
    const player = createPcmPlayer(ctx);
    player.push(new Float32Array(SAMPLE_RATE * 0.03));
    vi.advanceTimersByTime(300);
    expect(ctx.started).toHaveLength(1);
    player.cancel();
    expect(ctx.started[0].stopped).toBe(true);
    expect(player.playing).toBe(false);
  });
});

describe('the relay', () => {
  const relay = { url: '/api/v1/voice/relay', voice: 'v1', model: 'flash' };
  const make = (over = {}) => {
    const ctx = new FakeContext();
    const handlers = { onSpoken: vi.fn(), onFail: vi.fn(), onPlaying: vi.fn() };
    const r = createSpeechRelay({ relay, context: ctx, WebSocketImpl: FakeSocket, ...handlers, ...over });
    return { r, ctx, socket: FakeSocket.last, ...handlers };
  };

  it('starts the voice, sends the text as it comes and flushes a finished reply', () => {
    const { r, socket } = make();
    r.text('resp1', 'Hello ');
    socket.emit('open');
    r.text('resp1', 'there.');
    r.flush('resp1');
    expect(socket.sent).toEqual([
      { type: 'start', voice: 'v1', model: 'flash', output_format: 'pcm_24000' },
      { type: 'text', utterance: 'resp1', text: 'Hello ' },
      { type: 'text', utterance: 'resp1', text: 'there.' },
      { type: 'flush', utterance: 'resp1' },
    ]);
  });

  it('shows each piece of the caption as its audio starts', () => {
    const { r, ctx, socket, onSpoken } = make();
    socket.emit('open');
    r.text('resp1', 'Hi there.');
    socket.emit('message', { data: JSON.stringify({ type: 'audio', utterance: 'resp1', audio: pcm(200), alignment: { chars: ['H', 'i', ' '] } }) });
    expect(ctx.started).toHaveLength(1);
    vi.advanceTimersByTime(50);
    expect(onSpoken).toHaveBeenLastCalledWith('Hi ');
    socket.emit('message', { data: JSON.stringify({ type: 'done', utterance: 'resp1' }) });
    vi.advanceTimersByTime(500);
    expect(onSpoken).toHaveBeenLastCalledWith('there.');
  });

  it('cancels a reply at once on barge-in, here and in the relay, and drops its late audio', () => {
    const { r, ctx, socket } = make();
    socket.emit('open');
    r.text('resp1', 'A long answer');
    socket.emit('message', { data: JSON.stringify({ type: 'audio', utterance: 'resp1', audio: pcm(200) }) });
    r.cancel();
    expect(socket.sent.at(-1)).toEqual({ type: 'cancel', utterance: 'resp1' });
    expect(ctx.started.every((s) => s.stopped)).toBe(true);
    socket.emit('message', { data: JSON.stringify({ type: 'audio', utterance: 'resp1', audio: pcm(200) }) });
    expect(ctx.started).toHaveLength(1);
    // Later text of the cancelled reply isn't sent either.
    r.text('resp1', ' that goes on');
    expect(socket.sent.at(-1).type).toBe('cancel');
  });

  it('fails once on a relay error, a dropped socket, no connection, or no audio', () => {
    let m = make();
    m.socket.emit('open');
    m.socket.emit('message', { data: JSON.stringify({ type: 'error', code: 'zdr_restricted' }) });
    m.socket.emit('close');
    expect(m.onFail).toHaveBeenCalledTimes(1);
    expect(m.onFail).toHaveBeenCalledWith('zdr_restricted');
    expect(m.r.failed).toBe(true);

    m = make();
    vi.advanceTimersByTime(5000);
    expect(m.onFail).toHaveBeenCalledWith('connect_timeout');

    m = make();
    m.socket.emit('open');
    m.r.text('resp1', 'Hello');
    vi.advanceTimersByTime(4100);
    expect(m.onFail).toHaveBeenCalledWith('no_audio');
  });

  it('fails without connecting for a URL it may not reach', async () => {
    const onFail = vi.fn();
    FakeSocket.last = null;
    createSpeechRelay({ relay: { url: 'wss://relay.example/v1/audio/speech/stream' }, context: new FakeContext(), WebSocketImpl: FakeSocket, onFail });
    await Promise.resolve();
    expect(onFail).toHaveBeenCalledWith('no_url');
    expect(FakeSocket.last).toBeNull();
  });

  it('ignores messages it cannot read: not JSON, no type, a bad id, audio that is not a string', () => {
    const { r, ctx, socket, onFail } = make();
    socket.emit('open');
    r.text('resp1', 'Hi');
    for (const data of ['not json', 'null', '{"utterance":"resp1"}', '{"type":"audio","utterance":{},"audio":""}', '{"type":"audio","utterance":"resp1","audio":7}']) {
      socket.emit('message', { data });
    }
    socket.emit('message', { data: new ArrayBuffer(8) });
    expect(ctx.started).toHaveLength(0);
    expect(onFail).not.toHaveBeenCalled();
  });

  it('closes quietly when the call ends', () => {
    const { r, socket, onFail } = make();
    r.close();
    socket.emit('close');
    expect(socket.closed).toBe(true);
    expect(onFail).not.toHaveBeenCalled();
  });
});
