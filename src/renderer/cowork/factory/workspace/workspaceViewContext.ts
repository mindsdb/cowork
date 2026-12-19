import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react';

/* The key of the workspace view a component renders in, or null outside the
   workspace. A view reads it to mark itself, such as a page edit that holds
   unsaved text, which the pane's breadcrumb then shows. */
export const WorkspaceViewContext = createContext<string | null>(null);

/* The element after the pane bar's breadcrumb where the view the pane shows
   draws its "⋯" menu, or null: outside the workspace, and for a view the
   pane keeps mounted while another shows. */
export const WorkspaceBarMenuContext = createContext<HTMLElement | null>(null);

/* Whether the workspace shows the view a component renders in: false for a
   view the pane keeps mounted while another shows, and true outside the
   workspace. */
export const WorkspaceViewShownContext = createContext(true);

/* The value as it stood the last time the view showed. A kept view holds a
   read count with it, so a change reads once when the view shows again, not
   on every change while it is hidden: each read a hidden view sends waits in
   the sidecar beside the reads of the view on screen. */
export function useHeldWhileHidden<T>(value: T): T {
  const shown = useContext(WorkspaceViewShownContext);
  /* It follows the value during render while the view shows, React's
     pattern for state that follows a prop. */
  const [held, setHeld] = useState(value);
  if (shown && !Object.is(held, value)) setHeld(value);
  return shown ? value : held;
}

/* Calls `onEvent` for each event `subscribe` delivers while the view shows.
   A kept view that doesn't show only notes that events came, and calls
   `onEvent` once when it shows again, so its reads never wait in the
   sidecar beside the reads of the view on screen. */
export function useEventsWhileShown(subscribe: (listener: () => void) => () => void, onEvent: () => void): void {
  const shown = useContext(WorkspaceViewShownContext);
  const shownNow = useRef(shown);
  const handler = useRef(onEvent);
  const missed = useRef(false);
  useLayoutEffect(() => {
    handler.current = onEvent;
    shownNow.current = shown;
    if (shown && missed.current) {
      missed.current = false;
      onEvent();
    }
  }, [shown, onEvent]);
  useEffect(() => subscribe(() => {
    if (shownNow.current) handler.current();
    else missed.current = true;
  }), [subscribe]);
}
