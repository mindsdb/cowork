import { describe, expect, it } from 'vitest';
import { isLetterKey, shortcutKey } from './letter-key';

/* The letters Cowork's shortcuts and terminal keys use. */
const LETTERS = 'abcefiknmqrstvwz';
/* What the letter keys type, in the order of a US keyboard's Q to P, A to L and Z to M. */
const PLACES = 'QWERTYUIOPASDFGHJKLZXCVBNM';
const LAYOUTS = {
  Dvorak: ["',.pyfgcrl" + 'aoeuidhtn' + ';qjkxbm', { KeyS: 'Semicolon', KeyV: 'Period', KeyW: 'Comma', KeyZ: 'Slash' }],
  AZERTY: ['azertyuiop' + 'qsdfghjkl' + 'wxcvbn,', { KeyM: 'Semicolon' }],
} as const;

describe('shortcutKey', () => {
  it.each(Object.entries(LAYOUTS))('reads a letter %s moves by the letter it types', (_, [typed, elsewhere]) => {
    const code = (letter: string) => {
      const at = typed.indexOf(letter);
      return at >= 0 ? `Key${PLACES[at]}` : elsewhere[`Key${letter.toUpperCase()}` as keyof typeof elsewhere];
    };
    for (const letter of LETTERS) {
      for (const key of [letter, letter.toUpperCase()]) expect(shortcutKey({ key, code: code(letter) }), letter).toBe(letter);
    }
    /* A comma at W's place on Dvorak closes nothing. */
    for (const key of [',', '<']) expect(shortcutKey({ key, code: code(',') })).toBe(key);
  });

  it.each([
    ['Russian', 'ц', 'KeyW', 'w'], ['Russian with Shift', 'С', 'KeyC', 'c'], ['Greek', 'ς', 'KeyW', 'w'], ['Hebrew', "'", 'KeyW', 'w'],
    ['Arabic with Shift', '}', 'KeyC', 'c'], ['Thai', 'ื', 'KeyN', 'n'],
  ])('reads a letter by its place on a %s keyboard', (_, key, code, letter) => {
    expect(shortcutKey({ key, code })).toBe(letter);
    expect(isLetterKey({ key, code }, letter)).toBe(true);
    expect(isLetterKey({ key, code }, 'x')).toBe(false);
  });

  it('leaves every other key as it is', () => {
    expect(shortcutKey({ key: 'Escape', code: 'Escape' })).toBe('escape');
    expect(shortcutKey({ key: '[', code: 'BracketLeft' })).toBe('[');
    expect(shortcutKey({ key: 'k', code: '' })).toBe('k');
  });
});
