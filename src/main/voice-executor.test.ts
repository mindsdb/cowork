// The executor's evals are E1 and E3 (tests/voice-computer); these are its unit checks.
import { describe, expect, it, vi } from 'vitest';
import { actionFits, chunked, createExecutor, elementOf, executorCapabilities, helperCommands, HELPER_KINDS, PAGE_TICKS, quickSwitcherKeys, safePointsFor, SCROLL_PX_PER_LINE, TYPE_CHUNK } from './voice-executor';
import { MAIN_KINDS, mainKind, type MainKindNav } from './voice-main-kinds';
import type { RuntimeAction } from './voice-runtime';
import type { WorldSnapshot } from './voice-world';

const world = (over: Partial<WorldSnapshot> = {}): WorldSnapshot => ({
  v: 1, read_at: { attention: 0, windows: 0, elements: 0 },
  front: { app: 'Google Chrome', pid: 710, own: false, window_id: 11, window_title: 'Signup form' },
  focused: null, under_pointer: null, pointer: null, space: 3, clipboard_count: 1, desktops: [], current_desktop: 1,
  windows: [{ id: 11, app: 'Google Chrome', pid: 710, title: 'Signup form', desktop: 1, on_screen: true, minimized: false, own: false, cowork_widget: false, bounds: { x: 0, y: 0, w: 800, h: 600 } }],
  elements: { table_id: 't1', window_id: 11, items: [{ n: 4, role: 'button', name: 'Send', enabled: true }, { n: 2, role: 'textfield', name: 'Email' }, { n: 6, role: 'button', name: 'OK' }, { n: 7, role: 'button', name: 'OK' }] },
  ...over,
});
const act = (kind: string, over: Partial<RuntimeAction> = {}): RuntimeAction => ({ id: 'a', lane: 'fg', kind, ...over });

describe('actionFits', () => {
  const press = act('element.press', { target: { label: 'Send' } });
  it('passes an unchanged world and one where only a value changed', () => {
    expect(actionFits(press, world(), world())).toBeNull();
    expect(actionFits(press, null, world())).toBeNull();
  });
  it('catches each kind of change', () => {
    const p = world();
    const items = p.elements!.items;
    expect(actionFits(press, p, world({ space: 7 }))).toMatch(/desktop/);
    expect(actionFits(press, p, world({ elements: { ...p.elements!, table_id: 't2' } }))).toMatch(/read again/);
    expect(actionFits(press, p, world({ elements: { ...p.elements!, items: items.filter((i) => i.n !== 4) } }))).toMatch(/gone/);
    expect(actionFits(press, p, world({ elements: { ...p.elements!, items: [{ n: 4, role: 'button', name: 'Delete' }] } }))).toMatch(/Delete/);
    expect(actionFits(press, p, world({ elements: { ...p.elements!, items: [{ n: 4, role: 'button', name: 'Send', enabled: false }] } }))).toMatch(/disabled/);
    expect(actionFits(press, p, world({ elements: { ...p.elements!, items: [{ n: 4, role: 'button', name: 'Send', dialog: 'Leave site?' }] } }))).toMatch(/dialog/);
    expect(actionFits(press, p, world({ front: { ...p.front!, app: 'Terminal', window_id: 12 } }))).toMatch(/Terminal/);
    expect(actionFits(press, p, world({ front: { ...p.front!, window_id: 99 } }))).toMatch(/another window/);
    expect(actionFits(press, p, world({ front: { ...p.front!, window_title: 'News' } }))).toMatch(/something else/);
    // The owner's simple-mode call: Slack's unread badge moved while the step waited; the same page still shows.
    const slack = world({ front: { ...p.front!, window_title: 'acmehub (Channel) - Northwind - 5 new items - Slack' } });
    expect(actionFits(press, slack, world({ front: { ...p.front!, window_title: 'acmehub (Channel) - Northwind - 6 new items - Slack' } }))).toBeNull();
    expect(actionFits(press, slack, world({ front: { ...p.front!, window_title: 'dana-example (DM) - Northwind - 6 new items - Slack' } }))).toMatch(/something else/);
    expect(actionFits(press, p, world({ windows: [{ ...p.windows[0], id: 50 }] }))).toMatch(/closed/);
    expect(actionFits(act('key.press', { target: { app: 'TextEdit' } }), p, p)).toMatch(/not TextEdit/);
    // Main's kinds bring their app up themselves.
    expect(actionFits(act('window.move', { target: { app: 'TextEdit' } }), p, p)).toBeNull();
  });
  it('a key press goes to the window by id whatever its title says; a terminal title is never its content', () => {
    // The owner's call: Return in Terminal failed as stale_target, the program in it rewrote the window title.
    const term = world({ front: { app: 'Terminal', pid: 662, own: false, window_id: 11, window_title: 'demo — ⠋ thinking — 80×24' } });
    const spun = world({ front: { ...term.front!, window_title: 'demo — ⠙ working — 80×24' } });
    const ret = act('helper.commands', { args: { commands: [{ op: 'press', keys: ['return'] }] }, target: { window_id: 11 } });
    expect(actionFits(ret, term, spun)).toBeNull();
    expect(actionFits(act('key.press', { args: { combo: 'return' }, target: { window_id: 11 } }), world(), world({ front: { ...world().front!, window_title: 'News' } }))).toBeNull();
    // A terminal's element steps too; another window or app still stops it.
    expect(actionFits(act('helper.commands', { args: { commands: [{ op: 'el_press', n: 4 }] }, target: { window_id: 11 } }), term, spun)).toBeNull();
    expect(actionFits(ret, term, world({ front: { ...term.front!, window_id: 99 } }))).toMatch(/another window/);
    // An element step elsewhere still reads a new page as changed.
    expect(actionFits(act('helper.commands', { args: { commands: [{ op: 'el_press', n: 4 }] }, target: { window_id: 11 } }), world(), world({ front: { ...world().front!, window_title: 'News' } }))).toMatch(/something else/);
  });
  it("between its own commands, only the person's changes count", () => {
    const p = world();
    expect(actionFits(press, p, world({ front: { ...p.front!, window_title: 'Signup form — Edited' } }), { started: true })).toBeNull();
    expect(actionFits(press, p, world({ front: { ...p.front!, window_id: 99 } }), { started: true })).toBeNull();
    expect(actionFits(press, p, world({ front: { ...p.front!, app: 'Terminal' } }), { started: true })).toMatch(/Terminal/);
    expect(actionFits(press, p, world({ space: 7 }), { started: true })).toMatch(/desktop/);
  });
  it('a background step ignores what is in front', () => {
    expect(actionFits({ ...press, lane: 'bg' }, world(), world({ space: 7, front: { ...world().front!, window_id: 99 } }))).toBeNull();
  });
});

describe('helperCommands', () => {
  it('maps catalog kinds to valid helper commands', () => {
    expect(helperCommands(act('pointer.click', { target: { point: { x: 3, y: 4 } }, args: { button: 'right', count: 9 } }))).toEqual([{ op: 'click', x: 3, y: 4, button: 'right', count: 3 }]);
    expect(helperCommands(act('pointer.click', { target: { element_id: 2 } }))).toEqual([{ op: 'el_press', n: 2 }]);
    expect(helperCommands(act('pointer.click', { target: { element_id: 2 }, args: { count: 2 } }))).toBeNull();
    expect(helperCommands(act('pointer.drag', { args: { from: { x: 1, y: 2 }, to: { x: 3, y: 4 } } }))).toEqual([{ op: 'drag', x1: 1, y1: 2, x2: 3, y2: 4 }]);
    // The amount is pages (draft.10's gather loop pages with 1); none is a nudge.
    // The helper's pixels, positive down: a page is PAGE_TICKS wheel lines of 40 px (it scrolled one line up before).
    expect(helperCommands(act('pointer.scroll', { args: { direction: 'down', amount: 1 } }))).toEqual([{ op: 'scroll', x: 0, y: 0, dx: 0, dy: PAGE_TICKS * SCROLL_PX_PER_LINE }]);
    expect(helperCommands(act('pointer.scroll', { args: { direction: 'up' } }))).toEqual([{ op: 'scroll', x: 0, y: 0, dx: 0, dy: -3 * SCROLL_PX_PER_LINE }]);
    expect(helperCommands(act('pointer.scroll', { args: { direction: 'up', amount: 500 } }))?.[0]).toMatchObject({ dy: -600 * SCROLL_PX_PER_LINE });
    expect(helperCommands(act('pointer.scroll', { args: { direction: 'right', amount: 1 } }))?.[0]).toMatchObject({ dx: PAGE_TICKS * SCROLL_PX_PER_LINE, dy: 0 });
    expect(helperCommands(act('key.press', { args: { combo: 'cmd+a' } }), { win: true })).toEqual([{ op: 'press', keys: ['ctrl', 'a'] }]);
    expect(helperCommands(act('key.shortcut', { args: { name: 'nope' } }))).toBeNull();
    expect(helperCommands(act('element.set', { args: { text: 'x' } }), { n: 3 })).toEqual([{ op: 'el_focus', n: 3 }, { op: 'press', keys: ['cmd', 'a'] }, { op: 'el_type', n: 3, text: 'x' }]);
    expect(helperCommands(act('element.clear'), { n: 3 })?.at(-1)).toEqual({ op: 'press', keys: ['delete'] });
    expect(helperCommands(act('app.open', { target: { app: 'TextEdit' } }))).toEqual([{ op: 'open', target: 'TextEdit' }]);
    expect(helperCommands(act('app.open', { args: { name: 'Ledger Lab' } }))).toEqual([{ op: 'open', target: 'Ledger Lab' }]);
    expect(helperCommands(act('app.quit'), { win: true })).toBeNull();
    expect(helperCommands(act('window.move'))).toBeNull();
  });
  it('finds an element by its label only when one control has it', () => {
    expect(elementOf(act('element.press', { target: { label: 'send' } }), world())).toBe(4);
    expect(elementOf(act('element.press', { target: { label: 'OK' } }), world())).toBeNull();
    expect(elementOf(act('element.press', { target: { label: 'Send', role: 'textfield' } }), world())).toBeNull();
  });
  it('types in chunks and says how each kind stops', () => {
    const text = 'x'.repeat(TYPE_CHUNK * 2 + 1);
    const parts = chunked([{ op: 'el_type', n: 2, text }]);
    expect(parts.map((p) => p.op)).toEqual(['el_type', 'type', 'type']);
    expect(parts.map((p) => String(p.text)).join('')).toBe(text);
    expect(safePointsFor(act('key.type'))).toBe('chunks');
    expect(safePointsFor(act('pointer.drag'))).toBe('release');
    expect(safePointsFor(act('key.press'))).toBe('none');
    expect(safePointsFor(act('key.press', { safe_points: 'any' }))).toBe('any');
  });
});

describe('createExecutor', () => {
  const ctx = { now: 0, world_v: 1, stopping: false };
  const flush = () => new Promise((r) => { setTimeout(r, 0); });

  it('sends one command a step, checked against the world first, and fails when the world changed', async () => {
    let now = world();
    const act$ = vi.fn(async () => ({ results: [{ ok: true }] }));
    const run = createExecutor({ act: act$, world: () => now, plannedWorld: () => world() })(act('element.type', { target: { label: 'Email' }, args: { text: 'a@example.com' } }));
    expect(run.step(ctx)).toMatchObject({ progress: 0 });
    await flush();
    expect(act$).toHaveBeenLastCalledWith({ table_id: 't1', commands: [{ op: 'el_focus', n: 2 }] }, expect.objectContaining({ kind: 'element.type' }));
    now = world({ space: 9 });
    expect(run.step(ctx)).toEqual({ failed: 'another desktop is in front' });
    expect(act$).toHaveBeenCalledTimes(1);
  });

  it('finishes, stops sending when asked to stop, and reports a helper error', async () => {
    const ok = createExecutor({ act: async () => ({ results: [{ ok: true }] }), world: () => world(), plannedWorld: () => world() })(act('key.press', { args: { combo: 'return' } }));
    ok.step(ctx);
    await flush();
    expect(ok.step(ctx)).toEqual({ done: true });
    const stopping = createExecutor({ act: vi.fn(), world: () => world(), plannedWorld: () => world() })(act('key.type', { args: { text: 'hi' } }));
    expect(stopping.step({ ...ctx, stopping: true })).toEqual({ progress: 0 });
    const bad = createExecutor({ act: async () => ({ results: [{ ok: false, error: 'not_front' }] }), world: () => world(), plannedWorld: () => world() })(act('key.press', { args: { combo: 'return' } }));
    bad.step(ctx);
    await flush();
    expect(bad.step(ctx)).toEqual({ failed: 'not_front' });
  });

  it("runs main's kinds through main, and says what it can't do", async () => {
    const main = vi.fn(async () => ({ ok: true }));
    const run = createExecutor({ act: vi.fn(), world: () => world(), plannedWorld: () => world(), main })(act('desktop.switch', { args: { n: 2 } }));
    await run.prepare?.();
    expect(run.step(ctx)).toEqual({ done: true });
    const none = createExecutor({ act: vi.fn(), world: () => world(), plannedWorld: () => world() })(act('window.move'));
    expect(none.step(ctx)).toEqual({ failed: "I can't do window.move yet" });
  });
  it("runs a browser tab's own steps by its keys, a PC's back and forward included", () => {
    const tab = (kind: string, win = false) => helperCommands({ id: 'a', lane: 'fg', kind }, { win });
    expect(tab('tab.new')).toEqual([{ op: 'press', keys: ['cmd', 't'] }]);
    expect(tab('tab.close', true)).toEqual([{ op: 'press', keys: ['ctrl', 'w'] }]);
    expect(tab('tab.back')).toEqual([{ op: 'press', keys: ['cmd', '['] }]);
    expect(tab('tab.back', true)).toEqual([{ op: 'press', keys: ['alt', 'left'] }]);
    expect(tab('tab.forward', true)).toEqual([{ op: 'press', keys: ['alt', 'right'] }]);
    expect(tab('tab.reopen', true)).toEqual([{ op: 'press', keys: ['ctrl', 'shift', 't'] }]);
    expect(helperCommands({ id: 'a', lane: 'fg', kind: 'key.shortcut', args: { name: 'back' } }, { win: true })).toEqual([{ op: 'press', keys: ['alt', 'left'] }]);
  });
});

// ENG-5836, the owner's 18:33 call: the planner sent key.shortcut quick_switcher and the executor had no such key.
describe('capabilities (draft.11)', () => {
  it("quick_switcher is the app's own go-to box, and nothing for an app without one", () => {
    expect(helperCommands({ id: 'q', lane: 'fg', kind: 'key.shortcut', args: { name: 'quick_switcher' }, target: { app: 'Slack' } })).toEqual([{ op: 'press', keys: ['cmd', 'k'] }]);
    expect(helperCommands({ id: 'q', lane: 'fg', kind: 'key.shortcut', args: { name: 'quick_switcher' }, target: { app: 'Microsoft Teams' } })).toEqual([{ op: 'press', keys: ['cmd', 'g'] }]);
    expect(helperCommands({ id: 'q', lane: 'fg', kind: 'key.shortcut', args: { name: 'quick_switcher' }, target: { app: 'Google Chrome' } }, { win: true })).toEqual([{ op: 'press', keys: ['ctrl', 'l'] }]);
    expect(helperCommands({ id: 'q', lane: 'fg', kind: 'key.shortcut', args: { name: 'quick_switcher' }, target: { app: 'TextEdit' } })).toBeNull();
    expect(helperCommands({ id: 'q', lane: 'fg', kind: 'key.shortcut', args: { name: 'quick_switcher' } })).toBeNull();
    expect(quickSwitcherKeys('Discord')).toEqual(['cmd', 'k']);
  });
  it('lists every kind the executor really runs, and every key name', () => {
    const caps = executorCapabilities(MAIN_KINDS);
    const okFn = () => vi.fn(async () => ({ ok: true }));
    const nav = { bringToFront: okFn(), goToWindow: okFn(), windowStep: okFn(), carryWindow: okFn(), menuPath: okFn(), tabTo: okFn(), tabs: okFn(), selectOption: okFn(), desktop: okFn(), focusBack: okFn(), clipboard: okFn(), observe: okFn(), screen: okFn(), look: okFn(), system: { volume: okFn(), screenshot: okFn() } } as unknown as MainKindNav;
    for (const kind of MAIN_KINDS) expect(mainKind(nav, { id: 'a', lane: 'fg', kind, target: { element_id: 1, app: 'X' }, args: { path: ['A'], n: 1 } }), kind).not.toBeNull();
    for (const kind of HELPER_KINDS) expect(caps.kinds).toContain(kind);
    for (const name of caps.keys) expect(helperCommands({ id: 'k', lane: 'fg', kind: 'key.shortcut', args: { name }, target: { app: 'Slack' } }), name).not.toBeNull();
    expect(executorCapabilities(MAIN_KINDS, { win: true }).kinds).not.toContain('app.hide');
  });
});

