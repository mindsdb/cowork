import {
  createContext, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type MouseEvent, type ReactNode,
} from 'react';

import Button from '../../components/ui/Button';
import { ImageAlt } from '../../components/markdown/MarkdownImage';
import { useTranslation } from '../../../lib/i18n';
import { useImageZoom, type ZoomImage } from './ImageZoom';
import { LibraryImageContext, type ImageSize, type PageImagesValue } from './pageImages';

/* True inside a link the reader draws that opens a page or a web address. A
   click there follows the link, so an image in it offers no zoom. */
export const InsideLinkContext = createContext(false);

/* True inside a heading. A Zoom button there would join the heading's name,
   so an image in a heading zooms from a click on it alone. */
export const InsideHeadingContext = createContext(false);

const ALT_CLASS = 'library-reader-image-alt';

/* The smallest image the Zoom button sits over, at the size the reader draws
   it. A smaller one, such as a badge or an icon in a sentence, or a long strip
   that the reader shrinks to a few pixels tall, has its Zoom button right
   after it. */
const OVERLAY_MIN: ImageSize = { width: 96, height: 48 };

const holdsZoom = (size: ImageSize) => size.width >= OVERLAY_MIN.width && size.height >= OVERLAY_MIN.height;

export interface LibraryImageProps {
  src?: string;
  alt?: string;
  title?: string;
  /** The image is its paragraph's only content, so it keeps a block's spacing. */
  standalone?: boolean;
}

/* Every state sits in the same wrapper, which names the image's alt text as
   its words, so a block's text, and every passage saved in it, reads the same
   whether the image loads, shows or fails. The wrapper is an inline block
   while the image loads or shows, or an inline flex row when the Zoom button
   follows the image, so an image in a sentence stays in the sentence and a
   wide one still fits the reader. In the row, the image shrinks to leave
   the button room. Around alt text, the wrapper is inline.
   Only an image alone in its paragraph gets a block's margin: in a sentence,
   the margin would open up the sentence's line. A click on the image bubbles
   to the wrapper's `onClick`. A `framed` wrapper draws a line and round
   corners around the image it holds. */
function Wrapper({ alt, shown, standalone, inlineZoom, framed, onClick, children }: {
  alt: string; shown?: boolean; standalone?: boolean; inlineZoom?: boolean; framed?: boolean;
  onClick?: (event: MouseEvent<HTMLSpanElement>) => void; children?: ReactNode;
}) {
  const layout = (inlineZoom ? 'inline-flex items-end gap-1' : 'relative inline-block')
    + (framed ? ' overflow-hidden rounded-[10px] border border-solid border-line' : '');
  return (
    <span data-image-alt={alt} role="presentation" onClick={onClick}
      className={shown ? `library-image ${layout} max-w-full align-bottom${standalone ? ' my-2' : ''}` : 'library-image'}>
      {children}
    </span>
  );
}

/* A page image in the Library reader. Outside a page backed by a page record,
   where no LibraryImageContext is provided, it shows the alt text. */
export function LibraryImage({ src, alt = '', title, standalone }: LibraryImageProps) {
  const pageImages = useContext(LibraryImageContext);
  if (!pageImages) return <ImageAlt alt={alt} title={title} className={ALT_CLASS} />;
  return <PageImage pageImages={pageImages} src={src} alt={alt} title={title} standalone={standalone} />;
}

function PageImage({ pageImages, src, alt = '', title, standalone }: LibraryImageProps & { pageImages: PageImagesValue }) {
  const source = pageImages.images.source(src);
  if (source.kind === 'file') return <ImageFile pageImages={pageImages} path={source.path} alt={alt} title={title} standalone={standalone} />;
  return <AltImage alt={alt} title={title} notFound={source.kind !== 'remote'} />;
}

/* An image that doesn't show: its alt text, with a note when its file isn't found. */
function AltImage({ alt, title, notFound }: { alt: string; title?: string; notFound?: boolean }) {
  const { t } = useTranslation('factory');
  return (
    <Wrapper alt={alt}>
      <ImageAlt alt={alt} title={title} className={ALT_CLASS} />
      {notFound && <span className="library-reader-image-note ms-1 text-xs text-ink-3">{t('reader.imageNotFound')}</span>}
    </Wrapper>
  );
}

interface ImageFileProps {
  pageImages: PageImagesValue;
  /** The file's path in the project's Library folder. */
  path: string;
  alt: string;
  title?: string;
  standalone?: boolean;
  /** An image's own page draws a line and round corners around it. An image
      too small to hold the Zoom button stays bare, since the corners would
      cut into it. */
  framed?: boolean;
}

/* The image file at `path`, with its Zoom button. */
export function ImageFile({ pageImages: { images, generation }, path, alt, title, standalone, framed }: ImageFileProps) {
  const { t } = useTranslation('factory');
  const insideLink = useContext(InsideLinkContext);
  const insideHeading = useContext(InsideHeadingContext);
  /* The store's settled answer for the path. A remount after a new version
     shows a loaded image in its first commit, and while the new version's
     request runs, the earlier answer stays on screen. */
  const result = useSyncExternalStore(images.subscribe, () => images.current(path));
  const shown = result?.kind === 'shown' ? result : null;
  const url = shown?.url ?? null;
  const vector = shown?.vector ?? false;
  /* The natural size the image last loaded at. The Zoom button waits for it,
     and it keeps the button in place while a new version's bytes load. */
  const [loaded, setLoaded] = useState<{ path: string; size: ImageSize } | null>(null);
  const image = useRef<HTMLImageElement>(null);
  const zoomButton = useRef<HTMLButtonElement>(null);
  /* Whether the image holds the Zoom button at the size the reader draws it,
     measured before paint and again as the reader resizes. Null while the
     image has no box to measure, and then its own size decides. */
  const [drawnHoldsZoom, setDrawnHoldsZoom] = useState<boolean | null>(null);

  useEffect(() => {
    images.load(path, generation);
  }, [images, path, generation]);

  useLayoutEffect(() => {
    const img = image.current;
    if (!img) return undefined;
    const measure = () => setDrawnHoldsZoom(img.offsetWidth && img.offsetHeight
      ? holdsZoom({ width: img.offsetWidth, height: img.offsetHeight }) : null);
    measure();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(measure);
    observer.observe(img);
    return () => observer.disconnect();
  }, [url, loaded]);

  const zoomImage = useMemo<ZoomImage | null>(() => (url
    ? { url, alt, title: alt || t('reader.zoomTitle'), vector } : null), [url, alt, vector, t]);
  // The view follows the image by its path, through a new version and a remount.
  const openZoom = useImageZoom(url && !insideLink ? path : null, zoomImage);

  if (result?.kind === 'notFound') return <AltImage alt={alt} title={title} notFound />;
  if (!result) {
    const size = images.size(path);
    return <Wrapper alt={alt} shown standalone={standalone}>
      {size && <span className="block max-w-full" style={{ width: size.width, aspectRatio: `${size.width} / ${size.height}` }} />}
    </Wrapper>;
  }
  if (!url) return <AltImage alt={alt} title={title} />;

  const reserved = images.size(path);
  const placed = (loaded?.path === path ? loaded.size : null) ?? reserved;
  // The button shows once the image's size is known, so it never jumps after it shows.
  const button = openZoom && !insideHeading && placed ? ((drawnHoldsZoom ?? holdsZoom(placed)) ? 'overlay' : 'after') : null;
  const zoomLabel = alt ? t('reader.zoomNamed', { alt }) : t('reader.zoomUnnamed');
  // In a heading the image is the trigger, and it takes focus back when the view closes.
  const trigger = () => (insideHeading ? image.current : zoomButton.current);
  // A click on the image opens the view, as the Zoom button does.
  const clickImage = openZoom ? (event: MouseEvent<HTMLSpanElement>) => {
    if (image.current && event.target === image.current) openZoom(image.current, trigger(), event);
  } : undefined;
  const zoom = (
    <Button ref={zoomButton} size="xs" aria-label={zoomLabel} data-zoom-key={path}
      onClick={() => image.current && openZoom?.(image.current, trigger())}>{t('reader.zoom')}</Button>
  );
  return (
    <Wrapper alt={alt} shown standalone={standalone} inlineZoom={button === 'after'}
      framed={framed && button === 'overlay'} onClick={clickImage}>
      <img ref={image} src={url} alt={alt} title={title} width={reserved?.width} height={reserved?.height}
        className={openZoom ? 'block h-auto min-w-0 max-w-full cursor-zoom-in' : 'block h-auto min-w-0 max-w-full'}
        tabIndex={openZoom && insideHeading ? -1 : undefined}
        data-zoom-key={openZoom && insideHeading ? path : undefined}
        onLoad={(event) => {
          const { naturalWidth: width, naturalHeight: height } = event.currentTarget;
          if (!width || !height) return;
          images.remember(path, { width, height });
          setLoaded({ path, size: { width, height } });
        }}
        onError={() => images.broken(path, url)} />
      {button === 'overlay' && <span className="absolute right-2 top-2">{zoom}</span>}
      {button === 'after' && zoom}
    </Wrapper>
  );
}
