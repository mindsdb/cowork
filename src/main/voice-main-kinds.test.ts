import { describe, expect, it, vi } from 'vitest';
import { clipSig, mainKind, type MainKindNav } from './voice-main-kinds';
import type { RuntimeAction } from './voice-runtime';

type Mocked = { [K in keyof MainKindNav]: ReturnType<typeof vi.fn> };
const nav = (): Mocked & MainKindNav => {
  const okFn = () => vi.fn(async () => ({ ok: true }));
  return { bringToFront: okFn(), goToWindow: okFn(), windowStep: okFn(), menuPath: okFn(), tabTo: okFn(), tabs: okFn(), selectOption: okFn(), desktop: okFn(), focusBack: okFn(), clipboard: okFn(), observe: okFn(), screen: okFn(), look: okFn() } as never;
};
const act = (kind: string, over: Partial<RuntimeAction> = {}): RuntimeAction => ({ id: 'a', lane: 'fg', kind, ...over });

describe('mainKind', () => {
  it("brings up the app a step names in args.name (step mode's place: the owner's 17:18 call asked for \"\")", async () => {
    const n = nav();
    await mainKind(n, act('app.front', { args: { name: 'Google Chrome' } }));
    expect(n.bringToFront).toHaveBeenCalledWith('Google Chrome', { words: '' });
  });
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
  // ENG-5836, the owner's 17:56 call: the Slack sidebar came first and the stats table, last, was what got dropped.
  it("a window read keeps the end of a long window's text and says it was cut", async () => {
    const n = nav();
    const lines = [...Array.from({ length: 300 }, (_, i) => ({ text: `sidebar ${i}`, path: '' })), { text: 'Week Prior Change', path: 'Messages' }];
    n.observe.mockResolvedValueOnce({ observation: { elements: { items: [], text: { lines, cut: false } } } });
    const got = await mainKind(n, act('read.window', { target: { app: 'Slack' } }));
    expect(got?.read?.split('\n').at(-1)).toBe('Week Prior Change');
    expect(got?.read).not.toContain('sidebar 0\n');
    expect(got?.cut).toBe(true);
    n.observe.mockResolvedValueOnce({ observation: { elements: { items: [], text: { lines: [{ text: 'one' }, { text: 'two' }], cut: false } } } });
    expect(await mainKind(n, act('read.window'))).toEqual({ ok: true, read: 'one\ntwo' });
    n.observe.mockResolvedValueOnce({ observation: { elements: { items: [], text: { lines: [{ text: 'one' }], cut: true } } } });
    expect(await mainKind(n, act('read.window'))).toEqual({ ok: true, read: 'one', cut: true });
  });
  it('a look gives its picture back, and a failed look none', async () => {
    const n = nav();
    n.look.mockResolvedValueOnce({ image: 'abc', width: 10, height: 10 });
    expect(await mainKind(n, act('see.screenshot', { target: { app: 'Slack' } }))).toEqual({ ok: true, image: 'abc' });
    n.look.mockResolvedValueOnce({ error: 'no screen' });
    expect(await mainKind(n, act('see.screenshot'))).toEqual({ ok: false, error: 'no screen' });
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
  it('a clipboard read gives its length and a digest, never its text', async () => {
    const nav = { clipboard: vi.fn(async () => ({ text: 'secret 123' })) } as unknown as MainKindNav;
    const out = await mainKind(nav, { id: 'a1', kind: 'clip.read', args: {} } as RuntimeAction);
    expect(out).toEqual({ ok: true, clip: clipSig('secret 123') });
    expect(JSON.stringify(out)).not.toContain('secret');
    expect(clipSig('secret 123')).toMatchObject({ chars: 10 });
    expect(clipSig('a').sig).not.toBe(clipSig('b').sig);
  });
});
