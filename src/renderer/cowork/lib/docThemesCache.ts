// The person's saved doc themes as every open doc pane shares them
// (components/doc/docThemesStore.js reads and writes them). No imports, so
// sign-out and organization switches can drop them without loading the API.
export interface DocThemesState {
  status: 'idle' | 'loading' | 'ready' | 'error';
  themes: readonly unknown[];
}

const INITIAL: DocThemesState = Object.freeze({ status: 'idle', themes: [] });
const listeners = new Set<() => void>();
let state = INITIAL;
// Bumped by every reset: a read started before it must not land after it.
let generation = 0;

export const getDocThemes = () => state;
export const docThemesGeneration = () => generation;

export function subscribeDocThemes(fn: () => void): () => boolean {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** Publish `next`, unless a reset came since `from`. */
export function publishDocThemes(next: DocThemesState, from: number): void {
  if (from !== generation) return;
  state = next;
  listeners.forEach((fn) => fn());
}

/** Forget the themes of the account or organization being left; the next panel reads them again. */
export function resetDocThemes(): void {
  generation += 1;
  state = INITIAL;
  listeners.forEach((fn) => fn());
}
