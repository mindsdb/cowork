/** The layout persisted in desktop main. Tab contents and terminal output stay with their owners. */
export interface WorkspaceLocation {
  kind: 'welcome' | 'inbox' | 'agents' | 'library' | 'start' | 'workItem' | 'agent' | 'page';
  id?: string;
  projectId?: string;
  workItemId?: string;
  heading?: string;
  line?: number;
  section?: 'chat' | 'terminal' | 'messages';
}

export type WorkspaceMode = 'cowork' | 'code' | 'factory';

export interface SavedWorkspace {
  mode?: WorkspaceMode;
  panes: { tabs: { key: string; history: WorkspaceLocation[]; index: number }[]; active: string | null }[];
  activePane: number;
  splitFraction: number;
  recent: string[];
}

export interface FactoryWorkspaceBridge {
  read(): Promise<{ scope: string; layout: SavedWorkspace | null }>;
  save(scope: string, layout: SavedWorkspace): Promise<void>;
  captureClose(active: boolean): Promise<void>;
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
    default: return invalid();
  }
  for (const field of ['projectId', 'workItemId', 'heading'] as const) {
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
  return route;
}

/** Pick the fields needed to reopen the views. Titles, content and transient load state are never stored. */
export function savedWorkspace(value: unknown): SavedWorkspace {
  if (!record(value) || !Array.isArray(value.panes) || value.panes.length < 1 || value.panes.length > 2
    || !indexOfArray(value.activePane, value.panes) || typeof value.splitFraction !== 'number'
    || !Number.isFinite(value.splitFraction) || value.splitFraction < 0.2 || value.splitFraction > 0.8) return invalid();
  const keys = new Set<string>();
  const panes = value.panes.map((pane: unknown) => {
    if (!record(pane) || !Array.isArray(pane.tabs)) return invalid();
    const tabs = pane.tabs.map((tab: unknown) => {
      if (!record(tab) || !Array.isArray(tab.history) || !indexOfArray(tab.index, tab.history)) return invalid();
      const history = tab.history.map(location);
      const root = history[0];
      const key = root.id ? root.kind + ':' + root.id : root.kind;
      if (key !== tab.key || keys.has(key)) return invalid();
      keys.add(key);
      return { key, history, index: tab.index };
    });
    const active = pane.active;
    if (active !== null && !text(active)) return invalid();
    if (active === null ? tabs.length !== 0 : !tabs.some(tab => tab.key === active)) return invalid();
    return { tabs, active };
  });
  if (!Array.isArray(value.recent) || !value.recent.every((key: unknown) => text(key) && keys.has(key))
    || new Set(value.recent).size !== value.recent.length) return invalid();
  const mode = value.mode;
  if (mode !== undefined && mode !== 'cowork' && mode !== 'code' && mode !== 'factory') return invalid();
  return { ...(mode === undefined ? {} : { mode }), panes, activePane: value.activePane, splitFraction: value.splitFraction, recent: [...value.recent] };
}
