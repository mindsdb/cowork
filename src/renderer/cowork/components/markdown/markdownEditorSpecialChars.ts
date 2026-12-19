import type { Extension } from '@codemirror/state';
import { highlightSpecialChars } from '@codemirror/view';

/* CodeMirror's English names for the control characters and invisible marks
   its placeholders stand for, keyed by code point, as @codemirror/view's
   `Names` holds them. Its zero width joiners are left out, since no
   placeholder draws them. Each name is also the phrase that translates it. */
export const SPECIAL_CHARACTER_NAMES = {
  0x0: 'null',
  0x7: 'bell',
  0x8: 'backspace',
  0xa: 'newline',
  0xb: 'vertical tab',
  0xd: 'carriage return',
  0x1b: 'escape',
  0x200b: 'zero width space',
  0x200e: 'left-to-right mark',
  0x200f: 'right-to-left mark',
  0x2028: 'line separator',
  0x2029: 'paragraph separator',
  0x202d: 'left-to-right override',
  0x202e: 'right-to-left override',
  0x2066: 'left-to-right isolate',
  0x2067: 'right-to-left isolate',
  0x2069: 'pop directional isolate',
  0xfeff: 'zero width no-break space',
  0xfffc: 'object replacement',
} as const;

export type SpecialCharacterName = (typeof SPECIAL_CHARACTER_NAMES)[keyof typeof SPECIAL_CHARACTER_NAMES];

const NAME_OF: Readonly<Record<number, SpecialCharacterName | undefined>> = SPECIAL_CHARACTER_NAMES;

/* Draws each control character or invisible mark inside a line as a
   placeholder whose title and aria-label name it in the words of `phrases`,
   keyed by their English text. CodeMirror's own placeholder translates only
   "Control character" and adds the English name, so the name is looked up
   here. A character with no name keeps its code, as in CodeMirror's. */
export function specialCharPlaceholders(phrases: Readonly<Record<string, string>> = {}): Extension {
  const say = (english: string) => phrases[english] ?? english;
  return highlightSpecialChars({
    render: (code, _description, placeholder) => {
      const name = NAME_OF[code];
      const description = `${say('Control character')} ${name === undefined ? '0x' + code.toString(16) : say(name)}`;
      const span = document.createElement('span');
      span.textContent = placeholder;
      span.title = description;
      span.setAttribute('aria-label', description);
      span.className = 'cm-specialChar';
      return span;
    },
  });
}
