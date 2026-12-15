// Hand-written types for consoleHandoff.js, same pattern as analytics.d.ts.
// Only the members imported from TypeScript are declared.

/**
 * Stash a console link's `?from=console&mode=…&sample=…`, or a website link's
 * `?from=site&usecase=…`, in sessionStorage and
 * strip those params from the address bar, before the Keycloak redirect drops
 * the query string. Never throws.
 */
export function captureConsoleHandoff(
  loc?: Pick<Location, 'search' | 'pathname' | 'hash'>,
  storage?: Storage | null,
): void;

/** How long a held handoff stays usable: a login round trip. */
export const HANDOFF_MAX_AGE_MS: number;

/** The pending handoff, left in place, or null when there is none. */
export function peekConsoleHandoff(storage?: Storage | null, now?: number): unknown;
