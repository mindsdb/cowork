import { isPreviewListenerHost } from './preview-listener';

const ALLOWED_PROTOCOLS = new Set(['https:', 'http:', 'mailto:']);

/**
 * Normalize a URL before handing it to the OS browser or a new browser tab.
 * A string prefix check is insufficient here: URL parsing is the canonical
 * authority for schemes and keeps `javascript:`, `file:` and custom handlers
 * out of `shell.openExternal` (desktop) and `window.open` (web) alike.
 * `mailto:` is allowed: it only opens a mail draft, and chat links rely on it.
 */
export function normalizeExternalBrowserUrl(value: unknown): string | null {
  if (typeof value !== 'string' || !value.trim()) return null;
  try {
    const parsed = new URL(value);
    if (!ALLOWED_PROTOCOLS.has(parsed.protocol)) return null;
    // A preview listener link carries a capability that works until the
    // server restarts; it must never reach another browser or its history.
    // The server decodes the path, so the check does too; a malformed escape
    // throws and is refused.
    if (isPreviewListenerHost(parsed.hostname) && decodeURIComponent(parsed.pathname).startsWith('/_t/')) return null;
    return parsed.href;
  } catch {
    return null;
  }
}
