import { describe, expect, it, vi } from 'vitest';
import type { BrowserWindow } from 'electron';
import type { DockItem } from '../shared/widget-dock';
import { FIT_MOST, WIDGET_MIN_HEIGHT, createWidgetCanvas, fitHeight, registerWidgetWindow, widgetCanvasWindowOptions, widgetCommand, widgetInputLine, widgetInputScript, widgetIntent, widgetReopen, windowNumberOf } from './voice-widgets';
import { DISPLAY } from '../../tests/voice-computer/lib/widgets-spec';
import { IPC } from '../shared/ipc-channels';
import { FakeWindow, fakeCanvas } from '../../tests/voice-computer/lib/widgets-spec';

const card = (kind: string, title: string) => ({ card_id: `c-${kind}`, goal_id: 'g1', project: 'Launch', kind, title, width: 480, height: 320, t: 1797778800000, artifact: { path: `/w/${kind}.html` } });

describe('widget windows', () => {
  it('are frameless panels that never activate on show', () => {
    expect(widgetCanvasWindowOptions({ x: 1, y: 2, width: 3, height: 4 }, { sandbox: true })).toMatchObject({ x: 1, type: 'panel', frame: false, focusable: false, show: false, skipTaskbar: true, webPreferences: { sandbox: true } });
  });
  it('are clear glass: transparent, no OS shadow, blurred by the OS (vibrancy on macOS, acrylic on Windows)', () => {
    const o = widgetCanvasWindowOptions({ x: 0, y: 0, width: 1, height: 1 }, {});
    expect(o).toMatchObject({ transparent: true, backgroundColor: '#00000000', hasShadow: false });
    if (process.platform === 'darwin') expect(o.vibrancy).toBe('hud');
    if (process.platform === 'win32') expect(o.backgroundMaterial).toBe('acrylic');
  });
  it('take the OS window number from the media source id', () => {
    expect(windowNumberOf('window:4321:0')).toBe(4321);
    expect(windowNumberOf('screen:1:0')).toBeNull();
    expect(windowNumberOf('')).toBeNull();
  });
  it('show inactive, load their card, and leave their card in the feed when the person closes one', () => {
    const { canvas, made } = fakeCanvas();
    const id = canvas.show(card('summary', 'Summary'))!;
    expect(made[0]).toMatchObject({ shownInactive: true, shownActive: false, loaded: expect.objectContaining({ title: 'Summary' }) });
    expect(canvas.ids().has(id)).toBe(true);
    expect(canvas.list()).toEqual([{ id, kind: 'summary', title: 'Summary', bounds: made[0].bounds }]);
    made[0].close();
    expect(canvas.ids().size).toBe(0);
    expect(canvas.windows()).toEqual([]);
    expect(canvas.feed({ typing: false, now: 1797778800000 })[0].cards).toHaveLength(1);
  });
  it('never take focus while the person types', () => {
    let typing = true;
    const { canvas, made } = fakeCanvas(() => typing);
    const id = canvas.show(card('summary', 'Summary'))!;
    expect(canvas.act({ kind: 'window.focus', target: { window_id: id } }).ok).toBe(false);
    expect(made[0].focused).toBe(false);
    typing = false;
    expect(canvas.act({ kind: 'window.focus', target: { window_id: id } }).ok).toBe(true);
    expect(made[0].focused).toBe(true);
  });
});

describe('widgetCommand', () => {
  const ws = [{ id: 1, kind: 'summary', title: 'Summary', bounds: { x: 0, y: 0, width: 400, height: 300 } }, { id: 2, kind: 'diagram', title: 'People', bounds: { x: 0, y: 0, width: 500, height: 400 } }];
  it('reads the spoken rearranging of the widgets on screen', () => {
    expect(widgetCommand('Clear the widgets.', ws)).toEqual({ clear: true });
    expect(widgetCommand('close all widgets', ws)).toEqual({ clear: true });
    expect(widgetCommand('Put them side by side', ws)).toEqual([
      { kind: 'window.tile', target: { window_id: 1 }, args: { side: 'left' } }, { kind: 'window.tile', target: { window_id: 2 }, args: { side: 'right' } }]);
    expect(widgetCommand('Make the diagram bigger', ws)).toEqual([{ kind: 'window.resize', target: { window_id: 2 }, args: { width: 625, height: 500 } }]);
    expect(widgetCommand('make the summary smaller', ws)).toEqual([{ kind: 'window.resize', target: { window_id: 1 }, args: { width: 320, height: 240 } }]);
    expect(widgetCommand('Close the summary', ws)).toEqual([{ kind: 'window.close', target: { window_id: 1 } }]);
    expect(widgetCommand('maximize the diagram', ws)).toEqual([{ kind: 'window.maximize', target: { window_id: 2 } }]);
    expect(widgetCommand('move the summary to the left', ws)).toEqual([{ kind: 'window.tile', target: { window_id: 1 }, args: { side: 'left' } }]);
  });
  it('leaves other words, an unclear widget, and an empty screen alone', () => {
    expect(widgetCommand('make it bigger', ws)).toBeNull();
    expect(widgetCommand('open my email', ws)).toBeNull();
    expect(widgetCommand('clear the widgets', [])).toBeNull();
    expect(widgetCommand('make it bigger', [ws[0]])).toEqual([{ kind: 'window.resize', target: { window_id: 1 }, args: { width: 500, height: 375 } }]);
  });
});

describe('a widget window of its own (ENG-5836, the owner\'s feedback)', () => {
  it('floats above the app in front without bringing Cowork (or its main window) forward', () => {
    const { canvas, made } = fakeCanvas();
    canvas.show(card('summary', 'Summary'));
    expect(made[0].options).toMatchObject({ alwaysOnTop: true, focusable: false, type: 'panel' });
    expect(made[0]).toMatchObject({ level: 'floating', shownInactive: true, shownActive: false, focused: false });
  });

  it('fits its height to the content, up to 80% of the screen (it scrolls inside past that)', () => {
    expect(fitHeight(500, DISPLAY)).toBe(500);
    expect(fitHeight(5000, DISPLAY)).toBe(Math.floor(DISPLAY.height * 0.8));
    expect(fitHeight(10, DISPLAY)).toBe(WIDGET_MIN_HEIGHT);
    expect(fitHeight(Number.NaN, DISPLAY)).toBeNull();
    const { canvas, made } = fakeCanvas();
    canvas.show(card('summary', 'Summary'));
    expect(canvas.windowOp(made[0].webContents.id, 'fit', { height: 610 })).toMatchObject({ ok: true, height: 610 });
    expect(made[0].bounds.height).toBe(610);
    expect(made[0].bounds.width).toBe(480);
    canvas.windowOp(made[0].webContents.id, 'fit', { height: 9000 });
    expect(made[0].bounds.height).toBe(Math.floor(DISPLAY.height * 0.8));
  });

  it('a page whose height follows its window asks to fit again and again: at most FIT_MOST a second, never a loop on the main thread', () => {
    const { canvas, made } = fakeCanvas();
    canvas.show(card('summary', 'Summary'));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const answers = Array.from({ length: 30 }, (_, i) => canvas.windowOp(made[0].webContents.id, 'fit', { height: i % 2 ? 640 : 610 }));
    expect(answers.filter((a) => a.ok)).toHaveLength(FIT_MOST);
    expect(warn.mock.calls.filter((c) => String(c[0]).includes('widget_fit_loop'))).toHaveLength(1);
    warn.mockRestore();
  });

  it('the header: close closes it (its card stays in the feed); a page that is no widget gets nothing', () => {
    const { canvas, made } = fakeCanvas();
    canvas.show(card('summary', 'Summary'));
    expect(canvas.windowOp(999_999, 'close')).toEqual({ ok: false });
    expect(canvas.windowOp(made[0].webContents.id, 'close').ok).toBe(true);
    expect(made[0].destroyed).toBe(true);
    expect(canvas.feed({ typing: false, now: 1797778800000 })[0].cards).toHaveLength(1);
  });

  it('"Ask about this" goes to the main window with the widget, without bringing it forward; "Open in Cowork" does', () => {
    const { canvas, made } = fakeCanvas();
    canvas.show(card('summary', 'Summary'));
    let handler: ((event: { sender: { id: number } }, op: unknown, args: unknown) => unknown) | null = null;
    const sent: unknown[] = [];
    let focused = 0;
    registerWidgetWindow({ handle: (_c, fn) => { handler = fn; } }, 'voice:widget-window', () => canvas, { send: (a) => sent.push(a), focusMain: () => { focused += 1; } });
    const sender = { id: made[0].webContents.id };
    expect(handler!({ sender }, 'ask', { text: '  what dropped most?  ' })).toEqual({ ok: true });
    expect(sent).toEqual([{ card: expect.objectContaining({ goal_id: 'g1', title: 'Summary' }), text: 'what dropped most?' }]);
    expect(focused).toBe(0);
    expect(handler!({ sender }, 'ask', { text: '' })).toEqual({ ok: false });
    expect(handler!({ sender: { id: 1 } }, 'ask', { text: 'x' })).toEqual({ ok: false });
    expect(handler!({ sender }, 'nonsense', {})).toEqual({ ok: false });
    expect(handler!({ sender }, 'open', {})).toEqual({ ok: true });
    expect(focused).toBe(1);
    expect(sent.at(-1)).toEqual({ card: expect.objectContaining({ goal_id: 'g1' }), open: true });
  });
});

describe('"open the widget again" (the owner\'s 22:07 call)', () => {
  it('reads the words that ask for a widget back, and nothing else', () => {
    expect(widgetReopen('Can you open the widget again')).toEqual({ name: '' });
    expect(widgetReopen('show me the chart again.')).toEqual({ name: '' });
    expect(widgetReopen('Okay, bring back the weekly numbers widget')).toEqual({ name: 'weekly numbers' });
    expect(widgetReopen('reopen that infographic please')).toEqual({ name: '' });
    expect(widgetReopen('open my email')).toBeNull();
    expect(widgetReopen('open the widget settings in Slack')).toBeNull();
    expect(widgetReopen('make a widget of the weekly numbers')).toBeNull();
  });
  it('shows the last widget again after it was closed; the named one when named; the open one without a second window', () => {
    const { canvas, made } = fakeCanvas();
    expect(canvas.reshow('')).toBeNull();
    canvas.show(card('summary', 'Weekly numbers'));
    canvas.show(card('diagram', 'People'));
    made[0].close();
    made[1].close();
    const again = canvas.reshow('');
    expect(made).toHaveLength(3);
    expect(made[2]).toMatchObject({ shownInactive: true, shownActive: false, loaded: expect.objectContaining({ title: 'People' }) });
    expect(canvas.ids().has(again!)).toBe(true);
    canvas.reshow('weekly numbers');
    expect(made[3].loaded).toMatchObject({ title: 'Weekly numbers' });
    expect(canvas.reshow('weekly')).not.toBeNull();
    expect(made).toHaveLength(4);
    expect(canvas.reshow('budget')).toBeNull();
  });
});

// W1-W4 (ENG-5836, the owner's 03:43-03:50 smoke test; made-up titles).
describe('widgetIntent: widget commands by voice', () => {
  it.each([
    ['Can you close the Acme stock performance widget', { op: 'close', name: 'acme stock performance', all: false }],
    ["Can you close the Acme's stock performance widget?", { op: 'close', name: 'acme stock performance', all: false }],
    ['close the widget', { op: 'close', name: '', all: false }],
    ['close all the widgets', { op: 'close', name: '', all: true }],
    ['Hey, can you open the widget about this performance again', { op: 'show', name: 'performance' }],
    ['show the signups chart again', { op: 'show', name: 'signups' }],
    ['open the widget again', { op: 'show', name: '' }],
    ['Can you move the widget to the desktop', { op: 'move', name: '', to: 'here' }],
    ['move the widget to this desktop', { op: 'move', name: '', to: 'here' }],
    ['move the signups widget to desktop 2', { op: 'move', name: 'signups', to: 'desktop', desktop: 2 }],
    ['put the chart on desktop two', { op: 'move', name: '', to: 'desktop', desktop: 2 }],
    ['move the widget to all desktops', { op: 'move', name: '', to: 'all' }],
    ['pin the widget', { op: 'move', name: '', to: 'all' }],
  ])('"%s"', (said, want) => {
    expect(widgetIntent(said)).toEqual(want);
  });
  it.each(['make a widget of the weekly numbers', 'show me a chart of signups', 'open the widget settings in Slack', 'clear the widgets', 'close Slack', 'move the file to the desktop folder'])('"%s" is not one', (said) => {
    expect(widgetIntent(said)).toBeNull();
  });
});

describe('the canvas by voice: find, close, place, show again only once on screen', () => {
  const nv = { ...card('diagram', 'Acme stock performance (2 weeks)'), card_id: 'c-acme', goal_id: 't-acme', artifact: { path: '/w/acme.html' } };
  const signups = { ...card('summary', 'Weekly signups'), card_id: 'c-sign', goal_id: 't-sign', artifact: { path: '/w/signups.html' } };
  it('shows on every desktop by default; finds a widget by the words said; closes it, or all', () => {
    const { canvas, made } = fakeCanvas();
    canvas.show(nv);
    canvas.show(signups);
    expect(made[0].allSpaces).toBe(true);
    expect(canvas.find('acme stock performance')?.title).toBe('Acme stock performance (2 weeks)');
    expect(canvas.find('performance')?.title).toBe('Acme stock performance (2 weeks)');
    expect(canvas.find('')?.title).toBe('Weekly signups');
    expect(canvas.find('budget')).toBeNull();
    expect(canvas.close('acme')).toEqual(['Acme stock performance (2 weeks)']);
    expect(made[0].destroyed).toBe(true);
    expect(canvas.close('acme')).toEqual([]);
    expect(canvas.close('', true)).toEqual(['Weekly signups']);
    expect(canvas.hasWidgets()).toBe(false);
  });
  it('moves one to this desktop only, or every desktop', () => {
    const { canvas, made } = fakeCanvas();
    canvas.show(nv);
    expect(canvas.place('', 'here')).toBe('Acme stock performance (2 weeks)');
    expect(made[0].allSpaces).toBe(false);
    canvas.place('acme', 'all');
    expect(made[0].allSpaces).toBe(true);
    expect(canvas.place('budget', 'all')).toBeNull();
  });
  it('says a widget is back only once its window is on screen (03:50: "back on screen" for one that wasn\'t)', async () => {
    let fire: (() => void) | null = null;
    const { canvas, made } = fakeCanvas(() => false, { setTimer: (fn) => { fire = fn; return 1; }, clearTimer: () => { fire = null; } });
    canvas.show(nv);
    made[0].close();
    expect(await canvas.reshowVisible('acme')).toMatchObject({ title: 'Acme stock performance (2 weeks)' });
    made[1].close();
    // The OS never puts the next one up: no "back".
    FakeWindow.nextNeverShows = true;
    const going = canvas.reshowVisible('acme');
    expect(made[2].shownInactive).toBe(true);
    (fire as unknown as () => void)?.();
    expect(await going).toBeNull();
  });
  it('W3: a change is typed into the widget\'s ask row (its page gets it), never into a generating one', () => {
    const { canvas, made } = fakeCanvas();
    canvas.show(nv);
    expect(canvas.fill('acme', 'Make the bars blue')).toBe('Acme stock performance (2 weeks)');
    expect(made[0].sent).toEqual([{ channel: 'voice:widget-fill', payload: { text: 'Make the bars blue' } }]);
    canvas.generating({ goal_id: 't-new', title: 'ACME // COMPILING' });
    expect(canvas.fill('acme // compiling', 'x')).toBeNull();
  });
  it('W4: a generating window streams progress and swaps in place to the real widget of the same goal', () => {
    const { canvas, made } = fakeCanvas();
    const id = canvas.generating({ goal_id: 't-acme', title: 'ACME · 2-WEEK PERFORMANCE // COMPILING' });
    expect(made[0].loaded).toMatchObject({ generating: true, title: 'ACME · 2-WEEK PERFORMANCE // COMPILING' });
    expect(canvas.showsFor('t-acme')).toBe(true);
    expect(canvas.progress('t-acme', { line: 'Reading prices', t: 5 })).toBe(true);
    expect(made[0].sent.at(-1)).toEqual({ channel: 'voice:widget-progress', payload: { line: 'Reading prices', t: 5 } });
    expect(canvas.progress('t-other', { line: 'x' })).toBe(false);
    expect(canvas.show(nv)).toBe(id);
    expect(made).toHaveLength(1);
    expect(made[0].loaded).toMatchObject({ title: 'Acme stock performance (2 weeks)', artifact: { path: '/w/acme.html' } });
    expect(canvas.progress('t-acme', { line: 'late' })).toBe(false);
    // A newer version of the same widget loads in the same window too.
    expect(canvas.show({ ...nv, artifact: { path: '/w/acme.html', mtime: 9 } })).toBe(id);
    expect(made).toHaveLength(1);
  });
});

describe('the widget page asks (W2, W3)', () => {
  it('focus and blur its own window for the ask row; an ask typed by voice goes to the widget\'s task', () => {
    const { canvas, made } = fakeCanvas();
    canvas.show({ ...card('summary', 'Weekly signups'), goal_id: 't-sign' });
    let handler: ((event: { sender: { id: number } }, op: unknown, args: unknown) => unknown) | null = null;
    const sent: unknown[] = [];
    registerWidgetWindow({ handle: (_c, fn) => { handler = fn; } }, 'voice:widget-window', () => canvas, { send: (a) => sent.push(a), focusMain: () => {} });
    const sender = { id: made[0].webContents.id };
    expect(handler!({ sender }, 'focus', {})).toEqual({ ok: true });
    expect(made[0].focused).toBe(true);
    expect(handler!({ sender }, 'blur', {})).toEqual({ ok: true });
    expect(made[0].focusable).toBe(false);
    expect(handler!({ sender }, 'ask', { text: 'Make the bars blue', task: true })).toEqual({ ok: true });
    expect(sent.at(-1)).toMatchObject({ text: 'Make the bars blue', task: true, card: { title: 'Weekly signups' } });
  });
});

describe('W5: scroll and press inside a widget, said from what its page reads back', () => {
  const nv = { ...card('diagram', 'Acme referrers'), card_id: 'c-ref', goal_id: 't-ref', artifact: { path: '/w/ref.html' } };
  it('runs in the named widget, on screen and never focused, and gives back what the page read', async () => {
    const scripts: string[] = [];
    const { canvas, made } = fakeCanvas(() => false, { runInPage: async (_w, script) => { scripts.push(script); return [null, { found: true, moved: true, at: null, shows: ['a.example', 'f.example'] }]; } });
    canvas.show(nv);
    made[0].visible = false;
    const done = await canvas.input('referrers', { op: 'scroll', dir: 'down', amount: 'page' });
    expect(done).toEqual({ title: 'Acme referrers', reads: [{ found: true, moved: true, at: null, shows: ['a.example', 'f.example'] }] });
    expect(made[0].isVisible()).toBe(true);
    expect(made[0].focused || made[0].shownActive).toBe(false);
    expect(scripts[0]).toContain('"op":"scroll"');
    expect(await canvas.input('budget', { op: 'click', label: 'Wed' })).toBeNull();
  });
  it('the label goes into the script as data, never as code', () => {
    const script = widgetInputScript({ op: 'click', label: '"); alert(1); ("' });
    expect(script).toContain(JSON.stringify({ op: 'click', label: '"); alert(1); ("' }));
  });
  it('says only what the page saw: what shows now, that it did not move, or that the target is not there', () => {
    expect(widgetInputLine({ op: 'scroll', dir: 'down', amount: 'page' }, [{ found: true, moved: true, shows: ['a.example', 'b.example', 'f.example'] }])).toEqual({ ok: true, line: 'The widget shows a.example to f.example now.' });
    expect(widgetInputLine({ op: 'scroll', dir: 'down', amount: 'bottom' }, [{ found: true, moved: false, at: 'bottom', shows: ['t.example', 'zz.example'] }])).toEqual({ ok: false, line: "The widget didn't move; it's already at the bottom, showing t.example to zz.example." });
    expect(widgetInputLine({ op: 'click', label: 'Wed' }, [{ found: true, pressed: 'Wed', changed: ['Wed: 140 signups'] }])).toEqual({ ok: true, line: 'Pressed "Wed"; the widget shows "Wed: 140 signups" now.' });
    expect(widgetInputLine({ op: 'click', label: 'Open in Cowork' }, [{ found: true, pressed: 'Open in Cowork', changed: [] }]).line).toBe('Pressed "Open in Cowork"; nothing new shows in the widget.');
    expect(widgetInputLine({ op: 'click', label: 'Thu' }, [{ found: false }])).toEqual({ ok: false, line: 'I can\'t find "Thu" in the widget.' });
  });
});

describe('a change to a widget on screen shows in its window at once (the owner\'s sine-of-x call)', () => {
  const v1 = { ...card('diagram', 'Sine wave'), card_id: 'c-sin', goal_id: 't-sin', artifact: { path: '/w/plot.html' }, version: '3:' };
  it('lays the update HUD over the same window, titled by the change; the new version replaces it once', () => {
    const { canvas, made } = fakeCanvas();
    const id = canvas.show(v1);
    expect(made[0].title).toBe('Sine wave');
    expect(canvas.generating({ goal_id: 't-sin', title: 'Y = SIN(X) // UPDATING' })).toBe(id);
    expect(made).toHaveLength(1);
    expect(made[0].title).toBe('Y = SIN(X) // UPDATING');
    expect(made[0].sent.at(-1)).toEqual({ channel: 'voice:widget-progress', payload: { overlay: 'start', title: 'Y = SIN(X) // UPDATING', t: 1797778800000 } });
    expect(canvas.progress('t-sin', { line: 'Writing plot.html' })).toBe(true);
    expect(made[0].sent.at(-1)?.payload).toMatchObject({ line: 'Writing plot.html' });
    // The new version (a new message, even at the same path) swaps in place: one reload, the new title.
    const loads = made[0].loads;
    expect(canvas.show({ ...v1, title: 'y = sin(x)', version: '5:' })).toBe(id);
    expect(made[0].loads).toBe(loads + 1);
    expect(made[0].title).toBe('y = sin(x)');
    // The same version again (a later turn with nothing new): no reload, never a loop.
    expect(canvas.show({ ...v1, title: 'y = sin(x)', version: '5:' })).toBe(id);
    expect(made[0].loads).toBe(loads + 1);
    expect(made).toHaveLength(1);
  });
  it('a change that fails leaves the old widget under its own title', () => {
    const { canvas, made } = fakeCanvas();
    canvas.show(v1);
    canvas.generating({ goal_id: 't-sin', title: 'Y = SIN(X) // UPDATING' });
    const loads = made[0].loads;
    expect(canvas.progress('t-sin', { status: 'failed', reason: 'It finished without a new version.' })).toBe(true);
    expect(made[0].title).toBe('Sine wave');
    expect(made[0].loads).toBe(loads);
    expect(made[0].sent.at(-1)?.payload).toMatchObject({ status: 'failed' });
  });
  it('a control inside the widget set to a value, said from its value after', () => {
    expect(widgetInputLine({ op: 'set', label: 'point slider', value: '3' }, [{ found: true, control: 'Point', value: '3' }])).toEqual({ ok: true, line: 'Point is at 3 now.' });
    expect(widgetInputLine({ op: 'set', label: 'slider', value: '30' }, [{ found: true, control: 'Point', value: '10', min: '0', max: '10' }])).toEqual({ ok: false, line: 'Point shows 10, not 30 (it goes from 0 to 10).' });
    expect(widgetInputScript({ op: 'set', label: 'slider', value: '3' })).toContain("dispatchEvent(new Event('input'");
  });
});

// The owner's dock: − folds a widget into the orb; it hides, never closes, and keeps updating.
describe('the dock of minimized widgets', () => {
  const setup = () => {
    const made: FakeWindow[] = [];
    const lists: DockItem[][] = [];
    const flew: { id: number; at: { x: number; y: number } }[] = [];
    const canvas = createWidgetCanvas({
      create: (o) => { const w = new FakeWindow(o as Record<string, unknown>); made.push(w); return w as unknown as BrowserWindow; },
      webPreferences: () => ({}),
      load: (win) => { (win as unknown as FakeWindow).ready(); },
      workArea: () => DISPLAY,
      now: () => 1797778800000,
      typing: () => false,
      dock: { changed: (items) => lists.push(items), flewIn: (id, at) => flew.push({ id, at }) },
    });
    return { canvas, made, lists, flew };
  };
  it('minimize hides without closing; progress still arrives, and the list counts its steps', () => {
    const { canvas, made, lists, flew } = setup();
    const id = canvas.generating({ goal_id: 'g9', title: 'ACME · 2-WEEK // COMPILING' })!;
    const win = made[0];
    expect(canvas.windowOp(win.webContents.id, 'minimize')).toEqual({ ok: true });
    expect(win.hidden).toBe(1);
    expect(win.destroyed).toBe(false);
    const b = win.getBounds();
    expect(flew).toEqual([{ id, at: { x: b.x + b.width / 2, y: b.y + b.height / 2 } }]);
    expect(lists.at(-1)).toEqual([{ id, title: 'ACME · 2-WEEK // COMPILING', status: 'compiling', steps: 0 }]);
    // Its task goes on: the page still hears it, and the dock's line follows.
    expect(canvas.progress('g9', { entry: { key: 's1', kind: 'code', icon: 'code', text: 'Look up', status: 'running' }, status: 'running' })).toBe(true);
    expect(win.sent.at(-1)!.payload).toMatchObject({ entry: { key: 's1' } });
    expect(lists.at(-1)![0].steps).toBe(1);
    canvas.progress('g9', { status: 'failed', reason: 'timed out' });
    expect(lists.at(-1)![0].status).toBe('failed');
    expect(canvas.docked()).toHaveLength(1);
  });
  it('the orb restores one (its spot, then shown), and closes another; a closed one leaves the dock', () => {
    const { canvas, made, lists } = setup();
    const a = canvas.show(card('summary', 'Summary'))!;
    const bId = canvas.show({ ...card('diagram', 'People'), goal_id: 'g2' })!;
    canvas.windowOp(made[0].webContents.id, 'minimize');
    canvas.windowOp(made[1].webContents.id, 'minimize');
    expect(canvas.docked().map((d) => d.title)).toEqual(['Summary', 'People']);
    const b = made[0].getBounds();
    expect(canvas.dockOp(a, 'restore')).toEqual({ ok: true, at: { x: b.x + b.width / 2, y: b.y + b.height / 2 } });
    expect(canvas.dockOp(a, 'show')).toEqual({ ok: true });
    expect(made[0].isVisible()).toBe(true);
    expect(canvas.dockOp(bId, 'close')).toEqual({ ok: true });
    expect(made[1].destroyed).toBe(true);
    expect(lists.at(-1)).toEqual([]);
    expect(canvas.dockOp(a, 'restore')).toEqual({ ok: false });
  });
  describe('by voice (the owner\'s 05:29 call: "minimize the widget" closed it)', () => {
    const voiced = (folds: boolean) => {
      const made: FakeWindow[] = [];
      const lists: DockItem[][] = [];
      const flewIn: number[] = [];
      const flewOut: { id: number; at: { x: number; y: number } }[] = [];
      const canvas = createWidgetCanvas({
        create: (o) => {
          const w = new FakeWindow(o as Record<string, unknown>);
          made.push(w);
          // Its page: told to fold, it folds and asks for 'minimize', as its − does.
          const send = w.webContents.send;
          w.webContents.send = (channel: string, payload: unknown) => { send(channel, payload); if (folds && channel === IPC.VOICE_WIDGET_FOLD) canvas.windowOp(w.webContents.id, 'minimize'); };
          return w as unknown as BrowserWindow;
        },
        webPreferences: () => ({}),
        load: (win) => { (win as unknown as FakeWindow).ready(); },
        workArea: () => DISPLAY,
        now: () => 1797778800000,
        typing: () => false,
        setTimer: (fn) => { fn(); return 0; },
        clearTimer: () => {},
        dock: { changed: (items) => lists.push(items), flewIn: (id) => flewIn.push(id), flewOut: (id, at) => { flewOut.push({ id, at }); return true; } },
      });
      return { canvas, made, lists, flewIn, flewOut };
    };
    it('minimize: the page folds, its dot flies in, the window hides and stays open, in the dock', async () => {
      const { canvas, made, lists, flewIn } = voiced(true);
      const id = canvas.show(card('summary', 'Acme Hub daily stats'))!;
      expect(await canvas.minimize('daily stats')).toEqual({ title: 'Acme Hub daily stats', already: false });
      expect(made[0].sent.some((m) => m.channel === IPC.VOICE_WIDGET_FOLD)).toBe(true);
      expect(made[0].hidden).toBe(1);
      expect(made[0].destroyed).toBe(false);
      expect(flewIn).toEqual([id]);
      expect(lists.at(-1)).toEqual([{ id, title: 'Acme Hub daily stats', status: 'ready', steps: 0 }]);
      expect(await canvas.minimize('daily stats')).toEqual({ title: 'Acme Hub daily stats', already: true });
    });
    it('a page that never folds is still hidden, never closed', async () => {
      const { canvas, made, flewIn } = voiced(false);
      const id = canvas.show(card('summary', 'Northwind'))!;
      expect(await canvas.minimize('')).toEqual({ title: 'Northwind', already: false });
      expect(made[0].hidden).toBe(1);
      expect(made[0].destroyed).toBe(false);
      expect(flewIn).toEqual([id]);
    });
    it('restore by title, else the most recent; its dot flies out to where the window was; none by that name: null', async () => {
      const { canvas, made, flewOut } = voiced(true);
      const a = canvas.show(card('summary', 'Northwind'))!;
      canvas.show({ ...card('diagram', 'Example Co'), goal_id: 'g2' });
      await canvas.minimize('northwind');
      await canvas.minimize('example');
      expect(await canvas.restore('nobody')).toBeNull();
      expect(await canvas.restore('northwind')).toEqual({ title: 'Northwind' });
      const b = made[0].getBounds();
      expect(flewOut).toEqual([{ id: a, at: { x: b.x + b.width / 2, y: b.y + b.height / 2 } }]);
      expect(made[0].isVisible()).toBe(true);
      expect(canvas.docked().map((d) => d.title)).toEqual(['Example Co']);
      expect(await canvas.restore('')).toEqual({ title: 'Example Co' });
      expect(canvas.docked()).toEqual([]);
      expect(await canvas.restore('')).toBeNull();
    });
    it('the words: minimize and hide fold it, restore brings it back, close still closes', () => {
      expect(widgetIntent('minimize the widget')).toEqual({ op: 'minimize', name: '' });
      expect(widgetIntent('hide the Northwind chart')).toEqual({ op: 'minimize', name: 'northwind' });
      expect(widgetIntent('restore the Northwind widget')).toEqual({ op: 'restore', name: 'northwind' });
      expect(widgetIntent('close the Northwind widget')).toMatchObject({ op: 'close', name: 'northwind' });
    });
  });
  it('shown again any other way, it leaves the dock', () => {
    const { canvas, made } = setup();
    canvas.show(card('summary', 'Summary'));
    canvas.windowOp(made[0].webContents.id, 'minimize');
    expect(canvas.reshow('summary')).not.toBeNull();
    expect(canvas.docked()).toEqual([]);
  });
  it('the header drag moves the window by its page\'s steps', () => {
    const { canvas, made } = setup();
    canvas.show(card('summary', 'Summary'));
    const was = made[0].getBounds();
    expect(canvas.windowOp(made[0].webContents.id, 'move', { dx: -30, dy: 12 }).ok).toBe(true);
    expect(made[0].getBounds()).toMatchObject({ x: was.x - 30, y: was.y + 12 });
    expect(canvas.windowOp(made[0].webContents.id, 'move', { dx: 'x', dy: 0 }).ok).toBe(false);
  });
  it('the page\'s minimize and move reach the canvas through its channel, nothing else opens Cowork', () => {
    const handlers: Record<string, (e: { sender: { id: number } }, op: unknown, args: unknown) => unknown> = {};
    const windowOp = vi.fn(() => ({ ok: true }));
    const focusMain = vi.fn();
    registerWidgetWindow({ handle: (c, fn) => { handlers[c] = fn; } }, 'ch', () => ({ windowOp } as never), { send: vi.fn(), focusMain });
    expect(handlers.ch({ sender: { id: 4 } }, 'minimize', {})).toEqual({ ok: true });
    expect(handlers.ch({ sender: { id: 4 } }, 'move', { dx: 3, dy: 4 })).toEqual({ ok: true });
    expect(windowOp).toHaveBeenCalledWith(4, 'move', { dx: 3, dy: 4 });
    expect(focusMain).not.toHaveBeenCalled();
  });
});
