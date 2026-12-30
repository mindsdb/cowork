import { describe, expect, it } from 'vitest';
import { buildMap, sameStableTitle, sameWindowTitle, stableTitle, buildSession, buildWindow, dividerDate, findRef, mapCoverage, RefTable, structureKind, type RawNode, type RawSession, type RawWindowRead } from './computer-map';

const displays = [{ id: 1, x: 0, y: 0, width_pt: 1512, height_pt: 982, main: true }];
const session: RawSession = {
  frontmost: { app: 'Chat Example', bundle: 'com.example.chat', pid: 41 },
  running: [
    { app: 'Chat Example', bundle: 'com.example.chat', pid: 41, on_screen: true, desktops: [1] },
    { app: 'Notes Example', bundle: 'com.example.notes', pid: 42, on_screen: false, desktops: [2] },
    { app: 'Cowork', bundle: 'com.example.cowork', pid: 9, on_screen: true },
  ],
  desktops: { current: 1, list: [{ id: 101, number: 1, display: 1, index: 1, shown: true }, { id: 102, number: 2, display: 1, index: 2 }, { id: 103, number: 3, display: 1, index: 3, full_screen: true }] },
  everywhere: [
    { id: 501, pid: 41, app: 'Chat Example', title: 'general – Northwind', on_screen: true, desktop: 1, x: 0, y: 25, width: 1400, height: 900 },
    { id: 502, pid: 42, app: 'Notes Example', title: 'Groceries', on_screen: false, desktop: 2, x: 100, y: 100, width: 800, height: 600 },
    { id: 503, pid: 42, app: 'Notes Example', title: 'Old list', on_screen: false, desktop: null, x: 100, y: 100, width: 800, height: 600 },
    { id: 504, pid: 9, app: 'Cowork', title: 'Cowork', own: true, on_screen: true, desktop: 1, x: 0, y: 0, width: 10, height: 10 },
  ],
};

/* A made-up chat window as the helper's map_window reads it: a split group with a sidebar of channels and the
   message list with date dividers, a toolbar with a search field, and a sheet. */
function chatRead(): RawWindowRead {
  const n: RawNode[] = [];
  const add = (p: number, k: string, node: Omit<RawNode, 'k' | 'p'>) => { n.push({ k: [...(p >= 0 ? n[p]!.k : []), k], p, ...node }); return n.length - 1; };
  const win = add(-1, 'window:general – northwind', { role: 'AXWindow', title: 'general – Northwind', frame: [0, 25, 1400, 900] });
  const bar = add(win, 'toolbar', { role: 'AXToolbar', frame: [0, 25, 1400, 50] });
  add(bar, 'textfield:search northwind', { role: 'AXTextField', subrole: 'AXSearchField', placeholder: 'Search Northwind', frame: [500, 35, 400, 28], actions: ['AXConfirm'], settable: ['AXValue', 'AXFocused'] });
  add(bar, 'button', { role: 'AXButton', frame: [1350, 35, 28, 28], actions: ['AXPress'] });
  const split = add(win, 'splitgroup', { role: 'AXSplitGroup', frame: [0, 75, 1400, 850] });
  const side = add(split, 'scrollarea', { role: 'AXScrollArea', frame: [0, 75, 260, 850], scroll_v: 0 });
  const outline = add(side, 'outline:channels', { role: 'AXOutline', label: 'Channels', frame: [0, 75, 260, 850], rows: 30, visible_rows: 20 });
  ['general', 'acmehub_daily_stats', 'example-co'].forEach((c, i) => {
    const row = add(outline, i ? `row#${i}` : 'row', { role: 'AXRow', frame: [0, 90 + i * 30, 260, 28], selected: i === 0, actions: ['AXPress', 'AXShowMenu'], settable: ['AXSelected'] });
    add(row, 'statictext', { role: 'AXStaticText', value: c, frame: [20, 92 + i * 30, 200, 20] });
  });
  const main = add(split, 'scrollarea#1', { role: 'AXScrollArea', frame: [260, 75, 1140, 750], scroll_v: 1 });
  const list = add(main, 'list:messages', { role: 'AXList', label: 'Messages', frame: [260, 75, 1140, 750] });
  add(list, 'heading:monday, december 16th', { role: 'AXHeading', title: 'Monday, December 16th', frame: [600, 100, 200, 20] });
  add(list, 'statictext', { role: 'AXStaticText', value: 'dana-example: shipped the report', frame: [280, 130, 600, 20] });
  add(list, 'heading:yesterday', { role: 'AXHeading', title: 'Yesterday', frame: [600, 400, 200, 20] });
  add(list, 'statictext#1', { role: 'AXStaticText', value: 'see you at 3', frame: [280, 430, 600, 20] });
  add(win, 'textarea:message general', { role: 'AXTextArea', label: 'Message general', value: '', focused: true, frame: [270, 840, 1100, 60], settable: ['AXValue', 'AXSelectedTextRange'] });
  const tabs = add(win, 'tabgroup', { role: 'AXTabGroup', frame: [270, 80, 400, 30] });
  add(tabs, 'radiobutton:messages', { role: 'AXRadioButton', title: 'Messages', value: '1', frame: [270, 80, 100, 30] });
  add(tabs, 'radiobutton:files', { role: 'AXRadioButton', title: 'Files', value: '0', frame: [370, 80, 100, 30] });
  const sheet = add(win, 'sheet:leave channel?', { role: 'AXSheet', title: 'Leave channel?', frame: [500, 300, 400, 200] });
  add(sheet, 'button:leave', { role: 'AXButton', title: 'Leave', frame: [700, 450, 80, 30], actions: ['AXPress'] });
  return { nodes: n, window_title: 'general – Northwind', menus: [{ path: ['File'], enabled: true, submenu: true }, { path: ['File', 'New Message'], enabled: true, shortcut: 'cmd+n' }, { path: ['View', 'Show Sidebar'], enabled: true, checked: true }], truncated: false };
}

describe('computer-map.1 L0: the session', () => {
  it('lists displays with their desktops, apps with windows on any desktop, minimized ones, and the focus; never this app', () => {
    const m = buildSession(session, displays, new RefTable());
    expect(m.displays).toEqual([{ id: 'D1', frame: [0, 0, 1512, 982], main: true, desktops: [{ id: 'S1', index: 1, current: true }, { id: 'S2', index: 2, current: false }, { id: 'S3', index: 3, current: false, fullscreen: true }] }]);
    expect(m.apps.map((a) => a.name)).toEqual(['Chat Example', 'Notes Example', 'Cowork']);
    const notes = m.apps[1]!;
    expect(notes.windows.map((w) => [w.title, w.desktop, w.minimized])).toEqual([['Groceries', 'S2', false], ['Old list', null, true]]);
    // A minimized window that keeps its Space (recent macOS): off screen on the desktop shown, its app not hidden.
    const kept = buildSession({ ...session, everywhere: [...(session.everywhere ?? []), { id: 504, pid: 42, app: 'Notes Example', title: 'Kept', on_screen: false, desktop: 1, x: 0, y: 0, width: 800, height: 600 }] }, displays, new RefTable());
    expect(kept.apps.find((a) => a.name === 'Notes Example')!.windows.find((w) => w.title === 'Kept')!.minimized).toBe(true);
    expect(m.apps[2]!.windows).toEqual([]);
    expect(m.focus).toEqual({ app: m.apps[0]!.ref, window: m.apps[0]!.windows[0]!.ref });
  });

  it('refs stay the same across reads and are never reused', () => {
    const refs = new RefTable();
    const a = buildSession(session, displays, refs);
    const b = buildSession({ ...session, everywhere: [...(session.everywhere ?? [])].reverse() }, displays, refs);
    expect(b.apps[1]!.windows.find((w) => w.title === 'Groceries')!.ref).toBe(a.apps[1]!.windows[0]!.ref);
  });
});

describe('computer-map.1 L1/L2: the focused window', () => {
  const build = () => buildWindow(chatRead(), new RefTable(), { windowRef: 'W1', today: '2026-12-23', appKey: 'com.example.chat' });

  it('names the sidebar and main pane, reads tabs with the one selected, dialogs, toolbars and the scroll range', () => {
    const w = build();
    const sidebar = w.structure.find((s) => s.name === 'sidebar')!;
    expect(sidebar).toMatchObject({ kind: 'sidebar', scroll: { first: 'general', last: 'example-co', can_up: false, can_down: true, total: 30 } });
    const main = w.structure.find((s) => s.name === 'main')!;
    expect(main.scroll).toMatchObject({ can_up: true, can_down: false });
    expect(w.structure.filter((s) => s.kind === 'tab').map((t) => [t.label, Boolean(t.selected)])).toEqual([['Messages', true], ['Files', false]]);
    expect(w.structure.find((s) => s.kind === 'dialog')).toMatchObject({ label: 'Leave channel?' });
    expect(w.structure.some((s) => s.kind === 'toolbar')).toBe(true);
  });

  it('elements carry refs, roles, labels (a row by the text inside it), actions, settable attributes and where they sit', () => {
    const w = build();
    const row = w.elements.find((e) => e.label === 'acmehub_daily_stats' && e.role === 'row')!;
    expect(row).toMatchObject({ actions: ['press', 'show_menu'], settable: ['selected'], selected: false });
    expect(row.in).toBe(w.structure.find((s) => s.kind === 'list' && s.label === 'Channels')!.ref);
    expect(w.elements.find((e) => e.role === 'searchfield')).toMatchObject({ label: 'Search Northwind', actions: ['confirm'], settable: ['value', 'focused'] });
    expect(w.elements.find((e) => e.focused)).toMatchObject({ role: 'textarea', label: 'Message general', settable: ['value', 'text_range'] });
    expect(w.elements.find((e) => e.label === 'Leave')!.in).toBe(w.structure.find((s) => s.kind === 'dialog')!.ref);
    // An unlabeled icon button stays, unnamed: what a vision pass would name.
    expect(w.elements.some((e) => e.role === 'button' && !e.label)).toBe(true);
  });

  it('a chat list\'s date dividers carry their date, read against today', () => {
    const w = build();
    expect(w.elements.filter((e) => e.role === 'divider').map((e) => [e.label, e.date])).toEqual([['Monday, December 16th', '2026-12-16'], ['Yesterday', '2026-12-22']]);
  });

  it('menus by path with their shortcuts and checks', () => {
    expect(build().menus).toEqual([
      { ref: 'M1', path: ['File'], enabled: true, submenu: true },
      { ref: 'M2', path: ['File', 'New Message'], enabled: true, shortcut: 'cmd+n' },
      { ref: 'M3', path: ['View', 'Show Sidebar'], enabled: true, checked: true },
    ]);
  });

  it('the same element keeps its ref when the read changes around it (an incremental refresh)', () => {
    const refs = new RefTable();
    const a = buildWindow(chatRead(), refs, { windowRef: 'W1', today: '2026-12-23', appKey: 'x' });
    const read = chatRead();
    read.nodes = read.nodes.filter((x) => x.role !== 'AXSheet' && !x.k.includes('sheet:leave channel?'));
    const b = buildWindow(read, refs, { windowRef: 'W1', today: '2026-12-23', appKey: 'x' });
    const find = (w: typeof a) => w.elements.find((e) => e.label === 'example-co')!.ref;
    expect(find(b)).toBe(find(a));
  });

  it('a web page\'s landmarks are its panes: nav the sidebar, main the main pane, aside the detail', () => {
    const read: RawWindowRead = { window_title: 'Chat – Example', menus: [], nodes: [
      { k: ['w'], p: -1, role: 'AXWindow', frame: [0, 0, 1400, 900] },
      { k: ['w', 'webarea'], p: 0, role: 'AXWebArea', frame: [0, 80, 1400, 820] },
      { k: ['w', 'webarea', 'group:channels'], p: 1, role: 'AXGroup', subrole: 'AXLandmarkNavigation', label: 'Channels', frame: [0, 80, 260, 820] },
      { k: ['w', 'webarea', 'group:channels', 'link:#general'], p: 2, role: 'AXLink', title: '#general', frame: [10, 100, 200, 24], actions: ['AXPress'] },
      { k: ['w', 'webarea', 'group'], p: 1, role: 'AXGroup', subrole: 'AXLandmarkMain', frame: [260, 80, 1140, 820] },
    ] };
    const w = buildWindow(read, new RefTable(), { windowRef: 'W1', today: '2026-12-23', appKey: 'x' });
    expect(w.structure.filter((s) => s.kind === 'pane').map((s) => [s.label, s.name])).toEqual([['Channels', 'sidebar'], ['', 'main']]);
    expect(w.structure.find((s) => s.name === 'sidebar')!.scroll).toMatchObject({ first: '#general', last: '#general' });
  });

  it('structure kinds by role', () => {
    expect(structureKind({ role: 'AXWindow', subrole: 'AXDialog' })).toBe('dialog');
    expect(structureKind({ role: 'AXPopover' })).toBe('dialog');
    expect(structureKind({ role: 'AXSplitGroup' })).toBe('pane');
    expect(structureKind({ role: 'AXButton' })).toBe(null);
  });
});

describe('computer-map.1: the whole map', () => {
  it('builds L0 + the focused window, lists installed apps not running, and finds any ref', () => {
    const m = buildMap({ session, displays, window: chatRead(), refs: new RefTable(), today: '2026-12-23', installed: ['Notes Example', 'Numbers Example'], descriptions: { 'chat example': 'team chat: channels, DMs, threads' } });
    expect(m.version).toBe('computer-map.1');
    expect(m.installed).toEqual(['Numbers Example']);
    expect(m.apps[0]!.description).toBe('team chat: channels, DMs, threads');
    expect(m.window!.ref).toBe(m.focus.window);
    expect(m.digest).toMatch(/^[0-9a-f]{8}$/);
    const e = m.window!.elements[0]!;
    expect(findRef(m, e.ref)?.element).toBe(e);
    expect(findRef(m, m.apps[1]!.windows[0]!.ref)?.app?.name).toBe('Notes Example');
    expect(findRef(m, 'E999')).toBe(null);
  });

  it('the digest moves when a selection, a value or a scroll moves', () => {
    const refs = new RefTable();
    const a = buildMap({ session, displays, window: chatRead(), refs, today: '2026-12-23' });
    const read = chatRead();
    read.nodes.find((x) => x.role === 'AXTextArea')!.value = 'hi';
    const b = buildMap({ session, displays, window: read, refs, today: '2026-12-23' });
    expect(b.digest).not.toBe(a.digest);
  });

  it('coverage: what came from AX, and the unlabeled controls only vision could name', () => {
    const m = buildMap({ session, displays, window: chatRead(), refs: new RefTable(), today: '2026-12-23' });
    const rows = mapCoverage(m);
    const label = rows.filter((r) => r.field === 'elements.label');
    expect(label.find((r) => r.source === 'ax')!.have).toBeGreaterThan(0);
    expect(label.find((r) => r.source === 'vision-needed')!.have).toBe(1);
    expect(rows.find((r) => r.field === 'windows.desktop')).toMatchObject({ source: 'cgs', have: 3, of: 3 });
  });
});

describe('date dividers', () => {
  it.each([
    ['Today', '2026-12-23'], ['Yesterday', '2026-12-22'], ['Monday', '2026-12-21'], ['Wednesday', '2026-12-16'],
    ['Monday, December 16th', '2026-12-16'], ['Dec 3', '2026-12-03'], ['December 30th', '2025-12-30'], ['March 2, 2025', '2025-03-02'],
    ['see you at 3', null], ['February 31', null],
  ])('%s -> %s', (text, want) => {
    expect(dividerDate(text, '2026-12-23')).toBe(want);
  });
});

describe('computer-map.1: the focused window', () => {
  it("matches a browser's AX title, which carries the app's name, to the window server's", () => {
    expect(sameWindowTitle('Q3 plan – Example Docs', 'Q3 plan – Example Docs - Google Chrome for Testing', 'Google Chrome for Testing')).toBe(true);
    expect(sameWindowTitle('Groceries', 'Groceries', 'Notes Example')).toBe(true);
    expect(sameWindowTitle('Q3', 'Q3 plan - Google Chrome', 'Google Chrome')).toBe(false);
    expect(sameWindowTitle('', 'x', 'y')).toBe(false);
  });
  it('picks the window AX says is focused, not the first on screen', () => {
    const two = { ...session, frontmost: { app: 'Web Example', pid: 77 }, running: [...(session.running ?? []), { app: 'Web Example', pid: 77 }],
      everywhere: [...(session.everywhere ?? []), { id: 701, pid: 77, app: 'Web Example', title: 'First page', on_screen: true, desktop: 1, x: 0, y: 0, width: 800, height: 600 }, { id: 702, pid: 77, app: 'Web Example', title: 'Second page', on_screen: true, desktop: 1, x: 0, y: 0, width: 800, height: 600 }] };
    const m = buildSession(two, displays, new RefTable(), { focusedTitle: 'Second page - Web Example' });
    expect(m.apps.find((a) => a.name === 'Web Example')!.windows.filter((w) => w.focused).map((w) => w.title)).toEqual(['Second page']);
  });
});

describe('a web pane with no scroll bar', () => {
  it('can scroll down when its own rows lie below what shows, however deep they sit', () => {
    const nodes: RawNode[] = [
      { k: ['w'], p: -1, role: 'AXWindow', title: 'Chat', frame: [0, 0, 1000, 800] },
      { k: ['w', 'nav'], p: 0, role: 'AXGroup', subrole: 'AXLandmarkNavigation', frame: [0, 100, 240, 300] },
      { k: ['w', 'nav', 'list'], p: 1, role: 'AXList', frame: [0, 100, 240, 900] },
      { k: ['w', 'nav', 'list', 'a'], p: 2, role: 'AXLink', title: '#general', frame: [0, 110, 240, 20] },
      { k: ['w', 'nav', 'list', 'z'], p: 2, role: 'AXLink', title: '#zeta', frame: [0, 900, 240, 20] },
    ];
    const w = buildWindow({ nodes, window_title: 'Chat' }, new RefTable(), { windowRef: 'W1', today: '2026-12-23', appKey: 'chat' });
    const side = w.structure.find((x) => x.name === 'sidebar')!;
    expect(side.scroll).toMatchObject({ first: '#general', last: '#general', can_up: false, can_down: true });
  });
});

describe('stableTitle (the owner\'s simple-mode call: an unread badge moved, and the window read as another)', () => {
  it('sets aside unread counts and "N new items", as the server\'s stable_title', () => {
    expect(stableTitle('acmehub_daily_stats (Channel) - Northwind - 5 new items - Slack')).toBe('acmehub_daily_stats (Channel) - Northwind - Slack');
    expect(stableTitle('Inbox (3) - Example Mail')).toBe('Inbox - Example Mail');
    expect(stableTitle('(12) Example Co')).toBe('Example Co');
    expect(stableTitle('• Example Co')).toBe('Example Co');
    expect(stableTitle('Q3 plan - Google Chrome')).toBe('Q3 plan - Google Chrome');
    expect(stableTitle('Notes: 2024 plan')).toBe('Notes: 2024 plan');
    for (const t of ['acmehub - 5 new items - Slack', 'Inbox (3) - Example Mail', '3 • Inbox']) expect(stableTitle(stableTitle(t))).toBe(stableTitle(t));
  });
  it('compares titles by what they name', () => {
    expect(sameStableTitle('acmehub - 4 new items - Slack', 'acmehub - 5 new items - Slack')).toBe(true);
    expect(sameStableTitle('acmehub - Slack', 'dana-example - Slack')).toBe(false);
  });
  it('matches the window server\'s title to Accessibility\'s across a badge change', () => {
    expect(sameWindowTitle('acmehub - 4 new items - Slack', 'acmehub - 5 new items - Slack', 'Slack')).toBe(true);
    expect(sameWindowTitle('acmehub - Slack', 'dana-example - Slack', 'Slack')).toBe(false);
  });
});
