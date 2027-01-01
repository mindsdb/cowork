import { useLiveAnnouncement } from '../hooks/useLiveAnnouncement';
import LipFrame from './LipFrame';
import { host } from '../../platform/host';
import { trackBillingOpened, trackUsagePanelAction } from '../lib/analytics';
import { planOf } from '../lib/subscriptionPlan';
import { usageActionUrl } from '../lib/usageWarnings';
import { useConsoleLink } from '../hooks/useConsoleLink';
import { billingActions } from '../lib/billingLinks';
import { useUsageBarDismiss } from '../lib/usageBarDismiss';
import { useUsageActions } from '../hooks/useUpgradeOffer';
import { useAccountUser } from '../hooks/useAccountUser';
import { useHubUsageContext } from '../lib/hubUsageContext';

// The usage bar above the chat input (ENG-1782): a tab tucked behind the
// composer's top edge, so it reads as part of the input rather than a system
// message in the conversation. One line of copy, inline actions that open the
// MindsHub console, and a close button. For warnings the person can still act
// on before hitting a limit; what happens DURING a task goes in the chat
// (ChatView's UsageAlertCard).

// `dismissKey` narrows a dismissal to one step of a band the resource sits in
// as it drains; everything else is dismissed by kind.
const keyOf = (d) => d.dismissKey ?? d.kind;

// `usageKnown`: the poll has answered and nothing, for any pick, is worth
// warning about. Only then is an empty bar "healthy", which is when closed
// warnings are forgotten. `onViewUsage`: where the surface can open Settings →
// Usage, View usage goes there instead of to the console.
export default function UsageBar({ warning, isBillingOwner = false, usageKnown = false, trigger = 'usage_notice', onViewUsage = null }) {
  const consoleLink = useConsoleLink();
  // The usage context's organization is known before any warning can show;
  // the account hook resolves after the first paint and would read the shared
  // key for a moment, flashing a warning already closed in this organization.
  const accountOrg = useAccountUser(false)?.orgId ?? null;
  const hubUsage = useHubUsageContext();
  const organizationId = hubUsage?.organizationId ?? accountOrg;
  const [dismissed, dismiss] = useUsageBarDismiss({
    scope: organizationId,
    // Closed warnings are forgotten once the bar is empty. Not while a warning
    // is up, even one the person has closed, or "healthy" would just mean
    // "closed".
    resetWhenClear: usageKnown && !warning,
  });
  // A plan upgrade on the bar (ENG-4186) shows only where one can be bought.
  const usageActions = useUsageActions();
  const shown = warning && !dismissed.includes(keyOf(warning)) ? warning : null;

  // Announcing happens in a permanently mounted region, not through a role on
  // the bar: aria-live announces content CHANGES, so the region has to be in
  // the DOM and empty first (same rule as AskUserCard). Polite, not assertive:
  // the allowance is worth saying at the next pause, never worth cutting into
  // a sentence.
  const announce = shown ? `${shown.title}. ${shown.body}` : '';
  const announcement = useLiveAnnouncement(announce);
  const live = <div className="sr-only" role="status" aria-live="polite">{announcement}</div>;

  if (!shown) return live;
  const run = (a) => {
    if (usageActions.isUpgrade(a)) {
      usageActions.openUpgrade(a, 'usage_bar');
      return;
    }
    if (a.key === 'viewUsage' && onViewUsage) {
      trackUsagePanelAction('view_usage', planOf(hubUsage?.usage)?.tier ?? null, 'composer_banner');
      onViewUsage();
      return;
    }
    trackBillingOpened(a.key === 'turnOnBalanceUse' ? 'balance_use_off' : trigger);
    host.openExternal(consoleLink(usageActionUrl(a, { isBillingOwner })));
  };
  const [primary, secondary, ...overflow] = usageActions.visible(billingActions(shown.actions))
    .map((a) => ({ label: a.label, onClick: () => run(a) }));
  return (
    <>
      {live}
      <LipFrame
        data-usage-notice={shown.kind}
        tone={shown.tone === 'info' ? 'neutral' : shown.tone || 'warning'}
        title={shown.title}
        body={shown.body}
        actions={{ primary, secondary, overflow }}
        onDismiss={() => dismiss(keyOf(shown))}
      />
    </>
  );
}
