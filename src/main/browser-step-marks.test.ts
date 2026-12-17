import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BrowserWindow } from 'electron';

const electron = vi.hoisted(() => {
  class WebContentsView {
    options: unknown;
    bounds: unknown = null;
    background = '';
    webContents = {
      loadURL: vi.fn<(url: string) => Promise<void>>(async () => {}),
      setWindowOpenHandler: vi.fn(),
      on: vi.fn(),
      close: vi.fn(),
      isDestroyed: () => false,
    };
    constructor(options: unknown) { this.options = options; }
    setBounds(bounds: unknown) { this.bounds = bounds; }
    setBackgroundColor(color: string) { this.background = color; }
  }
  return { WebContentsView };
});
vi.mock('electron', () => ({ WebContentsView: electron.WebContentsView }));
vi.mock('../shared/diagnostics', () => ({ diagnostic: vi.fn() }));

import { MARK_MS, markBounds, StepMarks } from './browser-step-marks';

const TAB = { x: 300, y: 80, width: 800, height: 600 };

describe('where a step mark sits', () => {
  it('rings a point and outlines a field, in window coordinates', () => {
    expect(markBounds({ kind: 'point', at: { x: 100, y: 50 } }, TAB)).toEqual({ x: 382, y: 112, width: 36, height: 36 });
    expect(markBounds({ kind: 'box', box: { x: 10, y: 20, width: 200, height: 30 } }, TAB))
      .toEqual({ x: 306, y: 96, width: 208, height: 38 });
  });

  it("is cut to the tab's view, and is none when nothing of it is in view", () => {
    expect(markBounds({ kind: 'point', at: { x: 5, y: 5 } }, TAB)).toEqual({ x: 300, y: 80, width: 23, height: 23 });
    expect(markBounds({ kind: 'box', box: { x: 900, y: 20, width: 50, height: 30 } }, TAB)).toBeNull();
  });
});

describe("a tab's step mark", () => {
  const window = { contentView: { addChildView: vi.fn(), removeChildView: vi.fn() } };
  const marks = () => new StepMarks(() => window as unknown as BrowserWindow);

  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); vi.clearAllMocks(); });

  it('is a locked-down view above the tab that leaves after MARK_MS', () => {
    marks().show({ kind: 'point', at: { x: 100, y: 50 } }, TAB);
    const view = window.contentView.addChildView.mock.calls[0][0] as InstanceType<typeof electron.WebContentsView>;
    expect(view.options).toEqual({
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, javascript: false, partition: 'browser-step-marks' },
    });
    expect(view.background).toBe('#00000000');
    expect(view.bounds).toEqual({ x: 382, y: 112, width: 36, height: 36 });
    const page = decodeURIComponent(String(view.webContents.loadURL.mock.calls[0][0]));
    expect(page).toContain("default-src 'none'");
    expect(page).not.toContain('<script');
    vi.advanceTimersByTime(MARK_MS);
    expect(window.contentView.removeChildView).toHaveBeenCalledWith(view);
  });

  it('shows nothing out of view, and closes its view with the tab', () => {
    const tabMarks = marks();
    tabMarks.show({ kind: 'box', box: { x: 900, y: 20, width: 50, height: 30 } }, TAB);
    expect(window.contentView.addChildView).not.toHaveBeenCalled();
    tabMarks.show({ kind: 'box', box: { x: 10, y: 20, width: 50, height: 30 } }, TAB);
    const view = window.contentView.addChildView.mock.calls[0][0] as InstanceType<typeof electron.WebContentsView>;
    tabMarks.close();
    expect(window.contentView.removeChildView).toHaveBeenCalledWith(view);
    expect(view.webContents.close).toHaveBeenCalled();
  });
});
