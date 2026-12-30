// The ElevenLabs speech relay (ENG-6109), with the socket and the audio graph mocked.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../platform/host', () => ({ host: { getApiOrigin: () => 'http://127.0.0.1:26866' } }));
const authFetch = vi.fn();
vi.mock('../../api', () => ({ authFetch: (...args) => authFetch(...args) }));
const { createPcmPlayer, createSpeechRelay, decodePcm16, mintRelayTicket, relaySocketUrl, SAMPLE_RATE } = await import('./speechRelay');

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

// The relay as cowork-server runs it: a socket opened without a ticket it minted
// (each good once) is accepted and then closed with 4403, as the server does.
const tickets = new Set();
let minted = 0;
const mintTicket = vi.fn(async (ticketUrl, voice) => {
  minted += 1;
  const ticket = `t${minted}-${voice}-${ticketUrl.length}`;
  tickets.add(ticket);
  return ticket;
});
class FakeSocket {
  static last = null;
  static all = [];
  constructor(url) {
    this.url = url; this.sent = []; this.listeners = {}; FakeSocket.last = this; FakeSocket.all.push(this);
    const ticket = new URL(url).searchParams.get('ticket');
    this.refused = !ticket || !tickets.delete(ticket);
  }
  addEventListener(name, fn) { (this.listeners[name] ||= []).push(fn); }
  emit(name, event = {}) { (this.listeners[name] || []).forEach((fn) => fn(event)); }
  send(data) { this.sent.push(JSON.parse(data)); }
  close() { this.closed = true; }
}

// 50 ms of PCM16 silence, base64.
const pcm = (ms) => btoa(String.fromCharCode(...new Uint8Array(Math.round((SAMPLE_RATE * ms) / 1000) * 2)));

// Lets the ticket's request and the connect that follows it run.
const settle = () => vi.advanceTimersByTimeAsync(0);
beforeEach(() => { vi.useFakeTimers(); FakeSocket.all = []; mintTicket.mockClear(); authFetch.mockReset(); });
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

  it('decodes PCM16 little-endian', async () => {
    expect(Array.from(decodePcm16(btoa('\x00\x40\x00\xc0')))).toEqual([0.5, -0.5]);
    expect(decodePcm16('!!!')).toHaveLength(0);
    // Not base64, cut short, or too long: nothing to play.
    expect(decodePcm16('AAA')).toHaveLength(0);
    expect(decodePcm16('A'.repeat(1_500_004))).toHaveLength(0);
    expect(decodePcm16(42)).toHaveLength(0);
  });
});

describe('the jitter buffer', () => {
  it('holds a short start, then plays the pieces back to back', async () => {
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

  it('starts what it holds after a short wait, and stops everything on cancel', async () => {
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
  const relay = { url: '/api/v1/voice/relay', ticketUrl: '/api/v1/voice/relay/tickets', voice: 'v1', model: 'flash' };
  const make = async (over = {}) => {
    const ctx = new FakeContext();
    const handlers = { onSpoken: vi.fn(), onFail: vi.fn(), onPlaying: vi.fn(), log: vi.fn() };
    FakeSocket.last = null;
    const r = createSpeechRelay({ relay, context: ctx, WebSocketImpl: FakeSocket, mintTicket, ...handlers, ...over });
    await settle();
    return { r, ctx, socket: FakeSocket.last, ...handlers };
  };
  // What the server does with a socket: refuse one without a good ticket, else open it.
  const accept = (socket) => (socket.refused ? socket.emit('close', { code: 4403 }) : socket.emit('open'));

  const audioMsg = (utterance, ms = 200, extra = {}) => ({ data: JSON.stringify({ type: 'audio', utterance, audio: pcm(ms), ...extra }) });

  it('starts the voice, sends each reply as an utterance of its own and flushes it when complete', async () => {
    const { r, socket } = await make();
    r.text('resp1', 'Hello ');
    accept(socket);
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

  it('flushes a reply left open when the next one starts', async () => {
    const { r, socket } = await make();
    accept(socket);
    r.text('a', 'One');
    r.text('b', 'Two');
    expect(socket.sent.slice(1)).toEqual([
      { type: 'text', utterance: 'u1', text: 'One' },
      { type: 'flush', utterance: 'u1' },
      { type: 'text', utterance: 'u2', text: 'Two' },
    ]);
  });

  it('shows each piece of the caption as its audio starts', async () => {
    const { r, ctx, socket, onSpoken } = await make();
    accept(socket);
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

  it('cancels at once on barge-in, waits for no done, and drops late audio and text of that reply', async () => {
    const { r, ctx, socket } = await make();
    accept(socket);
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

  it('drops only the reply an utterance error names; an error with none ends the relay', async () => {
    const m = await make();
    accept(m.socket);
    m.r.text('resp1', 'Hi');
    m.socket.emit('message', { data: JSON.stringify({ type: 'error', code: 'utterance_flushed', utterance: 'u1' }) });
    expect(m.onFail).not.toHaveBeenCalled();
    m.socket.emit('message', audioMsg('u1'));
    expect(m.ctx.started).toHaveLength(0);
    m.socket.emit('message', { data: JSON.stringify({ type: 'error', code: 'relay_down' }) });
    expect(m.onFail).toHaveBeenCalledWith('relay_down', null);
  });

  it('reads a refusal from the close code (4000 + the HTTP status)', async () => {
    const m = await make();
    accept(m.socket);
    m.socket.emit('close', { code: 4402 });
    expect(m.onFail).toHaveBeenCalledWith('refused_402', 402);
    const n = await make();
    n.socket.emit('close', { code: 1006 });
    expect(n.onFail).toHaveBeenCalledWith('closed', null);
  });

  it('fails once on a dropped socket, no connection, or no audio', async () => {
    let m = await make();
    accept(m.socket);
    m.socket.emit('close', {});
    m.socket.emit('error');
    expect(m.onFail).toHaveBeenCalledTimes(1);
    expect(m.r.failed).toBe(true);

    m = await make();
    vi.advanceTimersByTime(5000);
    expect(m.onFail).toHaveBeenCalledWith('connect_timeout', null);

    m = await make();
    accept(m.socket);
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

  it('ignores messages it cannot read: not JSON, no type, a bad id, audio that is not a string', async () => {
    const { r, ctx, socket, onFail } = await make();
    accept(socket);
    r.text('resp1', 'Hi');
    for (const data of ['not json', 'null', '{"utterance":"u1"}', '{"type":"audio","utterance":{},"audio":""}', '{"type":"audio","utterance":"u1","audio":7}', '{"type":"audio","utterance":"u9","audio":""}']) {
      socket.emit('message', { data });
    }
    socket.emit('message', { data: new ArrayBuffer(8) });
    expect(ctx.started).toHaveLength(0);
    expect(onFail).not.toHaveBeenCalled();
  });

  it('opens the socket only with a ticket minted for the voice, and never logs it', async () => {
    const { r, socket, log, onFail } = await make();
    expect(mintTicket).toHaveBeenCalledWith('/api/v1/voice/relay/tickets', 'v1');
    expect(socket.url).toMatch(/^ws:\/\/127\.0\.0\.1:26866\/api\/v1\/voice\/relay\?ticket=t\d+-v1-/);
    expect(socket.refused).toBe(false);
    accept(socket);
    r.text('a', 'Hi');
    expect(socket.sent[0].type).toBe('start');
    expect(onFail).not.toHaveBeenCalled();
    expect(JSON.stringify(log.mock.calls)).not.toMatch(/ticket=|t\d+-v1/);
  });

  it('falls back when no ticket is given, with its HTTP status', async () => {
    const m = await make({ mintTicket: vi.fn(async () => { throw Object.assign(new Error('no'), { status: 402 }); }) });
    expect(m.onFail).toHaveBeenCalledWith('ticket', 402);
    expect(m.socket).toBeNull();
  });

  it('is refused by the relay without a ticket (the mock enforces it)', async () => {
    const m = await make({ mintTicket: vi.fn(async () => 'never-minted') });
    accept(m.socket);
    expect(m.onFail).toHaveBeenCalledWith('refused_403', 403);
  });

  it('reconnects silently after an idle close, with a fresh ticket, on the next reply', async () => {
    const m = await make();
    accept(m.socket);
    m.r.text('a', 'Hi.');
    m.r.flush('a');
    m.socket.emit('message', audioMsg('u1'));
    m.socket.emit('message', { data: JSON.stringify({ type: 'done', utterance: 'u1' }) });
    // A minute with nothing to say: inference ends the stream.
    m.socket.emit('message', { data: JSON.stringify({ type: 'error', code: 'idle_timeout', message: 'idle' }) });
    m.socket.emit('close', { code: 1000 });
    await settle();
    expect(m.onFail).not.toHaveBeenCalled();
    // Nothing reopens until there is something to say.
    expect(FakeSocket.all).toHaveLength(1);
    expect(mintTicket).toHaveBeenCalledTimes(1);
    m.r.cancel();
    m.r.text('b', 'Back again.');
    await settle();
    expect(mintTicket).toHaveBeenCalledTimes(2);
    const next = FakeSocket.last;
    expect(next).not.toBe(m.socket);
    expect(next.url).not.toBe(m.socket.url);
    accept(next);
    expect(next.sent).toEqual([
      { type: 'start', voice: 'v1', model: 'flash', output_format: 'pcm_24000' },
      { type: 'text', utterance: 'u2', text: 'Back again.' },
    ]);
    next.emit('message', audioMsg('u2'));
    expect(m.ctx.started.length).toBeGreaterThan(0);
    expect(m.onFail).not.toHaveBeenCalled();
  });

  it('takes a clean close alone as idle too, but any other close as a failure', async () => {
    const m = await make();
    accept(m.socket);
    m.socket.emit('close', { code: 1000 });
    expect(m.onFail).not.toHaveBeenCalled();
    m.r.text('a', 'Hi');
    await settle();
    accept(FakeSocket.last);
    FakeSocket.last.emit('close', { code: 1011 });
    expect(m.onFail).toHaveBeenCalledWith('closed', null);
  });

  it.each(['unknown_utterance', 'utterance_flushed', 'utterance_closing', 'too_many_utterances'])(
    'drops the current reply on %s (no utterance named) and goes on',
    async (code) => {
      const m = await make();
      accept(m.socket);
      m.r.text('a', 'One');
      m.socket.emit('message', { data: JSON.stringify({ type: 'error', code }) });
      expect(m.onFail).not.toHaveBeenCalled();
      // Its late audio and text are dropped; the next reply is spoken.
      m.socket.emit('message', audioMsg('u1'));
      expect(m.ctx.started).toHaveLength(0);
      m.r.text('a', ' more');
      expect(m.socket.sent.at(-1)).toEqual({ type: 'text', utterance: 'u1', text: 'One' });
      m.r.text('b', 'Two');
      m.socket.emit('message', audioMsg('u2'));
      expect(m.ctx.started).toHaveLength(1);
      expect(m.onFail).not.toHaveBeenCalled();
    },
  );

  it('sends no cancel for a reply whose done came, only for ones still speaking', async () => {
    const m = await make();
    accept(m.socket);
    m.r.text('a', 'First.');
    m.r.flush('a');
    m.socket.emit('message', audioMsg('u1'));
    m.socket.emit('message', { data: JSON.stringify({ type: 'done', utterance: 'u1' }) });
    m.r.text('b', 'Second.');
    m.r.flush('b');
    m.socket.emit('message', audioMsg('u2'));
    m.r.cancel();
    const cancels = m.socket.sent.filter((f) => f.type === 'cancel');
    expect(cancels).toEqual([{ type: 'cancel', utterance: 'u2' }]);
  });

  it('closes quietly when the call ends', async () => {
    const { r, socket, onFail } = await make();
    r.close();
    socket.emit('close');
    expect(socket.closed).toBe(true);
    expect(onFail).not.toHaveBeenCalled();
  });
});

describe('the relay ticket', () => {
  it('is asked of our own API for the voice, with the window proof authFetch adds', async () => {
    authFetch.mockResolvedValue({ ok: true, json: async () => ({ ticket: 'abc', expires_in: 30 }) });
    await expect(mintRelayTicket('/api/v1/voice/relay/tickets', 'v1')).resolves.toBe('abc');
    expect(authFetch).toHaveBeenCalledWith('http://127.0.0.1:26866/api/v1/voice/relay/tickets', expect.objectContaining({
      method: 'POST', body: JSON.stringify({ voice: 'v1' }),
    }));
  });

  it('throws with the status when refused, and asks nothing of another origin', async () => {
    authFetch.mockResolvedValue({ ok: false, status: 402, json: async () => ({}) });
    await expect(mintRelayTicket('/api/v1/voice/relay/tickets', 'v1')).rejects.toMatchObject({ status: 402 });
    authFetch.mockResolvedValue({ ok: true, json: async () => ({}) });
    await expect(mintRelayTicket('/api/v1/voice/relay/tickets', 'v1')).rejects.toMatchObject({ status: null });
    authFetch.mockClear();
    await expect(mintRelayTicket('https://elsewhere.example/t', 'v1')).rejects.toMatchObject({ status: null });
    await expect(mintRelayTicket(undefined, 'v1')).rejects.toMatchObject({ status: null });
    expect(authFetch).not.toHaveBeenCalled();
  });
});
