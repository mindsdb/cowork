/*
 * computer-map.1 read on this computer (ENG-5836, the rebuild): L0 from the helper's window list (CGWindowList and
 * the Spaces API), the focused window's L1/L2 from its map_window read (Accessibility), built by
 * src/shared/computer-map.ts. Read-only: nothing here moves the pointer, types or raises a window. One reader holds
 * one RefTable, so a ref names the same thing for as long as main runs.
 */
import { buildMap, RefTable, type ComputerMap, type RawDisplay, type RawSession, type RawWindowRead } from '../shared/computer-map';
import type { ComputerAccess } from './computer-nav';
import type { DisplayBounds } from './computer-screen';

/** One line per well-known app, by name (lowercase): what it is for, so the decider can pick where to go. */
export const APP_DESCRIPTIONS: Readonly<Record<string, string>> = {
  slack: 'team chat: channels, direct messages, threads',
  'microsoft teams': 'team chat and meetings',
  discord: 'chat servers, channels, voice rooms',
  messages: 'text messages and iMessage conversations',
  mail: 'email: mailboxes, messages, compose',
  'microsoft outlook': 'email and calendar',
  calendar: 'events and invitations by day, week and month',
  notes: 'notes in folders',
  reminders: 'to-do lists',
  'google chrome': 'web browser: tabs, address bar',
  safari: 'web browser: tabs, address bar',
  firefox: 'web browser: tabs, address bar',
  arc: 'web browser: tabs in a sidebar',
  finder: 'files and folders',
  terminal: 'command line shell',
  iterm2: 'command line shell',
  'visual studio code': 'code editor: files, editor tabs, terminal',
  cursor: 'code editor: files, editor tabs, terminal',
  'zoom.us': 'video meetings',
  'microsoft excel': 'spreadsheets',
  'microsoft word': 'documents',
  'microsoft powerpoint': 'slide decks',
  numbers: 'spreadsheets',
  pages: 'documents',
  keynote: 'slide decks',
  preview: 'PDFs and images',
  music: 'music library and playback',
  spotify: 'music playback and playlists',
  'system settings': 'the computer\'s settings by pane',
  notion: 'notes, docs and databases in pages',
  figma: 'design files on a canvas',
  linear: 'issues and projects',
};

export interface MapReaderDeps {
  computer: () => ComputerAccess | null;
  displays: () => DisplayBounds[];
  /** Installed app names (main's app catalog), for apps.installed. */
  installed?: () => Promise<string[]>;
  now?: () => Date;
}

export type MapLevel = 0 | 1 | 2;

/** The person's local date, YYYY-MM-DD. */
export function localDay(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

export function createMapReader(deps: MapReaderDeps) {
  const refs = new RefTable();
  let lastSession: RawSession | null = null;
  return {
    refs,
    /** The raw session the last read was built from (desktop numbers, window ids), or null. */
    lastSession: () => lastSession,
    /**
     * The map now: L0 always; at level 1 the focused window's structure and menus, at level 2 its elements too.
     * `structureOnly`: roles, frames and counts alone (a census). Errors come back as {error}.
     */
    /**
     * The front window's raw read with each title, label and value kept up to `textMax` characters (computer-api.1's
     * read of a list). What it says is the person's content: never logged.
     */
    async rawWindow({ textMax = 1000 }: { textMax?: number } = {}): Promise<RawWindowRead | { error: string }> {
      const computer = deps.computer();
      if (!computer?.ops.mapWindow) return { error: 'Computer control is off.' };
      try {
        const session = await computer.ops.windows() as unknown as RawSession;
        const front = session.frontmost && !session.frontmost.own ? session.frontmost : null;
        if (!front) return { error: 'Nothing is in front.' };
        const raw = await computer.ops.mapWindow({ pid: front.pid, level: 2, menu_depth: 0, text_max: textMax, terminal_tail: true, max_nodes: 4000, deadline_ms: 2000 });
        return Array.isArray((raw as { nodes?: unknown }).nodes) ? raw as unknown as RawWindowRead : { error: "I couldn't read the window." };
      } catch (e) { return { error: e instanceof Error ? e.message : String(e) }; }
    },
    async read({ level = 2, structureOnly = false, menuDepth = 2 }: { level?: MapLevel; structureOnly?: boolean; menuDepth?: number } = {}): Promise<ComputerMap | { error: string }> {
      const computer = deps.computer();
      if (!computer) return { error: 'Computer control is off.' };
      let session: RawSession;
      try { session = await computer.ops.windows() as unknown as RawSession; } catch (e) { return { error: e instanceof Error ? e.message : String(e) }; }
      lastSession = session;
      const displays: RawDisplay[] = deps.displays().map((d, i) => ({ id: d.id, x: d.x, y: d.y, width_pt: d.width, height_pt: d.height, main: i === 0 }));
      const front = session.frontmost && !session.frontmost.own ? session.frontmost : null;
      let window: RawWindowRead | null = null;
      if (level > 0 && front && computer.ops.mapWindow) {
        try {
          const raw = await computer.ops.mapWindow({ pid: front.pid, level: level === 2 ? 2 : 1, menu_depth: structureOnly ? 0 : menuDepth, ...(structureOnly ? { structure_only: true } : {}) });
          if (Array.isArray((raw as { nodes?: unknown }).nodes)) window = raw as unknown as RawWindowRead;
        } catch { window = null; }
      }
      const installed = deps.installed ? await deps.installed().catch(() => []) : [];
      return buildMap({ session, displays, window, refs, today: localDay((deps.now ?? (() => new Date()))()), installed, descriptions: structureOnly ? {} : APP_DESCRIPTIONS });
    },
  };
}
