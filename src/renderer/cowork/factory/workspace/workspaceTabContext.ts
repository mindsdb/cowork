import { createContext } from 'react';

/* The key of the workspace tab a view renders in, or null outside the
   workspace. A view reads it to mark its own tab, such as a page edit that
   holds unsaved text. */
export const WorkspaceTabContext = createContext<string | null>(null);
