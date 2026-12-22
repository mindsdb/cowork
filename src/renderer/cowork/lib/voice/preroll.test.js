import { describe, expect, it, vi } from 'vitest';
import { CATCH_UP_GIVE_UP_MS, PrerollQueue, startPreroll } from './preroll';

const RATE = 1000; // 1 sample a ms, to read the numbers easily
const block = (n, level) => new Float32Array(n).fill(level);
const LOUD = 0.25; // exact in a Float32Array

describe('the pre-roll queue', () => {
  it('sends silence until the call is live, then what was said, its leading silence cut to the lead', () => {
    const q = new PrerollQueue({ sampleRate: RATE, leadMs: 100 });
    for (let i = 0; i < 10; i += 1) q.push(block(100, 0)); // 1 s of silence
    q.push(block(100, LOUD));
    q.push(block(100, LOUD));
    expect(q.pull(50).every((v) => v === 0)).toBe(true);
    // 100 ms of lead, then the 200 ms said.
    expect(q.goLive()).toBe(300);
    expect(q.pull(100).every((v) => v === 0)).toBe(true);
    expect(q.pull(200).every((v) => v === LOUD)).toBe(true);
    expect(q.backlog).toBe(0);
  });

  it('drops a queue with no speech in it, so the call starts with no delay', () => {
    const q = new PrerollQueue({ sampleRate: RATE });
    for (let i = 0; i < 20; i += 1) q.push(block(100, 0.001));
    q.push(block(100, LOUD)); // a click: shorter than SPEECH_MS
    expect(q.goLive()).toBe(0);
    expect(q.backlog).toBe(0);
    // Live with nothing queued: what comes in goes out at once.
    q.push(block(100, LOUD));
    expect(q.pull(100).every((v) => v === LOUD)).toBe(true);
  });

  it('keeps at most the last maxSeconds', () => {
    const q = new PrerollQueue({ sampleRate: RATE, maxSeconds: 1 });
    for (let i = 0; i < 30; i += 1) q.push(block(100, LOUD));
    expect(q.backlog).toBeLessThanOrEqual(1000);
  });

  it('catches up by skipping silence while behind, never speech', () => {
    const q = new PrerollQueue({ sampleRate: RATE, leadMs: 0 });
    q.push(block(300, LOUD));
    q.goLive();
    // Live: a pause and more speech come in while the queue still plays.
    q.push(block(100, 0));
    q.push(block(100, 0));
    q.push(block(100, LOUD));
    const sent = [...q.pull(300), ...q.pull(100), ...q.pull(100)];
    // The first 300 said, then the pause skipped, then the rest said.
    expect(sent.slice(0, 300).every((v) => v === LOUD)).toBe(true);
    expect(sent.slice(300, 400).every((v) => v === LOUD)).toBe(true);
    expect(q.backlog).toBe(0);
  });
});

function fakeContext({ state = 'running' } = {}) {
  const outTrack = { stop: vi.fn() };
  const node = { connect: vi.fn(), disconnect: vi.fn(), onaudioprocess: null };
  return {
    state,
    sampleRate: RATE,
    node,
    outTrack,
    createMediaStreamSource: vi.fn(() => ({ connect: vi.fn(), disconnect: vi.fn() })),
    createScriptProcessor: vi.fn(() => node),
    createMediaStreamDestination: vi.fn(() => ({ stream: { getAudioTracks: () => [outTrack] } })),
  };
}
const tick = (node, input) => {
  const output = new Float32Array(input.length);
  node.onaudioprocess({ inputBuffer: { getChannelData: () => input }, outputBuffer: { length: input.length, getChannelData: () => output } });
  return output;
};

describe('the pre-roll on Web Audio', () => {
  it('sends its own track, plays the speech once live, and hands back to the microphone when caught up', () => {
    const context = fakeContext();
    const onCaughtUp = vi.fn();
    const preroll = startPreroll(context, {}, { onCaughtUp });
    expect(preroll.track).toBe(context.outTrack);
    expect(tick(context.node, block(200, LOUD)).every((v) => v === 0)).toBe(true);
    expect(preroll.goLive()).toBeGreaterThan(0);
    expect(tick(context.node, block(200, 0)).every((v) => v === LOUD)).toBe(true);
    tick(context.node, block(200, 0));
    expect(onCaughtUp).toHaveBeenCalledTimes(1);
    preroll.stop();
    expect(context.outTrack.stop).toHaveBeenCalled();
    expect(context.node.onaudioprocess).toBeNull();
  });

  it('gives up waiting to catch up after a while', () => {
    const timers = [];
    const onCaughtUp = vi.fn();
    const preroll = startPreroll(fakeContext(), {}, { onCaughtUp, setTimer: (fn, ms) => { timers.push([fn, ms]); return 1; }, clearTimer: () => {} });
    preroll.goLive();
    expect(timers[0][1]).toBe(CATCH_UP_GIVE_UP_MS);
    timers[0][0]();
    expect(onCaughtUp).toHaveBeenCalledTimes(1);
  });

  it('is not used where Web Audio cannot: the microphone goes out as before', () => {
    expect(startPreroll(null, {})).toBeNull();
    expect(startPreroll(fakeContext({ state: 'suspended' }), {})).toBeNull();
    expect(startPreroll({ ...fakeContext(), createScriptProcessor: undefined }, {})).toBeNull();
    expect(startPreroll({ ...fakeContext(), createMediaStreamSource: () => { throw new Error('x'); } }, {})).toBeNull();
  });
});
