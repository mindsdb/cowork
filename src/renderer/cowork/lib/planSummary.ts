// A plan's one-line summary for its folded card (ENG-5492): the first line of
// the plan's markdown that says something, as plain text. A heading reading
// only "Plan" (or "Brief", "Goal"…) says nothing the card doesn't, so the line
// after it is used; a "Goal: …" line keeps what follows the label.

const LABEL_ONLY = /^(plan|brief|goal|overview|summary|the plan)\s*:?$/i;

function plain(line: string) {
  return line
    .replace(/^\s{0,3}(#{1,6}\s+|>\s*|[-*+]\s+|\d+[.)]\s+)/, '')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/(\*\*|__|\*|_|`|~~)/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** The plan's first meaningful line, plain, or '' when it has none. */
export function planSummary(markdown: unknown) {
  if (typeof markdown !== 'string') return '';
  for (const raw of markdown.split(/\r?\n/)) {
    if (/^\s*(```|---|\*\*\*|___)\s*$/.test(raw)) continue;
    let line = plain(raw);
    if (!line || LABEL_ONLY.test(line)) continue;
    const labelled = line.match(/^(plan|brief|goal|overview|summary)\s*:\s*(.+)$/i);
    if (labelled) line = labelled[2].trim();
    return line;
  }
  return '';
}
