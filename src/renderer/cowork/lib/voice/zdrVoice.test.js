import { describe, expect, it, vi } from 'vitest';
import {
  ZDR_CACHE_MS, isVoiceZdrOff, isZdrRefusal, latchZdr, noteZdrRefusal, onVoiceZdrOff, onZdrRefusal, oncePerGap, releaseZdrLatch,
  setVoiceZdrOff, voiceServed, zdrEndsCall, zdrKnownOn, zdrLatchHolds, zdrRefusalNotice,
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

  it('counts an older server\'s zdr with no state as on', () => {
    expect(zdrKnownOn({ mode: 'off', zdr: true })).toBe(true);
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

describe('zdrRefusalNotice', () => {
  it("uses a voice step's own message, which names ZDR only when it was read as on", () => {
    const neutral = "Voice calls aren't available right now.";
    expect(zdrRefusalNotice({ code: 'zdr_restricted', message: neutral, voice: true }, 'ZDR is on.')).toBe(neutral);
  });

  it("falls back for a turn's refusal or a voice one with no message", () => {
    expect(zdrRefusalNotice({ code: 'zdr_restricted', message: "no 'sonnet' under ZDR" }, 'ZDR is on.')).toBe('ZDR is on.');
    expect(zdrRefusalNotice({ code: 'zdr_restricted', voice: true }, 'ZDR is on.')).toBe('ZDR is on.');
  });
});

describe('the ZDR latch', () => {
  const latch = latchZdr('u1:org1', 1000);
  const off = { mode: 'jev', zdr: false, zdrState: 'off' };

  it('holds for the account and org that was refused, not after a switch', () => {
    expect(zdrLatchHolds(latch, 'u1:org1')).toBe(true);
    expect(zdrLatchHolds(latch, 'u1:org2')).toBe(false);
    expect(zdrLatchHolds(latch, 'signed-out')).toBe(false);
    expect(zdrLatchHolds(null, 'u1:org1')).toBe(false);
  });

  it('keeps holding through a stale read that says off', () => {
    expect(releaseZdrLatch(latch, off, 1500)).toBe(latch);
    expect(releaseZdrLatch(latch, off, 1000 + ZDR_CACHE_MS - 1)).toBe(latch);
  });

  it('lets go once a read started after the cache expired says off', () => {
    expect(releaseZdrLatch(latch, off, 1000 + ZDR_CACHE_MS)).toBeNull();
    expect(releaseZdrLatch(latch, { mode: 'jev', zdr: false }, 1000 + ZDR_CACHE_MS)).toBeNull();
  });

  it('keeps holding while a fresh read says on, unreadable, or nothing', () => {
    const later = 1000 + ZDR_CACHE_MS;
    expect(releaseZdrLatch(latch, { zdr: true, zdrState: 'on' }, later)).toBe(latch);
    expect(releaseZdrLatch(latch, { zdr: true, zdrState: 'unknown' }, later)).toBe(latch);
    expect(releaseZdrLatch(latch, { mode: 'jev' }, later)).toBe(latch);
    expect(releaseZdrLatch(latch, null, later)).toBe(latch);
    expect(releaseZdrLatch(null, off, later)).toBeNull();
  });
});

describe('the ZDR refusal signal', () => {
  it('reaches each listener with the failure until it unsubscribes', () => {
    const heard = vi.fn();
    const stop = onZdrRefusal(heard);
    noteZdrRefusal({ code: 'zdr_restricted' });
    stop();
    noteZdrRefusal({ code: 'zdr_restricted' });
    expect(heard).toHaveBeenCalledTimes(1);
    expect(heard).toHaveBeenCalledWith({ code: 'zdr_restricted' });
  });
});

describe('the voice-off state', () => {
  it('tells listeners only when it turns on, and holds the state', () => {
    const off = vi.fn();
    const stop = onVoiceZdrOff(off);
    setVoiceZdrOff(true);
    setVoiceZdrOff(true);
    expect(isVoiceZdrOff()).toBe(true);
    setVoiceZdrOff(false);
    expect(isVoiceZdrOff()).toBe(false);
    stop();
    expect(off).toHaveBeenCalledTimes(1);
  });
});
