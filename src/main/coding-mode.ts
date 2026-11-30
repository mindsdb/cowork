/*
 * Detects a locally installed `claude` CLI. coding-terminal.ts runs it in a
 * real PTY embedded in the task view, on the user's own sign-in.
 */
import { findOnPath } from './uv-paths';

export interface ClaudeCodeDetection {
  installed: boolean;
  path: string | null;
}

/** Is the `claude` CLI on this machine's PATH? Reuses the same probe the
 * installer uses for `uv` — `where`/`which` on an augmented PATH. */
export async function detectClaudeCode(): Promise<ClaudeCodeDetection> {
  const resolved = await findOnPath('claude');
  return { installed: resolved !== null, path: resolved };
}
