// The action orb's "think" (voice-aim.ts): while the step picker, Jev, a stuck step's consult or a compose is working,
// the orb shows its turning dashes where it is, or beside the bear orb when it hasn't left; when the answer comes
// back, that ends. Overlapping calls show it once: it starts with the first and ends with the last.

/**
 * @param {(stage: 'think' | 'clear') => unknown} aimStage - main's aim_stage op
 * @returns {(fn: Function) => Function} wraps an async call so the orb thinks while it runs
 */
export function createAimThinking(aimStage) {
  let working = 0;
  const tell = (stage) => { try { void Promise.resolve(aimStage(stage)).catch(() => {}); } catch { /* the orb is no reason to fail */ } };
  return (fn) => async (...args) => {
    working += 1;
    if (working === 1) tell('think');
    try {
      return await fn(...args);
    } finally {
      working -= 1;
      if (working === 0) tell('clear');
    }
  };
}
