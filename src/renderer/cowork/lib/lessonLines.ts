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

export function lessonLines(markdown: string): LessonLine[] {
  const lines = markdown.split(/\r?\n/);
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

/** A lesson's text with its runs of white space as single spaces, as the
    sidecar compares lessons and derives their ids. */
export function normalizedLesson(text: string): string {
  return text.split(/\s+/).filter(Boolean).join(' ');
}
