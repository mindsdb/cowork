/*
 * The live world model for voice computer control v2 (ENG-5836 "2. World model and actions").
 *
 * One picture of the computer, never more than a tick stale for what the person sees, versioned:
 *  - every 200 ms, the helper's `attention` read (≈3 ms): the front app and window, focus and
 *    selection, the pointer and the element under it, the Space, the clipboard's change count;
 *  - the window list on every desktop (`windows`, ≈20 ms) when the front window or Space changes,
 *    after an action, and otherwise once a second (every 400 ms while acting);
 *  - the front window's elements (`observe`, no frame) when the front window changes or on request.
 * Reads never overlap, and a failed read keeps the last picture. Cowork's own windows are kept and
 * flagged; its floating widget windows carry `cowork_widget`.
 */

export const WORLD_TICK_MS = 200;
export const WINDOWS_IDLE_MS = 1_000;
export const WINDOWS_ACTING_MS = 400;

export interface WorldWindow {
  id: number;
  app: string;
  pid: number;
  title: string;
  /** The desktop's number; null when minimized (or unknown). */
  desktop: number | null;
  on_screen: boolean;
  minimized: boolean;
  own: boolean;
  cowork_widget: boolean;
  bounds: { x: number; y: number; w: number; h: number };
}
export interface WorldSnapshot {
  v: number;
  /** When each part was last read (ms, the runtime's clock). */
  read_at: { attention: number; windows: number; elements: number };
  front: { app: string; pid: number; own: boolean; window_id: number | null; window_title: string } | null;
  focused: { role: string; name: string; selection_chars: number } | null;
  under_pointer: { role: string; name: string; app: string; window_id: number | null } | null;
  pointer: { x: number; y: number } | null;
  space: number | null;
  clipboard_count: number | null;
  desktops: { id: number; number: number; display: number; index: number; full_screen: boolean; cowork_desktop?: boolean }[];
  current_desktop: number | null;
  windows: WorldWindow[];
  /** The front window's element table, from its last deep read. */
  elements: { table_id: string; window_id: number | null; items: Record<string, unknown>[] } | null;
}

export interface WorldDeps {
  attention: () => Promise<Record<string, unknown>>;
  windows: () => Promise<Record<string, unknown>>;
  observe?: (input: Record<string, unknown>) => Promise<Record<string, unknown>>;
  now: () => number;
  setTimer: (fn: () => void, ms: number) => unknown;
  clearTimer: (handle: unknown) => void;
  /** Cowork's floating widget windows, by window id (the canvas registers them). */
  widgets?: () => ReadonlySet<number>;
  /** Desktops Cowork made (voice-desktops.ts): `cowork_desktop` in the world. */
  coworkDesktops?: () => ReadonlySet<number>;
  tickMs?: number;
}

const num = (v: unknown, d = 0) => (typeof v === 'number' && Number.isFinite(v) ? v : d);
const str = (v: unknown) => (typeof v === 'string' ? v : '');
const rec = (v: unknown) => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null);

/** The window list's windows, as the world keeps them. */
export function worldWindows(read: Record<string, unknown> | null, widgets: ReadonlySet<number> = new Set()): WorldWindow[] {
  const list = Array.isArray(read?.everywhere) ? (read.everywhere as unknown[]) : [];
  return list.map(rec).filter((w): w is Record<string, unknown> => !!w && typeof w.id === 'number').map((w) => {
    const desktop = typeof w.desktop === 'number' ? w.desktop : null;
    const onScreen = w.on_screen === true;
    return {
      id: w.id as number, app: str(w.app), pid: num(w.pid), title: str(w.title), desktop, on_screen: onScreen,
      // CGWindowList keeps a minimized window, with no Space and off screen.
      minimized: desktop === null && !onScreen,
      own: w.own === true, cowork_widget: widgets.has(w.id as number),
      bounds: { x: num(w.x), y: num(w.y), w: num(w.width), h: num(w.height) },
    };
  });
}

function attentionParts(a: Record<string, unknown> | null): Pick<WorldSnapshot, 'front' | 'focused' | 'under_pointer' | 'pointer' | 'space' | 'clipboard_count'> {
  const front = rec(a?.front);
  const win = rec(a?.window);
  const focused = rec(a?.focused);
  const under = rec(a?.under_pointer);
  const pointer = rec(a?.pointer);
  return {
    front: front ? { app: str(front.app), pid: num(front.pid), own: front.own === true, window_id: typeof win?.id === 'number' ? win.id : null, window_title: str(win?.title) } : null,
    // The selection's size only: its text stays in the helper's answer, never in the world.
    focused: focused ? { role: str(focused.role), name: str(focused.name), selection_chars: str(focused.selection).length } : null,
    under_pointer: under ? { role: str(under.role), name: str(under.name), app: str(under.app), window_id: typeof under.window_id === 'number' ? under.window_id : null } : null,
    pointer: pointer ? { x: num(pointer.x), y: num(pointer.y) } : null,
    space: typeof a?.space === 'number' ? a.space : null,
    clipboard_count: typeof a?.clipboard_count === 'number' ? a.clipboard_count : null,
  };
}

/** What a change of the world is measured by: everything but read times and the version. */
const keyOf = (s: WorldSnapshot) => JSON.stringify([s.front, s.focused, s.under_pointer, s.space, s.clipboard_count, s.current_desktop,
  s.windows.map((w) => [w.id, w.title, w.desktop, w.on_screen, w.minimized, w.bounds.x, w.bounds.y, w.bounds.w, w.bounds.h]), s.elements?.table_id ?? null]);

export function createWorld(deps: WorldDeps) {
  const tickMs = deps.tickMs ?? WORLD_TICK_MS;
  let snap: WorldSnapshot = {
    v: 0, read_at: { attention: 0, windows: 0, elements: 0 }, front: null, focused: null, under_pointer: null, pointer: null,
    space: null, clipboard_count: null, desktops: [], current_desktop: null, windows: [], elements: null,
  };
  let lastKey = keyOf(snap);
  let timer: unknown = null;
  let running = false;
  let busy = false;
  let acting = false;
  let windowsDue = true;
  let elementsDue = true;
  const listeners = new Set<(s: WorldSnapshot) => void>();
  const stats = { attention: 0, windows: 0, observe: 0, failed: 0 };

  function commit(next: WorldSnapshot) {
    const key = keyOf(next);
    snap = key === lastKey ? { ...next, v: snap.v } : { ...next, v: snap.v + 1 };
    if (key !== lastKey) { lastKey = key; for (const fn of listeners) fn(snap); }
  }

  async function readWindows() {
    stats.windows += 1;
    const w = await deps.windows();
    const desktops = rec(w.desktops);
    const list = Array.isArray(desktops?.list) ? (desktops.list as Record<string, unknown>[]) : [];
    commit({
      ...snap, read_at: { ...snap.read_at, windows: deps.now() },
      windows: worldWindows(w, deps.widgets?.() ?? new Set()),
      desktops: list.map((d) => ({ id: num(d.id), number: num(d.number), display: num(d.display), index: num(d.index), full_screen: d.full_screen === true, ...(deps.coworkDesktops?.().has(num(d.id)) ? { cowork_desktop: true } : {}) })),
      current_desktop: typeof desktops?.current === 'number' ? desktops.current : null,
    });
  }

  async function readElements() {
    if (!deps.observe || !snap.front || snap.front.own) return;
    stats.observe += 1;
    const o = await deps.observe({ frame: false, elements: true, keep_stop: true, target_app: snap.front.app });
    const el = rec(o.elements);
    commit({ ...snap, read_at: { ...snap.read_at, elements: deps.now() },
      elements: el ? { table_id: str(el.table_id), window_id: snap.front.window_id, items: Array.isArray(el.items) ? (el.items as Record<string, unknown>[]) : [] } : null });
  }

  /** One pass: attention always; the window list and elements when due. Never two at once. */
  async function sense() {
    if (busy) return;
    busy = true;
    try {
      stats.attention += 1;
      const a = await deps.attention();
      const parts = attentionParts(a);
      const frontMoved = parts.front?.window_id !== snap.front?.window_id || parts.space !== snap.space;
      commit({ ...snap, ...parts, read_at: { ...snap.read_at, attention: deps.now() } });
      const every = acting ? WINDOWS_ACTING_MS : WINDOWS_IDLE_MS;
      if (frontMoved || windowsDue || deps.now() - snap.read_at.windows >= every) { windowsDue = false; await readWindows(); }
      if (frontMoved || elementsDue) { elementsDue = false; await readElements(); }
    } catch {
      stats.failed += 1;
    } finally {
      busy = false;
    }
  }

  function loop() {
    if (!running) return;
    void sense();
    timer = deps.setTimer(loop, tickMs);
  }

  return {
    start() { if (running) return; running = true; loop(); },
    stop() { running = false; if (timer !== null) deps.clearTimer(timer); timer = null; },
    snapshot: () => snap,
    version: () => snap.v,
    /** While acting, the window list is read more often. */
    setActing(on: boolean) { acting = on; },
    /** After an action: read the window list and the front window's elements on the next pass. */
    invalidate({ windows = true, elements = true } = {}) { windowsDue ||= windows; elementsDue ||= elements; },
    /** An element table read by someone else (the call's own observe): kept as the front window's, without a read of ours. */
    noteElements(table: { table_id: string; items: Record<string, unknown>[] } | null) {
      commit({ ...snap, read_at: { ...snap.read_at, elements: deps.now() }, elements: table ? { table_id: table.table_id, window_id: snap.front?.window_id ?? null, items: table.items } : null });
    },
    /** A pass now (for a caller that can't wait for the tick), never overlapping one in flight. */
    refresh: () => sense(),
    onChange(fn: (s: WorldSnapshot) => void) { listeners.add(fn); return () => listeners.delete(fn); },
    stats: () => ({ ...stats }),
  };
}

export type VoiceWorld = ReturnType<typeof createWorld>;
