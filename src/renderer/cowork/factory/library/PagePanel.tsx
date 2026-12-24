/*
 * A Library page's right panel: Properties, Comments and notes, and
 * Activity, each a card that folds from its caret (PanelCard, as the work
 * item page draws its own).
 */
import type { KeyboardEvent, ReactNode } from 'react';
import { Clock, History, PencilLine } from 'lucide-react';
import { currentLocale, useTranslation } from '../../../lib/i18n';
import Button from '../../components/ui/Button';
import { Icon } from '../../components/ui/Icon';
import { TEXT_SLOT, withTextSlot } from '../../lib/textSlot';
import { openFactoryAgentPage } from '../agent/agentPage';
import { dateTitle } from '../inbox/inboxLabels';
import { useWorkItemOpener } from '../inbox/workItemOpener';
import { useNow } from '../inbox/useNow';
import { acceptsFactoryShortcut } from '../keys/factoryKeys';
import { PanelCard } from '../parts/PanelCard';
import { LIBRARY_KIND_ICONS } from '../parts/kindIcons';
import { FACTORY_ROW_GLYPHS } from '../workspace/FactorySideBar';
import { pageGroup, pageWorkItemLabel, type PageSummary, type PageVersion } from './pages';
import type { VersionList } from './useVersionList';
import type { VersionEntry } from './versionEntries';
import { useVersionLabels, type VersionLabels } from './versionLabels';

/* How many of the history's entries the Activity card lists, newest first. */
const ACTIVITY_CARD_ENTRIES = 3;

/* What the Comments and notes card holds. */
export interface PageComments {
  /* How many notes the tray holds, the count beside the card's title. */
  noteCount: number;
  /* The tray's notes, their Send and the sends under Sent (TrayCardBody). */
  tray: ReactNode;
}

interface PagePanelProps {
  /* The aside's id, which the panel's toggle names in aria-controls. */
  id: string;
  summary: PageSummary;
  /* The page's head version, as LibraryPage takes it from the page's
     detail, or 0 for a page with no version yet. */
  headVersion: number;
  /* The writer's name, its session's name where the sidecar has it, or
     null when the page has none. */
  writer: string | null;
  writerContext?: ReactNode;
  linear?: ReactNode;
  /* The agent the version list names the writer's versions by, or null. */
  agent: string | null;
  versions: VersionList;
  /* The Comments and notes card, or null while the page shows in Edit,
     where the tray waits for Read. */
  comments: PageComments | null;
  /* Shows every version in the Activity view. */
  onSeeAll: () => void;
  /* Closes the panel, as ] does from anywhere in it. */
  onClose: () => void;
}

export function PagePanel({ id, summary, headVersion, writer, writerContext, linear, agent, versions, comments, onSeeAll, onClose }: PagePanelProps) {
  const { t } = useTranslation('factoryLibrary');
  const labels = useVersionLabels({ agent, writerSessionId: summary.writer_session_id });
  /* ] closes the panel from any of its cards. It takes Option, since German,
     Italian, Spanish and French Mac layouts type it with Option, and
     Chromium reports it as ']' with altKey set. */
  function onKeyDown(event: KeyboardEvent<HTMLElement>) {
    if (event.key !== ']' || event.metaKey || event.ctrlKey || !acceptsFactoryShortcut(event.nativeEvent)) return;
    event.preventDefault();
    onClose();
  }
  return <aside id={id} className="library-panel" aria-label={t('pageView.panel')}>
    {/* The panel's keys bubble to this wrapper, which only catches them. */}
    <div role="presentation" className="contents" onKeyDown={onKeyDown}>
      <PanelCard title={t('pageView.properties')}>
        <PageProperties summary={summary} headVersion={headVersion} writer={writer} writerContext={writerContext} linear={linear} versions={versions} labels={labels} />
      </PanelCard>
      {comments && <PanelCard title={t('pageView.comments')} count={comments.noteCount}>{comments.tray}</PanelCard>}
      <PanelCard title={t('pageView.activity')} action={<Button variant="link" className="factory-panel-card__action"
        onClick={onSeeAll}>{t('pageView.seeAll')}</Button>}>
        <RecentVersions versions={versions} labels={labels} />
      </PanelCard>
    </div>
  </aside>;
}

interface PagePropertiesProps {
  summary: PageSummary;
  headVersion: number;
  writer: string | null;
  writerContext?: ReactNode;
  linear?: ReactNode;
  versions: VersionList;
  labels: VersionLabels;
}

/* The page's work item, or its project when it has none, its kind, its
   writer, its head version unless it has none yet, and when it changed.
   The work item and the writer are links to their pages. */
function PageProperties({ summary, headVersion, writer, writerContext, linear, versions, labels }: PagePropertiesProps) {
  const { t } = useTranslation('factoryLibrary');
  const openWorkItem = useWorkItemOpener();
  const now = useNow();
  const group = pageGroup(summary.kind);
  const itemId = summary.work_item_id;
  const sessionId = summary.writer_session_id;
  const head = versions.versions?.[0];
  /* The head version's saver, once the version list names it. */
  const saver = head && head.version === headVersion ? labels.who(head) : null;
  /* A page with no writer whose versions Auto saves, a work item's Auto
     decision log, names Auto as its writer. */
  const shownWriter = writer ?? (!sessionId && head?.actor.kind === 'auto' ? labels.who(head) : null);
  return <dl className="library-props">
    {itemId ? <>
      <dt>{t('workItem')}</dt>
      <dd>{openWorkItem
        ? <Button variant="link" className="library-props__link" onClick={() => openWorkItem(itemId, summary.work_item_title)}>{pageWorkItemLabel(summary)}</Button>
        : <span className="library-props__text">{pageWorkItemLabel(summary)}</span>}</dd>
    </> : <>
      <dt>{t('project')}</dt>
      <dd><span className="library-props__text">{summary.project_name || summary.project_id}</span></dd>
    </>}
    {linear && <><dt>{t('findingsSync.location')}</dt><dd className="library-props__text">{linear}</dd></>}
    {group && <>
      <dt>{t('pageView.kind')}</dt>
      <dd><Icon of={LIBRARY_KIND_ICONS[group]} size={12} className="library-props__icon" aria-hidden="true" />
        <span className="library-props__text">{t('kind.' + group)}</span></dd>
    </>}
    {shownWriter && <>
      <dt>{t('pageView.writtenBy')}</dt>
      <dd><Icon of={FACTORY_ROW_GLYPHS.agents} size={12} className="library-props__icon" aria-hidden="true" />
        {sessionId
          ? <Button variant="link" className="library-props__link" onClick={() => openFactoryAgentPage(sessionId)}>{shownWriter}</Button>
          : <span className="library-props__text">{shownWriter}</span>}</dd>
      {writerContext && <><dt className="sr-only">{t('trayDelivery.context')}</dt><dd className="col-start-2"><small className="library-props__sentence">{writerContext}</small></dd></>}
    </>}
    {headVersion > 0 && <>
      <dt>{t('pageView.version')}</dt>
      <dd><span className="library-props__text">{t('history.version', { version: headVersion })}</span>
        {saver && <small>· {saver}</small>}</dd>
    </>}
    <dt>{t('pageView.updated')}</dt>
    <dd><time className="library-props__text" dateTime={summary.updated_at} title={dateTitle(summary.updated_at, currentLocale())}>{labels.at(summary.updated_at, now)}</time></dd>
  </dl>;
}

/* A version's icon in the Activity card: a restore, an edit outside
   Cowork, or a save. */
function versionIcon(version: PageVersion) {
  if (version.restored_from !== null) return History;
  return version.actor.kind === 'external' ? PencilLine : Clock;
}

/* The page's latest entries: who saved each, what it did, and when. A run of
   the user's saves reads "You edited the page · version 5". A version that
   names what it did reads as the saver then the detail, such
   as "Build Add the cause", as the reader boards draw the card, and one that
   names nothing as "Build saved version 5". The user's own saves and restores
   have their own strings, since "You" takes another verb form in some
   languages. The saver shows in bold, in each language's own word order. */
function RecentVersions({ versions, labels }: { versions: VersionList; labels: VersionLabels }) {
  const { t } = useTranslation('factoryLibrary');
  const now = useNow();
  if (versions.failed) return <p className="library-activity__note">{t('history.loadError')}</p>;
  if (!versions.entries) return <p className="library-activity__note">{t('history.loading')}</p>;
  function what({ version, run }: VersionEntry): ReactNode {
    const detail = labels.detail(version);
    const yours = version.actor.kind === 'user';
    const line = run ? t('pageView.editedPage', { who: TEXT_SLOT, version: version.version })
      : yours && version.restored_from !== null ? t('pageView.youRestoredVersion', { who: TEXT_SLOT, version: version.restored_from })
      : detail !== null ? t('pageView.activityLine', { who: TEXT_SLOT, detail })
      : t(yours ? 'pageView.youSavedVersion' : 'pageView.savedVersion', { who: TEXT_SLOT, version: version.version });
    return withTextSlot(line, <b>{labels.who(version)}</b>);
  }
  return <ul className="library-activity">
    {versions.entries.slice(0, ACTIVITY_CARD_ENTRIES).map(entry => <li key={entry.first}>
      <Icon of={versionIcon(entry.version)} size={12} className="library-props__icon" aria-hidden="true" />
      <span className="library-activity__what">{what(entry)}</span>
      <span className="sr-only"> · </span>
      <time dateTime={entry.version.created_at} title={dateTitle(entry.version.created_at, currentLocale())}>{labels.when(entry.version, now)}</time>
    </li>)}
  </ul>;
}
