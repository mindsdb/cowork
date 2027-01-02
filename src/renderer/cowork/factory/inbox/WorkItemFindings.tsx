import { marked } from 'marked';
import { useEffect, useMemo, useState } from 'react';
import type { FlowAgent } from '../../../../shared/factory-contract';
import { useTranslation } from '../../../lib/i18n';
import { ItemActivator } from '../../components/collection/itemParts';
import { splitFileText } from '../../components/markdown/markdownEditorText';
import Button from '../../components/ui/Button';
import { Icon } from '../../components/ui/Icon';
import { agentTitle } from '../agents/agentsLabels';
import { LinearSyncChip } from '../library/LinearSyncChip';
import { linearSyncStatus } from '../library/linearSyncStatus';
import { markdownHeadings } from '../library/markdownHeadings';
import { usePageEditBase } from '../library/PageEditor';
import { readVersion, type PageSummary, type PageVersionDetail } from '../library/pages';
import { useVersionLabels } from '../library/versionLabels';
import { PanelCard } from '../parts';
import { PageGlyph } from '../parts/glyphs';
import { useFindingsSync } from '../library/useFindingsSync';
import { retryFindingsSync } from '../workItems';
import { dateTitle, stepTimeLabel } from './inboxLabels';
import type { InboxAgent } from './inboxModel';
import { useNow } from './useNow';
import { versionAgent } from './workItemView';

export type OpenFinding = (page: PageSummary, line?: number) => void;

/* Each stage's heading, as the sidecar writes it on the page. */
export const STAGE_HEADINGS: ReadonlyMap<string, FlowAgent> = new Map<string, FlowAgent>([
  ['Plan', 'start_work'], ['Build', 'build'], ['Debug', 'debug'], ['Review', 'review'], ['Answer', 'answer'], ['PR review', 'pr_review'],
]);
/* A numbered session's heading, as the sidecar writes it on the page. */
const SESSION_HEADING = /^Session ([1-9]\d*)$/;

/* The page's sections that the card links, in the page's order. A stage's own
   section is `## <Stage>`, and a session's is `## Session <number>`. Only one
   that wrote a report has it. An older page holds its stages under
   `## Findings`, beside the signed plan and the decisions. A stage that is in
   both places links to its own section alone, so no two links share a name. */
function documentSections(body: string) {
  const { text, separator } = splitFileText(body);
  const headings = markdownHeadings(text, separator, { frontmatter: true, ignoreComments: true });
  const lines = text.split(separator);
  const own = new Set(headings.filter(({ level, label }) => level === 2 && (STAGE_HEADINGS.has(label) || SESSION_HEADING.test(label)))
    .map(heading => heading.label));
  let inFindings = false;
  return headings.flatMap((heading, index) => {
    if (heading.level <= 2) inFindings = heading.level === 2 && heading.label === 'Findings';
    if (heading.level === 2 && own.has(heading.label)) return [{ ...heading, count: 0, stage: true }];
    const stage = heading.level === 3 && inFindings;
    if (stage && own.has(heading.label)) return [];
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
  const { state: sync, failure, busy, run } = useFindingsSync(ticket ? workItemId : null, page.page_id, page.head_version, visible,
    connected, ticket, refresh);
  const openEditBase = usePageEditBase(page.page_id);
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
  const location = !ticket ? library('linearSync.onlyHere') : sync?.document_url
    ? t('workItemPage.findings.linked', { ticket }) : library('findingsSync.localTicket', { ticket });
  const savedAt = latest?.created_at ?? page.updated_at;
  const date = stepTimeLabel(savedAt, now, i18n.language);
  /* The edit is behind Linear only when the version both sides hold came from there, as the page's own line reads it. */
  const headFromLinear = latest?.actor.provider === 'linear' && latest.version === sync?.common_version;
  const hasStatus = Boolean(ticket) && (failure !== null || busy || (sync !== null && sync.state !== 'local'));
  const status = hasStatus ? linearSyncStatus({
    kind: 'findings', sync, failure, busy, blocked: !connected, editBase: headFromLinear ? openEditBase : undefined,
  }) : null;
  const stageName = (heading: string) => {
    const stage = STAGE_HEADINGS.get(heading);
    if (stage) return library('writers.' + stage);
    const number = SESSION_HEADING.exec(heading)?.[1];
    return number ? t('agents.sub_session_numbered', { number }) : heading;
  };
  const sectionLabels: Record<string, string> = { 'Signed plan': 'plan', 'Decisions': 'decisions', 'Change log': 'log' };
  return <PanelCard title={t('workItemPage.cards.findings')}>
    <div className="factory-wi-findings__row">
      <Icon of={PageGlyph} size={14} className="factory-wi-findings__icon" />
      <ItemActivator className="factory-wi-findings__title" onActivate={() => onOpenFinding(page)}>{page.title}</ItemActivator>
      <span className="factory-wi-findings__meta">{location}{status && <>
        <span aria-hidden="true">·</span>
        {/* While a retry runs it ignores a click, or the second press of a double click would open the page. */}
        <LinearSyncChip place="card" title={page.title} status={status} onOpen={busy ? undefined : () => onOpenFinding(page)}
          onAct={() => void run(() => retryFindingsSync(workItemId))} />
      </>}</span>
      {/* The time sits above the title's stretched button to show its full date, so it opens the page itself. */}
      <span role="presentation" className="factory-wi-findings__meta factory-wi-findings__time" onClick={() => onOpenFinding(page)}>
        <time dateTime={savedAt} title={dateTitle(savedAt, i18n.language)}>
          {seeded ? <>{t('workItemPage.properties.created')} · {date}</>
            : author ? t('workItemPage.findings.changedBy', { author, date }) : date}
        </time>
      </span>
    </div>
    {sections.length > 0 && <ul className="factory-wi-findings__sections">
      {sections.map(section => <li key={section.line}><Button variant="link" onClick={() => onOpenFinding(page, section.line)}>
        {section.stage ? t('workItemPage.findings.stage', { stage: stageName(section.label) })
          : t('workItemPage.findings.' + sectionLabels[section.label])}
        {section.count > 0 && <span> {section.count}</span>}
      </Button></li>)}
    </ul>}
  </PanelCard>;
}
