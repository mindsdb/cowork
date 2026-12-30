/*
 * Which letter a shortcut's key is, one rule for the window's key handlers
 * and for desktop main's.
 */

/* The parts of a key press the rule reads, named as a DOM key event and
   Electron's Input both name them. */
export type LetterPress = Pick<KeyboardEvent, 'key' | 'code'>;

/* The key of a press in lower case, as the app menu matches its shortcuts: by
   the Latin letter it types, wherever a layout puts that letter, or, on a
   layout without Latin letters (Cyrillic, Greek, Hebrew), by the letter's
   place. A comma is no letter, though Dvorak types it with the key at W's
   place, and AZERTY with the key at M's. */
export function shortcutKey({ key, code }: LetterPress): string {
  const place = /^Key([A-Z])$/.exec(code)?.[1];
  return place && !/^[a-z,<]$/i.test(key) ? place.toLowerCase() : key.toLowerCase();
}

/* Whether a press is a Latin letter's key (shortcutKey). */
export function isLetterKey(press: LetterPress, letter: string): boolean {
  return shortcutKey(press) === letter;
}
