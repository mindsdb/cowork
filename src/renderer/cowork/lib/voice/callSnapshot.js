// The voice call as the "Talk to your Mac" widget shows it (ENG-5748): its
// phase, the microphone, who is speaking, the last lines, and each voice's
// level (0..1) for the widget's wave and rings.

const buffer = new Uint8Array(128);

/** A voice's level from its AnalyserNode, 0..1; 0 without one. */
export function levelOf(analyser) {
  if (!analyser?.getByteFrequencyData) return 0;
  analyser.getByteFrequencyData(buffer);
  let sum = 0;
  for (let i = 0; i < buffer.length; i += 1) sum += buffer[i];
  return Math.min(1, (sum / buffer.length / 255) * 2.6);
}

const PHASES = new Set(['idle', 'starting', 'live', 'ending', 'ended']);

export function callSnapshot(call, handsFree = false) {
  const meters = call?.meters?.current || {};
  return {
    phase: PHASES.has(call?.phase) ? call.phase : 'idle',
    micOn: Boolean(call?.micOn),
    handsFree: Boolean(handsFree),
    agentSpeaking: Boolean(call?.agentSpeaking),
    working: Boolean(call?.working),
    user: String(call?.captions?.user || ''),
    agent: String(call?.captions?.agent || ''),
    userLevel: call?.micOn ? levelOf(meters.user) : 0,
    agentLevel: levelOf(meters.agent),
    notice: String(call?.notice || ''),
  };
}
