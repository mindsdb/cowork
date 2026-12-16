// Hand-written types for settingsDeepLink.js, same pattern as consoleHandoff.d.ts.
// Every export of the module is declared; declare new ones here.

/**
 * Stash a `?settings=…&section=…` link in sessionStorage and strip those
 * params from the address bar, before the Keycloak redirect drops the query
 * string. Never throws.
 */
export function captureSettingsDeepLink(
  loc?: Pick<Location, 'search' | 'pathname' | 'hash'>,
  storage?: Storage | null,
): void;

/** The Settings pages a link may open, each with the parts it may scroll to. */
export const SETTINGS_DEEP_LINKS: Readonly<{
  appearance: readonly string[];
  branding: readonly string[];
}>;

export interface SettingsDeepLink {
  page: string;
  section: string | null;
}

/** The page and part a query asks for, or null. A page alone is fine. */
export function parseSettingsDeepLink(search: string): SettingsDeepLink | null;

/** Return the pending link and forget it, so it applies exactly once. */
export function takeSettingsDeepLink(storage?: Storage | null, now?: number): SettingsDeepLink | null;
