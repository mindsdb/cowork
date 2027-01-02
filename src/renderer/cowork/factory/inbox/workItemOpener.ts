import { createContext, useContext } from 'react';

/** Opens a work item's page. `title` is its title as the caller knows it, or null when it has none. */
export type WorkItemOpen = (id: string, title: string | null) => void;

/* Opens a work item's page from anywhere in the window, such as a Library
   page's byline. Null while the Inbox isn't mounted. */
const WorkItemOpener = createContext<WorkItemOpen | null>(null);
export const WorkItemOpenerProvider = WorkItemOpener.Provider;
export function useWorkItemOpener(): WorkItemOpen | null {
  return useContext(WorkItemOpener);
}
