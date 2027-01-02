import { useContext, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { WorkspaceBarMenuContext } from './workspaceViewContext';

/* Draws a view's "⋯" menu after its pane bar's breadcrumb while the pane
   shows the view, and in place everywhere else, such as a view the pane
   keeps hidden or a page outside the workspace. */
export function WorkspaceBarMenu({ children }: { children: ReactNode }) {
  const slot = useContext(WorkspaceBarMenuContext);
  return slot ? createPortal(children, slot) : children;
}
