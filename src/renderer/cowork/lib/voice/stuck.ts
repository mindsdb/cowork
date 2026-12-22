// When the computer task's step loop is stuck, and what it says on the way
// up the ladder (ENG-5770): instead of clicking around, it asks Anton for a
// plan, then shows Anton the screen, then asks the person.
//
// Stuck is any of:
//   unsure       the decisions model was unsure on UNSURE_STEPS steps in a
//                row, even with a frame
//   loop         the same screen (window title and element table) came back
//                within the last LOOP_STEPS steps, or the same action on the
//                same control was chosen twice in them
//   no_progress  NO_PROGRESS_STEPS steps with the window title, the focused
//                control and the table all unchanged
//   missing      the step named a control that isn't in the table, after a frame

export const UNSURE_STEPS = 2;
export const LOOP_STEPS = 4;
export const NO_PROGRESS_STEPS = 4;

/**
 * Why the loop is stuck, or ''. `seen` is one entry per step, oldest first:
 * {screen, window, focus, act}, where `screen` is the window title and the
 * table's signature, `focus` the focused control, and `act` the step chosen
 * ("click c12"), '' with none. `unsure` counts the unsure steps in a row;
 * `missing` says this step's target isn't in the table.
 */
export function stuckReason({ seen = [], unsure = 0, missing = false }: {
  seen?: { screen?: string; act?: string; window?: string; focus?: string }[];
  unsure?: number;
  missing?: boolean;
}) {
  if (missing) return 'missing';
  if (unsure >= UNSURE_STEPS) return 'unsure';
  const recent = seen.slice(-LOOP_STEPS);
  const last = recent.at(-1);
  if (!last) return '';
  const before = recent.slice(0, -1);
  if (before.some((e) => e.act && e.screen === last.screen)) return 'loop';
  if (last.act && before.some((e) => e.act === last.act)) return 'loop';
  const lastN = seen.slice(-NO_PROGRESS_STEPS);
  if (lastN.length === NO_PROGRESS_STEPS && lastN.every((e) => e.screen === last.screen && e.window === last.window && e.focus === last.focus)) return 'no_progress';
  return '';
}

/**
 * Rung 3's question: where it is and what it can't do, specifically.
 * `where` is Anton's description from the help rung, when there is one;
 * `plan` his plan (its first step is what it couldn't do).
 */
const clip = (text: unknown, most: number) => { const t = String(text || '').replace(/\s+/g, ' ').trim(); return t.length > most ? `${t.slice(0, most - 1)}…` : t; };

// Steps that name a key or typed text, never something on screen: no question is built from them.
export const KEY_STEPS = new Set(['press_key', 'type', 'key', 'hotkey']);

/** The goal's place in plain words, from the objective's place input: "the daily stats channel"; '' if none. */
export function goalPlace(objective?: { inputs?: Record<string, unknown> } | null) {
  const inputs = objective?.inputs || {};
  for (const kind of ['channel', 'conversation', 'chat', 'room', 'server', 'file', 'dm']) {
    const value = String(inputs[kind] || '').trim();
    if (value) return `the ${value.replace(/^#/, '')} ${kind === 'dm' ? 'conversation' : kind}`;
  }
  return '';
}

export function stuckQuestion({ app = '', target = '', tried = '', place = '' } = {}) {
  // One short sentence, said once: never the objective, the window, a plan or how it got here.
  const where = clip(app, 30);
  // The goal's place in plain words ("the daily stats channel"), first: never a key's name (ENG-5836).
  const goal = clip(place, 60);
  if (goal) return `I can't get to ${goal}${where ? ` in ${where}` : ''}. Can you point me to it?`;
  const what = clip(target || tried, 40);
  if (what) return `I can't get to "${what}"${where ? ` in ${where}` : ''}. Can you point me to it?`;
  return `I'm stuck${where ? ` in ${where}` : ''}. Where should I go?`;
}
