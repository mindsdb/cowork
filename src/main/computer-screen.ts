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
  /** v1.10 on a PC: the window's handle, as `window` takes it. */
  id?: number;
}

/** A regular app that runs, wherever its windows are (contract v1.7 `windows.running`). */
export interface HelperRunningApp {
  app: string;
  bundle?: string;
  pid: number;
  hidden?: boolean;
  /** v1.8: it has a window on the current desktop. */
  on_screen?: boolean;
  /** v1.8: the desktops (HelperDesktop.number) its windows are on. */
  desktops?: number[];
}

/** One desktop (a Mission Control Space) as the helper lists it (contract v1.8). */
export interface HelperDesktop {
  /** The Space's own id: it never changes, while numbers move when macOS rearranges Spaces by recent use. */
  id?: number;
  /** From 1 across every display, in Mission Control's order now. */
  number: number;
  display: number;
  /** "Desktop N" on its display, as Mission Control names it; 0 for a full-screen app's Space. */
  index: number;
  full_screen: boolean;
  shown: boolean;
}

/** Any normal window, on any desktop or minimised (contract v1.8 `everywhere`). */
export interface HelperAnyWindow {
  id: number;
  pid: number;
  app: string;
  title: string;
  own: boolean;
  on_screen: boolean;
  /** Its desktop's number; null when minimised or unknown. */
  desktop: number | null;
  /** Its bounds in global points (the helper sends them since v1.8); absent from older helpers. */
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  /** Its app is hidden (cmd+H); absent from older helpers. */
  hidden?: boolean;
}

export interface HelperWindows {
  frontmost: { app: string; pid: number; own: boolean } | null;
  pointer: { x: number; y: number } | null;
  windows: HelperWindow[];
  /** v1.7: every regular app that runs, front first, then those on screen, then the rest (other Spaces, full screen). A helper before it: absent. */
  running?: HelperRunningApp[];
  /** v1.8: the desktops and the one the person is on; null without them (a PC, or no Space calls). */
  // switch_on_activate, keys: how a go-to can reach another desktop (helper, ENG-5836).
  desktops?: { current: number | null; list: HelperDesktop[]; switch_on_activate?: boolean; keys?: { arrows?: boolean; desktop_n?: number[] } } | null;
  /** v1.8: every normal window of every app, on any desktop, front to back. */
  everywhere?: HelperAnyWindow[];
}

/**
 * How the person names a desktop: "Desktop 2" as Mission Control does (on
 * one display), "on display 2" with more than one, and a full-screen app's
 * Space by its app ("Terminal, full screen").
 */
export function desktopLabel(desktop: HelperDesktop, read: HelperWindows): string {
  const list = read.desktops?.list ?? [];
  const displays = new Set(list.map((d) => d.display)).size;
  const on = displays > 1 ? ` on display ${desktop.display + 1}` : '';
  if (!desktop.full_screen && desktop.index > 0) return `Desktop ${desktop.index}${on}`;
  const app = (read.everywhere ?? []).find((w) => w.desktop === desktop.number && !w.own)?.app;
  return `${app || 'An app'}, full screen${on}`;
}

// ENG-5836 E4: 6 left out windows on a busy desktop (recall 0.85); 10 names them at a few hundred bytes more.
export const MAX_DESKTOP_WINDOWS = 10;
export const MINIMIZED_LABEL = 'Minimized';

/**
 * Each desktop with its windows (app and title), the current one marked, then the minimized windows
 * (on no desktop) as one more entry when there are any; [] with one desktop or none.
 */
export function desktopsSummary(read: HelperWindows | null | undefined): { desktop: string; current: boolean; windows: { app: string; title: string }[] }[] {
  const list = read?.desktops?.list ?? [];
  if (!read || list.length < 2) return [];
  const named = (on: (w: HelperAnyWindow) => boolean) => {
    const seen = new Set<string>();
    return (read.everywhere ?? []).filter((w) => on(w) && !w.own && w.app)
      .map((w) => ({ app: w.app, title: w.title.slice(0, 120) }))
      .filter((w) => !seen.has(`${w.app}\n${w.title}`) && seen.add(`${w.app}\n${w.title}`))
      .slice(0, MAX_DESKTOP_WINDOWS);
  };
  const desktops = list.map((d) => ({ desktop: desktopLabel(d, read), current: d.number === read.desktops?.current, windows: named((w) => w.desktop === d.number) }));
  const minimized = named((w) => w.desktop === null);
  return minimized.length ? [...desktops, { desktop: MINIMIZED_LABEL, current: false, windows: minimized }] : desktops;
}

/** A desktop asked for: "Desktop N" on the current display, the next or previous one, "my other desktop", one by its `number` (`to`), or by its Space id (`space`: the way back). */
export interface DesktopAsk { index?: number; step?: 1 | -1; other?: boolean; to?: number; space?: number }

/** The desktop an ask means, from the current one; null when there is none such (or it is the current one). */
export function desktopTarget(read: HelperWindows | null | undefined, ask: DesktopAsk): HelperDesktop | null {
  const list = read?.desktops?.list ?? [];
  const here = list.find((d) => d.number === read?.desktops?.current);
  if (!here) return null;
  const line = list.filter((d) => d.display === here.display);
  const at = line.indexOf(here);
  let target: HelperDesktop | undefined;
  if (ask.space) target = list.find((d) => d.id === ask.space);
  else if (ask.to) target = list.find((d) => d.number === ask.to);
  else if (ask.index) target = line.find((d) => !d.full_screen && d.index === ask.index);
  else if (ask.step) target = line[at + ask.step];
  else if (ask.other) target = line.length === 2 ? line[1 - at] : line[at + 1] ?? line[at - 1];
  return target && target !== here ? target : null;
}

// Words that say nothing about which window: the request's verbs and fillers.
const NOT_TITLE_WORDS = new Set(['the', 'my', 'a', 'an', 'to', 'in', 'on', 'of', 'and', 'or', 'me', 'it', 'is', 'what', 'which', 'that', 'this',
  'read', 'look', 'check', 'tell', 'show', 'open', 'go', 'switch', 'bring', 'up', 'window', 'app', 'desktop', 'desktops', 'space', 'screen',
  'other', 'another', 'there', 'where', 'we', 'were', 'was', 'working', 'work', 'say', 'says', 'from', 'with', 'for', 'at', 'last', 'see', 'i', 's']);
const OTHER_DESKTOP = /\b(?:other|another|second|next|previous|different)\s+(?:desktop|space|screen)\b|\bdesktop\s+(?:\d|one|two|three|four|five)\b/i;

/**
 * The window of an app a request means, on any desktop (ENG-5822 owner
 * retest: Terminal read the stray window on this desktop, not theirs on
 * another): the title sharing the most words with the request, then one on
 * another desktop when it says so ("my other desktop", "desktop 2"), then
 * where the person was last (`recent`, a title, and `recentDesktop`, its desktop's number, which tells
 * same-titled windows apart), then the app's front one. A title the words name whole beats one they
 * name only part of ("fixture list" is "Fixture list", not "Fixture list 2"), and a one-letter word
 * counts ("harness-b"). Null when the app has no window anywhere.
 */
export function pickWindow(windows: HelperAnyWindow[], { words = '', recent = '', recentDesktop = null as number | null, current = null as number | null, desktop = null as number | null, displays = [] as DisplayBounds[] } = {}): HelperAnyWindow | null {
  const ours = windows.filter((w) => !w.own);
  // A real window only (the owner's 04:35 call: Chrome's untitled helper window was picked three times, 5 s each, and
  // never came to the front): a title and a window's size, when the app has one such; else what there is.
  const standard = ours.filter((w) => isStandardWindow(w, displays));
  const mine = standard.length ? standard : ours;
  if (!mine.length) return null;
  const said = new Set(String(words).toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w && !NOT_TITLE_WORDS.has(w)));
  const elsewhere = OTHER_DESKTOP.test(words);
  const score = (w: HelperAnyWindow) => {
    const title = String(w.title).toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
    const named = title.filter((t) => said.has(t)).length;
    let points = named * 3;
    if (named && named === title.length) points += 2;
    if (desktop !== null && w.desktop === desktop) points += 6;
    else if (elsewhere && w.desktop !== null && w.desktop !== current) points += 4;
    if (recent && w.title === recent) points += recentDesktop !== null && w.desktop === recentDesktop ? 3 : 2;
    if (w.desktop === null) points -= 1;
    return points;
  };
  return mine.map((w, i) => ({ w, i, s: score(w) })).sort((a, b) => b.s - a.s || a.i - b.i)[0].w;
}

/** A window a person uses: a size a window has (bounds unknown count as one: an older helper), and a title, unless it
    is on screen now (the window the person sees, an app's untitled front window); an untitled window elsewhere is an
    app's own helper window. "On screen" is on a display, when the displays are known: an untitled window parked off
    every display (the owner-calls Chrome case) is a helper window too. */
export const WINDOW_MIN = { width: 200, height: 120 };
export function isStandardWindow(w: HelperAnyWindow, displays: DisplayBounds[] = []): boolean {
  if (!String(w.title ?? '').trim() && (!w.on_screen || offDisplays(w, displays))) return false;
  if (typeof w.width === 'number' && typeof w.height === 'number') return w.width >= WINDOW_MIN.width && w.height >= WINDOW_MIN.height;
  return true;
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

/** A window with bounds less than half of which is on the displays (with displays known): parked off screen, as
    macOS leaves a window moved off every display with an edge still showing. */
export function offDisplays(w: { x?: number; y?: number; width?: number; height?: number }, displays: DisplayBounds[]): boolean {
  if (!displays.length || typeof w.x !== 'number' || typeof w.y !== 'number' || typeof w.width !== 'number' || typeof w.height !== 'number' || w.width <= 0 || w.height <= 0) return false;
  const { x, y, width, height } = w;
  const shown = displays.reduce((sum, d) => sum + Math.max(0, Math.min(x + width, d.x + d.width) - Math.max(x, d.x)) * Math.max(0, Math.min(y + height, d.y + d.height) - Math.max(y, d.y)), 0);
  return shown < (width * height) / 2;
}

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

/**
 * Which window is in front: the topmost one a person uses. A tiny window (a status bubble, a hover card's sliver) is
 * passed over, and so is an untitled one when its app has a titled window of a window's size under it (pass 13: the
 * browser's untitled bubble on top made the front window "", so its place, its window ref and its steps were wrong).
 * An app whose only window is untitled keeps it; with no window a person uses, the topmost. -1 with no windows.
 */
export function frontWindowIndex(windows: HelperWindow[]): number {
  if (!windows.length) return -1;
  const sized = (w: HelperWindow) => !(typeof w.width === 'number' && typeof w.height === 'number') || (w.width >= WINDOW_MIN.width && w.height >= WINDOW_MIN.height);
  const titled = (w: HelperWindow) => Boolean(String(w.title ?? '').trim());
  const i = windows.findIndex((w, k) => sized(w) && (titled(w) || !windows.slice(k + 1).some((u) => u.pid === w.pid && sized(u) && titled(u))));
  return i >= 0 ? i : 0;
}

/** The front window's id: the on-screen window that is the front one (its app and title), else the topmost on screen. */
export function frontWindowId(everywhere: HelperAnyWindow[], front: { app: string; title: string } | null | undefined): number | null {
  const mine = everywhere.filter((w) => w.on_screen && !w.own);
  return (front ? mine.find((w) => w.app === front.app && w.title === front.title) : undefined)?.id ?? mine[0]?.id ?? null;
}

/** The screen as the person sees it: the frontmost window, the other visible ones, and the displays, active first. */
export function screenLayout(read: HelperWindows, displays: DisplayBounds[], fractions = visibleFractions(read.windows || [], displays)): ScreenLayout {
  const windows = read.windows || [];
  // The topmost window a person uses is the one in front; with none, the active app.
  const frontIndex = frontWindowIndex(windows);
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
