// Default Unicode case folding, as used by the sidecar's substring search. The
// uppercase/lowercase round trip expands ligatures and folds final sigma. Unicode
// keeps dotless i distinct, folds both sharp S forms to ss, and folds Cherokee up.
function fold(character) {
  if (character === 'ı') return character;
  if (character === 'ẞ') return 'ss';
  if (/\p{Script=Cherokee}/u.test(character)) return character.toUpperCase();
  return character.toUpperCase().toLowerCase();
}

export function highlightTitle(title, query) {
  const term = Array.from(query.trim(), fold).join('');
  if (!term) return title;
  let folded = '';
  let offset = 0;
  // indexOf reports UTF-16 positions in the folded string. Several positions
  // can belong to a single character in the title, for instance Straße's ß.
  const starts = [];
  for (const character of title) {
    const part = fold(character);
    for (let unit = 0; unit < part.length; unit++) starts.push(offset);
    folded += part;
    offset += character.length;
  }
  const fragments = [];
  let end = 0;
  for (let match = folded.indexOf(term); match >= 0; match = folded.indexOf(term, match + term.length)) {
    const from = starts[match];
    const last = starts[match + term.length - 1];
    const to = last + (title.codePointAt(last) > 0xffff ? 2 : 1);
    if (to <= end) continue; // e.g. both folded s characters belong to one original ß.
    if (from > end) fragments.push(title.slice(end, from));
    fragments.push(<span key={match} className="text-accent">{title.slice(Math.max(from, end), to)}</span>);
    end = to;
  }
  if (!fragments.length) return title;
  fragments.push(title.slice(end));
  return fragments;
}
