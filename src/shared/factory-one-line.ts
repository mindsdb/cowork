/*
 * The one line that names a text of many, such as a hand-off's summary or an
 * agent's question. The window's ask cards, rows and dialogs and desktop
 * main's notification banners all read it here, so one ask reads the same in
 * each of them.
 */

/* A summary's `TLDR;` line, the way agents open a hand-off. The label ends
   where a letter or digit can't follow it, so "TLDRs" is a word, not a label. */
const TLDR_LINE = /^(?:[*_]{1,2})?TLDR(?![a-z0-9])(?:[*_]{1,2})?[;:]?(?:[*_]{1,2})?\s*/i;
/* Inline Markdown a one-line row reads as plain text: links keep their
   words, emphasis loses its marks, and a heading or list loses its marker.
   A strike keeps its tildes, so struck words never read as kept ones. */
const LINK = /!?\[([^\]]*)\]\([^)]*\)/g;
const EMPHASIS = /(\*\*|\*)(?=\S)([^\n]*?\S)\1/g;
/* Underscores mark emphasis only at a word's edge, so snake_case keeps them. */
const UNDERSCORE_EMPHASIS = /(?<!\w)(__|_)(?=\S)([^\n]*?\S)\1(?!\w)/g;
const BLOCK_MARK = /^\s{0,3}(?:#{1,6}\s+|>\s?|[-*+]\s+|\d+[.)]\s+)/;

const LINE_END = /\r\n|\r|\n/;
/* A trimmed line that stays in the text under the one line that says it: a
   quote or a list item, which its mark draws, and a line that opens a code
   fence, a math block or an HTML block, draws a rule or holds a table's |,
   each of which loses its shape without it. */
const KEEPS_ITS_LINE = /^(?:>|[-*+]\s|\d+[.)]\s|`{3,}|~{3,}|\$\$|(?:-{3,}|\*{3,}|_{3,})\s*$|<|.*\|)/;
/* What the one line draws as plain text and the card can't lose: a link or
   an image, inline, by reference or as an autolink, whose address or link
   the one line leaves out, and struck words, whose strike it doesn't draw.
   Not global, so `test` keeps no place. */
const KEEPS_ITS_MARKS = /\[[^\]]*\]|<[a-z][a-z0-9+.-]*:|\b(?:https?:\/\/|www\.)|~.*~/i;
/* A row of = or -, which draws the line of text right over it as a heading. */
const HEADING_UNDERLINE = /^\s{0,3}(?:=+|-+)\s*$/;
/* A letter or a digit, which a line needs to name the text. */
const WORD = /[\p{L}\p{N}]/u;
/* The marks that open a code fence. A backtick fence's label holds no
   backtick, so ```code``` on one line is inline code. */
const FENCE = /^(?:`{3,}(?=[^`]*$)|~{3,})/;

/* A heading that reads only "Story", the label a Plan draft opens with. Every
   draft has it, so it names none of them. */
const STORY_HEADING = /^#{1,6}\s+(?:[*_]{1,2})?story(?:[*_]{1,2})?:?(?:[*_]{1,2})?(?:\s+#+)?$/i;
/* Any heading, which opens a section and so isn't a sentence of the last one. */
const HEADING = /^#{1,6}\s/;
const CODE_SPAN = /(`[^`]+`)/;
/* Where a sentence ends: its stop, with any quote, bracket or emphasis mark
   that closes on it, before a space. */
const SENTENCE_END = /[.?!]["')\]*_]*(?=\s)/;

/* The lines of `text` that hold words, each trimmed. */
function wordLines(text: string): string[] {
  return text.split(LINE_END).map(line => line.trim()).filter(Boolean);
}

/* Trimmed `lines` as the prose and the fenced code they hold, without the
   fences. A fence closes on a line of its own mark alone, at least as long
   as the one that opened it, and one that never closes runs to the end. */
function splitFences(lines: string[]): { prose: string[]; code: string[] } {
  const prose: string[] = [];
  const code: string[] = [];
  let fence = '';
  for (const line of lines) {
    if (!fence) {
      fence = FENCE.exec(line)?.[0] ?? '';
      if (!fence) prose.push(line);
    } else if (line.startsWith(fence) && !line.replaceAll(fence[0], '')) {
      fence = '';
    } else {
      code.push(line);
    }
  }
  return { prose, code };
}

/* `line` up to the end of its first sentence, or all of it when it holds one
   sentence. A stop inside a `code` span ends no sentence. */
function firstSentence(line: string): string {
  let sentence = '';
  for (const part of line.split(CODE_SPAN)) {
    const end = part.startsWith('`') ? null : SENTENCE_END.exec(part);
    if (end) return sentence + part.slice(0, end.index + end[0].length);
    sentence += part;
  }
  return sentence;
}

/* The first sentence under a Story heading that opens `prose`, without its
   list or quote mark, so a numbered item's "1." ends no sentence, when the line right under the heading holds words and opens
   no section of its own. Undefined otherwise, so a Story heading alone or
   over an empty section still names the text. */
function storySentence(prose: string[], named: (line: string) => boolean): string | undefined {
  const [heading, under] = prose.filter(named);
  if (!heading || !STORY_HEADING.test(heading) || !under || HEADING.test(under)) return undefined;
  return firstSentence(under.replace(BLOCK_MARK, ''));
}

/**
 * What a row says an ask asks, in one line: the summary's `TLDR;` line
 * without its label, where words follow the label, else its first line that
 * holds a letter or a digit past any such label, so neither a label alone,
 * a rule nor a math block's `$$` names it, else its first line. A Plan
 * draft's Story heading doesn't name it either: the first sentence under the
 * heading does (storySentence). Fenced code
 * names it only when no line outside the code holds words, and a fence never
 * does. It is plain text without a `TLDR;` label, with each `code` span kept
 * apart, so the row draws it as code.
 */
export function oneLineParts(text: string): { text: string; code: boolean }[] {
  const lines = wordLines(text);
  const named = (line: string) => WORD.test(line.replace(TLDR_LINE, ''));
  const { prose, code } = splitFences(lines);
  const tldr = prose.find(line => TLDR_LINE.test(line) && named(line));
  const line = (tldr ?? storySentence(prose, named) ?? prose.find(named) ?? code.find(named) ?? lines[0] ?? '').replace(TLDR_LINE, '').replace(BLOCK_MARK, '');
  return line.split(/(`[^`]+`)/).filter(Boolean).map(part => part.startsWith('`') && part.endsWith('`') && part.length > 1
    ? { text: part.slice(1, -1), code: true }
    : { text: part.replace(LINK, '$1').replace(EMPHASIS, '$2').replace(UNDERSCORE_EMPHASIS, '$2'), code: false });
}

/** The one line as plain text, for a title or an accessible name. */
export function oneLineText(text: string): string {
  return oneLineParts(text).map(part => part.text).join('');
}

/** Whether `text` runs past the one line that names it. A text whose one line
 * holds no words doesn't, so it keeps reading as written. */
export function isLongText(text: string): boolean {
  return wordLines(text).length > 1 && oneLineText(text) !== '';
}

/** What names `text` in plain text: its one line when the text is long, else
 * the text as written. */
export function shortText(text: string): string {
  return isLongText(text) ? oneLineText(text) : text;
}

/**
 * What names a write an agent asks to approve, each part in backticks apart,
 * so a list can draw it as code. The summary of such a write is one line
 * that quotes names as they are, such as `src/__init__.py`, and marks only
 * its host or program, so it loses its backticks and keeps every other
 * character. One of several lines is a card's Markdown and reads as its one
 * line does (oneLineParts).
 */
export function approvalParts(text: string): { text: string; code: boolean }[] {
  if (isLongText(text)) return oneLineParts(text);
  return text.split(CODE_SPAN).filter(Boolean).map(part => ({ text: part.replaceAll('`', ''), code: /^`[^`]+`$/.test(part) }));
}

/** approvalParts as plain text, which the ask's card, its rows, its tooltips
 * and its notification all read. */
export function approvalLine(text: string): string {
  return approvalParts(text).map(part => part.text).join('');
}

/** The text a card draws under the one line that names `text`: all of `text`,
 * without its first line that holds words when the one line says that line,
 * so the card says it once. A heading's line goes and so does a paragraph's
 * first line, each with any `TLDR;` label, and a row of = or - right under
 * the line goes with it. A `TLDR;` label alone on the lines above it goes
 * too. Every line stays when a later `TLDR;` line or a later line with words
 * names the text, when the first line keeps its place (KEEPS_ITS_LINE), and
 * when it holds what the one line drops (KEEPS_ITS_MARKS). Null when nothing
 * is left to draw, as on a text that isn't long.
 */
export function textUnderOneLine(text: string): string | null {
  if (!isLongText(text)) return null;
  const lines = text.split(LINE_END);
  const at = lines.findIndex(line => line.trim() && line.trim().replace(TLDR_LINE, ''));
  const first = (lines[at] ?? '').trim();
  if (KEEPS_ITS_LINE.test(first) || KEEPS_ITS_MARKS.test(first) || oneLineText(first) !== oneLineText(text)) return text;
  const under = lines.slice(at + (HEADING_UNDERLINE.test(lines[at + 1] ?? '') ? 2 : 1)).join('\n');
  return under.trim() ? under : null;
}
