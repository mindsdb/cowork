import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { LIBRARY_MAX_FILE_BYTES } from '../../../../shared/factory-contract';
import { currentLocale, useTranslation } from '../../../lib/i18n';
import { libraryMarkdownAddress } from '../../components/markdown/markdownReader';
import { PageHeader } from '../../components/collection';
import Ico from '../../components/Icons';
import OverflowMenu from '../../components/OverflowMenu';
import Alert from '../../components/ui/Alert';
import { copyText } from '../../lib/clipboard';
import { dateTitle, dayLabel } from '../inbox/inboxLabels';
import { useNow } from '../inbox/useNow';
import { remindOnZ } from '../keys/factoryKeys';
import { LibraryKindChip } from '../parts';
import { WorkspaceBarMenu } from '../workspace/WorkspaceBarMenu';
import { focusLibraryHeading } from './focusLibraryHeading';
import { ImageZoomProvider } from './ImageZoom';
import { ImageFile } from './LibraryImage';
import type { LibraryPageProps } from './LibraryPage';
import { LoadError } from './LoadError';
import { MissingFileLine, useFocusFallback, WatcherStoppedNotice } from './PageFileLines';
import type { PageImageResult, PageImagesValue } from './pageImages';
import { folderOfPath, type PageDetail } from './pages';
import { formatMegabytes } from './sourcePages';
import { usePage } from './usePage';
import { usePageImages } from './usePageImages';
import './library-page.css';
import './image-page.css';

/* An answer a later read of the page can change with the file's own date
   unmoved: a file whose permissions came back, or a request that failed. */
function asksAgain(result: PageImageResult | undefined): boolean {
  return result?.kind === 'notFound' || result?.kind === 'failed';
}

const nothingToFollow = () => () => {};

/* The image's file, or a line that says why Cowork can't show it. A failed
   read has its line, with Retry, in ImagePage. */
function Picture({ pageImages, path, name, result }: {
  pageImages: PageImagesValue; path: string; name: string; result: PageImageResult | undefined;
}) {
  const { t } = useTranslation('factoryLibrary');
  const { images, generation } = pageImages;
  /* A child asks, since its effects run before the parent's, where
     usePageImages drops what this generation didn't ask for. */
  useEffect(() => { images.load(path, generation); }, [images, path, generation]);
  if (!result) return <p role="status">{t('loading')}</p>;
  switch (result.kind) {
    case 'shown':
      return <ImageFile pageImages={pageImages} path={path} alt={name} framed />;
    case 'tooLarge':
      return <Alert variant="warning" role="status">
        {t('imagePage.tooLarge', { limit: formatMegabytes(LIBRARY_MAX_FILE_BYTES, 1024 * 1024, currentLocale()) })}</Alert>;
    case 'unsupported':
      return <Alert variant="warning" role="status">{t('imagePage.unsupported')}</Alert>;
    // The page's own read says a missing file is missing, so this one is there and can't be read.
    case 'notFound':
      return <Alert variant="warning" role="status">{t('file.unreadable')}</Alert>;
    case 'failed':
      return null;
  }
}

/* The day the image's file changed, with the full date on hover. */
function ChangedAt({ at }: { at: string }) {
  const { t } = useTranslation('factoryLibrary');
  const now = useNow();
  return <time dateTime={at} title={dateTitle(at, currentLocale())}>
    {t('imagePage.changed', { date: dayLabel(at, now, currentLocale()) })}</time>;
}

type ImagePageProps = Pick<LibraryPageProps, 'summary' | 'listed' | 'opened' | 'refreshRead' | 'folderName' | 'navigationActive' | 'visible'
  | 'onDisplayed' | 'onMissing' | 'onList' | 'onBack' | 'onRemind' | 'remindDisabled' | 'onMoveToTrash' | 'trashDisabled' | 'markError'>;

/* An image file from the project's own Library folder: its name, its folder
   and the day it changed, then the image with the reader's Zoom. An image has
   no text and no version, and never shows as unread, so it offers none of what
   LibraryPage draws for those. */
export function ImagePage({
  summary: initial, listed, opened, refreshRead, folderName, navigationActive = true, visible = true, onDisplayed, onMissing, onList, onBack,
  onRemind, remindDisabled = false, onMoveToTrash, trashDisabled = false, markError,
}: ImagePageProps) {
  const { t } = useTranslation('factoryLibrary');
  const { t: tReader } = useTranslation('factory');
  const { page, failure, retry } = usePage(initial.page_id, refreshRead, initial, opened, onMissing, visible);
  const summary = listed || !page ? initial : page;
  const article = useRef<HTMLElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const [menu, setMenu] = useState<HTMLSpanElement | null>(null);
  const [copyFailed, setCopyFailed] = useState(false);
  /* A reminder that falls due clears the image's read time, which would keep it
     above the newer images of its folder. The host marks it read again. */
  useEffect(() => { if (page) onDisplayed(page); }, [page, onDisplayed]);

  const missing = page?.file_state === 'missing';
  /* Cowork shows only the file itself, never what a link leads to. */
  const link = page?.file_state === 'link';
  const unreadable = page?.file_state === 'unreadable';
  /* A sync can keep a replaced image's date. Its revision follows the file
     itself. Older sidecars give us only the date. A transient failure also
     asks again on each new read of the page. */
  const [read, setRead] = useState<{ page: PageDetail | null; again: number }>({ page, again: 0 });
  const path = page && !missing && !link && !unreadable ? page.path : undefined;
  const pageImages = usePageImages(initial.page_id, path, page?.image_revision ?? page?.updated_at ?? '', read.again);
  const images = pageImages?.images;
  const result = useSyncExternalStore(images?.subscribe ?? nothingToFollow, () => (path ? images?.current(path) : undefined));
  if (read.page !== page) setRead({ page, again: read.again + Number(asksAgain(result)) });

  const focusOnOpen = useRef(navigationActive);
  useLayoutEffect(() => {
    if (focusOnOpen.current) focusLibraryHeading(article.current);
  }, []);
  /* Retry leaves with its line once the read succeeds, so focus goes to the heading. */
  const retriedFromRef = useFocusFallback(() => focusLibraryHeading(article.current));
  function readAgain() {
    retriedFromRef.current = document.activeElement;
    retry();
  }

  async function copyAddress() {
    setCopyFailed(!await copyText(libraryMarkdownAddress(summary.page_id, summary.title)));
  }
  function remind() {
    onRemind?.(summary, menu?.querySelector('button') ?? null);
  }
  const archive = onMoveToTrash && (() => onMoveToTrash(summary));

  const place = folderName !== undefined && [folderName, folderOfPath(summary.path)].filter(Boolean).join('/');
  return <div className="library-page">
    <article ref={article} className="library-page__col">
      {/* Z from anywhere in the page bubbles to this wrapper, which only catches it. */}
      <div role="presentation" className="contents" onKeyDown={event => { if (onRemind && !remindDisabled) remindOnZ(event, remind); }}>
        {onList && <PageHeader crumbs={[{ label: t('title'), onClick: onList }]} onBack={onBack} className="pl-4" />}
        <div className="library-page-title">
          <span className="library-page-title__lead">
            <h1 className="library-page-title__name" title={summary.title}>{summary.title}</h1>
            <LibraryKindChip group="images" />
          </span>
          <WorkspaceBarMenu><span ref={setMenu}><OverflowMenu size="sm" icon={Ico.more(14)} items={[
            ...onRemind ? [{ id: 'remind', label: t('reminders.action'), hint: 'Z', disabled: remindDisabled, onClick: remind }] : [],
            { id: 'copy-address', label: tReader('reader.copyAddress'), onClick: () => void copyAddress() },
            ...archive ? [
              { id: 'trash-separator', separator: true },
              { id: 'move-to-trash', label: t('archived.move'), danger: true, disabled: trashDisabled, onClick: archive },
            ] : [],
          ]} /></span></WorkspaceBarMenu>
        </div>
        <div className="library-image-page__meta select-text">
          {place && <><span className="library-image-page__folder">{place}</span><span aria-hidden="true">·</span></>}
          <ChangedAt at={page?.updated_at ?? summary.updated_at} />
        </div>
        <div ref={body} className="library-image-page__body">
          <div className="library-image-page__lines select-text">
            {markError}
            {copyFailed && <Alert role="alert" variant="danger">{tReader('reader.copyFailed')}</Alert>}
            {page?.watcher_stopped && <WatcherStoppedNotice stopped={page.watcher_stopped} />}
            {(failure || result?.kind === 'failed') && <LoadError message={t('pageLoadError')} retry={readAgain} />}
            {missing && <MissingFileLine title={summary.title} onRemove={archive} removeDisabled={trashDisabled} />}
            {link && <Alert variant="warning" role="status">{t('file.link')}</Alert>}
            {unreadable && <Alert variant="warning" role="status">{t('file.unreadable')}</Alert>}
          </div>
          {!page && !failure && <p role="status">{t('loading')}</p>}
          {pageImages && path && <ImageZoomProvider pageId={initial.page_id} container={body}>
            <Picture pageImages={pageImages} path={path} name={summary.title} result={result} />
          </ImageZoomProvider>}
        </div>
      </div>
    </article>
  </div>;
}
