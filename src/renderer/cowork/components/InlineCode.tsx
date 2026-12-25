/*
 * One line of agent text, such as a repository fact, with its `code spans`
 * drawn as command chips, as the R12 boards draw them. Only two things are
 * read: the backtick runs that open and close a span, and a run of
 * backslashes right before a backtick, which decides whether that backtick
 * opens one. A fact is one line, and every other character, a backslash
 * anywhere else included, stays as written.
 */
import { type ReactNode } from 'react';
import './inline-code.css';

export interface TextPart {
  code: boolean;
  text: string;
}

/** The line split into plain text and code spans, by CommonMark's rule: a
    run of backticks opens a span that the next run of the same length closes,
    one space is stripped from each end when both ends have one, and a run with
    no closing run stays as written. Outside a span, a run of backslashes
    right before a backtick reads as CommonMark reads it: each pair is one
    backslash, and an odd one left over makes the backtick plain text. A
    backslash anywhere else stays as written, so a path such as
    \\build01\artifacts shows as saved. Inside a span, a backslash is only
    text. */
export function codeSpans(line: string): TextPart[] {
  const parts: TextPart[] = [];
  let plain = '';
  let at = 0;
  while (at < line.length) {
    if (line[at] === '\\') {
      let end = at;
      while (line[end] === '\\') end += 1;
      const run = end - at;
      if (line[end] !== '`') {
        plain += line.slice(at, end);
        at = end;
      } else {
        plain += '\\'.repeat(Math.floor(run / 2)) + (run % 2 ? '`' : '');
        at = run % 2 ? end + 1 : end;
      }
      continue;
    }
    if (line[at] !== '`') { plain += line[at]; at += 1; continue; }
    let end = at;
    while (line[end] === '`') end += 1;
    const fence = line.slice(at, end);
    let close = end;
    let found = -1;
    while (close < line.length) {
      const next = line.indexOf(fence, close);
      if (next < 0) break;
      let after = next + fence.length;
      while (line[after] === '`') after += 1;
      if (after - next === fence.length) { found = next; break; }
      close = after;
    }
    if (found < 0) { plain += fence; at = end; continue; }
    let code = line.slice(end, found);
    if (code.length >= 2 && code.startsWith(' ') && code.endsWith(' ') && code.trim()) code = code.slice(1, -1);
    if (plain) parts.push({ code: false, text: plain });
    plain = '';
    parts.push({ code: true, text: code });
    at = found + fence.length;
  }
  if (plain) parts.push({ code: false, text: plain });
  return parts;
}

/** A command or code span in the board's chip. */
export function CodeChip({ children }: { children: ReactNode }) {
  return <code className="inline-code-chip">{children}</code>;
}

export function InlineCode({ text }: { text: string }) {
  return <>{codeSpans(text).map((part, i) => part.code ? <CodeChip key={i}>{part.text}</CodeChip> : part.text)}</>;
}
