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

  const audioMsg = (utterance, ms = 200, extra = {}) => ({ data: JSON.stringify({ type: 'audio', utterance, audio: pcm(ms), ...extra }) });

  it('starts the voice, sends each reply as an utterance of its own and flushes it when complete', () => {
    const { r, socket } = make();
    r.text('resp1', 'Hello ');
    socket.emit('open');
    r.text('resp1', 'there.');
    r.flush('resp1');
    // A new reply, and more text for the flushed one: each a new utterance (a flushed one takes no more).
    r.text('resp2', 'Next.');
    r.flush('resp2');
    r.text('resp2', ' More.');
    expect(socket.sent).toEqual([
      { type: 'start', voice: 'v1', model: 'flash', output_format: 'pcm_24000' },
      { type: 'text', utterance: 'u1', text: 'Hello ' },
      { type: 'text', utterance: 'u1', text: 'there.' },
      { type: 'flush', utterance: 'u1' },
      { type: 'text', utterance: 'u2', text: 'Next.' },
      { type: 'flush', utterance: 'u2' },
      { type: 'text', utterance: 'u3', text: ' More.' },
    ]);
  });

  it('flushes a reply left open when the next one starts', () => {
    const { r, socket } = make();
    socket.emit('open');
    r.text('a', 'One');
    r.text('b', 'Two');
    expect(socket.sent.slice(1)).toEqual([
      { type: 'text', utterance: 'u1', text: 'One' },
      { type: 'flush', utterance: 'u1' },
      { type: 'text', utterance: 'u2', text: 'Two' },
    ]);
  });

  it('shows each piece of the caption as its audio starts', () => {
    const { r, ctx, socket, onSpoken } = make();
    socket.emit('open');
    r.text('resp1', 'Hi there.');
    r.flush('resp1');
    socket.emit('message', audioMsg('u1', 200, { alignment: { chars: ['H', 'i', ' '] } }));
    expect(ctx.started).toHaveLength(1);
    vi.advanceTimersByTime(50);
    expect(onSpoken).toHaveBeenLastCalledWith('Hi ');
    socket.emit('message', { data: JSON.stringify({ type: 'done', utterance: 'u1' }) });
    vi.advanceTimersByTime(500);
    expect(onSpoken).toHaveBeenLastCalledWith('there.');
  });

  it('cancels at once on barge-in, waits for no done, and drops late audio and text of that reply', () => {
    const { r, ctx, socket } = make();
    socket.emit('open');
    r.text('resp1', 'A long answer');
    socket.emit('message', audioMsg('u1'));
    r.cancel();
    expect(socket.sent.at(-1)).toEqual({ type: 'cancel', utterance: 'u1' });
    expect(ctx.started.every((src) => src.stopped)).toBe(true);
    socket.emit('message', audioMsg('u1'));
    expect(ctx.started).toHaveLength(1);
    r.text('resp1', ' that goes on');
    expect(socket.sent.at(-1).type).toBe('cancel');
    // The next reply plays as soon as it comes.
    r.text('resp2', 'Okay.');
    socket.emit('message', audioMsg('u2'));
    expect(ctx.started).toHaveLength(2);
  });

  it('drops only the reply an utterance error names; an error with none ends the relay', () => {
    const m = make();
    m.socket.emit('open');
    m.r.text('resp1', 'Hi');
    m.socket.emit('message', { data: JSON.stringify({ type: 'error', code: 'utterance_flushed', utterance: 'u1' }) });
    expect(m.onFail).not.toHaveBeenCalled();
    m.socket.emit('message', audioMsg('u1'));
    expect(m.ctx.started).toHaveLength(0);
    m.socket.emit('message', { data: JSON.stringify({ type: 'error', code: 'relay_down' }) });
    expect(m.onFail).toHaveBeenCalledWith('relay_down', null);
  });

  it('reads a refusal from the close code (4000 + the HTTP status)', () => {
    const m = make();
    m.socket.emit('open');
    m.socket.emit('close', { code: 4402 });
    expect(m.onFail).toHaveBeenCalledWith('refused_402', 402);
    const n = make();
    n.socket.emit('close', { code: 1006 });
    expect(n.onFail).toHaveBeenCalledWith('closed', null);
  });

  it('fails once on a dropped socket, no connection, or no audio', () => {
    let m = make();
    m.socket.emit('open');
    m.socket.emit('close', {});
    m.socket.emit('error');
    expect(m.onFail).toHaveBeenCalledTimes(1);
    expect(m.r.failed).toBe(true);

    m = make();
    vi.advanceTimersByTime(5000);
    expect(m.onFail).toHaveBeenCalledWith('connect_timeout', null);

    m = make();
    m.socket.emit('open');
    m.r.text('resp1', 'Hello');
    vi.advanceTimersByTime(4100);
    expect(m.onFail).toHaveBeenCalledWith('no_audio', null);
  });

  it('fails without connecting for a URL it may not reach', async () => {
    const onFail = vi.fn();
    FakeSocket.last = null;
    createSpeechRelay({ relay: { url: 'wss://relay.example/v1/audio/speech/stream' }, context: new FakeContext(), WebSocketImpl: FakeSocket, onFail });
    await Promise.resolve();
    expect(onFail).toHaveBeenCalledWith('no_url', null);
    expect(FakeSocket.last).toBeNull();
  });

  it('ignores messages it cannot read: not JSON, no type, a bad id, audio that is not a string', () => {
    const { r, ctx, socket, onFail } = make();
    socket.emit('open');
    r.text('resp1', 'Hi');
    for (const data of ['not json', 'null', '{"utterance":"u1"}', '{"type":"audio","utterance":{},"audio":""}', '{"type":"audio","utterance":"u1","audio":7}', '{"type":"audio","utterance":"u9","audio":""}']) {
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
