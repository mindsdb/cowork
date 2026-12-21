import { describe, expect, it, vi } from 'vitest';
import { mainKind, type MainKindNav } from './voice-main-kinds';
import type { RuntimeAction } from './voice-runtime';

type Mocked = { [K in keyof MainKindNav]: ReturnType<typeof vi.fn> };
const nav = (): Mocked & MainKindNav => {
  const okFn = () => vi.fn(async () => ({ ok: true }));
  return { bringToFront: okFn(), goToWindow: okFn(), windowStep: okFn(), menuPath: okFn(), tabTo: okFn(), tabs: okFn(), selectOption: okFn(), desktop: okFn(), focusBack: okFn(), clipboard: okFn(), observe: okFn(), screen: okFn(), look: okFn() } as never;
};
const act = (kind: string, over: Partial<RuntimeAction> = {}): RuntimeAction => ({ id: 'a', lane: 'fg', kind, ...over });

describe('mainKind', () => {
  it("sends each kind to main's tool with its arguments", async () => {
    const n = nav();
    expect(await mainKind(n, act('window.tile', { target: { app: 'TextEdit', window_title: 'notes' }, args: { side: 'left', x: 'no' } }))).toEqual({ ok: true });
    expect(n.windowStep).toHaveBeenCalledWith('TextEdit', 'notes', { op: 'tile', side: 'left' });
    await mainKind(n, act('window.resize', { target: { app: 'TextEdit' }, args: { width: 800, height: 600 } }));
    expect(n.windowStep).toHaveBeenLastCalledWith('TextEdit', '', { op: 'resize', width: 800, height: 600 });
    await mainKind(n, act('menu.click', { target: { app: 'TextEdit' }, args: { path: ['Format', 'Font'] } }));
    expect(n.menuPath).toHaveBeenCalledWith('TextEdit', ['Format', 'Font']);
    await mainKind(n, act('tab.switch', { target: { app: 'Google Chrome' }, args: { title: 'News' } }));
    expect(n.tabTo).toHaveBeenCalledWith('Google Chrome', 'News');
    await mainKind(n, act('element.select', { target: { element_id: 6 }, args: { option: 'Team' } }));
    expect(n.selectOption).toHaveBeenCalledWith(6, 'Team');
    await mainKind(n, act('desktop.switch', { args: { n: 2 } }));
    expect(n.desktop).toHaveBeenCalledWith({ index: 2 });
    for (const kind of ['app.front', 'window.focus', 'tab.list', 'desktop.list', 'desktop.scan', 'desktop.back', 'clip.read', 'clip.copy', 'clip.paste', 'read.window', 'see.screenshot']) {
      expect(await mainKind(n, act(kind, { target: { app: 'Terminal', element_id: 3 } })), kind).toEqual({ ok: true });
    }
  });
  it("reports main's error or question as a failure, and null for what main doesn't run", async () => {
    const n = nav();
    n.windowStep.mockResolvedValueOnce({ error: 'no window' });
    expect(await mainKind(n, act('window.close', { target: { app: 'TextEdit' } }))).toEqual({ ok: false, error: 'no window' });
    n.menuPath.mockResolvedValueOnce({ ask: 'Quit TextEdit?' });
    expect(await mainKind(n, act('menu.click', { args: { path: ['File', 'Quit'] } }))).toEqual({ ok: false, error: 'Quit TextEdit?' });
    expect(mainKind(n, act('element.select'))).toBeNull();
    expect(mainKind(n, act('desktop.move_window'))).toBeNull();
  });
});
