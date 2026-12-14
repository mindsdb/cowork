// The person's saved doc themes as every open doc pane shares them
// (components/doc/docThemesStore.js reads and writes them). No imports, so
// sign-out and organization switches can drop them without loading the API.
const INITIAL = Object.freeze({ status: 'idle', themes: [] });
const listeners = new Set();
let state = INITIAL;
// Bumped by every reset: a read started before it must not land after it.
let generation = 0;

export const getDocThemes = () => state;
export const docThemesGeneration = () => generation;

export function subscribeDocThemes(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** Publish `next`, unless a reset came since `from`; says whether it landed. */
export function publishDocThemes(next, from) {
  if (from !== generation) return false;
  state = next;
  listeners.forEach((fn) => fn());
  return true;
}

/** Forget the themes of the account or organization being left; the next bar reads them again. */
export function resetDocThemes() {
  generation += 1;
  state = INITIAL;
  listeners.forEach((fn) => fn());
}
