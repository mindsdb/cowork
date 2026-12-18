import { describe, expect, it } from 'vitest';
import { displayOf, lookTarget, MIN_VISIBLE, ownWindowShows, screenLayout, withOwnName, visibleFractions, type HelperWindow } from './computer-screen';

const displays = [{ id: 1, x: 0, y: 0, width: 1000, height: 800 }, { id: 2, x: 1000, y: 0, width: 1000, height: 800 }];
const w = (app: string, x: number, y: number, width: number, height: number, own = false, pid = app.length): HelperWindow => ({ pid, app, title: `${app} window`, own, x, y, width, height });

describe('which windows the person can see', () => {
  it('measures how much of each shows behind the ones in front', () => {
    const front = w('Notes', 0, 0, 500, 800);
    const half = w('Slack', 250, 0, 500, 800);
    const hidden = w('Mail', 0, 0, 400, 400);
    expect(visibleFractions([front, half, hidden], displays)).toEqual([1, 0.5, 0]);
  });

  it('counts only what is on a display', () => {
    expect(visibleFractions([w('Notes', -500, 0, 1000, 800)], displays)).toEqual([0.5]);
  });

  it('puts a window on the display holding its centre', () => {
    expect(displayOf(w('A', 900, 0, 400, 400), displays)).toBe(2);
    expect(displayOf(w('A', 5000, 0, 400, 400), displays)).toBeNull();
  });
});

describe('the screen, front to back', () => {
  it('names the frontmost app, Cowork included, the others that show, and the displays with the active one first', () => {
    const layout = screenLayout({
      frontmost: { app: 'Electron', pid: 1, own: true },
      pointer: { x: 1500, y: 10 },
      windows: [w('Electron', 1100, 0, 600, 800, true, 1), w('Slack', 0, 0, 900, 800, false, 2), w('Mail', 0, 0, 800, 700, false, 3), w('Safari', 1000, 0, 1000, 800, false, 4)],
    }, displays);
    expect(layout.front).toEqual({ app: 'Electron', title: 'Electron window', own: true, display: 2 });
    // Mail is under Slack: left out. Safari peeks out beside Cowork.
    expect(layout.visible.map((v) => v.app)).toEqual(['Slack', 'Safari']);
    expect(layout.visible[1].visible).toBeLessThan(0.5);
    expect(layout.visible[1].visible).toBeGreaterThanOrEqual(MIN_VISIBLE);
    expect(layout.displays.map((d) => [d.id, d.active, d.windows.map((x) => x.app)])).toEqual([[2, true, ['Electron', 'Safari']], [1, false, ['Slack']]]);
  });

  it('takes the display under the pointer as active when nothing is in front', () => {
    const layout = screenLayout({ frontmost: null, pointer: { x: 1500, y: 10 }, windows: [] }, displays);
    expect(layout.front).toBeNull();
    expect(layout.displays[0]).toMatchObject({ id: 2, active: true, windows: [] });
  });
});

describe("look_at_screen's target", () => {
  const read = {
    frontmost: { app: 'Electron', pid: 1, own: true }, pointer: null,
    windows: [w('Electron', 0, 0, 500, 800, true, 1), w('Slack', 500, 0, 500, 800, false, 2), w('Safari', 1000, 0, 900, 800, false, 3)],
  };
  it("is the active display's frontmost window that isn't this app's, unless a display or an app is named", () => {
    expect(lookTarget(read, displays)).toEqual({ app: 'Slack', display: 1, active: true });
    expect(lookTarget(read, displays, { display: 2 })).toEqual({ app: 'Safari', display: 2, active: false });
    expect(lookTarget(read, displays, { app: 'Safari' })).toEqual({ app: 'Safari', display: 2, active: false });
    expect(lookTarget({ ...read, windows: [read.windows[0]] }, displays).app).toBe('');
    // An app asked for by name must show: none with no visible window.
    expect(lookTarget(read, displays, { app: 'Mail' })).toEqual({ app: '', display: null, active: false });
    expect(lookTarget(read, displays, { app: 'slack' }).app).toBe('Slack');
  });
});

describe("whether this app's own window shows", () => {
  it('in front, or partly showing on the active display; not when covered or only on another display', () => {
    const own = (x: number) => w('Electron', x, 0, 400, 400, true, 1);
    expect(ownWindowShows({ frontmost: { app: 'Electron', pid: 1, own: true }, pointer: null, windows: [own(0)] }, displays)).toBe(true);
    const slack = w('Slack', 0, 0, 900, 800, false, 2);
    expect(ownWindowShows({ frontmost: { app: 'Slack', pid: 2, own: false }, pointer: null, windows: [slack, own(0)] }, displays)).toBe(false);
    expect(ownWindowShows({ frontmost: { app: 'Slack', pid: 2, own: false }, pointer: null, windows: [w('Slack', 0, 0, 300, 800, false, 2), own(200)] }, displays)).toBe(true);
    expect(ownWindowShows({ frontmost: { app: 'Slack', pid: 2, own: false }, pointer: null, windows: [w('Slack', 0, 0, 300, 800, false, 2), own(1200)] }, displays)).toBe(false);
  });
});

describe('the window in front is the topmost normal window, not the active app', () => {
  it("is Slack's window when this app is active only by its widget, and Cowork's main window when that is on top", () => {
    const slack = w('Slack', 0, 0, 900, 800, false, 2);
    const cowork = w('Electron', 100, 0, 800, 800, true, 1);
    // A click on the orb made this app active; Slack's window is still the one in front.
    expect(screenLayout({ frontmost: { app: 'Electron', pid: 1, own: true }, pointer: null, windows: [slack, cowork] }, displays).front)
      .toMatchObject({ app: 'Slack', own: false });
    expect(screenLayout({ frontmost: { app: 'Slack', pid: 2, own: false }, pointer: null, windows: [cowork, slack] }, displays).front)
      .toMatchObject({ app: 'Electron', own: true });
    expect(screenLayout({ frontmost: { app: 'Finder', pid: 9, own: false }, pointer: null, windows: [] }, displays).front)
      .toEqual({ app: 'Finder', title: '', own: false, display: null });
  });

  it("names this app's own windows as the person knows it, a dev build's Electron or the packaged app", () => {
    for (const process of ['Electron', 'MindsHub Cowork']) {
      const named = withOwnName({ frontmost: { app: process, pid: 1, own: true }, pointer: null, windows: [w(process, 0, 0, 500, 500, true, 1), w('Slack', 600, 0, 300, 300, false, 2)] }, 'MindsHub Cowork');
      expect(named.frontmost?.app).toBe('MindsHub Cowork');
      expect(named.windows.map((x) => x.app)).toEqual(['MindsHub Cowork', 'Slack']);
    }
  });
});
