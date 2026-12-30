/* The page's tray while the user edits it: the toolbar at a selection, the
   note box, the marks' numbers and the margin's threads, drawn beside the
   text in the editor's own scroller. */
import { useLayoutEffect, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

import type { EditorSurface } from './editorSurface';
import { usePageTray, type ReaderTray } from './trayReader';
import type { DraftSave } from './traySurface';
import type { StoredBody } from './usePageSave';

interface EditorTrayProps {
  surface: EditorSurface;
  tray: ReaderTray;
  /* The newest stored version the page knows, which the notes quote. */
  stored: StoredBody | null;
  /* The same, as it is at the call: a save counts before React renders it. */
  storedNow: () => StoredBody | null;
  /* Stores the draft. */
  onStore: () => Promise<{ save: DraftSave }>;
}

export function EditorTray({ surface, tray, stored, storedNow, onStore }: EditorTrayProps): ReactNode {
  /* Comes before the tray's own effects, which read the surface's text. */
  useLayoutEffect(() => surface.connect(storedNow, () => onStore().then(left => left.save)), [surface, storedNow, onStore]);
  const { overlay, threads } = usePageTray({
    tray, pageId: tray.pageId, version: stored?.version, text: stored?.body ?? '', ready: stored !== null, surface, actions: surface.actions,
  });
  /* The text makes room for the margin while it holds a thread. Stacked
     threads follow the text, where the page renders this. */
  const stacked = tray.stacksThreads === true;
  const hasMargin = threads !== null && !stacked;
  useLayoutEffect(() => surface.showMargin(hasMargin), [surface, hasMargin]);
  return <>
    {createPortal(<>{overlay}{!stacked && threads}</>, surface.overlay)}
    {stacked && threads}
  </>;
}
