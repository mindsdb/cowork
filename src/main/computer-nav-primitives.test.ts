/*
 * The primitives under the owner's 04:35 call (2026-12-23, made-up names): a press said as done when nothing changed,
 * a go-to that picked an untitled window and then said "already in front", and a scroll that went to the sidebar.
 */
import { describe, expect, it, vi } from 'vitest';
import { createComputerNav, mainPanePoint, pointedAt, pointerFirst, pressChange, pressChanged, pressStateOf, scrollSized, SCROLL_PAGE, voiceStepsOn, type HelperItem, type NavDeps } from './computer-nav';
import type { RuntimeAction } from './voice-runtime';
import { isStandardWindow, pickWindow, type HelperAnyWindow } from './computer-screen';
import type { ComputerOps } from './computer-bridge';
import { directV2 } from '../../tests/voice-computer/lib/direct-v2';

type Cmd = { op: string; n?: number; x?: number; y?: number };

/** A helper whose window shows `state.title`; `opens(cmd)` says whether a command opens the target. */
function world(app: string, items: HelperItem[], opens: (cmd: Cmd) => boolean, extra: Partial<NavDeps> = {}) {
  const state = { title: 'northwind-alerts - Example Co - Slack', clicks: [] as Cmd[] };
  let seq = 0;
  const ops = {
    healthz: vi.fn(),
    observe: vi.fn(async () => { seq += 1; return { ok: true, frame: { seq }, elements: { table_id: `t${seq}`, app, items: items.map((i) => ({ ...i, path: state.title })) }, stopped: null, frames_held: null }; }),
    act: vi.fn(async (body: { commands: Cmd[] }) => {
      for (const c of body.commands) { state.clicks.push(c); if (opens(c)) state.title = 'acme-stats - Example Co - Slack'; }
      return { ok: true, results: body.commands.map(() => ({ ok: true })) };
    }),
    windows: vi.fn(async () => ({ frontmost: { app, pid: 5, own: false }, pointer: null, windows: [{ pid: 5, app, title: state.title, own: false, x: 0, y: 25, width: 1200, height: 800 }] })),
    confirm: vi.fn(), overlay: vi.fn(), stop: vi.fn(),
  };
  const deps: NavDeps = {
    supported: () => true,
    computer: () => ({ ops: ops as unknown as ComputerOps, permissions: () => ({ accessibility: true, screen: true }), dismissConfirm: vi.fn() }),
    openPrivacy: vi.fn(), downscale: vi.fn(), pane: () => null, record: null, appName: 'MindsHub Cowork', dryRun: false,
    now: () => Date.now(), pressVerifyMs: 300, v2: directV2((body) => ops.act(body as { commands: Cmd[] })), ...extra,
  };
  return { nav: createComputerNav(deps), ops, state };
}

const ROWS: HelperItem[] = [
  { n: 1, role: 'row', name: 'northwind-alerts', x: 120, y: 200, w: 200, h: 24 },
  { n: 2, role: 'row', name: 'acme-stats', x: 120, y: 230, w: 200, h: 24 },
  { n: 3, role: 'button', name: 'Manage my sidebar', x: 120, y: 500, w: 200, h: 24 },
];

describe('one verified press (the 04:35 call: "Pressed acme-stats" when nothing changed)', () => {
  it('a press that changes nothing is clicked once with the pointer at its middle, then said as done only once the window changed', async () => {
    // A native app (not Chromium): the Accessibility press first; it takes the press and does nothing, the pointer opens it.
    const { nav, ops, state } = world('Notes Lab', ROWS, (c) => c.op === 'click' && c.x === 120 && c.y === 230);
    await nav.planGiven('Notes Lab');
    const out = await nav.runActions([{ id: 'p', lane: 'fg', kind: 'element.press', target: { element_id: 2 } }], 'g');
    expect(state.clicks).toEqual([{ op: 'el_press', n: 2 }, { op: 'click', x: 120, y: 230, button: 'left', count: 1 }]);
    expect(out.results).toEqual([{ id: 'p', status: 'done', verified: true, via: 'pointer' }]);
    expect(ops.act).toHaveBeenCalledTimes(2);
  });

  it('nothing changed after the press and the pointer: failed, said as nothing changed, never "Pressed"', async () => {
    const { nav, state } = world('Notes Lab', ROWS, () => false);
    await nav.planGiven('Notes Lab');
    const out = await nav.runActions([{ id: 'p', lane: 'fg', kind: 'element.press', target: { element_id: 2 } }], 'g');
    expect(out.results).toEqual([{ id: 'p', status: 'failed', error: 'Nothing on screen changed after pressing acme-stats.', verified: false, via: 'pointer', code: 'unchanged' }]);
    expect(state.clicks.map((c) => c.op)).toEqual(['el_press', 'click']);
  });

  it("a Chromium or Electron app's row goes to the helper as el_press (its hit-tested click), once, and is never clicked again at the read's point", async () => {
    // The owner's 05:24 call: a click at the row's point from the read opened nothing; the helper's el_press reads the
    // row again, hit-tests it, scrolls it into view if need be, then clicks it.
    const { nav, state } = world('Slack', ROWS, (c) => c.op === 'el_press');
    await nav.planGiven('Slack');
    const out = await nav.runActions([{ id: 'p', lane: 'fg', kind: 'element.press', target: { element_id: 2 } }], 'g');
    expect(state.clicks).toEqual([{ op: 'el_press', n: 2 }]);
    expect(out.results).toEqual([{ id: 'p', status: 'done', verified: true, via: 'pointer' }]);
    expect(pointerFirst('Slack', 'row')).toBe(true);
    expect(pointerFirst('Google Chrome', 'link')).toBe(true);
    expect(pointerFirst('Slack', 'button')).toBe(false);
    expect(pointerFirst('Notes Lab', 'row')).toBe(false);
  });

  it("the owner's simple-mode call: a Slack row the pointer only highlighted, while its unread badge moved, is failed as unchanged", async () => {
    const rows = ROWS.map((i) => ({ ...i }));
    const w = world('Slack', rows, (c) => {
      if (c.op === 'el_press') { rows[1].focused = true; rows[1].value = '1'; w.state.title = 'northwind-alerts - Example Co - 6 new items - Slack'; }
      return false;
    });
    w.state.title = 'northwind-alerts - Example Co - 5 new items - Slack';
    await w.nav.planGiven('Slack');
    const out = await w.nav.runActions([{ id: 'p', lane: 'fg', kind: 'element.press', target: { element_id: 2 } }], 'g');
    expect(w.state.clicks.map((c) => c.op)).toEqual(['el_press']);
    expect(out.results).toMatchObject([{ id: 'p', status: 'failed', code: 'unchanged', verified: false, via: 'pointer' }]);
  });

  it("the log says how the press landed: the helper's route and whether it scrolled the row into view", async () => {
    const rows: string[] = [];
    const w = world('Slack', ROWS, (c) => c.op === 'el_press', { callLog: async (_f: string, line: string) => { rows.push(line); } });
    const base = w.ops.act.getMockImplementation()!;
    w.ops.act.mockImplementation(async (body: { commands: Cmd[] }) => {
      const out = await base(body);
      return { ...out, results: out.results.map(() => ({ ok: true, via: 'hid-events', scrolled: true })) };
    });
    await w.nav.planGiven('Slack');
    await w.nav.runActions([{ id: 'p', lane: 'fg', kind: 'element.press', target: { element_id: 2 } }], 'g');
    await vi.waitFor(() => expect(rows.some((l) => l.includes('press_verified'))).toBe(true));
    expect(JSON.parse(rows.find((l) => l.includes('press_verified'))!)).toMatchObject({ route: 'hid-events', scrolled: true, verified: true, why: 'title' });
  });

  it('a control that sends is never pressed a second time, even when nothing seemed to change', async () => {
    const send: HelperItem[] = [{ n: 1, role: 'button', name: 'Archive all', x: 300, y: 300, w: 80, h: 24 }, { n: 2, role: 'button', name: 'Send', x: 400, y: 300, w: 60, h: 24 }];
    const { nav, state } = world('Notes Lab', send, () => false, { askBefore: () => ({ send: false, delete: false, buy: false }) as never });
    await nav.planGiven('Notes Lab');
    const out = await nav.runActions([{ id: 's', lane: 'fg', kind: 'element.press', target: { element_id: 2 } }], 'g');
    expect(state.clicks.map((c) => c.op)).toEqual(['el_press']);
    expect(out.results).toMatchObject([{ id: 's', status: 'failed', code: 'unchanged' }]);
  });

  it('never a second press on a toggle or a verb with consequences, nor after the helper said its press landed', async () => {
    // The review of #2127: a re-click double-presses Star, Like, Mute, Mark read, Follow, and repeats Approve, Merge, Run.
    const items: HelperItem[] = [
      { n: 1, role: 'button', name: 'Star', x: 100, y: 100, w: 40, h: 24 },
      { n: 2, role: 'button', name: 'Mark as read', x: 150, y: 100, w: 40, h: 24 },
      { n: 3, role: 'button', name: 'Approve', x: 200, y: 100, w: 40, h: 24 },
      { n: 4, role: 'button', name: 'Merge pull request', x: 250, y: 100, w: 40, h: 24 },
      { n: 5, role: 'button', name: 'Run workflow', x: 300, y: 100, w: 40, h: 24 },
      { n: 6, role: 'checkbox', name: 'Notifications', x: 350, y: 100, w: 40, h: 24 },
      { n: 7, role: 'button', name: 'Bold', value: '0', x: 400, y: 100, w: 40, h: 24 },
      { n: 8, role: 'button', name: 'Archive', x: 450, y: 100, w: 40, h: 24 },
    ];
    for (const item of items) {
      const { nav, state } = world('Notes Lab', items, () => false, { askBefore: () => ({ send: false, delete: false, buy: false }) as never });
      await nav.planGiven('Notes Lab');
      const out = await nav.runActions([{ id: 's', lane: 'fg', kind: 'element.press', target: { element_id: item.n } }], 'g');
      expect(state.clicks.map((c) => c.op), item.name ?? '').toEqual(['el_press']);
      expect(out.results).toMatchObject([{ id: 's', status: 'failed', code: 'unchanged' }]);
    }
    // A plain button the helper reported pressed (its route): no second click either.
    const w = world('Notes Lab', ROWS, () => false);
    const base = w.ops.act.getMockImplementation()!;
    w.ops.act.mockImplementation(async (body: { commands: Cmd[] }) => ({ ...(await base(body)), results: body.commands.map(() => ({ ok: true, via: 'ax-press' })) }));
    await w.nav.planGiven('Notes Lab');
    await w.nav.runActions([{ id: 's', lane: 'fg', kind: 'element.press', target: { element_id: 3 } }], 'g');
    expect(w.state.clicks.map((c) => c.op)).toEqual(['el_press']);
  });

  it('the app checks presses only with a step-by-step voice flag', () => {
    expect(voiceStepsOn({})).toBe(false);
    expect(voiceStepsOn({ COWORK_VOICE_COMPUTER_API: '1' })).toBe(false);
    expect(voiceStepsOn({ COWORK_VOICE_LOOP: '1' })).toBe(true);
    expect(voiceStepsOn({ COWORK_VOICE_STEP_MODE: 'true' })).toBe(true);
  });

  it('off unless the app sets pressVerifyMs, and never for a step in the middle of a batch', async () => {
    const off = world('Notes Lab', ROWS, () => false, { pressVerifyMs: 0 });
    await off.nav.planGiven('Notes Lab');
    expect((await off.nav.runActions([{ id: 'p', lane: 'fg', kind: 'element.press', target: { element_id: 2 } }], 'g')).results).toEqual([{ id: 'p', status: 'done' }]);
    const mid = world('Notes Lab', ROWS, () => false);
    await mid.nav.planGiven('Notes Lab');
    const out = await mid.nav.runActions([{ id: 'p', lane: 'fg', kind: 'element.press', target: { element_id: 1 } }, { id: 'k', lane: 'fg', kind: 'key.press', args: { combo: 'down' } }], 'g');
    expect((out.results as unknown[])[0]).toEqual({ id: 'p', status: 'done' });
  });

  it('what a press can change: the title, the app, the focus, a value, a menu or dialog, rows that came or went', () => {
    const t = { role: 'row', name: 'acme-stats' };
    const base = pressStateOf(ROWS, t, { app: 'Slack', title: 'a' });
    expect(pressChanged(base, pressStateOf(ROWS, t, { app: 'Slack', title: 'a' }))).toBe(false);
    expect(pressChanged(base, pressStateOf(ROWS, t, { app: 'Slack', title: 'b' }))).toBe(true);
    expect(pressChanged(base, pressStateOf(ROWS, t, { app: 'Notes Lab', title: 'a' }))).toBe(true);
    expect(pressChanged(base, pressStateOf(ROWS.map((i) => (i.n === 3 ? { ...i, focused: true } : i)), t, { app: 'Slack', title: 'a' }))).toBe(true);
    expect(pressChanged(base, pressStateOf(ROWS.map((i) => (i.n === 2 ? { ...i, value: '1' } : i)), t, { app: 'Slack', title: 'a' }))).toBe(true);
    expect(pressChanged(base, pressStateOf([...ROWS, { n: 9, role: 'menuitem', name: 'Mute', layer: 'menu', x: 1, y: 1 }], t, { app: 'Slack', title: 'a' }))).toBe(true);
    expect(pressChanged(base, pressStateOf([...ROWS, { n: 9, role: 'row', name: 'x', x: 1, y: 1 }, { n: 10, role: 'row', name: 'y', x: 1, y: 1 }], t, { app: 'Slack', title: 'a' }))).toBe(true);
  });

  it('the owner\'s simple-mode call: a Slack row pressed by the pointer that only highlighted, or a badge that moved, is no change', () => {
    const t = { role: 'row', name: 'acme-stats' };
    const front = (title: string) => ({ app: 'Slack', title });
    const base = pressStateOf(ROWS, t, front('northwind-alerts (Channel) - Northwind - 5 new items - Slack'));
    const self = ROWS.map((i) => (i.n === 2 ? { ...i, focused: true, value: '1' } : i));
    // Its own focus never counts; for a navigation row by the pointer, its value (highlight) doesn't either.
    expect(pressChange(base, pressStateOf(ROWS.map((i) => (i.n === 2 ? { ...i, focused: true } : i)), t, front('northwind-alerts (Channel) - Northwind - 5 new items - Slack')))).toBe('');
    expect(pressChange(base, pressStateOf(self, t, front('northwind-alerts (Channel) - Northwind - 5 new items - Slack')), { opens: true })).toBe('');
    expect(pressChange(base, pressStateOf([...ROWS, { n: 9, role: 'statictext', name: 'tip', layer: 'tooltip', x: 1, y: 1 }], t, front('northwind-alerts (Channel) - Northwind - 5 new items - Slack')), { opens: true })).toBe('');
    // The unread badge moving is the same window.
    expect(pressChange(base, pressStateOf(ROWS, t, front('northwind-alerts (Channel) - Northwind - 6 new items - Slack')), { opens: true })).toBe('');
    // The channel opened: its title changed.
    expect(pressChange(base, pressStateOf(self, t, front('acme-stats (Channel) - Northwind - 5 new items - Slack')), { opens: true })).toBe('title');
    // Elsewhere the focus moving to something else still counts.
    expect(pressChange(base, pressStateOf(ROWS.map((i) => (i.n === 3 ? { ...i, focused: true } : i)), t, front('northwind-alerts (Channel) - Northwind - 5 new items - Slack')))).toBe('focus');
  });
});

describe('the window a go-to picks (the 04:35 call: an untitled Chrome window, three times, 5 s each)', () => {
  const win = (id: number, title: string, extra: Partial<HelperAnyWindow> = {}): HelperAnyWindow => ({ id, pid: 7, app: 'Google Chrome', title, own: false, on_screen: false, desktop: 3, x: 0, y: 0, width: 1200, height: 800, ...extra });
  it('only a window of a window\'s size, titled unless on screen, when the app has one; else what there is', () => {
    expect(pickWindow([win(266650, ''), win(2, 'Inbox - Mail')])?.id).toBe(2);
    expect(pickWindow([win(3, 'Picture in picture', { width: 120, height: 80 }), win(2, 'Inbox - Mail')])?.id).toBe(2);
    expect(pickWindow([win(266650, '')])?.id).toBe(266650);
    // An untitled window parked off every display is a helper window, though "on screen"; on a display it is real.
    const displays = [{ id: 1, x: 0, y: 0, width: 1512, height: 982 }];
    expect(pickWindow([win(266650, '', { on_screen: true, x: -4000, y: -4000 }), win(2, 'Q3 budget', { on_screen: true })], { displays })?.id).toBe(2);
    expect(pickWindow([win(266650, '', { on_screen: true }), win(2, 'Q3 budget', { on_screen: true })], { displays })?.id).toBe(266650);
    // macOS keeps an edge of a window moved off every display showing: still parked.
    expect(pickWindow([win(266650, '', { on_screen: true, x: -460, y: 38, width: 500, height: 300 }), win(2, 'Q3 budget', { on_screen: true })], { displays })?.id).toBe(2);
    expect(isStandardWindow(win(1, 'Docs', { width: undefined, height: undefined }))).toBe(true);
    expect(isStandardWindow(win(1, '  '))).toBe(false);
    // The untitled window the person is looking at is a real one.
    expect(isStandardWindow(win(1, '', { on_screen: true }))).toBe(true);
  });

  it('a go-to that failed is never "already in front", even with the app activated', async () => {
    const everywhere = [
      { id: 266650, pid: 7, app: 'Google Chrome', title: '', own: false, on_screen: false, desktop: 2, x: 0, y: 0, width: 1200, height: 800 },
      { id: 2, pid: 7, app: 'Google Chrome', title: 'Inbox - Mail', own: false, on_screen: false, desktop: 2, x: 0, y: 0, width: 1200, height: 800 },
      { id: 33, pid: 9, app: 'Slack', title: 'acme-stats - Example Co - Slack', own: false, on_screen: true, desktop: 1, x: 0, y: 0, width: 1200, height: 800 },
    ];
    let activated = false;
    const desktop = vi.fn(async () => { activated = true; return { ok: false, reason: 'window_not_focused', path: ['a:activate', 'c:raise'], from: 1, to: 2, ms: 1400 }; });
    const ops = {
      healthz: vi.fn(), observe: vi.fn(), act: vi.fn(), confirm: vi.fn(), overlay: vi.fn(), stop: vi.fn(), desktop,
      // After the activation macOS shows Chrome's menu bar and one of its windows on screen: it reads as in front.
      windows: vi.fn(async () => ({
        frontmost: activated ? { app: 'Google Chrome', pid: 7, own: false } : { app: 'Slack', pid: 9, own: false }, pointer: null,
        windows: activated ? [{ pid: 7, app: 'Google Chrome', title: '', own: false, x: 0, y: 0, width: 1200, height: 800 }] : [{ pid: 9, app: 'Slack', title: everywhere[2].title, own: false, x: 0, y: 0, width: 1200, height: 800 }],
        desktops: { current: 1, list: [{ id: 1, number: 1, display: 0, index: 1 }, { id: 2, number: 2, display: 0, index: 2 }] },
        everywhere: everywhere.map((w) => ({ ...w, on_screen: activated ? w.app === 'Google Chrome' : w.on_screen })),
      })),
    };
    const deps: NavDeps = {
      supported: () => true,
      computer: () => ({ ops: ops as unknown as ComputerOps, permissions: () => ({ accessibility: true, screen: true }), dismissConfirm: vi.fn() }),
      openPrivacy: vi.fn(), downscale: vi.fn(), pane: () => null, record: null, appName: 'MindsHub Cowork', dryRun: false, now: () => Date.now(),
      v2: directV2((body) => (ops as unknown as ComputerOps).act(body)),
      apps: { list: async () => [{ name: 'Google Chrome', path: '/Applications/Google Chrome.app', bundle: 'com.google.Chrome' }, { name: 'Slack', path: '/Applications/Slack.app', bundle: 'com.tinyspeck.slackmacgap' }] },
    };
    const out = await createComputerNav(deps).bringToFront('Google Chrome', { settleMs: 20, pollMs: 1 });
    expect(desktop).toHaveBeenCalledWith(expect.objectContaining({ op: 'window', id: 2, title: 'Inbox - Mail' }));
    expect(out).toEqual({ error: "I went to Desktop 2, but I couldn't bring Google Chrome's window to the front.", not_front: true });
  });
});

describe("a scroll's pane (the 04:35 call: \"scroll up a little\" scrolled the sidebar)", () => {
  const sidebar: HelperItem[] = ['Threads', 'DMs', 'northwind-alerts', 'acme-stats', 'design', 'general'].map((name, i) => ({ n: i + 1, role: 'row', name, x: 110, y: 150 + i * 30, w: 200, h: 24 }));
  const messages: HelperItem[] = [1, 2, 3, 4].map((i) => ({ n: 10 + i, role: 'statictext', name: `message ${i}`, x: 700, y: 200 + i * 100, w: 600, h: 40 }));
  it('with no pane named, the main content right of the sidebar, never the sidebar', () => {
    const point = mainPanePoint([...sidebar, ...messages])!;
    expect(point.x).toBeGreaterThan(210);
    expect(point).toEqual({ x: 700, y: 450 });
    const items = new Map([...sidebar, ...messages].map((i) => [i.n, i]));
    expect(pointedAt({ id: 's', lane: 'fg', kind: 'pointer.scroll', args: { direction: 'up' } }, { items }, null).target).toEqual({ point: { x: 700, y: 450 } });
  });
  it('a window that is one list (no sidebar beside content) is scrolled in its middle', () => {
    expect(mainPanePoint(sidebar)).toEqual({ x: 110, y: 225 });
    expect(mainPanePoint([])).toBeNull();
  });
});

describe('a scroll sized from its pane (the owner: "you scrolled in the right place but too far")', () => {
  const items: HelperItem[] = [
    { n: 1, role: 'scrollarea', name: '', x: 600, y: 400, w: 800, h: 500 },
    { n: 2, role: 'scrollarea', name: '', x: 600, y: 400, w: 400, h: 200 },
    { n: 3, role: 'row', name: 'Line', x: 600, y: 400, w: 380, h: 20 },
  ];
  const scroll = (args: Record<string, unknown>) => ({ id: 's', lane: 'fg', kind: 'pointer.scroll', args }) as RuntimeAction;
  it('a page is 80% of the smallest pane under the point, so its last lines stay on screen; a bit is a third of it', () => {
    expect(scrollSized(scroll({ direction: 'down', amount: 1 }), items, { x: 600, y: 400 }).args).toMatchObject({ dy: Math.round(SCROLL_PAGE * 200), dx: 0 });
    expect(scrollSized(scroll({ direction: 'up', amount: 0.42 }), items, { x: 600, y: 400 }).args).toMatchObject({ dy: -Math.round(0.42 * SCROLL_PAGE * 200) });
    // Outside the small pane: the big one.
    expect(scrollSized(scroll({ direction: 'down', amount: 1 }), items, { x: 300, y: 250 }).args).toMatchObject({ dy: Math.round(SCROLL_PAGE * 500) });
  });
  it('no pane under the point, or a step already in pixels: as it was', () => {
    expect(scrollSized(scroll({ direction: 'down', amount: 1 }), items, { x: 5, y: 5 }).args).toEqual({ direction: 'down', amount: 1 });
    expect(scrollSized(scroll({ direction: 'down', dy: 120 }), items, { x: 600, y: 400 }).args).toEqual({ direction: 'down', dy: 120 });
  });
});

describe("the window as the person sees it, for the simple decider (the owner's simple-mode call)", () => {
  it('the app\'s window alone, at most 1024, only with Screen Recording already on; never a prompt for it', async () => {
    const w = world('Slack', ROWS, () => false);
    w.ops.observe.mockImplementationOnce(async () => ({ ok: true, frame: { seq: 1, jpeg_b64: 'QUJD', width: 1024, height: 600 }, elements: null, stopped: null, frames_held: null }) as never);
    expect(await w.nav.windowShot('Slack')).toEqual({ image: 'QUJD', width: 1024, height: 600 });
    expect(w.ops.observe).toHaveBeenLastCalledWith(expect.objectContaining({ window: true, elements: false, max_edge: 1024, target_app: 'Slack' }));
    const off = world('Slack', ROWS, () => false, { computer: () => ({ ops: off.ops as unknown as ComputerOps, permissions: () => ({ accessibility: true, screen: false }), dismissConfirm: vi.fn() }) });
    expect((await off.nav.windowShot('Slack')).image).toBeUndefined();
    expect(off.ops.observe).not.toHaveBeenCalled();
  });
});
