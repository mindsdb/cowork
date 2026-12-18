import { EventEmitter } from 'events';
import { describe, expect, it, vi } from 'vitest';
import type { BrowserWindow } from 'electron';
import { ComputerWidgetWindow, insideRect, widgetWindowOptions } from './computer-widget-window';
import { IPC } from '../shared/ipc-channels';

describe('the widget window', () => {
  it('is a transparent, frameless, unfocusable panel', () => {
    const options = widgetWindowOptions({ x: 0, y: 0, width: 1512, height: 982 }, { preload: '/p.js' });
    expect(options).toMatchObject({
      type: 'panel', transparent: true, frame: false, hasShadow: false, focusable: false,
      x: 0, y: 0, width: 1512, height: 982, show: false, webPreferences: { preload: '/p.js' },
    });
  });

  it('knows when the pointer is over the pill', () => {
    const rect = { x: 10, y: 10, width: 100, height: 40 };
    expect(insideRect(rect, 10, 10)).toBe(true);
    expect(insideRect(rect, 109, 49)).toBe(true);
    expect(insideRect(rect, 110, 20)).toBe(false);
    expect(insideRect(null, 10, 10)).toBe(false);
  });

  function fakeWindow() {
    const contents = Object.assign(new EventEmitter(), {
      send: vi.fn(),
      mainFrame: {},
      setWindowOpenHandler: vi.fn(),
      isDestroyed: () => false,
    });
    const win = Object.assign(new EventEmitter(), {
      webContents: contents,
      setAlwaysOnTop: vi.fn(),
      setVisibleOnAllWorkspaces: vi.fn(),
      setIgnoreMouseEvents: vi.fn(),
      setContentProtection: vi.fn(),
      setFocusable: vi.fn(),
      focus: vi.fn(),
      blur: vi.fn(),
      showInactive: vi.fn(),
      isVisible: () => true,
      isDestroyed: () => false,
      destroy: vi.fn(),
      getBounds: () => ({ x: 100, y: 50, width: 1000, height: 800 }),
      setBounds: vi.fn(),
    });
    return win;
  }

  it('sends the brand again after every load, and hides and pops menus', () => {
    const win = Object.assign(fakeWindow(), { hide: vi.fn() });
    const widget = new ComputerWidgetWindow({
      create: () => win as unknown as BrowserWindow,
      webPreferences: () => ({}),
      load: vi.fn(),
      displayBounds: () => ({ x: 0, y: 0, width: 10, height: 10 }),
      cursor: () => ({ x: 0, y: 0 }),
    });
    widget.show();
    widget.setSticky({ kind: 'brand', icon: 'data:x' });
    win.webContents.emit('did-finish-load');
    expect(win.webContents.send).toHaveBeenCalledTimes(1);
    win.webContents.emit('did-finish-load');
    expect(win.webContents.send).toHaveBeenCalledTimes(2);
    expect(win.webContents.send).toHaveBeenLastCalledWith(IPC.COMPUTER_WIDGET_STATE, { kind: 'brand', icon: 'data:x' });
    widget.hide();
    expect(win.hide).toHaveBeenCalled();
    const menu = { popup: vi.fn() };
    widget.popup(menu as never, 10.4, 20.6);
    expect(menu.popup).toHaveBeenCalledWith({ window: win, x: 10, y: 21 });
  });

  it('reports the window\'s real focus, and its end', () => {
    const win = fakeWindow();
    const onFocus = vi.fn();
    const onGone = vi.fn();
    const widget = new ComputerWidgetWindow({
      create: () => win as unknown as BrowserWindow,
      webPreferences: () => ({}),
      load: vi.fn(),
      displayBounds: () => ({ x: 0, y: 0, width: 10, height: 10 }),
      cursor: () => ({ x: 0, y: 0 }),
      onFocus,
      onGone,
    });
    widget.show();
    win.emit('focus');
    expect(onFocus).toHaveBeenLastCalledWith(true);
    win.emit('blur');
    expect(onFocus).toHaveBeenLastCalledWith(false);
    win.webContents.emit('render-process-gone');
    expect(onGone).toHaveBeenCalledTimes(1);
    win.emit('closed');
    expect(onGone).toHaveBeenCalledTimes(2);
  });

  it('takes clicks only over the pill, focused or not', () => {
    vi.useFakeTimers();
    const win = fakeWindow();
    let cursor = { x: 0, y: 0 };
    const widget = new ComputerWidgetWindow({
      create: () => win as unknown as BrowserWindow,
      webPreferences: () => ({}),
      load: vi.fn(),
      displayBounds: () => ({ x: 100, y: 50, width: 1000, height: 800 }),
      cursor: () => cursor,
    });
    widget.show();
    widget.setPill({ x: 10, y: 20, width: 30, height: 40 }, true);
    vi.advanceTimersByTime(60);
    expect(win.setIgnoreMouseEvents).not.toHaveBeenCalledWith(false);
    cursor = { x: 115, y: 75 };
    vi.advanceTimersByTime(60);
    expect(win.setIgnoreMouseEvents).toHaveBeenLastCalledWith(false);
    cursor = { x: 600, y: 600 };
    vi.advanceTimersByTime(60);
    expect(win.setIgnoreMouseEvents).toHaveBeenLastCalledWith(true, { forward: true });
    widget.close();
    vi.useRealTimers();
  });

  it('floats over full-screen apps on every Space, lets clicks through, and stays out of captures', () => {
    const win = fakeWindow();
    const widget = new ComputerWidgetWindow({
      create: () => win as unknown as BrowserWindow,
      webPreferences: () => ({}),
      load: vi.fn(),
      displayBounds: () => ({ x: 100, y: 50, width: 1000, height: 800 }),
      cursor: () => ({ x: 0, y: 0 }),
    });
    widget.show();
    expect(win.setAlwaysOnTop).toHaveBeenCalledWith(true, 'screen-saver');
    // Never the process-type switch that hides the app's other windows (the main one).
    expect(win.setVisibleOnAllWorkspaces).toHaveBeenCalledWith(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
    expect(win.setIgnoreMouseEvents).toHaveBeenCalledWith(true, { forward: true });
    expect(win.setContentProtection).toHaveBeenCalledWith(true);
    expect(widget.toLocal(150, 80)).toEqual({ x: 50, y: 30 });

    // Messages wait for the page to load.
    widget.sendTalk('down');
    expect(win.webContents.send).not.toHaveBeenCalled();
    win.webContents.emit('did-finish-load');
    expect(win.webContents.send).toHaveBeenCalledWith(IPC.COMPUTER_TALK, 'down');

    widget.setPill({ x: 10, y: 20, width: 30, height: 40 }, false);
    expect(widget.forbiddenRects()).toEqual([[110, 70, 30, 40]]);
    win.setIgnoreMouseEvents.mockClear();
    widget.setPill({ x: 10, y: 20, width: 30, height: 40 }, true);
    expect(win.setFocusable).toHaveBeenCalledWith(true);
    expect(win.focus).toHaveBeenCalled();
    // Focused, the window still lets every click through outside the pill.
    expect(win.setIgnoreMouseEvents).not.toHaveBeenCalledWith(false);
    widget.setPill(null, false);
    expect(win.setFocusable).toHaveBeenLastCalledWith(false);
    expect(widget.forbiddenRects()).toEqual([]);
    widget.close();
    expect(win.destroy).toHaveBeenCalled();
  });
});
