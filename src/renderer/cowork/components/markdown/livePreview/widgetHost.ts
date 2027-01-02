import { createElement, Fragment, useSyncExternalStore, type JSX, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Facet, type Extension } from '@codemirror/state';

import type { NeedsYourWordOptions } from '../needsYourWord';

/* Where live preview's widgets render their React content. A widget's
   toDOM() makes the element CodeMirror places and mounts its content on it,
   and its destroy() unmounts it. The editor component renders every mounted
   entry through a portal, inside its own React tree, so the contexts of the
   editor's ancestors, such as the Library's image context, reach each
   widget. A root of its own per widget would lose them. */
export interface PreviewLinks extends NeedsYourWordOptions {
  readerPageId?: string;
  onLibraryLink?: (href: string) => void;
}

export interface PreviewExtensions {
  /* The caret and widget host also serve the source view. */
  base: Extension;
  drawing: Extension;
}

/* The Library provides one set of preview extensions per open document. */
export type LivePreview = (host: WidgetHostStore, links: PreviewLinks) => PreviewExtensions;

export const previewLinks = /*@__PURE__*/ Facet.define<PreviewLinks, PreviewLinks>({
  combine: values => values[0] ?? {},
});

export interface WidgetHostStore {
  /* Renders `node` into `el`, or renders it again with new content. */
  mount(el: HTMLElement, node: ReactNode): void;
  unmount(el: HTMLElement): void;
  /* Calls `listener` after each mount or unmount, and returns the call that stops it. */
  subscribe(listener: () => void): () => void;
  /* Every mounted element and its content. A mount or an unmount makes a new map. */
  snapshot(): ReadonlyMap<HTMLElement, ReactNode>;
}

/* Each mounted element's portal key, set when it first mounts, so a portal
   keeps its React state while other widgets come and go. */
const portalKeys = /*@__PURE__*/ new WeakMap<HTMLElement, string>();
let nextPortalKey = 0;

export function createWidgetHost(): WidgetHostStore {
  let entries: ReadonlyMap<HTMLElement, ReactNode> = new Map();
  const listeners = new Set<() => void>();
  const publish = (next: ReadonlyMap<HTMLElement, ReactNode>) => {
    entries = next;
    for (const listener of [...listeners]) listener();
  };
  return {
    mount(el, node) {
      if (!portalKeys.has(el)) {
        portalKeys.set(el, String(nextPortalKey));
        nextPortalKey += 1;
      }
      publish(new Map(entries).set(el, node));
    },
    unmount(el) {
      if (!entries.has(el)) return;
      const next = new Map(entries);
      next.delete(el);
      publish(next);
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    snapshot: () => entries,
  };
}

/* The editor's widget host. A view without live preview has none. */
export const widgetHost = /*@__PURE__*/ Facet.define<WidgetHostStore | null, WidgetHostStore | null>({
  combine: values => values[0] ?? null,
});

/* Renders each mounted widget's content into its element. The component
   sits inside the editor's own React tree, and each widget's element sits
   inside the editor's own DOM, so an event in a widget reaches the same
   React handlers of the editor's ancestors that an event in the text does,
   such as the Library page's Cmd-S. Nothing stops it at the portal: React's
   stopPropagation() stops the native event too, which would keep it from the
   window's shortcuts and from the document's handlers that close a menu on
   a click outside it. Only a block widget's root stops two events, each for
   the text's sake (BlockWidget.toDOM): a middle click on a link, which
   could bypass the host, and a drop that holds no image, which would break the block. */
export function WidgetPortals({ host }: { host: WidgetHostStore }): JSX.Element {
  const entries = useSyncExternalStore(host.subscribe, host.snapshot);
  return createElement(Fragment, null, Array.from(entries, ([el, node]) => createPortal(node, el, portalKeys.get(el))));
}
