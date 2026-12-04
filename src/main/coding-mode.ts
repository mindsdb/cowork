// Coding mode (ENG-1656 follow-up): detect a locally-installed `claude` CLI.
// The actual launch (spawning it, authenticated against MindsHub Inference)
// lives in coding-terminal.ts, which embeds the session in the app via a
// real PTY instead of an external terminal window.
import { authHeader } from './server-auth';
import { getServerPort } from './server-process';
import { findOnPath } from './uv-paths';

const REQUEST_TIMEOUT_MS = 10_000;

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

export interface MindsInferenceKey {
  key: string | null;
  // The server's reason when it has no key to give, e.g. signed in but no turn key yet.
  reason: string | null;
}

/** The MindsHub key the embedded Claude Code CLI bills with: the turn key pinned to
 * the organization this desktop has mounted (`GET /runtime-credential/minds/inference-key`).
 * Never the login token, which bills whatever organization the Web has active. An older
 * server without that route answers 404, and only then is `reveal-key/minds` read. */
export async function revealMindsApiKey(): Promise<MindsInferenceKey> {
  const none = { key: null, reason: null };
  const port = getServerPort();
  if (!port) return none;
  try {
    const origin = `http://127.0.0.1:${port}/api/v1`;
    const init = { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS), headers: { ...authHeader() } };
    let res = await fetch(`${origin}/runtime-credential/minds/inference-key`, init);
    if (res.status === 404) res = await fetch(`${origin}/settings/reveal-key/minds`, init);
    if (res.status === 409) {
      const body = (await res.json().catch(() => null)) as { detail?: { message?: unknown } } | null;
      const message = body?.detail?.message;
      return { key: null, reason: typeof message === 'string' ? message : null };
    }
    if (!res.ok) return none;
    const data = (await res.json()) as { value?: unknown };
    const value = typeof data?.value === 'string' ? data.value : null;
    return { key: value && value.length > 0 ? value : null, reason: null };
  } catch {
    return none;
  }
}
