/*
 * A work item's progress on its Inbox row: one bar segment per agent of its
 * kind of work, then the current agent and its step, with Build's parts
 * count. The side bar's groups and Work items draw the same line; the side
 * bar wraps a long step onto a second line, and Work items cuts it short.
 */
import { useTranslation } from '../../../lib/i18n';
import './progress.css';
import { barLabel, progressLabel, type Translate } from './inboxLabels';
import type { InboxEntry } from './inboxModel';

/* Whether the row draws a progress line: a bar, a label, or both. */
export function showsProgress(t: Translate, entry: InboxEntry): boolean {
  return entry.progress.segments.length > 0 || progressLabel(t, entry) !== null;
}

export function ProgressLine({ entry, wrap = false }: { entry: InboxEntry; wrap?: boolean }) {
  const { t } = useTranslation('factoryInbox');
  if (!showsProgress(t, entry)) return null;
  const { segments } = entry.progress;
  const label = progressLabel(t, entry);
  const bar = segments.length > 0 ? barLabel(t, segments) : null;
  return <span className="factory-progress" data-progress-line="" data-wrap={wrap ? '' : undefined}>
    {bar && <span className="factory-progress-bar" role="img" aria-label={bar} title={bar}>
      {segments.map(segment => <i key={segment.agent} data-state={segment.state} />)}
    </span>}
    {label && <span className="factory-progress-label" title={label}>{label}</span>}
  </span>;
}
