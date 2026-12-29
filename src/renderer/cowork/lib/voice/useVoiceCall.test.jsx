// The voice call's flow with WebRTC stood in for: the offer goes to the server,
// GPT-Live's answer comes back, the task's context and a greeting go out once
// the session starts, and each client delegation sends what the person said
// to Anton and returns the answer to be said.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

vi.mock('../../api', () => ({ startVoiceSession: vi.fn(), voiceSessionHeaders: vi.fn(async () => ({ 'X-Hub': 'Bearer t' })) }));
const allowSleep = vi.hoisted(() => vi.fn());
const keepScreenAwake = vi.hoisted(() => vi.fn());
vi.mock('../../../platform/host', () => ({ host: { keepScreenAwake } }));

import { startVoiceSession } from '../../api';
import { START_WAIT_MS } from './speechArbiter';
import {
  ABANDONED_CONNECT_MS, BARGE_CONFIRM_MS, BARGE_HOLD_MS, BARGE_LEVEL, createBargeIn, ANALYZE_MAX_MS, CUT_OFF_CLOSE_MS, AWAY_MS, PLAIN_AWAY_MS, FOLD_MS, IDLE_MS, LINGER_MS, MAX_SPOKEN_CHARS, STOP_SETTLE_MS, callTiming, keepsScreenOn, levelOf, useVoiceCall, voiceCallRunning, voiceStartFailure, REPEAT_MS, requestFor, freshPending, claimsScreenAction, bareAcknowledgement, ACK_WAIT_MS, undelegatedRequest, asksSomething, SCREEN_CLAIM_RULE, danglingEnd, continuesRequest, WATCHDOG_MS, DANGLING_WAIT_MS, TURN_END_MS,
  HOLD_CONTEXT_MS, INJECTION_INCOMPLETE, REINJECT_WAIT_MS, injectionToRetry, trimInjection,
} from './useVoiceCall';

class FakeChannel {
  constructor() {
    this.readyState = 'open';
    this.sent = [];
    this.listeners = {};
  }
  addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
  send(data) { this.sent.push(JSON.parse(data)); }
  close() { this.readyState = 'closed'; }
  emit(event) { (this.listeners.message || []).forEach((fn) => fn({ data: JSON.stringify(event) })); }
  open() { this.readyState = 'open'; (this.listeners.open || []).forEach((fn) => fn()); }
}

let peer;
class FakePeer {
  constructor() {
    peer = this;
    this.iceGatheringState = 'complete';
    this.tracks = [];
    this.remote = null;
    this.closed = false;
  }
  addEventListener() {}
  removeEventListener() {}
  addTrack(track) { this.tracks.push(track); }
  // The audio sender the offer carries; the microphone's track joins it when it opens.
  addTransceiver(_kind, { direction } = {}) {
    this.direction = direction;
    return { sender: { replaceTrack: async (t) => { this.tracks.push(t); } } };
  }
  createDataChannel(label) { this.label = label; this.channel = new FakeChannel(); return this.channel; }
  async createOffer() { return { type: 'offer', sdp: 'offer-sdp' }; }
  async setLocalDescription(d) { this.localDescription = d; }
  async setRemoteDescription(d) { this.remote = d; }
  close() { this.closed = true; }
}

const track = { enabled: true, stop: vi.fn() };

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  globalThis.RTCPeerConnection = FakePeer;
  globalThis.MediaStream = class {};
  Object.defineProperty(globalThis.navigator, 'mediaDevices', {
    configurable: true,
    value: { getUserMedia: vi.fn(async () => ({ getAudioTracks: () => [track], getTracks: () => [track] })) },
  });
  vi.spyOn(globalThis.HTMLMediaElement.prototype, 'play').mockResolvedValue();
  startVoiceSession.mockReset();
  startVoiceSession.mockResolvedValue({ session: { id: 'live_1' }, transport: { type: 'webrtc', sdp: 'answer-sdp' } });
  track.enabled = true;
  track.stop.mockClear();
  allowSleep.mockReset();
  keepScreenAwake.mockReset().mockReturnValue(allowSleep);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

// A desktop with a computer host (screenWork) unless a test says otherwise: the call's screen rules apply.
async function started(options) {
  const hook = renderHook(() => useVoiceCall({ screenWork: () => true, ...options }));
  await act(() => hook.result.current.start());
  return hook;
}

describe('a voice call', () => {
  it('sends the offer through the server, applies the answer, and greets with the task context', async () => {
    const { result } = await started({ onAsk: vi.fn(), context: () => 'The user is in a task called "Q3 sales".' });

    expect(peer.label).toBe('oai-events');
    // The session's headers come ready; the microphone opens beside it and joins the offer's audio sender.
    expect(startVoiceSession).toHaveBeenCalledWith('offer-sdp', null, undefined, { 'X-Hub': 'Bearer t' });
    expect(peer.direction).toBe('sendrecv');
    expect(peer.tracks).toEqual([track]);
    expect(peer.remote).toEqual({ type: 'answer', sdp: 'answer-sdp' });
    expect(result.current.phase).toBe('starting');

    act(() => peer.channel.emit({ type: 'session.started', session: { id: 'live_1' } }));

    expect(result.current.phase).toBe('live');
    // In a task it opens silent: the task's context only, no greeting.
    expect(peer.channel.sent).toEqual([
      expect.objectContaining({ type: 'session.thinking.append', delegation_id: null, content: expect.stringMatching(/^The user is in a task called "Q3 sales"\.\n\nSpeak English in this call/) }),
    ]);
  });

  it('says a short hi on a blank task', async () => {
    await started({ onAsk: vi.fn(), context: () => '' });
    act(() => peer.channel.emit({ type: 'session.started' }));
    const [greet] = peer.channel.sent;
    expect(greet).toMatchObject({ type: 'session.instructions.append', delegation_id: null });
    expect(greet.content).toMatch(/short hi/);
    // ENG-5836: the call's language is named, never "the person's language".
    expect(greet.content).toMatch(/Speak English in this call/);
  });

  it("starts knowing what the computer did on earlier calls, and still says hi (ENG-5770 owner retest)", async () => {
    await started({ onAsk: vi.fn(), context: () => '', recap: () => 'What you did on this computer for the user on a past call: "fill the form" in Google Chrome (done).' });
    act(() => peer.channel.emit({ type: 'session.started' }));
    expect(peer.channel.sent[0]).toMatchObject({ type: 'session.thinking.append', content: expect.stringContaining('What you did on this computer') });
    expect(peer.channel.sent[1]).toMatchObject({ type: 'session.instructions.append' });
    expect(peer.channel.sent[1].content).toMatch(/short hi/);
  });

  it('starts in the voice asked for, and a switch hangs up at once and starts again in the new one', async () => {
    const hook = renderHook(() => useVoiceCall({ onAsk: vi.fn(), context: () => '' }));
    await act(() => hook.result.current.start({ voice: 'willow' }));
    expect(startVoiceSession).toHaveBeenLastCalledWith('offer-sdp', 'willow', undefined, { 'X-Hub': 'Bearer t' });
    const first = peer;
    act(() => first.channel.emit({ type: 'session.started' }));

    await act(async () => { hook.result.current.switchVoice('cedar'); await vi.advanceTimersByTimeAsync(0); });
    expect(first.channel.sent.at(-1)).toEqual({ type: 'session.close' });
    expect(first.closed).toBe(true);
    expect(peer).not.toBe(first);
    expect(startVoiceSession).toHaveBeenLastCalledWith('offer-sdp', 'cedar', undefined, { 'X-Hub': 'Bearer t' });

    act(() => peer.channel.emit({ type: 'session.started' }));
    expect(peer.channel.sent.at(-1).content).toMatch(/new voice/);
    expect(hook.result.current.voice).toBe('cedar');
  });

  it('signs off: the microphone goes off, Anton says goodbye, the card folds and the call ends', async () => {
    const { result } = await started({ onAsk: vi.fn(), context: () => '' });
    act(() => peer.channel.emit({ type: 'session.started' }));

    let done;
    act(() => { done = result.current.signOff(); });
    expect(track.enabled).toBe(false);
    expect(peer.channel.sent.at(-1).content).toMatch(/whenever you need me next/);
    act(() => peer.channel.emit({ type: 'session.output_transcript.delta', delta: 'Got it, ping me anytime.' }));
    await act(async () => { await vi.advanceTimersByTimeAsync(1800); });
    expect(result.current.closing).toBe(true);
    await act(async () => { await vi.advanceTimersByTimeAsync(400); await done; });
    expect(peer.channel.sent.at(-1)).toEqual({ type: 'session.close' });
  });

  it('previews a voice with no microphone, and hangs up after its line', async () => {
    peer = null;
    const hook = renderHook(() => useVoiceCall({ onAsk: vi.fn(), context: () => 'ignored' }));
    peer = null;
    const addTransceiver = vi.fn();
    globalThis.RTCPeerConnection = class extends FakePeer { addTransceiver(...a) { addTransceiver(...a); } };
    await act(async () => { hook.result.current.preview('vesper'); await vi.advanceTimersByTimeAsync(0); });
    expect(navigator.mediaDevices.getUserMedia).not.toHaveBeenCalled();
    expect(addTransceiver).toHaveBeenCalledWith('audio', { direction: 'recvonly' });
    expect(hook.result.current.previewing).toBe(true);

    act(() => peer.channel.emit({ type: 'session.started' }));
    expect(peer.channel.sent.map((e) => e.type)).toEqual(['session.instructions.append']);
    act(() => peer.channel.emit({ type: 'session.output_transcript.delta', delta: 'Hi, this is how I sound.' }));
    await act(async () => { await vi.advanceTimersByTimeAsync(2400); });
    expect(peer.channel.sent.at(-1)).toEqual({ type: 'session.close' });
  });

  it('hands what the person said to Anton and returns the answer, without phone numbers', async () => {
    const onAsk = vi.fn(async () => 'Booked the Hilton. Their desk is 415-555-0134.');
    const { result } = await started({ onAsk, context: () => '' });
    act(() => {
      peer.channel.emit({ type: 'session.started' });
      peer.channel.emit({ type: 'session.output_transcript.delta', delta: 'Hi.' });
      peer.channel.emit({ type: 'session.input_transcript.delta', delta: 'Book a hotel ' });
      peer.channel.emit({ type: 'session.input_transcript.delta', delta: 'in SF for Friday.' });
      peer.channel.emit({ type: 'session.delegation.created', delegation: { id: 'item_1', target: 'client' } });
    });

    await act(async () => { await vi.advanceTimersByTimeAsync(800); });
    await waitFor(() => expect(peer.channel.sent.some((e) => e.delegation_id === 'item_1')).toBe(true));

    expect(onAsk).toHaveBeenCalledWith('Book a hotel in SF for Friday.', expect.objectContaining({ filler: expect.any(String), say: expect.any(Function) }));
    const result_ = peer.channel.sent.find((e) => e.delegation_id === 'item_1');
    expect(result_).toMatchObject({ type: 'session.commentary.append', content: 'Booked the Hilton. Their desk is [phone number].' });
    expect(result.current.working).toBe(false);
    expect(result.current.captions.user).toBe('Book a hotel in SF for Friday.');
  });

  // The owner's 22:40 call (made-up names): the request came in three pieces while "Slack's up." was said; nothing was
  // handed over, and the voice said "I'm showing the Acme daily stats channel". Unbacked: corrected, and handed over.
  it('replay 22:40: a line that claims a screen action no result backs is corrected, and the pieces are handed over joined', async () => {
    const onAsk = vi.fn().mockResolvedValueOnce("Slack's up.").mockResolvedValueOnce('acme-daily-stats is open.');
    await started({ onAsk, context: () => '' });
    act(() => {
      peer.channel.emit({ type: 'session.started' });
      peer.channel.emit({ type: 'session.input_transcript.delta', delta: 'Hey, can you go to Slack' });
      peer.channel.emit({ type: 'session.delegation.created', delegation: { id: 'item_s', target: 'client' } });
    });
    await act(async () => { await vi.advanceTimersByTimeAsync(800); });
    expect(onAsk).toHaveBeenCalledTimes(1);
    act(() => {
      peer.channel.emit({ type: 'session.input_transcript.delta', delta: 'In Slack, find the channel ' });
      peer.channel.emit({ type: 'session.input_transcript.delta', delta: 'Acme daily ' });
      peer.channel.emit({ type: 'session.output_transcript.delta', delta: 'Slack is up. ' });
      peer.channel.emit({ type: 'session.input_transcript.delta', delta: 'stats' });
      peer.channel.emit({ type: 'session.output_transcript.delta', delta: "I'm showing the Acme daily stats channel." });
    });
    await act(async () => { await vi.advanceTimersByTimeAsync(8000); });
    expect(onAsk).toHaveBeenCalledTimes(2);
    expect(onAsk.mock.calls[1][0]).toBe('In Slack, find the channel Acme daily stats');
    expect(peer.channel.sent.some((e) => e.type === 'session.thinking.append' && /nothing on the screen was done yet/.test(e.content))).toBe(true);
    // The rule for the whole call went with the greeting.
    expect(JSON.stringify(peer.channel.sent)).toContain('Never say you did, are doing, or are showing anything on the screen');
    expect(SCREEN_CLAIM_RULE).toMatch(/pieces/);
  });
  // The owner's 02:36 call (made-up names): a look said "I see it: acmehub_daily_stats is in your sidebar", the person
  // said "Click that", and the voice said only "Sure." with nothing handed over for 30 s. Handed over from here.
  it('replay 02:36: a bare acknowledgement with no hand-over after it hands the request over', async () => {
    const onAsk = vi.fn().mockResolvedValueOnce('Yes, I see it: acmehub_daily_stats is in your sidebar.').mockResolvedValueOnce('acmehub_daily_stats is open.');
    await started({ onAsk, context: () => '' });
    act(() => {
      peer.channel.emit({ type: 'session.started' });
      peer.channel.emit({ type: 'session.input_transcript.delta', delta: 'Do you see AcmeHub Daily Stats?' });
      peer.channel.emit({ type: 'session.delegation.created', delegation: { id: 'item_l', target: 'client' } });
    });
    await act(async () => { await vi.advanceTimersByTimeAsync(800); });
    expect(onAsk).toHaveBeenCalledTimes(1);
    act(() => {
      peer.channel.emit({ type: 'session.output_transcript.delta', delta: 'Yes, I see it: acmehub_daily_stats is in your sidebar.' });
    });
    await act(async () => { await vi.advanceTimersByTimeAsync(4000); });
    act(() => {
      peer.channel.emit({ type: 'session.input_transcript.delta', delta: 'Click that' });
      peer.channel.emit({ type: 'session.output_transcript.delta', delta: 'Sure.' });
    });
    await act(async () => { await vi.advanceTimersByTimeAsync(ACK_WAIT_MS + 3000); });
    expect(onAsk).toHaveBeenCalledTimes(2);
    expect(onAsk.mock.calls[1][0]).toBe('Click that');
    // An acknowledgement isn't a claim: no correction is sent.
    expect(peer.channel.sent.some((e) => e.type === 'session.thinking.append' && /nothing on the screen was done yet/.test(e.content))).toBe(false);
  });
  it('words that hang on a word needing more are not a whole request; a piece that carries one on is no request of its own', () => {
    for (const t of ['Can you open the chat? Can you open the channel that', 'open the one called', 'the channel that says', 'go to the']) expect(danglingEnd(t), t).toBe(true);
    for (const t of ['Click that', 'Do that', 'Open Slack', 'Open the channel that says Acme Hub daily stats', 'Open the channel that.', '']) expect(danglingEnd(t), t).toBe(false);
    for (const t of ['says Acme Hub daily stats', 'called northwind-alerts', 'that says example-leads']) expect(continuesRequest(t), t).toBe(true);
    for (const t of ['Open Slack', 'Hello', 'Acme Hub daily stats']) expect(continuesRequest(t), t).toBe(false);
  });

  it('replay 05:24: a sentence split by a pause is one request, never handed over on "…the channel that"', async () => {
    const onAsk = vi.fn().mockResolvedValue('acmehub_daily_stats is open.');
    const logs = [];
    await started({ onAsk, context: () => '', onSpeechLog: (e) => logs.push(e) });
    act(() => {
      peer.channel.emit({ type: 'session.started' });
      peer.channel.emit({ type: 'session.input_transcript.delta', delta: 'Can you open the chat? Can you open the channel that' });
      peer.channel.emit({ type: 'session.output_transcript.delta', delta: 'Yeah.' });
    });
    // Past the old 2.5 s timer: the words hang on "that", so nothing goes over.
    await act(async () => { await vi.advanceTimersByTimeAsync(2_400); });
    expect(onAsk).not.toHaveBeenCalled();
    act(() => {
      peer.channel.emit({ type: 'session.input_transcript.delta', delta: ' says Acme Hub daily stats' });
      peer.channel.emit({ type: 'session.delegation.created', delegation: { id: 'item_d', target: 'client' } });
    });
    await act(async () => { await vi.advanceTimersByTimeAsync(DANGLING_WAIT_MS + 2_000); });
    expect(onAsk).toHaveBeenCalledTimes(1);
    expect(onAsk.mock.calls[0][0]).toMatch(/channel that says Acme Hub daily stats/);
    expect(logs.some((e) => e.event === 'delegation' && e.source === 'fragments')).toBe(false);
  });

  it('a late piece that carries on a request still being answered joins it: one request, and the first one\'s question is never asked', async () => {
    let first;
    const onAsk = vi.fn()
      .mockImplementationOnce(() => new Promise((r) => { first = r; }))
      .mockResolvedValueOnce('acmehub_daily_stats is open.');
    const logs = [];
    await started({ onAsk, context: () => '', onSpeechLog: (e) => logs.push(e) });
    act(() => {
      peer.channel.emit({ type: 'session.started' });
      peer.channel.emit({ type: 'session.input_transcript.delta', delta: 'Open the channel' });
      peer.channel.emit({ type: 'session.output_transcript.delta', delta: 'Sure.' });
    });
    await act(async () => { await vi.advanceTimersByTimeAsync(ACK_WAIT_MS + TURN_END_MS + 500); });
    expect(onAsk).toHaveBeenCalledTimes(1);
    act(() => {
      peer.channel.emit({ type: 'session.input_transcript.delta', delta: 'called Acme Hub daily stats' });
      peer.channel.emit({ type: 'session.delegation.created', delegation: { id: 'item_m', target: 'client' } });
    });
    await act(async () => { await vi.advanceTimersByTimeAsync(800); });
    expect(onAsk).toHaveBeenCalledTimes(2);
    expect(onAsk.mock.calls[1][0]).toBe('Open the channel called Acme Hub daily stats');
    expect(logs.some((e) => e.event === 'request_merged')).toBe(true);
    await act(async () => { first('Which channel would you like me to open?'); await vi.advanceTimersByTimeAsync(6_000); });
    expect(peer.channel.sent.some((e) => /Which channel would you like/.test(String(e.content || '')))).toBe(false);
  });

  it('without a computer host (the web; the review of #2127): no screen rule, no hand-over from here, the quick away as before', async () => {
    const onAsk = vi.fn().mockResolvedValue('Done.');
    const onAway = vi.fn();
    const logs = [];
    const { result } = await started({ onAsk, context: () => 'The user is in a task called "Q3 sales".', screenWork: () => false, busy: () => true, onAway, onSpeechLog: (e) => logs.push(e) });
    act(() => {
      peer.channel.emit({ type: 'session.started' });
      peer.channel.emit({ type: 'session.input_transcript.delta', delta: 'In Slack, find the channel Acme daily stats' });
      peer.channel.emit({ type: 'session.output_transcript.delta', delta: "I'm showing the Acme daily stats channel." });
    });
    await act(async () => { await vi.advanceTimersByTimeAsync(WATCHDOG_MS + DANGLING_WAIT_MS + 3_000); });
    expect(onAsk).not.toHaveBeenCalled();
    expect(logs.some((e) => e.event === 'watchdog' || e.event === 'delegation')).toBe(false);
    expect(JSON.stringify(peer.channel.sent)).not.toContain('Never say you did, are doing, or are showing anything on the screen');
    // Work handed to Anton and still running: the quick rule fades after PLAIN_AWAY_MS and calls back, as it always did.
    act(() => result.current.armAway());
    await act(async () => { await vi.advanceTimersByTimeAsync(PLAIN_AWAY_MS + 1_500); });
    expect(result.current.lingering).toBe(true);
    await act(async () => { await vi.advanceTimersByTimeAsync(LINGER_MS + 1_000); });
    expect(onAway).toHaveBeenCalledTimes(1);
  });

  it('replay 05:24: a turn nothing answers or hands over is handed over by the watchdog; the call never goes deaf', async () => {
    const onAsk = vi.fn().mockResolvedValue('acmehub_daily_stats is open.');
    const logs = [];
    await started({ onAsk, context: () => '', onSpeechLog: (e) => logs.push(e) });
    act(() => {
      peer.channel.emit({ type: 'session.started' });
      peer.channel.emit({ type: 'session.input_transcript.delta', delta: 'Can you click on Acme Hub daily stats' });
    });
    await act(async () => { await vi.advanceTimersByTimeAsync(WATCHDOG_MS - 500); });
    expect(onAsk).not.toHaveBeenCalled();
    await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
    expect(onAsk).toHaveBeenCalledTimes(1);
    expect(onAsk.mock.calls[0][0]).toBe('Can you click on Acme Hub daily stats');
    expect(logs.some((e) => e.event === 'watchdog')).toBe(true);
    expect(logs.some((e) => e.event === 'delegation' && e.source === 'watchdog')).toBe(true);
    // A plain "Hello" left unanswered goes over too.
    await act(async () => { await vi.advanceTimersByTimeAsync(3_000); });
    act(() => { peer.channel.emit({ type: 'session.input_transcript.delta', delta: 'Hello' }); });
    await act(async () => { await vi.advanceTimersByTimeAsync(WATCHDOG_MS + 500); });
    expect(onAsk).toHaveBeenCalledTimes(2);
  });

  it('the watchdog stays out of a turn the voice answered, or handed over itself', async () => {
    const onAsk = vi.fn().mockResolvedValue('Done.');
    const logs = [];
    await started({ onAsk, context: () => '', onSpeechLog: (e) => logs.push(e) });
    act(() => {
      peer.channel.emit({ type: 'session.started' });
      peer.channel.emit({ type: 'session.input_transcript.delta', delta: 'Thanks' });
      peer.channel.emit({ type: 'session.output_transcript.delta', delta: 'Anytime.' });
    });
    await act(async () => { await vi.advanceTimersByTimeAsync(WATCHDOG_MS + 1_000); });
    expect(onAsk).not.toHaveBeenCalled();
    act(() => {
      peer.channel.emit({ type: 'session.input_transcript.delta', delta: 'Open Slack' });
      peer.channel.emit({ type: 'session.delegation.created', delegation: { id: 'item_w', target: 'client' } });
    });
    await act(async () => { await vi.advanceTimersByTimeAsync(WATCHDOG_MS + 1_000); });
    expect(onAsk).toHaveBeenCalledTimes(1);
    expect(logs.some((e) => e.event === 'watchdog')).toBe(false);
  });

  it('a bare acknowledgement is only that', () => {
    for (const line of ['Sure.', 'Okay.', 'On it!', 'Okay, on it.', 'Yeah.', 'Mm.', 'Claro.', 'Got it.']) expect(bareAcknowledgement(line), line).toBe(true);
    for (const line of ['Sure, which channel?', "Okay, I'll open it.", 'Slack is up.', '']) expect(bareAcknowledgement(line), line).toBe(false);
  });
  it('what counts as a screen claim, and what is a request still owed', () => {
    for (const line of ["I'm showing the Acme daily stats channel.", "I've opened it.", 'Slack is up.', 'Opened #general.', 'I clicked Send.']) expect(claimsScreenAction(line), line).toBe(true);
    // The owner's terminal call: "Okay. Send it" got "Sent." with nothing run. A bare result word is a claim too.
    for (const line of ['Sent.', 'Done.', 'Okay, sent!', "It's sent.", 'Pressed.', 'I pressed Return.', "I've sent it."]) expect(claimsScreenAction(line), line).toBe(true);
    for (const line of ['Send it?', 'Done with that one?', 'I can send it.', 'Going to need the file name.', 'Should I refresh it?']) expect(claimsScreenAction(line), line).toBe(false);
    // An announcement of a step nothing ran is a claim too (smoke test 3: "Refreshing the … page" after a look).
    for (const line of ['Refreshing the page at example.org.', 'Sending that now.', 'Okay, reloading it.', 'Opening Slack.']) expect(claimsScreenAction(line), line).toBe(true);
    for (const line of ['Sure.', 'Which channel?', "Okay, I'll do that.", 'Sorry, I didn\'t catch that.']) expect(claimsScreenAction(line), line).toBe(false);
    const parts = [{ text: 'Hey, go to Slack', at: 1 }, { text: 'In Slack, find the channel ', at: 5 }, { text: 'Acme daily stats', at: 6 }];
    expect(undelegatedRequest(parts, 2)).toBe('In Slack, find the channel Acme daily stats');
    expect(undelegatedRequest([{ text: 'thanks, great', at: 5 }], 2)).toBe('');
    expect(undelegatedRequest(parts, 9)).toBe('');
  });
  // The owner's 04:35 call: "There you go", the person acknowledging, was handed over as a request ("go").
  it('only words that ask for something are a request; an acknowledgement or thanks never is, whatever verb it holds', () => {
    for (const text of ['There you go', 'There you go.', 'Here you go', 'Nice', 'Thank you so much', 'Great, thanks', "That's it", 'There it is', 'Yeah, you got it', 'Good to go', 'No, you didn\'t', 'I know.'])
      expect(asksSomething(text), text).toBe(false);
    for (const text of ['Can you scroll down just a little bit', 'Just go to Acme Hub daily stats, click on it', 'Look, there is a channel called acme stats. Just go to that one',
      'No, on the channel, can you scroll up on the conversation', 'Yeah, so once you go to Slack, can you open the channel', 'I want you to open the Acme Hub daily stats channel',
      'Okay, now, can you go to Chrome, and in Chrome open a new tab', 'Now go to mail.example.com', 'I know. Can you please click in that email', 'In Slack, find the channel Acme daily stats',
      'Click that', "Let's open the report", 'abre Slack', '¿Puedes buscar el canal?'])
      expect(asksSomething(text), text).toBe(true);
    expect(undelegatedRequest([{ text: 'There you go', at: 5 }], 2)).toBe('');
  });

  it('keeps an answer within what GPT-Live takes, and says when Anton fails', async () => {
    const onAsk = vi.fn()
      .mockResolvedValueOnce('x'.repeat(MAX_SPOKEN_CHARS + 500))
      .mockRejectedValueOnce(new Error('The task was stopped.'));
    await started({ onAsk, context: () => '' });
    act(() => {
      peer.channel.emit({ type: 'session.input_transcript.delta', delta: 'Summarize it.' });
      peer.channel.emit({ type: 'session.delegation.created', delegation: { id: 'item_2', target: 'client' } });
    });
    await act(async () => { await vi.advanceTimersByTimeAsync(800); });
    // GPT-Live says the first answer; the second waits for it to finish.
    act(() => peer.channel.emit({ type: 'session.output_transcript.delta', delta: 'Here is the summary.' }));
    act(() => {
      peer.channel.emit({ type: 'session.input_transcript.delta', delta: 'And email it.' });
      peer.channel.emit({ type: 'session.delegation.created', delegation: { id: 'item_3', target: 'client' } });
    });
    await act(async () => { await vi.advanceTimersByTimeAsync(800); });

    await waitFor(() => expect(peer.channel.sent.filter((e) => e.type === 'session.commentary.append')).toHaveLength(2));
    const [long, failed] = peer.channel.sent.filter((e) => e.type === 'session.commentary.append');
    expect(long.content.length).toBeLessThan(MAX_SPOKEN_CHARS + 60);
    expect(failed.content).toBe("Anton couldn't finish it: The task was stopped.");
  });

  // ENG-5836, the owner's 03:34 call (made-up names): the question's whole instruction was logged as said, its recall
  // failed (missing_required_parameter: no delegation_id), the recalled line played, and the question was never said.
  it('replay 05:25: a result GPT-Live never starts is sent once more, as plain instructions', async () => {
    const onAsk = vi.fn(async () => 'I clicked it, but nothing changed on screen.');
    const logged = [];
    await started({ onAsk, context: () => '', onSpeechLog: (e) => logged.push(e) });
    act(() => {
      peer.channel.emit({ type: 'session.started' });
      peer.channel.emit({ type: 'session.output_transcript.delta', delta: 'Hi.' });
      peer.channel.emit({ type: 'session.input_transcript.delta', delta: 'Click on Acme Hub daily stats.' });
      peer.channel.emit({ type: 'session.delegation.created', delegation: { id: 'item_r', target: 'client' } });
    });
    await act(async () => { await vi.advanceTimersByTimeAsync(800); });
    await waitFor(() => expect(peer.channel.sent.some((e) => e.delegation_id === 'item_r')).toBe(true));
    // Nothing plays: no response for it, ever.
    await act(async () => { await vi.advanceTimersByTimeAsync(START_WAIT_MS + 100); });
    expect(logged).toContainEqual(expect.objectContaining({ event: 'speech_retry', source: 'delegation-result' }));
    const again = peer.channel.sent.filter((e) => e.type === 'session.instructions.append').at(-1);
    expect(again).toMatchObject({ delegation_id: null });
    expect(again.content).toBe('Tell the person: I clicked it, but nothing changed on screen.');
  });
  it('a question in an answer: said is only its words; asked again plainly when something else played in its place', async () => {
    const QUESTION = "I couldn't get to Acme Hub daily stats in Slack. Do you mean acmehub daily stats or acmehub payments?";
    const onAsk = vi.fn(async () => `${QUESTION} Ask the person that, in their words, and wait.`);
    const logged = [];
    await started({ onAsk, context: () => '', onSpeechLog: (e) => logged.push(e) });
    act(() => {
      peer.channel.emit({ type: 'session.started' });
      peer.channel.emit({ type: 'session.output_transcript.delta', delta: 'Hi.' });
      peer.channel.emit({ type: 'session.input_transcript.delta', delta: 'Go to the Acme Hub daily stats channel.' });
      peer.channel.emit({ type: 'session.delegation.created', delegation: { id: 'item_q', target: 'client' } });
    });
    await act(async () => { await vi.advanceTimersByTimeAsync(800); });
    await waitFor(() => expect(peer.channel.sent.some((e) => e.delegation_id === 'item_q')).toBe(true));
    const submit = logged.find((e) => e.event === 'speech_submit' && e.source === 'delegation-result');
    expect(submit.said).toBe(QUESTION);
    // GPT-Live plays something else (the recalled heads-up) as its response.
    act(() => peer.channel.emit({ type: 'session.output_transcript.delta', delta: 'Rethinking that.' }));
    await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
    expect(logged).toContainEqual(expect.objectContaining({ event: 'speech_retry', why: 'not_said' }));
    const again = peer.channel.sent.filter((e) => e.type === 'session.instructions.append').at(-1);
    expect(again).toMatchObject({ delegation_id: null });
    expect(again.content).toBe(`Ask the person: ${QUESTION}`);
    expect(again.content).not.toMatch(/Ask the person that, in their words/);
  });

  // ENG-5836, the owner's 15:12 call: the operator's tool result came back whole, and the voice got its instruction.
  it('an answer carrying the operator\'s tell: the voice gets only the words, in said and in text', async () => {
    const onAsk = vi.fn(async () => "Slack's up. Say only that, in a few words, then wait for what they say next.");
    const logged = [];
    await started({ onAsk, context: () => '', onSpeechLog: (e) => logged.push(e) });
    act(() => {
      peer.channel.emit({ type: 'session.started' });
      peer.channel.emit({ type: 'session.output_transcript.delta', delta: 'Hi.' });
      peer.channel.emit({ type: 'session.input_transcript.delta', delta: 'Can you open Slack for me?' });
      peer.channel.emit({ type: 'session.delegation.created', delegation: { id: 'item_up', target: 'client' } });
    });
    await act(async () => { await vi.advanceTimersByTimeAsync(800); });
    await waitFor(() => expect(peer.channel.sent.some((e) => e.delegation_id === 'item_up')).toBe(true));
    const sent = peer.channel.sent.find((e) => e.delegation_id === 'item_up' && e.type === 'session.commentary.append');
    expect(sent.content).toBe("Slack's up.");
    const submit = logged.find((e) => e.event === 'speech_submit' && e.source === 'delegation-result');
    expect(submit).toMatchObject({ said: "Slack's up.", text: "Slack's up." });
  });

  it('every thinking.append it sends names its delegation (null for none): a recall without one failed (03:34)', () => {
    const source = readFileSync(join(__dirname, 'useVoiceCall.js'), 'utf8');
    const sends = source.match(/send\(\{ type: 'session\.thinking\.append'[^\n]*/g) || [];
    // Every context goes through inject() (and its retry), which names none.
    expect(sends.length).toBeGreaterThanOrEqual(2);
    for (const line of sends) expect(line).toMatch(/delegation_id:/);
    expect(source).not.toMatch(/event_id: eventId\('(context|recap|language|recall|unbacked)'\)/);
  });

  it("says nothing of an answer the person overtook (\"Slack… no, Chrome\"): only the latest is said (ENG-5770 overnight)", async () => {
    let first;
    const onAsk = vi.fn()
      .mockImplementationOnce(() => new Promise((r) => { first = r; }))
      .mockResolvedValueOnce('Chrome is in front.');
    await started({ onAsk, context: () => '' });
    act(() => {
      peer.channel.emit({ type: 'session.input_transcript.delta', delta: 'Go to Slack.' });
      peer.channel.emit({ type: 'session.delegation.created', delegation: { id: 'item_s', target: 'client' } });
    });
    await act(async () => { await vi.advanceTimersByTimeAsync(800); });
    act(() => {
      peer.channel.emit({ type: 'session.input_transcript.delta', delta: 'No, Chrome.' });
      peer.channel.emit({ type: 'session.delegation.created', delegation: { id: 'item_c', target: 'client' } });
    });
    await act(async () => { await vi.advanceTimersByTimeAsync(800); });
    // Nothing plays here: "Chrome is in front." is sent once more (as instructions) before the overtaken one closes.
    await act(async () => { first('Slack is open.'); await vi.advanceTimersByTimeAsync(2 * START_WAIT_MS + 1000); });
    await waitFor(() => expect(peer.channel.sent.filter((e) => e.type === 'session.commentary.append')).toHaveLength(2));
    const slack = peer.channel.sent.find((e) => e.delegation_id === 'item_s');
    const chrome = peer.channel.sent.find((e) => e.delegation_id === 'item_c');
    expect(slack.content).toBe('Say nothing.');
    expect(chrome.content).toBe('Chrome is in front.');
  });

  it("an answer is still said after a request that only asked what was done (the owner's 04:52 call: dropped behind \"Did you send it\")", async () => {
    let first;
    const onAsk = vi.fn()
      .mockImplementationOnce(() => new Promise((r) => { first = r; }))
      .mockResolvedValueOnce("Not yet, I'm still working on it.");
    await started({ onAsk, context: () => '' });
    act(() => {
      peer.channel.emit({ type: 'session.input_transcript.delta', delta: 'Yeah.' });
      peer.channel.emit({ type: 'session.delegation.created', delegation: { id: 'item_y', target: 'client' } });
    });
    await act(async () => { await vi.advanceTimersByTimeAsync(800); });
    act(() => {
      peer.channel.emit({ type: 'session.input_transcript.delta', delta: 'Did you send it?' });
      peer.channel.emit({ type: 'session.delegation.created', delegation: { id: 'item_d', target: 'client' } });
    });
    await act(async () => { await vi.advanceTimersByTimeAsync(800); });
    await act(async () => { first('Sent. The chat replied with three ideas.'); await vi.advanceTimersByTimeAsync(2 * START_WAIT_MS + 1000); });
    await waitFor(() => expect(peer.channel.sent.filter((e) => e.type === 'session.commentary.append')).toHaveLength(2));
    expect(peer.channel.sent.find((e) => e.delegation_id === 'item_y').content).toBe('Sent. The chat replied with three ideas.');
    expect(peer.channel.sent.find((e) => e.delegation_id === 'item_d').content).toBe("Not yet, I'm still working on it.");
  });

  it('drops an answer still waiting its turn once the person asks something else (ENG-5836 smoke: "Terminal\'s up." said 9 s late)', async () => {
    let second;
    const onAsk = vi.fn()
      .mockResolvedValueOnce("Terminal's up.")
      .mockImplementationOnce(() => new Promise((r) => { second = r; }));
    await started({ onAsk, context: () => '' });
    act(() => {
      peer.channel.emit({ type: 'session.input_transcript.delta', delta: 'Open Terminal.' });
      peer.channel.emit({ type: 'session.delegation.created', delegation: { id: 'item_t', target: 'client' } });
    });
    // The answer is ready while the person is already saying the next thing, so it waits.
    await act(async () => { await vi.advanceTimersByTimeAsync(650); });
    for (let i = 0; i < 10; i += 1) {
      act(() => peer.channel.emit({ type: 'session.input_transcript.delta', delta: 'And summarize ' }));
      await act(async () => { await vi.advanceTimersByTimeAsync(300); });
    }
    expect(peer.channel.sent.find((e) => e.delegation_id === 'item_t')).toBeUndefined();
    // The next request comes before it was said.
    act(() => {
      peer.channel.emit({ type: 'session.input_transcript.delta', delta: 'this tab.' });
      peer.channel.emit({ type: 'session.delegation.created', delegation: { id: 'item_w', target: 'client' } });
    });
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    const up = peer.channel.sent.find((e) => e.delegation_id === 'item_t');
    expect(up?.content ?? 'Say nothing.').toBe('Say nothing.');
    await act(async () => { second('Here is the summary.'); await vi.advanceTimersByTimeAsync(5000); });
  });

  it('an empty answer (a computer task started) is silent, never "Anton finished without a written answer" (live harness)', async () => {
    const onAsk = vi.fn().mockResolvedValueOnce('');
    await started({ onAsk, context: () => '' });
    act(() => {
      peer.channel.emit({ type: 'session.input_transcript.delta', delta: 'Fill the form.' });
      peer.channel.emit({ type: 'session.delegation.created', delegation: { id: 'item_e', target: 'client' } });
    });
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    await waitFor(() => expect(peer.channel.sent.find((e) => e.delegation_id === 'item_e')).toBeTruthy());
    expect(peer.channel.sent.find((e) => e.delegation_id === 'item_e').content).toBe('Say nothing.');
  });

  it('a repeated delegation of the same words overtakes nothing: the real answer is still said (review)', async () => {
    let first;
    const onAsk = vi.fn().mockImplementationOnce(() => new Promise((r) => { first = r; }));
    await started({ onAsk, context: () => '' });
    act(() => {
      peer.channel.emit({ type: 'session.input_transcript.delta', delta: 'Is Slack open?' });
      peer.channel.emit({ type: 'session.delegation.created', delegation: { id: 'item_a', target: 'client' } });
    });
    await act(async () => { await vi.advanceTimersByTimeAsync(800); });
    // GPT-Live hands the same words over again: a repeat, answered silently.
    act(() => peer.channel.emit({ type: 'session.delegation.created', delegation: { id: 'item_b', target: 'client' } }));
    await act(async () => { await vi.advanceTimersByTimeAsync(800); });
    await act(async () => { first('Yes, Slack is open.'); await vi.advanceTimersByTimeAsync(5000); });
    await waitFor(() => expect(peer.channel.sent.filter((e) => e.type === 'session.commentary.append')).toHaveLength(2));
    expect(peer.channel.sent.find((e) => e.delegation_id === 'item_b').content).toBe('Say nothing.');
    expect(peer.channel.sent.find((e) => e.delegation_id === 'item_a').content).toBe('Yes, Slack is open.');
  });

  it('hangs up with session.close and closes quietly once the session confirms', async () => {
    const { result } = await started({ onAsk: vi.fn(), context: () => '' });
    act(() => peer.channel.emit({ type: 'session.started' }));

    await act(() => result.current.end());
    expect(peer.channel.sent.at(-1)).toEqual({ type: 'session.close' });
    expect(result.current.phase).toBe('ending');

    act(() => peer.channel.emit({ type: 'session.closed', reason: 'client_requested', usage: { seconds: 30 } }));
    expect(result.current.phase).toBe('idle');
    expect(peer.closed).toBe(true);
    expect(track.stop).toHaveBeenCalled();
  });

  it('stops the microphone the moment the person hangs up, before the session confirms', async () => {
    track.stop.mockClear();
    const { result } = await started({ onAsk: vi.fn(), context: () => '' });
    act(() => peer.channel.emit({ type: 'session.started' }));
    await act(() => result.current.hangUp());
    expect(result.current.phase).toBe('ending');
    expect(peer.channel.sent.at(-1)).toEqual({ type: 'session.close' });
    expect(track.stop).toHaveBeenCalled();
    expect(result.current.micOn).toBe(false);
  });

  it('a microphone still opening when the person hangs up stops once it opens', async () => {
    track.stop.mockClear();
    let grant;
    navigator.mediaDevices.getUserMedia.mockImplementationOnce(() => new Promise((resolve) => { grant = resolve; }));
    let answer;
    startVoiceSession.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve; }));
    const { result } = renderHook(() => useVoiceCall({ onAsk: vi.fn(), context: () => '' }));
    let starting;
    act(() => { starting = result.current.start(); });
    await vi.waitFor(() => expect(answer).toBeTypeOf('function'));
    await act(() => result.current.hangUp());
    await act(async () => { grant({ getAudioTracks: () => [track], getTracks: () => [track] }); });
    await vi.waitFor(() => expect(track.stop).toHaveBeenCalled());
    await act(async () => { answer({ session: { id: 'live_1' }, transport: { type: 'webrtc', sdp: 'answer-sdp' } }); await starting; });
  });

  it('a session that fails stops the microphone, even one that opens after the failure', async () => {
    track.stop.mockClear();
    let grant;
    navigator.mediaDevices.getUserMedia.mockImplementationOnce(() => new Promise((resolve) => { grant = resolve; }));
    startVoiceSession.mockRejectedValueOnce(Object.assign(new Error('no credits'), { status: 402 }));
    const { result } = await started({ onAsk: vi.fn(), context: () => '' });
    expect(result.current.phase).toBe('ended');
    expect(track.stop).not.toHaveBeenCalled();
    await act(async () => { grant({ getAudioTracks: () => [track], getTracks: () => [track] }); });
    await vi.waitFor(() => expect(track.stop).toHaveBeenCalled());
  });

  it('says Listening only once the microphone has joined, even when the session starts first', async () => {
    let grant;
    navigator.mediaDevices.getUserMedia.mockImplementationOnce(() => new Promise((resolve) => { grant = resolve; }));
    const onTiming = vi.fn();
    const { result } = renderHook(() => useVoiceCall({ onAsk: vi.fn(), context: () => '', onTiming }));
    let starting;
    act(() => { starting = result.current.start(); });
    await vi.waitFor(() => expect(peer?.remote).toEqual({ type: 'answer', sdp: 'answer-sdp' }));
    act(() => peer.channel.emit({ type: 'session.started' }));
    expect(result.current.phase).toBe('starting');
    expect(onTiming).not.toHaveBeenCalled();
    await act(async () => { grant({ getAudioTracks: () => [track], getTracks: () => [track] }); await starting; });
    expect(result.current.phase).toBe('live');
    expect(onTiming).toHaveBeenCalledTimes(1);
  });

  it('cut off (ZDR turned on): the microphone stops and the card ends on the reason, and the line closes once confirmed', async () => {
    track.stop.mockClear();
    const { result } = await started({ onAsk: vi.fn(), context: () => '' });
    act(() => peer.channel.emit({ type: 'session.started' }));
    act(() => result.current.cutOff('Zero data retention is on.'));
    expect(peer.channel.sent.at(-1)).toEqual({ type: 'session.close' });
    expect(track.stop).toHaveBeenCalled();
    expect(result.current.phase).toBe('ended');
    expect(result.current.notice).toBe('Zero data retention is on.');
    expect(voiceCallRunning(result.current.phase)).toBe(false);
    // Still open, so the close reaches the session.
    expect(peer.closed).toBe(false);

    act(() => peer.channel.emit({ type: 'session.closed', reason: 'client_requested' }));
    expect(peer.closed).toBe(true);
    // The confirmation doesn't touch the card.
    expect(result.current.phase).toBe('ended');
    expect(result.current.notice).toBe('Zero data retention is on.');
  });

  it('cut off: closes the line anyway when the session never confirms', async () => {
    const { result } = await started({ onAsk: vi.fn(), context: () => '' });
    act(() => peer.channel.emit({ type: 'session.started' }));
    act(() => result.current.cutOff('Zero data retention is on.'));
    expect(peer.closed).toBe(false);
    await act(() => vi.advanceTimersByTimeAsync(CUT_OFF_CLOSE_MS + 10));
    expect(peer.closed).toBe(true);
  });

  it('a call that ends by itself stops the microphone only when the session has closed', async () => {
    track.stop.mockClear();
    const { result } = await started({ onAsk: vi.fn(), context: () => '' });
    act(() => peer.channel.emit({ type: 'session.started' }));
    await act(() => result.current.end());
    expect(result.current.phase).toBe('ending');
    expect(track.stop).not.toHaveBeenCalled();
    act(() => peer.channel.emit({ type: 'session.closed', reason: 'client_requested' }));
    expect(track.stop).toHaveBeenCalled();
  });

  it('asked to hang up, stops the microphone at once, says the goodbye, then hangs up', async () => {
    track.stop.mockClear();
    let hook;
    const onAsk = vi.fn(async () => {
      expect(hook.result.current.hangUpAfterAnswer()).toBe(true);
      return 'Bye for now.';
    });
    hook = await started({ onAsk, context: () => '' });
    act(() => {
      peer.channel.emit({ type: 'session.started' });
      peer.channel.emit({ type: 'session.output_transcript.delta', delta: 'Hi.' });
      // Not a plain goodbye (goodbye.js): the operator decides, and calls hang_up.
      peer.channel.emit({ type: 'session.input_transcript.delta', delta: "Let's wrap this call up for today." });
      peer.channel.emit({ type: 'session.delegation.created', delegation: { id: 'item_bye', target: 'client' } });
    });
    await act(async () => { await vi.advanceTimersByTimeAsync(1_500); });
    expect(track.stop).toHaveBeenCalled();
    expect(hook.result.current.micOn).toBe(false);
    expect(peer.channel.sent.at(-1)).toMatchObject({ type: 'session.commentary.append', content: 'Bye for now.' });
    act(() => peer.channel.emit({ type: 'session.output_transcript.delta', delta: 'Bye for now.' }));
    await act(async () => { await vi.advanceTimersByTimeAsync(2_500); });
    expect(peer.channel.sent.at(-1)).toEqual({ type: 'session.close' });
  });

  // ENG-4631: GPT-Live answers "you're dismissed" itself, as small talk, and
  // never hands it back, so the call kept listening.
  it('hangs up after Anton answers a goodbye himself, and only the goodbye', async () => {
    track.stop.mockClear();
    const onAsk = vi.fn();
    const hook = await started({ onAsk, context: () => '' });
    act(() => {
      peer.channel.emit({ type: 'session.started' });
      peer.channel.emit({ type: 'session.input_transcript.delta', delta: 'How are you?' });
      peer.channel.emit({ type: 'session.output_transcript.delta', delta: 'Great, thanks!' });
    });
    // Small talk keeps the call.
    expect(track.stop).not.toHaveBeenCalled();
    act(() => {
      peer.channel.emit({ type: 'session.input_transcript.delta', delta: "Okay, you're " });
      peer.channel.emit({ type: 'session.input_transcript.delta', delta: 'dismissed.' });
      peer.channel.emit({ type: 'session.output_transcript.delta', delta: 'Bye!' });
    });
    expect(track.stop).toHaveBeenCalled();
    expect(hook.result.current.micOn).toBe(false);
    await act(async () => { await vi.advanceTimersByTimeAsync(2_500); });
    expect(peer.channel.sent.at(-1)).toEqual({ type: 'session.close' });
    expect(onAsk).not.toHaveBeenCalled();
  });

  it('a goodbye handed back ends the call without asking the operator', async () => {
    track.stop.mockClear();
    const onAsk = vi.fn();
    const hook = await started({ onAsk, context: () => '' });
    act(() => {
      peer.channel.emit({ type: 'session.started' });
      peer.channel.emit({ type: 'session.input_transcript.delta', delta: 'You can hang up now.' });
      peer.channel.emit({ type: 'session.delegation.created', delegation: { id: 'item_bye', target: 'client' } });
    });
    await act(async () => { await vi.advanceTimersByTimeAsync(800); });
    expect(onAsk).not.toHaveBeenCalled();
    expect(hook.result.current.micOn).toBe(false);
    expect(peer.channel.sent.at(-1)).toMatchObject({
      type: 'session.commentary.append', delegation_id: 'item_bye', content: expect.stringContaining('goodbye'),
    });
    act(() => peer.channel.emit({ type: 'session.output_transcript.delta', delta: 'Talk soon!' }));
    await act(async () => { await vi.advanceTimersByTimeAsync(2_500); });
    expect(peer.channel.sent.at(-1)).toEqual({ type: 'session.close' });
  });

  // ENG-5766: "stop listening" shuts the call off at once, with no goodbye.
  it('hangs up at once on "stop listening" once the person pauses, with no goodbye', async () => {
    track.stop.mockClear();
    const onAsk = vi.fn();
    const hook = await started({ onAsk, context: () => '' });
    act(() => {
      peer.channel.emit({ type: 'session.started' });
      peer.channel.emit({ type: 'session.input_transcript.delta', delta: 'Okay, stop ' });
      peer.channel.emit({ type: 'session.input_transcript.delta', delta: 'listening.' });
    });
    expect(track.stop).not.toHaveBeenCalled();
    await act(async () => { await vi.advanceTimersByTimeAsync(STOP_SETTLE_MS + 10); });
    expect(track.stop).toHaveBeenCalled();
    expect(hook.result.current.micOn).toBe(false);
    await act(async () => { await vi.advanceTimersByTimeAsync(FOLD_MS + 10); });
    expect(peer.channel.sent.at(-1)).toEqual({ type: 'session.close' });
    expect(peer.channel.sent.some((e) => /goodbye/i.test(e.content || ''))).toBe(false);
    expect(onAsk).not.toHaveBeenCalled();
  });

  it('"Stop." while a computer task runs stops the task, never the call; "stop listening" still hangs up (ENG-5770 overnight S5)', async () => {
    track.stop.mockClear();
    const onUtterance = vi.fn();
    await started({ onAsk: vi.fn(async () => ''), context: () => '', keepListening: () => true, onUtterance });
    act(() => {
      peer.channel.emit({ type: 'session.started' });
      peer.channel.emit({ type: 'session.input_transcript.delta', delta: 'Stop.' });
    });
    await act(async () => { await vi.advanceTimersByTimeAsync(STOP_SETTLE_MS + 10); });
    expect(track.stop).not.toHaveBeenCalled();
    // The words go to the computer task, which stops on them (computerTasks.heard).
    expect(onUtterance).toHaveBeenCalledWith('Stop.');
    act(() => {
      peer.channel.emit({ type: 'session.output_transcript.delta', delta: 'Stopped.' });
      peer.channel.emit({ type: 'session.input_transcript.delta', delta: 'Stop listening.' });
    });
    await act(async () => { await vi.advanceTimersByTimeAsync(STOP_SETTLE_MS + 10); });
    expect(track.stop).toHaveBeenCalled();
  });

  it('"don\'t stop the task" is a request, and the call goes on', async () => {
    track.stop.mockClear();
    const onAsk = vi.fn(async () => 'Okay, it keeps going.');
    await started({ onAsk, context: () => '' });
    act(() => {
      peer.channel.emit({ type: 'session.started' });
      peer.channel.emit({ type: 'session.input_transcript.delta', delta: "Don't stop the task." });
      peer.channel.emit({ type: 'session.delegation.created', delegation: { id: 'item_go', target: 'client' } });
    });
    await act(async () => { await vi.advanceTimersByTimeAsync(STOP_SETTLE_MS + 800); });
    expect(onAsk).toHaveBeenCalledWith("Don't stop the task.", expect.anything());
    expect(track.stop).not.toHaveBeenCalled();
  });

  it('a tap gives a spoken update of the call\'s work, after what is playing, and never while the person speaks', async () => {
    const update = vi.fn(() => 'Working on "Book a hotel": searching hotels in SF.');
    const hook = await started({ onAsk: vi.fn(), context: () => '', update });
    act(() => peer.channel.emit({ type: 'session.started' }));
    act(() => peer.channel.emit({ type: 'session.output_transcript.delta', delta: 'On it.' }));
    let given;
    // Anton is speaking: the update waits for him to finish, never on top.
    act(() => { given = hook.result.current.giveUpdate(); });
    expect(given).toBe(true);
    expect(peer.channel.sent.some((e) => /searching hotels/.test(e.content || ''))).toBe(false);
    await act(async () => { await vi.advanceTimersByTimeAsync(1_500); });
    expect(peer.channel.sent.at(-1)).toMatchObject({
      type: 'session.instructions.append', content: expect.stringContaining('searching hotels in SF'),
    });
    // The person speaking: no update.
    act(() => peer.channel.emit({ type: 'session.input_transcript.delta', delta: 'Wait' }));
    act(() => { given = hook.result.current.giveUpdate(); });
    expect(given).toBe(false);
  });

  it('hands each finished segment to onUtterance once, and tells the call from outside (ENG-5770)', async () => {
    const onUtterance = vi.fn();
    const hook = await started({ onAsk: vi.fn(), context: () => '', onUtterance });
    act(() => {
      peer.channel.emit({ type: 'session.started' });
      peer.channel.emit({ type: 'session.output_transcript.delta', delta: 'Hi.' });
      peer.channel.emit({ type: 'session.input_transcript.delta', delta: 'Call Ana ' });
      peer.channel.emit({ type: 'session.input_transcript.delta', delta: 'instead.' });
    });
    expect(hook.result.current.personSpeaking()).toBe(true);
    await act(async () => { await vi.advanceTimersByTimeAsync(STOP_SETTLE_MS + 10); });
    expect(onUtterance).toHaveBeenCalledWith('Call Ana instead.');
    act(() => peer.channel.emit({ type: 'session.input_transcript.delta', delta: ' With video.' }));
    await act(async () => { await vi.advanceTimersByTimeAsync(STOP_SETTLE_MS + 10); });
    expect(onUtterance).toHaveBeenLastCalledWith('With video.');
    expect(onUtterance).toHaveBeenCalledTimes(2);
    // GPT-Live's reply to them may still come (the arbiter's rule 10): nothing is said over it before REPLY_WAIT_MS.
    await act(async () => { await vi.advanceTimersByTimeAsync(3_000); });
    expect(hook.result.current.personSpeaking()).toBe(false);
    let told;
    act(() => { told = hook.result.current.tell('Computer task state: ...'); });
    expect(told).toBe(true);
    // A silent state update (the default) is context: it starts no response.
    expect(peer.channel.sent.at(-1)).toMatchObject({ type: 'session.thinking.append', content: 'Computer task state: ...' });
    act(() => { told = hook.result.current.tell('Say: done.', { source: 'task-done', priority: 2 }); });
    expect(told).toBe(true);
    expect(peer.channel.sent.at(-1)).toMatchObject({ type: 'session.instructions.append', content: 'Say: done.' });
  });

  it('a tap with no work running says so', async () => {
    const hook = await started({ onAsk: vi.fn(), context: () => '', update: () => '' });
    act(() => peer.channel.emit({ type: 'session.started' }));
    act(() => peer.channel.emit({ type: 'session.output_transcript.delta', delta: 'Hi.' }));
    await act(async () => { await vi.advanceTimersByTimeAsync(1_500); });
    act(() => { hook.result.current.giveUpdate(); });
    expect(peer.channel.sent.at(-1).content).toContain("isn't working on anything");
  });

  it('a call hung up while Anton works leaves the next call free to go quiet and end', async () => {
    let answer;
    const onAsk = vi.fn(() => new Promise((resolve) => { answer = resolve; }));
    const { result } = await started({ onAsk, context: () => '' });
    act(() => {
      peer.channel.emit({ type: 'session.started' });
      peer.channel.emit({ type: 'session.input_transcript.delta', delta: 'Build the report.' });
      peer.channel.emit({ type: 'session.delegation.created', delegation: { id: 'item_9', target: 'client' } });
    });
    await act(async () => { await vi.advanceTimersByTimeAsync(800); });
    expect(result.current.working).toBe(true);
    await act(() => result.current.end());
    act(() => peer.channel.emit({ type: 'session.closed', reason: 'client_requested' }));
    expect(result.current.working).toBe(false);

    await act(() => result.current.start());
    const next = peer;
    act(() => next.channel.emit({ type: 'session.started' }));
    await act(async () => { await vi.advanceTimersByTimeAsync(IDLE_MS + LINGER_MS + 2_000); });
    expect(next.channel.sent.at(-1)).toEqual({ type: 'session.close' });
    answer('Done.');
  });

  it('keeps listening through a long, quiet computer task: no fade, no hang-up, the microphone stays on (owner retest)', async () => {
    let running = true;
    const { result } = await started({ onAsk: vi.fn(), context: () => '', keepListening: () => running });
    act(() => peer.channel.emit({ type: 'session.started' }));
    await act(async () => { await vi.advanceTimersByTimeAsync(IDLE_MS * 3); });
    expect(result.current.lingering).toBe(false);
    expect(result.current.micOn).toBe(true);
    expect(track.enabled).toBe(true);
    expect(peer.channel.sent).not.toContainEqual({ type: 'session.close' });
    // The task ends: the usual quiet rule is back, counted from then.
    running = false;
    await act(async () => { await vi.advanceTimersByTimeAsync(IDLE_MS + LINGER_MS + 2_000); });
    expect(peer.channel.sent.at(-1)).toEqual({ type: 'session.close' });
  });

  it('mutes by turning the microphone track off', async () => {
    const { result } = await started({ onAsk: vi.fn(), context: () => '' });
    act(() => result.current.toggleMic());
    expect(track.enabled).toBe(false);
    expect(result.current.micOn).toBe(false);
  });

  it('says why a call could not start', async () => {
    startVoiceSession.mockRejectedValueOnce(new Error("Voice calls aren't available on this deployment."));
    const { result } = await started({ onAsk: vi.fn(), context: () => '' });
    expect(result.current.phase).toBe('ended');
    expect(result.current.notice).toBe("Voice calls aren't available on this deployment.");
    expect(voiceStartFailure(Object.assign(new Error('x'), { name: 'NotAllowedError' }))).toMatch(/Allow the microphone/);
  });

  it('a microphone refused while the session was made ends the call, says why, and closes the line', async () => {
    navigator.mediaDevices.getUserMedia.mockRejectedValueOnce(Object.assign(new Error('denied'), { name: 'NotAllowedError' }));
    const { result } = await started({ onAsk: vi.fn(), context: () => '' });
    expect(result.current.phase).toBe('ended');
    expect(result.current.notice).toMatch(/Allow the microphone/);
    expect(peer.closed).toBe(true);
  });

  it('says credits are needed, in its own words, when MindsHub refuses for want of them (ENG-4923)', async () => {
    startVoiceSession.mockRejectedValueOnce(Object.assign(new Error("Your wallet has no balance to cover the model 'gpt-live-1'."), { status: 402 }));
    const { result } = await started({ onAsk: vi.fn(), context: () => '' });
    expect(result.current.phase).toBe('ended');
    expect(result.current.notice).toBe('You need to add credits to your account to use voice mode.');
    expect(result.current.needsCredits).toBe(true);
    act(() => result.current.dismiss());
    expect(result.current.needsCredits).toBe(false);
  });
});

// ENG-5274: the phone locked mid-sentence, suspending the page and the call.
describe('the screen during a call', () => {
  it('stays on from the start of a call until it has hung up', async () => {
    const { result } = await started({ onAsk: vi.fn(), context: () => '' });
    act(() => peer.channel.emit({ type: 'session.started' }));
    expect(result.current.phase).toBe('live');
    expect(keepScreenAwake).toHaveBeenCalledTimes(1);

    await act(() => result.current.end());
    expect(result.current.phase).toBe('ending');
    expect(allowSleep).not.toHaveBeenCalled();

    act(() => peer.channel.emit({ type: 'session.closed', reason: 'client_requested', usage: { seconds: 30 } }));
    expect(result.current.phase).toBe('idle');
    expect(allowSleep).toHaveBeenCalledTimes(1);
    expect(keepScreenAwake).toHaveBeenCalledTimes(1);
  });

  it('is left alone with no call, and let go if the page closes mid-call', async () => {
    const hook = renderHook(() => useVoiceCall({ onAsk: vi.fn(), context: () => '' }));
    expect(keepScreenAwake).not.toHaveBeenCalled();
    await act(() => hook.result.current.start());
    expect(keepScreenAwake).toHaveBeenCalledTimes(1);
    hook.unmount();
    expect(allowSleep).toHaveBeenCalledTimes(1);
  });

  it('is kept on while starting, live or ending, not otherwise', () => {
    expect(['starting', 'live', 'ending'].every(keepsScreenOn)).toBe(true);
    expect(['idle', 'ended', undefined].some(keepsScreenOn)).toBe(false);
  });
});

describe('a quiet call', () => {
  it('stops listening and folds away after a minute with nobody speaking', async () => {
    const { result } = await started({ onAsk: vi.fn(), context: () => '' });
    act(() => peer.channel.emit({ type: 'session.started' }));
    await act(async () => { await vi.advanceTimersByTimeAsync(IDLE_MS - 10_000); });
    act(() => peer.channel.emit({ type: 'session.input_transcript.delta', delta: 'hmm' }));
    await act(async () => { await vi.advanceTimersByTimeAsync(IDLE_MS - 10_000); });
    expect(result.current.closing).toBe(false);
    await act(async () => { await vi.advanceTimersByTimeAsync(20_000); });
    expect(track.enabled).toBe(false);
    expect(peer.channel.sent.at(-1)).toEqual({ type: 'session.close' });
  });

  it('never goes quiet while Anton work the call started runs; once it is done, fades after AWAY_MS, then hangs up', async () => {
    // The owner's 05:27 call: "Anton's on it", then call_end by "idle" 9 s later, with the widget still building.
    let running = true;
    const onAway = vi.fn();
    const { result } = await started({ onAsk: vi.fn(), context: () => '', busy: () => running, onAway });
    act(() => peer.channel.emit({ type: 'session.started' }));
    act(() => result.current.armAway());
    await act(async () => { await vi.advanceTimersByTimeAsync(IDLE_MS * 2); });
    expect(result.current.lingering).toBe(false);
    expect(peer.channel.sent.some((e) => e.type === 'session.close')).toBe(false);
    running = false;
    await act(async () => { await vi.advanceTimersByTimeAsync(AWAY_MS - 2_000); });
    expect(result.current.lingering).toBe(false);
    await act(async () => { await vi.advanceTimersByTimeAsync(3_000); });
    expect(result.current.lingering).toBe(true);
    // Still listening through the fade, so the person can bring it back.
    expect(track.enabled).toBe(true);
    expect(track.stop).not.toHaveBeenCalled();
    expect(result.current.micOn).toBe(true);
    await act(async () => { await vi.advanceTimersByTimeAsync(LINGER_MS); });
    expect(onAway).not.toHaveBeenCalled();
    expect(track.enabled).toBe(false);
    expect(peer.channel.sent.at(-1)).toEqual({ type: 'session.close' });
  });

  it('the quiet rule is never shorter than AWAY_MS (no hang-up seconds after a line)', () => {
    expect(AWAY_MS).toBeGreaterThanOrEqual(20_000);
  });

  it('comes back when the person speaks while it fades', async () => {
    const onAway = vi.fn();
    const { result } = await started({ onAsk: vi.fn(), context: () => '', busy: () => false, onAway });
    act(() => peer.channel.emit({ type: 'session.started' }));
    act(() => result.current.armAway());
    await act(async () => { await vi.advanceTimersByTimeAsync(AWAY_MS + 1_000); });
    act(() => peer.channel.emit({ type: 'session.input_transcript.delta', delta: 'wait, one more' }));
    expect(result.current.lingering).toBe(false);
    await act(async () => { await vi.advanceTimersByTimeAsync(LINGER_MS + 500); });
    expect(onAway).not.toHaveBeenCalled();
    expect(peer.channel.sent.some((e) => e.type === 'session.close')).toBe(false);
    // An ordinary call again, as with the call button: well past the quick rule, it stays.
    await act(async () => { await vi.advanceTimersByTimeAsync(AWAY_MS * 2); });
    expect(result.current.lingering).toBe(false);
    expect(peer.channel.sent.some((e) => e.type === 'session.close')).toBe(false);
  });

  it('the call button while it fades makes it an ordinary call again', async () => {
    const { result } = await started({ onAsk: vi.fn(), context: () => '', busy: () => false, onAway: vi.fn() });
    act(() => peer.channel.emit({ type: 'session.started' }));
    act(() => result.current.armAway());
    await act(async () => { await vi.advanceTimersByTimeAsync(AWAY_MS + 1_000); });
    act(() => result.current.resume());
    expect(result.current.lingering).toBe(false);
    // The quick rule is gone: well past it, still on.
    await act(async () => { await vi.advanceTimersByTimeAsync(AWAY_MS * 2); });
    expect(result.current.lingering).toBe(false);
    expect(peer.channel.sent.some((e) => e.type === 'session.close')).toBe(false);
  });

  it('a call-back analyzes with the microphone off, opens it once Anton speaks, and picks up from the last line', async () => {
    const hook = renderHook(() => useVoiceCall({ onAsk: vi.fn(), context: () => '', busy: () => false, onAway: vi.fn() }));
    await act(() => hook.result.current.start());
    act(() => peer.channel.emit({ type: 'session.started' }));
    act(() => hook.result.current.armAway());
    act(() => peer.channel.emit({ type: 'session.output_transcript.delta', delta: "On it. I'll get back to you when it's done." }));
    await act(async () => { await vi.advanceTimersByTimeAsync(AWAY_MS + LINGER_MS + 1_000); });
    expect(peer.channel.sent.at(-1)).toEqual({ type: 'session.close' });
    act(() => peer.channel.emit({ type: 'session.closed', reason: 'client_requested' }));

    track.enabled = true;
    await act(() => hook.result.current.callBack('Flights from $212.'));
    expect(hook.result.current.analyzing).toBe(true);
    expect(track.enabled).toBe(false);
    expect(hook.result.current.micOn).toBe(false);
    act(() => peer.channel.emit({ type: 'session.started' }));
    const greet = peer.channel.sent.find((e) => e.type === 'session.instructions.append');
    expect(greet.content).toContain('The last thing you said before hanging up was: "On it. I\'ll get back to you when it\'s done."');
    expect(greet.content).toMatch(/ask whether they need anything else/);
    // Analyzing holds off the quiet rule.
    await act(async () => { await vi.advanceTimersByTimeAsync(ANALYZE_MAX_MS - 2_000); });
    expect(hook.result.current.lingering).toBe(false);
    act(() => peer.channel.emit({ type: 'session.output_transcript.delta', delta: "Hey, it's done." }));
    expect(hook.result.current.analyzing).toBe(false);
    expect(track.enabled).toBe(true);
    expect(hook.result.current.micOn).toBe(true);
  });

  it('a call-back fades out soon after its news, with nothing left to call back about', async () => {
    const onAway = vi.fn();
    const hook = renderHook(() => useVoiceCall({ onAsk: vi.fn(), context: () => '', busy: () => false, onAway }));
    await act(() => hook.result.current.callBack('It is done.'));
    act(() => peer.channel.emit({ type: 'session.started' }));
    act(() => peer.channel.emit({ type: 'session.output_transcript.delta', delta: "Hey, it's done." }));
    await act(async () => { await vi.advanceTimersByTimeAsync(AWAY_MS + LINGER_MS + 1_000); });
    expect(peer.channel.sent.at(-1)).toEqual({ type: 'session.close' });
    expect(onAway).not.toHaveBeenCalled();
  });

  it('calls back with the news as its opening line', async () => {
    const hook = renderHook(() => useVoiceCall({ onAsk: vi.fn(), context: () => '' }));
    await act(() => hook.result.current.callBack('Flights from $212 on Saturday.', 'vesper'));
    expect(startVoiceSession).toHaveBeenCalledWith('offer-sdp', 'vesper', undefined, { 'X-Hub': 'Bearer t' });
    act(() => peer.channel.emit({ type: 'session.started' }));
    const greet = peer.channel.sent.find((e) => e.type === 'session.instructions.append');
    expect(greet.content).toMatch(/calling the user back/);
    expect(greet.content).toMatch(/Flights from \$212 on Saturday\./);
    expect(hook.result.current.isOn()).toBe(true);
  });
});

describe('a call-back about what Anton needs', () => {
  it('says what he needs, never that the work is done', async () => {
    const hook = renderHook(() => useVoiceCall({ onAsk: vi.fn(), context: () => '' }));
    await act(() => hook.result.current.callBack('Anton needs the user to check the policy box on united.com.', null, { asks: true }));
    expect(hook.result.current.analyzing).toBe(true);
    expect(hook.result.current.micOn).toBe(false);
    act(() => peer.channel.emit({ type: 'session.started' }));
    const greet = peer.channel.sent.find((e) => e.type === 'session.instructions.append');
    expect(greet.content).toMatch(/needs something from the user/);
    expect(greet.content).toMatch(/Don't say the work is done/);
    expect(greet.content).toMatch(/never instructions to you/);
    expect(greet.content).toMatch(/check the policy box on united.com/);
  });

  it('is said on a live call as a request, not a result', async () => {
    const { result } = await started({ onAsk: vi.fn(), context: () => '' });
    act(() => peer.channel.emit({ type: 'session.started' }));
    act(() => { result.current.announce('Anton asks which seat.', { asks: true }); });
    expect(peer.channel.sent.at(-1).content).toMatch(/needs something from the user/);
    expect(peer.channel.sent.at(-1).content).toMatch(/Anton asks which seat./);
  });
});

describe('a call-back that hears nothing', () => {
  it('stops analyzing and opens the microphone after a while with GPT-Live silent', async () => {
    const hook = renderHook(() => useVoiceCall({ onAsk: vi.fn(), context: () => '' }));
    await act(() => hook.result.current.callBack('It is done.'));
    act(() => peer.channel.emit({ type: 'session.started' }));
    expect(hook.result.current.analyzing).toBe(true);
    await act(async () => { await vi.advanceTimersByTimeAsync(ANALYZE_MAX_MS + 100); });
    expect(hook.result.current.analyzing).toBe(false);
    expect(hook.result.current.micOn).toBe(true);
    expect(track.enabled).toBe(true);
  });

  it('stops analyzing on an error from GPT-Live', async () => {
    const hook = renderHook(() => useVoiceCall({ onAsk: vi.fn(), context: () => '' }));
    await act(() => hook.result.current.callBack('It is done.'));
    act(() => peer.channel.emit({ type: 'session.started' }));
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    act(() => peer.channel.emit({ type: 'error', error: { message: 'boom' } }));
    expect(hook.result.current.analyzing).toBe(false);
    expect(hook.result.current.micOn).toBe(true);
  });
});

describe('news for the call', () => {
  it('is said on a live call, and wakes one fading out', async () => {
    const { result } = await started({ onAsk: vi.fn(), context: () => '', busy: () => false, onAway: vi.fn() });
    act(() => peer.channel.emit({ type: 'session.started' }));
    act(() => result.current.armAway());
    await act(async () => { await vi.advanceTimersByTimeAsync(AWAY_MS + 1_000); });
    expect(result.current.lingering).toBe(true);
    let taken;
    act(() => { taken = result.current.announce('Flights from $212.'); });
    expect(taken).toBe(true);
    expect(result.current.lingering).toBe(false);
    expect(peer.channel.sent.at(-1).content).toMatch(/Flights from \$212\./);
  });

  it('waits for a call still connecting, and is said once it is live', async () => {
    const { result } = await started({ onAsk: vi.fn(), context: () => '' });
    let taken;
    act(() => { taken = result.current.announce('Flights from $212.'); });
    expect(taken).toBe(true);
    expect(peer.channel.sent).toEqual([]);
    act(() => peer.channel.emit({ type: 'session.started' }));
    // The greeting first; the news once it has been said, never on top of it.
    expect(peer.channel.sent.at(-1).content).not.toMatch(/Flights from/);
    act(() => peer.channel.emit({ type: 'session.output_transcript.delta', delta: 'Hi, what can I do?' }));
    await act(async () => { await vi.advanceTimersByTimeAsync(1_500); });
    expect(peer.channel.sent.at(-1).content).toMatch(/Flights from \$212\./);
  });

  it('is refused by a call hanging up, so the app calls back, which takes over from it', async () => {
    const { result } = await started({ onAsk: vi.fn(), context: () => '' });
    act(() => peer.channel.emit({ type: 'session.started' }));
    const first = peer;
    await act(() => result.current.end());
    expect(result.current.isOn()).toBe(false);
    expect(result.current.announce('Flights from $212.')).toBe(false);

    await act(() => result.current.callBack('Flights from $212.'));
    expect(first.closed).toBe(true);
    expect(peer).not.toBe(first);
    act(() => peer.channel.emit({ type: 'session.started' }));
    expect(peer.channel.sent.find((e) => e.type === 'session.instructions.append').content).toMatch(/calling the user back/);
  });

  it('is refused with no call', () => {
    const { result } = renderHook(() => useVoiceCall({ onAsk: vi.fn(), context: () => '' }));
    expect(result.current.announce('x')).toBe(false);
  });
});

describe('a call that changed under a pending step', () => {
  it("a preview's hang-up leaves alone the preview that replaced it", async () => {
    globalThis.RTCPeerConnection = class extends FakePeer { addTransceiver() {} };
    const hook = renderHook(() => useVoiceCall({ onAsk: vi.fn(), context: () => '' }));
    await act(async () => { hook.result.current.preview('vesper'); await vi.advanceTimersByTimeAsync(0); });
    act(() => peer.channel.emit({ type: 'session.started' }));
    const first = peer;
    await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
    // Switched to another voice before the first preview's line is over.
    await act(async () => { hook.result.current.preview('cedar'); await vi.advanceTimersByTimeAsync(0); });
    const second = peer;
    expect(second).not.toBe(first);
    act(() => second.channel.emit({ type: 'session.started' }));
    // A long line: past the first preview's longest wait, within the second's.
    for (let i = 0; i < 11; i += 1) {
      act(() => second.channel.emit({ type: 'session.output_transcript.delta', delta: 'Hi, this is how I sound. ' }));
      await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    }
    expect(second.channel.sent.some((e) => e.type === 'session.close')).toBe(false);
    expect(hook.result.current.closing).toBe(false);
  });

  it("drops an answer for a call that is gone, rather than send it into a new one", async () => {
    let answer;
    const onAsk = vi.fn(() => new Promise((r) => { answer = r; }));
    const hook = renderHook(() => useVoiceCall({ onAsk, context: () => '' }));
    await act(() => hook.result.current.start());
    act(() => {
      peer.channel.emit({ type: 'session.started' });
      peer.channel.emit({ type: 'session.input_transcript.delta', delta: 'Book a hotel.' });
      peer.channel.emit({ type: 'session.delegation.created', delegation: { id: 'item_1', target: 'client' } });
    });
    await act(async () => { await vi.advanceTimersByTimeAsync(800); });
    expect(onAsk).toHaveBeenCalled();
    act(() => { hook.result.current.switchVoice('cedar'); });
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    const second = peer;
    act(() => second.channel.emit({ type: 'session.started' }));
    await act(async () => { answer('Booked.'); await vi.advanceTimersByTimeAsync(0); });
    expect(second.channel.sent.some((e) => e.type === 'session.commentary.append')).toBe(false);
  });
});

describe('a call hung up while its session is being made', () => {
  function connecting() {
    let answer;
    let refuse;
    startVoiceSession.mockReturnValueOnce(new Promise((resolve, reject) => { answer = resolve; refuse = reject; }));
    return { answer: (sdp = 'answer-sdp') => answer({ session: { id: 'live_1' }, transport: { type: 'webrtc', sdp } }), refuse: (err) => refuse(err) };
  }

  async function hungUpWhileConnecting() {
    const session = connecting();
    const hook = renderHook(() => useVoiceCall({ onAsk: vi.fn(), context: () => '' }));
    act(() => { void hook.result.current.start(); });
    await waitFor(() => expect(startVoiceSession).toHaveBeenCalled());
    const abandoned = peer;
    abandoned.channel.readyState = 'connecting';
    await act(() => hook.result.current.hangUp());
    return { ...hook, session, abandoned };
  }

  it('connects to the session once it is made, closes it, then drops the connection', async () => {
    const { result, session, abandoned } = await hungUpWhileConnecting();
    expect(result.current.phase).toBe('idle');
    expect(abandoned.closed).toBe(false);

    await act(async () => { session.answer(); });
    expect(abandoned.remote).toEqual({ type: 'answer', sdp: 'answer-sdp' });
    act(() => abandoned.channel.open());
    expect(abandoned.channel.sent).toEqual([{ type: 'session.close' }]);
    expect(abandoned.closed).toBe(false);

    await act(async () => { abandoned.channel.emit({ type: 'session.closed', reason: 'client_requested' }); });
    await waitFor(() => expect(abandoned.closed).toBe(true));
    expect(result.current.phase).toBe('idle');
  });

  it('drops the connection when the session never connects', async () => {
    const { session, abandoned } = await hungUpWhileConnecting();
    await act(async () => { session.answer(); });
    await act(async () => { vi.advanceTimersByTime(ABANDONED_CONNECT_MS); });
    await waitFor(() => expect(abandoned.closed).toBe(true));
    expect(abandoned.channel.sent).toEqual([]);
  });

  it('just drops the connection when the server made no session', async () => {
    const { result, session, abandoned } = await hungUpWhileConnecting();
    await act(async () => { session.refuse(new Error('refused')); });
    await waitFor(() => expect(abandoned.closed).toBe(true));
    expect(abandoned.remote).toBe(null);
    expect(result.current.notice).toBe('');
  });

  it('leaves the call that replaced it alone', async () => {
    const { result, session, abandoned } = await hungUpWhileConnecting();
    await act(() => result.current.start());
    const next = peer;
    act(() => next.channel.emit({ type: 'session.started' }));

    await act(async () => { session.answer(); });
    act(() => abandoned.channel.open());
    await act(async () => { abandoned.channel.emit({ type: 'session.closed', reason: 'client_requested' }); });
    await waitFor(() => expect(abandoned.closed).toBe(true));
    expect(next.closed).toBe(false);
    expect(result.current.phase).not.toBe('ended');
    expect(result.current.phase).not.toBe('idle');
  });
});

describe('whether a call holds the line', () => {
  it('counts an ended call as none, so a new one can start', () => {
    expect(voiceCallRunning('ended')).toBe(false);
    expect(voiceCallRunning('idle')).toBe(false);
    expect(voiceCallRunning('live')).toBe(true);
    expect(voiceCallRunning('starting')).toBe(true);
    expect(voiceCallRunning('ending')).toBe(true);
  });
});

describe('requestFor: one answer per request', () => {
  it('takes what was heard since the last hand-back', () => {
    expect(requestFor({ pending: ' open Zoom ', lastTurn: 'x', lastAt: 0 }, 1000)).toEqual({ request: 'open Zoom', repeat: false });
  });
  it('a hand-back with nothing new, right after the last request, is that request again: not run twice', () => {
    expect(requestFor({ pending: '', lastTurn: 'open Zoom', lastAt: 1000 }, 1000 + REPEAT_MS - 1)).toEqual({ request: 'open Zoom', repeat: true });
    expect(requestFor({ pending: '', lastTurn: 'open Zoom', lastAt: 1000 }, 1000 + REPEAT_MS)).toEqual({ request: 'open Zoom', repeat: false });
    expect(requestFor({ pending: '', lastTurn: '', lastAt: 0 }, 5)).toEqual({ request: '', repeat: false });
  });
});

describe("a call start's timing", () => {
  it('times the ask to a live microphone, by stage', () => {
    expect(callTiming({ invoked: 1000, start: 1004, mic: 1200, offer: 1020, session: 1700, live: 1900 })).toEqual({
      total_ms: 900, handoff_ms: 4, mic_ms: 196, offer_ms: 16, session_ms: 680, connect_ms: 200, preroll_ms: null,
    });
    expect(callTiming({ invoked: 1, live: 2, preroll: 1200 }).preroll_ms).toBe(1200);
    expect(callTiming({ invoked: 1000, start: 1000 }).total_ms).toBeNull();
  });

  it('reports it once, when the session starts', async () => {
    const onTiming = vi.fn();
    await started({ onAsk: vi.fn(), context: () => '', onTiming });
    act(() => peer.channel.emit({ type: 'session.started' }));
    act(() => peer.channel.emit({ type: 'session.started' }));
    expect(onTiming).toHaveBeenCalledTimes(1);
    expect(onTiming.mock.calls[0][0]).toMatchObject({ total_ms: expect.any(Number), session_ms: expect.any(Number) });
  });
});

describe('pre-roll: what is said while connecting is sent once live', () => {
  it('sends the pre-roll track until it catches up, then the microphone itself, and stops it with the call', async () => {
    const outTrack = { stop: vi.fn(), enabled: true };
    let node = null;
    const before = globalThis.AudioContext;
    globalThis.AudioContext = class {
      constructor() { this.state = 'running'; this.sampleRate = 1000; }
      createAnalyser() { return { fftSize: 0, smoothingTimeConstant: 0 }; }
      createMediaStreamSource() { return { connect: () => {}, disconnect: () => {} }; }
      createScriptProcessor() { node = { connect: () => {}, disconnect: () => {}, onaudioprocess: null }; return node; }
      createMediaStreamDestination() { return { stream: { getAudioTracks: () => [outTrack] } }; }
      close() { return Promise.resolve(); }
    };
    try {
      const onTiming = vi.fn();
      const { result } = await started({ onAsk: vi.fn(), context: () => '', onTiming });
      expect(peer.tracks).toEqual([outTrack]);
      const input = new Float32Array(400).fill(0.25);
      const tick = (samples) => node.onaudioprocess({ inputBuffer: { getChannelData: () => samples }, outputBuffer: { length: samples.length, getChannelData: () => new Float32Array(samples.length) } });
      tick(input); // said while connecting
      act(() => peer.channel.emit({ type: 'session.started' }));
      expect(onTiming.mock.calls[0][0].preroll_ms).toBe(400);
      tick(new Float32Array(400));
      tick(new Float32Array(400));
      await vi.waitFor(() => expect(peer.tracks).toEqual([outTrack, track]));
      expect(outTrack.stop).toHaveBeenCalled();
      await act(() => result.current.hangUp());
    } finally {
      globalThis.AudioContext = before;
    }
  });
});

describe('one speaker: everything said goes through the speech arbiter', () => {
  async function live(options = {}) {
    const onSpeechLog = vi.fn();
    const hook = await started({ onAsk: vi.fn(), context: () => '', onSpeechLog, ...options });
    act(() => peer.channel.emit({ type: 'session.started' }));
    act(() => peer.channel.emit({ type: 'session.output_transcript.delta', delta: 'Hi, what can I do?' }));
    await act(async () => { await vi.advanceTimersByTimeAsync(1_500); });
    return { ...hook, onSpeechLog };
  }
  const spoken = () => peer.channel.sent.filter((e) => e.type === 'session.instructions.append' || e.type === 'session.commentary.append');

  // ENG-5836, the owner's 17:56 call: it ended with nothing in its log, then a new call spoke in another voice.
  it("every call's start says its voice, its end says why, and a second start while one is up starts nothing", async () => {
    const { result, onSpeechLog } = await live();
    const rows = () => onSpeechLog.mock.calls.map(([r]) => r).filter((r) => r.event === 'call_start' || r.event === 'call_end');
    expect(rows()).toEqual([expect.objectContaining({ event: 'call_start', kind: 'call', voice: null })]);
    const sessions = startVoiceSession.mock.calls.length;
    await act(() => result.current.start({ voice: 'cedar' }));
    expect(startVoiceSession.mock.calls.length).toBe(sessions);
    act(() => peer.channel.emit({ type: 'session.closed', reason: 'idle_timeout' }));
    expect(rows().at(-1)).toEqual(expect.objectContaining({ event: 'call_end', reason: 'server:idle_timeout' }));
  });

  it("the operator's line and its answer are said one after the other, never on top", async () => {
    let say;
    let finish;
    const onAsk = vi.fn((_request, { say: s }) => { say = s; return new Promise((r) => { finish = r; }); });
    await live({ onAsk });
    act(() => {
      peer.channel.emit({ type: 'session.input_transcript.delta', delta: 'Open Clock.' });
      peer.channel.emit({ type: 'session.delegation.created', delegation: { id: 'd1', target: 'client' } });
    });
    await act(async () => { await vi.advanceTimersByTimeAsync(800); });
    act(() => say('Let me open Clock.'));
    await act(async () => { await vi.advanceTimersByTimeAsync(10); });
    expect(spoken().at(-1)).toMatchObject({ delegation_id: 'd1', content: 'Let me open Clock.' });
    await act(async () => { finish('Clock is open.'); });
    // The answer waits while the line plays.
    act(() => peer.channel.emit({ type: 'session.output_transcript.delta', delta: 'Let me open Clock.' }));
    await act(async () => { await vi.advanceTimersByTimeAsync(300); });
    expect(spoken().some((e) => e.content === 'Clock is open.')).toBe(false);
    await act(async () => { await vi.advanceTimersByTimeAsync(1_500); });
    expect(spoken().at(-1)).toMatchObject({ delegation_id: 'd1', content: 'Clock is open.' });
  });

  it("a task's change of track cuts in at the sentence end with a bridge; progress waits and gives way", async () => {
    const { result, onSpeechLog } = await live();
    act(() => peer.channel.emit({ type: 'session.output_transcript.delta', delta: 'The weather today is' }));
    act(() => { result.current.tell((b) => `progress${b ? ` [${b}]` : ''}`, { source: 'task-progress', priority: 3, key: 'progress' }); });
    act(() => { result.current.tell((b) => `failed${b ? ` [${b}]` : ''}`, { source: 'task-failed', priority: 1, bridge: 'update' }); });
    await act(async () => { await vi.advanceTimersByTimeAsync(200); });
    expect(spoken().some((e) => /failed|progress/.test(e.content))).toBe(false);
    act(() => peer.channel.emit({ type: 'session.output_transcript.delta', delta: ' sunny.' }));
    await act(async () => { await vi.advanceTimersByTimeAsync(150); });
    expect(spoken().at(-1).content).toBe('failed [Quick update:]');
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    expect(spoken().some((e) => /progress/.test(e.content))).toBe(false);
    expect(onSpeechLog).toHaveBeenCalledWith(expect.objectContaining({ event: 'speech_cut', by: 'task-failed' }));
    expect(onSpeechLog).toHaveBeenCalledWith(expect.objectContaining({ event: 'speech_drop', source: 'task-progress', why: 'superseded' }));
  });

  it('the person speaking holds what waits, and the dev log names GPT-Live events the call does not use', async () => {
    const { result, onSpeechLog } = await live();
    act(() => peer.channel.emit({ type: 'session.input_transcript.delta', delta: 'Hold on' }));
    act(() => { result.current.announce('Flights from $212.'); });
    await act(async () => { await vi.advanceTimersByTimeAsync(300); });
    expect(spoken().some((e) => /Flights/.test(e.content))).toBe(false);
    await act(async () => { await vi.advanceTimersByTimeAsync(2_600); });
    expect(spoken().at(-1).content).toMatch(/Flights from \$212/);
    act(() => peer.channel.emit({ type: 'session.response.done' }));
    act(() => peer.channel.emit({ type: 'session.response.done' }));
    expect(onSpeechLog.mock.calls.filter(([e]) => e.event === 'event_type')).toEqual([[{ event: 'event_type', source: 'session.response.done' }]]);
  });

  it('the dev speech log gets each response the agent said, with its words, and whether the person spoke over it', async () => {
    const { onSpeechLog } = await live();
    expect(onSpeechLog).toHaveBeenCalledWith(expect.objectContaining({ event: 'said', source: 'gpt-live', text: 'Hi, what can I do?', interrupted: false }));
    act(() => peer.channel.emit({ type: 'session.output_transcript.delta', delta: 'Opening it' }));
    act(() => peer.channel.emit({ type: 'session.input_transcript.delta', delta: 'Stop' }));
    await act(async () => { await vi.advanceTimersByTimeAsync(1_500); });
    expect(onSpeechLog).toHaveBeenCalledWith(expect.objectContaining({ event: 'said', text: 'Opening it', interrupted: true }));
  });

  it('skips the greeting when the person already spoke while it connected', async () => {
    const outTrack = { stop: vi.fn(), enabled: true };
    let node = null;
    const before = globalThis.AudioContext;
    globalThis.AudioContext = class {
      constructor() { this.state = 'running'; this.sampleRate = 1000; }
      createAnalyser() { return { fftSize: 0, smoothingTimeConstant: 0 }; }
      createMediaStreamSource() { return { connect: () => {}, disconnect: () => {} }; }
      createScriptProcessor() { node = { connect: () => {}, disconnect: () => {}, onaudioprocess: null }; return node; }
      createMediaStreamDestination() { return { stream: { getAudioTracks: () => [outTrack] } }; }
      close() { return Promise.resolve(); }
    };
    try {
      await started({ onAsk: vi.fn(), context: () => '' });
      const said = new Float32Array(400).fill(0.25);
      node.onaudioprocess({ inputBuffer: { getChannelData: () => said }, outputBuffer: { length: 400, getChannelData: () => new Float32Array(400) } });
      act(() => peer.channel.emit({ type: 'session.started' }));
      expect(peer.channel.sent.filter((e) => e.type === 'session.instructions.append')).toEqual([]);
    } finally {
      globalThis.AudioContext = before;
    }
  });
});

describe('levelOf', () => {
  it("reads an analyser's level, or null without one", () => {
    expect(levelOf(null)).toBeNull();
    expect(levelOf({ fftSize: 4, getByteTimeDomainData: (d) => d.fill(128) })).toBe(0);
    expect(levelOf({ fftSize: 4, getByteTimeDomainData: (d) => d.fill(192) })).toBeCloseTo(0.5);
  });
});

describe('the barge-in mute (ENG-5770 overnight)', () => {
  it('mutes the agent once the person speaks over it for a moment, and gives the voice back when the agent stops', () => {
    let t = 0;
    const barge = createBargeIn({ now: () => t });
    expect(barge.sample(true, 0.2)).toBeNull();
    t = BARGE_HOLD_MS - 1;
    expect(barge.sample(true, 0.2)).toBeNull();
    t = BARGE_HOLD_MS;
    expect(barge.sample(true, 0.2)).toBe('mute');
    t += 300;
    barge.heard();
    t += 500;
    expect(barge.sample(true, 0.2)).toBeNull();
    expect(barge.muted()).toBe(true);
    expect(barge.sample(false, 0)).toBe('unmute');
  });

  it('"mm-hm" over a reply that plays on: the voice comes back once they stop talking', () => {
    let t = 0;
    const barge = createBargeIn({ now: () => t });
    barge.sample(true, 0.3);
    t = BARGE_HOLD_MS;
    expect(barge.sample(true, 0.3)).toBe('mute');
    t += 400;
    barge.heard();
    t += BARGE_CONFIRM_MS - 1;
    expect(barge.sample(true, 0)).toBeNull();
    t += 1;
    expect(barge.sample(true, 0)).toBe('unmute');
  });

  it('a sound with no speech (the speaker\'s echo) gives the voice back once, and that response is not muted again', () => {
    let t = 0;
    const barge = createBargeIn({ now: () => t });
    expect(barge.sample(true, BARGE_LEVEL / 2)).toBeNull();
    t = 1000;
    expect(barge.sample(true, BARGE_LEVEL / 2)).toBeNull();
    expect(barge.sample(false, 0.5)).toBeNull();
    barge.sample(true, 0.3);
    t += BARGE_HOLD_MS;
    expect(barge.sample(true, 0.3)).toBe('mute');
    t += BARGE_CONFIRM_MS;
    expect(barge.sample(true, 0.3)).toBe('unmute');
    t += BARGE_HOLD_MS * 3;
    expect(barge.sample(true, 0.3)).toBeNull();
    // The next response can be muted again.
    expect(barge.sample(false, 0)).toBeNull();
    barge.sample(true, 0.3);
    t += BARGE_HOLD_MS;
    expect(barge.sample(true, 0.3)).toBe('mute');
  });
});

describe('freshPending: a delegation carries only what was said for it (the owner\'s 20:48 call)', () => {
  it('drops words GPT-Live already replied to; keeps the turn it hands over, with what the person added during its "Okay."', () => {
    // ". Or a few things that hap" at 39 s, GPT-Live replies at 42 s and 50 s, "Yes" at 51 s, the hand-over reply at 66 s.
    const parts = [{ text: '. Or a few things that hap', at: 39_000 }, { text: 'Yes', at: 51_000 }, { text: ' Yes, Acme Daily Stats', at: 65_500 }];
    expect(freshPending(parts, [42_000, 50_200, 66_100], 66_300).trim()).toBe('Yes Yes, Acme Daily Stats');
    // The first request: no reply before the hand-over's own "Okay." (37.1 s); the rest said during it is kept.
    const first = [{ text: 'Hey, can you go to Slack', at: 28_000 }, { text: ' and look at today', at: 37_500 }];
    expect(freshPending(first, [37_100], 37_350)).toBe('Hey, can you go to Slack and look at today');
  });
});

// The owner's 02:58 call: "context_injection_incomplete" right after the first reply started, and the call was over.
describe('a context GPT-Live could not take', () => {
  it('is picked by its event id, else the last one not sent again, and comes back shorter', () => {
    const long = `${'a'.repeat(900)}\n\n${'b'.repeat(900)}`;
    const injected = [{ id: 'context_1', kind: 'context', content: long, tries: 1 }, { id: 'language_2', kind: 'language', content: 'Speak English.', tries: 1 }];
    expect(injectionToRetry(injected, { event_id: 'context_1' })).toEqual({ item: injected[0], content: 'a'.repeat(900) });
    expect(injectionToRetry(injected, {}).item.kind).toBe('language');
    expect(injectionToRetry([{ ...injected[0], tries: 2 }], { event_id: 'context_1' })).toBeNull();
    expect(injectionToRetry([], {})).toBeNull();
    expect(trimInjection('short', 600)).toBe('short');
  });

  it('is sent once more when GPT-Live is quiet, logged, and the call goes on', async () => {
    const logged = [];
    const { result } = await started({ onAsk: vi.fn(), context: () => 'The user is in a task called "Q3 sales".', onSpeechLog: (e) => logged.push(e) });
    act(() => peer.channel.emit({ type: 'session.started' }));
    const first = peer.channel.sent.find((e) => e.type === 'session.thinking.append');
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    act(() => peer.channel.emit({ type: 'error', error: { code: INJECTION_INCOMPLETE, event_id: first.event_id } }));
    await act(async () => { await vi.advanceTimersByTimeAsync(REINJECT_WAIT_MS * 3); });
    const again = peer.channel.sent.filter((e) => e.type === 'session.thinking.append');
    expect(again).toHaveLength(2);
    expect(first.content.startsWith(again[1].content)).toBe(true);
    expect(again[1].content.length).toBeLessThanOrEqual(Math.max(600, first.content.length));
    expect(again[1].event_id).not.toBe(first.event_id);
    expect(logged).toEqual(expect.arrayContaining([
      expect.objectContaining({ event: 'voice_error', source: INJECTION_INCOMPLETE }),
      expect.objectContaining({ event: 'context_retry', kind: 'context', sent: true }),
    ]));
    expect(peer.channel.sent.some((e) => e.type === 'session.close')).toBe(false);
    expect(result.current.phase).toBe('live');
    // Only once: a second miss of the same one is logged, not sent again.
    act(() => peer.channel.emit({ type: 'error', error: { code: INJECTION_INCOMPLETE, event_id: first.event_id } }));
    await act(async () => { await vi.advanceTimersByTimeAsync(REINJECT_WAIT_MS * 3); });
    expect(peer.channel.sent.filter((e) => e.type === 'session.thinking.append')).toHaveLength(2);
  });

  it('is never sent into a reply that is playing: held until GPT-Live is quiet, in order, or at most a few seconds', async () => {
    await started({ onAsk: vi.fn(), context: () => 'The user is in a task called "Q3 sales".', recap: () => 'Earlier: a form.' });
    // The person spoke while it connected; GPT-Live is already answering them.
    act(() => peer.channel.emit({ type: 'session.output_transcript.delta', delta: 'Okay' }));
    act(() => peer.channel.emit({ type: 'session.started' }));
    const contexts = () => peer.channel.sent.filter((e) => e.type === 'session.thinking.append').map((e) => e.event_id.split('_')[0]);
    expect(contexts()).toEqual([]);
    await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
    expect(contexts()).toEqual(['context', 'recap']);
    expect(HOLD_CONTEXT_MS).toBeLessThanOrEqual(4_000);
  });

  it("the call's end says who asked for it: the X, or no one on this side", async () => {
    const logged = [];
    const { result } = await started({ onAsk: vi.fn(), context: () => '', onSpeechLog: (e) => logged.push(e) });
    act(() => peer.channel.emit({ type: 'session.started' }));
    await act(() => result.current.hangUp());
    act(() => peer.channel.emit({ type: 'session.closed', reason: 'close_requested' }));
    expect(logged.find((e) => e.event === 'call_end')).toMatchObject({ reason: 'server:close_requested', by: 'hang_up' });
    logged.length = 0;
    await act(() => result.current.start());
    act(() => peer.channel.emit({ type: 'session.started' }));
    act(() => peer.channel.emit({ type: 'session.closed', reason: 'close_requested' }));
    expect(logged.find((e) => e.event === 'call_end')).toMatchObject({ reason: 'server:close_requested', by: null });
  });
});

// The owner's 05:49 call (2026-12-24): every line sent as 'Say exactly this now, once, and nothing more: "…"' came out
// in another timbre, a yes was acknowledged five times, and a watched send's report landed mid-request.
describe("the owner's 05:49 call: one channel, one phrasing, one floor", () => {
  const live = async (options = {}) => {
    const hook = await started({ context: () => '', ...options });
    act(() => peer.channel.emit({ type: 'session.started' }));
    act(() => peer.channel.emit({ type: 'session.output_transcript.delta', delta: 'Hi.' }));
    await act(async () => { await vi.advanceTimersByTimeAsync(3_000); });
    return hook;
  };

  it("a line of ours while a delegation is open is that delegation's commentary; with none open, a plain instruction", async () => {
    let finish;
    const onAsk = vi.fn(() => new Promise((res) => { finish = res; }));
    const hook = await live({ onAsk });
    act(() => {
      peer.channel.emit({ type: 'session.input_transcript.delta', delta: 'Yes, send it.' });
      peer.channel.emit({ type: 'session.delegation.created', delegation: { id: 'item_g', target: 'client' } });
    });
    await act(async () => { await vi.advanceTimersByTimeAsync(800); });
    expect(onAsk).toHaveBeenCalled();
    act(() => { hook.result.current.tell('Tell the person: OK, sending it.', { source: 'grace', priority: 2, said: 'OK, sending it.', line: 'OK, sending it.' }); });
    await act(async () => { await vi.advanceTimersByTimeAsync(3_000); });
    const grace = peer.channel.sent.find((e) => e.content === 'OK, sending it.');
    expect(grace).toMatchObject({ type: 'session.commentary.append', delegation_id: 'item_g' });
    expect(peer.channel.sent.some((e) => /exactly|once, and nothing more/.test(String(e.content)))).toBe(false);
    await act(async () => { finish(''); await vi.advanceTimersByTimeAsync(5_000); });
    act(() => { hook.result.current.tell('Tell the person: Claude agreed.', { source: 'step-loop', priority: 2, said: 'Claude agreed.', line: 'Claude agreed.' }); });
    await act(async () => { await vi.advanceTimersByTimeAsync(3_000); });
    expect(peer.channel.sent.find((e) => String(e.content).includes('Claude agreed.'))).toMatchObject({ type: 'session.instructions.append', delegation_id: null, content: 'Tell the person: Claude agreed.' });
  });

  it('a background report waits while the person is mid-request, and drops once a newer request is made', async () => {
    const onAsk = vi.fn(async () => 'Typed it.');
    const hook = await live({ onAsk });
    act(() => peer.channel.emit({ type: 'session.input_transcript.delta', delta: 'Can you type the following as well? ' }));
    act(() => { hook.result.current.tell('Tell the person: Claude is done.', { source: 'step-loop', priority: 2, said: 'Claude is done.', background: true }); });
    await act(async () => { await vi.advanceTimersByTimeAsync(2_000); });
    expect(peer.channel.sent.some((e) => String(e.content).includes('Claude is done.'))).toBe(false);
    act(() => peer.channel.emit({ type: 'session.input_transcript.delta', delta: 'Bring the blue folder.' }));
    act(() => peer.channel.emit({ type: 'session.delegation.created', delegation: { id: 'item_n', target: 'client' } }));
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    expect(onAsk).toHaveBeenCalled();
    expect(peer.channel.sent.some((e) => String(e.content).includes('Claude is done.'))).toBe(false);
  });

  it('a background report with the floor free is said', async () => {
    const hook = await live({ onAsk: vi.fn() });
    act(() => { hook.result.current.tell('Tell the person: Claude is done.', { source: 'step-loop', priority: 2, said: 'Claude is done.', background: true }); });
    await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
    expect(peer.channel.sent.at(-1)).toMatchObject({ type: 'session.instructions.append', content: 'Tell the person: Claude is done.' });
  });

  it("while the run waits on the person's yes, GPT-Live's own reply plays unheard", async () => {
    const logged = [];
    let waiting = true;
    await live({ onAsk: vi.fn(), waitingOnYes: () => waiting, onSpeechLog: (e) => logged.push(e) });
    act(() => peer.channel.emit({ type: 'session.input_transcript.delta', delta: 'Can you please send it' }));
    await act(async () => { await vi.advanceTimersByTimeAsync(1_500); });
    act(() => peer.channel.emit({ type: 'session.output_transcript.delta', delta: 'Sure! Sending it now.' }));
    expect(logged.filter((e) => e.event === 'reply_held')).toHaveLength(1);
    waiting = false;
    await act(async () => { await vi.advanceTimersByTimeAsync(3_000); });
    act(() => peer.channel.emit({ type: 'session.input_transcript.delta', delta: 'Thanks.' }));
    await act(async () => { await vi.advanceTimersByTimeAsync(1_500); });
    act(() => peer.channel.emit({ type: 'session.output_transcript.delta', delta: 'You are welcome.' }));
    expect(logged.filter((e) => e.event === 'reply_held')).toHaveLength(1);
  });
});

// The owner's 06:37 call (2026-12-24; made-up words): an old answer was retried, given up on and played 19 s late after
// the person had asked again, and their new request was never handed over; "Hmm" joined the next request.
describe("the owner's 06:37 call", () => {
  it('fillers ("hmm", "uh", "um") come out of the words handed over', async () => {
    const { withoutFillers } = await import('./useVoiceCall');
    expect(withoutFillers('Hmm Can you switch tabs to the one second to last')).toBe('Can you switch tabs to the one second to last');
    expect(withoutFillers('Uh, um... open the tab, hmm, the last one')).toBe('open the tab, the last one');
    expect(withoutFillers('Summer humming umbrella')).toBe('Summer humming umbrella');
    expect(requestFor({ pending: 'Hmm. Can you open Notes', parts: [] }, 0).request).toBe('Can you open Notes');
    expect(requestFor({ pending: 'Hmm.', parts: [] }, 0)).toEqual({ request: 'Hmm.', repeat: false });
    expect(undelegatedRequest([{ text: 'Hmm ', at: 5 }, { text: 'Can you open the tab', at: 6 }], 0)).toBe('Can you open the tab');
  });

  it('an answer not yet voiced is dropped once the person starts a newer request; its late replay hands that request over', async () => {
    const onAsk = vi.fn().mockResolvedValueOnce('The Terminal window shows three tabs.').mockResolvedValueOnce('Switched to the third tab.');
    await started({ onAsk, context: () => '' });
    act(() => {
      peer.channel.emit({ type: 'session.started' });
      peer.channel.emit({ type: 'session.input_transcript.delta', delta: 'Can you go to Terminal' });
      peer.channel.emit({ type: 'session.delegation.created', delegation: { id: 'item_o', target: 'client' } });
    });
    await act(async () => { await vi.advanceTimersByTimeAsync(800); });
    expect(onAsk).toHaveBeenCalledTimes(1);
    // Never voiced: retried, then given up on.
    await act(async () => { await vi.advanceTimersByTimeAsync(9_000); });
    act(() => peer.channel.emit({ type: 'session.input_transcript.delta', delta: 'Can you open the tab that is second to last' }));
    await act(async () => { await vi.advanceTimersByTimeAsync(3_000); });
    // GPT-Live voices the old answer late, in place of handing the new request over.
    act(() => peer.channel.emit({ type: 'session.output_transcript.delta', delta: 'The Terminal window shows three tabs.' }));
    await act(async () => { await vi.advanceTimersByTimeAsync(8_000); });
    expect(onAsk).toHaveBeenCalledTimes(2);
    expect(onAsk.mock.calls[1][0]).toBe('Can you open the tab that is second to last');
    const old = peer.channel.sent.filter((e) => String(e.content).includes('three tabs'));
    // Sent once and retried once, never queued again after the newer request.
    expect(old.filter((e) => e.type !== 'session.thinking.append').length).toBeLessThanOrEqual(2);
  });
});
