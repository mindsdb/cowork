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

/* After a refusal, voice stays hidden for this account and org (`scope`) until a settings read that
   started once the server's cache expired says ZDR is off. */
export function latchZdr(scope, now) {
  return { scope, refusedAt: now };
}

export function zdrLatchHolds(latch, scope) {
  return Boolean(latch) && latch.scope === scope;
}

/** The latch after a settings read that started at `readStartedAt` and reported `routing`. */
export function releaseZdrLatch(latch, routing, readStartedAt) {
  if (!latch || !routing || typeof routing !== 'object') return latch;
  const fresh = readStartedAt >= latch.refusedAt + ZDR_CACHE_MS;
  const off = routing.zdr === false && (routing.zdrState === undefined || routing.zdrState === 'off');
  return fresh && off ? null : latch;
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
