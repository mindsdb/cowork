import { webContents, type BrowserWindow, type WebContents } from 'electron';

/** Force Reload can reuse the current navigation only if the verified target is still the same page. */
export function loadRendererUrl(contents: WebContents, targetUrl: string, ignoreCache: boolean): void {
  if (ignoreCache && contents.getURL() === new URL(targetUrl).href) {
    contents.reloadIgnoringCache();
    return;
  }
  void contents.loadURL(targetUrl);
}

/** Electron's reload roles act on the focused page, or the inspected page when DevTools has focus. */
export function reloadFocusedPage(
  mainWindow: BrowserWindow | null,
  ignoreCache: boolean,
  loadMainRenderer: (win: BrowserWindow, ignoreCache: boolean) => void,
): void {
  const focused = webContents.getFocusedWebContents();
  if (!focused) return;
  const target = webContents.getAllWebContents().find((contents) => contents.devToolsWebContents === focused) ?? focused;
  if (mainWindow && !mainWindow.isDestroyed() && target === mainWindow.webContents) {
    loadMainRenderer(mainWindow, ignoreCache);
  } else if (ignoreCache) {
    target.reloadIgnoringCache();
  } else {
    target.reload();
  }
}
