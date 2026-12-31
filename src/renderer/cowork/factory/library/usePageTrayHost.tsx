/*
 * What a page that shows a tray needs around its text: the notes and sends,
 * the threads, the thread to bring into view, and the dialogs the tray's
 * actions open. A Library page and a work item's Description both attach
 * their tray through it, so a note, a send or a reply acts the same in both.
 */
import { useCallback, useState, type ReactNode } from 'react';

import { useTranslation } from '../../../lib/i18n';
import { useConfirm } from '../../components/ConfirmModal';
import Button from '../../components/ui/Button';
import { agentNameOf } from '../agents/agentNames';
import { useInboxSnapshot } from '../inbox/inboxSnapshot';
import { useAgentResume } from '../resume/AgentResume';
import { LoadError } from './LoadError';
import { usePageEditFocus } from './pageEditFocus';
import type { PageDetail, PageSummary } from './pages';
import type { LibraryThread } from './threadModel';
import { trayAgentName } from './trayModel';
import { sentShown, TrayCardBody } from './TrayPanel';
import type { ReaderTray } from './trayReader';
import { useLibraryThreads } from './useLibraryThreads';
import { useLibraryTray, type LibraryTray } from './useLibraryTray';

/* The name of the page's writer, or its session while no name is known. */
export function usePageWriterName(page: PageSummary): string | null {
  const { t } = useTranslation('factoryLibrary');
  const inbox = useInboxSnapshot();
  return agentNameOf(t, inbox?.sessions ?? [], {
    sessionId: page.writer_session_id, name: page.writer_name ?? '', flowAgent: page.writer_flow_agent, projectId: page.project_id,
  }) || page.writer_session_id;
}

interface PageTrayHostOptions {
  page: PageSummary;
  /* The page's writer, as usePageWriterName names it. */
  writer: string | null;
  writerContext?: PageDetail['writer_context'];
  headVersion: number;
  connected: boolean;
  /* Counts the page's `tray_send.changed` events. */
  changed: number;
  /* Whether the page shows its tray, and the call that asks it to. */
  trayShown: boolean;
  onShowTray: () => void;
  /* Reads the page again, once its text turned out to be behind. */
  onStalePage: () => void;
}

export interface PageTrayHost {
  tray: LibraryTray;
  threads: ReturnType<typeof useLibraryThreads>;
  /* The threads that carry no send. A thread that carries one shows as its
     send's card under Sent. */
  comments: readonly LibraryThread[];
  /* The notes in the tray and the threads on the page. */
  noteCount: number;
  /* Whether the tray holds a note, a comment or a send, or has a failure to
     say. */
  holdsSomething: boolean;
  /* Brings a send's thread on the page into view. */
  showThread: (sendId: string) => void;
  /* The tray for the reader or the editor of `page`. `canPlaceThreads` says
     whether its text shows the head, with nothing over it. */
  readerTray: (at: Pick<ReaderTray, 'canPlaceThreads' | 'newSession' | 'onToggle' | 'onOpenVersion' | 'stacksThreads'>) => ReaderTray;
  /* The dialogs and the popover the tray's actions open. */
  overlays: ReactNode;
}

export function usePageTrayHost({
  page, writer, writerContext, headVersion, connected, changed, trayShown, onShowTray, onStalePage,
}: PageTrayHostOptions): PageTrayHost {
  const { t } = useTranslation('factoryLibrary');
  const { t: tReader } = useTranslation('factory');
  const pageId = page.page_id;
  const inbox = useInboxSnapshot();
  const { requestResume, popover } = useAgentResume();
  const tray = useLibraryTray({
    requestResume, pageId, projectId: page.project_id, connected, changed, snapshot: inbox, onStalePage, writerContext,
    pageWriter: { sessionId: page.writer_session_id, label: writer },
    panelOpen: trayShown, onShowPanel: onShowTray,
  });
  const [confirm, confirmation] = useConfirm();
  const writerName = tray.writer.kind === 'writer' ? trayAgentName(tReader, inbox, tray.writer.sessionId, tray.writer.name) : null;
  const coordinatorName = tray.coordinator.kind === 'writer' || tray.coordinatorOff ? t('writers.coordinator') : null;
  const threads = useLibraryThreads(pageId, headVersion, connected, changed, tray,
    writerName, coordinatorName, title => confirm({ title, destructive: true }));
  /* The thread to bring into view. Once it was shown, remounting the
     threads during a handoff must leave focus where the user put it. */
  const [threadTarget, setThreadTarget] = useState<{ pageId: string; sendId: string; seq: number; shown: boolean } | null>(null);
  if (threadTarget && threadTarget.pageId !== pageId) setThreadTarget(null);
  function showThread(sendId: string) {
    setThreadTarget(previous => ({ pageId, sendId, seq: (previous?.seq ?? 0) + 1, shown: false }));
  }
  const threadShown = useCallback(() => {
    setThreadTarget(target => target && { ...target, shown: true });
  }, []);
  /* Whether the user types in an edit of the page, here or in another pane. */
  const typing = usePageEditFocus(pageId);
  const comments = threads.threads?.rows.filter(thread => thread.send_ids.length === 0) ?? [];
  return {
    tray, threads, comments, showThread,
    noteCount: tray.noteCount + (threads.threads?.rows.length ?? 0),
    holdsSomething: tray.noteCount > 0 || comments.length > 0 || sentShown(tray)
      || tray.failure !== null || tray.notes.failed || threads.failed,
    readerTray: at => ({
      ...tray.reader, threads: threads.threads, holdsOrphans: typing,
      threadTarget: threadTarget?.shown ? null : threadTarget, onThreadShown: threadShown, ...at,
    }),
    overlays: <>{confirmation}{popover}</>,
  };
}

/* What the page's Comments and notes card holds: the comments, then the tray. */
export function PageTrayBody({ host: { tray, threads, comments }, page, showUserAddedNotice, onOpenThread }: {
  host: PageTrayHost;
  page: PageSummary;
  showUserAddedNotice: boolean;
  onOpenThread: (id: string) => void;
}) {
  const { t } = useTranslation('factoryLibrary');
  const { t: tReader } = useTranslation('factory');
  return <>
    {threads.failed && <LoadError message={t('margin.loadFailed')} retry={threads.reload} />}
    {comments.length > 0 && <ul className="library-props__threads">
      {comments.map(thread => <li key={thread.thread_id}>
        <Button variant="link" className="library-props__link" onClick={() => onOpenThread(thread.thread_id)}
          aria-label={tReader('tray.sent.openThread') + ' · ' + thread.anchor.quote}>{thread.anchor.quote}</Button>
      </li>)}
    </ul>}
    <TrayCardBody key={page.page_id} tray={tray} path={page.path} project={page.project_name || page.project_id}
      showUserAddedNotice={showUserAddedNotice} workItem={page.work_item_title || page.work_item_id} onOpenThread={onOpenThread} />
  </>;
}
