/*
 * A Library page's right panel: Properties, Comments and notes, and
 * Activity, each a card that folds from its caret (PanelCard, as the work
 * item page draws its own).
 */
import type { ReactNode } from 'react';
import { Clock, History, PencilLine } from 'lucide-react';
import { useTranslation } from '../../../lib/i18n';
import { Icon } from '../../components/ui/Icon';
import { openFactoryAgentPage } from '../agent/agentPage';
import { useWorkItemOpener } from '../inbox/workItemOpener';
import { PanelCard } from '../inbox/WorkItemPanel';
import { useNow } from '../inbox/useNow';
import { LIBRARY_KIND_ICONS } from '../parts/kindIcons';
import { FACTORY_ROW_GLYPHS } from '../workspace/FactorySideBar';
import { pageGroup, pageWorkItemLabel, type PageSummary, type PageVersion } from './pages';
import type { VersionList } from './useVersionList';
import { useVersionLabels, type VersionLabels } from './versionLabels';
import '../inbox/work-item-page.css';

/* The versions the Activity card lists, newest first. */
const ACTIVITY_CARD_VERSIONS = 3;

/* What the Comments and notes card holds. */
export interface PageComments {
  /* The page's comment threads, which the card lists before the notes in
     the tray. No page has comment threads yet, so the page passes null. */
  threads: ReactNode;
  /* How many notes the tray holds, the count beside the card's title. */
  noteCount: number;
  /* The tray's notes, their Send and the sends under Sent (TrayCardBody). */
  tray: ReactNode;
}

interface PagePanelProps {
  summary: PageSummary;
  /* The writer's name, its session's name where the sidecar has it, or
     empty when the page has none. */
  writer: string;
  /* The agent the version list names the writer's versions by, or empty. */
  agent: string;
  versions: VersionList;
  /* The Comments and notes card, or null while the page shows in Edit,
     where the tray waits for Read. */
  comments: PageComments | null;
  /* Shows every version in the Activity view. */
  onSeeAll: () => void;
}

export function PagePanel({ summary, writer, agent, versions, comments, onSeeAll }: PagePanelProps) {
  const { t } = useTranslation('factoryLibrary');
  const labels = useVersionLabels({ agent: agent || null, writerSessionId: summary.writer_session_id });
  return <aside className="library-panel" aria-label={t('pageView.panel')}>
    <PanelCard title={t('pageView.properties')}>
      <PageProperties summary={summary} writer={writer} versions={versions} labels={labels} />
    </PanelCard>
    {comments && <PanelCard title={t('pageView.comments')} count={comments.noteCount}>
      {comments.threads}
      {comments.tray}
    </PanelCard>}
    <PanelCard title={t('pageView.activity')} action={<button type="button" className="factory-wi-card__action"
      onClick={onSeeAll}>{t('pageView.seeAll')}</button>}>
      <RecentVersions versions={versions} labels={labels} />
    </PanelCard>
  </aside>;
}

interface PagePropertiesProps {
  summary: PageSummary;
  writer: string;
  versions: VersionList;
  labels: VersionLabels;
}

/* The page's work item, or its project when it has none, its kind, its
   writer, its head version and when it changed. The work item and the
   writer are links to their pages. */
function PageProperties({ summary, writer, versions, labels }: PagePropertiesProps) {
  const { t } = useTranslation('factoryLibrary');
  const openWorkItem = useWorkItemOpener();
  const now = useNow();
  const group = pageGroup(summary.kind);
  const itemId = summary.work_item_id;
  const sessionId = summary.writer_session_id;
  const head = versions.versions?.[0];
  /* The head version's saver, once the version list names it. */
  const saver = head && head.version === summary.head_version ? labels.who(head) : null;
  return <dl className="library-props">
    {itemId ? <>
      <dt>{t('workItem')}</dt>
      <dd>{openWorkItem
        ? <button type="button" className="library-props__link" onClick={() => openWorkItem(itemId)}>{pageWorkItemLabel(summary)}</button>
        : <span className="library-props__text">{pageWorkItemLabel(summary)}</span>}</dd>
    </> : <>
      <dt>{t('project')}</dt>
      <dd><span className="library-props__text">{summary.project_name || summary.project_id}</span></dd>
    </>}
    {group && <>
      <dt>{t('pageView.kind')}</dt>
      <dd><Icon of={LIBRARY_KIND_ICONS[group]} size={12} className="library-props__icon" aria-hidden="true" />
        <span className="library-props__text">{t('kind.' + group)}</span></dd>
    </>}
    {writer && <>
      <dt>{t('pageView.writtenBy')}</dt>
      <dd><Icon of={FACTORY_ROW_GLYPHS.agents} size={12} className="library-props__icon" aria-hidden="true" />
        {sessionId
          ? <button type="button" className="library-props__link" onClick={() => openFactoryAgentPage(sessionId)}>{writer}</button>
          : <span className="library-props__text">{writer}</span>}</dd>
    </>}
    <dt>{t('pageView.version')}</dt>
    <dd><span className="library-props__text">{t('history.version', { version: summary.head_version })}</span>
      {saver && <small>· {saver}</small>}</dd>
    <dt>{t('pageView.updated')}</dt>
    <dd><time className="library-props__text" dateTime={summary.updated_at}>{labels.at(summary.updated_at, now)}</time></dd>
  </dl>;
}

/* A version's icon in the Activity card: a restore, an edit outside
   Cowork, or a save. */
function versionIcon(version: PageVersion) {
  if (version.restored_from !== null) return History;
  return version.actor.kind === 'external' ? PencilLine : Clock;
}

/* The page's latest versions: who saved each, what it did, and when. */
function RecentVersions({ versions, labels }: { versions: VersionList; labels: VersionLabels }) {
  const { t } = useTranslation('factoryLibrary');
  const now = useNow();
  if (versions.failed) return <p className="library-activity__note">{t('history.loadError')}</p>;
  if (!versions.versions) return <p className="library-activity__note">{t('history.loading')}</p>;
  return <ul className="library-activity">
    {versions.versions.slice(0, ACTIVITY_CARD_VERSIONS).map(version => <li key={version.version}>
      <Icon of={versionIcon(version)} size={12} className="library-props__icon" aria-hidden="true" />
      <span className="library-activity__what"><b>{labels.who(version)}</b>{' '}
        {labels.detail(version) ?? t('pageView.savedVersion', { version: version.version })}</span>
      <span className="sr-only"> · </span>
      <time dateTime={version.created_at}>{labels.when(version, now)}</time>
    </li>)}
  </ul>;
}
