import type { ITheme } from '@xterm/xterm';

/* Lines of output every terminal keeps to scroll back through. A coding
   agent's TUI repaints its status often, and each repaint uses lines, so
   xterm's default of 1000 drops the start of a long session. */
export const TERMINAL_SCROLLBACK_LINES = 100_000;

/* The app color a terminal draws its output in. The cursor is always --ink. */
export type TerminalForeground = '--ink' | '--ink-2';

type ThemeToken = TerminalForeground | '--surface-0' | '--line-2';

const FALLBACKS: Record<ThemeToken, string> = {
  '--ink': '#e6e6e6',
  '--ink-2': '#c7d2e5',
  '--surface-0': '#0b1220',
  '--line-2': '#334155',
};

/* xterm draws on a canvas, which can't resolve a CSS variable, so the theme
   reads each app color as its computed value on <body>, where the theme and
   skin set them. */
export function terminalTheme({ foreground }: { foreground: TerminalForeground }): ITheme {
  const style = getComputedStyle(document.body);
  const token = (name: ThemeToken) => style.getPropertyValue(name).trim() || FALLBACKS[name];
  return {
    background: token('--surface-0'),
    foreground: token(foreground),
    cursor: token('--ink'),
    cursorAccent: token('--surface-0'),
    selectionBackground: token('--line-2'),
  };
}
