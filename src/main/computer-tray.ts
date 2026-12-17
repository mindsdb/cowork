/*
 * The menu-bar item of "Talk to your Mac": listen, type a request, stop, and
 * Settings, with an orange dot while a task runs. The icon is drawn here, as
 * pixels, so no image file ships for it: a template ring (it follows the menu
 * bar's light or dark look), and the same ring in black with an orange dot
 * while busy (a template image can't carry a colour).
 */

import type { Menu, MenuItemConstructorOptions, NativeImage, Tray } from 'electron';

/** The menu's words; the widget sends them in the person's language. */
export interface TrayLabels {
  title: string;
  listen: string;
  stopListening: string;
  type: string;
  stop: string;
  settings: string;
}

export const ENGLISH_TRAY_LABELS: TrayLabels = {
  title: 'Talk to your Mac',
  listen: 'Start listening',
  stopListening: 'Stop listening',
  type: 'Type a request…',
  stop: 'Stop',
  settings: 'Computer control settings…',
};

export function parseTrayLabels(value: unknown): TrayLabels | null {
  if (typeof value !== 'object' || value === null) return null;
  const v = value as Record<string, unknown>;
  const keys = Object.keys(ENGLISH_TRAY_LABELS) as Array<keyof TrayLabels>;
  if (!keys.every((k) => typeof v[k] === 'string' && (v[k] as string).length > 0 && (v[k] as string).length <= 80)) return null;
  return Object.fromEntries(keys.map((k) => [k, v[k]])) as unknown as TrayLabels;
}

/**
 * The icon's BGRA pixels at `size` x `size`: a ring, plus an orange dot at
 * the lower right when `busy`. Pure, so a test can check it.
 */
export function trayBitmap(size: number, busy: boolean): Buffer {
  const buf = Buffer.alloc(size * size * 4);
  const c = (size - 1) / 2;
  const outer = size * 0.36;
  const inner = outer - Math.max(1.2, size * 0.09);
  const dot = { x: size * 0.74, y: size * 0.74, r: size * 0.17 };
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const d = Math.hypot(x - c, y - c);
      const o = (y * size + x) * 4;
      const ring = Math.max(0, Math.min(1, outer + 0.5 - d)) * Math.max(0, Math.min(1, d - inner + 0.5));
      const inDot = busy ? Math.max(0, Math.min(1, dot.r + 0.5 - Math.hypot(x - dot.x, y - dot.y))) : 0;
      if (inDot > 0) {
        // Orange (#FF6233) in BGRA.
        buf[o] = 0x33; buf[o + 1] = 0x62; buf[o + 2] = 0xff; buf[o + 3] = Math.round(255 * inDot);
      } else if (ring > 0) {
        buf[o] = 0; buf[o + 1] = 0; buf[o + 2] = 0; buf[o + 3] = Math.round(255 * ring);
      }
    }
  }
  return buf;
}

export interface TrayDeps {
  createTray(image: NativeImage): Tray;
  createImage(bitmap: Buffer, size: number): NativeImage;
  buildMenu(template: MenuItemConstructorOptions[]): Menu;
  onListen(): void;
  onType(): void;
  onStop(): void;
  onSettings(): void;
}

export class ComputerTray {
  private tray: Tray | null = null;
  private busy = false;
  private listening = false;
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

  setListening(on: boolean): void {
    if (this.listening === on) return;
    this.listening = on;
    this.refresh();
  }

  setLabels(labels: TrayLabels): void {
    this.labels = labels;
    this.refresh();
  }

  private image(): NativeImage {
    const size = 36;
    const image = this.deps.createImage(trayBitmap(size, this.busy), size);
    image.setTemplateImage(!this.busy);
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
      { type: 'separator' },
      { label: l.settings, click: () => this.deps.onSettings() },
    ];
  }

  private refresh(): void {
    if (!this.tray) return;
    this.tray.setToolTip(this.labels.title);
    this.tray.setContextMenu(this.deps.buildMenu(this.template()));
  }
}
