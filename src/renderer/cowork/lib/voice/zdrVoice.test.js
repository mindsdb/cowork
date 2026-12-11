import { describe, expect, it, vi } from 'vitest';
import {
  isZdrRefusal, noteVoiceZdrOff, noteZdrRefusal, onVoiceZdrOff, onZdrRefusal, oncePerGap, voiceServed, zdrEndsCall, zdrKnownOn,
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

describe('zdrKnownOn', () => {
  it('is ZDR read as on, not an unreadable state', () => {
    expect(zdrKnownOn(ON)).toBe(true);
    expect(zdrKnownOn(UNKNOWN)).toBe(false);
    expect(zdrKnownOn(OFF)).toBe(false);
    expect(zdrKnownOn(null)).toBe(false);
  });
});

describe('zdrEndsCall', () => {
  it('ends a live call once ZDR is known on', () => {
    expect(zdrEndsCall(zdrKnownOn(ON), 'live')).toBe(true);
    expect(zdrEndsCall(true, 'live')).toBe(true);
  });

  it('keeps a call through an unreadable ZDR state', () => {
    expect(zdrEndsCall(zdrKnownOn(UNKNOWN), 'live')).toBe(false);
  });

  it('leaves a call that is starting, ending, ended or not there to the rest', () => {
    expect(['idle', 'starting', 'ending', 'ended'].map((phase) => zdrEndsCall(true, phase))).toEqual([false, false, false, false]);
    expect(zdrEndsCall(false, 'live')).toBe(false);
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
