import type { IBuffer } from '@xterm/xterm';
import { shortcutKey } from '../../../shared/letter-key';
import { usesMacShortcuts } from '../lib/shortcutLabel';

/* What a find key does in a terminal that offers find: open the find bar,
   or scroll to the prompt before or after the top of the view. */
export type TerminalFindKey = 'find' | 'previousPrompt' | 'nextPrompt';

type FindKeyEvent = Pick<KeyboardEvent, 'key' | 'code' | 'metaKey' | 'ctrlKey' | 'shiftKey' | 'altKey'>;

/*
 * The find keys: Cmd+F, Cmd+↑ and Cmd+↓ on a Mac. Elsewhere Ctrl+F, Ctrl+↑
 * and Ctrl+↓ belong to the program in the terminal, as Claude Code's own
 * keys, so the find keys take Shift too.
 */
export function terminalFindKey(event: FindKeyEvent, mac = usesMacShortcuts()): TerminalFindKey | null {
  if (event.altKey) return null;
  if (mac ? !event.metaKey || event.ctrlKey || event.shiftKey : !event.ctrlKey || event.metaKey || !event.shiftKey) return null;
  switch (mac ? event.key.toLowerCase() : shortcutKey(event)) {
    case 'f': return 'find';
    case 'arrowup': return 'previousPrompt';
    case 'arrowdown': return 'nextPrompt';
    default: return null;
  }
}

/* A find key's hint, such as "⌘↑" or "Ctrl+Shift+↑". */
export function terminalFindShortcut(key: string, mac = usesMacShortcuts()): string {
  return `${mac ? '⌘' : 'Ctrl+Shift+'}${key}`;
}

/* Claude Code draws each prompt it took as a row that starts with its
   prompt mark, ❯ (or > before 2.1), and its input box as the same mark
   between two rules. */
const PROMPT_ROW = /^[❯>] \S/;
const RULE_ROW = /^─{8,}/;

/* The buffer rows that start a prompt Claude Code took, top to bottom: a
   typed prompt, a recalled one, a slash command or a message Cowork typed
   alike. The input box, whose mark sits under a rule, is not one. */
export function promptRows(buffer: IBuffer): number[] {
  const rows: number[] = [];
  let above = '';
  for (let row = 0; row < buffer.length; row += 1) {
    const line = buffer.getLine(row);
    if (!line || line.isWrapped) continue;
    const text = line.translateToString(true);
    if (PROMPT_ROW.test(text) && !RULE_ROW.test(above)) rows.push(row);
    above = text;
  }
  return rows;
}

/* The rows a jump keeps above the prompt it scrolls to, so the reply before
   it stays in sight. */
export const PROMPT_CONTEXT_ROWS = 1;

/* The prompt a jump landed on, and the view's top row it left. */
export interface PromptLanding {
  readonly prompt: number;
  readonly viewportTop: number;
}

/* The row a jump steps from. While the view stays where the last jump left
   it, that jump's prompt: near the end of the buffer the view can't scroll
   a prompt to its top. Else, at the bottom, the end of the buffer, so the
   first step up reaches the latest prompt even when it shows, unless a
   prompt already sits at the view's top. Else the view's top row. */
export function promptJumpFrom(rows: readonly number[], viewportTop: number, atBottom: boolean, landed: PromptLanding | null): number {
  if (landed && landed.viewportTop === viewportTop) return landed.prompt;
  const anchor = viewportTop + PROMPT_CONTEXT_ROWS;
  return atBottom && !rows.includes(anchor) ? Infinity : anchor;
}

/* The prompt before or after the row a jump steps from, or null when none
   is. */
export function promptJumpTarget(rows: readonly number[], from: number, direction: -1 | 1): number | null {
  const target = direction < 0 ? rows.filter(row => row < from).at(-1) : rows.find(row => row > from);
  return target ?? null;
}

/* Blends `color` over `background` at `alpha`, as the #RRGGBB xterm's
   decorations need, or answers null when either isn't a hex or rgb()
   color. */
export function blendColor(color: string, background: string, alpha: number): string | null {
  const parse = (value: string): number[] | null => {
    const hex = /^#([0-9a-f]{6})$/i.exec(value.trim());
    if (hex) return [0, 2, 4].map(start => parseInt(hex[1].slice(start, start + 2), 16));
    const rgb = /^rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)/i.exec(value.trim());
    return rgb ? [rgb[1], rgb[2], rgb[3]].map(Number) : null;
  };
  const top = parse(color);
  const base = parse(background);
  if (!top || !base) return null;
  return '#' + top.map((channel, index) => Math.round(channel * alpha + base[index] * (1 - alpha)).toString(16).padStart(2, '0')).join('');
}
