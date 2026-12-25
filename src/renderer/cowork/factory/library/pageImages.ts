import { createContext } from 'react';

import type { PageImageSource } from './pageImageSource';

/* The types and context the reader's image component reads. This module
   loads no request code, so every Markdown view that renders the reader's
   components stays free of the API client. */

/** How a kept image ended: shown from a `blob:` URL, or one of its alt-text
    states. A shown SVG is `vector`, which zoom scales up to fill its view.
    `unsupported` is a file that is no image the window can draw: an image's
    own page asked for it and the route answered 415, or its bytes didn't
    decode. */
export type PageImageResult =
  | { kind: 'shown'; url: string; vector: boolean }
  | { kind: 'notFound' }
  | { kind: 'tooLarge' }
  | { kind: 'unsupported' }
  | { kind: 'failed' };

export interface ImageSize {
  width: number;
  height: number;
}

/** The images of one displayed page, loaded through the sidecar's page-file route. */
export interface PageImages {
  /** Classifies an image `src` as the page wrote it. */
  source(src: string | undefined): PageImageSource;
  /** Asks for a kept path once per generation. The earlier answer stays current until the new one settles. */
  load(path: string, generation: number): void;
  /** The settled answer a kept path shows now, or undefined before its first one. */
  current(path: string): PageImageResult | undefined;
  /** Calls `listener` whenever an answer changes. Returns the call that stops it. */
  subscribe(listener: () => void): () => void;
  /** Counts a shown URL the browser couldn't draw as unsupported. The next generation asks again. */
  broken(path: string, url: string): void;
  /** The natural size an image showed at, so a remount reserves its space. */
  size(path: string): ImageSize | undefined;
  remember(path: string, size: ImageSize): void;
}

export interface PageImagesValue {
  images: PageImages;
  /** Counts the page's versions while it shows: a new one asks again for every image. */
  generation: number;
}

/* Null outside a Library page backed by a page record (skills, memory and
   every other reader view), where images keep showing as their alt text. */
export const LibraryImageContext = createContext<PageImagesValue | null>(null);
