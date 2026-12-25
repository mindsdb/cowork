import { describe, expect, it, vi } from 'vitest';
import { createMapReader, localDay } from './computer-map-read';
import type { ComputerAccess } from './computer-nav';

const windows = {
  frontmost: { app: 'Chat Example', bundle: 'com.example.chat', pid: 41 },
  running: [{ app: 'Chat Example', bundle: 'com.example.chat', pid: 41, on_screen: true }],
  desktops: { current: 1, list: [{ id: 101, number: 1, display: 1, index: 1, shown: true }] },
  everywhere: [{ id: 501, pid: 41, app: 'Chat Example', title: 'general', on_screen: true, desktop: 1, x: 0, y: 25, width: 1400, height: 900 }],
  windows: [],
};
const node = (k: string[], p: number, role: string, extra = {}) => ({ k, p, role, ...extra });

function access(mapWindow?: (input: unknown) => Promise<Record<string, unknown>>) {
  return { ops: { windows: vi.fn(async () => windows), ...(mapWindow ? { mapWindow: vi.fn(mapWindow) } : {}) }, permissions: () => ({ accessibility: true, screen: true }), dismissConfirm: () => {} } as unknown as ComputerAccess;
}

describe('the map reader', () => {
  it('reads L0 and the front window\'s L2, with today as the person\'s local date', async () => {
    const mapWindow = vi.fn(async () => ({ nodes: [node(['window:general'], -1, 'AXWindow', { title: 'general', frame: [0, 25, 1400, 900] }), node(['window:general', 'button:send'], 0, 'AXButton', { title: 'Send', actions: ['AXPress'], frame: [10, 10, 40, 20] })], menus: [], window_title: 'general' }));
    const computer = access(mapWindow);
    const reader = createMapReader({ computer: () => computer, displays: () => [{ id: 1, x: 0, y: 0, width: 1512, height: 982 }], installed: async () => ['Notes Example'], now: () => new Date(2026, 11, 23, 9) });
    const m = await reader.read();
    if ('error' in m) throw new Error(m.error);
    expect(m.today).toBe('2026-12-23');
    expect(m.window!.elements).toEqual([expect.objectContaining({ role: 'button', label: 'Send', actions: ['press'] })]);
    expect(m.installed).toEqual(['Notes Example']);
    expect(m.apps[0]!.description).toBeUndefined();
    expect(computer.ops.mapWindow).toHaveBeenCalledWith({ pid: 41, level: 2, menu_depth: 2 });
  });

  it('a census asks for structure only, and level 0 reads no window', async () => {
    const mapWindow = vi.fn(async () => ({ nodes: [], menus: [] }));
    const computer = access(mapWindow);
    const reader = createMapReader({ computer: () => computer, displays: () => [] });
    await reader.read({ level: 1, structureOnly: true });
    expect(mapWindow).toHaveBeenCalledWith({ pid: 41, level: 1, menu_depth: 0, structure_only: true });
    mapWindow.mockClear();
    const m = await reader.read({ level: 0 });
    expect(mapWindow).not.toHaveBeenCalled();
    expect('error' in m ? null : m.window).toBe(null);
  });

  it('an older helper (no map_window) still gives L0; control off is an error', async () => {
    const reader = createMapReader({ computer: () => access(), displays: () => [] });
    const m = await reader.read();
    expect('error' in m ? m.error : m.apps.length).toBe(1);
    expect(await createMapReader({ computer: () => null, displays: () => [] }).read()).toEqual({ error: 'Computer control is off.' });
  });

  it('localDay is the local calendar date', () => {
    expect(localDay(new Date(2026, 0, 5, 23, 59))).toBe('2026-01-05');
  });
});
