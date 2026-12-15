/* A stand-in for the desktop bridge on the Work page (factory-branch.tsx's
   ?case=work), set before platform/host reads it: this shell runs hosted
   Claude Code and Codex · MindsHub, so "Your default picks" lists its lines
   as the desktop app does, and the folder picker answers a folder inside a
   checkout, which ?folder=refused's save refuses. Nothing here launches a
   process. */

if (new URLSearchParams(window.location.search).get('case') === 'work') {
  Object.assign(window, { antontron: {
    factoryLaunch: { supportsHostedClaude: () => true, supportsEngine: () => true, heldSetup: async () => null, readMemory: async () => null },
    pickCodeFolder: async () => ({ ok: true, path: '/Users/alex/Projects/mindsdb/worktrees' }),
  } });
}

export {};
