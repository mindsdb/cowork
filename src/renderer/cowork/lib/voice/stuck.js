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
export function stuckReason({ seen = [], unsure = 0, missing = false }) {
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

// Rung 1's line: varied, never the same twice in a row.
export const PLAN_LINES = [
  'Let me check the plan with {agent}.',
  'One sec, asking {agent} how to do this.',
  'Let me think this through with {agent}.',
];
export const HELP_LINE = 'Sending {agent} a look at the screen.';

/** A picker of rung 1's line that never says the same one twice in a row. */
export function planLines(lines = PLAN_LINES) {
  let last = -1;
  return (agent = 'Anton') => {
    last = (last + 1) % lines.length;
    return lines[last].replace('{agent}', agent);
  };
}

/**
 * Rung 3's question: where it is and what it can't do, specifically.
 * `where` is Anton's description from the help rung, when there is one;
 * `plan` his plan (its first step is what it couldn't do).
 */
export function stuckQuestion({ app = '', window = '', where = '', plan = [], target = '', objective = '' }) {
  const place = where || [app, window && window !== app ? `on ${window}` : ''].filter(Boolean).join(' ');
  let problem = `I'm not getting anywhere with "${objective}"`;
  if (target) problem = `I can't find "${target}"`;
  else if (plan[0]) problem = `I can't get "${plan[0]}" to work`;
  const lead = place ? `I'm in ${place}, but ${problem}` : problem;
  return `${lead}. Where should I click, or should I try something else?`;
}
