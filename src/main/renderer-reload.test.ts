import type { BrowserWindow, WebContents } from 'electron';
import { describe, expect, it, vi } from 'vitest';
import { loadRendererUrl, reloadFocusedPage } from './renderer-reload';

const focus = vi.hoisted(() => ({ getFocusedWebContents: vi.fn(), getAllWebContents: vi.fn() }));
vi.mock('electron', () => ({ webContents: focus }));

function page(url = '', devToolsWebContents: WebContents | null = null) {
  return {
    devToolsWebContents,
    getURL: () => url,
    loadURL: vi.fn(),
    reload: vi.fn(),
    reloadIgnoringCache: vi.fn(),
  } as unknown as WebContents;
}

function windowFor(contents: WebContents) {
  return { webContents: contents, isDestroyed: () => false } as BrowserWindow;
}

describe('View menu reload', () => {
  it.each([false, true])('reloads only the focused browser tab (force = %s)', (force) => {
    const main = page();
    const tab = page();
    focus.getFocusedWebContents.mockReturnValue(tab);
    focus.getAllWebContents.mockReturnValue([main, tab]);
    const loadMain = vi.fn();
    reloadFocusedPage(windowFor(main), force, loadMain);
    expect(loadMain).not.toHaveBeenCalled();
    expect(tab.reload).toHaveBeenCalledTimes(force ? 0 : 1);
    expect(tab.reloadIgnoringCache).toHaveBeenCalledTimes(force ? 1 : 0);
  });

  it.each([false, true])('checks the main renderer before reloading it (force = %s)', (force) => {
    const main = page();
    const win = windowFor(main);
    focus.getFocusedWebContents.mockReturnValue(main);
    focus.getAllWebContents.mockReturnValue([main]);
    const loadMain = vi.fn();
    reloadFocusedPage(win, force, loadMain);
    expect(loadMain).toHaveBeenCalledWith(win, force);
    expect(main.reload).not.toHaveBeenCalled();
    expect(main.reloadIgnoringCache).not.toHaveBeenCalled();
  });

  it('checks the inspected main renderer when DevTools has focus', () => {
    const devtools = page();
    const main = page('', devtools);
    const win = windowFor(main);
    focus.getFocusedWebContents.mockReturnValue(devtools);
    focus.getAllWebContents.mockReturnValue([main, devtools]);
    const loadMain = vi.fn();
    reloadFocusedPage(win, true, loadMain);
    expect(loadMain).toHaveBeenCalledWith(win, true);
    expect(devtools.reloadIgnoringCache).not.toHaveBeenCalled();
  });
});

describe('loading the verified renderer target', () => {
  it.each([
    ['file:///app/renderer/index.html', 'file:///app/renderer/index.html'],
    ['http://localhost:5173/', 'http://localhost:5173'],
  ])('bypasses the cache for Force Reload of %s', (current, target) => {
    const main = page(current);
    loadRendererUrl(main, target, true);
    expect(main.reloadIgnoringCache).toHaveBeenCalledOnce();
    expect(main.loadURL).not.toHaveBeenCalled();
  });

  it('opens the bundled renderer when Force Reload selects a fallback', () => {
    const main = page('file:///ui-cache/current/index.html');
    const bundled = 'file:///app/renderer/index.html';
    loadRendererUrl(main, bundled, true);
    expect(main.loadURL).toHaveBeenCalledWith(bundled);
    expect(main.reloadIgnoringCache).not.toHaveBeenCalled();
  });
});
