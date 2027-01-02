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
  });

  /* What each layout types at a letter's place, alone and with Shift. */
  it.each([
    ['Dvorak', { KeyQ: `'"`, KeyW: ',<', KeyE: '.>', KeyZ: ';:' }],
    ['left-handed Dvorak', { KeyQ: ';:', KeyO: '.>', KeyP: '6^', KeyA: '-_' }],
    ['right-handed Dvorak', { KeyQ: '5%', KeyW: '6^', KeyR: '.>', KeyV: ',<' }],
    ['Colemak', { KeyP: ';:' }],
    ['Colemak-DH', { KeyY: '[{', KeyH: ']}', KeyN: '/?', KeyB: '\\|' }],
    ['bepo', { KeyV: '.:', KeyN: `'?`, KeyG: ',;', KeyY: '!' }],
    ['AZERTY', { KeyM: ',?' }],
    ['German with AltGr', { KeyQ: '@' }],
  ])('reads no mark %s types as a letter', (_, places) => {
    for (const [code, marks] of Object.entries(places)) {
      for (const key of marks) expect(shortcutKey({ key, code }), `${key} at ${code}`).toBe(key);
    }
  });

  it.each([
    ['Russian', 'ц', 'KeyW', 'w'], ['Russian with Shift', 'С', 'KeyC', 'c'], ['Greek', 'ς', 'KeyW', 'w'], ['Hebrew', "'", 'KeyW', 'w'],
    ['Arabic', 'ص', 'KeyW', 'w'], ['Arabic with Shift', '}', 'KeyC', 'c'], ['Arabic with Shift', '{', 'KeyV', 'v'], ['Arabic with Shift', '[', 'KeyF', 'f'],
    ['Persian with Shift', '[', 'KeyP', 'p'], ['Thai', 'ื', 'KeyN', 'n'],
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
