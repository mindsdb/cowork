import { describe, expect, it, vi } from 'vitest';
import { buildMap, RefTable, type RawNode, type RawSession, type RawWindowRead } from '../shared/computer-map';
import { createComputerApi, matchItem, type ApiNav } from './computer-api-run';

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
