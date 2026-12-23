import { Check, CircleAlert } from 'lucide-react';
import { marked } from 'marked';
import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from '../../../lib/i18n';
import { splitFileText } from '../../components/markdown/markdownEditorText';
import Button from '../../components/ui/Button';
import { Icon } from '../../components/ui/Icon';
import { agentTitle } from '../agents/agentsLabels';
import { markdownHeadings } from '../library/markdownHeadings';
import { readVersion, type PageSummary, type PageVersionDetail } from '../library/pages';
import { useVersionLabels } from '../library/versionLabels';
import { PanelCard } from '../parts';
import { PageGlyph } from '../parts/glyphs';
import { useFindingsSync } from '../library/useFindingsSync';
import { dateTitle, stepTimeLabel } from './inboxLabels';
import type { InboxAgent } from './inboxModel';
import { useNow } from './useNow';
import { versionAgent } from './workItemView';

export type OpenFinding = (page: PageSummary, line?: number) => void;

function documentSections(body: string) {
  const { text, separator } = splitFileText(body);
  const headings = markdownHeadings(text, separator, { frontmatter: true, ignoreComments: true });
  const lines = text.split(separator);
  let inFindings = false;
  return headings.flatMap((heading, index) => {
    if (heading.level <= 2) inFindings = heading.level === 2 && heading.label === 'Findings';
    const stage = heading.level === 3 && inFindings;
    if (!stage && !(heading.level === 2 && ['Signed plan', 'Decisions', 'Change log'].includes(heading.label))) return [];
    // Decisions can have a list under each stage, and hand-offs are timestamped
    // paragraphs. Old documents also use plain lists for their change log.
    let next = index + 1;
    while (next < headings.length && headings[next].level > heading.level) next++;
    const content = lines.slice(heading.line, (headings[next]?.line ?? lines.length + 1) - 1).join('\n');
    const tokens = marked.lexer(content);
    const blocks = stage ? tokens.filter(token => token.type === 'heading' && token.depth === 4).length : 0;
    const count = heading.label === 'Signed plan' ? 0 : blocks || tokens.reduce((sum, token) => {
      if (token.type === 'list') return sum + token.items.length;
      if (heading.label === 'Change log' && token.type === 'paragraph'
        && /^\*\*\d{4}-\d\d-\d\d \d\d:\d\d\*\* · /.test(token.text)) return sum + 1;
      return sum;
    }, 0);
    return [{ ...heading, count, stage }];
  });
}

interface Props {
  page: PageSummary;
  workItemId: string;
  ticket?: string;
  agents: readonly InboxAgent[];
  onOpenFinding: OpenFinding;
  refresh?: number;
  visible?: boolean;
  connected?: boolean;
}

export function WorkItemFindings({ page, workItemId, ticket, agents, onOpenFinding, refresh, visible = true, connected = true }: Props) {
  const { t, i18n } = useTranslation('factoryInbox');
  const { t: library } = useTranslation('factoryLibrary');
  const [version, setVersion] = useState<PageVersionDetail | null>(null);
  const { state: sync, failure } = useFindingsSync(ticket ? workItemId : null, page.page_id, page.head_version, visible, connected, ticket, refresh);
  const now = useNow();
  useEffect(() => {
    const controller = new AbortController();
    readVersion(page.page_id, page.head_version, controller.signal).then(detail => {
      if (!controller.signal.aborted) setVersion(detail);
    }).catch(() => { if (!controller.signal.aborted) setVersion(null); });
    return () => controller.abort();
  }, [page.page_id, page.head_version]);
  const latest = version?.page_id === page.page_id && version.version === page.head_version ? version : null;
  const sections = useMemo(() => documentSections(latest?.body_markdown ?? ''), [latest]);
  const labels = useVersionLabels({ agent: page.writer_name ?? null, writerSessionId: page.writer_session_id });
  const agent = latest?.actor.kind === 'session' && versionAgent(latest, new Map(agents.map(row => [row.session_id, row])));
  const author = agent ? agentTitle(t, agent) : latest && labels.who(latest);
  // Creating the work item seeds version one under its owner before anyone edits the document.
  const seeded = latest?.version === 1 && latest.base_version === null && latest.actor.kind === 'user';
  const location = !ticket ? library('findingsSync.local') : sync?.document_url
    ? t('workItemPage.findings.linked', { ticket }) : library('findingsSync.localTicket', { ticket });
  const savedAt = latest?.created_at ?? page.updated_at;
  const date = stepTimeLabel(savedAt, now, i18n.language);
  const status = ticket && failure ? 'unavailable' : sync?.state;
  const syncLabel = status && status !== 'local' ? library('findingsSync.' + (status === 'conflict' ? 'newer' : status)) : null;
  const sectionLabels: Record<string, string> = { 'Signed plan': 'plan', 'Decisions': 'decisions', 'Change log': 'log' };
  return <PanelCard title={t('workItemPage.cards.findings')}>
    <button type="button" className="factory-wi-findings__row" onClick={() => onOpenFinding(page)}>
      <Icon of={PageGlyph} size={14} className="factory-wi-findings__icon" />
      <span className="factory-wi-findings__title">{page.title}</span>
      <span className="factory-wi-findings__meta">{location}{syncLabel && <>
        <span aria-hidden="true">·</span>
        <span className="factory-wi-findings__status" data-state={status}>
          {status === 'synced' && <Icon of={Check} size={12} />}
          {status === 'unavailable' && <Icon of={CircleAlert} size={12} />}
          {syncLabel}
        </span>
      </>}</span>
      <time className="factory-wi-findings__meta" dateTime={savedAt} title={dateTitle(savedAt, i18n.language)}>
        {seeded ? <>{t('workItemPage.properties.created')} · {date}</>
          : author ? t('workItemPage.findings.changedBy', { author, date }) : date}
      </time>
    </button>
    {sections.length > 0 && <ul className="factory-wi-findings__sections">
      {sections.map(section => <li key={section.line}><Button variant="link" onClick={() => onOpenFinding(page, section.line)}>
        {section.stage ? t('workItemPage.findings.stage', { stage: section.label })
          : t('workItemPage.findings.' + sectionLabels[section.label])}
        {section.count > 0 && <span> {section.count}</span>}
      </Button></li>)}
    </ul>}
  </PanelCard>;
}
