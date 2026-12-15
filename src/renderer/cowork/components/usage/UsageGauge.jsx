// The usage gauge: a ring in the collapsed rail, a bar in the wide sidebar, and
// the panel either one opens. What they show comes from `deriveUsageGauge`;
// this file only paints it.

import { useState } from 'react';
import { Popover } from '@base-ui/react/popover';
import { Button, Meter, Tooltip } from '../ui';
import { useHubUsageContext } from '../../lib/hubUsageContext';
import { deriveUsageGauge, GAUGE_LOW_FRACTION } from '../../lib/usageGauge';
import { shownWindows } from '../../lib/subscriptionPlan';
import { formatPercentShort, formatUsd, USAGE_ACTIONS, usageActionUrl } from '../../lib/usageWarnings';
import { trackBillingOpened, trackUsagePanelAction, trackUsagePanelOpened } from '../../lib/analytics';
import { useConsoleLink } from '../../hooks/useConsoleLink';
import { host } from '../../../platform/host';
import { useUpgradeOffer } from '../../hooks/useUpgradeOffer';
import { useAccountUser } from '../../hooks/useAccountUser';
import { asksAdminForFunds, mayTakeBillingAction, offersBilling } from '../../lib/billingLinks';
import { displayModelLabel } from '../../lib/settingsTransform';
import { PLATFORM_UI } from '../../../lib/deployment';
import { currentLocale, useTranslation } from '../../../lib/i18n';

const RING_R = 7;
const RING_C = 2 * Math.PI * RING_R;

const RING_STROKE = { ok: 'var(--accent)', warn: 'var(--warning)', danger: 'var(--danger)', quiet: 'var(--ink-3)' };
const METER_TONE = { ok: 'accent', warn: 'warning', danger: 'danger', quiet: 'accent', paused: 'muted' };

/** The gauge for the current read and pick, or null for none. A read that
 *  failed where MindsHub usage should exist (a signed-in MindsHub build; the
 *  gauge is only mounted signed in) is a failed gauge rather than none. */
export function useUsageGauge() {
  const ctx = useHubUsageContext();
  // A self-hosted build has no MindsHub plan or balance; without this the
  // first paint, before any read, would draw a loading gauge.
  if (!PLATFORM_UI || !ctx) return null;
  const provider = ctx.gaugeProviderType ?? ctx.providerType;
  if (PLATFORM_UI && ctx.usage && !ctx.usage.reachable && (!provider || provider === 'minds-cloud')) {
    // No account read asked for yet is still loading; only an answered read is a failure.
    return ctx.usage.noAccount ? { state: 'loading' } : { state: 'error' };
  }
  return deriveUsageGauge(ctx.usage, {
    providerType: ctx.gaugeProviderType ?? ctx.providerType,
    model: ctx.model ?? null,
    coveredByTier: ctx.coveredByTier ?? null,
    models: ctx.models ?? null,
  });
}

function useGaugeCopy() {
  const { t } = useTranslation('shell');
  const modelLabels = useHubUsageContext()?.modelLabels;
  // The names the model picker shows, joined as "A and B" in the current language.
  const names = (ids) => new Intl.ListFormat(currentLocale(), { type: 'conjunction' })
    .format((ids || []).filter(Boolean).map((id) => displayModelLabel(id, modelLabels)));
  const user = useAccountUser();
  const personal = user?.orgIsPersonal !== false;
  const left = (fraction) => (fraction <= 0 ? t('usageGauge.usedUp') : t('usageGauge.left', { percent: formatPercentShort(fraction) }));
  const windowName = (w) => t(`usageGauge.window.${w}`);
  // A balance figure is shown only where billing is (never in the mobile app)
  // and only when the read carries one: a member who may not read the wallet
  // gets auth's yes or no without an amount.
  const showsMoney = offersBilling();
  const amount = (gauge) => (showsMoney && gauge.balance ? formatUsd(gauge.balance.usd) : null);
  const summary = (gauge) => {
    if (gauge.state === 'loading') return { title: t('usageGauge.loading'), sub: '' };
    if (gauge.state === 'error') return { title: t('usageGauge.error.title'), sub: '' };
    // Nothing can pay for the next task: say so, never "paying from your balance".
    if (gauge.willStop && (gauge.reason === 'no_allowance' || (gauge.reason === 'outside_plan' && gauge.cantPayKnown))) {
      return { title: t(gauge.balanceUseOff ? 'usageGauge.balanceUseOff' : 'usageGauge.balanceEmpty'), sub: reasonLine(gauge) };
    }
    // The wallet's state is unknown: name the model, and claim nothing about the balance.
    if (gauge.willStop && gauge.reason === 'outside_plan') return { title: reasonLine(gauge), sub: '' };
    if (gauge.balancePays || gauge.mode === 'balance') {
      const usd = amount(gauge);
      return {
        title: !usd ? t(personal ? 'usageGauge.payingFromBalanceNoAmount' : 'usageGauge.payingFromOrgBalance')
          : t(personal ? 'usageGauge.payingFromBalance' : 'usageGauge.payingFromOrgBalanceAmount', { usd }),
        sub: reasonLine(gauge),
      };
    }
    if (!gauge.tightest) return { title: t('usageGauge.noLimits'), sub: '' };
    if (gauge.mixed && !gauge.willStop) {
      return { title: t('usageGauge.limitLeft', { window: windowName(gauge.tightest.window), left: left(gauge.tightest.fractionLeft) }), sub: mixedLine(gauge) };
    }
    return {
      title: t('usageGauge.limitLeft', { window: windowName(gauge.tightest.window), left: left(gauge.tightest.fractionLeft) }),
      sub: gauge.showTime ? t('usageGauge.moreAvailableAt', { time: gauge.time }) : '',
    };
  };
  function reasonLine(gauge) {
    if (gauge.reason === 'no_allowance') return t('usageGauge.reason.noAllowance');
    if (gauge.reason === 'outside_plan') {
      const models = names(gauge.paidModels);
      if (!models) return t(gauge.tier === 'free' ? 'usageGauge.reason.outsideFree' : 'usageGauge.reason.outsidePlan');
      const count = gauge.paidModels.filter(Boolean).length;
      return gauge.tier === 'free'
        ? t('usageGauge.reason.outsideFreeNamed', { models, count })
        : t('usageGauge.reason.outsidePlanNamed', { models, count, tier: gauge.tier });
    }
    if (gauge.reason === 'limit_spent') {
      // Free keeps the allowance's name even when auth sends it windows.
      const plan = gauge.tier !== 'free';
      if (gauge.time) return t(plan ? 'usageGauge.reason.planLimitSpentAt' : 'usageGauge.reason.limitSpentAt', { time: gauge.time });
      return t(plan ? 'usageGauge.reason.planLimitSpent' : 'usageGauge.reason.limitSpent');
    }
    return '';
  }
  /* A mixed run: which model the balance pays for, or that it can't run. */
  function mixedLine(gauge) {
    const model = names(gauge.paidModels);
    if (gauge.mixedBlocked) return t('usageGauge.reason.mixedBlocked', { model });
    // Unknown whether the balance can pay: say only that the plan doesn't cover it.
    if (!gauge.balanceCanPay && !gauge.cantPayKnown) {
      return reasonLine({ ...gauge, reason: 'outside_plan' });
    }
    return t(gauge.tier === 'free' ? 'usageGauge.reason.mixedFree' : 'usageGauge.reason.mixedPlan', { model });
  }
  return { t, left, windowName, summary, reasonLine, mixedLine, names, amount, showsMoney };
}

/* The icon: the tighter limit as a ring, with a "$" badge while the balance
   pays for some of the run; the coin alone when no limit applies to it (no
   allowance, or a model outside the plan). */
function GaugeIcon({ gauge }) {
  if (gauge.state === 'error') {
    return <span className="usage-gauge__coin is-error" aria-hidden="true">!</span>;
  }
  if (gauge.state === 'loading') {
    return (
      <svg width="20" height="20" viewBox="0 0 20 20" aria-hidden="true" className="usage-gauge__ring is-loading">
        <circle cx="10" cy="10" r={RING_R} fill="none" stroke="var(--line-2)" strokeWidth="2.4" />
      </svg>
    );
  }
  if (gauge.mode === 'balance' || gauge.reason === 'outside_plan') {
    return <span className={`usage-gauge__coin is-${gauge.tone}`} aria-hidden="true">$</span>;
  }
  const fraction = gauge.tightest ? gauge.tightest.fractionLeft : 1;
  const dash = `${Math.max(0.01, fraction * RING_C).toFixed(2)} ${RING_C.toFixed(2)}`;
  const stroke = RING_STROKE[gauge.balancePays ? gauge.limitTone : gauge.tone] || RING_STROKE.ok;
  return (
    <span className="usage-gauge__icon" aria-hidden="true">
      <svg width="20" height="20" viewBox="0 0 20 20" className="usage-gauge__ring">
        <circle
          cx="10"
          cy="10"
          r={RING_R}
          fill="none"
          stroke={fraction <= 0 && gauge.willStop ? 'var(--danger)' : 'var(--line-2)'}
          strokeWidth="2.4"
        />
        <circle
          cx="10"
          cy="10"
          r={RING_R}
          fill="none"
          stroke={stroke}
          strokeWidth="2.4"
          strokeLinecap="round"
          strokeDasharray={dash}
          transform="rotate(-90 10 10)"
        />
      </svg>
      {(gauge.balancePays || gauge.mixed) && <span className={`usage-gauge__badge is-${gauge.badgeTone}`}>$</span>}
    </span>
  );
}

/* One limit in the panel: name, share left, a thin meter, and when more is
   available once it is low. A limit waiting on a used-up one is dimmed and paused. */
function LimitRow({ limit, gauge, copy }) {
  const waiting = !!limit.waitingOn;
  const tone = waiting ? 'paused'
    : gauge.balancePays && limit.fractionLeft <= 0 ? 'quiet'
      : gauge.tightest === limit ? gauge.limitTone : 'ok';
  const low = limit.fractionLeft <= GAUGE_LOW_FRACTION;
  const time = low && gauge.tightest === limit ? gauge.time : null;
  const name = copy.windowName(limit.window);
  // Dimmed by colour, not opacity, so the reason it is paused stays readable.
  return (
    <div className="flex flex-col gap-1">
      <div className="flex justify-between text-[13px]">
        <span className={waiting ? 'text-ink-3' : 'text-ink'}>{name}</span>
        <span className={`tabular-nums font-medium ${tone === 'danger' ? 'text-danger' : tone === 'warn' ? 'text-warning-text' : waiting ? 'text-ink-3' : 'text-ink-2'}`}>
          {waiting ? copy.t('usageGauge.limitPaused') : copy.left(limit.fractionLeft)}
        </span>
      </div>
      <Meter value={limit.fractionLeft} tone={METER_TONE[tone]} label={name} valueText={waiting ? copy.t('usageGauge.waitingOn', { window: limit.waitingOn }) : undefined} className="h-1" />
      {waiting && <span className="text-[11.5px] text-ink-3">{copy.t('usageGauge.waitingOn', { window: limit.waitingOn })}</span>}
      {time && <span className="text-[11.5px] text-ink-3">{copy.t('usageGauge.moreAvailableAt', { time })}</span>}
    </div>
  );
}

/** The panel the gauge opens: what pays, both limits, the balance, and the way to Settings → Usage.
 *  `Title` is the popover's title part inside the popover, a plain element outside it. */
export function UsagePanel({ gauge, onManage, Title = 'div' }) {
  const copy = useGaugeCopy();
  const { t } = copy;
  const upgrade = useUpgradeOffer();
  const user = useAccountUser(false);
  const personal = user?.orgIsPersonal !== false;
  // Only a member who can't add funds is asked to have an admin do it, in a
  // team organization or someone else's personal one.
  const hubRead = useHubUsageContext()?.usage;
  const asksAdmin = asksAdminForFunds(hubRead);
  // Balance use is the plan owner's setting (ENG-4707), not a wallet permission.
  const billingOwner = hubRead?.isBillingOwner === true;
  const offerTier = upgrade.tier && upgrade.canOffer(upgrade.tier) ? upgrade.tier : null;
  const consoleLink = useConsoleLink();

  const outside = gauge.reason === 'outside_plan';
  // Nothing can run the next task, or one side of a comparison.
  const stops = gauge.willStop || gauge.mixedBlocked;
  let source;
  if (outside && gauge.willStop && gauge.cantPayKnown) source = t(gauge.balanceUseOff ? 'usageGauge.balanceUseOff' : 'usageGauge.balanceEmpty');
  else if (gauge.source === 'mixed') source = t(gauge.tier === 'free' ? 'usageGauge.source.freeAndBalance' : 'usageGauge.source.planAndBalance', { tier: gauge.tier });
  else if (gauge.source === 'balance') source = t(personal ? 'usageGauge.source.balance' : 'usageGauge.source.orgBalance');
  else if (gauge.source === 'plan') source = t('usageGauge.source.plan', { tier: gauge.tier });
  else source = t('usageGauge.source.free');
  let sourceSub = '';
  if (gauge.mixed && gauge.reason === null) sourceSub = copy.mixedLine(gauge);
  else if (gauge.balancePays || gauge.mode === 'balance') sourceSub = copy.reasonLine(gauge);
  else if (gauge.willStop && gauge.reason === 'limit_spent') {
    sourceSub = gauge.time ? t('usageGauge.pausedUntil', { time: gauge.time }) : t('usageGauge.paused');
  } else if (gauge.willStop) sourceSub = copy.reasonLine(gauge);

  const manage = () => {
    trackUsagePanelAction('manage_usage', gauge.tier);
    onManage?.();
  };
  const buy = () => {
    trackUsagePanelAction('upgrade', gauge.tier);
    upgrade.open(offerTier, 'usage_panel');
  };
  // The setting that would let the balance take over (ENG-4707); a team member asks an owner instead.
  const offerBalanceUse = stops && gauge.balanceUseOff && copy.showsMoney && (personal || billingOwner);
  // Money is what's missing: the shortcut to add it, for anyone allowed to.
  const offerAddFunds = stops && gauge.cantPayKnown && !gauge.balanceUseOff && copy.showsMoney && !asksAdmin && mayTakeBillingAction(hubRead, 'addFunds');
  /* Who is asked to have someone else act. With balance use off (ENG-4707),
     money alone won't help: anyone but the plan's owner asks an owner to turn
     it on. Otherwise a member who can't add funds asks an admin to. */
  const askLine = gauge.balanceUseOff
    ? (!personal && !billingOwner
      ? (gauge.balance?.empty && asksAdmin ? 'usageGauge.askOwnerBalanceUseFunds' : 'usageGauge.askOwnerBalanceUse')
      : null)
    : (asksAdmin ? 'usageGauge.askOwner' : null);
  const addFunds = () => {
    trackUsagePanelAction('add_funds', gauge.tier);
    trackBillingOpened('usage_panel');
    host.openExternal(consoleLink(usageActionUrl(USAGE_ACTIONS.addFunds, { isBillingOwner: billingOwner })));
  };
  const turnOnBalanceUse = () => {
    trackBillingOpened('balance_use_off');
    host.openExternal(consoleLink(usageActionUrl(USAGE_ACTIONS.turnOnBalanceUse, { isBillingOwner: billingOwner })));
  };

  return (
    <div className="flex flex-col">
      <div className="px-4 pt-3 pb-2.5 border-b border-t-0 border-x-0 border-solid border-line">
        <div className="text-[11px] font-medium text-ink-3">{t('usageGauge.source.label')}</div>
        <Title className="m-0 mt-0.5 text-[13.5px] font-semibold text-ink">{source}</Title>
        {sourceSub && <div className="mt-0.5 text-[12px] text-ink-3">{sourceSub}</div>}
      </div>
      {gauge.limits.length > 0 && !outside && (
        <div className="px-4 py-3 flex flex-col gap-3">
          {gauge.limits.map((limit) => (
            <LimitRow key={limit.window} limit={limit} gauge={gauge} copy={copy} />
          ))}
          {shownWindows(gauge.limits) && (
            <div className="text-[11.5px] leading-[1.45] text-ink-3">{t('usageGauge.limitsExplained', { windows: shownWindows(gauge.limits) })}</div>
          )}
        </div>
      )}
      {gauge.mixedBlocked && copy.showsMoney && (
        <div className="mx-4 mb-3 py-2 px-2.5 rounded-lg bg-danger-bg text-danger-text text-[12px] leading-[1.45]">
          {t(gauge.balanceUseOff ? 'usageGauge.mixedBlockedBalanceOffNote' : 'usageGauge.mixedBlockedNote', { model: copy.names(gauge.paidModels), other: copy.names(gauge.coveredModels) })}
        </div>
      )}
      {stops && copy.showsMoney && askLine && (
        <div className="mx-4 mb-3 py-2 px-2.5 rounded-lg bg-warning-bg text-warning-text text-[12px] leading-[1.45]">
          {t(askLine)}
        </div>
      )}
      {gauge.balance && copy.showsMoney && (
        <div className="px-4 py-2.5 flex justify-between items-baseline border-t border-b-0 border-x-0 border-solid border-line text-[13px]">
          <span className="text-ink">{t('usageGauge.balance')}</span>
          <span className={`tabular-nums font-medium ${(gauge.balancePays && gauge.tone === 'danger') || (stops && gauge.balance.empty) ? 'text-danger' : gauge.balancePays && gauge.tone === 'warn' ? 'text-warning-text' : 'text-ink'}`}>
            {formatUsd(gauge.balance.usd)}
          </span>
        </div>
      )}
      <div className="px-4 py-3 flex flex-wrap gap-2 justify-end border-t border-b-0 border-x-0 border-solid border-line">
        {offerBalanceUse && (
          <Button size="sm" variant="primary" onClick={turnOnBalanceUse}>{t('usageGauge.useBalance')}</Button>
        )}
        {offerAddFunds && (
          <Button size="sm" variant="primary" onClick={addFunds}>{t('usageGauge.addFunds')}</Button>
        )}
        {offerTier && (
          <Button size="sm" variant="subtle" onClick={buy}>{t('usageGauge.upgrade', { tier: offerTier })}</Button>
        )}
        <Button size="sm" variant={offerTier || offerBalanceUse || offerAddFunds ? 'default' : 'primary'} onClick={manage}>{t('usageGauge.manage')}</Button>
      </div>
    </div>
  );
}

/* What the panel says when usage could not be read: no figures, and a retry. */
function GaugeError({ Title = 'div' }) {
  const { t } = useTranslation('shell');
  const ctx = useHubUsageContext();
  return (
    <div className="px-4 py-3 flex flex-col gap-2">
      <Title className="m-0 text-[13.5px] font-semibold text-ink">{t('usageGauge.error.title')}</Title>
      <div className="text-[12px] text-ink-3">{t('usageGauge.error.body')}</div>
      {ctx?.refresh && (
        <div className="flex justify-end">
          <Button
            size="sm"
            variant="default"
            onClick={() => {
              trackUsagePanelAction('retry', null);
              // Past the sidecar's cache, which keeps a failed read for 15s.
              ctx.refresh({ fresh: true });
            }}
          >
            {t('usageGauge.error.tryAgain')}
          </Button>
        </div>
      )}
    </div>
  );
}

/* The popover around a trigger, shared by the ring and the bar. */
function GaugePopover({ gauge, from, onManage, side, align, renderTrigger }) {
  const [open, setOpen] = useState(false);
  const copy = useGaugeCopy();
  const { title, sub } = copy.summary(gauge);
  const label = copy.t('usageGauge.ariaLabel', { summary: sub ? `${title}. ${sub}` : title });
  const ready = gauge.state === 'ready';
  const opens = ready || gauge.state === 'error';
  // A click while usage is still loading does nothing, rather than opening the
  // panel on its own once the read answers.
  const onOpenChange = (next) => {
    if (next && !opens) return;
    setOpen(next);
    if (next && ready) {
      trackUsagePanelOpened({ mode: gauge.mode, tier: gauge.tier, tone: gauge.tone, balancePays: gauge.balancePays, reason: gauge.reason, from });
    } else if (next) {
      trackUsagePanelOpened({ mode: 'error', from });
    }
  };
  const tooltip = (
    <span className="flex flex-col">
      <span className="font-semibold">{title}</span>
      {sub && <span className="opacity-80">{sub}</span>}
    </span>
  );
  return (
    <Popover.Root open={open && opens} onOpenChange={onOpenChange}>
      <Tooltip content={tooltip} side={side === 'right' ? 'right' : 'top'}>
        <Popover.Trigger render={renderTrigger({ label, open: open && opens })} />
      </Tooltip>
      <Popover.Portal>
        <Popover.Positioner side={side} align={align} sideOffset={10} style={{ zIndex: 90 }}>
          <Popover.Popup
            className="bg-surface rounded-[14px] shadow-sh-popup overflow-hidden outline-none font-body"
            style={{ width: 'min(300px, 92vw)' }}
          >
            {gauge.state === 'error' && <GaugeError Title={Popover.Title} />}
            {ready && (
              <UsagePanel
                gauge={gauge}
                Title={Popover.Title}
                onManage={() => {
                  setOpen(false);
                  onManage?.();
                }}
              />
            )}
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}

/** The ring in the collapsed rail. Renders nothing when there is no gauge. */
export function UsageGaugeRail({ onManage }) {
  const gauge = useUsageGauge();
  if (!gauge) return null;
  return (
    <GaugePopover
      gauge={gauge}
      from="rail"
      onManage={onManage}
      side="right"
      align="end"
      renderTrigger={({ label, open }) => (
        <button
          type="button"
          className={`icon-btn sidebar-rail__btn usage-gauge__rail-btn [-webkit-app-region:no-drag]${open ? ' !bg-surface-2' : ''}`}
          aria-label={label}
        >
          <GaugeIcon gauge={gauge} />
        </button>
      )}
    />
  );
}

/** The bar above the account row in the wide sidebar. Renders nothing when there is no gauge. */
export function UsageGaugeBar({ onManage }) {
  const gauge = useUsageGauge();
  const copy = useGaugeCopy();
  if (!gauge) return null;
  const { title: fullTitle, sub } = copy.summary(gauge);
  // The bar is narrow: while the balance pays it names the balance and the badge says the rest.
  const usd = gauge.state === 'ready' ? copy.amount(gauge) : null;
  const title = gauge.state === 'ready' && gauge.balancePays
    ? (usd ? copy.t('usageGauge.balanceShort', { usd }) : copy.t('usageGauge.balanceShortPaying'))
    : fullTitle;
  const showMeter = gauge.state === 'ready' && gauge.mode === 'limits' && !!gauge.tightest && gauge.reason !== 'outside_plan';
  const tone = gauge.balancePays ? gauge.limitTone : gauge.tone;
  return (
    <div className="px-2 pb-1">
      <GaugePopover
        gauge={gauge}
        from="sidebar"
        onManage={onManage}
        side="top"
        align="start"
        renderTrigger={({ label, open }) => (
          <button
            type="button"
            className={`usage-gauge__bar [-webkit-app-region:no-drag]${open ? ' bg-surface-2' : ''}`}
            aria-label={label}
          >
            <span className="flex justify-between items-center gap-2 w-full text-[12px]">
              <span className="text-ink-2 font-medium truncate">{title}</span>
              {(gauge.balancePays || gauge.mixed) && <span className={`usage-gauge__badge is-inline is-${gauge.badgeTone}`} aria-hidden="true">$</span>}
            </span>
            {showMeter && (
              <Meter
                value={gauge.tightest.fractionLeft}
                tone={METER_TONE[tone]}
                label={title}
                className={gauge.tightest.fractionLeft <= 0 && gauge.willStop ? 'h-1 bg-danger' : 'h-1'}
              />
            )}
            {sub && <span className="text-[11.5px] text-ink-3 truncate w-full text-left">{sub}</span>}
          </button>
        )}
      />
    </div>
  );
}
