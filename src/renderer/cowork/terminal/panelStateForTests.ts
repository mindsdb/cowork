import { TERMINAL_HEIGHT, terminalHeight, terminalPanel } from './panelState';

/* For tests: the shared Terminal panel state put back, shown or hidden and
   saved so, at its first height. The focus request count keeps climbing, and
   the panel acts only on a request made after it mounts. */
export function resetTerminalPanel({ shown }: { shown: boolean }) {
  if (shown) terminalPanel.show();
  else terminalPanel.hide();
  terminalHeight.set(TERMINAL_HEIGHT.initial);
}
