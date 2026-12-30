// Viewer state that outlives one open of the viewer: the pane unmounts on
// every close, and these were per-session before the split.
const dismissedRepairs = new Set();
let lastBarPick = null; // { model, effort }

export const viewerSession = {
  isRepairDismissed: (id) => !!id && dismissedRepairs.has(id),
  dismissRepair: (id) => { if (id) dismissedRepairs.add(id); },
  barPick: () => lastBarPick,
  setBarPick: (pick) => { lastBarPick = pick; },
  reset: () => { dismissedRepairs.clear(); lastBarPick = null; },
};
