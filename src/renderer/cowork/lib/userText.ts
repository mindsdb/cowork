// The message of the scratchpad's print_to_user(), as anton builds it
// (anton/core/backends/user_text.py): the text in one code block, or markdown
// as is, after a sentence on the cut when the text was cut.

/** The tool name anton gives the message. */
export const USER_TEXT_TOOL = 'print_to_user';

const CUT_NOTE = /^Showing the first [\d,]+ of [\d,]+ characters\.\n\n/;
const BLOCK = /^(`{3,})text\n([\s\S]*)\n\1$/;

export function parseUserText(message: string): { note: string; text: string; verbatim: boolean } {
  const note = CUT_NOTE.exec(message)?.[0] ?? '';
  const body = message.slice(note.length);
  const [, fence, inner] = BLOCK.exec(body) ?? [];
  // Anton's fence is longer than any run of backticks in the text, so a body
  // that holds the fence inside is markdown with blocks of its own.
  const verbatim = inner !== undefined && !inner.includes(fence);
  return { note: note.trim(), text: verbatim ? inner : body, verbatim };
}
