import { diagnostic } from '../../../../shared/diagnostics';
import { Fragment, useState, useEffect, useEffectEvent, useRef } from 'react';
import { useId } from 'react';
import Ico from '../../components/Icons';
import { validateSettings, revealSettingKey, testProviders, fetchRecommendedModels } from '../../api';
import { isModelLocked, isModelRestricted, isModelZdrRestricted, isModelBudgetReached, isModelNotInTier, isRouterModel, withoutRouterModels, WINDOW_ALLOWANCE_EXHAUSTED_REASON } from '../../lib/modelCatalog';
import { providerTypeToKeyField, providerValueToType, resolveRoleModel, resolveModelPickerValue, resolveImageModel, buildModelOptions, displayModelLabel, effectiveRoleModel, effectiveRoleProvider, mergeRecommendedModels, budgetSpec, clampBudgetValue, clampBudgets, BUDGET_FIELDS, isBudgetUnlimited, resolveBudgetRestore, toDisplayUnits, toNaturalUnits, formatCount, jevOffForZdr, zdrUnknown, routerRoleSubtitle, showJevSwitch, showRouterRoleRow, jevClassifySwitch } from '../../lib/settingsTransform';
import { MODEL_REFRESH_TTL_MS } from '../../lib/modelRefresh';
import { trackBillingOpened, trackSettingsOpened, trackSettingsSectionViewed, trackSettingsChanged } from '../../lib/analytics';
import { copyText as copyToClipboard } from '../../lib/clipboard';
import { deriveProviderStatus, friendlyProviderError, mindsProbeNotice, probePolicyUnavailableSentence, probeRateLimitedSentence } from '../../lib/providerStatus';
import { useHubUsageContext } from '../../lib/hubUsageContext';
import { USAGE_ACTIONS, usageActionUrl, balanceKnownEmpty, formatResetTime, allowanceStopCopy, freeServingPausedCopy, budgetExceededCopy } from '../../lib/usageWarnings';
import { asksAdminForFunds, asksOwnerForPlan, offersBilling } from '../../lib/billingLinks';
import { isPaidPlan, planOf, windowState } from '../../lib/subscriptionPlan';
import { ToggleGroup } from '../../components/ui/ToggleGroup';
import { Switch } from '../../components/ui/Switch';
import { Badge, Button, Input, Checkbox, Select, Tooltip } from '../../components/ui';
import Spinner from '../../components/ui/Spinner';
import ModelSelect from '../../components/ModelSelect.jsx';
import { host } from '../../../platform/host';
import { DEFAULT_SKIN, SKINS, SKIN_LOCKED, normalizeSkin, skinLabel } from '../../../lib/skins';
import { stockBackground } from '../../../lib/stockThemeTokens';
import { STOCK_GREETING } from '../../../lib/orgBranding';
import { MINDS_API_BASE, MINDS_API_KEY_URL, mindsRegisterUrl, consoleUrlFor } from '../../../lib/mindsUrls';
import { useBudgetsUrl } from '../../hooks/useBudgetsUrl';
import { useAccountUser } from '../../hooks/useAccountUser';
import { useConsoleLink } from '../../hooks/useConsoleLink';
import { useOrgMode } from '../../../lib/orgMode';
import { isElectron } from '../../../platform/host';
import ChannelsView from '../ChannelsView';
import UpdatesSection from './UpdatesSection';
import BackendSection from './BackendSection';
import AccountSection from './AccountSection';
import UsageSection from './UsageSection';
import { SettingsGroup, SettingsLayoutContext, Section, SettingsSectionPanel, OrgReadOnly, OrgReadOnlyNote } from './settingsLayout';
import CodingAgentSettingsSection from './CodingAgentSettingsSection';
import OrgBrandingFields from './OrgBrandingFields';
import BrowserSettingsSection from './BrowserSettingsSection';
import DecisionModelSettingsGroup from './DecisionModelSettingsGroup';
import WebSearchSettingsGroup, { webSearchSettingsShown } from './WebSearchSettingsGroup';
import VoiceSettingsSection from './VoiceSettingsSection';
import VideoModelSettings from './VideoModelSettings';
import AudioSettings from './AudioSettings';
import Collapsible from '../../components/ui/Collapsible';
import ComputerSettingsSection, { ComputerHelperNotBuilt } from './ComputerSettingsSection';
import { llmViaMindsHub } from '../../lib/voice/voicePrefs';
import ComputersSettingsSection from './ComputersSettingsSection';
import { FACTORY_SECTION_IDS, navItemsForHost, SIDECAR_FREE_SECTION_IDS } from './settingsNavigation';
import { TerminalSettingsPane } from '../../terminal/TerminalSettingsPane';
import { refreshFactoryVersion, useFactoryVersion } from '../../factory/useFactoryVersion';
import { FactoryProjectsPane } from '../../factory/projects/FactoryProjectsPane';
import { canRunProject } from '../../lib/sharedResourceAccess';
import { projectLabel } from '../../lib/projectLabel';
import { FactoryKindsPane } from '../../factory/workPicks/FactoryKindsPane';
import { FactoryWorkPane } from '../../factory/work/FactoryWorkPane';
import { NotificationSettings } from '../../factory/notifications/NotificationSettings';
import { FactoryRecordsSettings } from '../../factory/records/FactoryRecordsPane';
import { FactoryHealthPane } from '../../factory/health/FactoryHealthPane';
import { FactoryStandardsPane } from '../../factory/standards/FactoryStandardsPane';
import i18n, { useTranslation } from '../../../lib/i18n';
import { useCodeModeAccess } from '../../code/codeModeAccess';
import { useSettingsDraft } from './useSettingsDraft';
import { PLATFORM_UI } from '../../../lib/deployment';
import { providerTestsEnabled } from '../../../lib/providerTests';
import { visibleProviderCards } from './providerVisibility';
import { productName } from '../../../lib/deploymentBrand';
import { STOCK_WORDMARK } from '../../../../shared/product-name';
import { MobileLanguageOptions } from './LanguageSection';

// Small icon button that lives inside a text field (clear / reveal / copy).
// CORE carries the shape; the states add color/background/cursor so no state
// ever stacks two utilities for the same property.
const FIELD_ICON_BTN_CORE =
  'inline-flex items-center justify-center w-[28px] h-[26px] rounded-md border-0 p-0';
const FIELD_ICON_BTN_BASE = `${FIELD_ICON_BTN_CORE} bg-transparent text-ink-3 cursor-pointer`;
// Variant absolutely positioned against the field's right edge.
const FIELD_ICON_BTN = `${FIELD_ICON_BTN_BASE} absolute right-1 top-1/2 -translate-y-1/2`;

// Native <input type="color"> rendered as a small swatch well.
const COLOR_SWATCH_INPUT =
  'w-[64px] h-[32px] p-0.5 border border-solid border-line rounded-md bg-surface cursor-pointer';

const FAVICON_MIME_TYPES = ['image/png', 'image/x-icon', 'image/vnd.microsoft.icon', 'image/svg+xml', 'image/webp'];
const FAVICON_EXTENSION_TYPES = { png: 'image/png', ico: 'image/x-icon', svg: 'image/svg+xml', webp: 'image/webp' };

// Renders a translated message whose `{link}` argument is a React element
// (a button or anchor), so the sentence stays one message in the catalog.
const LINK_TOKEN = '';
// A second link in the same sentence ("{link} and {funds}").
const FUNDS_TOKEN = '\uE001';
function withLink(message, link) {
  const [before, after = ''] = message.split(LINK_TOKEN);
  return <>{before}{link}{after}</>;
}
const NO_ORG_LOCKS = { style: false, theme: false, greeting: false, logo: false, favicon: false };

// Where a deep link (?settings=appearance&section=…) lands on Appearance.
export const APPEARANCE_ANCHORS = {
  style: 'settings-appearance-style',
  display: 'settings-appearance-display',
};

/* The notice under each Settings > Agent role row after the MindsHub health
   probe was refused, one per `mindsProbeNotice` kind. Exported for the visual
   fixture.

   Two stacked lines for the billing stops (ENG-1248): the state and its funds
   action read first on their own line, and the BYOK escape hatch sits under
   it. Inline, the escape hatch diluted the one action that matters when the
   wallet is empty. The velocity limit and a billing outage get one muted line
   and no billing action: money fixes neither.

   `usage` is the `/hub/usage/` view, which decides the allowance copy (a
   refill time, or the no-grant sentence). */
export function MindsProbeNotice({ notice, usage = null, isBillingOwner = false, providerTestsAvailable = true }) {
  const { t } = useTranslation('settings');
  const consoleLink = useConsoleLink();
  if (!PLATFORM_UI || !providerTestsAvailable) {
    return <div className="text-sm text-ink-3">{t('providers.unavailable')}</div>;
  }
  if (!offersBilling() && ['no_credits', 'plan_limit', 'budget_reached', 'billing_unavailable'].includes(notice.kind)) {
    return <div className="text-sm text-ink-3">{t('providers.unavailable')}</div>;
  }
  const byok = <div className="text-ink-3">{t('probe.byok')}</div>;
  // A member can't add funds: the notice asks an admin to, with no link.
  const asksAdmin = asksAdminForFunds(usage);
  if (notice.kind === 'plan_limit') {
    // An empty wallet needs funds as well as the setting (ENG-4707).
    const walletEmpty = balanceKnownEmpty(usage);
    return (
      <div className="text-sm leading-relaxed grid gap-px">
        <div>
          <span className="text-danger font-semibold">{t(walletEmpty ? 'probe.planLimitFunds' : 'probe.planLimit')}{' '}</span>
          {/* Only the plan's owner can turn balance use on; anyone else is asked to get them to. */}
          {asksOwnerForPlan(usage) && (
            <span className="text-danger">{t(walletEmpty && asksAdmin ? 'probe.askOwnerBalanceUseFunds' : 'probe.askOwnerBalanceUse')}</span>
          )}
          {!asksOwnerForPlan(usage) && <Button
            variant="link"
            onClick={() => {
              trackBillingOpened('balance_use_off');
              return host.openExternal(consoleLink(usageActionUrl(USAGE_ACTIONS.turnOnBalanceUse, { isBillingOwner })));
            }}
          >{t('probe.turnOnBalanceUse')}</Button>}
          {walletEmpty && !asksAdmin && (
            <>
              {' '}
              <Button
                variant="link"
                onClick={() => {
                  trackBillingOpened('no_credits_notice');
                  return host.openExternal(consoleLink(usageActionUrl(USAGE_ACTIONS.addFunds, { isBillingOwner })));
                }}
              >{t('probe.addFunds')}</Button>
            </>
          )}
        </div>
      </div>
    );
  }
  if (notice.kind === 'no_credits') {
    return (
      <div className="text-sm leading-relaxed grid gap-px">
        <div>
          <span className="text-danger font-semibold">{t('probe.noCredits')}{' '}</span>
          {asksAdmin && <span className="text-danger">{t('probe.askAdmin')}</span>}
          {offersBilling() && !asksAdmin && <Button
            variant="link"
            // Recorded before the navigation, so web and
            // desktop count identically. `host.openExternal` is
            // always defined and already falls back to window.open
            // internally (platform/host.ts), with noopener —
            // guarding it here was dead code that would have opened
            // an unhardened window if it ever had run.
            onClick={() => {
              trackBillingOpened('no_credits_notice');
              return host.openExternal(consoleLink(usageActionUrl(USAGE_ACTIONS.addFunds, { isBillingOwner })));
            }}
          >{t('probe.topUp')}</Button>}
        </div>
        {byok}
      </div>
    );
  }
  if (notice.kind === 'allowance_used' || notice.kind === 'paused') {
    const allowance = notice.kind === 'allowance_used';
    /* The same sentences the stopped-task cards use for the same stops. Each
       gets its own trigger, apart from the card's: a funnel reads a failed
       Settings test and a stopped task as different moments. */
    const body = allowance
      ? allowanceStopCopy({ resetAt: notice.resetAt, usage })
      : freeServingPausedCopy(notice.resetAt, usage);
    return (
      <div className="text-sm leading-relaxed grid gap-px">
        <div>
          <span className="text-danger">{body} </span>
          {offersBilling() && !asksAdmin && <Button
            variant="link"
            onClick={() => {
              // Literal triggers inline, so the analytics vocabulary sweep sees them.
              trackBillingOpened(allowance ? 'allowance_used_notice' : 'free_air_paused_notice');
              return host.openExternal(consoleLink(usageActionUrl(USAGE_ACTIONS.addFunds, { isBillingOwner })));
            }}
          >{t('probe.addFunds')}</Button>}
        </div>
        {byok}
      </div>
    );
  }
  if (notice.kind === 'budget_reached') {
    // Credits do not lift a budget, so the link goes to Budgets, not funds.
    return (
      <div className="text-sm leading-relaxed grid gap-px">
        <div>
          <span className="text-danger">{t('probe.budgetReached', { detail: budgetExceededCopy({ usage }) })} </span>
          {/* The test call itself was refused, so this is a denial's link. */}
          <ViewBudgetsLink fromDenial>{t('probe.viewBudgetsArrow')}</ViewBudgetsLink>
        </div>
        {byok}
      </div>
    );
  }
  if (notice.kind === 'slow_down') {
    return (
      <div className="text-sm leading-relaxed text-ink-3">
        {t('probe.slowDown', { sentence: probeRateLimitedSentence() })}
      </div>
    );
  }
  if (notice.kind === 'billing_unavailable') {
    return (
      <div className="text-sm leading-relaxed text-ink-3">
        {probePolicyUnavailableSentence()}
      </div>
    );
  }
  return null;
}

/** The Budgets tab for this session's organization; credits do not lift a budget.
    `fromDenial` when a call was refused, not when a spent budget is only foreseen. */
function ViewBudgetsLink({ children, fromDenial = false }) {
  const budgetsUrl = useBudgetsUrl({ fromDenial });
  if (!offersBilling()) return null;
  return (
    <Button
      variant="link"
      onClick={() => {
        trackBillingOpened('budget_notice');
        return host.openExternal(budgetsUrl);
      }}
    >{children}</Button>
  );
}

/* The line under a role's picker when the CURRENT model cannot run. The
   stored pin is never rewritten, so a wallet that drains, or an admin rule
   that lands, leaves the user sitting on a model they can no longer run. This
   names it and gives the way out. A restricted model has no billing way out,
   so its line has no link; a budget-stopped one links to Budgets. Exported
   for the visual fixture. */
export function UnavailableModelHint({ label, restricted, zdr = false, budgetReached = false, windowLocked = false, tierLocked = false, isBillingOwner = false, asksAdmin = false }) {
  const { t } = useTranslation('settings');
  const consoleLink = useConsoleLink();
  const usage = useHubUsageContext()?.usage || null;
  const plan = planOf(usage);
  if (!PLATFORM_UI) {
    return <div className="text-sm text-ink-3">{t('agent.modelUnavailable', { model: label })}</div>;
  }
  if (zdr) {
    return (
      <div className="text-sm text-ink-3">
        {t('agent.modelZdrRestricted', { model: label })}
      </div>
    );
  }
  if (restricted) {
    return (
      <div className="text-sm text-ink-3">
        {t('agent.modelRestricted', { model: label })}
      </div>
    );
  }
  if (!offersBilling()) {
    return <div className="text-sm text-ink-3">{t('agent.modelUnavailable', { model: label })}</div>;
  }
  if (budgetReached) {
    return (
      <div className="text-sm text-ink-3">
        {t('agent.modelBudgetReached', { model: label })}{' '}
        <ViewBudgetsLink>{t('agent.viewBudgets')}</ViewBudgetsLink>
      </div>
    );
  }
  // Balance use off (ENG-4707): credits alone won't run it, so link to the setting.
  if (isPaidPlan(plan) && plan.useBalanceBeyondPlan === false && (windowLocked || tierLocked)) {
    const time = windowLocked ? formatResetTime(windowState(plan).exhausted?.resetsAt) : null;
    // An empty balance needs funds as well as the setting, in the same sentence.
    const funds = balanceKnownEmpty(usage) ? 'Funds' : '';
    const key = tierLocked ? 'agent.modelNotInPlanBalanceOff'
      : time ? 'agent.modelPausedBalanceOff' : 'agent.modelPausedBalanceOffNoTime';
    // Only the plan's owner can turn balance use on; anyone else is asked to get them to, with no links.
    // One who may add funds themselves keeps that link, so the ask leaves funds out.
    if (asksOwnerForPlan(usage)) {
      return (
        <div className="text-sm text-ink-3">
          {t(`${key}${funds && asksAdmin ? 'Funds' : ''}Member`, { model: label, time })}
          {funds && !asksAdmin && (
            <>
              {' '}
              <Button
                variant="link"
                onClick={() => {
                  trackBillingOpened('locked_model_hint');
                  return host.openExternal(consoleLink(usageActionUrl(USAGE_ACTIONS.addFunds, { isBillingOwner })));
                }}
              >{t('probe.addFunds')}</Button>
            </>
          )}
        </div>
      );
    }
    const [head, tail = ''] = t(`${key}${funds}`, { model: label, time, link: LINK_TOKEN, funds: FUNDS_TOKEN }).split(FUNDS_TOKEN);
    return (
      <div className="text-sm text-ink-3">
        {withLink(head, (
          <Button
            variant="link"
            onClick={() => {
              trackBillingOpened('balance_use_off');
              return host.openExternal(consoleLink(usageActionUrl(USAGE_ACTIONS.turnOnBalanceUse, { isBillingOwner })));
            }}
          >{t('agent.turnOnBalanceUse')}</Button>
        ))}
        {/* A member can't add funds, so the words stay but the link goes. */}
        {funds && asksAdmin && t('agent.addFundsInline')}
        {funds && !asksAdmin && (
          <Button
            variant="link"
            onClick={() => {
              trackBillingOpened('locked_model_hint');
              return host.openExternal(consoleLink(usageActionUrl(USAGE_ACTIONS.addFunds, { isBillingOwner })));
            }}
          >{t('agent.addFundsInline')}</Button>
        )}
        {tail}
      </div>
    );
  }
  if (asksAdmin) {
    return <div className="text-sm text-ink-3">{t('agent.modelNeedsCreditsMember', { model: label })}</div>;
  }
  return (
    <div className="text-sm text-ink-3">
      {withLink(t('agent.modelNeedsCredits', { model: label, link: LINK_TOKEN }), (
        <Button
          variant="link"
          onClick={() => {
            trackBillingOpened('locked_model_hint');
            return host.openExternal(consoleLink(usageActionUrl(USAGE_ACTIONS.addFunds, { isBillingOwner })));
          }}
        >{t('agent.topUpBalance')}</Button>
      ))}
    </div>
  );
}

// Numeric input for the Advanced Settings agent budgets. State keeps the
// server's string form (settings round-trip as strings; the page-wide dirty
// compare is a JSON diff, so types must stay stable across save → re-fetch).
// Free typing is allowed — including transiently empty/out-of-range text —
// and the value is clamped into [min, max] on blur. Two deliberate rules:
//   * An untouched field never commits (blur alone must not materialize a
//     key the server never sent — that would flip Save to dirty with zero
//     edits and PUT an unknown key to an older server).
//   * Emptied/unparseable input reverts to the last committed value, not the
//     factory default (clearing a saved 500 to retype must not save 50).
// Escape-dismiss skips blur entirely; clampBudgets() in save() is the
// backstop that keeps rejectable values out of every PUT.
// `lockedValue`: while the limits switch is off the field is read-only and
// shows the safety limit in force instead of the user's saved value, which is
// left untouched for when the switch goes back on.
function BudgetNumberField({ settingKey, value, savedValue, spec, label, setSetting, unlimitedLabel, lockedValue = null, readOnly = false }) {
  const { t } = useTranslation('settings');
  const { min, max, fallback } = spec;
  const hintId = useId();
  // "No limit" writes the TOP of the range, which already was the off switch —
  // it was just undiscoverable, which is the whole job of this checkbox. Writing
  // `spec.max` keeps the range contiguous, so there is no sentinel to guard with
  // a server-side validator and no special case in the clamp.
  //
  // The hint below says "only the step and auto-continue caps apply" rather
  // than promising infinity, and that wording is load-bearing: at ~2,750 calls
  // (the server's default 250 rounds x 11 passes) 50M is reached at ~18k per
  // call, which almost any conversation carries. Never observed — largest turn
  // in 30 days was 34.4M — but not impossible.
  const locked = lockedValue != null;
  const showUnlimited = unlimitedLabel != null && spec.max != null;
  const isUnlimited = showUnlimited && isBudgetUnlimited(locked ? lockedValue : value, spec);
  // The number to put back when the switch goes off: the last value seen
  // while it was off.
  const [preToggle, setPreToggle] = useState(null);
  if (showUnlimited && !isUnlimited && value != null && !Object.is(preToggle, value)) setPreToggle(value);
  // The input reads/writes in `spec.unitDivisor` units (millions, for
  // maxTurnTokens) — seven-digit token counts aren't something anyone wants
  // to type or read. Storage stays in natural units throughout; only the
  // displayed text and what onChange/onBlur parse are scaled. See
  // toDisplayUnits/toNaturalUnits in settingsTransform.js.
  const hasUnit = !!spec.unitDivisor;
  const toDisplay = (v) => toDisplayUnits(v, spec);
  const toNatural = (v) => toNaturalUnits(v, spec);
  return (
    <div className="flex flex-col items-start gap-1.5">
      <div className="inline-flex items-start gap-2">
        <div className="flex flex-col items-start gap-1">
          {/* Inline width: `.field-input` sets width:100%, and an inline style
              is the override that doesn't depend on stylesheet order. */}
          <Input
            style={{ width: 90 }}
            type="number"
            inputMode="decimal"
            min={toDisplay(min)}
            max={toDisplay(max)}
            disabled={locked || readOnly || isUnlimited}
            // Show the number they'd return to, not the max: a disabled field
            // reading 50000000 invites someone to "fix" it back down by hand.
            value={locked
              ? toDisplay(lockedValue)
              : isUnlimited
                ? toDisplay(resolveBudgetRestore(preToggle, savedValue, spec))
                : toDisplay(value ?? String(fallback))}
            onChange={(next) => setSetting(settingKey, toNatural(next))}
            onBlur={(e) => {
              if (value == null) return; // untouched — don't materialize the key
              // Emptying the field reverts to the factory default — clearing
              // any of the three budget fields is the discoverable way to
              // reset it, not a mid-retype state to preserve.
              setSetting(settingKey, clampBudgetValue(toNatural(e.target.value), spec));
            }}
            aria-label={label}
            aria-describedby={hintId}
            title={t('budget.fieldTitle', {
              label,
              min: formatCount(toDisplay(min)),
              max: formatCount(toDisplay(max)),
              fallback: formatCount(toDisplay(fallback)),
              unit: hasUnit ? 'million' : 'none',
            })}
          />
          {hasUnit && <span className="text-sm text-ink-4 whitespace-nowrap">{t('budget.millionTokens')}</span>}
        </div>
        <div id={hintId} className="flex flex-col text-sm text-ink-3">
          {locked ? (
            <span className="whitespace-nowrap">{t('budget.safetyLimit')}</span>
          ) : isUnlimited ? (
            <span className="whitespace-nowrap">{t('budget.noLimitHint')}</span>
          ) : (
            <>
              <span className="whitespace-nowrap">{formatCount(toDisplay(min))}&ndash;{formatCount(toDisplay(max))}</span>
              <span className="whitespace-nowrap">{t('budget.default', { value: formatCount(toDisplay(fallback)) })}</span>
            </>
          )}
        </div>
      </div>
      {showUnlimited && (
        <div className="flex flex-col items-start gap-1.5">
          <span className="text-xs text-ink-4">{t('budget.or')}</span>
          <label className="inline-flex items-baseline gap-1.5 whitespace-nowrap">
            <Checkbox
              checked={isUnlimited}
              disabled={locked || readOnly}
              onCheckedChange={(on) => setSetting(
                settingKey,
                on
                  ? String(spec.max)
                  : resolveBudgetRestore(preToggle, savedValue, spec),
              )}
              aria-label={unlimitedLabel}
            />
            <span className="text-sm text-ink-3">{unlimitedLabel}</span>
          </label>
        </div>
      )}
    </div>
  );
}

// The greeting someone typed, or '' while it is still the server's stock
// English, so the field shows the translated default as its placeholder.
function ownGreeting(greeting) {
  const text = typeof greeting === 'string' ? greeting.trim() : '';
  return text && text !== STOCK_GREETING ? greeting : '';
}

function TextInput({ value, onChange, placeholder, title, ariaLabel, disabled }) {
  return (
    <Input
      value={value ?? ''}
      onChange={(next) => onChange(next)}
      placeholder={placeholder}
      title={title}
      aria-label={ariaLabel}
      disabled={disabled}
    />
  );
}

// Drop-in for TextInput in Credentials rows. Adds a × button inside the
// field that empties the value — pairs with the trash icon on the API
// key fields so the whole Credentials card uses one clear gesture.
// Save settings still has to be clicked to commit the deletion to env.
function ClearableTextInput({ value, onChange, placeholder, ariaLabel }) {
  const { t } = useTranslation('settings');
  const v = value ?? '';
  const hasValue = v.length > 0;
  return (
    <div className="relative">
      <Input
        value={v}
        onChange={(next) => onChange(next)}
        placeholder={placeholder}
        aria-label={ariaLabel}
        style={hasValue ? { paddingRight: 36 } : undefined}
      />
      {hasValue && (
        <Tooltip content={t('fields.clearTooltip')}>
          <button
            type="button"
            onClick={() => onChange('')}
            aria-label={t('fields.clearAriaLabel')}
            className={FIELD_ICON_BTN}
          >
            {Ico.close(14)}
          </button>
        </Tooltip>
      )}
    </div>
  );
}

// Masked credential input. The backend returns "***" as a sentinel for
// stored keys (the real value never leaves disk on a plain GET), so the
// eye icon does two things:
//   (a) toggles the input type between password and text, and
//   (b) when revealing a sentinel and `revealName` is set, asks the
//       server for the real stored value via /settings/reveal-key.
// The fetched value is held in local component state — we never push it
// into the parent settings object, so saving an untouched revealed value
// still sends "***" and the server skips overwriting the stored key.
// Whether toggling the eye should fetch the real stored key from the server.
//
// `isWeb` short-circuits everything: `/settings/reveal-key` returns UNMASKED
// provider secrets and is loopback-only server-side (`_require_local`), and on
// hosted the browser reaches the server from the docker bridge rather than
// 127.0.0.1 — so the fetch would 403. That is the ENG-912 shape: a panel that
// looks functional and throws on a sub-action. A web user can still SET a key
// (`PUT /settings/{key}` is not gated); they just can't read the stored one
// back, and the field keeps showing the "***" sentinel.
//
// Extracted as a pure predicate rather than inlined so both platforms' paths
// are directly testable — this gate lives inside a shared component that
// desktop depends on, and the desktop direction is the one a web-only change
// is most likely to break silently (ENG-932).
export function shouldRevealStoredKey({ isWeb, show, revealName, isSentinel, alreadyRevealed }) {
  if (isWeb) return false;
  // Only worth a round trip when the field is currently masked, the caller told
  // us which key to ask for, the value really is the server's sentinel, and we
  // haven't already fetched it.
  return !show && Boolean(revealName) && Boolean(isSentinel) && !alreadyRevealed;
}

function ApiKeyInput({ value, onChange, placeholder, disabled, revealName }) {
  const { t } = useTranslation('settings');
  const [show, setShow] = useState(false);
  // 'idle' | 'copied' | 'failed' — 'failed' surfaces feedback when the
  // clipboard helper's fallback chain (see lib/clipboard.ts) also fails,
  // instead of leaving the button looking like it silently did nothing.
  const [copyState, setCopyState] = useState('idle');
  const [revealedValue, setRevealedValue] = useState(null); // null = no fetched override
  const [revealing, setRevealing] = useState(false);

  const stored = value ?? '';
  const isSentinel = stored === '***';
  // What the input renders. While the user hasn't toggled reveal we show
  // `stored` (typically "***" if the server has a key, or "" if not).
  // After a successful reveal we show the fetched value.
  const v = revealedValue ?? stored;
  const hasValue = v.length > 0;
  // Copy is gated on what the input is *displaying* — not the prop. After
  // a reveal, `v` is the real key (held locally; we never push it up to
  // the parent) so `stored` still equals "***" but the user can copy the
  // resolved value. Using `v === '***'` here keeps the "reveal first"
  // hint while the field still shows the masked sentinel.
  const isDisplayingSentinel = v === '***';
  const canCopy = hasValue && !isDisplayingSentinel;

  const onCopy = async () => {
    if (!hasValue) return;
    const ok = await copyToClipboard(v);
    if (ok) {
      setCopyState('copied');
      setTimeout(() => setCopyState('idle'), 1500);
    } else {
      // Unlike 'copied', 'failed' doesn't auto-clear on a timer — an error
      // needs longer than 1.5s to read. It clears on the next copy attempt
      // (above) or here, on blur.
      setCopyState('failed');
    }
  };

  const onToggleShow = async () => {
    if (shouldRevealStoredKey({
      isWeb: host.isWeb,
      show,
      revealName,
      isSentinel,
      alreadyRevealed: revealedValue !== null,
    })) {
      // Reveal the real stored key from the loopback server.
      setRevealing(true);
      try {
        const real = await revealSettingKey(revealName);
        if (real) setRevealedValue(real);
      } finally {
        setRevealing(false);
      }
    }
    if (show) {
      // Going back to hidden — drop any fetched value so the next
      // reveal re-fetches (and we don't keep a plaintext key around).
      setRevealedValue(null);
    }
    setShow((s) => !s);
  };

  // If the user types, treat that as a fresh local edit. Clear any
  // revealed-from-server value and forward straight to the parent.
  const onInput = (next) => {
    if (revealedValue !== null) setRevealedValue(null);
    onChange(next);
  };

  // Trash → empty the field locally. The change only hits the server
  // on Save settings, where update_settings sees an empty string and
  // routes the key to its delete branch (`_stage_string_env` / the API
  // key block). Also resets reveal state so we don't keep a fetched
  // plaintext copy around.
  const onClearField = () => {
    setRevealedValue(null);
    setShow(false);
    onChange('');
  };

  const btnClass = FIELD_ICON_BTN_BASE;
  const btnClassActive = `${FIELD_ICON_BTN_CORE} cursor-pointer text-ink bg-surface-2`;
  const btnClassDisabled = `${FIELD_ICON_BTN_CORE} bg-transparent text-ink-3 opacity-35 cursor-not-allowed`;

  // When the field is holding the server sentinel and the user hasn't
  // toggled reveal, render the input as empty + a long bullet placeholder.
  // The literal "***" rendered as type=password is only 3 dots wide, which
  // looks like an almost-empty field rather than "a stored key is here."
  // Typing replaces the (empty) value cleanly — no asterisk contamination.
  const showSentinelAsMask = !show && v === '***';

  const copyHint = isDisplayingSentinel ? t('apiKey.revealFirst')
    : copyState === 'copied' ? t('apiKey.copied')
      : copyState === 'failed' ? t('apiKey.copyFailed')
        : t('apiKey.copy');

  return (
    <div className="relative">
      <Input
        variant="mono"
        type={show ? 'text' : 'password'}
        value={showSentinelAsMask ? '' : v}
        onChange={(next) => onInput(next)}
        placeholder={showSentinelAsMask ? '••••••••••••••••' : (placeholder || '••••••••••••••••••')}
        disabled={disabled}
        autoComplete="off"
        spellCheck={false}
        aria-label={revealName ? t('apiKey.namedAriaLabel', { name: revealName }) : t('apiKey.ariaLabel')}
        style={{ paddingRight: 108 }}
      />
      <div className="absolute right-1 top-1/2 -translate-y-1/2 inline-flex items-center gap-0.5">
        <span className="relative inline-flex">
          <Tooltip content={copyHint}>
            <button
              type="button"
              onClick={onCopy}
              onBlur={() => { if (copyState === 'failed') setCopyState('idle'); }}
              disabled={!canCopy}
              title={!canCopy ? copyHint : undefined}
              aria-label={copyState === 'copied' ? t('apiKey.copiedAriaLabel') : t('apiKey.copyAriaLabel')}
              className={canCopy ? btnClass : btnClassDisabled}
            >
              {copyState === 'copied' ? Ico.check(14) : Ico.copy(14)}
            </button>
          </Tooltip>
          {(copyState === 'copied' || copyState === 'failed') && (
            <span
              role="status"
              aria-live="polite"
              className={`absolute bottom-[calc(100%+6px)] left-1/2 py-[3px] px-2 text-xs font-semibold tracking-[0.04em] uppercase bg-surface-3 border border-solid rounded-md whitespace-nowrap pointer-events-none shadow-sh-2 z-[5] ${copyState === 'failed'
                ? 'text-danger border-[color-mix(in_srgb,var(--danger)_45%,transparent)]'
                : 'text-accent border-[color-mix(in_srgb,var(--accent)_45%,transparent)]'}`}
              style={{
                // 'copied' pops in, holds, fades on its own 1.5s clock. 'failed'
                // only pops in and holds — it's cleared by state (next attempt
                // or blur), not by the animation, so it stays legible.
                animation: copyState === 'failed' ? 'failed-pop var(--dur-layout) ease forwards' : 'copied-pop 1.5s ease forwards',
              }}
            >{copyState === 'failed' ? t('apiKey.copyFailed') : t('apiKey.copied')}</span>
          )}
        </span>
        <Tooltip content={show ? t('apiKey.hide') : (revealing ? t('apiKey.revealing') : t('apiKey.reveal'))}>
          <button
            type="button"
            onClick={onToggleShow}
            disabled={revealing}
            aria-label={show ? t('apiKey.hide') : t('apiKey.reveal')}
            aria-pressed={show}
            className={show ? btnClassActive : btnClass}
          >
            {show ? Ico.eyeOff(14) : Ico.eye(14)}
          </button>
        </Tooltip>
        <Tooltip content={t('apiKey.clearTooltip')}>
          <button
            type="button"
            onClick={onClearField}
            disabled={!hasValue}
            aria-label={t('apiKey.clearAriaLabel')}
            className={hasValue ? btnClass : btnClassDisabled}
          >
            {Ico.close(14)}
          </button>
        </Tooltip>
      </div>
    </div>
  );
}

// ───────────────────────── Multi-provider helpers ─────────────────────────

const PROVIDER_TYPE_ORDER = ['minds-cloud', 'anthropic', 'openai', 'gemini', 'openai-compatible'];

export function providerStatusBadge(status, configured) {
  if (status === 'ok') return { label: i18n.t('settings:providers.status.connected'), variant: 'success' };
  if (status === 'fail') return { label: i18n.t('settings:providers.status.unableToConnect'), variant: 'danger' };
  if (status === 'testing') return { label: i18n.t('settings:providers.status.testing'), variant: 'warning' };
  if (configured) return { label: i18n.t('settings:providers.status.notTested'), variant: 'muted' };
  return null;
}

// Catalog keys (settings:providers.desc.*) for each provider type's blurb.
const PROVIDER_TYPE_DESC = {
  'minds-cloud': 'providers.desc.mindsCloud',
  anthropic: 'providers.desc.anthropic',
  openai: 'providers.desc.openai',
  gemini: 'providers.desc.gemini',
  'openai-compatible': 'providers.desc.openaiCompatible',
};
// The row already names the provider and asks for its key, so these two
// keep their description for the add menu's tooltip only.
const TOOLTIP_ONLY_DESC = new Set(['anthropic', 'openai']);

const GET_KEY_URL = {
  'minds-cloud': MINDS_API_KEY_URL,
  anthropic: 'https://console.anthropic.com/settings/keys',
  openai: 'https://platform.openai.com/api-keys',
  gemini: 'https://aistudio.google.com/apikey',
  'openai-compatible': null,
};

const PROTECTED_PROVIDER_TYPES = new Set(['minds-cloud']);

function makeEmptyProvider(type) {
  const base = { type, apiKey: '', isDefault: false };
  if (type === 'openai-compatible') base.baseUrl = '';
  if (type === 'minds-cloud') {
    base.mindsUrl = MINDS_API_BASE;
    base.mindsMindName = '';
    base.mindsDatasource = '';
    base.mindsDatasourceEngine = '';
    base.mindsSslVerify = true;
  }
  return base;
}

function dedupeByType(arr) {
  const map = {};
  for (const p of arr) map[p.type] = p;
  return Object.values(map);
}

const PROVIDER_LABELS_LOCAL = {
  'minds-cloud': 'MindsHub',
  anthropic: 'Anthropic',
  openai: 'OpenAI',
  gemini: 'Gemini',
  'openai-compatible': 'OpenAI-compatible',
};

// ───────────────────────── Nav sidebar ─────────────────────────

function SettingsNav({ section, onSectionChange, serverOnline = true, items = [] }) {
  const { t } = useTranslation('settings');
  return (
    <nav
      role="navigation"
      aria-label={t('nav.ariaLabel')}
      className="scroll-clean w-[180px] shrink-0 min-h-0 overflow-y-auto border-r border-y-0 border-l-0 border-solid border-line py-5 px-2.5 flex flex-col gap-0.5"
    >
      <div className="section-label pt-0 px-2.5 pb-1.5">{t('nav.title')}</div>
      {items.map((item, index) => {
        const active = section === item.id;
        // A dead local server cannot accept most settings saves. Keep Backend
        // available as the recovery path, and Coding agent and Terminal
        // available because desktop main keeps them and they work before the
        // runtime starts. Hosted rows remain usable because those APIs are managed.
        const disabled = !host.isWeb
          && !serverOnline
          && !SIDECAR_FREE_SECTION_IDS.has(item.id);
        const icon = Ico[item.icon] ? Ico[item.icon](14) : null;
        const showGroup = index === 0 || items[index - 1]?.group !== item.group;
        return (
          <Fragment key={item.id}>
          {showGroup && <div className="section-label mt-3 first:mt-0 px-2.5 pb-1">{t(`nav.groups.${item.group}`)}</div>}
          <button
            type="button"
            onClick={disabled ? undefined : () => onSectionChange?.(item.id)}
            aria-current={active ? 'page' : undefined}
            aria-disabled={disabled ? 'true' : undefined}
            className={`w-full flex items-center gap-2 py-2 px-2.5 rounded-[7px] border-0 text-13 [font-family:inherit] text-left [transition:background_var(--dur-hover)_ease,color_var(--dur-hover)_ease] ${active
              ? 'bg-surface-2 text-ink font-semibold'
              : 'bg-transparent text-ink-3 font-normal hover:bg-surface-2 hover:text-ink'} ${disabled
              ? 'opacity-35 pointer-events-none cursor-default'
              : 'cursor-pointer'}`}
          >
            {icon && (
              <span aria-hidden="true" className="inline-flex shrink-0 text-[color:inherit]">
                {icon}
              </span>
            )}
            <span>{t(`nav.items.${item.id}`)}</span>
          </button>
          </Fragment>
        );
      })}
    </nav>
  );
}

/* Each Memory mode's hint, by what the sidecar does with an agent's
   proposals. A Factory sidecar that reports autopilot_saves saves lessons
   and repository facts on its own under Autopilot. An older Factory sidecar
   holds each proposal for review, and a sidecar without Factory routes keeps
   its own memory behavior. */
const MEMORY_MODE_HINTS = {
  memory: { autopilot: 'memory.mode.autopilotHint', copilot: 'memory.mode.copilotHint', off: 'memory.mode.offHint' },
  factoryHeld: {
    autopilot: 'memory.mode.factoryHeldAutopilotHint', copilot: 'memory.mode.factoryHeldCopilotHint', off: 'memory.mode.offHint',
  },
  factorySaves: {
    autopilot: 'memory.mode.factoryAutopilotHint', copilot: 'memory.mode.factoryCopilotHint', off: 'memory.mode.factoryOffHint',
  },
};

// A save can succeed and leave a key out: one equal to the saved value, or one
// an older server doesn't know. Its result names the keys it took.
const keysTaken = (result, keys) => (
  result?.committedPatch ? keys.filter((key) => key in result.committedPatch) : keys
);

export default function SettingsView({
  settings: committedSettings, setSetting: setSettingProp, onSave, onAppearancePreview,
  theme, onThemeChange,
  skin, onSkinChange, customTheme, onCustomThemeChange,
  agentLabel,
  serverOnline = false,
  serverBusy = false,
  serverBusyKind = 'starting',
  serverRestarting = false,
  onStartServer,
  onStopServer,
  section = 'agent',
  onSectionChange,
  isSsoConnected = false,
  ssoError = '',
  onSsoSignIn,
  // Mobile (ENG-990): render as a full page with master-detail navigation
  // instead of the desktop two-column layout. onClose closes the surface
  // from the section list (the top-bar back control drills out to it first).
  mobile = false,
  onClose,
  // Where Settings was opened from, for settings_opened.
  openedFrom = null,
  updateState = null,
  onUpdateAction,
  // Company branding: the org-branding read (lib/orgBranding.ts),
  // what to call with an admin's saved answer, and the resolved look, whose
  // `lockedByOrg` turns off the member's own controls the org has set.
  orgBranding = null,
  onOrgBrandingSaved,
  // An admin's unsaved Branding edits, for the live preview (null = none).
  onOrgBrandingDraft,
  look = null,
  // Web with the platform UI in org mode, personal orgs included: there is no
  // per-person sidebar title, logo or tab icon to set.
  hostedMindsHub = false,
  // A deep link's part of Appearance to scroll to ('branding' | 'display'),
  // and what to call once it has.
  appearanceAnchor = null,
  onAppearanceAnchorShown,
  /* The user's Cowork projects for Factory → Projects, and what opens one's
     page (App closes Settings as it opens the page). */
  factoryProjects = [],
  factoryAccountKey,
  factoryKindsEntry = null,
  factoryModels,
  factoryModelMeta,
  onOpenFactoryProject,
  /* The Factory Inbox, whose open "changed outside Cowork" cards on the
     standards show under their rows in Factory → Standards and learning.
     Absent outside Factory. */
  factoryInbox,
}) {
  const mountedRef = useRef(false);
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);
  const { t } = useTranslation('settings');
  const draft = useSettingsDraft(committedSettings);
  const { settings, dirty: settingsDirty } = draft;
  const lastSavedSettings = committedSettings;
  const codeModeAccess = useCodeModeAccess();
  /* The MindsHub key link names the organization and account it was opened
     for, as the account menu's console links do (ENG-3274), so the console
     opens its API keys page on this organization rather than whichever one the
     browser's own session has active. Whatever the token knows is sent; the
     other providers' pages are not the console and stay bare. */
  const accountUser = useAccountUser(isSsoConnected);
  const getKeyHref = (type) => (type === 'minds-cloud' && GET_KEY_URL[type]
    ? consoleUrlFor(GET_KEY_URL[type], { organizationId: accountUser?.orgId ?? null, subject: accountUser?.sub ?? null })
    : GET_KEY_URL[type]);
  const canEditBranding = Boolean(orgBranding?.enabled && orgBranding?.canEdit);
  /* False until the sidecar's Factory route answers, and false for a
     cowork-server without Factory routes or a failed read. Web never
     shows the Factory group, so it never reads the route. */
  const { result: factoryVersion } = useFactoryVersion({ enabled: !host.isWeb });
  const factoryAvailable = factoryVersion?.kind === 'version';
  // A sidecar without Factory routes keeps its own memory behavior. A Factory
  // sidecar enables writes when its rule card is ready.
  const canEnableMemory = host.isWeb || factoryVersion?.kind === 'missing' || factoryVersion?.rule_cards === true;
  /* Both Memory mode controls, Agent's and Standards and learning's, show
     these hints, so neither promises an Autopilot save the sidecar won't
     make. With no mode saved, both show the sidecar's default, Autopilot. */
  const memoryModeHints = !factoryAvailable ? MEMORY_MODE_HINTS.memory
    : factoryVersion.autopilot_saves === true ? MEMORY_MODE_HINTS.factorySaves : MEMORY_MODE_HINTS.factoryHeld;
  const memoryMode = settings.memoryMode ?? 'autopilot';
  /* A read that failed while the service was down or still starting is read
     again once the service answers. A kept `version` or `missing` answer
     makes this read nothing. */
  useEffect(() => {
    if (!host.isWeb && serverOnline) void refreshFactoryVersion();
  }, [serverOnline]);
  const visibleNav = navItemsForHost(
    host.isWeb,
    codeModeAccess.available,
    codeModeAccess.enabled,
    { branding: canEditBranding, mobileShell: host.isMobileShell, factory: factoryAvailable, terminal: host.userTerminal !== null },
  );
  /* Branding is for org admins; anyone else sent there (a deep link, a
     stale section) lands on Appearance, where their own look is. A Factory
     section asked for while the group is hidden (a stale section, a deep
     link before the read settles, a cowork-server without Factory routes)
     lands on Updates, whose Factory row says why. Web offers neither Updates
     nor Factory, so there it ends where any hidden section does: the first
     visible section on desktop widths (effectiveSection), the section list on
     mobile. */
  const shownSection = section === 'branding' && !canEditBranding ? 'appearance'
    : FACTORY_SECTION_IDS.has(section) && !factoryAvailable ? 'updates'
      : section;
  // The section on screen, as both layouts resolve it: mobile's list is null,
  // and desktop falls back to the first section this host offers.
  const viewedSection = mobile
    ? (shownSection || null)
    : (visibleNav.some((i) => i.id === shownSection) ? shownSection : visibleNav[0]?.id) || null;
  // Each edit keeps the section it was made in: one save can cover several.
  const setSetting = (key, value, options) => draft.setSetting(key, value, { ...options, section: viewedSection });
  const openTrackedRef = useRef(false);
  const lastViewedRef = useRef(null);
  useEffect(() => {
    if (!openTrackedRef.current) {
      openTrackedRef.current = true;
      lastViewedRef.current = viewedSection;
      trackSettingsOpened({ section: viewedSection, from: openedFrom });
      return;
    }
    if (viewedSection && viewedSection !== lastViewedRef.current) trackSettingsSectionViewed(viewedSection);
    lastViewedRef.current = viewedSection;
  }, [viewedSection, openedFrom]);
  // Some settings save as the person drags, types or picks: count each of
  // those once per opening of Settings, not once per step.
  const trackedOnceRef = useRef(new Set());
  const trackChangeOnce = (sectionId, setting) => {
    if (trackedOnceRef.current.has(setting)) return;
    trackedOnceRef.current.add(setting);
    trackSettingsChanged(sectionId, [setting]);
  };
  const trackAppearanceChange = (setting) => trackChangeOnce('appearance', setting);
  const changeCustomTheme = (next) => {
    for (const key of Object.keys(next || {})) {
      if (next[key] !== customTheme?.[key]) trackAppearanceChange(`customTheme.${key}`);
    }
    onCustomThemeChange?.(next);
  };
  const orgLocks = look?.lockedByOrg ?? NO_ORG_LOCKS;
  const orgMode = useOrgMode();
  // Org settings are read-only for a member; an older server that doesn't say stays editable.
  const orgReadOnly = orgMode && settings?.canManageOrg === false;
  const providerTestsAvailable = providerTestsEnabled(host.isWeb);
  // The `/hub/usage/` view App polls: the probe notice reads it for the
  // allowance copy and the funds link. Null outside the provider (tests).
  const hubUsageCtx = useHubUsageContext();
  const hubUsage = hubUsageCtx?.usage || null;
  const isBillingOwner = !!hubUsage?.isBillingOwner;
  // Balance use beyond the plan turned off (ENG-4707); unknown counts as not off.
  const balanceOff = planOf(hubUsage)?.useBalanceBeyondPlan === false;
  const walletEmpty = balanceKnownEmpty(hubUsage);
  const asksAdmin = asksAdminForFunds(hubUsage);
  const [saved, setSaved] = useState(false);
  const [saveError, setSaveError] = useState(null);
  // A save the server refused over the web search URL: shown under the field (WebSearchSettingsGroup).
  const [webSearchUrlError, setWebSearchUrlError] = useState(null);
  const [validation, setValidation] = useState(null);
  const [testing, setTesting] = useState(false);
  const [tested, setTested] = useState(false);
  // "Tested" is a brief confirmation. Own its timer so a stale one can't
  // clear a newer result, and none fires after the view unmounts.
  const testedTimerRef = useRef(null);
  const showTested = ({ autoHide = false } = {}) => {
    clearTimeout(testedTimerRef.current);
    testedTimerRef.current = null;
    setTested(true);
    if (autoHide) testedTimerRef.current = setTimeout(() => setTested(false), 2400);
  };
  const resetTested = () => {
    clearTimeout(testedTimerRef.current);
    testedTimerRef.current = null;
    setTested(false);
  };
  useEffect(() => () => clearTimeout(testedTimerRef.current), []);
  const [addPickerOpen, setAddPickerOpen] = useState(false);
  // Per-role "use a typed model id" flag. Sticky so picking Other…
  // keeps the text input visible even when the typed value is empty.
  const [modelInputMode, setModelInputMode] = useState({ planning: false, coding: false });
  // Per-role "refetching model list on dropdown open" flag — drives the
  // trigger's spinner so a still-open dropdown showing possibly-stale
  // locked/unlocked state doesn't read as done loading.
  const [modelRefreshing, setModelRefreshing] = useState({ planning: false, coding: false, router: false, codingAgent: false, image: false, video: false, music: false });
  // Settings → Agent's Show more: the image, video, music, voice-over and decision models (ENG-6108).
  const [moreModels, setMoreModels] = useState(false);
  // Start by distrusting a persisted provider failure. The mount-time check
  // below decides whether it is still real before failure UI is shown. A deployment
  // with testing disabled keeps the stored result without running connectivity tests.
  const [initialProviderTestDone, setInitialProviderTestDone] = useState(!providerTestsAvailable);
  // Per-role note of when the refresh above last landed fresh data, so
  // re-opening the dropdown doesn't re-pay a round trip that just completed.
  // -Infinity, not 0: performance.now() is already well past 0 by first render, so a
  // 0 sentinel reads as "refreshed at page load" and skips the first open of the
  // session — the one open where the wallet state is most likely to be stale.
  const modelOpenState = useRef({});
  const modelOpenFor = (role) => (modelOpenState.current[role] ||= { refreshedAt: -Infinity });
  // Opening a model picker re-checks the wallet, so a top-up made in the browser unlocks
  // its models here. The popup opens on the list we hold and reconciles when this lands.
  const refreshModelsOnOpen = (role, isOpen) => {
    if (!isOpen || modelRefreshing[role]) return;
    const openState = modelOpenFor(role);
    if (performance.now() - openState.refreshedAt < MODEL_REFRESH_TTL_MS) return;
    setModelRefreshing((m) => ({ ...m, [role]: true }));
    // Unsequenced against App's refresher; both write the same fresh server answer, so order rarely matters.
    fetchRecommendedModels({ refresh: true }).then((data) => {
      // keepOrder: the dropdown is open on this list; an empty response leaves it alone.
      const merged = mergeRecommendedModels(settings, data, { keepOrder: true });
      if (!merged) return;
      for (const [key, value] of Object.entries(merged)) setSettingProp(key, value);
      openState.refreshedAt = performance.now();
    }).catch(() => { }).finally(() => {
      setModelRefreshing((m) => ({ ...m, [role]: false }));
    });
  };
  // Mobile master-detail (ENG-990/ENG-991): the open section is the shared
  // `section` prop, not a separate local state — so a deep-link
  // (onOpenSettings('backend')) lands on that section AND the section-keyed
  // load effects below fire on mobile too. `section == null` is the list; a
  // row tap calls onSectionChange(id), the back control onSectionChange(null).

  // Tracks whether any LLM-affecting setting changed since the last
  // successful Save. Used to skip provider tests on a no-op Save so a
  // user just toggling appearance doesn't pay the network round-trip.
  const [llmDirty, setLlmDirty] = useState(false);
  // Providers currently showing the API key input instead of the status pill.
  // Starts empty — providers flip to key-edit mode when the user clicks Edit.
  // Cleared automatically after a successful save+test so the pill re-appears.
  const [editingProviders, setEditingProviders] = useState(new Set());
  // Capability probe for the Advanced Settings budgets: cowork-server's
  // list_settings returns a row for EVERY UserSettings field, so a server
  // with the budget settings always sends both keys and an older one never
  // does. Gating on presence keeps the section (and any possibility of
  // writing the keys) off screens backed by servers that would 400 the
  // write — the renderer ships OTA and can lead the installed server.
  // Probe the LIVE settings, not the saved snapshot: the snapshot latches on
  // the first render (offline-open would pin "no budgets" for the whole
  // mount, even after a successful fetch). Live is equally safe — the only
  // writer that can materialize these keys is the budget field itself, which
  // sits inside this gate, so on an older server they can never appear.
  const hasBudgetSettings = settings != null
    && 'maxToolRounds' in settings
    && 'maxContinuations' in settings;
  // The limits switch, probed the same way. A server without it applies the
  // budgets on every turn, so they stay editable there.
  const hasLimitsSwitch = settings != null && 'limitsEnabled' in settings;
  const limitsOn = !hasLimitsSwitch || settings.limitsEnabled === true;
  // What a budget field shows while the switch is off: the safety limit the
  // server serves, or the factory default from a server that doesn't.
  const safetyLimit = (key) => (limitsOn
    ? null
    : settings.budgetDefaults?.[key] ?? String(BUDGET_FIELDS[key].fallback));
  // Async provider tests merge their status into the latest displayed values.
  // The draft overlay keeps edits made during those requests intact.
  const settingsRef = useRef(settings);
  useEffect(() => { settingsRef.current = settings; });

  const configReady = validation?.configReady ?? settings.configReady;
  const configError = validation?.configError || settings.configError;

  // Providers state — surfaced from the server, edited inline, committed
  // on Save settings. The save handler routes through the providers path
  // when `providers` is included on the patch.
  const configuredProviders = Array.isArray(settings.providers) ? settings.providers : [];
  // A hosted organization runs every turn on MindsHub, with a key minted for
  // the turn, so MindsHub is its only provider. A card for any other provider
  // can only have been written through the settings API; it is ignored here,
  // and a save moves a role still pointing at it back to MindsHub.
  const providers = orgMode
    ? [configuredProviders.find((p) => p.type === 'minds-cloud') || makeEmptyProvider('minds-cloud')]
    : !PLATFORM_UI || configuredProviders.some((p) => p.type === 'minds-cloud')
      ? configuredProviders : [makeEmptyProvider('minds-cloud'), ...configuredProviders];
  const visibleProviders = visibleProviderCards(settings, providers, PLATFORM_UI);
  const modelMode = settings.modelMode === 'custom' ? 'custom' : 'default';
  const overrides = settings.modelOverrides || {};
  const recommendedModels = settings.recommendedModels || {};
  const recommendedPair = settings.recommendedPair || {};
  const typeLabels = settings.providerTypeLabels || PROVIDER_LABELS_LOCAL;

  const updateProviders = (next) => setSetting('providers', dedupeByType(next));
  const availableTypesForAdd = PROVIDER_TYPE_ORDER.filter(
    (t) => (PLATFORM_UI || t !== 'minds-cloud') && !providers.some((p) => p.type === t),
  );

  const roleOverride = (role) => {
    if (modelMode !== 'custom') return null;
    const override = overrides[role];
    if (!override || typeof override !== 'object') return null;
    return { ...override, providerType: providerValueToType(override.providerType) };
  };
  const canonicalProviderForRole = (role) => effectiveRoleProvider(settings, role);
  const canonicalModelForRole = (role) => effectiveRoleModel(settings, role);
  // ENG-739: resolve the picker's current provider/model from the canonical
  // fields the SERVER executes, never from `model_overrides`. Sourcing the
  // current value from the overrides hid a stale planning_model pin
  // (latest:sonnet) behind the override's model, so the picker showed a model
  // already-selected, offered no change, and a stuck free-tier user could not
  // recover. See effectiveRoleModel / effectiveRoleProvider.
  const roleProviderType = (role) => canonicalProviderForRole(role);
  const roleModelValue = (role, fallback = '') => canonicalModelForRole(role) || fallback || '';
  // effectiveRoleProvider already falls back to MindsHub, as the server does.
  const jevSwitchShown = showJevSwitch(settings?.routing, roleProviderType('coding'));
  const jevZdrOff = jevOffForZdr(settings?.routing);
  const zdrStateUnknown = zdrUnknown(settings?.routing);
  const jevClassify = jevClassifySwitch(settings, roleProviderType('coding'), jevZdrOff);
  const setRoleDriver = (role, providerType, model) => {
    const normalizedType = providerValueToType(providerType) || 'minds-cloud';
    // null is a tombstone ("clear the stored row so the server's enabled-aware
    // default governs", ENG-1632) and must survive to the save path untouched.
    const nextModel = model === null ? null : (model || '');
    if (role === 'planning') {
      setSetting('planningProvider', normalizedType);
      setSetting('planningModel', nextModel);
      setSetting('defaultModel', nextModel);
    } else if (role === 'router') {
      setSetting('routerProvider', normalizedType);
      setSetting('routerModel', nextModel);
    } else {
      setSetting('codingProvider', normalizedType);
      setSetting('codingModel', nextModel);
    }
  };

  // A provider is usable once it carries the credential it needs: an
  // API key for the hosted providers, or a base URL for an
  // OpenAI-compatible endpoint (key optional there). Mirrors the
  // server's _provider_configured. Note keys arrive masked ('***'),
  // which is still truthy — exactly what "has a key" should mean.
  const providerConfigured = (p) => (
    p.type === 'openai-compatible'
      ? !!(p.baseUrl || '').trim()
      : !!(p.apiKey || '').trim()
  );
  const canRetestProviders = providerTestsAvailable && providers.some(
    (p) => providerConfigured(p) && (settings.providerStatus || {})[p.type] === 'fail',
  );

  // The provider that drives roles in default mode. Mirrors the
  // server's _default_provider: prefer MindsHub when it's actually
  // keyed, otherwise fall back to the first configured provider so
  // adding e.g. an Anthropic key "just works" without touching the
  // custom-model controls. Falls back to MindsHub when nothing is
  // configured so the unconfigured baseline still surfaces a row.
  // Signed in to a MindsHub server for inference: a keyed MindsHub card,
  // or the platform's sign-in. Then the decision model is Jev there.
  const mindsConnected = visibleProviders.some((p) => p.type === 'minds-cloud' && providerConfigured(p))
    || (PLATFORM_UI && Boolean(isSsoConnected));
  const defaultModeProviderType = (() => {
    const minds = visibleProviders.find((p) => p.type === 'minds-cloud');
    if (minds && providerConfigured(minds)) return 'minds-cloud';
    const configured = visibleProviders.find(providerConfigured);
    return configured ? configured.type : PLATFORM_UI ? 'minds-cloud' : '';
  })();

  // Which provider types actually drive planning + coding right now.
  // Planning and coding can pick *different* providers, so the active
  // set is the union of both roles. A role with no explicit override
  // implicitly falls back to the default-mode provider (matches the
  // server's _resolve_role logic) — include that in the set so the
  // test still pings it. Used by the per-row dot, runProviderTests,
  // and the banner's effective-ready calculation.
  const activeProviderTypes = (() => {
    const types = new Set();
    if (modelMode === 'custom') {
      // ENG-739: source each role's provider from the canonical field the
      // server executes (via roleProviderType), not the orphaned
      // model_overrides — otherwise connectivity tests + the readiness banner
      // could target a different provider than the picker and the server use.
      types.add(roleProviderType('planning'));
      types.add(roleProviderType('coding'));
    } else {
      types.add(defaultModeProviderType);
    }
    return types;
  })();

  // Editable custom providers must carry a non-empty name. Hidden provider
  // fields must not prevent saving the settings that remain available.
  const providerDisplayName = (p) => {
    if (p.type === 'openai-compatible') return (p.name || '').trim() || 'OpenAI-compatible';
    return typeLabels[p.type] || p.type;
  };
  const missingCustomNames = PLATFORM_UI && providers.some(
    (p) => p.type === 'openai-compatible' && !(p.name || '').trim(),
  );

  const updateProviderField = (type, key, value) => {
    setLlmDirty(true);
    updateProviders(providers.map((p) => (p.type === type ? { ...p, [key]: value } : p)));
    // Sync provider card API keys to the individual settings so both
    // stay in sync. Without this, the providers JSON blob gets the new
    // key but the individual openai_api_key / anthropic_api_key /
    // minds_api_key setting stays stale.
    if (key === 'apiKey' && value !== '***') {
      const settingKey = providerTypeToKeyField(type);
      if (settingKey) setSetting(settingKey, value);
      const nextStatus = { ...(settings.providerStatus || {}) };
      const nextDetails = { ...(settings.providerStatusDetails || {}) };
      const nextReasons = { ...(settings.providerStatusReasons || {}) };
      delete nextStatus[type];
      delete nextDetails[type];
      delete nextReasons[type];
      setSettingProp('providerStatus', nextStatus);
      setSettingProp('providerStatusDetails', nextDetails);
      setSettingProp('providerStatusReasons', nextReasons);
    }
    if (key === 'baseUrl' && (type === 'openai-compatible' || type === 'gemini')) {
      setSetting('openaiBaseUrl', value);
    }
  };
  const addProviderOfType = (type) => {
    if (providers.some((p) => p.type === type)) return;
    setLlmDirty(true);
    updateProviders(providers.concat([makeEmptyProvider(type)]));
    setAddPickerOpen(false);
  };
  const removeProvider = (type) => {
    // MindsHub stays as a permanent option even when unconfigured —
    // it's the recommended path and users shouldn't be able to lose it.
    if (PROTECTED_PROVIDER_TYPES.has(type)) return;
    setLlmDirty(true);
    const next = providers.filter((p) => p.type !== type);
    // Clear the individual API key so backfillProviders doesn't re-add
    // this provider on the next settings fetch.
    const keyField = providerTypeToKeyField(type);
    if (keyField) setSetting(keyField, '');

    // Role settings referencing the removed provider get re-pointed at
    // MindsHub with NO model value — tombstoned (null → row cleared) so the
    // server's enabled-aware default governs every role. Writing any model
    // here fabricates a user choice: the raw pair used to pin haiku/kimi for
    // exactly the accounts that couldn't pay for them (ENG-1632), and an
    // "affordable" seed would strand a later top-up on the free model
    // (ENG-597 spring-back). The picker shows the server-computed value for
    // unset fields after the post-save refetch.
    const adjustedOverrides = {};
    for (const role of ['planning', 'coding', 'router']) {
      const o = roleOverride(role);
      if (roleProviderType(role) === type) {
        adjustedOverrides[role] = { providerType: 'minds-cloud', model: null };
        setRoleDriver(role, 'minds-cloud', null);
      } else {
        if (o) adjustedOverrides[role] = o;
      }
    }
    setSetting('modelOverrides', adjustedOverrides);
    updateProviders(next);
  };

  // Re-verify provider connectivity and persist the result. By default tests
  // only the providers driving the planning + coding roles (each role
  // contributes its driver — a custom override or the canonical role setting),
  // so a planning/coding split pings both. Pass an explicit list to test others
  // — the mount-time background verify passes every configured provider. The
  // server merges results into the persisted status map, so dots survive a
  // reload.
  const runProviderTests = async (targetProviders = null) => {
    if (!providerTestsAvailable) return null;
    const toTest = targetProviders || providers.filter((p) => activeProviderTypes.has(p.type));
    if (toTest.length === 0) return null;

    const result = await testProviders(toTest);
    if (result && result.providerStatus) {
      const current = settingsRef.current?.providerStatus || {};
      const next = { ...current, ...result.providerStatus };
      const changed = Object.keys(result.providerStatus).some((k) => current[k] !== result.providerStatus[k]);
      if (changed) setSettingProp('providerStatus', next);
    }
    if (result && result.providerStatusDetails) {
      const currentDetails = settingsRef.current?.providerStatusDetails || {};
      setSettingProp('providerStatusDetails', { ...currentDetails, ...result.providerStatusDetails });
    }
    /* Reasons are replaced per type, not merged: every type this result
       reports a status for loses its held reason first, then takes the new
       one if there is one. A spread merge would keep a stale "paused" after a
       re-test that failed for some other reason. A request that failed
       outright reports no status, so it leaves every held reason alone, as it
       does the statuses beside them.
       A sidecar that sends the reasons map has classified every type it
       reports, so a reported type with no entry is held as null: tested, and
       not a MindsHub refusal. A sidecar that predates the map sends no key,
       and its types are left with no entry, which keeps mindsProbeNotice on
       its legacy detail check for them. */
    if (result && result.providerStatus) {
      const reported = Object.keys(result.providerStatus);
      const held = settingsRef.current?.providerStatusReasons || {};
      const nextReasons = Object.fromEntries(Object.entries(held).filter(([type]) => !reported.includes(type)));
      const sent = result.providerStatusReasons;
      if (sent && typeof sent === 'object') {
        for (const type of reported) nextReasons[type] = sent[type] || null;
      }
      setSettingProp('providerStatusReasons', nextReasons);
    }
    return result;
  };

  // On first mount (once settings have loaded so providers is populated),
  // re-verify every configured provider in the background so the seeded
  // connected-from-credentials dots converge to real connectivity. Ref-guarded
  // to fire a single time per mount.
  const didMountVerify = useRef(false);
  useEffect(() => {
    if (didMountVerify.current) return;
    const configured = visibleProviders.filter(providerConfigured);
    if (configured.length === 0) {
      // Nothing to verify — the picker's warning reflects config, not a
      // pending network result, so let it show without waiting.
      setInitialProviderTestDone(true);
      return;
    }
    didMountVerify.current = true;
    runProviderTests(configured)
      .catch(() => { })
      .finally(() => setInitialProviderTestDone(true));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [providers]);

  // In default model mode the role provider/model fields are never edited
  // directly — only the custom-mode controls call setRoleDriver — so the
  // persisted planning/coding roles stay pinned to whatever they were last
  // set to (e.g. minds-cloud from sign-in) and the server keeps demanding
  // that provider's key. Mirror the dropped server-side _resolve_role: pin
  // both roles to the resolved default-mode provider and its recommended
  // pair so a configured key actually drives the agent. Only repoints a role
  // whose provider differs, so unrelated saves don't rewrite the model.
  // A role is repointed only when its own provider cannot run. The server
  // resolves a configured provider as-is, so rewriting one the user chose
  // deliberately -- a local endpoint, say -- moves their turns to a provider
  // they never picked, and does it on any save, including a theme toggle.
  const roleProviderUsable = (raw) => {
    const type = providerValueToType(raw) || 'minds-cloud';
    const card = providers.find((p) => p.type === type);
    return Boolean(card && providerConfigured(card));
  };

  const withResolvedRoles = (s) => {
    // Custom mode keeps the roles the user picked, except in a hosted
    // organization, where only MindsHub can run.
    if (modelMode === 'custom' && !orgMode) return s;
    const type = defaultModeProviderType;
    const next = { ...s };
    // Default mode means "the server decides the models" — so a repoint writes
    // NO model value for any role, planning included. Writing one claims a
    // user intent that doesn't exist: the row is indistinguishable from a real
    // pick, so the server honors it forever, which both pinned unaffordable
    // models on wallet-locked accounts (ENG-1632 — the write survived the save
    // diff exactly for them) and, seeded "affordably", would strand a
    // topped-up account on the free model (defeats ENG-597's spring-back).
    // Tombstone instead (null → DELETE in updateSettings): the server's
    // enabled-aware default governs, and GET /settings returns the computed
    // value for unset fields, so the picker displays exactly what runs.
    // The provider still repoints: keeping a stale model id from another
    // provider would misroute (pnewsam review on #663).
    if (!roleProviderUsable(s.planningProvider)
        && (providerValueToType(s.planningProvider) || 'minds-cloud') !== type) {
      next.planningProvider = type;
      next.planningModel = null;
      next.defaultModel = null;
    }
    if (!roleProviderUsable(s.codingProvider)
        && (providerValueToType(s.codingProvider) || 'minds-cloud') !== type) {
      next.codingProvider = type;
      next.codingModel = null;
    }
    if (!roleProviderUsable(s.routerProvider)
        && (providerValueToType(s.routerProvider) || 'minds-cloud') !== type) {
      next.routerProvider = type;
      next.routerModel = null;
    }
    // The server refuses an override naming another provider in a hosted
    // organization, and every model pick sends the whole map back, so a
    // stale entry would fail every later save. Drop such entries.
    if (orgMode && s.modelOverrides && typeof s.modelOverrides === 'object') {
      const entries = Object.entries(s.modelOverrides);
      const kept = entries.filter(([, o]) => !o || typeof o !== 'object'
        || (providerValueToType(o.providerType) || 'minds-cloud') === 'minds-cloud');
      if (kept.length !== entries.length) next.modelOverrides = Object.fromEntries(kept);
    }
    return next;
  };

  const save = async () => {
    const shouldTestLlm = llmDirty || canRetestProviders;
    const submitted = draft.capture();
    const normalized = withResolvedRoles(clampBudgets(settings));
    const patch = clampBudgets(submitted.patch);
    // An edit put back to its saved value is still in the patch, but changed nothing.
    const changedKeys = Object.keys(submitted.patch)
      .filter((key) => JSON.stringify(patch[key]) !== JSON.stringify(committedSettings[key]));
    // Role resolution can add tombstones/provider changes to the user's patch.
    // Keep unrelated committed settings and appearance previews out of the write.
    for (const [key, value] of Object.entries(normalized)) {
      if (JSON.stringify(value) !== JSON.stringify(settings[key])) patch[key] = value;
    }
    setTesting(true);
    resetTested();
    setSaveError(null);
    setWebSearchUrlError(null);
    let result;
    try {
      result = await onSave(patch);
      for (const key of keysTaken(result, changedKeys)) trackSettingsChanged(submitted.entries[key].section, [key]);
      if (!mountedRef.current) return;
      draft.acknowledge(submitted.entries);
      setSaved(true);
      if (Object.keys(draft.capture().patch).length === 0) {
        setLlmDirty(false);
        setEditingProviders(new Set());
      }
    } catch (err) {
      setSaveError(err.message || t('footer.errors.saveFailed'));
      // The server refuses a web search URL it can't use (not a web address,
      // or an agent too old for a custom endpoint) with a 400 naming it.
      const sentUrl = typeof patch.webSearchBaseUrl === 'string' ? patch.webSearchBaseUrl.trim() : '';
      if (err?.status === 400 && sentUrl && /web search/i.test(err?.message || '')) {
        setWebSearchUrlError({ url: sentUrl, message: err.message });
      }
      setSaved(false);
      setTesting(false);
      return;
    }

    // Persistence and verification have separate outcomes. A failed check
    // cannot turn an accepted write into a rejected save or restore a draft.
    try {
      const validationResult = await validateSettings();
      setValidation(validationResult);
      if (shouldTestLlm) {
        const freshProviders = result?.settings?.providers || normalized.providers || providers;
        await runProviderTests(visibleProviderCards(normalized, freshProviders, PLATFORM_UI).filter(providerConfigured));
      }
      showTested({ autoHide: true });
    } catch (err) {
      setValidation({
        status: 'error',
        configReady: false,
        configError: t('footer.errors.verifyFailed', { error: err.message || t('footer.errors.checkFailed') }),
      });
      showTested();
    } finally {
      setTesting(false);
    }
  };

  // ───────────────────────── Shared footer/banner helpers ─────────────────────────

  const renderSaveFooter = () => {
    const saveDisabled = (!settingsDirty && !canRetestProviders) || testing || missingCustomNames;
    const saveHint = missingCustomNames ? t('footer.hint.missingNames') : testing ? t('footer.hint.saving')
      : (!settingsDirty && !canRetestProviders) ? t('footer.hint.noChanges')
        : !providerTestsAvailable ? t('footer.hint.save')
          : canRetestProviders ? t('footer.hint.retest') : t('footer.hint.saveAndTest');
    return (
    <>
      <div
        role="status" aria-live="polite" aria-atomic="true"
        className="flex-1 text-13 font-medium text-ink-3 inline-flex items-center gap-1.5"
      >
        {testing && <span aria-hidden="true" className="spinner" style={{ width: 12, height: 12 }} />}
        {!testing && tested && configReady && <span aria-hidden="true" className="text-accent inline-flex">{Ico.check(14)}</span>}
        {!testing && saved && !tested && <span aria-hidden="true" className="text-accent inline-flex">{Ico.check(14)}</span>}
        <span>
          {saveError ? saveError : testing ? (providerTestsAvailable ? t('footer.status.testing') : t('footer.status.saving'))
            : tested ? (configReady
              ? (providerTestsAvailable ? t('footer.status.testPassed') : t('footer.status.saved'))
              : (configError || (providerTestsAvailable ? t('footer.status.testProblem') : t('footer.status.configProblem'))))
              : saved ? t('footer.status.saved')
                : configError ? configError
                  : t('footer.status.applyOnSave')}
        </span>
      </div>
      <Tooltip content={saveHint}>
        {/* Native title only while disabled: a disabled <button> fires no
            hover/focus events, so the styled Tooltip can't open — but the
            reason it's disabled is exactly what the user needs then. */}
        <Button
          variant="primary" onClick={save}
          disabled={saveDisabled}
          title={saveDisabled ? saveHint : undefined}
          className="w-[140px] inline-flex items-center justify-center gap-1.5"
          style={{ opacity: saveDisabled ? 0.55 : 1, cursor: saveDisabled ? 'default' : 'pointer' }}
        >
          {testing ? t('footer.button.saving') : (settingsDirty || canRetestProviders) ? t('footer.button.save') : <>{Ico.check(14)} {t('footer.button.saved')}</>}
        </Button>
      </Tooltip>
    </>
    );
  };

  // ───────────────────────── Section renderers ─────────────────────────

  const renderAgentSection = () => {
    const anyProviderConfigured = visibleProviders.some(providerConfigured);
    return (
      <SettingsSectionPanel footer={renderSaveFooter()}>
        <div className="flex flex-col">
          {/* Platform builds offer BYOK outside SaaS orgs, which use their managed provider. */}
          {PLATFORM_UI && !orgMode && <div className={anyProviderConfigured ? 'order-2' : 'order-none'}>
            <SettingsGroup title={t('providers.title')}>
              {visibleProviders.map((p) => {
                const configured = providerConfigured(p);
                const label = typeLabels[p.type] || p.type;
                const reveal = p.type === 'anthropic' ? 'anthropic'
                  : p.type === 'minds-cloud' ? 'minds'
                    : p.type === 'gemini' ? 'gemini'
                      : p.type === 'openai-compatible' ? 'openai-compatible'
                        : p.type === 'openai' ? 'openai'
                          : null;
                // Show the persisted/seeded status for any configured provider — a
                // configured provider reads as connected at startup, not just the one
                // currently driving a role. Unconfigured rows have nothing to show.
                const st = deriveProviderStatus(p.type, {
                  providerStatus: settings.providerStatus || {},
                  providerStatusDetails: settings.providerStatusDetails || {},
                  providerStatusReasons: settings.providerStatusReasons || {},
                  configured,
                  isSsoConnected: PLATFORM_UI && isSsoConnected,
                  testInProgress: providerTestsAvailable && testing,
                  initialTestDone: initialProviderTestDone,
                });
                const status = st.checking ? 'testing' : st.settled;
                const detail = configured ? st.detail : '';
                // The probe's reason names which MindsHub limit a 402/429 was,
                // which the detail string alone cannot.
                const neutralProbeError = (!PLATFORM_UI || !providerTestsAvailable) && p.type === 'minds-cloud'
                  && mindsProbeNotice({ detail, reason: configured ? st.reason : null })
                  ? t('providers.unavailable') : '';
                const friendlyError = neutralProbeError || friendlyProviderError(detail, configured ? st.reason : null, { balanceOff, walletEmpty, asksAdmin, asksOwner: asksOwnerForPlan(hubUsage) });
                const statusBadge = providerStatusBadge(status, configured);
                const statusPillTitle = status === 'ok'
                  ? (!providerTestsAvailable && st.raw !== 'ok'
                    ? t('providers.statusTitle.signedIn')
                    : (detail ? t('providers.statusTitle.passedDetail', { detail }) : t('providers.statusTitle.passed')))
                  : status === 'fail' ? (detail ? t('providers.statusTitle.failedDetail', { detail }) : t('providers.statusTitle.failed'))
                    : status === 'testing' ? t('providers.statusTitle.testing')
                      : providerTestsAvailable ? t('providers.statusTitle.notTested')
                        : t('providers.statusTitle.notTestedNoTests');
                const statusPill = statusBadge ? (
                  <Badge
                    title={statusPillTitle}
                    aria-label={statusPillTitle}
                    variant={statusBadge.variant}
                    size="md"
                    className={`shrink-0 tracking-[0.01em] ${status === 'testing' ? 'set-badge-pulse' : ''}`}
                    style={{
                      animation: status === 'testing' ? 'set-badge-pulse 1.4s ease-in-out infinite' : 'none',
                    }}
                  >{statusBadge.label}</Badge>
                ) : null;
                // Each provider row is a sub-section in the Providers group,
                // so every row gets an <h3> for SR heading navigation. Known
                // types render the label visibly; the openai-compatible row
                // already shows an editable name input as its title, so the
                // <h3> uses the `.sr-only` utility (its text is the current
                // name or a sensible fallback) — keeps the visual unchanged
                // while making the row reachable by H/4 navigation.
                const headingBaseClass =
                  'm-0 p-0 leading-tight text-base font-semibold text-ink';
                const customHeadingText = p.type === 'openai-compatible'
                  ? ((p.name || '').trim() || t('providers.customHeading'))
                  : null;
                const titleNode = (
                  <span className="inline-flex items-center flex-wrap gap-2">
                    {p.type === 'openai-compatible' ? (() => {
                      const nameEmpty = !(p.name || '').trim();
                      const errorId = `provider-name-error-${p.type}`;
                      return (
                        <div className="flex flex-col gap-[3px]">
                          <h3 className="sr-only">{customHeadingText}</h3>
                          <Input
                            value={p.name ?? ''}
                            onChange={(next) => updateProviderField('openai-compatible', 'name', next)}
                            placeholder={t('providers.customName.label')}
                            title={t('providers.customName.hint')}
                            aria-label={t('providers.customName.label')}
                            aria-invalid={nameEmpty || undefined}
                            aria-describedby={nameEmpty ? errorId : undefined}
                            aria-required="true"
                            style={{
                              width: 220, fontSize: 13.5, fontWeight: 600,
                              borderColor: nameEmpty ? 'color-mix(in srgb, var(--danger) 55%, transparent)' : undefined,
                            }}
                          />
                          {nameEmpty && (
                            <span id={errorId} className="text-xs text-danger">{t('providers.customName.required')}</span>
                          )}
                        </div>
                      );
                    })() : (
                      <h3 className={headingBaseClass}>{label}</h3>
                    )}
                  </span>
                );
                // Show the key input when: unconfigured, never tested, or user clicked Edit.
                // Otherwise the middle column shows the status pill and an Edit button appears.
                const ssoMindsHub = PLATFORM_UI && p.type === 'minds-cloud' && isSsoConnected;
                // Keep a stale failed provider in badge mode while its fresh test is
                // pending; otherwise the testing badge is replaced by the masked key.
                const showKeyInput = ssoMindsHub || !configured || st.settled === 'untested'
                  || (st.settled === 'fail' && !st.checking) || editingProviders.has(p.type);
                return (
                  <div key={p.type} className={`settings-provider-row py-4 items-start ${mobile
                    // Desktop: name | key/status | actions in a 3-col grid.
                    // Mobile: a compact left-aligned column — the grid stacked
                    // but kept the status pill + a 30px-wide button column
                    // right-aligned, floating them into a lot of dead space.
                    ? 'flex flex-col gap-2.5'
                    : 'grid grid-cols-[1fr_380px_auto] gap-6'}`}>
                    {/* Left: name + description */}
                    <div>
                      {titleNode}
                      {PROVIDER_TYPE_DESC[p.type] && !TOOLTIP_ONLY_DESC.has(p.type) && (PLATFORM_UI || p.type !== 'minds-cloud') && (
                        <div className="text-sm text-ink-3 mt-1.5 max-w-[380px] leading-[1.45]">
                          {t(PROVIDER_TYPE_DESC[p.type])}
                        </div>
                      )}
                    </div>

                    {/* Middle: status pill (tested) OR key input (editing / untested) */}
                    {showKeyInput ? (
                      <div className="grid gap-1.5">
                        {ssoMindsHub ? (
                          <div className={`flex items-center py-1 px-0 ${mobile ? 'justify-start' : 'justify-end'}`}>
                            {statusPill}
                          </div>
                        ) : (
                          <ApiKeyInput
                            value={p.apiKey ?? ''}
                            onChange={(v) => updateProviderField(p.type, 'apiKey', v)}
                            placeholder={
                              p.type === 'anthropic' ? 'sk-ant-••••••••' :
                                p.type === 'minds-cloud' ? 'mdb_••••••••' :
                                  p.type === 'gemini' ? 'AIza••••••••' :
                                    'sk-••••••••'
                            }
                            revealName={reveal}
                          />
                        )}
                        {p.type === 'openai-compatible' && (
                          <ClearableTextInput
                            value={p.baseUrl ?? ''}
                            onChange={(v) => updateProviderField('openai-compatible', 'baseUrl', v)}
                            placeholder="https://example.com/v1"
                            ariaLabel={t('providers.baseUrl')}
                          />
                        )}
                        {GET_KEY_URL[p.type] && !ssoMindsHub && (PLATFORM_UI || p.type !== 'minds-cloud') && (
                          <div className="text-sm text-ink-3">
                            {withLink(t('providers.getKey', { link: LINK_TOKEN }), (
                              <Tooltip content={t('providers.openInBrowser', { url: GET_KEY_URL[p.type].replace(/^https?:\/\//, '') })}>
                                <a
                                  href={getKeyHref(p.type)}
                                  target="_blank"
                                  rel="noreferrer noopener"
                                  className="btn-link"
                                >{GET_KEY_URL[p.type].replace(/^https?:\/\//, '')} →</a>
                              </Tooltip>
                            ))}
                          </div>
                        )}
                        {PLATFORM_UI && p.type === 'minds-cloud' && !isSsoConnected && (
                          <div className="text-sm text-ink-3">
                            {t('providers.noAccount')}{' '}
                            <Tooltip content={t('providers.signUpTooltip')}>
                              <a
                                href={mindsRegisterUrl(isElectron ? 'desktop' : 'web')}
                                target="_blank"
                                rel="noreferrer noopener"
                                className="btn-link"
                              >{t('providers.signUp')}</a>
                            </Tooltip>
                          </div>
                        )}
                        {status === 'fail' && friendlyError && (
                          <div className="text-sm text-danger flex items-start gap-1.5">
                            <span className="shrink-0 mt-px">{Ico.key ? Ico.key(12) : '!'}</span>
                            <span>{friendlyError}</span>
                          </div>
                        )}
                      </div>
                    ) : (
                      // Status pill replaces the key input after a test result
                      <div className={`flex items-center py-1 px-0 gap-2.5 ${mobile ? 'justify-start' : 'justify-end'}`}>
                        {status === 'fail' && friendlyError && (
                          <span className="text-sm text-danger">{friendlyError}</span>
                        )}
                        {statusPill}
                      </div>
                    )}

                    {/* Right (desktop) / inline row (mobile): trash + edit */}
                    <div className={`flex gap-1.5 ${mobile ? 'flex-row w-auto' : 'flex-col w-[30px]'}`}>
                      {!PROTECTED_PROVIDER_TYPES.has(p.type) && (
                        <Tooltip content={t('providers.remove')}>
                          <Button
                            variant="danger"
                            icon
                            size="sm"
                            onClick={() => removeProvider(p.type)}
                            aria-label={t('providers.remove')}
                          >{Ico.trash(14)}</Button>
                        </Tooltip>
                      )}
                      {!showKeyInput && (
                        <Tooltip content={t('providers.editKey')}>
                          <Button
                            icon
                            size="sm"
                            onClick={() => setEditingProviders((prev) => new Set([...prev, p.type]))}
                            aria-label={t('providers.editKey')}
                          >{Ico.edit(14)}</Button>
                        </Tooltip>
                      )}
                    </div>
                  </div>
                );
              })}
              <div className="relative pt-3.5 px-0 pb-1 min-h-[50px]">
                {/* Idle: + Add provider button. Fades + slides down when
              the picker opens. */}
                <Tooltip content={availableTypesForAdd.length === 0 ? t('providers.allConfigured') : t('providers.addAnother')}>
                  <Button
                    variant="subtle"
                    onClick={() => setAddPickerOpen(true)}
                    disabled={availableTypesForAdd.length === 0}
                    title={availableTypesForAdd.length === 0 ? t('providers.allConfigured') : undefined}
                    className="absolute top-3.5 left-0 inline-flex items-center gap-1.5 [transition:opacity_var(--dur-layout)_ease,transform_var(--dur-layout)_ease]"
                    style={{
                      opacity: addPickerOpen ? 0 : (availableTypesForAdd.length === 0 ? 0.45 : 1),
                      transform: addPickerOpen ? 'translateY(6px)' : 'translateY(0)',
                      pointerEvents: addPickerOpen ? 'none' : (availableTypesForAdd.length === 0 ? 'none' : 'auto'),
                      cursor: availableTypesForAdd.length === 0 ? 'not-allowed' : 'pointer',
                    }}
                  >{Ico.plus(14)} {t('providers.add')}</Button>
                </Tooltip>

                {/* Open: Choose Provider: <chip> <chip> · Cancel.
              Fades + slides up from below as it appears. */}
                <div
                  className="flex flex-wrap gap-1.5 items-center absolute top-3.5 left-0 right-0 [transition:opacity_var(--dur-layout)_ease,transform_var(--dur-layout)_ease]"
                  style={{
                    opacity: addPickerOpen ? 1 : 0,
                    transform: addPickerOpen ? 'translateY(0)' : 'translateY(-6px)',
                    pointerEvents: addPickerOpen ? 'auto' : 'none',
                  }}>
                  <strong className="text-sm text-ink mr-1">{t('providers.choose')}</strong>
                  {availableTypesForAdd.map((type) => (
                    <Tooltip key={type} content={t(PROVIDER_TYPE_DESC[type])}>
                      <Button
                        variant="subtle"
                        onClick={() => addProviderOfType(type)}
                        style={{ fontSize: 12.5, padding: '4px 10px', fontWeight: 400 }}
                      >{typeLabels[type] || type}</Button>
                    </Tooltip>
                  ))}
                  <Tooltip content={t('providers.hidePicker')}>
                    <Button
                      variant="subtle"
                      icon
                      size="sm"
                      onClick={() => setAddPickerOpen(false)}
                      aria-label={t('providers.closePicker')}
                      className="ml-1"
                    >{Ico.close(14)}</Button>
                  </Tooltip>
                </div>
              </div>
            </SettingsGroup>
          </div>}
          {PLATFORM_UI && <div className={anyProviderConfigured ? 'order-1' : 'order-none'}>
            <SettingsGroup title={t('agent.modelRouter')}>
              {orgReadOnly && <OrgReadOnlyNote />}
              {(() => {
                // The default-mode provider is the implicit fallback for
                // any role that hasn't been explicitly assigned an
                // override (keyed MindsHub, else first configured).
                const defaultProvider =
                  visibleProviders.find((p) => p.type === defaultModeProviderType) ||
                  visibleProviders[0];

                // Plain bold field label. Note: no dotted underline — that reads as
                // a "hover for a tooltip" affordance, and none is wired here.
                const fieldLabel = (text) => (
                  <span className="text-xs font-bold text-ink tracking-[0.02em]">{text}</span>
                );


                // For each role: render provider selector (when more than one can run) +
                // model field. When the user picks a new provider, auto-
                // fill the role with that provider's recommended default
                // for the role. Empty overrides fall back to the default
                // provider's recommended pair.
                const RoleRow = ({ role, label }) => {
                  // Resolve the effective provider for this role. The server may
                  // store a stale planning_provider (e.g. 'anthropic') that doesn't
                  // match any configured provider card. When that happens, fall back
                  // to defaultModeProviderType (which prefers the actually-configured
                  // provider — MindsHub if available, else first configured).
                  const rawType = roleProviderType(role) || (defaultProvider?.type || '');
                  const rawProvider = visibleProviders.find((p) => p.type === rawType);
                  const curType = (rawProvider && providerConfigured(rawProvider))
                    ? rawType
                    : defaultModeProviderType;
                  const providerWasRepointed = curType !== rawType;
                  // A provider with no key or URL can't run a role: the server resolves the
                  // role elsewhere and rejects the model (ENG-2396).
                  const selectableProviders = visibleProviders.filter(providerConfigured);
                  // Role slot in the per-provider default tuple
                  // [planning, coding, router]. Router falls back to the coding
                  // default when the backend hasn't sent a 3rd slot yet.
                  const roleIdx = role === 'planning' ? 0 : role === 'router' ? 2 : 1;
                  const fallbackPair = recommendedPair[curType] || ['', '', ''];
                  const fallbackModel = fallbackPair[roleIdx] || fallbackPair[1] || '';
                  const provider = visibleProviders.find((p) => p.type === curType);
                  // Every chat role may take a router model (MindsHub's `auto`).
                  const routerMeta = { routerModels: settings.routerModels, modelProviders: settings.modelProviders };
                  const roleModels = (type) => recommendedModels[type] || [];
                  const modelList = roleModels(curType);
                  // minds-cloud has no free-text mode (unlike a BYOK provider,
                  // where an unlisted id is just a user-typed custom model) —
                  // same condition resolveModelPickerValue uses for its
                  // "legacy — re-select a model" stale pin.
                  const allowOther = curType !== 'minds-cloud';
                  // See resolveRoleModel: substitutes the fallback not just
                  // when the PROVIDER field was stale, but also when the
                  // provider is already correct (e.g. after an SSO sign-in)
                  // yet the paired model still names a different provider's
                  // model — the case that used to surface as "legacy —
                  // re-select a model" for the user to fix by hand.
                  const curModel = resolveRoleModel(
                    providerWasRepointed, roleModelValue(role, fallbackModel), modelList, allowOther, fallbackModel,
                  );
                  /* Per-model availability (settings.modelEnabled, sourced from MindsHub
                   * /v1/models). A model the org's wallet can't currently pay for, or
                   * whose free allowance is spent, is listed here as false. Such a row
                   * renders disabled with a "Needs credits" tag, and the hint below
                   * says how to unlock it. An absent id counts as available (direct
                   * providers have no such flag at all). */
                  const modelEnabled = settings.modelEnabled || {};
                  const isLocked = (m) => isModelLocked(modelEnabled, m);
                  // The derived default is never a router: the server never falls back to one.
                  const fixedModels = withoutRouterModels(modelList, routerMeta);
                  const firstEnabledModel = fixedModels.find((m) => !isLocked(m)) || fixedModels[0] || '';
                  const st = deriveProviderStatus(curType, {
                    providerStatus: settings.providerStatus || {},
                    providerStatusDetails: settings.providerStatusDetails || {},
                    providerStatusReasons: settings.providerStatusReasons || {},
                    configured: !!(provider && providerConfigured(provider)),
                    isSsoConnected: PLATFORM_UI && isSsoConnected,
                    testInProgress: providerTestsAvailable && testing,
                    initialTestDone: initialProviderTestDone,
                  });
                  // A hosted organization's MindsHub always has its credential
                  // (minted per turn), including before sign-in state loads.
                  const providerUnconfigured = !!curType && st.unconfigured && !orgMode;
                  const providerFailed = st.failed;
                  // Which MindsHub refusal the last probe hit, from the
                  // sidecar's reason, or the legacy detail check when an older
                  // sidecar sends no reasons map (see mindsProbeNotice).
                  const probeNotice = providerFailed && !st.checking && curType === 'minds-cloud'
                    ? mindsProbeNotice({ reason: st.reason, detail: st.detail, balanceOff })
                    : null;
                  const providerUnusable = (providerUnconfigured || providerFailed) && !probeNotice && !st.checking;
                  const providerCheckingNotice = st.checking;
                  const providerWarnId = `agent-model-${role}-provider`;

                  // Reasoning effort — folded into the Model picker itself now
                  // (ENG-1940, ModelSelect's footer row), only for models that
                  // advertise effort levels (settings.modelEfforts, sourced from
                  // MindsHub /v1/models + the static direct-provider catalog).
                  // Router has no reasoning-effort knob — it's a single cheap
                  // gating call, not a reasoning role. `effortEntry`/`effortOptions`/
                  // `effortValue` still get derived here (ModelSelect needs
                  // `effortValue` as its `effort` prop, and `writeOverride` below
                  // still needs `effortKey` to drop a stale level on model change).
                  const effortKey = role === 'planning' ? 'planningReasoningEffort'
                    : role === 'coding' ? 'codingReasoningEffort'
                    : null;
                  const effortEntry = (settings.modelEfforts || {})[curModel];
                  const effortOptions = effortEntry?.efforts || [];
                  const savedEffort = effortKey ? settings[effortKey] : '';
                  const effortValue = effortOptions.includes(savedEffort)
                    ? savedEffort
                    : (effortEntry?.default || effortOptions[0] || '');

                  const writeOverride = (next) => {
                    const providerType = providerValueToType(next.providerType || curType) || 'minds-cloud';
                    const model = next.model || '';
                    const normalized = { providerType, model };
                    setLlmDirty(true);
                    setRoleDriver(role, providerType, model);
                    setSetting('modelOverrides', { ...overrides, [role]: normalized });
                    setSetting('modelMode', 'custom');
                    // Effort is model-specific — drop any stale level so we never
                    // send an effort the newly-selected model doesn't accept.
                    if (effortKey) setSetting(effortKey, '');
                  };

                  const probeNoticeNode = probeNotice ? (
                    <MindsProbeNotice notice={probeNotice} usage={hubUsage} isBillingOwner={isBillingOwner} providerTestsAvailable={providerTestsAvailable} />
                  ) : null;

                  const subtitle = role === 'planning'
                    ? t('agent.roles.planningSubtitle')
                    : role === 'coding'
                      ? t('agent.roles.codingSubtitle')
                      // The server says which model gates (ENG-1851); see routerRoleSubtitle.
                      : routerRoleSubtitle(settings.gate, {
                        rowProviderType: curType,
                        providerTypeLabels: settings.providerTypeLabels || {},
                      });

                  return (
                    <Section title={label} subtitle={subtitle} notice={probeNoticeNode}>
                      <div className="grid gap-1.5">
                        {selectableProviders.length > 1 && (
                          <label className="grid gap-1">
                            {fieldLabel(t('agent.providerLabel'))}
                            <Select
                              value={curType}
                              disabled={orgReadOnly}
                              onValueChange={(type) => {
                                if (orgReadOnly) return;
                                // Seed the first wallet-affordable candidate,
                                // not the raw pair value: writing a locked
                                // model on a provider switch converts the
                                // server's dynamic default into a hard pin
                                // that 402s (ENG-1632). This is the ONE place
                                // the client still derives a model — allowed
                                // because it's custom mode and the value lands
                                // visibly in the model field for the user to
                                // see and change before saving (ENG-1248's
                                // informed-consent lane). ENG-1650 (server
                                // exposes resolved per-role models) retires
                                // this derivation too.
                                const pair = recommendedPair[type] || ['', '', ''];
                                const candidates = [
                                  pair[roleIdx] || pair[1],
                                  ...roleModels(type),
                                ].filter((m) => m && !isRouterModel(m, routerMeta));
                                const newModel =
                                  candidates.find((m) => !isModelLocked(modelEnabled, m))
                                  || candidates[0] || '';
                                setModelInputMode((m) => ({ ...m, [role]: false }));
                                writeOverride({ providerType: type, model: newModel });
                              }}
                              invalid={providerUnusable}
                              aria-describedby={(providerUnusable || providerCheckingNotice) ? providerWarnId : undefined}
                              title={t('agent.providerHint', { role })}
                              options={selectableProviders.map((p) => ({ value: p.type, label: providerDisplayName(p) }))}
                            />
                          </label>
                        )}
                        {modelList.length > 0 ? (
                          (() => {
                            // allowOther is hoisted above (also feeds curModel's
                            // staleness check). See resolveModelPickerValue +
                            // buildModelOptions: keeps the Select's
                            // value matched to a rendered option so picking a model always fires
                            // a real change and Save writes it — a login-written `latest:` pin no
                            // longer wedges the control into a no-op "Saved" (ENG-739).
                            const { showStalePin, inputMode, selectValue } =
                              resolveModelPickerValue(curModel, modelList, allowOther, modelInputMode[role]);
                            // The trailing bag carries MindsHub's authoritative
                            // maker field (so the picker's sections stop being
                            // inferred from the alias) plus the family metadata
                            // that tags the moving aliases "latest".
                            const builtOptions = buildModelOptions(
                              curModel, modelList, allowOther, showStalePin, modelEnabled,
                              settings.modelLabels || {},
                              {
                                modelProviders: settings.modelProviders,
                                routerModels: settings.routerModels,
                                modelFamilies: settings.modelFamilies,
                                modelDisabledReasons: settings.modelDisabledReasons,
                                modelCoveredByTier: settings.modelCoveredByTier,
                              },
                            );
                            // A member can open the picker (effort stays editable) but not change the model.
                            const modelOptions = orgReadOnly
                              ? builtOptions.map((o) => ({ ...o, disabled: true }))
                              : builtOptions;
                            return (
                              <>
                              <label className="grid gap-1">
                                {fieldLabel(t('agent.modelLabel'))}
                                <ModelSelect
                                  value={selectValue || firstEnabledModel}
                                  onValueChange={(next) => {
                                    if (orgReadOnly) return;
                                    if (next === '__custom__') {
                                      setModelInputMode((m) => ({ ...m, [role]: true }));
                                      writeOverride({ providerType: curType, model: curModel || '' });
                                    } else {
                                      setModelInputMode((m) => ({ ...m, [role]: false }));
                                      writeOverride({ providerType: curType, model: next });
                                    }
                                  }}
                                  onOpenChange={(isOpen) => refreshModelsOnOpen(role, isOpen)}
                                  loading={modelRefreshing[role]}
                                  title={t('agent.modelHint', { role })}
                                  options={modelOptions}
                                  // Reasoning-effort footer (ENG-1940) — folded into
                                  // this same picker (see ModelSelect.jsx), replacing
                                  // the separate "Reasoning effort" <Select> that used
                                  // to sit below. Gated behind `effortKey` so Router
                                  // (which has none) never opts into the feature at
                                  // all — it never showed an effort control before
                                  // either, and passing `onEffortChange` through to a
                                  // null `effortKey` would be a `setSetting(null, …)`.
                                  modelEfforts={effortKey ? settings.modelEfforts : undefined}
                                  effort={effortValue}
                                  onEffortChange={(v) => { setLlmDirty(true); setSetting(effortKey, v); }}
                                />
                                {inputMode && allowOther && (
                                  <TextInput
                                    value={curModel}
                                    onChange={(v) => writeOverride({ providerType: curType, model: v })}
                                    disabled={orgReadOnly}
                                    placeholder={t('agent.customModelPlaceholder')}
                                    title={t('agent.customModelHint')}
                                  />
                                )}
                              </label>
                              {/* It covers only the CURRENT model: a locked row
                                  the user is merely looking at carries its own
                                  "Add credits" button, and a restricted row its
                                  own tooltip. Outside the <label> so it doesn't
                                  leak into the combobox's accessible name. */}
                              {!inputMode && !!curModel && isLocked(curModel) && (
                                <UnavailableModelHint
                                  label={displayModelLabel(curModel, settings.modelLabels || {})}
                                  restricted={isModelRestricted(modelEnabled, settings.modelDisabledReasons, curModel)}
                                  zdr={isModelZdrRestricted(modelEnabled, settings.modelDisabledReasons, curModel)}
                                  budgetReached={isModelBudgetReached(modelEnabled, settings.modelDisabledReasons, curModel)}
                                  windowLocked={(settings.modelDisabledReasons || {})[curModel] === WINDOW_ALLOWANCE_EXHAUSTED_REASON}
                                  tierLocked={isModelNotInTier(modelEnabled, settings.modelDisabledReasons, curModel)}
                                  isBillingOwner={isBillingOwner}
                                  asksAdmin={asksAdmin}
                                />
                              )}
                              {/* A saved pick the server can't run: say what runs instead. */}
                              {!inputMode && !!curModel && isLocked(curModel) && !!settings.resolvedModels?.[role]
                                && settings.resolvedModels[role] !== curModel && (
                                <p className="m-0 text-sm text-ink-3">
                                  {t('agent.runningInstead', { model: displayModelLabel(settings.resolvedModels[role], settings.modelLabels || {}) })}
                                </p>
                              )}
                            </>);
                          })()
                        ) : (
                          <label className="grid gap-1">
                            {fieldLabel(t('agent.modelLabel'))}
                            <TextInput
                              value={curModel}
                              onChange={(v) => writeOverride({ providerType: curType, model: v })}
                              disabled={orgReadOnly}
                              placeholder="model-id"
                              title={t('agent.modelIdHint')}
                            />
                          </label>
                        )}
                        {providerCheckingNotice && (
                          <div id={providerWarnId} aria-live="polite" className="text-sm text-ink-3 flex items-center gap-1.5">
                            <Spinner intervalMs={90} />
                            {t('agent.checking', { provider: providerDisplayName(provider) })}
                          </div>
                        )}
                        {providerUnusable && (
                          <div id={providerWarnId} className="text-sm text-warning">
                            {providerUnconfigured
                              ? (provider
                                ? t('agent.notConfigured', { provider: providerDisplayName(provider) })
                                : t('agent.unknownNotConfigured'))
                              : t(orgMode ? 'agent.failedHosted' : 'agent.failed', { provider: providerDisplayName(provider) })}
                          </div>
                        )}
                      </div>
                    </Section>
                  );
                };
                // The model Anton's generate_image tool runs on (ENG-4024).
                // MindsHub serves every image model, so there is no provider to
                // pick and no free-text id: just the catalog's `kind: "image"`
                // rows, which no chat row above ever lists.
                const ImageModelRow = () => {
                  const imageModels = Array.isArray(settings.imageModels) ? settings.imageModels : [];
                  const subtitle = t('agent.roles.imageSubtitle');
                  if (imageModels.length === 0) {
                    // With MindsHub connected and still no image models, the
                    // catalog has none to offer (or could not be read), and a
                    // row with nothing in it is noise. An org runs on its
                    // managed MindsHub, and has no LLM Providers section to
                    // point at, so the same holds there.
                    const minds = visibleProviders.find((p) => p.type === 'minds-cloud');
                    if (orgMode || (minds && providerConfigured(minds))) return null;
                    return (
                      <Section title={t('agent.roles.image')} subtitle={subtitle}>
                        <div className="text-sm text-ink-3">
                          {t('agent.imageModelNeedsMindsHub')}
                        </div>
                      </Section>
                    );
                  }
                  const modelEnabled = settings.modelEnabled || {};
                  const curModel = resolveImageModel(settings.imageModel, {
                    catalogDefault: settings.imageModelDefault,
                  });
                  // No free text here (allowOther false), so a saved id the
                  // catalog dropped shows as a stale pin to re-pick.
                  const { showStalePin, selectValue } = resolveModelPickerValue(curModel, imageModels, false);
                  const modelOptions = buildModelOptions(
                    curModel, imageModels, false, showStalePin, modelEnabled,
                    settings.modelLabels || {},
                    {
                      modelProviders: settings.modelProviders,
                      modelFamilies: settings.modelFamilies,
                      modelDisabledReasons: settings.modelDisabledReasons,
                      modelCoveredByTier: settings.modelCoveredByTier,
                    },
                  );
                  return (
                    <Section title={t('agent.roles.image')} subtitle={subtitle}>
                      <div className="grid gap-1.5">
                        <label className="grid gap-1">
                          {fieldLabel(t('agent.modelLabel'))}
                          <ModelSelect
                            value={selectValue}
                            onValueChange={(next) => setSetting('imageModel', next)}
                            onOpenChange={(isOpen) => refreshModelsOnOpen('image', isOpen)}
                            loading={modelRefreshing.image}
                            title={t('agent.imageModelHint')}
                            options={modelOptions}
                          />
                        </label>
                        {!!curModel && isModelLocked(modelEnabled, curModel) && (
                          <UnavailableModelHint
                            label={displayModelLabel(curModel, settings.modelLabels || {})}
                            restricted={isModelRestricted(modelEnabled, settings.modelDisabledReasons, curModel)}
                            zdr={isModelZdrRestricted(modelEnabled, settings.modelDisabledReasons, curModel)}
                            budgetReached={isModelBudgetReached(modelEnabled, settings.modelDisabledReasons, curModel)}
                            windowLocked={(settings.modelDisabledReasons || {})[curModel] === WINDOW_ALLOWANCE_EXHAUSTED_REASON}
                            tierLocked={isModelNotInTier(modelEnabled, settings.modelDisabledReasons, curModel)}
                            isBillingOwner={isBillingOwner}
                            asksAdmin={asksAdmin}
                          />
                        )}
                      </div>
                    </Section>
                  );
                };
                return (
                  <>
                    {RoleRow({ role: 'planning', label: t('agent.roles.planning') })}
                    {/* Hidden once the server routes with a decision model:
                        see showRouterRoleRow for when it stays. */}
                    {showRouterRoleRow(settings.routing, settings.gate)
                      && RoleRow({ role: 'router', label: t('agent.roles.router') })}
                    {RoleRow({ role: 'coding', label: t('agent.roles.coding') })}
                    {/* The main models stay in view; the rest wait under Show
                        more (ENG-6108). Zero data retention keeps generated
                        images, video and audio off, so their rows go, with
                        one line saying why. */}
                    <Collapsible
                      open={moreModels}
                      onOpenChange={setMoreModels}
                      title={moreModels ? t('agent.showLess') : t('agent.showMore')}
                    >
                    {jevZdrOff ? (
                      <p className="m-0 px-1 pb-2 text-sm text-ink-3" role="note">{t('agent.zdrGenerationOff')}</p>
                    ) : (<>
                    {ImageModelRow()}
                    {/* The model video generation runs on (ENG-6075).
                        Personal, as the image model is: an org member sets
                        their own. */}
                    <VideoModelSettings
                      settings={settings}
                      setSetting={setSetting}
                      orgMode={orgMode}
                      mindsConnected={mindsConnected}
                      orgReadOnly={orgReadOnly}
                      onOpenChange={(isOpen) => refreshModelsOnOpen('video', isOpen)}
                      loading={modelRefreshing.video}
                      lockedHint={(model) => {
                        const modelEnabled = settings.modelEnabled || {};
                        if (!model || !isModelLocked(modelEnabled, model)) return null;
                        return (
                          <UnavailableModelHint
                            label={displayModelLabel(model, settings.modelLabels || {})}
                            restricted={isModelRestricted(modelEnabled, settings.modelDisabledReasons, model)}
                            zdr={isModelZdrRestricted(modelEnabled, settings.modelDisabledReasons, model)}
                            budgetReached={isModelBudgetReached(modelEnabled, settings.modelDisabledReasons, model)}
                            windowLocked={(settings.modelDisabledReasons || {})[model] === WINDOW_ALLOWANCE_EXHAUSTED_REASON}
                            tierLocked={isModelNotInTier(modelEnabled, settings.modelDisabledReasons, model)}
                            isBillingOwner={isBillingOwner}
                            asksAdmin={asksAdmin}
                          />
                        );
                      }}
                    />
                    {/* Music and the default voice-over voice (ENG-6108). */}
                    <AudioSettings
                      settings={settings}
                      setSetting={setSetting}
                      orgReadOnly={orgReadOnly}
                      onOpenChange={(isOpen) => refreshModelsOnOpen('music', isOpen)}
                      loading={modelRefreshing.music}
                      lockedHint={(model) => {
                        const modelEnabled = settings.modelEnabled || {};
                        if (!model || !isModelLocked(modelEnabled, model)) return null;
                        return (
                          <UnavailableModelHint
                            label={displayModelLabel(model, settings.modelLabels || {})}
                            restricted={isModelRestricted(modelEnabled, settings.modelDisabledReasons, model)}
                            zdr={isModelZdrRestricted(modelEnabled, settings.modelDisabledReasons, model)}
                            budgetReached={isModelBudgetReached(modelEnabled, settings.modelDisabledReasons, model)}
                            windowLocked={(settings.modelDisabledReasons || {})[model] === WINDOW_ALLOWANCE_EXHAUSTED_REASON}
                            tierLocked={isModelNotInTier(modelEnabled, settings.modelDisabledReasons, model)}
                            isBillingOwner={isBillingOwner}
                            asksAdmin={asksAdmin}
                          />
                        );
                      }}
                    />
                    </>)}
                    {/* The decision model: Jev when signed in to MindsHub for
                        inference, else the organization's own endpoint, for
                        whoever may set it (routing.canSetDecisionModel). It
                        stays under zero data retention: an org's own
                        endpoint is still its to set. */}
                    <OrgReadOnly locked={orgReadOnly} note={false}>
                      <DecisionModelSettingsGroup
                        embedded
                        settings={settings}
                        setSetting={setSetting}
                        agentLabel={agentLabel || 'Anton'}
                        mindsConnected={mindsConnected}
                        readOnly={orgReadOnly}
                      />
                    </OrgReadOnly>
                    </Collapsible>
                  </>
                );
              })()}
            </SettingsGroup>
          </div>}
          {/* Without the Model router card, the decision model is a group of its own. */}
          {!PLATFORM_UI && (
            <div className="order-3">
              <DecisionModelSettingsGroup settings={settings} setSetting={setSetting} agentLabel={agentLabel || 'Anton'} />
            </div>
          )}
        </div>

        {/* Where the agent searches the web off MindsHub; on MindsHub it is
            included. Only on a server that has the settings and can apply
            them (webSearchSettingsShown). */}
        {webSearchSettingsShown(settings) && (
          <OrgReadOnly locked={orgReadOnly} note={false}>
            <WebSearchSettingsGroup
              settings={settings}
              setSetting={setSetting}
              agentLabel={agentLabel || 'Anton'}
              mindsConnected={mindsConnected}
              readOnly={orgReadOnly}
              urlError={webSearchUrlError}
            />
          </OrgReadOnly>
        )}

        <SettingsGroup title={t('memory.title')}>
          {/* Saved as soon as it changes, as Standards and learning saves the
              same setting, so the two never show an unsaved pick as saved. */}
          <Section title={t('memory.mode.title')} subtitle={t(factoryAvailable ? 'memory.mode.factorySubtitle' : 'memory.mode.subtitle', { agent: agentLabel || 'Anton' })}>
            <div className="flex items-center">
              <ToggleGroup
                value={memoryMode}
                onValueChange={(v) => autoSaveSetting('memoryMode', v)}
                aria-label={t('memory.mode.ariaLabel')}
                options={[
                  { value: 'autopilot', disabled: !canEnableMemory, label: t('memory.mode.autopilot'), title: t(memoryModeHints.autopilot, { agent: agentLabel || 'Anton' }) },
                  { value: 'copilot', disabled: !canEnableMemory, label: t('memory.mode.copilot'), title: t(memoryModeHints.copilot, { agent: agentLabel || 'Anton' }) },
                  { value: 'off', label: t('memory.mode.off'), title: t(memoryModeHints.off) },
                ]}
              />
              <AutoSaveTag settingKey="memoryMode" />
            </div>
          </Section>
          <Section title={t('memory.episodic.title')} subtitle={t('memory.episodic.subtitle')}>
            <Switch
              checked={settings.episodicMemory ?? true}
              onCheckedChange={(v) => setSetting('episodicMemory', v)}
              aria-label={t('memory.episodic.title')}
            />
          </Section>
          <Section title={t('memory.dashboards.title')} subtitle={t('memory.dashboards.subtitle')}>
            <Switch
              checked={settings.proactiveDashboards ?? false}
              onCheckedChange={(v) => setSetting('proactiveDashboards', v)}
              aria-label={t('memory.dashboards.title')}
            />
          </Section>
          <Section title={t('memory.actFirst.title')} subtitle={t('memory.actFirst.subtitle')}>
            <Switch
              checked={settings.actFirst ?? true}
              onCheckedChange={(v) => setSetting('actFirst', v)}
              aria-label={t('memory.actFirst.title')}
            />
          </Section>
          <Section title={t('memory.inlineVisuals.title')} subtitle={t('memory.inlineVisuals.subtitle')}>
            <Switch
              checked={settings.inlineVisuals ?? true}
              onCheckedChange={(v) => setSetting('inlineVisuals', v)}
              aria-label={t('memory.inlineVisuals.title')}
            />
          </Section>
          {/* ENG-5349: on in Cowork, off in standalone anton. */}
          <Section title={t('memory.proactiveMode.title')} subtitle={t('memory.proactiveMode.subtitle')}>
            <Switch
              checked={settings.proactiveMode ?? true}
              onCheckedChange={(v) => setSetting('proactiveMode', v)}
              aria-label={t('memory.proactiveMode.title')}
            />
          </Section>
        </SettingsGroup>

        <BrowserSettingsSection settings={settings} setSetting={setSetting} agentLabel={agentLabel || 'Anton'} signedInToMindsHub={PLATFORM_UI && isSsoConnected} />

        {/* "Talk to your Mac": only on a macOS shell that ships the helper. Its
            disclosure names the provider the planning role runs on. */}
        {!host.supportsComputerControl && host.computerHelperMissing && <ComputerHelperNotBuilt />}
        {host.supportsComputerControl && (
          <ComputerSettingsSection
            settings={settings}
            setSetting={setSetting}
            agentLabel={agentLabel || 'Anton'}
            zdr={jevZdrOff}
            zdrUnknown={zdrStateUnknown}
            providerName={(() => {
              const type = providerValueToType(settings.planningProvider) || 'minds-cloud';
              const card = providers.find((p) => p.type === type);
              return card ? providerDisplayName(card) : (typeLabels[type] || type);
            })()}
          />
        )}

        {/* Voice calls run on MindsHub: only when it is the LLM provider. */}
        {llmViaMindsHub(settings) && <VoiceSettingsSection agentLabel={agentLabel || 'Anton'} zdr={jevZdrOff} zdrUnknown={zdrStateUnknown} floating={isElectron} />}

        {(hasBudgetSettings || jevSwitchShown || jevClassify.shown) && (
          <SettingsGroup title={t('advanced.title')} collapsible defaultCollapsed>
            {hasBudgetSettings && <OrgReadOnly locked={orgReadOnly}>
            {hasLimitsSwitch && (
              <Section
                title={t('advanced.limits.title')}
                subtitle={limitsOn
                  ? t('advanced.limits.subtitleOn', { agent: agentLabel || 'Anton' })
                  : t('advanced.limits.subtitleOff', { agent: agentLabel || 'Anton' })}
              >
                <Switch
                  checked={limitsOn}
                  disabled={orgReadOnly}
                  onCheckedChange={(v) => setSetting('limitsEnabled', v)}
                  aria-label={t('advanced.limits.title')}
                />
              </Section>
            )}
            <Section
              title={t('advanced.maxSteps.title')}
              subtitle={t('advanced.maxSteps.subtitle', { agent: agentLabel || 'Anton' })}
            >
              <BudgetNumberField
                settingKey="maxToolRounds"
                lockedValue={safetyLimit('maxToolRounds')}
                value={settings.maxToolRounds}
                savedValue={lastSavedSettings?.maxToolRounds}
                spec={budgetSpec('maxToolRounds', settings.budgetDefaults)}
                label={t('advanced.maxSteps.title')}
                setSetting={setSetting}
                readOnly={orgReadOnly}
              />
            </Section>
            <Section
              title={t('advanced.maxContinuations.title')}
              subtitle={t('advanced.maxContinuations.subtitle', { agent: agentLabel || 'Anton' })}
            >
              <BudgetNumberField
                settingKey="maxContinuations"
                lockedValue={safetyLimit('maxContinuations')}
                value={settings.maxContinuations}
                savedValue={lastSavedSettings?.maxContinuations}
                spec={budgetSpec('maxContinuations', settings.budgetDefaults)}
                label={t('advanced.maxContinuations.title')}
                setSetting={setSetting}
                readOnly={orgReadOnly}
              />
            </Section>
            {/* Gated on its OWN key, not folded into `hasBudgetSettings`.
                This setting reaches the server one release after the other two,
                so requiring it in that gate would hide the whole group — and
                the two working fields with it — on every server that predates
                it. The renderer ships OTA and leads the installed server. */}
            {'maxTurnTokens' in settings && (
              <Section
                title={t('advanced.maxTokens.title')}
                subtitle={t('advanced.maxTokens.subtitle', { agent: agentLabel || 'Anton' })}
              >
                <BudgetNumberField
                  settingKey="maxTurnTokens"
                  lockedValue={safetyLimit('maxTurnTokens')}
                  value={settings.maxTurnTokens}
                  savedValue={lastSavedSettings?.maxTurnTokens}
                  spec={budgetSpec('maxTurnTokens', settings.budgetDefaults)}
                  label={t('advanced.maxTokens.title')}
                  setSetting={setSetting}
                  unlimitedLabel={t('advanced.maxTokens.noLimit')}
                  readOnly={orgReadOnly}
                />
              </Section>
            )}
            </OrgReadOnly>}
            {/* An org-level setting, like the budgets: who may change it is
                the server's call. Its own condition, so a server without the
                budget rows still shows it. */}
            {jevSwitchShown && (
              <OrgReadOnly locked={orgReadOnly} note={!hasBudgetSettings}><Section
                title={t('advanced.jev.title')}
                subtitle={zdrStateUnknown
                  ? t('zdrUnknownSubtitle')
                  : jevZdrOff
                    ? t('advanced.jev.zdrSubtitle', { agent: agentLabel || 'Anton' })
                    : t('advanced.jev.subtitle', { agent: agentLabel || 'Anton' })}
              >
                <Switch
                  checked={jevZdrOff ? false : (settings.jevDecisionsEnabled ?? true)}
                  disabled={jevZdrOff || orgReadOnly}
                  onCheckedChange={(v) => setSetting('jevDecisionsEnabled', v)}
                  aria-label={t('advanced.jev.title')}
                />
              </Section></OrgReadOnly>
            )}
            {jevClassify.shown && (
              <OrgReadOnly locked={orgReadOnly} note={false}><Section
                title={t('advanced.jevClassify.title')}
                subtitle={jevClassify.zdr
                  ? t(zdrStateUnknown ? 'zdrUnknownSubtitle' : 'advanced.jevClassify.zdrUnavailable')
                  : jevClassify.available
                    ? t('advanced.jevClassify.subtitle', { agent: agentLabel || 'Anton' })
                    : t('advanced.jevClassify.unavailable')}
              >
                <Switch
                  checked={jevClassify.checked}
                  disabled={!jevClassify.available || orgReadOnly}
                  onCheckedChange={(v) => setSetting('jevClassifyEnabled', v)}
                  aria-label={t('advanced.jevClassify.title')}
                />
              </Section></OrgReadOnly>
            )}
          </SettingsGroup>
        )}
      </SettingsSectionPanel>
    );
  };

  // Appearance auto-save — every control on this page persists on its own,
  // debounced for text/color inputs so typing doesn't fire a write per
  // keystroke. Per-key status (saving/saved/error) gives the user direct
  // feedback instead of relying on the page-wide Save button, which these
  // fields no longer participate in — there's no Save button on this page
  // at all (see AutoSaveTag and renderAppearanceSection).
  const [autoSaveStatus, setAutoSaveStatus] = useState({});
  const autoSaveTimersRef = useRef({});
  const pendingAutoSavesRef = useRef({});
  const autoSaveFadeTimersRef = useRef({});
  const autoSaveRemoveTimersRef = useRef({});

  const AUTO_SAVE_HOLD_MS = 1400; // how long "Saved" stays at full opacity
  const AUTO_SAVE_FADE_MS = 500;  // opacity transition duration (matches the inline style below)

  const autoSaveSetting = (key, value, { debounceMs = 0 } = {}) => {
    if (!mountedRef.current) return;
    const submitted = setSetting(key, value, { autoSave: true });
    onAppearancePreview?.(key, value);
    clearTimeout(autoSaveTimersRef.current[key]);
    delete pendingAutoSavesRef.current[key];
    clearTimeout(autoSaveFadeTimersRef.current[key]);
    clearTimeout(autoSaveRemoveTimersRef.current[key]);

    const commit = async () => {
      delete pendingAutoSavesRef.current[key];
      if (mountedRef.current) {
        setAutoSaveStatus((prev) => ({ ...prev, [key]: { state: 'saving', fading: false } }));
      }
      try {
        const result = await onSave({ [key]: value });
        if (keysTaken(result, [key]).length) trackChangeOnce(viewedSection, key);
        if (!mountedRef.current) return;
        const cleared = draft.acknowledge({ [key]: submitted });
        if (!cleared.includes(key)) return;
        onAppearancePreview?.(key, undefined);
        setAutoSaveStatus((prev) => ({ ...prev, [key]: { state: 'saved', fading: false } }));
        // Hold at full opacity, then fade out, then unmount — a plain status
        // message, not a button, and it disappears on its own.
        autoSaveFadeTimersRef.current[key] = setTimeout(() => {
          setAutoSaveStatus((prev) => (
            prev[key]?.state === 'saved' ? { ...prev, [key]: { state: 'saved', fading: true } } : prev
          ));
          autoSaveRemoveTimersRef.current[key] = setTimeout(() => {
            setAutoSaveStatus((prev) => {
              const { [key]: _drop, ...rest } = prev;
              return rest;
            });
          }, AUTO_SAVE_FADE_MS);
        }, AUTO_SAVE_HOLD_MS);
      } catch (err) {
        if (!mountedRef.current || !draft.isCurrent(key, submitted)) return;
        // Errors don't auto-fade — they stay until the next attempt so a
        // failed save can't go unnoticed.
        setAutoSaveStatus((prev) => ({ ...prev, [key]: { state: 'error', fading: false } }));
        diagnostic("renderer.cowork.views.settings.SettingsView", "WARNING", "auto_save_failed_for", `Auto-save failed for ${key}:`, err);
      }
    };

    if (debounceMs > 0) {
      pendingAutoSavesRef.current[key] = commit;
      autoSaveTimersRef.current[key] = setTimeout(commit, debounceMs);
    } else {
      commit();
    }
  };

  const endAppearancePreview = useEffectEvent(() => onAppearancePreview?.(null));
  useEffect(() => () => {
    endAppearancePreview();
    Object.values(autoSaveTimersRef.current).forEach(clearTimeout);
    // Appearance promises automatic persistence, including when closed mid-debounce.
    Object.values(pendingAutoSavesRef.current).forEach((commit) => { commit(); });
    Object.values(autoSaveFadeTimersRef.current).forEach(clearTimeout);
    Object.values(autoSaveRemoveTimersRef.current).forEach(clearTimeout);
  }, []);

  function AutoSaveTag({ settingKey }) {
    const status = autoSaveStatus[settingKey];
    if (!status) return null;
    const fadeStyle = {
      opacity: status.fading ? 0 : 1,
      transition: `opacity ${AUTO_SAVE_FADE_MS}ms ease`,
    };
    if (status.state === 'saving') {
      return <span style={fadeStyle} className="text-sm text-ink-4 ml-2">{t('autoSave.saving')}</span>;
    }
    if (status.state === 'error') {
      return <span style={fadeStyle} className="text-sm text-danger ml-2">{t('autoSave.failed')}</span>;
    }
    return (
      <span style={fadeStyle} className="text-sm text-[var(--ok)] ml-2 inline-flex items-center gap-1">
        {Ico.check(12)} {t('autoSave.saved')}
      </span>
    );
  }

  // Sidebar logo upload — read as a data URI and save as the synced
  // `navLogo` setting (same pipeline as every other setting, e.g. greeting).
  // Capped well under a reasonable size for a settings-table text column.
  const logoInputRef = useRef(null);
  const MAX_LOGO_BYTES = 300 * 1024;
  const [logoError, setLogoError] = useState(null);
  const handleLogoUpload = (file) => {
    if (!file) return;
    if (file.size > MAX_LOGO_BYTES) {
      setLogoError(t('appearance.sidebarLogo.tooLarge'));
      return;
    }
    setLogoError(null);
    const reader = new FileReader();
    reader.onload = () => autoSaveSetting('navLogo', reader.result);
    reader.readAsDataURL(file);
  };

  const faviconInputRef = useRef(null);
  const faviconReadRef = useRef(null);
  const [faviconError, setFaviconError] = useState(null);
  useEffect(() => () => faviconReadRef.current?.abort(), []);
  const handleFaviconUpload = (file) => {
    if (!file) return;
    faviconReadRef.current?.abort();
    faviconReadRef.current = null;
    const mime = file.type || FAVICON_EXTENSION_TYPES[file.name.split('.').pop().toLowerCase()];
    if (!FAVICON_MIME_TYPES.includes(mime)) {
      setFaviconError(t('appearance.favicon.wrongType'));
      return;
    }
    if (file.size >= 100 * 1024) {
      setFaviconError(t('appearance.favicon.tooLarge'));
      return;
    }
    setFaviconError(null);
    const reader = new FileReader();
    faviconReadRef.current = reader;
    reader.onload = () => {
      if (faviconReadRef.current !== reader) return;
      if (typeof reader.result !== 'string') {
        setFaviconError(t('appearance.favicon.unreadable'));
        return;
      }
      autoSaveSetting('favicon', reader.result);
    };
    reader.onerror = () => {
      if (faviconReadRef.current === reader) setFaviconError(t('appearance.favicon.unreadable'));
    };
    try {
      reader.readAsDataURL(file.type ? file : file.slice(0, file.size, mime));
    } catch {
      setFaviconError(t('appearance.favicon.unreadable'));
    }
  };

  const renderCodingAgentSection = () => (
    <CodingAgentSettingsSection
      settings={settings}
      setSetting={setSetting}
      footer={renderSaveFooter()}
      available={codeModeAccess.available}
      enabled={codeModeAccess.enabled}
      onEnabledChange={codeModeAccess.setEnabled}
      onModelMenuOpenChange={(isOpen) => refreshModelsOnOpen('codingAgent', isOpen)}
      modelRefreshing={modelRefreshing.codingAgent}
    />
  );

  const renderComputersSection = () => <ComputersSettingsSection />;

  const renderFactoryWorkSection = () => (
    <SettingsSectionPanel>
      <FactoryWorkPane key={factoryAccountKey} models={factoryModels} modelMeta={factoryModelMeta} />
    </SettingsSectionPanel>
  );

  const renderFactoryKindsSection = () => (
    <SettingsSectionPanel>
      <FactoryKindsPane key={JSON.stringify([factoryAccountKey, factoryKindsEntry?.projectId, factoryKindsEntry?.focusKind, factoryKindsEntry?.focusPart])}
        projects={factoryProjects.filter(project => project.id && canRunProject(project))
          .map(project => ({ id: project.id, name: projectLabel(project), slug: project.name }))}
        initialProjectId={factoryKindsEntry?.projectId} initialFocusKind={factoryKindsEntry?.focusKind}
        initialFocusPart={factoryKindsEntry?.focusPart}
        models={factoryModels} modelMeta={factoryModelMeta} />
    </SettingsSectionPanel>
  );

  /* Factory → Projects: the user's Cowork projects, each opening its page. */
  const renderFactoryProjectsSection = () => (
    <SettingsSectionPanel>
      <FactoryProjectsPane projects={factoryProjects} onOpenProject={(project) => onOpenFactoryProject?.(project)} />
    </SettingsSectionPanel>
  );

  const renderNotificationSection = () => (
    <SettingsSectionPanel><NotificationSettings accountKey={factoryAccountKey} /></SettingsSectionPanel>
  );

  const renderFactoryTerminalSection = () => (
    <SettingsSectionPanel><TerminalSettingsPane /></SettingsSectionPanel>
  );

  /* Factory → Records: Delete all, and the organizations whose stores still
     hold records. */
  const renderFactoryRecordsSection = () => (
    <SettingsSectionPanel>
      <FactoryRecordsSettings accountUser={accountUser} accountKey={factoryAccountKey} />
    </SettingsSectionPanel>
  );

  const renderFactoryHealthSection = () => (
    <SettingsSectionPanel>
      <FactoryHealthPane connected={serverOnline} projectName={id => factoryProjects.find(project => project.id === id)?.name} />
    </SettingsSectionPanel>
  );

  /* Factory → Standards and learning: the user's standards with their open
     "changed outside Cowork" cards, Memory mode (the Agent section's setting,
     saved as soon as it changes in either place), and Claude Code's memory
     folder. */
  const renderFactoryStandardsSection = () => (
    <SettingsSectionPanel>
      <FactoryStandardsPane key={factoryAccountKey} memoryMode={memoryMode} hints={memoryModeHints}
        canEnableMemory={canEnableMemory} onMemoryModeChange={(mode) => autoSaveSetting('memoryMode', mode)}
        memoryStatus={<AutoSaveTag settingKey="memoryMode" />} inbox={factoryInbox} />
    </SettingsSectionPanel>
  );

  // Settings → Appearance: Your style, then Display.
  //   Your style — the person's own style, theme and greeting, over the org's
  //     look. In a hosted org it shows only when they may choose (member
  //     choice on, or they are an admin). Outside hosted MindsHub it also
  //     holds their sidebar title, color, logo and tab icon; hosted MindsHub
  //     has none of those, since the org's are the ones shown.
  //   Display — personal display preferences, for everyone.
  // The org's own branding is its own page, Settings → Branding, for admins.
  //
  // No Save footer: every control here auto-saves itself (see
  // autoSaveSetting/AutoSaveTag). `autoSaved` surfaces a quiet "saves
  // automatically" note on mobile.
  const org = orgBranding?.enabled ? orgBranding : null;
  // With member choice off, nobody (admins included) has personal style
  // controls: the section says so, and points admins to Branding.
  // With member choice off, only the fields the org set are locked: each shows
  // a note instead of its controls, and the rest stay the member's to choose.
  // When every field is the org's, one message replaces them all.
  const personalStyleOff = Boolean(org && !org.appearance.membersCanChoose
    && (orgLocks.style || SKIN_LOCKED) && orgLocks.theme && orgLocks.greeting);
  // A field the org set shows nothing; one line under the open controls says why.
  const orgSetsNote = () => null;
  const someLockedByOrg = Boolean(org && !org.appearance.membersCanChoose
    && (orgLocks.style || orgLocks.theme || orgLocks.greeting));
  const changeInBranding = org?.canEdit && onSectionChange ? (
    <>
      {' '}
      <Button variant="link" onClick={() => onSectionChange('branding')}>
        {t('appearance.yourStyle.changeInBranding')}
      </Button>
    </>
  ) : null;
  // A deep link's part of Appearance, scrolled to once the page is showing.
  const appearanceShowing = shownSection === 'appearance';
  useEffect(() => {
    const id = appearanceAnchor && APPEARANCE_ANCHORS[appearanceAnchor];
    if (!id || !appearanceShowing) return;
    const target = document.getElementById(id);
    if (target) {
      target.scrollIntoView?.({ block: 'start' });
      onAppearanceAnchorShown?.();
    }
  }, [appearanceAnchor, appearanceShowing, onAppearanceAnchorShown]);
  const renderAppearanceSection = () => (
    <SettingsSectionPanel autoSaved>
      <div id={APPEARANCE_ANCHORS.style} className="scroll-mt-2">
        <SettingsGroup
          title={org ? t('appearance.yourStyle.title') : t('appearance.style.title')}
          description={org && !personalStyleOff ? t('appearance.yourStyle.description') : null}
        >
        {personalStyleOff ? (
          <div className="py-3 text-sm text-ink-2" data-testid="personal-style-off">
            {t('appearance.yourStyle.off')}
            {changeInBranding}
          </div>
        ) : (
        <>
        {orgLocks.style ? orgSetsNote() : (
        <>
        {SKIN_LOCKED ? (
          <Section title={t('appearance.style.title')} subtitle={t('appearance.style.lockedSubtitle')}>
            <span className="text-sm text-ink-2">{skinLabel(DEFAULT_SKIN)}</span>
          </Section>
        ) : (
          <Section title={t('appearance.style.title')} subtitle={orgLocks.style ? t('appearance.setByOrg') : t('appearance.style.subtitle')}>
            <ToggleGroup
              value={normalizeSkin(skin)}
              onValueChange={(v) => { trackAppearanceChange('skin'); onSkinChange?.(v); }}
              disabled={orgLocks.style}
              aria-label={t('appearance.style.ariaLabel')}
              options={SKINS.map((s) => {
                // A deployment brand's own skin keeps its brand name.
                const label = t(`appearance.skins.${s.id}.label`, { defaultValue: s.label });
                return {
                  value: s.id,
                  label: s.icon && Ico[s.icon]
                    ? (<span className="inline-flex items-center gap-1.5">{Ico[s.icon](14)} {label}</span>)
                    : label,
                  'aria-label': t('appearance.style.optionAriaLabel', { name: label }),
                  title: t(`appearance.skins.${s.id}.title`, { defaultValue: s.title }),
                };
              })}
            />
          </Section>
        )}
        </>
        )}
        {orgLocks.theme ? orgSetsNote() : (
        <Section title={t('appearance.theme.title')} subtitle={orgLocks.theme ? t('appearance.setByOrg') : t('appearance.theme.subtitle')}>
          <ToggleGroup
            value={theme || 'dark'}
            onValueChange={(v) => { trackAppearanceChange('theme'); onThemeChange?.(v); }}
            disabled={orgLocks.theme}
            aria-label={t('appearance.theme.ariaLabel')}
            options={[
              {
                value: 'light',
                label: (<span className="inline-flex items-center gap-1.5">{Ico.sun(14)} {t('appearance.theme.light')}</span>),
                'aria-label': t('appearance.theme.lightAriaLabel'),
                title: t('appearance.theme.lightHint'),
              },
              {
                value: 'dark',
                label: (<span className="inline-flex items-center gap-1.5">{Ico.moon(14)} {t('appearance.theme.dark')}</span>),
                'aria-label': t('appearance.theme.darkAriaLabel'),
                title: t('appearance.theme.darkHint'),
              },
            ]}
          />
        </Section>
        )}
        {!orgLocks.style && normalizeSkin(skin) === 'custom' && customTheme && (
          <>
            <Section title={t('appearance.accent.title')} subtitle={t('appearance.accent.subtitle')}>
              <input
                type="color"
                value={customTheme.accent}
                onChange={(e) => changeCustomTheme({ ...customTheme, accent: e.target.value })}
                disabled={orgLocks.style}
                aria-label={t('appearance.accent.ariaLabel')}
                className={COLOR_SWATCH_INPUT}
              />
            </Section>
            <Section title={t('appearance.background.lightTitle')} subtitle={t('appearance.background.lightSubtitle')}>
              <div className="flex items-center gap-3">
                <input
                  type="color"
                  value={customTheme.bgLight || stockBackground('light')}
                  onChange={(e) => changeCustomTheme({ ...customTheme, bgLight: e.target.value })}
                  disabled={orgLocks.style || customTheme.bgLight === null}
                  aria-label={t('appearance.background.lightAriaLabel')}
                  className={COLOR_SWATCH_INPUT}
                  style={{ opacity: customTheme.bgLight === null ? 0.45 : 1 }}
                />
                <label className="inline-flex items-center gap-2 text-sm text-ink-3 cursor-pointer">
                  <Checkbox
                    checked={customTheme.bgLight === null}
                    onCheckedChange={(v) => changeCustomTheme({ ...customTheme, bgLight: v ? null : stockBackground('light') })}
                    disabled={orgLocks.style}
                    aria-label={t('appearance.background.lightDefaultAriaLabel')}
                  />
                  {t('appearance.background.default')}
                </label>
              </div>
            </Section>
            <Section title={t('appearance.background.darkTitle')} subtitle={t('appearance.background.darkSubtitle')}>
              <div className="flex items-center gap-3">
                <input
                  type="color"
                  value={customTheme.bgDark || stockBackground('dark')}
                  onChange={(e) => changeCustomTheme({ ...customTheme, bgDark: e.target.value })}
                  disabled={orgLocks.style || customTheme.bgDark === null}
                  aria-label={t('appearance.background.darkAriaLabel')}
                  className={COLOR_SWATCH_INPUT}
                  style={{ opacity: customTheme.bgDark === null ? 0.45 : 1 }}
                />
                <label className="inline-flex items-center gap-2 text-sm text-ink-3 cursor-pointer">
                  <Checkbox
                    checked={customTheme.bgDark === null}
                    onCheckedChange={(v) => changeCustomTheme({ ...customTheme, bgDark: v ? null : stockBackground('dark') })}
                    disabled={orgLocks.style}
                    aria-label={t('appearance.background.darkDefaultAriaLabel')}
                  />
                  {t('appearance.background.default')}
                </label>
              </div>
            </Section>
            <Section title={t('appearance.corners.title')} subtitle={t('appearance.corners.subtitle')}>
              <ToggleGroup
                value={String(customTheme.radius)}
                onValueChange={(v) => changeCustomTheme({ ...customTheme, radius: Number(v) })}
                disabled={orgLocks.style}
                aria-label={t('appearance.corners.ariaLabel')}
                options={[
                  { value: '0', label: t('appearance.corners.square'), 'aria-label': t('appearance.corners.squareAriaLabel'), title: t('appearance.corners.squareHint') },
                  { value: '6', label: t('appearance.corners.soft'), 'aria-label': t('appearance.corners.softAriaLabel'), title: t('appearance.corners.softHint') },
                  { value: '12', label: t('appearance.corners.round'), 'aria-label': t('appearance.corners.roundAriaLabel'), title: t('appearance.corners.roundHint') },
                ]}
              />
            </Section>
            <Section title={t('appearance.typeface.title')} subtitle={t('appearance.typeface.subtitle')}>
              <ToggleGroup
                value={customTheme.font}
                onValueChange={(v) => changeCustomTheme({ ...customTheme, font: v })}
                disabled={orgLocks.style}
                aria-label={t('appearance.typeface.ariaLabel')}
                options={[
                  { value: 'standard', label: t('appearance.typeface.standard'), 'aria-label': t('appearance.typeface.standardAriaLabel'), title: t('appearance.typeface.standardHint') },
                  { value: 'mono', label: t('appearance.typeface.mono'), 'aria-label': t('appearance.typeface.monoAriaLabel'), title: t('appearance.typeface.monoHint') },
                ]}
              />
            </Section>
            <Section title={t('appearance.scanlines.title')} subtitle={t('appearance.scanlines.subtitle')}>
              <Switch
                checked={customTheme.scanlines}
                onCheckedChange={(v) => changeCustomTheme({ ...customTheme, scanlines: v })}
                disabled={orgLocks.style}
                aria-label={t('appearance.scanlines.ariaLabel')}
              />
            </Section>
          </>
        )}
        {orgLocks.greeting ? orgSetsNote() : (
        <Section title={t('appearance.greeting.title')} subtitle={orgLocks.greeting ? t('appearance.setByOrg') : t('appearance.greeting.subtitle')}>
          <div className="flex items-center gap-1">
            <div className="flex-1">
              <TextInput
                value={orgLocks.greeting ? look.greeting : ownGreeting(settings.greeting)}
                onChange={(v) => autoSaveSetting('greeting', v, { debounceMs: 600 })}
                placeholder={t('shell:home.greetingFallback')}
                disabled={orgLocks.greeting}
                title={t('appearance.greeting.hint')}
                ariaLabel={t('appearance.greeting.ariaLabel')}
              />
            </div>
            <AutoSaveTag settingKey="greeting" />
          </div>
        </Section>
        )}
          {someLockedByOrg && (
            <div className="py-3 text-sm text-ink-2" data-testid="org-sets-rest">
              {t('appearance.yourStyle.orgSetsRest')}
              {changeInBranding}
            </div>
          )}
          {/* Hosted MindsHub has no per-person sidebar title, logo or tab icon. */}
          {!hostedMindsHub && (
            <>
        <Section title={t('appearance.sidebarTitle.title')} subtitle={t('appearance.sidebarTitle.subtitle', { product: productName(STOCK_WORDMARK) })}>
          <div className="flex items-center gap-1">
            <div className="flex-1">
              <TextInput
                value={settings.navTitle || ''}
                onChange={(v) => autoSaveSetting('navTitle', v, { debounceMs: 600 })}
                placeholder={productName(STOCK_WORDMARK)}
                title={t('appearance.sidebarTitle.hint', { product: productName(STOCK_WORDMARK) })}
                ariaLabel={t('appearance.sidebarTitle.ariaLabel')}
              />
            </div>
            <AutoSaveTag settingKey="navTitle" />
          </div>
        </Section>
        <Section title={t('appearance.sidebarTitleColor.title')} subtitle={t('appearance.sidebarTitleColor.subtitle')}>
          <div className="flex items-center gap-3">
            <input
              type="color"
              value={settings.navTitleColor || '#e8e8ec'}
              onChange={(e) => autoSaveSetting('navTitleColor', e.target.value, { debounceMs: 400 })}
              disabled={!settings.navTitleColor}
              aria-label={t('appearance.sidebarTitleColor.ariaLabel')}
              className={COLOR_SWATCH_INPUT}
              style={{ opacity: settings.navTitleColor ? 1 : 0.45 }}
            />
            <label className="inline-flex items-center gap-2 text-sm text-ink-3 cursor-pointer">
              <Checkbox
                checked={!settings.navTitleColor}
                onCheckedChange={(v) => autoSaveSetting('navTitleColor', v ? '' : '#e8e8ec')}
                aria-label={t('appearance.sidebarTitleColor.followAriaLabel')}
              />
              {t('appearance.sidebarTitleColor.follow')}
            </label>
            <AutoSaveTag settingKey="navTitleColor" />
          </div>
        </Section>
        <Section title={t('appearance.sidebarLogo.title')} subtitle={t('appearance.sidebarLogo.subtitle')}>
          <div className="flex items-center gap-3">
            {settings.navLogo && (
              <img
                src={settings.navLogo}
                alt=""
                className="w-8 h-8 object-contain rounded-md border border-solid border-line bg-surface"
              />
            )}
            <Button
              variant="subtle"
              onClick={() => logoInputRef.current?.click()}
            >
              {settings.navLogo ? t('appearance.sidebarLogo.change') : t('appearance.sidebarLogo.upload')}
            </Button>
            {settings.navLogo && (
              <Button
                variant="danger"
                onClick={() => { autoSaveSetting('navLogo', ''); setLogoError(null); }}
              >
                {Ico.trash(14)}
                {t('appearance.sidebarLogo.remove')}
              </Button>
            )}
            <input
              ref={logoInputRef}
              type="file"
              accept="image/png,image/jpeg,image/svg+xml,image/webp"
              className="hidden"
              onChange={(e) => { handleLogoUpload(e.target.files?.[0]); e.target.value = ''; }}
            />
            <AutoSaveTag settingKey="navLogo" />
          </div>
          {logoError && (
            <div className="text-sm text-danger mt-1.5">{logoError}</div>
          )}
        </Section>
        {host.isWeb && (
          <Section title={t('appearance.favicon.title')} subtitle={t('appearance.favicon.subtitle')}>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
              {settings.favicon && (
                <img src={settings.favicon} alt={t('appearance.favicon.previewAlt')} className="w-8 h-8 object-contain rounded-md border border-solid border-line bg-surface" />
              )}
              <Button variant="subtle" className="whitespace-nowrap" onClick={() => faviconInputRef.current?.click()}>
                {settings.favicon ? t('appearance.favicon.change') : t('appearance.favicon.upload')}
              </Button>
              {settings.favicon && (
                <Button variant="danger" className="whitespace-nowrap" onClick={() => {
                  faviconReadRef.current?.abort();
                  faviconReadRef.current = null;
                  autoSaveSetting('favicon', '');
                  setFaviconError(null);
                }} aria-label={t('appearance.favicon.removeAriaLabel')}>
                  {Ico.trash(14)} {t('appearance.favicon.remove')}
                </Button>
              )}
              <input ref={faviconInputRef} type="file" accept={`${FAVICON_MIME_TYPES.join(',')},.ico`}
                aria-label={t('appearance.favicon.fileAriaLabel')} className="hidden"
                onChange={(e) => { handleFaviconUpload(e.target.files?.[0]); e.target.value = ''; }} />
              <AutoSaveTag settingKey="favicon" />
            </div>
            {faviconError && <div role="alert" className="text-sm text-danger mt-1.5">{faviconError}</div>}
          </Section>
        )}
            </>
          )}
        </>
        )}
        </SettingsGroup>
      </div>
      <div id={APPEARANCE_ANCHORS.display} className="scroll-mt-2">
        <SettingsGroup title={t('appearance.display.title')} description={t('appearance.display.description')}>
        {/* Gated on its own key. A server older than this setting does not
            serve the key and rejects a write to it with a 400, and it sends
            no figure sources to mark either. The renderer ships OTA and
            leads the installed server. */}
        {'showFigureSources' in settings && (
          <Section title={t('appearance.figureSources.title')} subtitle={t('appearance.figureSources.subtitle')}>
            <div className="flex items-center">
              <Switch
                checked={settings.showFigureSources !== false}
                onCheckedChange={(v) => autoSaveSetting('showFigureSources', v)}
                aria-label={t('appearance.figureSources.title')}
              />
              <AutoSaveTag settingKey="showFigureSources" />
            </div>
          </Section>
        )}
        <div className="settings-hide-mobile">
          <Section title={t('appearance.animatedBackground.title')} subtitle={t('appearance.animatedBackground.subtitle')}>
            <div className="flex items-center">
              <Switch
                checked={settings.showDots === true}
                onCheckedChange={(v) => autoSaveSetting('showDots', v)}
                aria-label={t('appearance.animatedBackground.title')}
              />
              <AutoSaveTag settingKey="showDots" />
            </div>
          </Section>
          <Section title={t('appearance.counters.title')} subtitle={t('appearance.counters.subtitle')}>
            <div className="flex items-center">
              <Switch
                checked={settings.showCounters === true}
                onCheckedChange={(v) => autoSaveSetting('showCounters', v)}
                aria-label={t('appearance.counters.ariaLabel')}
              />
              <AutoSaveTag settingKey="showCounters" />
            </div>
          </Section>
          <Section title={t('appearance.themeToggle.title')} subtitle={t('appearance.themeToggle.subtitle')}>
            <div className="flex items-center">
              <Switch
                checked={settings.showThemeToggle !== false}
                onCheckedChange={(v) => autoSaveSetting('showThemeToggle', v)}
                aria-label={t('appearance.themeToggle.title')}
              />
              <AutoSaveTag settingKey="showThemeToggle" />
            </div>
          </Section>
          {!SKIN_LOCKED && (
            <Section title={t('appearance.styleToggle.title')} subtitle={t('appearance.styleToggle.subtitle')}>
              <div className="flex items-center">
                <Switch
                  checked={settings.show8bitToggle !== false}
                  onCheckedChange={(v) => autoSaveSetting('show8bitToggle', v)}
                  aria-label={t('appearance.styleToggle.title')}
                />
                <AutoSaveTag settingKey="show8bitToggle" />
              </div>
            </Section>
          )}
        </div>
        </SettingsGroup>
      </div>
    </SettingsSectionPanel>
  );

  // Settings → Branding: the org's look, for org admins only.
  const renderBrandingSection = () => (canEditBranding ? (
    <SettingsSectionPanel>
      <SettingsGroup
        title={t('branding.title')}
        description={t('branding.description')}
      >
        <OrgBrandingFields branding={orgBranding} onSaved={onOrgBrandingSaved} onDraftChange={onOrgBrandingDraft} />
      </SettingsGroup>
    </SettingsSectionPanel>
  ) : null);
  const renderDesktopSection = () => (
    // How the app behaves on this computer. Desktop only (settingsNavigation
    // leaves it out on web). Every control here saves itself.
    <SettingsSectionPanel autoSaved>
      <SettingsGroup title={t('desktop.title')}>
        <Section
          title={t('desktop.keepAwake.title')}
          subtitle={t('desktop.keepAwake.subtitle')}
        >
          <div className="flex items-center">
            <Switch
              checked={settings.scheduleKeepAwake !== false}
              onCheckedChange={(v) => autoSaveSetting('scheduleKeepAwake', v)}
              aria-label={t('desktop.keepAwake.title')}
            />
            <AutoSaveTag settingKey="scheduleKeepAwake" />
          </div>
        </Section>
      </SettingsGroup>
    </SettingsSectionPanel>
  );

  const renderChannelsSection = () => (
    <div className="flex-1 flex flex-col min-h-0 overflow-hidden">
      <ChannelsView />
    </div>
  );

  const renderUpdatesSection = () => (
    <UpdatesSection
      footer={renderSaveFooter()}
      serverOnline={serverOnline}
      updateState={updateState}
      onUpdateAction={onUpdateAction}
    />
  );

  const renderBackendSection = () => (
    <BackendSection
      serverOnline={serverOnline}
      serverBusy={serverBusy}
      serverBusyKind={serverBusyKind}
      serverRestarting={serverRestarting}
      onStartServer={onStartServer}
      onStopServer={onStopServer}
    />
  );

  const renderAccountSection = () => (
    <AccountSection
      isSsoConnected={isSsoConnected}
      ssoError={ssoError}
      onSsoSignIn={onSsoSignIn}
    />
  );

  /* Usage (ENG-1782): the free allowance, balance, auto top up.
     Reads the usage App polls (HubUsageContext); every action deep-links to
     the console. */
  const renderUsageSection = () => (
    <UsageSection
      isSsoConnected={isSsoConnected}
      // Only where Account is a section this host actually offers. `account`
      // is not in WEB_NAV_IDS, so on web the deep link resolves to the first
      // visible section (Agent) on desktop widths and pops back to the
      // section list on mobile — a button that silently goes somewhere else.
      onOpenAccount={!host.isWeb && onSectionChange ? () => onSectionChange('account') : undefined}
    />
  );


  // Mobile (ENG-990): master-detail. The surface is a list of the six
  // sections; tapping one drills into a focused full-screen page for just
  // that section (sub-groups render flat — see SettingsGroup — and no longer
  // collapse on either platform). The top-bar back control returns to the list; from
  // the list it closes Settings (onClose). Only the open section mounts, so
  // its effects/dropdowns don't all run at once.
  if (mobile) {
    const mobileNav = visibleNav.flatMap((item) => item.id === 'appearance'
      ? [item, { id: 'language', group: item.group, icon: 'globe' }]
      : [item]);
    const labelFor = (item) => item.id === 'language' ? t('language.title') : t(`nav.items.${item.id}`);
    const renderers = {
      language: () => <MobileLanguageOptions />,
      agent: renderAgentSection,
      codingAgent: renderCodingAgentSection,
      computers: renderComputersSection,
      factoryWork: renderFactoryWorkSection,
      factoryKinds: renderFactoryKindsSection,
      factoryProjects: renderFactoryProjectsSection,
      factoryHealth: renderFactoryHealthSection,
      factoryStandards: renderFactoryStandardsSection,
      factoryNotifications: renderNotificationSection,
      factoryTerminal: renderFactoryTerminalSection,
      factoryRecords: renderFactoryRecordsSection,
      appearance: renderAppearanceSection,
      branding: renderBrandingSection,
      channels: renderChannelsSection,
      updates: renderUpdatesSection,
      backend: renderBackendSection,
      usage: renderUsageSection,
      account: renderAccountSection,
    };
    const activeItem = mobileNav.find((i) => i.id === shownSection) || null;
    const inDetail = Boolean(activeItem);
    return (
      <SettingsLayoutContext.Provider value={{ mobile: true }}>
        <header className="settings-mobile__top">
          <button
            type="button"
            className="settings-mobile__back"
            aria-label={inDetail ? t('mobile.back') : t('mobile.close')}
            onClick={() => (inDetail ? onSectionChange?.(null) : onClose?.())}
          >
            {Ico.chevLeft(20)}
          </button>
          <div className="settings-mobile__title" id="settings-mobile-title">
            {activeItem ? labelFor(activeItem) : t('nav.title')}
          </div>
          <span aria-hidden="true" className="settings-mobile__spacer" />
        </header>
        <div className="settings-mobile__body scroll-clean">
          {inDetail ? (
            <div className="settings-detail">
              {renderers[shownSection]?.()}
            </div>
          ) : (
            <nav className="settings-list" role="navigation" aria-label={t('nav.ariaLabel')}>
              {mobileNav.map((item, index, items) => {
                // Match the desktop nav: Backend can recover a dead local
                // server, while Coding agent and Terminal stay actionable
                // without the runtime.
                const disabled = !host.isWeb
                  && !serverOnline
                  && !SIDECAR_FREE_SECTION_IDS.has(item.id)
                  && item.id !== 'language';
                const icon = Ico[item.icon] ? Ico[item.icon](16) : null;
                return (
                  <Fragment key={item.id}>
                  {(index === 0 || items[index - 1]?.group !== item.group) && (
                    <div className="section-label pt-4 px-3.5 pb-1.5">{t(`nav.groups.${item.group}`)}</div>
                  )}
                  <div className="mshell-accordion">
                    <button
                      type="button"
                      className="mshell-accordion__head"
                      aria-disabled={disabled || undefined}
                      disabled={disabled}
                      onClick={() => onSectionChange?.(item.id)}
                      style={disabled ? { opacity: 0.4, cursor: 'default' } : undefined}
                    >
                      {icon && (
                        <span aria-hidden="true" className="inline-flex shrink-0 text-ink-3">
                          {icon}
                        </span>
                      )}
                      <span className="mshell-accordion__label">{labelFor(item)}</span>
                      <span className="mshell-accordion__chev">{Ico.chevronRight(16)}</span>
                    </button>
                  </div>
                  </Fragment>
                );
              })}
            </nav>
          )}
        </div>
      </SettingsLayoutContext.Provider>
    );
  }

  // Hiding a nav row isn't enough on its own — `navigate('settings:backend')`
  // sets the section directly, so a deep link (or a stale persisted section)
  // could still render one this host doesn't offer. Resolve through the visible
  // set and fall back to its first entry (Agent).
  const effectiveSection = visibleNav.some((i) => i.id === shownSection)
    ? shownSection
    : visibleNav[0]?.id;

  return (
    <div className="flex-1 flex flex-row min-h-0">
      <SettingsNav section={effectiveSection} onSectionChange={onSectionChange} serverOnline={serverOnline} items={visibleNav} />

      {effectiveSection === 'agent' && renderAgentSection()}
      {effectiveSection === 'codingAgent' && renderCodingAgentSection()}
      {effectiveSection === 'computers' && renderComputersSection()}
      {effectiveSection === 'factoryWork' && renderFactoryWorkSection()}
      {effectiveSection === 'factoryKinds' && renderFactoryKindsSection()}
      {effectiveSection === 'factoryProjects' && renderFactoryProjectsSection()}
      {effectiveSection === 'factoryHealth' && renderFactoryHealthSection()}
      {effectiveSection === 'factoryStandards' && renderFactoryStandardsSection()}
      {effectiveSection === 'factoryNotifications' && renderNotificationSection()}
      {effectiveSection === 'factoryTerminal' && renderFactoryTerminalSection()}
      {effectiveSection === 'factoryRecords' && renderFactoryRecordsSection()}
      {effectiveSection === 'appearance' && renderAppearanceSection()}
      {effectiveSection === 'branding' && renderBrandingSection()}
      {effectiveSection === 'desktop' && renderDesktopSection()}
      {effectiveSection === 'channels' && renderChannelsSection()}
      {effectiveSection === 'updates' && renderUpdatesSection()}
      {effectiveSection === 'backend' && renderBackendSection()}
      {effectiveSection === 'usage' && renderUsageSection()}
      {effectiveSection === 'account' && renderAccountSection()}
    </div>
  );
}
