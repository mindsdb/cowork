import { ExternalLink, RefreshCw } from 'lucide-react';
import { Icon } from '../../components/ui/Icon';
import { Badge, Button, Meter } from '../../components/ui';
import { host } from '../../../platform/host';
import { useAccountUser } from '../../hooks/useAccountUser';
import { useConsoleLink } from '../../hooks/useConsoleLink';
import { useHubUsageContext } from '../../lib/hubUsageContext';
import { trackBillingOpened } from '../../lib/analytics';
import { asksAdminForFunds, asksOwnerForPlan, billingAccessOf, billingCopyKey, mayTakeBillingAction, offersBilling } from '../../lib/billingLinks';
import {
  USAGE_ACTIONS,
  usageActionUrl,
  formatPercentShort,
  formatUsd,
  formatResetDate,
  formatResetTime,
  FREE_TOKENS_LOW_FRACTION,
  isBalanceEmpty,
} from '../../lib/usageWarnings';
import { SettingsSectionPanel } from './settingsLayout';
import { useTranslation } from '../../../lib/i18n';
import { useUpgradeOffer } from '../../hooks/useUpgradeOffer';
import { isPaidPlan, shownWindows, spentWindowOf, WINDOW_WARN_PERCENT } from '../../lib/subscriptionPlan';
import { GAUGE_LOW_FRACTION } from '../../lib/usageGauge';

/* Settings → Usage (ENG-1782). The lightweight view of what the console's
   billing page shows: the free allowance with when it refills, the
   paid balance with this period's credit spend, and auto top up when it
   matters. No per-model breakdown. Every action opens the MindsHub console,
   where funds and auto top up are actually managed. */

const CARD = 'border border-solid border-line rounded-card bg-surface-glass backdrop-blur-[var(--surface-glass-blur)] mb-[14px] px-[18px] py-4';

function openConsole(action, isBillingOwner, consoleLink) {
  trackBillingOpened(action.key === 'turnOnBalanceUse' ? 'balance_use_off' : 'usage_settings');
  host.openExternal(consoleLink(usageActionUrl(action, { isBillingOwner })));
}

// Labels come from the catalog by the action's key; the English `label` on
// USAGE_ACTIONS stays the fallback for an action this section doesn't know.
function ActionButton({ action, isBillingOwner, variant = 'default' }) {
  const { t } = useTranslation('settingsSystem');
  const consoleLink = useConsoleLink();
  if (!offersBilling()) return null;
  return (
    <Button variant={variant} size="sm" onClick={() => openConsole(action, isBillingOwner, consoleLink)}>
      {t(`usage.actions.${action.key}`, { defaultValue: action.label })}
      <Icon of={ExternalLink} size={12} />
    </Button>
  );
}

// -1 is auth's "uncapped" sentinel. 0 or a missing limit is not a plan we
// can describe, so show nothing rather than a wrong number.
const describableGrant = (free) => !!free && (free.limit === -1 || free.limit > 0);

// Splits a translated sentence around one styled value, so the value can sit in
// its own element without the sentence being built from fragments.
const SLOT = '\u2060SLOT\u2060';

/* "Get Plus", "Upgrade to Pro" (ENG-4186): only where this session may buy,
   which useUpgradeOffer decides. */
function UpgradeButton({ upgrade, tier, variant = 'default' }) {
  const { t } = useTranslation('settingsSystem');
  if (!tier || !upgrade.canOffer(tier)) return null;
  return (
    <Button variant={variant} size="sm" onClick={() => upgrade.open(tier, 'usage_settings')}>
      {t('usage.plan.upgrade', { tier })}
      <Icon of={ExternalLink} size={12} />
    </Button>
  );
}

/* One limit: its share left, and when more is available once it is getting
   low. A percentage only, never dollars or tokens. The limits refresh
   continuously, so the time is when room starts to come back, not a refill.
   One waiting on a used-up window is paused, as in the gauge's panel. */
function WindowMeter({ w, waitingOn = null }) {
  const { t } = useTranslation('settingsSystem');
  const left = Math.max(0, 100 - w.percentUsed);
  const pct = Math.round(left);
  const full = w.percentUsed >= 100;
  const warm = !full && w.percentUsed >= WINDOW_WARN_PERCENT;
  const more = full || left <= GAUGE_LOW_FRACTION * 100 ? formatResetTime(w.resetsAt) : null;
  return (
    <div className="mt-3">
      <div className="flex items-baseline justify-between mb-1.5 gap-3">
        <div className={`text-[13px] ${waitingOn ? 'text-ink-3' : 'text-ink-2'}`}>{t('usage.plan.windowName', { window: w.window })}</div>
        <div className="text-[12px] text-ink-3 tabular-nums">
          {waitingOn
            ? t('usage.plan.windowPaused', { window: waitingOn })
            : full
              ? (more ? t('usage.plan.windowUsedUpMore', { time: more }) : t('usage.plan.windowUsedUp'))
              : more
                ? t('usage.plan.windowLeftMore', { percent: `${pct}%`, time: more })
                : t('usage.plan.windowLeft', { percent: `${pct}%` })}
        </div>
      </div>
      <Meter
        value={left / 100}
        tone={waitingOn ? 'muted' : full ? 'danger' : warm ? 'warning' : 'accent'}
        label={t(waitingOn ? 'usage.plan.windowName' : 'usage.plan.windowMeterLabel', { window: w.window })}
        valueText={waitingOn ? t('usage.plan.windowPaused', { window: waitingOn }) : undefined}
      />
    </div>
  );
}

/* The window `w` waits on: a used-up one, while `w` still has room. */
function waitingOnOf(windows, w) {
  const spent = spentWindowOf(windows);
  return spent && w.percentUsed < 100 ? spent.window : null;
}

// What happens past a limit, by the balance-use setting (ENG-4707); null means unknown.
const AFTER_CAP_KEY = { true: 'usage.plan.afterCap', false: 'usage.plan.afterCapBalanceOff', null: 'usage.plan.afterCapIfOn' };

/* Settings → Usage's plan card for Plus and Pro (ENG-4186): which plan, when
   it renews or ends, the two window meters, and Upgrade or Manage. Free and
   no plan render no card: Free sees its allowance as before, plus Get Plus. */
function PlanCard({ plan, upgrade, isBillingOwner = false, asksOwner = false }) {
  const { t } = useTranslation('settingsSystem');
  if (!isPaidPlan(plan)) return null;
  // Inside the mobile app the card shows the plan and its windows only: no
  // failed payment and no word about the wallet, like the Free card there.
  const billing = offersBilling();
  const windows = shownWindows(plan.windows);
  const pastDue = billing && plan.status === 'past_due';
  const balanceOff = billing && !!windows && plan.useBalanceBeyondPlan === false;
  const date = formatResetDate(plan.renewsAt);
  const ending = plan.cancelAtPeriodEnd || plan.status === 'canceled';
  let periodLine = null;
  if (date) periodLine = ending ? t('usage.plan.endsOn', { date }) : t('usage.plan.renewsOn', { date });
  return (
    <div className={CARD}>
      <div className="flex items-center justify-between gap-3 mb-1">
        <div className="text-base font-semibold text-ink">{t('usage.plan.title', { tier: plan.tier })}</div>
        {pastDue && <Badge variant="warning" size="xs" dot>{t('usage.plan.pastDue')}</Badge>}
        {plan.status !== 'past_due' && ending && <Badge variant="muted" size="xs">{t('usage.plan.ending')}</Badge>}
      </div>
      {periodLine && <div className="text-[12px] text-ink-3">{periodLine}</div>}
      {pastDue && <div className="text-[12px] text-warning-text mt-1">{t('usage.plan.pastDueBody')}</div>}
      {plan.windows.map((w) => <WindowMeter key={w.window} w={w} waitingOn={waitingOnOf(plan.windows, w)} />)}
      {windows && <div className="text-[12px] text-ink-3 mt-3">{t('usage.plan.refresh', { windows })}</div>}
      {windows && billing && (
        <div className="text-[12px] text-ink-3 mt-1">
          {/* Only the plan's owner can turn balance use on; anyone else is asked to get them to. */}
          {t(balanceOff && asksOwner ? 'usage.plan.afterCapBalanceOffMember' : AFTER_CAP_KEY[String(plan.useBalanceBeyondPlan)])}
        </div>
      )}
      {/* The way to the setting the line above names (ENG-4707). */}
      {(upgrade.eligible || (balanceOff && !asksOwner)) && (
        <div className="flex flex-wrap gap-2 mt-3">
          {balanceOff && !asksOwner && <ActionButton action={USAGE_ACTIONS.turnOnBalanceUse} isBillingOwner={isBillingOwner} variant="primary" />}
          {upgrade.eligible && <UpgradeButton upgrade={upgrade} tier={upgrade.tier} variant={balanceOff && !asksOwner ? 'default' : 'primary'} />}
          {upgrade.eligible && <Button
            variant="default"
            size="sm"
            onClick={() => {
              // A route to the billing page, not an upgrade.
              trackBillingOpened('usage_settings');
              host.openExternal(upgrade.manageUrl);
            }}
          >
            {t('usage.plan.manage')}
            <Icon of={ExternalLink} size={12} />
          </Button>}
        </div>
      )}
    </div>
  );
}

function FreeTokensCard({ free, windows = [], isBillingOwner, upgrade = null }) {
  const { t } = useTranslation('settingsSystem');
  if (!describableGrant(free)) return null;
  const unlimited = free.limit === -1;
  const remaining = Math.max(0, free.remaining || 0);
  const fractionLeft = unlimited ? 0 : remaining / free.limit;
  const exhausted = !unlimited && remaining <= 0;
  // Same line as the composer bar, read from the one constant, so the meter's
  // warning tint and the bar cannot drift apart.
  const low = !unlimited && !exhausted && fractionLeft <= FREE_TOKENS_LOW_FRACTION;
  // A clock time, like the other two surfaces. `periodLabel` below keeps a
  // date, because a billing period is one.
  const reset = formatResetTime(free.resetsAt);
  const [leftBefore, leftAfter] = t('usage.free.leftOfAllowance', { percent: SLOT }).split(SLOT);
  return (
    <div className={CARD}>
      <div className="flex items-center justify-between gap-3 mb-3">
        <div className="flex items-center gap-2">
          <div className="text-base font-semibold text-ink">{t('usage.free.title')}</div>
          <Badge variant="muted" size="xs">{t('usage.free.badge')}</Badge>
        </div>
        {reset && (exhausted || low) && <div className="text-[12px] text-ink-3">{t('usage.free.resetsAt', { time: reset })}</div>}
      </div>
      {unlimited ? (
        <div className="text-[13px] text-ink-2">{t('usage.free.unlimited')}</div>
      ) : (
        <>
          {windows.length > 0 ? (
            windows.map((w) => <WindowMeter key={w.window} w={w} waitingOn={waitingOnOf(windows, w)} />)
          ) : (
            <>
              <div className="flex items-baseline justify-between mb-2">
                <div className="text-[13px] text-ink-2 tabular-nums">
                  {leftBefore}
                  <span className="text-[20px] font-semibold text-ink">{formatPercentShort(fractionLeft)}</span>
                  {leftAfter}
                </div>
              </div>
              <Meter value={fractionLeft} tone={exhausted ? 'danger' : low ? 'warning' : 'accent'} label={t('usage.free.meterLabel')} />
            </>
          )}
          {shownWindows(windows) && <div className="text-[12px] text-ink-3 mt-2">{t('usage.plan.refresh', { windows: shownWindows(windows) })}</div>}
          {offersBilling() && <div className="text-[12px] text-ink-3 mt-1">
            {/* A time only once it matters, as everywhere else: when the
                allowance is low or used up. */}
            {exhausted
              ? (reset ? t('usage.free.usedUpUntil', { time: reset }) : t('usage.free.usedUp'))
              : (reset && low ? t('usage.free.afterUntil', { time: reset }) : t('usage.free.after'))}
          </div>}
        </>
      )}
      <div className="flex gap-2 mt-3">
        {upgrade?.plan?.tier === 'free' && <UpgradeButton upgrade={upgrade} tier="plus" variant="primary" />}
        <ActionButton action={USAGE_ACTIONS.viewUsage} isBillingOwner={isBillingOwner} />
      </div>
    </div>
  );
}

// A member gets the line with no instruction, as in lowBalanceLine.
function autoTopUpLine(t, auto, asksAdmin = false, may = () => true) {
  // Only someone who may take the step is told to: the others get the plain line.
  const key = (k, action) => (asksAdmin || !may(action) ? `${k}Mobile` : billingCopyKey(k));
  if (!auto?.enabled) return { text: t(key('usage.autoTopUp.off', 'setUpAutoTopUp')), tone: 'text-ink-3' };
  const target = auto.rechargeToUsd != null ? formatUsd(auto.rechargeToUsd) : null;
  const floor = auto.thresholdUsd != null ? formatUsd(auto.thresholdUsd) : null;
  const rule = target && floor ? t('usage.autoTopUp.rule', { target, floor }) : t('usage.autoTopUp.on');
  switch (auto.status) {
    case 'payment_failed':
      return { text: t(key('usage.autoTopUp.paymentFailed', 'updatePaymentMethod')), tone: 'text-danger-text' };
    case 'cap_reached':
      return { text: t('usage.autoTopUp.capReached', { rule }), tone: 'text-warning-text' };
    case 'pending_action':
      return { text: t('usage.autoTopUp.pendingAction', { rule }), tone: 'text-warning-text' };
    default:
      return { text: rule, tone: 'text-ink-3' };
  }
}

// Mirrors the usage bar's balance_low copy, so "turn on" only shows when auto top up is off.
// A member gets the line with no instruction: the card asks an admin below it.
function lowBalanceLine(t, auto, asksAdmin = false, may = () => true) {
  const key = (k) => (asksAdmin ? `${k}Mobile` : billingCopyKey(k));
  // Someone who may add funds but not turn on auto top up is told only to add funds.
  if (!auto?.enabled) return t(key(may('setUpAutoTopUp') ? 'usage.low.off' : 'usage.low.other'));
  if (auto.status === 'ok') return t('usage.low.ok');
  if (auto.status === 'pending_action') return t('usage.low.pending');
  return t(key('usage.low.other'));
}

function spentLabel(t, spend) {
  const fmt = (iso) => formatResetDate(iso);
  const a = fmt(spend?.periodStart);
  const b = fmt(spend?.periodEnd);
  if (a && b) return t('usage.balance.spentRange', { start: a, end: b });
  if (a || b) return t('usage.balance.spentDate', { date: a || b });
  return t('usage.balance.spentThisPeriod');
}

function BalanceCard({ balance, auto, spend, isBillingOwner, usage = null, upgrade = null }) {
  // Each wallet action needs its own permission; a member holds none of them.
  const asksAdmin = asksAdminForFunds(usage);
  const may = (key) => mayTakeBillingAction(usage, key);
  const { t } = useTranslation('settingsSystem');
  if (!balance) return null;
  const empty = isBalanceEmpty(balance);
  const low = !empty && balance.alert === 'low';
  const amountTone = empty ? 'text-danger-text' : low ? 'text-warning-text' : 'text-ink';
  const autoLine = autoTopUpLine(t, auto, asksAdmin, may);
  return (
    <div className={CARD}>
      <div className="flex items-center justify-between gap-3 mb-1">
        <div className="text-base font-semibold text-ink">{t('usage.balance.title')}</div>
        {auto?.enabled && auto.status === 'ok' && <Badge variant="success" size="xs" dot>{t('usage.autoTopUp.badgeOn')}</Badge>}
        {auto?.enabled && auto.status === 'payment_failed' && <Badge variant="danger" size="xs" dot>{t('usage.autoTopUp.badgeFailed')}</Badge>}
        {auto?.enabled && (auto.status === 'cap_reached' || auto.status === 'pending_action') && <Badge variant="warning" size="xs" dot>{t('usage.autoTopUp.badgePaused')}</Badge>}
      </div>
      <div className={`text-[26px] font-semibold tabular-nums leading-tight ${amountTone}`}>{formatUsd(balance.usd)}</div>
      <div className="text-[12px] text-ink-3 mt-1">
        {empty
          ? t(asksAdmin ? 'usage.balance.emptyMobile' : billingCopyKey('usage.balance.empty'))
          : low
            ? lowBalanceLine(t, auto, asksAdmin, may)
            : t('usage.balance.usedBy')}
      </div>
      {spend && (
        <div className="flex items-baseline gap-2 mt-3 text-[13px] text-ink-2 tabular-nums">
          <span className="font-semibold text-ink">{formatUsd(spend.usd)}</span>
          <span>{spentLabel(t, spend)}</span>
        </div>
      )}
      <div className={`text-[12px] mt-3 ${autoLine.tone}`}>{autoLine.text}</div>
      {/* A member can't add funds or change auto top up: they're asked to get an admin to, with no buttons for it. */}
      {asksAdmin && offersBilling() && (
        <div className="text-[12px] text-ink-3 mt-2">
          {may('setUpAutoTopUp') && !auto?.enabled && auto?.status !== 'payment_failed' ? `${t('usage.balance.askAdmin')} ${t('usage.balance.autoTopUpYouCan')}` : t('usage.balance.askAdmin')}
        </div>
      )}
      {/* Only when the read can't say what this viewer may do. */}
      {!billingAccessOf(usage) && !isBillingOwner && offersBilling() && (
        <div className="text-[12px] text-ink-3 mt-2">{t('usage.balance.notOwner')}</div>
      )}
      <div className="flex flex-wrap gap-2 mt-3">
        {upgrade && <UpgradeButton upgrade={upgrade} tier="plus" />}
        {may('addFunds') && <ActionButton action={USAGE_ACTIONS.addFunds} isBillingOwner={isBillingOwner} variant="primary" />}
        {auto?.status === 'payment_failed'
          ? may('updatePaymentMethod') && <ActionButton action={USAGE_ACTIONS.updatePaymentMethod} isBillingOwner={isBillingOwner} />
          : may('setUpAutoTopUp') && <ActionButton action={auto?.enabled ? USAGE_ACTIONS.manageAutoTopUp : USAGE_ACTIONS.setUpAutoTopUp} isBillingOwner={isBillingOwner} />}
      </div>
    </div>
  );
}

export default function UsageSection({ isSsoConnected = false, onOpenAccount }) {
  const { t } = useTranslation('settingsSystem');
  const accountUser = useAccountUser(isSsoConnected);
  const ctx = useHubUsageContext();
  const usage = ctx?.usage;
  const upgrade = useUpgradeOffer();
  // A Free plan's "Get Plus" sits on the allowance card, or on the balance
  // card when there is no allowance to show.
  const freePlan = upgrade.plan?.tier === 'free';
  // On Plus or Pro the plan pays for Air, so the free allowance card would
  // count Air use the plan covers and say the balance is paying for it. The
  // plan card's meters are the account's figure instead.
  const paidPlan = isPaidPlan(upgrade.plan);
  const freeCardShown = describableGrant(usage?.freeTokens);

  let body;
  if (!accountUser) {
    body = (
      <div className={`${CARD} flex flex-col items-start gap-3`}>
        <div className="text-base font-semibold text-ink">{t('usage.signIn.title')}</div>
        {offersBilling() && <div className="text-[13px] text-ink-3">{t('usage.signIn.body')}</div>}
        {onOpenAccount && <Button variant="primary" size="sm" onClick={onOpenAccount}>{t('usage.signIn.goToAccount')}</Button>}
      </div>
    );
  } else if (usage === null || usage === undefined) {
    // First read still in flight. Not an error, and not a place for numbers.
    body = (
      <div className={`${CARD} text-[13px] text-ink-3`} role="status">{t('usage.loading')}</div>
    );
  } else if (!usage.reachable) {
    body = (
      <div className={`${CARD} flex flex-col items-start gap-3`}>
        <div className="text-base font-semibold text-ink">{t('usage.error.title')}</div>
        <div className="text-[13px] text-ink-3">{t(billingCopyKey('usage.error.body'))}</div>
        <div className="flex gap-2">
          {ctx?.refresh && (
            <Button variant="default" size="sm" onClick={() => ctx.refresh()}>
              <Icon of={RefreshCw} size={12} />
              {t('usage.error.tryAgain')}
            </Button>
          )}
          <ActionButton action={USAGE_ACTIONS.viewUsage} isBillingOwner={false} />
        </div>
      </div>
    );
  } else {
    body = (
      <>
        <PlanCard plan={upgrade.plan} upgrade={upgrade} isBillingOwner={!!usage?.isBillingOwner} asksOwner={asksOwnerForPlan(usage)} />
        {!paidPlan && (
          <FreeTokensCard
            free={usage.freeTokens}
            windows={upgrade.plan?.tier === 'free' ? upgrade.plan.windows : []}
            isBillingOwner={usage.isBillingOwner}
            upgrade={upgrade}
          />
        )}
        {offersBilling() && (
          <BalanceCard
            balance={usage.balance}
            auto={usage.autoTopUp}
            spend={usage.creditSpend}
            isBillingOwner={usage.isBillingOwner}
            usage={usage}
            upgrade={freePlan && !freeCardShown ? upgrade : null}
          />
        )}
        {!paidPlan && !describableGrant(usage.freeTokens) && (!offersBilling() || !usage.balance) && (
          <div className={`${CARD} text-[13px] text-ink-3`}>{t('usage.empty')}</div>
        )}
      </>
    );
  }

  return <SettingsSectionPanel>{body}</SettingsSectionPanel>;
}
