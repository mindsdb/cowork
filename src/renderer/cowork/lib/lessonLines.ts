/*
 * The lines of a lessons.md file, each with the lesson it holds as Anton reads
 * it (anton.core.memory.hippocampus._lesson_lines), so the Memories page can
 * mark each lesson inline with where it came from.
 */

export interface LessonLine {
  /** The line as the file holds it, without its line ending. */
  line: string;
  /** The lesson's text, or null for a heading, a blank line or a typed note. */
  lesson: string | null;
}

/* A trailing <!-- key:value --> comment carries a lesson's metadata, not its text. */
const METADATA = /\s*<!--([^>]*)-->\s*$/;

/* The line endings Python's str.splitlines ends a line at, which Anton reads the file with. */
// eslint-disable-next-line no-control-regex -- the file's own line endings are the subject here
const LINE_ENDING = /\r\n|[\n\r\v\f\x1c\x1d\x1e\x85\u2028\u2029]/;

export function lessonLines(markdown: string): LessonLine[] {
  const lines = markdown.split(LINE_ENDING);
  if (lines.at(-1) === '') lines.pop();
  let first = true;
  return lines.map((line) => {
    let body = line;
    // An indented first bullet still reads as a lesson.
    if (first && body.trim()) {
      body = body.trimStart();
      first = false;
    }
    if (!body.trim() || !(body.startsWith('- ') || body.startsWith('  '))) return { line, lesson: null };
    const text = body.replace(METADATA, '').trim();
    return { line, lesson: text.startsWith('- ') ? text.slice(2) : text };
  });
}

/* The white space Python's str.split() splits at, which the sidecar's ids use. JavaScript's \s differs: it
   leaves out \x1c to \x1f and \x85, and it holds U+FEFF, which Python keeps as text. */
// eslint-disable-next-line no-control-regex -- the file's own white space is the subject here
const PYTHON_SPACE = /[\t\n\v\f\r\x1c-\x1f \x85\xa0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+/;

/** A lesson's text with its runs of white space as single spaces, as the
    sidecar compares lessons and derives their ids. */
export function normalizedLesson(text: string): string {
  return text.split(PYTHON_SPACE).filter(Boolean).join(' ');
}
