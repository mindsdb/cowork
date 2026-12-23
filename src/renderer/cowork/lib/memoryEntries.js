// The separate memories inside one memory file. The agent writes one per line,
// `- text <!-- confidence:high source:user ts:2026-12-18 -->`, under headings
// such as `## Never`. A person may have written anything else, so a paragraph
// is one memory too, and a line indented under a memory belongs to it.

const COMMENT = /<!--[\s\S]*?-->/g;
const BULLET = /^(?:[-*+]|\d+\.)\s+/;
const strip = (line) => line.replace(COMMENT, '').trimEnd();

/** Each memory in `content`: its text, the heading it is under, and the day it
 *  was learned when the agent noted one. `raw` finds it again to change it. */
export function memoryEntries(content) {
  const entries = [];
  let heading = '';
  let open = null;
  String(content || '').split('\n').forEach((line, index) => {
    const text = strip(line);
    if (/^#{1,6}\s/.test(text)) {
      heading = text.replace(/^#+\s+/, '').toLowerCase();
      open = null;
    } else if (!text.trim()) {
      open = null;
    } else if (open && (/^\s/.test(line) || !(BULLET.test(text) || open.bullet))) {
      open.lines.push(line);
    } else {
      open = { index, heading, bullet: text.match(BULLET)?.[0] || '', lines: [line] };
      entries.push(open);
    }
  });
  return entries.map(({ index, heading: under, bullet, lines }) => {
    const raw = lines.join('\n');
    return {
      index,
      heading: under,
      bullet,
      raw,
      text: [strip(lines[0]).slice(bullet.length), ...lines.slice(1).map((l) => strip(l).trim())].join('\n').trim(),
      learnedOn: raw.match(/<!--[^>]*\bts:(\d{4}-\d{2}-\d{2})/)?.[1] || null,
    };
  });
}

/** `content` with one memory's text replaced, or removed when `text` is null.
 *  Everything else stays as it is, the agent's notes on that memory included.
 *  Null when the memory is no longer there: the agent changed it meanwhile. */
export function replaceMemoryEntry(content, entry, text) {
  const matches = memoryEntries(content).filter((e) => e.raw === entry.raw && e.heading === entry.heading);
  const found = matches.find((e) => e.index === entry.index) || matches[0];
  if (!found) return null;
  const next = [];
  if (text !== null) {
    const notes = found.raw.match(COMMENT) || [];
    // The agent reads one line as one memory, so only a memory that already
    // spanned lines keeps them.
    const [first, ...rest] = text.replaceAll('<!--', '<!-').replaceAll('-->', '->')
      .split('\n').map((line) => line.trim()).filter(Boolean);
    const spans = found.raw.includes('\n');
    next.push([found.bullet + (spans ? first : [first, ...rest].join(' ')), ...notes].join(' '));
    if (spans) next.push(...rest.map((line) => (found.bullet ? `  ${line}` : line)));
  }
  const lines = content.split('\n');
  lines.splice(found.index, found.raw.split('\n').length, ...next);
  return lines.join('\n');
}

/** A memory's text to read: without markdown emphasis. */
export const plainMemory = (text) => text.replace(/\*\*|__|`/g, '');
