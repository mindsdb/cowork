import { host } from '../../platform/host';
import { trackBillingOpened, trackUsagePanelAction } from '../lib/analytics';
import { planOf } from '../lib/subscriptionPlan';
import { usageActionUrl, type UsageAction } from '../lib/usageWarnings';
import { billingActions } from '../lib/billingLinks';
import { useConsoleLink } from './useConsoleLink';
import { useUsageActions } from './useUpgradeOffer';
import { useHubUsageContext } from '../lib/hubUsageContext';
import type { CalloutAction } from '../components/UsageCallout';

/**
 * Turns a usage warning's actions into UsageCallout links, so chat and Code
 * offer the same steps and open them the same way. `surface` tags billing
 * analytics ('code'); `placement` tags upgrade offers.
 */
export function useUsageActionLinks({ isBillingOwner = false, trigger = 'usage_notice', surface, placement = 'usage_bar', onViewUsage = null }: {
  isBillingOwner?: boolean;
  trigger?: string;
  surface?: 'code';
  placement?: 'usage_bar' | 'code_composer';
  onViewUsage?: (() => void) | null;
} = {}) {
  const consoleLink = useConsoleLink();
  const hubUsage = useHubUsageContext();
  // A plan upgrade shows only where one can be bought (ENG-4186).
  const usageActions = useUsageActions();
  return (actions: readonly UsageAction[] | null | undefined): CalloutAction[] => usageActions.visible(billingActions(actions)).map((a) => ({
    key: a.key,
    label: a.label,
    onClick: () => {
      if (usageActions.isUpgrade(a)) {
        // Literal placements, so analytics.test can check each against UPGRADE_PLACEMENTS.
        if (placement === 'code_composer') usageActions.openUpgrade(a, 'code_composer');
        else usageActions.openUpgrade(a, 'usage_bar');
        return;
      }
      if (a.key === 'viewUsage' && onViewUsage) {
        // Counted as chat's banner only; Code's View usage was never tracked.
        if (!surface) trackUsagePanelAction('view_usage', planOf(hubUsage?.usage)?.tier ?? null, 'composer_banner');
        onViewUsage();
        return;
      }
      const billingTrigger = a.key === 'turnOnBalanceUse' ? 'balance_use_off' : trigger;
      if (surface) trackBillingOpened(billingTrigger, surface);
      else trackBillingOpened(billingTrigger);
      host.openExternal(consoleLink(usageActionUrl(a, { isBillingOwner })));
    },
  }));
}
