// Dictation in the composer (ENG-4630): the mic between the model picker and
// Send fills the message box with what the person says. Not a conversation:
// nothing is said back and nothing is sent. The session itself lives in
// dictationSession.js, which the "Talk to your Mac" widget shares.
//
// - `start()` asks for the microphone and opens the session.
// - `stop()` mutes the microphone at once, then closes the session; words still
//   on their way land until it confirms the close, or FINISH_WAIT_MS.
// - `onText(delta, fresh)` gets each piece of transcript; `fresh` is true for
//   the first piece after a pause, so the composer can start a new sentence.

import { useCallback, useEffect, useRef, useState, useInsertionEffect } from 'react';
import { createDictationSession } from './dictationSession';

export { FINISH_WAIT_MS, UTTERANCE_GAP_MS } from './dictationSession';

/* `text` with the dictated `delta` added. A fresh utterance drops the delta's
   leading space and is set off from what is there by one space; within one,
   deltas join as they come. */
export function joinDictated(text, delta, fresh) {
  const current = String(text ?? '');
  let piece = String(delta ?? '');
  if (!fresh) return current + piece;
  piece = piece.trimStart();
  if (!piece) return current;
  if (!current || /\s$/.test(current)) return current + piece;
  return `${current} ${piece}`;
}

// idle | starting | listening | finishing
export function useDictation({ onText, mode = 'dictation', onMeter }) {
  const [phase, setPhase] = useState('idle');
  const [error, setError] = useState('');
  const onTextRef = useRef(onText);
  const onMeterRef = useRef(onMeter);
  useInsertionEffect(() => {
    onTextRef.current = onText;
    onMeterRef.current = onMeter;
  });
  const sessionRef = useRef(null);

  useEffect(() => {
    const session = createDictationSession({
      mode,
      onText: (delta, fresh) => onTextRef.current?.(delta, fresh),
      onPhase: setPhase,
      onError: setError,
      onMeter: (meter) => onMeterRef.current?.(meter),
    });
    sessionRef.current = session;
    // Leaving the composer ends dictation and frees the microphone.
    return () => {
      session.dispose();
      if (sessionRef.current === session) sessionRef.current = null;
    };
  }, [mode]);

  const start = useCallback(() => sessionRef.current?.start() ?? Promise.resolve(), []);
  const stop = useCallback(() => { void sessionRef.current?.stop(); }, []);
  const toggle = useCallback(() => {
    const session = sessionRef.current;
    if (!session) return;
    if (session.open) void session.stop();
    else if (!session.active) void session.start();
  }, []);

  return { phase, error, start, stop, toggle, active: phase !== 'idle' };
}
