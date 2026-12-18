// Settings › Agent › Computer control › "Ask before" (ENG-5770), kept by
// main in a small JSON file in the app's data folder: the guard in
// computer-nav.ts reads it for every risky click, so nothing the window
// sends with a step can turn a question off. Deleting asks by default.

import fs from 'node:fs';
import { askBeforeOf, type AskBefore } from '../shared/voice-risky-actions';

export function createAskBeforeStore(file: string, io: Pick<typeof fs, 'readFileSync' | 'writeFileSync'> = fs) {
  let current: AskBefore | null = null;
  return {
    get(): AskBefore {
      if (!current) {
        try { current = askBeforeOf(JSON.parse(io.readFileSync(file, 'utf8'))); } catch { current = askBeforeOf(null); }
      }
      return current;
    },
    set(ask: AskBefore): void {
      current = askBeforeOf(ask);
      try { io.writeFileSync(file, JSON.stringify(current), { mode: 0o600 }); } catch { /* kept for this run */ }
    },
  };
}
