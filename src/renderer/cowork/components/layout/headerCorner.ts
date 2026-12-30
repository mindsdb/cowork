import { host } from '../../../platform/host';

/**
 * Whose top-left corner the header sits in, where something is drawn over
 * it: a Mac draws the window's buttons over a pane that fills the window, and
 * an expanded pane reaches the edge of the app's main column.
 */
export function headerCorner({ fillsWindow, expanded }: { fillsWindow?: boolean; expanded?: boolean }) {
  if (fillsWindow) return host.isElectron && host.isMac() ? 'window' : undefined;
  return expanded ? 'main' : undefined;
}
