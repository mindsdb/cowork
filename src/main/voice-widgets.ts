/*
 * Floating widgets (ENG-5836 Phase 7): a result from the call (a summary, a diagram, any widget
 * artifact) shown on the desktop in a window of its own, the way the "Talk to your Mac" pill is
 * (computer-widget-window.ts): frameless, a panel, shown inactive, never taking focus while the person
 * types. The canvas model (voice-canvas.ts) decides where each goes and what each window action does;
 * this mirrors it onto real BrowserWindows (setBounds, showInactive, focus, close) and gives the world
 * model their window numbers, so they are `cowork_widget` windows that voice window actions reach.
 *
 * Each widget is a card in the voice feed too, and stays one after its window closes.
 */
import type { BrowserWindow, BrowserWindowConstructorOptions, Rectangle, WebPreferences } from 'electron';
import { createCanvasModel, type CanvasAction, type CanvasContext, type CanvasOp, type Rect, type ShowRequest, type WidgetCanvas } from './voice-canvas';

/** What a widget window shows: a widget artifact of a task, by its path (the artifact viewer's own loader). */
export interface WidgetCard extends Omit<ShowRequest, 'id'> { title: string; artifact: { path: string; mtime?: number; draftUrl?: string } }

/** The window's construction options. Pure, so a test pins them: a frameless panel that never activates on show. */
export function widgetCanvasWindowOptions(bounds: Rectangle, webPreferences: WebPreferences): BrowserWindowConstructorOptions {
  return {
    ...bounds,
    type: 'panel',
    frame: false,
    // It takes focus only when the person clicks it, or a voice "focus it" while they aren't typing.
    focusable: false,
    resizable: true,
    movable: true,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    hasShadow: true,
    show: false,
    webPreferences,
  };
}

/** The window number (macOS CGWindowID) from BrowserWindow.getMediaSourceId ("window:123:0"), or null. */
export function windowNumberOf(mediaSourceId: string): number | null {
  const m = /^window:(\d+):/.exec(String(mediaSourceId || ''));
  return m ? Number(m[1]) : null;
}

export interface WidgetCanvasDeps {
  create(options: BrowserWindowConstructorOptions): BrowserWindow;
  webPreferences(): WebPreferences;
  /** Loads the widget page for a card into its window. */
  load(win: BrowserWindow, card: WidgetCard): void;
  /** The work area of the display the widgets go on. */
  workArea(): Rect;
  now(): number;
  /** Whether the person is typing now (keys in the last moment): a widget never takes focus then. */
  typing(): boolean;
}

/**
 * The canvas over real windows. `show(card)` opens a widget (inactive); `act(action)` runs a window
 * action on the widget its target names (by its window number); `clear()` closes them all; `ids()`
 * are their window numbers for the world model. Also a `WidgetCanvas`, so the V2/V3 spec runs on it.
 */
export function createWidgetCanvas(deps: WidgetCanvasDeps) {
  const model = createCanvasModel(deps.workArea());
  const wins = new Map<number, BrowserWindow>();
  const about = new Map<number, { kind: string; title?: string }>();
  let nextId = 1;
  const ctx = (): CanvasContext => ({ typing: deps.typing(), now: deps.now() });
  // A widget's id is its window's number where the OS gives one (what the helper lists), else its own count.
  const idFor = (win: BrowserWindow) => windowNumberOf(win.getMediaSourceId?.() ?? '') ?? 1_000_000 + nextId++;

  /** Every open window where the model says it is: bounds, focus, gone. */
  function sync() {
    const open = new Map(model.windows().map((w) => [w.id, w]));
    for (const [id, win] of wins) {
      const w = open.get(id);
      if (!w) { wins.delete(id); if (!win.isDestroyed()) win.close(); continue; }
      if (win.isDestroyed()) continue;
      const b = win.getBounds();
      if (b.x !== w.bounds.x || b.y !== w.bounds.y || b.width !== w.bounds.width || b.height !== w.bounds.height) win.setBounds(w.bounds);
      if (w.focused && !win.isFocused()) { win.setFocusable(true); win.focus(); }
      win.setOpacity?.(w.stale ? 0.6 : 1);
    }
  }

  const canvas: WidgetCanvas & {
    show(card: WidgetCard): number | null;
    /** A window action on a widget, now (the person's typing read now). */
    act(action: CanvasAction, c?: CanvasContext): { ok: boolean; error?: string };
    clear(): void;
    ids(): ReadonlySet<number>;
    hasWidgets(): boolean;
    list(): { id: number; kind: string; title?: string; bounds: Rect }[];
  } = {
    show(card) {
      const win = deps.create(widgetCanvasWindowOptions({ x: 0, y: 0, width: card.width, height: card.height }, deps.webPreferences()));
      const id = idFor(win);
      wins.set(id, win);
      about.set(id, { kind: card.kind ?? 'widget', title: card.title });
      win.on('closed', () => { if (wins.get(id) === win) { wins.delete(id); model.act({ kind: 'window.close', target: { window_id: id } }, ctx()); } });
      model.apply({ op: 'show', widget: { ...card, id } }, ctx());
      sync();
      win.setVisibleOnAllWorkspaces?.(false);
      win.once('ready-to-show', () => { if (!win.isDestroyed()) win.showInactive(); });
      deps.load(win, card);
      return id;
    },
    apply(op: CanvasOp, c: CanvasContext) {
      if (op.op === 'show') {
        // The spec's show: a widget with the id it names.
        const win = deps.create(widgetCanvasWindowOptions({ x: 0, y: 0, width: op.widget.width, height: op.widget.height }, deps.webPreferences()));
        wins.set(op.widget.id, win);
        about.set(op.widget.id, { kind: op.widget.kind ?? 'widget' });
        const out = model.apply(op, c);
        sync();
        win.showInactive();
        return out;
      }
      const out = model.apply(op, c);
      sync();
      return out;
    },
    act(action: CanvasAction, c: CanvasContext = ctx()) {
      const out = model.act(action, c);
      sync();
      return out;
    },
    clear() { model.apply({ op: 'clear_widgets' }, ctx()); sync(); },
    windows: () => model.windows(),
    feed: (c: CanvasContext) => model.feed(c),
    focusLog: () => model.focusLog(),
    ids: () => new Set(wins.keys()),
    hasWidgets: () => wins.size > 0,
    list: () => model.windows().map((w) => ({ id: w.id, bounds: w.bounds, ...(about.get(w.id) ?? { kind: 'widget' }) })),
  };
  return canvas;
}

export type VoiceWidgetCanvas = ReturnType<typeof createWidgetCanvas>;

/** Words that name a widget ("the summary", "the diagram"), its kind or its title. */
function widgetNamed(words: string, widgets: { id: number; kind: string; title?: string }[]): number[] {
  const said = words.toLowerCase();
  return widgets.filter((w) => said.includes(w.kind.toLowerCase()) || (w.title && said.includes(w.title.toLowerCase()))).map((w) => w.id);
}

/**
 * What a short voice command does to the widgets on screen, as catalog window actions on them, or
 * null when the words aren't about the widgets. "Clear the widgets" closes them all (the cards stay).
 */
export function widgetCommand(text: string, widgets: { id: number; kind: string; title?: string; bounds: Rect }[]): { clear: true } | CanvasAction[] | null {
  const said = String(text || '').trim().replace(/[.!?]+$/, '');
  if (!widgets.length) return null;
  if (/^(?:clear|close|hide)\s+(?:all\s+)?(?:the\s+)?widgets$/i.test(said)) return { clear: true };
  const named = widgetNamed(said, widgets);
  const one = named.length === 1 ? named[0] : widgets.length === 1 ? widgets[0].id : null;
  if (/\bside by side\b/i.test(said) && widgets.length >= 2) {
    const [a, b] = named.length >= 2 ? named : widgets.slice(-2).map((w) => w.id);
    return [{ kind: 'window.tile', target: { window_id: a }, args: { side: 'left' } }, { kind: 'window.tile', target: { window_id: b }, args: { side: 'right' } }];
  }
  if (one === null) return null;
  const w = widgets.find((x) => x.id === one)!;
  if (/\b(?:bigger|larger)\b/i.test(said)) return [{ kind: 'window.resize', target: { window_id: one }, args: { width: Math.round(w.bounds.width * 1.25), height: Math.round(w.bounds.height * 1.25) } }];
  if (/\bsmaller\b/i.test(said)) return [{ kind: 'window.resize', target: { window_id: one }, args: { width: Math.round(w.bounds.width * 0.8), height: Math.round(w.bounds.height * 0.8) } }];
  if (/^(?:close|hide)\b/i.test(said)) return [{ kind: 'window.close', target: { window_id: one } }];
  if (/\b(?:full ?screen|maximi[sz]e)\b/i.test(said)) return [{ kind: 'window.maximize', target: { window_id: one } }];
  const side = /\b(left|right)\b/i.exec(said);
  if (side && /^(?:move|put)\b/i.test(said)) return [{ kind: 'window.tile', target: { window_id: one }, args: { side: side[1].toLowerCase() } }];
  return null;
}
