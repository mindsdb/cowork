/*
 * "Update it with an agent" outside React: a page's action asks for the Start
 * box, and the window's hook opens Factory's Start tab with the page's address
 * typed in, on the page's project, carrying the page as the grant. Nothing is
 * sent until the user clicks Start.
 */

import { useEffect, useLayoutEffect, useRef } from 'react';
import { seedPageUpdateDraft, seedTrayDraft, type PageUpdateOpening } from './FactoryStartBox';

/** A Library page an agent is asked to update. */
export interface PageUpdateTarget {
  pageId: string;
  projectId: string;
  /** The page's `library:` Markdown address, the text Copy address copies. */
  address: string;
}

type PageUpdateListener = (target: PageUpdateTarget) => void;

const listeners = new Set<PageUpdateListener>();
interface TrayStartLine { projectId: string; text: string; confirmReplace: () => Promise<boolean> }
const trayListeners = new Set<(target: TrayStartLine) => void>();

/** A start line the user picked on an answered tray send. */
export function requestTrayStart(target: TrayStartLine): void {
  for (const listener of trayListeners) listener(target);
}

export function requestPageUpdate(target: PageUpdateTarget): void {
  for (const listener of listeners) listener(target);
}

export function onPageUpdateRequest(listener: PageUpdateListener): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/**
 * The window calls this once. On each request it puts the page's address,
 * project and grant in `storeKey`'s Start tab draft, and then calls `openStart`
 * with the page's project and the opening for the Start tab's box. A draft
 * whose first agent holds a setup stays as it is, and the opening is null.
 * Only the newest request opens, and only while its store is the window's.
 */
export function usePageUpdateStart(
  storeKey: string,
  openStart: (projectId: string, opening: PageUpdateOpening | null) => void,
): void {
  const latest = useRef({ storeKey, openStart });
  useLayoutEffect(() => { latest.current = { storeKey, openStart }; });
  useEffect(() => {
    let requests = 0;
    async function prepare(target: PageUpdateTarget | TrayStartLine) {
      const request = ++requests;
      const store = latest.current.storeKey;
      const current = () => request === requests && latest.current.storeKey === store;
      const opening = 'text' in target ? await seedTrayDraft(store, target.projectId, target.text, target.confirmReplace, current) : await seedPageUpdateDraft(store, {
        projectId: target.projectId, text: target.address, updatePageId: target.pageId,
      });
      const { storeKey: shown, openStart: open } = latest.current;
      if (opening === false || request !== requests || shown !== store) return;
      open(target.projectId, opening);
    }
    const offPage = onPageUpdateRequest(prepare);
    trayListeners.add(prepare);
    return () => { ++requests; offPage(); trayListeners.delete(prepare); };
  }, []);
}
