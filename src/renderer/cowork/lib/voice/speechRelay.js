// A call spoken by ElevenLabs (ENG-6109): GPT-Live listens and writes its
// replies as text; this sends that text to the speech relay cowork-server
// names in the session's `relay` and plays the audio that comes back.
//
// The relay is cowork-server's own (`relay.url`, a path on our API such as
// /api/v1/voice/relay), which holds the credential and passes the stream to
// inference; this client connects to nothing else. Each connection needs a
// single-use ticket: POST `relay.ticketUrl` {voice} (window-proof, like the
// other realtime tickets), then open `url?ticket=…`. The ticket is never logged.
//
// Inference closes a stream after 60 s with no frame from us (an
// `idle_timeout` error, then close 1000). That is no failure: the relay
// reconnects with a fresh ticket when the next reply starts, silently.
//
// The relay, as this client speaks to it (one WebSocket at a time):
//   → {type: 'start', voice, model, output_format: 'pcm_24000'}   once, on open
//   → {type: 'text', utterance, text}     each piece of a reply, as GPT-Live writes it
//   → {type: 'flush', utterance}          the reply is complete: speak what is left,
//                                         then `done`; that utterance takes no more text
//   → {type: 'cancel', utterance}         the person spoke over it: drop the rest (no `done`)
//   ← {type: 'audio', utterance, audio, alignment?}   base64 PCM16 LE, 24 kHz mono;
//                                         alignment {chars: []} is what that audio says
//   ← {type: 'done', utterance}           every piece of a flushed reply has been sent
//   ← {type: 'error', code?, message?, utterance?}   with an utterance, or one of
//                                         UTTERANCE_ERRORS, about one reply only; else the call
//   ✕ close code 4000 + an HTTP status (4401, 4402, 4403, 4429): refused
//
// Every reply gets an utterance id of its own (u1, u2, …), made here: a flushed
// utterance takes no more text, so text for a reply after its flush starts a new one.
//
// The audio goes through a small jitter buffer: an utterance starts once
// JITTER_MS of it is held (or START_WAIT_MS after its first piece, or at its
// end), and an underrun rebuilds it. Captions follow the audio: each piece of
// text is shown when the audio that says it starts to play.
//
// Anything else that goes wrong (no ticket, no connection, an error, no audio
// for a reply) calls `onFail` once; the call then goes on in GPT-Live's own voice.

import { host } from '../../../platform/host';
import { authFetch } from '../../api';

export const SAMPLE_RATE = 24_000;
export const OUTPUT_FORMAT = 'pcm_24000';
const JITTER_MS = 120;
const START_WAIT_MS = 250;
const CONNECT_MS = 4_000;
// Errors about one reply, which inference sends without naming it (yet): that reply is dropped, the call goes on.
const UTTERANCE_ERRORS = new Set(['unknown_utterance', 'utterance_flushed', 'utterance_closing', 'too_many_utterances']);
// What inference ends an idle stream with: reconnect later, silently.
const IDLE_ERROR = 'idle_timeout';
// Text sent and no audio back for this long: the relay is not speaking.
const FIRST_AUDIO_MS = 4_000;
// How far ahead of the clock a piece is scheduled, so it never starts late.
const LEAD_S = 0.02;

/**
 * The relay's WebSocket URL: a path under /api/v1/ on our own API origin,
 * as ws(s); '' for anything else (another host, a scheme, a climbing path).
 */
export function relaySocketUrl(url) {
  if (typeof url !== 'string' || !url.startsWith('/api/v1/') || url.length > 300) return '';
  try {
    const api = new URL(host.getApiOrigin());
    const target = new URL(url, api);
    if (target.origin !== api.origin || !target.pathname.startsWith('/api/v1/')) return '';
    target.protocol = api.protocol === 'https:' ? 'wss:' : 'ws:';
    return target.href;
  } catch {
    return '';
  }
}

// The most one audio message may carry (base64), and how much text one alignment may name.
const MAX_AUDIO_B64 = 1_500_000;
const MAX_ALIGNED_CHARS = 2_000;
const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;

/** PCM16 little-endian, base64, as samples in -1…1. */
export function decodePcm16(base64) {
  if (typeof base64 !== 'string' || base64.length > MAX_AUDIO_B64 || base64.length % 4 !== 0 || !BASE64.test(base64)) {
    return new Float32Array(0);
  }
  let bytes;
  try {
    const raw = atob(base64 || '');
    bytes = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i += 1) bytes[i] = raw.charCodeAt(i);
  } catch {
    return new Float32Array(0);
  }
  const view = new DataView(bytes.buffer);
  const samples = new Float32Array(Math.floor(bytes.length / 2));
  for (let i = 0; i < samples.length; i += 1) samples[i] = view.getInt16(i * 2, true) / 32768;
  return samples;
}

/**
 * Plays pieces of audio one after the other on `context`, through a jitter
 * buffer. `onSpoken(text)` when a piece's text starts to be heard,
 * `onPlaying(bool)` as sound starts and stops.
 */
export function createPcmPlayer(context, { onSpoken = () => {}, onPlaying = () => {}, jitterMs = JITTER_MS, startWaitMs = START_WAIT_MS } = {}) {
  const gain = context.createGain();
  const analyser = context.createAnalyser();
  analyser.fftSize = 256;
  analyser.smoothingTimeConstant = 0.78;
  gain.connect(analyser);
  analyser.connect(context.destination);

  let held = [];
  let heldMs = 0;
  let started = false;
  let ending = false;
  let nextAt = 0;
  let waitTimer = null;
  const sources = new Set();
  const timers = new Set();

  const later = (fn, ms) => {
    const id = setTimeout(() => { timers.delete(id); fn(); }, Math.max(0, ms));
    timers.add(id);
  };
  const quietIfDone = () => {
    if (sources.size === 0 && held.length === 0) {
      started = false;
      onPlaying(false);
    }
  };
  const schedule = ({ samples, text }) => {
    const now = context.currentTime;
    if (nextAt < now + LEAD_S) nextAt = now + LEAD_S;
    if (samples.length) {
      const buffer = context.createBuffer(1, samples.length, SAMPLE_RATE);
      buffer.getChannelData(0).set(samples);
      const source = context.createBufferSource();
      source.buffer = buffer;
      source.connect(gain);
      source.onended = () => { sources.delete(source); quietIfDone(); };
      sources.add(source);
      source.start(nextAt);
    }
    if (text) later(() => onSpoken(text), (nextAt - now) * 1000);
    nextAt += samples.length / SAMPLE_RATE;
  };
  const begin = () => {
    clearTimeout(waitTimer);
    waitTimer = null;
    if (!held.length) return;
    started = true;
    onPlaying(true);
    const pieces = held;
    held = [];
    heldMs = 0;
    pieces.forEach(schedule);
    if (!sources.size) quietIfDone();
  };

  return {
    analyser,
    /** One piece of an utterance's audio, and the text it says. */
    push(samples, text = '') {
      // Behind the clock: the buffer ran dry, so it builds up again first.
      if (started && nextAt < context.currentTime) started = false;
      if (started) { schedule({ samples, text }); return; }
      held.push({ samples, text });
      heldMs += (samples.length / SAMPLE_RATE) * 1000;
      if (heldMs >= jitterMs || ending) begin();
      else if (!waitTimer) waitTimer = setTimeout(begin, startWaitMs);
    },
    /** The utterance has no more audio: play what is held now. */
    end() {
      ending = true;
      begin();
      ending = false;
    },
    /** Stops at once and forgets everything held or scheduled. */
    cancel() {
      clearTimeout(waitTimer);
      waitTimer = null;
      timers.forEach(clearTimeout);
      timers.clear();
      held = [];
      heldMs = 0;
      for (const source of sources) {
        source.onended = null;
        try { source.stop(); } catch { /* not started */ }
        try { source.disconnect(); } catch { /* gone */ }
      }
      sources.clear();
      nextAt = 0;
      if (started) onPlaying(false);
      started = false;
    },
    setMuted(muted) {
      gain.gain.value = muted ? 0 : 1;
    },
    get playing() {
      return sources.size > 0;
    },
    close() {
      this.cancel();
      try { gain.disconnect(); analyser.disconnect(); } catch { /* gone */ }
    },
  };
}

/** A single-use relay ticket from `ticketUrl` (our API) for `voice`: the ticket, or throws with the HTTP status. */
export async function mintRelayTicket(ticketUrl, voice) {
  const path = relaySocketUrl(ticketUrl) ? ticketUrl : '';
  if (!path) throw Object.assign(new Error('no ticket url'), { status: null });
  const response = await authFetch(`${host.getApiOrigin()}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ voice }),
  });
  if (!response.ok) throw Object.assign(new Error('ticket refused'), { status: response.status });
  const body = await response.json().catch(() => null);
  const ticket = typeof body?.ticket === 'string' ? body.ticket : '';
  if (!ticket || ticket.length > 2_000) throw Object.assign(new Error('no ticket'), { status: null });
  return ticket;
}

/**
 * The relay for one call. `relay` is the session answer's `{url, ticketUrl,
 * voice, model}`; `context` the call's AudioContext. It connects at once, and
 * again (a fresh ticket) for the next reply after an idle close.
 */
export function createSpeechRelay({
  relay, context, onSpoken = () => {}, onPlaying = () => {}, onFail = () => {}, log = () => {},
  WebSocketImpl = typeof WebSocket === 'function' ? WebSocket : null,
  mintTicket = mintRelayTicket,
}) {
  const player = createPcmPlayer(context, { onSpoken, onPlaying });
  const url = relaySocketUrl(relay?.url);
  let socket = null;
  // Whether a connection is being made (a ticket asked for, or a socket opening).
  let connecting = false;
  // The stream ended idle: the next reply reconnects.
  let idle = false;
  let open = false;
  let failed = false;
  let closed = false;
  // The reply being spoken: the caller's key for it and its utterance id here.
  let current = null;
  let made = 0;
  const outbox = [];
  // Utterances cancelled (their late audio is dropped), and the caller's keys cancelled (their late text too).
  const cancelled = new Set();
  const cancelledKeys = new Set();
  // Each utterance's text sent, and how much of it a piece of audio has claimed (captions).
  const sent = new Map();
  const claimed = new Map();
  let connectTimer = null;
  let audioTimer = null;

  const fail = (reason, status = null) => {
    if (failed || closed) return;
    failed = true;
    clearTimeout(connectTimer);
    clearTimeout(audioTimer);
    log({ event: 'relay_failed', reason: String(reason).slice(0, 60) });
    player.cancel();
    try { socket?.close(); } catch { /* closed */ }
    onFail(reason, status);
  };
  const send = (message) => {
    if (failed || closed) return;
    if (!open) {
      // Only a reply's text opens a connection; a flush or cancel with none open has nothing to reach.
      if (message.type !== 'text' && !connecting) return;
      outbox.push(message);
      if (!connecting) void connect();
      return;
    }
    try { socket.send(JSON.stringify(message)); } catch { fail('send'); }
  };
  // The text a piece of audio says: its alignment, else all that was sent and not yet claimed.
  const dropUtterance = (uid) => {
    cancelled.add(uid);
    sent.delete(uid);
    claimed.delete(uid);
    if (current?.uid === uid) current = null;
  };
  const textFor = (id, alignment) => {
    const all = sent.get(id) || '';
    const from = claimed.get(id) || 0;
    const chars = Array.isArray(alignment?.chars) ? alignment.chars.slice(0, MAX_ALIGNED_CHARS) : null;
    if (chars && chars.every((c) => typeof c === 'string')) {
      const said = chars.join('').slice(0, MAX_ALIGNED_CHARS);
      claimed.set(id, Math.min(all.length, from + said.length));
      return said;
    }
    claimed.set(id, all.length);
    return all.slice(from);
  };

  // The stream closed idle: nothing of it is in flight; the next message reconnects.
  const quietClose = () => {
    socket = null;
    open = false;
    connecting = false;
    idle = false;
    // Nothing of the old stream comes back: its replies are done with.
    current = null;
    sent.clear();
    claimed.clear();
    clearTimeout(connectTimer);
    clearTimeout(audioTimer);
    audioTimer = null;
    log({ event: 'relay_idle' });
  };
  const onMessage = (data) => {
    if (failed || closed || typeof data !== 'string' || data.length > MAX_AUDIO_B64 + 4_096) return;
    let message;
    try { message = JSON.parse(data); } catch { return; }
    if (!message || typeof message !== 'object' || typeof message.type !== 'string') return;
    const id = message.utterance;
    if (message.type === 'error') {
      const code = typeof message.code === 'string' ? message.code : '';
      if (code === IDLE_ERROR) { idle = true; return; }
      // About one reply only: that reply is dropped, the call goes on.
      if (typeof id === 'string' && id) { dropUtterance(id); return; }
      if (UTTERANCE_ERRORS.has(code)) {
        if (current) { cancelledKeys.add(current.key); dropUtterance(current.uid); }
        return;
      }
      fail(code || 'relay_error');
      return;
    }
    if (typeof id !== 'string' || cancelled.has(id) || !sent.has(id)) return;
    if (message.type === 'audio') {
      clearTimeout(audioTimer);
      audioTimer = null;
      if (typeof message.audio !== 'string') return;
      player.push(decodePcm16(message.audio), textFor(id, message.alignment));
    } else if (message.type === 'done') {
      clearTimeout(audioTimer);
      audioTimer = null;
      const rest = textFor(id, null);
      if (rest) player.push(new Float32Array(0), rest);
      player.end();
      // Done: nothing of it is left to cancel.
      sent.delete(id);
      claimed.delete(id);
      if (current?.uid === id) current = null;
    }
  };
  async function connect() {
    if (failed || closed || connecting || socket) return;
    if (!url || !WebSocketImpl || !context) {
      fail(url ? 'unsupported' : 'no_url');
      return;
    }
    connecting = true;
    let ticket;
    try {
      ticket = await mintTicket(relay.ticketUrl, relay.voice);
    } catch (err) {
      connecting = false;
      fail('ticket', Number.isInteger(err?.status) ? err.status : null);
      return;
    }
    if (failed || closed) return;
    let opened;
    try {
      opened = new WebSocketImpl(`${url}?ticket=${encodeURIComponent(ticket)}`);
    } catch {
      connecting = false;
      fail('connect');
      return;
    }
    socket = opened;
    connectTimer = setTimeout(() => fail('connect_timeout'), CONNECT_MS);
    opened.addEventListener('open', () => {
      if (failed || closed || socket !== opened) return;
      clearTimeout(connectTimer);
      connecting = false;
      open = true;
      opened.send(JSON.stringify({
        type: 'start',
        voice: relay.voice,
        ...(relay.model ? { model: relay.model } : {}),
        output_format: OUTPUT_FORMAT,
      }));
      outbox.splice(0).forEach(send);
    });
    opened.addEventListener('message', ({ data }) => { if (socket === opened) onMessage(data); });
    opened.addEventListener('error', () => { if (socket === opened && !idle) fail('socket_error'); });
    // 4000 + an HTTP status: the relay refused (4401 sign-in, 4402 funds, 4403 not allowed, 4429 busy).
    // A clean close, or one after `idle_timeout`, is the stream going idle: reconnect later.
    opened.addEventListener('close', (event) => {
      if (closed || socket !== opened) return;
      const code = Number(event?.code);
      if (idle || code === 1000) { quietClose(); return; }
      const status = code >= 4000 && code < 5000 ? code - 4000 : null;
      fail(status ? `refused_${status}` : 'closed', status);
    });
  }
  // Connected at once, so the first reply doesn't wait; told of a failure once the caller holds the relay.
  queueMicrotask(() => { void connect(); });

  return {
    analyser: player.analyser,
    get failed() { return failed; },
    get playing() { return player.playing; },
    /** A piece of reply `key`'s text. False when the relay can't take it. */
    text(key, delta) {
      if (failed || closed) return false;
      if (!delta || cancelledKeys.has(key)) return true;
      // A new reply, or more of one already flushed: a new utterance. The one before is complete.
      if (!current || current.key !== key || current.flushed) {
        if (current && !current.flushed) send({ type: 'flush', utterance: current.uid });
        made += 1;
        current = { key, uid: `u${made}`, flushed: false };
      }
      const { uid } = current;
      sent.set(uid, `${sent.get(uid) || ''}${delta}`);
      send({ type: 'text', utterance: uid, text: delta });
      if (!audioTimer) audioTimer = setTimeout(() => { audioTimer = null; fail('no_audio'); }, FIRST_AUDIO_MS);
      return true;
    },
    /** Reply `key` is complete: the relay speaks what is left, then says done. */
    flush(key) {
      if (!current || current.key !== key || current.flushed) return;
      current.flushed = true;
      send({ type: 'flush', utterance: current.uid });
    },
    /** The person spoke over it: every reply stops now, here and in the relay (which sends no done). */
    cancel() {
      clearTimeout(audioTimer);
      audioTimer = null;
      if (current) cancelledKeys.add(current.key);
      // Every utterance the relay may still speak: the open one, and any flushed whose done hasn't come.
      // One whose done came is complete there (`sent` no longer holds it): nothing to cancel.
      const live = new Set(sent.keys());
      if (current && !current.flushed) live.add(current.uid);
      live.forEach((uid) => { send({ type: 'cancel', utterance: uid }); cancelled.add(uid); });
      current = null;
      sent.clear();
      claimed.clear();
      player.cancel();
    },
    setMuted(muted) { player.setMuted(muted); },
    close() {
      closed = true;
      clearTimeout(connectTimer);
      clearTimeout(audioTimer);
      player.close();
      try { socket?.close(); } catch { /* closed */ }
    },
  };
}
