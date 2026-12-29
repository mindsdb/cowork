/*
 * The menu-bar item of "Talk to your Mac" (the tray icon of "Talk to your
 * PC") and the orb's right-click menu.
 *
 * The item shows the brand: the organization's icon when it has one, else the
 * stock bear (assets/tray/bearTemplate.png), a template image the menu bar
 * tints for light and dark. While a task runs an orange dot sits at its lower
 * right; a template image can't carry a colour, so the busy bear is drawn in
 * the menu bar's own ink instead.
 *
 * Its menu: listen, type a request, stop, show or hide the widget, Settings,
 * and turn the feature off.
 */

import type { Menu, MenuItemConstructorOptions, NativeImage, Tray } from 'electron';

/** The menus' words; the widget sends them in the person's language. */
export interface TrayLabels {
  title: string;
  listen: string;
  stopListening: string;
  type: string;
  stop: string;
  settings: string;
  showWidget: string;
  hideWidget: string;
  turnOff: string;
}

export const ENGLISH_TRAY_LABELS: TrayLabels = {
  title: 'Talk to your Mac',
  listen: 'Start listening',
  stopListening: 'Stop listening',
  type: 'Type a request…',
  stop: 'Stop',
  settings: 'Computer control settings…',
  showWidget: 'Show widget',
  hideWidget: 'Hide widget',
  turnOff: 'Turn off Talk to your Mac',
};

/** The labels a widget sent; any it left out (an older widget page) stay English. Null when malformed. */
export function parseTrayLabels(value: unknown): TrayLabels | null {
  if (typeof value !== 'object' || value === null) return null;
  const v = value as Record<string, unknown>;
  const out = { ...ENGLISH_TRAY_LABELS };
  for (const key of Object.keys(ENGLISH_TRAY_LABELS) as Array<keyof TrayLabels>) {
    const label = v[key];
    if (label === undefined) continue;
    if (typeof label !== 'string' || label.length === 0 || label.length > 80) return null;
    out[key] = label;
  }
  return out;
}

/** The tray image's size in pixels: 18 pt at 2x. */
export const TRAY_PX = 36;

/**
 * `bitmap` (BGRA, `size` x `size`) as the busy icon: an orange dot at the lower
 * right, with a ring of transparency around it so it reads on any icon. A
 * template icon's ink becomes `ink` (the menu bar's), since a busy image can't
 * be a template. Pure, so a test can check it.
 */
export function withBusyDot(bitmap: Buffer, size: number, template: boolean, ink: [number, number, number]): Buffer {
  const out = template ? withInk(bitmap, ink) : Buffer.from(bitmap);
  const dot = { x: size * 0.78, y: size * 0.78, r: size * 0.17 };
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const d = Math.hypot(x - dot.x, y - dot.y);
      const o = (y * size + x) * 4;
      if (d <= dot.r + 0.5) {
        const a = Math.max(0, Math.min(1, dot.r + 0.5 - d));
        // Orange (#FF6233) in BGRA.
        out[o] = 0x33; out[o + 1] = 0x62; out[o + 2] = 0xff; out[o + 3] = Math.round(255 * Math.max(a, out[o + 3] / 255 * (1 - a)));
      } else if (d <= dot.r + size * 0.08) {
        out[o + 3] = 0;
      }
    }
  }
  return out;
}

/** A template icon (BGRA) drawn in `ink`, keeping its alpha: for a busy icon,
    and on an OS whose tray doesn't draw template images (Windows). */
export function withInk(bitmap: Buffer, ink: [number, number, number]): Buffer {
  const out = Buffer.from(bitmap);
  for (let o = 0; o < out.length; o += 4) {
    out[o] = ink[2]; out[o + 1] = ink[1]; out[o + 2] = ink[0];
  }
  return out;
}

/** An icon's pixels at TRAY_PX: the org's, or the stock bear as a template. */
export interface TrayIcon {
  bitmap: Buffer;
  template: boolean;
}

export interface TrayDeps {
  createTray(image: NativeImage): Tray;
  createImage(bitmap: Buffer, size: number): NativeImage;
  buildMenu(template: MenuItemConstructorOptions[]): Menu;
  /** The org's icon (a data: URI) at TRAY_PX, else the stock bear. */
  icon(brand: string | null): TrayIcon;
  /** Whether the menu bar (Windows: the taskbar) is dark, for the icon's ink. */
  menuBarDark(): boolean;
  /** Whether the OS draws template images in the menu bar's ink (a Mac's does; Windows' tray doesn't). Default true. */
  templateImages?: boolean;
  onListen(): void;
  onType(): void;
  onStop(): void;
  onSettings(): void;
  onToggleWidget(): void;
  onTurnOff(): void;
}

export class ComputerTray {
  private tray: Tray | null = null;
  private busy = false;
  private listening = false;
  private widgetShown = true;
  private brand: string | null = null;
  private labels: TrayLabels = ENGLISH_TRAY_LABELS;

  constructor(private readonly deps: TrayDeps) {}

  show(): void {
    if (this.tray) return;
    this.tray = this.deps.createTray(this.image());
    this.refresh();
  }

  destroy(): void {
    this.tray?.destroy();
    this.tray = null;
  }

  setBusy(busy: boolean): void {
    if (this.busy === busy) return;
    this.busy = busy;
    this.tray?.setImage(this.image());
    this.refresh();
  }

  setBrand(icon: string | null): void {
    if (this.brand === icon) return;
    this.brand = icon;
    this.tray?.setImage(this.image());
  }

  setListening(on: boolean): void {
    if (this.listening === on) return;
    this.listening = on;
    this.refresh();
  }

  setWidgetShown(shown: boolean): void {
    if (this.widgetShown === shown) return;
    this.widgetShown = shown;
    this.refresh();
  }

  setLabels(labels: TrayLabels): void {
    this.labels = labels;
    this.refresh();
  }

  /** Draws the icon again: the taskbar's theme changed (Windows; a Mac's template image follows by itself). */
  repaint(): void {
    this.tray?.setImage(this.image());
  }

  get currentLabels(): TrayLabels {
    return this.labels;
  }

  private image(): NativeImage {
    const icon = this.deps.icon(this.brand);
    const ink: [number, number, number] = this.deps.menuBarDark() ? [255, 255, 255] : [0, 0, 0];
    const templates = this.deps.templateImages !== false;
    const plain = icon.template && !templates ? withInk(icon.bitmap, ink) : icon.bitmap;
    const bitmap = this.busy ? withBusyDot(icon.bitmap, TRAY_PX, icon.template, ink) : plain;
    const image = this.deps.createImage(bitmap, TRAY_PX);
    image.setTemplateImage(templates && icon.template && !this.busy);
    return image;
  }

  /** The menu as it stands. Public for tests. */
  template(): MenuItemConstructorOptions[] {
    const l = this.labels;
    return [
      { label: l.title, enabled: false },
      { type: 'separator' },
      { label: this.listening ? l.stopListening : l.listen, click: () => this.deps.onListen() },
      { label: l.type, click: () => this.deps.onType() },
      { label: l.stop, enabled: this.busy, click: () => this.deps.onStop() },
      { label: this.widgetShown ? l.hideWidget : l.showWidget, click: () => this.deps.onToggleWidget() },
      { type: 'separator' },
      { label: l.settings, click: () => this.deps.onSettings() },
      { label: l.turnOff, click: () => this.deps.onTurnOff() },
    ];
  }

  private refresh(): void {
    if (!this.tray) return;
    this.tray.setToolTip(this.labels.title);
    this.tray.setContextMenu(this.deps.buildMenu(this.template()));
  }
}

/** The orb's right-click menu: hide, type a request, Settings, turn off. */
export function orbMenuTemplate(l: TrayLabels, actions: { hide(): void; type(): void; settings(): void; turnOff(): void }): MenuItemConstructorOptions[] {
  return [
    { label: l.hideWidget, click: () => actions.hide() },
    { label: l.type, click: () => actions.type() },
    { type: 'separator' },
    { label: l.settings, click: () => actions.settings() },
    { label: l.turnOff, click: () => actions.turnOff() },
  ];
}
