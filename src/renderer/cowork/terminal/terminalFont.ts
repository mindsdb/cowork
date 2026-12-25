/* CodingTerminal.jsx, the terminal of a saved Claude Code task, draws at 12.5 px. */
export const CODE_TERMINAL_FONT_SIZE = 12.5;
/* Every TerminalView draws at 13 px: a user's tab, an agent's Terminal and Code
   mode's terminals. */
export const FACTORY_TERMINAL_FONT_SIZE = 13;
/* The row height of a user's tab and an agent's Terminal. xterm's lineHeight
   multiplies the font's own line, 17 px for JetBrains Mono at 13 px, so 1.22
   draws rows about 21 px tall, 1.6 times the font size. */
export const FACTORY_TERMINAL_LINE_HEIGHT = 1.22;

const FALLBACK_MONO = 'ui-monospace, Menlo, monospace';

/* A login shell's prompt, such as Powerlevel10k's or Starship's, draws its
   icons from a Nerd Font's private-use glyphs, which no coding font has. Naming
   the common installs after the coding font lets the browser draw each icon
   from the one the user has, as their own terminal app does. The app ships no
   icon font of its own, since the Nerd Font symbol sets come under several
   licenses, and some under none. */
export const PROMPT_ICON_FONTS = '"Symbols Nerd Font Mono", "MesloLGS NF", "MesloLGS Nerd Font Mono", '
  + '"JetBrainsMono Nerd Font Mono", "JetBrainsMono Nerd Font", "FiraCode Nerd Font Mono", "FiraCode Nerd Font", '
  + '"Hack Nerd Font Mono", "Hack Nerd Font", "CaskaydiaCove Nerd Font Mono", "SauceCodePro Nerd Font Mono", '
  + '"Symbols Nerd Font"';

/* The family --font-mono names, then the prompt icon fonts. xterm measures its
   cell on a canvas, and a canvas font can't resolve a CSS variable: it falls
   back to 10px sans-serif, whose wider cell the renderer then pads with letter
   spacing. */
export function terminalFontFamily(): string {
  const family = getComputedStyle(document.body).getPropertyValue('--font-mono').trim() || FALLBACK_MONO;
  return `${family}, ${PROMPT_ICON_FONTS}`;
}

/* Loads the family's web font before xterm measures it, so the cell fits the
   glyphs it draws. A font that fails to load leaves xterm its fallback. */
export async function loadTerminalFont(family: string, size: number): Promise<void> {
  try {
    await document.fonts?.load(`${size}px ${family}`);
  } catch {
    /* The terminal still opens on the fallback font. */
  }
}
