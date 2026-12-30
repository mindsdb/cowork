import { host } from '../../../platform/host';

/**
 * Whose top-left corner the header sits in, where something is drawn over
 * it: a Mac draws the window's lights over a pane that fills the window, Linux
 * draws the desktop's own buttons over it, usually on the right, and an
 * expanded pane reaches the edge of the app's main column.
 */
export function headerCorner({ fillsWindow, expanded }: { fillsWindow?: boolean; expanded?: boolean }) {
  if (fillsWindow) {
    if (!host.isElectron) return undefined;
    if (host.isMac()) return 'window';
    return host.hasWindowButtonOverlay() ? 'window-buttons' : undefined;
  }
  return expanded ? 'main' : undefined;
}
