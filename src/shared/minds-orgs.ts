/**
 * Canonical organization shapes and selection decisions shared by the desktop
 * login flow and the web account menu. Network calls stay in their platform
 * owners; this file keeps ranking, personal-organization detection, and stored
 * desktop preference behavior testable without standing up Keycloak.
 */

import { sourceTranslator, type Translate } from './i18n/translate';
import appSource from './i18n/locales/en/app.json';

/** One organization a person belongs to, as the desktop shows it. */
export interface MindsOrg {
  /** Keycloak organization id — what `users/switch-organization` takes. */
  id: string;
  /** Raw Keycloak name. A personal organization's is `personal_<userId>`. */
  name: string;
  /** What a person reads. Keycloak's display name where the organization has
   *  one, which defaults to `Personal Organization` for a personal org. */
  displayName: string;
  /** Their own organization, rather than a company they belong to. */
  isPersonal: boolean;
  /**
   * The org's icon, from the Keycloak org attribute
   * `brand_icon_url`. Present only when the org has one; the renderer still
   * checks the URL's host before showing it (lib/orgBranding.ts).
   */
  iconUrl?: string;
}

/** The organizations a person belongs to, and which one their token names. */
export interface MindsOrgList {
  orgs: MindsOrg[];
  activeOrgId: string | null;
  /** False only when the read of the person's memberships failed or answered
   *  no list, so `orgs` may miss some and a later read is worth trying. The
   *  listing answers every membership in one list (listUserOrgs in
   *  src/main/minds-auth.ts). */
  complete?: boolean;
}

/** Shape `minds-auth` collects from the token claim and Keycloak's org reads. */
export interface OrgSource {
  id: string;
  name?: string;
  slug?: string;
  iconUrl?: string;
}

/** The Keycloak org attribute auth writes the org's icon URL to. */
export const BRAND_ICON_ATTRIBUTE = 'brand_icon_url';

/**
 * The org's icon URL from a Keycloak organization's `attributes`, whose values
 * are lists of strings (a bare string is accepted too). Undefined when unset.
 */
export function brandIconFromAttributes(attributes: unknown): string | undefined {
  if (!attributes || typeof attributes !== 'object' || Array.isArray(attributes)) return undefined;
  const raw = (attributes as Record<string, unknown>)[BRAND_ICON_ATTRIBUTE];
  const value = Array.isArray(raw) ? raw[0] : raw;
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

/** Keycloak's name for a user's own organization. Auth builds the same string
 *  in `auth/keycloak/helpers/orgs.py` (`personal_org_name`), and the Keycloak
 *  side of it lives in `PersonalOrganizationProvisioner.java`. */
export function personalOrgName(userId: string): string {
  return `personal_${userId}`;
}

/** Keycloak's names for an organization that are ids, not names a person
 *  reads: `staff-org-<uuid>`, which MindsHub's staff organization create
 *  builds from its creation id, and `personal_<uuid>` (personalOrgName), a
 *  user's own organization, whoever's it is. The readable name is the display
 *  name, and a rename changes only that, so neither is a name to print. */
const ID_ORG_NAME = /^(?:staff-org-|personal_)[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Whether a Keycloak organization name is an id, a staff-created
 *  organization's or a personal one's, rather than a name a person reads. */
export function isIdOrganizationName(name: string | null | undefined): boolean {
  return typeof name === 'string' && ID_ORG_NAME.test(name);
}

/**
 * What to call a personal organization when Keycloak's own label is not to
 * hand. Only the membership listing carries Keycloak's display name, so readers
 * that run before or without it fall back here rather than to
 * `personal_<uuid>` or to nothing.
 *
 * One word on purpose. This sits beside the account name in a sidebar footer
 * that truncates, and "Personal organization" is long enough there to ellipsize
 * both halves into `System A… · Personal organi…`.
 */
export const PERSONAL_ORG_LABEL = 'Personal';

/* The label as shown lives in the `app` catalog (`orgs.personal`): the
   renderer passes its `app` translator to organizationLabel and
   orgDisplayName. PERSONAL_ORG_LABEL itself stays English: it is also stored
   as account data. */
const english: Translate = sourceTranslator(appSource);
const AUTH_PERSONAL_ORG_DISPLAY_NAME = 'Personal Organization';

/**
 * What to print for an organization.
 *
 * `displayName` stays truthful — it is the name Keycloak holds — and this is
 * the presentation layer over it. The two come apart for a personal
 * organization: Keycloak's generated label is normalized to
 * `PERSONAL_ORG_LABEL`, while a user-chosen display name stays visible.
 *
 * Why this exists at all. Every reader used to write `org.displayName` inline,
 * which meant the label a personal organization got depended on whether the
 * membership listing had resolved yet: the token-claim path already substituted
 * `PERSONAL_ORG_LABEL`, the listing path did not, and the listing won. So the
 * row painted `Personal` and then replaced it with the long name a beat later
 * (ENG-2109). One function is what stops the two paths disagreeing.
 *
 * Deliberately NOT folded into `toMindsOrg`. `displayName` means "the name
 * Keycloak gave this organization", other readers depend on that, and the two
 * hosts already answer "what if there is no display name" differently. Keeping
 * the substitution here leaves the data honest and the choice in one place.
 */
export function organizationLabel(org: MindsOrg | null | undefined, t: Translate = english): string | null {
  if (!org) return null;
  if (org.isPersonal && isGeneratedPersonalOrgName(org)) return t('orgs.personal');
  return org.displayName || org.name || null;
}

/** An organization name carried as account data (accountUser's `org`), for
 *  display: PERSONAL_ORG_LABEL in the reader's language, anything else as is. */
export function orgDisplayName(name: string | null | undefined, t: Translate = english): string | null {
  if (!name) return null;
  return name === PERSONAL_ORG_LABEL ? t('orgs.personal') : name;
}

/**
 * Whether a personal organization is still wearing the name the system gave it.
 *
 * Renaming an organization is a real, audited feature - `rename()` in auth's
 * `accounts/services/organization_admin.py`, which has no personal-org guard -
 * and auth deliberately preserves a name the user chose: `personal_org_sync`
 * skips any display name that `is_default_personal_org_display_name`
 * (`auth/keycloak/helpers/orgs.py`) does not recognise as system-generated.
 * Substituting `PERSONAL_ORG_LABEL` unconditionally would throw that choice
 * away at the last hop, so this mirrors the same test.
 *
 * The generated forms are blank, the raw `personal_<uuid>` slug, auth's current
 * `Personal Organization` label, its earlier `Personal` fallback, and every
 * version of the `<owner>'s organization` rule. The owner has been the full
 * email, the email local part and the first name across builds, so the suffix
 * identifies the legacy shape.
 *
 * Known imprecision, accepted: auth compares against the exact strings it would
 * generate for *this* user, which needs their email and first name. This has
 * only the organization, so a user who renames theirs to something ending in
 * "'s organization" is read as generated and shown "Personal". Threading
 * identity through four presentation call sites costs more than that case does.
 */
export function isGeneratedPersonalOrgName(org: MindsOrg): boolean {
  const current = (org.displayName || '').trim();
  if (!current) return true;
  if (current === org.name) return true;
  if (current === PERSONAL_ORG_LABEL) return true;
  if (current === AUTH_PERSONAL_ORG_DISPLAY_NAME) return true;
  return current.endsWith("'s organization");
}

/**
 * Turn what Keycloak returned into the shape the UI reads.
 *
 * `displayName` deliberately falls back to the raw name rather than to a
 * label of our own. Auth owns the generated display-name rule, and rebuilding
 * it here would create another copy that can drift on its own schedule.
 *
 * What a caller does when Keycloak has no display name to give is the caller's
 * decision, and the two hosts answer it differently. Desktop shows nothing.
 * Web substitutes a readable generic label, because the account menu is the
 * only place a person can see which organization they are in and a blank row
 * there is worse than a non-specific one.
 */
export function toMindsOrg(source: OrgSource, userId: string): MindsOrg {
  const name = source.slug ?? source.name ?? source.id;
  return {
    id: source.id,
    name,
    displayName: source.name ?? name,
    isPersonal: name === personalOrgName(userId),
    ...(source.iconUrl ? { iconUrl: source.iconUrl } : {}),
  };
}

/**
 * Company organizations first, personal ones after, original order kept inside
 * each group.
 *
 * The order within a group is the order Keycloak listed them, which is what
 * makes "the first company organization" a stable answer across sign-ins rather
 * than one that moves when a membership is added.
 */
export function rankMindsOrgs(orgs: MindsOrg[]): MindsOrg[] {
  const company = orgs.filter((org) => !org.isPersonal);
  const personal = orgs.filter((org) => org.isPersonal);
  return [...company, ...personal];
}

/**
 * The organization to make active for this desktop session.
 *
 * A pick the person made themselves always wins, and it wins for as long as
 * they are still a member — that is the whole reason it is stored. Without
 * that check a revoked membership would pin the app to an organization it can
 * no longer reach and the ranking could never recover it.
 */
export function chooseMindsOrg(
  orgs: MindsOrg[],
  preferredOrgId: string | null,
): MindsOrg | null {
  const preferred = preferredOrgId
    ? orgs.find((org) => org.id === preferredOrgId)
    : undefined;
  if (preferred) return preferred;
  return rankMindsOrgs(orgs)[0] ?? null;
}

/** Whether a picker is worth showing during onboarding. One company
 *  organization is not a choice, it is a label. */
export function needsOrgPick(orgs: MindsOrg[]): boolean {
  return orgs.filter((org) => !org.isPersonal).length > 1;
}

// ── The stored pick ───────────────────────────────────────────────
//
/**
 * Kept in the Cowork home's `state.json` beside the provider preferences, and
 * keyed by the Keycloak subject: one machine can be signed into a different
 * account tomorrow, and inheriting the last person's organization would move
 * their session with nothing on screen saying so.
 */

const ORG_PREFERENCE_KEY = 'mindsOrganization';

interface OrgPreference {
  sub: string;
  orgId: string;
  /** Absent on entries written before ENG-2199 — see `readOrgPreference`. */
  chosenByUser?: boolean;
}

/** The organization this install last settled on, and who decided it. */
export interface StoredOrgPick {
  orgId: string;
  /**
   * A person named this organization, rather than something landing on it for
   * them. It is the difference between a preference that may be automatically
   * revised and one that may not, so it has to be recorded rather than
   * inferred from the id.
   */
  chosenByUser: boolean;
}

function preferencesOf(state: unknown): Record<string, unknown> {
  const preferences = (state as { preferences?: unknown } | null)?.preferences;
  return preferences && typeof preferences === 'object'
    ? preferences as Record<string, unknown>
    : {};
}

/**
 * The organization this account last settled on, or null.
 *
 * An entry with no `chosenByUser` reads as **chosen**. Before ENG-2199 this key
 * was only ever written on the two paths a person drives — the onboarding
 * picker and the account-menu switch — so a legacy entry is by construction
 * somebody's decision, and defaulting it to `false` would hand every existing
 * install's deliberate choice back to the automatic selection.
 */
export function readOrgPreference(state: unknown, sub: string): StoredOrgPick | null {
  const stored = preferencesOf(state)[ORG_PREFERENCE_KEY] as OrgPreference | undefined;
  if (!stored || typeof stored !== 'object') return null;
  if (stored.sub !== sub || !stored.orgId) return null;
  return { orgId: stored.orgId, chosenByUser: stored.chosenByUser !== false };
}

/** `state` with this account's pick recorded, leaving every other key alone. */
export function writeOrgPreference(
  state: unknown,
  sub: string,
  orgId: string,
  chosenByUser: boolean,
): Record<string, unknown> {
  const base = (state && typeof state === 'object' ? state : {}) as Record<string, unknown>;
  return {
    ...base,
    preferences: {
      ...preferencesOf(state),
      [ORG_PREFERENCE_KEY]: { sub, orgId, chosenByUser },
    },
  };
}
