import { useEffect, useMemo, useState } from 'react';

import { authFetch, BASE } from '../../api';
import { pageImageSource, pageImageUrl } from './pageImageSource';
import { refusalDetail } from './pages';
import type { ImageSize, PageImageResult, PageImages, PageImagesValue } from './pageImages';
import { withIntrinsicSize } from './svgIntrinsicSize';

const NOT_FOUND: PageImageResult = { kind: 'notFound' };
const TOO_LARGE: PageImageResult = { kind: 'tooLarge' };
const UNSUPPORTED: PageImageResult = { kind: 'unsupported' };
const FAILED: PageImageResult = { kind: 'failed' };

/* Page-file reads in flight at once. Chromium sends at most six requests at a
   time to the server's address, and the Library's stream holds one of them. */
const MAX_READS = 4;

interface Entry {
  /** The latest generation that asked for the path. */
  generation: number;
  /** The settled answer on screen: this generation's, or an earlier one's while `read` runs. */
  result?: PageImageResult;
  /** This generation's read, while it runs. */
  read?: AbortController;
}

interface PageImageStore extends PageImages {
  /** Drops every path `generation` didn't ask for: its read stops and its URL is revoked. */
  prune(generation: number): void;
  /** Aborts every request, revokes every URL and forgets every result. */
  reset(): void;
}

function revoke(result: PageImageResult | undefined) {
  if (result?.kind === 'shown') URL.revokeObjectURL(result.url);
}

/* An SVG sized only by its viewBox gets its width and height from it, so it
   shows at its own size. Bytes that aren't UTF-8 are kept as they are. */
async function sizedSvg(blob: Blob): Promise<Blob> {
  let markup: string;
  try {
    markup = new TextDecoder('utf-8', { fatal: true }).decode(await blob.arrayBuffer());
  } catch {
    return blob;
  }
  const sized = withIntrinsicSize(markup);
  return sized === markup ? blob : new Blob([sized], { type: blob.type });
}

/*
 * One page's image cache. Each generation asks once for every path its text
 * names, since a page's file can change in place under the same name, and the
 * `blob:` URL is shared by the inline image and its zoom. The earlier answer
 * stays on screen until the new one settles, so a remount after a new version
 * shows the image in its first commit, and the replaced URL is revoked once
 * the new one is in place. At most MAX_READS reads run at once, and each
 * read's timeout starts when it leaves the queue. `reset` leaves the store
 * usable, because React's StrictMode runs an effect's cleanup and setup again
 * on mount, after the children's effects have already asked for their images.
 */
function createPageImages(pageId: string, pagePath: string): PageImageStore {
  const entries = new Map<string, Entry>();
  const sizes = new Map<string, ImageSize>();
  const listeners = new Set<() => void>();
  const waiting: (() => void)[] = [];
  let running = 0;

  const notify = () => {
    for (const listener of listeners) listener();
  };

  /* Runs `read` once fewer than MAX_READS run, in the order asked. */
  function queued(read: () => Promise<PageImageResult>): Promise<PageImageResult> {
    return new Promise((resolve) => {
      const start = () => {
        running += 1;
        void read().then(resolve).finally(() => {
          running -= 1;
          waiting.shift()?.();
        });
      };
      if (running < MAX_READS) start();
      else waiting.push(start);
    });
  }

  async function fetchImage(path: string, signal: AbortSignal): Promise<PageImageResult> {
    // A read dropped while it waited sends nothing.
    if (signal.aborted) return FAILED;
    try {
      const url = pageImageUrl(BASE, pageId, path);
      if (!url) return FAILED;
      const response = await authFetch(url, { signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]) });
      // The route's own refusal. Any other 404, such as a sidecar without the route, is a failure.
      if (response.status === 404) return await refusalDetail(response) === 'not_found' ? NOT_FOUND : FAILED;
      if (response.status === 413) return TOO_LARGE;
      if (response.status === 415) return UNSUPPORTED;
      if (!response.ok) return FAILED;
      let blob = await response.blob();
      const type = blob.type.toLowerCase();
      if (!type.startsWith('image/')) return FAILED;
      const vector = type.startsWith('image/svg+xml');
      if (vector) blob = await sizedSvg(blob);
      // A read dropped since it started owns no URL made from its answer.
      if (signal.aborted) return FAILED;
      return { kind: 'shown', url: URL.createObjectURL(blob), vector };
    } catch {
      return FAILED;
    }
  }

  function settle(path: string, read: AbortController, result: PageImageResult) {
    const entry = entries.get(path);
    if (entry?.read !== read) {
      revoke(result);
      return;
    }
    const earlier = entry.result;
    entry.result = result;
    entry.read = undefined;
    // The remembered size belongs to the earlier bytes. The new image measures itself when it loads.
    if (earlier?.kind === 'shown') sizes.delete(path);
    notify();
    revoke(earlier);
  }

  return {
    source: src => pageImageSource(src, pagePath),
    load(path, generation) {
      const entry = entries.get(path);
      if (entry && entry.generation >= generation) return;
      // A read an earlier generation started answers for a file that may have changed since.
      entry?.read?.abort();
      const read = new AbortController();
      entries.set(path, { generation, result: entry?.result, read });
      void queued(() => fetchImage(path, read.signal)).then(result => settle(path, read, result));
    },
    current: path => entries.get(path)?.result,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    broken(path, url) {
      const entry = entries.get(path);
      if (entry?.result?.kind !== 'shown' || entry.result.url !== url) return;
      entry.result = UNSUPPORTED;
      URL.revokeObjectURL(url);
      notify();
    },
    size: path => sizes.get(path),
    remember(path, size) {
      sizes.set(path, size);
    },
    prune(generation) {
      let dropped = false;
      for (const [path, entry] of entries) {
        if (entry.generation >= generation) continue;
        entry.read?.abort();
        revoke(entry.result);
        entries.delete(path);
        sizes.delete(path);
        dropped = true;
      }
      if (dropped) notify();
    },
    reset() {
      for (const entry of entries.values()) {
        entry.read?.abort();
        revoke(entry.result);
      }
      entries.clear();
    },
  };
}

/*
 * The images of the page the reader displays. Null when the page has no stored
 * path, so its images keep showing as alt text. The store lives as long as the
 * page and its path: a new page, or unmounting, aborts its requests and
 * revokes its URLs. A new version of the same page, or new text, moves to
 * the next generation, which asks again for every image its text names, since
 * a save can rewrite an image file in place under the same text. Once that
 * version renders, the images it no longer names are dropped. An image's own
 * page has no text and stays at version 0, so ImagePage passes when its file
 * last changed as `text`, and counts the reads it asks again in `version`.
 */
export function usePageImages(
  pageId: string, pagePath: string | undefined, text: string, version?: number,
): PageImagesValue | null {
  const images = useMemo(() => (pagePath ? createPageImages(pageId, pagePath) : null), [pageId, pagePath]);
  useEffect(() => (images ? () => images.reset() : undefined), [images]);
  const [seen, setSeen] = useState({ images, text, version, generation: 0 });
  let generation = seen.generation;
  if (seen.images !== images || seen.text !== text || seen.version !== version) {
    generation = seen.images === images ? seen.generation + 1 : 0;
    setSeen({ images, text, version, generation });
  }
  // The reader's images ask in their own effects, which run before this one.
  useEffect(() => {
    images?.prune(generation);
  }, [images, generation]);
  return useMemo(() => (images ? { images, generation } : null), [images, generation]);
}
