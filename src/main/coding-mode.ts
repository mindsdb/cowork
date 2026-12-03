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

/** The MindsHub Inference host the stored key was actually minted against
 * (`GET /settings/` → the `minds_url` row) — NOT a hardcoded prod URL.
 * minds-auth.ts mints/renews the key against whatever channel this build
 * is on (dev/preview/stable → staging, prod → prod) and writes both the
 * key and this URL together, so reading them from the same place is the
 * only way they can't drift apart. A build on a non-prod channel sending
 * its staging-minted key to a hardcoded prod host 401s even though the
 * key itself is perfectly valid — confirmed by hand: the exact same key
 * that fails against api.mindshub.ai succeeds against
 * api.staging.mindshub.ai, whichever this setting actually points at. */
export async function revealMindsBaseUrl(): Promise<string | null> {
  const port = getServerPort();
  if (!port) return null;
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/v1/settings/`, {
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      headers: { ...authHeader() },
    });
    if (!res.ok) return null;
    const data = (await res.json()) as unknown;
    if (!Array.isArray(data)) return null;
    const entry = data.find((item) => item && typeof item === 'object' && (item as any).key === 'minds_url');
    const value = entry && typeof (entry as any).value === 'string' ? (entry as any).value : null;
    return value && value.length > 0 ? value : null;
  } catch {
    return null;
  }
}
