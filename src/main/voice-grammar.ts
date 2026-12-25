/*
 * The fast path's grammar (ENG-5836 P2): a short, plain command said on its own ("minimize this", "tile
 * Terminal left", "scroll down", "new tab", "press enter") becomes one catalog action at once, with no
 * model and no operator turn. Anything else, or anything longer, is null: the operator and the planner
 * take it as before. English only; the rest of the call's languages go the usual way.
 */
import type { RuntimeAction } from './voice-runtime';

export type FastAction = Pick<RuntimeAction, 'kind' | 'args' | 'target'>;

/** Longer than this is a request, not a command: the operator takes it. */
export const FAST_MAX_WORDS = 8;

// Fillers and asking before the command, and the punctuation a line heard in pieces starts with (smoke test 3:
// ". Can you refresh this page" after "Alright" went to the model, which said "Refreshing…" and did nothing).
const LEAD = /^(?:[\s.,!?…]+|(?:ok(?:ay)?|alright|all\s+right|now|and|so|please|can\s+you|could\s+you|would\s+you|hey)[,.!\s]+)*/i;
const TAIL = /[\s,]*(?:please|for\s+me|now|thanks?(?:\s+you)?)?[.!?]*$/i;
const THIS = /^(?:this|that|it|the\s+(?:window|app)|this\s+(?:window|app)|the\s+current\s+(?:window|app))$/i;
const NUMBERS: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9 };

const KEYS: [RegExp, FastAction][] = [
  [/^(?:press|hit)\s+(?:the\s+)?(?:enter|return)(?:\s+key)?$/i, { kind: 'key.press', args: { combo: 'return' } }],
  [/^(?:press|hit)\s+(?:the\s+)?(?:escape|esc)(?:\s+key)?$/i, { kind: 'key.press', args: { combo: 'escape' } }],
  [/^(?:press|hit)\s+(?:the\s+)?tab(?:\s+key)?$/i, { kind: 'key.press', args: { combo: 'tab' } }],
  [/^(?:press|hit)\s+(?:the\s+)?(?:space|spacebar|space\s+bar)$/i, { kind: 'key.press', args: { combo: 'space' } }],
  [/^(?:open\s+a\s+)?new\s+tab$/i, { kind: 'key.shortcut', args: { name: 'new_tab' } }],
  [/^close\s+(?:this|the)\s+tab$/i, { kind: 'key.shortcut', args: { name: 'close_tab' } }],
  [/^go\s+back(?:\s+a\s+page)?$/i, { kind: 'key.shortcut', args: { name: 'back' } }],
  [/^go\s+forward(?:\s+a\s+page)?$/i, { kind: 'key.shortcut', args: { name: 'forward' } }],
  [/^(?:reload|refresh)(?:\s+(?:the|this)\s+page)?$/i, { kind: 'key.shortcut', args: { name: 'reload' } }],
  [/^undo(?:\s+(?:that|it|this))?$/i, { kind: 'key.shortcut', args: { name: 'undo' } }],
  [/^select\s+all$/i, { kind: 'key.shortcut', args: { name: 'select_all' } }],
  [/^copy(?:\s+(?:this|that|it))?$/i, { kind: 'clip.copy' }],
  [/^paste(?:\s+(?:it|that))?$/i, { kind: 'clip.paste' }],
  [/^(?:switch\s+to\s+the\s+)?next\s+window$/i, { kind: 'window.cycle' }],
  [/^hide\s+(?:this|the)\s+app$/i, { kind: 'app.hide' }],
];
const SCROLL = /^scroll\s+(up|down|left|right)(?:\s+(?:a\s+(?:bit|little)|more))?$/i;
const DESKTOP = /^(?:go\s+to\s+|switch\s+to\s+)?(?:the\s+)?(?:desktop\s+(\d|one|two|three|four|five|six|seven|eight|nine)|(next|previous)\s+desktop)$/i;
// "Minimize this", "maximize Terminal", "restore TextEdit", "tile Notes left", "put Slack on the right".
const WINDOW = /^(minimi[sz]e|maximi[sz]e|restore|unminimi[sz]e)\s+(.+?)(?:\s+window)?$/i;
const TILE = /^(?:tile|snap|put|move)\s+(.+?)\s+(?:to\s+|on\s+)?(?:the\s+)?(left|right|top|bottom)(?:\s+(?:half|side))?$/i;
const TAB = /^(?:go|switch)\s+to\s+(?:the\s+)?(.+?)\s+tab(?:\s+in\s+(.+))?$/i;
// Teach (ENG-5836 Phase 5): "do the same for the next two" repeats what the person just showed.
// ENG-5836 v1.12: a desktop Cowork makes, and that desktop removed (never one of the person's).
const NEW_DESKTOP = /^(?:make|create|add|open)\s+(?:me\s+)?(?:a\s+)?new\s+desktop(?:\s+for\s+(?:this|it|that))?$/i;
const DROP_DESKTOP = /^(?:remove|close|delete)\s+(?:the\s+)?(?:new\s+)?desktop\s+(?:you|that\s+you)\s+(?:made|created|added)$/i;
const REPEAT = /^(?:now\s+)?(?:do\s+)?(?:the\s+)?same\s+(?:thing\s+)?for\s+the\s+next\s+(\w+)(?:\s+\w+)?$/i;

const app = (words: string): Record<string, unknown> | undefined => (THIS.test(words.trim()) ? undefined : { app: words.trim() });

/** The one action a short command means, or null. */
export function fastCommand(text: string): FastAction | null {
  const said = String(text || '').replace(LEAD, '').replace(TAIL, '').trim();
  if (!said || said.split(/\s+/).length > FAST_MAX_WORDS) return null;
  for (const [re, action] of KEYS) if (re.test(said)) return { ...action };
  let m = SCROLL.exec(said);
  if (m) return { kind: 'pointer.scroll', args: { direction: m[1].toLowerCase(), amount: 1 } };
  m = DESKTOP.exec(said);
  if (m) {
    if (m[2]) return { kind: 'desktop.switch', args: { step: m[2].toLowerCase() === 'next' ? 1 : -1 } };
    return { kind: 'desktop.switch', args: { n: Number(m[1]) || NUMBERS[m[1].toLowerCase()] } };
  }
  m = WINDOW.exec(said);
  if (m) {
    const verb = m[1].toLowerCase();
    const kind = verb.startsWith('max') ? 'window.maximize' : verb.startsWith('min') ? 'window.minimize' : 'window.restore';
    const target = app(m[2]);
    return { kind, ...(target ? { target } : {}) };
  }
  m = TILE.exec(said);
  if (m) {
    const target = app(m[1]);
    return { kind: 'window.tile', args: { side: m[2].toLowerCase() }, ...(target ? { target } : {}) };
  }
  if (NEW_DESKTOP.test(said)) return { kind: 'desktop.create', args: {} };
  if (DROP_DESKTOP.test(said)) return { kind: 'desktop.remove', args: {} };
  m = REPEAT.exec(said);
  if (m) {
    const times = Number(m[1]) || NUMBERS[m[1].toLowerCase()];
    if (times) return { kind: 'teach.repeat', args: { times } };
  }
  m = TAB.exec(said);
  if (m) return { kind: 'tab.switch', args: { title: m[1] }, ...(m[2] ? { target: { app: m[2].trim() } } : {}) };
  return null;
}
