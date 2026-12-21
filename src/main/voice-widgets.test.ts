import { describe, expect, it } from 'vitest';
import { WIDGET_MIN_HEIGHT, fitHeight, registerWidgetWindow, widgetCanvasWindowOptions, widgetCommand, widgetReopen, windowNumberOf } from './voice-widgets';
import { DISPLAY } from '../../tests/voice-computer/lib/widgets-spec';
import { fakeCanvas } from '../../tests/voice-computer/lib/widgets-spec';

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
