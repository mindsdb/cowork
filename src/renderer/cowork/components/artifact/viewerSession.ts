// Viewer state that outlives one open of the viewer: the pane unmounts on
// every close, and these were per-session before the split.
const dismissedRepairs = new Set<string>();
type BarPick = { model: string; effort: string | null };
let lastBarPick: BarPick | null = null;

export const viewerSession = {
  isRepairDismissed: (id: string) => !!id && dismissedRepairs.has(id),
  dismissRepair: (id: string) => { if (id) dismissedRepairs.add(id); },
  barPick: () => lastBarPick,
  setBarPick: (pick: BarPick) => { lastBarPick = pick; },
  reset: () => { dismissedRepairs.clear(); lastBarPick = null; },
};
