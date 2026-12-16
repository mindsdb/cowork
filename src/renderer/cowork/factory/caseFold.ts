/* Default Unicode case folding of one character, as Python's str.casefold
   does it in the sidecar's substring search and its path_key. The
   uppercase/lowercase round trip expands ligatures and folds final sigma.
   Unicode keeps dotless i distinct, folds both sharp S forms to ss, and folds
   Cherokee up. Folding a string one character at a time keeps a sigma's
   folding apart from where it stands in a word. */
export function foldCharacter(character: string): string {
  if (character === 'ı') return character;
  if (character === 'ẞ') return 'ss';
  if (/\p{Script=Cherokee}/u.test(character)) return character.toUpperCase();
  return character.toUpperCase().toLowerCase();
}
