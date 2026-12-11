import { describe, expect, it, vi } from 'vitest';
import {
  isZdrRefusal, noteVoiceZdrOff, noteZdrRefusal, onVoiceZdrOff, onZdrRefusal, oncePerGap, voiceServed, zdrCallEndedKey, zdrEndsCall,
} from './zdrVoice';

const ON = { mode: 'off', zdr: true, zdrState: 'on' };
const UNKNOWN = { mode: 'off', zdr: true, zdrState: 'unknown' };
const OFF = { mode: 'jev', zdr: false, zdrState: 'off' };

describe('voiceServed', () => {
  it('follows /voice/status while settings report no ZDR', () => {
    expect(voiceServed(true, OFF)).toBe(true);
    expect(voiceServed(true, null)).toBe(true);
    expect(voiceServed(false, OFF)).toBe(false);
  });

  it('is off as soon as settings report ZDR on or unreadable, whatever the last status said', () => {
    expect(voiceServed(true, ON)).toBe(false);
    expect(voiceServed(true, UNKNOWN)).toBe(false);
  });
});

describe('zdrEndsCall', () => {
  it('ends a call that holds the line once ZDR is reported', () => {
    expect(['starting', 'live', 'ending'].map((phase) => zdrEndsCall(ON, phase))).toEqual([true, true, true]);
    expect(zdrEndsCall(UNKNOWN, 'live')).toBe(true);
  });

  it('leaves no call, an ended card, and any call without ZDR alone', () => {
    expect(zdrEndsCall(ON, 'idle')).toBe(false);
    expect(zdrEndsCall(ON, 'ended')).toBe(false);
    expect(zdrEndsCall(OFF, 'live')).toBe(false);
    expect(zdrEndsCall(null, 'live')).toBe(false);
  });
});

describe('zdrCallEndedKey', () => {
  it('names ZDR only when it is known to be on', () => {
    expect(zdrCallEndedKey(ON)).toBe('voiceCall.endedZdr');
    expect(zdrCallEndedKey(UNKNOWN)).toBe('voiceCall.endedUnavailable');
  });
});

describe('isZdrRefusal', () => {
  it('reads the zdr_restricted code off an error or a turn failure', () => {
    expect(isZdrRefusal(Object.assign(new Error('no'), { code: 'zdr_restricted' }))).toBe(true);
    expect(isZdrRefusal({ code: 'zdr_restricted' })).toBe(true);
    expect(isZdrRefusal({ code: 'model_restricted' })).toBe(false);
    expect(isZdrRefusal(null)).toBe(false);
  });
});

describe('oncePerGap', () => {
  it('runs a burst once, then again after the gap', () => {
    let now = 0;
    const fn = vi.fn();
    const run = oncePerGap(fn, 10_000, () => now);
    run();
    now = 4000;
    run();
    run();
    expect(fn).toHaveBeenCalledTimes(1);
    now = 10_000;
    run();
    expect(fn).toHaveBeenCalledTimes(2);
  });
});

describe('the ZDR refusal signal', () => {
  it('reaches each listener until it unsubscribes', () => {
    const heard = vi.fn();
    const stop = onZdrRefusal(heard);
    noteZdrRefusal();
    stop();
    noteZdrRefusal();
    expect(heard).toHaveBeenCalledTimes(1);
  });

  it('is apart from the ZDR-off signal', () => {
    const refused = vi.fn();
    const off = vi.fn();
    const stops = [onZdrRefusal(refused), onVoiceZdrOff(off)];
    noteVoiceZdrOff();
    stops.forEach((stop) => stop());
    expect(refused).not.toHaveBeenCalled();
    expect(off).toHaveBeenCalledTimes(1);
  });
});
