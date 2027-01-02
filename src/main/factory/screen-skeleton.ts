/* A text's letters and digits, which the screen check (claude-screen.ts)
 * and the restore watch (restore-watch.ts) match Claude Code's screen by.
 * It imports nothing, so the Claude hook entry (cowork-hook.ts), which every
 * cold hook loads, can name a prompt's head without loading the screen
 * parser. */

/* The most characters of a prompt's first line a hook's head carries. */
export const PROMPT_HEAD_MAX_CHARS = 512;

/* A text's letters and digits, in Unicode's composed form. */
export function skeletonOf(text: string): string {
  return text.normalize('NFC').replace(/[^\p{L}\p{N}]/gu, '');
}

/* The skeleton (letters and digits) of a prompt's first line, as a hook
   hands it to the pty host's restore watch: at most PROMPT_HEAD_MAX_CHARS
   of it. */
export function promptHead(prompt: string): string {
  return skeletonOf(prompt.split('\n', 1)[0] ?? '').slice(0, PROMPT_HEAD_MAX_CHARS);
}
