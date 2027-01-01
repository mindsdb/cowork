import { RefreshCw } from 'lucide-react';
import { useRef, useState } from 'react';
import type { InboxSyncResponse, SyncResult } from '../../../../shared/factory-contract';
import { currentLocale, useTranslation } from '../../../lib/i18n';
import { useOrgMode } from '../../../lib/orgMode';
import Button from '../../components/ui/Button';
import { Icon } from '../../components/ui/Icon';
import { Tooltip } from '../../components/ui/Tooltip';
import { syncInbox } from '../workItems';
import type { Translate } from './inboxLabels';

function totals(results: SyncResult[], provider: SyncResult['provider']) {
  const counts = { added: 0, updated: 0, changed: 0 };
  for (const result of results) {
    if (result.provider !== provider) continue;
    counts.added += result.added;
    counts.updated += result.updated;
    counts.changed += result.status_changed;
  }
  return counts;
}

export function syncSummary(t: Translate, { results }: InboxSyncResponse): string {
  const tickets = totals(results, 'linear');
  const reviews = totals(results, 'github');
  const lines = new Set<string>();
  if (tickets.updated || tickets.changed || reviews.updated || reviews.changed) {
    lines.add(t('sync.tickets', tickets));
    lines.add(t('sync.reviews', reviews));
  } else if (tickets.added && reviews.added) {
    lines.add(t('sync.both', { tickets: tickets.added, reviews: reviews.added }));
  } else if (tickets.added || reviews.added) {
    lines.add(t(tickets.added ? 'sync.addTickets' : 'sync.addReviews', { count: tickets.added || reviews.added }));
  }
  for (const result of results) {
    for (const notice of result.notices) {
      const provider = result.provider === 'linear' ? 'Linear' : 'GitHub';
      lines.add(t('sync.' + notice.code, {
        project: result.project, provider, subject: notice.subject, projects: new Intl.ListFormat(currentLocale(), { type: 'conjunction' }).format(notice.projects),
      }));
    }
  }
  return lines.size ? [...lines].join(' ') : t('sync.unchanged');
}

export function useInboxSync(releaseList: (list: string) => void) {
  const { t } = useTranslation('factoryInbox');
  const org = useOrgMode();
  const running = useRef(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<InboxSyncResponse | 'failed' | null>(null);

  async function press() {
    if (org || running.current) return;
    running.current = true;
    setBusy(true);
    setResult(null);
    try {
      const answer = await syncInbox();
      setResult(answer);
      /* A click holds the list at its previous snapshot while the pointer is over it. */
      releaseList('work-items');
    } catch {
      setResult('failed');
    } finally {
      running.current = false;
      setBusy(false);
    }
  }

  const button = !org && <Tooltip content={t('sync.tip')}>
    <Button size="sm" variant="subtle" onClick={press} aria-busy={busy} disabled={busy} focusableWhenDisabled>
      <Icon of={RefreshCw} size={14} className={busy ? 'animate-spin' : undefined} />
      {t(busy ? 'sync.busy' : 'sync.button')}
    </Button>
  </Tooltip>;
  const summary = !org && result && <div className="factory-inbox-sync-result" role="status">
    {result === 'failed' ? t('sync.failed') : syncSummary(t, result)}
  </div>;
  return { button, summary };
}
