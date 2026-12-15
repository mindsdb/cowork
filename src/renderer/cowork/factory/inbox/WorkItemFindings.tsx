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
import { findingDate, fullDateTime, type Translate } from './inboxLabels';
import type { InboxAgent } from './inboxModel';
import { useNow } from './useNow';
import { otherPane, pageAgent } from './workItemView';

/* How a page opens from the work item's page: in this pane, or with ⌘ or
   Ctrl in the other one. */
export type OpenFinding = (page: PageSummary, otherPane: boolean) => void;

/* The agent that wrote the page, named as the Activity line names it
   (pageAgent): as its row in the agents list names it, or by the name and
   flow agent the page recorded once the agent left the list, else by the
   page's writer alone. */
function writerName(t: Translate, page: PageSummary, agents: ReadonlyMap<string, InboxAgent>): string | null {
  const agent = pageAgent(page, agents);
  return agent ? agentTitle(t, agent) : page.writer_name || null;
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
  const bySession = new Map(agents.map(agent => [agent.session_id, agent]));
  return <PanelCard title={t('workItemPage.cards.findings')} count={pages.length}
    countLabel={t('workItemPage.findings.count', { count: pages.length })}>
    <ul className="factory-wi-findings" aria-label={t('workItemPage.findings.list')}>
      {pages.map(page => {
        const writer = writerName(t, page, bySession);
        const date = findingDate(t, page.updated_at, now, locale);
        const label = writer ? t('workItemPage.findings.rowBy', { title: page.title, agent: writer, date })
          : t('workItemPage.findings.row', { title: page.title, date });
        return <li key={page.page_id}>
          <button type="button" className="factory-wi-findings__row" aria-label={label}
            onClick={event => onOpenFinding(page, otherPane(event))}>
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
