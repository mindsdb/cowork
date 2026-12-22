import { describe, expect, it, vi } from 'vitest';
import { ComputerTray, ENGLISH_TRAY_LABELS, orbMenuTemplate, parseTrayLabels, TRAY_PX, withBusyDot, withInk } from './computer-tray';

const px = (buf: Buffer, x: number, y: number) => [...buf.subarray((y * TRAY_PX + x) * 4, (y * TRAY_PX + x) * 4 + 4)];

function trayWith(icon = { bitmap: Buffer.alloc(TRAY_PX * TRAY_PX * 4, 0xff), template: true }, templateImages?: boolean) {
  const images: Array<{ setTemplateImage: ReturnType<typeof vi.fn>; bitmap: Buffer }> = [];
  const tray = { setImage: vi.fn(), setToolTip: vi.fn(), setContextMenu: vi.fn(), destroy: vi.fn() };
  const deps = {
    createTray: vi.fn(() => tray as never),
    createImage: vi.fn((bitmap: Buffer) => {
      const image = { setTemplateImage: vi.fn(), bitmap };
      images.push(image);
      return image as never;
    }),
    buildMenu: vi.fn((t) => t as never),
    icon: vi.fn(() => icon),
    menuBarDark: () => true,
    ...(templateImages === undefined ? {} : { templateImages }),
    onListen: vi.fn(), onType: vi.fn(), onStop: vi.fn(), onSettings: vi.fn(), onToggleWidget: vi.fn(), onTurnOff: vi.fn(),
  };
  return { item: new ComputerTray(deps), deps, images, tray };
}

describe('the menu-bar item', () => {
  it('shows the stock bear as a template, and the org\'s icon as it is', () => {
    const { item, deps, images } = trayWith();
    item.show();
    expect(deps.icon).toHaveBeenLastCalledWith(null);
    expect(images.at(-1)!.setTemplateImage).toHaveBeenCalledWith(true);
    deps.icon.mockReturnValue({ bitmap: Buffer.alloc(TRAY_PX * TRAY_PX * 4), template: false });
    item.setBrand('data:image/png;base64,AAAA');
    expect(deps.icon).toHaveBeenLastCalledWith('data:image/png;base64,AAAA');
    expect(images.at(-1)!.setTemplateImage).toHaveBeenCalledWith(false);
  });

  it('adds an orange dot while busy, drawing the bear in the menu bar\'s ink', () => {
    const { item, images } = trayWith({ bitmap: Buffer.alloc(TRAY_PX * TRAY_PX * 4, 0x00), template: true });
    item.show();
    item.setBusy(true);
    const busy = images.at(-1)!;
    expect(busy.setTemplateImage).toHaveBeenCalledWith(false);
    const c = Math.round(TRAY_PX * 0.78);
    expect(px(busy.bitmap, c, c)).toEqual([0x33, 0x62, 0xff, 255]);
    expect(px(busy.bitmap, 2, 2).slice(0, 3)).toEqual([255, 255, 255]);
  });

  it('keeps a pure busy dot that leaves the icon\'s other pixels alone', () => {
    const icon = Buffer.alloc(TRAY_PX * TRAY_PX * 4, 0x10);
    const out = withBusyDot(icon, TRAY_PX, false, [0, 0, 0]);
    expect(px(out, 1, 1)).toEqual([0x10, 0x10, 0x10, 0x10]);
    expect(px(icon, Math.round(TRAY_PX * 0.78), Math.round(TRAY_PX * 0.78))).toEqual([0x10, 0x10, 0x10, 0x10]);
  });

  it('takes the widget\'s labels, keeping English for any an older widget leaves out', () => {
    expect(parseTrayLabels(ENGLISH_TRAY_LABELS)).toEqual(ENGLISH_TRAY_LABELS);
    const { showWidget: _s, hideWidget: _h, turnOff: _t, ...older } = { ...ENGLISH_TRAY_LABELS, stop: 'Detener' };
    expect(parseTrayLabels(older)).toEqual({ ...ENGLISH_TRAY_LABELS, stop: 'Detener' });
    expect(parseTrayLabels({ ...ENGLISH_TRAY_LABELS, stop: '' })).toBeNull();
    expect(parseTrayLabels(null)).toBeNull();
  });

  it('offers Stop while busy, Show or Hide widget, Settings and Turn off', () => {
    const { item, deps } = trayWith();
    item.show();
    const labels = () => item.template().map((i) => i.label).filter(Boolean);
    expect(item.template().find((i) => i.label === 'Stop')?.enabled).toBe(false);
    expect(labels()).toEqual(['Talk to your Mac', 'Start listening', 'Type a request…', 'Stop', 'Hide widget', 'Computer control settings…', 'Turn off Talk to your Mac']);
    item.setWidgetShown(false);
    item.setListening(true);
    expect(labels()).toContain('Show widget');
    expect(labels()).toContain('Stop listening');
    item.template().find((i) => i.label === 'Show widget')?.click?.({} as never, undefined, {} as never);
    item.template().find((i) => i.label === 'Turn off Talk to your Mac')?.click?.({} as never, undefined, {} as never);
    expect(deps.onToggleWidget).toHaveBeenCalled();
    expect(deps.onTurnOff).toHaveBeenCalled();
  });

  it('builds the orb\'s menu', () => {
    const actions = { hide: vi.fn(), type: vi.fn(), settings: vi.fn(), turnOff: vi.fn() };
    const menu = orbMenuTemplate(ENGLISH_TRAY_LABELS, actions);
    expect(menu.map((i) => i.label).filter(Boolean)).toEqual(['Hide widget', 'Type a request…', 'Computer control settings…', 'Turn off Talk to your Mac']);
    menu[0].click?.({} as never, undefined, {} as never);
    expect(actions.hide).toHaveBeenCalled();
  });
});

describe("the tray where the OS doesn't draw template images (Windows)", () => {
  it("draws the stock bear in the tray's ink itself, keeping its shape", () => {
    const bear = Buffer.alloc(TRAY_PX * TRAY_PX * 4, 0x00);
    bear[3] = 0xff; // one opaque black pixel, the rest transparent
    const { item, images } = trayWith({ bitmap: bear, template: true }, false);
    item.show();
    const shown = images.at(-1)!;
    expect(shown.setTemplateImage).toHaveBeenCalledWith(false);
    expect(px(shown.bitmap, 0, 0)).toEqual([255, 255, 255, 255]);
    expect(px(shown.bitmap, 1, 0)[3]).toBe(0);
    expect(withInk(Buffer.from([1, 2, 3, 4]), [10, 20, 30])).toEqual(Buffer.from([30, 20, 10, 4]));
  });
  it('draws again in the new ink when the taskbar turns light', () => {
    const bear = Buffer.alloc(TRAY_PX * TRAY_PX * 4, 0x00);
    bear[3] = 0xff;
    let dark = true;
    const { item, deps, images, tray } = trayWith({ bitmap: bear, template: true }, false);
    deps.menuBarDark = () => dark;
    item.show();
    expect(px(images.at(-1)!.bitmap, 0, 0)).toEqual([255, 255, 255, 255]);
    dark = false;
    item.repaint();
    expect(tray.setImage).toHaveBeenCalledTimes(1);
    expect(px(images.at(-1)!.bitmap, 0, 0)).toEqual([0, 0, 0, 255]);
  });
});
