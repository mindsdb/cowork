/*
 * What is really on the person's screen, front to back (ENG-5770), for
 * DESCRIBING it to the voice operator, never for acting: the helper's
 * `windows` (contract v1.4) and Electron's displays in, out:
 *
 * - the frontmost window, Cowork's main window included (`own`): the topmost
 *   normal window, not the active app (a click on the widget makes this app
 *   active over another app's window). The widget's own windows (orb,
 *   bubble, menus, overlay) sit above the normal layer, so the helper never
 *   lists them;
 * - `visible`: the other windows the person can actually see, front to back,
 *   with roughly how much of each shows (bounds against the windows in
 *   front of it; a mostly covered window is left out, and a minimised one or
 *   one on another Space is never listed by the helper);
 * - `displays`: each display, the active one first (the one with the
 *   frontmost window, else the one under the pointer), with its windows.
 *
 * Pure: computer-nav.ts reads the helper and the displays, this shapes them.
 */

export interface HelperWindow {
  pid: number;
  app: string;
  title: string;
  /** One of this app's own windows (the helper's owner). */
  own: boolean;
  x: number;
  y: number;
  width: number;
  height: number;
}

/** A regular app that runs, wherever its windows are (contract v1.7 `windows.running`). */
export interface HelperRunningApp {
  app: string;
  bundle?: string;
  pid: number;
  hidden?: boolean;
}

export interface HelperWindows {
  frontmost: { app: string; pid: number; own: boolean } | null;
  pointer: { x: number; y: number } | null;
  windows: HelperWindow[];
  /** v1.7: every regular app that runs, front first, then those on screen, then the rest (other Spaces, full screen). A helper before it: absent. */
  running?: HelperRunningApp[];
}

/** The names of the apps that run, this app never: the front one, those with a window on screen, then the rest. */
export function runningApps(read: HelperWindows | null | undefined): string[] {
  if (!read) return [];
  const names = [
    read.frontmost && !read.frontmost.own ? read.frontmost.app : '',
    ...(read.windows || []).filter((w) => !w.own).map((w) => w.app),
    ...(Array.isArray(read.running) ? read.running : []).map((a) => String(a?.app || '')),
  ];
  const seen = new Set<string>();
  return names.map((n) => String(n || '').trim()).filter((n) => n && !seen.has(n.toLowerCase()) && seen.add(n.toLowerCase()));
}

export interface DisplayBounds {
  id: number;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface SeenWindow {
  app: string;
  title: string;
  /** How much of it shows, 0 to 1, in steps of 0.05. */
  visible: number;
  display: number | null;
}

export interface SeenDisplay {
  id: number;
  active: boolean;
  width: number;
  height: number;
  /** Its visible windows, front to back. */
  windows: { app: string; title: string }[];
}

export interface ScreenLayout {
  front: { app: string; title: string; own: boolean; display: number | null } | null;
  visible: SeenWindow[];
  displays: SeenDisplay[];
}

/** A window that shows less than this is behind others: not "visible". */
export const MIN_VISIBLE = 0.2;
export const MAX_VISIBLE_WINDOWS = 8;
export const MAX_DISPLAY_WINDOWS = 6;
// Sample points per side when measuring how much of a window shows.
const GRID = 12;

const inside = (x: number, y: number, r: { x: number; y: number; width: number; height: number }) =>
  x >= r.x && x < r.x + r.width && y >= r.y && y < r.y + r.height;

/** The display a window is on: the one holding its centre (the nearest one's id otherwise, or null). */
export function displayOf(w: { x: number; y: number; width: number; height: number }, displays: DisplayBounds[]): number | null {
  const cx = w.x + w.width / 2;
  const cy = w.y + w.height / 2;
  const hit = displays.find((d) => inside(cx, cy, d));
  return hit ? hit.id : null;
}

/**
 * How much of each window shows, 0 to 1, front to back: the share of its
 * points that are on a display and that no window in front of it covers.
 */
export function visibleFractions(windows: HelperWindow[], displays: DisplayBounds[]): number[] {
  return windows.map((w, i) => {
    let total = 0;
    let seen = 0;
    for (let gx = 0; gx < GRID; gx += 1) {
      for (let gy = 0; gy < GRID; gy += 1) {
        const x = w.x + ((gx + 0.5) * w.width) / GRID;
        const y = w.y + ((gy + 0.5) * w.height) / GRID;
        total += 1;
        // Off every display, or under a window in front: not seen.
        if (displays.length && !displays.some((d) => inside(x, y, d))) continue;
        if (!windows.slice(0, i).some((front) => inside(x, y, front))) seen += 1;
      }
    }
    return total ? Math.round((seen / total) * 20) / 20 : 0;
  });
}

/** The screen as the person sees it: the frontmost window, the other visible ones, and the displays, active first. */
export function screenLayout(read: HelperWindows, displays: DisplayBounds[], fractions = visibleFractions(read.windows || [], displays)): ScreenLayout {
  const windows = read.windows || [];
  // The topmost normal window is the one in front; with none, the active app.
  const frontIndex = windows.length ? 0 : -1;
  const frontWindow = frontIndex >= 0 ? windows[frontIndex] : null;
  const front = frontWindow
    ? { app: frontWindow.app, title: frontWindow.title || '', own: frontWindow.own, display: displayOf(frontWindow, displays) }
    : read.frontmost ? { app: read.frontmost.app, title: '', own: read.frontmost.own, display: null } : null;
  const pointerDisplay = read.pointer ? displays.find((d) => inside(read.pointer!.x, read.pointer!.y, d))?.id ?? null : null;
  const active = front?.display ?? pointerDisplay ?? displays[0]?.id ?? null;

  const seen = windows
    .map((w, i) => ({ w, i, visible: fractions[i], display: displayOf(w, displays) }))
    .filter(({ visible }) => visible >= MIN_VISIBLE);
  const visible = seen
    .filter(({ i }) => i !== frontIndex)
    .slice(0, MAX_VISIBLE_WINDOWS)
    .map(({ w, visible: v, display }) => ({ app: w.app, title: w.title, visible: v, display }));
  const ordered = [...displays].sort((a, b) => Number(b.id === active) - Number(a.id === active));
  return {
    front,
    visible,
    displays: ordered.map((d) => ({
      id: d.id,
      active: d.id === active,
      width: d.width,
      height: d.height,
      windows: seen.filter((s) => s.display === d.id).slice(0, MAX_DISPLAY_WINDOWS).map(({ w }) => ({ app: w.app, title: w.title })),
    })),
  };
}

/**
 * The app look_at_screen captures: `app` when asked, only with a window
 * that shows; else the frontmost window on `display` (the active display by
 * default) that isn't this app's; '' when there is none.
 */
export function lookTarget(read: HelperWindows, displays: DisplayBounds[], ask: { display?: number; app?: string } = {}): { app: string; display: number | null; active: boolean } {
  const windows = read.windows || [];
  const fractions = visibleFractions(windows, displays);
  const layout = screenLayout(read, displays, fractions);
  const activeId = layout.displays.find((d) => d.active)?.id ?? null;
  if (ask.app) {
    const wanted = ask.app.toLowerCase();
    const hit = windows.find((w, i) => fractions[i] >= MIN_VISIBLE && w.app.toLowerCase() === wanted);
    if (!hit) return { app: '', display: null, active: false };
    const display = displayOf(hit, displays);
    return { app: hit.app, display, active: display === activeId };
  }
  const display = ask.display ?? activeId;
  const hit = windows.find((w, i) => !w.own && fractions[i] >= MIN_VISIBLE && (display === null || displayOf(w, displays) === display));
  return { app: hit?.app || '', display, active: display === activeId };
}

/**
 * Whether this app's own window shows: in front, or at least MIN_VISIBLE of
 * one of its windows on the active display.
 */
export function ownWindowShows(read: HelperWindows, displays: DisplayBounds[]): boolean {
  if (read.frontmost?.own) return true;
  const windows = read.windows || [];
  const fractions = visibleFractions(windows, displays);
  const active = screenLayout(read, displays, fractions).displays.find((d) => d.active)?.id ?? null;
  return windows.some((w, i) => w.own && fractions[i] >= MIN_VISIBLE && (active === null || displayOf(w, displays) === active));
}

/**
 * The helper's read with this app's own windows under this app's name
 * ("MindsHub Cowork"), whatever its process is called (a dev build's
 * "Electron"), so the operator hears the name the person knows.
 */
export function withOwnName(read: HelperWindows, name: string): HelperWindows {
  return {
    ...read,
    frontmost: read.frontmost?.own ? { ...read.frontmost, app: name } : read.frontmost,
    windows: (read.windows || []).map((w) => (w.own ? { ...w, app: name } : w)),
  };
}
