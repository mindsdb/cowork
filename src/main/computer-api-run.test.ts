import { describe, expect, it, vi } from 'vitest';
import { buildMap, RefTable, type RawNode, type RawSession, type RawWindowRead } from '../shared/computer-map';
import { createComputerApi, matchItem, type ApiNav } from './computer-api-run';
import { CHANNEL, chatRead, LIST } from '../../tests/helpers/chat-read';

/* A scripted computer (made-up apps and names): two desktops, a chat app in front with a sidebar of channels, a
   message list, a tab group and a sheet that can open; a notes app with a window on desktop 2. The fake nav moves
   the world as main's primitives would; the map is built from it each read, with one RefTable as main keeps. */
function world() {
  const w = {
    front: 41, desktop: 1, desktops: [{ id: 101, number: 1 }, { id: 102, number: 2 }],
    chatTitle: 'general – Northwind', channel: 'general', tab: 'Messages', sheet: false, top: 0, hidden: false,
    notes: { desktop: 2, minimized: false, frame: [100, 100, 800, 600] as [number, number, number, number] },
    // A row's middle only highlights it; the text inside opens it (the owner's 11:08 call).
    selected: 'general',
  };
  const session = (): RawSession => ({
    frontmost: w.front === 41 ? { app: 'Chat Example', bundle: 'com.example.chat', pid: 41 } : { app: 'Notes Example', bundle: 'com.example.notes', pid: 42 },
    running: [{ app: 'Chat Example', bundle: 'com.example.chat', pid: 41 }, { app: 'Notes Example', bundle: 'com.example.notes', pid: 42, hidden: w.hidden }],
    desktops: { current: w.desktop, list: w.desktops.map((d, i) => ({ id: d.id, number: d.number, display: 1, index: i + 1 })) },
    everywhere: [
      { id: 501, pid: 41, app: 'Chat Example', title: w.chatTitle, on_screen: w.desktop === 1, desktop: 1, x: 0, y: 25, width: 1400, height: 900 },
      { id: 502, pid: 42, app: 'Notes Example', title: 'Groceries', on_screen: w.desktop === w.notes.desktop && !w.notes.minimized, desktop: w.notes.minimized ? null : w.notes.desktop, x: w.notes.frame[0], y: w.notes.frame[1], width: w.notes.frame[2], height: w.notes.frame[3] },
    ],
  });
  const chat = (): RawWindowRead => {
    const n: RawNode[] = [];
    const add = (p: number, k: string, node: Omit<RawNode, 'k' | 'p'>) => { n.push({ k: [...(p >= 0 ? n[p]!.k : []), k], p, ...node }); return n.length - 1; };
    const win = add(-1, 'window', { role: 'AXWindow', title: w.chatTitle, frame: [0, 25, 1400, 900] });
    const side = add(win, 'scrollarea', { role: 'AXScrollArea', frame: [0, 75, 260, 850], scroll_v: w.top ? 0.5 : 0 });
    const list = add(side, 'outline:channels', { role: 'AXOutline', label: 'Channels', frame: [0, 75, 260, 850] });
    ['general', 'acmehub_daily_stats', 'example-co', 'dana-example', 'release', 'design'].slice(w.top).forEach((c, i) => {
      const row = add(list, `row#${i + w.top}`, { role: 'AXRow', frame: [0, 90 + i * 30, 260, 28], selected: w.selected === c, actions: ['AXPress'] });
      add(row, 'statictext', { role: 'AXStaticText', value: c, frame: [20, 92 + i * 30, 120, 20] });
    });
    const tabs = add(win, 'tabgroup', { role: 'AXTabGroup', frame: [270, 80, 300, 30] });
    for (const t of ['Messages', 'Files']) add(tabs, `radiobutton:${t.toLowerCase()}`, { role: 'AXRadioButton', title: t, value: w.tab === t ? '1' : '0', frame: [t === 'Messages' ? 270 : 370, 80, 100, 30] });
    add(win, 'textarea:message', { role: 'AXTextArea', label: 'Message', value: '', frame: [270, 840, 1100, 60] });
    if (w.sheet) {
      const sheet = add(win, 'sheet:leave channel?', { role: 'AXSheet', title: 'Leave channel?', frame: [500, 300, 400, 200] });
      add(sheet, 'button:cancel', { role: 'AXButton', title: 'Cancel', frame: [600, 450, 80, 30], actions: ['AXPress'] });
      add(sheet, 'button:leave', { role: 'AXButton', title: 'Leave', frame: [700, 450, 80, 30], actions: ['AXPress'] });
    }
    return { nodes: n, window_title: w.chatTitle, menus: [{ path: ['View', 'Show Sidebar'], enabled: true }, { path: ['File', 'New Message'], enabled: true, shortcut: 'cmd+n' }] };
  };
  const refs = new RefTable();
  const displays = [{ id: 1, x: 0, y: 0, width_pt: 1512, height_pt: 982, main: true }];
  const read = () => buildMap({ session: session(), displays, window: w.front === 41 ? chat() : { nodes: [{ k: ['window'], p: -1, role: 'AXWindow', title: 'Groceries', frame: [100, 100, 800, 600] }], window_title: 'Groceries', menus: [] }, refs, today: '2026-12-23' });
  // main's own read (plan_given): the same elements, numbered, display-local points (the display is at 0,0).
  const items = () => {
    const m = read();
    return (m.window?.elements ?? []).map((e, i) => ({ n: i + 1, role: e.role === 'radio' ? 'radiobutton' : e.role, label: e.label, ...(e.frame ? { x: e.frame[0] + e.frame[2] / 2, y: e.frame[1] + e.frame[3] / 2, w: e.frame[2], h: e.frame[3] } : {}) }))
      .concat((m.window?.structure ?? []).filter((s) => s.kind === 'tab').map((s, i) => ({ n: 100 + i, role: 'radiobutton', label: s.label, x: s.frame![0] + s.frame![2] / 2, y: s.frame![1] + s.frame![3] / 2, w: s.frame![2], h: s.frame![3] })));
  };
  const sent: Array<Record<string, unknown>> = [];
  const ok = { results: [{ id: 'l1', status: 'done' }] };
  const nav: ApiNav = {
    readMap: vi.fn(async () => read()),
    keyOf: (ref) => refs.keyOf(ref),
    lastSession: () => session(),
    bringToFront: vi.fn(async (name: string) => { if (/notes/i.test(name)) { w.front = 42; return { app: { name: 'Notes Example', bundle: '' } }; } return { error: `I couldn't find an app called ${name} on this computer.` }; }),
    goToWindow: vi.fn(async (name: string) => { if (/notes/i.test(name)) { w.front = 42; w.desktop = w.notes.desktop; w.notes.minimized = false; } return { went: true }; }),
    windowStep: vi.fn(async (_name: string, _words: string, step: { op: string; x?: number; y?: number }) => {
      if (step.op === 'minimize') w.notes.minimized = true;
      if (step.op === 'restore') w.notes.minimized = false;
      if (step.op === 'move') w.notes.frame = [step.x!, step.y!, w.notes.frame[2], w.notes.frame[3]];
      return { ok: true };
    }),
    carryWindow: vi.fn(async (_n: string, _w: string, to: number) => { w.notes.desktop = to; return { ok: true }; }),
    makeDesktop: vi.fn(async () => { w.desktops.push({ id: 103, number: 3 }); return { ok: true, space: 103 }; }),
    removeDesktop: vi.fn(async (space?: number) => { w.desktops = w.desktops.filter((d) => d.id !== space); return { ok: true }; }),
    desktop: vi.fn(async ({ space }: { space?: number }) => { w.desktop = w.desktops.find((d) => d.id === space)!.number; return { ok: true }; }),
    menuPath: vi.fn(async (_name: string, path: string[]) => { if (path.join('>') === 'Notes Example>Hide Notes Example') w.hidden = true; if (path[0] === 'File') w.sheet = true; return { ok: true, path }; }),
    selectOption: vi.fn(async () => ({ ok: true })),
    planGiven: vi.fn(async () => ({ given: { stage: { table_id: 't1', elements: items() } } })),
    runActions: vi.fn(async (actions) => {
      for (const a of actions as Array<Record<string, any>>) {
        sent.push(a);
        const item = items().find((i) => i.n === a.target?.element_id);
        if (a.kind === 'element.press' && item?.role === 'radiobutton') w.tab = item.label;
        if (a.kind === 'element.press' && item?.role === 'row') w.selected = item.label;
        if (a.kind === 'element.press' && item?.role === 'statictext') { w.selected = item.label; w.channel = item.label; w.chatTitle = `${item.label} – Northwind`; }
        if (a.kind === 'element.press' && /cancel|leave/i.test(item?.label ?? '')) w.sheet = false;
        if (a.kind === 'key.press' && a.args.combo === 'escape') w.sheet = false;
        if (a.kind === 'pointer.scroll' && a.target.point.x < 260) w.top = a.args.direction === 'down' ? 2 : 0;
      }
      return ok;
    }),
    clipboard: vi.fn(async () => ({ ok: true })),
    sleep: async () => {},
    os: 'mac',
  };
  return { w, nav, read, sent, refs };
}

describe('computer-api.1 GO-TO over the map', () => {
  it('app.open: to the front through bringToFront; an unknown app is said as not run', async () => {
    const { nav } = world();
    const api = createComputerApi(nav);
    expect(await api.run({ tool: 'app.open', args: { app: 'Notes Example' } })).toMatchObject({ ok: true, verified: true, line: 'Notes Example is in front.', changes: { front_app: ['Chat Example', 'Notes Example'] } });
    expect(await api.run({ tool: 'app.open', args: { app: 'Nope Example' } })).toMatchObject({ ok: false, verified: false, line: "That didn't run: I couldn't find an app called Nope Example on this computer.." });
  });

  it('app.hide by menu; app.quit is asked first, and runs only when confirmed', async () => {
    const { nav, read } = world();
    const api = createComputerApi(nav);
    const notes = read().apps[1]!.ref;
    expect(await api.run({ tool: 'app.hide', args: { app: notes } })).toMatchObject({ ok: true, verified: true, line: 'Notes Example is hidden.' });
    const asked = await api.run({ tool: 'app.quit', args: { app: notes } });
    expect(asked).toMatchObject({ ok: false, ask: 'Quit Notes Example? Unsaved work there may be lost. Say yes to go ahead.' });
    expect(nav.menuPath).toHaveBeenCalledTimes(1);
    await api.run({ tool: 'app.quit', args: { app: notes } }, { confirmed: true });
    expect(nav.menuPath).toHaveBeenLastCalledWith('Notes Example', ['Notes Example', 'Quit Notes Example']);
  });

  it('desktops: create, switch, remove (asked), each verified by the map', async () => {
    const { nav, read } = world();
    const api = createComputerApi(nav);
    expect(await api.run({ tool: 'desktop.create' })).toMatchObject({ verified: true, changes: { desktops: [2, 3] } });
    const third = read().displays[0]!.desktops[2]!.id;
    expect(await api.run({ tool: 'desktop.switch', args: { desktop: third } })).toMatchObject({ verified: true, line: 'Now on desktop 3.' });
    expect(nav.desktop).toHaveBeenCalledWith({ space: 103 });
    expect((await api.run({ tool: 'desktop.remove', args: { desktop: third } })).ask).toMatch(/^Remove that desktop\?/);
    expect(await api.run({ tool: 'desktop.remove', args: { desktop: third } }, { confirmed: true })).toMatchObject({ verified: true, line: 'That desktop is gone.' });
    expect(nav.removeDesktop).toHaveBeenCalledWith(103);
  });

  it('windows: focus across desktops, minimize and restore, move, move to another desktop', async () => {
    const { nav, read } = world();
    const api = createComputerApi(nav);
    const notes = read().apps[1]!.windows[0]!.ref;
    expect(await api.run({ tool: 'window.focus', args: { window: notes } })).toMatchObject({ verified: true, line: 'Groceries is in front.' });
    expect(nav.goToWindow).toHaveBeenCalledWith('Notes Example', 'Groceries', { raise: true });
    expect(await api.run({ tool: 'window.minimize', args: { window: notes } })).toMatchObject({ verified: true, changes: { minimized: notes } });
    expect(await api.run({ tool: 'window.restore', args: { window: notes } })).toMatchObject({ verified: true, line: 'Restored.' });
    expect(await api.run({ tool: 'window.move', args: { window: notes, x: 10, y: 40 } })).toMatchObject({ verified: true, line: 'The window is at 10, 40, 800, 600.' });
    const first = read().displays[0]!.desktops[0]!.id;
    expect(await api.run({ tool: 'window.move_to_desktop', args: { window: notes, desktop: first } })).toMatchObject({ verified: true, line: 'Moved to desktop 1.' });
    expect(nav.carryWindow).toHaveBeenCalledWith('Notes Example', 'Groceries', 1);
  });

  it('tab.select presses the tab by main\'s item and checks it is the one shown', async () => {
    const { nav, read, sent } = world();
    const api = createComputerApi(nav);
    const files = read().window!.structure.find((s) => s.kind === 'tab' && s.label === 'Files')!.ref;
    expect(await api.run({ tool: 'tab.select', args: { tab: files } })).toMatchObject({ verified: true, line: 'The Files tab is showing.', changes: { selected: { ref: files, label: 'Files' } } });
    expect(sent[0]).toMatchObject({ kind: 'element.press', target: { element_id: 101, table_id: 't1', label: 'Files' } });
  });

  it('section.open: the row\'s middle only highlights it, so the text inside is pressed; verified by the title', async () => {
    const { nav, read, sent } = world();
    const api = createComputerApi(nav);
    const row = read().window!.elements.find((e) => e.role === 'row' && e.label === 'acmehub_daily_stats')!.ref;
    const r = await api.run({ tool: 'section.open', args: { section: row } });
    expect(r).toMatchObject({ ok: true, verified: true, line: 'Now in acmehub_daily_stats – Northwind.', changes: { title: ['general – Northwind', 'acmehub_daily_stats – Northwind'] } });
    expect(sent.map((a) => (a.target as { label?: string }).label)).toEqual(['acmehub_daily_stats']);
  });

  it('section.open never claims an open when only the row lit up', async () => {
    const { nav, read } = world();
    // This app's text inside the row opens nothing either.
    (nav.runActions as ReturnType<typeof vi.fn>).mockImplementation(async () => ({ results: [{ id: 'l1', status: 'done' }] }));
    const api = createComputerApi(nav);
    const row = read().window!.elements.find((e) => e.role === 'row' && e.label === 'example-co')!.ref;
    expect(await api.run({ tool: 'section.open', args: { section: row } })).toMatchObject({ ok: true, verified: false, line: "I selected example-co, but it didn't open: the window still shows general – Northwind." });
    expect(nav.runActions).toHaveBeenCalledTimes(2);
  });

  it("the owner's simple-mode call: a press or click on a Chromium app's navigation row opens it as section.open, checked by the title", async () => {
    for (const tool of ['press', 'click']) {
      const { nav, read, sent } = world();
      const api = createComputerApi({ ...nav, opensBySection: (app, role) => app === 'Chat Example' && role === 'row' });
      const row = read().window!.elements.find((e) => e.role === 'row' && e.label === 'acmehub_daily_stats')!.ref;
      const r = await api.run({ tool, args: { element: row } });
      expect(r).toMatchObject({ ok: true, verified: true, line: 'Now in acmehub_daily_stats – Northwind.' });
      // The text inside, the one that opens it, first.
      expect(sent.map((a) => a.kind)).toEqual(['element.press']);
    }
  });

  it('a press on a row that only highlighted it, while its unread badge moved, is never said as done', async () => {
    const { w, nav, read } = world();
    w.chatTitle = 'general – Northwind – 5 new items';
    const api = createComputerApi(nav);
    const base = nav.runActions;
    nav.runActions = vi.fn(async (actions, goal) => { w.chatTitle = 'general – Northwind – 6 new items'; return base(actions, goal); });
    const row = read().window!.elements.find((e) => e.role === 'row' && e.label === 'acmehub_daily_stats')!.ref;
    expect(await api.run({ tool: 'press', args: { element: row } })).toMatchObject({ ok: true, verified: false });
  });

  it('menu.select by ref; dialog.dismiss with a safe button, Escape without one, and a risky button asked first', async () => {
    const { nav, read } = world();
    const api = createComputerApi(nav);
    const menu = read().window!.menus.find((m) => m.path[0] === 'File')!.ref;
    expect(await api.run({ tool: 'menu.select', args: { menu } })).toMatchObject({ verified: true, changes: { dialog_opened: 'Leave channel?' } });
    expect(nav.menuPath).toHaveBeenLastCalledWith('Chat Example', ['File', 'New Message']);
    let m = read();
    const dialog = m.window!.structure.find((s) => s.kind === 'dialog')!.ref;
    const leave = m.window!.elements.find((e) => e.label === 'Leave')!.ref;
    expect((await api.run({ tool: 'dialog.dismiss', args: { dialog, button: leave } })).ask).toBe('Leave in Chat Example? Say yes to go ahead.');
    expect(await api.run({ tool: 'dialog.dismiss', args: { dialog } })).toMatchObject({ verified: true, line: 'The dialog closed.' });
    await api.run({ tool: 'menu.select', args: { path: ['File', 'New Message'] } });
    m = read();
    const cancel = m.window!.elements.find((e) => e.label === 'Cancel')!.ref;
    expect(await api.run({ tool: 'dialog.dismiss', args: { dialog: m.window!.structure.find((s) => s.kind === 'dialog')!.ref, button: cancel } })).toMatchObject({ verified: true });
  });

  it('scroll in the sidebar, verified by what it shows; pane.focus by Accessibility, never a click', async () => {
    const { nav, read, sent } = world();
    const api = createComputerApi(nav);
    const side = read().window!.structure.find((s) => s.name === 'sidebar')!.ref;
    expect(await api.run({ tool: 'scroll', args: { area: side, direction: 'down', amount: 'page' } })).toMatchObject({ verified: true, line: 'Now showing "example-co" to "design".' });
    expect(sent[0]).toMatchObject({ kind: 'pointer.scroll', target: { point: { x: 130, y: 500 } }, args: { direction: 'down', amount: 1 } });
    await api.run({ tool: 'pane.focus', args: { pane: side } });
    expect(sent.at(-1)).toMatchObject({ kind: 'element.focus' });
  });

  it('browser steps are keys; a ref not on screen and a missing argument are said, nothing run', async () => {
    const { nav, sent } = world();
    const api = createComputerApi(nav);
    await api.run({ tool: 'browser.go', args: { url: 'example.org' } });
    expect(sent.map((a) => (a.args as { combo?: string; text?: string }).combo ?? (a.args as { text?: string }).text)).toEqual(['cmd+l', 'example.org', 'return']);
    expect(await api.run({ tool: 'window.focus', args: { window: 'W99' } })).toMatchObject({ ok: false, line: 'No window W99 on screen now.' });
    expect(await api.run({ tool: 'scroll', args: { direction: 'down' } })).toMatchObject({ ok: false, line: 'scroll needs area.' });
    expect(await api.run({ tool: 'teleport' })).toMatchObject({ ok: false, line: "There's no tool teleport." });
  });

  it('main holding a press for a yes comes back as the question', async () => {
    const { nav, read } = world();
    (nav.runActions as ReturnType<typeof vi.fn>).mockImplementation(async () => ({ ask: 'Send "hi" to #general?' }));
    const api = createComputerApi(nav);
    const files = read().window!.structure.find((s) => s.kind === 'tab' && s.label === 'Files')!.ref;
    expect(await api.run({ tool: 'tab.select', args: { tab: files } })).toMatchObject({ ok: false, ask: 'Send "hi" to #general?' });
  });
});

describe('matching a map element to main\'s read', () => {
  it('by label and kind nearest its middle, else what sits at its middle', () => {
    const { read } = world();
    const m = read();
    const items = [{ n: 1, role: 'button', label: 'Send', x: 100, y: 100 }, { n: 2, role: 'button', label: 'Send', x: 500, y: 500 }, { n: 3, role: 'image', label: '', x: 20, y: 20 }];
    expect(matchItem(m, { label: 'Send', role: 'button', frame: [480, 490, 40, 20] }, items)?.n).toBe(2);
    expect(matchItem(m, { label: '', role: 'button', frame: [10, 10, 20, 20] }, items)?.n).toBe(3);
    expect(matchItem(m, { label: 'Nope', role: 'button', frame: [900, 900, 10, 10] }, items)).toBe(null);
  });
});

/* A made-up form in front (an event editor): a title field, a checkbox, a pop-up, a slider, a Send button, and a
   list to drag onto. main's read numbers the same elements; runActions changes them as the app would. */
function form() {
  const f = { gone: false, all: false, title: 'Lunch on Fri', allDay: '0', repeat: 'Never', volume: '3', dragged: false, focused: '', clip: '', level: 30, muted: false };
  const refs = new RefTable();
  const els = (): Array<Omit<RawNode, 'k' | 'p'> & { key: string }> => [
    ...(f.gone ? [] : [{ key: 'textfield:title', role: 'AXTextField', title: 'Title', value: f.title, focused: f.focused === 'title', frame: [100, 100, 300, 24] as [number, number, number, number], settable: ['AXValue'] }]),
    { key: 'checkbox:all day', role: 'AXCheckBox', title: 'All day', value: f.allDay, frame: [100, 140, 80, 20], actions: ['AXPress'] },
    { key: 'popupbutton:repeat', role: 'AXPopUpButton', title: 'Repeat', value: f.repeat, frame: [100, 180, 120, 24], actions: ['AXPress', 'AXShowMenu'] },
    { key: 'slider:alert volume', role: 'AXSlider', title: 'Alert volume', value: f.volume, frame: [100, 220, 200, 20], settable: ['AXValue'], actions: ['AXIncrement', 'AXDecrement'] },
    { key: 'button:send', role: 'AXButton', title: 'Send', frame: [500, 400, 60, 30], actions: ['AXPress'] },
    { key: 'row:groceries', role: 'AXRow', title: f.dragged ? 'Groceries (1)' : 'Groceries', frame: [600, 100, 200, 24] },
    { key: 'link:agenda', role: 'AXLink', title: 'Agenda', url: 'https://example.org/agenda', frame: [600, 140, 80, 20], actions: ['AXPress'] },
    { key: 'button:reply', role: 'AXButton', title: 'Reply', frame: [700, 400, 60, 30], actions: ['AXPress'] },
  ];
  const read = () => buildMap({
    session: { frontmost: { app: 'Calendar Example', pid: 5 }, running: [{ app: 'Calendar Example', pid: 5 }], desktops: { current: 1, list: [{ id: 1, number: 1, display: 1, index: 1 }] }, everywhere: [{ id: 3, pid: 5, app: 'Calendar Example', title: 'New Event', on_screen: true, desktop: 1, x: 0, y: 0, width: 900, height: 600 }] },
    displays: [{ id: 1, x: 0, y: 0, width_pt: 1512, height_pt: 982, main: true }],
    window: { nodes: [{ k: ['w'], p: -1, role: 'AXWindow', title: 'New Event', frame: [0, 0, 900, 600] }, { k: ['w', 'webarea'], p: 0, role: 'AXWebArea', url: 'https://example.org/event/7', frame: [0, 0, 900, 600] }, ...els().map(({ key, ...e }) => ({ k: ['w', key], p: 0, ...e }))], window_title: 'New Event', menus: [] },
    refs, today: '2026-12-23',
  });
  const items = () => (read().window?.elements ?? []).map((e, i) => ({ n: i + 1, role: e.role === 'popup' ? 'popupbutton' : e.role, label: e.label, x: e.frame![0] + e.frame![2] / 2, y: e.frame![1] + e.frame![3] / 2 }));
  const sent: Array<Record<string, any>> = [];
  const nameOf = (n: number) => items().find((i) => i.n === n)?.label;
  const nav = {
    readMap: vi.fn(async () => read()), keyOf: (ref: string) => refs.keyOf(ref), lastSession: () => null,
    bringToFront: vi.fn(), goToWindow: vi.fn(), windowStep: vi.fn(), carryWindow: vi.fn(), makeDesktop: vi.fn(), removeDesktop: vi.fn(), desktop: vi.fn(), menuPath: vi.fn(),
    selectOption: vi.fn(async (n: number, option: string) => { if (nameOf(n) === 'Repeat') f.repeat = option; return { ok: true }; }),
    planGiven: vi.fn(async () => ({ given: { stage: { table_id: 't9', elements: items() } } })),
    runActions: vi.fn(async (actions: Array<Record<string, any>>) => {
      for (const a of actions) {
        sent.push(a);
        const name = nameOf(a.target?.element_id);
        if (a.kind === 'element.focus' && name === 'Title') f.focused = 'title';
        if (a.kind === 'element.type' && name === 'Title') f.title = a.args.text;
        if (a.kind === 'element.clear' && name === 'Title') f.title = '';
        // Keys as a field takes them: select-all, then typing replaces the selection.
        if (a.kind === 'element.focus') f.all = false;
        if (a.kind === 'key.press' && a.args?.combo === 'cmd+a' && f.focused === 'title') f.all = true;
        if (a.kind === 'key.type' && f.focused === 'title') { f.title = f.all ? a.args.text : f.title + a.args.text; f.all = false; }
        if (a.kind === 'element.press' && name === 'All day') f.allDay = f.allDay === '1' ? '0' : '1';
        if (a.kind === 'element.set' && name === 'Alert volume') f.volume = a.args.text;
        if (a.kind === 'pointer.drag') f.dragged = true;
      }
      return { results: actions.map((a) => ({ id: a.id, status: 'done' })) };
    }),
    sleep: async () => {},
    // The clipboard and the volume, as main's (never logged).
    clipboard: vi.fn(async (input: { op: string; text?: string }) => { if (input.op === 'write') { f.clip = input.text ?? ''; return { ok: true }; } return { text: f.clip }; }),
    system: {
      volume: vi.fn(async (ask: { level?: number; step?: string; mute?: boolean }) => {
        if (typeof ask.mute === 'boolean') f.muted = ask.mute; else { f.level = typeof ask.level === 'number' ? ask.level : f.level + (ask.step === 'up' ? 10 : -10); f.muted = false; }
        return { ok: true, system: { volume: f.level, muted: f.muted } };
      }),
      screenshot: vi.fn(async () => ({ ok: true, system: { saved: 'Screenshot 2026-12-23 at 12.00.00.png', folder: '/x' } })),
    },
    os: 'mac' as const,
  } as unknown as ApiNav;
  const ref = (label: string) => read().window!.elements.find((e) => e.label === label || e.label.startsWith(label))!.ref;
  return { f, nav, read, sent, ref };
}

describe('computer-api.1 DO in the window', () => {
  it('replace leaves exactly the text; type adds only the text; clear empties', async () => {
    const { nav, ref, sent } = form();
    const api = createComputerApi(nav);
    expect(await api.run({ tool: 'replace', args: { element: ref('Title'), text: 'Lunch' } })).toMatchObject({ verified: true, line: 'Title says "Lunch".' });
    // Focused, all selected, typed over by keys (as the current path does).
    expect(sent.slice(-3)).toMatchObject([{ kind: 'element.focus', target: { element_id: 1, table_id: 't9' } }, { kind: 'key.press', args: { combo: 'cmd+a' } }, { kind: 'key.type', args: { text: 'Lunch' } }]);
    expect(await api.run({ tool: 'type', args: { element: ref('Title'), text: ' with Dana' } })).toMatchObject({ verified: true, line: 'Title says "Lunch with Dana".' });
    expect(sent.slice(-2).map((a) => a.kind)).toEqual(['element.focus', 'key.type']);
    expect(await api.run({ tool: 'clear', args: { element: ref('Title') } })).toMatchObject({ verified: true, line: 'Title is empty.' });
  });

  it('quick (the voice loop, the owner: the question came seconds after the typing): type is back once the keys went in, unchecked', async () => {
    const { nav, ref } = form();
    const api = createComputerApi(nav);
    const reads = vi.mocked(nav.readMap).mock.calls.length;
    expect(await api.run({ tool: 'type', args: { element: ref('Title'), text: 'Lunch' } }, { quick: true })).toMatchObject({ ok: true, verified: false, pending: true });
    // One read before (the guard's), none after: the loop reads the field back itself.
    expect(vi.mocked(nav.readMap).mock.calls.length - reads).toBe(1);
    // Only typing is quick: a press is checked as ever.
    expect(await api.run({ tool: 'clear', args: { element: ref('Title') } }, { quick: true })).toMatchObject({ verified: true });
  });

  it("the text typed counts as a draft only while its field is on screen (a long-gone compose makes no Reply ask)", async () => {
    const { nav, ref, f } = form();
    const api = createComputerApi(nav);
    await api.run({ tool: 'replace', args: { element: ref('Title'), text: 'on my way' } });
    f.gone = true;
    expect(await api.run({ tool: 'click', args: { element: ref('Reply') } })).not.toHaveProperty('ask');
  });

  it('type with no field named and nothing focused types nothing (keys would land on the page)', async () => {
    const { nav, sent } = form();
    const before = sent.length;
    expect(await createComputerApi(nav).run({ tool: 'type', args: { text: 'hello' } })).toMatchObject({ ok: false, line: "That didn't run: nothing has the keyboard focus, so say which field." });
    expect(sent.length).toBe(before);
  });

  it('toggle a checkbox, choose a pop-up option, set a slider: each checked by its value', async () => {
    const { nav, ref } = form();
    const api = createComputerApi(nav);
    expect(await api.run({ tool: 'toggle', args: { element: ref('All day') } })).toMatchObject({ verified: true, line: 'All day is on.' });
    expect(await api.run({ tool: 'choose', args: { element: ref('Repeat'), option: 'Every Week' } })).toMatchObject({ verified: true, line: 'Repeat is set to Every Week.' });
    expect(nav.selectOption).toHaveBeenCalledWith(3, 'Every Week');
    expect(await api.run({ tool: 'set_value', args: { element: ref('Alert volume'), value: '7' } })).toMatchObject({ verified: true, line: 'Alert volume is set to 7.' });
  });

  it('Send is asked first and pressed only once confirmed; copy, paste and keys go as keys, never logged text', async () => {
    const { nav, ref, sent } = form();
    const api = createComputerApi(nav);
    expect((await api.run({ tool: 'click', args: { element: ref('Send') } })).ask).toBe('Send in Calendar Example? Say yes to go ahead.');
    expect(sent).toEqual([]);
    await api.run({ tool: 'click', args: { element: ref('Send') } }, { confirmed: true });
    expect(sent.at(-1)).toMatchObject({ kind: 'element.press', target: { element_id: 5, label: 'Send' } });
    await api.run({ tool: 'copy' });
    expect(sent.at(-1)).toMatchObject({ kind: 'key.press', args: { combo: 'cmd+c' } });
    await api.run({ tool: 'paste' });
    expect(sent.at(-1)).toMatchObject({ kind: 'key.press', args: { combo: 'cmd+v' } });
    await api.run({ tool: 'key', args: { keys: 'Cmd+K' } });
    expect(sent.at(-1)).toMatchObject({ kind: 'key.press', args: { combo: 'cmd+k' } });
  });

  it('double and right clicks go by pointer at the middle; drag from middle to middle', async () => {
    const { nav, ref, sent } = form();
    const api = createComputerApi(nav);
    await api.run({ tool: 'click', args: { element: ref('Groceries'), how: 'right' } });
    expect(sent.at(-1)).toMatchObject({ kind: 'pointer.click', target: { point: { x: 700, y: 112 } }, args: { button: 'right' } });
    expect(await api.run({ tool: 'drag', args: { element: ref('Title'), to: ref('Groceries') } })).toMatchObject({ verified: true, line: 'Dragged.' });
    expect(sent.at(-1)).toMatchObject({ kind: 'pointer.drag', args: { from: { x: 250, y: 112 }, to: { x: 700, y: 112 } } });
  });

  it('a press that changes nothing is said so', async () => {
    const { nav, read } = form();
    const api = createComputerApi(nav);
    const row = read().window!.elements.find((e) => e.role === 'row')!.ref;
    expect(await api.run({ tool: 'press', args: { element: row } })).toMatchObject({ ok: true, verified: false, line: "I pressed Groceries, but I can't see the result yet." });
  });
});

describe('computer-api.1 additions: copy with a target, system steps, drags and resizes by words', () => {
  it("copy puts an element's text (a link's address) on the clipboard, read back; copy_link the link or the page's address", async () => {
    const { f, nav, ref } = form();
    const api = createComputerApi(nav);
    expect(await api.run({ tool: 'copy', args: { element: ref('Title') } })).toMatchObject({ ok: true, verified: true, line: 'Copied Title text.' });
    expect(f.clip).toBe('Lunch on Fri');
    expect(await api.run({ tool: 'copy', args: { element: ref('Agenda') } })).toMatchObject({ verified: true, line: 'Copied the link of Agenda.' });
    expect(f.clip).toBe('https://example.org/agenda');
    expect(await api.run({ tool: 'copy_link' })).toMatchObject({ verified: true, line: "Copied the page's address." });
    expect(f.clip).toBe('https://example.org/event/7');
    expect(await api.run({ tool: 'copy_link', args: { element: ref('Send') } })).toMatchObject({ ok: false, error: 'Send has no link I can read.' });
  });

  it('the volume: exactly one of level, step or mute, said from its read-back', async () => {
    const { nav } = form();
    const api = createComputerApi(nav);
    expect(await api.run({ tool: 'system.volume', args: { level: 40 } })).toMatchObject({ ok: true, verified: true, line: 'The volume is at 40.' });
    expect(await api.run({ tool: 'system.volume', args: { step: 'up' } })).toMatchObject({ line: 'The volume is at 50.' });
    expect(await api.run({ tool: 'system.volume', args: { mute: true } })).toMatchObject({ verified: true, line: 'The sound is muted.' });
    expect(await api.run({ tool: 'system.volume', args: { level: 40, mute: true } })).toMatchObject({ ok: false, error: 'system.volume takes exactly one of level, step or mute.' });
    expect(await api.run({ tool: 'system.volume', args: { level: 140 } })).toMatchObject({ ok: false, error: 'system.volume: level is 0 to 100.' });
  });

  it('a screenshot to a file is saved and named; what this build lacks answers "unsupported"', async () => {
    const { nav } = form();
    const api = createComputerApi(nav);
    expect(await api.run({ tool: 'system.screenshot', args: { to: 'file' } })).toMatchObject({ ok: true, verified: true, line: 'Saved the screenshot as Screenshot 2026-12-23 at 12.00.00.png.' });
    for (const call of [{ tool: 'system.screenshot', args: { to: 'clipboard' } }, { tool: 'system.do_not_disturb', args: { on: true } }, { tool: 'notification.dismiss', args: { all: true } }]) {
      expect(await api.run(call)).toMatchObject({ ok: false, verified: false, error: 'unsupported' });
    }
    const bare = createComputerApi({ ...nav, system: undefined });
    expect(await bare.run({ tool: 'system.volume', args: { step: 'down' } })).toMatchObject({ error: 'unsupported', line: "I can't do system.volume here yet." });
  });

  it('a drag with no target goes a way by a share of its pane (bit 5%, some 15%, lot 30%); one with neither is refused', async () => {
    const { nav, ref, sent } = form();
    const api = createComputerApi(nav);
    // The pane: the 900 x 600 window the field sits in.
    await api.run({ tool: 'drag', args: { element: ref('Title'), direction: 'right', amount: 'some' } });
    expect(sent.at(-1)).toMatchObject({ kind: 'pointer.drag', args: { from: { x: 250, y: 112 }, to: { x: 385, y: 112 } } });
    await api.run({ tool: 'drag', args: { element: ref('Title'), direction: 'left', amount: 'bit' } });
    expect(sent.at(-1)).toMatchObject({ args: { to: { x: 205, y: 112 } } });
    await api.run({ tool: 'drag', args: { element: ref('Title'), direction: 'right', amount: 'lot' } });
    expect(sent.at(-1)).toMatchObject({ args: { to: { x: 520, y: 112 } } });
    await api.run({ tool: 'drag', args: { element: ref('Title'), direction: 'down', amount: 'lot' } });
    expect(sent.at(-1)).toMatchObject({ args: { to: { x: 250, y: 292 } } });
    // No amount said: some.
    await api.run({ tool: 'drag', args: { element: ref('Title'), direction: 'right' } });
    expect(sent.at(-1)).toMatchObject({ args: { to: { x: 385, y: 112 } } });
    expect(await api.run({ tool: 'drag', args: { element: ref('Title') } })).toMatchObject({ ok: false, error: 'drag needs to, or a direction.' });
  });

  it("a window resized by words: its own size, larger or smaller by a share", async () => {
    const { nav, read } = world();
    const api = createComputerApi(nav);
    const notes = read().apps.flatMap((a) => a.windows).find((x) => x.title === 'Groceries')!.ref;
    await api.run({ tool: 'window.resize', args: { window: notes, by: { direction: 'larger', amount: 'some' } } });
    expect(nav.windowStep).toHaveBeenLastCalledWith('Notes Example', 'Groceries', { op: 'resize', width: 1000, height: 750 });
    expect(await api.run({ tool: 'window.resize', args: { window: notes } })).toMatchObject({ ok: false, error: 'window.resize needs w and h, or by.' });
    expect(await api.run({ tool: 'window.resize', args: { window: notes, by: { direction: 'wider', amount: 'some' } } })).toMatchObject({ ok: false });
  });

  it('a step the screen shows a moment later (a minimize animating) is read again before it is said unverified', async () => {
    const { nav, read, w } = world();
    let lag = 0;
    const real = nav.readMap;
    // The first read after the step still shows the window: the old map, as the window server gives it mid-animation.
    let old: Awaited<ReturnType<typeof real>> = read();
    nav.readMap = vi.fn(async () => { if (lag > 0) { lag -= 1; return old; } old = await real(); return old; });
    (nav.windowStep as ReturnType<typeof vi.fn>).mockImplementationOnce(async () => { w.notes.minimized = true; lag = 2; return { ok: true }; });
    const notes = read().apps.flatMap((a) => a.windows).find((x) => x.title === 'Groceries')!.ref;
    const got = await createComputerApi(nav).run({ tool: 'window.minimize', args: { window: notes } });
    expect(got).toMatchObject({ ok: true, verified: true, line: 'Minimized.', settle: { reads: 2 } });
  });
});

describe("computer-api.1 read (simple mode): a virtualized chat list, collected by scrolling, no model", () => {
  function chat(start: number) {
    const s = { top: start, scrolls: 0 };
    const refs = new RefTable();
    const session = (): RawSession => ({
      frontmost: { app: 'Slack', pid: 41 }, running: [{ app: 'Slack', pid: 41 }],
      desktops: { current: 1, list: [{ id: 101, number: 1, display: 1, index: 1 }] },
      everywhere: [{ id: 501, pid: 41, app: 'Slack', title: 'acmehub_daily_stats (Channel) - Northwind - 3 new items - Slack', on_screen: true, desktop: 1, x: 0, y: 25, width: 1400, height: 900 }],
    });
    const read = () => buildMap({ session: session(), displays: [{ id: 1, x: 0, y: 0, width_pt: 1512, height_pt: 982, main: true }], window: chatRead(s.top), refs, today: '2026-12-23' });
    const nav = {
      readMap: vi.fn(async () => read()), keyOf: (r: string) => refs.keyOf(r), lastSession: () => session(),
      readWindow: vi.fn(async () => chatRead(s.top)),
      runActions: vi.fn(async (actions: Array<Record<string, any>>) => {
        for (const a of actions) if (a.kind === 'pointer.scroll') { s.scrolls += 1; s.top = a.args.direction === 'up' ? Math.max(0, s.top - 2) : Math.min(CHANNEL.length - 4, s.top + 2); }
        return { results: [{ id: 'l1', status: 'done' }] };
      }),
      planGiven: vi.fn(async () => ({ given: { stage: { table_id: 't1', elements: [] } } })),
      sleep: async () => {}, os: 'mac',
    } as unknown as ApiNav;
    const list = () => read().window!.structure.find((x) => x.kind === 'scroll_area' && x.frame?.[0] === LIST[0])!.ref;
    return { s, nav, list };
  }

  it('reads up until the Yesterday divider: today\'s and yesterday\'s reports, in screen order, verified', async () => {
    const { s, nav, list } = chat(4);
    const r = await createComputerApi(nav).run({ tool: 'read', args: { ref: list(), direction: 'up', until: { divider: 'Yesterday' } } });
    expect(r).toMatchObject({ ok: true, verified: true, reached: 'divider', dividers: ['Yesterday', 'Today'] });
    expect(r.items!.map((i) => i.divider ?? i.text)).toEqual(['Yesterday', 'Daily stats for Dec 22: signups 140, revenue $4,600', 'Nice jump in signups', 'Today', 'Daily stats for Dec 23: signups 155, revenue $5,020', 'Best day this month']);
    expect(s.scrolls).toBe(1);
  });

  it('here reads what shows without scrolling; up to the edge stops after two scrolls that bring nothing new', async () => {
    const here = chat(4);
    const r = await createComputerApi(here.nav).run({ tool: 'read', args: { ref: here.list(), direction: 'here' } });
    expect(r).toMatchObject({ ok: true, verified: true, reached: 'here' });
    expect(here.s.scrolls).toBe(0);
    const edge = chat(4);
    const e = await createComputerApi(edge.nav).run({ tool: 'read', args: { ref: edge.list(), direction: 'up', until: { edge: true } } });
    expect(e).toMatchObject({ verified: true, reached: 'edge' });
    expect(e.items!.filter((i) => !i.divider)).toHaveLength(5);
    expect(e.items![0]).toEqual({ text: '', divider: 'Monday, December 21st' });
  });

  it('stops at max_items and max_ms, said as such, never verified for the divider asked', async () => {
    const few = chat(4);
    expect(await createComputerApi(few.nav).run({ tool: 'read', args: { ref: few.list(), direction: 'up', until: { divider: 'Monday' }, max_items: 2 } })).toMatchObject({ verified: false, reached: 'max_items' });
    const slow = chat(4);
    let t = 0;
    const api = createComputerApi({ ...slow.nav, now: () => (t += 5000) });
    expect(await api.run({ tool: 'read', args: { ref: slow.list(), direction: 'up', until: { divider: 'Monday' }, max_ms: 8000 } })).toMatchObject({ verified: false, reached: 'max_ms' });
  });

  it('checks its arguments: a list ref, and until for up or down', async () => {
    const { nav, list } = chat(4);
    const api = createComputerApi(nav);
    expect(await api.run({ tool: 'read', args: { ref: list(), direction: 'up' } })).toMatchObject({ ok: false, error: 'read up or down needs until.' });
    expect(await api.run({ tool: 'read', args: { ref: list(), direction: 'up', until: { edge: 'top' } } })).toMatchObject({ ok: false });
    expect(await api.run({ tool: 'read', args: { ref: 'E1', direction: 'here' } })).toMatchObject({ ok: false });
  });
});

describe('smoke test 3, a fixture terminal: a question typed into a CLI chat, then Return', () => {
  // Terminal with a CLI chat in it (made up): its text area's value is the whole scrollback, and the program rewrites
  // the window title with a spinner at every read.
  function terminal() {
    const t = { line: '', reads: 0, sent: [] as string[] };
    const refs = new RefTable();
    const title = () => `demo — ${'⠋⠙⠹⠸'[t.reads % 4]} chat-cli — 80×24`;
    const session = (): RawSession => ({
      frontmost: { app: 'Terminal', pid: 77 }, running: [{ app: 'Terminal', pid: 77 }],
      desktops: { current: 1, list: [{ id: 101, number: 1, display: 1, index: 1 }] },
      everywhere: [{ id: 601, pid: 77, app: 'Terminal', title: title(), on_screen: true, desktop: 1, x: 0, y: 25, width: 900, height: 600 }],
    });
    const window = (): RawWindowRead => ({
      window_title: title(), menus: [],
      nodes: [
        { k: ['window'], p: -1, role: 'AXWindow', title: title(), frame: [0, 25, 900, 600] },
        { k: ['window', 'textarea:shell'], p: 0, role: 'AXTextArea', label: 'shell', focused: true, value: `Last login: Mon Dec 14 09:00:00 on ttys001\ndana@example-mac ~ % chat-cli\n> ${t.line}`, frame: [0, 50, 900, 575] },
      ],
    });
    const read = () => { t.reads += 1; return buildMap({ session: session(), displays: [{ id: 1, x: 0, y: 0, width_pt: 1512, height_pt: 982, main: true }], window: window(), refs, today: '2026-12-23' }); };
    const nav = {
      readMap: vi.fn(async () => read()), keyOf: (r: string) => refs.keyOf(r), lastSession: () => session(),
      planGiven: vi.fn(async () => ({ given: { stage: { table_id: 't1', elements: [{ n: 1, role: 'textarea', label: 'shell', x: 450, y: 337, w: 900, h: 575 }] } } })),
      runActions: vi.fn(async (actions: Array<Record<string, any>>) => {
        for (const a of actions) {
          if (a.kind === 'key.type') t.line += a.args.text;
          if (a.kind === 'key.press' && /^(?:return|enter)$/.test(a.args.combo)) { t.sent.push(t.line); t.line = ''; }
        }
        return { results: actions.map((a) => ({ id: a.id, status: 'done' })) };
      }),
      sleep: async () => {}, os: 'mac',
    } as unknown as ApiNav;
    const shell = () => read().window!.elements.find((e) => e.role === 'textarea')!.ref;
    return { t, nav, shell };
  }

  it("asks with the question typed (never the scrollback), and the yes presses Return into the same window", async () => {
    const { t, nav, shell } = terminal();
    const api = createComputerApi(nav);
    expect(await api.run({ tool: 'type', args: { element: shell(), text: 'Is there a ticket for this?' } })).toMatchObject({ ok: true });
    const asked = await api.run({ tool: 'key', args: { keys: 'return' } });
    expect(asked.ask).toBe('Send "Is there a ticket for this?" to the terminal? Say yes to go ahead.');
    expect(asked.ask).not.toMatch(/Last login/);
    expect(t.sent).toEqual([]);
    expect(await api.run({ tool: 'key', args: { keys: 'return' } }, { confirmed: true })).toMatchObject({ ok: true });
    expect(t.sent).toEqual(['Is there a ticket for this?']);
  });
});

describe("smoke test 4, a terminal's reply: read here gives the buffer's last lines, not the scrollback's start", () => {
  // Terminal with a CLI chat (made up): 3,000 lines of scrollback, then the question and a reply that streams in.
  function terminal() {
    const t = { reply: [] as string[] };
    const refs = new RefTable();
    const scrollback = Array.from({ length: 3000 }, (_, i) => `build step ${i + 1}: ok`);
    const buffer = () => [...scrollback, '> What should we test next?', ...t.reply, '> '];
    const session = (): RawSession => ({
      frontmost: { app: 'Terminal', pid: 77 }, running: [{ app: 'Terminal', pid: 77 }],
      desktops: { current: 1, list: [{ id: 101, number: 1, display: 1, index: 1 }] },
      everywhere: [{ id: 601, pid: 77, app: 'Terminal', title: 'demo — chat-cli — 80×24', on_screen: true, desktop: 1, x: 0, y: 25, width: 900, height: 600 }],
    });
    // The helper's read: the value capped from its start (text_max), the buffer's tail as `lines` (terminal_tail).
    const window = (): RawWindowRead => ({
      window_title: 'demo — chat-cli — 80×24', menus: [],
      nodes: [
        { k: ['window'], p: -1, role: 'AXWindow', title: 'demo — chat-cli — 80×24', frame: [0, 25, 900, 600] },
        { k: ['window', 'scrollarea'], p: 0, role: 'AXScrollArea', frame: [0, 50, 900, 575], scroll_v: 1 },
        { k: ['window', 'scrollarea', 'textarea:shell'], p: 1, role: 'AXTextArea', label: 'shell', focused: true, value: buffer().join('\n').slice(0, 1000), lines: buffer().slice(-80), lines_cut: true, frame: [0, 50, 900, 575] },
      ],
    });
    const read = () => buildMap({ session: session(), displays: [{ id: 1, x: 0, y: 0, width_pt: 1512, height_pt: 982, main: true }], window: window(), refs, today: '2026-12-23' });
    const nav = {
      readMap: vi.fn(async () => read()), keyOf: (r: string) => refs.keyOf(r), lastSession: () => session(),
      readWindow: vi.fn(async () => window()),
      runActions: vi.fn(async () => ({ results: [{ id: 'l1', status: 'done' }] })),
      planGiven: vi.fn(async () => ({ given: { stage: { table_id: 't1', elements: [] } } })),
      sleep: async () => {}, os: 'mac',
    } as unknown as ApiNav;
    const area = () => read().window!.structure.find((x) => x.kind === 'scroll_area')!.ref;
    return { t, nav, area };
  }

  it('holds the new reply lines as items; the scrollback never comes through whole', async () => {
    const { t, nav, area } = terminal();
    const api = createComputerApi(nav);
    const before = await api.run({ tool: 'read', args: { ref: area(), direction: 'here' } });
    expect(before.items!.map((i) => i.text).slice(-3)).toEqual(['build step 3000: ok', '> What should we test next?', '>']);
    t.reply.push('Four experiments: A, B, C, D.');
    const mid = await api.run({ tool: 'read', args: { ref: area(), direction: 'here' } });
    t.reply.push('Want me to start the first?');
    const after = await api.run({ tool: 'read', args: { ref: area(), direction: 'here' } });
    const had = new Set(before.items!.map((i) => i.text));
    expect(after.items!.filter((i) => !had.has(i.text)).map((i) => i.text)).toEqual(['Four experiments: A, B, C, D.', 'Want me to start the first?']);
    expect(mid.items!.map((i) => i.text)).toContain('Four experiments: A, B, C, D.');
    expect(after.items!.some((i) => /build step 1: ok/.test(i.text))).toBe(false);
    expect(after.items!.length).toBeLessThanOrEqual(80);
  });
});
