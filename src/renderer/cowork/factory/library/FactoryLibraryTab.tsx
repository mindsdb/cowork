import { useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState } from 'react';
import { useTranslation } from '../../../lib/i18n';
import Button from '../../components/ui/Button';
import { ProjectLibrary } from './FactoryLibrary';
import type { OpenLibraryTab } from './LibraryPage';
import type { LibraryRequests } from './libraryRequests';
import { LoadError } from './LoadError';
import { FirstReadRefusedLine, MissingFileLine } from './PageFileLines';
import { firstReadRefusal, readPage, type FirstReadRefusal, type PageDetail } from './pages';
import type { Report } from '../workspace/useRestoredPanes';

interface Props {
  pageId: string;
  line?: number;
  heading?: string;
  fallbackHeading?: string;
  sendId?: string;
  navigation?: object;
  readVisit?: number;
  epoch?: number;
  active?: boolean;
  focused?: boolean;
  requests: LibraryRequests;
  serverOnline: boolean;
  onOpenPage: OpenLibraryTab;
  onList: (projectId?: string) => void;
  /** Back in the pane, from a page that couldn't load. */
  onBack: () => void;
  onRemoved?: (id: string) => void;
  /** Whether the page loaded, with its title, its work item, its kind and its project for the breadcrumb. */
  onOutcome: (report: Report) => void;
}

function workItemOf(page: PageDetail) {
  return page.work_item_id ? { id: page.work_item_id, ...(page.work_item_title && { title: page.work_item_title }) } : undefined;
}

/* A loaded page's report. A project the sidecar names no name for goes by its id. */
function loaded(page: PageDetail): Report {
  return { outcome: 'ready', title: page.title, workItem: workItemOf(page), kind: page.kind,
    project: { id: page.project_id, name: page.project_name || page.project_id } };
}

/* A direct read also finds private work-item notes that the Library list omits. */
export function FactoryLibraryTab(props: Props) {
  const lastLoaded = useRef<string | null>(null);
  const [store, setStore] = useState({ windowEpoch: props.epoch, epoch: props.epoch, generation: 0 });
  if (props.epoch !== undefined && props.epoch !== store.windowEpoch) {
    setStore({ windowEpoch: props.epoch, epoch: props.epoch,
      generation: store.generation + Number(store.epoch !== undefined && props.epoch !== store.epoch) });
  }
  const observeListingEpoch = useCallback((epoch: number) => {
    setStore(previous => previous.epoch === epoch ? previous : { ...previous, epoch,
      generation: previous.generation + Number(previous.epoch !== undefined) });
  }, []);
  const report = (next: Report) => {
    props.onOutcome(next);
    if (next.outcome === 'ready') lastLoaded.current = props.pageId;
    if (next.outcome === 'missing' && lastLoaded.current === props.pageId) props.onRemoved?.(props.pageId);
  };
  // The first known epoch adopts a direct read. A replacement drops every
  // part of it, including the project that owned the old page ID.
  return <PageVisit key={JSON.stringify([props.pageId, store.generation])} {...props}
    epoch={store.epoch} onListingEpoch={observeListingEpoch} onOutcome={report} />;
}

function PageVisit({ pageId, line, heading, fallbackHeading, sendId, navigation, readVisit, epoch, onListingEpoch, active = true, focused = active,
  requests, serverOnline, onOpenPage, onList, onBack, onRemoved, onOutcome }: Props & { onListingEpoch: (epoch: number) => void }) {
  const { t } = useTranslation('factoryLibrary');
  const [seed] = useState(() => requests.pageSeed(navigation, pageId, epoch));
  const [detail, setDetail] = useState<PageDetail | null>(seed ?? null);
  useEffect(() => { requests.forgetSeed(navigation); }, [requests, navigation]);
  const canUseSeed = useRef(Boolean(seed));
  const savedTop = useMemo(() => navigation && requests.readingPositions.get(navigation), [navigation, requests]);
  const [attempt, retry] = useReducer(n => n + 1, 0);
  const request = useMemo(() => ({ pageId, serverOnline, attempt }), [pageId, serverOnline, attempt]);
  /* Why the read failed: `error`, `missing` for a page the sidecar doesn't
     have, or why it refused the first read of a page with no version yet. */
  const [failure, setFailure] = useState<{ request: typeof request; reason: 'error' | 'missing' | { refused: FirstReadRefusal } } | null>(null);
  const problem = failure?.request === request ? failure.reason : null;
  const refusal = typeof problem === 'object' && problem !== null ? problem.refused : null;
  /* A refused first read offers no Retry, since a read of the same file gets
     the same refusal, and the sidecar may publish no change once the file is
     fixed. Opening the page again reads it again. */
  const [visit, setVisit] = useState(readVisit);
  if (visit !== readVisit) {
    setVisit(readVisit);
    if (refusal) retry();
  }
  const report = useRef(onOutcome);
  useLayoutEffect(() => { report.current = onOutcome; });
  useEffect(() => {
    if (!serverOnline) {
      canUseSeed.current = false;
      report.current({ outcome: 'error' });
      return;
    }
    if (seed && canUseSeed.current && !attempt) {
      report.current(loaded(seed));
      return;
    }
    const controller = new AbortController();
    readPage(pageId, controller.signal).then(page => {
      if (controller.signal.aborted) return;
      if (!page) {
        setDetail(null);
        setFailure({ request, reason: 'missing' });
        report.current({ outcome: 'missing' });
      } else {
        setDetail(page);
        report.current(loaded(page));
      }
    }).catch(cause => {
      if (controller.signal.aborted) return;
      const refused = firstReadRefusal(cause);
      setFailure({ request, reason: refused ? { refused } : 'error' });
      report.current({ outcome: 'error' });
    });
    return () => controller.abort();
  }, [pageId, serverOnline, request, seed, attempt]);
  if (detail) return <ProjectLibrary projectId={detail.project_id} projectName={detail.project_name ?? ''}
    requests={requests} serverOnline={serverOnline} projectSelector={null} addToLibrary={null} onOpenPage={onOpenPage}
    workspacePage={{ detail, line: savedTop === undefined ? line : undefined,
      heading: savedTop === undefined ? heading : undefined, fallbackHeading: savedTop === undefined ? fallbackHeading : undefined,
      sendId: savedTop === undefined ? sendId : undefined, navigation, readVisit, active, focused, initialScrollTop: savedTop,
      onScrollPosition: navigation ? top => requests.readingPositions.set(navigation, top) : undefined,
      onList, onListingEpoch, onRemoved: onRemoved ?? onBack }} />;
  if (problem || !serverOnline) return <div>{refusal === 'missing'
    ? <MissingFileLine title={heading ?? fallbackHeading ?? ''} restoreDisabled />
    : refusal ? <FirstReadRefusedLine state={refusal} /> : <LoadError
    message={problem === 'missing' ? t('reader.pageNotFound', { ns: 'factory' }) : undefined} retry={retry} />}<Button size="sm" variant="subtle" onClick={onBack}>
    {t('workspace.back', { ns: 'factory' })}</Button></div>;
  return <p role="status">{t('loading')}</p>;
}
