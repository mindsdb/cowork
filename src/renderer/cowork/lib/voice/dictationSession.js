// A listen-only voice session (ENG-4630), shared by the composer's dictation
// (useDictation) and the "Talk to your Mac" widget (ENG-5748, `mode:
// 'computer'`). It is the voice call's lane (GPT-Live through MindsHub
// Inference): the server gives the session a prompt that keeps it silent, and
// the app reads only the person's live transcript
// (`session.input_transcript.delta`) and never plays the session's audio.
//
// - `start()` asks for the microphone and opens the session.
// - `stop()` mutes the microphone at once, then closes the session; words still
//   on their way (the transcript trails the audio) land until it confirms the
//   close, or FINISH_WAIT_MS. It resolves once the session is gone.
// - `dispose()` drops it at once (the component unmounts).
// - `onText(delta, fresh)` gets each piece of transcript; `fresh` is true for
//   the first piece after a pause. `onPhase` gets idle | starting | listening
//   | finishing; `onError` a line for a start that failed; `onMeter` an
//   AnalyserNode on the microphone (or null), for a live level.

import { startVoiceSession } from '../../api';
import { closeAbandoned, voiceStartFailure } from './useVoiceCall';
import { isVoiceZdrOff, onVoiceZdrOff } from './zdrVoice';

const CHANNEL = 'oai-events';
// How long after the last word a new one starts a new utterance.
export const UTTERANCE_GAP_MS = 1200;
// How long a stop waits for the last words and the session's close.
export const FINISH_WAIT_MS = 3000;

/* An AnalyserNode on the microphone, or null without Web Audio. */
function meterFor(microphone) {
  try {
    const Ctx = globalThis.AudioContext || globalThis.webkitAudioContext;
    if (!Ctx) return null;
    const ctx = new Ctx();
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 256;
    ctx.createMediaStreamSource(microphone).connect(analyser);
    // Closing a context twice rejects (InvalidStateError): only an open one, and never unhandled.
    analyser.closeContext = () => {
      if (ctx.state === 'closed') return;
      try { ctx.close().catch(() => {}); } catch { /* already closing */ }
    };
    return analyser;
  } catch {
    return null;
  }
}

export function createDictationSession({ mode = 'dictation', onText, onPhase, onError, onMeter } = {}) {
  let session = null;
  let unsubscribeZdr = null;
  const waiters = new Set();

  const settle = () => {
    for (const resolve of waiters) resolve();
    waiters.clear();
  };

  const cleanup = (owner) => {
    const current = owner || session;
    if (!current) return;
    clearTimeout(current.finishTimer);
    current.microphone?.getTracks().forEach((t) => t.stop());
    current.meter?.closeContext?.();
    try { current.channel?.close(); } catch { /* already closed */ }
    try { current.peer?.close(); } catch { /* already closed */ }
    if (session === current) {
      session = null;
      onMeter?.(null);
      onPhase?.('idle');
      settle();
    }
  };

  const stop = () => {
    const current = session;
    if (!current) return Promise.resolve();
    const done = new Promise((resolve) => waiters.add(resolve));
    if (current.finishing) return done;
    current.finishing = true;
    current.microphone?.getAudioTracks().forEach((t) => { t.enabled = false; });
    if (!current.channel || current.channel.readyState !== 'open') {
      // Still starting: forget it here; start() closes what the server made.
      session = null;
      current.microphone?.getTracks().forEach((t) => t.stop());
      current.meter?.closeContext?.();
      onMeter?.(null);
      onPhase?.('idle');
      settle();
      return done;
    }
    onPhase?.('finishing');
    try { current.channel.send(JSON.stringify({ type: 'session.close' })); } catch { cleanup(current); return done; }
    current.finishTimer = setTimeout(() => cleanup(current), FINISH_WAIT_MS);
    return done;
  };

  const onEvent = (owner, event) => {
    switch (event?.type) {
      case 'session.started':
        if (session === owner && !owner.finishing) {
          onPhase?.('listening');
          // ZDR came on while it started: it stops as soon as it can.
          if (isVoiceZdrOff()) void stop();
        }
        break;
      case 'session.input_transcript.delta': {
        const delta = String(event.delta || '');
        if (!delta) break;
        const now = Date.now();
        const fresh = !owner.lastWordAt || now - owner.lastWordAt > UTTERANCE_GAP_MS;
        owner.lastWordAt = now;
        onText?.(delta, fresh);
        break;
      }
      case 'session.closed':
        cleanup(owner);
        break;
      case 'error':
        console.warn('[dictation] error', event.error);
        break;
      default:
    }
  };

  const start = async () => {
    if (session) return;
    onError?.('');
    onPhase?.('starting');
    const mine = { peer: new RTCPeerConnection(), lastWordAt: 0 };
    session = mine;
    try {
      const microphone = await navigator.mediaDevices.getUserMedia({ audio: true });
      mine.microphone = microphone;
      if (session !== mine) { cleanup(mine); return; }
      if (onMeter) {
        mine.meter = meterFor(microphone);
        onMeter(mine.meter);
      }
      microphone.getAudioTracks().forEach((t) => mine.peer.addTrack(t, microphone));
      // The event channel exists before the offer, so it is negotiated with it.
      const channel = mine.peer.createDataChannel(CHANNEL);
      mine.channel = channel;
      channel.addEventListener('message', ({ data }) => {
        let event;
        try { event = JSON.parse(data); } catch { return; }
        onEvent(mine, event);
      });
      channel.addEventListener('close', () => cleanup(mine));
      await mine.peer.setLocalDescription(await mine.peer.createOffer());
      if (mine.peer.iceGatheringState !== 'complete') {
        await new Promise((resolve) => {
          const done = () => { if (mine.peer.iceGatheringState === 'complete') { mine.peer.removeEventListener('icegatheringstatechange', done); resolve(); } };
          mine.peer.addEventListener('icegatheringstatechange', done);
          setTimeout(resolve, 5000);
        });
      }
      if (session !== mine) { cleanup(mine); return; }
      const created = await startVoiceSession(mine.peer.localDescription.sdp, undefined, mode);
      if (session !== mine) {
        // Stopped while the session was made: it holds one of the person's
        // open sessions at inference until it is closed.
        mine.microphone?.getTracks().forEach((t) => t.stop());
        void closeAbandoned(mine, created?.transport?.sdp);
        return;
      }
      await mine.peer.setRemoteDescription({ type: 'answer', sdp: created.transport.sdp });
    } catch (err) {
      const stillMine = session === mine;
      cleanup(mine);
      if (stillMine) onError?.(voiceStartFailure(err));
    }
  };

  // ZDR known on (or refused) stops it once open; one still starting stops when it opens (ENG-5272).
  unsubscribeZdr = onVoiceZdrOff(() => {
    if (session?.channel?.readyState === 'open') void stop();
  });

  const dispose = () => {
    unsubscribeZdr?.();
    unsubscribeZdr = null;
    const current = session;
    if (!current) return;
    session = null;
    if (current.channel?.readyState === 'open') {
      try { current.channel.send(JSON.stringify({ type: 'session.close' })); } catch { /* closing anyway */ }
    }
    current.microphone?.getTracks().forEach((t) => t.stop());
    current.meter?.closeContext?.();
    settle();
    setTimeout(() => {
      try { current.channel?.close(); } catch { /* already closed */ }
      try { current.peer?.close(); } catch { /* already closed */ }
    }, 500);
  };

  return {
    start,
    stop,
    dispose,
    /** Starting or listening, and not yet finishing. */
    get open() { return Boolean(session) && !session.finishing; },
    get active() { return Boolean(session); },
  };
}
