import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadTerminalFont, PROMPT_ICON_FONTS, terminalFontFamily } from './terminalFont';

/* The test DOM has no font loading API, so each test gives the document one. */
function giveDocumentFonts(load: (font: string) => Promise<unknown>) {
  Object.defineProperty(document, 'fonts', { configurable: true, value: { load } });
}

afterEach(() => {
  document.body.style.removeProperty('--font-mono');
  Reflect.deleteProperty(document, 'fonts');
});

describe('terminalFontFamily', () => {
  it('names the common Nerd Font installs as prompt icon fonts, in order', () => {
    expect(PROMPT_ICON_FONTS.split(', ')).toEqual([
      '"Symbols Nerd Font Mono"', '"MesloLGS NF"', '"MesloLGS Nerd Font Mono"',
      '"JetBrainsMono Nerd Font Mono"', '"JetBrainsMono Nerd Font"', '"FiraCode Nerd Font Mono"', '"FiraCode Nerd Font"',
      '"Hack Nerd Font Mono"', '"Hack Nerd Font"', '"CaskaydiaCove Nerd Font Mono"', '"SauceCodePro Nerd Font Mono"',
      '"Symbols Nerd Font"',
    ]);
  });

  it('names the family --font-mono resolves to, then the prompt icon fonts', () => {
    document.body.style.setProperty('--font-mono', '"JetBrains Mono", Menlo, monospace');
    expect(terminalFontFamily()).toBe(`"JetBrains Mono", Menlo, monospace, ${PROMPT_ICON_FONTS}`);
  });

  it('falls back to a system monospace family when --font-mono is unset', () => {
    expect(terminalFontFamily()).toBe(`ui-monospace, Menlo, monospace, ${PROMPT_ICON_FONTS}`);
  });
});

describe('loadTerminalFont', () => {
  it('loads the family at the size the terminal draws', async () => {
    const load = vi.fn<(font: string) => Promise<FontFace[]>>(async () => []);
    giveDocumentFonts(load);
    await loadTerminalFont('"JetBrains Mono", monospace', 13);
    expect(load).toHaveBeenCalledWith('13px "JetBrains Mono", monospace');
  });

  it('settles when the font fails to load, so the terminal opens on the fallback', async () => {
    giveDocumentFonts(async () => { throw new Error('blocked'); });
    await expect(loadTerminalFont('"JetBrains Mono", monospace', 13)).resolves.toBeUndefined();
  });
});
