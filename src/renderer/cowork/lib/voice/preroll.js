// Pre-roll (ENG-5748): what the person says while the call connects is not
// lost. The microphone opens at the press, while the session is made; from
// then its audio goes into a local queue (at most PREROLL_MAX_S). The
// outgoing track is this queue's output, silent until the call is live.
// Live, the queue plays out first, so the request said during "Connecting"
// reaches the session, then the live microphone follows it.
//
// Why this way: the call is WebRTC to GPT-Live through MindsHub, and its data
// channel speaks MindsHub's session.* events, with no event for adding
// recorded audio; MindsHub's POST /voice/session takes only the SDP. Playing
// the queue into the outgoing track needs neither: the session hears it as
// the person speaking. The cost is delay, the queue's length, so:
// - a queue with no speech in it (the energy gate) is dropped at once;
// - silence before the speech is cut, all but LEAD_MS;
// - while behind, silent blocks are skipped, so the next pause catches up;
// - once caught up, the outgoing track goes back to the microphone itself,
//   and the queue stops (onCaughtUp).

export const PREROLL_MAX_S = 8;
// A block's loudness (RMS) above this counts as speech.
export const SPEECH_RMS = 0.012;
// At least this much loud audio, in all, for the queue to hold speech.
export const SPEECH_MS = 150;
// Kept before the first loud block, so a word's start isn't cut.
export const LEAD_MS = 250;
// Past this long live without catching up, the microphone takes over anyway.
export const CATCH_UP_GIVE_UP_MS = 15_000;

const rms = (block) => {
  let sum = 0;
  for (let i = 0; i < block.length; i += 1) sum += block[i] * block[i];
  return block.length ? Math.sqrt(sum / block.length) : 0;
};

/**
 * The queue, pure: `push(block)` each block from the microphone; `goLive()`
 * once the session is live (it keeps the queue only if it holds speech, and
 * says how much); `pull(n)` n samples to send (silence before live).
 */
export class PrerollQueue {
  constructor({ sampleRate, maxSeconds = PREROLL_MAX_S, gate = SPEECH_RMS, speechMs = SPEECH_MS, leadMs = LEAD_MS }) {
    this.rate = sampleRate;
    this.max = Math.round(maxSeconds * sampleRate);
    this.gate = gate;
    this.speech = Math.round((speechMs / 1000) * sampleRate);
    this.lead = Math.round((leadMs / 1000) * sampleRate);
    this.blocks = [];
    this.size = 0;
    this.offset = 0; // samples of blocks[0] already sent
    this.live = false;
    // What goLive kept plays whole (its lead and pauses included); skipping starts after it.
    this.kept = 0;
  }

  /** Samples waiting to be sent. */
  get backlog() { return this.size - this.offset; }

  push(input) {
    const samples = Float32Array.from(input);
    this.blocks.push({ samples, loud: rms(samples) > this.gate });
    this.size += samples.length;
    // At most `max` samples: the oldest go.
    while (this.size - this.offset > this.max && this.blocks.length > 1) this.drop();
  }

  drop() {
    const [first] = this.blocks.splice(0, 1);
    this.size -= first.samples.length;
    this.offset = 0;
  }

  /** The call is live: keep the queue if it holds speech (its leading silence cut), else drop it. Returns the ms kept. */
  goLive() {
    this.live = true;
    const loud = this.blocks.reduce((n, b) => n + (b.loud ? b.samples.length : 0), 0);
    if (loud < this.speech) {
      // Silence (or a cough): nothing to wait for.
      this.blocks = [];
      this.size = 0;
      this.offset = 0;
      return 0;
    }
    const first = this.blocks.findIndex((b) => b.loud);
    let before = 0;
    for (let i = 0; i < first; i += 1) before += this.blocks[i].samples.length;
    while (before > this.lead && this.blocks.length && !this.blocks[0].loud) {
      const n = this.blocks[0].samples.length;
      if (before - n < this.lead) break;
      this.drop();
      before -= n;
    }
    this.kept = this.backlog;
    return Math.round((this.backlog / this.rate) * 1000);
  }

  /** The next `n` samples to send: silence before live; live, the queue, skipping silent blocks while behind. */
  pull(n) {
    const out = new Float32Array(n);
    if (!this.live) return out;
    // Behind by more than this pull, past what was kept: a silent block can go.
    while (this.kept <= 0 && this.blocks.length > 1 && this.backlog > n && !this.blocks[0].loud && this.offset === 0) this.drop();
    let written = 0;
    while (written < n && this.blocks.length) {
      const { samples } = this.blocks[0];
      const take = Math.min(n - written, samples.length - this.offset);
      out.set(samples.subarray(this.offset, this.offset + take), written);
      written += take;
      this.offset += take;
      if (this.offset >= samples.length) this.drop();
    }
    this.kept -= written;
    return out;
  }
}

/**
 * Starts the pre-roll on `context` (an AudioContext) for `microphone` (a
 * MediaStream): returns `{ track, goLive, stop }` (the outgoing track, the
 * call is live: returns the ms of speech kept, stop it all), or null where
 * Web Audio can't (no context, not running, no ScriptProcessor): the
 * microphone's own track goes out then, as before. `onCaughtUp()` runs once
 * live with the queue empty, or after CATCH_UP_GIVE_UP_MS.
 */
export function startPreroll(context, microphone, { onCaughtUp, setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
  if (!context || context.state !== 'running' || typeof context.createScriptProcessor !== 'function'
    || typeof context.createMediaStreamDestination !== 'function') return null;
  try {
    const source = context.createMediaStreamSource(microphone);
    const node = context.createScriptProcessor(2048, 1, 1);
    const out = context.createMediaStreamDestination();
    const queue = new PrerollQueue({ sampleRate: context.sampleRate });
    let done = false;
    let giveUp = null;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimer(giveUp);
      onCaughtUp?.();
    };
    node.onaudioprocess = (event) => {
      queue.push(event.inputBuffer.getChannelData(0));
      event.outputBuffer.getChannelData(0).set(queue.pull(event.outputBuffer.length));
      if (queue.live && queue.backlog === 0) finish();
    };
    source.connect(node);
    node.connect(out);
    const [track] = out.stream.getAudioTracks();
    if (!track) return null;
    return {
      track,
      goLive() {
        const kept = queue.goLive();
        giveUp = setTimer(finish, CATCH_UP_GIVE_UP_MS);
        return kept;
      },
      stop() {
        done = true;
        clearTimer(giveUp);
        node.onaudioprocess = null;
        try { source.disconnect(); node.disconnect(); } catch { /* already */ }
        track.stop();
      },
    };
  } catch {
    return null;
  }
}
