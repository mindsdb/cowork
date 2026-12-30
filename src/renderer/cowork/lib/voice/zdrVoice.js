// Zero data retention and voice (ENG-5272): settings' `routing.zdr` hides calls and
// dictation as soon as it arrives, without waiting for the next /voice/status read.

import { jevOffForZdr, zdrUnknown } from '../settingsTransform';

export const ZDR_RESTRICTED_CODE = 'zdr_restricted';
// A burst of ZDR refusals refetches settings once in this window.
export const ZDR_REFETCH_GAP_MS = 10_000;
// cowork-server caches the ZDR read per caller up to 60 s, so a read before this is likely stale.
export const ZDR_CACHE_MS = 60_000;
// One more settings and voice-status read this long after a refusal, once that cache has expired.
export const ZDR_RECHECK_MS = 65_000;

/** Voice is served where /voice/status says so and settings don't report ZDR (on or unreadable). */
export function voiceServed(statusAvailable, routing) {
  return Boolean(statusAvailable) && !jevOffForZdr(routing);
}

/** Whether settings know ZDR is on; an unreadable state hides voice but never ends a call.
    An older server sends `zdr` without `zdrState`, which counts as on. */
export function zdrKnownOn(routing) {
  return jevOffForZdr(routing) && !zdrUnknown(routing);
}

/** Whether ZDR ends the call in `phase`: a live one, once ZDR is known on or a request was refused for it.
    One still starting is left to the server, which refuses it under ZDR. */
export function zdrEndsCall(knownOn, phase) {
  return Boolean(knownOn) && phase === 'live';
}

/** Whether a refusal (an error or a turn's failure event) was for ZDR. */
export const isZdrRefusal = (failure) => failure?.code === ZDR_RESTRICTED_CODE;

/** The ended call's line for a refusal: a voice step's own message, which names ZDR only when it was
    read as on, else `fallback` (a turn's refusal means ZDR is on). */
export function zdrRefusalNotice(failure, fallback) {
  return (failure?.voice && failure.message) || fallback;
}

/* After a refusal, voice stays hidden for this account and org (`scope`) until a read says ZDR is off:
   one that started after a read that knew ZDR was on (`onSeenAt`), or else once the server's cache
   expired. A refusal before the account is known holds for the first account that loads. */
const unbound = (scope) => !scope || scope === 'signed-out';

export function latchZdr(scope, now) {
  return { scope: unbound(scope) ? null : scope, refusedAt: now, onSeenAt: null };
}

/** Ties a latch made before the account was known to the first account that loads. */
export function bindZdrLatch(latch, scope) {
  return latch && latch.scope === null && !unbound(scope) ? { ...latch, scope } : latch;
}

export function zdrLatchHolds(latch, scope) {
  return Boolean(latch) && (latch.scope === null || latch.scope === scope);
}

/** The latch after a settings read for `scope` that started at `readStartedAt` and reported `routing`.
    No `zdr` (nothing runs on MindsHub) counts as off; an older read landing late never lifts it. */
export function releaseZdrLatch(latch, routing, readStartedAt, scope) {
  if (!latch || !routing || typeof routing !== 'object') return latch;
  if (!zdrLatchHolds(latch, scope)) return latch;
  if (zdrKnownOn(routing)) {
    return latch.onSeenAt !== null && latch.onSeenAt >= readStartedAt ? latch : { ...latch, onSeenAt: readStartedAt };
  }
  if (jevOffForZdr(routing)) return latch;
  if (latch.onSeenAt !== null) return readStartedAt > latch.onSeenAt ? null : latch;
  return readStartedAt >= latch.refusedAt + ZDR_CACHE_MS ? null : latch;
}

/** How long to wait to read again when a latch still holds after a read that came too early
    (before the server's cache expired); 0 when it isn't waiting on that. */
export function zdrRecheckWait(latch, now) {
  if (!latch || latch.onSeenAt !== null) return 0;
  return Math.max(0, latch.refusedAt + ZDR_RECHECK_MS - now);
}

/** Whether a re-check still has work: its latch holds for the account and org now, and that is the
    one the read started for. A sign-out or org switch stops it. */
export function zdrRecheckWanted(latch, scopeAtStart, scopeNow) {
  return zdrLatchHolds(latch, scopeNow) && scopeAtStart === scopeNow;
}

// A re-check that couldn't read settings tries again, a few times, a little later each time.
export const ZDR_RECHECK_TRIES = 4;
export const ZDR_RECHECK_RETRY_MS = 30_000;
/** How long until the next re-check after `failed` failed ones, or null to stop. */
export function nextZdrRecheck(failed) {
  return failed < ZDR_RECHECK_TRIES ? ZDR_RECHECK_RETRY_MS * failed : null;
}

/** Runs `fn` at once, then ignores calls for `gapMs`, so a burst runs it once. */
export function oncePerGap(fn, gapMs = ZDR_REFETCH_GAP_MS, now = () => Date.now()) {
  let last = -Infinity;
  return (...args) => {
    const at = now();
    if (at - last < gapMs) return;
    last = at;
    fn(...args);
  };
}

function signal() {
  const listeners = new Set();
  return {
    note: (detail) => listeners.forEach((listener) => listener(detail)),
    on: (listener) => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}

// A ZDR refusal anywhere (a turn, a call, dictation) reaches the app with the failure.
const refusals = signal();
export const noteZdrRefusal = refusals.note;
export const onZdrRefusal = refusals.on;

// Whether voice is held off for ZDR now (known on, or refused); turning on stops a running dictation.
const voiceOff = signal();
let voiceZdrOff = false;
export function setVoiceZdrOff(off) {
  const turnedOn = off && !voiceZdrOff;
  voiceZdrOff = Boolean(off);
  if (turnedOn) voiceOff.note();
}
export const isVoiceZdrOff = () => voiceZdrOff;
export const onVoiceZdrOff = voiceOff.on;
