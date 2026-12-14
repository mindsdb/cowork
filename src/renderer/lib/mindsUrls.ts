// MindsHub URL family — shared by the arcade onboarding screens and the
// cowork SPA views (billing/API-key links), so every external MindsHub
// destination is derived in one place from the two VITE_ overrides.

import { START_SURFACE_PARAM, coworkStartSurface } from './startSurface';

// Derive the MindsHub API base from the SPA's own origin so a single web build
// serves every environment without baking a per-env URL. The MindsHub cloud API
// is a sibling of the cowork host on the same domain, reached by swapping the
// leading `cowork` token of the first host label for `api`. Two host shapes:
//   static: cowork.<env>.mindshub.ai   -> api.<env>.mindshub.ai
//           cowork.mindshub.ai (prod)  -> api.mindshub.ai
//   PR:     cowork-<pr>.dev.mindshub.ai -> api-<pr>.dev.mindshub.ai
//
// Only derive on a real remote host whose first label is a cowork host. In
// Electron the renderer loads over file:// (no meaningful origin), localhost dev
// has no sibling `api` host, and an unrecognised host shape can't be mapped, so
// all three fall back to prod. This matches the behaviour the tests lock in and
// avoids the file:// misfire that once stranded auth on the dev host.
function deriveMindsApiBaseFromOrigin(): string | null {
  if (typeof window === 'undefined') return null;
  const { protocol, hostname, host } = window.location;
  const isRemoteWeb =
    (protocol === 'http:' || protocol === 'https:') &&
    hostname !== 'localhost' &&
    hostname !== '127.0.0.1' &&
    hostname !== '::1';
  if (!isRemoteWeb) return null;
  const [first, ...rest] = host.split('.');
  if (first !== 'cowork' && !first.startsWith('cowork-')) return null;
  const apiFirst = first.replace(/^cowork/, 'api');
  return `${protocol}//${[apiFirst, ...rest].join('.')}`;
}

export const MINDS_API_BASE =
  import.meta.env.VITE_MINDS_API_URL
  || deriveMindsApiBaseFromOrigin()
  // `vite dev` with no baked VITE_MINDS_API_URL targets staging, not prod, so a
  // bare `npm run dev` never authenticates against production. Built renderers
  // carry a baked URL, so this ternary only affects local dev.
  || (import.meta.env.DEV ? 'https://api.staging.mindshub.ai' : 'https://api.mindshub.ai');

// Rewrite the leading `api` service token of the resolved MindsHub API base to
// another role, handling both host shapes: `://api.` (static) and `://api-`
// (PR). Keeps auth/console in lockstep with whatever MINDS_API_BASE resolved to
// (origin-derived OR an explicit VITE_MINDS_API_URL override).
//
// **The console is the one role the token swap gets wrong in a PR environment.**
// A per-PR env serves the console with no service prefix at all — argocd-envs
// derives that host as `<envName>.dev.mindshub.ai`, while auth keeps its prefix
// (`auth-<envName>.dev…`). So swapping `api-` for `console-` yields
// `console-pr-<n>.dev.mindshub.ai`, which does not resolve, and every console
// deep link in this file 404s in a PR env. Measured: that host answers 404 and
// `pr-cowork-744.dev.mindshub.ai` answers 200. Dropping the prefix is the
// derivation the chart actually implies. Permanent envs are untouched, because
// there the console does carry its own `console.` label.
const mindsServiceHost = (role: 'auth' | 'console' | 'cowork' | 'view'): string => {
  if (role === 'console' && MINDS_API_BASE.includes('://api-')) {
    return MINDS_API_BASE.replace('://api-', '://');
  }
  return MINDS_API_BASE.replace(/:\/\/api([.-])/, `://${role}$1`);
};

// Keycloak host, derived from the SAME resolved base as everything else
// (api.X → auth.X) so the login flow (keycloak.ts, which imports
// MINDS_KEYCLOAK_URL) and the sign-up link below can never point at different
// environments. VITE_KEYCLOAK_URL wins as an explicit override; otherwise we
// derive from MINDS_API_BASE — the *already-resolved* value, so when
// VITE_MINDS_API_URL is unset (prod builds don't pass it) auth tracks the same
// prod fallback the API host uses. Deriving from the resolved base — not a
// runtime web-vs-Electron guess — is what keeps the two in lockstep: the
// packaged desktop app serves the renderer over file://, so any protocol-based
// "isWeb" heuristic misfires and would strand auth on the dev host.
export const MINDS_KEYCLOAK_URL = import.meta.env.VITE_KEYCLOAK_URL
  || `${mindsServiceHost('auth')}/auth`;
// Strip only a TRAILING "/auth" — a bare .replace('/auth','') matches the
// "//auth" inside the domain (https://auth.mindshub.ai) and mangles the
// URL into "https:/.mindshub.ai/auth", which fails to open.
const KEYCLOAK_BASE = MINDS_KEYCLOAK_URL.replace(/\/auth\/?$/, '');

// Single source of truth for the MindsHub console, derived from the same
// resolved API base as auth so a build cannot point billing at one environment
// while auth points at another.
//
// Nothing to flip when the desktop moves to prod. A prod build sets
// VITE_MINDS_API_URL to https://api.mindshub.ai (or leaves it empty, which
// falls back to prod), and this yields console.mindshub.ai on its own. An
// earlier version of this comment asked for the prod host to be hardcoded here;
// doing that now would break staging and PR builds.
//
// Deliberately NOT given its own VITE_ override, though auth has one. There is
// exactly one guarded input: gen-build-channel.mjs checks VITE_MINDS_API_URL
// against the build kind and fails the build when they disagree, e.g. a preview
// baked against the prod API. A separate console override would sit outside
// that guard, so a prod build could ship billing links pointing at staging with
// nothing catching it — and since ENG-1533 every one of those links emits a
// `billing_opened` event, which would then be measurable and wrong.
export const MINDS_CONSOLE_URL = mindsServiceHost('console');
// The console's home page, for links that mean "open the console". Never the
// bare root: the console now sends a fresh sign-in that lands on `/` to Cowork
// (ENG-4288), so a root link from inside Cowork would bounce straight back.
// `/home` is an explicit destination, which the console honours as it does
// any deep link.
export const MINDS_CONSOLE_HOME_URL = `${MINDS_CONSOLE_URL}/home`;
export const MINDS_BILLING_URL = `${MINDS_CONSOLE_URL}/settings/organization/billing`;
// The console opens its add-credits dialog on `?exhausted=1` for a billing
// owner (ENG-1782). For anyone else the same page opens a request-tokens
// dialog instead, so callers only use this for the owner.
export const MINDS_ADD_FUNDS_URL = `${MINDS_BILLING_URL}?exhausted=1`;
/* The same add-credits dialog opened on its automatic tab, so an offer to turn
   on auto top up lands on the form rather than on the billing page with the
   control still to be found. Owner-only for the reason MINDS_ADD_FUNDS_URL is:
   the console's auto top up controls call owner-only wallet endpoints, and a
   member who follows this link gets a dialog they cannot submit. */
export const MINDS_AUTO_TOP_UP_URL = `${MINDS_BILLING_URL}?autoTopUp=1`;
/* The billing page told to open the plan's confirm dialog. The console
   checks who may buy (the owner of a personal organization) before it
   subscribes, so the link is safe to follow for anyone; callers only offer
   it where a purchase can be made. Always opened through `mindsUpgradeUrl`,
   which names the organization. */
export const MINDS_UPGRADE_URL = Object.freeze({
  plus: `${MINDS_BILLING_URL}?upgrade=plus`,
  pro: `${MINDS_BILLING_URL}?upgrade=pro`,
});
export type UpgradeTier = keyof typeof MINDS_UPGRADE_URL;
// The billing page scrolled to its "Use my balance beyond my plan" row (ENG-4707).
export const MINDS_BALANCE_USE_URL = `${MINDS_BILLING_URL}?highlight=balance-use`;
// The org's Budgets tab; an administrator raises a spent budget here.
export const MINDS_BUDGETS_URL = `${MINDS_BILLING_URL}?tab=budgets`;
// From a budget denial (the stopped-task card, Code's composer lip). `from` lets
// the console's Budgets tab count the visit as a denial's; other links stay bare.
export const MINDS_BUDGETS_DENIAL_URL = `${MINDS_BUDGETS_URL}&from=budget_denial`;
export const MINDS_API_KEY_URL = `${MINDS_CONSOLE_URL}/apiKeys`;

// Console settings pages the sidebar user menu deep-links to (ENG-1408) —
// same routes the web console's own user menu navigates to.
export const MINDS_PROFILE_URL = `${MINDS_CONSOLE_URL}/settings/personal/profile`;
export const MINDS_GENERAL_URL = `${MINDS_CONSOLE_URL}/settings/organization/general`;
export const MINDS_MEMBERS_URL = `${MINDS_CONSOLE_URL}/settings/organization/members`;
// The console's workspace list. Creating and managing a workspace lives there,
// not here, so the desktop selector deep-links out rather than growing a create
// flow of its own. Plural `workspaces` is the new namespace; singular
// `/settings/workspace/*` redirects to the organization pages.
export const MINDS_WORKSPACES_URL = `${MINDS_CONSOLE_URL}/settings/workspaces`;

/**
 * A console link that names the organization and account it was opened for
 * (ENG-3274). The console's active organization is one value per account,
 * shared by every surface, so a bare link showed whatever the browser session
 * happened to have active: another organization when the account had been
 * switched on the web since, or another account's pages entirely when the
 * browser was signed in as someone else. The console reads these parameters
 * on landing, switches to the organization when it can, and says so when it
 * cannot. Either value may be unknown; whatever is known is sent.
 */
export function consoleUrlFor(
  url: string,
  { organizationId, subject }: { organizationId?: string | null; subject?: string | null },
): string {
  const target = new URL(url);
  if (organizationId) target.searchParams.set('organization', organizationId);
  if (subject) target.searchParams.set('subject', subject);
  return target.toString();
}

/** The console link that opens the plan's confirm dialog for `tier` (Plus
 *  unless Pro is named), for the organization and account this session runs
 *  in. A `placement` names the card or control that offered the upgrade, and
 *  the link carries it as its start surface when coworkStartSurface gives one
 *  (see startSurface.ts). */
export function mindsUpgradeUrl(
  tier: string | null | undefined,
  account: { organizationId?: string | null; subject?: string | null } = {},
  placement?: string | null,
): string {
  const target = new URL(consoleUrlFor(MINDS_UPGRADE_URL[tier === 'pro' ? 'pro' : 'plus'], account));
  const startSurface = coworkStartSurface(placement);
  if (startSurface) target.searchParams.set(START_SURFACE_PARAM, startSurface);
  return target.toString();
}

// Environment-independent MindsHub destinations (docs site + support page).
export const MINDS_DOCS_URL = 'https://docs.mindshub.ai';
// The API docs the user menu links to (ENG-4288). The docs site's home is the
// API reference today; named apart so the menu link can move to a deeper page
// without touching anything else that means "the docs".
export const MINDS_API_DOCS_URL = `${MINDS_DOCS_URL}/`;
export const MINDS_SUPPORT_URL = 'https://mindshub.ai/support';

// Desktop app download. `os=auto` lets the marketing page detect the visitor's
// OS server-side and serve the right installer; `from` tags the referral
// source for attribution, so traffic off the post-verification welcome page is
// separable from the in-app "coming soon to Cloud" prompt (`from=cowork-web`).
export const MINDS_DOWNLOAD_URL = 'https://mindshub.ai/download?os=auto&from=cowork-welcome';

// Cowork web, derived from the same resolved API base as everything above, so
// the desktop app (whose renderer is served over file://, not from Cowork web)
// still knows the Cowork web host of its own environment. The plain token swap
// is right for this role in every shape, PR environments included:
//   api.mindshub.ai              -> cowork.mindshub.ai
//   api.staging.mindshub.ai      -> cowork.staging.mindshub.ai
//   api-pr-<n>.dev.mindshub.ai   -> cowork-pr-<n>.dev.mindshub.ai
// On Cowork web itself this is its own origin, because MINDS_API_BASE was
// derived from that origin in the first place.
export const MINDS_COWORK_WEB_URL = mindsServiceHost('cowork');

// The view host that serves published artifacts in this environment. The same
// token swap as Cowork web above: a PR environment's view host is
// view-<env>.dev.mindshub.ai.
export const MINDS_VIEW_URL = mindsServiceHost('view');

/** Where a sign-up link was clicked: the desktop app or Cowork web. */
export type SignupSource = 'desktop' | 'web';

/**
 * Cowork web's landing page for a brand-new account (ENG-4288). `welcome=1`
 * tells Cowork web the account was just created; `from=desktop` says the
 * sign-up started in the desktop app, so the page can point back to it. A
 * sign-up from Cowork web carries no `from`: that person is already where they
 * belong.
 */
export function coworkWelcomeUrl(source: SignupSource): string {
  const target = new URL(`${MINDS_COWORK_WEB_URL}/`);
  target.searchParams.set('welcome', '1');
  if (source === 'desktop') target.searchParams.set('from', 'desktop');
  return target.toString();
}

// MindsHub sign-up: the Keycloak registration flow (not the account page).
// Built from the base vars so it stays correct if VITE_KEYCLOAK_URL /
// VITE_MINDS_API_URL are overridden for a non-prod environment.
//
// A new account lands in Cowork web with the composer ready, not in the
// console (ENG-4288): people should try the product before they meet budgets
// and settings. Keycloak's public-client allowlists `https://cowork.<env>/*`
// in prod, staging and dev, and `https://cowork-<env>.dev…/*` in every PR
// environment, so this redirect URI is accepted everywhere the link is built.
export function mindsRegisterUrl(source: SignupSource): string {
  return `${KEYCLOAK_BASE}/auth/realms/mindsdb/protocol/openid-connect/registrations?client_id=public-client&response_type=code&scope=openid&redirect_uri=${encodeURIComponent(coworkWelcomeUrl(source))}`;
}
