import { useEffect, useId, useLayoutEffect, useReducer, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from '../../../lib/i18n';
import Alert from '../../components/ui/Alert';
import Button from '../../components/ui/Button';
import OverflowMenu from '../../components/OverflowMenu';
import { MarkdownContent } from '../../components/markdown/MarkdownContent';
import { libraryMarkdownAddress, parseLibraryHref, parseRelativeLibraryHref } from '../../components/markdown/markdownReader';
import { copyText } from '../../lib/clipboard';
import { TEXT_SLOT, withTextSlot } from '../../lib/textSlot';
import { PageHeader } from '../../components/collection';
import { isDeletable, pageGroup, readPage, type PageDetail, type PageSummary, type WatcherStopped, type WrittenVersion } from './pages';
import { usePageFileLines, WatcherStoppedNotice } from './PageFileLines';
import { LibraryReader, type LibraryPageText } from './LibraryReader';
import { relativePageTarget } from './relativePage';
import { VersionDiff } from './VersionDiff';
import { VersionsPanel } from './VersionsPanel';
import { LoadError } from './LoadError';
import { TrayButton, TrayPanel } from './TrayPanel';
import { useLibraryTray } from './useLibraryTray';
import { useInboxSnapshot } from '../inbox/inboxSnapshot';
import { updatePageItems } from './updatePageAction';
import { useWorkItemOpener } from '../inbox/workItemOpener';
import { acceptsFactoryShortcut } from '../keys/factoryKeys';

export function focusLibraryHeading(container: HTMLElement | null) {
  const heading = container?.querySelector('h1');
  if (heading) {
    heading.tabIndex = -1;
    heading.focus();
  }
}

function usePage(pageId: string, refreshRead?: number, summary?: PageSummary, opened?: PageDetail, onMissing?: (id: string) => void) {
  const missing = useRef(onMissing);
  useLayoutEffect(() => { missing.current = onMissing; }, [onMissing]);
  const projectId = summary?.project_id;
  const headVersion = summary?.head_version;
  const fileLink = summary?.file_link ?? false;
  const fileMissing = summary?.file_missing ?? false;
  const [page, setPage] = useState<PageDetail | null>(opened ?? null);
  const [error, setError] = useState(false);
  const [location, setLocation] = useState({ pageId, opened });
  if (location.pageId !== pageId || location.opened !== opened) {
    setLocation({ pageId, opened });
    setPage(opened ?? null);
    setError(false);
  }
  const [attempt, requestAgain] = useReducer(n => n + 1, 0);
  const readSinceOpen = useRef<PageDetail | undefined>(undefined);
  useEffect(() => {
    /* Use the linked page's initial read until a new head or file state
       invalidates it. A link that later disappears needs a fresh read too. */
    if (opened && opened !== readSinceOpen.current && opened.version === headVersion
      && (opened.file_state === 'link') === fileLink && (opened.file_state === 'missing') === fileMissing
      && refreshRead === undefined && !attempt) return;
    readSinceOpen.current = opened;
    const controller = new AbortController();
    readPage(pageId, controller.signal, projectId).then(result => {
      if (!controller.signal.aborted) {
        setPage(result);
        setError(!result);
        if (!result) missing.current?.(pageId);
      }
    }).catch(() => { if (!controller.signal.aborted) setError(true); });
    return () => controller.abort();
  }, [pageId, projectId, headVersion, fileLink, fileMissing, attempt, opened, refreshRead]);
  function retry() {
    setError(false);
    requestAgain();
  }
  return { page, error, retry };
}

// Use this field on the work-item page when its notes_page_id is populated.
export interface LibraryTabTarget {
  id: string;
  title: string;
  projectId: string;
  line?: number;
  heading?: string;
}

export type OpenLibraryTab = (page: LibraryTabTarget, otherPane: boolean, detail?: PageDetail) => void;

export function WorkItemDescription({ notesPageId, fileRead, onOpenPage, navigationActive = true }: {
  notesPageId: string; fileRead?: number; onOpenPage?: OpenLibraryTab; navigationActive?: boolean;
}) {
  return <Description key={notesPageId} pageId={notesPageId} fileRead={fileRead} onOpenPage={onOpenPage} navigationActive={navigationActive} />;
}

/* A work item's note, in a bordered box under the work item's chips. Its
   heading is for screen readers only; the box is the focus target after
   Restore file. Its file lines offer Restore file alone, since the Library
   keeps a note. The work item's page shows no connection state, so Restore
   file is always offered, and a failed request shows its line. */
function Description({ pageId, fileRead, onOpenPage, navigationActive }: {
  pageId: string; fileRead?: number; onOpenPage?: OpenLibraryTab; navigationActive: boolean;
}) {
  const { t } = useTranslation('factoryLibrary');
  const { page, error, retry } = usePage(pageId, fileRead);
  const box = useRef<HTMLElement>(null);
  const headingId = useId();
  const links = useRef<AbortController | null>(null);
  const [linkError, setLinkError] = useState<'pageNotFound' | 'pageLoadFailed' | null>(null);
  useLayoutEffect(() => () => links.current?.abort(), [navigationActive]);
  async function openNoteLink(href: string, otherPane = false) {
    if (!page || !onOpenPage) return;
    const absolute = parseLibraryHref(href, page.page_id);
    const relative = absolute ? null : parseRelativeLibraryHref(href);
    const fragment = absolute ?? relative;
    const target = relative ? relativePageTarget(page.path, relative.path) : null;
    const targetId = absolute?.pageId ?? target?.id;
    if (!fragment) return;
    links.current?.abort();
    if (!targetId) { setLinkError('pageNotFound'); return; }
    const controller = new AbortController();
    links.current = controller;
    setLinkError(null);
    try {
      const detail = absolute?.pageId === page.page_id ? page : await readPage(
        targetId, controller.signal, target ? page.project_id : undefined);
      if (controller.signal.aborted) return;
      if (detail && (!target || target.path === detail.path)) {
        onOpenPage({ id: detail.page_id, title: detail.title, projectId: detail.project_id,
          line: fragment.line ?? undefined, heading: fragment.heading ?? undefined }, otherPane, detail);
      } else setLinkError('pageNotFound');
    } catch { if (!controller.signal.aborted) setLinkError('pageLoadFailed'); }
  }
  const { lines, confirmModal } = usePageFileLines({
    page, connected: true, onRestored: retry, focusHeading: () => box.current?.focus(),
  });
  return <section ref={box} tabIndex={-1} aria-labelledby={headingId}
    className="grid gap-2 rounded-[10px] border border-solid border-[var(--line)] bg-[color-mix(in_srgb,var(--surface)_50%,var(--bg))] px-3 py-2.5 font-body text-[13.5px] leading-[1.55] text-ink-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent">
    {confirmModal}
    <h2 id={headingId} className="sr-only">{t('description')}</h2>
    {lines}
    {linkError && <LoadError message={t('reader.' + linkError, { ns: 'factory' })} />}
    {error ? <LoadError message={t('pageLoadError')} retry={retry} /> : page
      ? onOpenPage ? <MarkdownContent text={page.body_markdown} reader readerPageId={page.page_id} onLibraryLink={openNoteLink} />
        : <p className="m-0 whitespace-pre-wrap break-words select-text">{page.body_markdown}</p>
      : <span role="status">{t('loading')}</span>}
  </section>;
}

/* The byline with its work item title, which opens the work item's page once
   the Inbox provides an opener. The title takes the translation's slot, so it
   can render as a button wherever the locale puts it. */
/* The board's link color: cyan in dark, the accent in light, with an underline
   only on hover and keyboard focus. */
const BYLINE_LINK_CLASS = 'border-0 bg-transparent p-0 cursor-pointer rounded-sm text-accent-2 dark:text-cyan-300 '
  + 'underline-offset-2 hover:underline focus-visible:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent';

function Byline({ text, item, onOpen }: { text: string; item: string; onOpen: (() => void) | null }) {
  return <>{withTextSlot(text, onOpen
    ? <button type="button" className={BYLINE_LINK_CLASS} onClick={onOpen}>{item}</button>
    : item)}</>;
}

interface LibraryPageProps {
  line?: number;
  heading?: string;
  onOpenPage?: OpenLibraryTab;
  navigationActive?: boolean;
  navigation?: object;
  visible?: boolean;
  summary: PageSummary;
  listed: boolean;
  /* False while the sidecar is unreachable and the Library shows its last list. */
  connected: boolean;
  written?: WrittenVersion | null;
  /* Counts the page's `tray_send.changed` events, so its tray reads again. */
  trayChanged?: number;
  openedVersion?: number;
  opened?: PageDetail;
  refreshRead?: number;
  onList: () => void;
  onBack?: () => void;
  initialScrollTop?: number;
  onScrollPosition?: (top: number) => void;
  onMissing?: (id: string) => void;
  onLinkedPage: (page: PageDetail, previousScrollTop: number) => void;
  onDisplayed: (page: PageDetail) => void;
  onMarkUnread: (page: PageSummary) => void;
  markDisabled: boolean;
  onRemind?: (page: PageSummary, anchor: HTMLElement | null) => void;
  remindDisabled?: boolean;
  markError: ReactNode;
  /* The home project's list owns its notice. A page reached across projects
     reads its own project's notice from the detail response. */
  watcherStopped?: WatcherStopped | null;
  /* Moves the shown page to the Trash. Without it, the page offers no Move
     to Trash or Remove from the Library. */
  onMoveToTrash?: (page: PageSummary) => void;
  trashDisabled?: boolean;
  /* Reads the Library list again after a Restore file the sidecar answered.
     A refused one changes nothing the list's stream would announce. */
  onFileRestored?: () => void;
}

export function LibraryPage({
  summary: initial, line, heading, onOpenPage, navigation, navigationActive = true, visible = true, listed, connected, written, trayChanged = 0,
  openedVersion, opened, refreshRead, initialScrollTop,
  onList, onBack, onLinkedPage, onDisplayed, onMarkUnread, markDisabled, markError, onMoveToTrash, trashDisabled = false,
  onFileRestored, watcherStopped, onRemind, remindDisabled = false, onScrollPosition, onMissing,
}: LibraryPageProps) {
  const { t } = useTranslation('factoryLibrary');
  const { t: tReader } = useTranslation('factory');
  const { page, error, retry } = usePage(initial.page_id, refreshRead, initial, opened, onMissing);
  const stopped = watcherStopped === undefined ? page?.watcher_stopped : watcherStopped;
  const [firstVersion] = useState(initial.head_version);
  const summary = listed || !page ? initial : page;
  useEffect(() => { if (page) onDisplayed(page); }, [page, onDisplayed]);
  const article = useRef<HTMLElement>(null);
  const menu = useRef<HTMLSpanElement>(null);
  const linkLoad = useRef<AbortController | null>(null);
  const focusOnOpen = useRef(navigationActive);
  useLayoutEffect(() => { focusOnOpen.current = navigationActive; }, [navigationActive]);
  useLayoutEffect(() => {
    if (focusOnOpen.current) focusLibraryHeading(article.current);
    return () => linkLoad.current?.abort();
  }, [summary.page_id]);
  useLayoutEffect(() => {
    if (!navigationActive) linkLoad.current?.abort();
  }, [navigationActive]);
  const [copyFailedFor, setCopyFailedFor] = useState<string | null>(null);
  const [versionsOpen, setVersionsOpen] = useState(false);
  const [diff, setDiff] = useState<{ pageId: string; before: number; after: number } | null>(null);
  // A diff belongs to the page it opened on, so leaving that page closes it.
  if (diff && diff.pageId !== summary.page_id) setDiff(null);

  async function loadTarget(id: string, expectedPath?: string) {
    linkLoad.current?.abort();
    const controller = new AbortController();
    linkLoad.current = controller;
    const detail = await readPage(id, controller.signal, expectedPath === undefined ? undefined : summary.project_id);
    if (controller.signal.aborted || !detail || (expectedPath !== undefined && detail.path !== expectedPath)) return null;
    return {
      pageId: detail.page_id, text: detail.body_markdown, path: detail.path, version: detail.version, detail,
      attachmentName: detail.kind === 'source' ? detail.attachment?.name : undefined,
    };
  }
  function showLinkedPage({ detail }: LibraryPageText & { detail: PageDetail }, previousScrollTop: number) {
    onLinkedPage(detail, previousScrollTop);
  }
  async function copyAddress() {
    const copied = await copyText(libraryMarkdownAddress(summary.page_id, summary.title));
    setCopyFailedFor(copied ? null : summary.page_id);
  }
  // The list also refreshes when a work item is renamed without a new report version.
  const writer = summary.writer_name || (summary.writer_flow_agent && t('writers.' + summary.writer_flow_agent)) || summary.writer_session_id;
  const agent = (summary.writer_flow_agent && t('writers.' + summary.writer_flow_agent)) || writer;
  const saved = written && page && written.version > (openedVersion ?? firstVersion) && page.version === written.version
    ? written : null;
  function versionLine(version: WrittenVersion): string {
    // An agent started to update the page saves it under its own name.
    const saver = version.actor_name || agent;
    if (version.concurrent_with === null) return t('versions.saved', { writer: saver, version: version.version });
    if (version.concurrent_actor === 'external') {
      return t('versions.afterOutsideEdit', { writer: saver, version: version.version, earlier: version.concurrent_with });
    }
    return t('versions.raced', { first: version.concurrent_with, second: version.version });
  }
  const item = summary.work_item_title || summary.work_item_id;
  const openWorkItem = useWorkItemOpener();
  const itemId = summary.work_item_id;
  const group = pageGroup(summary.kind);
  const shownDiff = diff?.pageId === summary.page_id ? diff : null;
  const inbox = useInboxSnapshot();
  const tray = useLibraryTray({
    pageId: initial.page_id, connected, changed: trayChanged, snapshot: inbox, onStalePage: retry,
    pageWriter: { sessionId: summary.writer_session_id, label: agent || null, workItemTitle: summary.work_item_title },
  });
  const trayButton = useRef<HTMLButtonElement>(null);
  const raced = saved?.concurrent_with ?? null;
  const moveToTrash = onMoveToTrash && isDeletable(summary.kind) ? () => onMoveToTrash(summary) : undefined;
  const files = usePageFileLines({
    page, connected, onRemove: moveToTrash, removeDisabled: trashDisabled,
    onRestored: () => {
      retry();
      onFileRestored?.();
    },
    focusHeading: () => focusLibraryHeading(article.current),
  });
  const header = <div className="library-reader-head">
    <PageHeader crumbs={[{ label: t('title'), onClick: onList }]} onBack={onBack} title={summary.title}
      kicker={group && <span className="library-kind-chip">{t('kind.' + group)}</span>}
      actions={<>
        <TrayButton count={tray.count} open={tray.open} onClick={tray.toggle} buttonRef={trayButton} />
        <Button size="sm" variant={versionsOpen ? 'tinted' : 'subtle'} aria-pressed={versionsOpen}
          onClick={() => setVersionsOpen(!versionsOpen)}>
          {t('history.title')}</Button>
        <Button size="sm" variant="subtle" onClick={() => onMarkUnread(summary)} disabled={markDisabled || !summary.read_at}>{t('markUnread')}</Button>
        <span ref={menu}><OverflowMenu size="sm" items={[
          ...updatePageItems(summary, t),
          ...onRemind ? [{ id: 'remind', label: t('reminders.action'), hint: 'Z', disabled: remindDisabled,
            onClick: () => onRemind(summary, menu.current?.querySelector('button') ?? null) }] : [],
          { id: 'copy-address', label: tReader('reader.copyAddress'), onClick: copyAddress },
          ...moveToTrash ? [
            { id: 'trash-separator', separator: true },
            { id: 'move-to-trash', label: t('trash.move'), danger: true, disabled: trashDisabled, onClick: moveToTrash },
          ] : [],
        ]} /></span>
      </>}
      subtitle={<span className="inline-flex flex-wrap items-center gap-2">
        {writer && <span>{item ? <Byline text={t('bylineItem', { writer, item: TEXT_SLOT })} item={item}
          onOpen={openWorkItem && itemId ? () => openWorkItem(itemId) : null} /> : t('byline', { writer })}</span>}
      </span>} />
    <div role="status" className={saved ? 'library-reader-head-inset pb-3' : undefined}>
      {saved && <Alert actions={raced !== null && <Button size="sm"
        onClick={() => setDiff({ pageId: summary.page_id, before: raced, after: saved.version })}>{t('versions.showDiff')}</Button>}>
        {versionLine(saved)}</Alert>}
    </div>
    <div className="library-reader-head-inset select-text">
      {stopped && <div className="mb-3"><WatcherStoppedNotice stopped={stopped} /></div>}
      {files.lines && <div className="mb-3 grid gap-2">{files.lines}</div>}
      {markError}
      {copyFailedFor === summary.page_id && <Alert role="alert" variant="danger">{tReader('reader.copyFailed')}</Alert>}
      {error && <LoadError message={t('pageLoadError')} retry={retry} />}
      {page?.asked && <p className="mb-3 font-body text-sm text-ink-2">{t('asked', { request: page.asked })}</p>}
    </div>
  </div>;
  /* The header scrolls with the text inside the reader's centered column.
     While the page loads, or a version diff replaces the reader, it sits in
     the same column above them. The Versions panel and the tray dock at the
     view's right edge, from its top to its bottom. Opening one only adds a
     sibling, so the reader keeps its place in the tree and its scroll. */
  const headerInReader = !!page && !shownDiff;
  /* Moving the header between the column above and the reader mounts it
     again, which drops focus to the body when it was inside the header. */
  useLayoutEffect(() => {
    if (!document.activeElement || document.activeElement === document.body) focusLibraryHeading(article.current);
  }, [headerInReader]);
  return <div className="flex h-full min-h-0 w-full min-w-0 flex-1">
  <article ref={article} className="flex h-full min-h-0 w-full min-w-0 flex-1 flex-col">
    {/* Z from anywhere in the page bubbles to this wrapper, which only catches it. */}
    <div role="presentation" className="contents" onKeyDown={event => {
      if (onRemind && !remindDisabled && event.key.toLowerCase() === 'z' && !event.shiftKey && !event.altKey
        && !event.metaKey && !event.ctrlKey && acceptsFactoryShortcut(event.nativeEvent)) {
        event.preventDefault();
        event.stopPropagation();
        onRemind(summary, menu.current?.querySelector('button') ?? null);
      }
    }}>
    {files.confirmModal}
    {!headerInReader && <div className="library-reader-column max-h-[50%] shrink-0 overflow-y-auto">{header}</div>}
    <div className="flex min-h-0 flex-1">
      <div className={shownDiff ? 'hidden' : 'flex min-h-0 flex-1 flex-col select-text'}>
        {page ? <LibraryReader pageId={page.page_id} text={page.body_markdown} path={page.path} version={page.version} tray={tray.reader}
          header={headerInReader ? header : null}
          attachmentName={page.kind === 'source' ? page.attachment?.name : undefined} loadPage={loadTarget} initialScrollTop={initialScrollTop} onScrollPosition={onScrollPosition}
          loadRelativePage={async (path, fromPageId) => {
            if (page.page_id !== fromPageId) return null;
            const target = relativePageTarget(page.path, path);
            return target ? loadTarget(target.id, target.path) : null;
          }}
          line={line} heading={heading} navigation={navigation} navigationActive={navigationActive} visible={visible}
          onOpenPage={onOpenPage ? ({ detail }, fragment, otherPane) => onOpenPage({
            id: detail.page_id, title: detail.title, projectId: detail.project_id, ...fragment,
          }, otherPane, detail) : undefined}
          onDisplayPage={showLinkedPage} />
          : !error && <p role="status" className="library-reader-column">{t('loading')}</p>}
      </div>
      {shownDiff && <div className="flex min-h-0 flex-1 px-8 pb-4">
        <VersionDiff pageId={shownDiff.pageId} before={shownDiff.before} after={shownDiff.after}
          agent={agent || null} writerSessionId={summary.writer_session_id} onClose={() => setDiff(null)} />
      </div>}
    </div>
    </div>
  </article>
  {versionsOpen && <VersionsPanel pageId={summary.page_id} headVersion={summary.head_version} connected={connected}
    readOnlyReason={files.readOnlyReason} agent={agent || null} writerSessionId={summary.writer_session_id}
    onCompare={(before, after) => setDiff({ pageId: summary.page_id, before, after })}
    onRestored={retry} onFileRefused={retry} />}
  {/* The Tray button sits in the header, which scrolls with the reader, so
      focus goes back to it without scrolling the reader to the top. */}
  {tray.open && <TrayPanel tray={tray} path={summary.path}
    onClose={() => {
      tray.close();
      trayButton.current?.focus({ preventScroll: true });
    }} />}
  </div>;
}
