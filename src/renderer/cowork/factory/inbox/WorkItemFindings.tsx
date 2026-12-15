/*
 * A work item's Findings card: every Library page of the work item but its
 * Description (workItemFindings), newest first, in one card under the
 * agents. A row shows the page's title, and under it the agent that wrote it
 * and its date, "Review · today, 4:38 PM". The head counts the pages. A row
 * opens the page in this pane, or with ⌘ or Ctrl in the other one. A work
 * item with no such page draws no card.
 */
import { useTranslation } from '../../../lib/i18n';
import { Icon } from '../../components/ui/Icon';
import { agentTitle } from '../agents/agentsLabels';
import type { PageSummary } from '../library/pages';
import { PanelCard } from '../parts';
import { PageGlyph } from '../parts/glyphs';
import { clockTime, type Translate } from './inboxLabels';
import type { InboxAgent } from './inboxModel';
import { useNow } from './useNow';
import type { OpenFinding } from './WorkItemAgents';

const DAY = 24 * 60 * 60_000;

/* The full date and time a date's `title` carries: "Tuesday, December 15,
   2026 at 4:38 PM". */
export function fullDateTime(at: string, locale: string): string {
  return new Date(at).toLocaleString(locale, { dateStyle: 'full', timeStyle: 'short' });
}

/* A page's date: "today, 4:38 PM" today, "Sat, Dec 12" within the past
   week, "Dec 5" earlier this year, and "Dec 5, 2025" before it. */
export function findingDate(t: Translate, at: string, now: number, locale: string): string {
  const when = new Date(at);
  const today = new Date(now);
  if (when.toDateString() === today.toDateString()) return t('workItemPage.findings.today', { time: clockTime(at, locale) });
  if (now - when.getTime() < 6 * DAY) return when.toLocaleDateString(locale, { weekday: 'short', month: 'short', day: 'numeric' });
  if (when.getFullYear() === today.getFullYear()) return when.toLocaleDateString(locale, { month: 'short', day: 'numeric' });
  return when.toLocaleDateString(locale, { month: 'short', day: 'numeric', year: 'numeric' });
}

/* The agent that wrote the page, named as its row in the agents list names
   it, or by the page's own writer once the agent left the list. */
function writerName(t: Translate, page: PageSummary, agents: readonly InboxAgent[]): string | null {
  const agent = agents.find(candidate => candidate.session_id === page.writer_session_id);
  if (agent) return agentTitle(t, agent);
  if (page.writer_flow_agent) return agentTitle(t, { flow_agent: page.writer_flow_agent, name: page.writer_name || page.writer_flow_agent });
  return page.writer_name || null;
}

export interface WorkItemFindingsProps {
  pages: readonly PageSummary[];
  agents: readonly InboxAgent[];
  onOpenFinding: OpenFinding;
}

export function WorkItemFindings({ pages, agents, onOpenFinding }: WorkItemFindingsProps) {
  const { t, i18n } = useTranslation('factoryInbox');
  const now = useNow();
  if (pages.length === 0) return null;
  const locale = i18n.language;
  return <PanelCard title={t('workItemPage.cards.findings')} count={pages.length}>
    <ul className="factory-wi-findings" aria-label={t('workItemPage.findings.list')}>
      {pages.map(page => {
        const writer = writerName(t, page, agents);
        const date = findingDate(t, page.updated_at, now, locale);
        const label = writer ? t('workItemPage.findings.rowBy', { title: page.title, agent: writer, date })
          : t('workItemPage.findings.row', { title: page.title, date });
        return <li key={page.page_id}>
          <button type="button" className="factory-wi-findings__row" aria-label={label}
            onClick={event => onOpenFinding(page, event.metaKey || event.ctrlKey)}>
            <Icon of={PageGlyph} size={14} className="factory-wi-findings__icon" />
            <span className="factory-wi-findings__title">{page.title}</span>
            <span className="factory-wi-findings__meta">
              {writer && <><span className="factory-wi-findings__writer">{writer}</span><span aria-hidden="true">·</span></>}
              <time dateTime={page.updated_at} title={fullDateTime(page.updated_at, locale)}>{date}</time>
            </span>
          </button>
        </li>;
      })}
    </ul>
  </PanelCard>;
}
