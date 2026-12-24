// Settings › Agent › Computer control › "Ask before" (ENG-5770), kept by
// main in a small JSON file in the app's data folder: the guard in
// computer-nav.ts reads it for every risky click, so nothing the window
// sends with a step can turn a question off. Deleting and sending ask by default.
//
// Files written before sending asked by default (no `v`) hold send:false only because that was the default then, so
// their send switch reads as today's default (the review of #2127: otherwise the Return-posts-a-message and terminal
// guards never applied to them). Every file written now carries ASK_BEFORE_VERSION and is read as written.

import fs from 'node:fs';
import { askBeforeOf, type AskBefore } from '../shared/voice-risky-actions';

export const ASK_BEFORE_VERSION = 2;

/** The switches a saved file holds: an unversioned one keeps everything but its send switch (the default now). */
export function savedAskBefore(saved: unknown): AskBefore {
  const given = saved && typeof saved === 'object' ? { ...(saved as Record<string, unknown>) } : {};
  if (given.v !== ASK_BEFORE_VERSION) delete given.send;
  return askBeforeOf(given);
}

export function createAskBeforeStore(file: string, io: Pick<typeof fs, 'readFileSync' | 'writeFileSync'> = fs) {
  let current: AskBefore | null = null;
  return {
    get(): AskBefore {
      if (!current) {
        try { current = savedAskBefore(JSON.parse(io.readFileSync(file, 'utf8'))); } catch { current = askBeforeOf(null); }
      }
      return current;
    },
    set(ask: AskBefore): void {
      current = askBeforeOf(ask);
      try { io.writeFileSync(file, JSON.stringify({ ...current, v: ASK_BEFORE_VERSION }), { mode: 0o600 }); } catch { /* kept for this run */ }
    },
  };
}

// "Show the orb while acting" (the action orb), kept the same way in a file of its own: off unless turned on (the
// owner: "hide the cursor/orb"). The file is written only by the switch, so one that says on was turned on by the
// person and stays on; no file, or anything else in it, is off. What is written is one of two fixed texts, never what
// the window sent.
const SHOW_ORB_ON = '{"on":true}';
const SHOW_ORB_OFF = '{"on":false}';

export function createShowOrbStore(file: string, io: Pick<typeof fs, 'readFileSync' | 'writeFileSync'> = fs) {
  let current: boolean | null = null;
  return {
    get(): boolean {
      if (current === null) {
        try { current = io.readFileSync(file, 'utf8').trim() === SHOW_ORB_ON; } catch { current = false; }
      }
      return current;
    },
    set(on: boolean): void {
      current = on === true;
      try { io.writeFileSync(file, current ? SHOW_ORB_ON : SHOW_ORB_OFF, { mode: 0o600 }); } catch { /* kept for this run */ }
    },
  };
}
