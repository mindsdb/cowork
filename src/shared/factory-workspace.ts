/** The work item page's tabs, in the order the page draws them. */
export const WORK_ITEM_TABS = ['overview', 'terminal', 'chat', 'details', 'activity', 'messages'] as const;
export type WorkItemTab = typeof WORK_ITEM_TABS[number];

/** The layout persisted in desktop main. View contents and terminal output stay with their owners. */
export interface WorkspaceLocation {
  kind: 'welcome' | 'inbox' | 'agents' | 'library' | 'start' | 'workItem' | 'agent' | 'page' | 'coordinator';
  id?: string;
  projectId?: string;
  workItemId?: string;
  heading?: string;
  /* The heading id a page opens at when it has no `heading`. */
  fallbackHeading?: string;
  line?: number;
  section?: 'chat' | 'terminal' | 'messages';
  /* The tab a work item's page shows. */
  tab?: WorkItemTab;
}

export type WorkspaceMode = 'cowork' | 'code' | 'factory';

/** The steps a pane's history keeps, in the renderer and in the saved layout. */
export const WORKSPACE_HISTORY_LIMIT = 50;

/** Each pane's history of views and the step it shows, the split and the active pane. */
export interface SavedWorkspace {
  mode?: WorkspaceMode;
  panes: { history: WorkspaceLocation[]; index: number }[];
  activePane: number;
  splitFraction: number;
}

export interface FactoryWorkspaceBridge {
  read(): Promise<{ scope: string; layout: SavedWorkspace | null }>;
  save(scope: string, layout: SavedWorkspace): Promise<void>;
  captureClose(active: boolean): Promise<void>;
  /** Desktop main's close chord, Cmd+W on macOS, which closes the second pane. */
  onClosePane(callback: () => void): () => void;
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function text(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

function indexOfArray(index: unknown, array: unknown[]): index is number {
  return typeof index === 'number' && Number.isInteger(index) && index >= 0 && index < array.length;
}

function workItemTab(value: unknown): value is WorkItemTab {
  return (WORK_ITEM_TABS as readonly unknown[]).includes(value);
}

function invalid(): never {
  throw new Error('Invalid Factory workspace layout');
}

function location(value: unknown): WorkspaceLocation {
  if (!record(value)) return invalid();
  const kind = value.kind;
  let route: WorkspaceLocation;
  switch (kind) {
    case 'welcome': case 'inbox': case 'agents': case 'library': case 'start':
      route = { kind };
      break;
    case 'workItem': case 'agent': case 'page':
      if (!text(value.id)) return invalid();
      route = { kind, id: value.id };
      break;
    /* A project's coordinator page, which names its project. */
    case 'coordinator':
      if (!text(value.projectId)) return invalid();
      route = { kind };
      break;
    default: return invalid();
  }
  for (const field of ['projectId', 'workItemId', 'heading', 'fallbackHeading'] as const) {
    if (value[field] !== undefined) {
      if (!text(value[field])) return invalid();
      route[field] = value[field];
    }
  }
  if (value.line !== undefined) {
    if (typeof value.line !== 'number' || !Number.isSafeInteger(value.line) || value.line < 1) return invalid();
    route.line = value.line;
  }
  if (value.section !== undefined) {
    if (value.section !== 'chat' && value.section !== 'terminal' && value.section !== 'messages') return invalid();
    route.section = value.section;
  }
  /* A tab this build's work item page doesn't draw, or a tab on another kind of step, drops, and the page opens on its first tab. */
  if (kind === 'workItem' && workItemTab(value.tab)) route.tab = value.tab;
  return route;
}

/** Pick the fields needed to reopen the views. Titles, content and transient load state are never stored.
 * A layout in any other shape, such as the tab lists an earlier build saved, is refused. */
export function savedWorkspace(value: unknown): SavedWorkspace {
  if (!record(value) || !Array.isArray(value.panes) || value.panes.length < 1 || value.panes.length > 2
    || !indexOfArray(value.activePane, value.panes) || typeof value.splitFraction !== 'number'
    || !Number.isFinite(value.splitFraction) || value.splitFraction < 0.2 || value.splitFraction > 0.8) return invalid();
  const panes = value.panes.map((pane: unknown) => {
    if (!record(pane) || !Array.isArray(pane.history) || pane.history.length > WORKSPACE_HISTORY_LIMIT
      || !indexOfArray(pane.index, pane.history)) return invalid();
    return { history: pane.history.map(location), index: pane.index };
  });
  const mode = value.mode;
  if (mode !== undefined && mode !== 'cowork' && mode !== 'code' && mode !== 'factory') return invalid();
  return { ...(mode === undefined ? {} : { mode }), panes, activePane: value.activePane, splitFraction: value.splitFraction };
}
