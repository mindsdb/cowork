/*
 * Where a to-do came from, and the day it was added, on a line at its card's
 * foot: "Captured with C, Mon, Dec 14" with no origin; "Captured from Login
 * flake, line 42, Dec 5", which opens the page at that line; "Captured from
 * build-12's chat, today, 9:02 PM", which opens the agent's page; or
 * "Captured from github.com, Dec 5", which opens the address in the browser.
 */
import { useEffect, useState, type ReactNode } from 'react';
import { useTranslation } from '../../../lib/i18n';
import { SafeCodeExternalLink } from '../../code/SafeCodeExternalLink';
import { openFactoryAgentPage } from '../agent/agentPage';
import { agentTitle } from '../agents/agentsLabels';
import type { OpenLibraryTab } from '../library/LibraryPage';
import { readPage, type PageDetail } from '../library/pages';
import type { WorkItemWithoutRepositories } from '../workItems';
import { dateTitle, dayLabel } from './inboxLabels';
import type { InboxAgent } from './inboxModel';
import { useNow } from './useNow';
import type { WorkItemPageProps } from './WorkItemPage';

/* Stands for the source in a translated line, so each language keeps its
   own word order around the link that takes its place. */
const SOURCE_SLOT = '\uFFFC';

function slotted(line: string, source: ReactNode): ReactNode {
  const [before, after = ''] = line.split(SOURCE_SLOT);
  return <>{before}{source}{after}</>;
}

/* "github.com" for a link's address, or the address itself when it doesn't parse. */
function urlHost(url: string): string {
  try {
    return new URL(url).host || url;
  } catch {
    return url;
  }
}

/* The Library page a to-do was captured from, for its title and project,
   or null while it reads, when it is gone, or when the read fails. */
function useOriginPage(pageId: string | null): PageDetail | null {
  const [read, setRead] = useState<{ pageId: string; page: PageDetail | null } | null>(null);
  useEffect(() => {
    if (!pageId) return undefined;
    const controller = new AbortController();
    readPage(pageId, controller.signal).then(
      page => { if (!controller.signal.aborted) setRead({ pageId, page }); },
      () => { if (!controller.signal.aborted) setRead({ pageId, page: null }); },
    );
    return () => controller.abort();
  }, [pageId]);
  return read?.pageId === pageId ? read.page : null;
}

interface TodoSourceProps {
  item: WorkItemWithoutRepositories;
  agents: readonly InboxAgent[];
  onOpenPage?: OpenLibraryTab;
  onOpenAgent?: WorkItemPageProps['onOpenAgent'];
}

/* The line, with the full date and time on its hover. */
export function TodoSource(props: TodoSourceProps) {
  const { i18n } = useTranslation('factoryInbox');
  return <span title={dateTitle(props.item.created_at, i18n.language)}><SourceLine {...props} /></span>;
}

function SourceLine({ item, agents, onOpenPage, onOpenAgent }: TodoSourceProps) {
  const { t, i18n } = useTranslation('factoryInbox');
  const now = useNow();
  const { origin } = item;
  const page = useOriginPage(origin?.page_id ?? null);
  const day = dayLabel(item.created_at, now, i18n.language);
  if (origin?.page_id) {
    const line = origin.line;
    const name = page && onOpenPage
      ? <button type="button" className="factory-wi-prepared__source" onClick={() => onOpenPage({
        id: page.page_id, title: page.title, projectId: page.project_id, line: line ?? undefined,
      }, page)}>{page.title}</button>
      : page?.title ?? t('todo.source.aPage');
    return slotted(line === null
      ? t('todo.source.from', { source: SOURCE_SLOT, day })
      : t('todo.source.fromLine', { source: SOURCE_SLOT, line, day }), name);
  }
  if (origin?.session_id) {
    const sessionId = origin.session_id;
    const agent = agents.find(row => row.session_id === sessionId);
    const open = () => onOpenAgent
      ? onOpenAgent(sessionId, { terminal: false }) : openFactoryAgentPage(sessionId);
    const name = agent
      ? <button type="button" className="factory-wi-prepared__source" onClick={open}>{agentTitle(t, agent)}</button>
      : t('todo.source.anAgent');
    return slotted(t('todo.source.chat', { source: SOURCE_SLOT, day }), name);
  }
  if (origin?.url) {
    return slotted(t('todo.source.from', { source: SOURCE_SLOT, day }),
      <SafeCodeExternalLink value={origin.url} className="factory-wi-prepared__source">{urlHost(origin.url)}</SafeCodeExternalLink>);
  }
  return t('todo.source.key', { day });
}
