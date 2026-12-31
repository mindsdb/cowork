import { describe, expect, it } from 'vitest';
import { desktopLabel, desktopsSummary, desktopTarget, displayOf, frontWindowId, frontWindowIndex, lookTarget, MIN_VISIBLE, ownWindowShows, pickWindow, screenLayout, withOwnName, visibleFractions, type HelperWindow, type HelperWindows } from './computer-screen';
import WINDOWS_SAMPLE from './__fixtures__/computer-contract/windows.json';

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

  it("PRODUCT: the front window is the topmost a person uses, never a browser's untitled bubble or a sliver over it", () => {
    // Pass 13: an untitled window of the browser's own on top made the front window "" (wrong place, window ref, steps).
    const win = (title: string, width: number, height: number, pid = 7, id = 0): HelperWindow => ({ pid, app: 'Google Chrome', title, own: false, x: 100, y: 100, width, height, id });
    const page = win('Acme Docs – Getting started', 1100, 760, 7, 12);
    const layout = screenLayout({ frontmost: { app: 'Google Chrome', pid: 7, own: false }, pointer: null, windows: [win('', 320, 90, 7, 11), page, w('Slack', 0, 0, 900, 800, false, 2)] }, displays);
    expect(layout.front).toMatchObject({ app: 'Google Chrome', title: 'Acme Docs – Getting started' });
    // The page itself is not listed again as another visible window.
    expect(layout.visible.map((v) => v.title)).not.toContain('Acme Docs – Getting started');
    // A titled sliver (a status bubble's 24 pt) is passed over too.
    expect(frontWindowIndex([win('example.org/pricing', 260, 24), page])).toBe(1);
    // An app whose only window is untitled keeps it; an untitled window over another app's is still that app's front.
    expect(frontWindowIndex([win('', 900, 700), w('Slack', 0, 0, 900, 800, false, 2)])).toBe(0);
    // Nothing a person uses: the topmost.
    expect(frontWindowIndex([win('', 100, 20)])).toBe(0);
    expect(frontWindowIndex([])).toBe(-1);
    // The window ref goes with the front window, not the bubble on top.
    const everywhere = [{ id: 11, pid: 7, app: 'Google Chrome', title: '', own: false, on_screen: true, desktop: 1 }, { id: 12, pid: 7, app: 'Google Chrome', title: 'Acme Docs – Getting started', own: false, on_screen: true, desktop: 1 }];
    expect(frontWindowId(everywhere, layout.front)).toBe(12);
    expect(frontWindowId(everywhere, null)).toBe(11);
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

describe('desktops across Spaces (contract v1.8, ENG-5822 owner retest)', () => {
  const read = WINDOWS_SAMPLE as unknown as HelperWindows;
  const desk = (number: number) => read.desktops!.list.find((d) => d.number === number)!;

  it('names each desktop as Mission Control does, a full-screen one by its app', () => {
    expect(desktopLabel(desk(2), read)).toBe('Desktop 2');
    expect(desktopLabel(desk(3), read)).toBe('Google Chrome, full screen');
    const two = { ...read, desktops: { current: 1, list: [...read.desktops!.list, { number: 4, display: 1, index: 1, full_screen: false, shown: true }] } };
    expect(desktopLabel(desk(2), two)).toBe('Desktop 2 on display 1');
  });

  it("says what is on each desktop, the person's marked; nothing with one desktop", () => {
    expect(desktopsSummary(read)).toEqual([
      { desktop: 'Desktop 1', current: true, windows: [{ app: 'Terminal', title: '' }] },
      { desktop: 'Desktop 2', current: false, windows: [{ app: 'Terminal', title: 'build — zsh' }, { app: 'Slack', title: 'general' }] },
      { desktop: 'Google Chrome, full screen', current: false, windows: [{ app: 'Google Chrome', title: 'Docs' }] },
      { desktop: 'Minimized', current: false, windows: [{ app: 'Notes', title: 'Notes' }] },
    ]);
    expect(desktopsSummary({ ...read, desktops: { current: 1, list: [desk(1)] } })).toEqual([]);
    expect(desktopsSummary({ ...read, desktops: null })).toEqual([]);
  });

  // ENG-5836 E4: minimized windows and busy desktops were left out.
  it('lists minimized windows as one more entry, and up to ten windows a desktop', () => {
    const many = Array.from({ length: 12 }, (_, i) => ({ id: 500 + i, pid: 9, app: 'TextEdit', title: `draft ${i}`, desktop: 2, own: false, on_screen: false }));
    const withMore = { ...read, everywhere: [...read.everywhere!, ...many, { id: 600, pid: 8, app: 'Notes', title: 'Fixture list', desktop: null, own: false, on_screen: false }] };
    const got = desktopsSummary(withMore);
    expect(got.at(-1)).toEqual({ desktop: 'Minimized', current: false, windows: [{ app: 'Notes', title: 'Notes' }, { app: 'Notes', title: 'Fixture list' }] });
    expect(got.find((d) => d.desktop === 'Desktop 2')?.windows).toHaveLength(10);
  });

  it('finds the desktop asked for: "Desktop N", next, previous, "my other desktop", by number', () => {
    expect(desktopTarget(read, { index: 2 })?.number).toBe(2);
    expect(desktopTarget(read, { index: 3 })).toBeNull();
    expect(desktopTarget(read, { step: 1 })?.number).toBe(2);
    expect(desktopTarget(read, { step: -1 })).toBeNull();
    expect(desktopTarget(read, { other: true })?.number).toBe(2);
    expect(desktopTarget({ ...read, desktops: { current: 2, list: read.desktops!.list } }, { other: true })?.number).toBe(3);
    expect(desktopTarget(read, { to: 3 })?.number).toBe(3);
    expect(desktopTarget(read, { to: 1 })).toBeNull();
    expect(desktopTarget(read, { space: 11 })?.number).toBe(3);
    expect(desktopTarget({ ...read, desktops: null }, { other: true })).toBeNull();
  });

  it("picks the window a request means, on any desktop: not just this desktop's stray one", () => {
    const terminals = read.everywhere!.filter((w) => w.app === 'Terminal');
    // Owner retest: a stray Terminal on this desktop, theirs on another.
    expect(pickWindow(terminals, { words: 'read my Terminal on the other desktop', current: 1 })?.id).toBe(102);
    expect(pickWindow(terminals, { words: 'what does the build say in the terminal', current: 1 })?.id).toBe(102);
    expect(pickWindow(terminals, { words: 'read the terminal', current: 1, desktop: 2 })?.id).toBe(102);
    expect(pickWindow(terminals, { words: 'read the terminal where we were working', current: 1, recent: 'build — zsh' })?.id).toBe(102);
    // Nothing said about which: the front one.
    expect(pickWindow(terminals, { words: 'read the terminal', current: 1 })?.id).toBe(101);
    expect(pickWindow([], { words: 'x' })).toBeNull();
    expect(pickWindow([{ ...terminals[0], own: true }], { words: 'x' })).toBeNull();
  });

  // ENG-5836 E5: windows v1 told apart wrongly.
  it('counts a one-letter word, prefers a title named whole, and tells same-titled windows apart by where the person was', () => {
    const w = (id: number, app: string, title: string, desktop: number | null) => ({ id, pid: 1, app, title, desktop, own: false, on_screen: desktop === 1 });
    expect(pickWindow([w(1, 'Terminal', 'harness-a', 1), w(2, 'Terminal', 'harness-b', 2)], { words: 'bring up the harness-b terminal', current: 1 })?.id).toBe(2);
    expect(pickWindow([w(3, 'Notes', 'Fixture list', null), w(4, 'Notes', 'Fixture list 2', 2)], { words: 'bring up fixture list in notes', current: 1 })?.id).toBe(3);
    const same = [w(5, 'Google Chrome', 'Signup form', 1), w(6, 'Google Chrome', 'Signup form', 2)];
    expect(pickWindow(same, { words: 'go back to the signup form', current: 1, recent: 'Signup form', recentDesktop: 2 })?.id).toBe(6);
    expect(pickWindow(same, { words: 'go back to the signup form', current: 1, recent: 'Signup form' })?.id).toBe(5);
  });
});
