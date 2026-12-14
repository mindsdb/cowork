import { createContext } from 'react';

/* The key of the workspace view a component renders in, or null outside the
   workspace. A view reads it to mark itself, such as a page edit that holds
   unsaved text, which the pane's breadcrumb then shows. */
export const WorkspaceViewContext = createContext<string | null>(null);

/* The element after the pane bar's breadcrumb where the view the pane shows
   draws its "⋯" menu, or null: outside the workspace, and for a view the
   pane keeps mounted while another shows. */
export const WorkspaceBarMenuContext = createContext<HTMLElement | null>(null);
