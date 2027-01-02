/*
 * Which letter a shortcut's key is, one rule for the window's key handlers
 * and for desktop main's.
 */

/* The parts of a key press the rule reads, named as a DOM key event and
   Electron's Input both name them. */
export type LetterPress = Pick<KeyboardEvent, 'key' | 'code'>;

/* The ASCII marks a layout without Latin letters types at a letter's place,
   by that place, from X11's layouts: Hebrew's ' at W, Arabic's } at C and
   { at V with Shift, and marks of Persian, Urdu, Thai, Lao, Syriac, Marathi
   and Inuktitut. No Latin layout types one of them there but French Dvorak,
   whose ' at W Chromium counts as W too. Left-handed Dvorak types ; at Q, so
   Greek's ; at Q isn't here. Electron's Input has no keyCode, so the mark and
   its place are all that desktop main can tell the layouts apart by. */
const MARKS_BY_PLACE: Readonly<Record<string, string>> = {
  B: '.', C: '}', D: '].', F: '[,', G: ':(', H: ')', I: ']', K: '!', L: '/:?', M: "'", O: '[]', P: '[\\',
  R: '_', S: ';', T: '+', U: '`,', V: '{"?', W: '\'"', X: '([', Z: '~]',
};

/* The key of a press in lower case, as the app menu matches its shortcuts: by
   the Latin letter it types, wherever a layout puts that letter, or, on a
   layout without Latin letters (Cyrillic, Greek, Hebrew, Arabic), by the
   letter's place. A mark or digit that a Latin layout types is no letter,
   though Dvorak has a semicolon at Z's place, Colemak has one at P's, and
   AZERTY has a comma at M's. */
export function shortcutKey({ key, code }: LetterPress): string {
  const place = /^Key([A-Z])$/.exec(code)?.[1];
  const typed = !place || (/^[!-~]$/.test(key) && !MARKS_BY_PLACE[place]?.includes(key));
  return (typed ? key : place).toLowerCase();
}

/* Whether a press is a Latin letter's key (shortcutKey). */
export function isLetterKey(press: LetterPress, letter: string): boolean {
  return shortcutKey(press) === letter;
}
