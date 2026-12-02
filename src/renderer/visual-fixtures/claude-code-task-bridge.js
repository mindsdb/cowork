/* A stand-in for the desktop bridge, set before platform/host reads it, so
   the saved Claude Code task's view runs as it does in the desktop app. It
   has inspectCodingTask, so platform/host reads it as a current shell rather
   than one to update. A relaunch "starts" at once and says it resumed the
   saved conversation. */
window.antontron = {
  isCodingTerminalRunning: async () => false,
  startCodingTerminal: async () => ({ ok: true, notice: 'resumed' }),
  sendCodingTerminalInput() {},
  resizeCodingTerminal() {},
  killCodingTerminal() {},
  inspectCodingTask: async () => ({
    ok: true,
    work: {
      worktree: null,
      branch: null,
      uncommitted: [],
      ignored: [],
      unheldCommits: [],
      unheldCommitCount: 0,
      unheldShas: [],
      head: null,
      branchTip: null,
    },
  }),
  removeCodingTask: async () => ({ ok: true }),
  onCodingTerminalData: () => () => {},
  onCodingTerminalExit: () => () => {},
};
