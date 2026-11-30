/* A stand-in for the desktop bridge, set before platform/host reads it, so
   the saved Claude Code task's view runs as it does in the desktop app. A
   relaunch "starts" at once and says it resumed the saved conversation. */
window.antontron = {
  isCodingTerminalRunning: async () => false,
  startCodingTerminal: async () => ({ ok: true, notice: 'resumed' }),
  sendCodingTerminalInput() {},
  resizeCodingTerminal() {},
  killCodingTerminal() {},
  onCodingTerminalData: () => () => {},
  onCodingTerminalExit: () => () => {},
};
