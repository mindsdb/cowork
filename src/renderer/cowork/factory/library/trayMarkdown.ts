/*
 * A page's notes as Markdown, for Copy as Markdown. Each note reads as its
 * quote in a `>` block, then the note's own words, then a link to its line
 * on the page, `library:{page_id}#L{line}`. A highlight has no words, so it
 * reads as its quote and its link. Notes stand apart by a blank line, in the
 * order given. The Sent tab's queued send and the send queue's tray rows
 * copy their notes through it, and so does the tray head's Copy as Markdown.
 */
import type { TrayAnchor } from '../../../../shared/factory-contract';

/* One note as the formatter reads it: a tray note with the line the reader
   placed it on, or a queued send's note (TraySendRowNote) with the line the
   send names. */
export interface MarkdownNote {
  readonly anchor: Pick<TrayAnchor, 'quote' | 'end_quote'>;
  readonly note: string | null;
  readonly line: number;
}

/* A fence's opening line, as CommonMark reads it: up to three spaces, then
   three or more backticks or tildes. */
const FENCE_OPEN = /^ {0,3}(`{3,}|~{3,})/;

function lines(text: string): string[] {
  return text.replace(/\r\n?/g, '\n').split('\n');
}

/* The marker that closes the fence the text leaves open, or null when every
   fence it opens closes. A fence closes on a line of nothing but its own
   character, at least as many of them as opened it. */
function openFence(text: string): string | null {
  let open: string | null = null;
  for (const line of lines(text)) {
    if (open === null) {
      open = FENCE_OPEN.exec(line)?.[1] ?? null;
    } else {
      const close = new RegExp(`^ {0,3}${open[0] === '`' ? '`' : '~'}{${open.length},}\\s*$`);
      if (close.test(line)) open = null;
    }
  }
  return open;
}

/* The note's words as their own paragraph. A fence the words leave open
   would hold every line below it, the note's link and the notes after it
   included, so it closes at the words' end. */
function wordsBlock(words: string): string {
  const body = lines(words.trimEnd()).join('\n');
  const fence = openFence(body);
  return fence === null ? body : `${body}\n${fence}`;
}

/* The quote as a `>` block. A blank line in it stays in the block. */
function quoteBlock(quote: string): string {
  return lines(quote).map(line => (line ? `> ${line}` : '>')).join('\n');
}

/* The link to the page's line. The page id is one encoded part, with its
   parentheses encoded too, so it never ends the Markdown link early. */
export function lineLink(pageId: string, line: number): string {
  const id = encodeURIComponent(pageId).replace(/\(/g, '%28').replace(/\)/g, '%29');
  return `library:${id}#L${line}`;
}

/* The notes of `pageId` as Markdown. `lineLabel` names each line link, in
   the window's language. */
export function trayMarkdown(pageId: string, notes: readonly MarkdownNote[], lineLabel: (line: number) => string): string {
  return notes.map(note => {
    const quote = note.anchor.end_quote === null ? note.anchor.quote : `${note.anchor.quote}…${note.anchor.end_quote}`;
    const blocks = [quoteBlock(quote)];
    if (note.note !== null && note.note.trim()) blocks.push(wordsBlock(note.note));
    blocks.push(`[${lineLabel(note.line)}](${lineLink(pageId, note.line)})`);
    return blocks.join('\n\n');
  }).join('\n\n');
}
