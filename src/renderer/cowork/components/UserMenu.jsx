import { PLATFORM_UI } from '../../lib/deployment';
/**
 * `<UserMenu>` — the signed-in sidebar footer row: avatar (or initials
 * placeholder), display name, and org, opening a dropdown with the account
 * destinations. Parity with the web console's user menu (ENG-1408).
 *
 * The row has one slot beside the name (lib/footerSlot.ts): the usage, or an
 * update, whichever matters most. The menu holds the rest: the plan and usage,
 * the update, Settings and Appearance, then the organization's links and the
 * help and API links in fly-outs. External destinations carry an ↗ hint so the
 * jump out of the app is telegraphed before the click.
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

import { useImperativeHandle, useState } from 'react';
import {
  ArrowUpRight,
  BookOpen,
  Building2,
  Check,
  CircleHelp,
  CreditCard,
  Download,
  KeyRound,
  LogOut,
  Palette,
  Settings,
  Sparkles,
  UsersRound,
} from 'lucide-react';
import { Icon } from './ui/Icon';
import Menu from './ui/Menu';
import { useToastManager } from './ui/Toast';
import { ConfirmModal } from './ConfirmModal';
import { OrgIcon } from './OrgIcon';
import { useOrgIcons } from '../lib/orgIcons';
import { trustedOrgIcon } from './OrgIcon';
import { useLogout, LOGOUT_CONFIRM_COPY } from '../hooks/useLogout';
import { useMindsOrgs } from '../hooks/useMindsOrgs';
import { useOrgBrandingName } from '../hooks/useOrgBrandingName';
import { activeOrganizationLabel } from '../lib/orgSharing';
import { rememberLastOrg, useOrgLanding } from '../lib/orgLanding';
import { noteOrgSwitchIntent, useOrgChangeTracking } from '../lib/orgChangeTracking';
import { organizationLabel } from '../../../shared/minds-orgs';
import { accountInitials } from '../lib/accountUser';
import { trackBillingOpened, trackMenuApiDocsClicked, trackMenuApiKeysClicked } from '../lib/analytics';
import { offersBilling } from '../lib/billingLinks';
import { useUpgradeOffer } from '../hooks/useUpgradeOffer';
import { cn } from '../lib/cn';
import { openExternal } from '../../platform/host';
import { desktopDownloadUrl, desktopOfferAvailable } from '../lib/desktopOffer';
import { footerSlot } from '../lib/footerSlot';
import { updateMenuItems } from '../lib/updateMenuItems';
import { useUsageMenuRow } from './usage/UsageGauge';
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

const SLOT_TONE = {
  quiet: { text: 'text-ink-3', dot: null },
  ready: { text: 'text-accent font-medium', dot: 'var(--accent)' },
  warn: { text: 'text-warning-text', dot: 'var(--warning)' },
  danger: { text: 'text-danger-text', dot: 'var(--danger)' },
};

function Avatar({ user, size = 20 }) {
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
      style={{ width: size, height: size, fontSize: size / 2 }}
      className="rounded-full shrink-0 inline-flex items-center justify-center font-semibold text-ink-2 select-none bg-[color-mix(in_srgb,var(--ink)_10%,transparent)]"
    >
      {[...accountInitials(user)][0]}
    </span>
  );
}

// `compact`: the avatar alone, for the collapsed sidebar's icon rail
// (ENG-4923); the menu then opens to the right of it.
// `onOpenAppearance` opens Display settings (theme and style) from the menu.
// `buttonRef` exposes the account button, for a caller that needs to return
// focus to it.
export function UserMenu({
  user, onOpenSettings, onOpenUsage, onOpenAppearance, compact = false, buttonRef = null,
  updateBanner = null, onUpdateAction, onDismissUpdate,
}) {
  const { t } = useTranslation('shell');
  const upgrade = useUpgradeOffer();
  const usage = useUsageMenuRow(onOpenUsage);
  const [logoutConfirmOpen, setLogoutConfirmOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [triggerEl, setTriggerEl] = useState(null);
  // Hands the caller whichever trigger is mounted (row or compact avatar).
  useImperativeHandle(buttonRef, () => triggerEl, [triggerEl]);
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
  const brandingOrgName = useOrgBrandingName();
  const appT = sharedTranslator('app');
  const activeOrgName = PLATFORM_UI
    ? activeOrganizationLabel(activeOrg, user, brandingOrgName, appT)
    : null;
  // "Personal" beside a person's own name says nothing, and takes its room.
  const rowOrgName = activeOrgName === appT('orgs.personal') ? null : activeOrgName;
  /* Console links say which organization and account they were opened for
     (ENG-3274), so the browser lands on this organization's page rather than
     whatever its own session has active. The listing's id is the one the
     switch uses; the token claim is the fallback before it lands. */
  const consoleLink = (url) => consoleUrlFor(url, {
    organizationId: activeOrg?.id ?? user.orgId ?? null,
    subject: user.sub ?? null,
  });
  // The switch puts up its own full-window cover (lib/orgSwitch.ts), so the
  // menu steps aside rather than holding a spinner.
  const pick = async (organizationId) => {
    setMenuOpen(false);
    const result = await switchWithCause(organizationId, 'menu');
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

  const activeRowHint = <Icon of={Check} size={14} className="text-accent" />;

  /**
   * One row per organization, the active one checked. Shown for a single
   * organization too, the way the console shows it. The row is not a destination, and a second click during
   * an in-flight switch would race the first tenant transition.
   */
  const listedOrgRows = orgs.map((org) => {
    const isActive = org.id === activeOrg?.id;
    const label = isActive ? activeOrgName : organizationLabel(org, appT);
    return {
      id: `organization-${org.id}`,
      // The org's own icon where it has one, else its initial.
      icon: <OrgIcon iconUrl={iconFor(org)} label={label} />,
      label,
      // Long names truncate in the row, so hover carries the whole one.
      title: label,
      hint: isActive ? activeRowHint : undefined,
      disabled: isActive || switching,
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
  const organizationItems = [
    ...organizationRows,
    organizationRows.length > 0 && { divider: true },
    // `nav`, not a paywall trigger (ENG-1533): nothing blocked this user, they
    // went looking, so upgrade-intent analysis must be able to exclude it.
    offersBilling() && externalItem(t, CreditCard, t('userMenu.billing'), consoleLink(MINDS_BILLING_URL), () => trackBillingOpened('nav')),
    externalItem(t, UsersRound, t('userMenu.members'), consoleLink(MINDS_MEMBERS_URL)),
    // Creating or leaving an organization is a full console flow, so the menu
    // links out to it.
    activeOrgName && externalItem(t, Settings, t('userMenu.manageOrg'), consoleLink(MINDS_GENERAL_URL)),
  ];
  const helpItems = [
    externalItem(t, CircleHelp, t('userMenu.help'), MINDS_SUPPORT_URL),
    externalItem(t, BookOpen, t('userMenu.apiDocs'), MINDS_API_DOCS_URL, () => trackMenuApiDocsClicked()),
    externalItem(t, KeyRound, t('userMenu.apiKeys'), consoleLink(MINDS_API_KEY_URL), () => trackMenuApiKeysClicked()),
  ];
  const updateItems = updateMenuItems(t, updateBanner, { onAction: onUpdateAction, onDismiss: onDismissUpdate });

  // Each group is drawn only when it has something in it, with one line between.
  const items = [
    // The rail's avatar names nobody, so its menu does.
    [compact && {
      id: 'identity',
      heading: (
        <div className="min-w-0 py-1">
          <div className="text-13 font-semibold text-ink truncate" title={displayName}>{displayName}</div>
          {user.email && user.email !== displayName && (
            <div className="text-sm text-ink-3 truncate" title={user.email}>{user.email}</div>
          )}
        </div>
      ),
    }],
    [
      usage.item,
      upgrade.tier && {
        id: 'upgrade',
        icon: <span className="inline-flex text-accent">{icon(Sparkles)}</span>,
        label: <span className="text-accent">{t('userMenu.upgradeTo', { tier: upgrade.tier })}</span>,
        onClick: () => upgrade.open(upgrade.tier, 'user_menu'),
      },
    ],
    updateItems,
    [
      { icon: icon(Settings), label: t('userMenu.settings'), onClick: onOpenSettings },
      onOpenAppearance && { icon: icon(Palette), label: t('userMenu.appearance'), onClick: onOpenAppearance },
      PLATFORM_UI && { id: 'organization', icon: icon(Building2), label: t('userMenu.organization'), hint: activeOrgName, submenu: organizationItems },
      PLATFORM_UI && { id: 'help', icon: icon(CircleHelp), label: t('userMenu.helpAndApi'), submenu: helpItems },
      // The hosted web build offers the desktop app, where Code and local
      // folders run.
      desktopOfferAvailable() && externalItem(t, Download, t('userMenu.installApp'), desktopDownloadUrl('account_menu')),
    ],
    [{ icon: icon(LogOut), label: t('userMenu.logout'), onClick: () => setLogoutConfirmOpen(true) }],
  ]
    .map((group) => group.filter(Boolean))
    .filter((group) => group.length > 0)
    .flatMap((group, i) => (i ? [{ divider: true }, ...group] : group));

  const slot = footerSlot(usage.gauge, updateBanner);
  const slotText = slot && (slot.kind === 'update' ? t('sidebar.update.slot', { tone: updateBanner.tone }) : usage.short);
  const slotTone = SLOT_TONE[slot?.tone ?? 'quiet'];

  const trigger = compact ? (
    <button
      ref={setTriggerEl}
      type="button"
      aria-haspopup="menu"
      aria-expanded={menuOpen}
      aria-label={slotTone.dot ? `${t('userMenu.account')}, ${slotText}` : t('userMenu.account')}
      title={displayName}
      onClick={() => setMenuOpen((current) => !current)}
      className="w-9 h-9 inline-flex items-center justify-center rounded-lg border-0 bg-transparent cursor-pointer p-0 transition-colors hover:bg-[color-mix(in_srgb,var(--ink)_6%,transparent)] [-webkit-app-region:no-drag]"
    >
      <span className="sidebar-rail__update">
        <Avatar key={user.picture || 'initials'} user={user} size={22} />
        {slotTone.dot && <span className="sidebar-rail__update-dot" style={{ background: slotTone.dot }} />}
      </span>
    </button>
  ) : (
    <button
      ref={setTriggerEl}
      type="button"
      aria-haspopup="menu"
      aria-expanded={menuOpen}
      onClick={() => setMenuOpen((current) => !current)}
      title={user.email || undefined}
      className={cn('nav-item [-webkit-app-region:no-drag]', menuOpen && 'active')}
    >
      {/* Keyed by the picture URL so a failed load doesn't stick to the
          initials fallback after the account picture changes. */}
      <span className="-mx-0.5 inline-flex shrink-0"><Avatar key={user.picture || 'initials'} user={user} /></span>
      <span className="min-w-0 flex-1 flex items-baseline gap-1.5 whitespace-nowrap">
        <span className="min-w-0 truncate text-ink">{displayName}</span>
        {rowOrgName && (
          <>
            <span aria-hidden="true" className="text-ink-4">·</span>
            {/* Only an org with an icon shows one here, so the row reads as
                before for everyone else. */}
            {trustedOrgIcon(iconFor(activeOrg)) && (
              <span className="self-center inline-flex">
                <OrgIcon iconUrl={iconFor(activeOrg)} label={rowOrgName} size={14} fallback={false} />
              </span>
            )}
            <span className="min-w-0 shrink-[4] truncate text-ink-3">{rowOrgName}</span>
          </>
        )}
      </span>
      {slotText && <span className={cn('shrink-0 text-sm', slotTone.text)}>{slotText}</span>}
    </button>
  );

  return (
    <>
      {trigger}
      <Menu
        open={menuOpen}
        anchor={triggerEl}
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
