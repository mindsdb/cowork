import { PLATFORM_UI } from '../../lib/deployment';
/**
 * `<UserMenu>` — the signed-in sidebar footer row: avatar (or initials
 * placeholder), display name, and org, opening a dropdown with the account
 * destinations. Parity with the web console's user menu (ENG-1408).
 *
 * The primary actions are Settings, Billing & Usage, Members, API keys, API
 * docs, Help & Feedback, and Logout. Manage organization appears when the
 * active organization has a readable label. External destinations carry an ↗ hint so the jump out of the
 * app is telegraphed before the click.
 *
 * **The organization picker lives here rather than in the rail**, and the
 * workspace picker's placement is the same decision read the other way. An
 * organization is who is paying; a workspace is a container inside it. The
 * account menu is about identity, so the organization belongs in it and the
 * workspace does not, which is why the workspace picker is its own control
 * immediately above this footer rather than a group in here. The console puts
 * its organization selector in exactly this menu too.
 *
 * Switching costs more than a label: the active organization controls the
 * tenant that subsequent requests address. Desktop refreshes its session in
 * main; web refreshes Keycloak and reloads the renderer. That is why rows
 * disable while a switch is in flight and a refusal gets a written response.
 */

import { useRef, useState } from 'react';
import {
  ArrowUpRight,
  BookOpen,
  Building2,
  Check,
  CircleHelp,
  CreditCard,
  Download,
  EllipsisVertical,
  KeyRound,
  Languages,
  LogOut,
  Palette,
  Settings,
  Sparkles,
  UsersRound,
} from 'lucide-react';
import { Icon } from './ui/Icon';
import Menu from './ui/Menu';
import Spinner from './ui/Spinner';
import { useToastManager } from './ui/Toast';
import { ConfirmModal } from './ConfirmModal';
import { OrgIcon } from './OrgIcon';
import { useOrgIcons } from '../lib/orgIcons';
import { trustedOrgIcon } from './OrgIcon';
import { useLogout, LOGOUT_CONFIRM_COPY } from '../hooks/useLogout';
import { useMindsOrgs } from '../hooks/useMindsOrgs';
import { useOrgBrandingName } from '../hooks/useOrgBrandingName';
import { claimOrgName } from '../lib/orgSharing';
import { rememberLastOrg, useOrgLanding } from '../lib/orgLanding';
import { noteOrgSwitchIntent, useOrgChangeTracking } from '../lib/orgChangeTracking';
import { organizationLabel, orgDisplayName } from '../../../shared/minds-orgs';
import { accountInitials } from '../lib/accountUser';
import { trackBillingOpened, trackMenuApiDocsClicked, trackMenuApiKeysClicked } from '../lib/analytics';
import { offersBilling } from '../lib/billingLinks';
import { useUpgradeOffer } from '../hooks/useUpgradeOffer';
import { badgeVariants } from './ui/Badge';
import { cn } from '../lib/cn';
import { openExternal } from '../../platform/host';
import { desktopDownloadUrl, desktopOfferAvailable } from '../lib/desktopOffer';
import { useLanguagePicker } from '../views/settings/LanguageSection';
import {
  MINDS_API_DOCS_URL,
  MINDS_API_KEY_URL,
  MINDS_BILLING_URL,
  MINDS_GENERAL_URL,
  MINDS_MEMBERS_URL,
  MINDS_SUPPORT_URL,
  consoleUrlFor,
} from '../../lib/mindsUrls';
import { sharedTranslator, useTranslation } from '../../lib/i18n';

const icon = (I) => <Icon of={I} size={14} />;

// Right-aligned ↗ on items that leave the app for the OS browser.
const EXTERNAL_HINT = <Icon of={ArrowUpRight} size={12} />;

// `beforeOpen` runs just before the jump out, for the one destination that is
// measured (ENG-1533). Per-item rather than inside this helper: Members and
// Help & Feedback are not billing, and stamping them with a billing event to
// save a parameter is how an event stops meaning its name.
// `t` comes from the caller's render so the tooltip follows the language.
const externalItem = (t, Ico, label, url, beforeOpen) => ({
  icon: icon(Ico),
  label,
  hint: EXTERNAL_HINT,
  title: t('common.opensInBrowser'),
  onClick: () => {
    beforeOpen?.();
    openExternal(url);
  },
});

function Avatar({ user, size = 22 }) {
  // Falls back to initials when the account has no picture claim — and when
  // the picture URL fails to load (stale/blocked avatar hosts must not leave
  // a broken-image glyph in the footer).
  const [imgFailed, setImgFailed] = useState(false);
  if (user.picture && !imgFailed) {
    return (
      <img
        src={user.picture}
        alt=""
        referrerPolicy="no-referrer"
        onError={() => setImgFailed(true)}
        style={{ width: size, height: size }}
        className="rounded-full shrink-0 object-cover"
      />
    );
  }
  return (
    <span
      aria-hidden="true"
      style={{ width: size, height: size, fontSize: Math.round(size * 0.45) }}
      className="rounded-full shrink-0 inline-flex items-center justify-center font-bold text-accent select-none bg-[color-mix(in_srgb,var(--accent)_18%,var(--surface))] border border-solid border-[color-mix(in_srgb,var(--accent)_35%,transparent)]"
    >
      {accountInitials(user)}
    </span>
  );
}


/* The plan this personal organization is on, and the next one up as a small
   pill: Free → Get Plus, Plus → Upgrade to Pro, Pro names the plan only. Only
   someone who may buy sees it (useUpgradeOffer), so a member's row is unchanged.
   No `placement` means the plan alone: the menu header can't hold a control
   the arrow keys reach, so the menu offers the plan as an item instead. */
function PlanStatus({ upgrade, placement = null, className = '' }) {
  const { t } = useTranslation('shell');
  if (!upgrade.eligible || !upgrade.plan?.tier) return null;
  return (
    <div className={`flex flex-wrap items-center gap-x-2 gap-y-1 text-[12px] text-ink-3 ${className}`}>
      <span>{t('userMenu.plan', { tier: upgrade.plan.tier })}</span>
      {placement && upgrade.tier && (
        <button
          type="button"
          onClick={() => upgrade.open(upgrade.tier, placement)}
          // The accent badge's look, as a control: a button can't hold a Badge's span semantics.
          // Wraps rather than overflows in the narrowest sidebar with a long label; 11px is a pill's radius at one line and stays a rounded box at two.
          className={cn(badgeVariants({ variant: 'accent', size: 'md' }), 'h-auto min-h-[22px] max-w-full py-0.5 rounded-[11px] whitespace-normal text-left font-semibold cursor-pointer [-webkit-app-region:no-drag] hover:brightness-95')}
        >
          {t('userMenu.upgradeTo', { tier: upgrade.tier })}
        </button>
      )}
    </div>
  );
}

/* The plan line in the sidebar, above the usage bar it explains ("Free plan ·
   Get Plus" over "Session limit · 99% left") rather than under the account's
   name. Lined up with the bar's right edge. Its clicks keep the `account_row`
   placement, so the upgrade series stays one line across the move. */
export function SidebarPlanStatus() {
  const upgrade = useUpgradeOffer();
  return <PlanStatus upgrade={upgrade} placement="account_row" className="justify-end pl-2 pr-[18px] pt-1" />;
}

// `compact`: the avatar alone, for the collapsed sidebar's icon rail
// (ENG-4923); the menu then opens to the right of it.
// `onOpenAppearance` opens Display settings (theme and style) from the menu.
export function UserMenu({ user, onOpenSettings, onOpenAppearance, compact = false }) {
  const { t } = useTranslation('shell');
  const upgrade = useUpgradeOffer();
  const language = useLanguagePicker();
  const [logoutConfirmOpen, setLogoutConfirmOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const triggerRef = useRef(null);
  const { loggingOut, waitNote, logout } = useLogout();
  const { orgs, activeOrg, switching, switchOrg } = useMindsOrgs(user);
  // Observe the source organization before landing can record a new intent.
  useOrgChangeTracking({ sub: user.sub ?? null, activeOrg });
  const switchWithCause = async (organizationId, cause) => {
    const discardIntent = noteOrgSwitchIntent(user.sub ?? null, organizationId, cause);
    let result;
    try {
      result = await switchOrg(organizationId);
      return result;
    } finally {
      if (!result?.ok && !result?.reloadRequired) discardIntent();
    }
  };
  // MindsHub UI lands a company member in a company organization.
  useOrgLanding({
    sub: user.sub ?? null,
    orgs,
    activeOrg,
    switchOrg: (organizationId) => switchWithCause(organizationId, 'landing'),
  });
  const toastManager = useToastManager();
  // Each org's icon: /hub/org-icons first, then the Keycloak attribute.
  const orgIcons = useOrgIcons();
  const iconFor = (org) => (org ? orgIcons[org.id] ?? org.iconUrl : undefined);

  const displayName = user.name || user.username || user.email;
  // The org's display name from the branding read, for a claim that names
  // the org by an id (claimOrgName): someone else's personal organization.
  const brandingOrgName = useOrgBrandingName();
  // The listing wins over the token claim, because the claim carries no display
  // name: a personal organization's claim name is the raw `personal_<userId>`,
  // while Keycloak holds the label auth generated for it. `user.org` is the
  // fallback for the moments the listing has not arrived, and it is already
  // null rather than the raw slug.
  //
  // Both sides go through `organizationLabel`, so a personal organization reads
  // `Personal` whether or not the listing has landed. Reading `displayName`
  // directly here is what made the row paint `Personal` and then swap to auth's
  // long `<email>'s organization` (ENG-2109).
  const activeOrgName = PLATFORM_UI ? organizationLabel(activeOrg, sharedTranslator('app')) || orgDisplayName(claimOrgName(user, brandingOrgName), sharedTranslator('app')) : null;
  /* Console links say which organization and account they were opened for
     (ENG-3274), so the browser lands on this organization's page rather than
     whatever its own session has active. The listing's id is the one the
     switch uses; the token claim is the fallback before it lands. */
  const consoleLink = (url) => consoleUrlFor(url, {
    organizationId: activeOrg?.id ?? user.orgId ?? null,
    subject: user.sub ?? null,
  });
  // The console heads its menu with the email; fall back to whatever else names
  // the account so the header is never empty.
  const identity = user.email || user.username || user.name || null;

  /**
   * Which organization the person is waiting on, so the row they clicked can
   * say so. Separate from the hook's `switching`, which knows a switch is in
   * flight but not which row asked for it.
   *
   * Progress, never a result: the check stays where it is until the host says
   * the switch happened. Moving it here would paint the answer on a row that
   * can still be refused, which is how the app ends up disagreeing with the
   * organization its requests are scoped to.
   */
  const [pendingOrgId, setPendingOrgId] = useState(null);

  const pick = async (organizationId) => {
    setPendingOrgId(organizationId);
    let result;
    try {
      result = await switchWithCause(organizationId, 'menu');
    } finally {
      // A committed desktop switch replaces the document, so this state is
      // about to stop existing either way; clearing it matters for the
      // refusals, which leave the menu open and the row live again.
      setPendingOrgId(null);
    }
    /**
     * A possibly committed web switch reloads immediately. Do not paint an
     * error into the old tenant while navigation is tearing that UI down.
     */
    if (result?.ok || result?.reloadRequired) {
      /* The pick is where landing goes from now on, in every tab and window,
         personal included, once the switch went through or may have. A
         refused switch leaves the last organization as it was. The write is
         synchronous and runs before the reload the switch asked for takes
         the document down: location.reload() only queues the navigation. */
      rememberLastOrg(user.sub ?? null, organizationId);
      return;
    }
    toastManager.add({
      title: result?.error || t('userMenu.switchOrgFailed'),
      type: 'danger',
    });
  };

  const sectionHeading = (text) => (
    <div className="section-label">{text}</div>
  );

  const activeRowHint = <Icon of={Check} size={14} className="text-accent" />;
  // Same slot as the check, so the row acknowledges the click in the place the
  // answer will appear. Labelled for screen readers, which the check is not:
  // the check reads from the row it sits on, where this reports a state.
  const pendingRowHint = (
    <span role="status" aria-label={t('userMenu.changingOrg')}>
      <Spinner className="text-ink-3" />
    </span>
  );

  /**
   * One row per organization, the active one checked. Shown for a single
   * organization too, the way the console shows it: a checked row answers
   * "which organization am I in" outright, where an absent section leaves the
   * reader to infer it. The row is not a destination, and a second click during
   * an in-flight switch would race the first tenant transition.
   */
  const listedOrgRows = orgs.map((org) => {
    const isActive = org.id === activeOrg?.id;
    const isPending = org.id === pendingOrgId;
    const label = organizationLabel(org, sharedTranslator('app'));
    return {
      id: `organization-${org.id}`,
      // The org's own icon where it has one, else its initial.
      icon: <OrgIcon iconUrl={iconFor(org)} label={label} />,
      label,
      // Long names truncate in the row, so hover carries the whole one.
      title: label,
      hint: isPending ? pendingRowHint : (isActive ? activeRowHint : undefined),
      disabled: isActive || switching,
      /**
       * Held open for the whole switch. A desktop switch takes a second or
       * more — a Keycloak round trip, a token exchange and a sidecar restart
       * onto the new stores — and dismissing the menu on the click left that
       * second looking like nothing had happened at all, so people clicked
       * again. The spinner is only visible if the surface it sits on survives
       * long enough to show it.
       */
      keepOpen: true,
      onClick: isActive ? undefined : () => pick(org.id),
    };
  });

  /**
   * The listing is asynchronous and can fail, and on desktop it is answered by
   * a main process that may predate these channels. Name the organization the
   * token claim already knows about rather than dropping the section, so the
   * menu reads the same in every state and only the switch targets are missing.
   */
  const claimOnlyOrgRow = activeOrgName ? [{
    id: 'organization-active',
    icon: <OrgIcon label={activeOrgName} />,
    label: activeOrgName,
    title: activeOrgName,
    hint: activeRowHint,
    disabled: true,
  }] : [];

  const organizationRows = listedOrgRows.length ? listedOrgRows : claimOnlyOrgRow;
  const orgRows = PLATFORM_UI && organizationRows.length ? [
    { id: 'organization-group', heading: sectionHeading(t('userMenu.organization')) },
    ...organizationRows,
    { divider: true },
  ] : [];

  const items = [
    /**
     * Identity header — who you are signed in as, matching the console. The
     * organization is a separate fact with its own section below; letting it
     * stand in for the account here meant a menu that never named the person
     * and, when the organization could not be resolved, named nothing at all.
     */
    identity && {
      id: 'identity',
      // The account at a glance, as the console and Perplexity head theirs
      // (ENG-4923): picture, name, and the email under it when they differ.
      heading: (
        <div className="flex items-center gap-2.5 min-w-0 py-1">
          <Avatar key={user.picture || 'initials'} user={user} size={32} />
          <div className="min-w-0">
            <div className="text-[13px] font-semibold text-ink truncate" title={displayName}>
              {displayName}
            </div>
            {user.email && user.email !== displayName && (
              <div className="text-[12px] text-ink-3 truncate" title={user.email}>{user.email}</div>
            )}
            {/* The folded rail shows the avatar alone, so the plan lives here. */}
            {compact && <PlanStatus upgrade={upgrade} className="mt-1" />}
          </div>
        </div>
      ),
    },
    compact && identity && upgrade.tier && {
      id: 'upgrade',
      icon: <span className="inline-flex text-accent">{icon(Sparkles)}</span>,
      label: t('userMenu.upgradeTo', { tier: upgrade.tier }),
      onClick: () => upgrade.open(upgrade.tier, 'user_menu'),
    },
    identity && { divider: true },
    ...orgRows,
    { icon: icon(Settings), label: t('userMenu.settings'), onClick: onOpenSettings },
    // `nav`, not a paywall trigger (ENG-1533): nothing blocked this user, they
    // went looking. It has to be recorded — it is a real route to the billing
    // page, and a capped user who dismisses the card and uses the menu instead
    // is otherwise invisible — but any upgrade-intent analysis must exclude it.
    PLATFORM_UI && offersBilling() && externalItem(t, CreditCard, t('userMenu.billing'), consoleLink(MINDS_BILLING_URL), () => trackBillingOpened('nav')),
    PLATFORM_UI && externalItem(t, UsersRound, t('userMenu.members'), consoleLink(MINDS_MEMBERS_URL)),
    { divider: true },
    onOpenAppearance && { icon: icon(Palette), label: t('userMenu.appearance'), onClick: onOpenAppearance },
    // Every language by its own name, the Settings header picker's list; the
    // current one is named beside the row and checked in the fly-out.
    {
      icon: icon(Languages),
      label: language.t('language.title'),
      hint: language.options.find((o) => o.value === language.preference)?.label,
      submenu: language.options.map((option) => ({
        id: `language-${option.value}`,
        label: option.label,
        hint: option.value === language.preference ? activeRowHint : undefined,
        onClick: () => language.choose(option.value),
      })),
    },
    { divider: true },
    // Developer links (ENG-4288). Sign-in lands in Cowork rather than the
    // console, so a developer who came for the API needs a one-click route to
    // keys and docs. MindsHub-only, like the console links around them: keys
    // are a console page, and the docs describe the MindsHub API.
    PLATFORM_UI && externalItem(t, KeyRound, t('userMenu.apiKeys'), consoleLink(MINDS_API_KEY_URL), () => trackMenuApiKeysClicked()),
    PLATFORM_UI && externalItem(t, BookOpen, t('userMenu.apiDocs'), MINDS_API_DOCS_URL, () => trackMenuApiDocsClicked()),
    PLATFORM_UI && externalItem(t, CircleHelp, t('userMenu.help'), MINDS_SUPPORT_URL),
    // The hosted web build offers the desktop app, where Code and local
    // folders run.
    desktopOfferAvailable() && externalItem(t, Download, t('userMenu.installApp'), desktopDownloadUrl('account_menu')),
    // Creating or leaving an organization is a full console flow, so the menu
    // deep-links out rather than growing a second one that would open a
    // browser anyway. Shown whenever there is an organization to manage.
    ...(activeOrgName ? [externalItem(t, Building2, t('userMenu.manageOrg'), consoleLink(MINDS_GENERAL_URL))] : []),
    // Logout on both shells: Electron clears the refresh token + stored keys via
    // the bridge; web ends the Keycloak browser session (host.logout()). Both
    // funnel through useLogout() and the ConfirmModal below.
    { divider: true },
    { icon: icon(LogOut), label: t('userMenu.logout'), danger: true, onClick: () => setLogoutConfirmOpen(true) },
  ];

  const trigger = compact ? (
    <button
      ref={triggerRef}
      type="button"
      aria-haspopup="menu"
      aria-expanded={menuOpen}
      aria-label={t('userMenu.account')}
      title={displayName}
      onClick={() => setMenuOpen((current) => !current)}
      className="w-9 h-9 inline-flex items-center justify-center rounded-lg border-0 bg-transparent cursor-pointer p-0 transition-colors hover:bg-[color-mix(in_srgb,var(--ink)_6%,transparent)] [-webkit-app-region:no-drag]"
    >
      <Avatar key={user.picture || 'initials'} user={user} />
    </button>
  ) : (
    <button
      ref={triggerRef}
      type="button"
      aria-haspopup="menu"
      aria-expanded={menuOpen}
      onClick={() => setMenuOpen((current) => !current)}
      // Hover fill is a 6% ink mix (the .recent-item.is-selected treatment),
      // not a surface token — the light sidebar sits at ~#F4F4F4, which is
      // what --surface-2 and --stone-100 resolve to, so any absolute surface
      // fill disappears there. Mixing against --ink stays visible on any
      // background and brightens correctly in dark mode.
      className="flex items-center gap-2 flex-1 min-w-0 px-2 py-1.5 rounded-lg border-0 bg-transparent cursor-pointer text-left font-[inherit] transition-colors hover:bg-[color-mix(in_srgb,var(--ink)_6%,transparent)] [-webkit-app-region:no-drag]"
    >
      {/* Keyed by the picture URL so a failed load doesn't stick to the
          initials fallback after the account picture changes. */}
      <Avatar key={user.picture || 'initials'} user={user} />
      <span className="min-w-0 flex-1 flex items-baseline gap-1.5 whitespace-nowrap">
        <span className="min-w-0 truncate text-[13px] font-medium text-ink">{displayName}</span>
        {activeOrgName && (
          <>
            <span aria-hidden="true" className="text-ink-4">·</span>
            {/* Only an org with an icon shows one here, so the row reads as
                before for everyone else. */}
            {trustedOrgIcon(iconFor(activeOrg)) && (
              <span className="self-center inline-flex">
                <OrgIcon iconUrl={iconFor(activeOrg)} label={activeOrgName} size={14} fallback={false} />
              </span>
            )}
            <span className="min-w-0 truncate text-[13px] text-ink-3">{activeOrgName}</span>
          </>
        )}
      </span>
      <span className="inline-flex shrink-0 text-ink-3">
        <Icon of={EllipsisVertical} size={16} />
      </span>
    </button>
  );

  // The plan line sits above the usage bar (SidebarPlanStatus), not here.
  return (
    <>
      {trigger}
      <Menu
        open={menuOpen}
        anchor={triggerRef.current}
        onClose={() => setMenuOpen(false)}
        items={items}
        side={compact ? 'right' : 'top'}
        align={compact ? 'end' : 'start'}
        width={260}
        ariaLabel={t('userMenu.account')}
      />
      <ConfirmModal
        open={logoutConfirmOpen}
        title={LOGOUT_CONFIRM_COPY.title}
        message={LOGOUT_CONFIRM_COPY.message}
        confirmLabel={LOGOUT_CONFIRM_COPY.confirmLabel}
        cancelLabel={t('common.cancel')}
        destructive
        busy={loggingOut}
        // Same as the settings Account section: dismissable while the
        // platform finishes.
        dismissableWhileBusy
        note={waitNote}
        busyLabel={t('userMenu.signingOut')}
        onConfirm={logout}
        onClose={() => setLogoutConfirmOpen(false)}
      />
    </>
  );
}

export default UserMenu;
