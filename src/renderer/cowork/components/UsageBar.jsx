import { useLiveAnnouncement } from '../hooks/useLiveAnnouncement';
import UsageCallout from './UsageCallout';
import { useUsageActionLinks } from '../hooks/useUsageActionLinks';
import { useUsageBarDismiss } from '../lib/usageBarDismiss';
import { useTranslation } from '../../lib/i18n';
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
  const { t } = useTranslation('shell');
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
  const actionLinks = useUsageActionLinks({ isBillingOwner, trigger, onViewUsage });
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
  return (
    <>
      {live}
      <UsageCallout
        data-usage-notice={shown.kind}
        tone={shown.tone}
        title={shown.title}
        body={shown.body}
        actions={actionLinks(shown.actions)}
        onDismiss={() => dismiss(keyOf(shown))}
        dismissLabel={t('ui.toast.dismiss')}
      />
    </>
  );
}
