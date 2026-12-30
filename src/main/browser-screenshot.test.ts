import { describe, expect, it, vi } from 'vitest';
import { MAX_SCREENSHOT_WIDTH } from '../shared/browser-contract';
import type { LocateResult } from './browser-page-script';
import {
  type Bitmap,
  CLOSE_UP_MARGIN,
  closeUpArea,
  closeUpTarget,
  drawLabels,
  type ImageLike,
  jpegQuality,
  LABEL_HEIGHT,
  labelWidth,
  renderCloseUp,
  renderScreenshot,
  screenshotScale,
  screenshotWidth,
} from './browser-screenshot';

const WHITE = [0xff, 0xff, 0xff, 0xff];

function blank(width: number, height: number): Bitmap {
  return { data: Buffer.alloc(width * height * 4, 0x80), width, height };
}

function pixel(bitmap: Bitmap, x: number, y: number): number[] {
  const at = (y * bitmap.width + x) * 4;
  return [...bitmap.data.subarray(at, at + 4)];
}

function changedPixels(bitmap: Bitmap): Array<[number, number]> {
  const changed: Array<[number, number]> = [];
  for (let y = 0; y < bitmap.height; y += 1) {
    for (let x = 0; x < bitmap.width; x += 1) {
      if (pixel(bitmap, x, y).some((v) => v !== 0x80)) changed.push([x, y]);
    }
  }
  return changed;
}

describe('screenshot labels', () => {
  it('outlines the box and puts the number at its top-left corner', () => {
    const bitmap = blank(200, 100);
    drawLabels(bitmap, [{ id: 7, x: 40, y: 30, width: 80, height: 40 }]);
    const changed = changedPixels(bitmap);
    expect(Math.min(...changed.map(([x]) => x))).toBe(40);
    expect(Math.min(...changed.map(([, y]) => y))).toBe(30);
    expect(Math.max(...changed.map(([x]) => x))).toBe(119);
    expect(Math.max(...changed.map(([, y]) => y))).toBe(69);
    // The 7's top bar is white, inside the tag.
    expect(pixel(bitmap, 42, 32)).toEqual(WHITE);
    expect(pixel(bitmap, 46, 32)).toEqual(WHITE);
    // The box's inside stays untouched below the tag.
    expect(pixel(bitmap, 80, 55)).toEqual([0x80, 0x80, 0x80, 0x80]);
  });

  it('draws one glyph per digit', () => {
    const one = blank(100, 40);
    const three = blank(100, 40);
    drawLabels(one, [{ id: 8, x: 0, y: 0, width: 1, height: 1 }]);
    drawLabels(three, [{ id: 888, x: 0, y: 0, width: 1, height: 1 }]);
    const whites = (b: Bitmap) => changedPixels(b).filter(([x, y]) => pixel(b, x, y).every((v, i) => v === WHITE[i])).length;
    expect(whites(three)).toBe(3 * whites(one));
    expect(labelWidth(888)).toBeGreaterThan(labelWidth(8));
  });

  it('keeps a tag inside the image at the edges', () => {
    const bitmap = blank(50, 30);
    drawLabels(bitmap, [{ id: 123, x: 45, y: 28, width: 10, height: 10 }]);
    const changed = changedPixels(bitmap);
    expect(changed.some(([x, y]) => x === 50 - labelWidth(123) && y === 30 - LABEL_HEIGHT)).toBe(true);
  });

  it('draws a huge box at the cost of the bitmap, not the box', () => {
    const bitmap = blank(200, 100);
    const started = performance.now();
    drawLabels(bitmap, [{ id: 1, x: -5e8, y: 20, width: 1e9, height: 1e9 }]);
    expect(performance.now() - started).toBeLessThan(500);
    // The top edge crosses the whole bitmap; the other edges are off it.
    expect(pixel(bitmap, 199, 20)).not.toEqual([0x80, 0x80, 0x80, 0x80]);
    expect(pixel(bitmap, 100, 99)).toEqual([0x80, 0x80, 0x80, 0x80]);
  });

  it('skips every edge whose values are not finite', () => {
    const bitmap = blank(50, 30);
    drawLabels(bitmap, [{ id: 4, x: Number.NaN, y: 0, width: 10, height: 10 }, { id: 5, x: 0, y: 0, width: Number.POSITIVE_INFINITY, height: 10 }]);
    // Only the second box's tag and its left edge are drawn.
    expect(changedPixels(bitmap).every(([x, y]) => (x < labelWidth(5) && y < LABEL_HEIGHT) || x === 0)).toBe(true);
  });
});

describe('screenshot size', () => {
  it('scales a wide viewport down to 1024 and maps points back', () => {
    expect(screenshotWidth(1600)).toBe(1024);
    expect(screenshotScale(1600)).toBeCloseTo(1.5625);
    expect(screenshotWidth(800)).toBe(800);
    expect(screenshotScale(800)).toBe(1);
  });

  it('reads a JPEG quality between 1 and 100, or 70', () => {
    expect(jpegQuality('85')).toBe(85);
    expect(jpegQuality(null)).toBe(70);
    expect(jpegQuality('0')).toBe(70);
    expect(jpegQuality('abc')).toBe(70);
  });
});

describe('renderScreenshot', () => {
  function capture(viewportWidth: number, dpr: number) {
    const resized = vi.fn((options: { width: number }) => {
      const height = Math.round((options.width / viewportWidth) * 600);
      const data = Buffer.alloc(options.width * height * 4, 0x80);
      const scaled: ImageLike = {
        getSize: () => ({ width: options.width, height }),
        resize: () => scaled,
        toBitmap: () => data,
        toJPEG: () => Buffer.from('plain'),
      };
      return scaled;
    });
    const image: ImageLike = {
      getSize: () => ({ width: viewportWidth * dpr, height: 600 * dpr }),
      resize: resized,
      toBitmap: () => Buffer.alloc(0),
      toJPEG: () => Buffer.from('unscaled'),
    };
    return { image, resized };
  }

  it('scales a retina capture to the viewport width and labels at scaled boxes', () => {
    const { image, resized } = capture(1600, 2);
    let drawn: Buffer | null = null;
    const fromBitmap = vi.fn((data: Buffer, size: { width: number; height: number }): ImageLike => {
      drawn = data;
      return { getSize: () => size, resize: () => image, toBitmap: () => data, toJPEG: () => Buffer.from('labelled') };
    });
    const shot = renderScreenshot(image, 1600, [{ id: 1, x: 160, y: 160, width: 320, height: 80 }], 70, fromBitmap);
    expect(resized).toHaveBeenCalledWith({ width: 1024, quality: 'good' });
    expect(shot).toEqual({ jpeg: Buffer.from('labelled'), width: 1024, height: 384 });
    const bitmap = { data: drawn!, width: 1024, height: 384 };
    // 160 CSS px at 1024/1600 is 102.4, so the outline starts at 102.
    expect(pixel(bitmap, 102, 102)).not.toEqual([0x80, 0x80, 0x80, 0x80]);
    expect(pixel(bitmap, 101, 101)).toEqual([0x80, 0x80, 0x80, 0x80]);
  });

  it('skips drawing when not annotated', () => {
    const { image } = capture(800, 1);
    const fromBitmap = vi.fn();
    expect(renderScreenshot(image, 800, null, 70, fromBitmap)).toEqual({ jpeg: Buffer.from('plain'), width: 800, height: 600 });
    expect(fromBitmap).not.toHaveBeenCalled();
  });
});

describe('element close-ups', () => {
  const VIEWPORT = { width: 1280, height: 800 };
  const at = (box: { x: number; y: number; width: number; height: number }, over: Partial<Extract<LocateResult, { found: true }>> = {}): LocateResult => ({
    found: true, box, shown: true, inViewport: true, covered: false, secret: false, disabled: false, tag: 'button', viewport: VIEWPORT, ...over,
  });

  it('crops the element with a margin, cut to the viewport', () => {
    expect(closeUpArea(at({ x: 1216, y: 706, width: 24, height: 24 }), 15)).toEqual({ x: 1192, y: 682, width: 72, height: 72 });
    expect(closeUpArea(at({ x: 1260.5, y: 790, width: 24, height: 24 }), 15)).toEqual({ x: 1236, y: 766, width: 44, height: 34 });
    expect(CLOSE_UP_MARGIN).toBe(24);
  });

  it.each([
    ['below the screen', at({ x: 10, y: 900, width: 24, height: 24 }, { inViewport: false })],
    ['hidden', at({ x: 10, y: 10, width: 24, height: 24 }, { shown: false })],
    ['with no box', at({ x: 10, y: 10, width: 0, height: 0 })],
  ])('answers bad_request for an element %s', (_what, located) => {
    expect(() => closeUpArea(located, 15)).toThrow(expect.objectContaining({
      code: 'bad_request', message: "element 15 can't be shown on the screen: it is hidden, or a panel cuts it off; scroll that panel, then ask again",
    }));
  });

  it('scrolls to an element below the screen first, as a step on it does, then crops where it shows', async () => {
    const calls: string[] = [];
    let scrolled = false;
    const locate = vi.fn(async (reveal: boolean): Promise<LocateResult> => {
      calls.push(reveal ? 'reveal' : 'read');
      if (reveal) scrolled = true;
      return scrolled ? at({ x: 10, y: 380, width: 24, height: 24 }) : at({ x: 10, y: 900, width: 24, height: 24 }, { inViewport: false });
    });
    const settle = vi.fn(async () => { calls.push('settle'); });
    expect(await closeUpTarget(446, locate, settle, async () => {})).toEqual({ x: 0, y: 356, width: 58, height: 72 });
    expect(calls).toEqual(['read', 'reveal', 'settle', 'read', 'read']);
  });

  it('waits after the scroll until the element holds still, and crops where it stopped', async () => {
    const ys = [900, 500, 420, 380, 380];
    const locate = vi.fn(async (): Promise<LocateResult> => {
      const y = ys.length > 1 ? ys.shift()! : ys[0];
      return at({ x: 10, y, width: 24, height: 24 }, { inViewport: y < 800 });
    });
    const pause = vi.fn(async () => {});
    expect(await closeUpTarget(446, locate, async () => {}, pause)).toEqual({ x: 0, y: 356, width: 58, height: 72 });
    expect(pause).toHaveBeenCalledTimes(2);
  });

  it('crops an element already on the screen without scrolling, and still refuses one the scroll could not bring in', async () => {
    const shown = vi.fn(async () => at({ x: 1216, y: 706, width: 24, height: 24 }));
    await closeUpTarget(15, shown, async () => {});
    expect(shown).toHaveBeenCalledTimes(1);
    const cutOff = vi.fn<(reveal: boolean) => Promise<LocateResult>>(async () => at({ x: 10, y: 900, width: 24, height: 24 }, { inViewport: false }));
    await expect(closeUpTarget(15, cutOff, async () => {}, async () => {})).rejects.toMatchObject({ code: 'bad_request' });
    expect(cutOff.mock.calls.map(([reveal]) => reveal)).toEqual([false, true, false, false]);
  });

  it('answers stale_element for an element gone from the page', () => {
    expect(() => closeUpArea({ found: false }, 15)).toThrow(expect.objectContaining({ code: 'stale_element' }));
  });

  it('enlarges the crop three times, at most the screenshot width, with no labels, and names the element', () => {
    const resize = vi.fn((options: { width: number }) => image(options.width));
    const image = (width: number): ImageLike => ({
      getSize: () => ({ width, height: width }),
      resize,
      toBitmap: () => { throw new Error('a close-up draws no labels'); },
      toJPEG: () => Buffer.from([0xff, 0xd8]),
    });
    expect(renderCloseUp(image(72), { x: 1192, y: 682, width: 72, height: 72 }, 70, 15)).toMatchObject({ width: 216, height: 216, element: 15 });
    expect(renderCloseUp(image(600), { x: 0, y: 0, width: 600, height: 80 }, 70, 3)).toMatchObject({ width: MAX_SCREENSHOT_WIDTH, element: 3 });
  });
});
