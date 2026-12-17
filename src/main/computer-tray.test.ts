import { describe, expect, it, vi } from 'vitest';
import { ComputerTray, ENGLISH_TRAY_LABELS, parseTrayLabels, trayBitmap } from './computer-tray';

describe('the menu-bar item', () => {
  it('draws an orange dot only while busy', () => {
    const size = 36;
    const at = (buf: Buffer, x: number, y: number) => [...buf.subarray((y * size + x) * 4, (y * size + x) * 4 + 4)];
    const idle = trayBitmap(size, false);
    const busy = trayBitmap(size, true);
    expect(idle).toHaveLength(size * size * 4);
    const dot = [Math.round(size * 0.74), Math.round(size * 0.74)] as const;
    expect(at(busy, ...dot)).toEqual([0x33, 0x62, 0xff, 255]);
    expect(at(idle, ...dot)[2]).not.toBe(0xff);
  });

  it('takes only well-formed labels', () => {
    expect(parseTrayLabels(ENGLISH_TRAY_LABELS)).toEqual(ENGLISH_TRAY_LABELS);
    expect(parseTrayLabels({ ...ENGLISH_TRAY_LABELS, stop: '' })).toBeNull();
    expect(parseTrayLabels(null)).toBeNull();
  });

  it('offers Stop only while busy, and toggles listening', () => {
    const image = { setTemplateImage: vi.fn() };
    const tray = { setImage: vi.fn(), setToolTip: vi.fn(), setContextMenu: vi.fn(), destroy: vi.fn() };
    const deps = {
      createTray: vi.fn(() => tray as never),
      createImage: vi.fn(() => image as never),
      buildMenu: vi.fn((t) => t as never),
      onListen: vi.fn(), onType: vi.fn(), onStop: vi.fn(), onSettings: vi.fn(),
    };
    const item = new ComputerTray(deps);
    item.show();
    expect(item.template().find((i) => i.label === 'Stop')?.enabled).toBe(false);
    expect(image.setTemplateImage).toHaveBeenCalledWith(true);
    item.setBusy(true);
    expect(image.setTemplateImage).toHaveBeenLastCalledWith(false);
    expect(item.template().find((i) => i.label === 'Stop')?.enabled).toBe(true);
    item.setListening(true);
    expect(item.template().some((i) => i.label === 'Stop listening')).toBe(true);
    item.template().find((i) => i.label === 'Computer control settings…')?.click?.({} as never, undefined, {} as never);
    expect(deps.onSettings).toHaveBeenCalled();
  });
});
