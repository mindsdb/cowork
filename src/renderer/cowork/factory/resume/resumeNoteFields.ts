/** The usual stop card has three labeled fields. Outside edits can contain
 * arbitrary Markdown. Keep all original text and expose a single editor
 * when the shape isn't a list of these known sections. */
export interface NoteField {
  key: 'where' | 'next' | 'open' | 'note';
  start: number;
  end: number;
  value: string;
  prefix?: string;
  suffix?: string;
}

export function noteFields(markdown: string): NoteField[] {
  const all: NoteField[] = [];
  const headings = /^(?:#{1,6}[ \t]+(Where it is|Where it stands|Next|Open items|Open)[ \t]*:?[ \t]*(?:\r?\n|$)|(?:\*\*)?(Where it is|Where it stands|Next|Open items|Open)(?::\*\*|\*\*:|:)[ \t]*)/gim;
  const matches = [...markdown.matchAll(headings)];
  const raw = () => [{ key: 'note' as const, start: 0, end: markdown.length, value: markdown }];
  if (!matches.length) return raw();
  const preamble = markdown.slice(0, matches[0].index);
  if (preamble.trim()) {
    // A stop card can name the work in a Markdown title before its three sections.
    // Preserve the heading marker and line endings when someone edits the title.
    const title = /^#[ \t]+([^\r\n]+)$/.exec(preamble.trim());
    if (!title) return raw();
    const start = preamble.indexOf(title[1], preamble.indexOf('#') + 1);
    all.push({ key: 'note', start, end: start + title[1].length, value: title[1] });
  }
  for (const [index, match] of matches.entries()) {
    const label = (match[1] ?? match[2]).toLowerCase();
    const key = label.startsWith('where ') ? 'where' : label === 'next' ? 'next' : 'open';
    if (all.some(field => field.key === key)) return raw();
    const start = match.index + match[0].length;
    const end = matches[index + 1]?.index ?? markdown.length;
    const body = markdown.slice(start, end);
    // Keep the separator before the next heading, including blank lines.
    const separator = /(?:\r?\n)+$/.exec(body)?.[0].length ?? 0;
    const newline = markdown.match(/\r?\n/)?.[0] ?? '\n';
    all.push({ key, start, end: end - separator, value: body.slice(0, body.length - separator),
      ...(match[1] && !match[0].endsWith('\n') && { prefix: newline }),
      ...(start === end && index + 1 < matches.length && { suffix: match[0].endsWith('\r\n') ? '\r\n' : '\n' }),
    });
  }
  return all;
}

export function editedMarkdown(markdown: string, fields: NoteField[], values: string[]): string {
  let text = markdown;
  for (let i = fields.length - 1; i >= 0; i--) {
    const field = fields[i];
    if (values[i] !== field.value) text = text.slice(0, field.start) + (field.prefix ?? '') + values[i] + (field.suffix ?? '') + text.slice(field.end);
  }
  return text;
}
