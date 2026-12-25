import { isPreviewListenerHost } from './preview-listener';

const BROWSER_PROTOCOLS: ReadonlySet<string> = new Set(['https:', 'http:', 'mailto:']);
const WEB_PROTOCOLS: ReadonlySet<string> = new Set(['https:', 'http:']);

/* URL parsing is the canonical authority for schemes; a string prefix check
   is insufficient. */
function normalizeUrl(value: unknown, protocols: ReadonlySet<string>): string | null {
  if (typeof value !== 'string' || !value.trim()) return null;
  try {
    const parsed = new URL(value);
    if (!protocols.has(parsed.protocol)) return null;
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

/**
 * Normalize a URL before handing it to the OS browser or a new browser tab.
 * Keeps `javascript:`, `file:` and custom handlers out of `shell.openExternal`
 * (desktop) and `window.open` (web) alike. `mailto:` is allowed: it only opens
 * a mail draft, and chat links rely on it.
 */
export function normalizeExternalBrowserUrl(value: unknown): string | null {
  return normalizeUrl(value, BROWSER_PROTOCOLS);
}

/**
 * Normalize a web page's URL: `http:` and `https:` only. For links that a
 * repository, a server or a program's output supplies, which never need a
 * mail draft or an application handler.
 */
export function normalizeWebUrl(value: unknown): string | null {
  return normalizeUrl(value, WEB_PROTOCOLS);
}
