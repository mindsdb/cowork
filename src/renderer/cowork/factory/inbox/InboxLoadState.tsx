/*
 * The Inbox's load states, in the words the lists use: first load, a load
 * error with Retry, empty, and stale while the stream reconnects.
 */
import { useTranslation } from '../../../lib/i18n';
import Alert from '../../components/ui/Alert';
import Button from '../../components/ui/Button';
import { StaleBar } from '../StaleBar';
import type { InboxLoad } from './useFactoryInbox';

/* A stale line's two keys: with the last load's time, and without one. */
export interface StaleKeys { asOf: string; lastLoaded: string }

const INBOX_STALE: StaleKeys = { asOf: 'load.staleAsOf', lastLoaded: 'load.stale' };
/* The Work items list's stale words, as W-Conn writes them. */
export const LIST_STALE: StaleKeys = { asOf: 'load.listStaleAsOf', lastLoaded: 'load.listStale' };
/* A work item page's stale words, as ST-Pages' work item cell writes them:
   when it last loaded, and that answers wait. */
export const PAGE_STALE: StaleKeys = { asOf: 'load.pageStaleAsOf', lastLoaded: 'load.pageStale' };

export function staleLine(t: (key: string, vars?: Record<string, unknown>) => string, load: InboxLoad, locale: string,
  keys: StaleKeys = INBOX_STALE): string {
  const time = load.syncedAt === null ? null
    : new Date(load.syncedAt).toLocaleTimeString(locale, { hour: 'numeric', minute: '2-digit' });
  return time ? t(keys.asOf, { time }) : t(keys.lastLoaded);
}

/* The side bar's line: loading, the error with Retry, empty, or stale. With
   startShortcut, which Factory passes once New work item is on the build, the
   empty line also says how to open it. showStale={false} leaves the stale
   bar to another view, as the side bar does while the Work items list shows
   its own. `staleKeys` words the stale bar, the side bar's own by default. */
export function InboxLoadLine({ load, hasEntries, startShortcut, showStale = true, staleKeys = INBOX_STALE }: {
  load: InboxLoad; hasEntries: boolean; startShortcut?: string; showStale?: boolean; staleKeys?: StaleKeys;
}) {
  const { t, i18n } = useTranslation('factoryInbox');
  if (load.loading) return <p role="status" className="m-0 px-1 text-xs text-ink-3">{t('load.loading')}</p>;
  if (load.failed && !load.snapshot) {
    return <Alert variant="danger" role="alert"
      actions={<Button size="xs" variant="subtle" onClick={load.retry}>{t('load.retry')}</Button>}>
      {t('load.error')}
    </Alert>;
  }
  return <>
    {load.stale && showStale && <StaleBar>{staleLine(t, load, i18n.language, staleKeys)}</StaleBar>}
    {/* The canvas's empty line, 10px in from the list's rule and 14px below it: "No work items
        yet." at 13px weight 500 in the ink, and "how to start one" 7px under it at 12px in the
        muted ink (ST-Lists stacks the two in a column with a 7px gap). */}
    {load.snapshot && !hasEntries && <p className="m-0 mt-3.5 flex flex-col gap-[7px] px-2.5 leading-normal">
      <span className="block text-[13px] font-medium text-ink">{t('load.empty')}</span>
      {startShortcut && <span className="block text-[12px] text-ink-3">{t('load.emptyStart', { shortcut: startShortcut })}</span>}
    </p>}
  </>;
}
