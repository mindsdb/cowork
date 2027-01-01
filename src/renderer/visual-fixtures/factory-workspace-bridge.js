/* A stand-in for the desktop bridge, set before platform/host reads it, so
   the side bar draws the workspace switch as it does in the desktop app.
   ?hosted adds a launcher that supports hosted Claude, so the Start box's
   picks read as they do signed in on a Mac with Apple silicon. ?agents
   answers the Agents list's memory reading. ?restore answers the restore
   card of a close at 9:41 PM today with three agents open, and ?quit pushes
   the quit dialog's ask for three running agents a moment after the window
   subscribes; ?stopped adds one running agent that stays stopped. ?folder
   keeps the coordinator back for its missing extra folder ~/factory-notes:
   on the card with ?restore, and on a card of its own without. ?layers
   answers the sidecar as running, so Team sources' check for updates on
   open, a write, reaches the fixture's routes. ?signedout answers that
   desktop main names no Factory account, so Factory draws signed out. */
const params = new URLSearchParams(window.location.search);
const hosted = params.has('hosted') || params.has('startbox');
const restore = params.has('restore');
const quit = params.has('quit');
const stopped = params.has('stopped');
const folder = params.has('folder');
/* ?requests draws the coordinators' requests: the shell starts a Replace's
   successor, reads its launch checks as the Start box does, and acts on no
   click, so a Replace the user sends fails. */
const requests = params.has('requests');

const closedAt = new Date();
closedAt.setHours(21, 41, 0, 0);
const RESTORE_CARD = {
  closedAt: closedAt.toISOString(),
  agentCount: 3,
  agents: [
    { sessionId: 'b1', name: 'Build', flowAgent: 'build', workItemTitle: 'Fix invoice rounding', projectLabel: null, back: 'back' },
    { sessionId: 'r1', name: 'Review', flowAgent: 'review', workItemTitle: 'Add retry to the sync job', projectLabel: null, back: 'back_idle' },
    folder
      ? { sessionId: 'coord-1', name: 'coord-auth', flowAgent: 'coordinator', workItemTitle: null, projectLabel: 'auth', back: 'not_back' }
      : { sessionId: 'coord-1', name: 'coord-engineering', flowAgent: 'coordinator', workItemTitle: null, projectLabel: 'engineering', back: 'back' },
  ],
};
const QUIT_ASK = {
  id: 'quit-1',
  agents: RESTORE_CARD.agents.map(({ name, flowAgent, workItemTitle, projectLabel }) => ({ name, flowAgent, workItemTitle, projectLabel })),
  stoppedCount: stopped ? 1 : 0,
  kept: null,
};

/* The Start box members exist only with ?hosted, so every other case reads
   as a shell without the launcher, as before. */
const START = hosted || requests ? {
  supportsHostedClaude: () => true,
  /* The Start box's Tests case runs on Codex · MindsHub, as the Mode board draws it. */
  supportsEngine: () => true,
  heldSetup: async () => null,
  readMemory: async () => null,
  preflight: async () => [],
  agents: async () => [],
  onOpened: () => () => {},
  ...(requests && { startsReplacements: () => true, coordinatorLifecycle: async () => false }),
} : {};

/* Main's kept notice for the coordinator, as a restore leaves it. */
const NOTICES = folder ? [{ sessionId: 'coord-1', folder: '/Users/alex/factory-notes' }] : [];

window.antontron = hosted || restore || quit || folder || requests ? {
  homeDir: '/Users/alex',
  factoryLaunch: {
    ...START,
    resumeAgent: async () => ({ ok: true }),
    restoreCard: async () => (restore ? RESTORE_CARD : null),
    async dismissRestoreCard() {},
    onRestoreCard: () => () => {},
    onQuitAsk(callback) {
      if (!quit) return () => {};
      const timer = setTimeout(() => callback(QUIT_ASK), 300);
      return () => clearTimeout(timer);
    },
    async answerQuit() {},
    onRelaunched: () => () => {},
    extraFoldersUnavailable: async () => NOTICES,
    async dismissExtraFolderUnavailable() {},
    async retryExtraFolders() {},
    onExtraFolderUnavailable: () => () => {},
  },
/* ?agents reads this Mac's memory as the boards name it. */
} : params.has('agents') ? {
  factoryLaunch: { readMemory: async () => ({ level: 'normal', swap: '0.00M' }) },
} : {};

if (params.get('board') === 'SideBar-RowMenu') {
  window.antontron.factoryLaunch = {
    async stop(sessionId, launchSeq, workItemId) {
      const { stopRowMenuAgent } = await import('./factory-workspace');
      return stopRowMenuAgent(sessionId, launchSeq, workItemId);
    },
  };
}

/* ?layers: Code's writes start the sidecar first (ensureCodeService), and it runs. */
if (params.has('layers')) window.antontron.serverStart = async () => ({ running: true });

/* ?signedout: main names no Factory account and pushes no change. */
if (params.has('signedout')) {
  window.antontron.getFactoryAccountState = async () => 'signed_out';
  window.antontron.onFactoryAccountChanged = () => () => {};
}

/* The restore fixture gives desktop main's saved layout back to the real restore hook. */
if (new URLSearchParams(window.location.search).get('board') === 'R14-Relaunch') {
  window.antontron.factoryWorkspace = {
    read: async () => {
      const { savedBoard } = await import('./factory-workspace-samples');
      return { scope: 'fixture', layout: savedBoard('R14-Relaunch') };
    },
    save: async () => {},
    captureClose: async () => {},
    onCloseTab: () => () => {},
  };
  /* Two terminals came back with the work item tabs, as the board's toast counts them. */
  window.antontron.userTerminal = { restoredCount: async () => 2 };
}
