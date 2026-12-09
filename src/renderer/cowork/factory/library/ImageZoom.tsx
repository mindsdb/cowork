import {
  createContext, useContext, useId, useLayoutEffect, useMemo, useState, useSyncExternalStore,
  type MouseEvent, type ReactNode, type RefObject,
} from 'react';

import Button from '../../components/ui/Button';
import { Modal, ModalHeader } from '../../components/ui/Modal';
import { useTranslation } from '../../../lib/i18n';
import type { ImageSize } from './pageImages';

/** What a zoom trigger shows: the image the view opens on. */
export interface ZoomImage {
  /** A `blob:` URL the page already shows. The view makes no request of its own. */
  url: string;
  alt: string;
  /** The header's title: the image's alt text, or what kind of image it is. */
  title: string;
  /** An SVG or a drawn diagram, which scales up to fill the view. */
  vector: boolean;
  /** A drawn diagram is transparent, so it shows on white as it does in the page. */
  background?: 'white';
}

/** One trigger's image, under the key the view follows it by. */
interface ZoomTarget {
  key: string;
  /** Null while a diagram draws again after a new version. */
  image: ZoomImage | null;
}

/** The images the reader's triggers show now, by key. */
interface ZoomTargets {
  /** Adds a trigger's image. Returns the call that removes it. */
  add(target: ZoomTarget): () => void;
  /** The latest image a trigger with `key` shows, null while each such trigger draws again, undefined when none is on the page. */
  get(key: string): ZoomImage | null | undefined;
  subscribe(listener: () => void): () => void;
}

function createZoomTargets(): ZoomTargets {
  const targets = new Set<ZoomTarget>();
  const listeners = new Set<() => void>();
  const notify = () => {
    for (const listener of listeners) listener();
  };
  return {
    add(target) {
      targets.add(target);
      notify();
      return () => {
        targets.delete(target);
        notify();
      };
    },
    get(key) {
      let found: ZoomImage | null | undefined;
      for (const target of targets) {
        if (target.key === key) found = target.image ?? found ?? null;
      }
      return found;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

interface ImageZoomValue {
  targets: ZoomTargets;
  open(key: string, shown: HTMLImageElement, trigger: HTMLElement | null): void;
}

/* Provided by the Library reader. Null in every other Markdown view, such as
   a skill's, which can itself be a modal, so its images offer no zoom. */
const ImageZoomContext = createContext<ImageZoomValue | null>(null);

/**
 * Offers the reader's zoom on what a trigger shows. `key` names the image
 * across versions, so a view open on it follows a new `blob:` URL and a
 * remount, and closes once no trigger shows it: an image's path, or a
 * diagram's source. A null key offers no zoom. Returns the call that opens
 * the view on the image as the page shows it, with the control that takes
 * focus back, or null where the reader offers no zoom. Given the click on the
 * image, it keeps a click that ends a text selection as a selection.
 */
export function useImageZoom(key: string | null, image: ZoomImage | null) {
  const zoom = useContext(ImageZoomContext);
  useLayoutEffect(() => {
    if (!zoom || key === null) return undefined;
    return zoom.targets.add({ key, image });
  }, [zoom, key, image]);
  if (!zoom || key === null) return null;
  return (shown: HTMLImageElement, trigger: HTMLElement | null, click?: MouseEvent) => {
    if (click) {
      const selection = window.getSelection();
      if (selection && !selection.isCollapsed) return;
      click.preventDefault();
    }
    zoom.open(key, shown, trigger);
  };
}

interface OpenZoom {
  key: string;
  /** The size the page showed the image at, which the view never goes below. */
  floor: ImageSize;
  /** The image's own pixels, as the page decoded them. */
  natural: ImageSize;
  trigger: HTMLElement | null;
}

/* Where focus goes when the view closes: the control that opened it while it
   is on the page, else the trigger that shows the image now (a new version
   can draw it again), else the reader. */
function returnFocus(container: HTMLElement | null, zoom: OpenZoom): HTMLElement | null {
  if (zoom.trigger?.isConnected) return zoom.trigger;
  const triggers = container ? Array.from(container.querySelectorAll<HTMLElement>('[data-zoom-key]')) : [];
  const trigger = triggers.find(element => element.dataset.zoomKey === zoom.key);
  if (trigger || !container) return trigger ?? null;
  if (!container.hasAttribute('tabindex')) container.tabIndex = -1;
  return container;
}

interface ImageZoomProviderProps {
  /** The page the reader shows. Another page closes the view. */
  pageId: string;
  /** The reader's scroll container, which takes focus when no trigger is left. */
  container: RefObject<HTMLElement | null>;
  children: ReactNode;
}

/**
 * The Library reader's one zoom view. Its triggers sit in the page's blocks,
 * which a new version can remount, so the view lives here: it stays open while
 * a trigger shows its image, and returns focus, without scrolling, to the
 * trigger on the page when it closes.
 */
export function ImageZoomProvider({ pageId, container, children }: ImageZoomProviderProps) {
  const [targets] = useState(createZoomTargets);
  const [zoom, setZoom] = useState<OpenZoom | null>(null);
  const [shownPage, setShownPage] = useState(pageId);
  if (shownPage !== pageId) {
    setShownPage(pageId);
    setZoom(null);
  }
  const value = useMemo<ImageZoomValue>(() => ({
    targets,
    open(key, shown, trigger) {
      const { width, height } = shown.getBoundingClientRect();
      setZoom({ key, floor: { width, height }, natural: { width: shown.naturalWidth, height: shown.naturalHeight }, trigger });
    },
  }), [targets]);
  const current = useSyncExternalStore(targets.subscribe, () => (zoom ? targets.get(zoom.key) : undefined));
  // A diagram that draws again keeps the view on its last image.
  const [held, setHeld] = useState<ZoomImage | null>(null);
  if (current && current !== held) setHeld(current);
  // The page no longer shows the image.
  if (zoom && current === undefined) setZoom(null);
  const image = current ?? held;

  return (
    <ImageZoomContext.Provider value={value}>
      {children}
      {zoom && image && (
        <ImageZoom key={zoom.key} image={image} floor={zoom.floor} natural={zoom.natural} onClose={() => setZoom(null)}
          finalFocus={() => {
            // Found once the close has committed, as Base UI moves focus.
            queueMicrotask(() => returnFocus(container.current, zoom)?.focus({ preventScroll: true }));
            return false;
          }} />
      )}
    </ImageZoomContext.Provider>
  );
}

/* The room the view leaves around the image, in pixels. */
const INSET = 16;

/**
 * The size the view shows an image at. Actual size is the image's own pixels.
 * Fit is the largest size the room holds, never above a raster image's own
 * pixels, while a vector image scales up to fill the room. Neither goes below
 * the size the page showed it at in either direction, so the view scrolls when
 * that is larger than the room. A drawn diagram's natural size is rounded to
 * whole pixels, so the page's box can have a slightly different shape, and the
 * larger of the two ratios keeps both directions at least the page's size.
 * Whole pixels keep a fitted image inside the room.
 */
export function zoomedSize(natural: ImageSize, room: ImageSize, floor: ImageSize, vector: boolean, actual: boolean): ImageSize {
  if (actual) return natural;
  const fit = Math.min(room.width / natural.width, room.height / natural.height);
  const scale = vector ? fit : Math.min(fit, 1);
  const least = Math.max(floor.width / natural.width, floor.height / natural.height);
  if (scale >= least) return { width: Math.floor(natural.width * scale), height: Math.floor(natural.height * scale) };
  return { width: Math.ceil(natural.width * least), height: Math.ceil(natural.height * least) };
}

interface ImageZoomProps {
  image: ZoomImage;
  floor: ImageSize;
  natural: ImageSize;
  /** Moves focus when the view closes, as Base UI's `finalFocus` takes it. */
  finalFocus: () => boolean;
  onClose: () => void;
}

/*
 * One image in Cowork's Modal, which brings Esc, Close, the backdrop click,
 * the focus trap and the scroll lock. It opens fitted to the window, as
 * `zoomedSize` says. A click on the image, or Actual size, shows its own
 * pixels, centered when they fit and scrolling when they don't. The view
 * holds the one image and no link, frame or download.
 */
function ImageZoom({ image, floor, natural: decoded, finalFocus, onClose }: ImageZoomProps) {
  const { t } = useTranslation('factory');
  const titleId = useId();
  const [actualSize, setActualSize] = useState(false);
  const toggle = () => setActualSize(actual => !actual);
  // A new version can rewrite the image under the same key; its own load measures it.
  const [natural, setNatural] = useState(decoded);
  const [scroller, setScroller] = useState<HTMLDivElement | null>(null);
  const [room, setRoom] = useState<ImageSize | null>(null);
  useLayoutEffect(() => {
    if (!scroller) return undefined;
    const measure = () => setRoom({ width: scroller.clientWidth - 2 * INSET, height: scroller.clientHeight - 2 * INSET });
    measure();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(measure);
    observer.observe(scroller);
    return () => observer.disconnect();
  }, [scroller]);
  const size = room && natural.width > 0 && natural.height > 0
    ? zoomedSize(natural, room, floor, image.vector, actualSize) : undefined;

  return (
    <Modal open onClose={onClose} labelledBy={titleId} width="min(96vw, 1600px)" height="92vh" finalFocus={finalFocus}>
      <ModalHeader id={titleId} title={image.title} onClose={onClose}
        right={<Button size="xs" aria-pressed={actualSize} onClick={toggle}>{t('reader.actualSize')}</Button>} />
      {/* A click on the image does what Actual size does, which is the keyboard's way in. */}
      <div ref={setScroller} role="presentation" data-image-zoom={actualSize ? 'actual' : 'fit'}
        className="flex min-h-0 flex-1 overflow-auto bg-surface-2" style={{ padding: INSET }}
        onClick={event => { if (event.target instanceof HTMLImageElement) toggle(); }}>
        <img src={image.url} alt={image.alt} draggable={false}
          onLoad={(event) => {
            const { naturalWidth: width, naturalHeight: height } = event.currentTarget;
            if (width && height && (width !== natural.width || height !== natural.height)) setNatural({ width, height });
          }}
          className={`m-auto block max-w-none shrink-0 ${actualSize ? 'cursor-zoom-out' : 'cursor-zoom-in'}`}
          style={{ width: size?.width, height: size?.height, background: image.background }} />
      </div>
    </Modal>
  );
}
