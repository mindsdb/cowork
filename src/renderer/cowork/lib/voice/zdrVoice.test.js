import { describe, expect, it, vi } from 'vitest';
import {
  ZDR_CACHE_MS, ZDR_RECHECK_RETRY_MS, ZDR_RECHECK_TRIES, ZDR_RECHECK_MS, bindZdrLatch, isVoiceZdrOff, isZdrRefusal, latchZdr, nextZdrRecheck, noteZdrRefusal, onVoiceZdrOff, onZdrRefusal, oncePerGap, releaseZdrLatch,
  setVoiceZdrOff, voiceServed, zdrEndsCall, zdrKnownOn, zdrLatchHolds, zdrRecheckWait, zdrRecheckWanted, zdrRefusalNotice,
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
  const later = 1000 + ZDR_CACHE_MS;

  it('holds for the account and org that was refused, not after a switch', () => {
    expect(zdrLatchHolds(latch, 'u1:org1')).toBe(true);
    expect(zdrLatchHolds(latch, 'u1:org2')).toBe(false);
    expect(zdrLatchHolds(latch, 'signed-out')).toBe(false);
    expect(zdrLatchHolds(null, 'u1:org1')).toBe(false);
  });

  it('made before the account loads, holds for the first account that does', () => {
    const early = latchZdr('signed-out', 1000);
    expect(latchZdr(null, 1000).scope).toBeNull();
    expect(zdrLatchHolds(early, 'signed-out')).toBe(true);
    expect(bindZdrLatch(early, 'signed-out')).toBe(early);
    const bound = bindZdrLatch(early, 'u1:org1');
    expect(bound).toEqual({ scope: 'u1:org1', refusedAt: 1000, onSeenAt: null });
    expect(zdrLatchHolds(bound, 'u1:org2')).toBe(false);
    expect(bindZdrLatch(latch, 'u2:org9')).toBe(latch);
  });

  it('keeps holding through a stale read that says off', () => {
    expect(releaseZdrLatch(latch, off, 1500, 'u1:org1')).toBe(latch);
    expect(releaseZdrLatch(latch, off, later - 1, 'u1:org1')).toBe(latch);
  });

  it('lets go once a read started after the cache expired says off, or names no ZDR', () => {
    expect(releaseZdrLatch(latch, off, later, 'u1:org1')).toBeNull();
    expect(releaseZdrLatch(latch, { mode: 'jev', zdr: false }, later, 'u1:org1')).toBeNull();
    expect(releaseZdrLatch(latch, { mode: 'jev' }, later, 'u1:org1')).toBeNull();
  });

  it('once a read knows ZDR is on, lifts only on an off read that started after it, with no cache wait', () => {
    const seen = releaseZdrLatch(latch, { zdr: true, zdrState: 'on' }, 2000, 'u1:org1');
    expect(seen).toEqual({ ...latch, onSeenAt: 2000 });
    expect(releaseZdrLatch(seen, { zdr: true }, 1800, 'u1:org1')).toBe(seen);
    expect(releaseZdrLatch(seen, { zdr: true }, 2600, 'u1:org1')).toEqual({ ...latch, onSeenAt: 2600 });
    // An older read (an app data refresh or a save started before) landing late keeps it.
    expect(releaseZdrLatch(seen, off, 1500, 'u1:org1')).toBe(seen);
    expect(releaseZdrLatch(seen, off, 2000, 'u1:org1')).toBe(seen);
    expect(releaseZdrLatch(seen, off, 2001, 'u1:org1')).toBeNull();
  });

  it('keeps holding on an unreadable state, no routing, or another account', () => {
    expect(releaseZdrLatch(latch, { zdr: true, zdrState: 'unknown' }, later, 'u1:org1')).toBe(latch);
    expect(releaseZdrLatch(latch, null, later, 'u1:org1')).toBe(latch);
    expect(releaseZdrLatch(latch, off, later, 'u2:org2')).toBe(latch);
    expect(releaseZdrLatch(null, off, later, 'u1:org1')).toBeNull();
  });
});

describe('zdrRecheckWait', () => {
  it('waits out the rest of the cache for a read that came too early', () => {
    const latch = latchZdr('u1:org1', 1000);
    expect(zdrRecheckWait(latch, 31_000)).toBe(1000 + ZDR_RECHECK_MS - 31_000);
    expect(zdrRecheckWait(latch, 1000 + ZDR_RECHECK_MS + 5)).toBe(0);
  });

  it('waits on nothing with no latch, or once ZDR was seen on', () => {
    expect(zdrRecheckWait(null, 5000)).toBe(0);
    expect(zdrRecheckWait({ ...latchZdr('u1:org1', 1000), onSeenAt: 2000 }, 5000)).toBe(0);
  });
});

describe('zdrRecheckWanted', () => {
  const latch = latchZdr('u1:org1', 1000);

  it('goes on while the latch holds for the account and org the read started for', () => {
    expect(zdrRecheckWanted(latch, 'u1:org1', 'u1:org1')).toBe(true);
    expect(zdrRecheckWanted(latchZdr(null, 1000), 'signed-out', 'signed-out')).toBe(true);
  });

  it('stops after a sign-out or org switch, or once the latch is gone', () => {
    expect(zdrRecheckWanted(latch, 'u1:org1', 'u1:org2')).toBe(false);
    expect(zdrRecheckWanted(latch, 'u1:org1', 'signed-out')).toBe(false);
    expect(zdrRecheckWanted(latch, 'u1:org2', 'u1:org2')).toBe(false);
    expect(zdrRecheckWanted(null, 'u1:org1', 'u1:org1')).toBe(false);
  });
});

describe('nextZdrRecheck', () => {
  it('tries again a little later each time, a few times', () => {
    expect(nextZdrRecheck(1)).toBe(ZDR_RECHECK_RETRY_MS);
    expect(nextZdrRecheck(2)).toBe(2 * ZDR_RECHECK_RETRY_MS);
    expect(nextZdrRecheck(ZDR_RECHECK_TRIES)).toBeNull();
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
