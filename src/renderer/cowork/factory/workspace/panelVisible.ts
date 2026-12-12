import { createContext, useContext } from 'react';

/* Whether the workspace panel a view sits in is showing, and how many times
   the user has come back to the workspace's panels from elsewhere in the
   window, such as Factory's Terminal under the panes or the other pane. A
   hidden panel keeps its views mounted, so a view that shows a fresh read of
   something the user may change elsewhere, such as their own settings in a
   Terminal, reads it again when its panel shows and when the user comes back.
   Showing, with no returns, outside the workspace. */
export interface PanelLook {
  readonly visible: boolean;
  readonly returns: number;
}

const PanelLookContext = createContext<PanelLook>({ visible: true, returns: 0 });
export const PanelLookProvider = PanelLookContext.Provider;
export function usePanelLook(): PanelLook {
  return useContext(PanelLookContext);
}
