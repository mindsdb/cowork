// Electron emits before-quit again when we resume quitting after cleanup.
// Only that final event may proceed without waiting.
export function createQuitDrain(drain: () => Promise<void>, quit: () => void, report: (err: unknown) => void) {
  let phase: 'idle' | 'draining' | 'finished' = 'idle';

  async function finish() {
    try {
      await drain();
    } catch (err) {
      report(err);
    } finally {
      phase = 'finished';
      quit();
    }
  }

  return {
    started: () => phase !== 'idle',
    beforeQuit(event: { preventDefault(): void }) {
      if (phase === 'finished') return;
      event.preventDefault();
      if (phase === 'draining') return;
      phase = 'draining';
      void finish();
    },
  };
}
