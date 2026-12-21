import { describe, expect, it } from 'vitest';
import { widgetCanvasWindowOptions, widgetCommand, windowNumberOf } from './voice-widgets';
import { fakeCanvas } from '../../tests/voice-computer/lib/widgets-spec';

const card = (kind: string, title: string) => ({ card_id: `c-${kind}`, goal_id: 'g1', project: 'Launch', kind, title, width: 480, height: 320, t: 1797778800000, artifact: { path: `/w/${kind}.html` } });

describe('widget windows', () => {
  it('are frameless panels that never activate on show', () => {
    expect(widgetCanvasWindowOptions({ x: 1, y: 2, width: 3, height: 4 }, { sandbox: true })).toMatchObject({ x: 1, type: 'panel', frame: false, focusable: false, show: false, skipTaskbar: true, webPreferences: { sandbox: true } });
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
