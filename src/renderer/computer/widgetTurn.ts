// The widget's voice, and its typed requests (ENG-5748). The widget is a
// display and control surface: typed requests run in main (computer-turn.ts),
// which holds the server's token and the window proof, and voice is the app's
// own voice call, run by the app's window. Models come from the providers
// Cowork already has configured.

/** Whether the widget may listen: the server's /computer/status says so
    (`voice_available`; it applies the voice call's rule: MindsHub, not under
    ZDR). A status it can't read, or an older server, means no: the widget
    takes typed requests only. */
export function widgetVoiceAvailable(status?: { voice_available?: boolean } | null) {
  return status?.voice_available === true;
}

/** A stand-in AnalyserNode whose every bin reads `level()` (0..1), so the
    app's VoiceWaves can draw the call's levels sent from the app's window. */
export function levelMeter(level: () => number) {
  return {
    getByteFrequencyData(buffer: Uint8Array) {
      const v = Math.round(Math.min(1, Math.max(0, level())) * 255 / 2.6);
      buffer.fill(v);
    },
  };
}
