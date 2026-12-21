import { createContext, useContext } from 'react';
import type { StartCatalog } from './StartPicks';

/* The menus a coordinator's start card offers, for a start from outside the
   Start box, such as a Library page's Send to a coordinator that isn't
   running. Empty where no pane provides them: the start then opens on the
   harness's own default. */
const StartCatalogContext = createContext<StartCatalog>({});
export const StartCatalogProvider = StartCatalogContext.Provider;
export function useStartCatalog(): StartCatalog {
  return useContext(StartCatalogContext);
}
