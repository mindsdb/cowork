import { createContext, useContext } from 'react';

/* Opens a work item's page from anywhere in the window, such as a Library
   page's byline. Null while the Inbox isn't mounted. */
const WorkItemOpener = createContext<((id: string) => void) | null>(null);
export const WorkItemOpenerProvider = WorkItemOpener.Provider;
export function useWorkItemOpener(): ((id: string) => void) | null {
  return useContext(WorkItemOpener);
}
