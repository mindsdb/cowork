/** The work item page's tabs, in the order the page draws them. */
export const WORK_ITEM_TABS = ['overview', 'terminal', 'chat', 'details', 'activity', 'messages'] as const;
export type WorkItemTab = typeof WORK_ITEM_TABS[number];

/** The layout persisted in desktop main. View contents and terminal output stay with their owners. */
export interface WorkspaceLocation {
  kind: 'inbox' | 'agents' | 'library' | 'projects' | 'connectors' | 'start' | 'workItem' | 'agent' | 'page' | 'coordinator';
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

export const HOME_TAB = 'home';

/** Lists and unowned pages share the first tab. Only a work item receives a tab of its own. */
export function tabKeyForRoute(route: WorkspaceLocation): string {
  const owner = route.kind === 'workItem' ? route.id
    : route.kind === 'page' || route.kind === 'agent' ? route.workItemId : undefined;
  return owner ? `workItem:${owner}` : HOME_TAB;
}

export type WorkspaceMode = 'cowork' | 'code' | 'factory';

/** The steps a tab's history keeps, in the renderer and in the saved layout. */
export const WORKSPACE_HISTORY_LIMIT = 50;

/** The open tabs in strip order, with a history and current step for each. */
export interface SavedWorkspace {
  mode?: WorkspaceMode;
  tabs: { key: string; history: WorkspaceLocation[]; index: number }[];
  activeTab: string;
}

export interface FactoryWorkspaceBridge {
  read(): Promise<{ scope: string; layout: SavedWorkspace | null }>;
  save(scope: string, layout: SavedWorkspace): Promise<void>;
  /* Whether desktop main takes the close chord for the active work item tab. */
  captureClose(active: boolean): Promise<void>;
  /* Whether a terminal has focus, off a Mac: desktop main leaves it the close
     chord then, and makes Ctrl+Shift+V a full paste. */
  terminalFocused?(focused: boolean): Promise<void>;
  /** Desktop main's close chord, Cmd+W on macOS, which closes the active work item tab. */
  onCloseTab(callback: () => void): () => void;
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
    case 'inbox': case 'agents': case 'library': case 'projects': case 'connectors': case 'start':
      route = { kind };
      break;
    /* A saved layout can name the start page 'welcome'. It opens New work item. */
    case 'welcome':
      route = { kind: 'start' };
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

/** Store only what relaunch needs. Labels, transient events, mounted views and Undo stay in the renderer. */
export function savedWorkspace(value: unknown): SavedWorkspace {
  if (!record(value) || !Array.isArray(value.tabs) || !text(value.activeTab)) return invalid();
  const keys = new Set<string>();
  const tabs = value.tabs.map((tab: unknown, index: number) => {
    if (!record(tab) || !text(tab.key) || keys.has(tab.key)
      || (index === 0 ? tab.key !== HOME_TAB : !tab.key.startsWith('workItem:') || tab.key === 'workItem:')
      || !Array.isArray(tab.history) || tab.history.length > WORKSPACE_HISTORY_LIMIT
      || !indexOfArray(tab.index, tab.history)) return invalid();
    keys.add(tab.key);
    const history = tab.history.map(location);
    if (history.some(route => tabKeyForRoute(route) !== tab.key)) return invalid();
    return { key: tab.key, history, index: tab.index };
  });
  if (!keys.has(value.activeTab)) return invalid();
  const mode = value.mode;
  if (mode !== undefined && mode !== 'cowork' && mode !== 'code' && mode !== 'factory') return invalid();
  return { ...(mode === undefined ? {} : { mode }), tabs, activeTab: value.activeTab };
}

/** Keep live route objects (and their pending notification) when disk already describes that visit. */
export function sameSavedWorkspace(a: unknown, b: unknown): boolean {
  try {
    return JSON.stringify(savedWorkspace(a)) === JSON.stringify(savedWorkspace(b));
  } catch {
    return false;
  }
}
