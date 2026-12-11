// Zero data retention and voice (ENG-5272): settings' `routing.zdr` hides calls and
// dictation as soon as it arrives, without waiting for the next /voice/status read.

import { jevOffForZdr, zdrUnknown } from '../settingsTransform';

export const ZDR_RESTRICTED_CODE = 'zdr_restricted';
// A burst of ZDR refusals refetches settings once in this window.
export const ZDR_REFETCH_GAP_MS = 10_000;

/** Voice is served where /voice/status says so and settings don't report ZDR (on or unreadable). */
export function voiceServed(statusAvailable, routing) {
  return Boolean(statusAvailable) && !jevOffForZdr(routing);
}

/** Whether ZDR ends the call in `phase`: one still holding the line once settings report ZDR. */
export function zdrEndsCall(routing, phase) {
  // Same test as useVoiceCall's voiceCallRunning, kept here so api.js can import this file.
  return jevOffForZdr(routing) && phase !== 'idle' && phase !== 'ended';
}

/** The chat key for the ended call's line; an unreadable ZDR state doesn't name ZDR. */
export function zdrCallEndedKey(routing) {
  return zdrUnknown(routing) ? 'voiceCall.endedUnavailable' : 'voiceCall.endedZdr';
}

/** Whether a refusal (an error or a turn's failure event) was for ZDR. */
export const isZdrRefusal = (failure) => failure?.code === ZDR_RESTRICTED_CODE;

/** Runs `fn` at once, then ignores calls for `gapMs`, so a burst runs it once. */
export function oncePerGap(fn, gapMs = ZDR_REFETCH_GAP_MS, now = () => Date.now()) {
  let last = -Infinity;
  return () => {
    const at = now();
    if (at - last < gapMs) return;
    last = at;
    fn();
  };
}

function signal() {
  const listeners = new Set();
  return {
    note: () => listeners.forEach((listener) => listener()),
    on: (listener) => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}

// A ZDR refusal anywhere (a turn, a call, dictation) tells the app to refetch settings.
const refusals = signal();
export const noteZdrRefusal = refusals.note;
export const onZdrRefusal = refusals.on;

// Settings now report ZDR: a running dictation stops, like the call (App notes it).
const voiceOff = signal();
export const noteVoiceZdrOff = voiceOff.note;
export const onVoiceZdrOff = voiceOff.on;
