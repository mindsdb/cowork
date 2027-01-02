import type { BrowserWindow, BrowserWindowConstructorOptions, TitleBarOverlayOptions } from 'electron';
import type { TitleRow } from '../shared/title-row';

/* The fill is clear, so the page shows under the buttons. Its hidden color is
   the one Chromium contrasts the hover marks with. */
const BUTTON_COLORS: Record<TitleRow['theme'], TitleBarOverlayOptions> = {
  light: { color: '#FFFFFF00', symbolColor: '#2E3436' },
  dark: { color: '#0A0A0F00', symbolColor: '#E8EAED' },
};

function isTitleRow(value: unknown): value is TitleRow {
  if (typeof value !== 'object' || value === null) return false;
  const { theme, height } = value as Partial<TitleRow>;
  return (theme === 'light' || theme === 'dark') && Number.isInteger(height) && height! >= 32 && height! <= 96;
}

/* The main window's frame. A Mac and Linux draw the window's buttons over the
   page's own title row, and Windows keeps its native title bar. */
export function windowFrame(platform: NodeJS.Platform = process.platform): BrowserWindowConstructorOptions {
  // Embed the macOS traffic lights in the renderer's titlebar row
  // (--titlebar-h, 64px). Coordinates are window-relative and set the
  // buttons' frame, which sits taller than the 12px lights: y:24 puts their
  // centre on the row's centre line (32px), level with the sidebar's toggle
  // and switch. x:26 is the sidebar's content line, so the lights head its
  // column. The sidebar's head row starts past them (titlebarLightsInset in
  // App.jsx).
  if (platform === 'darwin') return { titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 26, y: 24 } };
  // The desktop's own buttons, on the side and in the order it sets. The page
  // leaves room for them through --window-controls-* (globals.css).
  if (platform === 'linux') return { titleBarStyle: 'hidden', titleBarOverlay: { ...BUTTON_COLORS.dark, height: 48 } };
  return { titleBarStyle: 'default' };
}

/* Fits the Linux window buttons to the row the page reports. The page measures
   in its own pixels and the window in unzoomed ones. */
export function fitWindowButtons(window: BrowserWindow, row: unknown, platform: NodeJS.Platform = process.platform): void {
  if (platform !== 'linux' || !isTitleRow(row)) return;
  window.setTitleBarOverlay({ ...BUTTON_COLORS[row.theme], height: Math.round(row.height * window.webContents.getZoomFactor()) });
}
