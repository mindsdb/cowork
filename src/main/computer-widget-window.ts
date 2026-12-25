/*
 * The "Talk to your Mac" widget's window: one transparent, frameless panel
 * over the display under the pointer, above full-screen apps, on every
 * Space. It lets every click through (setIgnoreMouseEvents with forward, so
 * the page still sees the pointer move) except over the pill, whose rect the
 * page reports; main follows the pointer while a rect is set and makes the
 * window take clicks only while the pointer is over it. It takes focus only
 * while the page asks (the confirm pill, the typed request), and is left out
 * of screen captures (setContentProtection), anton's included.
 */

import type { BrowserWindow, BrowserWindowConstructorOptions, Menu, Rectangle, WebContents, WebPreferences } from 'electron';
import { IPC } from '../shared/ipc-channels';
import type { PillRect, TalkEdge, WidgetEvent } from '../shared/computer-contract';

/** The point is inside the rect (window-local CSS pixels). */
export function insideRect(rect: PillRect | null, x: number, y: number): boolean {
  return !!rect && x >= rect.x && y >= rect.y && x < rect.x + rect.width && y < rect.y + rect.height;
}

/** The window's construction options. Pure, so a test pins them. */
export function widgetWindowOptions(bounds: Rectangle, webPreferences: WebPreferences): BrowserWindowConstructorOptions {
  return {
    ...bounds,
    type: 'panel',
    transparent: true,
    frame: false,
    hasShadow: false,
    focusable: false,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    show: false,
    backgroundColor: '#00000000',
    webPreferences,
  };
}

export interface WidgetWindowDeps {
  create(options: BrowserWindowConstructorOptions): BrowserWindow;
  webPreferences(): WebPreferences;
  /** Loads the widget page into the window. */
  load(win: BrowserWindow): void;
  /** The work area (the display less the menu bar and the Dock) under the pointer, in screen DIP. */
  displayBounds(): Rectangle;
  cursor(): { x: number; y: number };
  onClosed?(): void;
  /** The window gained or lost the keyboard focus (its real state, not the page's wish). */
  onFocus?(focused: boolean): void;
  /** The window closed or its page's process died: whatever its turn was doing is over. */
  onGone?(): void;
}

const FOLLOW_MS = 50;

export class ComputerWidgetWindow {
  private win: BrowserWindow | null = null;
  private pill: PillRect | null = null;
  private wantsFocus = false;
  private interactive = false;
  private follow: NodeJS.Timeout | null = null;
  private ready = false;
  private queued: Array<[string, unknown]> = [];
  /* Sent again after every load of the page (a reload, a crash), the last of each kind: the brand icon, the dock. */
  private sticky = new Map<WidgetEvent['kind'], WidgetEvent>();

  constructor(private readonly deps: WidgetWindowDeps) {}

  get contents(): WebContents | null {
    return this.win && !this.win.isDestroyed() ? this.win.webContents : null;
  }

  get open(): boolean {
    return !!this.win && !this.win.isDestroyed();
  }

  /** Open and showing (not hidden from its menu or the tray). */
  get visible(): boolean {
    return this.open && this.win!.isVisible();
  }

  /** Hides the window; show() (the talk key, the tray) brings it back. */
  hide(): void {
    if (this.open) this.win!.hide();
  }

  /** An event the page gets now and again after every load. */
  setSticky(event: WidgetEvent): void {
    this.sticky.set(event.kind, event);
    this.sendEvent(event);
  }

  /** Pops a native menu at a point of the page (CSS pixels). */
  popup(menu: Menu, x: number, y: number): void {
    if (!this.open) return;
    menu.popup({ window: this.win!, x: Math.round(x), y: Math.round(y) });
  }

  /** Window-local CSS pixels of a global point (screen DIP equals Quartz points on macOS). */
  toLocal(gx: number, gy: number): { x: number; y: number } | null {
    if (!this.open) return null;
    const b = this.win!.getBounds();
    return { x: gx - b.x, y: gy - b.y };
  }

  /** The pill's rect in global points, for /act's self-target refusal. */
  forbiddenRects(): number[][] {
    if (!this.open || !this.pill) return [];
    const b = this.win!.getBounds();
    return [[b.x + this.pill.x, b.y + this.pill.y, this.pill.width, this.pill.height]];
  }

  show(): void {
    if (this.open) {
      // Follows the pointer to another display between turns.
      const bounds = this.deps.displayBounds();
      const now = this.win!.getBounds();
      if (now.x !== bounds.x || now.y !== bounds.y || now.width !== bounds.width || now.height !== bounds.height) this.win!.setBounds(bounds);
      if (!this.win!.isVisible()) this.win!.showInactive();
      return;
    }
    const win = this.deps.create(widgetWindowOptions(this.deps.displayBounds(), this.deps.webPreferences()));
    this.win = win;
    this.ready = false;
    win.setAlwaysOnTop(true, 'screen-saver');
    // skipTransformProcessType: without it macOS turns the whole app into a
    // UI element and back, which hides every one of its windows, the main
    // window included, each time the widget opens. Cowork's own window must
    // stay where the person left it.
    win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
    win.setIgnoreMouseEvents(true, { forward: true });
    win.setContentProtection(true);
    // The widget never opens or navigates anywhere.
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', (event) => event.preventDefault());
    win.webContents.on('did-finish-load', () => {
      this.ready = true;
      const queued = this.queued.splice(0);
      for (const kept of this.sticky.values()) if (!queued.some(([, p]) => p === kept)) queued.unshift([IPC.COMPUTER_WIDGET_STATE, kept]);
      for (const [channel, payload] of queued) win.webContents.send(channel, payload);
    });
    win.on('focus', () => this.deps.onFocus?.(true));
    win.on('blur', () => this.deps.onFocus?.(false));
    win.webContents.on('render-process-gone', () => {
      this.ready = false;
      this.deps.onGone?.();
    });
    win.on('closed', () => {
      if (this.win !== win) return;
      this.win = null;
      this.stopFollowing();
      this.deps.onFocus?.(false);
      this.deps.onGone?.();
      this.deps.onClosed?.();
    });
    this.deps.load(win);
    win.once('ready-to-show', () => { if (!win.isDestroyed()) win.showInactive(); });
  }

  close(): void {
    this.stopFollowing();
    const win = this.win;
    this.win = null;
    this.pill = null;
    this.queued = [];
    if (win && !win.isDestroyed()) win.destroy();
  }

  private send(channel: string, payload: unknown): void {
    const contents = this.contents;
    if (!contents) return;
    if (!this.ready) {
      this.queued.push([channel, payload]);
      return;
    }
    contents.send(channel, payload);
  }

  sendEvent(event: WidgetEvent): void {
    this.send(IPC.COMPUTER_WIDGET_STATE, event);
  }

  sendTalk(edge: TalkEdge): void {
    this.send(IPC.COMPUTER_TALK, edge);
  }

  /** Whether `sender` is the widget's own top frame. */
  isWidget(sender: WebContents, frame: unknown): boolean {
    const contents = this.contents;
    return !!contents && sender === contents && frame === contents.mainFrame;
  }

  /** The page's pill rect (null when no pill shows) and whether it wants
      keyboard focus. Focus never makes the whole window take the mouse: it
      takes clicks only over the pill's rect, focused or not, so the rest of
      the screen stays clickable for the person and the agent alike. */
  setPill(rect: PillRect | null, focus: boolean): void {
    this.pill = rect;
    const win = this.win;
    if (!win || win.isDestroyed()) return;
    if (focus !== this.wantsFocus) {
      this.wantsFocus = focus;
      win.setFocusable(focus);
      if (focus) win.focus();
      else win.blur();
    }
    if (rect) this.startFollowing();
    else {
      this.stopFollowing();
      this.setInteractive(false);
    }
  }

  private setInteractive(on: boolean): void {
    const win = this.win;
    if (!win || win.isDestroyed() || this.interactive === on) return;
    this.interactive = on;
    if (on) win.setIgnoreMouseEvents(false);
    else win.setIgnoreMouseEvents(true, { forward: true });
  }

  private startFollowing(): void {
    if (this.follow) return;
    this.follow = setInterval(() => {
      const local = this.cursorLocal();
      if (!local) return;
      this.setInteractive(insideRect(this.pill, local.x, local.y));
    }, FOLLOW_MS);
    this.follow.unref?.();
  }

  private stopFollowing(): void {
    if (this.follow) clearInterval(this.follow);
    this.follow = null;
  }

  private cursorLocal(): { x: number; y: number } | null {
    const c = this.deps.cursor();
    return this.toLocal(c.x, c.y);
  }
}
