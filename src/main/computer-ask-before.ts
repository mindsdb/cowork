// Settings › Agent › Computer control › "Ask before" (ENG-5770), kept by
// main in a small JSON file in the app's data folder: the guard in
// computer-nav.ts reads it for every risky click, so nothing the window
// sends with a step can turn a question off. Deleting asks by default.
// "Show the orb while acting" is kept the same way, in a file of its own.

import fs from 'node:fs';
import { askBeforeOf, type AskBefore } from '../shared/voice-risky-actions';

type Io = Pick<typeof fs, 'readFileSync' | 'writeFileSync'>;

/** One switch set in a JSON file: read once, written at once, its defaults whatever the file holds. */
function createPrefStore<T>(file: string, of: (value: unknown) => T, io: Io) {
  let current: T | null = null;
  return {
    get(): T {
      if (current === null) {
        try { current = of(JSON.parse(io.readFileSync(file, 'utf8'))); } catch { current = of(null); }
      }
      return current;
    },
    set(value: T): void {
      current = of(value);
      try { io.writeFileSync(file, JSON.stringify(current), { mode: 0o600 }); } catch { /* kept for this run */ }
    },
  };
}

export function createAskBeforeStore(file: string, io: Io = fs) {
  return createPrefStore<AskBefore>(file, askBeforeOf, io);
}

/** The action orb's switch: on unless turned off. */
export function createShowOrbStore(file: string, io: Io = fs) {
  const store = createPrefStore<{ on: boolean }>(file, (v) => ({ on: (v as { on?: unknown } | null)?.on !== false }), io);
  return { get: (): boolean => store.get().on, set: (on: boolean): void => store.set({ on }) };
}
